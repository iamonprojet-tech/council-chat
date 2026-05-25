PR-CLEANUP — Cleanup connectors + fix bugs PR-OMEGA-4 (v0.89.2)

CONTEXTE
- Audit registry.ts révèle:
  * 2× OllamaConnector enregistrés (un général + un déguisé "DeepSeek (local)")
  * GLM-5.1 promis dans PR-WIRE-5IA-FIX-V2 mais glm_api.ts JAMAIS créé
  * mock.ts dans pool council UI alors qu'utilisé pour tests internes
- Bug PR-OMEGA-4: discovery.ts utilise mkdir sans recursive: true (cf incident 25 mai matin)
- Branche: feat/pr-cleanup (from main @ v0.89.1)

ACTIONS

1. SUPPRIMER LES 2 OLLAMA du registry.ts
- Retirer ligne `new OllamaConnector()` (Ollama général)
- Retirer bloc `new OllamaConnector({ id: "deepseek", ... })` (déguisé deepseek local)
- Garder le fichier `src/server/connectors/ollama.ts` au cas où mais NON enregistré
- Tests: vérifier que /api/council/pool ne renvoie plus ollama ni deepseek (local)

2. FILTRER MOCK du pool council UI
- Ajouter flag `hideFromCouncil: true` dans MockConnector
- Update `registry.ts` listConnectors filter pour exclure si hideFromCouncil
- GARDER MockConnector accessible aux tests (smoke, eval, workflows mock mode)
- Connectors qui en dépendent (telegram/client.ts, eval/harness.ts, workflows/executor.ts) inchangés

3. CRÉER GLM CONNECTOR (promis dans v0.84.1 mais jamais livré)
- Créer src/server/connectors/glm_api.ts (copier pattern deepseek_api refactoré)
- Model: z-ai/glm-5.1 via OpenRouter ($0.98/$3.08, 202K ctx)
- Reasoning configurable via openrouter reasoning.effort
- Register dans registry.ts: new GlmApiConnector()
- Tier 1 frontier
- Tests: pool /api/council/pool retourne glm dans la liste

4. FIX BUG MKDIR RECURSIVE
- src/server/workflows/discovery.ts: changer mkdir() → mkdir(path, {recursive: true})
- src/server/workflows/audit_log.ts: idem si pareil (à vérifier)
- Test: démarrer boby avec docs/workflows/ supprimé → doit se recréer auto

5. AJOUTER /health (racine, pour monitoring externe simple)
- app.get('/health', async () => ({ ok: true, version: VERSION, uptime: process.uptime() }))
- Différent de /api/health/* qui sont internes
- Pour load balancers ou external monitors

POOL COUNCIL FINAL ATTENDU (après cleanup)
- 10 IAs frontière: Claude/Codex/Gemini/Kimi + DeepSeek/Grok/Mistral/Qwen/Llama/GLM
- 1 IA locale optionnelle: boby-local (visible si tunnel UP)
- 1 utility: perplexity-chat (search/citations)
- = 12 connectors visibles UI
- Mock invisible UI mais utilisé en backend tests

DECISION RULE merge+tag v0.89.2:
- /api/council/pool ne contient plus: ollama, deepseek (local), mock
- /api/council/pool contient: glm (nouveau)
- Migration test: kill docs/workflows/ → restart boby → recréé sans erreur
- tsc strict + smoke 267+
- cost cap $3 (création glm_api connector test live)
