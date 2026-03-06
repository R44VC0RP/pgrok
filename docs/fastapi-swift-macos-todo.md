# FastAPI + Swift macOS TODO

## Done in this pass

- [x] Add a FastAPI desktop daemon for config, state, start, and stop APIs.
- [x] Add a Python local proxy for HTTP and WebSocket forwarding.
- [x] Add a native SwiftUI macOS app that talks to the daemon.
- [x] Add local macOS app and installer build scripts.

## Remaining follow-up

- [ ] Add request-stream integration tests for the Python proxy.
- [ ] Add signed/notarized macOS release packaging.
- [ ] Add a menu bar mode or launch-at-login option if background access is required.
- [ ] Migrate or retire the Electron desktop client once the Swift app is validated.
