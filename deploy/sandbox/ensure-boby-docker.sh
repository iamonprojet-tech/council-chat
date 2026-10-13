#!/usr/bin/env bash
set -euo pipefail

if [[ $(id -u) -ne 1000 ]] || [[ ${XDG_RUNTIME_DIR:-} != /run/user/1000 ]]; then
  echo "ensure-boby-docker: contexte ubuntu/rootless invalide" >&2
  exit 1
fi
export DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus

# Defense en profondeur derriere After=user@1000.service, pour les cas que
# l'ordonnancement ne couvre pas : demarrage manuel, redemarrage du gestionnaire
# user, reprise apres crash.
#
# On sonde l'ETAT du gestionnaire, pas la joignabilite de son socket : le socket
# $XDG_RUNTIME_DIR/systemd/private (transport primaire de systemctl --user, dont
# DBUS_SESSION_BUS_ADDRESS n'est que le repli) est cree PENDANT l'init du manager.
# Mesure au boot du 2026-08-28 : socket a 13:24:18.404, READY de user@1000 a
# .457693 -- une sonde de joignabilite relache donc 54 ms trop tot, exactement
# dans le regime ou la course se produit. is-system-running rend l'etat reel ; son
# code retour est non nul quand le manager est degraded, on teste la CHAINE.
#
# BUDGET -- a recalculer si l'un des deux timeouts change :
#   attente(20s) + TimeoutStartSec(boby-docker)=60s = 80s < TimeoutStartSec(boby)=90s
# Le "systemctl --user start" ci-dessous est BLOQUANT et herite du timeout de
# boby-docker. Sans ce plafond a 20s le pire cas atteindrait 105s : systemd tuerait
# le pre-vol en Result=timeout au lieu de Result=exit-code, et un timeout ne matche
# PAS RestartPreventExitStatus=1 -- le cas "pas de daemon Docker dedie", justement
# cense etre terminal, redeviendrait redemarrable si une reprise etait retablie.
#
# Passe le delai on n'abandonne pas : on laisse la commande suivante echouer
# normalement. Le fail-closed est conserve, seulement rendu patient.
deadline=$((SECONDS + 20))
while :; do
  state="$(systemctl --user is-system-running 2>/dev/null || true)"
  case "$state" in running|degraded|maintenance|stopping) break ;; esac
  if (( SECONDS >= deadline )); then
    echo "ensure-boby-docker: gestionnaire systemd --user pas pret apres 20s (etat=${state:-injoignable})" >&2
    break
  fi
  sleep 1
done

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
