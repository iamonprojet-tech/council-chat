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
  printf 'bash /workspace/classroom/scripts/%s%s\nexit\n' "$(basename "$0")" "$REMOTE_ARGS" | exec ssh -tt "$ALIAS"
fi

SFT_ADAPTER=${SFT_ADAPTER:-/workspace/classroom/checkpoints/boby-code-sft-v1}
DPO_ADAPTER=${1:-/workspace/classroom/checkpoints/boby-code-sft-dpo-v1}
BASE=${BASE_MODEL:-/workspace/hf-cache/hub/Qwen3.6-27B-BF16}
LOG=/workspace/classroom/reports/vllm_lora.log
mkdir -p /workspace/classroom/reports
export VLLM_USE_FLASHINFER_SAMPLER=0
if [ -x /workspace/personal-ai-os/.venv-vllm/bin/vllm ]; then
  VLLM=/workspace/personal-ai-os/.venv-vllm/bin/vllm
else
  VLLM=$(command -v vllm)
fi

if pgrep -f "vllm serve" >/dev/null 2>&1; then
  kill -TERM $(pgrep -f "vllm serve")
  sleep 10
fi

nohup "$VLLM" serve "$BASE" \
  --host 0.0.0.0 \
  --port 8000 \
  --served-model-name qwen3.6-27b-base \
  --max-model-len 4096 \
  --gpu-memory-utilization 0.80 \
  --enforce-eager \
  --enable-lora \
  --max-lora-rank 128 \
  --lora-modules "boby-code-sft=$SFT_ADAPTER" "boby-code=$DPO_ADAPTER" \
  > "$LOG" 2>&1 &

for _ in $(seq 1 90); do
  if curl -fsS http://127.0.0.1:8000/v1/models; then
    exit 0
  fi
  sleep 10
done

tail -200 "$LOG"
exit 1
