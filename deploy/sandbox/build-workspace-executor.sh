#!/usr/bin/env bash
# PR5 — Build de l'image workspace executor pour Docker rootless.
#
# Idempotent : si l'image existe déjà avec le tag attendu, no-op (sauf
# si BOBY_FORCE_REBUILD=1). N'active PAS le write — le flip de
# BOBY_SANDBOX_ACTIVE et la vérification de REAL_WORKSPACE_SANDBOX_WIRED
# restent à la charge de l'admin après vérification du build.
#
# Pré-requis :
#   - Docker rootless installé et configuré (cf docs sysadmin)
#   - `docker context inspect default` doit pointer vers /run/user/<uid>/docker.sock
#
# Usage :
#   ./build-workspace-executor.sh           # build si absent
#   BOBY_FORCE_REBUILD=1 ./build-workspace-executor.sh   # force rebuild

set -euo pipefail

IMAGE_NAME="boby-workspace-executor:v1"
DOCKERFILE="$(dirname "$0")/workspace-executor.Dockerfile"
CONTEXT_DIR="$(dirname "$0")"

if [[ ! -f "$DOCKERFILE" ]]; then
  echo "[boby-build] ERREUR : Dockerfile introuvable : $DOCKERFILE" >&2
  exit 1
fi

# 1. Vérifie que docker répond (rootless).
if ! docker version --format '{{.Server.Version}}' >/dev/null 2>&1; then
  cat >&2 <<EOF
[boby-build] ERREUR : Docker daemon injoignable.
  - vérifier que le service rootless tourne (systemctl --user status docker)
  - vérifier DOCKER_HOST=unix:///run/user/\$(id -u)/docker.sock
EOF
  exit 2
fi

# 2. Sniff rootless minimal (refuse rootful pour PR5).
ENDPOINT=$(docker context inspect default --format '{{.Endpoints.docker.Host}}' 2>/dev/null || echo "")
if [[ ! "$ENDPOINT" =~ ^unix:///run/user/[0-9]+/ ]] && [[ ! "$ENDPOINT" =~ /\.docker/run/docker\.sock$ ]]; then
  cat >&2 <<EOF
[boby-build] REFUS : Docker context "$ENDPOINT" n'est pas rootless.
  PR5 refuse explicitement le mode rootful (audit Bibi).
  Installer Docker rootless : https://docs.docker.com/engine/security/rootless/
EOF
  exit 3
fi

# 3. Skip si image déjà présente (sauf BOBY_FORCE_REBUILD).
if [[ "${BOBY_FORCE_REBUILD:-0}" != "1" ]]; then
  if docker image inspect "$IMAGE_NAME" --format '{{.Id}}' >/dev/null 2>&1; then
    echo "[boby-build] $IMAGE_NAME déjà présent. Skip (BOBY_FORCE_REBUILD=1 pour forcer)."
    docker image inspect "$IMAGE_NAME" --format 'Image: {{.Id}}  Created: {{.Created}}'
    exit 0
  fi
fi

# 4. Build.
echo "[boby-build] Build $IMAGE_NAME depuis $DOCKERFILE..."
docker build \
  --tag "$IMAGE_NAME" \
  --file "$DOCKERFILE" \
  --progress=plain \
  "$CONTEXT_DIR"

# 5. Smoke local : git --version dans le container, sans network.
echo "[boby-build] Smoke : git --version dans le container..."
docker run --rm --network=none --cap-drop=ALL --security-opt=no-new-privileges \
  "$IMAGE_NAME" git --version

echo ""
echo "[boby-build] OK. Image $IMAGE_NAME prête."
echo ""
echo "Pour activer le workspace-write côté boby :"
echo "  1. Vérifier que /api/sandbox/status renvoie dockerRootless:true + workspaceImageAvailable:true"
echo "  2. Set BOBY_SANDBOX_ACTIVE=true dans la config Doppler / .env du service"
echo "  3. systemctl restart boby.service"
echo "  4. /api/sandbox/status doit alors retourner writeEnabled:true"
echo ""
echo "REAL_WORKSPACE_SANDBOX_WIRED est déjà flippé à true côté code (PR5)."
