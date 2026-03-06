#!/bin/bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
DIST_DIR="${ROOT_DIR}/dist/macos"
APP_DIR="${DIST_DIR}/PgrokDesktop.app"
PKG_PATH="${DIST_DIR}/PgrokDesktop.pkg"

"${ROOT_DIR}/desktop/scripts/build-macos-app.sh"

rm -f "${PKG_PATH}"
pkgbuild \
  --component "${APP_DIR}" \
  --install-location /Applications \
  "${PKG_PATH}"

echo "[pgrok] installer ready at ${PKG_PATH}"
