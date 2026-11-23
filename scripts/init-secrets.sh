#!/usr/bin/env sh
# Generates local secrets once. They live only in .local/ (ignored by git).
set -eu
mkdir -p .local/pa-validator .local/ca
f=.local/secrets.env
umask 077
touch "$f"
rnd() { node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64url'))"; }
for key in GATEWAY_CLIENT_SECRET DEMO_USER_PASSWORD ADMIN_TOKEN; do
  grep -q "^$key=" "$f" || { echo "$key=$(rnd)" >> "$f"; echo "added $key to $f"; }
done
