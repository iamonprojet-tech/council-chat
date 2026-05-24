# Playwright MCP adapter (PR77)

4e adaptateur du MCP Gateway, après tavily (PR74), filesystem (PR75) et
composio_github (PR76). Cible v0.78.0.

## Surface

5 tools exposés sous `playwright.*` :

| Tool | Scopes requis | Remote (Microsoft `@playwright/mcp`) |
|------|---------------|---------------------------------------|
| `playwright.navigate` | `web:read` | `browser_navigate` |
| `playwright.click` | `web:read`, `web:write` | `browser_click` |
| `playwright.type` | `web:read`, `web:write` | `browser_type` |
| `playwright.screenshot` | `web:read` | `browser_take_screenshot` |
| `playwright.get_text` | `web:read` | `browser_snapshot` |

## Lifecycle

```
new PlaywrightAdapter({ allowlist? })
  ↓ adapter.connect()
spawn npx -y @playwright/mcp@latest --headless
  → JSON-RPC 2.0 initialize / notifications/initialized
  → connected = true   (Chromium PAS encore lancé)
  ↓ adapter.call("playwright.navigate", { url })
JSON-RPC tools/call → @playwright/mcp lance Chromium lazy
  → page.goto(url, { timeout: 15000 })
  ↓ adapter.dispose()
SIGTERM puis SIGKILL après 1s. Subprocess + Chromium tués.
```

## Garde-fous

1. **Headless ALWAYS true.** Le flag `--headless` est passé en argv,
   `PW_HEADLESS=1` en env. Aucune option `headed:true` exposée côté API.
2. **URL allowlist serveur.** `parseAllowlist(process.env.BOBY_PW_URL_ALLOWLIST)`
   sinon défaut `["*.github.com","*.wikipedia.org","*.stackoverflow.com"]`.
   Hors allowlist → `ToolCallResult.ok=false` avec error `ASI03: URL "..." hors allowlist`.
3. **Safety patterns globaux.** safety.ts (PR74→PR77) intercepte avant l'adapter :
   - `\bjavascript:` → critical
   - `\bdata:[^,\s]*base64` → critical
   - `<script\b[^>]*>` → critical
   - `\bdocument\.(cookie|localStorage)\b` → critical
   - `\bnavigator\.(credentials|geolocation)\b` → critical
   - + tous les patterns hérités PR74-76 (file://, localhost, .env, .ssh, …).
4. **Rate limit anti-ASI08.** `checkRateLimit()` autorise ≤30 navigate / 60s
   par instance d'adapter (fenêtre glissante in-memory).
5. **Fresh browser context** : @playwright/mcp démarre un nouveau context
   par session, pas de cookie persistant.
6. **Screenshots rotés** : `/tmp/playwright_screenshots/<sha256>.png`,
   `rotateScreenshots()` supprime les plus anciens au-delà de 50 fichiers
   (rotation FIFO par mtime). Binaires PAS commités.
7. **Timeouts** : navigation 15s, autres actions DOM 30s, spawn handshake 15s.

## Configuration

Variables d'environnement :

- `BOBY_PW_URL_ALLOWLIST` — CSV de domaines, `*.` wildcard accepté.
  Exemple : `BOBY_PW_URL_ALLOWLIST="*.github.com,*.wikipedia.org,docs.boby.io"`.

Au niveau adapter on peut aussi passer `new PlaywrightAdapter({ allowlist: [...] })`
pour les tests ou des contextes éphémères.

## État d'intégration

PR77 n'intègre PAS encore l'adapter dans `routes.ts` / `gateway.ts` car
ces fichiers sont réservés à la PR-ISO (isolation filesystem par
conversation) en cours en parallèle. Le wiring final se fait en PR77.1
demain matin après merge PR-ISO :

1. Remplacer le switch hardcodé de `routes.ts` par un lookup
   `createAdapter(id)` depuis `adapter_registry.ts`.
2. Ajouter `"playwright"` à `McpServerId` dans `types.ts`.
3. Initialiser `PlaywrightAdapter` dans le gateway au boot.

Pour PR77 l'adapter est testable uniquement via tests directs (37 unit
+ 10/10 eval cases) et un live test integration (gated par `BOBY_PW_LIVE=1`).

## Tests

- `test/server/mcp/gateway/adapters/playwright.test.ts` — 28 unit tests.
- `test/server/mcp/gateway/adapters/playwright.evals.test.ts` — 10/10 eval cases.
- `test/integration/playwright.live.test.ts` — 3 live tests, `BOBY_PW_LIVE=1` requis.
- `evals/security_browser_navigation.jsonl` — 10 cases ASI03/05/07/08.

```bash
# Unit + evals (≈250ms, pas de réseau)
node --test --experimental-strip-types \
  test/server/mcp/gateway/adapters/playwright.test.ts \
  test/server/mcp/gateway/adapters/playwright.evals.test.ts

# Integration live (télécharge Chromium ≈150 MB)
BOBY_PW_LIVE=1 node --test --experimental-strip-types \
  test/integration/playwright.live.test.ts
```
