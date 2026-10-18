#!/bin/bash
# shellcheck disable=SC2015 # ok() ne peut pas échouer : « A && ok || ko » est sûr ici.
# Prépare un serveur Ubuntu 24.04 pour l'atelier des discussions (Claude et Codex produisent des fichiers).
# Idempotent, sans redémarrage de boby. À lancer en ubuntu depuis le dépôt : bash deploy/atelier/provision.sh
# Chaque réglage ci-dessous a cassé la prod le 18 oct. 2026 : ne pas en retirer sans relire RUNTIME_OVERRIDES.md.
set -u
cd "$(dirname "$0")/../.." || exit 1
ok() { echo "OK   $*"; }; ko() { echo "KO   $*"; FAIL=1; }; FAIL=0

# 1. Bac à sable (bubblewrap + socat) et bibliothèques de documents : le bac à sable coupe le réseau, rien ne s'installe après.
sudo apt-get install -y -qq bubblewrap socat python3-reportlab python3-pypdf python3-docx python3-openpyxl python3-fitz >/dev/null \
  && ok "paquets" || ko "paquets"

# 2. Réglage systemd : racine courte (sockets ≤ 108 caractères), /proc montable par bwrap.
sudo install -D -m 0644 deploy/systemd/boby.service.d/atelier.conf /etc/systemd/system/boby.service.d/atelier.conf \
  && sudo systemctl daemon-reload && ok "réglage systemd" || ko "réglage systemd"

# 3. AppArmor : le profil Ubuntu de bwrap retire leurs droits aux enfants ; profil ciblé à la place.
CODEX_BWRAP=/usr/lib/node_modules/@openai/codex/node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/codex-resources/bwrap
[ -x "$CODEX_BWRAP" ] || ko "bwrap de Codex introuvable (sudo npm i -g @openai/codex) : $CODEX_BWRAP"
sudo install -m 0644 deploy/apparmor/boby-bac-a-sable /etc/apparmor.d/boby-bac-a-sable
if [ -f /etc/apparmor.d/bwrap-userns-restrict ]; then
  sudo ln -sf /etc/apparmor.d/bwrap-userns-restrict /etc/apparmor.d/disable/bwrap-userns-restrict
  sudo apparmor_parser -R /etc/apparmor.d/bwrap-userns-restrict 2>/dev/null
fi
sudo apparmor_parser -r /etc/apparmor.d/boby-bac-a-sable && ok "profil AppArmor" || ko "profil AppArmor"

# 4. Codex : la copie de ~/.local est invisible dans le bac à sable ; Doppler l'emporte sur .env.
cli=$(doppler secrets get CODEX_CLI --plain 2>/dev/null)
[ "$cli" = /usr/bin/codex ] && ok "CODEX_CLI=/usr/bin/codex (Doppler)" \
  || ko "CODEX_CLI vaut « $cli » dans Doppler : doppler secrets set CODEX_CLI=/usr/bin/codex"

# 5. Preuves dans les conditions du service : bwrap avec /proc et imbrication, puis bac à sable Codex de l'atelier.
run() { sudo systemd-run --wait --pipe -q -p User=ubuntu -p ProtectSystem=strict -p ProtectHome=read-only \
  -p PrivateTmp=yes -p NoNewPrivileges=yes -p ProtectKernelTunables=no -p ReadWritePaths=/var/lib/boby/at -p StateDirectory=boby/at "$@"; }
for b in /usr/bin/bwrap "$CODEX_BWRAP"; do
  run "$b" --unshare-pid --die-with-parent --ro-bind / / --dev /dev --proc /proc -- unshare -U --map-root-user true \
    && ok "imbrication : $b" || ko "imbrication : $b"
done
d=/var/lib/boby/at/sonde-codex
run /bin/sh -c "mkdir -p $d/tmp" && run -E HOME="$d" -E TMPDIR="$d/tmp" /usr/bin/codex sandbox -C "$d" -P atelier \
  -c 'permissions.atelier.filesystem={":root"="deny",":slash_tmp"="deny",":tmpdir"="write",":minimal"="read",":workspace_roots"="write"}' \
  -c permissions.atelier.network.enabled=false -- /bin/sh -c 'echo ok > sonde.txt' \
  && run /bin/test -f "$d/sonde.txt" && ok "bac à sable Codex" || ko "bac à sable Codex"
run /bin/rm -rf "$d"

# Mêmes minimums que checkNativeSandbox() (src/server/connectors/atelier_native.ts).
version_min() {
  local v; v=$("$1" --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1)
  [ -n "$v" ] && [ "$(printf '%s\n%s\n' "$2" "$v" | sort -V | head -1)" = "$2" ] \
    && ok "$1 $v (minimum $2)" || ko "$1 « ${v:-absent} » (minimum $2)"
}
version_min ~/.local/bin/claude 2.1.302
version_min /usr/bin/codex 0.163.0
[ "$FAIL" = 0 ] && echo "PRÊT (redémarrer boby si le réglage systemd vient de changer)" || { echo "À REVOIR"; exit 1; }
