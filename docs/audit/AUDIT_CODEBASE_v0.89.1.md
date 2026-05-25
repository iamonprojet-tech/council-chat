# AUDIT CODEBASE BOBY v0.89.1 - 2026-05-25

## EXECUTIVE SUMMARY

Score global: 62/100.

Verdict: fondations A CONSOLIDER. Le socle SQLite, hash-chain, auth locale, registry de connecteurs, RAG V2 et tests jobs ont une base exploitable. Mais v0.89.1 n'est pas une fondation v1.0: plusieurs surfaces "livrees" sont encore mock-only ou non dispatchables en production.

Top 5 risques bloquants:

- [BLOQUANT] Workflows PR-OMEGA-4 non fonctionnels hors mock: l'executor retourne explicitement "mock-only" en live, donc le use case "trouve articles puis Slack" ne peut pas marcher en prod. `src/server/workflows/executor.ts:69`, `src/server/workflows/executor.ts:79`.
- [BLOQUANT] `/api/tools/invoke` casse les tools built-in en tronquant `tavily.search` vers `search` alors que le gateway cherche le nom exact. `src/server/mcp/gateway/routes_v2.ts:284`, `src/server/mcp/gateway/gateway.ts:87`, `src/server/mcp/gateway/adapters/tavily.ts:46`.
- [CRITIQUE] Un workflow pause sur confirmation humaine mais ne sait pas reprendre apres approval: chaque nouvel `execute()` recree une confirmation. `src/server/workflows/executor.ts:151`, `src/server/workflows/checkpoints.ts:68`, `src/server/workflows/workflows.test.ts:207`.
- [CRITIQUE] Sans sandbox Docker active, le runner d'agent propage tout `process.env` au CLI. `src/server/jobs/runner.ts:241`.
- [CRITIQUE] Si `BOBY_EVAL_MODE=1` fuit en prod, `/api/mcp/gateway/*` bypass l'auth session. `src/server/app.ts:472`, `src/server/app.ts:476`.

Top 5 quick wins:

- Corriger `/api/tools/invoke`: ne pas strip le prefix ou normaliser les noms d'adapters.
- Brancher workflows sur `callTool()` et `integrations.invokeTool()` avant toute annonce "workflows prod".
- Ajouter la reprise de checkpoint: verifier `confirm_id` existant avant `evaluateCheckpoint()`.
- Remplacer `env: { ...process.env, ...opts.env }` par une whitelist comme `safeEnv()`.
- Aligner version runtime: `package.json`, `/api/version`, tags docs.

Verification effectuee:

- `npm audit --omit=dev --json`: 0 vulnerabilite reportee, 393 dependances totales.
- `npm run check`: non execute jusqu'au bout, `tsc` absent car `node_modules` absent dans le worktree.
- `node --test src/server/jobs/*.test.ts`: 162/162 pass.
- `.env` non lu. `src/server/safety/*` analyse de surface uniquement.

References de pratiques utilisees: TypeScript strict avec validation runtime aux frontieres externes, OWASP LLM Top 10 pour prompt/tool injection, principe least privilege pour secrets/process env, idempotence et recovery explicites pour orchestrateurs stateful, Twelve-Factor pour config/versioning.

## SCORES PAR AXE

| Axe | Note /10 | Severite dominante |
|-----|----------|--------------------|
| 1. Architecture | 6 | MAJEUR |
| 2. TypeScript | 6 | MAJEUR |
| 3. Connectors | 6 | MAJEUR |
| 4. Orchestrator | 7 | MAJEUR |
| 5. Memory V2 RAG | 7 | MINEUR |
| 6. Tool Gateway MCP | 5 | BLOQUANT |
| 7. Workflows | 3 | BLOQUANT |
| 8. Securite | 5 | CRITIQUE |
| 9. Performance | 6 | MAJEUR |
| 10. Tests | 7 | MAJEUR |
| 11. Dependances NPM | 7 | MINEUR |
| 12. Gestion d'erreurs | 6 | MAJEUR |
| 13. Observabilite | 6 | MAJEUR |
| 14. Configuration | 5 | MAJEUR |
| 15. Dette/code mort | 5 | MAJEUR |

## DETAIL DES 15 AXES

