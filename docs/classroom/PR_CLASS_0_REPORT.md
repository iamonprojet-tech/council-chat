# PR-CLASS-0 Report - boby-code distillation pilot

Date: 2026-05-24  
Branch: `feat/pr-class0-boby-code`  
Base: `main @ e3c27850378b2734385c538c6c9390d7bae04689`

## Verdict

Paused. No merge. No `v0.80.0` tag.

The local classroom scaffold is ready and verified, and SSH to RunPod now works via `runpod-boby`. The pipeline is intentionally paused because the paid teacher/judge credentials are absent, no filtered SFT/DPO datasets exist, and the first pod setup attempt exposed two infra issues now addressed in scripts: RunPod proxy has no SFTP/scp subsystem, and unconstrained `pip install axolotl[deepspeed]` spends too long backtracking/installing. The decision rule is not met.

## Phase Status

| Phase | Status | Evidence |
| --- | --- | --- |
| 1 SSH VPS -> Pod | Passed | `~/.ssh/config` alias `runpod-boby` works with `RequestTTY force` and `BatchMode yes`; `hostname` returned `359de8ba65d8`. |
| 2 Scaffolding + dataset extraction | Passed | `classroom/datasets/raw/problems_v1.jsonl`: 1000 records; `holdout_v1.jsonl`: 100 records. |
| 3 5 teachers answer | Blocked | No provider API key present in `.env` or Doppler `boby/prd`; real run exits before cost. |
| 4 3 judges filter | Blocked | No teacher responses and no judge API key; real run exits before cost. |
| 5 Pod training setup | Paused | vLLM stopped, GPU idle, classroom transferred by base64 over PTY; initial unconstrained pip install interrupted after ~35 min with partial venv. Scripts now use constraints and skip importable packages on resume. |
| 6 SFT QLoRA | Not run | Requires filtered SFT dataset and completed pod setup. |
| 7 DPO refinement | Not run | Requires SFT adapter and preference pairs. |
| 8 Comparative eval | Not run | Requires trained adapters and judges. |
| 9 vLLM with adapter | Not run | Requires trained adapter and pod access. |
| 10 boby_local adapter | Partial | Adapter file added and registered in `gateway.ts`; route/type expansion intentionally not touched due guardrail. |
| 11 Report + commit + tag | Partial | Report written. Commit/tag blocked by failed decision rule. |

## Dataset Stats

| Source | Records |
| --- | ---: |
| git commits | 300 |
| training tasks | 3 |
| eval JSONL | 181 |
| docs | 421 |
| repo files | 95 |
| total | 1000 |
| holdout | 100 |

Notes:
- Records are ChatML-like `system/user/assistant`.
- Holdout records are marked `split=holdout` and written separately to `classroom/datasets/raw/holdout_v1.jsonl`.
- `classroom/reports/run_log.jsonl` records extraction/dry-run events.

## Cost

| Phase | Budget cap | Actual |
| --- | ---: | ---: |
| 3 teachers | $30 | $0 |
| 4 judges | $20 | $0 |
| pod training/eval | not metered here | $0 |
| total | $60 cap | $0 |

No API call was made because required provider credentials were absent. This preserved the hard cost cap.

## Eval Comparative

Not available.

| Setup | Win rate vs Claude | Avg rating | >=9/10 rate |
| --- | ---: | ---: | ---: |
| Qwen base | n/a | n/a | n/a |
| Qwen + SFT | n/a | n/a | n/a |
| Qwen + SFT + DPO | n/a | n/a | n/a |
| Claude Opus 4.7 | n/a | n/a | n/a |

## Implemented Artifacts

- `classroom/scripts/extract_dataset.py`
- `classroom/scripts/collect_teachers.py`
- `classroom/scripts/judge_filter.py`
- `classroom/scripts/eval_compare.py`
- `classroom/scripts/pod_setup_training.sh`
- `classroom/scripts/pod_train_sft.sh`
- `classroom/scripts/pod_train_dpo.sh`
- `classroom/scripts/pod_restart_vllm_lora.sh`
- `classroom/scripts/preflight.py`
- `classroom/scripts/push_classroom_to_pod.sh`
- `classroom/configs/train_constraints.txt`
- `classroom/configs/providers.example.json`
- `classroom/configs/sft_qwen36_27b_qlora.yml`
- `classroom/configs/dpo_qwen36_27b_qlora.yml`
- `src/server/mcp/gateway/adapters/boby_local.ts`
- `test/server/mcp/gateway/adapters/boby_local.test.ts`

## Verification

| Command | Result |
| --- | --- |
| `python3 classroom/scripts/extract_dataset.py --max 1000 --holdout 100` | Pass |
| `python3 classroom/scripts/collect_teachers.py --dry-run --limit 2` | Pass |
| `python3 classroom/scripts/judge_filter.py --dry-run` | Pass |
| `node --test --experimental-strip-types test/server/mcp/gateway/adapters/boby_local.test.ts` | Pass, 4 tests |
| `npm run check` | Pass |
| `npm run smoke` | Pass, 267 assertions |
| `npm run test:jobs` | Pass, 160 tests |

## Blockers

1. Provider credentials are absent on the VPS for the configured OpenAI-compatible teacher/judge gateway. `classroom/scripts/preflight.py --require-filtered` currently reports 0/5 teachers and 0/3 judges ready.

2. No judged datasets exist yet: `sft_dataset.jsonl` has 0 records and `preference_pairs.jsonl` has 0 records. Training would be invalid.

3. RunPod proxy requires a PTY and does not expose a working `scp`/SFTP subsystem. `classroom/scripts/push_classroom_to_pod.sh` now transfers a tarball as base64 over `ssh -tt runpod-boby` and extracts with `tar --no-same-owner`.

4. The first unconstrained Axolotl install was interrupted after ~35 minutes. Pod state after pause: no `pip`, no `vllm`, no training process; GPU memory ~2 MiB; `.venv-train` is partial (`bitsandbytes` and `huggingface_hub` import, `axolotl/peft/accelerate/datasets/trl/transformers` do not). `pod_setup_training.sh` now uses `classroom/configs/train_constraints.txt` to reduce resolver backtracking on resume.

5. Phase 10 is intentionally minimal. To expose `boby_local` through existing HTTP gateway routes, a follow-up must extend `McpServerId` and route validation. That was not done here because the guardrail allowed only the adapter file and the registry line under `src/server/mcp/gateway/*`.

## Decision Rule Checklist

| Criterion | Status |
| --- | --- |
| 11 phases without fatal error | Failed |
| preflight secrets/providers | Failed, 0/5 teacher and 0/3 judge providers ready |
| SFT dataset >=300 examples | Failed, no judged SFT output |
| preference pairs >=200 | Failed, no judged pairs |
| convergent training loss | Not available |
| Qwen+SFT+DPO >=85% Claude | Not available |
| vLLM restarted with active adapter | Not run |
| `boby_local.ts` integrated | Partial |
| report complete | Passed |
| cost <= $60 | Passed |

Recommendation: do not merge and do not tag. Resume PR-CLASS-0 only after `python3 classroom/scripts/preflight.py --require-filtered` passes. Immediate next fixes: add a real OpenAI-compatible provider key with the requested teacher/judge model routing, rerun phases 3-4, then resume `bash classroom/scripts/pod_setup_training.sh` with constrained dependencies. PR-CLASS-1 should make the gateway route/type/UI exposure for `boby_local` explicit once the adapter has a live vLLM target.

