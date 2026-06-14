# PRD-Test — Audit UX mobile boby ("mobile global")

## 1. Métadonnées

| Champ | Valeur |
|---|---|
| Feature | "mobile global" = PWA installable + cockpit responsive |
| Versions testées | PR #128 (PWA installable) + PR #129 (cockpit responsive) — mergées + déployées sur `https://myboby.org` |
| Produit | boby — cockpit IA personnel, web app React/Vite (`src/web`), shell de prod = `ClaudeShell` (classe CSS `.bclaude`), backend Node |
| Scope de ce document | **Audit UX (mobile)** — évaluation de l'expérience mobile, pas de la conformité fonctionnelle |
| Persona | Bibi, propriétaire, mono-utilisateur, one-handed, iPhone, app installée (standalone) |
| Date | 2026-06-14 |
| Auteur du PRD-test | Test Architect (écrit le PRD ; n'exécute pas) |
| Exécutant | Agent browser/Playwright, **lecture seule sur le code** (observe, ne corrige pas) |
| Dépendances | Instance de TEST isolée (port 8799, jamais la prod 8787) ; Playwright + viewport iPhone 13 (390px) et desktop (≥1280px) ; token frais de session ; Lighthouse/Chrome DevTools (audit PWA installabilité, contraste) |
| Fichiers de référence (ancrage) | `src/web/index.html`, `src/web/public/manifest.webmanifest`, `src/web/public/sw.js`, `src/web/main.tsx`, `src/web/styles/claude.css`, `src/web/components/EditorPanel.tsx`, `src/web/components/claude/ClaudeShell.tsx`, `src/server/app.ts`, `src/server/auth.ts` |

## 2. Objectif

Prouver, par observation reproductible, que boby installé en app sur iPhone offre une expérience mobile **utilisable au pouce et lisible à 390px** : composer/nav atteignables, cibles tactiles assez grandes, bulles et blocs de code lisibles sans débordement non maîtrisé, et parcours d'installation iOS / feedback de mise à jour du SW compréhensibles. On cherche à **localiser les frictions UX** (atteignabilité, taille des cibles, lisibilité, clarté du parcours) et à les classer par impact — pas à valider que les écrans "fonctionnent".

## 3. Périmètre / Hors-périmètre

### Périmètre (ce qui est audité)
- Atteignabilité one-handed du **composer** (`.bclaude__dock` / `.bclaude__dock-inner`) et de la **nav** (hamburger `.bclaude__menu-btn`, tiroir off-canvas `.bclaude__side`, backdrop) au pouce sur 390px.
- **Taille des cibles tactiles** : pills d'agents (`.bclaude .chip`, `height:28px`), boutons icône (`.bclaude__icon-btn`, hamburger), toggles/chips de mode, items de nav (`.bclaude__nav-item`, `.bclaude__conv`).
- **Lisibilité à 390px** : bulles de message (`.bclaude .msg`, `.msg__body` 15px), blocs de code (`.bclaude .codeblock` / `.codeblock__pre` `overflow-x:auto`), code inline, tableaux markdown.
- **Clarté du parcours d'installation iOS** : aucun prompt auto (Safari iOS ne déclenche pas `beforeinstallprompt`) → l'utilisateur doit savoir faire Partager → "Sur l'écran d'accueil" ; titre/icône d'installation (`apple-mobile-web-app-title` = "boby", `apple-touch-icon.png`).
- **Feedback de mise à jour du Service Worker** : `main.tsx` appelle `reg.update()` au boot, le SW fait `skipWaiting()`+`clients.claim()` — perception utilisateur d'une bascule de version (y a-t-il un signal ? un reload silencieux ?).
- **Safe-area iOS** sous l'angle UX : la topbar passe-t-elle visuellement sous l'encoche/Dynamic Island, le composer/terminal sous la barre d'accueil (`env(safe-area-inset-*)` sur `.bclaude`, `.bclaude .cc-terminal`, `.bclaude__side` ≤900px).
- **EditorPanel responsive** (`onglet Éditeur`) sous l'angle lisibilité/atteignabilité une fois empilé à ≤900px.
- **États PEUPLÉS** (zone connue non testée) : longues conversations, gros blocs de code, tableaux larges → débordement horizontal interne perçu par l'utilisateur.

### Hors-périmètre (tout ce qui n'est pas ci-dessus)
- Conformité fonctionnelle PWA (manifest valide, SW enregistré, installabilité technique "verte") — c'est le scope d'un autre PRD (fonctionnel/PWA), pas l'UX. Référencé ici **uniquement** quand l'absence d'installabilité empêche d'évaluer l'UX standalone.
- Sécurité/CSP/auth en tant que telles (sauf en pré-requis d'accès au cockpit, §4).
- Comportement desktop sauf pour la **non-régression** (env()=0 desktop, 3 colonnes EditorPanel desktop).
- Push notifications (contenu/livraison) — testées ailleurs.
- Performance réseau, temps de chargement, scoring Lighthouse autre que le panneau Installabilité.
- Correction du code (l'agent est en lecture seule).

## 4. Pré-requis (environnement, données, accès, état initial)

> **CRITIQUE — instance de TEST ISOLÉE.** Ne JAMAIS taper la prod (port 8787 / `myboby.org`). Le cockpit est derrière un login à token **haché** : l'agent browser ne peut pas entrer seul, il doit POSTer le token frais pour obtenir le cookie de session.

**1. Démarrer le backend de test isolé**
```
HOME=/tmp/boby-mobile-dev/home \
COUNCIL_PORT=8799 \
BOBY_DB_PATH=/tmp/boby-mobile-dev/dev.sqlite \
node src/server/index.ts
```
Au 1er démarrage il crée un token frais dans
`/tmp/boby-mobile-dev/home/.config/council-chat/secrets.json`
(clé `"council-chat:auth-token"`). Le token n'est PAS imprimé en clair (sécu) → le lire dans ce fichier.

**2. Front en dev (itération UI)**
`vite` dev sur le port **5174**, proxy `/api` + `/ws` vers `127.0.0.1:8799`.

**3. Obtenir la session (login programmatique)**
Le login est `POST /api/auth/login` avec `{ "token": "<token>" }` (ancré `src/server/app.ts:657`), qui pose le cookie HttpOnly `hermes_session`. L'agent doit faire ce POST puis réutiliser le cookie dans le contexte Playwright AVANT de naviguer vers le cockpit. Sans cela : écran de login, aucun écran mobile observable.

**4. Browser/Playwright**
- Viewport **iPhone 13 = 390×844** (cas mobile, persona).
- Viewport **desktop ≥1280px** (cas non-régression).
- Émuler `prefers-color-scheme` clair (défaut `.bclaude`) ET sombre (`.bclaude.dark`) pour les cas contraste.

**5. LIMITE safe-area (à documenter dans chaque cas safe-area)**
Chromium émulé NE rend PAS la safe-area iOS réelle (encoche / home indicator). Donc :
- soit **vrai iPhone** (app installée) pour la preuve UX réelle ;
- soit **simulation par injection d'insets fixes** : `page.addStyleTag` posant un `--saf-top`/`padding` non nul sur `.bclaude` / `.cc-terminal` / `.bclaude__side`, OU une feuille forçant `env(safe-area-inset-top)` via `@supports`/variable, pour **prouver que les sélecteurs réagissent** (le contenu se décale du bon offset). Toujours noter "preuve = simulation, pas device réel".

**6. Données**
DB de test **vide** → pour les états PEUPLÉS (C-séries P), soit **seed minimal** (1 conversation longue + 1 message avec gros bloc de code non-wrappable + 1 tableau markdown large), soit marquer le cas **"à exécuter sur device avec données réelles"** dans le rapport.

**État initial attendu** : cockpit accessible (session valide), hero/écran d'accueil affiché, aucune conversation (sauf seed), SW kill-switch (`boby-sw-kill-v7`) déjà passé une fois (sinon le 1er load purge + reload — l'observer comme cas C).

## 5. Matrice de tests

Axes : (étape du flow mobile) × (heuristique Nielsen + règle d'accessibilité). Chaque critère est **falsifiable par une observation unique**. Type : **défaut** (manque mesurable / régression UX) ou **préférence** (amélioration souhaitable).

| # | Étape / Écran | Heuristique / Règle | Friction attendue | Critère observable (acceptation = condition vérifiable) | Type |
|---|---|---|---|---|---|
| **C1** | Accueil cockpit, viewport 390px | Esthétique & minimalisme / pas de débordement | Grille `280px 1fr` non corrigée laisserait ~110px de contenu | À 390px, `.bclaude` est en **colonne unique** (`grid-template-columns: 1fr`, ancré claude.css:1479) ET `document.scrollingElement.scrollWidth ≤ innerWidth + 1` (aucun scroll horizontal de page) | défaut |
| **C2** | Nav — ouverture du tiroir au pouce | Contrôle utilisateur / cible ≥44px | Hamburger trop petit ou trop haut pour le pouce | `.bclaude__menu-btn` est **visible** à ≤900px (claude.css:1501) ; sa bounding box rendue a hauteur ET largeur **≥ 44px** ; un tap dessus ouvre le tiroir (`.bclaude--sideopen`) | défaut |
| **C3** | Nav — tiroir off-canvas ouvert | Visibilité de l'état / feedback | Tiroir sans backdrop → utilisateur perdu sur "comment fermer" | Tiroir ouvert : `.bclaude__side` `transform: none` (visible) ET `.bclaude__side-backdrop` `display:block` cliquable ; un tap sur le backdrop referme le tiroir | défaut |
| **C4** | Nav — items du tiroir | Cible tactile ≥44px / labels | Items `.bclaude__nav-item` / `.bclaude__conv` trop bas (hauteur de ligne) | Chaque item de nav et chaque conversation a une bounding box de hauteur **≥ 44px** (ou marquer "préférence" si 40–44px) ; chaque item a un libellé texte visible (pas icône seule sans label) | défaut |
| **C5** | Composer — atteignabilité au pouce | Atteignabilité / zone d'action basse | Composer trop haut ou masqué par la barre d'accueil | `.bclaude__dock` est ancré bas (`position:absolute; bottom:0`) ; le champ de saisie est dans le **tiers inférieur** de l'écran (centre du textarea à `> 0.66 × innerHeight`) ; `pointer-events:auto` sur `.bclaude__dock-inner` (le dock est cliquable, pas inerte) | défaut |
| **C6** | Composer — pills d'agents | Cible tactile ≥44px | `.bclaude .chip` a `height:28px` → sous 44px, dur à taper one-handed | Bounding box rendue d'une pill `.bclaude .chip` : hauteur mesurée. Si < 44px → **défaut** documenté (28px nominal) ; vérifier aussi qu'au wrap (`flex-wrap:wrap`, claude.css:357) aucune pill n'est clippée hors écran à 390px | défaut |
| **C7** | Composer — toggles / chips de mode | Feedback d'état / contraste | Pill active "texte gris sur fond corail illisible" (régression connue, audit 9-juin) | Pill active `.chip--on` : contraste texte/fond mesuré **≥ 4.5:1** (WCAG AA texte normal) en clair ET en sombre ; l'état actif est distinguable sans la couleur seule (bordure/fond) | défaut |
| **C8** | Bulle de message utilisateur | Lisibilité / longueur de ligne | Bulle `.msg--user` qui déborde à 390px | `.msg__body` rendu : aucun mot/segment ne dépasse la largeur de la colonne (pas de scroll horizontal de la bulle) ; taille de police effective ≥ 15px (claude.css:341) lisible à 390px | défaut |
| **C9** | Bloc de code dans un message | Prévention d'erreur / gestion de l'overflow | Gros bloc → débordement | `.bclaude .codeblock__pre` a `overflow-x:auto` (claude.css:347) : un bloc avec une ligne > largeur écran **scrolle horizontalement DANS le bloc** et ne pousse PAS la page (page `scrollWidth ≤ innerWidth + 1`) | défaut |
| **C10** | Bloc de code — barre d'en-tête | Reconnaissance / cible bouton "copier" | Bouton copier `.codeblock__copy` trop petit au pouce | Le bouton "copier" a une cible tappable **≥ 44px** OU est marqué préférence si 30–44px ; l'en-tête (`.codeblock__head`) reste lisible (langue + copier) sans chevauchement à 390px | préférence |
| **C11** | Topbar — fil d'ariane + recherche | Esthétique / pas de chevauchement | Crumbs + recherche + actions se chevauchent à 390px | À 390px : `.bclaude__stat` masqué (claude.css:1505), `.bclaude__crumb-proj` clampé (max-width:90px, ellipsis), `.bclaude__search` flexible sans déborder ; aucun élément de `.bclaude__top` ne sort de l'écran | défaut |
| **C12** | Installation iOS — découvrabilité | Aide & documentation / pas de prompt auto | iOS Safari ne déclenche pas `beforeinstallprompt` → l'utilisateur ne sait pas installer | Sur Safari iOS, **aucun** prompt d'install auto n'apparaît (attendu) ; évaluer s'il existe une indication in-app vers "Partager → Sur l'écran d'accueil". Critère : si AUCUNE indication n'existe → **défaut UX** (parcours non découvrable) documenté avec reco | défaut |
| **C13** | App installée — identité sur écran d'accueil | Reconnaissance / cohérence | Icône/titre incohérents sur l'écran d'accueil iOS | Après ajout à l'écran d'accueil (device réel) : icône = `apple-touch-icon.png` (180px), titre = "boby" (`apple-mobile-web-app-title`), ouverture en **standalone** (pas de barre Safari). Émulé : vérifier que les balises sont servies dans le HTML rendu | préférence |
| **C14** | App installée — encoche / Dynamic Island | Prévention d'erreur / safe-area | Topbar passe sous l'encoche → boutons inatteignables | Avec insets simulés (§4.5) ou device réel : le haut de `.bclaude` se décale de `env(safe-area-inset-top)` (claude.css:56) ; la topbar et le hamburger restent **entièrement visibles et tappables** sous l'encoche. Preuve = device OU simulation (à étiqueter) | défaut |
| **C15** | App installée — barre d'accueil (home indicator) | Atteignabilité / safe-area bas | Composer/terminal sous la barre d'accueil | Avec insets simulés ou device réel : `.bclaude .cc-terminal` reçoit `padding-bottom: env(safe-area-inset-bottom)` (claude.css:62) ; le composer/terminal n'est pas masqué par la home bar (zone de saisie au-dessus de l'inset). Preuve étiquetée device/simulation | défaut |
| **C16** | Tiroir off-canvas — safe-area | Cohérence / safe-area | Haut du tiroir sous l'encoche | Tiroir ouvert avec insets simulés : `.bclaude__side` reçoit `padding-top`/`padding-bottom` safe-area (claude.css:1490–1491) ; le brand/premier item n'est pas sous l'encoche. Preuve étiquetée | défaut |
| **C17** | Feedback mise à jour SW | Visibilité de l'état du système | `reg.update()` + `skipWaiting()` → bascule silencieuse, l'utilisateur ne sait pas qu'une nouvelle version est active | Au boot avec un SW de version antérieure servi : observer s'il y a un **signal utilisateur** (toast "nouvelle version" / reload visible) OU une bascule totalement silencieuse. Critère : bascule silencieuse sans aucun indice = **défaut UX** (pas de "system status") documenté | défaut |
| **C18** | 1er chargement (kill-switch SW) | Prévention d'erreur / feedback | Script inline `boby-sw-kill-v7` purge + `location.reload()` au 1er load → reload inattendu | Sur un profil neuf (flag `boby-sw-kill-v7` absent) : si des SW/caches existent, un **reload one-shot** se produit ; vérifier qu'il n'y a PAS de boucle de reload (flag posé en localStorage, ancré index.html:32) et que l'expérience perçue reste acceptable (1 flash max) | défaut |
| **C19** | EditorPanel empilé ≤900px — lisibilité | Flexibilité d'usage / pas de chevauchement | Avant #129 : colonnes chevauchées, éditeur central à largeur 0 | À 390px, `.editor-panel` est `flex-direction:column` (claude.css:1524) : tree, éditeur, panneau IA **empilés** ; `.editor-panel__main` a une largeur rendue **> 0** (l'éditeur central n'est plus écrasé) ; aucune colonne ne chevauche une autre | défaut |
| **C20** | EditorPanel empilé — atteignabilité saisie | Atteignabilité / cibles | Textarea instruction IA / boutons hors d'atteinte | Empilé à 390px : le textarea d'édition et le bouton "Demander à l'IA" (`btnPrimary`) sont atteignables par scroll vertical (`.editor-panel` `height:auto`, claude.css:1524–1527) ; le bouton a une cible ≥ 44px OU marqué préférence | préférence |
| **C21** | État PEUPLÉ — conversation longue | Charge cognitive / scroll | Longue liste de messages → perte de repère | (Seed requis, §4.6 — OU "device avec données réelles") Avec ≥ 30 messages : le scroll vertical reste fluide, le composer reste atteignable en bas, aucun débordement horizontal de page (`scrollWidth ≤ innerWidth + 1`) | défaut |
| **C22** | État PEUPLÉ — gros bloc de code | Gestion de l'overflow | Bloc large pousse la page | (Seed requis) Bloc de code de ~200 colonnes sans espaces : scroll horizontal **interne** au `.codeblock__pre` uniquement ; la page ne défile pas horizontalement ; le reste du message reste lisible | défaut |
| **C23** | État PEUPLÉ — tableau markdown large | Gestion de l'overflow | Tableau large déborde sans conteneur scrollable | (Seed requis) Un tableau markdown plus large que 390px : soit il est dans un conteneur **scrollable horizontalement**, soit il déborde la page (`scrollWidth > innerWidth`). Critère : si la page scrolle horizontalement → **défaut** documenté (tableaux non gérés, zone connue non testée) | défaut |
| **C24** | Non-régression desktop ≥1280px | Cohérence / pas d'effet mobile sur desktop | Safe-area ou stacking fuit sur desktop | À 1280px : `env(safe-area-inset-*)` = 0 → aucun padding parasite sur `.bclaude` ; `.editor-panel` en **3 colonnes** (tree 220 / flex / IA 320) ; hamburger `.bclaude__menu-btn` **masqué** (`display:none`, claude.css:1476) ; `.bclaude__sys` visible. Aucune différence visuelle vs avant #128/#129 | défaut |
| **C25** | Focus clavier mobile (saisie composer) | Accessibilité / focus visible & viewport | Clavier virtuel masque le composer / focus invisible | Focus sur le textarea du composer à 390px : `:focus-visible` rend un outline visible (claude.css:131) ; à l'ouverture du clavier virtuel (device réel ou émulation viewport réduite), le champ de saisie reste visible (non masqué par le clavier). Preuve device pour le clavier réel | préférence |

## 6. Exigences de preuve (par cas)

Aucun cas n'est valide sans **preuve reproductible**. Pour CHAQUE cas Cn, l'agent produit :

1. **Screenshot annoté** (PNG) au viewport concerné (390px et/ou 1280px), avec annotation visuelle de l'élément observé (cadre + libellé Cn). Pour les cas safe-area (C14–C16) : étiquette explicite **"device réel"** ou **"simulation insets"**.
2. **Mesure brute** quand le critère est numérique : bounding box (`getBoundingClientRect`), `scrollWidth`/`innerWidth`, ratio de contraste calculé (C7), via snippet Playwright reproductible joint au cas.
3. **Étapes de repro** : commande/URL, viewport, actions (taps), et token/session utilisés (sans exposer le token en clair dans le rapport).
4. **Verdict** : PASS / FAIL **falsifiable** (la condition §5 est vraie/fausse), jamais "ça marche".
5. **Impact** (pour les FAIL et frictions) : `abandon probable` | `ralentissement` | `confusion`.
6. **Reco concrète en une phrase** (l'agent ne corrige pas le code ; il recommande).
7. **Type** : `défaut` ou `préférence`.

Présentation du §6 dans le rapport : **trier par impact décroissant** (abandon probable → ralentissement → confusion), puis **séparer "défaut" de "préférence"** en deux sous-sections. Chaque ligne référence son Cn pour traçabilité.

Artefacts attendus en sortie : un dossier de screenshots nommés `Cn_<viewport>.png`, un tableau récap (Cn | verdict | impact | type | preuve) et les snippets de mesure.

## 7. Critères de sortie (PASS global, mesurable)

Le scope **PASS** si TOUTES les conditions suivantes sont vraies :

- **Couverture** : les 25 cas (C1–C25) ont un verdict + au moins 1 preuve chacun ; aucun cas "sans preuve". Les cas non exécutables sur ce harness (safe-area device-only, états peuplés sans seed, clavier réel) sont **explicitement marqués** "non exécuté — raison" et non comptés comme PASS ni FAIL.
- **Zéro défaut d'impact `abandon probable`** non documenté : tout cas `défaut` d'impact `abandon probable` est soit PASS, soit consigné avec impact + reco (un seul tel défaut ouvert = le scope est **FAIL global** tant qu'il n'est pas tracé/accepté).
- **Non-régression desktop** : C24 PASS (aucun effet mobile/safe-area visible à 1280px, EditorPanel 3 colonnes, hamburger masqué).
- **Pas de débordement horizontal de page** sur les cas à 390px (C1, C9, C11, C21, C22) : `scrollingElement.scrollWidth ≤ innerWidth + 1`. Une seule violation non documentée = FAIL global.
- **Atteignabilité** : composer (C5) et ouverture de nav (C2) PASS au pouce à 390px.
- Chaque FAIL porte une **reco en une phrase** et un **type** (défaut/préférence).

Le rapport conclut par : `PASS global` / `FAIL global` + le compte (PASS / FAIL / non-exécuté) sur 25.

## 8. Risques & hypothèses

- **R1 — safe-area non rendue par Chromium émulé** : C14–C16 (et partie de C25) ne sont pleinement prouvables que sur **vrai iPhone installé**. Mitigation : simulation par injection d'insets (§4.5) prouvant la *réactivité des sélecteurs*, étiquetée "simulation" — ne vaut pas preuve UX réelle de l'encoche.
- **R2 — DB de test vide** : C21–C23 (états peuplés, zone connue non testée) exigent un seed minimal ou un device avec données réelles ; sinon ces cas sont "non exécutés". Risque de **faux PASS** si on conclut sur une UI vide.
- **R3 — kill-switch SW (`boby-sw-kill-v7`)** : sur profil neuf, le 1er load peut purger SW+caches et faire `location.reload()` (index.html), brouillant les premières observations. Hypothèse : exécuter une 1ère navigation "à blanc" pour poser le flag, puis mesurer. C18 cible justement ce comportement.
- **R4 — accès derrière login token haché** : si le POST `/api/auth/login` n'est pas fait avant navigation, l'agent observe l'écran de login, pas le cockpit → tous les cas mobiles deviennent inexécutables. Pré-requis §4.3 bloquant.
- **R5 — feedback SW update (C17)** : hypothèse que la bascule est *silencieuse* (`skipWaiting`+`claim` sans toast). Si vrai, c'est un défaut UX, pas un bug fonctionnel — à classer en `préférence`/`défaut` selon impact perçu, pas à "corriger".
- **R6 — cibles 28px (C6) / sub-44px** : les pills (`height:28px`) et certains boutons icône peuvent être nominalement < 44px ; la zone tappable effective (padding + hit area) peut différer du visuel. Mesurer la **bounding box rendue**, ne pas conclure depuis le CSS nominal seul.
- **R7 — émulation ≠ device** : viewport 390px émulé ne reproduit ni le pixel ratio iOS, ni le clavier virtuel, ni le rubber-banding. Les cas marqués "device" doivent l'être réellement avant un PASS définitif.
- **R8 — différence dev (vite 5174) vs prod (bundle servi)** : la CSP de prod (`src/server/app.ts`) est plus stricte (hash du script inline) ; en dev le hash peut ne pas matcher si le script inline diffère. Vérifier que le `<script>` kill-switch n'est pas bloqué par la CSP dans l'environnement testé (sinon C18 est faussé).
- **H1 — hypothèse persona** : one-handed, pouce droit, iPhone tenu en portrait — l'atteignabilité (C2, C5) est jugée selon la zone basse/centrale ; un usage deux mains relâcherait certains défauts d'atteignabilité (les garder en `préférence` le cas échéant).
