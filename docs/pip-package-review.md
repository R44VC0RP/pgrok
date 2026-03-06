# pgrok Pip Package Review

Date: 2026-03-05

## Scope

This review covers the current client tunnel/proxy implementation and the
distribution path that would need to change for `pip install pgrok`.

## Executive Summary

The current client is a Bun/TypeScript application compiled into a Bun-native
binary and installed by shell scripts. That is workable for local use today,
but it is not a pip package yet. There is also one concrete runtime bug in the
current WebSocket proxy path: request headers are collected but never forwarded
to the upstream WebSocket connection.

## Findings

### P1: WebSocket upstream headers are dropped

- Files: `client/tui/src/proxy.ts:103-136`, `client/tui/src/proxy.ts:245`
- The proxy collects WebSocket request headers into `fwdHeaders`, but the
  upstream connection is created with `new WebSocket(upstreamUrl, protocols)`
  and never receives those headers.
- Impact:
  - Cookie-based and authorization-based WebSocket apps can fail.
  - Origin-checked WebSocket apps can fail.
  - `--webhook` host preservation does not apply to WebSockets even though the
    code path appears to prepare for it.
- TODO:
  - Forward headers when creating the upstream WebSocket client.
  - Add regression tests for cookies, authorization, origin, and Host behavior.

### P1: The current client distribution is not pip-installable

- Files: `client/tui/package.json:5-8`, `setup.sh:460-495`,
  `README.md:24-35`, `README.md:91-95`, `README.md:280-287`
- The current install flow installs Bun, runs `bun install`, compiles a Bun
  binary, and copies that binary into `/usr/local/bin`.
- There is no `pyproject.toml`, no `src/pgrok/` package layout, and no Python
  console entry point.
- Impact:
  - `pip install pgrok` is not possible as a packaging-only change.
  - Publishing to PyPI requires a Python package surface and a stable runtime
    dependency story.
- TODO:
  - Decide whether the pip package wraps a prebuilt binary or owns a native
    Python implementation.
  - Preferred direction: ship a native Python CLI for the core tunnel/proxy
    path and treat the Bun UI as a separate concern.
  - Add `pyproject.toml`, package metadata, and a `pgrok` console script.

### P2: Remote port hashing depends on `sh` and `cksum`

- File: `client/tui/src/tunnel.ts:53-61`
- `computeRemotePort()` shells out to `sh -c "printf ... | cksum"`.
- Impact:
  - The client depends on POSIX shell tooling at runtime.
  - The behavior is hard to unit test directly.
  - This blocks a clean cross-platform packaging story for a pip package.
- TODO:
  - Replace shell execution with an in-process implementation.
  - Preserve the existing subdomain-to-port mapping to avoid behavior drift.
  - Add golden tests that prove parity with the current mapping.

### P2: There is no automated safety net for a packaging migration

- Files: `client/tui/package.json:5-8`, `README.md:280-287`
- The repository documents dev build and type-check commands, but there is no
  test script and no test suite for the client tunnel/proxy behavior.
- Impact:
  - Rewriting the client for pip packaging would be high-risk without parity
    tests.
  - Regressions in streaming, WebSocket forwarding, or SSH lifecycle handling
    are likely to slip through.
- TODO:
  - Add unit tests for config loading, tunnel message parsing, and remote port
    hashing.
  - Add integration tests for HTTP proxying, SSE/chunked streaming, WebSocket
    forwarding, and `--webhook` Host behavior.
  - Add at least one end-to-end smoke test against a real `ssh` process in CI.

## Recommended Next Steps

1. Fix the current WebSocket header forwarding bug before using the tunnel for
   authenticated WebSocket services.
2. Freeze current behavior with tests before any client rewrite.
3. Build a Python package skeleton that reuses the existing server-side
   protocol and config file format.
4. Port the core client path first:
   - config loading
   - deterministic port selection
   - local HTTP/WebSocket proxy
   - SSH subprocess management
5. Leave the Bun TUI, Bun web console, and Electron shell out of the first pip
   package unless CLI parity is already complete.
6. Publish to TestPyPI first, then cut a normal PyPI release after smoke tests
   pass on macOS and Linux.

## Minimal TODO Checklist

- [ ] Forward WebSocket headers upstream.
- [ ] Replace shell-based port hashing with a tested in-process implementation.
- [ ] Add parity tests for current tunnel/proxy behavior.
- [ ] Create `pyproject.toml` and a Python `pgrok` entry point.
- [ ] Implement a Python CLI that works with the current server setup.
- [ ] Document pip installation, runtime dependencies, and upgrade path.
