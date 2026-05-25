# AUTONOMOUS_DECISIONS — PR-WIRE-5IA-FIX-V2 (Claude)

Log des décisions prises sans Bibi pendant la session nuit 2026-05-25.

## D1 — Helper OpenRouter partagé `src/server/connectors/openrouter_client.ts`
**Contexte** : 6 connectors (deepseek/grok/mistral/qwen/llama/glm) utilisent OpenRouter avec le même pattern (URL, headers `HTTP-Referer`/`X-Title`, SSE streaming, capture `reasoning`→`thinking`).
**Décision** : créer `streamOpenRouter()` plutôt que dupliquer 6×.
**Justification** : DRY sur code littéralement identique. Réduit la surface pour les bugs de parsing SSE et garantit que les 6 connectors capturent `reasoning` de la même façon.
**Réversibilité** : haute.

## D2 — ID Qwen `qwen/qwen3.5-plus-20260420` (et non `qwen3.5-plus-2026-04-20` du brief)
**Contexte** : `curl /api/v1/models` confirme que l'ID réel est sans tirets dans la date ; l'ID du brief renvoie 404.
**Décision** : utiliser l'ID réel.
**Justification** : sinon mode mock garanti malgré la clé. Brief contient une typo mineure.
**Réversibilité** : haute (env `QWEN_MODEL`).

## D3 — Reasoning effort par défaut `medium` pour modèles à reasoning configurable
**Contexte** : DeepSeek-V4, Grok-4.3, Qwen3.5-plus, GLM-5.1 acceptent `reasoning: {effort: low|medium|high}`. Brief dit "medium ou enabled true".
**Décision** : `medium` par défaut, override env `<PROVIDER>_REASONING` (`low|medium|high|off`).
**Justification** : compromis coût/qualité.
**Réversibilité** : haute.

## D4 — Coexistence avec claude-master / PR-OMEGA
**Contexte** : claude-master tourne en parallèle sur `feat/pr-tool-gateway-mcp` et a stashé mon WIP pour libérer le working tree. Il a aussi écrit `docs/AUTONOMOUS_DECISIONS.md` au même chemin que moi, et a créé un helper concurrent `openrouter_base.ts` sur SA branche avec un schéma différent (id `deepseek/deepseek-v3.2` au lieu de mon `v4-flash` du brief).
**Décision** :
- Renommer mon log → `docs/AUTONOMOUS_DECISIONS_PR_WIRE_5IA.md` (préserve celui de PR-OMEGA → `docs/AUTONOMOUS_DECISIONS_PR_OMEGA.md`).
- Garder MON helper `openrouter_client.ts` sur MA branche (le sien `openrouter_base.ts` reste sur la sienne).
- Discard `src/server/db.ts` du stash (mods PR-OMEGA, pas dans mon scope).
- Commit fréquemment + push immédiat pour éviter futur stomp.
**Justification** : isolation par branche, pas de cross-contamination, respect du brief Bibi (v4-flash explicite).
**Réversibilité** : haute.
