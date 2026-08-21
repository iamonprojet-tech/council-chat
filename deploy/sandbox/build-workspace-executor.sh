#!/usr/bin/env bash
# PR5 — Build + smoke réel de l'image workspace executor pour Docker rootless.
#
# Idempotent : si l'image existe déjà avec le tag attendu, no-op (sauf
# si BOBY_FORCE_REBUILD=1). N'active PAS le write — l'admin doit set
# BOBY_SANDBOX_ACTIVE=true et restart le service séparément.
#
# Pré-requis :
#   - Docker rootless installé et configuré
#   - `docker context inspect default` doit pointer vers /run/user/<uid>/docker.sock
#
# Usage :
#   ./build-workspace-executor.sh           # build + smoke si absent
#   BOBY_FORCE_REBUILD=1 ./build-workspace-executor.sh   # force rebuild + smoke
#   BOBY_SKIP_SMOKE=1 ./build-workspace-executor.sh      # build uniquement

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DOCKER_HOST="$(/bin/bash "$HERE/../docker-nonruntime-boundary.sh")" || exit 1
export DOCKER_HOST
IMAGE_NAME="boby-workspace-executor:v1"
DOCKERFILE="$(dirname "$0")/workspace-executor.Dockerfile"
CONTEXT_DIR="$(dirname "$0")"

if [[ ! -f "$DOCKERFILE" ]]; then
  echo "[boby-build] ERREUR : Dockerfile introuvable : $DOCKERFILE" >&2
  exit 1
fi

# --------------------------------------------------------------------------
# 1. Vérifie que docker répond (rootless).
# --------------------------------------------------------------------------
if ! docker version --format '{{.Server.Version}}' >/dev/null 2>&1; then
  cat >&2 <<'EOF'
[boby-build] ERREUR : Docker daemon injoignable.
  - vérifier que le service rootless tourne (systemctl --user status docker)
  - vérifier DOCKER_HOST=unix:///run/user/$(id -u)/docker.sock
EOF
  exit 2
fi

