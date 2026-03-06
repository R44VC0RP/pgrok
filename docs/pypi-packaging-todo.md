# PyPI Packaging TODO

Last updated: 2026-03-05

## Immediate fixes

- [ ] Fix WebSocket upstream handshakes so cookies, auth headers, `Origin`, and rewritten/preserved `Host` are actually forwarded from the public client to the local app.
- [ ] Add a bounded policy for queued WebSocket frames before the upstream socket is open.
- [ ] Replace `source ~/.pgrok/config` in `setup.sh --rebuild` with explicit parsing.
- [ ] Add automated integration tests for HTTP proxying, WebSocket proxying, and SSH tunnel lifecycle before changing the distribution model.
- [ ] Make `server/pgrok-tunnel` fail closed when the Caddy route list cannot be read reliably instead of overwriting the route array with partial state.
- [ ] Replace or remove `server/setup-vps.sh` so there is only one supported server bootstrap path.

## Packaging decision

- [ ] Decide whether the first PyPI release is:
  - a Python-native client rewrite, or
  - a Python wrapper around prebuilt Bun binaries.
- [ ] Record that decision in the repo and freeze the initial scope.
- [ ] Keep the first package scope to the client CLI and config flow unless server packaging is explicitly in scope.

## Recommended implementation path

- [ ] Create `pyproject.toml` and a `src/pgrok/` package layout.
- [ ] Move shared client logic into package modules:
  - config loading
  - subdomain validation
  - deterministic remote-port hashing
  - SSH process orchestration
  - HTTP/WebSocket reverse proxy
- [ ] Add a console entry point for `pgrok`.
- [ ] Replace shell-based `cksum` hashing with a language-native implementation.
- [ ] Decide whether the web dashboard ships in v1 or stays out of the initial PyPI milestone.
- [ ] Define how server helpers are distributed:
  - keep `setup.sh server` as-is for v1, or
  - package `pgrok-tunnel` and `pgrok-ask` as Python entry points.
- [ ] Move server runtime config out of `sed`-baked installed files and into explicit environment/file-backed settings.

## Tooling and release

- [ ] Add `pytest`.
- [ ] Add lint/format tooling for the chosen Python stack.
- [ ] Add CI for unit tests, integration tests, and package build validation.
- [ ] Build and publish to TestPyPI first.
- [ ] Document `pipx install pgrok` as the primary client install path once validated.
- [ ] Fail the installer if repo update cannot land on a known-good revision instead of continuing on a stale checkout.

## Documentation

- [ ] Update README install instructions to separate:
  - PyPI client install
  - VPS/server bootstrap
  - optional desktop/web UI
- [ ] Add a migration note for existing Bun-based installs.
- [ ] Document supported platforms for the first PyPI release.
