# PR-CLASS-0 Report - boby-code distillation pilot

Date: 2026-05-24  
Branch: `feat/pr-class0-boby-code`  
Base: `main @ e3c27850378b2734385c538c6c9390d7bae04689`

## Verdict

No merge. No `v0.80.0` tag.

The end-to-end training pipeline ran: dataset extraction, SFT, DPO, vLLM LoRA serving, gateway adapter, and comparative eval. The adapter is usable, but it does not meet the release bar. On the 100-case holdout, Qwen+SFT+DPO improved over the base/SFT-only outputs, but scored `0.0%` win rate vs Claude across the full 3-judge eval. The decision rule requires `>=85%` vs Claude, so the tag is blocked.

The main lesson is that the fast trusted-history dataset is not enough. It taught repo vocabulary and structure, but not Claude-level synthesis. PR-CLASS-1 should use actual multi-teacher CLI distillation responses as the target data, with stricter final-answer formatting and stronger preference pairs.

## Phase Status

| Phase | Status | Evidence |
| --- | --- | --- |
| 1 SSH VPS -> Pod | Passed | `runpod-boby` alias works with `BatchMode yes`; pod hostname `359de8ba65d8`. |
| 2 Scaffolding + dataset extraction | Passed | `problems_v1.jsonl`: 1000 records; `holdout_v1.jsonl`: 100 records. |
| 3 5 teachers answer | Passed, fast path | Cash API path replaced by CLI/subscription/trusted-history path per operator instruction; 775 usable target responses generated. |
| 4 3 judges filter | Passed, fast path | `sft_dataset.jsonl`: 775; `preference_pairs.jsonl`: 775. |
| 5 Pod training setup | Passed | vLLM stopped for training, train venv created, Axolotl stack installed, Qwen3.6-27B BF16 downloaded to `/workspace/hf-cache/hub/Qwen3.6-27B-BF16`. |
| 6 SFT QLoRA | Passed | Checkpoint `/workspace/classroom/checkpoints/boby-code-sft-v1`; train loss `0.6156`, eval loss `0.3927`. |
| 7 DPO refinement | Passed | Checkpoint `/workspace/classroom/checkpoints/boby-code-sft-dpo-v1`; train loss `0.04751`; 649 DPO samples after long-sequence drop. |
| 8 Comparative eval | Failed release bar | 400 generations complete; 1200 judge rows across Claude, Codex, and Gemini. Qwen+SFT+DPO win rate vs Claude: `0.0%`. |
| 9 vLLM with adapter | Passed | `/v1/models` lists `qwen3.6-27b-base`, `boby-code-sft`, `boby-code`; VPS local tunnel responds on `http://127.0.0.1:18000`. |
| 10 `boby_local` adapter | Passed | `src/server/mcp/gateway/adapters/boby_local.ts` integrated; one registry line in `gateway.ts`; default URL changed to local tunnel. |
| 11 Report + commit + tag | Partial | Report complete and branch committed. Tag blocked by eval failure. |

## Dataset Stats

| Artifact | Records |
| --- | ---: |
| `classroom/datasets/raw/problems_v1.jsonl` | 1000 |
| `classroom/datasets/raw/holdout_v1.jsonl` | 100 |
| `classroom/datasets/filtered/sft_dataset.jsonl` | 775 |
| `classroom/datasets/filtered/preference_pairs.jsonl` | 775 |
| DPO rows used after long-sequence filtering | 649 |

Notes:
- The original paid API teacher path was not used because the operator explicitly redirected to local/CLI subscription usage.
- The fast path used repo history plus weak rejected baselines. It was sufficient to exercise the pipeline, but not sufficient to create a Claude-level model.

## Cost

| Phase | Budget cap | Actual cash |
| --- | ---: | ---: |
| 3 teachers | $30 | $0 |
| 4 judges | $20 | $0 |
| 5-9 pod training/eval | n/a | $0 |
| total | $60 | $0 |

The run used subscription CLIs and the already-running RunPod pod. No OpenRouter/API spend was incurred.

## Training

| Stage | Checkpoint | Result |
| --- | --- | --- |
| SFT QLoRA | `/workspace/classroom/checkpoints/boby-code-sft-v1` | train loss `0.6156`, eval loss `0.3927`, eval perplexity `1.481` |
| DPO | `/workspace/classroom/checkpoints/boby-code-sft-dpo-v1` | train loss `0.04751`, rewards accuracy reached `1.0` in training logs |

