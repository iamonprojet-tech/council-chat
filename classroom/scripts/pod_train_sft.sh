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

source /workspace/personal-ai-os/.venv-train/bin/activate
export HF_HOME=/workspace/hf-cache
export WANDB_MODE=disabled
export WANDB_DISABLED=true
export DISABLE_MLFLOW_INTEGRATION=true
export TOKENIZERS_PARALLELISM=false
mkdir -p /workspace/classroom/reports

axolotl train /workspace/classroom/configs/sft_qwen36_27b_qlora.yml 2>&1 | tee /workspace/classroom/reports/sft_train.log
