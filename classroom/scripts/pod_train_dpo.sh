#!/usr/bin/env bash
set -euo pipefail

source /workspace/personal-ai-os/.venv-train/bin/activate
export HF_HOME=/workspace/hf-cache
mkdir -p /workspace/classroom/reports

axolotl train /workspace/classroom/configs/dpo_qwen36_27b_qlora.yml 2>&1 | tee /workspace/classroom/reports/dpo_train.log

