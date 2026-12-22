#!/bin/bash
# Sets (or changes) the password for the web reader and signs every device out.
# The password is hashed here (scrypt); only the hash goes to the server's ~/stacks/quire/.env.
#   usage: scripts/set-web-password.sh            (prompts)
#          printf '%s' "$PW" | scripts/set-web-password.sh
set -euo pipefail
cd "$(dirname "$0")/.."
HOST=${QUIRE_HOST:-ravi_singh@ravi-pi}   # ssh alias → 192.168.1.50
SSH=/usr/bin/ssh

if [ -t 0 ]; then
  read -rsp "New password: " PW; echo
  read -rsp "Again: " PW2; echo
  [ "$PW" = "$PW2" ] || { echo "Passwords don't match." >&2; exit 1; }
else
  PW=$(cat)
fi
HASH=$(printf '%s' "$PW" | node server/auth.mjs hash)
SECRET=$(openssl rand -hex 32)

$SSH "$HOST" "set -e; cd ~/stacks/quire; touch .env; chmod 600 .env
  grep -vE '^(QUIRE_PASSWORD_HASH|QUIRE_SESSION_SECRET)=' .env > .env.tmp || true
  printf 'QUIRE_PASSWORD_HASH=%s\nQUIRE_SESSION_SECRET=%s\n' '$HASH' '$SECRET' >> .env.tmp
  mv .env.tmp .env; chmod 600 .env
  docker compose up -d --force-recreate 2>&1 | tail -1"
echo "Password set. Every device has to sign in again."
