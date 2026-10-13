#!/usr/bin/env bash
# Boby v1 — PROTOTYPE de containment egress, preuve REPRODUCTIBLE en isolation.
# Design : docs/DESIGN_SANDBOX_EGRESS_2026-06-06.md.
#
# SANS sudo, SANS toucher le firewall/systemd/UFW de l'hôte : tout vit dans des conteneurs
# docker ROOTLESS jetables (--rm) + une table nft DANS le conteneur. Idempotent (teardown au
# début et en sortie). Chaque sonde réseau a un timeout (jamais de hang silencieux).
#
# Prouve DEUX choses :
#   A) prédicat de la couche A (allowlist par IP /21 Anthropic, nft) : LLM joint, reste bloqué.
#   D) couche D (allowlist par DOMAINE via proxy CONNECT tinyproxy) : immunisée rotation d'IP.
# Optionnel (RUN_CLAUDE_E2E=1) : le VRAI binaire claude répond "PONG" via le proxy uniquement
#   (monte ~/.claude/.credentials.json en lecture seule dans un conteneur --rm éphémère — token
#   Max ; OFF par défaut car sensible).
#
# Usage : bash deploy/egress/proto_egress_test.sh
#         RUN_CLAUDE_E2E=1 bash deploy/egress/proto_egress_test.sh

set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DOCKER_HOST="$(/bin/bash "$HERE/../docker-nonruntime-boundary.sh")" || exit 1
export DOCKER_HOST
NET_INT="boby-egress-int"
NET_EXT="boby-egress-ext"
PROXY="boby-egress-proxy"
ANTHROPIC_CIDR4="160.79.104.0/21"   # whois: bloc dédié Anthropic, PBC (vérifié)
ANTHROPIC_CIDR6="2607:6bc0::/32"
PASS=0; FAIL=0

note() { printf '%s\n' "$*"; }
ok()   { printf '  \033[32mPASS\033[0m %s\n' "$*"; PASS=$((PASS+1)); }
ko()   { printf '  \033[31mFAIL\033[0m %s\n' "$*"; FAIL=$((FAIL+1)); }

teardown() {
  docker rm -f "$PROXY" >/dev/null 2>&1 || true
  docker network rm "$NET_INT" "$NET_EXT" >/dev/null 2>&1 || true
}
trap teardown EXIT
teardown   # nettoie un éventuel résidu d'un run précédent

if ! docker version >/dev/null 2>&1; then
  note "ERREUR : docker (rootless) indisponible via $DOCKER_HOST"; exit 2
fi

# Image proxy = artefact PROD maison (tinyproxy patché, cf deploy/egress/Dockerfile.egress-proxy).
# Construite à la volée si absente, pour que ce proto teste exactement l'image de prod.
PROXY_IMAGE="boby/egress-proxy:latest"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if ! docker image inspect "$PROXY_IMAGE" >/dev/null 2>&1; then
  note "Image $PROXY_IMAGE absente → build depuis $HERE/Dockerfile.egress-proxy"
  docker build -q -t "$PROXY_IMAGE" -f "$HERE/Dockerfile.egress-proxy" "$HERE" >/dev/null || {
    note "ERREUR : build de l'image proxy maison échoué"; exit 2; }
fi
# Assertion de fraîcheur (cross-review codex P2) : refuse une image stale embarquant un
# tinyproxy < 1.11.2 (lignée CVE-2023-49606). Empêche les preuves de passer "vert" sur du vulnérable.
TPV=$(docker run --rm --entrypoint tinyproxy "$PROXY_IMAGE" -v 2>&1 | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1)
if [ -z "$TPV" ] || [ "$(printf '%s\n1.11.2\n' "$TPV" | sort -V | head -1)" != "1.11.2" ]; then
  note "ERREUR : image proxy non patchée (tinyproxy '${TPV:-inconnu}' < 1.11.2). Rebuild : docker build --pull -t $PROXY_IMAGE -f $HERE/Dockerfile.egress-proxy $HERE"; exit 2
fi
note "image proxy OK : tinyproxy $TPV (>= 1.11.2 patché)"

