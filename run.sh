#!/usr/bin/env bash
# Redmin 24x7 runner: pulls latest code from GitHub, gets the NetherNet bridge binary,
# installs deps, runs the bot, and restarts it forever.
cd "$(dirname "$0")"
[ -f .env ] || cp .env.example .env
REPO="mk9939516314-art/Redmin-Bot"
get_bridge () {
  case "$(uname -m)" in aarch64|arm64) ARCH=arm64;; *) ARCH=x64;; esac
  if [ -n "$PREFIX" ] && [ -d /system ]; then OS=android; else OS=linux; fi
  NAME="redmin-bridge-$OS-$ARCH"
  mkdir -p bin
  URL="https://github.com/$REPO/releases/download/bridge/$NAME"
  # re-download when the release changes
  REMOTE_ID=$(curl -sIL "$URL" | grep -i '^etag' | tail -1 | tr -d '\r')
  if [ ! -f "bin/$NAME" ] || [ "$REMOTE_ID" != "$(cat bin/.etag 2>/dev/null)" ]; then
    echo "[run.sh] bridge download: $NAME"
    curl -sfL -o "bin/$NAME.tmp" "$URL" && mv "bin/$NAME.tmp" "bin/$NAME" && chmod +x "bin/$NAME" && echo "$REMOTE_ID" > bin/.etag
  fi
}
while true; do
  git pull --ff-only -q 2>/dev/null
  get_bridge
  if [ ! -d node_modules ] || [ package.json -nt node_modules/.installed ]; then
    npm install --omit=dev && touch node_modules/.installed
  fi
  node src/index.js
  echo "[run.sh] bot band hua, 10 sec me restart..."
  sleep 10
done
