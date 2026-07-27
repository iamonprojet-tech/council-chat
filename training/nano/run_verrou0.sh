#!/bin/bash
# VERROU 0 — intervention causale à budget de tokens égal sur le MÊME checkpoint 0,5B.
# Protocole figé dans VERROU0_PREREG.md. Ce script ne fait que l'exécuter, dans l'ordre.
set -euo pipefail

export HF_HOME=/workspace/nano/models
export TOKENIZERS_PARALLELISM=false
D=/workspace/nano
M=Qwen/Qwen2.5-Coder-0.5B-Instruct
cd "$D/code"
mkdir -p "$D/out" "$D/ckpt"

log() { echo; echo "===== $* ===== $(date +%H:%M:%S)"; echo; }

# $1 = nom du checkpoint, $2 = chemin modèle, $3 = crux | both
evalpair() {
  log "EVAL $1 : CRUXEval-O"
  python3 v0_eval_crux.py --model "$2" --out "$D/out/crux_$1.jsonl" --bs 64
  if [ "$3" = both ]; then
    log "EVAL $1 : HumanEval+"
    python3 v0_eval_he.py --model "$2" --out "$D/out/he_$1.jsonl" --bs 64
    python3 -m evalplus.evaluate --dataset humaneval --samples "$D/out/he_$1.jsonl"
    python3 v0_eval_he.py --results-to-perproblem "$D/out/he_${1}_eval_results.json" \
      --out "$D/out/hepp_$1.jsonl"
  fi
}

# 0. Validation du harnais AVANT toute mesure de modèle (discipline du projet).
log "VALIDATION HARNAIS : oracle CRUXEval-O"
python3 v0_eval_crux.py --oracle --out "$D/out/crux_oracle.jsonl"

# 1. Point de départ commun aux deux bras.
evalpair base "$M" both

# 2. Les 4 bras. Données identiques ; seul "target" diffère (exec = vrai, ctrl = permuté).
for seed in 0 1; do
  for arm in exec ctrl; do
    extra=""
    [ "$seed" = 0 ] && extra="--save-each-epoch"
    log "TRAIN $arm seed=$seed"
    python3 v0_sft.py --data "$D/data/${arm}_s0.jsonl" --model "$M" \
      --out "$D/ckpt/${arm}_s${seed}" --seed "$seed" --bs 16 --accum 2 $extra
  done
done

# 3. Évaluations appariées.
for seed in 0 1; do
  for arm in exec ctrl; do evalpair "${arm}_s${seed}" "$D/ckpt/${arm}_s${seed}" both; done
done
# Checkpoints d'epoch 1 : DESCRIPTIFS (courbe de sanité), CRUXEval-O seulement.
for arm in exec ctrl; do evalpair "${arm}_s0_ep1" "$D/ckpt/${arm}_s0_ep1" crux; done

log "VERROU0_TERMINE"
