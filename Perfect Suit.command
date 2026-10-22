#!/bin/zsh
# Double-click in Finder to start Perfect Suit. Close this window (or press Ctrl+C) to stop it.
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Install it from https://nodejs.org (version 24 or newer), then double-click this file again."
  read -r "?Press Return to close."
  exit 1
fi
if [ -d node_modules ] && ! node scripts/install-check.mjs; then
  echo "Reinstalling dependencies for this computer (about a minute)…"
  rm -rf node_modules
fi
if [ ! -d node_modules ]; then
  echo "First run: installing dependencies (one time, about a minute)…"
  npm install --no-fund --no-audit || { read -r "?Install failed. Press Return to close."; exit 1; }
fi
npm start
