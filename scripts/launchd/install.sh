#!/usr/bin/env bash
# Installe le LaunchAgent Hermès API (com.hermes.api).
# - survit aux crashes, redémarre automatiquement à la session
# - NE survit PAS au logout (LaunchAgent par-utilisateur, par choix).
# Voir docs/OPS.md.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SRC_PLIST="$ROOT/scripts/launchd/com.hermes.api.plist"
DEST_PLIST="$HOME/Library/LaunchAgents/com.hermes.api.plist"

mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs/hermes"

# Substitue les placeholders. Ne touche jamais le fichier source.
sed \
  -e "s|__COUNCIL_HOME__|$ROOT|g" \
  -e "s|__HOME__|$HOME|g" \
  "$SRC_PLIST" > "$DEST_PLIST"

# Recharge proprement (déchargement silencieux si pas encore là).
launchctl unload "$DEST_PLIST" 2>/dev/null || true
launchctl load "$DEST_PLIST"

echo "✓ Installé : $DEST_PLIST"
echo "  Logs : $HOME/Library/Logs/hermes/api.log"
echo "  Désinstaller : launchctl unload \"$DEST_PLIST\" && rm \"$DEST_PLIST\""
