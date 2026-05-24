# PR-CLASS-0 Report - boby-code distillation pilot

Date: 2026-05-24  
Branch: `feat/pr-class0-boby-code`  
Base: `main @ e3c27850378b2734385c538c6c9390d7bae04689`

## Verdict

No merge. No `v0.80.0` tag.

The local classroom scaffold is ready and verified, but the mandatory RunPod and paid multi-teacher phases did not run. The decision rule is not met.

## Phase Status

| Phase | Status | Evidence |
| --- | --- | --- |
| 1 SSH VPS -> Pod | Failed | Key created at `/home/ubuntu/.ssh/runpod_pod`; test command returns `Permission denied (publickey)`. |
| 2 Scaffolding + dataset extraction | Passed | `classroom/datasets/raw/problems_v1.jsonl`: 1000 records; `holdout_v1.jsonl`: 100 records. |
| 3 5 teachers answer | Blocked | No provider API key present in environment; dry-run only; no paid calls. |
| 4 3 judges filter | Blocked | No teacher responses and no judge API key; dry-run only. |
| 5 Pod training setup | Blocked | SSH denied, cannot stop vLLM or install train venv. |
| 6 SFT QLoRA | Not run | Requires phase 5 and filtered SFT dataset. |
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

1. RunPod SSH still rejects the generated key:

```text
q7o0bel54vulqh-64411dbf@ssh.runpod.io: Permission denied (publickey).
```

The public key that must be present in the pod authorized keys is:

```text
ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMQ2c++394tf6aLT/zNxK7hVdSeoGCDsDGiZs/Rqbs1R ubuntu@vps-7111fde8
```

2. Provider credentials are absent on the VPS for the configured OpenAI-compatible teacher/judge gateway.

3. Phase 10 is intentionally minimal. To expose `boby_local` through existing HTTP gateway routes, a follow-up must extend `McpServerId` and route validation. That was not done here because the guardrail allowed only the adapter file and the registry line under `src/server/mcp/gateway/*`.

## Decision Rule Checklist

| Criterion | Status |
| --- | --- |
| 11 phases without fatal error | Failed |
| SFT dataset >=300 examples | Failed, no judged SFT output |
| preference pairs >=200 | Failed, no judged pairs |
| convergent training loss | Not available |
| Qwen+SFT+DPO >=85% Claude | Not available |
| vLLM restarted with active adapter | Not run |
| `boby_local.ts` integrated | Partial |
| report complete | Passed |
| cost <= $60 | Passed |

Recommendation: do not merge and do not tag. Resume PR-CLASS-0 after SSH is fixed and provider keys/budget source are available. PR-CLASS-1 should make the gateway route/type/UI exposure for `boby_local` explicit once the adapter has a live vLLM target.

