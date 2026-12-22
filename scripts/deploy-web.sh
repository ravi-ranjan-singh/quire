#!/bin/bash
# Builds the web UI and deploys Quire's web reader to the always-on Pi (ravi-pi, 192.168.1.50), then restarts it.
# Safe to re-run: also (re)installs the notes sync job and the container definition.
#   usage: scripts/deploy-web.sh
set -euo pipefail
cd "$(dirname "$0")/.."
HOST=${QUIRE_HOST:-ravi_singh@ravi-pi}   # ssh alias → 192.168.1.50
DEST=stacks/quire
SSH=/usr/bin/ssh   # plain `ssh` is wrapped in this shell

npm run build:web >/dev/null
STAGE=$(mktemp -d); trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/app/server" "$STAGE/app/web/dist"
cp server/*.mjs "$STAGE/app/server/"
cp web/index.html web/styles.css web/manifest.webmanifest web/*.png "$STAGE/app/web/"
cp web/dist/app.js "$STAGE/app/web/dist/"

rsync -a --delete -e "$SSH" "$STAGE/app/" "$HOST:$DEST/app/"
rsync -a -e "$SSH" deploy/compose.yml "$HOST:$DEST/compose.yml"
rsync -a -e "$SSH" deploy/quire-sync.sh deploy/quire-sync.service deploy/quire-sync.timer "$HOST:/tmp/"

$SSH "$HOST" 'set -e
  sudo install -m 755 /tmp/quire-sync.sh /usr/local/bin/quire-sync
  sudo install -m 644 /tmp/quire-sync.service /tmp/quire-sync.timer /etc/systemd/system/
  rm -f /tmp/quire-sync.sh /tmp/quire-sync.service /tmp/quire-sync.timer
  sudo systemctl daemon-reload
  sudo systemctl enable --now quire-sync.timer >/dev/null
  cd ~/stacks/quire && touch .env && chmod 600 .env && mkdir -p data
  docker compose up -d --force-recreate --quiet-pull 2>&1 | tail -1'
echo "Deployed → https://quire.cave.ravisingh.dev"
