#!/usr/bin/env bash
# scripts/cross-review.sh — Cross-model review du diff HEAD~1..HEAD.
#
# 2 branches indépendantes (chacune optionnelle, au moins 1 obligatoire) :
#   A) Claude (Anthropic API directe) — si ANTHROPIC_API_KEY set
#   B) OpenRouter (modèle différent) — si OPENROUTER_API_KEY set
#         défaut : google/gemini-2.5-pro (différent de Claude, fort code reviewer)
#         override : OPENROUTER_MODEL=<provider/model>
#
# Verdict : si AU MOINS UNE branche trouve un CRITICAL → exit 1.
#
# Usage :
#   ./scripts/cross-review.sh [--base <ref>]
#
# Le but du "cross-model" : 2 LLMs de familles différentes. Une famille seule
# rate trop souvent les faux négatifs idiosyncratiques de son entraînement.

set -euo pipefail

BASE_REF="HEAD~1"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --base) BASE_REF="$2"; shift 2 ;;
    -h|--help)
      grep '^#' "$0" | sed 's/^# \{0,1\}//'
      exit 0 ;;
    *) echo "Argument inconnu : $1" >&2; exit 2 ;;
  esac
done

# --- Source .env si présent (pour OPENROUTER_API_KEY notamment) --------------
if [[ -f .env && -z "${OPENROUTER_API_KEY:-}${ANTHROPIC_API_KEY:-}" ]]; then
  # Parse SÛR (audit P1) : on n'évalue PAS le .env comme shell. `source`
  # exécuterait une valeur du type FOO=$(cmd) ou `cmd` (injection). Ici on
  # lit KEY=VALUE en littéral et on exporte sans interprétation.
  while IFS='=' read -r _k _v; do
    [[ $_k =~ ^[A-Z_][A-Z0-9_]*$ ]] || continue
    export "$_k=$_v"
  done < <(grep -E '^[A-Z_][A-Z0-9_]*=' .env || true)
fi

if [[ -z "${ANTHROPIC_API_KEY:-}" && -z "${OPENROUTER_API_KEY:-}" ]]; then
  echo "ERR: ni ANTHROPIC_API_KEY ni OPENROUTER_API_KEY n'est set." >&2
  echo "     Au moins une clé requise." >&2
  exit 2
fi

# --- Outputs temp ------------------------------------------------------------
TMPDIR="$(mktemp -d -t cross-review.XXXXXX)"
trap 'rm -rf "$TMPDIR"' EXIT
DIFF_FILE="$TMPDIR/diff.patch"
CLAUDE_OUT="$TMPDIR/claude.txt"
OPENROUTER_OUT="$TMPDIR/openrouter.txt"

# --- 1. Capture du diff ------------------------------------------------------
if ! git rev-parse --verify "$BASE_REF" >/dev/null 2>&1; then
  echo "ERR: base ref introuvable : $BASE_REF" >&2
  exit 2
fi
git diff --no-color "$BASE_REF" HEAD > "$DIFF_FILE"
DIFF_SIZE=$(wc -c < "$DIFF_FILE")
if [[ "$DIFF_SIZE" -lt 5 ]]; then
  echo "INFO: diff vide (base=$BASE_REF). Rien à reviewer."
  exit 0
fi
echo "INFO: diff = $DIFF_SIZE octets entre $BASE_REF et HEAD."

PROMPT_HEADER='You are a strict code reviewer. Review the following git diff for security and correctness issues only. Output ONLY lines in this exact format, one per finding:
SEVERITY|FILE:LINE|RULE|MESSAGE
where SEVERITY ∈ {CRITICAL,HIGH,MEDIUM,LOW}. No prose, no preamble. If no issues found, output exactly: NONE
'

