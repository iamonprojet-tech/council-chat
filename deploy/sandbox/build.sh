#!/bin/bash
# Build l'image docker boby/sandbox-saas-test:latest avec claude + codex
# bundlés. À lancer sur le VPS host avant le 1er run sandboxé.
#
# Idempotent : on re-copie le binaire claude à chaque run (au cas où
# l'host a été update), on rebuild docker (qui cache les layers
# inchangés).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# 1. Localiser le binaire claude sur l'host.
CLAUDE_BIN="${BOBY_CLAUDE_BIN:-/home/ubuntu/.local/bin/claude}"
if [[ ! -e "$CLAUDE_BIN" ]]; then
  echo "❌ Binaire claude introuvable à $CLAUDE_BIN" >&2
  echo "   Override via BOBY_CLAUDE_BIN=/chemin/vers/claude" >&2
  exit 1
fi

# Le binaire pointé peut être un symlink vers le vrai ELF. On suit le lien.
CLAUDE_REAL="$(readlink -f "$CLAUDE_BIN")"
echo "✅ Binaire claude trouvé : $CLAUDE_REAL"

# 2. Copier dans bin/ pour que le COPY du Dockerfile le prenne.
mkdir -p bin
cp -f "$CLAUDE_REAL" bin/claude
chmod +x bin/claude
echo "✅ bin/claude copié pour le build context"

# 3. Build docker.
echo "🔨 docker build..."
if docker info > /dev/null 2>&1; then
  DOCKER_CMD="docker"
elif sudo docker info > /dev/null 2>&1; then
  DOCKER_CMD="sudo docker"
else
  echo "❌ Docker indispo. Vérifie l'install (rootless? AppArmor?)" >&2
  exit 1
fi

$DOCKER_CMD build \
  -f Dockerfile.saas-test \
  -t boby/sandbox-saas-test:latest \
  .

echo "✅ Image construite : boby/sandbox-saas-test:latest"
$DOCKER_CMD images boby/sandbox-saas-test:latest

# 4. Smoke test : docker run hello + claude --version
echo "🧪 Smoke test claude --version dans le container..."
$DOCKER_CMD run --rm boby/sandbox-saas-test:latest claude --version || {
  echo "⚠️ claude --version a échoué — il faudra debug (chemin/perms/ld.so)" >&2
}

echo "🧪 Smoke test codex --version..."
$DOCKER_CMD run --rm boby/sandbox-saas-test:latest codex --version || {
  echo "⚠️ codex --version a échoué" >&2
}

echo "✅ Image saas-test prête. Pour activer la sandbox en prod :"
echo "   sudo systemctl set-environment BOBY_ENABLE_SANDBOX=1"
echo "   sudo systemctl restart boby"
