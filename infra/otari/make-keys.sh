#!/bin/sh
# Writes infra/otari/key.env with a fresh mission key and master key, readable
# only by you. Prints nothing secret. Refuses to overwrite an existing file.
set -eu
cd "$(dirname "$0")"
if [ -e key.env ]; then
  echo "key.env already exists; delete it first to rotate the keys." >&2
  exit 1
fi
umask 077
python3 - <<'EOF' > key.env
import secrets
print("NAVALU_MISSION_KEY=tk-" + secrets.token_urlsafe(48))
print("OTARI_MASTER_KEY=" + secrets.token_urlsafe(48))
print("OTARI_BUDGET_TEST_KEY=tk-" + secrets.token_urlsafe(48))
EOF
echo "Wrote infra/otari/key.env (mode 600). Paste NAVALU_MISSION_KEY into Navalu's settings panel."
