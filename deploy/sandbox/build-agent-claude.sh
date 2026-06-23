#!/usr/bin/env bash
# Build l'image agent sandbox boby (CLI claude baké) — P0 « runner sandboxé réel ».
#
# Stage le binaire claude de l'hôte (pinné) dans un contexte de build temporaire :
# le binaire (~223M) n'est PAS versionné. Pas d'install via curl|sh (§9).
# Le Dockerfile (deploy/sandbox/Dockerfile.agent-claude) est, lui, versionné.
#
# Usage : deploy/sandbox/build-agent-claude.sh [TAG]
set -euo pipefail

TAG="${1:-boby/sandbox-agent-claude:v1}"
HERE="$(cd "$(dirname "$0")" && pwd)"
export DOCKER_HOST="${DOCKER_HOST:-unix:///run/user/1000/docker.sock}"

CLAUDE_BIN="$(readlink -f "$(command -v claude)" 2>/dev/null || true)"
if [ -z "$CLAUDE_BIN" ] || [ ! -x "$CLAUDE_BIN" ]; then
  echo "ERREUR: binaire claude introuvable dans le PATH." >&2
  exit 1
fi

CTX="$(mktemp -d)"
cleanup() { rm -f "$CTX/Dockerfile" "$CTX/claude"; rmdir "$CTX" 2>/dev/null || true; }
trap cleanup EXIT

cp "$HERE/Dockerfile.agent-claude" "$CTX/Dockerfile"
cp "$CLAUDE_BIN" "$CTX/claude"

echo "Build $TAG (claude = $CLAUDE_BIN, $(du -h "$CLAUDE_BIN" | cut -f1)) ..."
docker build -t "$TAG" "$CTX"

echo
echo "Smoke (offline, réseau coupé) :"
docker run --rm --network=none "$TAG" claude --version
