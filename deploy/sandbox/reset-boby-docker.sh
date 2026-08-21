#!/usr/bin/env bash
set -euo pipefail

if [[ ${EUID:-$(id -u)} -ne 0 ]]; then
  echo "reset-boby-docker: root requis" >&2
  exit 1
fi

exec 9>/run/lock/boby-docker-reset.lock
/usr/bin/flock -n 9 || { echo "reset-boby-docker: reset déjà actif" >&2; exit 1; }

daemon_unit=boby-docker.service
slice_unit=boby-docker.slice
app_unit=boby.service
epoch_file=/run/user/1000/boby-docker/epoch.ready
user_systemctl=(/usr/sbin/runuser -u ubuntu -- /usr/bin/env HOME=/home/ubuntu XDG_RUNTIME_DIR=/run/user/1000 DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus PATH=/home/ubuntu/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin /usr/bin/systemctl --user)

old_epoch="$("${user_systemctl[@]}" show "$daemon_unit" -p InvocationID --value)"
old_cgroup="$("${user_systemctl[@]}" show "$slice_unit" -p ControlGroup --value)"
if [[ ! $old_epoch =~ ^[a-f0-9]{32}$ ]] || [[ $old_cgroup != /* ]]; then
  echo "reset-boby-docker: identité ancien daemon absente" >&2
  exit 1
fi

old_pids=""
if [[ -d /sys/fs/cgroup${old_cgroup} ]]; then
  old_pids="$(find "/sys/fs/cgroup${old_cgroup}" -type f -name cgroup.procs -exec /usr/bin/cat {} \; | sort -u)"
fi

systemctl stop "$app_unit"
"${user_systemctl[@]}" stop "$daemon_unit"
"${user_systemctl[@]}" kill --kill-whom=all --signal=SIGKILL "$slice_unit" || true
if [[ $("${user_systemctl[@]}" show "$daemon_unit" -p ActiveState --value) != inactive ]]; then
  echo "reset-boby-docker: daemon encore actif après stop" >&2
  exit 1
fi
if [[ -d /sys/fs/cgroup${old_cgroup} ]] && \
   ! grep -qx 'populated 0' "/sys/fs/cgroup${old_cgroup}/cgroup.events"; then
  echo "reset-boby-docker: ancien cgroup encore peuplé" >&2
  exit 1
fi
for pid in $old_pids; do
  if [[ -e /proc/$pid ]]; then
    echo "reset-boby-docker: ancien pid encore vivant ($pid)" >&2
    exit 1
  fi
done
/usr/bin/rm -f /run/user/1000/boby-docker/docker.sock /run/user/1000/boby-docker/epoch.ready

"${user_systemctl[@]}" reset-failed "$daemon_unit"
systemctl reset-failed "$app_unit"
"${user_systemctl[@]}" start "$daemon_unit"
new_epoch="$("${user_systemctl[@]}" show "$daemon_unit" -p InvocationID --value)"
if [[ ! $new_epoch =~ ^[a-f0-9]{32}$ ]] || [[ $new_epoch == "$old_epoch" ]]; then
  echo "reset-boby-docker: nouvel epoch non prouvé" >&2
  "${user_systemctl[@]}" stop "$daemon_unit"
  exit 1
fi
if [[ ! -f $epoch_file ]] || [[ -L $epoch_file ]]; then
  echo "reset-boby-docker: epoch.ready absent ou lien" >&2
  "${user_systemctl[@]}" stop "$daemon_unit"
  exit 1
fi
published_epoch="$(/usr/bin/node -e 'const fs = require("fs"); const value = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); if (value?.version !== 1 || !/^[a-f0-9]{32}$/.test(value?.invocation_id || "")) process.exit(2); process.stdout.write(value.invocation_id);' "$epoch_file")"
if [[ $published_epoch != "$new_epoch" ]]; then
  echo "reset-boby-docker: epoch publié différent de systemd" >&2
  "${user_systemctl[@]}" stop "$daemon_unit"
  exit 1
fi

systemctl start "$app_unit"
echo "reset-boby-docker: reset causal ${old_epoch} -> ${new_epoch}"
