#!/usr/bin/env bash
# Cross-review indépendant du diff avec les abonnements Claude Code et Codex.
#
# Aucun endpoint HTTP ni clé API n'est utilisé. Les clés éventuellement
# présentes dans l'environnement sont explicitement retirées des processus
# enfants afin que les CLI restent sur l'authentification de l'abonnement.
#
# Usage :
#   npm run review:workspace -- --base main
#   ./scripts/cross-review.sh --base HEAD~3

set -euo pipefail

BASE_REF=""
MAX_BYTES="${BOBY_REVIEW_MAX_BYTES:-180000}"
MIN_REVIEWERS="${BOBY_REVIEW_MIN_AGENTS:-2}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --base)
      [[ $# -ge 2 ]] || { echo "ERR: --base exige une référence." >&2; exit 2; }
      BASE_REF="$2"
      shift 2
      ;;
    -h|--help)
      grep '^#' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "ERR: argument inconnu : $1" >&2
      exit 2
      ;;
  esac
done

ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || {
  echo "ERR: lancer la revue depuis un dépôt Git." >&2
  exit 2
}
cd "$ROOT"

if [[ -z "$BASE_REF" ]]; then
  if git rev-parse --verify origin/main >/dev/null 2>&1; then
    BASE_REF="origin/main"
  elif git rev-parse --verify main >/dev/null 2>&1; then
    BASE_REF="main"
  else
    BASE_REF="HEAD~1"
  fi
fi

if ! git rev-parse --verify "$BASE_REF" >/dev/null 2>&1; then
  echo "ERR: référence de base introuvable : $BASE_REF" >&2
  exit 2
fi

if ! [[ "$MAX_BYTES" =~ ^[0-9]+$ ]] || (( MAX_BYTES < 10000 )); then
  echo "ERR: BOBY_REVIEW_MAX_BYTES doit être un entier >= 10000." >&2
  exit 2
fi
if ! [[ "$MIN_REVIEWERS" =~ ^[0-9]+$ ]] || (( MIN_REVIEWERS < 1 || MIN_REVIEWERS > 2 )); then
  echo "ERR: BOBY_REVIEW_MIN_AGENTS doit valoir 1 ou 2." >&2
  exit 2
fi

TMP_ROOT="$(mktemp -d -t boby-review.XXXXXX)"
trap 'rm -rf "$TMP_ROOT"' EXIT
DIFF_FILE="$TMP_ROOT/diff.patch"
MANIFEST_FILE="$TMP_ROOT/manifest.txt"
PROMPT_FILE="$TMP_ROOT/prompt.txt"
CLAUDE_OUT="$TMP_ROOT/claude.txt"
CODEX_OUT="$TMP_ROOT/codex.txt"
CLAUDE_ERR="$TMP_ROOT/claude.err"
CODEX_ERR="$TMP_ROOT/codex.err"

# Le manifeste garde la vision complète. Le contexte de revue exclut seulement
# les lockfiles générés : ils saturent la fenêtre sans aider à trouver un bug de
# comportement. Les manifestes package restent inclus et Trivy/npm audit
# contrôlent indépendamment l'arbre résolu.
git diff --name-status "$BASE_REF"...HEAD > "$MANIFEST_FILE"
git diff --no-ext-diff --no-color --unified=40 "$BASE_REF"...HEAD -- \
  . \
  ':(exclude)package-lock.json' \
  ':(exclude)pnpm-lock.yaml' \
  ':(exclude)yarn.lock' \
  ':(exclude)bun.lockb' \
  > "$DIFF_FILE"
DIFF_BYTES="$(wc -c < "$DIFF_FILE" | tr -d ' ')"

if [[ ! -s "$MANIFEST_FILE" ]]; then
  echo "INFO: diff vide contre $BASE_REF. Rien à reviewer."
  exit 0
fi
if (( DIFF_BYTES < 5 )); then
  echo "INFO: seules des sorties générées ont changé. Utilise la CI sécurité et les audits de dépendances."
  exit 0
fi
if (( DIFF_BYTES > MAX_BYTES )); then
  echo "ERR: diff source trop grand pour une revue fiable (${DIFF_BYTES} octets > ${MAX_BYTES})." >&2
  echo "     Découpe la branche ou choisis une base plus proche ; ne compresse pas aveuglément le contexte." >&2
  exit 2
fi

cat > "$PROMPT_FILE" <<'PROMPT'
Tu es un reviewer logiciel strict et indépendant. Examine le diff Git ci-dessous.
Cherche uniquement des problèmes concrets : compilation, comportement, sécurité,
régression, données perdues, concurrence, coût inutile, interface trompeuse ou test
manquant pour un risque important.

Règles :
- Ne propose pas de nouvelle fonctionnalité hors périmètre.
- Ne valide pas une affirmation sans preuve dans le diff.
- Les lockfiles générés sont volontairement exclus ; leur sécurité est vérifiée
  séparément par Trivy et npm audit.
- Pas de raisonnement privé ni de long préambule.
- Une ligne par finding, exactement :
  SEVERITY|FILE:LINE|RULE|MESSAGE
- SEVERITY ∈ CRITICAL, HIGH, MEDIUM, LOW.
- Si rien d'actionnable : NONE

FICHIERS MODIFIÉS :
```text
PROMPT
cat "$MANIFEST_FILE" >> "$PROMPT_FILE"
cat >> "$PROMPT_FILE" <<'PROMPT'
```

DIFF SOURCE :
```diff
PROMPT
cat "$DIFF_FILE" >> "$PROMPT_FILE"
printf '\n```\n' >> "$PROMPT_FILE"

# Les CLI d'abonnement ne doivent jamais hériter d'une clé qui les ferait
# basculer vers une facturation API. Les variables de modèle/effort restent
# autorisées car elles ne contiennent aucun secret.
run_without_api_keys() {
  env \
    -u ANTHROPIC_API_KEY \
    -u OPENAI_API_KEY \
    -u OPENROUTER_API_KEY \
    -u GOOGLE_API_KEY \
    -u GEMINI_API_KEY \
    -u MOONSHOT_API_KEY \
    -u KIMI_API_KEY \
    "$@"
}

run_claude() {
  if ! command -v claude >/dev/null 2>&1; then
    echo "SKIP: CLI claude introuvable." > "$CLAUDE_ERR"
    return 127
  fi
  run_without_api_keys \
    claude -p \
    --model "${CLAUDE_CLI_MODEL:-opus}" \
    --effort "${CLAUDE_REASONING_EFFORT:-high}" \
    --output-format text \
    < "$PROMPT_FILE" > "$CLAUDE_OUT" 2> "$CLAUDE_ERR"
}

run_codex() {
  if ! command -v codex >/dev/null 2>&1; then
    echo "SKIP: CLI codex introuvable." > "$CODEX_ERR"
    return 127
  fi
  run_without_api_keys \
    codex exec \
    -c "model=${CODEX_CLI_MODEL:-gpt-5.6-sol}" \
    -c "model_reasoning_effort=${CODEX_REASONING_EFFORT:-high}" \
    --sandbox read-only \
    --skip-git-repo-check \
    -C "$ROOT" \
    --color never \
    - \
    < "$PROMPT_FILE" > "$CODEX_OUT" 2> "$CODEX_ERR"
}

set +e
run_claude &
CLAUDE_PID=$!
run_codex &
CODEX_PID=$!
wait "$CLAUDE_PID"; CLAUDE_STATUS=$?
wait "$CODEX_PID"; CODEX_STATUS=$?
set -e

AVAILABLE=0
if (( CLAUDE_STATUS == 0 )) && [[ -s "$CLAUDE_OUT" ]]; then AVAILABLE=$((AVAILABLE + 1)); fi
if (( CODEX_STATUS == 0 )) && [[ -s "$CODEX_OUT" ]]; then AVAILABLE=$((AVAILABLE + 1)); fi

if (( AVAILABLE < MIN_REVIEWERS )); then
  echo "ERR: seulement ${AVAILABLE} reviewer(s) disponible(s), minimum=${MIN_REVIEWERS}." >&2
  [[ -s "$CLAUDE_ERR" ]] && { echo "--- Claude ---" >&2; sed -n '1,12p' "$CLAUDE_ERR" >&2; }
  [[ -s "$CODEX_ERR" ]] && { echo "--- Codex ---" >&2; sed -n '1,12p' "$CODEX_ERR" >&2; }
  exit 2
fi

normalise_findings() {
  local file="$1"
  [[ -s "$file" ]] || return 0
  # Conserve uniquement le contrat de sortie. Cela empêche du texte décoratif
  # d'être interprété comme une validation ou un finding.
  grep -E '^(CRITICAL|HIGH|MEDIUM|LOW)\|[^|]+\|[^|]+\|.+$|^NONE$' "$file" || true
}

CLAUDE_FINDINGS="$TMP_ROOT/claude.findings"
CODEX_FINDINGS="$TMP_ROOT/codex.findings"
normalise_findings "$CLAUDE_OUT" > "$CLAUDE_FINDINGS"
normalise_findings "$CODEX_OUT" > "$CODEX_FINDINGS"

if (( CLAUDE_STATUS == 0 )) && [[ ! -s "$CLAUDE_FINDINGS" ]]; then
  echo "ERR: Claude n'a pas respecté le format de revue." >&2
  exit 2
fi
if (( CODEX_STATUS == 0 )) && [[ ! -s "$CODEX_FINDINGS" ]]; then
  echo "ERR: Codex n'a pas respecté le format de revue." >&2
  exit 2
fi

echo "INFO: diff_source=${DIFF_BYTES} octets · base=${BASE_REF} · reviewers=${AVAILABLE}"
echo
echo "=== Claude (abonnement) ==="
cat "$CLAUDE_FINDINGS" 2>/dev/null || true
echo
echo "=== Codex (abonnement ChatGPT) ==="
cat "$CODEX_FINDINGS" 2>/dev/null || true
echo

count_severity() {
  local severity="$1"
  { grep -h "^${severity}|" "$CLAUDE_FINDINGS" "$CODEX_FINDINGS" 2>/dev/null || true; } | wc -l | tr -d ' '
}

CRITICAL_COUNT="$(count_severity CRITICAL)"
HIGH_COUNT="$(count_severity HIGH)"
MEDIUM_COUNT="$(count_severity MEDIUM)"
LOW_COUNT="$(count_severity LOW)"

printf 'CRITICAL=%s HIGH=%s MEDIUM=%s LOW=%s\n' \
  "$CRITICAL_COUNT" "$HIGH_COUNT" "$MEDIUM_COUNT" "$LOW_COUNT"

if (( CRITICAL_COUNT > 0 || HIGH_COUNT > 0 )); then
  echo "FAIL: revue bloquée par ${CRITICAL_COUNT} CRITICAL et ${HIGH_COUNT} HIGH."
  exit 1
fi

echo "OK: aucun finding CRITICAL/HIGH."
