# Engineering Spec: PyPI Packaging For pgrok

Date: 2026-03-05

## Problem statement

The current `pgrok` client is a Bun/TypeScript application compiled into a binary during setup. That works for local installs, but it does not provide a conventional Python package experience. The user goal is to install and run a personal ngrok alternative through `pip` or `pipx`.

## Decision

Recommend a Python-native client package for the first PyPI release.

Do not treat the current Bun client as the package artifact. A Python wrapper around Bun binaries can be an emergency bridge, but it should not be the primary plan unless time-to-market matters more than maintainability.

## Goals

- Ship a `pgrok` package installable with `pipx install pgrok`
- Preserve the current product value:
  - deterministic subdomain-to-port mapping
  - SSH reverse tunnel transport
  - local HTTP reverse proxy
  - local WebSocket reverse proxy
  - config file support
- Keep the server bootstrap workable for existing users
- Reduce bootstrap drift so there is one supported server setup path
- Add enough automated test coverage to trust releases

## Non-goals for v1

- replacing the server-side Caddy architecture
- shipping the Electron desktop app through PyPI
- solving multi-user tenancy
- reproducing the full browser dashboard if it slows the package milestone

## Recommended v1 scope

Ship a CLI-first client package with:

- `pgrok <subdomain> <local-port>`
- `--webhook`
- config loading from `~/.pgrok/config`
- HTTP proxying
- WebSocket proxying
- useful diagnostics such as `--version`, `--help`, and a basic `doctor` command

Keep these out of the first package milestone unless they are cheap:

- browser dashboard
- TUI dashboard
- desktop integration

## Architecture

### Package layout

```text
src/pgrok/
  __init__.py
  cli.py
  config.py
  hashing.py
  tunnel.py
  proxy.py
  doctor.py
  server/
    ask.py
    tunnel.py
```

### Runtime choices

- CLI: `argparse` or `typer`
- Process control: `asyncio.create_subprocess_exec`
- HTTP + WebSocket proxy: `aiohttp` is the simplest single-stack fit
- Packaging backend: `hatchling` or `setuptools`
- Test runner: `pytest`

## Behavioral requirements

### Config

- Continue supporting `~/.pgrok/config`
- Parse config as data, not as shell
- Support environment variable overrides where useful

### Deterministic remote port

- Reimplement the current `cksum`-compatible hashing in Python so the same subdomain maps to the same port without shelling out
- Add compatibility tests against known subdomain fixtures

### Tunnel lifecycle

- Spawn SSH with explicit args rather than shell composition
- Preserve current keepalive behavior
- Surface stderr/stdout events cleanly to the CLI
- Ensure shutdown is testable and predictable

### Server helper packaging

- Keep one source of truth for server installation
- Stop baking domain/runtime settings into installed scripts with `sed`
- Decide whether v1 keeps `setup.sh server` outside the package or exposes server helpers as Python entry points
- Treat systemd units and template files as package resources if they become package-managed

### HTTP proxy

- Preserve current host-rewrite and webhook modes
- Preserve streaming responses and SSE behavior
- Preserve proxy headers intentionally

### WebSocket proxy

- Forward handshake headers intentionally
- Support subprotocol negotiation
- Bound pre-open buffering or reject frames before upstream readiness
- Add integration tests for:
  - cookie-based auth
  - `Origin`-checked upstreams
  - subprotocol passthrough
  - upstream failure behavior

## Delivery options

### Option A: Python wrapper around Bun binaries

Pros:

- fastest path to a package name on PyPI
- low initial rewrite cost

Cons:

- per-platform wheel management
- weak or no sdist story
- Bun remains a hidden runtime dependency
- current proxy bugs still need fixing first

Recommendation: only use this if the goal is a short-lived bridge release.

### Option B: Python-native client

Pros:

- clean `pip`/`pipx` install story
- easier testing and maintenance
- source distribution becomes straightforward
- aligns the client with the existing Python server helpers

Cons:

- more up-front engineering work

Recommendation: preferred path.

## Milestones

### Milestone 0: Stabilize current behavior

- Fix WebSocket handshake header forwarding
- Bound the pre-open WebSocket queue
- Remove shell `source` usage from rebuild config loading
- Make Caddy route reads fail closed instead of overwriting the route list on read failure
- Remove or replace the stale `server/setup-vps.sh` path
- Add integration tests around the current behavior

Exit criteria:

- documented proxy semantics
- passing HTTP and WebSocket integration tests

### Milestone 1: Create package skeleton

- Add `pyproject.toml`
- Create `src/pgrok/`
- Add Python CLI entry point
- Port config parsing and subdomain validation
- Port deterministic remote-port hashing

Exit criteria:

- `python -m build` succeeds
- `pipx install .` produces a working `pgrok --help`

### Milestone 2: Port runtime core

- Port SSH orchestration
- Port HTTP proxy
- Port WebSocket proxy
- Preserve existing CLI UX where practical

Exit criteria:

- local end-to-end tunnel works through the Python client
- parity tests pass for HTTP and WebSocket proxying

### Milestone 3: Release readiness

- Add CI for lint, tests, and build
- Publish to TestPyPI
- Validate install on supported platforms
- Update README install docs

Exit criteria:

- tested `pipx install pgrok` flow
- release checklist written and repeatable

## Testing plan

### Unit tests

- config parsing
- subdomain validation
- deterministic port hashing
- tunnel message parsing

### Integration tests

- HTTP proxy preserves method/path/query/body
- webhook mode preserves `Host`
- default mode rewrites `Host`
- WebSocket cookies and auth headers reach upstream
- WebSocket subprotocol selection passes through
- SSH command generation matches expected flags
- Caddy route patching preserves unrelated routes on API failure

### Release validation

- build sdist and wheel
- install from wheel in clean venv
- install with `pipx`

## Documentation changes

- Replace Bun-first install steps with PyPI client installation
- Keep VPS bootstrap as a separate documented step
- Document migration from legacy Bun installs
- Document supported platforms and Python versions

## Risks

- exact `cksum` compatibility needs to be preserved to avoid unexpected port remapping
- WebSocket behavior differences between Bun and Python stacks need explicit integration coverage
- server bootstrap drift can create support failures even if the client package itself is correct
- keeping optional UI features in scope can delay the packaging milestone significantly

## Open questions

- Is the browser dashboard required for the first PyPI release, or is CLI-only acceptable?
- Should server helpers become package entry points in v1, or remain standalone files managed by `setup.sh server`?
- Are Linux-only wheels acceptable for an initial bridge release if the Python-native client slips?
