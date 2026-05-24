#!/usr/bin/env bash
set -euo pipefail

ALIAS="${1:-${BOBY_POD_SSH_ALIAS:-runpod-boby}}"
REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
ARCHIVE="$(mktemp /tmp/pr-class0-classroom.XXXXXX.tar.gz)"
B64="${ARCHIVE}.b64"
trap 'rm -f "$ARCHIVE" "$B64"' EXIT

(
  cd "$REPO_ROOT"
  tar --owner=0 --group=0 --numeric-owner --exclude='__pycache__' -czf "$ARCHIVE" classroom
)
base64 "$ARCHIVE" > "$B64"

{
  printf 'set -euo pipefail\n'
  printf 'mkdir -p /workspace\n'
  printf 'stty -echo 2>/dev/null || true\n'
  printf "cat > /workspace/pr-class0-classroom.tar.gz.b64 <<'B64_PR_CLASS0_END'\n"
  cat "$B64"
  printf '\nB64_PR_CLASS0_END\n'
  printf 'stty echo 2>/dev/null || true\n'
  printf 'base64 -d /workspace/pr-class0-classroom.tar.gz.b64 > /workspace/pr-class0-classroom.tar.gz\n'
  printf 'rm -rf /workspace/classroom\n'
  printf 'tar --no-same-owner -xzf /workspace/pr-class0-classroom.tar.gz -C /workspace\n'
  printf 'rm -f /workspace/pr-class0-classroom.tar.gz /workspace/pr-class0-classroom.tar.gz.b64\n'
  printf 'find /workspace/classroom/scripts -name __pycache__ -type d -prune -exec rm -rf {} +\n'
  printf 'echo PR_CLASS0_TRANSFER_OK\n'
} | ssh -tt "$ALIAS"
