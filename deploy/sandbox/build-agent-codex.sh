#!/usr/bin/env bash
# Build l'image agent sandbox boby (CLI codex baké) — codex = 2e agent sandboxé.
#
# Stage le binaire codex VENDORED (Rust musl-static) dans un contexte de build
# temporaire : le binaire n'est PAS versionné. Pas d'install via curl|sh (§9).
# Le Dockerfile (deploy/sandbox/Dockerfile.agent-codex) est, lui, versionné.
#
# Usage : deploy/sandbox/build-agent-codex.sh [TAG]
set -euo pipefail

TAG="${1:-boby/sandbox-agent-codex:v1}"
HERE="$(cd "$(dirname "$0")" && pwd)"
DOCKER_HOST="$(/bin/bash "$HERE/../docker-nonruntime-boundary.sh")" || exit 1
export DOCKER_HOST

# Le `codex` du PATH est un shim Node (codex.js) ; on a besoin du VRAI binaire Rust
# (musl-static) vendoré, pas du shim. On le résout par chemins connus puis fallback.
CODEX_BIN=""
SHIM="$(readlink -f "$(command -v codex)" 2>/dev/null || true)"
if [ -n "$SHIM" ]; then
  PKGDIR="$(dirname "$(dirname "$SHIM")")" # .../@openai/codex
  CODEX_BIN="$(find "$PKGDIR" -path '*codex-linux-x64*/bin/codex' -type f 2>/dev/null | head -1)"
fi
if [ -z "$CODEX_BIN" ]; then
  if [ -n "${BOBY_CODEX_NATIVE_BIN:-}" ] && [[ "$BOBY_CODEX_NATIVE_BIN" != /* ]]; then
    echo "ERREUR: BOBY_CODEX_NATIVE_BIN doit être un chemin absolu." >&2
    exit 1
  fi
  for p in \
    "${BOBY_CODEX_NATIVE_BIN:-}" \
    /usr/local/lib/node_modules/@openai/codex/node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex \
    /usr/lib/node_modules/@openai/codex/node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex ; do
    [ -n "$p" ] && [ -x "$p" ] && CODEX_BIN="$p" && break
  done
fi
if [ -z "$CODEX_BIN" ] || [ ! -x "$CODEX_BIN" ]; then
  echo "ERREUR: binaire codex Rust (vendored musl) introuvable." >&2
  exit 1
fi
# Doit être statiquement lié (sinon il ne tournera pas dans l'image slim). Le binaire
# est un static-PIE musl : `file` le voit "pie executable" (trompeur) ; `ldd` est
# l'autorité ("statically linked" / "not a dynamic executable"). Le smoke Docker
# (codex --version sur debian-slim) reste le gate runtime définitif.
LDD_OUT="$(ldd "$CODEX_BIN" 2>&1 || true)"
if ! printf %s "$LDD_OUT" | grep -qiE 'statically linked|not a dynamic executable'; then
  echo "ERREUR: $CODEX_BIN n'est pas statiquement lié (ldd: $(printf %s "$LDD_OUT" | head -1))." >&2
  exit 1
fi

# Pinning supply-chain : vérifie le sha256 du binaire codex bakerisé. Rejette un
# binaire inattendu. Override explicite pour un upgrade volontaire :
#   BOBY_CODEX_SHA256=<nouveau> ./build-agent-codex.sh
# Codex CLI 0.147.0, vérifié sur le binaire vendored du VPS le 2026-08-16.
EXPECTED_SHA="${BOBY_CODEX_SHA256:-cb0a15567e9a60a5820d54b0f6ae86d504dc3805c1eab21a47f70e3eb7b73a40}"
ACTUAL_SHA="$(sha256sum "$CODEX_BIN" | awk '{print $1}')"
echo "codex sha256: $ACTUAL_SHA"
if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  echo "ERREUR: sha256 du binaire codex inattendu (attendu $EXPECTED_SHA)." >&2
  echo "  Upgrade volontaire ? relance avec : BOBY_CODEX_SHA256=$ACTUAL_SHA $0" >&2
  exit 1
fi

CTX="$(mktemp -d)"
cleanup() { rm -f "$CTX/Dockerfile" "$CTX/codex" "$CTX/workspace-supervisor.sh"; rmdir "$CTX" 2>/dev/null || true; }
trap cleanup EXIT

cp "$HERE/Dockerfile.agent-codex" "$CTX/Dockerfile"
cp "$CODEX_BIN" "$CTX/codex"
cp "$HERE/workspace-supervisor.sh" "$CTX/workspace-supervisor.sh"

echo "Build $TAG (codex = $CODEX_BIN, $(du -h "$CODEX_BIN" | cut -f1)) ..."
docker build -t "$TAG" "$CTX"

echo
echo "Smoke (offline, réseau coupé) :"
docker run --rm --network=none "$TAG" codex --version
