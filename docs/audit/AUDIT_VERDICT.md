# AUDIT VERDICT - v0.89.1

## Les fondations sont-elles assez solides pour aller a v1.0 ?

Non, pas en l'etat. Elles sont assez solides pour continuer en v0.9x, parce que SQLite/hash-chain/jobs/connectors/RAG ont une structure exploitable et 162 tests jobs passent. Mais v1.0 demande que les surfaces annoncees comme centrales soient fonctionnelles hors mock.

Les deux blocages v1.0 sont concrets: workflows mock-only (`src/server/workflows/executor.ts:79`) et tool gateway V2 non dispatchable pour des tools enregistres (`src/server/mcp/gateway/routes_v2.ts:284`). Tant que ces deux points restent ouverts, boby peut faire demo, pas exploitation fiable.

## Quels modules reecrire vs garder ?

Garder: `jobs/*` state machine/hash-chain, `memory_v2/*` avec ameliorations incrementales, `connectors/openrouter_base.ts`, redaction/logging, auth session locale, `mcp/gateway/safety.ts`.

Consolider: `mcp/gateway/routes_v2.ts`, `workflows/*`, `connectors/registry.ts`, config/env flags, versioning.

Reecrire par extraction, pas big bang: `app.ts` et `db.ts`. Le probleme n'est pas que le code est inutilisable, c'est qu'il concentre trop de responsabilites pour une v1.0 maintenable.

## Une refacto a faire avant tout

Refacto prioritaire: unifier Tool Gateway + Workflows autour d'un vrai dispatcher live teste.

Definition minimale: `/api/tools/invoke` doit executer `tavily.search`, `filesystem.*`, `github.*`, `boby_local.chat`, `slack.*`, `telegram.*`, `media.*` ou refuser proprement avec raison; `workflows/executor.ts` doit appeler ce dispatcher, reprendre apres confirmation humaine, et avoir au moins un test non-mock bout-en-bout.

C'est le chemin critique vers le cockpit IA: sans ce lien, boby planifie, affiche et audite, mais n'agit pas vraiment.