# --- 2. Branche A — Claude (Anthropic API directe) ---------------------------
if [[ -n "${ANTHROPIC_API_KEY:-}" ]]; then
  CLAUDE_MODEL="${ANTHROPIC_MODEL:-claude-opus-4-7}"
  echo "INFO: branche A — claude via Anthropic API ($CLAUDE_MODEL)..."
  CLAUDE_PAYLOAD=$(jq -n \
    --arg model "$CLAUDE_MODEL" \
    --arg system "$PROMPT_HEADER" \
    --arg diff "$(cat "$DIFF_FILE")" \
    '{
      model: $model,
      max_tokens: 4096,
      system: $system,
      messages: [{role: "user", content: ("```diff\n" + $diff + "\n```")}]
    }')
  curl -sf https://api.anthropic.com/v1/messages \
    -H "x-api-key: ${ANTHROPIC_API_KEY}" \
    -H 'anthropic-version: 2023-06-01' \
    -H 'content-type: application/json' \
    -d "$CLAUDE_PAYLOAD" \
    | jq -r '.content[0].text // ""' > "$CLAUDE_OUT" || {
      echo "WARN: appel Anthropic API échoué — branche A skip." >&2
      echo "" > "$CLAUDE_OUT"
    }
else
  echo "INFO: branche A skip (ANTHROPIC_API_KEY non set)."
  echo "" > "$CLAUDE_OUT"
fi

# --- 3. Branche B — OpenRouter (modèle différent) ----------------------------
if [[ -n "${OPENROUTER_API_KEY:-}" ]]; then
  OR_MODEL="${OPENROUTER_MODEL:-google/gemini-2.5-pro}"
  echo "INFO: branche B — via OpenRouter ($OR_MODEL)..."
  OR_PAYLOAD=$(jq -n \
    --arg model "$OR_MODEL" \
    --arg system "$PROMPT_HEADER" \
    --arg diff "$(cat "$DIFF_FILE")" \
    '{
      model: $model,
      temperature: 0,
      max_tokens: 4096,
      messages: [
        {role: "system", content: $system},
        {role: "user",   content: ("```diff\n" + $diff + "\n```")}
      ]
    }')
  curl -sf https://openrouter.ai/api/v1/chat/completions \
    -H "Authorization: Bearer ${OPENROUTER_API_KEY}" \
    -H 'Content-Type: application/json' \
    -H 'HTTP-Referer: https://github.com/iamonprojet-tech/council-chat' \
    -H 'X-Title: boby-cross-review' \
    -d "$OR_PAYLOAD" \
    | jq -r '.choices[0].message.content // ""' > "$OPENROUTER_OUT" || {
      echo "WARN: appel OpenRouter échoué — branche B skip." >&2
      echo "" > "$OPENROUTER_OUT"
    }
else
  echo "INFO: branche B skip (OPENROUTER_API_KEY non set)."
  echo "" > "$OPENROUTER_OUT"
fi

# --- 4. Agrégation + verdict -------------------------------------------------
echo
echo "=== Findings A (Claude direct) ==="
cat "$CLAUDE_OUT" 2>/dev/null || true
echo
echo "=== Findings B (OpenRouter: ${OPENROUTER_MODEL:-google/gemini-2.5-pro}) ==="
cat "$OPENROUTER_OUT" 2>/dev/null || true
echo

count_sev() {
  local sev="$1"
  { grep -h "^${sev}|" "$CLAUDE_OUT" "$OPENROUTER_OUT" 2>/dev/null || true; } | wc -l
}
CRITICAL_COUNT=$(count_sev CRITICAL)
HIGH_COUNT=$(count_sev HIGH)
MEDIUM_COUNT=$(count_sev MEDIUM)
LOW_COUNT=$(count_sev LOW)

echo "=== Récap (agrégé sur les 2 branches) ==="
printf "CRITICAL : %s\nHIGH     : %s\nMEDIUM   : %s\nLOW      : %s\n" \
  "$CRITICAL_COUNT" "$HIGH_COUNT" "$MEDIUM_COUNT" "$LOW_COUNT"

if [[ "$CRITICAL_COUNT" -gt 0 ]]; then
  echo
  echo "FAIL: $CRITICAL_COUNT finding(s) CRITICAL — review bloquée."
  exit 1
fi

echo
echo "OK: aucun CRITICAL. Review passe (HIGH/MEDIUM/LOW informatifs)."
