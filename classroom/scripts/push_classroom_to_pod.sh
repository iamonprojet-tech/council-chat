#!/usr/bin/env bash
set -euo pipefail

ALIAS="${1:-${BOBY_POD_SSH_ALIAS:-runpod-boby}}"
REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
ARCHIVE="$(mktemp /tmp/pr-class0-classroom.XXXXXX.tar.gz)"
B64="${ARCHIVE}.b64"
trap 'rm -f "$ARCHIVE" "$B64"' EXIT

(
  cd "$REPO_ROOT"
  tar --owner=0 --group=0 --numeric-owner \
    --exclude='__pycache__' \
    --exclude='classroom/datasets/raw/responses_5teachers.jsonl' \
    --exclude='classroom/datasets/raw/responses_with_synthesis.jsonl' \
    --exclude='classroom/datasets/raw/training_candidates.jsonl' \
    --exclude='classroom/datasets/raw/judgments_3judges.jsonl' \
    --exclude='classroom/checkpoints' \
    --exclude='classroom/reports/*.log' \
    --exclude='classroom/reports/run_log.jsonl' \
    -czf "$ARCHIVE" classroom
)
base64 "$ARCHIVE" > "$B64"

{
  printf 'mkdir -p /workspace\n'
  printf 'stty -echo 2>/dev/null || true\n'
  printf "cat > /workspace/pr-class0-classroom.tar.gz.b64 <<'B64_PR_CLASS0_END'\n"
  cat "$B64"
  printf '\nB64_PR_CLASS0_END\n'
  printf 'exit\n'
} | ssh -tt "$ALIAS" >/dev/null

{
  printf 'set -euo pipefail\n'
  printf 'stty echo 2>/dev/null || true\n'
  printf 'base64 -d /workspace/pr-class0-classroom.tar.gz.b64 > /workspace/pr-class0-classroom.tar.gz\n'
  printf 'mkdir -p /workspace/classroom\n'
  printf 'tar --no-same-owner -xzf /workspace/pr-class0-classroom.tar.gz -C /workspace\n'
  printf 'rm -f /workspace/pr-class0-classroom.tar.gz /workspace/pr-class0-classroom.tar.gz.b64\n'
  printf 'find /workspace/classroom/scripts -name __pycache__ -type d -prune -exec rm -rf {} +\n'
  printf 'echo PR_CLASS0_TRANSFER_OK\nexit\n'
} | ssh -tt "$ALIAS"
