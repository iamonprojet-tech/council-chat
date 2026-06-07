#!/usr/bin/bash
# Installe + VALIDE le containment egress per-subprocess (boby v1, refonte 7-juin).
# Lancer en root :  sudo bash ~/council-chat/deploy/egress/install.sh
# N'ACTIVE PAS le flag sandbox.egress.enabled (validation seulement). Idempotent.
# Rollback : sudo bash ~/council-chat/deploy/egress/install.sh --rollback
set -uo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"

if [[ "${1:-}" == "--rollback" ]]; then
  rm -f /etc/systemd/system/boby-agent.slice /usr/local/bin/boby-agent-egress /etc/sudoers.d/boby-agent-egress
  systemctl daemon-reload
  echo "rollback OK (slice + wrapper + sudoers retirés)"
  exit 0
fi

if [[ "$(id -u)" != "0" ]]; then echo "ERREUR : lancer en root (sudo bash $0)"; exit 1; fi

set -e
install -o root -g root -m 0644 "$SRC/boby-agent.slice" /etc/systemd/system/boby-agent.slice
systemctl daemon-reload
echo "[1/6] slice installee + daemon-reload"

install -o root -g root -m 0755 "$SRC/boby-agent-egress" /usr/local/bin/boby-agent-egress
echo "[2/6] wrapper installe (root 0755)"

install -o root -g root -m 0440 "$SRC/sudoers.boby-agent-egress" /etc/sudoers.d/boby-agent-egress
visudo -cf /etc/sudoers.d/boby-agent-egress
echo "[3/6] sudoers installe + visudo parsed OK"
set +e

echo "[4/6] filtre slice (attendu deny=any + Anthropic) :"
systemctl show boby-agent.slice -p IPAddressDeny -p IPAddressAllow --no-pager

echo -n "[5/6] self-test wrapper (path prod ubuntu->sudo) : "
if sudo -u ubuntu sudo -n /usr/local/bin/boby-agent-egress --self-test; then echo "OK (exit 0)"; else echo "ECHEC"; fi

echo "[6/6] dry-run reseau (attendu anthropic=405, google=000) :"
systemd-run --scope -q --uid=1000 --gid=1000 --slice=boby-agent.slice \
  curl -4 --connect-timeout 4 -s -o /dev/null -w 'anthropic=%{http_code}\n' https://api.anthropic.com/v1/messages || true
systemd-run --scope -q --uid=1000 --gid=1000 --slice=boby-agent.slice \
  curl -4 --connect-timeout 4 -s -o /dev/null -w 'google=%{http_code}\n' https://www.google.com || true

echo "=================================================================="
echo "Si [5]=OK (exit 0) + anthropic=405(ou 401) + google=000 → tout est"
echo "vert. NE FLIPPE PAS encore : envoie cette sortie a Claude, il guide"
echo "le flip (sandbox.egress.enabled) + verifie la boucle en live."
echo "=================================================================="
