# PR-MEM-V2 — Mémoire massive permanente (v0.85.0)

**Status** : livré 2026-05-24, branche `feat/pr-mem-v2`, tag `v0.85.0`.
**Décision techno** : voir [MEMORY_V2_DECISION.md](./MEMORY_V2_DECISION.md).

---

## TL;DR

boby indexe automatiquement code + docs + git + classroom + conversations dans
une table SQLite `memory_v2_chunks` avec FTS5 BM25, puis injecte top-K=10 chunks
pertinents en `<project_memory>…</project_memory>` au début du system prompt de
**chaque** appel IA (orchestrator).

- ≥ 500 chunks indexés (réel : ~2 270 sur le repo boby au 24-mai)
- retrieval ~ms (FTS5 BM25 + recency 30j + CDC priority boost 1.0)
- auto-injection budget 8K tokens (32K chars), cap absolu 15K tokens
- toggle ON par défaut, désactivable via UI Settings ou env `BOBY_MEMORY_V2_ENABLED=0`
- coexiste avec memory V1 (`memory_items`) — aucune migration de données
- jamais d'indexation de `.env`, `.ssh`, `secrets/`, `*.key`, `node_modules`, etc.

---

## Architecture

```
src/server/memory_v2/
├── schema.ts       — DDL memory_v2_chunks + FTS5 mirror + helpers DAO
├── chunker.ts      — split fichier (markdown/code/config/plain) en chunks ≤ 2000 chars
├── indexer.ts      — walk src/docs/git/classroom + insert + blocklist + secret heuristic
├── retrieval.ts    — searchV2(): FTS5 BM25 + recency boost + CDC priority
├── inject.ts       — buildV2Context(), withMemoryV2Prefix() : injection auto orchestrator
├── settings.ts     — toggle persisté table settings (cache 5s)
└── memory_v2.test.ts — 15 tests unitaires (chunker, blocklist, retrieval, CDC boost, budget)

src/server/routes/memory_v2.ts — endpoints /api/memory/v2/*
src/web/pages/Memory.tsx       — UI page /memory (recherche, timeline, stats, toggle, reindex)

src/server/orchestrator.ts:56  — withMemoryV2Prefix() hook avant chaque appel connecteur
src/server/index.ts:80         — indexation au boot + startHourlyReindex()
src/web/App.tsx                — activeNav === "memory" → <MemoryPage/>
src/web/components/NavDock.tsx — onglet 🧠 Mémoire
```

### Sources indexées

| Source         | Pattern                                          | Priority boost |
|---             |---                                               |---             |
| `code`         | `src/**/*.{ts,tsx,js,jsx,py,sh,yaml,yml,json,sql,...}` | 0        |
| `doc`          | `docs/**/*.md`, `README.md`, `AGENTS.md`, `constitution.md` | 0.1 / 0.2 |
| `cdc`          | `docs/CDC_BOBY.md`                               | **1.0** (priorité absolue) |
| `git`          | `git log --all --no-merges -n 200`               | 0              |
| `classroom`    | `classroom/reports/*.md`                         | 0.1            |
| `conversation` | `messages` table, status=done, non vides, toutes pages | 0          |

### Blocklist (jamais indexé)

```
.env*, .ssh/**, secrets/**, credentials*, private*,
*.key, *.pem, *.crt, *.p12, *.pfx,
node_modules/, .git/, dist/, build/, .next/, .cache/, coverage/,
data/, var/, tmp/, *.sqlite*, images/audios/videos/archives
```

### Heuristique secret (vérif runtime)

Avant insert, chaque chunk est scanné contre :
- `AKIA[A-Z0-9]{16}` (AWS)
- `sk-[A-Za-z0-9]{20,}` (OpenAI/Anthropic)
- `xox[bpoa]-...` (Slack)
- `ghp_...` (GitHub PAT)
- `AIza...` (Google)
- `(password|api_key|secret|token): "…"`

Match → skip + audit `memory_v2.skip.secret_*`.

---

## Retrieval scoring

```
score = -bm25(fts5)           // BM25 inversé : grand = mieux
      + recency_boost          // max(0, 1 - days/30) * 0.5
      + priority_boost         // 0..1, CDC = 1.0
```

Fallback si FTS5 indisponible → LIKE conjonctif (4 tokens max).
Si query vide → top par `priority_boost DESC, source_ts DESC`.

CDC chunks remontent **systématiquement en tête** du contexte injecté
(re-sort dans `buildV2Context`).

---

## Auto-injection RAG

Dans `orchestrator.ts:runConnector()`, avant chaque appel à un connecteur :

```ts
const v2Query = lastUserText(req) ?? "";
req.system = withMemoryV2Prefix(req.system ?? "", v2Query, { k: 10, budgetChars: 32_000 });
```

