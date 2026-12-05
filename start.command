#!/bin/bash
# Double-click this file on a Mac to start Cardio-Onco QR Hunt.
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "  Node.js is not installed."
  echo "  Install the LTS version from https://nodejs.org (22 or newer), then double-click this file again."
  echo ""
  open "https://nodejs.org/en/download"
  read -n 1 -s -r -p "Press any key to close..."
  exit 1
fi
MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$MAJOR" -lt 22 ]; then
  echo "  Node.js $(node -v) is too old. Please install version 22 or newer from https://nodejs.org"
  read -n 1 -s -r -p "Press any key to close..."
  exit 1
fi
# Keep the Mac awake while the server runs
if command -v caffeinate >/dev/null 2>&1; then
  exec caffeinate -i node --no-warnings --experimental-sqlite server.js
else
  exec node --no-warnings --experimental-sqlite server.js
fi
