# Audit UX mobile — boby (PWA #128 + cockpit responsive #129)

**Persona** : Bibi, propriétaire, one-handed, iPhone, app installée (standalone).
**Cible** : instance de TEST isolée `http://127.0.0.1:8799` (jamais la prod 8787/myboby.org). Bundle servi = `dist/web` réel (vérifié : `/assets/index-CbISva4F.js`, manifest+sw.js+apple-touch-icon en HTTP 200).
**Viewports** : mobile 390×844 (UA iPhone 13, isMobile+hasTouch), desktop 1280×900.
**Grille** : heuristiques Nielsen + accessibilité (contraste WCAG, focus clavier, cibles ≥44px, labels).
**Méthode** : login programmatique réel, mesures `getBoundingClientRect` / `scrollWidth` / contraste calculé pixel-canvas, screenshots horodatés. Cas safe-area = SIMULATION par injection d'insets (Chromium ne rend pas l'encoche iOS réelle). Cas peuplés = SEED par injection DOM avec les classes réelles (`.msg`, `.codeblock__pre`, `table`) sous la feuille de style chargée.

---

## Récap par cas (traçabilité C1–C25)

| Cn | Écran | Verdict | Impact | Type | Preuve |
|---|---|---|---|---|---|
| C1 | Accueil 390px, colonne unique | PASS | — | défaut | grid `1fr` (390px), scrollWidth 390 = innerWidth ; `/tmp/boby-qa/shots/C1_390.png` |
| C2 | Hamburger ouvre tiroir | PASS (ouvre) / **FAIL cible** | ralentissement | défaut | box **32×32px** (<44), padding 0 ; `/tmp/boby-qa/shots/C2_390_hamburger.png` |
| C3 | Tiroir off-canvas + backdrop | PASS | — | défaut | `transform:none`, backdrop `display:block`, tap droite referme ; `/tmp/boby-qa/shots/C2_C3_390_draweropen.png` |
| C4 | Items de nav | **FAIL cible** | ralentissement | défaut | 12 items **34px** de haut (<44 et <40) ; tous libellés texte ; `/tmp/boby-qa/shots/C2_C3_390_draweropen.png` |
| C5 | Composer atteignable | PASS | — | défaut | textarea centre à ratio **0.85** (tiers bas), `pointer-events:auto` ; `/tmp/boby-qa/smoke/login_iphone13.png` |
| C6 | Pills d'agents | **FAIL cible** | ralentissement | défaut | `.chip` **28px** de haut (<44), non clippée ; `/tmp/boby-qa/shots/C6_390_chip.png` |
| C7 | Chip mode actif — contraste | PASS | — | défaut | clair **5.32:1**, sombre **6.19:1** (≥4.5), état = bordure corail + tint (pas couleur seule). Régression 9-juin "gris sur corail" **absente** ; `/tmp/boby-qa/shots/C7_390_chip_dark.png` |
| C8 | Bulle utilisateur | PASS | — | défaut | font **15px**, body 272px, 0 overflow X, dans viewport ; (SEED) |
| C9 | Bloc de code | PASS | — | défaut | `overflow-x:auto`, scroll **interne** (2004 vs 302), page 390=390 ; `/tmp/boby-qa/shots/C9_C22_390_codeblock_SEED.png` |
| C10 | Bouton copier | PASS | confusion | préférence | **54×24px** (<44 → préférence), en-tête sans chevauchement ; `/tmp/boby-qa/shots/C9_C22_390_codeblock_SEED.png` |
| C11 | Topbar 390px | PASS | — | défaut | stat `display:none`, crumb `max-width:90px` ellipsis, 0 enfant hors écran ; `/tmp/boby-qa/shots/C11_390_topbar.png` |
| C12 | Découvrabilité install iOS | **FAIL** | abandon probable | défaut | aucune indication in-app ("Sur l'écran d'accueil"/"Partager"), pas de handler `beforeinstallprompt` ; "Partager" du bundle = "Partager les pensées entre IAs" (hors sujet) |
| C13 | Identité écran d'accueil | PASS (émulé) | — | préférence | balises servies : `apple-mobile-web-app-title="boby"`, `apple-touch-icon.png` (200), capable, theme-color ; rendu standalone = device requis |
| C14 | Encoche / safe-area haut | PASS (SIMULATION) | — | défaut | shell `padding-top` réagit (47px), topbar→top 47, hamburger top 59 visible ; `/tmp/boby-qa/shots/C14_390_safearea_top_SIM.png` |
| C15 | Home indicator / safe-area bas | PASS (SIMULATION) | — | défaut | shell `padding-bottom` 34, `.cc-terminal padding-bottom` **34px** réagit |
| C16 | Tiroir safe-area | PASS (SIMULATION) | — | défaut | `.bclaude__side` padding-top 47 / bottom 34, 1er item à top 47 ; `/tmp/boby-qa/shots/C16_390_safearea_drawer_SIM.png` |
| C17 | Feedback maj SW | **FAIL (silencieux)** | confusion | défaut | bundle : `register`+`reg.update()` mais **aucun** `updatefound`/`controllerchange`/toast ; sw.js fait `skipWaiting()`+`clients.claim()` → bascule muette |
| C18 | 1er chargement (kill-switch) | PASS | — | défaut | inline `boby-sw-kill-v7`+`location.reload` ; profil neuf = **1 seul load**, flag→"done", pas de boucle |
| C19 | EditorPanel empilé ≤900px | PASS | — | défaut | `flex-direction:column`, main **390px** (>0), tree/main adjacents (151=151, 0 chevauchement), 0 overflow ; `/tmp/boby-qa/shots/C19_390_editor.png` |
| C20 | EditorPanel saisie atteignable | PASS | ralentissement | préférence | textarea + bouton "Demander à l'IA" **41px** (<44 → préférence) mais **full-width** ; scroll vertical OK |
| C21 | Conversation longue (SEED) | PASS | — | défaut | 63 messages, page 390=390, composer atteignable |
| C22 | Gros bloc de code (SEED) | PASS | — | défaut | identique C9 : scroll interne, page sans overflow X ; `/tmp/boby-qa/shots/C9_C22_390_codeblock_SEED.png` |
| C23 | Tableau markdown large (SEED) | **FAIL** | confusion | défaut | table **comprimée à 304px** : ni conteneur scrollable ni overflow page → colonnes écrasées (1 caractère par ligne) ; `/tmp/boby-qa/shots/C23_390_table_SEED.png` |
| C24 | Non-régression desktop ≥1280px | PASS | — | défaut | shell padding 0, hamburger `display:none`, `.bclaude__sys` visible, EditorPanel **3 col** (220/460/320) ; `/tmp/boby-qa/shots/C24_1280_editor.png` |
| C25 | Focus clavier composer | PASS (focus-visible) / clavier réel non exécuté | ralentissement | préférence | Tab → outline `:focus-visible` solide corail 1.5px ; masquage par clavier virtuel = **device requis** ; `/tmp/boby-qa/shots/C25_390_focus.png` |

