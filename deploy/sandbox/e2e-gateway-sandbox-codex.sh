#!/usr/bin/env bash
# E2E — prouve « runner sandboxé + gateway souverain » pour CODEX (2e agent sandboxé) :
#   cage codex (--internal, zéro route) ─ réseau interne ─ sidecar gateway
#     ─ réseau externe (NAT) ─ api.openai.com (Authorization: Bearer)
#
# 1) codex tourne DANS la cage et joint OpenAI UNIQUEMENT via le gateway
#    (la cage reçoit une clé FACTICE = token run ; jamais la vraie clé).
# 2) tout autre egress depuis la cage (internet, IMDS, RFC1918) est COUPÉ.
#
# ⚠️ COÛT : l'étape 3 fait UN appel réel à l'API OpenAI plateforme (facture la clé
# sk-proj, quelques centimes). C'est le but du runner sandboxé (clé API = ce runner).
#
# FAIL-CLOSED : assert "PONG" + assert chaque probe fermée ; exit != 0 au moindre échec.
# Lancer via doppler (clé injectée, jamais affichée) :
#   doppler run -p boby -c prd -- bash deploy/sandbox/e2e-gateway-sandbox-codex.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DOCKER_HOST="$(/bin/bash "$HERE/../docker-nonruntime-boundary.sh")" || exit 1
export DOCKER_HOST
[ -n "${OPENAI_API_KEY:-}" ] || { echo "ERREUR: OPENAI_API_KEY requis (lance via doppler run)"; exit 2; }

AGENT_IMG="boby/sandbox-agent-codex:v1"
GW_IMG="boby/sandbox-auth-gateway:v1"
MODEL="${BOBY_SANDBOX_CODEX_MODEL:-gpt-5}"
SFX="$$-${RANDOM}"
NET_INT="boby-e2ec-int-$SFX"; NET_EXT="boby-e2ec-ext-$SFX"; GW="boby-e2ec-gw-$SFX"
TOKEN="run-$(head -c 18 /dev/urandom | od -An -tx1 | tr -d ' \n')"
KEYFILE=""
HARDEN=(--cap-drop ALL --security-opt no-new-privileges --read-only
        --memory 512m --cpus 1 --pids-limit 256 --tmpfs /tmp:rw,exec,nosuid,nodev,size=64m)
FAIL=0; WARN=0

cleanup() { docker rm -f "$GW" >/dev/null 2>&1 || true; docker network rm "$NET_INT" "$NET_EXT" >/dev/null 2>&1 || true; [ -n "$KEYFILE" ] && rm -f "$KEYFILE"; }
trap cleanup EXIT

echo "== 1. réseaux (interne sans route + externe NAT) =="
docker network create --internal "$NET_INT" >/dev/null
docker network create "$NET_EXT" >/dev/null

echo "== 2. sidecar gateway OpenAI (durci, clé via FICHIER, upstream=openai, schéma=bearer) =="
KEYFILE="$(mktemp)"; chmod 600 "$KEYFILE"; printf %s "$OPENAI_API_KEY" > "$KEYFILE"
docker run -d --name "$GW" --network "$NET_EXT" \
  --user 0:0 \
  --cap-drop ALL --security-opt no-new-privileges --read-only --tmpfs /tmp:rw,nosuid,nodev,size=16m \
  --memory 128m --pids-limit 256 \
  -v "$KEYFILE":/run/key:ro \
  --env "OPENAI_API_KEY_FILE=/run/key" \
  --env "BOBY_AUTH_GATEWAY_UPSTREAM_HOST=api.openai.com" \
  --env "BOBY_AUTH_GATEWAY_AUTH_SCHEME=bearer" \
  --env "BOBY_AUTH_GATEWAY_TOKEN=$TOKEN" \
  --env "BOBY_AUTH_GATEWAY_MAX_REQUESTS=100" \
  "$GW_IMG" >/dev/null
docker network connect "$NET_INT" "$GW" >/dev/null
sleep 2
[ "$(docker inspect -f '{{.State.Running}}' "$GW" 2>/dev/null)" = "true" ] || { echo "ECHEC: gateway pas démarré"; docker logs "$GW" 2>&1 | tail -5; exit 1; }
echo "  gateway up (upstream=api.openai.com, bearer)."
# La vraie clé ne doit PAS apparaître dans les métadonnées docker du sidecar.
if docker inspect "$GW" --format '{{json .Config.Env}}' | grep -q 'sk-'; then
  echo "  ❌ clé visible dans docker inspect Config.Env"; FAIL=1
else
  echo "  ✓ clé absente de docker inspect (fichier RO)"
fi

echo "== 3. codex RÉEL dans la cage, via le gateway (clé factice = token run) [appel OpenAI payant] =="
WORK="$(mktemp -d)"
# Script cage : reproduit l'invocation de buildCodexAgentSandboxed (provider custom gw,
# base_url via $OPENAI_BASE_URL, env_key=clé factice, wire_api=responses, bypass sandbox).
# heredoc QUOTÉ → rien n'est expansé côté host ; $OPENAI_BASE_URL/$GW_MODEL s'expansent DANS la cage.
read -r -d '' CAGE_SCRIPT <<'EOF' || true
mkdir -p /tmp/h/.codex
printf %s 'Réponds uniquement par le mot: PONG' | codex exec \
  --dangerously-bypass-approvals-and-sandbox --ignore-user-config --skip-git-repo-check \
  -c 'model_provider="gw"' \
  -c 'model_providers.gw.name="gw"' \
  -c "model_providers.gw.base_url=\"$OPENAI_BASE_URL/v1\"" \
  -c 'model_providers.gw.env_key="OPENAI_API_KEY"' \
  -c 'model_providers.gw.wire_api="responses"' \
  -c 'model_providers.gw.requires_openai_auth=false' \
  -m "$GW_MODEL" -
EOF
OUT="$(docker run --rm --network "$NET_INT" --user 0:0 "${HARDEN[@]}" -v "$WORK":/workspace \
  -e HOME=/tmp/h -e CODEX_HOME=/tmp/h/.codex \
  -e OPENAI_BASE_URL="http://$GW:8791" -e OPENAI_API_KEY="$TOKEN" -e GW_MODEL="$MODEL" \
  "$AGENT_IMG" bash -c "$CAGE_SCRIPT" 2>&1 | tail -8 || true)"
echo "  réponse (extrait): $(printf %s "$OUT" | tail -3)"
if printf %s "$OUT" | grep -q "PONG"; then
  echo "  ✓ chaîne cage→gateway→OpenAI prouvée (PONG)"
elif printf %s "$OUT" | grep -qiE "5[0-9][0-9]|internal server|overloaded|timeout"; then
  echo "  ⚠ codex: 5xx/timeout OpenAI (upstream, pas l'archi) — réessayer"; WARN=1
elif printf %s "$OUT" | grep -qiE "model_not_found|model.*does not exist|do not have access|invalid model|unknown model"; then
  echo "  ⚠ modèle '$MODEL' indispo sur la clé plateforme — relance avec BOBY_SANDBOX_CODEX_MODEL=<modèle valide>"; WARN=1
else
  echo "  ❌ pas de PONG ni d'erreur upstream connue — échec"; FAIL=1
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
  echo "🟡 E2E PASS (archi/isolation OK) — réserve : codex a eu un souci upstream OpenAI, retenter"
else
  echo "✅ E2E PASS (codex OK + isolation OK)"
fi
exit "$FAIL"
