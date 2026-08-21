#!/usr/bin/env bash
set -euo pipefail

if [[ $(id -u) -ne 1000 ]] || [[ ${XDG_RUNTIME_DIR:-} != /run/user/1000 ]]; then
  echo "ensure-boby-docker: contexte ubuntu/rootless invalide" >&2
  exit 1
fi
export DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus

systemctl --user start boby-docker.service
invocation="$(systemctl --user show boby-docker.service -p InvocationID --value)"
epoch_file=/run/user/1000/boby-docker/epoch.ready
if [[ ! $invocation =~ ^[a-f0-9]{32}$ ]] || [[ ! -f $epoch_file ]] || [[ -L $epoch_file ]]; then
  echo "ensure-boby-docker: daemon/epoch dédié indisponible" >&2
  exit 1
fi
published="$(/usr/bin/node -e 'const fs = require("fs"); const value = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); if (value?.version !== 1 || !/^[a-f0-9]{32}$/.test(value?.invocation_id || "")) process.exit(2); process.stdout.write(value.invocation_id);' "$epoch_file")"
[[ $published == "$invocation" ]] || {
  echo "ensure-boby-docker: epoch publié différent de systemd" >&2
  exit 1
}
