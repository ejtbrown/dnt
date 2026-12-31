#!/usr/bin/env bash
# Run as root on the broker with this release's DNT source tree.
set -euo pipefail
umask 077
repo=$(cd "$(dirname "$0")/../../.." && pwd)
svc=dnt-vault-broker
old=/opt/dnt-vault-broker-oauth-9800c119
unit=/etc/systemd/system/dnt-vault-broker.service
node=/opt/node-v24.24.0-linux-x64/bin/node
exec 9>/run/lock/dnt-vault-broker-release.lock
flock -n 9
test "$(id -u)" = 0
systemctl is-active --quiet vault
systemctl is-active --quiet "$svc"
# Refuse a false-positive connection on a host without DNT Files enrollment.
python3 - <<'PYCONFIG'
import json,re
config=json.load(open("/etc/dnt-vault-broker/config.json"))
assert re.fullmatch(r"https://dnt-data-projectfiles[a-z0-9.-]*\.s3\.[a-z0-9-]+\.amazonaws\.com",config.get("reelFileOrigin",""))
PYCONFIG
current=$(systemctl show "$svc" -p WorkingDirectory --value)
if [[ "$current" == /opt/dnt-vault-broker-social.* ]]; then
  cmp "$current/src/social-accounts.mjs" "$repo/src/api/vault-broker/social-accounts.mjs"
  cmp "$current/src/protocol.mjs" "$repo/src/api/vault-broker/protocol.mjs"
  (cd "$current" && sha256sum -c social-release.sha256)
  exit 0
fi
test "$current" = "$old"
next=$(mktemp -d /opt/dnt-vault-broker-social.XXXXXXXX)
chmod 0755 "$next"
backup=$(mktemp -d /var/backups/dnt-vault-broker/web-accounts.XXXXXXXX)
cp -p "$unit" "$backup/service"
cp -a "$old/." "$next/"
for patch in "$repo"/infra/vault-worker/social/*.patch; do
  (cd "$next" && patch --batch --forward --fuzz=0 -p1 < "$patch")
done
for file in protocol.mjs social-accounts.mjs social-schema.mjs; do
  install -m 0644 "$repo/src/api/vault-broker/$file" "$next/src/$file"
done
(cd "$next" && "$node" --test && sha256sum src/{protocol,social-accounts,social-schema,reels,worker}.mjs > social-release.sha256)
python3 - "$unit" "$backup/next" "$old" "$next" <<'PY'
from pathlib import Path
import sys
unit, output, old, new = sys.argv[1:]
s = Path(unit).read_text()
assert "WorkingDirectory=" + old in s and old + "/src/aws-runtime.mjs" in s
assert s.count(old) == 3
Path(output).write_text(s.replace(old, new))
PY
rollback() {
  status=$?
  if (( status )); then
    install -m 0644 "$backup/service" "$unit"
    systemctl daemon-reload
    systemctl restart "$svc"
  fi
  exit "$status"
}
trap rollback EXIT
since=$(date -u '+%Y-%m-%d %H:%M:%S UTC')
install -m 0644 "$backup/next" "$unit"
systemctl daemon-reload
systemctl restart "$svc"
sleep 23
systemctl is-active --quiet "$svc"
test "$(systemctl show "$svc" -p WorkingDirectory --value)" = "$next"
test "$(systemctl show "$svc" -p MainPID --value)" -gt 0
if journalctl -u "$svc" --since "$since" --no-pager -o cat | grep -E '"event":"(startup_failed|poll_or_ack_failed)"' >/dev/null; then exit 1; fi
echo "Publishing account management active. Previous unit: $backup/service"
