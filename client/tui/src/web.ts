/**
 * Web GUI mode — browser control panel for pgrok tunnels.
 *
 * Features:
 * - Start/stop tunnel sessions from the browser
 * - Live session status (URL/TLS/errors)
 * - Live request metrics and request log
 * - Live raw tunnel output log (stdout/stderr)
 */

import { existsSync } from "fs"
import { homedir } from "os"
import { loadConfig, type PgrokConfig } from "./config"
import {
  findProxyPort,
  startProxy,
  type HttpRequest,
  type ProxyHandle,
} from "./proxy"
import { StatsTracker, type ConnectionStats } from "./stats"
import {
  initialTunnelState,
  parseTunnelMessage,
  spawnTunnel,
  type TunnelHandle,
  type TunnelState,
} from "./tunnel"

export interface WebGuiOptions {
  port?: number
}

type UiMode = "idle" | "starting" | "running" | "error"

interface SessionMeta {
  subdomain: string | null
  localPort: number | null
  proxyPort: number | null
  webhookMode: boolean
  startedAt: string | null
}

interface RequestLogEntry {
  id: number
  sessionId: string
  subdomain: string
  timestamp: string
  method: string
  path: string
  statusCode: number
  statusText: string
  durationMs: number
}

interface DashboardState {
  mode: UiMode
  session: SessionMeta
  tunnel: TunnelState
  stats: ConnectionStats
  requests: RequestLogEntry[]
  tunnelLogs: string[]
  config: {
    host: string
    domain: string
    user: string
    targetHost: string
    source: "file" | "env" | "missing"
    warning: string | null
  }
  updatedAt: string
}

interface ActiveSession {
  id: string
  subdomain: string
  localPort: number
  proxyPort: number
  webhookMode: boolean
  startedAt: string
  stats: StatsTracker
  proxy: ProxyHandle
  tunnel: TunnelHandle
  closed: boolean
}

const MAX_REQUESTS = 2000
const MAX_TUNNEL_LOGS = 4000
const BROADCAST_DEBOUNCE_MS = 100
const SSE_KEEPALIVE_MS = 5_000
const HTTP_IDLE_TIMEOUT_SECONDS = 120

const EMPTY_STATS: ConnectionStats = {
  totalRequests: 0,
  openConnections: 0,
  rate1m: 0,
  rate5m: 0,
  p50Ms: 0,
  p90Ms: 0,
}

const encoder = new TextEncoder()

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
  })
}

function validateSubdomain(value: string): boolean {
  return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(value)
}

function validatePort(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 65535
}

function initialSessionMeta(): SessionMeta {
  return {
    subdomain: null,
    localPort: null,
    proxyPort: null,
    webhookMode: false,
    startedAt: null,
  }
}

