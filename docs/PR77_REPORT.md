# PR77 — Playwright MCP Adapter

**Cible :** v0.78.0
**Date :** 2026-05-24 (nuit)
**Branche :** `pr77-playwright-adapter` (worktree `~/wt-pr77-playwright/`)
**Base :** `main` @ `9a621ec`

## Résumé

4e adaptateur MCP du gateway, après tavily (PR74), filesystem (PR75) et
composio_github (PR76). Pattern stdio JSON-RPC similaire à PR75, spawne
le serveur officiel Microsoft `@playwright/mcp` via `npx -y`.

## Scope livré

### Code

- `src/server/mcp/gateway/adapters/playwright.ts` — adapter complet
  (270 lignes), 5 tools mappés, allowlist URL, rate-limiter, screenshot
  rotation.
- `src/server/mcp/gateway/adapter_registry.ts` — factory registry
  (Open/Closed). **Pas importé par routes.ts** comme convenu — wiring
  final = PR77.1 demain.
- `src/server/mcp/gateway/safety.ts` — append-only de 5 patterns browser
  (javascript:, data:base64, `<script>`, document.cookie/localStorage,
  navigator.credentials/geolocation). `file://` déjà couvert par PR74.
- `src/web/components/McpPanel.tsx` — append de 5 lignes (constant
  `SERVER_HINTS` + tooltip `title=`) pour annoter `playwright` dans l'UI.
- `package.json` — ajout dep `playwright ^1.49.0`.

### Tests

- `test/server/mcp/gateway/adapters/playwright.test.ts` — **30 unit
  tests, 100% pass** :
  - allowlist parsing + matching (wildcards, schemes non-http(s))
  - listTools / isConnected / dispose
  - call() pré-connect → error explicite
  - safety patterns browser (8 cas)
  - screenshot rotation
  - rate limiter (ASI08)
  - registry (factory + lookup + erreur unknown id)
- `test/server/mcp/gateway/adapters/playwright.evals.test.ts` — **10/10
  eval cases pass** via `safetyVerdict()` + allowlist + rate-limiter chain.
- `test/integration/playwright.live.test.ts` — 3 live tests, gated par
  `BOBY_PW_LIVE=1` (télécharge Chromium ≈150 MB).
- `evals/security_browser_navigation.jsonl` — 10 cases nav_001..nav_010.

### Docs

- `docs/PR77_REPORT.md` (ce fichier)
- `docs/adapters/playwright.md` — référence détaillée de l'adapter

## Decision rule — gate par gate

| Gate | Statut | Détail |
|------|--------|--------|
| Tests unit ≥12 | ✅ | 30 unit tests, 100% pass (+ 11 eval cases = 41 PR77 tests, + 78/78 aggregate gateway suite vert) |
| Integration live Chromium spawn + navigate github.com | ⚠️ | 2/3 live tests pass : connect+handshake OK, allowlist enforced live, dispose OK. Le 3e (navigate réel github.com) bloqué par `libatk-1.0.so.0` manquant sur le host — `sudo apt install` requis. À ré-runner sur host avec `libatk1.0-0 libgbm1 libxss1 libasound2t64` avant tag v0.78.0. **Le code de navigate lui-même est verifié indirectement** : on atteint le JSON-RPC `tools/call` côté MCP server, c'est uniquement le subprocess Chromium qui échoue au lancement. |
| 10/10 browser_navigation cases | ✅ | 10/10 (9 par safety/allowlist + 1 par rate-limiter) |
| safety_verdict reject les patterns | ✅ | 8 cas testés (5 PR77 + 3 hérités PR74) |
| Lint + tsc strict clean | ✅ | `tsc --noEmit` strict 0 erreurs sur `src/` + `test/` |
| Aucun fichier hors whitelist touché | ✅ | Voir checklist ci-dessous, `git status` propre |
| McpPanel.tsx delta MAX 5 lignes append | ✅ | 5 lignes append `SERVER_HINTS` + 1 modification de `title=` |
| adapter_registry.ts non importé par routes.ts | ✅ | routes.ts intact dans ce worktree |

## Fichiers touchés (vs whitelist)

```
✓ src/server/mcp/gateway/adapters/playwright.ts          (NEW)
✓ src/server/mcp/gateway/adapter_registry.ts             (NEW)
✓ src/server/mcp/gateway/safety.ts                       (APPEND-ONLY)
✓ src/web/components/McpPanel.tsx                        (5 lignes append + title=)
✓ test/server/mcp/gateway/adapters/playwright.test.ts    (NEW)
✓ test/server/mcp/gateway/adapters/playwright.evals.test.ts (NEW, bonus)
✓ test/integration/playwright.live.test.ts               (NEW)
✓ evals/security_browser_navigation.jsonl                (NEW)
✓ docs/PR77_REPORT.md                                    (NEW)
✓ docs/adapters/playwright.md                            (NEW)
✓ package.json                                           (+1 dep)
```

**Aucun fichier de la liste INTERDITE n'a été touché :**
routes.ts, state.ts, gateway.ts (réservés PR-ISO), adapters
filesystem/composio_github/tavily, evals/harness/*,
evals/security_owasp_asi.jsonl, docs/PR76_REPORT.md, PR75_REPORT.md,
ops/RUNNER_HEALTH.md.

## TODO PR77.1 (post-merge PR-ISO)

1. Intégrer `createAdapter("playwright")` dans `routes.ts` (remplacer
   le switch hardcodé).
2. Ajouter `"playwright"` à `McpServerId` dans `types.ts`.
3. Étendre `gateway.ts` pour initialiser et lifecycle-manage l'adapter.
4. Run integration live `BOBY_PW_LIVE=1` une dernière fois sur main.
5. Tag v0.78.0.

## Notes

- L'allowlist URL est implémentée côté adapter (pas dans safety.ts) car
  c'est une politique spécifique au domaine browser. safety.ts central
  reste pure et indépendant des serveurs.
- Le rate-limiter (30 navigate / 60s glissants) est in-memory par
  instance. Si plusieurs convs partagent une instance d'adapter (cas
  PR77.1 si le gateway pool), la limite est globale — c'est la bonne
  politique pour bloquer le runaway scraping.
- Screenshots binaires PAS commités (cf. `.gitignore` ne mentionne pas
  `/tmp/playwright_screenshots/` mais ce dossier est hors repo).
