# boby School — pipeline ML

Pipeline Python d'entraînement et d'évaluation pour **Caméléon** (élève Qwen 3 27B) du projet School de boby. Séparé du reste du repo (TypeScript Fastify dans `src/`) parce que tout l'écosystème ML est Python-natif : `transformers`, `peft`, `trl`, `vllm`, `mlflow`, `dvc`.

Voir aussi : `docs/SCHOOL_ARCHITECTURE_v1.md`, `docs/INFRA_ARCHITECTURE_v1.md`, `docs/ROADMAP_UNIFIED.md`.

## Structure

```
training/
├── src/boby_school/
│   ├── eval/                 # School Eval Suite (S1)
│   │   ├── types.py          # SchoolTask, EvalResult, RunMetrics
│   │   ├── metrics.py        # pass@1, recovery@k, ECE, Brier, latency
│   │   ├── clients.py        # LLMClient ABC + MockClient + vLLMClient
│   │   ├── sandbox.py        # Sandbox ABC + StubSandbox
│   │   └── runner.py         # boucle run_task / run_suite
│   └── (training/, sft/, simpo/, grpo/ ajoutés en S5+)
├── data/tasks/               # tâches d'évaluation (JSON, ground truth par tests)
└── tests/
```

## Setup (S1)

```bash
cd training
python3.11 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
pytest
```

## Roadmap

S1 (cette PR) : Eval Suite + 3 baselines mockables.
S1.5 : Brancher `vLLMClient` sur le pod RunPod (Tailscale) une fois infra E S2 prête.
S2+ : Sandbox réelle (Docker rootless sur classroom Hetzner CPX31 via broker VPS).
S5+ : SFT LoRA BF16, SimPO, GRPO offline. Voir `docs/ROADMAP_UNIFIED.md`.

## Tests

```bash
pytest -v                              # full suite
pytest tests/test_metrics.py -v        # métriques uniquement
pytest -k "mock" -v                    # tests mock-driven uniquement
```

## Lancer l'eval (S1 — mock client)

```bash
python -m boby_school.eval.runner \
    --tasks data/tasks/ \
    --client mock \
    --output runs/baseline-mock.json
```

À partir de S1.5, le mode `--client vllm` sera disponible une fois le pod RunPod connecté via Tailscale au VPS.