### AXE 1 - Architecture

#### Constat

Architecture reelle: `app.ts` centralise HTTP/WebSocket/routes, `orchestrator.ts` centralise les tours IA, `connectors/*` fournit les adaptateurs IA, `mcp/gateway/*` porte le tool gateway, `memory_v2/*` le RAG, `workflows/*` un orchestrateur DAG, `jobs/*` le pipeline Telegram/worktree/agent, `projects/*` l'execution workspace, `media/*` et `integrations/*` des domaines metier.

#### Findings

- [MAJEUR] `src/server/app.ts:1`, `src/server/db.ts:1`, `src/server/smoke.ts:1` - God files. `app.ts` fait 1783 lignes, `db.ts` 2287, `smoke.ts` 1841. Impact: toute evolution route/schema/test a un blast radius eleve et rend les reviews plus fragiles. Recommandation: extraire routes par domaine et schemas/migrations par module. Effort: L.
- [MAJEUR] `src/server/mcp/gateway/types.ts:13`, `src/server/mcp/gateway/gateway.ts:53` - `boby_local` est utilise via cast alors qu'il n'est pas dans `McpServerId`. Impact: le type system ne protege plus l'inventaire des serveurs MCP. Recommandation: ajouter `boby_local` au type et supprimer les casts. Effort: S.
- [MINEUR] `src/server/workflows/discovery.ts:20`, `src/server/workflows/discovery.ts:119` - un flux runtime ecrit dans `docs/workflows/missing_tools.md`. Impact: la prod peut salir le repo et melanger artefacts runtime et documentation source. Recommandation: ecrire sous `data/workflows/` puis generer une doc manuelle si besoin. Effort: S.

### AXE 2 - TypeScript strictness & types

#### Constat

`strict: true` est actif. Le code contourne surtout `node:sqlite` par casts structurels, ce qui est attendu mais non isole.

#### Findings

- [MAJEUR] `src/web/components/theme-v2/BobyClaudeThemeV2.tsx:1` - `@ts-nocheck` sur un composant entier. Impact: les regressions props/JSX/styles de ce mockup passent hors tsc. Recommandation: isoler les donnees mockees et typer au moins l'interface composant. Effort: M.
- [MAJEUR] `src/server/connectors/boby-local.ts:87` - `res.data as any` traverse une frontiere reseau. Impact: changement de shape vLLM non detecte et crash possible au runtime. Recommandation: type guard minimal `choices[0].message.content`. Effort: S.
- [MINEUR] `src/server/db.ts:772`, `src/server/memory_v2/retrieval.ts:114`, `src/server/mcp/gateway/tools_registry.ts:221` - casts `as unknown as` dissemines. Impact: difficile de distinguer les casts acceptables SQLite des trous dangereux. Recommandation: helpers `row<T>()`, `allRows<T>()` + validators aux routes publiques. Effort: M.

### AXE 3 - Connectors

#### Constat

Les connecteurs OpenRouter partagent `openrouter_base.ts`, ce qui est une bonne factorisation. La registry n'est pas encore coherente avec le CDC.

#### Findings

- [MAJEUR] `src/server/connectors/registry.ts:32`, `src/server/connectors/registry.ts:33` - deux `OllamaConnector`, dont un expose comme `deepseek`. Impact: pool council pollue, sante et couts trompeurs. Recommandation: retirer ces entrees ou les marquer explicitement hors council. Effort: S.
- [MAJEUR] `docs/CDC_BOBY.md:279`, `src/server/connectors/registry.ts:11` - le CDC note GLM manquant, et la registry importe DeepSeek/Grok/Mistral/Qwen/Llama mais aucun `glm_api.ts`. Impact: divergence roadmap/code et council 10 IA incomplet. Recommandation: creer `glm_api.ts` via `openrouter_base` ou retirer GLM des promesses. Effort: M.
- [MINEUR] `src/server/connectors/registry.ts:39`, `src/server/app.ts:833` - `MockConnector` remonte dans `/api/connectors`. Impact: UI council peut selectionner une voix de test comme agent reel. Recommandation: ajouter `hideFromCouncil`/`utility` a `ConnectorInfo` et filtrer dans UI. Effort: S.

