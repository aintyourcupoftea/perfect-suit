#!/usr/bin/env bash
# Start Perfect Suit on Linux: run ./"Perfect Suit.sh" in a terminal (or double-click and choose Run).
# Close the window or press Ctrl+C to stop it.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Install version 24 or newer (https://nodejs.org or your package manager), then run this again."
  read -r -p "Press Enter to close."
  exit 1
fi
if [ -d node_modules ] && ! node scripts/install-check.mjs; then
  echo "Reinstalling dependencies for this computer (about a minute)…"
  rm -rf node_modules
fi
if [ ! -d node_modules ]; then
  echo "First run: installing dependencies (one time, about a minute)…"
  npm install --no-fund --no-audit || { read -r -p "Install failed. Press Enter to close."; exit 1; }
fi
exec npm start
