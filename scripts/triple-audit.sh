#!/usr/bin/env bash
# scripts/triple-audit.sh — Audit triple-IA du diff <base>..HEAD.
#
# Lance en PARALLÈLE :
#   1. ./scripts/cross-review.sh (Claude API + Gemini 2.5 Pro via OpenRouter)
#   2. codex exec — review du diff par Codex CLI
#   3. gemini -p — review du diff par Gemini CLI
#
# Outputs concaténés dans $TMPDIR/triple-audit.txt et printé.
# Verdict : exit 1 si AU MOINS UNE des 3 sources retourne un CRITICAL.
#
# Usage : ./scripts/triple-audit.sh [--base <ref>]
# Pré-requis : OPENROUTER_API_KEY (cross-review B), codex + gemini installés.

set -euo pipefail

BASE_REF="main"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --base) BASE_REF="$2"; shift 2 ;;
    -h|--help) grep '^#' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Argument inconnu : $1" >&2; exit 2 ;;
  esac
done

TMPDIR="$(mktemp -d -t triple-audit.XXXXXX)"
trap 'rm -rf "$TMPDIR"' EXIT
DIFF_FILE="$TMPDIR/diff.patch"
CROSS_OUT="$TMPDIR/cross.txt"
CODEX_OUT="$TMPDIR/codex.txt"
GEMINI_OUT="$TMPDIR/gemini.txt"

if ! git rev-parse --verify "$BASE_REF" >/dev/null 2>&1; then
  echo "ERR: base ref introuvable : $BASE_REF" >&2; exit 2
fi
git diff --no-color "$BASE_REF" HEAD > "$DIFF_FILE"
DIFF_SIZE=$(wc -c < "$DIFF_FILE")
if [[ "$DIFF_SIZE" -lt 5 ]]; then
  echo "INFO: diff vide (base=$BASE_REF). Rien à auditer."; exit 0
fi
echo "INFO: diff = $DIFF_SIZE octets entre $BASE_REF et HEAD."

PROMPT='Audite ce git diff comme un staff engineer Anthropic. Identifie UNIQUEMENT les vrais problèmes : bugs de correctness, failles sécurité (injection, secret leak, missing auth), erreurs de logique, violations des conventions du projet (AGENTS.md §1 et §2 : pas de console.log, pas de SQL string concat, pas de subprocess en string, pas de PII en INFO, pas d`\''eval, secrets en env uniquement). Pour chaque finding, format STRICT une ligne :
SEVERITY|FILE:LINE|RULE|MESSAGE
où SEVERITY ∈ {CRITICAL,HIGH,MEDIUM,LOW}. Pas de prose, pas de préambule. Si rien à signaler : NONE'

# 1. cross-review.sh (parallèle)
(
  ./scripts/cross-review.sh --base "$BASE_REF" > "$CROSS_OUT" 2>&1 || true
) &
CROSS_PID=$!

# 2. codex exec (parallèle)
# codex exec lit le prompt depuis stdin — pas de ARG_MAX possible.
(
  { printf '%s\n\n```diff\n' "$PROMPT"; cat "$DIFF_FILE"; printf '\n```\n'; } \
    | codex exec --skip-git-repo-check 2>&1 \
    | sed -n '/^[A-Z]\+|/p' > "$CODEX_OUT" || true
) &
CODEX_PID=$!

# 3. gemini -p (parallèle)
# Le prompt court est passé via -p, le diff est appendé via stdin (gemini -p
# accepte un complément stdin via "Appended to input on stdin (if any)").
# Évite l'erreur ARG_MAX qui surviendrait si on inlinait le diff dans -p.
(
  { printf '```diff\n'; cat "$DIFF_FILE"; printf '\n```\n'; } \
    | gemini -p "$PROMPT" 2>&1 \
    | sed -n '/^[A-Z]\+|/p' > "$GEMINI_OUT" || true
) &
GEMINI_PID=$!

wait "$CROSS_PID" "$CODEX_PID" "$GEMINI_PID" || true

echo
echo "=== 1. cross-review.sh (Claude + Gemini OpenRouter) ==="
cat "$CROSS_OUT" 2>/dev/null || true
echo
echo "=== 2. codex exec ==="
cat "$CODEX_OUT" 2>/dev/null || true
echo
echo "=== 3. gemini CLI ==="
cat "$GEMINI_OUT" 2>/dev/null || true
echo

count_sev() {
  local sev="$1"
  { grep -h "^${sev}|" "$CROSS_OUT" "$CODEX_OUT" "$GEMINI_OUT" 2>/dev/null || true; } | wc -l
}
CRITICAL_COUNT=$(count_sev CRITICAL)
HIGH_COUNT=$(count_sev HIGH)
MEDIUM_COUNT=$(count_sev MEDIUM)
LOW_COUNT=$(count_sev LOW)

echo "=== Récap triple-audit (agrégé) ==="
printf "CRITICAL : %s\nHIGH     : %s\nMEDIUM   : %s\nLOW      : %s\n" \
  "$CRITICAL_COUNT" "$HIGH_COUNT" "$MEDIUM_COUNT" "$LOW_COUNT"

if [[ "$CRITICAL_COUNT" -gt 0 ]]; then
  echo; echo "FAIL: $CRITICAL_COUNT finding(s) CRITICAL agrégés — review bloquée."
  exit 1
fi
echo; echo "OK: aucun CRITICAL. Triple-audit passe."