### AXE 4 - Orchestrator & flux

#### Constat

Le point d'injection unique `runConnector()` applique bien Memory V1, Memory V2 puis Boby context. Les modes direct/group/discussion propagent le signal d'annulation, pas le mode debat.

#### Findings

- [MAJEUR] `src/server/orchestrator.ts:380`, `src/server/orchestrator.ts:394`, `src/server/orchestrator.ts:409` - `runDebate()` ne recoit pas `AbortSignal` et ses appels `runConnector()` n'envoient pas `signal`. Impact: stop utilisateur inoperant en debat; appels API peuvent continuer. Recommandation: ajouter `signal` a `runDebate` et le passer aux rounds 1/2/juge. Effort: S.
- [MINEUR] `src/server/orchestrator.ts:339` - mode direct lance tous les participants via `Promise.all`. Impact: correct pour latence, mais pas de backpressure par cout ni limite par provider. Recommandation: limiter concurrence par provider ou budget quand pool >5. Effort: M.

### AXE 5 - Memory V2 RAG

#### Constat

RAG V2 est structure: FTS5, triggers, blocklist secrets, CDC boost, injection budgetee. C'est un des modules les plus coherents.

#### Findings

- [MINEUR] `src/server/memory_v2/chunker.ts:11`, `src/server/memory_v2/chunker.ts:12` - chunking en caracteres fixes 800/100. Impact: pas de respect tokenizer ni symboles code; precision retrieval limitee sur gros fichiers. Recommandation: garder deterministic mais ajouter split AST/markdown plus source-aware pour TS/MD. Effort: M.
- [MINEUR] `src/server/index.ts:83`, `src/server/memory_v2/indexer.ts:391` - full index au boot et reindex horaire par defaut. Impact: acceptable a 2703 chunks, mais risque event-loop/IO si repo grossit. Recommandation: passer en incremental mtime et exposer duree p95. Effort: M.
- [MINEUR] `src/server/memory_v2/inject.ts:47` - `searchV2(opts.query, { k: k * 2 })` sans filtre projet/source. Impact: le contexte peut melanger code, docs, git et conversations. Recommandation: options source/profile selon mode. Effort: S.

### AXE 6 - Tool Gateway MCP

#### Constat

Le gateway a une safety layer obligatoire, audit chain et scopes par conversation. Le probleme majeur est le dispatch V2.

#### Findings

- [BLOQUANT] `src/server/mcp/gateway/routes_v2.ts:284`, `src/server/mcp/gateway/gateway.ts:87`, `src/server/mcp/gateway/adapters/tavily.ts:46` - `/api/tools/invoke` transforme `tavily.search` en `search`, puis le gateway cherche `search`, alors que l'adapter declare `tavily.search`. Impact: les tools built-in enregistres par bootstrap ne s'invoquent pas via l'API unifiee. Recommandation: passer `b.tool_id` tel quel ou normaliser tous les adapters vers noms courts. Effort: S.
- [CRITIQUE] `src/server/integrations/bootstrap.ts:19`, `src/server/mcp/gateway/routes_v2.ts:278` - integrations enregistrees dans `tools_registry` avec `server_id=slack|telegram|pennylane`, puis rejetees car non `McpServerId`. Impact: discovery montre des tools que `/api/tools/invoke` ne peut pas executer. Recommandation: ajouter un dispatcher integration ou ne pas les exposer dans le registry unifie avant support. Effort: M.
- [MAJEUR] `src/server/mcp/gateway/types.ts:3` - le module annonce ne pas encore implementer le protocole MCP officiel. Impact: "MCP Gateway" est une API interne heterogene, pas un serveur/client MCP standard complet. Recommandation: documenter explicitement "MCP-like gateway" ou brancher SDK/protocole officiel par adapter. Effort: L.

### AXE 7 - Workflows

#### Constat

Le planner et le store existent. L'execution n'est pas prete prod.

#### Findings

