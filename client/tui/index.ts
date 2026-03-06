#!/usr/bin/env bun
/**
 * pgrok — Expose local ports to the internet via SSH tunnels.
 *
 * Usage:
 *   pgrok <subdomain> <local-port>
 *   pgrok --web
 */

import { writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { loadConfig } from "./src/config"
import {
  spawnTunnel,
  parseTunnelMessage,
  initialTunnelState,
  type TunnelState,
} from "./src/tunnel"
import { startProxy, findProxyPort } from "./src/proxy"
import { StatsTracker } from "./src/stats"
import { createApp } from "./src/app"
import { startWebGui } from "./src/web"

const LOG_FILE = join(tmpdir(), "pgrok-debug.log")
const VERSION = "0.1.0"

interface ParsedArgs {
  printLogs: boolean
  webhookMode: boolean
  webMode: boolean
  help: boolean
  version: boolean
  uiPort?: number
  positional: string[]
}

function parseArgs(rawArgs: string[]): ParsedArgs {
  let printLogs = false
  let webhookMode = false
  let webMode = false
  let help = false
  let version = false
  let uiPort: number | undefined
  const positional: string[] = []

  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i]

    switch (arg) {
      case "--print-logs":
      case "--debug":
        printLogs = true
        break
      case "--webhook":
        webhookMode = true
        break
      case "--web":
        webMode = true
        break
      case "--ui-port": {
        const value = rawArgs[i + 1]
        if (!value || value.startsWith("-")) {
          throw new Error("--ui-port requires a numeric value")
        }
        const parsed = parseInt(value, 10)
        if (isNaN(parsed) || parsed < 1 || parsed > 65535) {
          throw new Error(`Invalid --ui-port value '${value}'. Must be 1-65535.`)
        }
        uiPort = parsed
        i++
        break
      }
      case "--help":
      case "-h":
        help = true
        break
      case "--version":
      case "-v":
        version = true
        break
      default:
        if (arg.startsWith("-")) {
          throw new Error(`Unknown option '${arg}'. Use --help for usage.`)
        }
        positional.push(arg)
    }
  }

  return {
    printLogs,
    webhookMode,
    webMode,
    help,
    version,
    uiPort,
    positional,
  }
}

function printHelp(exitCode = 0): never {
  console.log(`pgrok v${VERSION} — Expose local ports to the internet

Usage:
  pgrok <subdomain> <local-port> [options]
  pgrok --web [--ui-port 4060]

Options:
  --print-logs    Print raw tunnel logs on exit (for debugging)
  --debug         Alias for --print-logs
  --webhook       Preserve original Host header (recommended for webhook signatures)
  --web           Launch browser-based Web Console
  --ui-port       Port for Web Console (default: 4060)
  --version, -v   Show version
  --help, -h      Show this help

Examples:
  pgrok myapp 4000
  pgrok stripe 3000 --webhook
  pgrok --web

Configuration:
  Create ~/.pgrok/config with:
    PGROK_HOST=your-vps-ip-or-hostname
    PGROK_DOMAIN=yourdomain.com
    PGROK_USER=pgrok
    PGROK_SSH_KEY=~/.ssh/id_ed25519`)
  process.exit(exitCode)
}

async function main(): Promise<void> {
  let args: ParsedArgs
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (err: any) {
    console.error(`Error: ${err.message}`)
    process.exit(1)
  }

  if (args.version) {
    console.log(`pgrok v${VERSION}`)
    process.exit(0)
  }

  if (args.help || (!args.webMode && args.positional.length < 2)) {
    printHelp(args.help ? 0 : 1)
  }

  if (args.webMode) {
    if (args.positional.length > 0) {
      console.error("Error: --web mode does not take positional args. Use pgrok --web")
      process.exit(1)
    }

    try {
      await startWebGui({ port: args.uiPort })
    } catch (err: any) {
      console.error(`Error: ${err.message}`)
      process.exit(1)
    }

    // Keep process alive while Bun.serve handles the web UI.
    await new Promise(() => {})
    return
  }

  const subdomain = args.positional[0].toLowerCase()
  const localPort = parseInt(args.positional[1], 10)

  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(subdomain)) {
    console.error(
      `Error: Invalid subdomain '${subdomain}'. Must be lowercase alphanumeric and hyphens, 1-63 characters.`
    )
    process.exit(1)
  }

  if (isNaN(localPort) || localPort < 1 || localPort > 65535) {
    console.error(`Error: Invalid port '${args.positional[1]}'. Must be 1-65535.`)
    process.exit(1)
  }

  let config
  try {
    config = loadConfig()
  } catch (err: any) {
    console.error(`Error: ${err.message}`)
    process.exit(1)
  }
  const targetHost = process.env.PGROK_TARGET_HOST?.trim() || "localhost"

  const app = await createApp()
  const { renderer, session, connections, requests } = app

  let tunnelState: TunnelState = initialTunnelState()
  session.update(tunnelState, localPort)

  const stats = new StatsTracker()
  const logs: string[] = []

  const proxyPort = findProxyPort(localPort + 10000)
  const proxy = startProxy(
    proxyPort,
    localPort,
    (req) => {
      stats.recordRequest(req.durationMs)
      requests.addRequest(req)
      connections.update(stats.get())
    },
    {
      rewriteHostHeader: !args.webhookMode,
      targetHost,
    }
  )

  logs.push(
    `[init] config: host=${config.host} domain=${config.domain} user=${config.user} sshKey=${config.sshKey ?? "none"}`
  )
  logs.push(
    `[init] subdomain=${subdomain} localPort=${localPort} proxyPort=${proxyPort}`
  )
  logs.push(`[init] targetHost=${targetHost}`)
  logs.push(`[init] webhookMode=${args.webhookMode}`)

  const tunnel = spawnTunnel(config, subdomain, proxyPort)
  logs.push(`[init] SSH process spawned, pid=${tunnel.process.pid}`)

  tunnel.onLine((line) => {
    logs.push(`[tunnel] ${line}`)
    tunnelState = parseTunnelMessage(line, tunnelState)
    session.update(tunnelState, localPort)
  })

  tunnel.process.exited.then((code) => {
    logs.push(`[tunnel] SSH process exited with code ${code}`)
    tunnelState = {
      ...tunnelState,
      status: "error",
      error: `SSH connection lost (exit code ${code})`,
    }
    session.update(tunnelState, localPort)
  })

  const statsInterval = setInterval(() => {
    connections.update(stats.get())
  }, 1000)

  renderer.keyInput.on("keypress", (key) => {
    if (key.ctrl && key.name === "c") {
      cleanup()
    }
  })

  function cleanup() {
    clearInterval(statsInterval)
    tunnel.kill()
    proxy.stop()
    app.destroy()

    if (args.printLogs) {
      const logLines = [
        "--- pgrok debug logs ---",
        `Timestamp: ${new Date().toISOString()}`,
        `Tunnel state: ${JSON.stringify(tunnelState, null, 2)}`,
        `Proxy port: ${proxyPort}`,
        `Total log lines: ${logs.length}`,
        "",
        ...(logs.length === 0 ? ["(no output received from SSH tunnel)"] : logs),
        "--- end logs ---",
      ]
      const logContent = logLines.join("\n")

      writeFileSync(LOG_FILE, logContent + "\n")
      process.stdout.write(logContent + "\n")
      console.error(`\nDebug logs written to: ${LOG_FILE}`)
    }

    process.exit(0)
  }

  process.on("SIGINT", cleanup)
  process.on("SIGTERM", cleanup)
}

await main()
