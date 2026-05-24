#!/usr/bin/env bash
set -euo pipefail


if [ ! -d /workspace ]; then
  ALIAS="${BOBY_POD_SSH_ALIAS:-runpod-boby}"
  REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
  "$REPO_ROOT/classroom/scripts/push_classroom_to_pod.sh" "$ALIAS"
  REMOTE_ARGS=""
  for arg in "$@"; do
    REMOTE_ARGS="$REMOTE_ARGS $(printf "%q" "$arg")"
  done
  exec ssh -tt "$ALIAS" "bash /workspace/classroom/scripts/$(basename "$0")$REMOTE_ARGS"
fi

ADAPTER=${1:-/workspace/classroom/checkpoints/boby-code-sft-dpo-v1}
BASE=${BASE_MODEL:-/workspace/hf-cache/hub/Qwen3.6-27B-BF16}
LOG=/workspace/classroom/reports/vllm_lora.log
mkdir -p /workspace/classroom/reports

if pgrep -f "vllm serve" >/dev/null 2>&1; then
  kill -TERM $(pgrep -f "vllm serve")
  sleep 10
fi

nohup vllm serve "$BASE" \
  --host 0.0.0.0 \
  --port 8000 \
  --enable-lora \
  --max-lora-rank 128 \
  --lora-modules "boby-code=$ADAPTER" \
  > "$LOG" 2>&1 &

sleep 10
curl -fsS http://127.0.0.1:8000/v1/models

