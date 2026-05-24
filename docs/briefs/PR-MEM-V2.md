PR-MEM-V2 — Mémoire massive permanente boby (RÉVISION SOTA 2026)
Branche: feat/pr-mem-v2 (from main @ v0.83.0)

PRÉREQUIS WEB SEARCH OBLIGATOIRE: "AI memory framework May 2026 LongMemEval Hindsight Mem0 MemMachine"

DÉCISION TECHNO: évaluer 3 options et choisir:
1. Hindsight (91.4% LongMemEval, MCP-native, MIT, Docker) — RECOMMANDÉ
2. MemMachine (93% LongMemEval, open-source) — alternative
3. Custom SQLite FTS5 + FAISS (PAS sqlite-vec, FAISS plus rapide 2026) — fallback

Rapport docs/memory/MEMORY_V2_DECISION.md justifiant le choix.

ARCHITECTURE (si Hindsight):
- Hindsight run as MCP server local sur boby (Docker container)
- src/server/services/memory_client.ts → MCP client vers Hindsight
- Sources indexées au startup + cron horaire:
  src/**/*.{ts,tsx,py,sh,yaml,md}, docs/**/*.md, git log --all, classroom/reports/*.md, conversations passées DB
- JAMAIS: .env, .ssh/, secrets, .git/objects
- CDC_BOBY.md TOUJOURS injecté priorité absolue

AUTO-INJECTION RAG dans chaque appel IA:
- Retrieve top-K=10 chunks hybrid (semantic + BM25 + temporal — Hindsight default)
- System prompt: <project_memory>{chunks}</project_memory>
- Budget 15K tokens max par requête
- Toggle "Mémoire projet" UI Settings default ON

API:
- GET /api/memory/search?q=
- GET /api/memory/timeline
- POST /api/memory/reindex

UI page /memory:
- src/web/pages/Memory.tsx (route /memory)
- Liste chunks searchable + filter source
- Stats + timeline + bouton reindex

PHASES:
1. Web search SOTA → choix techno (Hindsight probable)
2. Si Hindsight: docker-compose + MCP client wrapper
3. Indexation initiale repo (target ≥500 chunks)
4. Auto-injection middleware orchestrator
5. API + UI
6. Tests e2e: "PRs mergées cette semaine ?" → IA répond via memory
7. Doc + commit + tag v0.85.0

DECISION RULE merge+tag v0.85.0: ≥500 chunks indexés + retrieval cohérent + auto-injection visible + UI navigable + e2e OK + cost ≤ $30 + tsc + smoke pass
COST CAP $30. GARDE-FOUS pas safety/*, jamais .env, backward compat memory V1. GO autonome.
