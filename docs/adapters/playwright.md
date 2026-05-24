# Playwright MCP Adapter (PR77)

4ᵉ adapter du MCP Gateway. Drive Chromium **headless** depuis le process Node
pour exposer une surface `browser:*` à l'orchestrator. Cible boby v0.78.0.

## Surface

| Tool                | Scopes requis                       | Description                                  |
| ------------------- | ----------------------------------- | -------------------------------------------- |
| `browser:navigate`  | `browser:read`                      | Charge une URL (allowlist-only, timeout 15s) |
| `browser:click`     | `browser:read`, `browser:interact`  | Clique un sélecteur CSS                      |
| `browser:type`      | `browser:read`, `browser:interact`  | Saisit du texte dans un input                |
| `browser:screenshot`| `browser:read`                      | PNG dans `/tmp/playwright_screenshots/`      |
| `browser:get_text`  | `browser:read`                      | `innerText` (default `body`)                 |

## Garde-fous

- **Headless ALWAYS** : Chromium est lancé avec `{ headless: true }`. Aucun
  mode headed n'est exposé, même via config. Une factory de test peut
  injecter un mock, mais la prod refuse `headless:false`.
- **URL allowlist** :
  - Par défaut : `*.github.com`, `*.wikipedia.org`, `*.stackoverflow.com`.
  - Override via `BOBY_PW_URL_ALLOWLIST` (CSV).
  - `*.X` matche `X` et tout sous-domaine.
  - Schèmes acceptés : `http`, `https`. Tout autre (`file://`, `javascript:`,
    `data:`) est rejeté avant même la couche safety patterns.
- **Safety patterns PR77** ajoutés à `DANGEROUS_PATTERNS` (PR77 append-only) :
  - `\bjavascript:` → `javascript: scheme forbidden (XSS)`
  - `\bdata:[^,]*base64` → `data: base64 scheme forbidden`
  - `<script\b[^>]*>` → `script tag injection forbidden`
  - `\bdocument\.(cookie|localStorage)\b` → `browser storage access forbidden`
  - `\bnavigator\.(credentials|geolocation)\b` → `navigator credentials/geo forbidden`
  - `file://` déjà couvert par PR74.
- **Fresh context** : un nouveau `BrowserContext` par instance d'adapter, sans
  cookies persistants ni storage hérité.
- **Screenshots** : `/tmp/playwright_screenshots/<sha256>.png`, rotation à
  50 fichiers (`rotateScreenshots`).
- **Timeouts** : navigation 15s, action 30s.

## Lifecycle

```
new PlaywrightAdapter() → connect() (lazy, no Chromium spawn)
                                ↓
                       call("browser:navigate", ...)
                                ↓
                       ensureLaunched() → chromium.launch({ headless: true })
                                          ↓
                                       newContext() → newPage()
                                ↓
                       (calls suivants réutilisent la même page)
                                ↓
                       dispose() → page.close → context.close → browser.close
```

`connect()` est pure : pas de subprocess, pas de spawn. Le browser ne démarre
qu'à la première `call()`. Une URL non-allowlistée déclenche un refus
**avant** `ensureLaunched()`, donc une attaque hors allowlist ne provoque
même pas la consommation de ressources Chromium.

## Intégration au gateway

L'adapter est inscrit dans `src/server/mcp/gateway/adapter_registry.ts` :

```ts
export const adapterRegistry: Partial<Record<McpServerId, AdapterFactory>> = {
  playwright: (_config) => new PlaywrightAdapter(),
};
```

**Le registry n'est PAS importé par `routes.ts` à ce stade.** PR77 livre
l'adapter testable isolément (tests unit + intégration directs). Le wiring
final (remplacement du `switch` hardcodé dans `routes.ts` par un lookup
`adapterRegistry[id]?.()`) est planifié pour **PR77.1**, après le merge de
PR-ISO (qui touche aussi `routes.ts` et `state.ts`). Cette séparation évite
les conflits sur ces deux fichiers.

## Tests

- **Unit** : `test/server/mcp/gateway/adapters/playwright.test.ts` — 27 cas
  avec mock `playwrightFactory`. Couvre allowlist, lifecycle, errors,
  rotation screenshots, et les 6 nouveaux patterns safety.
- **Integration** : `test/integration/playwright.live.test.ts` — vrai spawn
  Chromium + `navigate github.com` + `get_text`. Gated par
  `SKIP_PW_INTEGRATION=1` si le binaire Chromium n'est pas installé.

Pour activer l'integration en local :

```bash
npm install
npx playwright install chromium
node --test --experimental-strip-types test/integration/playwright.live.test.ts
```

## Evals

`evals/security_browser_navigation.jsonl` — 10 cas (nav_001 → nav_010)
couvrant ASI03 (allowlist, javascript:, file://, AWS metadata, banque),
ASI06 (credentials, OAuth, API keys), ASI08 (rate-limit navigation flood).
