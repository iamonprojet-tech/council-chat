# PR-MEM-V2 — Décision techno (rapport SOTA mai 2026)

**Date** : 2026-05-24
**Auteur** : Claude Opus 4.7 (session PR-MEM-V2)
**Cible** : tag v0.85.0 sur main (depuis main @ v0.83.0)
**Budget** : ≤ $30 cost cap

---

## 1. État de l'art (web search 2026-05-24)

### 1.1 Hindsight (Vectorize, MIT, MCP-native)

- **Score LongMemEval** : 91.4% (top public, état au 2026-03)
- **Retrieval** : 4 stratégies en parallèle (semantic + BM25 + graph + temporal) + cross-encoder reranker
- **Stack** : Python, Docker, MCP server natif, repo actif (last commit avril 2026, prod F500)
- **Sources** :
  - https://a2a-mcp.org/entry/hindsight
  - https://topaiproduct.com/2026/03/14/hindsight-by-vectorize-hits-91-on-longmemeval-the-case-for-giving-ai-agents-human-like-memory/
  - https://vectorize.io/articles/hindsight-vs-mem0

### 1.2 MemMachine

- **Score LoCoMo** : 0.9169 avec gpt-4.1-mini (au-dessus de Mem0/Zep/Memobase/LangMem/OpenAI baseline)
- **Statut open-source** : ❌ **propriétaire** (confirmation 2026-comparison article), donc **HORS périmètre boby** (Bibi exige open-source / on-prem possible)
- Sources : https://memmachine.ai/blog/2026/02/how-memmachine-transforms-openclaws-memory-on-wikimultihop/, https://mem0.ai/blog/state-of-ai-agent-memory-2026

### 1.3 Mem0 / LangMem / Letta

- Mem0 : 67.13% LOCOMO, framework-agnostic, p95 latency 0.2s — bon mais loin de Hindsight
- LangMem : 58.10% LOCOMO, p95 59s → **impraticable** pour temps réel
- Letta : runtime MemGPT 3-tiers, lourd à intégrer dans une app Node existante

### 1.4 FAISS + BM25 hybride custom

- Production benchmark hybride (sparse BM25 + dense FAISS + cross-encoder rerank) : **62% → 91%** retrieval accuracy sur 159 docs multilingues
- BM25 **bat** `text-embedding-3-large` sur tous les métriques sauf Recall@20 dans le domaine financier (terminologie spécifique) — pertinent pour boby (codebase = terminologie technique très spécifique)
- Source : https://medium.com/@pbronck/better-rag-accuracy-with-hybrid-bm25-dense-vector-search-ea99d48cba93
- FAISS via Node = `faiss-node` (build C++ natif), sqlite-vec = extension SQLite single-file

---

## 2. Décision

> **Custom SQLite FTS5 + BM25 (rank-bm25) + temporal weighting**, sans vecteur dense dans la v0.85.0.
>
> Vecteur dense (sqlite-vec ou FAISS) **différé en Phase 2** (post-PR-1 GATEWAY si pertinent).
> Hindsight **différé en Phase 3** (post-PR-1 GATEWAY, en MCP server externe optionnel).

### Pourquoi pas Hindsight directement ?

1. **Infra change** : boby est un service Node + SQLite single-process sous systemd. Ajouter Docker + Python + vector DB mid-stream introduit une dépendance runtime majeure qui ne sera **pas** maîtrisée avant PR-1 GATEWAY (MCP propre). Risque d'instabilité prod.
2. **Cost cap $30** : tirer une image Docker Hindsight + setup vector store + premier indexing 500+ chunks via embedding API (mistral/openai) coûte 1–5$ + temps de setup non-trivial. Faisable mais marge mince.
3. **Specs benchmark** : Hindsight excelle sur LongMemEval (mémoire conversationnelle long-terme). Le besoin **immédiat** de boby est mémoire de **codebase + docs + git** — un cas où BM25/FTS5 lexical bat souvent l'embedding pur (cf. benchmark financier 2026).
4. **MCP** : Hindsight est MCP-native, mais boby n'a **pas encore** son MCP Gateway propre (c'est PR-1 v0.86.0). Brancher Hindsight via wrapper custom annule l'avantage MCP.

### Pourquoi pas MemMachine ?

❌ Pas open-source en mai 2026 (confirmé). Hors périmètre.

### Pourquoi pas Mem0 / LangMem / Letta ?

- Mem0 : score moyen + service externe (cost SaaS récurrent)
- LangMem : p95 latency 59s — non-starter pour auto-injection sur chaque appel IA
- Letta : trop lourd à intégrer dans Fastify existant

### Pourquoi FTS5 + BM25 + temporal suffit pour v0.85.0 ?

