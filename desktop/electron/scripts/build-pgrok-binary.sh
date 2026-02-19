#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ELECTRON_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_ROOT="$(cd "${ELECTRON_DIR}/../.." && pwd)"

if ! command -v bun >/dev/null 2>&1; then
  echo "Error: bun is required to build the pgrok binary. Install from https://bun.sh"
  exit 1
fi

echo "Building pgrok backend binary..."
(
  cd "${REPO_ROOT}/client/tui"
  if ! bun install --frozen-lockfile >/dev/null 2>&1; then
    bun install >/dev/null
  fi
  bun build --compile --target=bun index.ts --outfile pgrok >/dev/null
)

mkdir -p "${ELECTRON_DIR}/bin"
cp "${REPO_ROOT}/client/tui/pgrok" "${ELECTRON_DIR}/bin/pgrok"
chmod +x "${ELECTRON_DIR}/bin/pgrok"

echo "Wrote ${ELECTRON_DIR}/bin/pgrok"
