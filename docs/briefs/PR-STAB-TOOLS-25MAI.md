# Brief 1 — PR-STAB-TOOLS (v0.89.4 + v0.90.0)

**Livré 2026-05-25 ~12h50 UTC par Claude Code (Opus 4.7, 1M ctx)**
**Branche `feat/pr-stab-tools-25mai` (à merger sur main après validation UI Bibi)**
**Tags : v0.89.4 (sécu) + v0.90.0 (tools dispatch + Perplexity)**
**Wall-time : ~2h (budget 5h, cap respecté largement)**

## Tags livrés

| Tag | Date | Scope | Commit |
|-----|------|-------|--------|
| v0.89.4 | 2026-05-25 | Sécurité Codex P1/P2 (safeAgentEnv + EVAL_MODE bypass + GATEWAY_KEY prod) | 39b9ad0 |
| v0.90.0 | 2026-05-25 | Tools dispatch live + Perplexity adapter (Codex BLOQUANT #1) | 6ebe49e |

## Phase A — Stabilisation

| Sous-tâche | État | Preuve |
|---|---|---|
| A1 boby-local 32K context | DOC ONLY (bloqué accès SSH pod) | `docs/runbooks/boby-local-context-upgrade.md` — Bibi exécute manuellement |
| A2 Claude CLI timeout | FIX (30→60s) | `connectors/claude-cli.ts:55`. CLI standalone répond 1.7s, auth OK |
| A3 Gemini CLI timeout | FIX (30→60s) | `connectors/gemini-cli.ts`. Standalone OK avec `--skip-trust --output-format json` |
| A4 Kimi CLI timeout | FIX (30→60s) | `connectors/kimi-cli.ts`. Standalone OK avec stream-json |
| A4b Codex CLI timeout | FIX (30→60s, bonus) | `connectors/codex-cli.ts` |
| A5 Mistral mock leak | FIX + 4 tests | `connectors/prompt.ts` filtre `(Mock)` dans history. Tous LLMs concernés (pas que Mistral) |
| A6 Llama agency hallucination | FIX | `constitution.md` section "Agency réelle vs apparente". Restart boby OK |

## Phase B — Sécurité (Codex P1/P2)

| Sous-tâche | État | Preuve |
|---|---|---|
| B1 safeAgentEnv whitelist | LIVRÉ + 8 tests | `src/server/jobs/safe-env.ts`. Tests vérifient BOBY_GATEWAY_KEY/DOPPLER/OPENROUTER ne passent JAMAIS |
| B2 EVAL_MODE bypass scope | LIVRÉ | `app.ts` : bypass limité à `/api/eval/*`, plus jamais `/api/mcp/gateway/*`. Warn au boot si prod |
| B3 GATEWAY_KEY obligatoire prod | LIVRÉ + 3 tests | `credentials.ts` : NODE_ENV=production + clé absente → FATAL + exit(1). Doc runbook créée |

## Phase C — Tools Dispatch Live (Codex BLOQUANT #1)

| Sous-tâche | État | Preuve |
|---|---|---|
| C1 Fix `/api/tools/invoke` | LIVRÉ + 5 tests | `routes_v2.ts:284` strip-namespace retiré. Test e2e fetch-stub: tavily.search reçoit `tavily.search` intact |
| C2 Integrations live dispatch | LIVRÉ | `LIVE_INTEGRATIONS = ["slack","telegram","pennylane"]` routés via `integrations/service.ts.invokeTool` |
| C3 Perplexity adapter | LIVRÉ | `adapters/perplexity.ts` créé. Modes quick (sonar) + deep (sonar-deep-research). Citations. Recency filter |
| C4 Tests non-mock dispatch | LIVRÉ (5 tests) | `dispatch.test.ts` 5/5 ✓ : tavily full name, perplexity quick+deep, missing API key, 404 tool inconnu |

## Tests e2e finaux

| Vérif | Résultat |
|---|---|
| tsc strict | 0 erreur |
| Tests neufs (prompt + safe-env + credentials.prod + dispatch) | 20/20 ✓ |
| Smoke `test:jobs` | 170/170 ✓ |
| `/health` post-restart | `{"ok":true,"version":"0.90.0","uptime_s":N}` |
| Boby down time cumulé | ~15s (3 restart × ~5s) |
| API externes live appelées | 0 (tous tests utilisent fetch stub) |

## Décisions Bibi requises

1. **PERPLEXITY_API_KEY** : obtenir clé `perplexity.ai/settings/api` → ajouter à Doppler. Sans clé : tool registry présent mais erreur explicite à l'appel.
2. **boby-local 32K** : exécuter `docs/runbooks/boby-local-context-upgrade.md` côté pod RunPod (workaround actuel max_tokens=1024 cape les longues réponses Qwen3.6).
3. **NODE_ENV=production + BOBY_GATEWAY_KEY Doppler** : pour l'instant NODE_ENV pas set dans systemd → fallback DB autorisé (warn). Décision : set + clé Doppler, ou statu quo dev fallback.
4. **Merge `feat/pr-stab-tools-25mai` → main** : après validation UI Bibi (test Mistral pas de leak, test Llama pas d'agency, tools.invoke via UI Settings si dispo).

## Bugs résiduels / dette livrée honnêtement

- Tests **live** Tavily/Perplexity/Telegram non exécutés (économie API + clé Perplexity manquante). Validation Bibi requise en UI.
- Le perplexity CONNECTOR (pool council Tier 1 chat) et le perplexity ADAPTER (gateway tool recherche) coexistent — même clé `PERPLEXITY_API_KEY` mais usages distincts.
- C2 dispatcher integrations : pas de tests dédiés écrits, juste la branche logique. Re-test si bug remonte.
- A1 (boby-local 32K) bloqué accès pod : seule la doc est livrée, pas le fix réel.
- A2-A4 CLIs : bump appliqué, mais l'observation "30s timeout" Bibi peut venir d'autre source (auth intermittente). Re-tester en UI.
- BOBY_VERSION reste hardcodé dans `app.ts` (`0.90.0`). Idéalement lire `git describe --tags`. Reporté.

## Next steps (Brief 2 suggéré)

- **Workflows executor non-mock** (Codex BLOQUANT #2) — `workflows/executor.ts` retourne `mock-only` aujourd'hui
- **Reprise après confirmation humaine** workflow (checkpoints `confirm_id`)
- **Boss mode v0.92.0** (autonomie agent host avec autorisation déléguée)
- **Constitution finale + sharing inter-IA**

## Fichiers livrés

```
# Modifiés
constitution.md                                          (+30 lignes section agency)
docs/CDC_BOBY.md                                         (+ section session)
.gitignore                                               (+ *.bak.*)
src/server/app.ts                                        (BOBY_VERSION 0.89.2→0.90.0, EVAL_MODE bypass scope, warn boot)
src/server/connectors/prompt.ts                          (filtre history mock)
src/server/connectors/claude-cli.ts                      (timeout 30→60)
src/server/connectors/codex-cli.ts                       (timeout 30→60)
src/server/connectors/gemini-cli.ts                      (timeout 30→60)
src/server/connectors/kimi-cli.ts                        (timeout 30→60)
src/server/jobs/runner.ts                                (safeAgentEnv intégration)
src/server/mcp/gateway/types.ts                          (McpServerId += perplexity + boby_local)
src/server/mcp/gateway/gateway.ts                        (PerplexityAdapter registered, cast retiré)
src/server/mcp/gateway/bootstrap.ts                      (perplexity catégorie/risk/tags)
src/server/mcp/gateway/routes_v2.ts                      (dispatch tool_id intact + LIVE_INTEGRATIONS bridge)
src/server/mcp/gateway/credentials.ts                    (prod gating GATEWAY_KEY)

# Créés
docs/runbooks/boby-local-context-upgrade.md
docs/runbooks/secrets-setup.md
docs/briefs/PR-STAB-TOOLS-25MAI.md                       (ce fichier)
src/server/jobs/safe-env.ts                              + safe-env.test.ts
src/server/connectors/prompt.test.ts
src/server/mcp/gateway/adapters/perplexity.ts
src/server/mcp/gateway/credentials.prod.test.ts
src/server/mcp/gateway/dispatch.test.ts
```

Co-Authored-By: Claude Opus 4.7 (1M context) — Brief 1 PR-STAB-TOOLS
