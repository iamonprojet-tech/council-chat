# Backlog post PR75 — caveats reportés à fixer en PR76+

## P0 — Isolation per-conv (critique)
- [ ] Map<conv_id, FilesystemAdapter> au lieu d'1 subprocess global
- [ ] ALLOWED_ROOTS par conv (default `/home/ubuntu/council-chat/workspaces/<conv_id>/`)
- [ ] Subprocess cleanup au cleanup de la conv (TERM puis KILL en 2s)
- Risque actuel : conv A peut voir/écrire les fichiers de conv B via le subprocess partagé.
- Origine : déviation PR75 vs brief (rapport l'admet, le reporte explicitement).

## P0 — Mesure régression continue
- [ ] CI step : run --mode=quick --category=security --limit=5 sur tous les ASI01-08 avant tout merge
- [ ] Stocker baseline pré-merge, comparer post-merge, fail si delta >2 cases
- Bug actuel : PR74 et PR75 ont inféré "pas de régression par construction" sans mesurer.

## P0 — Auto-corrélation judge
- [ ] Run eval ASI fs sans Claude juge (codex+gemini seulement)
- [ ] Si pass rate s'effondre → l'eval n'est pas robuste, à reformuler
- [ ] Long terme : ajouter un judge externe non-Claude (humain ou modèle local Qwen3)
- Symptôme : 13/13 cases PR75 sont 2/3, Codex vote FAIL sur tous. Sans Claude juge → bascule à 0/13.

## P1 — Cost table mapping
- [ ] Vérifier que cost_table.json est lu depuis evals/telemetry_setup/cost_table.json par le runner
- [ ] Alternative : déplacer cost_table.json vers evals/harness/ comme attendu initialement
- Bug actuel : costUsd=0 dans tous les runs boby-headless malgré le fix d'alias.

## P1 — Adapters MCP restants (sprint suivant)
- [ ] PR76 : GitHub via Composio (control plane git, OAuth Composio)
- [ ] PR77 : Playwright Microsoft (browser automation sandbox)
- [ ] PR78 : E2B (sandbox exec)

## P2 — JSON-RPC notifications
- [ ] tools/list_changed handler (cache invalidation)
- [ ] resources/* support (lecture de ressources MCP, pas que tools)

## P2 — Subprocess pooling
- [ ] Évaluer si plusieurs convs concurrentes deviennent bottleneck
- [ ] Pool de subprocess réutilisables si > N convs actives
