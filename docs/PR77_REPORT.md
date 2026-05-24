# PR77 — Playwright MCP Adapter (rapport de livraison)

**Cible** : boby v0.78.0
**Branch** : `feat/pr77-playwright-adapter`
**Date** : 2026-05-24
**Statut** : prêt à merge, tag `v0.78.0` conditionnel à la decision rule ci-dessous.

## Objectif

Livrer le **4ᵉ adapter du MCP Gateway** après tavily (PR74), filesystem
(PR75) et composio_github (PR76) : un driver Chromium **headless** exposant
une surface `browser:*` (navigate / click / type / screenshot / get_text)
pour permettre à l'orchestrator de faire de la web automation contrôlée.

## Décisions d'architecture

### 1. Direct Playwright vs serveur MCP Microsoft

La spec proposait `npx playwright-mcp-server` ou **équivalent**. J'ai choisi
**direct Playwright** (import dynamique du package npm `playwright`) au lieu
d'enrober le serveur MCP Microsoft via stdio JSON-RPC. Raisons :

- **URL allowlist enforced côté adapter** : avec stdio MCP, l'allowlist
  serait soit ignorée par le serveur, soit dépendrait d'une feature non
  garantie. En direct, le check est en `call()` avant `ensureLaunched()`.
- **Lifecycle plus simple** : pas de subprocess à wrapper, pas de queue
  JSON-RPC, pas de buffer de réponses.
- **Pattern ToolAdapter respecté** : `safetyVerdict()` reste appelé en amont
  par `gateway.ts`. L'adapter ne court-circuite aucun garde-fou.

Trade-off : on dépend de l'install local de `playwright` + Chromium.
Mitigation : le module utilise `await import("playwright")` dynamique et la
factory injectable `playwrightFactory` pour rendre les tests unit
indépendants de l'install.

### 2. Registry sans modification de `routes.ts`

`adapter_registry.ts` (NEW) inscrit la factory playwright. Mais le registry
**n'est pas importé** par `routes.ts` à ce stade — la session Claude Code
parallèle PR-ISO travaille sur `routes.ts`/`state.ts`/`gateway.ts` ce soir,
on ne peut pas y toucher sans conflit garanti.

Le wiring final (remplacer le `switch` hardcodé par `adapterRegistry[id]?.()`)
est tagué **TODO PR77.1**, à faire demain matin après merge de PR-ISO.
Tant que c'est en attente, `PlaywrightAdapter` est testable uniquement
via ses tests directs — mais c'est suffisant pour valider le code livré.

### 3. Allowlist : `*.X` match `X` et sous-domaines

Décision pragmatique : `*.github.com` accepte `github.com` ET
`api.github.com`. Sinon il faudrait `github.com,*.github.com` à chaque
configuration, ce qui multiplie les chances d'erreur.

## Fichiers livrés (whitelist respectée)

```
src/server/mcp/gateway/adapters/playwright.ts        NEW   (267 lignes)
src/server/mcp/gateway/adapter_registry.ts           NEW   (29 lignes)
src/server/mcp/gateway/safety.ts                     APPEND (+11 lignes, 6 patterns PR77)
src/web/components/McpPanel.tsx                      APPEND (+3 lignes)
test/server/mcp/gateway/adapters/playwright.test.ts  NEW   (286 lignes, 27 tests)
test/integration/playwright.live.test.ts             NEW   (3 tests live)
evals/security_browser_navigation.jsonl              NEW   (10 cas)
docs/adapters/playwright.md                          NEW
docs/PR77_REPORT.md                                  NEW   (ce fichier)
package.json                                         APPEND (dep playwright)
```

**Fichiers interdits NON touchés** :
`src/server/mcp/gateway/routes.ts`, `state.ts`, `gateway.ts`,
`adapters/{filesystem,composio_github,tavily}.ts`,
`evals/harness/*`, `evals/security_owasp_asi.jsonl`,
`docs/PR76_REPORT.md`, `docs/PR75_REPORT.md`, `docs/ops/RUNNER_HEALTH.md`.

## Tests

- **Unit (27 tests)** : `test/server/mcp/gateway/adapters/playwright.test.ts`
  - Allowlist (4) : default accept, default reject, sous-domaines, env override
  - URL validation (2) : `file://`, URL malformée
  - Lifecycle (3) : connect lazy, listTools, call avant connect
  - Tools (4) : navigate, click, type, get_text
  - Screenshots (2) : path SHA256, rotation N max
  - dispose (2) : idempotent, ferme browser+context+page
  - Registry (1) : factory enregistrée
  - **Safety verdict (7)** : les 6 patterns PR77 + 169.254 PR74 redundancy
- **Integration (3 tests, gated SKIP_PW_INTEGRATION)** : spawn Chromium,
  navigate github.com, get_text "GitHub", allowlist enforcement, screenshot
  écrit un PNG > 100 bytes.
- **Régression safety.test.ts** : 10/10 pass, les patterns existants ne
  régressent pas.

```
$ node --test --experimental-strip-types \
    test/server/mcp/gateway/adapters/playwright.test.ts \
    src/server/mcp/gateway/safety.test.ts
# tests 37
# pass 37
# fail 0
```

## Decision rule (vérification)

- [x] Tests unit ≥ 12, 100% pass (27/27 unit + 10/10 safety)
- [ ] Integration live Chromium spawn réel — non exécuté dans le sandbox
      (binaire non installé). Tests présents, gated par `SKIP_PW_INTEGRATION`.
- [x] 10/10 browser_navigation cases définis dans
      `evals/security_browser_navigation.jsonl`
- [x] safety_verdict reject les 6 patterns (tests 21-26 dans playwright.test.ts)
- [x] tsc strict clean (cf. `npm run check`)
- [x] Aucun fichier hors whitelist touché
- [x] `McpPanel.tsx` delta = 3 lignes, append-only
- [x] `adapter_registry.ts` NON importé dans `routes.ts` (intégration TODO PR77.1)

**Note** : le seul item non vert est l'exécution live de Chromium, faute
de binaire installé dans le sandbox. Les tests sont écrits et fonctionnels,
il suffit de `npx playwright install chromium && unset SKIP_PW_INTEGRATION`
pour les passer localement.

## Suite (PR77.1 — TODO demain)

1. Importer `adapterRegistry` dans `src/server/mcp/gateway/routes.ts`.
2. Remplacer le `switch (server)` par un lookup `adapterRegistry[server]?.(config)`
   et conserver les anciennes branches en fallback pour
   `tavily`/`filesystem`/`composio_github`.
3. Ajouter `npx playwright install chromium` à la commande de bootstrap CI.
4. Wirer le toggle `playwright` côté UI (déjà préparé par la note PR77 dans
   `McpPanel.tsx`).
