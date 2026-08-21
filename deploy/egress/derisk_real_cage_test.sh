#!/usr/bin/env bash
# Brique 2 — DÉ-RISQUAGE sur la VRAIE cage moteur (pas le PONG nu du proto).
#
# Le proto (proto_egress_test.sh) prouve le MÉCANISME (réseau --internal + proxy CONNECT)
# avec une image curl générique. Ce test-ci va plus loin : il rejoue l'egress à travers
# les FLAGS EXACTS de la cage du moteur (src/server/projects/workspace-sandbox.ts :
# buildBaseRunArgs — read-only, cap-drop ALL, no-new-privileges, tmpfs /tmp+/run,
# pids/mem/cpu, mount /workspace, env minimal) ET sa VRAIE image (boby-workspace-executor),
# pour confirmer (ou casser) l'estimation 3-4 j AVANT de coder Brique 2.
#
# Tranche 4 questions ouvertes du red-team / réfuteur :
#   T1 cible DOMAINE autorisée  -> joignable à travers la cage durcie
#   T2 hors-allowlist           -> refusée
#   T3 cible IP BRUTE           -> joignable SI l'IP littérale est dans l'allowlist
#                                  (≠ refusée par construction) ; une AUTRE IP reste bloquée
#   T4 DNS / egress direct       -> MORT dans la cage (pas de route, pas de resolver)
#   T5 lifecycle                 -> un teardown `trap EXIT` ne survit PAS à un SIGKILL ;
#                                  un GC par LABEL, lui, récupère les orphelins (pattern prod)
#
# SANS sudo, SANS toucher firewall/systemd. Tout en docker rootless jetable. Idempotent.
# Usage : bash deploy/egress/derisk_real_cage_test.sh

set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DOCKER_HOST="$(/bin/bash "$HERE/../docker-nonruntime-boundary.sh")" || exit 1
export DOCKER_HOST
CAGE_IMAGE="boby-workspace-executor:v1"   # = WORKSPACE_IMAGE_NAME (guards.ts)
PROXY_IMAGE="boby/egress-proxy:latest"     # image proxy maison patchée
RUNID="derisk-$$"                           # label unique de CE run (pas de Date/random ici)
LABEL="boby-egress-run=$RUNID"
NET_INT="${RUNID}-int"; NET_EXT="${RUNID}-ext"; PROXY="${RUNID}-proxy"
WS=""; PASS=0; FAIL=0

note(){ printf '%s\n' "$*"; }
ok(){ printf '  \033[32mPASS\033[0m %s\n' "$*"; PASS=$((PASS+1)); }
ko(){ printf '  \033[31mFAIL\033[0m %s\n' "$*"; FAIL=$((FAIL+1)); }

# GC par LABEL (pattern prod : récupère TOUT ce que ce run a créé, même après un crash).
gc_by_label(){
  local ids nets
  ids=$(docker ps -aq --filter "label=$LABEL" 2>/dev/null)
  [ -n "$ids" ] && docker rm -f $ids >/dev/null 2>&1
  nets=$(docker network ls -q --filter "label=$LABEL" 2>/dev/null)
  [ -n "$nets" ] && docker network rm $nets >/dev/null 2>&1
  return 0
}
cleanup(){ gc_by_label; [ -n "$WS" ] && rm -rf "$WS" 2>/dev/null; }
trap cleanup EXIT
gc_by_label   # purge un éventuel résidu d'un run précédent

docker version >/dev/null 2>&1 || { note "ERREUR : docker rootless indisponible"; exit 2; }
docker image inspect "$CAGE_IMAGE" >/dev/null 2>&1 || { note "ERREUR : image cage $CAGE_IMAGE absente (make sandbox-image / build executor)"; exit 2; }
if ! docker image inspect "$PROXY_IMAGE" >/dev/null 2>&1; then
  docker build -q -t "$PROXY_IMAGE" -f "$HERE/Dockerfile.egress-proxy" "$HERE" >/dev/null || { note "ERREUR build proxy maison"; exit 2; }
fi

WS=$(mktemp -d)   # tient lieu de /workspace (repo) bind-monté, comme la vraie cage

# Flags EXACTS de buildBaseRunArgs (workspace-sandbox.ts) — copiés à l'identique, SAUF
# --network=none remplacé par le réseau --internal, + injection https_proxy/http_proxy.
cage_run(){ # $1=url  $2=use_proxy(1/0)  -> imprime http_code (000 si bloqué)
  local url="$1" useproxy="$2" envp=()
  [ "$useproxy" = "1" ] && envp=(--env "https_proxy=http://$PROXY:8888" --env "http_proxy=http://$PROXY:8888")
  timeout 40 docker run --rm \
    --network "$NET_INT" \
    --cap-drop=ALL --security-opt=no-new-privileges --read-only \
    --tmpfs=/tmp:rw,nosuid,nodev,size=64m --tmpfs=/run:rw,nosuid,nodev,size=8m \
    --pids-limit=256 --memory=512m --cpus=1.0 \
    --workdir=/workspace --mount=type=bind,source="$WS",target=/workspace \
    --env HOME=/tmp --env LANG=C.UTF-8 \
    --env PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    "${envp[@]}" \
    --entrypoint curl "$CAGE_IMAGE" \
    -sS -o /dev/null -w '%{http_code}' --max-time 12 "$url" 2>/dev/null
}

