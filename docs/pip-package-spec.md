# Engineering Spec: Pip-Installable pgrok Client

Date: 2026-03-05
Status: Draft

## Goal

Ship a `pip install pgrok` workflow for the core personal-tunnel use case
without changing the existing server contract.

## Non-Goals

- Replacing the Caddy + SSH server design.
- Reworking the VPS setup flow in the first pass.
- Porting the Bun TUI, Bun web console, and Electron wrapper into the first
  PyPI release unless core CLI parity is already complete.

## Decision

Build a native Python client package for the core tunnel path instead of
wrapping the Bun binary.

Reasoning:

- The server-side control path is already Python.
- A pip package should be installable and runnable without Bun.
- Wrapping a Bun-native binary would still leave packaging, platform builds, and
  runtime debugging tied to Bun.
- The current client/runtime surface is small enough to reimplement cleanly.

## Required User-Facing Behavior

The first Python package release must preserve these behaviors:

- `pgrok <subdomain> <local-port>`
- `pgrok <subdomain> <local-port> --webhook`
- `--print-logs` or equivalent debug output
- `~/.pgrok/config` compatibility
- Current SSH server contract:
  - reverse tunnel to deterministic remote port
  - remote command `/usr/local/bin/pgrok-tunnel <subdomain> <port>`
  - stdout/stderr message parsing for tunnel state
- HTTP proxying with streaming responses
- WebSocket proxying with header and subprotocol forwarding

## Proposed Package Layout

```text
pyproject.toml
src/pgrok/__init__.py
src/pgrok/cli.py
src/pgrok/config.py
src/pgrok/models.py
src/pgrok/port_hash.py
src/pgrok/proxy.py
src/pgrok/tunnel.py
tests/test_config.py
tests/test_port_hash.py
tests/test_tunnel_messages.py
tests/test_proxy_http.py
tests/test_proxy_websocket.py
tests/test_cli_smoke.py
```

## Technical Design

### CLI

- Use `argparse` to avoid pulling in framework dependencies.
- Install a `console_scripts` entry point named `pgrok`.
- Keep command syntax aligned with the current Bun CLI for an easy migration.

### Config

- Keep reading `~/.pgrok/config`.
- Support:
  - `PGROK_HOST`
  - `PGROK_DOMAIN`
  - `PGROK_USER`
  - `PGROK_SSH_KEY`
  - `PGROK_TARGET_HOST`
- Validate subdomain and port in Python before starting the tunnel.

### Deterministic Port Mapping

- Reimplement the current shell-based `cksum` mapping in Python.
- Preserve the exact existing mapping:
  - `remote_port = 10000 + (hash(subdomain) % 50000)`
- Add golden tests using values captured from the current implementation.
- Do not change the mapping in the first release; stale-route overwrite behavior
  depends on stable subdomain-to-port selection.

### HTTP + WebSocket Proxy

- Use `aiohttp` for the local proxy server.
- Requirements:
  - forward all HTTP methods, headers, and bodies
  - strip hop-by-hop headers
  - rewrite or preserve Host based on `--webhook`
  - stream upstream responses without buffering the full body
  - proxy WebSockets bidirectionally
  - forward WebSocket headers and negotiated subprotocols
  - return a 502 when the local service is unavailable
- Record minimal request metadata so logs and future UI surfaces have a stable
  event format.

### SSH Tunnel Manager

- Use `asyncio.create_subprocess_exec()` to launch `ssh`.
- Keep the current SSH options unless testing shows a required change.
- Parse stdout/stderr line-by-line and map them into tunnel state events.
- Keep the remote command contract unchanged so the existing VPS install keeps
  working.
- Document the system dependency on OpenSSH (`ssh`) explicitly.

### Logging

- Preserve the current debug log concept.
- Write logs to a stable temp file path and optionally echo them on exit.
- Separate structured events from human-readable log lines where practical.

## Phased Delivery Plan

### Phase 0: Freeze Current Behavior

- [ ] Capture test vectors for the current port mapping.
- [ ] Capture expected tunnel-state transitions from current server output.
- [ ] Reproduce and then fix the current WebSocket header forwarding bug.

### Phase 1: Package Skeleton

- [ ] Add `pyproject.toml`.
- [ ] Add package metadata, classifiers, and Python version requirement.
- [ ] Add `src/pgrok/` package structure.
- [ ] Add `pytest` configuration and base CI command.

### Phase 2: Core Client Port

- [ ] Implement config loading.
- [ ] Implement deterministic port mapping.
- [ ] Implement tunnel message parsing.
- [ ] Implement SSH subprocess management.
- [ ] Implement HTTP proxying.
- [ ] Implement WebSocket proxying.
- [ ] Implement CLI parity for the core tunnel command.

### Phase 3: Validation

- [ ] Add unit tests for config, parsing, and hashing.
- [ ] Add integration tests for HTTP, SSE, and WebSocket proxying.
- [ ] Add a smoke test that verifies the SSH command line built by the client.
- [ ] Run smoke tests on macOS and Linux.

### Phase 4: Release

- [ ] Publish an alpha build to TestPyPI.
- [ ] Test install with `pipx install` and `pip install`.
- [ ] Update README with pip-based setup.
- [ ] Update `install.sh` and `setup.sh` to prefer the pip package for client
      installation or clearly document the split between Bun and Python clients.

## Acceptance Criteria

- `pip install pgrok` installs a working `pgrok` command.
- The Python client works with the current server-side scripts unchanged.
- `--webhook` preserves Host for both HTTP and WebSocket traffic.
- Cookie-, authorization-, and origin-dependent WebSocket apps work.
- No Bun dependency remains for the core CLI install path.
- The port mapping matches the existing implementation.
- The package passes automated tests in CI.

## Risks and Mitigations

### Risk: Port mapping drift

- Mitigation: freeze current outputs in tests before replacing the hash logic.

### Risk: Streaming behavior changes

- Mitigation: integration-test chunked HTTP responses and SSE explicitly.

### Risk: WebSocket regressions

- Mitigation: add handshake tests for cookies, auth, origin, and subprotocols.

### Risk: Scope creep from UI parity

- Mitigation: ship the CLI first and defer TUI/web console parity to a later
  milestone.

## Open Questions

- Should the first PyPI release include any local browser UI, or should it ship
  as a CLI-only package?
- Does the project want to keep the Bun client as a parallel power-user build,
  or fully replace it once the Python client reaches parity?
