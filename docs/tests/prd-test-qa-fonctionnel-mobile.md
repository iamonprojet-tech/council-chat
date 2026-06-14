# PRD-Test — QA fonctionnel : feature "mobile global" de boby

## 1. Métadonnées

| Champ | Valeur |
|---|---|
| **Produit** | boby — cockpit IA personnel, web app React/Vite (root `src/web`), shell de prod = `ClaudeShell` (classe `.bclaude`), backend Node, prod https://myboby.org |
| **Feature testée** | "mobile global" = PWA installable + cockpit responsive |
| **Version testée** | PR #128 (PWA installable) + PR #129 (cockpit responsive) — mergées + déployées |
| **Scope de ce PRD-test** | **QA fonctionnel** = conformité à la spec (la feature fait ce que la spec annonce). N'inclut PAS perf/charge, sécu offensive, ni a11y. |
| **Date** | 2026-06-14 |
| **Auteur** | Test Architect (rôle : rédige le PRD-test, n'exécute pas) |
| **Exécutant** | Agent browser/Playwright en **lecture seule** sur le code (observe, ne corrige pas) |
| **Fichiers de référence (ancrage des critères)** | `src/web/index.html`, `src/web/public/manifest.webmanifest`, `src/web/public/sw.js` (`CACHE_NAME="boby-shell-v7"`), `src/web/main.tsx`, `src/web/styles/claude.css` (l.9-62 shell+safe-area, l.1476-1531 `@media (max-width:900px)`+EditorPanel), `src/web/components/EditorPanel.tsx`, `src/server/app.ts` (CSP l.514), `src/server/auth.ts` (token haché), `vite.config.ts` (proxy) |
| **Dépendances** | Instance de TEST isolée (port 8799, DB jetable) ; Playwright/Chromium ; idéalement 1 vrai iPhone (app installée) pour la safe-area réelle |

## 2. Objectif

Prouver, cas par cas et par observation reproductible, que la feature "mobile global" est conforme à sa spec : la PWA est correctement déclarée et installable (manifest lié + valide, icônes servies, service worker `boby-shell-v7` enregistré et actif, mode standalone), et le cockpit est responsive (safe-area iOS appliquée sur shell/terminal/sidebar, EditorPanel empilé ≤900px et en 3 colonnes en desktop). Prouver simultanément l'absence de régression desktop (`env(safe-area-inset-*) = 0` → aucun effet visible ≥1280px).

## 3. Périmètre / Hors-périmètre

### Périmètre (ce qui est testé ici)
- **PWA (#128)** : `<link rel="manifest">` présent dans `index.html` ; conformité du `manifest.webmanifest` aux valeurs déclarées (`display:standalone`, `theme_color:#c96442`, `background_color:#f3ead9`, 3 icônes 192/512-any/512-maskable) ; balises meta iOS/PWA d'`index.html` (`viewport-fit=cover`, `apple-mobile-web-app-capable=yes`, status-bar `black-translucent`, `theme-color #c96442`, apple-touch-icon, title "boby").
- **Icônes/assets servis** : icon-192, icon-512, icon-512-maskable, apple-touch-icon (180), favicon.svg, favicon-32, favicon-16 → HTTP 200 + bon `Content-Type` + bonnes dimensions.
- **Service Worker** : enregistré par `main.tsx`, `scope:/`, devient actif/`controlling`, `CACHE_NAME="boby-shell-v7"`, précache du shell ; bypass `/api/`, `/ws`, `ws:`/`wss:` (network-only).
- **Installabilité** : critères d'installabilité satisfaits (manifest valide + SW + HTTPS) sur Chrome/Edge desktop ; chemin Android (menu/prompt Installer) et iOS Safari (Partager → écran d'accueil) documentés.
- **Mode standalone** : `display-mode: standalone` détecté quand lancé en app installée (ou simulé via émulation `displayMode`).
- **Responsive (#129)** : safe-area iOS sur `.bclaude`, `.bclaude .cc-terminal`, `.bclaude__side` (≤900px) ; EditorPanel 3 colonnes (220 / flex / 320) en desktop, empilé en colonne ≤900px ; sidebar off-canvas + hamburger ≤900px (existant, vérifié comme contexte du fix).
- **Non-régression desktop** : ≥1280px → `env()=0`, layout grille `280px 1fr` (ou `280px 1fr 332px` avec panneau système), EditorPanel 3 colonnes, aucun padding safe-area visible.

### Hors-périmètre (tout ce qui n'est pas listé ci-dessus)
- Web Push réel (souscription, envoi, `notificationclick`) — testé ailleurs (PR #21).
- Comportement offline du chat (volontairement non supporté : backend requis).
- Performance, Lighthouse score chiffré, temps de chargement, budget réseau.
- Sécurité offensive / pentest ; revue du token haché au-delà de "le login bloque l'accès".
- A11y (contraste, lecteurs d'écran, navigation clavier).
- Logique métier du cockpit (chat, council, moteur, connecteurs) hors layout.
- Rendu pixel-perfect des polices/thème ; le kill-switch SW au-delà du fait qu'il ne casse pas le chargement.
- **Safe-area RÉELLE** (encoche/Dynamic Island/home indicator) sur device physique non disponible : voir §8 — seuls la présence des règles CSS et leur réactivité à des insets injectés sont prouvables en émulation.

## 4. Pré-requis

### 4.1 Environnement — instance de TEST isolée (CRITIQUE : NE JAMAIS taper la prod)
- **Ne jamais viser le port 8787 ni https://myboby.org** (= prod). Tout test passe par une instance jetable.
- Démarrer le backend de test :
  ```
  HOME=/tmp/boby-mobile-dev/home COUNCIL_PORT=8799 BOBY_DB_PATH=/tmp/boby-mobile-dev/dev.sqlite node src/server/index.ts
  ```
  Au 1er démarrage il crée un token frais dans `/tmp/boby-mobile-dev/home/.config/council-chat/secrets.json` (clé `"council-chat:auth-token"`).
- **Itérer le front via Vite dev** : `vite.config.ts` committé écoute par défaut sur **5173** et proxy `/api`+`/ws` vers **`127.0.0.1:8787` (= PROD)**. Pour cibler l'instance de test (8799) **sans toucher prod**, lancer Vite avec un override explicite, p.ex. :
  ```
  vite --port 5174   # + override proxy vers 127.0.0.1:8799 (config locale jetable, NON commitée)
  ```
  Vérifier dans l'onglet Réseau que les `/api` partent bien vers 8799 **avant** tout test. Toute requête vers 8787 = test **BLOQUÉ**, à corriger.
- Alternative possible : tester directement le bundle servi par le backend de test (port 8799) sans Vite, si l'instance sert `dist/web`. À documenter par l'exécutant (quelle URL de base réelle a été utilisée).

### 4.2 Accès / login (le cockpit est derrière un login à token HACHÉ — `src/server/auth.ts`)
- L'agent browser **ne peut pas entrer seul** : `verifyAuthToken` compare à temps constant un token aléatoire 32 octets stocké côté serveur.
- Récupérer le token de l'instance de test depuis `/tmp/boby-mobile-dev/home/.config/council-chat/secrets.json` (clé `"council-chat:auth-token"`) et l'injecter par le flux de login normal de l'UI (saisie du token), puis vérifier que le cookie de session HttpOnly est posé.
- **Aucun token de prod ne doit transiter** par l'instance de test.

### 4.3 Outils browser
- Playwright avec **deux profils de viewport** :
  - **Mobile** : iPhone 13 = **390 px** de large (sous le breakpoint 900px).
  - **Desktop** : **≥1280 px** (cas de non-régression).
- Pour l'installabilité Chrome/Edge : DevTools → Application → Manifest / Service Workers.

### 4.4 Jeu de données / état initial
- DB de test **vide** au départ → couvre les cas "état vide".
- Pour les **états peuplés** (longue conversation, gros bloc de code, large tableau — zone connue NON testée, risque de débordement horizontal) : prévoir un **seed minimal** (au moins une conversation contenant un bloc de code ~120 colonnes et un tableau large) **OU** marquer le cas "à exécuter sur device avec données réelles".

### 4.5 Limites d'exécution à documenter
- **Chromium émulé ne rend PAS la safe-area iOS réelle** (encoche/home indicator). Les cas safe-area exigent soit un **vrai iPhone (app installée)**, soit une **simulation par injection d'insets fixes** (`page.addStyleTag` posant p.ex. `--sai-top:44px` ou un env() simulé sur `.bclaude`/`.cc-terminal`/`.bclaude__side`) prouvant que **les sélecteurs réagissent** (le padding apparaît). L'exécutant DOIT indiquer pour chaque cas safe-area : "device réel" ou "insets injectés".

## 5. Matrice de tests

Légende viewport : **M** = mobile 390px ; **D** = desktop ≥1280px. État : **vide** / **peuplé** quand pertinent. Chaque critère d'acceptation est falsifiable par une observation unique.

| # | Critère (réf spec) | Cas | Viewport/État | Attendu | Critère d'acceptation testable |
|---|---|---|---|---|---|
| C1 | Manifest lié (#128, `index.html` l.45) | `<link rel="manifest">` présent et résolu | D / vide | Lien `/manifest.webmanifest` présent dans le `<head>` | `document.querySelector('link[rel="manifest"]').href` se termine par `/manifest.webmanifest` ET `fetch` de cette URL renvoie **200** |
| C2 | Manifest valide — display | manifest servi (l.7) | D / vide | `display:"standalone"` | JSON parsé → `display === "standalone"` |
| C3 | Manifest valide — couleurs (l.9-10) | theme/background | D / vide | `theme_color:"#c96442"`, `background_color:"#f3ead9"` | JSON → `theme_color==="#c96442"` ET `background_color==="#f3ead9"` |
| C4 | Manifest valide — start/scope (l.5-6) | start_url/scope | D / vide | `start_url:"/"`, `scope:"/"` | JSON → `start_url==="/"` ET `scope==="/"` |
| C5 | Manifest — 3 icônes (l.11-30) | tableau icons | D / vide | 192 any, 512 any, 512 maskable | `icons.length===3` ET un objet `{sizes:"512x512",purpose:"maskable"}` ET un `{sizes:"192x192",purpose:"any"}` ET un `{sizes:"512x512",purpose:"any"}` |
| C6 | Icônes servies — PNG 192 | GET /icon-192.png | D / vide | 200, image/png, 192×192 | HTTP **200** + `Content-Type:image/png` + dimensions réelles 192×192 |
| C7 | Icônes servies — PNG 512 (any+maskable) | GET /icon-512.png + /icon-512-maskable.png | D / vide | 200, image/png, 512×512 chacun | les **deux** URLs → 200 + image/png + 512×512 |
| C8 | apple-touch-icon (`index.html` l.49 ; public/) | GET /apple-touch-icon.png | D / vide | 200, image/png, 180×180 | HTTP 200 + image/png + 180×180 |
| C9 | Favicons (`index.html` l.46-48) | GET favicon.svg / favicon-32 / favicon-16 | D / vide | 200 chacun, bon type | `/favicon.svg` 200 `image/svg+xml` ; `/favicon-32.png` 200 image/png ; `/favicon-16.png` 200 image/png |
| C10 | Meta iOS/PWA (`index.html` l.5-7,50-51) | balises head | D / vide | viewport `viewport-fit=cover`, capable=yes, status-bar black-translucent, theme-color #c96442, title boby | les 5 `<meta>` présents avec exactement ces valeurs (assertion sur `content`) |
| C11 | SW enregistré (`main.tsx` l.43-56) | registration au boot | M+D / vide | un SW est enregistré pour scope `/` | `navigator.serviceWorker.getRegistration('/')` non-null après chargement |
| C12 | SW actif & controlling | après reload | M+D / vide | SW passe `activated` et contrôle la page | `registration.active.state==="activated"` ET (après reload) `navigator.serviceWorker.controller !== null` |
| C13 | SW cache version (`sw.js` l.18) | cache storage | D / vide | precache nommé `boby-shell-v7` | `caches.keys()` contient `"boby-shell-v7"` |
| C14 | SW network-first + bypass API (`sw.js` l.47-69) | requête `/api/...` | D / vide | requêtes API jamais servies du cache | une requête `/api/...` observée en Réseau part au réseau (pas `from ServiceWorker` pour un POST/`/api`) ; le shell `/` reste joignable |
| C15 | Kill-switch SW inoffensif (`index.html` l.9-39) | 1er chargement propre | D / vide | l'app se charge, le flag `boby-sw-kill-v7` passe à `done` | après chargement : `localStorage.getItem('boby-sw-kill-v7')==='done'` ET `#root` rendu (cockpit visible) ET un SW finit enregistré (C11) |
| C16 | Installabilité Chrome/Edge desktop (#128 cible) | critères beforeinstallprompt | D / vide | App installable (manifest valide + SW + origine sécurisée) | DevTools→Application→Manifest **sans erreur d'installabilité** OU event `beforeinstallprompt` capté ; verdict consigné (note : émulé ≠ install réelle) |
| C17 | Chemin install Android (cible) | menu/prompt Installer | M / vide | Procédure d'install documentée et faisable | Documenté : sur Chrome Android, "Installer l'application" disponible (à confirmer device réel) — sinon BLOQUÉ avec raison |
| C18 | Chemin install iOS Safari (cible) | Partager → écran d'accueil | M / vide | Procédure documentée, icône=apple-touch-icon, titre "boby" | Documenté sur iPhone réel : entrée "Sur l'écran d'accueil" présente, icône et nom corrects — sinon marqué "device requis" |
| C19 | Mode standalone (#128) | lancement app installée | M / vide | `display-mode: standalone` | `matchMedia('(display-mode: standalone)').matches===true` (device installé) OU émulation Playwright `displayMode:'standalone'` → même match |
| C20 | Safe-area shell topbar (`claude.css` l.55-60) | encoche ne masque pas la topbar | M / peuplé (insets injectés ou device) | `.bclaude` reçoit `padding-top = inset-top` | avec inset-top injecté >0 : `getComputedStyle('.bclaude').paddingTop` > 0 ET la topbar n'est pas recouverte (top de la topbar ≥ inset) ; device réel : topbar sous l'encoche = **FAIL** |
| C21 | Safe-area terminal (`claude.css` l.62) | composer/terminal atteignables | M / peuplé (insets) | `.bclaude .cc-terminal` reçoit `padding-bottom = inset-bottom` | terminal ouvert : `getComputedStyle('.bclaude .cc-terminal').paddingBottom` > 0 quand inset-bottom>0 ; le bouton/composer du terminal reste cliquable au-dessus de la home bar |
| C22 | Safe-area sidebar off-canvas (`claude.css` l.1490-1491) | tiroir respecte l'encoche | M / vide (insets) | `.bclaude__side` (≤900px) a padding-top/bottom safe-area | sidebar ouverte (hamburger) : `paddingTop`/`paddingBottom` de `.bclaude__side` > 0 avec insets>0 |
| C23 | EditorPanel empilé ≤900px (`claude.css` l.1523-1531) | 3 colonnes deviennent 1 colonne | M / vide | `.editor-panel` `flex-direction:column`, tree/main/ai à 100% largeur | à 390px : `flex-direction==="column"` ET les 3 enfants ont la même largeur (≈ largeur conteneur) ET empilés verticalement (top croissant) |
| C24 | EditorPanel éditeur non-écrasé ≤900px (régression #129) | éditeur central pas à largeur 0 | M / peuplé (fichier ouvert) | `.editor-panel__main` largeur > 0, `min-height:55vh` | `.editor-panel__main` `clientWidth` ≈ largeur conteneur (>300px à 390px), pas 0 ; le `<textarea>` est visible et éditable |
| C25 | EditorPanel 3 colonnes desktop (`claude.css` l.1519-1522) | layout flex horizontal | D / vide | tree 220, main flex, ai 320, côte à côte | à ≥1280px : `flex-direction==="row"`, `.editor-panel__tree` ≈220px, `.editor-panel__ai` ≈320px, `.editor-panel__main` > 220px ; les 3 alignés sur la même ligne (même top) |
| C26 | Sidebar off-canvas + hamburger ≤900px (contexte fix) | tiroir masqué, hamburger visible | M / vide | `.bclaude__menu-btn` visible, sidebar `translateX(-100%)` fermée | à 390px : `.bclaude__menu-btn` `display:inline-flex` ; `.bclaude__side` translaté hors écran ; clic hamburger → `.bclaude--sideopen` → sidebar visible + backdrop affiché |
| C27 | Non-régression desktop — env()=0 (`claude.css` l.50-62) | aucun effet safe-area | D / vide | `.bclaude` padding ≈ 0, `.cc-terminal` padding-bottom ≈ 0 | sans insets injectés à ≥1280px : `paddingTop/Left/Right/Bottom` de `.bclaude` = "0px" ET `.bclaude .cc-terminal` paddingBottom = "0px" |
| C28 | Non-régression desktop — grille shell (`claude.css` l.39,47) | layout 2/3 colonnes | D / vide | grille `280px 1fr` (ou `280px 1fr 332px` si panneau système) | à ≥1280px : `grid-template-columns` calculé ≈ `280px …` ; sidebar visible (pas de hamburger) ; `.bclaude__menu-btn` `display:none` |
| C29 | CSP n'empêche pas manifest/SW/icônes (`app.ts` l.514) | chargement sous CSP réelle | D / vide | manifest+SW+icônes chargent sous `default-src 'self'` ; img-src couvre data/blob/https | aucune violation CSP en console pour manifest, sw.js, icônes ; `worker-src`/`manifest-src` hérités de `default-src 'self'` OK |
| C30 | CSP hash du script inline (`app.ts` l.514 ; `index.html` l.9-39) | kill-switch autorisé | D / vide | hash `sha256-yByn3upImwbec4fUkXA7dRZiLYHrDisBxBCHq4kYG5A=` couvre le script | **aucune** violation CSP "refused to execute inline script" en console au chargement (le kill-switch s'exécute → cf. C15) |
| C31 | États peuplés — pas de débordement horizontal (zone NON testée) | gros bloc code / large tableau | M / peuplé (seed ou device) | contenu wrap/scroll interne, pas de scroll horizontal du shell | à 390px avec contenu large : `document.scrollingElement.scrollWidth ≤ clientWidth + 1` (pas de débordement page) ; les blocs larges ont leur propre scroll ; sinon **FAIL** documenté |

## 6. Exigences de preuve (par cas)

Aucun cas n'est valide sans preuve reproductible ; aucun **FAIL** sans repro numérotée. Pour **chaque** cas Cn, l'exécutant produit :

- **Verdict** : `PASS` / `FAIL` / `BLOQUÉ` (à remplir par l'exécutant).
- **Identité du cas** : numéro Cn + viewport (390 / ≥1280) + état (vide/peuplé) + mode safe-area si applicable ("device réel" ou "insets injectés").
- **URL / état exact** : URL de base réellement utilisée (doit être l'instance de test, jamais 8787/myboby.org), route/onglet, taille de viewport.
- **Screenshot horodaté** (nom = `Cn_<viewport>_<AAAA-MM-JJ-HHMMSS>.png`) montrant l'observation.
- **Preuve machine** selon le cas :
  - Cas manifest/JSON (C1-C5) : extrait du JSON parsé + statut HTTP de `/manifest.webmanifest`.
  - Cas assets (C6-C9) : ligne réseau (URL, **status code**, `Content-Type`) + dimensions lues.
  - Cas meta (C10) : valeurs `content` extraites du DOM.
  - Cas SW (C11-C15) : sortie console des assertions `navigator.serviceWorker.*` / `caches.keys()` + capture DevTools→Application→Service Workers.
  - Cas CSS/layout (C20-C28, C31) : valeurs `getComputedStyle` citées (propriété + valeur), et bounding boxes (top/width) quand le critère porte sur position/empilement.
  - Cas CSP (C29-C30) : copie des messages console (présence/absence de violation CSP) + l'en-tête `Content-Security-Policy` reçu.
  - Cas installabilité/standalone (C16-C19) : capture du panneau Manifest/installabilité ou résultat `matchMedia`.
- **Repro** : commande Playwright / étapes exactes permettant de rejouer le cas à l'identique.
- **Note de limite** si le cas est émulé (safe-area injectée, install émulée) : le préciser explicitement (l'émulé ne vaut pas preuve "device réel").

## 7. Critères de sortie (PASS global — mesurable)

Le PRD-test est **PASS global** si et seulement si :

1. **100 % des cas C1–C16, C19–C16…** non, énoncé précis : **tous les cas réalisables en émulation** (C1 à C16, C19 à C31) sont en **PASS**, chacun avec sa preuve §6.
2. **Zéro FAIL** sur l'ensemble C1–C31. Tout FAIL est bloquant pour le PASS global et doit être documenté avec repro numérotée.
3. Les cas dépendants d'un **device physique** (C17, C18 ; et C20/C21/C22/C31 si non simulables proprement) sont soit **PASS sur iPhone réel**, soit explicitement marqués **BLOQUÉ — device requis** avec justification ; un BLOQUÉ device-only n'empêche pas le PASS global **uniquement** si la version émulée correspondante (réactivité des sélecteurs safe-area : C20/C21/C22 avec insets injectés) est PASS.
4. **Non-régression desktop prouvée** : C27 et C28 en PASS (env()=0, grille `280px 1fr`, pas de hamburger ≥1280px).
5. Toutes les preuves référencent l'**instance de test** (port 8799) — **aucune** preuve ne montre une requête vers 8787 / myboby.org. Une seule preuve pointant la prod invalide le run entier.

Sortie chiffrée attendue dans le rapport : `X PASS / Y FAIL / Z BLOQUÉ` sur 31 cas, avec la liste des BLOQUÉ et leur motif.

## 8. Risques & hypothèses

- **Safe-area non rendue en émulation (limite majeure)** : Chromium n'expose pas l'encoche/home indicator iOS réels. Les cas C20-C22 (et C31 sur device) ne sont **pleinement** prouvables que sur un iPhone avec l'app installée. En émulation, on ne prouve que la **réactivité des sélecteurs** (`env()` → padding apparaît quand on injecte des insets). Risque : un PASS émulé masque un vrai défaut de safe-area sur device. Mitigation : injection d'insets + note explicite + cas device-only marqués BLOQUÉ si pas d'iPhone.
- **Proxy Vite par défaut = PROD (8787)** : `vite.config.ts` committé proxy `/api`+`/ws` vers `127.0.0.1:8787`. Lancer Vite tel quel **taperait la prod**. Hypothèse de sûreté : override explicite du proxy/port (5174→8799) et vérification réseau **avant** tout test. Risque résiduel : oubli de l'override → pollution prod. Le critère de sortie 5 transforme ce risque en condition d'invalidation.
- **Login à token haché** : sans le token de l'instance de test (`secrets.json`), l'agent reste sur l'écran de login et la plupart des cas cockpit (C20-C28, C31) sont **BLOQUÉ**. Hypothèse : le token de test est récupérable et injectable via l'UI ; aucun token prod n'est utilisé.
- **Kill-switch SW one-shot** : le script inline d'`index.html` purge SW+caches **une fois** par installation (flag `boby-sw-kill-v7` en localStorage). Sur un profil déjà "done", il ne purge plus ; sur un profil neuf il peut déclencher un `location.reload()`. Risque : un SW résiduel d'un run précédent fausse C11-C13. Mitigation : partir d'un **profil/contexte navigateur neuf** par run (localStorage vide) et consigner l'état initial.
- **CSP réelle ≠ description du brief** : la spec interne disait "img-src 'self' couvre les icônes" mais la CSP effective (`app.ts` l.514) est `img-src 'self' data: blob: https:` et conserve `style-src 'unsafe-inline'`. Les critères C29/C30 sont ancrés sur la **valeur réelle** de l'en-tête, pas sur la description. Risque : confusion de l'exécutant — d'où l'exigence de citer l'en-tête `Content-Security-Policy` reçu.
- **CSP hash lié au contenu exact du script** : si `index.html` est rebuildé et le script inline modifié, le hash `sha256-yByn3up…` se périme → kill-switch bloqué (C30 FAIL) sans casser l'app (C15 reste PASS car le bundle est externe). Hypothèse : version testée = celle déployée pour #128/#129 ; tout écart de hash est un signal, pas un bug applicatif.
- **DB de test vide** : les états peuplés (C24/C31) exigent un seed ou un device avec données réelles. Risque : la "zone connue non testée" (débordement horizontal sur longues convos / gros code / tableaux) reste non couverte si ni seed ni device. Mitigation : seed minimal documenté, sinon cas marqué "device requis".
- **Émulation install ≠ install réelle** : `beforeinstallprompt`/DevTools attestent l'**installabilité déclarative**, pas qu'Android/iOS installent réellement (C16-C19). Hypothèse : les chemins device (C17/C18) restent à confirmer manuellement ; verdicts émulés annotés comme tels.
- **Lecture seule** : l'agent observe et ne corrige pas. Hypothèse : tout écart est remonté comme FAIL avec repro, sans modification du code.