# ───────────────────────────── A) prédicat IP-allowlist (nft) ─────────────────────────────
note ""
note "=== A) Prédicat couche A : nft allow Anthropic $ANTHROPIC_CIDR4, drop le reste ==="
A_OUT=$(timeout 120 docker run --rm --cap-add NET_ADMIN --dns 1.1.1.1 alpine:3 sh -c "
  apk add -q nftables curl 2>/dev/null
  nft -f - <<EOF
table inet egress {
  chain out {
    type filter hook output priority 0; policy drop;
    oif \"lo\" accept
    ct state established,related accept
    udp dport 53 accept
    tcp dport 53 accept
    ip daddr $ANTHROPIC_CIDR4 tcp dport 443 accept
    ip6 daddr $ANTHROPIC_CIDR6 tcp dport 443 accept
    counter
  }
}
EOF
  echo \"anthropic=\$(curl -sS -o /dev/null -w '%{http_code}' --max-time 12 https://api.anthropic.com/v1/messages 2>/dev/null)\"
  echo \"cloudflare=\$(curl -sS -o /dev/null -w '%{http_code}' --max-time 8 https://1.1.1.1 2>/dev/null)\"
  echo \"google=\$(curl -sS -o /dev/null -w '%{http_code}' --max-time 8 https://www.google.com 2>/dev/null)\"
" 2>/dev/null)
note "$A_OUT"
echo "$A_OUT" | grep -q 'anthropic=4' && ok "A: api.anthropic.com JOIGNABLE (code TLS 4xx)" || ko "A: anthropic non joint (attendu 4xx)"
echo "$A_OUT" | grep -q 'cloudflare=000' && ok "A: 1.1.1.1 BLOQUÉ (000)" || ko "A: 1.1.1.1 non bloqué"
echo "$A_OUT" | grep -q 'google=000'     && ok "A: google BLOQUÉ (000)"  || ko "A: google non bloqué"

# ──────────────────────── D) allowlist par DOMAINE (proxy CONNECT) ────────────────────────
note ""
note "=== D) Couche D : réseau --internal + sidecar tinyproxy allowlist hostname ==="
docker network create "$NET_INT" --internal >/dev/null 2>&1
docker network create "$NET_EXT" >/dev/null 2>&1
TP=$(mktemp); AL=$(mktemp)
cat > "$TP" <<'EOF'
Port 8888
Listen 0.0.0.0
Timeout 600
ConnectPort 443
Filter "/etc/tinyproxy/allowlist"
FilterExtended On
FilterDefaultDeny Yes
FilterCaseSensitive Off
FilterURLs Off
EOF
printf '^api\\.anthropic\\.com$\n' > "$AL"
# 644 OBLIGATOIRE : mktemp crée en 600 (proprio ubuntu seul). L'image proxy maison tourne en
# `nobody` (durcissement) → en rootless, ce uid ne mappe PAS sur le proprio → ne peut pas lire
# un 600 → tinyproxy sort « Could not open config file » et le sidecar meurt (tout passe à 000).
# (L'ancienne image tierce lançait tinyproxy en root, d'où le masquage de ce piège.)
# PROD : le générateur d'allowlist par mission DOIT écrire config+allowlist world-readable.
chmod 644 "$TP" "$AL"
# Image proxy MAISON (tinyproxy patché, cf Dockerfile.egress-proxy) — pas d'image tierce vétuste.
docker run -d --name "$PROXY" --network "$NET_EXT" --cap-drop=ALL --security-opt=no-new-privileges \
  -v "$TP":/etc/tinyproxy/tinyproxy.conf:ro -v "$AL":/etc/tinyproxy/allowlist:ro \
  "$PROXY_IMAGE" >/dev/null 2>&1
docker network connect "$NET_INT" "$PROXY" >/dev/null 2>&1
sleep 2
rm -f "$TP" "$AL"

probe_via_proxy() { # url maxtime → http_code
  timeout 30 docker run --rm --network "$NET_INT" -e https_proxy="http://$PROXY:8888" \
    curlimages/curl:latest -sS -o /dev/null -w '%{http_code}' --max-time "${2:-12}" "$1" 2>/dev/null
}
D_ANTH=$(probe_via_proxy https://api.anthropic.com/v1/messages 12)
D_GH=$(probe_via_proxy https://api.github.com 10)
D_GOO=$(probe_via_proxy https://www.google.com 10)
D_RAW=$(probe_via_proxy https://1.1.1.1 10)
note "  via proxy : anthropic=$D_ANTH github=$D_GH google=$D_GOO raw-ip(1.1.1.1)=$D_RAW"
# "bloqué" = le proxy refuse le tunnel CONNECT : 000 (connexion fermée, cas HTTPS/CONNECT)
# OU 403 (page filtrée, cas HTTP simple). Tout sauf un 2xx/4xx-applicatif côté endpoint.
blocked() { [ "$1" = "000" ] || [ "$1" = "403" ]; }
case "$D_ANTH" in 4*|2*) ok "D: api.anthropic.com JOIGNABLE via proxy ($D_ANTH)";; *) ko "D: anthropic non joint ($D_ANTH)";; esac
blocked "$D_GH"  && ok "D: github REFUSÉ par l'allowlist proxy ($D_GH)" || ko "D: github non refusé ($D_GH)"
blocked "$D_GOO" && ok "D: google REFUSÉ par l'allowlist proxy ($D_GOO)" || ko "D: google non refusé ($D_GOO)"
blocked "$D_RAW" && ok "D: raw-IP refusé ($D_RAW)" || ko "D: raw-IP non refusé ($D_RAW)"

# Anti-spoof CONNECT : forger --resolve api.anthropic.com → IP github ne doit PAS sortir sur github.
GH_IP=$(getent ahostsv4 api.github.com 2>/dev/null | awk '{print $1; exit}')
if [ -n "$GH_IP" ]; then
  SPOOF=$(timeout 30 docker run --rm --network "$NET_INT" -e https_proxy="http://$PROXY:8888" \
    curlimages/curl:latest -sS -o /dev/null -w '%{http_code}' --max-time 10 \
    --resolve "api.anthropic.com:443:$GH_IP" https://api.anthropic.com/ 2>/dev/null)
  note "  anti-spoof (--resolve anthropic→$GH_IP) = $SPOOF"
  case "$SPOOF" in 4*|2*) ok "D: anti-spoof OK (le proxy re-résout le hostname, pas l'IP forgée)";; *) ko "D: anti-spoof résultat inattendu ($SPOOF)";; esac
fi

# ─────────────────── (option) E2E : vrai binaire claude → PONG via proxy ───────────────────
if [ "${RUN_CLAUDE_E2E:-0}" = "1" ]; then
  note ""
  note "=== E2E : vrai binaire claude (token Max monté RO, conteneur --rm) → PONG via proxy ==="
  CV=$(ls /home/ubuntu/.local/share/claude/versions/ 2>/dev/null | sort -V | tail -1)
  if [ -n "$CV" ] && [ -f /home/ubuntu/.claude/.credentials.json ]; then
    PONG=$(timeout 90 docker run --rm --network "$NET_INT" -e https_proxy="http://$PROXY:8888" -e HOME=/home/agent \
      -v "/home/ubuntu/.local/share/claude/versions/$CV":/opt/claude-bin:ro \
      -v /home/ubuntu/.claude/.credentials.json:/seed/.credentials.json:ro --user 0:0 node:22-slim \
      sh -c 'mkdir -p /home/agent/.claude && cp /seed/.credentials.json /home/agent/.claude/ && chmod 600 /home/agent/.claude/.credentials.json && echo "Reponds uniquement: PONG" | /opt/claude-bin -p --model opus --output-format text 2>/dev/null' 2>/dev/null)
    note "  claude → '$PONG'"
    echo "$PONG" | grep -qi "PONG" && ok "E2E: claude répond via proxy (LLM OK, egress non-LLM bloqué)" || ko "E2E: pas de PONG ($PONG)"
  else
    note "  (skip : binaire claude ou credentials introuvables)"
  fi
fi

note ""
note "=== RÉSULTAT : $PASS PASS / $FAIL FAIL ==="
[ "$FAIL" -eq 0 ] && note "PROTOTYPE VERT — LLM joignable, egress non-LLM bloqué, 0 sudo, 0 touche host." || note "ÉCHEC — voir ci-dessus."
exit "$FAIL"