- [BLOQUANT] `src/server/workflows/executor.ts:69`, `src/server/workflows/executor.ts:79`, `src/server/workflows/workflows.test.ts:9` - executor live retourne toujours "mock-only"; les tests forcent `BOBY_WORKFLOWS_MOCK=1`. Impact: PR-OMEGA-4 ne livre pas des workflows fonctionnels hors demo. Recommandation: brancher `callTool()` + integrations/media, et ajouter tests non-mock avec adapters fake. Effort: L.
- [CRITIQUE] `src/server/workflows/executor.ts:151`, `src/server/workflows/checkpoints.ts:68`, `src/server/workflows/routes.ts:37` - pas de resume checkpoint apres approval. Impact: workflow bloque en `paused`, UX approval inutilisable. Recommandation: si `wf.status==="paused"` et `wf.confirm_id`, verifier `isApproved()` avant de recreer une confirmation. Effort: M.
- [MAJEUR] `src/server/workflows/store.ts:221`, `src/server/workflows/store.ts:249` - updates dynamiques sans verifier `changes`. Impact: update silencieux si workflow/step absent, recovery moins fiable. Recommandation: retourner boolean/changements et auditer les no-op. Effort: S.

### AXE 8 - Securite

#### Constat

Bon socle: auth cookie HttpOnly/SameSite, rate-limit, audit redacted, prepared statements, safety gateway default deny. Les failles restantes sont surtout configuration/privileges.

#### Findings

- [CRITIQUE] `src/server/jobs/runner.ts:241` - host runner transmet tout `process.env`. Impact: un agent CLI compromis voit Doppler/API keys/infra vars si sandbox inactive. Recommandation: utiliser `safeEnv()` par profil agent et ne merger que `opts.env` explicites. Effort: S.
- [CRITIQUE] `src/server/app.ts:472`, `src/server/app.ts:476` - `BOBY_EVAL_MODE=1` bypass auth pour `/api/mcp/gateway/*`. Impact: un flag eval oublie en prod ouvre connect/state/call gateway sans session. Recommandation: limiter le bypass a `/api/eval/*` et exiger auth pour MCP, meme en eval. Effort: S.
- [MAJEUR] `src/server/mcp/gateway/credentials.ts:33`, `src/server/mcp/gateway/credentials.ts:39`, `src/server/mcp/gateway/credentials.ts:42` - fallback master key stocke dans la meme table SQLite que les credentials chiffres. Impact: vol de DB = vol de key + ciphertext. Recommandation: rendre `BOBY_GATEWAY_KEY` obligatoire en prod via Doppler/Keychain; fallback DB seulement dev. Effort: M.

### AXE 9 - Performance & scalabilite

#### Constat

L'usage mono-user rend SQLite sync acceptable a court terme. Les risques viennent des reindex full, des gros prompts RAG et des routes synchrones longues.

#### Findings

- [MAJEUR] `src/server/memory_v2/indexer.ts:349`, `src/server/memory_v2/indexer.ts:373`, `src/server/memory_v2/indexer.ts:395` - full reindex code/docs/git/conversations a chaque run et horaire. Impact: IO/CPU inutile, latence si repo grossit. Recommandation: incremental index par `source_rev` + queue background. Effort: M.
- [MAJEUR] `src/server/routes/memory_v2.ts:166`, `src/server/memory_v2/indexer.ts:353` - reindex fire-and-forget protege par flag process local seulement. Impact: multi-process ou restart peut lancer plusieurs indexations. Recommandation: lock SQLite avec TTL. Effort: M.
- [MINEUR] `src/server/orchestrator.ts:82` - budget RAG 32K chars injecte par connecteur. Impact: pool multi-IA multiplie cout et latence. Recommandation: cache context pack par tour/conversation. Effort: M.

### AXE 10 - Tests & qualite

#### Constat

55 fichiers `.test.ts` detectes. `node --test src/server/jobs/*.test.ts` passe 162 tests. Les tests critiques workflows couvrent surtout le mock path.

#### Findings

- [MAJEUR] `package.json:20` - `test:jobs` ne couvre que `src/server/jobs/*.test.ts`; beaucoup de tests gateway/memory/workflows/media ne sont pas dans un script npm global. Impact: CI locale peut passer en ignorant les modules recents. Recommandation: ajouter `test:all` et l'utiliser dans smoke/CI. Effort: S.
- [MAJEUR] `src/server/workflows/workflows.test.ts:9`, `src/server/workflows/executor.ts:79` - tests workflows en mock-only. Impact: la regression "live impossible" n'est pas detectee. Recommandation: test non-mock avec fake `callTool()` injectable. Effort: M.
- [MINEUR] `package.json:16` - `npm run check` depend de `node_modules`; dans ce worktree `tsc` absent. Impact: audit ne peut pas confirmer tsc strict clean sans install. Recommandation: documenter bootstrap `npm ci` obligatoire ou vendor cache CI. Effort: S.

