set -uo pipefail
export HF_HOME=/workspace/nano/models TOKENIZERS_PARALLELISM=false
D=/workspace/nano; O=$D/out; cd $D/code
S(){ python3 v0_stats.py --a $1 --b $2 --label-a $3 --label-b $4 ${5:-} ; }

for s in 0 1; do
echo; echo "################  GRAINE $s  ################"
echo; echo "--- [PRIMAIRE] CRUXEval-O : EXEC vs CONTROL ---"
S $O/crux_ctrl_s$s.jsonl $O/crux_exec_s$s.jsonl CONTROL EXEC
echo; echo "--- [NECESSAIRE] CRUXEval-O : EXEC vs BASE ---"
S $O/crux_base.jsonl $O/crux_exec_s$s.jsonl BASE EXEC
echo; echo "--- [RAPPORTE] CRUXEval-O : CONTROL vs BASE ---"
S $O/crux_base.jsonl $O/crux_ctrl_s$s.jsonl BASE CONTROL
echo; echo "--- [SECONDAIRE] HumanEval+ : EXEC vs BASE ---"
S $O/hepp_base.jsonl $O/hepp_exec_s$s.jsonl BASE EXEC "--field plus"
echo; echo "--- [RAPPORTE] HumanEval+ : CONTROL vs BASE ---"
S $O/hepp_base.jsonl $O/hepp_ctrl_s$s.jsonl BASE CONTROL "--field plus"
echo; echo "--- [RAPPORTE] HumanEval (base tests) : EXEC vs BASE ---"
S $O/hepp_base.jsonl $O/hepp_exec_s$s.jsonl BASE EXEC "--field base"
done

echo; echo "################  DESCRIPTIF epoch 1 (graine 0, hors decision)  ################"
S $O/crux_ctrl_s0_ep1.jsonl $O/crux_exec_s0_ep1.jsonl CONTROL_ep1 EXEC_ep1

echo; echo "################  DERIVE PARAMETRIQUE  ################"
python3 v0_drift.py --base Qwen/Qwen2.5-Coder-0.5B-Instruct \
  --arms exec_s0=$D/ckpt/exec_s0 ctrl_s0=$D/ckpt/ctrl_s0 \
         exec_s1=$D/ckpt/exec_s1 ctrl_s1=$D/ckpt/ctrl_s1 2>&1 | grep -v "Loading\|it/s\]"
