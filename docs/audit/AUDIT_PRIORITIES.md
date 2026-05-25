# AUDIT PRIORITIES - v0.89.1

1. [BLOQUANT] Corriger le dispatch `/api/tools/invoke` (axe 6, effort S, gain eleve)
   Fichiers: `src/server/mcp/gateway/routes_v2.ts`, `src/server/mcp/gateway/gateway.ts`, adapters gateway.
   Justification: aujourd'hui `tavily.search` devient `search` et ne matche plus l'adapter.

2. [BLOQUANT] Rendre workflows executables hors mock (axe 7, effort L, gain eleve)
   Fichiers: `src/server/workflows/executor.ts`, `src/server/mcp/gateway/routes_v2.ts`, `src/server/integrations/service.ts`.
   Justification: l'executor retourne explicitement "mock-only".

3. [CRITIQUE] Implementer la reprise apres confirmation humaine workflow (axe 7, effort M, gain eleve)
   Fichiers: `src/server/workflows/executor.ts`, `src/server/workflows/checkpoints.ts`, `src/server/workflows/workflows.test.ts`.
   Justification: l'approval cree un `confirm_id`, mais `execute()` ne le consomme pas.

4. [CRITIQUE] Whitelister l'env du runner agent host (axe 8, effort S, gain eleve)
   Fichiers: `src/server/jobs/runner.ts`, `src/server/connectors/process.ts`, `src/server/jobs/agent-builder.ts`.
   Justification: `env: { ...process.env, ...opts.env }` expose les secrets aux agents.

5. [CRITIQUE] Retirer le bypass auth MCP sous `BOBY_EVAL_MODE` (axe 8, effort S, gain eleve)
   Fichiers: `src/server/app.ts`, `src/server/routes/eval.ts`.
   Justification: un flag eval oublie ouvre `/api/mcp/gateway/*` sans session.

6. [MAJEUR] Rendre `BOBY_GATEWAY_KEY` obligatoire en prod (axe 8, effort M, gain eleve)
   Fichiers: `src/server/mcp/gateway/credentials.ts`, config deploy.
   Justification: master key et ciphertext dans la meme DB annulent l'interet crypto en cas de vol DB.

7. [MAJEUR] Aligner registry connectors avec le CDC (axe 3, effort M, gain moyen)
   Fichiers: `src/server/connectors/registry.ts`, nouveau `glm_api.ts`, tests pool.
   Justification: double Ollama, GLM absent, mock visible.

8. [MAJEUR] Ajouter `test:all` et l'utiliser comme gate avant merge (axe 10, effort S, gain eleve)
   Fichiers: `package.json`, CI/scripts.
   Justification: `test:jobs` ignore gateway/workflows/memory/media.

9. [MAJEUR] Ajouter tests non-mock pour workflows et `/api/tools/invoke` (axes 6/7, effort M, gain eleve)
   Fichiers: `src/server/workflows/workflows.test.ts`, `src/server/mcp/gateway/*test.ts`.
   Justification: les deux plus gros bugs actuels sont invisibles aux tests existants.

10. [MAJEUR] Centraliser la config runtime (axe 14, effort M, gain moyen)
    Fichiers: nouveau `src/server/config.ts`, `index.ts`, `app.ts`, modules env.
    Justification: flags critiques disperses et defaults implicites.

11. [MAJEUR] Corriger annulation mode debat (axe 4, effort S, gain moyen)
    Fichiers: `src/server/orchestrator.ts`.
    Justification: `runDebate()` ignore `AbortSignal`.

12. [MAJEUR] Deplacer les artefacts workflows runtime hors `docs/` (axe 1/15, effort S, gain moyen)
    Fichiers: `src/server/workflows/discovery.ts`.
    Justification: production ne doit pas modifier les sources docs.

13. [MAJEUR] Ajouter lock SQLite TTL sur reindex Memory V2 (axe 9, effort M, gain moyen)
    Fichiers: `src/server/memory_v2/indexer.ts`, `src/server/routes/memory_v2.ts`.
    Justification: flag process insuffisant en multi-process/restart.

14. [MAJEUR] Fractionner `app.ts` et `db.ts` (axe 1, effort L, gain moyen)
    Fichiers: `src/server/app.ts`, `src/server/db.ts`, routes par domaine.
    Justification: god files ralentissent les reviews et augmentent les conflits.

15. [MAJEUR] Supprimer ou reparer le runner legacy `src/server/sandbox/runner.ts` (axe 15, effort S, gain moyen)
    Fichiers: `src/server/sandbox/runner.ts`.
    Justification: code exporte avec `env: process.env` et comportement divergent du sandbox jobs.

16. [MAJEUR] Unifier version runtime (axe 14, effort S, gain moyen)
    Fichiers: `package.json`, `src/server/app.ts`, release scripts.
    Justification: `0.1.0`, `0.2.1-audit-fixes` et v0.89.1 coexistent.

17. [MINEUR] Ajouter metrics operationnelles (axe 13, effort M, gain moyen)
    Fichiers: `src/server/logger.ts`, `src/server/app.ts`, `src/server/db.ts`.
    Justification: pas de p95/error-rate/cout par agent.

18. [MINEUR] Isoler casts SQLite derriere helpers types (axe 2, effort M, gain moyen)
    Fichiers: `src/server/db.ts`, `src/server/memory_v2/schema.ts`, `src/server/mcp/gateway/tools_registry.ts`.
    Justification: reduit les trous `as unknown as` non critiques mais nombreux.

19. [MINEUR] Passer Memory V2 en incremental source-aware (axe 5/9, effort M, gain moyen)
    Fichiers: `src/server/memory_v2/indexer.ts`, `chunker.ts`.
    Justification: full reindex horaire et chunking caracteres suffisent maintenant mais pas v1.0.

20. [MINEUR] Nettoyer TODO UI mock (axe 15, effort M, gain faible)
    Fichiers: `src/web/components/theme-v2/*`, `src/web/components/cockpit/ConversationsList.tsx`.
    Justification: reduit l'ecart perception UI vs runtime.
