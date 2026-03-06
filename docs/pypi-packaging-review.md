# pgrok Review And Packaging Report

Date: 2026-03-05

## Scope

This review covered:

- the Bun/TypeScript client in `client/tui`
- the Python server helpers in `server/`
- the install/bootstrap flow in `install.sh` and `setup.sh`
- the repo's readiness for a PyPI release

## Executive summary

`pgrok` is not currently a Python package. The client users install today is a Bun-compiled binary built from `client/tui`, while the server-side control plane is implemented in standalone Python scripts. That split is workable for a personal project, but it is not a direct PyPI story.

The main correctness risk in the current implementation is the WebSocket proxy path. The code claims header-forwarding parity with ngrok, but the upstream WebSocket handshake currently drops the forwarded headers it collects. That breaks authenticated or origin-sensitive WebSocket apps and needs to be fixed before packaging work proceeds.

The second major issue is distribution architecture. A PyPI package can wrap prebuilt Bun binaries, but that adds per-platform wheel management, weakens source-distribution support, and keeps the core client coupled to a non-Python runtime. A Python-native client implementation is the cleaner long-term direction if PyPI is the real target.

The server-side path also has two concrete deployment hazards today: the Caddy route patch flow can drop other routes after a transient read failure, and `server/setup-vps.sh` still describes an older Cloudflare/manual-domain-substitution setup that no longer matches the documented architecture.

## Findings

### P1: WebSocket handshake headers are collected but never forwarded upstream

- File: `client/tui/src/proxy.ts:99-139`, `client/tui/src/proxy.ts:240-246`
- Impact: WebSocket apps that depend on cookies, bearer auth, `Origin`, or preserved `Host` will fail or behave differently from direct local access.
- Detail: `fwdHeaders` is built from the incoming upgrade request and stored on `WsData.headers`, but the actual upstream socket is opened with `new WebSocket(upstreamUrl, protocols)` and does not use `data.headers` at all.
- Why it matters for packaging: this is a correctness bug in the core proxy path. Shipping a package before fixing it would freeze in behavior that users will interpret as tunnel unreliability.

### P2: Pre-open WebSocket buffering is unbounded

- File: `client/tui/src/proxy.ts:248-252`, `client/tui/src/proxy.ts:305-320`
- Impact: a client can keep sending frames before the upstream socket opens, causing unbounded memory growth if the upstream is slow or permanently failing.
- Detail: queued frames are appended to `state.queue` without any size or count limit and are only cleared on successful upstream open.
- Why it matters for packaging: once the project is pip-installable, the blast radius gets bigger because the tool becomes easier to deploy in more environments.

### P2: `setup.sh --rebuild` executes config as shell code

- File: `setup.sh:343-355`
- Impact: if `~/.pgrok/config` is edited manually or tampered with, rebuild mode can execute arbitrary shell content instead of just reading config values.
- Detail: rebuild mode directly runs `source "$CONFIG_FILE"` against a file that contains user-controlled values.
- Why it matters for packaging: a PyPI distribution should not normalize unsafe config loading in its install/rebuild path.

### P1: `pgrok-tunnel` can overwrite the full Caddy route list after a transient read failure

- File: `server/pgrok-tunnel:98-149`
- Impact: an active tunnel can delete other routes if `GET /config/apps/http/servers/srv0/routes` fails transiently but the later `PATCH` succeeds.
- Detail: `_get_routes()` collapses every exception to `[]`, and `add_route()` then appends only the current tunnel route and writes that full array back.
- Why it matters for packaging: once distribution broadens, operational safety matters as much as client ergonomics. This is a route-lifecycle correctness bug.

### P1: `server/setup-vps.sh` no longer matches the supported server architecture

- File: `server/setup-vps.sh:59-63`, `server/setup-vps.sh:115-120`
- Impact: users following this script will install an unspecialized `pgrok-tunnel`, skip `pgrok-ask`, and be told to configure an outdated Cloudflare/manual substitution flow.
- Detail: the script copies `pgrok-tunnel` without domain substitution, never installs the on-demand TLS approval service, and prints stale post-install instructions.
- Why it matters for packaging: a package milestone needs one authoritative server bootstrap path, not two conflicting ones.

### P3: The current client delivery model is not PyPI-ready

- File: `client/tui/package.json:1-15`, `install.sh:71-83`, `README.md:282-288`
- Impact: the project cannot be published as a conventional Python package without either a client rewrite or a binary-wrapper release strategy.
- Detail:
  - there is no `pyproject.toml`, `setup.cfg`, or Python package layout for the client
  - the current install flow clones the repo, installs Bun, compiles a binary, and copies it to `/usr/local/bin`
  - the documented verification path is type-check only; there is no automated test suite for the proxy or server lifecycle
- Why it matters for packaging: this is the main engineering scope driver for the next milestone.

## Additional risks to track

- `install.sh:72-79` falls back from failed `git pull --ff-only` to `git fetch --all` and then still executes the local checkout, which can hide stale installer state.
- `setup.sh:263-290` edits `/etc/ssh/sshd_config` in place and restarts sshd without a config validation step such as `sshd -t`.
- `setup.sh:223-236` and `server/pgrok-ask.service:7-8` depend on `sed`-baked runtime config, which is awkward to model in package-managed installs.

## Packaging blockers

1. The user-facing client is Bun-specific (`Bun.serve`, `Bun.spawn`, Bun WebSocket APIs).
2. There is no Python packaging metadata or release pipeline.
3. The CLI logic, proxy runtime, web UI, and install flow are tightly coupled.
4. The repo contains conflicting server bootstrap paths (`setup.sh server` vs. `server/setup-vps.sh`).
5. There are no integration tests for the most failure-prone behaviors:
   - HTTP proxy header rewriting
   - WebSocket proxying
   - SSH tunnel startup/shutdown
   - server route cleanup

## Verification run

The following checks were run successfully during review:

- `cd client/tui && bun run tsc --noEmit`
- `python3 -m py_compile server/pgrok-tunnel server/pgrok-ask`
- `bash -n setup.sh install.sh server/setup-vps.sh`

What is missing:

- no unit tests
- no integration tests
- no package build validation

## Recommendation

Use a Python-native client as the target architecture for the PyPI milestone.

Short-term wrapper wheels around Bun binaries are possible, but they create a release matrix problem without removing the core runtime dependency. If the goal is a real `pipx install pgrok` experience, the clean path is:

1. fix the current proxy bugs
2. define a reduced v1 scope for the package
3. reimplement the client runtime behind a Python package boundary
4. keep exactly one supported server bootstrap flow until the client package is stable

The engineering spec in [docs/pypi-packaging-spec.md](./pypi-packaging-spec.md) turns that recommendation into phased work.
