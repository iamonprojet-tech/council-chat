# System Prompt Flow — v0.85.1 (PR-A)

Architecture du préambule injecté dans les 11 IAs du council.

## Ordre d'injection (top → bottom dans le system prompt envoyé au connector)

```
┌─────────────────────────────────────────────────────────────────┐
│ 1. BOBY_AGENT_CONTEXT.md (~500 tokens)                          │
│    - Identité council (11 IAs, Bibi propriétaire)               │
│    - 8 règles non négociables (constitution Bibi)               │
│    - 4 principes Karpathy 2026                                  │
│    - Pattern Karpathy Loop                                      │
│    - Hiérarchie d'autorité (Bibi > CDC > AGENTS.md > préambule  │
│      > RAG > priors)                                            │
│    Source : BOBY_AGENT_CONTEXT.md racine repo                   │
│    Loader : src/server/prompts/boby_context.ts (cache mémoire,  │
│             reload via /api/admin/reload-context)               │
│    Toggle : settings("boby_context.enabled") default true       │
│    Verbosity : compact (~200) / standard (~500) / extended      │
│                (~1500) — settings("boby_context.verbosity")     │
├─────────────────────────────────────────────────────────────────┤
│ 2. MEMORY_V1 (project memory pack si projectId fourni)          │
│    Source : src/server/memory/inject.ts withMemoryPrefix()       │
├─────────────────────────────────────────────────────────────────┤
│ 3. MEMORY_V2 (RAG FTS5 BM25 + recency + CDC boost, k=10,        │
│    budget 32K chars)                                            │
│    Source : src/server/memory_v2/inject.ts withMemoryV2Prefix() │
├─────────────────────────────────────────────────────────────────┤
│ 4. USER_SYSTEM (system prompt mode-specific + user vars)         │
│    Construit par orchestrator.ts (Direct/Group/Debate/Discussion│
│    + thinking prefix si shareThinking ON)                       │
└─────────────────────────────────────────────────────────────────┘
                            ↓
                  Envoyé à c.sendMessage(req)
                            ↓
        Connector (11 IAs : Claude/Codex/Gemini/Kimi/
        DeepSeek/Grok/Mistral/Qwen/Llama/GLM/boby-local)
```

## Point d'injection unique (Karpathy Surgical)

Tous les 5 call sites de `runConnector()` dans `orchestrator.ts` (direct, group ×2, debate ×3, judge) passent par cette fonction. L'injection est centralisée :

```typescript
// orchestrator.ts ligne ~82
async function runConnector(c, conversationId, req, round, emit, role, projectId) {
  // PR4 — Memory V1
  if (projectId) req = { ...req, system: withMemoryPrefix(req.system ?? "", projectId, { touch: true }) };
  // PR-MEM-V2 — Memory V2 RAG
  const v2Query = lastUserText(req) ?? "";
  req = { ...req, system: withMemoryV2Prefix(req.system ?? "", v2Query, { k: 10, budgetChars: 32_000 }) };
  // PR-A v0.85.1 — Préambule boby (BOBY_AGENT_CONTEXT.md), prepended en TOP
  req = { ...req, system: withBobyContextPrefix(req.system ?? "") };
  // ...
  const handle = await c.sendMessage(req);
}
```

## API d'admin

| Endpoint | Méthode | Effet |
|---|---|---|
| `/api/settings` | GET | Retourne `bobyContextEnabled`, `bobyContextVerbosity`, `bobyContextMeta` |
| `/api/settings/boby-context` | POST | Body `{ enabled?, verbosity? }` — toggle / verbosité |
| `/api/admin/reload-context` | POST | Re-load BOBY_AGENT_CONTEXT.md depuis disque (cache flush) |

## Fallback hardcodé

Si `BOBY_AGENT_CONTEXT.md` est absent (ex. nouveau déploiement sans le fichier), un fallback minimal embarqué dans `boby_context.ts` est utilisé. Le fallback contient :
- Identité council
- Les règles critiques (safety, env, mode réponse)
- Les 4 principes Karpathy résumés

Pas de hard fail. Le serveur boote et fonctionne en mode dégradé.

## Métriques attendues

- **Token cost incremental** par appel : ~500 tokens standard, ~200 compact, ~1500 extended
- **Cache hit** : la lecture disque ne se fait qu'au premier appel (et au reload explicite)
- **Token budget total** system prompt : ≤16K (compact) à ≤18K (extended) avant chunks RAG mode-specific

## Validation cross-IA

Test e2e prévu (commande shell, requiert OPENROUTER_API_KEY) :

```bash
# 3 IAs différentes — doivent toutes citer les 4 règles Karpathy
for ia in claude-opus-4-7 gemini-2-5-pro deepseek-v4; do
  curl -X POST http://localhost:8787/api/chat \
    -d "{\"connector\":\"$ia\",\"prompt\":\"Quelles sont les 4 règles Karpathy 2026 ?\"}"
done
```

En l'absence de clés API live (worktree omega, mode mock par défaut), la validation se fait via les tests unitaires `boby_context.test.ts` (13 cases) + smoke 267/267 + un test d'intégration qui vérifie que `withBobyContextPrefix` est bien appelé dans `runConnector`.

## Suivi (prochaines PRs)

- **PR-A.1** : UI Settings avec toggle ON/OFF + select verbosity + bouton "Reload context"
- **PR-A.2** : tests live OpenRouter (3 IAs) avec assertion de citation Karpathy
- **PR-A.3** : enrichir le préambule avec exemples de réponses attendues par mode (compact/standard/extended diff plus marqué)
