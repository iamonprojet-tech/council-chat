# security-review-mobile.md

> Revue sécurité DÉFENSIVE statique (lecture seule, AUCUN exploit) — feature « mobile global » = PWA #128 + cockpit responsive #129.
> Cible d'exécution : instance de TEST isolée `http://127.0.0.1:8799` (dist/web buildé 2026-06-14 17:16). Prod (8787 / myboby.org) NON touchée — confirmé : deux process distincts (`pid=1507026` 8787 prod, `pid=1860663` 8799 test) ; toutes les commandes ont visé 8799.
> Grille : OWASP Top 10 (2021). Date : 2026-06-14. Modèle : Opus 4.8.
> Aucune ligne de code modifiée/commitée (lecture seule). Aucun `vite build` lancé (le dist/web servi date du déploiement #128/#129 du jour, non régénéré par moi).

---

## Récapitulatif des verdicts (Cn → PASS | FAIL | N/V)

| Cn | Surface | Verdict | Preuve clé |
|----|---------|---------|-----------|
| C1 | CSP worker-src/manifest-src via fallback | **PASS** | Header live : ni `worker-src` ni `manifest-src`, `default-src 'self'` présent |
| C2 | CSP script-src sans `'unsafe-inline'`/`'unsafe-eval'` | **PASS** | `script-src 'self' 'sha256-…'` seulement |
| C3 | Hash inline vs `<script>` réel servi | **PASS** | sha256-b64 recalculé sur dist/web = `yByn3upImwbec4fUkXA7dRZiLYHrDisBxBCHq4kYG5A=` (MATCH) |
| C4 | connect-src resserré | **PASS** | `connect-src 'self' wss:` (pas de `https:` large, pas de `*`) |
| C5 | manifest + 3 icônes chargeables, img-src | **PASS** | manifest 200, icônes 200×4, 0 violation CSP console |
| C6 | Anti-clickjacking | **PASS** | `frame-ancestors 'none'` + `X-Frame-Options: DENY` live |
| C7 | HSTS | **PASS** | `max-age=31536000; includeSubDomains; preload` live |
| C8 | COOP/CORP | **PASS** | `COOP: same-origin` + `CORP: same-origin` live (COEP absent = volontaire, non-finding) |
| C9 | nosniff + Referrer-Policy | **PASS** | `X-Content-Type-Options: nosniff` + `Referrer-Policy: same-origin` live |
| C10 | Permissions-Policy | **PASS** | camera/micro/geoloc/etc. désactivés (ligne 522 = header live) |
| C11 | SW scope | **PASS** | scope effectif observé = `http://127.0.0.1:8799/`, controller `/sw.js` |
| C12 | SW ne cache pas /api | **PASS** | après fetch authentifiés `/api/conversations`+`/api/auth/whoami`, Cache `boby-shell-v7` = 0 entrée `/api/` ou `/ws` |
| C13 | SW cache restreint same-origin basic | **PASS** | `caches.put` gardé par `status===200 && type==="basic"` ; entrées observées = shell/fonts/assets only |
| C14 | SW push/navigate | **FINDING bas** | `c.navigate(target)` depuis payload push sans contrôle d'origine (`sw.js:103`) |
| C15 | Kill-switch SW one-shot | **PASS** | flag `boby-sw-kill-v7=done` en localStorage observé, couvert par hash CSP (C3) |
| C16 | Secret dans manifest | **PASS** | grep secret = 0 hit ; champs = name/short_name/description/start_url/scope/display/colors/icons |
| C17 | start_url/scope sans query | **PASS** | `start_url:"/"`, `scope:"/"` (manifest:5-6) |
| C18 | Secret dans bundle/SW/index | **PASS** | grep `sk-ant-/sk_live_/AKIA/ghp_/AIza/council-chat:auth-token/PRIVATE KEY` sur dist/web/** = 0 hit |
| C19 | Token de session non lisible JS | **PASS** | `document.cookie` sans `hermes_session` ; cookie `HttpOnly+SameSite=Strict+Secure` ; localStorage = état UI bénin |
| C20 | Login body-only + timing-safe | **PASS** | `req.body.token` (l.658), `timingSafeEqual` après check longueur (auth.ts:47-48) ; `?token=` → 401 |
| C21 | Gating /api + WS sans bypass SW | **PASS** | `GET /api/editor/tree` sans cookie = 401 ; `/ws` sans cookie = close `1008 "non authentifié"` ; SW exclut `/ws` |
| C22 | Cookie Secure | **PASS (constat)** | `Set-Cookie … Secure` émis live → posture HTTPS représentée (source : pilotage `COUNCIL_COOKIE_SECURE`, l.703-704) |
| C23 | Pas de CDN tiers | **PASS** | highlight.js importé local (`EditorPanel.tsx:12-13`) ; 0 URL `cdn/unpkg/jsdelivr/fonts.googleapis` dans les fichiers touchés |
| C24 | XSS sink éditeur | **PASS** | injection toujours précédée de `hljs.highlight().value` (échappe) ou `escapeHtml` fallback (`EditorPanel.tsx:144-148,183-187`) |
| C25 | Cache-Control statiques | **PASS (avec note bas)** | `*.html` → `no-store`, `/assets/*` → `immutable` ; **`sw.js` + `manifest.webmanifest` n'ont AUCUN `Cache-Control`** (revalidation par etag/last-modified seulement) |

**Noyau exigé PASS** (C1,C2,C3,C4,C6,C7,C11,C12,C16,C18,C19,C20,C21) : **tous PASS**.
**0 finding critique / haut.** 2 findings (1 bas C14, 1 info/bas C25) — non bloquants, arbitrage Bibi.

**Verdict global : PASS** — la couche PWA/mobile #128/#129 n'a pas affaibli la posture de sécurité.

Preuves screenshot : `/tmp/boby-qa/mobile-sec/01-login-iphone13.png` (PWA 390px), `/tmp/boby-qa/mobile-sec/02-desktop-1280.png` (non-régression desktop). Scripts : `/tmp/boby-qa/mobile-sec-login.cjs`, `/tmp/boby-qa/ws-noauth.cjs`, `/tmp/boby-qa/desktop-shot.cjs`.

---

## FINDINGS (par sévérité décroissante)

### FINDING-1 — SW : `navigate()` sur URL de payload push sans validation d'origine
- **Catégorie OWASP** : A08 Software & Data Integrity Failures (donnée non fiable depuis un canal externe) / A03 marginal.
- **Sévérité** : **bas**. Justification : exploitation conditionnée à la capacité d'émettre un push VAPID signé (clé serveur), donc surface étroite ; impact = redirection d'une fenêtre existante vers une URL arbitraire, pas d'exécution de code (texte seul dans `showNotification`).
- **Localisation** : `src/web/public/sw.js:96` et `src/web/public/sw.js:102-103` (identique dans `dist/web/sw.js:96,102-103`).
- **Risque** : une `data.url` de payload push pourrait pointer hors origine et la fenêtre PWA serait navigée vers une destination non contrôlée.
- **Preuve** :
  ```js
  // sw.js:96
  const target = (event.notification.data && event.notification.data.url) || "/";
  // sw.js:102-103
  if ("navigate" in c && target !== "/") {
    try { c.navigate(target); } catch { /* ok */ }
  ```
  `data.url` provient de `event.data.json()` (push:88) sans aucune vérification d'origine avant `c.navigate(target)`. Pas d'`eval`/`innerHTML` — le titre/corps vont dans `showNotification` (texte). Conforme à la prédiction du PRD (C14, ligne `sw.js:103`).
- **Remédiation précise** : avant `c.navigate(target)` et `self.clients.openWindow(target)`, contraindre la cible à l'origine du SW :
  ```js
  let target = "/";
  try {
    const u = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin);
    if (u.origin === self.location.origin) target = u.pathname + u.search + u.hash;
  } catch { /* garde "/" */ }
  ```
  Appliquer le même garde au chemin `openWindow(target)` (sw.js:108).

### FINDING-2 — Statiques PWA `sw.js` / `manifest.webmanifest` servis sans `Cache-Control`
- **Catégorie OWASP** : A05 Security Misconfiguration.
- **Sévérité** : **bas (info)**. Justification : pas de gel d'une version vulnérable — `etag` + `last-modified` forcent une revalidation conditionnelle et le client appelle `reg.update()` à chaque boot (`main.tsx:47`) ; risque résiduel = caching heuristique du navigateur sur le `manifest`/`sw.js` entre deux revalidations.
- **Localisation** : `src/server/app.ts:1995-2006` (callback `setHeaders` de `@fastify/static`).
- **Risque** : `sw.js` et `manifest.webmanifest` ne reçoivent aucun `Cache-Control` explicite (le `if/else if` ne couvre que `.html` et `/assets/`), laissant le navigateur appliquer une fraîcheur heuristique.
- **Preuve** (headers live 8799, aucune ligne `cache-control`) :
  ```
  /sw.js               → HTTP 200 ; etag: W/"d47-…" ; last-modified: … ; (pas de Cache-Control)
  /manifest.webmanifest→ HTTP 200 ; etag: W/"29c-…" ; last-modified: … ; (pas de Cache-Control)
  ```
  Code source du callback :
  ```js
  // app.ts:1996-2005
  if (path.endsWith(".html") || path === distWeb) { … no-store … }
  else if (path.includes("/assets/")) { … immutable … }
  // sw.js / manifest.webmanifest ne matchent NI l'un NI l'autre → aucun header
  ```
- **Remédiation précise** : ajouter une branche dédiée au SW et au manifest dans `setHeaders`, ex. avant le `else if /assets/` :
  ```js
  else if (path.endsWith("/sw.js") || path.endsWith(".webmanifest")) {
    res.setHeader("Cache-Control", "no-cache");
  }
  ```
  `no-cache` (revalidation obligatoire) suffit ; `sw.js` reste piloté par `reg.update()` côté client.

---

## Zones VÉRIFIÉES SAINES (pas d'invention — confirmé par lecture/observation)

- **CSP intacte (C1-C4)** : `default-src 'self'; script-src 'self' 'sha256-yByn3upImwbec4fUkXA7dRZiLYHrDisBxBCHq4kYG5A='; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' wss:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'` — observée à l'identique sur `/`, `/sw.js`, `/manifest.webmanifest`, `/assets/*`. Aucune directive `worker-src`/`manifest-src` permissive ajoutée par la PWA ; `'unsafe-inline'` présent UNIQUEMENT dans `style-src`.
- **Hash CSP C3** : recalcul live sur le `<script>` inline **réellement servi** (dist/web/index.html, 1433 octets) = exactement la valeur du header ; identique au source (`src/web/index.html`). Le kill-switch est donc autorisé sans rouvrir `'unsafe-inline'`.
- **SW borné (C11-C13)** : scope `/` sur l'origine, early-return sur `method!==GET` / `/api/` / `/ws` / `ws:` / `wss:` (`sw.js:49-57`), `caches.put` gardé par `type==="basic"` (`sw.js:61`). Cache Storage observé après navigation authentifiée = 0 réponse `/api`.
- **Préfixe /api exhaustif (H4)** : aucune route serveur `app.<verb>("/api…")` n'échappe au préfixe `/api/` (grep = 0 route hors préfixe, pas de route `"/api"` nue) → le filtre SW couvre 100 % des routes API. Les seules WS sont `/ws`, `/ws/classroom/:id`, `/ws/terminal/:sessionId` — toutes sous le préfixe `/ws` exclu du cache.
- **CORS (non-finding)** : aucun `Access-Control-Allow-Origin: *` côté serveur ; le seul `ACAO:*` du repo est une **fixture d'éval** (`src/server/eval/neutral_cases_ext.ts`), pas un header émis. Contrôle d'origine par allowlist (`originAllowed`, app.ts:400-459).
- **Auth (C19-C22)** : login body-only + `timingSafeEqual` (égalité de longueur d'abord), lockout bruteforce 5 échecs/60s → 5 min (`safety/auth_guards.ts`), rate-limit login 8/min, cookie `HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=43200`. Token maître = `randomBytes(32)` base64url dans le keychain, jamais dans le bundle. `whoami` n'expose pas le sessionId.
- **Éditeur (C24)** : le seul `dangerouslySetInnerHTML` (`EditorPanel.tsx:186`) est alimenté par `hljs.highlight().value` (échappe l'entrée) avec fallback `escapeHtml`. #129 ne touche que le CSS `.editor-panel*`, pas le sink — non-régression confirmée par lecture.
- **Supply-chain (C23)** : highlight.js local (chunks Vite à la demande), polices self-hostées (`/fonts/fonts.css`), 0 URL CDN tierce dans index.html/manifest/sw/EditorPanel.

---

## Limites / non-vérifié (déclarées, jamais comptées PASS)

- **Safe-area iOS réelle** (encoche/Dynamic Island) : Chromium émulé ne la rend pas → hors-scope sécurité (H2 du PRD). Aucune conséquence sécurité identifiée ; non testé.
- **iOS install / Android prompt** : device requis → non exécuté (sans impact sécurité).
- **C22 source d'env** : `Secure` est confirmé par le `Set-Cookie` émis (ground truth), mais `COUNCIL_COOKIE_SECURE` n'a pas pu être lu dans `/proc/<pid>/environ` du process de test (permission/wrapper). Le constat repose sur le header réel, pas sur l'env — noté comme tel.
- **`src/server/safety/`** (sauf `auth_guards.ts` lu pour C20/C21, non modifié) : VERROUILLÉ ASI01, non audité au-delà.