**Compte** : 19 PASS · 5 FAIL (C2-cible, C4, C6, C12, C17, C23 — note : C2 ouvre le tiroir mais sa cible échoue) · partiels device-only marqués (C13 rendu, C25 clavier).

---

## §6 — Frictions triées par impact décroissant

### A. DÉFAUTS

#### Impact : abandon probable

**[C12] Parcours d'installation iOS non découvrable**
- *Friction / écran* : écran d'accueil cockpit, Safari iOS — aucune indication pour installer l'app.
- *Heuristique violée* : Nielsen #10 (Aide & documentation) ; Nielsen #6 (Reconnaissance plutôt que rappel).
- *Impact* : abandon probable — la persona "app installée" ne peut pas atteindre l'état standalone ; sans `beforeinstallprompt` (non supporté iOS) et sans tuto in-app, l'utilisateur reste en onglet Safari.
- *Preuve* : `installHintInUI:false`, `beforeInstallPromptHandler:false` ; seul "Partager" du bundle = "Partager les pensées entre IAs" (feature inter-IA, hors sujet). HTML : balises apple présentes mais zéro guidage.
- *Reco* : afficher, sur Safari iOS non-standalone, un bandeau dismissible "Installer boby : Partager → Sur l'écran d'accueil".

#### Impact : ralentissement

**[C6] Pills d'agents 28px — sous la cible tactile**
- *Friction / écran* : composer, pills `.bclaude .chip` (ex. `@Tous`).
- *Heuristique violée* : Accessibilité — cible tactile ≥44px (WCAG 2.5.5 / HIG 44pt).
- *Impact* : ralentissement — sélection d'agents au pouce imprécise, mistaps probables.
- *Preuve* : hauteur mesurée **28px** ; `/tmp/boby-qa/shots/C6_390_chip.png`.
- *Reco* : porter la hauteur de hit-area des `.chip` à ≥44px en ≤900px (padding vertical, le visuel peut rester compact).

**[C4] Items de nav 34px — sous la cible tactile**
- *Friction / écran* : tiroir off-canvas, `.bclaude__nav-item`.
- *Heuristique violée* : cible tactile ≥44px.
- *Impact* : ralentissement — 12 entrées serrées (34px) → erreurs de tap entre voisins.
- *Preuve* : hauteur **34px** sur les 12 items ; `/tmp/boby-qa/shots/C2_C3_390_draweropen.png`.
- *Reco* : passer `.bclaude__nav-item` à `min-height:44px` dans la media-query mobile.

