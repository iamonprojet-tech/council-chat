#!/usr/bin/env bash
# Backup chiffré de la base Council Chat / Hermès.
# Durcissements audit Codex v0.2.0 : umask 077, mkdir-lock atomique,
# mktemp pour le snapshot, trap nettoyage, openssl AES-256-CBC + HMAC sidecar.
#
# Restauration : voir docs/OPS.md.
set -euo pipefail
umask 077

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="$ROOT/data/council.sqlite"
DEST_DIR="$ROOT/data/backups"
SERVICE="council-chat"
ACCOUNT="backup-passphrase"
LOCKDIR="$DEST_DIR/.backup.lock"

if [ ! -f "$DB" ]; then
  echo "[backup] Aucune base à sauvegarder : $DB introuvable." >&2
  exit 0
fi

mkdir -p "$DEST_DIR"
chmod 700 "$DEST_DIR"

# Lock atomique : mkdir réussit OU échoue, pas d'état intermédiaire.
if ! mkdir "$LOCKDIR" 2>/dev/null; then
  echo "[backup] Un backup tourne déjà ($LOCKDIR). On sort." >&2
  exit 0
fi

# Tmpfile sécurisé (mktemp crée en 0600 par défaut sur macOS/Linux).
TMP="$(mktemp -t council-backup.XXXXXX)"

cleanup() {
  local rc=$?
  rm -f "$TMP"
  rmdir "$LOCKDIR" 2>/dev/null || true
  exit "$rc"
}
trap cleanup EXIT INT TERM

# Récupère (ou génère) la passphrase dans le Keychain.
if ! PASS=$(security find-generic-password -a "$ACCOUNT" -s "$SERVICE" -w 2>/dev/null); then
  PASS=$(openssl rand -base64 32)
  # `-w "$PASS"` est brièvement visible en argv : limitation connue de
  # `security`. Pour un cockpit local mono-utilisateur, acceptable.
  security add-generic-password -a "$ACCOUNT" -s "$SERVICE" -w "$PASS" -U
  echo "[backup] Nouvelle passphrase générée (Keychain service=$SERVICE account=$ACCOUNT)."
fi
export PASS

STAMP=$(date +%Y%m%d-%H%M%S)
OUT="$DEST_DIR/$STAMP.sqlite.enc"
MAC="$DEST_DIR/$STAMP.sqlite.enc.hmac"

# Snapshot SQLite cohérent (gère WAL).
sqlite3 "$DB" ".backup '$TMP'"

# Chiffrement AES-256-CBC + PBKDF2 (passphrase via env, pas argv).
openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt \
  -in "$TMP" -out "$OUT" -pass env:PASS

# Sidecar HMAC-SHA256 pour détecter toute altération du fichier chiffré.
openssl dgst -sha256 -hmac "$PASS" -binary "$OUT" | openssl base64 > "$MAC"

unset PASS
chmod 600 "$OUT" "$MAC"

# Rotation : on garde 7 jours.
find "$DEST_DIR" -name "*.sqlite.enc" -mtime +7 -delete
find "$DEST_DIR" -name "*.sqlite.enc.hmac" -mtime +7 -delete

echo "[backup] OK : $OUT"
echo "[backup] HMAC : $MAC"
