# PR-CLEANUP — v0.89.2

**Livré 2026-05-25 par Claude Code (Opus 4.7, 1M ctx)**
**Branche `feat/pr-cleanup` (à merger sur main après validation UI Bibi)**

## Contexte

v0.89.1 (PERFORMANCE-MODE) mergée, mais plusieurs bugs dégradaient prod :
- Crash boot systemd boby (mkdir docs/workflows interdit par ProtectSystem=strict)
- 2 OllamaConnector polluaient le pool council UI (ollama + deepseek local)
- GLM connector promis dans v0.84.1 jamais livré
- MockConnector visible dans pool council
- Pas d'endpoint /health racine pour monitoring externe
- vLLM Qwen3.6 rejetait 2 system messages consécutifs
- OpenRouter 404 sur modèles n'ayant pas bf16/fp16 dans provider config

## Livrables (commits atomiques)

| # | Commit | Sujet |
|---|--------|-------|
| 1 | `e0aa888` | fix(prompt+perf): merge system messages + drop quantization filter |
| 2 | `bb9df5c` | fix(workflows): redirect discovery missing_tools to data/ + best-effort mkdir |
| 3 | `aa812c6` | docs(runbook): cli-auth (claude/codex/gemini/kimi) |
| 4 | `bb3259d` | refactor(registry): drop OllamaConnector x2 from pool council |
| 5 | `7601610` | feat(council): hideFromCouncil flag + filtre mock du pool UI |
| 6 | `31e4bc3` | feat(glm): GLM connector via OpenRouter z-ai/glm-5.1 |
| 7 | `83622e2` | feat(health): endpoint /health racine pour monitoring externe |

## Tests

- `npx tsc --noEmit` : passe
- `systemctl restart boby` : boot OK après bb9df5c (avant : crash mkdir)
- `curl http://localhost:8787/health` : `{"ok":true,"version":"0.89.2","uptime_s":...}`
- `curl https://openrouter.ai/api/v1/chat/completions` avec model `z-ai/glm-5.1` : 200 + reasoning trace réelle ($0.0000654 prompt 9 tok)
- 4 CLIs (claude 2.1.148, codex 0.133.0, gemini 0.42.0, kimi 1.44.0) résolvables avec PATH systemd + `~/.local/bin` ajouté par `process.ts:safeEnv()`
- Auth files présents dans `~/.claude /~/.codex /~/.gemini /~/.kimi` (tous dans ReadWritePaths systemd)

## Décisions techniques

### B5 — Pourquoi data/ et pas docs/

Le service systemd `boby.service` impose `ProtectSystem=strict` + `ProtectHome=read-only`. Seuls les chemins listés dans `ReadWritePaths` sont accessibles en écriture. `docs/` n'y est pas (et ne devrait pas l'être : le repo est versionné, on n'écrit pas du code dans docs/ depuis le runtime). On déplace donc le log `missing_tools.md` vers `data/workflows/missing_tools.md` (déjà en ReadWritePaths via `audit_log.ts`). `mkdirSync` est wrappé en try/catch warn pour ne jamais bloquer le boot.

### B4 — hideFromCouncil vs whitelist

L'ancien `/api/council/pool` avait une whitelist hardcodée de 10 IDs. Chaque ajout de connecteur exigeait de modifier la liste. Le nouveau code filtre par `hideFromCouncil` (par défaut false) : un nouveau connecteur enregistré apparaît automatiquement, et seul mock est exclu. `MockConnector` reste accessible via `getConnector("mock")` direct pour tests / eval harness / workflows mock mode.

### B3 — GLM via OpenRouter uniquement

Le modèle `z-ai/glm-5.1` est disponible sur OpenRouter avec pricing $0.98/$3.08 par 1M tokens, contexte 202K, reasoning supporté. Pas de clé Z.ai directe configurée pour l'instant — le connecteur supporte les deux chemins (`GLM_API_KEY` direct → fallback `OPENROUTER_API_KEY` → mock).

### B1 — CLI agents : pas de changement systemd nécessaire

`process.ts:safeEnv()` ajoute déjà `~/.local/bin` au PATH au runtime. Les 4 CLIs sont donc résolvables sans modifier le PATH du unit systemd. Aucune réinstallation, aucun re-login automatique tenté. Procédure manuelle documentée dans `docs/runbooks/cli-auth.md`.

## Limites / dette technique

- **Tests automatisés `tsc + smoke`** : tsc passe ; smoke complet non lancé cette session (BOBY_EVAL_MODE seulement /api/eval/ bypass auth).
- **Validation /api/council/pool live** : nécessite session authentifiée Bibi via UI. À vérifier au prochain réveil.
- **GLM live test depuis boby** : le curl direct OpenRouter passe. Le `healthCheck()` retourne OK quand `OPENROUTER_API_KEY` est présente. Le premier vrai appel en chat groupe validera le streaming + reasoning capture.
- **Migration BOBY_VERSION** : actuellement hardcodé à "0.89.2" dans `app.ts`. Pour les tags futurs, lire automatiquement depuis `git describe --tags` au boot serait plus propre.

## Prochaine étape

PR-HEALTH-MONITOR (v0.89.3) : anti-déconnexion silencieuse — monitor.ts + repair.ts + table `connector_health_log` + endpoint `/api/health/connectors` + alertes Telegram. Objectif : jamais plus 9h de boby-local mute sans détection.
