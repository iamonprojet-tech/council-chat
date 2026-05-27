#!/usr/bin/env bash
# scripts/cross-review.sh — Review du diff HEAD~1..HEAD via Claude API.
# Parse les findings par sévérité, exit 1 si CRITICAL trouvé.
#
# Usage : ./scripts/cross-review.sh [--base <ref>] [--model <model>]
#   --base <ref>     Compare HEAD à <ref> (défaut : HEAD~1)
#   --model <model>  Modèle Anthropic (défaut : claude-opus-4-7)
#
# Pré-requis :
#   - ANTHROPIC_API_KEY exporté.
#
# Note : la version précédente envoyait aussi à Ollama local (qwen-coder),
# retiré le 2026-05-27 (Ollama désinstallé). Pour une vraie review
# cross-model, ajouter une 2e branche (OpenAI, Gemini…) sur le même
# pattern que celle-ci.

set -euo pipefail

BASE_REF="HEAD~1"
MODEL="${ANTHROPIC_MODEL:-claude-opus-4-7}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --base)  BASE_REF="$2"; shift 2 ;;
    --model) MODEL="$2"; shift 2 ;;
    -h|--help)
      grep '^#' "$0" | sed 's/^# \{0,1\}//'
      exit 0 ;;
    *) echo "Argument inconnu : $1" >&2; exit 2 ;;
  esac
done

if [[ -z "${ANTHROPIC_API_KEY:-}" ]]; then
  echo "ERR: ANTHROPIC_API_KEY non set." >&2
  exit 2
fi

TMPDIR="$(mktemp -d -t cross-review.XXXXXX)"
trap 'rm -rf "$TMPDIR"' EXIT
DIFF_FILE="$TMPDIR/diff.patch"
CLAUDE_OUT="$TMPDIR/claude.txt"

# --- Capture du diff ---------------------------------------------------------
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

# --- Appel Claude API --------------------------------------------------------
echo "INFO: claude review via ${MODEL}..."
CLAUDE_PAYLOAD=$(jq -n \
  --arg model "$MODEL" \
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
    echo "ERR: appel API Claude échoué." >&2
    exit 2
  }

# --- Verdict -----------------------------------------------------------------
echo
echo "=== Findings (${MODEL}) ==="
cat "$CLAUDE_OUT" || true
echo

CRITICAL_COUNT=$( { grep -c '^CRITICAL|' "$CLAUDE_OUT" || true; } )
HIGH_COUNT=$( { grep -c '^HIGH|' "$CLAUDE_OUT" || true; } )
MEDIUM_COUNT=$( { grep -c '^MEDIUM|' "$CLAUDE_OUT" || true; } )
LOW_COUNT=$( { grep -c '^LOW|' "$CLAUDE_OUT" || true; } )

echo "=== Récap ==="
printf "CRITICAL : %s\nHIGH     : %s\nMEDIUM   : %s\nLOW      : %s\n" \
  "$CRITICAL_COUNT" "$HIGH_COUNT" "$MEDIUM_COUNT" "$LOW_COUNT"

if [[ "$CRITICAL_COUNT" -gt 0 ]]; then
  echo
  echo "FAIL: $CRITICAL_COUNT finding(s) CRITICAL — review bloquée."
  exit 1
fi

echo
echo "OK: aucun CRITICAL. Review passe (HIGH/MEDIUM/LOW informatifs)."
