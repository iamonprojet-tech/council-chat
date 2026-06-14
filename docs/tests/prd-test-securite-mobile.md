# PRD-Test — Revue sécurité défensive « mobile global » (PWA + cockpit responsive)

> Fichier : `prd-test-securite-mobile.md`
> Rôle producteur : Test Architect (écrit le PRD-test ; n'exécute pas). L'agent exécutant est en **lecture seule** sur le code (statique, AUCUN exploit). Objectif : findings + remédiation, traçables cas par cas.

---

## 1. Métadonnées

| Champ | Valeur |
|---|---|
| Produit | boby — cockpit IA personnel (web app React/Vite, root `src/web`), backend Node, prod `https://myboby.org`. Mono-utilisateur, human-in-the-loop. |
| Feature testée | **mobile global** = PWA installable (**PR #128**) + cockpit responsive (**PR #129**), mergées + déployées. |
| Version testée | PR #128 + PR #129. SW `CACHE_NAME="boby-shell-v7"`. Hash CSP inline `sha256-yByn3upImwbec4fUkXA7dRZiLYHrDisBxBCHq4kYG5A=`. App version `0.92.0` (fallback). |
| Scope de ce PRD | **Revue sécurité DÉFENSIVE statique** (lecture seule, aucun exploit). Surfaces : CSP, service worker, manifest, en-têtes/meta, exposition de données front, dépendances/manifestes, gestion du token de session. Croisé avec OWASP Top 10 (2021). |
| Date | 2026-06-14 |
| Dépendances de test | Instance de TEST isolée (§4) ; Playwright/Chromium + viewport iPhone 13 (390px) et desktop (≥1280px) ; outils statiques de lecture (grep, lecture de fichiers, DevTools Application/Network) ; **pas** d'accès prod 8787 ni de pentest. |
| Fichiers de référence (ancrage) | `src/web/index.html`, `src/web/public/manifest.webmanifest`, `src/web/public/sw.js`, `src/web/main.tsx`, `src/web/styles/claude.css`, `src/web/components/EditorPanel.tsx`, `src/server/app.ts` (CSP + headers + statiques + auth/login), `src/server/auth.ts`. |

---

## 2. Objectif

Prouver, par lecture du code réel et observation reproductible, que l'ajout de la **couche PWA/mobile (#128/#129) n'a pas affaibli la posture de sécurité** : CSP toujours stricte (worker-src/manifest-src couverts par fallback `default-src 'self'`, hash inline intact), service worker borné (scope `/`, jamais de cache des réponses `/api`/`/ws`), aucun secret/token dans manifest/SW/bundle, en-têtes (CSP/HSTS/COOP/CORP) et cookie de session (HttpOnly/SameSite) inchangés. Chaque écart constaté doit être documenté comme **finding** (surface × OWASP) pointant une `fichier:ligne` réelle, avec sévérité et remédiation précise — aucun finding spéculatif.

---

## 3. Périmètre / Hors-périmètre

### Périmètre (ce qui est testé)
- **CSP** servie par `src/server/app.ts` (hook `onSend`, ligne ~514) : couverture worker-src/manifest-src via `default-src 'self'`, validité/intégrité du hash `script-src 'sha256-…'` vs le `<script>` inline de `index.html`, portée de `connect-src`, `img-src`, `frame-ancestors`.
- **En-têtes de sécurité** sur toutes les réponses : HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy, COOP, CORP (lignes 516–525), et `Cache-Control` des statiques (lignes 1995–2006).
- **Service worker** `sw.js` : scope d'enregistrement (`main.tsx`), exclusion `/api/`+`/ws`+`ws:`/`wss:` (lignes 49–57), politique de cache (réponses cachées : status 200 + `type==="basic"`, lignes 61–63), handlers `push`/`notificationclick` (lignes 74–111), kill-switch SW de `index.html` (lignes 15–39).
- **Manifest** `manifest.webmanifest` : présence/absence de données sensibles, `scope`/`start_url`, cohérence des icônes.
- **Meta/headers PWA** dans `index.html` (viewport, apple-mobile-web-app-*, theme-color, manifest/icon links).
- **Exposition de données front** : recherche de secret/token/clé dans le bundle servi (`dist/web`), le SW, le manifest, et dans les classes/scripts ajoutés par #128/#129.
- **Gestion du token de session** : cookie `hermes_session` (`HttpOnly`/`SameSite=strict`/`secure`, `app.ts` 705–711), token maître `auth.ts`, route `/api/auth/login` (token en body, `timingSafeEqual`), gating `onRequest` (lignes 530–549), accessibilité du cookie/token depuis le contexte PWA (SW, caches, storage).
- **Dépendances/manifestes** ajoutés ou touchés par #128/#129 (`highlight.js` dans `EditorPanel.tsx`, fichiers PWA statiques) — vérif statique d'origine self/no-CDN.

### Hors-périmètre (tout le reste l'est par défaut)
- Tout **exploit actif**, fuzzing, brute-force, injection réelle, scan dynamique de vulnérabilités.
- Revue UX/responsive fonctionnelle pure (safe-area, empilement EditorPanel, débordement horizontal) → couverte par le PRD-test responsive ; ici seulement si elle a une **conséquence sécurité**.
- Logique métier serveur hors auth/headers/static (relais LLM, gateway MCP, moteur, council, éditeur côté serveur `/api/editor/*`).
- `src/server/safety/` (VERROUILLÉ ASI01) — non touché, non audité ici.
- Sécurité réseau/infra (Cloudflare Tunnel, TLS, pare-feu VPS, egress allowlist).
- Audit de chaîne d'approvisionnement complet du `package-lock` (au-delà des deps front touchées par la feature).
- Conformité de la safe-area iOS réelle (rendu encoche/Dynamic Island) — limite Chromium documentée en §4/§8.

---

## 4. Pré-requis (environnement, jeu de données, accès, état initial)

**Instance de TEST ISOLÉE — NE JAMAIS taper la prod (8787).** Le cockpit est derrière un login à token **haché/aléatoire** ; l'agent browser ne peut pas entrer seul → il faut bootstrapper le token de l'instance de test.

```
# Démarrer une instance de test isolée (port 8799, DB + HOME jetables)
HOME=/tmp/boby-mobile-dev/home \
COUNCIL_PORT=8799 \
BOBY_DB_PATH=/tmp/boby-mobile-dev/dev.sqlite \
node src/server/index.ts
# → au 1er démarrage, crée un token frais dans :
#   /tmp/boby-mobile-dev/home/.config/council-chat/secrets.json
#   (clé "council-chat:auth-token")  ← à lire pour POST /api/auth/login {token}

# Itérer le front (proxy /api + /ws → 127.0.0.1:8799) :
vite        # dev server port 5174
```

- **Connexion** : récupérer le token dans `secrets.json`, puis `POST /api/auth/login` body `{"token":"…"}` → pose le cookie `hermes_session`. Pour la revue **sécurité statique**, beaucoup de cas se vérifient SANS login (headers sur réponses publiques, manifest, SW, kill-switch) ; le login sert aux cas « cookie/session » et « SW ne cache pas /api ».
- **Browser/Playwright** : viewport **iPhone 13 = 390px** (contexte PWA/standalone) ET **desktop ≥1280px** (non-régression). Pour observer les en-têtes : DevTools Network ou `curl -I` contre `127.0.0.1:8799` (jamais 8787).
- **Build à servir** : pour les cas « bundle / SW / static cache headers » sur le vrai chemin de prod, construire un `dist/web` jetable (`vite build` vers un outDir temporaire — ne PAS écraser le bundle prod live) puis le servir via l'instance de test. À défaut, auditer les sources `src/web/public/*` + `index.html` directement.
- **Jeu de données** : DB de test **vide**. Suffisant pour la sécurité statique. Les cas « cache de réponses peuplées /api » se prouvent par l'absence d'entrée `/api/*` dans le Cache Storage, indépendamment du peuplement.
- **État initial** : aucun SW pré-installé dans le profil browser de test (sinon le kill-switch one-shot fausse l'observation) → profil Playwright neuf par run, ou purge manuelle de `caches` + `serviceWorker.getRegistrations()`.
- **Limites à documenter dans le rapport** :
  - Chromium émulé **ne rend pas** la safe-area iOS réelle → tout cas dépendant de l'encoche se vérifie par injection d'insets (`page.addStyleTag`) prouvant que le sélecteur réagit, OU se marque « à exécuter sur vrai iPhone (app installée) ».
  - L'instance de test peut différer de la prod (`COUNCIL_COOKIE_SECURE`, hash CSP si `index.html` rebuildé) → noter explicitement la valeur observée et la source.

---

## 5. Matrice de tests (sécurité défensive — surface × OWASP)

> Chaque ligne = un cas numéroté. Critère observable = condition **falsifiable par une observation unique**. « Localisation » = ancre réelle vérifiée dans le code.

| # | Surface | Catégorie OWASP | Risque (1 phrase, sans recette) | Localisation `fichier:ligne` | Critère observable (acceptation) |
|---|---|---|---|---|---|
| C1 | CSP | A05 Misconfiguration | L'ajout PWA aurait pu introduire un `worker-src`/`manifest-src` permissif. | `src/server/app.ts:514` | Le header CSP **ne contient ni** `worker-src` **ni** `manifest-src` explicite ; `default-src 'self'` est présent → le SW et le manifest sont restreints à self. PASS si la directive est exactement celle de la ligne 514 et qu'aucune directive worker/manifest élargie n'a été ajoutée. |
| C2 | CSP | A05 Misconfiguration | Réintroduction de `'unsafe-inline'` dans `script-src` affaiblirait l'anti-XSS. | `src/server/app.ts:514` | `script-src` = `'self' 'sha256-yByn3upImwbec4fUkXA7dRZiLYHrDisBxBCHq4kYG5A='` **sans** `'unsafe-inline'` ni `'unsafe-eval'`. PASS si la sous-chaîne `'unsafe-inline'` est absente de `script-src` (présente seulement dans `style-src`). |
| C3 | CSP | A05 Misconfiguration / A06 | Hash inline périmé vs `<script>` réel → soit kill-switch SW bloqué (bénin), soit incitation à rouvrir `'unsafe-inline'`. | `src/web/index.html:9-40`, `src/server/app.ts:514` | `sha256(contenu exact entre <script> et </script>)` en base64 **égale** `yByn3upImwbec4fUkXA7dRZiLYHrDisBxBCHq4kYG5A=`. PASS si égalité (sinon finding : hash dérivé). |
| C4 | CSP | A10 SSRF / Exfil | `connect-src` trop large permettrait l'exfil en cas de XSS. | `src/server/app.ts:514` | `connect-src` = `'self' wss:` uniquement (pas de `https:` large, pas de `*`). PASS si exactement ces deux sources. |
| C5 | CSP | A05 Misconfiguration | Manifest/icônes bloqués ou img-src trop ouvert. | `src/server/app.ts:514` | `img-src` = `'self' data: blob: https:` (couvre icônes self) ; CSP n'empêche pas le chargement de `/manifest.webmanifest` ni des `/icon-*.png` (servis self). PASS si chargement manifest + 3 icônes = 200, sans violation CSP en console. |
| C6 | En-têtes app | A05 Misconfiguration | Clickjacking/framing du cockpit en contexte mobile. | `src/server/app.ts:514,517` | `frame-ancestors 'none'` **et** `X-Frame-Options: DENY` présents sur les réponses. PASS si les deux observés. |
| C7 | En-têtes app | A02 / A05 | Downgrade HTTP en contexte PWA (HSTS requis pour SW/install). | `src/server/app.ts:516` | `Strict-Transport-Security: max-age=31536000; includeSubDomains; preload` présent. PASS si header identique. |
| C8 | En-têtes app | A05 Misconfiguration | Isolation du contexte de navigation manquante (COOP/CORP). | `src/server/app.ts:524-525` | `Cross-Origin-Opener-Policy: same-origin` **et** `Cross-Origin-Resource-Policy: same-origin` présents. PASS si les deux observés. **Note (non-finding)** : COEP volontairement absent (commenté l.501) → documenter, pas signaler. |
| C9 | En-têtes app | A05 Misconfiguration | MIME-sniffing / fuite referrer en navigation mobile. | `src/server/app.ts:518-519` | `X-Content-Type-Options: nosniff` **et** `Referrer-Policy: same-origin` présents. PASS si les deux observés. |
| C10 | En-têtes app | A04 / A05 | API sensibles device (caméra/micro/géoloc) non bridées en PWA. | `src/server/app.ts:520-523` | `Permissions-Policy` désactive camera/microphone/geolocation/etc. (liste l.522). PASS si la directive est exactement celle de la ligne 522. |
| C11 | Service worker (scope) | A01 Broken Access Control | SW enregistré sur un scope trop large → interception hors périmètre. | `src/web/main.tsx:44,55` ; `manifest.webmanifest:6` | `register("/sw.js", { scope: "/" })` et manifest `scope:"/"` : même origine, pas de scope élargi/CDN. PASS si scope effectif observé en DevTools = `/` sur l'origine de test. |
| C12 | Service worker (cache /api) | A01 / A02 Crypto Failures | Mise en cache de réponses `/api` (données/token) → persistance de secrets dans Cache Storage. | `src/web/public/sw.js:49-57` | Le handler `fetch` **retourne tôt** (pas de `respondWith`) pour `method!==GET`, `/api/`, `/ws`, `ws:`, `wss:`. PASS si, après navigation authentifiée, le Cache Storage `boby-shell-v7` **ne contient AUCUNE** entrée dont le pathname commence par `/api/` ou `/ws`. |
| C13 | Service worker (cache statique) | A05 Misconfiguration | Cache opaque/cross-origin empoisonné. | `src/web/public/sw.js:61-63` | Seules les réponses `status===200 && type==="basic"` (same-origin) sont mises en cache. PASS si le code restreint `caches.put` à `type==="basic"` (pas de réponses `opaque`/cross-origin cachées). |
| C14 | Service worker (push) | A03 Injection / A08 Integrity | Données push non fiables injectées dans `showNotification`/navigation. | `src/web/public/sw.js:74-111` | `data.url`/`data.title`/`data.body` parsés via `event.data.json()` puis passés à `showNotification` (texte, pas HTML) et `c.navigate(target)` ; pas d'`eval`, pas d'innerHTML. PASS si aucun sink dangereux (pas d'exécution de code depuis le payload push). **Finding potentiel** : `navigate(target)` sans contrôle d'origine → noter sévérité bas/moyen avec ligne `sw.js:103`. |
| C15 | Service worker (kill-switch) | A08 Integrity Failures | Le script inline kill-switch purge SW/caches → fenêtre de désync ou contournement de version. | `src/web/index.html:15-39` | Le script s'exécute **une seule fois** (flag `boby-sw-kill-v7` en `localStorage`), couvert par le hash CSP (C3). PASS si le flag empêche la ré-exécution multi-tab et si le script ne lit/écrit aucun secret. |
| C16 | Manifest | A02 / A04 Insecure Design | Secret/clé/identifiant exposé dans le manifest public. | `src/web/public/manifest.webmanifest:1-31` | Le manifest ne contient **aucune** clé sensible : pas de `id` exposant un secret, pas de token, pas d'URL d'API privée. PASS si le grep secret (sk-/ghp_/AKIA/AIza/Bearer/token) sur le fichier = 0 hit ; champs = name/short_name/description/start_url/scope/display/colors/icons uniquement. |
| C17 | Manifest | A05 Misconfiguration | `start_url`/`scope` ouvrant une surface inattendue (ex query token). | `manifest.webmanifest:5-6` | `start_url:"/"` et `scope:"/"` sans paramètre ni query. PASS si valeurs exactes, sans token/credential en query string. |
| C18 | Exposition front (bundle) | A02 Crypto Failures / A09 | Token de session/maître ou clé fuités dans le bundle servi ou le SW. | `dist/web/**`, `sw.js`, `manifest.webmanifest`, `index.html` | Grep `sk-ant-|sk_live_|AKIA|ghp_|AIza|hermes_session=|council-chat:auth-token|Bearer ` sur les artefacts servis = **0 hit**. PASS si aucun secret/token littéral. |
| C19 | Exposition front (storage) | A02 Crypto Failures | Le token de session est lisible par JS/SW (devrait rester HttpOnly). | `src/server/app.ts:705-711` ; `auth.ts:8,35` | Après login sur l'instance de test : `document.cookie` **ne contient pas** `hermes_session` ; cookie marqué `HttpOnly` + `SameSite=Strict` en DevTools Application→Cookies. PASS si HttpOnly=true, SameSite=Strict, et cookie absent de `document.cookie`/Cache/localStorage. |
| C20 | Gestion token (login) | A07 Auth Failures | Token transmis/comparé de façon faible (query, non timing-safe). | `src/server/app.ts:657-680` ; `auth.ts:42-49` | Le token arrive en **body JSON** (`req.body.token`, l.658), comparé via `timingSafeEqual` après check de longueur (`auth.ts:47-48`) ; jamais en query/URL. PASS si lecture body-only + `timingSafeEqual` confirmés par lecture. |
| C21 | Gestion token (gating) | A01 Broken Access Control | Une route `/api/*` non publique accessible sans session depuis la PWA. | `src/server/app.ts:530-549,158-163` | Le hook `onRequest` renvoie 401 sur `/api/*` hors `PUBLIC_PATHS` sans session valide ; le SW ne crée pas de bypass. PASS si, sans cookie, `GET /api/editor/tree` (par ex.) = 401 et n'est jamais servi depuis le cache SW. |
| C22 | Gestion token (cookie secure) | A02 / A05 | Cookie de session non `Secure` en déploiement HTTPS. | `src/server/app.ts:703-709` | `secure` piloté par `COUNCIL_COOKIE_SECURE`. PASS (constat) si la valeur observée est documentée ; **finding** si l'instance censée représenter HTTPS a `secure:false` (cookie interceptable). Noter la source de la valeur. |
| C23 | Dépendances / manifestes | A06 Vulnerable Components / A08 Supply-chain | Ressource tierce (CDN) chargée par la feature → supply-chain. | `EditorPanel.tsx:5-13` ; `index.html:43-49` | `highlight.js` importé **localement** (pas de CDN, cf. commentaire l.6-7) ; manifest/icônes/fonts servis self (`/fonts/fonts.css`, `/manifest.webmanifest`, `/icon-*`). PASS si aucune URL `//cdn`/`http(s)://` tierce dans les fichiers touchés par #128/#129. |
| C24 | Exposition front (XSS sink) | A03 Injection | `dangerouslySetInnerHTML` de l'éditeur (touché par responsive) injecte du HTML non échappé. | `EditorPanel.tsx:183-187,144` | L'entrée passe par `hljs.highlight(...).value` (échappe l'entrée) ou `escapeHtml` (fallback) avant injection. PASS si le chemin d'injection est toujours précédé d'un échappement (pas de `__html` depuis input brut). **Note** : #129 ne touche que le CSS `.editor-panel*` (l.1519-1530), pas le sink → confirmer non-régression. |
| C25 | En-têtes statiques | A05 Misconfiguration | `index.html`/SW servis avec un cache permettant de figer une version vulnérable. | `src/server/app.ts:1995-2006` | `*.html` → `Cache-Control: no-store, must-revalidate` ; assets hashés → `immutable`. PASS si `index.html` et `sw.js` servis sans cache long (le SW n'est pas figé indéfiniment côté HTTP). |

---

## 6. Exigences de preuve (artefacts par cas)

Aucun cas n'est valide sans preuve reproductible. **Par cas Cn**, l'agent produit :

1. **Référence d'ancrage** : `fichier:ligne` exact lu (extrait de 1–6 lignes du code concerné collé verbatim).
2. **Observation brute** :
   - Cas en-têtes (C1–C10, C22, C25) : sortie `curl -sI http://127.0.0.1:8799/…` ou capture DevTools Network montrant le header (valeur intégrale).
   - Cas SW/cache/storage (C11–C15, C19, C21) : capture DevTools → Application (Service Workers : scope + état ; Cache Storage : liste des clés ; Cookies : flags) + extrait console (zéro violation CSP).
   - Cas grep secret (C16, C18, C23) : commande exécutée + sortie (« 0 hit » explicite ou liste des hits).
   - Cas hash (C3) : commande de calcul du sha256 base64 sur le contenu exact du `<script>` + comparaison à la valeur attendue.
   - Cas code-statique (C20, C24) : extrait du chemin de donnée (de l'entrée au sink) prouvant l'échappement/la comparaison sûre.
3. **Verdict** : PASS / FAIL + **numéro de cas** Cn.
4. **Si FAIL → finding** :
   - Surface + catégorie OWASP (reprend les colonnes §5).
   - Risque en 1 phrase (sans recette d'exploitation).
   - Localisation `fichier:ligne` réelle (jamais spéculatif).
   - **Sévérité** : critique / haut / moyen / bas (justifiée en 1 phrase).
   - **Remédiation précise** : la modification exacte à faire (directive/ligne/valeur), sans pseudo-code vague.
5. **Limites/non-vérifiable** : si un cas dépend d'un vrai iPhone (safe-area) ou d'un état non disponible, marquer **« non vérifié — raison »** (jamais « reported »/« ça marche »).

Livrable global : tableau récap `Cn → PASS|FAIL|N/V` + liste des findings ordonnée par sévérité décroissante.

---

## 7. Critères de sortie (PASS global mesurable)

Le PRD est **PASS global** si et seulement si :

- **100 % des cas C1–C25** ont un verdict explicite (PASS / FAIL / Non vérifié-justifié) avec preuve associée — **0 cas sans preuve**.
- **0 finding de sévérité `critique` ou `haut`** ouvert. Concrètement, doivent être PASS : **C1, C2, C3, C4, C6, C7, C11, C12, C16, C18, C19, C20, C21** (cœur « la PWA n'a pas affaibli la posture » : CSP intacte, hash valide, SW ne cache pas `/api`, aucun secret exposé, cookie HttpOnly+SameSite, gating 401).
- Tout finding `moyen`/`bas` (candidats connus : C14 `navigate` sans contrôle d'origine, C22 cookie secure selon env) est **documenté avec remédiation**, et son acceptation/rejet est laissée à Bibi (human-in-the-loop) — il ne bloque pas le PASS global mais doit figurer au rapport.
- Les cas dépendant d'un device réel non disponible (safe-area) sont **explicitement** marqués « non vérifié — device requis », sans être comptés PASS par défaut.

**FAIL global** dès qu'un cas du noyau ci-dessus est FAIL, ou qu'un finding critique/haut est ouvert, ou qu'un cas est laissé sans preuve.

---

## 8. Risques & hypothèses

- **H1 — Instance de test ≠ prod.** Le hash CSP (C3), `COUNCIL_COOKIE_SECURE` (C22) et le `dist/web` servi dépendent du build/env. Risque : conclure PASS sur une config de test non représentative. Mitigation : noter la valeur observée + sa source ; pour C3, recalculer le hash sur l'`index.html` réellement servi par l'instance auditée.
- **H2 — Chromium ne rend pas la safe-area iOS.** N'affecte pas la sécurité directement, mais les sélecteurs `env(safe-area-inset-*)` (claude.css:55-62, 1490-1491) ne sont pas exerçables sur emulator → hors-scope sécu, simplement noté.
- **H3 — SW kill-switch one-shot.** Le profil browser doit être neuf à chaque run (flag `boby-sw-kill-v7` localStorage), sinon l'observation du scope/cache SW est faussée (C11–C15). Mitigation : profil Playwright jetable.
- **H4 — DB de test vide.** Les cas « cache de réponses peuplées » (C12) se prouvent par l'absence d'entrée `/api/*` dans le Cache Storage, indépendamment du volume → l'hypothèse est que le code (early-return l.49-57) prime sur les données. Risque résiduel : un chemin `/api` non couvert par le préfixe — vérifier qu'aucune route API n'échappe au préfixe `/api/`.
- **H5 — Lecture seule.** L'agent ne corrige rien ; les remédiations sont des propositions. Aucun exploit n'est exécuté → certains risques (ex. injection push C14) sont évalués par analyse de sink statique, pas par PoC.
- **H6 — Périmètre fermé.** Tout ce qui n'est pas listé en §3 est hors-scope ; un risque hors `mobile global` (ex. faille dans le relais LLM) n'est pas un FAIL de ce PRD mais doit être signalé hors-bande s'il est rencontré.
- **H7 — `frame-ancestors 'none'` vs intégration PWA.** Hypothèse : la PWA standalone n'a pas besoin d'être framée ; si un futur besoin d'embed apparaît, C6 deviendrait un arbitrage produit, pas un finding.
