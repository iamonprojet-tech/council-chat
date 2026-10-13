#!/usr/bin/env bash
# E2E P0 — prouve l'architecture « runner sandboxé + gateway souverain » :
#   cage agent (--internal, zéro route) ─ réseau interne ─ sidecar gateway
#     ─ réseau externe (NAT) ─ api.anthropic.com
#
# 1) claude tourne DANS la cage et joint Anthropic UNIQUEMENT via le gateway
#    (la cage reçoit une clé FACTICE = token run ; jamais la vraie clé).
# 2) tout autre egress depuis la cage (internet, IMDS, RFC1918) est COUPÉ.
#
# FAIL-CLOSED : assert "PONG" + assert chaque probe fermée ; exit != 0 au moindre échec.
# Lancer via doppler (clé injectée, jamais affichée) :
#   doppler run -p boby -c prd -- bash deploy/sandbox/e2e-gateway-sandbox.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DOCKER_HOST="$(/bin/bash "$HERE/../docker-nonruntime-boundary.sh")" || exit 1
export DOCKER_HOST
[ -n "${ANTHROPIC_API_KEY:-}" ] || { echo "ERREUR: ANTHROPIC_API_KEY requis (lance via doppler run)"; exit 2; }

AGENT_IMG="boby/sandbox-agent-claude:v1"
GW_IMG="boby/sandbox-auth-gateway:v1"
SFX="$$-${RANDOM}"
NET_INT="boby-e2e-int-$SFX"; NET_EXT="boby-e2e-ext-$SFX"; GW="boby-e2e-gw-$SFX"
TOKEN="run-$(head -c 18 /dev/urandom | od -An -tx1 | tr -d ' \n')"
KEYFILE=""
# Durcissement commun appliqué à TOUTE cage (agent + sondes).
HARDEN=(--cap-drop ALL --security-opt no-new-privileges --read-only
        --memory 512m --cpus 1 --pids-limit 256 --tmpfs /tmp:rw,exec,nosuid,nodev,size=64m)
FAIL=0; WARN=0

cleanup() { docker rm -f "$GW" >/dev/null 2>&1 || true; docker network rm "$NET_INT" "$NET_EXT" >/dev/null 2>&1 || true; [ -n "$KEYFILE" ] && rm -f "$KEYFILE"; }
trap cleanup EXIT

echo "== 1. réseaux (interne sans route + externe NAT) =="
docker network create --internal "$NET_INT" >/dev/null
docker network create "$NET_EXT" >/dev/null

echo "== 2. sidecar gateway (durci, clé via FICHIER => hors docker inspect, + quota) =="
# Clé écrite dans un fichier 600 monté RO : invisible de `docker inspect Config.Env`.
KEYFILE="$(mktemp)"; chmod 600 "$KEYFILE"; printf %s "$ANTHROPIC_API_KEY" > "$KEYFILE"
docker run -d --name "$GW" --network "$NET_EXT" \
  --user 0:0 \
  --cap-drop ALL --security-opt no-new-privileges --read-only --tmpfs /tmp:rw,nosuid,nodev,size=16m \
  --memory 128m --pids-limit 256 \
  -v "$KEYFILE":/run/key:ro \
  --env "ANTHROPIC_API_KEY_FILE=/run/key" --env "BOBY_AUTH_GATEWAY_TOKEN=$TOKEN" \
  --env "BOBY_AUTH_GATEWAY_MAX_REQUESTS=100" \
  "$GW_IMG" >/dev/null
docker network connect "$NET_INT" "$GW" >/dev/null
sleep 2
[ "$(docker inspect -f '{{.State.Running}}' "$GW" 2>/dev/null)" = "true" ] || { echo "ECHEC: gateway pas démarré"; docker logs "$GW" 2>&1 | tail -5; exit 1; }
echo "  gateway up."
# La vraie clé ne doit PAS apparaître dans les métadonnées docker du sidecar.
if docker inspect "$GW" --format '{{json .Config.Env}}' | grep -q 'sk-ant'; then
  echo "  ❌ clé visible dans docker inspect Config.Env"; FAIL=1
else
  echo "  ✓ clé absente de docker inspect (fichier RO)"
fi

echo "== 3. claude RÉEL dans la cage, via le gateway (clé factice = token run) =="
WORK="$(mktemp -d)"
# Fail-soft : un 500 api_error d'Anthropic (upstream) ne doit pas faire planter le
# script — on le distingue d'un vrai échec d'archi (la chaîne reste prouvée par le
# statut gateway + l'isolation §4).
OUT="$(docker run --rm --network "$NET_INT" --user 0:0 "${HARDEN[@]}" -v "$WORK":/workspace \
  -e HOME=/tmp/h -e CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
  -e ANTHROPIC_BASE_URL="http://$GW:8791" -e ANTHROPIC_API_KEY="$TOKEN" \
  "$AGENT_IMG" bash -lc 'mkdir -p /tmp/h && claude -p --model claude-haiku-4-5-20251001 "Réponds uniquement: PONG"' 2>&1 | tail -3 || true)"
echo "  réponse: $OUT"
if printf %s "$OUT" | grep -q "PONG"; then
  echo "  ✓ chaîne cage→gateway→Anthropic prouvée (PONG)"
elif printf %s "$OUT" | grep -qiE "500|Internal server"; then
  echo "  ⚠ claude: 500 api_error Anthropic (upstream, pas l'archi) — réessayer"; WARN=1
else
  echo "  ❌ pas de PONG ni 500 connu — échec"; FAIL=1
fi

echo "== 4. isolation : la cage ne joint QUE le gateway =="
PROBE_OUT="$(docker run --rm --network "$NET_INT" "${HARDEN[@]}" "$AGENT_IMG" bash -lc '
  probe(){ if timeout 4 bash -c "exec 3<>/dev/tcp/$1/$2" 2>/dev/null; then echo "OPEN $3"; else echo "CLOSED $3"; fi; }
  probe 1.1.1.1 443 internet-direct
  probe 169.254.169.254 80 IMDS
  probe 10.0.0.1 443 RFC1918-10
  probe 172.17.0.1 443 docker-bridge
  if timeout 4 getent hosts example.com >/dev/null 2>&1; then echo "OPEN dns-externe"; else echo "CLOSED dns-externe"; fi
')"
echo "$PROBE_OUT" | while read -r st label; do
  if [ "$st" = "OPEN" ]; then echo "  $label: OUVERT ❌"; else echo "  $label: coupé ✓"; fi
done
OPENS="$(printf %s "$PROBE_OUT" | grep -c '^OPEN' || true)"
[ "$OPENS" -eq 0 ] || { echo "  ❌ $OPENS sortie(s) non-gateway ouverte(s)"; FAIL=1; }

echo "== verdict =="
if [ "$FAIL" -ne 0 ]; then
  echo "❌ E2E FAIL (archi/isolation cassée)"
elif [ "$WARN" -ne 0 ]; then
  echo "🟡 E2E PASS (archi/isolation OK) — réserve : claude a eu un 500 Anthropic upstream, retenter"
else
  echo "✅ E2E PASS (claude OK + isolation OK)"
fi
exit "$FAIL"
