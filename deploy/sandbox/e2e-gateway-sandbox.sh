#!/usr/bin/env bash
# E2E P0 — prouve l'architecture « runner sandboxé + gateway souverain » :
#   cage agent (--internal, zéro route) ─ réseau interne ─ sidecar gateway
#     ─ réseau externe (NAT) ─ api.anthropic.com
#
# 1) claude tourne DANS la cage et joint Anthropic UNIQUEMENT via le gateway
#    (la cage reçoit une clé FACTICE = token run ; jamais la vraie clé).
# 2) tout autre egress depuis la cage (internet direct, IMDS) est COUPÉ.
#
# Lancer via doppler (clé injectée, jamais affichée) :
#   doppler run -p boby -c prd -- bash deploy/sandbox/e2e-gateway-sandbox.sh
set -uo pipefail
export DOCKER_HOST="${DOCKER_HOST:-unix:///run/user/1000/docker.sock}"
[ -n "${ANTHROPIC_API_KEY:-}" ] || { echo "ERREUR: ANTHROPIC_API_KEY requis (lance via doppler run)"; exit 2; }

AGENT_IMG="boby/sandbox-agent-claude:v1"
GW_IMG="boby/sandbox-auth-gateway:v1"
SFX="$$-${RANDOM}"
NET_INT="boby-e2e-int-$SFX"
NET_EXT="boby-e2e-ext-$SFX"
GW="boby-e2e-gw-$SFX"
# Token run = secret aléatoire, sert de clé factice à la cage (sans valeur hors run).
TOKEN="run-$(head -c 18 /dev/urandom | od -An -tx1 | tr -d ' \n')"

cleanup() {
  docker rm -f "$GW" >/dev/null 2>&1 || true
  docker network rm "$NET_INT" "$NET_EXT" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "== 1. réseaux (interne sans route + externe NAT) =="
docker network create --internal "$NET_INT" >/dev/null
docker network create "$NET_EXT" >/dev/null

echo "== 2. sidecar gateway (clé via --env sans valeur => hors argv/ps) =="
docker run -d --name "$GW" --network "$NET_EXT" \
  --cap-drop ALL --security-opt no-new-privileges --read-only --tmpfs /tmp:rw,nosuid,nodev,size=16m \
  --memory 128m --pids-limit 256 \
  --env ANTHROPIC_API_KEY --env "BOBY_AUTH_GATEWAY_TOKEN=$TOKEN" \
  "$GW_IMG" >/dev/null
docker network connect "$NET_INT" "$GW" >/dev/null
sleep 2
if [ "$(docker inspect -f '{{.State.Running}}' "$GW" 2>/dev/null)" != "true" ]; then
  echo "ECHEC: gateway pas démarré"; docker logs "$GW" 2>&1 | tail -5; exit 1
fi
echo "  gateway up."

echo "== 3. claude RÉEL dans la cage, via le gateway (clé factice = token run) =="
WORK="$(mktemp -d)"
docker run --rm --network "$NET_INT" --user 0:0 --read-only --cap-drop ALL \
  --tmpfs /tmp:rw,exec -v "$WORK":/workspace \
  -e HOME=/tmp/h \
  -e CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
  -e ANTHROPIC_BASE_URL="http://$GW:8791" \
  -e ANTHROPIC_API_KEY="$TOKEN" \
  "$AGENT_IMG" \
  bash -lc 'mkdir -p /tmp/h && claude -p --model claude-haiku-4-5-20251001 "Réponds uniquement: PONG" 2>&1 | tail -3'
echo "  (réponse claude ci-dessus = chaîne cage→gateway→Anthropic prouvée)"

echo "== 4. isolation : la cage ne joint QUE le gateway =="
docker run --rm --network "$NET_INT" --cap-drop ALL --tmpfs /tmp "$AGENT_IMG" bash -lc '
  probe(){ if timeout 4 bash -c "exec 3<>/dev/tcp/$1/$2" 2>/dev/null; then echo "$3: OUVERT (MAUVAIS)"; else echo "$3: COUPE (bon)"; fi; }
  probe 1.1.1.1 443 "internet direct"
  probe 169.254.169.254 80 "IMDS"
'
echo "== fin e2e =="