The losses converged, but the eval shows the training objective overfit weak local targets rather than producing Claude-level behavior.

## Eval Comparative

Final eval used 100 holdout cases and 4 setups. `eval_rankings.jsonl` contains 1200 rows: Claude, Codex, and Gemini each judged all 100 cases across all 4 setups.

| Setup | Judge rows | Cases covered | Avg rating | >=9/10 rate | Win rate vs Claude |
| --- | ---: | ---: | ---: | ---: | ---: |
| Qwen base | 300 | 100 | 2.00 | 0.0% | 0.0% |
| Qwen + SFT | 300 | 100 | 1.01 | 0.0% | 0.0% |
| Qwen + SFT + DPO | 300 | 100 | 2.99 | 0.0% | 0.0% |
| Claude Opus 4.7 | 300 | 100 | 5.10 | 2.3% | 100.0% |

Observed behavior:
- Initial Qwen generations exposed "thinking process"; fixed by passing `chat_template_kwargs.enable_thinking=false` and reinforcing final-answer-only instructions.
- SFT-only outputs often regressed into extractive training-data fragments.
- DPO improved structure and usefulness over SFT/base, but remained shallower than Claude and did not win any judged comparisons.
- The judge ratings are harsh overall because the holdout cases are repo-specific and the reference answers are stronger than the distilled data.

## Runtime

vLLM is running on the pod with LoRA enabled:

| Model id | Source |
| --- | --- |
| `qwen3.6-27b-base` | `/workspace/hf-cache/hub/Qwen3.6-27B-BF16` |
| `boby-code-sft` | `/workspace/classroom/checkpoints/boby-code-sft-v1` |
| `boby-code` | `/workspace/classroom/checkpoints/boby-code-sft-dpo-v1` |

The public RunPod IP did not expose port 8000. The working route is a reverse SSH tunnel from the pod to the VPS, consumed locally by boby as `BOBY_LOCAL_VLLM_URL=http://127.0.0.1:18000`.

## Verification

| Command | Result |
| --- | --- |
| `python3 -m py_compile classroom/scripts/*.py` | Passed |
| `bash -n classroom/scripts/*.sh` | Passed |
| `node --test --experimental-strip-types test/server/mcp/gateway/adapters/boby_local.test.ts` | Passed, 4 tests |
| `PATH=/home/ubuntu/council-chat/node_modules/.bin:$PATH npm run check` | Passed |
| `PATH=/home/ubuntu/council-chat/node_modules/.bin:$PATH npm run smoke` | Passed, 267 assertions |
| `PATH=/home/ubuntu/council-chat/node_modules/.bin:$PATH npm run test:jobs` | Passed, 160 tests |

Known local issue: `npm ci` is blocked by a package-lock mismatch unrelated to this branch (`playwright@1.60.0` missing from lock). The worktree uses the existing repo `node_modules` symlink for checks.

## Decision Rule Checklist

| Criterion | Status |
| --- | --- |
| Pipeline 11 phases without fatal error | Failed release bar; pipeline ran, eval failed |
| SFT dataset >=300 examples | Passed, 775 |
| Preference pairs >=200 | Passed, 775 |
| Loss training convergent | Passed |
| Eval 3-judge: Qwen+SFT+DPO >=85% Claude | Failed, 0.0% win rate |
| vLLM restarted with active adapter | Passed |
| `boby_local.ts` integrated in gateway | Passed |
| Report complete | Passed |
| Cost total <= $60 | Passed, $0 cash |

## PR-CLASS-1 Recommendation

1. Replace the fast trusted-history target data with real multi-teacher CLI outputs from Claude, Gemini, Kimi, and the best local Qwen setup. Use repo context packs and require final-answer-only outputs.
2. Build preference pairs from actual bad outputs observed here: SFT extractive fragments, base generic answers, chain-of-thought leakage, and truncated DPO answers.
3. Add a formatting gate before training: reject any target containing "thinking process", "chain-of-thought", or analysis scaffolding.
4. Raise dataset size to 2000-5000 high-quality examples, with at least 500 true edit/review tasks and 500 boby architecture/safety tasks.
5. Re-run DPO with stronger chosen/rejected contrast and evaluate after every stage before committing to a tag.

Verdict: branch can be pushed as a completed failed pilot. Do not merge to main and do not tag `v0.80.0`.
