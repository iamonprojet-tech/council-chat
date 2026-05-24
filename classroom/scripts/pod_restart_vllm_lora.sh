#!/usr/bin/env bash
set -euo pipefail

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