**[C2] Hamburger 32×32 — sous la cible tactile (ouvre correctement)**
- *Friction / écran* : topbar, `.bclaude__menu-btn`.
- *Heuristique violée* : cible tactile ≥44px (la fonction marche : ouvre `.bclaude--sideopen`).
- *Impact* : ralentissement — point d'entrée unique de la nav, trop petit au pouce.
- *Preuve* : box **32×32px**, padding 0 ; `/tmp/boby-qa/shots/C2_390_hamburger.png`.
- *Reco* : élargir la zone tappable du hamburger à 44×44px (padding) en gardant le glyphe 17px.

#### Impact : confusion

**[C23] Tableau markdown large écrasé (zone connue non testée)**
- *Friction / écran* : message IA contenant un tableau plus large que 390px.
- *Heuristique violée* : Nielsen #5 (Prévention d'erreur) / gestion de l'overflow ; lisibilité.
- *Impact* : confusion — le tableau n'a NI conteneur scrollable NI overflow page : `table-layout:auto` le comprime à 304px et casse les cellules caractère par caractère (illisible). Aucune règle CSS `table` dans `claude.css`.
- *Preuve* : `tableWidth:304`, `wrapOverflowX:visible`, `tableScrollableInWrap:false`, page 390=390 ; `/tmp/boby-qa/shots/C23_390_table_SEED.png`.
- *Reco* : envelopper les tables markdown dans un `div { overflow-x:auto }` + `table { min-width:max-content }` pour scroll horizontal interne au lieu de la compression.

**[C17] Mise à jour du Service Worker silencieuse**
- *Friction / écran* : bascule de version après déploiement.
- *Heuristique violée* : Nielsen #1 (Visibilité de l'état du système).
- *Impact* : confusion — `skipWaiting()`+`clients.claim()` sans `updatefound`/`controllerchange`/toast : l'utilisateur ignore qu'une nouvelle version est active (UI qui change sous lui après un reload).
- *Preuve* : bundle = `register`+`.update()` uniquement ; sw.js = skipWaiting+claim ; aucun listener de mise à jour.
- *Reco* : ajouter un listener `controllerchange` affichant un toast "Nouvelle version — recharger ?" (reload contrôlé par l'utilisateur).

### B. PRÉFÉRENCES

**[C10] Bouton "copier" du bloc de code 54×24px** — cible <44px (sous la barre d'en-tête). Impact : confusion légère. Reco : agrandir la hit-area à ≥44px (l'en-tête reste lisible). Preuve : `/tmp/boby-qa/shots/C9_C22_390_codeblock_SEED.png`.

**[C20] Bouton "Demander à l'IA" 41px** — marginalement <44px mais full-width (atteignabilité réelle bonne). Impact : ralentissement négligeable. Reco : porter à 44px pour cohérence.

**[C25 — clavier virtuel]** : le `:focus-visible` clavier est correct (outline corail visible) ; le masquage du composer par le clavier virtuel iOS n'est **pas exécutable** sur Chromium émulé → device requis avant PASS définitif.

---

## Cas non exécutables sur ce harness (marqués, non comptés PASS/FAIL)

- **C13 (rendu standalone) / C14–C16 (encoche réelle) / C25 (clavier virtuel)** : safe-area et standalone réels = **device iPhone requis**. C14–C16 prouvés en **SIMULATION** (insets injectés) : les sélecteurs réagissent (padding correct) — ne vaut pas preuve UX de l'encoche physique. C13 : balises HTML servies vérifiées, rendu home-screen non observable en émulation.

---

## Conclusion

**FAIL global** (critère §7 : un défaut d'impact `abandon probable` ouvert = FAIL tant qu'il n'est pas tracé/accepté → **C12** install iOS non découvrable). Tous les autres critères de sortie sont satisfaits : non-régression desktop OK (C24), zéro débordement horizontal de page sur C1/C9/C11/C21/C22, composer (C5) et ouverture nav (C2) atteignables, contraste chip actif conforme en clair et sombre (C7, régression 9-juin résolue), EditorPanel empilé correct (C19), safe-area réactive en simulation (C14–C16).

**Compte sur 25** : PASS 19 · FAIL 5 (C2-cible/C4/C6/C12/C17/C23 défauts cibles+install+SW+table — C2 fonctionne mais cible échoue) · device-only documentés 3 (C13 rendu, C14–16 en simulation, C25 clavier).

Frictions prioritaires à corriger : **C12** (abandon) puis **C6/C4/C2** (cibles tactiles, ralentissement), puis **C23/C17** (confusion). Tout est de type **défaut** mesurable sauf C10/C20/C25-clavier (**préférence**).

Screenshots : `/tmp/boby-qa/shots/` · scripts repro : `/tmp/boby-qa/run_*.cjs`.
