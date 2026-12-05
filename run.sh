#!/usr/bin/env bash
# Redmin 24x7 runner: pulls latest code from GitHub, installs deps, runs the bot,
# and restarts it forever (crash, update, or server restart — sab handle).
cd "$(dirname "$0")"
[ -f .env ] || cp .env.example .env
while true; do
  git pull --ff-only -q 2>/dev/null
  if [ ! -d node_modules ] || [ package.json -nt node_modules/.installed ]; then
    npm install --omit=dev && touch node_modules/.installed
  fi
  node src/index.js
  echo "[run.sh] bot band hua, 10 sec me restart..."
  sleep 10
done
