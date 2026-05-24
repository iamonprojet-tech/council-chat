# Classroom integration (PR-CLASS-INTEGRATION → v0.81.0)

Statut : MVP livré 2026-05-24.
Branche : `feat/pr-class-integration` (au-dessus de `feat/pr-class0-boby-code`).

## Pourquoi

Avant ce PR, la classroom (pipeline distillation boby-code) était une
collection de scripts Python autonomes (`classroom/scripts/*.py` + scripts
SSH) qu'on lançait à la main depuis le terminal du VPS. Pas de DB, pas de
UI, pas d'audit, pas d'annulation propre, pas d'observabilité.

Ce PR câble cette pipeline DANS boby : SQLite, API REST + WS, runner natif
TypeScript, panel UI standalone. Les scripts Python existants sont conservés
en l'état (subprocess depuis le runner) pour ne pas dupliquer la logique
métier — leur migration TS est un suivi (Phase 2).

## Architecture

```
┌────────────────────────────────────────────────────────────────────┐
│  UI : src/web/components/ClassroomPanel.tsx                        │
│  ?classroom=1 → liste runs, wizard, détail (timeline + eval + WS)  │
└────────────────────────────────────────────────────────────────────┘
                              │
                              ▼ REST + WS
┌────────────────────────────────────────────────────────────────────┐
│  Routes : src/server/routes/classroom.ts                           │
│  POST /api/classroom/runs · GET :id · cancel · WS /ws/classroom/:id│
│  Gated par BOBY_CLASSROOM_ENABLED=1                                │
└────────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌────────────────────────────────────────────────────────────────────┐
│  Runner : src/server/jobs/classroom_job.ts                         │
│  startClassroomRun() → phases extract → teachers → judge → filter  │
│                       → train_sft → train_dpo → eval → done        │
│  Stream events via src/server/classroom/stream.ts (pub/sub mémoire)│
│  Annulation : AbortController par runId, cancel(runId)             │
└────────────────────────────────────────────────────────────────────┘
        │                                  │
        ▼                                  ▼
┌────────────────────────┐   ┌────────────────────────────────────┐
│ Scripts Python locaux  │   │ Pod SSH : src/server/services/     │
│ extract / teachers /   │   │ pod_runner.ts                      │
│ judge_filter / eval    │   │ stopVllm / trainSft / trainDpo /   │
│ (classroom/scripts/)   │   │ restartVllm / evalLocal            │
└────────────────────────┘   └────────────────────────────────────┘
                              │
                              ▼
                       ┌─────────────────────────┐
                       │ DB : src/server/        │
                       │   classroom/store.ts    │
                       │ Tables : classroom_runs │
                       │   problems / responses /│
                       │   judgments / datasets /│
                       │   adapters / evals      │
                       └─────────────────────────┘
```

## Comment lancer un run

### 1. Activer la fonction côté serveur

```bash
export BOBY_CLASSROOM_ENABLED=1
npm run start   # ou systemctl restart boby
```

Sans cette variable, les routes `/api/classroom/*` et la WS retournent 404 —
c'est le canary anti-prod-leak.

### 2. UI

```
http://localhost:8787/?classroom=1
```

- Liste les runs récents (status, phase, coût, timestamp)
- Bouton "+ New run" → wizard (teachers/judges/nProblems/budget/test)
- Click sur un run → détail avec timeline, eval comparatif, logs live (WS),
  bouton "Annuler" si en cours

### 3. API directe (curl)

```bash
# Lance un run en mode test (skip training + eval)
curl -X POST localhost:8787/api/classroom/runs \
  -H "content-type: application/json" \
  -b cookies.txt \
  -d '{
    "name": "test-run",
    "config": {
      "teachers": ["claude", "codex"],
      "judges": ["gemini"],
      "nProblems": 5,
      "budgetUsd": 1,
      "test": true
    }
  }'

# Suivi
curl -b cookies.txt localhost:8787/api/classroom/runs/<id>/status
curl -b cookies.txt localhost:8787/api/classroom/runs/<id>/eval
```

## Mode test

`config.test = true` force `skipTraining = true` ET `skipEval = true`, et
plafonne `nProblems = min(nProblems, 10)` + `budgetUsd = min(budgetUsd, 2)`.
Garantit que même un wizard mal rempli ne lance pas une session GPU à $50.

## Tables DB

Toutes créées via `CREATE TABLE IF NOT EXISTS` (idempotent) dans
`src/server/classroom/store.ts` :