# ── Setup egress : 2 réseaux + sidecar proxy, allowlist = 1 domaine + 1 IP littérale ──
note ""
note "=== Setup : cage durcie (flags moteur réels) sur réseau --internal + proxy maison ==="
docker network create "$NET_INT" --internal --label "$LABEL" >/dev/null
docker network create "$NET_EXT" --label "$LABEL" >/dev/null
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
# Allowlist = la/les cible(s) autorisée(s) : un DOMAINE + une IP littérale (cas audit par IP).
printf '^example\\.com$\n^1\\.1\\.1\\.1$\n' > "$AL"
chmod 644 "$TP" "$AL"   # proxy tourne en nobody (cf proto) : config/allowlist world-readable
docker run -d --name "$PROXY" --network "$NET_EXT" --label "$LABEL" \
  --cap-drop=ALL --security-opt=no-new-privileges \
  -v "$TP":/etc/tinyproxy/tinyproxy.conf:ro -v "$AL":/etc/tinyproxy/allowlist:ro \
  "$PROXY_IMAGE" >/dev/null
docker network connect "$NET_INT" "$PROXY" >/dev/null
sleep 2; rm -f "$TP" "$AL"
docker ps --filter "name=$PROXY" --format '{{.Status}}' | grep -q Up && note "  proxy: up" || { note "  proxy: DOWN"; }

# ── T1 : cible DOMAINE autorisée joignable via la cage durcie ──
note ""; note "=== T1/T2/T3 egress à travers les FLAGS RÉELS de la cage moteur ==="
C=$(cage_run https://example.com 1)
note "  example.com (allowlisté) via cage+proxy = $C"
case "$C" in 2*|3*) ok "T1: cible domaine JOIGNABLE à travers la cage durcie ($C)";; *) ko "T1: cible domaine non jointe ($C)";; esac

# ── T2 : hors-allowlist refusée ──
C=$(cage_run https://api.github.com 1)
note "  api.github.com (hors allowlist) = $C"
[ "$C" = "000" ] && ok "T2: hors-allowlist REFUSÉ (000)" || ko "T2: hors-allowlist non refusé ($C)"

# ── T3 : cible IP BRUTE — joignable SI l'IP littérale est allowlistée ; autre IP bloquée ──
C=$(cage_run https://1.1.1.1 1)
note "  1.1.1.1 (IP littérale DANS l'allowlist) = $C"
case "$C" in 2*|3*|4*) ok "T3a: cible IP BRUTE joignable quand l'IP est allowlistée ($C) → audit par IP POSSIBLE";; *) ko "T3a: IP allowlistée non jointe ($C)";; esac
C=$(cage_run https://8.8.8.8 1)
note "  8.8.8.8 (IP NON allowlistée) = $C"
[ "$C" = "000" ] && ok "T3b: autre IP REFUSÉE (000) → l'allowlist IP est stricte" || ko "T3b: IP non-allowlistée non refusée ($C)"

# ── T4 : DNS / egress direct MORT dans la cage (sans proxy) ──
note ""; note "=== T4 : DNS + egress direct coupés dans la cage (sans proxy) ==="
C=$(cage_run https://example.com 0)         # même cage, SANS https_proxy
note "  example.com SANS proxy (résolution + route directe) = $C"
[ "$C" = "000" ] && ok "T4a: egress direct par NOM mort (000) → pas de DNS, pas de route" || ko "T4a: egress direct par nom non coupé ($C)"
C=$(cage_run https://1.1.1.1 0)             # IP directe, sans proxy
note "  1.1.1.1 SANS proxy (route directe IP) = $C"
[ "$C" = "000" ] && ok "T4b: egress direct par IP mort (000) → réseau --internal sans route" || ko "T4b: egress direct par IP non coupé ($C)"

# ── T5 : lifecycle — trap EXIT ne survit pas à SIGKILL, le GC par label OUI ──
note ""; note "=== T5 : lifecycle (crash mid-run) — le GC par label récupère les orphelins ==="
# Sous-shell qui CRÉE une ressource labellisée puis se fait SIGKILL avant son trap de cleanup.
bash -c '
  trap "docker network rm '"$RUNID"'-orphan >/dev/null 2>&1" EXIT
  docker network create '"$RUNID"'-orphan --label '"$LABEL"' >/dev/null 2>&1
  kill -9 $$            # SIGKILL : le trap EXIT NE se déclenche PAS
' 2>/dev/null
ORPH=$(docker network ls -q --filter "label=$LABEL" --filter "name=${RUNID}-orphan" 2>/dev/null)
[ -n "$ORPH" ] && ok "T5a: après SIGKILL, l'orphelin FUIT (trap EXIT insuffisant) → GC explicite requis" || ko "T5a: pas d'orphelin (test non probant)"
gc_by_label
ORPH=$(docker network ls -q --filter "label=${RUNID}-orphan" 2>/dev/null; docker network ls --format '{{.Name}}' | grep -c "^${RUNID}-orphan$")
LEFT=$(docker network ls --format '{{.Name}}' | grep -c "^${RUNID}-orphan$")
[ "$LEFT" = "0" ] && ok "T5b: GC par label a récupéré l'orphelin (0 reste) → pattern prod valide" || ko "T5b: GC par label n'a pas tout récupéré ($LEFT restant)"

note ""; note "=== RÉSULTAT : $PASS PASS / $FAIL FAIL ==="
[ "$FAIL" -eq 0 ] && note "DÉ-RISQUAGE VERT — la vraie cage durcie tient l'egress allowlist (domaine+IP), DNS mort, GC OK." || note "ÉCHEC — voir ci-dessus."
exit "$FAIL"
