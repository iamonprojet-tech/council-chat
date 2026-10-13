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
DOCKER_HOST="$(/bin/bash "$HERE/../docker-nonruntime-boundary.sh")" || exit 1
export DOCKER_HOST

CLAUDE_BIN="$(readlink -f "$(command -v claude)" 2>/dev/null || true)"
if [ -z "$CLAUDE_BIN" ] || [ ! -x "$CLAUDE_BIN" ]; then
  echo "ERREUR: binaire claude introuvable dans le PATH." >&2
  exit 1
fi

# Pinning supply-chain : vérifie le sha256 du binaire claude bakerisé. Rejette un
# binaire inattendu (tampered / version différente prise dans le PATH). Override
# explicite pour un upgrade volontaire : BOBY_CLAUDE_SHA256=<nouveau> ./build-agent-claude.sh
# Claude Code 2.1.231, vérifié sur le binaire autonome du VPS le 2026-08-16.
EXPECTED_SHA="${BOBY_CLAUDE_SHA256:-47a01daebf794f6c86c13d1875ad6e5be0627029ad8600731161f24018ecde5b}"
ACTUAL_SHA="$(sha256sum "$CLAUDE_BIN" | awk '{print $1}')"
echo "claude sha256: $ACTUAL_SHA"
if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  echo "ERREUR: sha256 du binaire claude inattendu (attendu $EXPECTED_SHA)." >&2
  echo "  Upgrade volontaire ? relance avec : BOBY_CLAUDE_SHA256=$ACTUAL_SHA $0" >&2
  exit 1
fi

CTX="$(mktemp -d)"
cleanup() { rm -f "$CTX/Dockerfile" "$CTX/claude" "$CTX/workspace-supervisor.sh"; rmdir "$CTX" 2>/dev/null || true; }
trap cleanup EXIT

cp "$HERE/Dockerfile.agent-claude" "$CTX/Dockerfile"
cp "$CLAUDE_BIN" "$CTX/claude"
cp "$HERE/workspace-supervisor.sh" "$CTX/workspace-supervisor.sh"

echo "Build $TAG (claude = $CLAUDE_BIN, $(du -h "$CLAUDE_BIN" | cut -f1)) ..."
docker build -t "$TAG" "$CTX"

echo
echo "Smoke (offline, réseau coupé) :"
docker run --rm --network=none "$TAG" claude --version
