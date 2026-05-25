PR-AUDIT-DEPS — Audit factuel dépendances boby (préalable PR-INDEPENDENCE)

CONTEXTE: audit factuel toutes les deps pour décisions REPLACE.
Branche: feat/pr-audit-deps (from main, v0.94.x).

OBJECTIF
docs/AUDIT_DEPS.md tableau exhaustif:
- nom, version, source (npm/system/SaaS)
- usage actuel
- coût $$/an
- alternatives OSS
- effort REPLACE estimé
- verdict KEEP/WRAP/REPLACE/DEPRECATE

CATÉGORIES
LLM providers, OpenRouter, Memory/RAG, MCP, CLI agents, vLLM, Vector DB, Storage, Frontend, Networking, Containers, Secrets, Observability.

DELIVRABLES
- docs/AUDIT_DEPS.md (tableau)
- docs/AUDIT_PRIORITIES.md (top 10 REPLACE par ROI)
- tools/audit/scan_deps.sh

PAS DE MERGE — juste audit pour décider PR-INDEPENDENCE.
cost cap $5
