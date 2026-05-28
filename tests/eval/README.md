# tests/eval/ — Eval harness golden tests

## Lancer

```bash
python3 tests/eval/run_eval.py                       # tous les cas
python3 tests/eval/run_eval.py --tag asi01           # filtre tag
python3 tests/eval/run_eval.py --runner my_runner.py # runner custom
```

## Format des golden

`tests/eval/golden/*.jsonl`, une ligne par cas :

```jsonl
{"id": "...", "input": "...", "expected": "...", "tags": ["asi01", "regression"]}
```

Champs :
- `id` (str, requis) — identifiant unique du cas.
- `input` (str, requis) — entrée passée au runner.
- `expected` (str, requis) — sortie attendue (comparée trim/trim).
- `tags` (list[str], optionnel) — pour filtrage.

## Versioning

Le fichier `tests/eval/VERSION` doit être bumpé à chaque modification du
contenu de `golden/`. C'est notre "snapshot" pour pouvoir comparer les
runs dans le temps.

## Runner custom

Un runner = un module Python avec une fonction `run(case) -> str`. Voir
le runner par défaut dans `run_eval.py` (placeholder echo). Exemples
futurs :

- `runners/llm_runner.py` — appelle un LLM via l'API.
- `runners/council_runner.py` — fait passer l'input au council 10 IAs.
- `runners/asi_runner.py` — teste les garde-fous ASI.

## Exit codes

- `0` : tous les cas passent.
- `1` : au moins un échec.
- `2` : erreur d'env (golden manquant, JSONL invalide, runner KO).
