#!/bin/bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
SWIFT_DIR="${ROOT_DIR}/desktop/swift"
BACKEND_DIR="${ROOT_DIR}/desktop/fastapi"
DIST_DIR="${ROOT_DIR}/dist/macos"
APP_DIR="${DIST_DIR}/PgrokDesktop.app"
VENV_DIR="${APP_DIR}/Contents/Resources/backend-venv"

mkdir -p "${DIST_DIR}"

echo "[pgrok] building Swift app"
swift build --package-path "${SWIFT_DIR}" -c release

echo "[pgrok] assembling app bundle"
rm -rf "${APP_DIR}"
mkdir -p "${APP_DIR}/Contents/MacOS" "${APP_DIR}/Contents/Resources"

cp "${SWIFT_DIR}/.build/release/PgrokDesktop" "${APP_DIR}/Contents/MacOS/PgrokDesktop"
chmod +x "${APP_DIR}/Contents/MacOS/PgrokDesktop"

cat > "${APP_DIR}/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDisplayName</key>
  <string>pgrok Desktop</string>
  <key>CFBundleExecutable</key>
  <string>PgrokDesktop</string>
  <key>CFBundleIdentifier</key>
  <string>com.coresapian.pgrokdesktop</string>
  <key>CFBundleName</key>
  <string>pgrok Desktop</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>0.1.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
PLIST

echo "[pgrok] bundling FastAPI daemon"
python3 -m venv --copies "${VENV_DIR}"
"${VENV_DIR}/bin/pip" install --upgrade pip
"${VENV_DIR}/bin/pip" install "${BACKEND_DIR}"

echo "[pgrok] app bundle ready at ${APP_DIR}"
