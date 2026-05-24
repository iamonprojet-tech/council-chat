#!/usr/bin/env bash
set -euo pipefail

LOG=/workspace/classroom/reports/pod_setup.log
mkdir -p /workspace/classroom/reports /workspace/hf-cache/hub
exec > >(tee -a "$LOG") 2>&1

echo "[pod_setup] $(date -u +%Y-%m-%dT%H:%M:%SZ) stop vLLM if running"
if pgrep -f "vllm serve" >/dev/null 2>&1; then
  kill -TERM $(pgrep -f "vllm serve")
  for _ in $(seq 1 30); do
    if ! pgrep -f "vllm serve" >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
fi

nvidia-smi || true

python3 -m venv /workspace/personal-ai-os/.venv-train
source /workspace/personal-ai-os/.venv-train/bin/activate
python -m pip install --upgrade pip wheel setuptools
python -m pip install "axolotl[deepspeed]" peft bitsandbytes accelerate datasets trl transformers huggingface_hub

export HF_HOME=/workspace/hf-cache
huggingface-cli download Qwen/Qwen3.6-27B --local-dir /workspace/hf-cache/hub/Qwen3.6-27B-BF16

echo "[pod_setup] complete"