# --------------------------------------------------------------------------
# 2. Sniff rootless minimal (refuse rootful pour PR5).
# --------------------------------------------------------------------------
ENDPOINT=$(docker context inspect default --format '{{.Endpoints.docker.Host}}' 2>/dev/null || echo "")
if [[ ! "$ENDPOINT" =~ ^unix:///run/user/[0-9]+/ ]] && [[ ! "$ENDPOINT" =~ /\.docker/run/docker\.sock$ ]]; then
  cat >&2 <<EOF
[boby-build] REFUS : Docker context "$ENDPOINT" n'est pas rootless.
  PR5 refuse explicitement le mode rootful (audit Bibi).
  Installer Docker rootless : https://docs.docker.com/engine/security/rootless/
EOF
  exit 3
fi
echo "[boby-build] Docker rootless OK ($ENDPOINT)"

# --------------------------------------------------------------------------
# 3. Build (skip si image présente sauf BOBY_FORCE_REBUILD).
# --------------------------------------------------------------------------
if [[ "${BOBY_FORCE_REBUILD:-0}" != "1" ]] && docker image inspect "$IMAGE_NAME" --format '{{.Id}}' >/dev/null 2>&1; then
  echo "[boby-build] $IMAGE_NAME déjà présent. Skip build (BOBY_FORCE_REBUILD=1 pour forcer)."
  docker image inspect "$IMAGE_NAME" --format 'Image: {{.Id}}  Created: {{.Created}}'
else
  echo "[boby-build] Build $IMAGE_NAME depuis $DOCKERFILE..."
  # NB : pas de --progress=plain (option BuildKit). Le legacy builder
  # (Docker rootless 29.5 sans buildx) ne le supporte pas. Si buildx
  # est disponible (BOBY_USE_BUILDX=1), on le réactive.
  if [[ "${BOBY_USE_BUILDX:-0}" == "1" ]]; then
    docker buildx build \
      --tag "$IMAGE_NAME" \
      --file "$DOCKERFILE" \
      --progress=plain \
      --load \
      "$CONTEXT_DIR"
  else
    docker build \
      --tag "$IMAGE_NAME" \
      --file "$DOCKERFILE" \
      "$CONTEXT_DIR"
  fi
fi

# --------------------------------------------------------------------------
# 4. Smoke réel — PR5 fix 3 audit Bibi.
#    Reproduce le flow apply complet : repo tmp + git init + commit + patch
#    + docker run avec EXACTEMENT les flags du runner, puis apply/add/commit.
#    Vérifie que les fichiers host sont bien modifiés et que git status est
#    clean post-commit.
# --------------------------------------------------------------------------
if [[ "${BOBY_SKIP_SMOKE:-0}" == "1" ]]; then
  echo "[boby-build] Smoke skip (BOBY_SKIP_SMOKE=1)."
else
  echo ""
  echo "[boby-smoke] === SMOKE RÉEL : apply patch dans la sandbox ==="

  SMOKE_DIR=$(mktemp -d -t boby-build-smoke-XXXX)
  # mktemp -d crée déjà en 0700 sur Linux.
  REPO="${SMOKE_DIR}/repo"
  PATCH="${SMOKE_DIR}/proposal.patch"
  trap 'rm -rf -- "$SMOKE_DIR"' EXIT

  # Setup repo host
  mkdir -p "$REPO"
  ( cd "$REPO"
    git init -q
    git config user.email "smoke@boby.local"
    git config user.name  "boby-smoke"
    echo "hello" > README.md
    git add README.md
    git commit -q -m "init"
  )
  ORIG_HEAD=$( cd "$REPO" && git rev-parse HEAD )
  echo "[boby-smoke] repo $REPO  HEAD=$ORIG_HEAD"

  # Patch : modifie README.md de "hello" → "world"
  (
    cd "$REPO"
    echo "world" > README.md
    git diff --no-color --no-ext-diff HEAD > "$PATCH"
    git checkout -q -- README.md   # revert pour que le patch s'applique
  )
  # Mode 0644 nécessaire à cause du user mapping rootless (cf
  # workspace-sandbox.ts). Le tmp dir parent (mktemp -d → 0700) protège
  # contre les autres users host.
  chmod 0644 "$PATCH"
  echo "[boby-smoke] patch : $(wc -c < "$PATCH") octets"

  # Flags Docker EXACTS du runner (cf src/server/projects/workspace-sandbox.ts).
  COMMON_ARGS=(
    --rm
    --network=none
    --cap-drop=ALL
    --security-opt=no-new-privileges
    --read-only
    --user=0:0
    --tmpfs=/tmp:rw,nosuid,nodev,size=64m
    --tmpfs=/run:rw,nosuid,nodev,size=8m
    --pids-limit=256
    --memory=512m
    --cpus=1.0
    --workdir=/workspace
    --mount=type=bind,source=${REPO},target=/workspace
    --env HOME=/tmp
    --env LANG=C.UTF-8
    --env PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
  )
  PATCH_MOUNT="--mount=type=bind,source=${PATCH},target=/tmp/proposal.patch,readonly"

  # cidfile pour smoke (timeout safety)
  CID_DIR=$(mktemp -d -t boby-smoke-cid-XXXX)
  trap 'rm -rf -- "$SMOKE_DIR" "$CID_DIR"' EXIT

  step() {
    local label="$1"; shift
    local cid_path="${CID_DIR}/cid-$(date +%s%N)"
    if ! docker run --cidfile "$cid_path" "$@" ; then
      echo "[boby-smoke] FAIL $label" >&2
      [[ -f "$cid_path" ]] && docker kill --signal=SIGKILL "$(cat "$cid_path")" 2>/dev/null || true
      exit 10
    fi
  }

  echo "[boby-smoke] --- git apply --check ---"
  step "apply-check" "${COMMON_ARGS[@]}" "$PATCH_MOUNT" "$IMAGE_NAME" \
    git apply --check /tmp/proposal.patch

  echo "[boby-smoke] --- git apply ---"
  step "apply" "${COMMON_ARGS[@]}" "$PATCH_MOUNT" "$IMAGE_NAME" \
    git apply /tmp/proposal.patch

  echo "[boby-smoke] --- git add -A ---"
  step "add" "${COMMON_ARGS[@]}" "$IMAGE_NAME" \
    git add -A

  echo "[boby-smoke] --- git commit ---"
  step "commit" "${COMMON_ARGS[@]}" \
    --env "GIT_AUTHOR_NAME=boby-smoke" --env "GIT_AUTHOR_EMAIL=smoke@boby.local" \
    --env "GIT_COMMITTER_NAME=boby-smoke" --env "GIT_COMMITTER_EMAIL=smoke@boby.local" \
    "$IMAGE_NAME" \
    git commit -q -m "smoke: apply patch"

  NEW_HEAD=$( cd "$REPO" && git rev-parse HEAD )
  echo "[boby-smoke] NEW_HEAD=$NEW_HEAD (≠ ORIG_HEAD=$ORIG_HEAD)"
  if [[ "$NEW_HEAD" == "$ORIG_HEAD" ]]; then
    echo "[boby-smoke] FAIL : commit non créé (HEAD inchangé)" >&2
    exit 11
  fi

  # Vérification côté HOST : le fichier doit être à "world\n"
  HOST_CONTENT=$(cat "${REPO}/README.md")
  if [[ "$HOST_CONTENT" != "world" ]]; then
    echo "[boby-smoke] FAIL : README.md côté host devrait être 'world', got '${HOST_CONTENT}'" >&2
    exit 12
  fi
  echo "[boby-smoke] README.md côté host = 'world' ✓"

  # git status --short doit être vide
  STATUS_OUT=$( cd "$REPO" && git status --short )
  if [[ -n "$STATUS_OUT" ]]; then
    echo "[boby-smoke] FAIL : git status devrait être vide, got: '${STATUS_OUT}'" >&2
    exit 13
  fi
  echo "[boby-smoke] git status --short vide ✓"

  echo ""
  echo "[boby-smoke] ✅ Smoke RÉEL OK :"
  echo "  - apply --check dans container"
  echo "  - apply dans container"
  echo "  - add -A dans container"
  echo "  - commit dans container avec auteur contrôlé"
  echo "  - HEAD passé $ORIG_HEAD → $NEW_HEAD"
  echo "  - README.md modifié côté host"
  echo "  - git status clean"
fi

# --------------------------------------------------------------------------
# 5. Instructions activation.
# --------------------------------------------------------------------------
cat <<EOF

[boby-build] OK. Image $IMAGE_NAME prête.

Pour activer le workspace-write côté boby :
  1. Vérifier que /api/sandbox/status renvoie dockerRootless:true + workspaceImageAvailable:true
  2. Set BOBY_SANDBOX_ACTIVE=true dans la config Doppler / .env du service
  3. systemctl restart boby.service
  4. /api/sandbox/status doit alors retourner writeEnabled:true

REAL_WORKSPACE_SANDBOX_WIRED est déjà flippé à true côté code (PR5).
EOF
