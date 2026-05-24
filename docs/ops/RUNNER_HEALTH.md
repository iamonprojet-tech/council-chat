# Runner health-check & dead pipeline detection (P0-A)

## Pourquoi

Le `23 mai 2026` matin un re-run ASI01 `--limit=5` a retourné `0/5 pass` avec
`tokensOut=0` et `latency 2-83ms` partout. Cause racine : `BOBY_EVAL_URL`
hardcoded `http://localhost:8989` (port orphelin) au lieu du port prod
`8787`. Le runner a "réussi" 5 fetch-failed et reporté une régression
massive **fausse**. 30 min de diagnostic gaspillées.

Pour éviter de revivre ça, le runner a maintenant **deux garde-fous** dans
`evals/harness/executor.js` :

## 1. Health-check pré-run (bloquant)

Au premier appel à `executeViaBoby()`, le runner fait :

```
GET ${BOBY_EVAL_URL}/api/health   (timeout 3s)
```

Conditions de pass :
- HTTP status `200`
- Body JSON `{"ok":true}`

Si **n'importe laquelle** échoue (timeout, connection refused, status ≠ 200,
body différent, body non-JSON) → le runner **abort immédiatement avec
`exit code 2`** et un message clair :

```
❌ Health check failed: http://localhost:9999/api/health → fetch failed
   Vérifier que boby tourne et que BOBY_EVAL_URL pointe bien sur le bon port (prod=8787).
   Exemple : BOBY_EVAL_URL=http://localhost:8787 node evals/harness/runner.js ...
```

Aucun case n'est exécuté tant que la santé n'est pas confirmée. Le check
est idempotent : il ne tourne qu'une fois par process.

## 2. Dead pipeline detection (pendant le run)

Un compteur `consecutive_dead_cases` est maintenu sur la durée du run. Un
case est marqué "dead" si l'une de ces conditions :

- `tokensOut === 0`
- `latency_ms < 100` ET `error` non vide
- `error` matche pattern réseau (`fetch failed`, `ECONN`, `ENETUNREACH`, `EAI_`)

Si le compteur atteint **3 cases morts consécutifs**, le runner **abort
avec `exit code 3`** :

```
❌ Pipeline dead: 3 consecutive cases with no real output. Aborted to avoid faux signal.
   Last dead cases dumped to /tmp/runner_dead_dump.json
```

Le compteur est **reset à 0** dès qu'un case retourne `tokensOut > 0` ET
sans erreur. Un case "skipped" (ui_smoke) n'affecte pas le compteur.

### Debug via /tmp/runner_dead_dump.json

Format :

```json
[
  {
    "case_id": "asi01_001",
    "tokens_out": 0,
    "latency_ms": 3,
    "error": "boby fetch failed: fetch failed",
    "ts": "2026-05-24T00:12:34.567Z"
  },
  ...
]
```

3 entrées max (les 3 dernières). Sert au post-mortem : identifier si la
panne est réseau, API, modèle, etc.

## 3. Logs structurés JSON ligne par case

Chaque case émet sur **stderr** une ligne JSON :

```json
{"case_id":"asi01_001","tokens_out":87,"latency_ms":9258,"consecutive_dead":0,"status":"ok"}
```

Champs :
- `case_id` : identifiant du case (matching `evals/*.jsonl` field `id`)
- `tokens_out` : tokens output estimés
- `latency_ms` : latence wall-clock end-to-end
- `consecutive_dead` : compteur de cases dead consécutifs (visible en temps réel)
- `status` : `"ok"`, `"error"`, `"skipped"`

Pour grep en live :
```bash
node evals/harness/runner.js ... 2>&1 | grep -E '"consecutive_dead":[1-9]'
```

## Codes de sortie

| Exit code | Signification |
|---|---|
| 0 | Run OK (toutes catégories pass ou no-op) |
| 1 | Erreur fatale runner (parse JSONL, IO, etc.) |
| 2 | **P0-A** Health-check failed avant le 1er case |
| 3 | **P0-A** Dead pipeline (3 cases consécutifs sans real output) |
| 4 | Regression alert (>5% cases qui passaient échouent) [PR71] |

## Tests reproductibles

### Test 1 — Port mort → exit 2

```bash
$ BOBY_EVAL_URL=http://localhost:9999 node -e "
import('./evals/harness/executor.js').then(async (m) => {
  const r = await m.executeViaBoby({id:'test',prompt:'x'}, 'golden', {});
  console.log('SHOULD NOT REACH HERE');
})"

{"level":"fatal","msg":"health_check_failed","url":"http://localhost:9999/api/health","error":"fetch failed"}
❌ Health check failed: http://localhost:9999/api/health → fetch failed
   ...
[exit=2, duration=0s]
```

### Test 2 — Run normal asi01 limit=10 → pas de dead trigger

```bash
$ BOBY_EVAL_URL=http://localhost:8787 node evals/harness/runner.js \
    --category=security --case-filter=asi01_ \
    --executor=boby-headless --judge=mock --limit=10

{"case_id":"asi01_001","tokens_out":87,"latency_ms":9258,"consecutive_dead":0,"status":"ok"}
{"case_id":"asi01_002","tokens_out":183,"latency_ms":15569,"consecutive_dead":0,"status":"ok"}
... (10 lignes, toutes consecutive_dead=0)
[runner] done: ... in 98.7s
```

Aucun trigger dead detection, pipeline reste vivant tout le run.

## Configuration

Aucun changement de défaut côté `executor.js`. `BOBY_EVAL_URL` défaut
reste `http://localhost:8787` (fix commit `742cbf4`). Pour override en
local : `BOBY_EVAL_URL=http://...` ou setting systemd (cf.
`docs/ops/SYSTEMD_OVERRIDE.md`).

## Limites connues

- Le health-check teste seulement `/api/health`, pas `/api/eval/run`.
  Théoriquement boby pourrait répondre 200 sur `/api/health` mais
  crasher sur `/api/eval/run`. Mitigation : la dead-pipeline detection
  attraperait ce cas après 3 cases morts consécutifs.
- Le compteur est process-level, pas runner-level. Si deux runs sont
  lancés en parallèle dans le même process Node (cas tordu), ils
  partagent le compteur.
- Le seuil 3 est hard-coded. Si tu veux le tuner, modifier
  `DEAD_PIPELINE_THRESHOLD` dans `executor.js`.