### AXE 11 - Dependances NPM

#### Constat

`npm audit --omit=dev --json` retourne 0 vulnerabilite. `package-lock.json` present. Pas de depcheck execute.

#### Findings

- [MINEUR] `package.json:37`, `package.json:56`, `package.json:57` - versions majeures framework outillees (`playwright`, `typescript`, `vite`) non verifiees freshness dans cet audit. Impact: pas de conclusion "a jour" fiable. Recommandation: audit dedie `npm outdated` + changelog avant v1.0. Effort: S.
- [MINEUR] `package.json:4`, `src/server/app.ts:740` - version npm `0.1.0` et API `0.2.1-audit-fixes` divergent du tag documentaire v0.89.1. Impact: debugging/monitoring confus. Recommandation: source unique version depuis git tag ou `package.json`. Effort: S.

### AXE 12 - Gestion d'erreurs

#### Constat

Les erreurs sont souvent converties en objets `{ ok:false }`, ce qui est sain pour l'UI. Quelques chemins avalent trop.

#### Findings

- [MAJEUR] `src/server/logger.ts:25`, `src/server/db.ts:1100` - logs et miroir audit avalent les erreurs d'ecriture. Impact: perte d'observabilite silencieuse si disque plein/permissions cassees. Recommandation: compteur in-memory + health degraded. Effort: S.
- [MAJEUR] `src/server/workflows/store.ts:221`, `src/server/workflows/store.ts:249` - update sans verifier effet. Impact: workflow peut paraitre avance alors que la DB n'a rien modifie. Recommandation: retourner `changes` et traiter 0 comme erreur. Effort: S.
- [MINEUR] `src/server/connectors/openrouter_base.ts:214` - chunk JSON SSE invalide ignore silencieusement. Impact: debugging provider difficile. Recommandation: compteur debug rate-limited. Effort: S.

### AXE 13 - Observabilite

#### Constat

Logs JSONL redacted, audit append-only et quelques health endpoints existent. Il manque des metriques operationnelles.

#### Findings

- [MAJEUR] `src/server/app.ts:758`, `src/server/app.ts:786` - health readiness/agents existent, mais pas de latence p50/p95/p99, taux erreur, cout par agent expose en endpoint metrics. Impact: incidents comme tunnel/agent down difficiles a detecter automatiquement. Recommandation: `/api/metrics` authed + export JSON prometheus-compatible. Effort: M.
- [MINEUR] `src/server/memory_v2/indexer.ts:378` - audit index run stocke les stats, mais pas de serie temporelle facile. Impact: regression indexation pas visible sans lire audit. Recommandation: table `system_metrics`. Effort: M.

### AXE 14 - Configuration & feature flags

#### Constat

Flags nombreux et puissants, repartis entre env et `settings`. La decouvrabilite est faible.

#### Findings

- [MAJEUR] `src/server/app.ts:475`, `src/server/index.ts:153`, `src/server/memory_v2/settings.ts:26` - flags critiques disperses (`BOBY_EVAL_MODE`, `BOBY_ENABLE_SANDBOX`, `BOBY_MEMORY_V2_ENABLED`). Impact: risque de prod avec flag dangereux ou mauvais default. Recommandation: module central `config.ts` avec validation au boot et dump redacted. Effort: M.
- [MAJEUR] `src/server/app.ts:740`, `package.json:4` - version runtime incoherente. Impact: rollout et audit incapables de savoir quel code tourne. Recommandation: version unique derivee du tag git ou env `BOBY_VERSION`. Effort: S.
- [MINEUR] `src/server/connectors/perf_mode.ts:14` - perf mode default ON via DB/env implicite. Impact: changement de routing/cout sans visibilite claire hors settings UI. Recommandation: exposer dans `/api/health/readiness` et logs boot. Effort: S.