| table                  | rôle                                                   |
|------------------------|--------------------------------------------------------|
| `classroom_runs`       | un par classroom, status + phase + coût + config       |
| `classroom_problems`   | corpus extrait (train + holdout)                       |
| `classroom_responses`  | réponses des profs par problem                         |
| `classroom_judgments`  | jugements 1-10 par juge × réponse                      |
| `classroom_datasets`   | artefacts JSONL (sft/dpo/holdout), path + n_rows       |
| `classroom_adapters`   | adapters LoRA produits (sft, dpo) avec status + metrics|
| `classroom_evals`      | rapports eval comparatif par setup                     |

FK avec `ON DELETE CASCADE` partout — supprimer un run nettoie le reste.
Unique `(run_id, problem_id, teacher)` sur responses pour idempotence.

## Audit

Trois événements émis dans `audit_events` :
- `classroom.run.start` (entrée pipeline)
- `classroom.run.complete` (succès)
- `classroom.run.error` (échec ou cancel)

Ils sont liés au hash chain global (table `audit_events`) — pas de chaîne
dédiée à la classroom (cf. `types.ts` ligne 8).

## Stream WS

Le canal `/ws/classroom/:id` émet :

```ts
type StreamEvent =
  | { kind: "status"; runId; status; phase }
  | { kind: "phase.start"; runId; phase; ts }
  | { kind: "phase.end"; runId; phase; ts; durationMs }
  | { kind: "log"; runId; level; message; ts }
  | { kind: "cost"; runId; costUsd; ts }
  | { kind: "done"; runId; status; ts };
```

Pub/sub mémoire (`src/server/classroom/stream.ts`) — pas de Redis. Si le
process boby crash, les listeners WS se déconnectent ; la DB reste la source
de vérité.

## Tests

- `src/server/classroom/store.test.ts` : 4 tests CRUD + summary
- `src/server/services/pod_runner.test.ts` : 3 tests eager capture + idempotence
- `src/server/jobs/classroom_job.test.ts` : 2 tests e2e (mock Python scripts)

Total : 9 nouveaux tests, tous passent en ~1s. Pas de réseau, pas de SSH,
pas de GPU.

## Limites (Phase 2)

1. **Migration scripts Python → TS** — non faite. Le runner les appelle via
   subprocess. Risque : déploiement boby doit avoir Python 3 + dépendances
   du `classroom/scripts/common.py`. Migration à faire quand on rentrera
   les profs/judges dans le council orchestrator natif (PR-COUNCIL-10IA).

2. **Council wrap teachers/judges** — pas encore branché sur
   `src/server/orchestrator.ts`. Aujourd'hui, les Python scripts utilisent
   leur propre client OpenAI-compatible. Quand PR-COUNCIL-10IA aura ajouté
   les connecteurs DeepSeek/Grok/Mistral/Qwen/Llama, on pourra remplacer
   les appels Python par `runTurn()` côté TS.

3. **Pod runner sans SSH réel** — la classe `PodRunner` n'a pas été testée
   contre un vrai pod RunPod dans ce PR. Le câblage est correct (mêmes
   scripts pod_*.sh, même alias SSH), mais une e2e GPU est à faire dès
   qu'un pod est dispo. Pour cela : démarrer un run sans `skipTraining`.

4. **UI intégrée cockpit V3** — `ClassroomPanel` est standalone (URL flag).
   Intégration dans le NavDock cockpit V3 = suivi.

## Fichiers ajoutés/modifiés

```
A  src/server/classroom/store.ts        (588 lignes — pré-existant scaffold)
A  src/server/classroom/stream.ts       (40 lignes)
A  src/server/classroom/types.ts        (164 lignes)
A  src/server/classroom/store.test.ts   (130 lignes)
A  src/server/services/pod_runner.ts    (236 lignes)
A  src/server/services/pod_runner.test.ts (60 lignes)
A  src/server/jobs/classroom_job.ts     (322 lignes)
A  src/server/jobs/classroom_job.test.ts (180 lignes)
A  src/server/routes/classroom.ts       (175 lignes)
A  src/web/components/ClassroomPanel.tsx (320 lignes)
A  docs/classroom/INTEGRATION.md        (ce doc)
M  src/server/app.ts                    (+3 lignes : register route)
M  src/server/logger.ts                 (+1 ligne : "classroom" LogKind)
M  src/web/App.tsx                      (+10 lignes : flag ?classroom=1)
```

## Validation manuelle

Pour valider tout est cohérent :

```bash
cd ~/council-chat-class
BOBY_DB_PATH=/tmp/boby-classroom-test.sqlite \
  node --test --experimental-strip-types \
    src/server/classroom/*.test.ts \
    src/server/services/pod_runner.test.ts \
    src/server/jobs/classroom_job.test.ts
# attendu : tests 9 / pass 9

./node_modules/.bin/tsc --noEmit
# attendu : exit 0
```
