#!/usr/bin/env sh
# Downloads the Poppy Company kit into vendor/ and verifies its checksum.
set -eu
KIT_URL="${KIT_URL:-https://personalagentprotocol.org/kit/implement-personal-agent-protocol.zip}"
KIT_SHA256="${KIT_SHA256:-bf61ff9629a5521e40630bf9192eb2aa7251ee63ff8028273cefe068072d08a4}"
DEST="${KIT_DEST:-vendor}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
curl -fsSL -o "$tmp/kit.zip" "$KIT_URL"
echo "$KIT_SHA256  $tmp/kit.zip" | shasum -a 256 -c -
mkdir -p "$DEST"
unzip -q -o "$tmp/kit.zip" -d "$DEST"
echo "kit ready in $DEST/implement-personal-agent-protocol"