### AXE 15 - Dette technique & code mort

#### Constat

Pas de `.bak` tracke sous `src/`. Dette surtout TODO et modules legacy.

#### Findings

- [MAJEUR] `src/server/sandbox/runner.ts:306`, `src/server/sandbox/runner.ts:308` - runner sandbox legacy utilise `env: process.env`; il semble distinct du runner Docker jobs. Impact: code mort dangereux si reutilise. Recommandation: supprimer ou migrer sur `safeEnv()`. Effort: S.
- [MAJEUR] `src/server/mcp/gateway/adapter_registry.ts:12` - TODO dit que l'adapter registry n'est pas branche. Impact: deux patterns de registry gateway coexistent. Recommandation: supprimer ou brancher. Effort: S.
- [MINEUR] `src/web/components/cockpit/ConversationsList.tsx:4`, `src/web/components/theme-v2/BobyClaudeThemeV2.tsx:6` - composants UI encore mockes/TODO. Impact: cockpit peut donner une impression plus avancee que le runtime. Recommandation: tagger demo-only ou finir wiring. Effort: M.

## DETTE TECHNIQUE CUMULEE

TODO/FIXME/HACK detectes:

- `src/server/index.ts:141` - TODO(2026-05-22): ajouter `sandboxEnabled` au pipeline. Statut: partiellement traite plus bas dans `index.ts`.
- `src/server/jobs/runner.ts:9` - TODO S2: sandbox Docker rootless/systemd-run/cgroup/bwrap. Statut: partiellement traite via `jobs/docker-sandbox.ts`.
- `src/server/integrations/catalog.ts:125` - clients TODO pour integrations wired.
- `src/server/mcp/gateway/adapter_registry.ts:12` - registry non branche.
- `src/server/media/service.ts:231` - providers GPT Image/Firefly TODO.
- `src/web/components/theme-v2/BobyClaudeThemeV2.tsx:6` - refacto progressive par section.
- `src/web/components/cockpit/ConversationsList.tsx:4` - listes mockees TODO wiring runtime.
- `src/web/components/WorkOrderPanel.tsx:423` - placeholder TODO dans template affiche.
- `docs/CDC_BOBY.md:49` - TODO roadmap projet.
- `docs/CDC_BOBY.md:278` - cleanup connectors documente.
- `docs/SESSION_HANDOFF_20260524.md:50`, `docs/SESSION_HANDOFF_20260524.md:53`, `docs/SESSION_HANDOFF_20260524.md:56`, `docs/SESSION_HANDOFF_20260524.md:118` - TODO PR76/PR77/Gemini.
- `docs/MOBILE_PUSH_SETUP.md:41`, `docs/MOBILE_PUSH_SETUP.md:174` - endpoints/activation push restants.

## DEPENDENCY GRAPH

```text
src/server/index.ts
  -> app.ts
     -> db.ts
     -> connectors/registry.ts -> connectors/* -> connectors/openrouter_base.ts
     -> orchestrator.ts
        -> memory/inject.ts
        -> memory_v2/inject.ts -> retrieval.ts -> schema.ts -> db.ts
        -> prompts/boby_context.ts
        -> safety/index.ts (surface only)
     -> mcp/routes.ts
     -> mcp/gateway/routes.ts -> gateway.ts -> adapters/*
     -> mcp/gateway/routes_v2.ts -> tools_registry.ts/policy.ts/human_confirm.ts/gateway.ts
     -> workflows/routes.ts -> planner.ts/store.ts/executor.ts/discovery.ts/audit_log.ts
     -> media/routes.ts -> media/service.ts -> fal_client.ts/storage.ts/budget.ts
     -> integrations/routes.ts -> integrations/service.ts -> clients/*
     -> projects/* -> workspace-sandbox.ts/guards.ts/apply.ts/review.ts
     -> push/routes.ts -> push/notify.ts/vapid.ts
  -> jobs/pipeline.ts -> jobs/queue.ts/store.ts/worktree.ts/runner.ts/docker-sandbox.ts
  -> telegram/index.ts -> telegram/*

src/web/App.tsx
  -> web/lib/api.ts/ws.ts/types.ts
  -> components/* and pages/*
```