- toggle OFF → no-op
- pas de chunks pertinents → no-op
- budget 8K tokens (32K chars) par défaut, cap 15K tokens (60K chars)
- format injecté :
  ```
  <project_memory source="boby" k="10" budget_chars="32000">
  Mémoire projet auto-indexée …

  [chunk:705ae56b src=cdc path=docs/CDC_BOBY.md] 2. ARCHITECTURE
    ## 2. ARCHITECTURE  Council multi-LLM …
  …
  </project_memory>

  ---

  <system prompt original>
  ```

L'IA est invitée à citer `[chunk:<id8>]` quand elle s'appuie sur un élément.

---

## API HTTP

Toutes les routes sont gated `isAuthed` (cookie session).

| Méthode | Route                              | Description                                     |
|---      |---                                 |---                                              |
| GET     | `/api/memory/v2/stats`             | total_chunks, by_source, last_indexed, enabled |
| GET     | `/api/memory/v2/search?q=&k=&source=` | top-K chunks scorés (FTS5 BM25 + recency)    |
| GET     | `/api/memory/v2/timeline?limit=`   | derniers chunks par `source_ts`                 |
| GET     | `/api/memory/v2/chunk/:id`         | détail chunk (full content)                     |
| GET     | `/api/memory/v2/context?q=&k=&budget=` | preview du pack injecté (debug)              |
| POST    | `/api/memory/v2/reindex`           | déclenche full reindex (202 async)              |
| POST    | `/api/memory/v2/toggle` `{enabled}`| persiste toggle global                          |
| GET     | `/api/memory/search?q=` (alias)    | format simplifié                                |
| GET     | `/api/memory/timeline` (alias)     | format simplifié                                |
| POST    | `/api/memory/reindex` (alias)      | déclenche reindex                               |

---

## UI

Onglet 🧠 **Mémoire** dans NavDock → page `<MemoryPage/>` :
- Header : 5 cartes stats (chunks, status, FTS5, toggle, dernier index)
- Recherche : champ q + filtre source + bouton Chercher + Reindex
- Résultats : liste de chunks scorés (clic = expand contenu complet)
- Timeline : 40 derniers chunks par source_ts

Toggle accessible via la carte "V2 toggle" (clic = bascule).

---

## Cron & lifecycle

- **Boot** : `index.ts` lance `runFullIndex()` au démarrage (sauf
  `BOBY_MEMORY_V2_BOOT_INDEX=0`). Indexation full prend ~2.5s sur le repo boby.
- **Cron** : `startHourlyReindex()` schedule un `setInterval(runFullIndex, 1h)`
  (sauf `BOBY_MEMORY_V2_CRON=0`).
- **Idempotent** : pour chaque fichier, `removeChunksForPath()` puis ré-insert ;
  les conversations sont reconstruites par pages dans une transaction unique.
- **Concurrency safe** : flag `_isIndexing` empêche double run.

---

## Tests & validation

- 15 tests unitaires (`src/server/memory_v2/memory_v2.test.ts`) — PASS
- Smoke E2E (`scripts/memory_v2_smoke.mjs`) :
  - **2272 chunks indexés** (≥ 500 ✓)
  - retrieval cohérent sur 3 queries (PRs/orchestrator/CDC)
  - auto-injection 6712 chars sur query réelle
  - CDC en top-1 pour query architecture
  - 3 secrets détectés et skip (3 chunks de la chaîne)
- tsc strict : 0 erreur
- npm run smoke : 267 PASS / 0 FAIL
- npm run test:jobs : 162 PASS
- npm run test:web : 6 PASS
- npm run build : OK (947 KB)

---

## Garde-fous

- ✅ `src/server/safety/*` **non modifié** (ASI01 v0.79.0 verrou)
- ✅ `.env` jamais indexé (blocklist + audit log si bypass attempt)
- ✅ AES non requis (pas de creds dans le store)
- ✅ Audit append-only sur `memory_v2.skip.*`, `memory_v2.index.run`, `memory_v2.toggle`
- ✅ Backward compat V1 : table `memory_items` intacte, `withMemoryPrefix` toujours en place avant `withMemoryV2Prefix`

---

## Env vars

| Variable                          | Default       | Effet                                    |
|---                                |---            |---                                       |
| `BOBY_MEMORY_V2_ENABLED`          | (unset = on)  | `0` désactive l'injection (override toggle DB) |
| `BOBY_MEMORY_V2_CRON`             | (unset = on)  | `0` désactive le cron horaire            |
| `BOBY_MEMORY_V2_BOOT_INDEX`       | (unset = on)  | `0` désactive l'index au boot            |
| `BOBY_MEMORY_V2_ROOT`             | `cwd`         | racine du repo pour l'indexation         |

---

## Roadmap upgrade

- **v0.85.x** : ajout sqlite-vec extension pour vecteurs denses (1 `.so`)
- **v0.86.x** (post-PR-1 GATEWAY) : option Hindsight MCP externe
- **v0.87.x+** : graph traversal chunk↔chunk
