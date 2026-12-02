#!/usr/bin/env bash
# Backup chiffré de la base Council Chat / Hermès.
# Durcissements audit Codex v0.2.0 : umask 077, verrou noyau,
# mktemp pour le snapshot, trap nettoyage, openssl AES-256-CBC + HMAC sidecar.
#
# Restauration : voir docs/OPS.md.
set -euo pipefail
umask 077

# BOBY_BACKUP_ROOT permet de pointer une arborescence jetable : sans ça le
# script ne pouvait être exercé que contre la base de PRODUCTION, donc jamais
# testé — c'est exactement pour ça que la panne ci-dessous a pu vivre 2 mois.
ROOT="${BOBY_BACKUP_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}"
DB="$ROOT/data/council.sqlite"
DEST_DIR="$ROOT/data/backups"
SERVICE="council-chat"
ACCOUNT="backup-passphrase"

if [ ! -f "$DB" ]; then
  echo "[backup] Aucune base à sauvegarder : $DB introuvable." >&2
  exit 1
fi

mkdir -p "$DEST_DIR"
chmod 700 "$DEST_DIR"

# Le descripteur du dossier est partagé par bash et ses enfants. Le noyau
# libère le verrou au dernier close, y compris après un arrêt brutal.
exec 9<"$DEST_DIR"
python3 - <<'LOCK'
import fcntl, sys
try:
    fcntl.flock(9, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    print("[backup] Sauvegarde déjà active. Réessayer plus tard.", file=sys.stderr)
    sys.exit(75)
LOCK

TMP="$(mktemp -t council-backup.XXXXXX)"
STAGE=""
cleanup() {
  rm -f "$TMP"
  if [ -n "$STAGE" ]; then
    rm -f "$STAGE/archive" "$STAGE/hmac"
    rmdir "$STAGE"
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
STAGE="$(mktemp -d "$DEST_DIR/.en-cours.XXXXXX")"

# Récupère (ou génère) la passphrase.
#
# Le script ne connaissait que le Keychain macOS (`security`). Sur le VPS Linux
# ce binaire n'existe pas : `security add-generic-password` sortait en 127 sous
# `set -e`, AVANT le moindre octet écrit. Aucune sauvegarde n'a donc jamais été
# produite ici, alors que docs/OPS.md décrivait la procédure comme acquise.
#
# Ordre de résolution, du plus explicite au plus local :
#   1. BACKUP_PASSPHRASE (Doppler / env)  — voie recommandée sur le serveur
#   2. Keychain macOS                      — poste de Bibi
#   3. fichier local 0600                  — repli autonome
PASS_FILE="${BACKUP_PASSPHRASE_FILE:-$HOME/.config/council-chat/backup-passphrase}"
if [ -n "${BACKUP_PASSPHRASE:-}" ]; then
  PASS="$BACKUP_PASSPHRASE"
elif command -v security >/dev/null 2>&1 && PASS=$(security find-generic-password -a "$ACCOUNT" -s "$SERVICE" -w 2>/dev/null); then
  : # récupérée du Keychain
elif [ -f "$PASS_FILE" ]; then
  PASS=$(cat "$PASS_FILE")
else
  # Une passphrase neuve rend TOUTE sauvegarde antérieure indéchiffrable :
  # on le dit fort plutôt que de le découvrir le jour de la restauration.
  if compgen -G "$DEST_DIR/*.sqlite.enc" >/dev/null 2>&1; then
    echo "[backup] ⚠️ Des sauvegardes existent mais aucune passphrase n'est accessible." >&2
    echo "[backup] ⚠️ En générer une neuve les rendrait DÉFINITIVEMENT indéchiffrables." >&2
    echo "[backup] ÉCHEC : fournis BACKUP_PASSPHRASE (ou $PASS_FILE) avant de continuer." >&2
    exit 1
  fi
  PASS=$(openssl rand -base64 32)
  if command -v security >/dev/null 2>&1; then
    security add-generic-password -a "$ACCOUNT" -s "$SERVICE" -w "$PASS" -U
    echo "[backup] Nouvelle passphrase générée (Keychain service=$SERVICE account=$ACCOUNT)."
  else
    mkdir -p "$(dirname "$PASS_FILE")"
    chmod 700 "$(dirname "$PASS_FILE")"
    printf '%s' "$PASS" > "$PASS_FILE"
    chmod 600 "$PASS_FILE"
    echo "[backup] Nouvelle passphrase générée → $PASS_FILE (0600)."
    echo "[backup] SAUVEGARDE-LA HORS DE CETTE MACHINE : sans elle, les backups sont inutiles."
  fi
fi
export PASS

STAMP="$(date +%Y%m%d-%H%M%S)-${STAGE##*.}"
OUT="$DEST_DIR/$STAMP.sqlite.enc"
MAC="$DEST_DIR/$STAMP.sqlite.enc.hmac"

# Snapshot SQLite cohérent (gère WAL).
sqlite3 "$DB" ".backup '$TMP'"

# Chiffrement AES-256-CBC + PBKDF2 (passphrase via env, pas argv).
openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt \
  -in "$TMP" -out "$STAGE/archive" -pass env:PASS

# Sidecar HMAC-SHA256 pour détecter toute altération du fichier chiffré.
# SÉCU (audit P1) : la clé est lue depuis l'env (PASS), JAMAIS en argv (où
# `openssl dgst -hmac "$PASS"` l'expose via `ps`). Sortie base64 identique à
# `openssl ... | openssl base64` (44 chars + \n) pour rester compat restore.
PASS="$PASS" python3 - "$STAGE/archive" "$STAGE/hmac" <<'PY'
import base64, hashlib, hmac, os, sys
key = os.environ["PASS"].encode()
with open(sys.argv[1], "rb") as fh:
    digest = hmac.new(key, fh.read(), hashlib.sha256).digest()
with open(sys.argv[2], "w") as fh:
    fh.write(base64.b64encode(digest).decode() + "\n")
PY

unset PASS
chmod 600 "$STAGE/archive" "$STAGE/hmac"
# Une archive visible par la procédure de restauration a déjà son HMAC.
mv "$STAGE/hmac" "$MAC"
mv "$STAGE/archive" "$OUT"

# Rotation : on garde 7 jours.
find "$DEST_DIR" -name "*.sqlite.enc" -mtime +7 -delete
find "$DEST_DIR" -name "*.sqlite.enc.hmac" -mtime +7 -delete

echo "[backup] OK : $OUT"
echo "[backup] HMAC : $MAC"

# Hardening 28-mai H5 — Upload off-site vers Cloudflare R2 (ou S3 compatible).
# Sans cette étape, un wipe du VPS OVH = perte totale des backups.
#
# Pré-requis env (dans .env ou Doppler) :
#   - R2_BACKUP_ENDPOINT  : https://<account>.r2.cloudflarestorage.com
#   - R2_BACKUP_BUCKET    : ex. boby-backups (avec Object Lock retention 30j activé)
#   - R2_BACKUP_KEY       : access key id
#   - R2_BACKUP_SECRET    : secret access key
#
# 6.A.4 — Plus de skip SILENCIEUX (perte totale possible si wipe VPS). Politique
# dual-track via BACKUP_REQUIRE_OFFSITE (défaut 0) :
#   - 0 (perso)          : si pas d'off-site → backup local SEUL mais WARNING LOUD
#                          (jamais un faux "succès"), marqueur explicite OFF-SITE: NON.
#   - 1 (produit/régulé) : off-site OBLIGATOIRE → exit≠0 si R2 absent / aws manquant.
# NB : l'upload est déjà fail-loud (set -o pipefail + set -e : un `aws s3 cp` qui
# échoue interrompt le script même à travers `| tail`).
REQUIRE_OFFSITE="${BACKUP_REQUIRE_OFFSITE:-0}"
offsite_missing() {
  if [[ "$REQUIRE_OFFSITE" == "1" ]]; then
    echo "[backup] ÉCHEC: BACKUP_REQUIRE_OFFSITE=1 mais off-site indisponible ($1). Backup local conservé, script en erreur." >&2
    exit 1
  fi
  echo "[backup] ⚠️ OFF-SITE: NON ($1) — backup LOCAL SEUL. Perte TOTALE possible si le VPS est wipé. Configure R2 (+ BACKUP_REQUIRE_OFFSITE=1)." >&2
}
if [[ -n "${R2_BACKUP_ENDPOINT:-}" && -n "${R2_BACKUP_BUCKET:-}" && -n "${R2_BACKUP_KEY:-}" && -n "${R2_BACKUP_SECRET:-}" ]]; then
  if command -v aws >/dev/null 2>&1; then
    # Configure AWS CLI inline (jamais persisté dans ~/.aws/).
    AWS_ACCESS_KEY_ID="$R2_BACKUP_KEY" \
    AWS_SECRET_ACCESS_KEY="$R2_BACKUP_SECRET" \
    AWS_DEFAULT_REGION="auto" \
    aws s3 cp "$OUT" "s3://$R2_BACKUP_BUCKET/$STAMP.sqlite.enc" \
      --endpoint-url "$R2_BACKUP_ENDPOINT" \
      --no-progress 2>&1 | tail -2
    AWS_ACCESS_KEY_ID="$R2_BACKUP_KEY" \
    AWS_SECRET_ACCESS_KEY="$R2_BACKUP_SECRET" \
    AWS_DEFAULT_REGION="auto" \
    aws s3 cp "$MAC" "s3://$R2_BACKUP_BUCKET/$STAMP.sqlite.enc.hmac" \
      --endpoint-url "$R2_BACKUP_ENDPOINT" \
      --no-progress 2>&1 | tail -2
    echo "[backup] OFF-SITE: OUI → s3://$R2_BACKUP_BUCKET/$STAMP.sqlite.enc"
  else
    offsite_missing "R2 configuré mais aws CLI absent"
  fi
else
  offsite_missing "R2_BACKUP_* env vars absentes"
fi