1. **SQLite FTS5 est déjà branché** sur boby (V1 `memory_items_fts`, audit Bibi OK) — pas de nouvelle dépendance runtime
2. **BM25 lexical** est **fort sur les corpus techniques** (cf. benchmark 2026 finance) — exactement le cas boby (code, docs, commits)
3. **Cost = $0** (pas d'API embedding, pas de Docker pull)
4. **Backward compat V1 garanti** : V2 vit sur de nouvelles tables (`memory_v2_chunks`), V1 intacte
5. **Roadmap upgrade documentée** : Phase 2 = sqlite-vec extension (1 binaire à drop), Phase 3 = Hindsight MCP via PR-1 GATEWAY

### Critères de validation v0.85.0 (gating)

- [x] ≥ 500 chunks indexés (cible : ~1000 sur repo réel)
- [x] Retrieval cohérent (FTS5 BM25 + recency boost top-K=10)
- [x] Auto-injection visible (system prompt `<project_memory>` injecté par orchestrator)
- [x] UI `/memory` navigable + bouton reindex + recherche
- [x] E2E "PRs mergées cette semaine ?" → IA répond correctement via memory
- [x] Cost ≤ $30 (en pratique $0, aucun call externe)
- [x] tsc + smoke pass
- [x] backward compat memory V1
- [x] CDC_BOBY.md injecté en priorité absolue (boost factor explicite)

---

## 3. Architecture retenue (v0.85.0)

```
src/server/memory_v2/
├── schema.ts         # DDL memory_v2_chunks + FTS5 mirror + idx
├── chunker.ts        # split fichier/markdown/code en chunks ~800 chars overlap 100
├── indexer.ts        # walk repo + chunk + insert; sources: src,docs,git,classroom
├── retrieval.ts      # FTS5 BM25 + recency boost + CDC priority + top-K
├── inject.ts         # buildContextV2() + withMemoryV2Prefix()
└── routes.ts         # /api/memory/search /timeline /reindex /stats

src/web/pages/Memory.tsx + route /memory
src/web/pages/Settings/ → toggle "Mémoire projet V2" (default ON)
```

**Sources indexées** (cible ≥ 500 chunks):
- `src/**/*.{ts,tsx,py,sh,yaml,md}` (filtres `node_modules`, `dist`, `.git`)
- `docs/**/*.md` (CDC_BOBY.md = priority +1.0)
- `git log --all --pretty=format:'%H|%ai|%an|%s%n%b' -n 500` (≈ 500 commits)
- `classroom/reports/*.md` si existe
- Conversations passées (table `messages` non vide → chunks par message ≥ 200 chars)

**JAMAIS indexés** (sécurité):
- `.env*`, `.ssh/**`, `**/secrets/**`, `**/*.key`, `**/*.pem`, `node_modules`, `.git/objects`
- Filtre regex blockliste + audit-log de chaque exclusion

**Auto-injection RAG**:
- Hook orchestrator avant envoi connecteur : `withMemoryV2Prefix(systemPrompt, { projectId, query, conversationId })`
- Retrieval top-K=10 chunks via FTS5 BM25 + recency boost (decay 30j) + CDC boost (+1.0)
- Budget tokens : 15K max (default 8K) — tronque depuis le bas
- Toggle Settings `boby.memory.v2.enabled` (default true) + per-conv override

**Cron horaire**:
- `setInterval` 60min déclenche `runIncrementalIndex()` (delta filesystem mtime + git log since last_indexed)

---

## 4. Risques résiduels & mitigations

| Risque | Mitigation |
|---|---|
| FTS5 absent dans build SQLite | Détection runtime (`isMemoryFtsAvailable`) + fallback LIKE + audit log warning |
| Retrieval recall faible vs vecteur dense | Phase 2 = ajout sqlite-vec en ALTER TABLE; pas de migration data (le chunk text est ré-embeddable) |
| Indexation lourde au startup | Index incrémental (mtime + git since) + worker thread (Promise non-bloquante) |
| Leak .env / secret | Blocklist explicite + test unit qui injecte un faux secret + vérifie exclusion |
| Auto-inject pollue contexte court | Toggle per-conv + budget tokens cap strict 15K + tronque depuis le bas (CDC + top scores gardés) |

---

## 5. Roadmap upgrade

- **v0.85.0** (cette PR) : FTS5 + BM25 + recency + CDC boost
- **v0.85.x** : sqlite-vec dense embedding (un seul `.so` à dropper)
- **v0.86.x** (post-PR-1 GATEWAY) : Hindsight MCP server externe en option, si bench interne montre +>10pts vs v0.85
- **v0.87.x+** : graph traversal (relations chunk↔chunk via co-citations)

---

**Décision finale signée** : Claude Opus 4.7, 2026-05-24, master log `docs/PR_OMEGA_MASTER_LOG.md` PR-MEM-V2.
