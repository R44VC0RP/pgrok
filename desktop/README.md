# Native macOS Desktop

This folder contains the native macOS replacement for the Electron wrapper:

- `fastapi/` contains the local Python daemon
- `swift/` contains the SwiftUI app
- `scripts/build-macos-app.sh` assembles an unsigned `.app`
- `scripts/build-macos-installer.sh` assembles an unsigned `.pkg`

Build the app bundle:

```bash
./desktop/scripts/build-macos-app.sh
```

Build the installer:

```bash
./desktop/scripts/build-macos-installer.sh
```