function renderHtml(uiPort: number): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>pgrok Web Console</title>
  <style>
    :root {
      --bg-0: #f2f6f8;
      --bg-1: #ffffff;
      --bg-2: #eef5f7;
      --ink-0: #10232c;
      --ink-1: #2a4b59;
      --ink-2: #5f7c87;
      --ok: #0d9b77;
      --warn: #cc8a00;
      --err: #c1372d;
      --brand: #0b7285;
      --edge: #d4e2e8;
      --shadow: 0 12px 30px rgba(16, 35, 44, 0.08);
      --radius: 16px;
    }

    * { box-sizing: border-box; }

    body {
      margin: 0;
      font-family: "Space Grotesk", "Avenir Next", "Segoe UI", sans-serif;
      color: var(--ink-0);
      background:
        radial-gradient(circle at 15% -10%, #d8eef4 0, transparent 45%),
        radial-gradient(circle at 95% 10%, #ffe9cc 0, transparent 35%),
        linear-gradient(180deg, var(--bg-0), #edf3f5 45%, #e8f0f2 100%);
      min-height: 100vh;
    }

    .shell {
      width: min(1240px, 96vw);
      margin: 22px auto 32px;
      display: grid;
      gap: 16px;
      animation: rise .35s ease-out;
    }

    .card {
      background: color-mix(in srgb, var(--bg-1) 90%, #f7fbfc 10%);
      border: 1px solid var(--edge);
      border-radius: var(--radius);
      box-shadow: var(--shadow);
      overflow: hidden;
    }

    .hero {
      padding: 18px 20px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      background: linear-gradient(115deg, #ffffff, #f2f9fb 45%, #fff7eb);
    }

    .title {
      font-size: clamp(24px, 4vw, 34px);
      line-height: 1.08;
      margin: 0;
      letter-spacing: -0.02em;
      color: #0a3f4c;
    }

    .subtitle {
      margin: 6px 0 0;
      color: var(--ink-2);
      font-size: 14px;
      letter-spacing: 0.01em;
    }

    .badge {
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      padding: 8px 10px;
      border-radius: 999px;
      border: 1px solid var(--edge);
      background: #f8fcfd;
      color: var(--ink-1);
      white-space: nowrap;
    }

    .badge.run { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 35%, white); background: #ecfaf6; }
    .badge.start { color: var(--warn); border-color: color-mix(in srgb, var(--warn) 30%, white); background: #fff8ea; }
    .badge.err { color: var(--err); border-color: color-mix(in srgb, var(--err) 30%, white); background: #fff1ef; }

    .controls {
      padding: 16px 20px;
      display: grid;
      gap: 14px;
    }

    .field-grid {
      display: grid;
      gap: 10px;
      grid-template-columns: 1.5fr 1fr auto;
    }

    label { font-size: 12px; color: var(--ink-2); display: grid; gap: 6px; }

    input[type="text"],
    input[type="number"] {
      width: 100%;
      border: 1px solid var(--edge);
      background: #fdfefe;
      color: var(--ink-0);
      border-radius: 10px;
      padding: 10px 11px;
      font-size: 15px;
      outline: none;
      transition: border-color .2s ease, box-shadow .2s ease;
    }

    input:focus {
      border-color: color-mix(in srgb, var(--brand) 55%, #ffffff);
      box-shadow: 0 0 0 4px color-mix(in srgb, var(--brand) 17%, white);
    }

    .checkbox {
      align-self: end;
      display: flex;
      align-items: center;
      gap: 8px;
      padding-bottom: 8px;
      font-size: 13px;
      color: var(--ink-1);
      user-select: none;
    }

    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
    }

    button {
      border: 0;
      border-radius: 11px;
      font-family: inherit;
      font-size: 14px;
      font-weight: 700;
      letter-spacing: 0.01em;
      padding: 10px 14px;
      cursor: pointer;
      transition: transform .08s ease, opacity .2s ease, box-shadow .2s ease;
    }

    button:active { transform: translateY(1px) scale(0.995); }
    button:disabled { opacity: 0.45; cursor: default; }

    .btn-start { background: linear-gradient(130deg, #0f8ea8, #0f7e76); color: #fff; box-shadow: 0 6px 14px rgba(15, 126, 118, .25); }
    .btn-stop { background: linear-gradient(130deg, #cc5b24, #ad3d16); color: #fff; box-shadow: 0 6px 14px rgba(173, 61, 22, .25); }
    .btn-download { background: #e9f2f6; color: #1e4656; border: 1px solid #cfe0e7; }

    .status-line {
      font-size: 13px;
      color: var(--ink-1);
      padding: 4px 2px 0;
    }

    .stats {
      display: grid;
      grid-template-columns: repeat(6, minmax(100px, 1fr));
      gap: 10px;
      padding: 0 20px 18px;
    }

    .stat {
      border: 1px solid var(--edge);
      border-radius: 12px;
      background: linear-gradient(180deg, #ffffff, #f4fafb);
      padding: 10px 12px;
      animation: fade .3s ease both;
    }

    .stat b { display: block; font-size: 11px; color: var(--ink-2); margin-bottom: 6px; letter-spacing: .04em; text-transform: uppercase; }
    .stat span { font-size: 22px; color: #11394a; font-variant-numeric: tabular-nums; }

    .grid {
      display: grid;
      gap: 16px;
      grid-template-columns: 2fr 1fr;
    }

    .panel-head {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 8px;
      padding: 14px 16px;
      border-bottom: 1px solid var(--edge);
      background: #f8fbfc;
    }

    .panel-title { margin: 0; font-size: 16px; color: #123948; }
    .panel-note { margin: 0; color: var(--ink-2); font-size: 12px; }

    .table-wrap {
      max-height: 58vh;
      overflow: auto;
    }

    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
      font-variant-numeric: tabular-nums;
    }

    thead th {
      position: sticky;
      top: 0;
      background: #f1f7f9;
      border-bottom: 1px solid var(--edge);
      color: var(--ink-2);
      text-align: left;
      padding: 10px 12px;
      font-size: 11px;
      letter-spacing: .05em;
      text-transform: uppercase;
      z-index: 2;
    }

    tbody td {
      border-bottom: 1px solid #edf4f6;
      padding: 8px 12px;
      color: var(--ink-1);
      vertical-align: top;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 340px;
    }

    .method {
      display: inline-block;
      min-width: 56px;
      text-align: center;
      font-weight: 700;
      border-radius: 999px;
      padding: 2px 8px;
      font-size: 11px;
      letter-spacing: .02em;
    }

    .m-get { background: #e8f0ff; color: #2857b7; }
    .m-post { background: #e7f7ef; color: #0d7f50; }
    .m-put, .m-patch { background: #fff4de; color: #8e6400; }
    .m-delete { background: #ffe9e7; color: #af2f25; }

    .status-pill {
      border-radius: 999px;
      padding: 2px 8px;
      font-size: 11px;
      font-weight: 700;
    }

    .s2 { background: #e8f8ef; color: #118055; }
    .s3 { background: #e4f5fb; color: #1e6f8a; }
    .s4 { background: #fff6df; color: #9a6a02; }
    .s5 { background: #ffebe9; color: #b02f21; }

    .log {
      margin: 0;
      padding: 12px 14px 16px;
      max-height: 58vh;
      overflow: auto;
      background: linear-gradient(180deg, #0f2f3a, #122833);
      color: #d5ebf2;
      font-family: "IBM Plex Mono", "SFMono-Regular", Menlo, monospace;
      font-size: 12px;
      line-height: 1.55;
      white-space: pre-wrap;
      word-break: break-word;
    }

    .error {
      color: var(--err);
      font-size: 13px;
      min-height: 18px;
      padding: 2px 2px 0;
    }

    @keyframes rise {
      from { transform: translateY(8px); opacity: 0; }
      to { transform: translateY(0); opacity: 1; }
    }

    @keyframes fade {
      from { opacity: 0; transform: translateY(4px); }
      to { opacity: 1; transform: translateY(0); }
    }

    @media (max-width: 1080px) {
      .grid { grid-template-columns: 1fr; }
      .stats { grid-template-columns: repeat(3, minmax(120px, 1fr)); }
      .table-wrap, .log { max-height: 46vh; }
    }

    @media (max-width: 760px) {
      .field-grid { grid-template-columns: 1fr; }
      .checkbox { padding-bottom: 0; }
      .stats { grid-template-columns: repeat(2, minmax(120px, 1fr)); }
      tbody td { max-width: 160px; }
    }
  </style>
</head>
<body>
  <main class="shell">
    <section class="card hero">
      <div>
        <h1 class="title">pgrok web console</h1>
        <p class="subtitle">Built by coresapian Inc. Start tunnels, inspect request traffic, and stream raw tunnel output from your browser.</p>
      </div>
      <div id="modeBadge" class="badge">idle</div>
    </section>

    <section class="card controls">
      <div class="field-grid">
        <label>
          Subdomain
          <input id="subdomain" type="text" placeholder="stripe" value="stripe" autocomplete="off" />
        </label>
        <label>
          Local Port
          <input id="localPort" type="number" min="1" max="65535" step="1" value="3000" />
        </label>
        <label class="checkbox">
          <input id="webhookMode" type="checkbox" checked />
          Preserve Host header (webhook mode)
        </label>
      </div>

      <div class="actions">
        <button id="startBtn" class="btn-start">Start Tunnel</button>
        <button id="stopBtn" class="btn-stop" disabled>Stop Tunnel</button>
        <button id="downloadBtn" class="btn-download">Download Snapshot</button>
      </div>

      <div id="statusLine" class="status-line">Web UI running on port ${uiPort}</div>
      <div id="errorLine" class="error"></div>
    </section>

    <section class="stats">
      <div class="stat"><b>Total Requests</b><span id="statTotal">0</span></div>
      <div class="stat"><b>Open Connections</b><span id="statOpen">0</span></div>
      <div class="stat"><b>Req/s (1m)</b><span id="statR1">0.00</span></div>
      <div class="stat"><b>Req/s (5m)</b><span id="statR5">0.00</span></div>
      <div class="stat"><b>p50 (ms)</b><span id="statP50">0.00</span></div>
      <div class="stat"><b>p90 (ms)</b><span id="statP90">0.00</span></div>
    </section>

    <section class="grid">
      <article class="card">
        <header class="panel-head">
          <h2 class="panel-title">HTTP Request Log</h2>
          <p id="requestCount" class="panel-note">0 entries</p>
        </header>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>Subdomain</th>
                <th>Method</th>
                <th>Path</th>
                <th>Status</th>
                <th>Duration</th>
              </tr>
            </thead>
            <tbody id="requestsBody"></tbody>
          </table>
        </div>
      </article>

      <article class="card">
        <header class="panel-head">
          <h2 class="panel-title">Tunnel Output</h2>
          <p id="logCount" class="panel-note">0 lines</p>
        </header>
        <pre id="tunnelLog" class="log">Waiting for activity...</pre>
      </article>
    </section>
  </main>

  <script>
    const el = (id) => document.getElementById(id)

    const refs = {
      modeBadge: el('modeBadge'),
      subdomain: el('subdomain'),
      localPort: el('localPort'),
      webhookMode: el('webhookMode'),
      startBtn: el('startBtn'),
      stopBtn: el('stopBtn'),
      downloadBtn: el('downloadBtn'),
      statusLine: el('statusLine'),
      errorLine: el('errorLine'),
      statTotal: el('statTotal'),
      statOpen: el('statOpen'),
      statR1: el('statR1'),
      statR5: el('statR5'),
      statP50: el('statP50'),
      statP90: el('statP90'),
      requestCount: el('requestCount'),
      requestsBody: el('requestsBody'),
      logCount: el('logCount'),
      tunnelLog: el('tunnelLog'),
    }

    let lastState = null

    function setError(message) {
      refs.errorLine.textContent = message || ''
    }

    function modeBadgeClass(mode) {
      if (mode === 'running') return 'badge run'
      if (mode === 'starting') return 'badge start'
      if (mode === 'error') return 'badge err'
      return 'badge'
    }

    function methodClass(method) {
      const m = (method || '').toLowerCase()
      if (m === 'get') return 'method m-get'
      if (m === 'post') return 'method m-post'
      if (m === 'put') return 'method m-put'
      if (m === 'patch') return 'method m-patch'
      if (m === 'delete') return 'method m-delete'
      return 'method'
    }

    function statusClass(code) {
      if (code < 300) return 'status-pill s2'
      if (code < 400) return 'status-pill s3'
      if (code < 500) return 'status-pill s4'
      return 'status-pill s5'
    }

    function fmt2(n) {
      const num = Number(n || 0)
      return num.toFixed(2)
    }

    function fmtDuration(ms) {
      const num = Number(ms || 0)
      if (num < 1000) return Math.round(num) + 'ms'
      return (num / 1000).toFixed(2) + 's'
    }

    function fmtTime(iso) {
      if (!iso) return ''
      const d = new Date(iso)
      if (Number.isNaN(d.getTime())) return ''
      return d.toLocaleTimeString([], { hour12: false }) + '.' + String(d.getMilliseconds()).padStart(3, '0')
    }

    function renderRequests(state) {
      refs.requestsBody.replaceChildren()
      const rows = (state.requests || []).slice(0, 800)

      for (const req of rows) {
        const tr = document.createElement('tr')

        const timeCell = document.createElement('td')
        timeCell.textContent = fmtTime(req.timestamp)
        tr.appendChild(timeCell)

        const subCell = document.createElement('td')
        subCell.textContent = req.subdomain
        tr.appendChild(subCell)

        const methodCell = document.createElement('td')
        const methodPill = document.createElement('span')
        methodPill.className = methodClass(req.method)
        methodPill.textContent = req.method
        methodCell.appendChild(methodPill)
        tr.appendChild(methodCell)

        const pathCell = document.createElement('td')
        pathCell.textContent = req.path
        pathCell.title = req.path
        tr.appendChild(pathCell)

        const statusCell = document.createElement('td')
        const statusPill = document.createElement('span')
        statusPill.className = statusClass(Number(req.statusCode || 0))
        statusPill.textContent = String(req.statusCode) + ' ' + (req.statusText || '')
        statusCell.appendChild(statusPill)
        tr.appendChild(statusCell)

        const durCell = document.createElement('td')
        durCell.textContent = fmtDuration(req.durationMs)
        tr.appendChild(durCell)

        refs.requestsBody.appendChild(tr)
      }

      refs.requestCount.textContent = String(state.requests ? state.requests.length : 0) + ' entries (latest first)'
    }

    function renderLogs(state) {
      const lines = state.tunnelLogs || []
      refs.logCount.textContent = String(lines.length) + ' lines'
      refs.tunnelLog.textContent = lines.length > 0 ? lines.join('\\n') : 'Waiting for activity...'
    }

    function renderStatusLine(state) {
      const tunnel = state.tunnel || {}
      const target = state.session && state.session.subdomain
        ? 'https://' + state.session.subdomain + '.' + state.config.domain
        : '(not running)'

      const cert = tunnel.certStatus || 'pending'
      const err = tunnel.error ? ' | error: ' + tunnel.error : ''

      refs.statusLine.textContent =
        'Mode: ' + state.mode +
        ' | URL: ' + target +
        ' | TLS: ' + cert +
        ' | Host: ' + state.config.host +
        ' | Local target: ' + state.config.targetHost +
        err

      if (state.config.warning) {
        setError(state.config.warning)
      }
    }

    function render(state) {
      lastState = state

      refs.modeBadge.className = modeBadgeClass(state.mode)
      refs.modeBadge.textContent = state.mode

      refs.startBtn.disabled = state.mode === 'starting' || state.mode === 'running'
      refs.stopBtn.disabled = state.mode === 'idle'

      refs.statTotal.textContent = String(state.stats.totalRequests || 0)
      refs.statOpen.textContent = String(state.stats.openConnections || 0)
      refs.statR1.textContent = fmt2(state.stats.rate1m)
      refs.statR5.textContent = fmt2(state.stats.rate5m)
      refs.statP50.textContent = fmt2(state.stats.p50Ms)
      refs.statP90.textContent = fmt2(state.stats.p90Ms)

      if (state.session && state.session.subdomain) {
        refs.subdomain.value = state.session.subdomain
      }
      if (state.session && state.session.localPort) {
        refs.localPort.value = String(state.session.localPort)
      }
      refs.webhookMode.checked = !!(state.session && state.session.webhookMode)

      renderStatusLine(state)
      renderRequests(state)
      renderLogs(state)
    }

    async function api(path, options) {
      const res = await fetch(path, options)
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        const msg = data && data.error ? data.error : ('request failed (' + res.status + ')')
        throw new Error(msg)
      }
      return data
    }

    async function startTunnel() {
      setError('')
      const payload = {
        subdomain: refs.subdomain.value.trim(),
        localPort: Number(refs.localPort.value),
        webhookMode: refs.webhookMode.checked,
      }
      try {
        refs.startBtn.disabled = true
        await api('/api/start', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        })
      } catch (err) {
        setError(err.message || String(err))
      } finally {
        refs.startBtn.disabled = false
      }
    }

    async function stopTunnel() {
      setError('')
      try {
        refs.stopBtn.disabled = true
        await api('/api/stop', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
        })
      } catch (err) {
        setError(err.message || String(err))
      } finally {
        refs.stopBtn.disabled = false
      }
    }

    function downloadSnapshot() {
      if (!lastState) return
      const blob = new Blob([JSON.stringify(lastState, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'pgrok-snapshot-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json'
      a.click()
      URL.revokeObjectURL(url)
    }

    async function loadInitialState() {
      try {
        const state = await api('/api/state', { method: 'GET' })
        render(state)
      } catch (err) {
        setError(err.message || String(err))
      }
    }

    function connectEvents() {
      const es = new EventSource('/api/events')
      es.addEventListener('state', (event) => {
        try {
          const state = JSON.parse(event.data)
          setError('')
          render(state)
        } catch {
          setError('Failed to parse event stream payload')
        }
      })

      es.onerror = () => {
        setError('Live stream disconnected. Reconnecting...')
      }
    }

    refs.startBtn.addEventListener('click', startTunnel)
    refs.stopBtn.addEventListener('click', stopTunnel)
    refs.downloadBtn.addEventListener('click', downloadSnapshot)

    loadInitialState()
    connectEvents()
  </script>
</body>
</html>`
}

export async function startWebGui(options: WebGuiOptions = {}): Promise<void> {
  let configWarning: string | null = null
  let configSource: "file" | "env" | "missing" = "file"
  let config: PgrokConfig

  try {
    config = loadConfig()
    configSource = "file"
  } catch (err: any) {
    const host = process.env.PGROK_HOST?.trim() || ""
    const domain = process.env.PGROK_DOMAIN?.trim() || ""
    const user = process.env.PGROK_USER?.trim() || "pgrok"
    const rawKey = process.env.PGROK_SSH_KEY?.trim()
    const sshKey = rawKey?.replace(/^~/, homedir())

    if (host && domain) {
      config = {
        host,
        domain,
        user,
        sshKey: sshKey && existsSync(sshKey) ? sshKey : undefined,
      }
      configSource = "env"
      configWarning =
        "Using PGROK_* environment variables because ~/.pgrok/config is missing."
    } else {
      config = {
        host: "",
        domain: "",
        user,
        sshKey: sshKey && existsSync(sshKey) ? sshKey : undefined,
      }
      configSource = "missing"
      configWarning =
        err?.message ??
        "Config not found. Create ~/.pgrok/config or set PGROK_HOST and PGROK_DOMAIN."
    }
  }
  const targetHost = process.env.PGROK_TARGET_HOST?.trim() || "localhost"

  const preferredPort = options.port ?? 4060
  if (!validatePort(preferredPort)) {
    throw new Error(`Invalid UI port '${preferredPort}'. Must be 1-65535.`)
  }

  // Reuse the proxy port probe helper to avoid collisions.
  const uiPort = findProxyPort(preferredPort)

  let mode: UiMode = "idle"
  let sessionMeta: SessionMeta = initialSessionMeta()
  let tunnelState: TunnelState = initialTunnelState()
  let requests: RequestLogEntry[] = []
  let tunnelLogs: string[] = []
  let requestId = 0
  let active: ActiveSession | null = null

  const clients = new Map<number, ReadableStreamDefaultController<Uint8Array>>()
  let nextClientId = 0
  let queuedBroadcast: ReturnType<typeof setTimeout> | null = null

  const getStats = (): ConnectionStats => {
    if (!active) return EMPTY_STATS
    return active.stats.get()
  }

  const snapshot = (): DashboardState => ({
    mode,
    session: sessionMeta,
    tunnel: tunnelState,
    stats: getStats(),
    requests,
    tunnelLogs,
    config: {
      host: config.host,
      domain: config.domain,
      user: config.user,
      targetHost,
      source: configSource,
      warning: configWarning,
    },
    updatedAt: new Date().toISOString(),
  })

  const broadcastNow = () => {
    const payload = `event: state\ndata: ${JSON.stringify(snapshot())}\n\n`
    for (const [id, controller] of clients) {
      try {
        controller.enqueue(encoder.encode(payload))
      } catch {
        clients.delete(id)
      }
    }
  }

  const broadcastSoon = () => {
    if (queuedBroadcast) return
    queuedBroadcast = setTimeout(() => {
      queuedBroadcast = null
      broadcastNow()
    }, BROADCAST_DEBOUNCE_MS)
  }

  const pushTunnelLog = (line: string) => {
    const stamped = `${new Date().toISOString()} ${line}`
    tunnelLogs = [stamped, ...tunnelLogs]
    if (tunnelLogs.length > MAX_TUNNEL_LOGS) {
      tunnelLogs = tunnelLogs.slice(0, MAX_TUNNEL_LOGS)
    }
    broadcastSoon()
  }

  const pushRequest = (session: ActiveSession, req: HttpRequest) => {
    session.stats.recordRequest(req.durationMs)

    requests = [
      {
        id: ++requestId,
        sessionId: session.id,
        subdomain: session.subdomain,
        timestamp: req.timestamp.toISOString(),
        method: req.method,
        path: req.path,
        statusCode: req.statusCode,
        statusText: req.statusText,
        durationMs: req.durationMs,
      },
      ...requests,
    ]

    if (requests.length > MAX_REQUESTS) {
      requests = requests.slice(0, MAX_REQUESTS)
    }

    broadcastSoon()
  }

  const clearSessionState = () => {
    active = null
    mode = "idle"
    sessionMeta = initialSessionMeta()
    tunnelState = initialTunnelState()
  }

  const startSession = (payload: {
    subdomain: string
    localPort: number
    webhookMode: boolean
  }): { ok: boolean; error?: string } => {
    if (active) {
      return { ok: false, error: "A tunnel is already running. Stop it first." }
    }

    if (!config.host || !config.domain) {
      return {
        ok: false,
        error:
          "pgrok config missing. Create ~/.pgrok/config (PGROK_HOST + PGROK_DOMAIN) or set PGROK_HOST/PGROK_DOMAIN env vars.",
      }
    }

    const subdomain = payload.subdomain.trim().toLowerCase()
    const localPort = payload.localPort
    const webhookMode = payload.webhookMode

    if (!validateSubdomain(subdomain)) {
      return {
        ok: false,
        error:
          "Invalid subdomain. Use lowercase letters, numbers, and hyphens (1-63 chars).",
      }
    }

    if (!validatePort(localPort)) {
      return { ok: false, error: "Invalid local port. Must be 1-65535." }
    }

    const proxyPort = findProxyPort(localPort + 10000)
    const id = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
    const startedAt = new Date().toISOString()

    const stats = new StatsTracker()

    let proxy: ProxyHandle | null = null
    let tunnel: TunnelHandle | null = null
    try {
      proxy = startProxy(
        proxyPort,
        localPort,
        (req) => {
          if (!active || active.id !== id) return
          pushRequest(active, req)
        },
        {
          rewriteHostHeader: !webhookMode,
          targetHost,
        }
      )
      tunnel = spawnTunnel(config, subdomain, proxyPort)
    } catch (err: any) {
      try {
        proxy?.stop()
      } catch {
        // already stopped
      }
      return {
        ok: false,
        error: `Failed to start tunnel: ${err?.message ?? "unknown error"}`,
      }
    }

    if (!proxy || !tunnel) {
      return { ok: false, error: "Failed to initialize proxy/tunnel." }
    }

    const session: ActiveSession = {
      id,
      subdomain,
      localPort,
      proxyPort,
      webhookMode,
      startedAt,
      stats,
      proxy,
      tunnel,
      closed: false,
    }

    active = session
    mode = "starting"
    sessionMeta = {
      subdomain,
      localPort,
      proxyPort,
      webhookMode,
      startedAt,
    }
    tunnelState = initialTunnelState()

    pushTunnelLog(
      `[session:${id}] starting https://${subdomain}.${config.domain} -> ${targetHost}:${localPort} (proxy:${proxyPort}) webhookMode=${webhookMode}`
    )
    broadcastNow()

    tunnel.onLine((line) => {
      if (session.closed) return

      pushTunnelLog(`[session:${id}] ${line}`)

      tunnelState = parseTunnelMessage(line, tunnelState)
      if (tunnelState.status === "online") {
        mode = "running"
      } else if (tunnelState.status === "error") {
        mode = "error"
      }
      broadcastSoon()
    })

    tunnel.process.exited.then((code) => {
      if (session.closed) return
      session.closed = true

      try {
        session.proxy.stop()
      } catch {
        // already stopped
      }

      pushTunnelLog(`[session:${id}] ssh exited with code ${code}`)

      if (active && active.id === id) {
        active = null

        if (code === 0) {
          mode = "idle"
          sessionMeta = initialSessionMeta()
          tunnelState = initialTunnelState()
        } else {
          mode = "error"
          tunnelState = {
            ...tunnelState,
            status: "error",
            error: `SSH connection lost (exit code ${code})`,
          }
        }
      }

      broadcastNow()
    })

    return { ok: true }
  }

  const stopSession = (): { ok: boolean; error?: string } => {
    if (!active) {
      return { ok: false, error: "No active tunnel." }
    }

    const session = active
    session.closed = true

    pushTunnelLog(`[session:${session.id}] stopped by user`)

    try {
      session.tunnel.kill()
    } catch {
      // already dead
    }

    try {
      session.proxy.stop()
    } catch {
      // already stopped
    }

    clearSessionState()
    broadcastNow()
    return { ok: true }
  }

  const app = Bun.serve({
    port: uiPort,
    // Keep SSE connections stable; Bun's default idle timeout is too short.
    idleTimeout: HTTP_IDLE_TIMEOUT_SECONDS,
    async fetch(req) {
      const url = new URL(req.url)

      if (url.pathname === "/") {
        return new Response(renderHtml(uiPort), {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
          },
        })
      }

      if (url.pathname === "/favicon.ico") {
        return new Response(null, { status: 204 })
      }

      if (url.pathname === "/api/state" && req.method === "GET") {
        return jsonResponse(snapshot())
      }

      if (url.pathname === "/api/start" && req.method === "POST") {
        let body: unknown
        try {
          body = await req.json()
        } catch {
          return jsonResponse({ error: "Invalid JSON body." }, 400)
        }

        if (!body || typeof body !== "object") {
          return jsonResponse({ error: "Body must be a JSON object." }, 400)
        }

        const input = body as Record<string, unknown>

        const subdomain =
          typeof input.subdomain === "string" ? input.subdomain : ""
        const localPort =
          typeof input.localPort === "number"
            ? input.localPort
            : Number(input.localPort)
        const webhookMode = Boolean(input.webhookMode)

        const result = startSession({ subdomain, localPort, webhookMode })
        if (!result.ok) {
          return jsonResponse({ error: result.error ?? "Failed to start." }, 400)
        }

        return jsonResponse({ ok: true, state: snapshot() })
      }

      if (url.pathname === "/api/stop" && req.method === "POST") {
        const result = stopSession()
        if (!result.ok) {
          return jsonResponse({ error: result.error ?? "Failed to stop." }, 400)
        }
        return jsonResponse({ ok: true, state: snapshot() })
      }

      if (url.pathname === "/api/events" && req.method === "GET") {
        const id = ++nextClientId
        let keepalive: ReturnType<typeof setInterval> | null = null

        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            clients.set(id, controller)

            const firstPayload = `event: state\ndata: ${JSON.stringify(snapshot())}\n\n`
            controller.enqueue(encoder.encode(firstPayload))

            keepalive = setInterval(() => {
              try {
                controller.enqueue(encoder.encode(`: keepalive\n\n`))
              } catch {
                clients.delete(id)
                if (keepalive) {
                  clearInterval(keepalive)
                  keepalive = null
                }
              }
            }, SSE_KEEPALIVE_MS)
          },
          cancel() {
            clients.delete(id)
            if (keepalive) {
              clearInterval(keepalive)
              keepalive = null
            }
          },
        })

        return new Response(stream, {
          headers: {
            "content-type": "text/event-stream",
            "cache-control": "no-cache, no-transform",
            connection: "keep-alive",
            "x-accel-buffering": "no",
          },
        })
      }

      return jsonResponse({ error: "Not found" }, 404)
    },
  })

  console.log(`pgrok web console running at http://localhost:${app.port}`)
  console.log(
    `Configured target domain: *.${config.domain} (server host: ${config.host})`
  )
  console.log(`Local upstream target host: ${targetHost}`)
  if (configWarning) {
    console.log(`Config warning: ${configWarning}`)
  }
  console.log(`Open the URL above in your browser to start and monitor tunnels.`)
}
