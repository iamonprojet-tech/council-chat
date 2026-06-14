# PRD-test — Chasse de bugs / régression « mobile global » (boby)

## 1. Métadonnées

| Champ | Valeur |
|---|---|
| Feature | « mobile global » de boby (cockpit IA perso, React/Vite, shell `.bclaude` / `ClaudeShell`) |
| Version testée | PR #128 (PWA installable) + PR #129 (cockpit responsive), mergées + déployées |
| Scope de ce PRD | Chasse de bugs / régression — TROUVER et DOCUMENTER des anomalies, ne PAS corriger |
| Date | 2026-06-14 |
| Auteur | Test Architect (rédaction du PRD ; l'exécution est déléguée à un agent en LECTURE SEULE) |
| Produit | web app servie par backend Node sur https://myboby.org ; mono-utilisateur, human-in-the-loop |
| Dépendances de test | Playwright/Chromium (émulation device), instance de TEST isolée (jamais la prod), vrai iPhone OU injection d'insets pour la safe-area iOS |
| Fichiers de prod ancrés | `src/web/index.html`, `src/web/public/manifest.webmanifest`, `src/web/public/sw.js` (`CACHE_NAME="boby-shell-v7"`), `src/web/main.tsx`, `src/web/styles/claude.css` (l.50-62 safe-area, l.1474-1531 mobile + EditorPanel), `src/web/components/EditorPanel.tsx`, `src/server/app.ts` (CSP l.513-514), `src/server/auth.ts` |

## 2. Objectif

On cherche à prouver, par observations reproductibles, que la livraison « mobile global » introduit ou laisse subsister des anomalies de rendu/comportement sous perturbation adversaire — en priorité le **débordement horizontal en états peuplés** (longues conversations, gros blocs de code, tables : DB de test vide = zone non couverte par les devs) et la **mise à jour du Service Worker après deploy** (ancien shell servi depuis `boby-shell-v7`). Chaque cas est numéroté (C1, C2, …) et clos uniquement par une preuve reproductible deux fois, sinon il est classé « à confirmer ».

## 3. Périmètre / Hors-périmètre

### Périmètre (ce qui est testé)
- **Installabilité PWA** (PR #128) : présence/validité du manifest, des icônes, du lien `<link rel="manifest">`, des metas iOS (`apple-mobile-web-app-*`, `viewport-fit=cover`, `theme-color`), enregistrement du SW par `main.tsx`, comportement du kill-switch SW inline de `index.html`, ouverture en mode standalone.
- **Mise à jour du SW après deploy** : un nouveau bundle déployé est-il servi, ou l'ancien shell reste-t-il en cache (`CACHE_NAME` réseau-first) ?
- **Cockpit responsive** (PR #129) : safe-area sur `.bclaude` / `.bclaude .cc-terminal` / `.bclaude__side`, EditorPanel empilé ≤900px, sidebar off-canvas + hamburger, masquage `.bclaude__sys` / `.bclaude__stat` ≤900px.
- **Flows mobiles** sous perturbation adversaire : install PWA, ouverture standalone, navigation off-canvas, chat, éditeur, terminal × entrées vides, double-clic, valeurs hors bornes, réseau lent, retour arrière, refresh en plein flow, rotation portrait/paysage, clavier virtuel ouvert.
- **États peuplés** (zone à risque explicite) : débordement horizontal interne sur longues convos, gros blocs de code, tables — via seed minimal OU device à données réelles.
- **Non-régression desktop** (≥1280px) : la safe-area `env()=0` ne doit produire aucun effet visible ; EditorPanel reste 3 colonnes.

### Hors-périmètre (tout ce qui n'est pas listé ci-dessus, notamment)
- Toute CORRECTION de code (l'agent est en lecture seule, il observe).
- Logique métier serveur non liée au rendu mobile (relais LLM, work orders, gateway, council, moteur).
- Web Push réel (envoi/réception de notifications push), au-delà du fait que les handlers `push`/`notificationclick` sont présents dans `sw.js`.
- Sécurité auth au-delà du strict nécessaire pour entrer dans l'instance de test (le hardening auth a son propre audit).
- Performance/Lighthouse chiffré, accessibilité WCAG complète, i18n, navigateurs hors Chromium/Safari.
- Génération réelle des icônes PNG (design) — on vérifie leur présence/référencement, pas leur esthétique.
- Prod 8787 / `myboby.org` en écriture : interdit (cf. §4).

## 4. Pré-requis (environnement, données, accès, état initial)

> **CRITIQUE.** Le cockpit est derrière un login à token HACHÉ ; l'agent browser ne peut pas entrer seul. Ne JAMAIS taper la prod (port 8787 / `myboby.org`).

### Instance de TEST isolée (obligatoire)
```
HOME=/tmp/boby-mobile-dev/home \
COUNCIL_PORT=8799 \
BOBY_DB_PATH=/tmp/boby-mobile-dev/dev.sqlite \
node src/server/index.ts
```
- Au 1er démarrage, un token frais est créé dans `/tmp/boby-mobile-dev/home/.config/council-chat/secrets.json`, clé `"council-chat:auth-token"`. Récupérer ce token pour authentifier le browser (cookie de session HttpOnly + SameSite=Strict après login ; cf. `src/server/auth.ts`).
- Itération front : `vite` dev sur port **5174**, proxy `/api` + `/ws` vers `127.0.0.1:8799`.
- **Note de fidélité** : `src/web/main.tsx` n'enregistre PAS le SW si `location.protocol === "http:"` (sauf branche localhost qui register en silence). Les cas PWA/SW exigeant HTTPS + standalone doivent donc être exécutés sur un build servi en HTTPS (ou via le bypass localhost documenté), PAS sur le dev Vite http simple — à documenter par cas.

### Browser / Playwright
- Viewport mobile : **iPhone 13 = 390×844** (portrait) et son équivalent paysage (844×390).
- Viewport desktop non-régression : **≥1280px** (ex. 1440×900).
- Les cas « rotation » alternent les deux orientations sur le même contexte.

### LIMITES à documenter dans chaque preuve concernée
- **Chromium émulé NE rend PAS la safe-area iOS réelle** (encoche / Dynamic Island / home indicator). Ces cas exigent soit un **vrai iPhone** (app installée standalone), soit une **simulation par injection d'insets fixes** via `page.addStyleTag` qui force `env(safe-area-inset-*)` (ou applique un padding fixe sur `.bclaude` / `.bclaude .cc-terminal` / `.bclaude__side`) pour PROUVER que les sélecteurs réagissent. Une preuve « safe-area OK » sur Chromium nu sans device/injection est INVALIDE.
- **DB de test vide** : pour les états peuplés, prévoir un seed minimal (1 conversation longue + 1 message contenant un bloc de code à lignes très longues + 1 table large) OU marquer le cas « à exécuter sur device avec données réelles ».

### État initial attendu (baseline avant chaque run)
- `secrets.json` présent, instance répond sur 8799, login réussi, shell `.bclaude` monté (`#root` non vide).
- Pour les cas SW : partir d'un cache vierge (premier load) puis d'un cache pré-rempli (second load) selon le cas.

## 5. Matrice de tests

> Colonnes : `#` | `Flow` | `Perturbation` | `Attendu` | `Critère d'acceptation FALSIFIABLE (anomalie / condition d'échec observable)`.
> Sévérités : **bloquant** / **majeur** / **mineur** / **cosmétique**. Chaque critère est vérifiable par une observation unique.

### 5.1 — Installabilité PWA & metas (PR #128)

| # | Flow | Perturbation | Attendu | Critère d'acceptation falsifiable (anomalie / condition d'échec) |
|---|---|---|---|---|
| C1 | Install PWA | Charge initiale HTTPS, DevTools → Application → Manifest | `<link rel="manifest" href="/manifest.webmanifest">` (index.html l.45) chargé sans erreur, `display:standalone`, `theme_color #c96442`, `background_color #f3ead9` | ÉCHEC si le panneau Manifest liste une erreur, OU si `display`/`theme_color`/`background_color` ne correspondent pas exactement à `manifest.webmanifest`. **majeur** |
| C2 | Install PWA | Audit des 3 icônes du manifest | 192 (any), 512 (any), 512-maskable (maskable) résolvent en 200 et chargent | ÉCHEC si une des URLs `/icon-192.png` `/icon-512.png` `/icon-512-maskable.png` renvoie ≠200 ou image cassée dans le panneau Manifest. **majeur** |
| C3 | Install PWA | Comparaison binaire `icon-512.png` vs `icon-512-maskable.png` | Le maskable a une marge de sécurité (safe zone) distincte du « any » | ÉCHEC (anomalie attendue à confirmer) si les deux fichiers sont IDENTIQUES : sur disque `icon-512.png` et `icon-512-maskable.png` font tous deux 10338 octets → même image → la version maskable risque d'être rognée par le masque OS. Preuve = hash/diff des deux octets. **mineur** |
| C4 | Install PWA | Bouton « Installer » Chrome/Edge desktop | Le navigateur expose l'action Installer (PWA installable) | ÉCHEC si aucun bouton/menu Installer n'apparaît après les critères PWA remplis (manifest + SW + HTTPS). Documenter la raison Lighthouse/DevTools si absent. **majeur** |
| C5 | Install PWA iOS | Safari iOS → Partager → Sur l'écran d'accueil | Icône `apple-touch-icon.png` (180) + titre « boby » (`apple-mobile-web-app-title`) utilisés | ÉCHEC si l'icône d'écran d'accueil n'est pas l'apple-touch-icon OU le nom ≠ « boby ». Exige vrai device iOS. **mineur** |
| C6 | Ouverture standalone | Lancer l'app installée | Démarre en `standalone` (pas la chrome navigateur), `display-mode:standalone` actif | ÉCHEC si `window.matchMedia('(display-mode: standalone)').matches` est `false` après lancement depuis l'écran d'accueil. **majeur** |
| C7 | Metas iOS | Lire `index.html` chargé | `viewport-fit=cover`, `apple-mobile-web-app-capable=yes`, status-bar `black-translucent`, `<meta theme-color #c96442>` présents | ÉCHEC si une de ces metas (index.html l.5-7, l.50) est absente du DOM rendu. **majeur** |

### 5.2 — Service Worker : enregistrement, cache, update après deploy (PR #128 — ZONE À RISQUE)

| # | Flow | Perturbation | Attendu | Critère d'acceptation falsifiable (anomalie / condition d'échec) |
|---|---|---|---|---|
| C8 | Enregistrement SW | Charge HTTPS, DevTools → Application → Service Workers | `sw.js` enregistré scope `/` par `main.tsx` (l.43-44), `activated` | ÉCHEC si aucun SW n'est `activated` après load, OU si la console montre « Service Worker registration failed ». **majeur** |
| C9 | Kill-switch SW | Recharge après un SW déjà présent | Le script inline (index.html l.9-40) purge l'ancien SW + caches UNE fois (flag `boby-sw-kill-v7` en localStorage), recharge si besoin | ÉCHEC si à CHAQUE reload le SW se désenregistre/recharge (flag non posé) — boucle de reload OU push subscription invalidée. Preuve = valeur de `localStorage['boby-sw-kill-v7']` après 1er reload = `"done"` et pas de 2e reload. **majeur** |
| C10 | Update après deploy | Modifier le shell servi puis recharger (simuler deploy), SW déjà actif | Stratégie réseau-first (`sw.js` l.58-67) sert la nouvelle réponse 200 et met à jour le cache | ÉCHEC (anomalie attendue) si après « deploy » l'ANCIEN shell reste affiché : réseau coupé → `caches.match` sert `boby-shell-v7` périmé ; OU `reg.update()` (main.tsx l.47) ne récupère pas le nouveau `sw.js`. Preuve = contenu servi vs contenu déployé. **majeur** |
| C11 | Update SW + offline | DevTools → Network « Offline », recharger | `/` (shell precached, sw.js l.19-27) sert depuis cache ; `/api/*` et `/ws` NON interceptés (toujours réseau) | ÉCHEC si offline le SW intercepte/échoue sur `/api/` ou `/ws` (sw.js l.49-57 doit `return` avant respondWith), OU si le shell ne s'affiche pas du tout offline. **majeur** |
| C12 | Bump de cache | Comparer `CACHE_NAME` (`boby-shell-v7`) et flag kill (`boby-sw-kill-v7`) après navigations multiples | L'`activate` (sw.js l.36-45) supprime les caches ≠ `boby-shell-v7` | ÉCHEC si des caches d'anciennes versions (`boby-shell-v*`) survivent dans `caches.keys()` après activation. **mineur** |

### 5.3 — Safe-area iOS (PR #129) — exige device réel OU injection d'insets

| # | Flow | Perturbation | Attendu | Critère d'acceptation falsifiable (anomalie / condition d'échec) |
|---|---|---|---|---|
| C13 | Standalone + encoche | App installée iPhone à encoche (portrait) | La topbar `.bclaude__top` ne passe pas sous l'encoche : `.bclaude` reçoit `padding-top: env(safe-area-inset-top)` (claude.css l.55-60) | ÉCHEC si le contenu haut du shell est masqué par l'encoche/Dynamic Island. Sur Chromium : injecter inset top fixe via `page.addStyleTag` et vérifier que `padding-top` calculé de `.bclaude` > 0. **majeur** (cosmétique→majeur si interaction bloquée) |
| C14 | Terminal + home indicator | App installée, terminal ouvert (portrait) | `.bclaude .cc-terminal` (position:fixed) reçoit `padding-bottom: env(safe-area-inset-bottom)` (claude.css l.62) → composer/terminal au-dessus de la barre d'accueil | ÉCHEC si la zone de saisie terminal est sous le home indicator. Sur Chromium : injecter inset bottom et vérifier `padding-bottom` calculé de `.bclaude .cc-terminal` > 0. **majeur** |
| C15 | Sidebar off-canvas + encoche | App installée, sidebar ouverte (≤900px) | `.bclaude__side` (tiroir fixe) reçoit `padding-top`/`padding-bottom: env(...)` (claude.css l.1490-1491) | ÉCHEC si l'en-tête de la sidebar passe sous l'encoche, OU si le bas du tiroir passe sous le home indicator. **majeur** |
| C16 | Non-régression desktop | Desktop ≥1280px, aucun device à encoche | `env(safe-area-inset-*)=0` → aucun padding ajouté par les règles safe-area | ÉCHEC si un padding parasite apparaît sur `.bclaude` / `.cc-terminal` en desktop (computed padding ≠ valeur attendue hors safe-area). **mineur** |
| C17 | Terminal bottom override | App installée, terminal fixe | `.bclaude .cc-terminal` force `bottom:0` (claude.css l.1085) au lieu du `bottom:22px` de base (`styles.css` l.3082) | ÉCHEC si le terminal est décollé du bas de 22px en mode `.bclaude` (override non appliqué) — fenêtre/gap visible sous le terminal. **mineur** |

### 5.4 — EditorPanel responsive (PR #129)

| # | Flow | Perturbation | Attendu | Critère d'acceptation falsifiable (anomalie / condition d'échec) |
|---|---|---|---|---|
| C18 | Éditeur desktop | ≥1280px, onglet Éditeur ouvert | 3 colonnes : tree 220px / éditeur flex (`min-width:0`) / IA 320px (claude.css l.1519-1522) | ÉCHEC si les colonnes se chevauchent OU si l'éditeur central a une largeur rendue de 0 (régression d'avant #129). Preuve = `getBoundingClientRect().width` des 3 colonnes. **majeur** |
| C19 | Éditeur mobile | 390px, onglet Éditeur | Colonnes EMPILÉES : `.editor-panel{flex-direction:column}` (l.1524), tree `max-height:28vh`, main `min-height:55vh`, AI pleine largeur (l.1528-1530) | ÉCHEC si à 390px l'éditeur central tombe à largeur 0 OU si les 3 zones restent côte à côte (chevauchement). Preuve = `flex-direction` calculé = `column` ET les 3 zones empilées verticalement. **majeur** |
| C20 | Éditeur mobile hauteur | 390px, panel `--full`, contenu long dans l'éditeur | Le stacking grandit avec le contenu : `.bclaude__panel-wrap--full > .editor-panel { height:auto !important }` (l.1527) bat le `height:100%` clampant | ÉCHEC si la hauteur de `.editor-panel` reste clampée à 100% du wrap (contenu coupé/inscrollable) au lieu de `auto`. **majeur** |
| C21 | Éditeur — ligne longue | 390px, ouvrir un fichier avec une ligne > viewport | Le `CodeEditor` (`whiteSpace:"pre"`, `wrap="off"`, EditorPanel l.87/195) scrolle horizontalement DANS l'éditeur, sans pousser le shell | ÉCHEC si une ligne longue provoque un scroll horizontal du SHELL `.bclaude` entier (et non du seul éditeur). Preuve = `document.scrollingElement.scrollWidth` vs `clientWidth`. **majeur** |
| C22 | Éditeur — entrée vide | 390px, clic « Demander à l'IA » sans instruction | Bouton désactivé (`disabled={aiBusy || !aiInstruction.trim()}`, l.324) → aucun appel | ÉCHEC si un POST `/api/editor/ai-edit` part avec instruction vide. Preuve = onglet Network sans requête. **mineur** |
| C23 | Éditeur — double-clic Sauver | 390px, fichier dirty, double-tap rapide « Sauver » | `save()` envoie au plus 1 POST utile ; bouton `disabled={!openPath || !dirty}` (l.308) passe non-dirty après succès | ÉCHEC si 2 POST `/api/editor/file` identiques partent (pas de garde anti-double-soumission). Preuve = 2 requêtes dans Network. **mineur** (à confirmer) |

### 5.5 — Shell mobile : off-canvas, chat, terminal, perturbations (existant + PR #129)

| # | Flow | Perturbation | Attendu | Critère d'acceptation falsifiable (anomalie / condition d'échec) |
|---|---|---|---|---|
| C24 | Navigation off-canvas | 390px, tap hamburger `.bclaude__menu-btn` | Hamburger visible ≤900px (l.1501) ; tap ouvre `.bclaude--sideopen` → `.bclaude__side` `transform:none` (l.1493) + backdrop visible (l.1499) | ÉCHEC si le hamburger est masqué à 390px, OU si le tap n'ouvre pas le tiroir, OU si le backdrop n'apparaît pas. **majeur** |
| C25 | Off-canvas — double-tap | 390px, double-tap rapide hamburger | Toggle déterministe (ouvre puis ferme), état final cohérent | ÉCHEC si l'état final est incohérent (tiroir semi-ouvert, backdrop orphelin, classe `--sideopen` désynchronisée). Preuve = présence/absence de `.bclaude--sideopen` après la séquence. **mineur** |
| C26 | Off-canvas — backdrop | 390px, tiroir ouvert, tap sur backdrop | Le backdrop (`.bclaude__side-backdrop`, l.1494-1499) ferme le tiroir | ÉCHEC si taper le backdrop ne ferme pas le tiroir, OU si le backdrop ne couvre pas tout l'écran (`inset:0`). **mineur** |
| C27 | Topbar compacte | 390px | `.bclaude__sys` masqué (l.1481), `.bclaude__stat` masqué (l.1505), `.bclaude__crumb-proj max-width:90px` (l.1506) | ÉCHEC si le panneau système ou les stats restent visibles à 390px (régression layout serré). **mineur** |
| C28 | Grille mono-colonne | 390px | `.bclaude` et `.bclaude--sys` passent à `grid-template-columns:1fr` (l.1479) → contenu pleine largeur | ÉCHEC si la grille reste `280px 1fr 332px` à 390px (contenu écrasé ~110px, le bug d'origine du commentaire l.1475). Preuve = `grid-template-columns` calculé. **bloquant** |
| C29 | Chat — message long sans espace | 390px, envoyer/afficher un mot/URL très long sans espace | Le mot casse ou scrolle dans la bulle, pas de débordement du shell | ÉCHEC (zone à risque) si un long token provoque un scroll horizontal du shell ou déborde la colonne chat. Preuve = `scrollWidth > clientWidth` sur `.bclaude`. **majeur** |
| C30 | Chat — gros bloc de code | 390px, message avec bloc de code à lignes très longues | `.bclaude .codeblock__pre` scrolle en `overflow-x:auto` (l.347) DANS le bloc | ÉCHEC (zone à risque) si le bloc de code pousse la largeur du shell au lieu de scroller en interne. Preuve = comparaison `scrollWidth` bloc vs shell. **majeur** |
| C31 | Chat — table large | 390px, message contenant une table HTML large | La table scrolle horizontalement dans un conteneur, le shell ne déborde pas | ÉCHEC (zone à risque) si la table élargit le shell `.bclaude` (overflow horizontal global). Preuve = `scrollWidth` shell > viewport. **majeur** |
| C32 | Terminal mobile | 390px, ouvrir le terminal | `.bclaude .cc-terminal{left:0}` ≤900px (l.1503) → pleine largeur (pas calé sur la sidebar desktop) | ÉCHEC si le terminal démarre à `left:280px` à 390px (décalé hors écran à droite). Preuve = `getBoundingClientRect().left` du terminal ≈ 0. **majeur** |
| C33 | Chat — refresh en plein flow | 390px, envoyer un message puis refresh pendant la réponse en streaming | Au reload, l'app remonte proprement (login session valide), pas de demi-état | ÉCHEC si après refresh l'app reste blanche (ErrorBoundary fallback `label="app"`, main.tsx l.22) OU si un message à moitié streamé corrompt l'affichage. **majeur** |
| C34 | Chat — réseau lent | 390px, throttle « Slow 3G », envoyer un message | Indicateur d'attente, pas de double-envoi, pas de freeze | ÉCHEC si en réseau lent un double-tap d'envoi crée 2 messages, OU si l'UI fige sans retour. Preuve = nb de requêtes vs nb d'actions. **mineur** |
| C35 | Rotation portrait↔paysage | 390×844 → 844×390 (même contexte), shell + chat ouverts | Reflow propre, pas de débordement, off-canvas et grille recalculés (844px > 900px ? non → reste mobile) | ÉCHEC si après rotation le layout reste figé sur l'ancienne orientation OU déborde horizontalement. Note : 844px reste ≤900 → toujours mode mobile. Preuve = `scrollWidth`/`grid-template-columns` après rotation. **mineur** |
| C36 | Clavier virtuel | 390px, focus composer/textarea, clavier ouvert | Le composer reste visible au-dessus du clavier ; pas de zone morte sous le clavier | ÉCHEC si le composer/terminal est masqué par le clavier virtuel OU si un gap (visualViewport vs layout viewport) laisse une bande vide. Exige device réel. **majeur** |
| C37 | Retour arrière (back) | 390px, ouvrir tiroir/onglet puis bouton « Précédent » navigateur | Comportement déterministe (route hash main.tsx l.32-36) | ÉCHEC si « back » sort de l'app de façon inattendue OU laisse le tiroir/onglet dans un état incohérent (le shell n'utilise pas d'history pour l'off-canvas → à confirmer). Preuve = état du DOM après back. **mineur** (à confirmer) |
| C38 | Valeurs hors bornes | 390px, viewport extrême 280px de large | Le shell reste utilisable, contenu accessible | ÉCHEC si à 280px un débordement horizontal global apparaît ou un contrôle devient inatteignable. Preuve = `scrollWidth > clientWidth` sur `.bclaude`. **mineur** |

### 5.6 — CSP & cohérence prod (PR #128 — non-régression sécurité du rendu)

| # | Flow | Perturbation | Attendu | Critère d'acceptation falsifiable (anomalie / condition d'échec) |
|---|---|---|---|---|
| C39 | CSP script inline | Charger l'app, observer la console | Le `<script>` kill-switch inline (index.html l.9-40) est autorisé par le hash `sha256-yByn3upImwbec4fUkXA7dRZiLYHrDisBxBCHq4kYG5A=` (app.ts l.514) | ÉCHEC si la console montre une violation CSP « refused to execute inline script » (le script inline a changé sans recalcul du hash) → kill-switch SW NE TOURNE PAS. **bloquant** |
| C40 | CSP manifest/worker/img | Charger l'app | `default-src 'self'` couvre `worker-src`/`manifest-src` ; `img-src 'self' data: blob: https:` couvre icônes (app.ts l.514) | ÉCHEC si la console montre une violation CSP au chargement du manifest, du SW, ou d'une icône. Preuve = absence de violation `worker-src`/`manifest-src`/`img-src` en console. **majeur** |
| C41 | Doc vs code (auth) | Croiser pré-requis et `auth.ts` | Le token est lisible là où l'exécutant le cherche | À CONFIRMER : le PRD/pré-requis dit token dans `secrets.json` (clé `council-chat:auth-token`), mais `auth.ts` (l.2) commente « Keychain macOS ». Vérifier que sur ce host Linux le token est bien matérialisé dans `secrets.json` au 1er run. Anomalie si l'agent ne trouve pas le token au chemin documenté → blocage d'exécution. **majeur** |

## 6. Exigences de preuve (par cas)

Aucun cas n'est clos sans preuve. Pour CHAQUE cas Cn, l'agent (lecture seule) produit :

1. **Repro minimale 100%** : étapes NUMÉROTÉES, déterministes, rejouables (URL/port, viewport, device, actions). Règle : **repro vérifiée DEUX FOIS**, sinon le cas est classé **« à confirmer »** (pas de ticket).
2. **Capture** : screenshot (ou courte vidéo pour les flows animés : off-canvas, rotation, clavier, streaming). Annoter la zone d'anomalie.
3. **Log console** : copie des erreurs/avertissements pertinents (violations CSP, registration SW, exceptions React/ErrorBoundary).
4. **Payload réseau** (si applicable) : requêtes/réponses concernées (ex. C10/C11 `/`, C22/C23 `/api/editor/*`, C34 envoi message) — méthode, URL, statut, nombre d'occurrences.
5. **Mesure DOM/CSS** quand le critère l'exige : valeur de `getComputedStyle` (`grid-template-columns`, `padding-*`, `flex-direction`), `getBoundingClientRect()`, `scrollWidth` vs `clientWidth`, `matchMedia('(display-mode: standalone)')`, `localStorage['boby-sw-kill-v7']`, contenu de `caches.keys()`.
6. **Environnement** : navigateur + version, device/émulation (réel iPhone vs Chromium + injection d'insets — préciser lequel, OBLIGATOIRE pour C13-C17 et C36), viewport, état des données (DB vide vs seed minimal vs device réel), build HTTP dev vs HTTPS standalone.
7. **Classement** : sévérité (**bloquant / majeur / mineur / cosmétique**) + statut (**confirmé** / **à confirmer**).

Mention spéciale obligatoire :
- **safe-area (C13-C17, C36)** : indiquer explicitement « device réel » OU « Chromium + injection d'insets via addStyleTag » ; une preuve safe-area sur Chromium nu sans device/injection est REJETÉE.
- **états peuplés (C20, C21, C29, C30, C31)** : joindre le seed utilisé OU marquer « à exécuter sur device avec données réelles ».

## 7. Critères de sortie (PASS global mesurable)

Le run est **PASS** si et seulement si TOUTES les conditions suivantes sont vraies :

1. **Couverture** : les 41 cas C1–C41 ont un statut final (**confirmé** ou **à confirmer** documenté), 0 cas « non exécuté » sans justification (ex. « device iOS indisponible » est une justification valide pour C5/C6/C13-C17/C36, qui passent alors « bloqué-device »).
2. **Traçabilité preuves** : 100% des cas exécutés ont les artefacts §6 requis ; tout cas sans repro vérifiée deux fois est classé « à confirmer » (jamais ouvert comme ticket ferme).
3. **Anti-régression desktop dur** : C16 et C18 sont **confirmés sans anomalie** (la safe-area n'altère pas le desktop ; l'éditeur 3 colonnes n'est pas régressé). Une anomalie sur C16 ou C18 = **FAIL global** (la livraison casserait l'existant desktop).
4. **Gardes critiques** : C28 (mono-colonne ≤900px), C39 (script inline autorisé par CSP) et C32 (terminal pleine largeur mobile) sont **confirmés sans anomalie**. Une anomalie **bloquante** sur l'un = **FAIL global**.
5. **Rapport zone à risque** : les 5 cas états peuplés (C20, C21, C29, C30, C31) et les 5 cas SW/update (C8–C12) ont une conclusion explicite (anomalie trouvée OU non reproduite avec preuve), pas de « non testé » silencieux.
6. **Inventaire des anomalies** : liste numérotée (par Cn) des anomalies trouvées avec sévérité ; aucune anomalie sans repro associée.

Sinon : **FAIL**, avec la liste des cas manquants/non prouvés et la raison.

## 8. Risques & hypothèses

**Hypothèses**
- H1 — L'instance de test isolée (port 8799, `BOBY_DB_PATH` jetable) reflète fidèlement le code de prod mergé (#128 + #129) ; le front testé est bien le bundle issu de `src/web`.
- H2 — Le token frais est matérialisé dans `secrets.json` au 1er démarrage sur ce host (à valider en C41 ; le code `auth.ts` parle de Keychain macOS).
- H3 — Sur un build HTTPS local/standalone, le SW s'enregistre comme en prod (en dev Vite http, `main.tsx` register en silence et la subscription échoue → fidélité partielle).
- H4 — Le seed minimal (longue convo + gros bloc de code + table large) est représentatif des états réels qui débordent.

**Risques d'exécution / de validité**
- R1 — **Safe-area non rendue par Chromium** : risque de faux PASS/faux FAIL sur C13-C17/C36 si l'exécutant n'utilise ni device réel ni injection d'insets. Mitigation : mention obligatoire §6 + rejet des preuves Chromium nu.
- R2 — **DB vide = angle mort** : la zone à risque (débordement états peuplés) est précisément non couverte par les devs ; sans seed/device réel, C20/C21/C29/C30/C31 restent « à confirmer ».
- R3 — **Cache SW persistant** : le kill-switch (flag `boby-sw-kill-v7`) et `CACHE_NAME boby-shell-v7` peuvent faire servir un ancien shell entre deux runs → faux positifs « régression ». Mitigation : partir d'un cache vierge documenté, vider entre cas SW.
- R4 — **Hash CSP fragile** : tout changement du script inline d'`index.html` invalide le hash d'`app.ts` (C39) → le kill-switch ne tourne plus silencieusement ; à re-vérifier à chaque deploy front.
- R5 — **Dev http vs prod https** : les cas PWA/SW exécutés par erreur sur le dev Vite http (où le SW ne s'enregistre pas comme attendu) donneraient des conclusions non transposables ; chaque cas SW/PWA doit déclarer son protocole.
- R6 — **Émulation rotation/clavier** : `visualViewport`/clavier virtuel et orientation ne sont pas pleinement fidèles en émulation desktop → C35/C36 fiables surtout sur device réel.
- R7 — **Lecture seule** : l'agent ne corrige pas ; un blocage d'environnement (token introuvable, instance qui ne démarre pas) doit être REMONTÉ comme obstacle, pas contourné en tapant la prod.
- R8 — **Icônes 512 identiques** (C3) : observation disque (10338 octets pour `icon-512.png` ET `icon-512-maskable.png`) → soupçon de maskable non distinct ; à confirmer par diff binaire avant de conclure.
