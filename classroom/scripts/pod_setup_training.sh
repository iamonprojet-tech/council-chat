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
python -m pip install --upgrade hf_transfer hf_xet || true

CONSTRAINTS=/workspace/classroom/configs/train_constraints.txt
if python - <<'PY'
import importlib.util
mods = ["axolotl", "peft", "bitsandbytes", "accelerate", "datasets", "trl", "transformers", "torchvision", "huggingface_hub"]
missing = [m for m in mods if importlib.util.find_spec(m) is None]
raise SystemExit(1 if missing else 0)
PY
then
  echo "[pod_setup] training packages already importable; skip pip install"
else
  python -m pip install --retries 5 --timeout 120 -c "$CONSTRAINTS" \
    "axolotl[deepspeed]==0.16.1" \
    peft bitsandbytes accelerate datasets trl transformers torchvision huggingface_hub
fi
python -m pip check || true

python - <<'PY'
from importlib.resources import files

try:
    telemetry_dir = files("axolotl").joinpath("telemetry")
    telemetry_dir.mkdir(exist_ok=True)
    whitelist = telemetry_dir.joinpath("whitelist.yaml")
    if not whitelist.exists():
        whitelist.write_text("organizations: []\n", encoding="utf-8")
except Exception as exc:  # noqa: BLE001 - setup should continue; train will surface hard failures.
    print(f"[pod_setup] telemetry whitelist check skipped: {exc}")
PY

export HF_HOME=/workspace/hf-cache
export HF_HUB_ENABLE_HF_TRANSFER=1
MODEL_REPO="${BOBY_QWEN_MODEL_REPO:-Qwen/Qwen3.6-27B}"
MODEL_DIR="${BOBY_QWEN_MODEL_DIR:-/workspace/hf-cache/hub/Qwen3.6-27B-BF16}"
if [ -f "$MODEL_DIR/config.json" ] && find "$MODEL_DIR" -maxdepth 1 -name '*.safetensors' -print -quit | grep -q .; then
  echo "[pod_setup] Qwen BF16 already present; skip download"
else
  mkdir -p "$MODEL_DIR"
  if command -v hf >/dev/null 2>&1; then
    hf download "$MODEL_REPO" --local-dir "$MODEL_DIR"
  else
    python - <<PY
from huggingface_hub import snapshot_download

snapshot_download(
    repo_id="${MODEL_REPO}",
    local_dir="${MODEL_DIR}",
    resume_download=True,
)
PY
  fi
fi

echo "[pod_setup] complete"
