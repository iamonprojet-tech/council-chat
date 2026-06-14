# Rapport de chasse de bugs — « mobile global » boby (PR #128 PWA + PR #129 cockpit responsive)

## Verdict global

**2 anomalies réelles confirmées (reproduites 2×)** : **C3** (icône maskable non distincte, mineur) et **C31** (table large illisible en mobile, cosmétique→mineur). **Aucune anomalie bloquante.** Les 5 gates critiques du PRD (C16, C18, C28, C32, C39) sont **confirmés sans anomalie** → pas de FAIL global déclenché par ces gates. Cas device-only (C4, C5, C6 lancement, C13–C15 réels, C36) : **BLOQUÉ-device** (simulés par injection quand le PRD l'autorise).

## Environnement d'exécution (commun sauf mention)
- Cible : `http://127.0.0.1:8799/` (instance de TEST isolée, `dist/web` déployé = #128+#129 ; prod 8787/myboby.org NON touchée).
- Navigateur : Chromium via Playwright (`/home/ubuntu/council-chat/node_modules/playwright`).
- Mobile : `devices['iPhone 13']` (viewport rendu 390×664/844). Desktop non-régression : 1280–1440×900.
- Bundle servi vérifié = source mergée (`/assets/index-CbISva4F.js`, `sw.js CACHE_NAME="boby-shell-v7"`, manifest, hash CSP `sha256-yByn3upImwbec4fUkXA7dRZiLYHrDisBxBCHq4kYG5A=` — identique à `app.ts`).
- SW : **enregistré + `activated`** sur `127.0.0.1` (branche localhost de `main.tsx` register en silence même en http) → cas SW exécutables réellement ici.
- Données : DB de test `/tmp/boby-mobile-dev/dev.sqlite`. **Seed réel ajouté** dans la conversation `95190e83-f2dd-465c-a3de-cb5db4bdacf3` (3 messages : long token sans espace, bloc de code lignes longues, table markdown 12 colonnes) pour C29/C30/C31.

---

## BUG-01 — C3 — icône 512 « maskable » identique à l'icône « any »

- **Sévérité** : mineur — **Statut** : confirmé (reproduit 2× : diff disque + diff réseau servi)
- **Repro minimale (100%)** :
  1. `curl -s http://127.0.0.1:8799/icon-512.png -o /tmp/a.png`
  2. `curl -s http://127.0.0.1:8799/icon-512-maskable.png -o /tmp/b.png`
  3. `md5sum /tmp/a.png /tmp/b.png`
- **Attendu** : le manifest déclare `icon-512.png` `purpose:"any"` ET `icon-512-maskable.png` `purpose:"maskable"`. Une maskable doit réserver une zone de sécurité (safe zone ~10–20 % de marge) → fichier binairement distinct du « any ».
- **Observé** : les deux fichiers sont **strictement identiques** (même md5 `aa800451975f82d895150d5d1f983edd`, 10338 octets chacun sur disque ET via HTTP 200). La version « maskable » n'a donc aucune marge de sécurité → l'OS Android la rognera (logo coupé sous masque rond/squircle).
- **Preuve** : `/tmp/boby-qa/icon-512.png`, `/tmp/boby-qa/icon-512-maskable.png` (md5 identiques) ; sur disque `src/web/public/icon-512.png` et `icon-512-maskable.png` = 10338 o tous les deux. Console : 0 violation.
- **Payload réseau** : `GET /icon-512.png` → 200, 10338 o ; `GET /icon-512-maskable.png` → 200, 10338 o ; corps identiques.

---

## BUG-02 — C31 — table markdown large : cellules écrasées en colonnes d'1 caractère (illisible) en mobile

- **Sévérité** : cosmétique → mineur (contenu présent mais visuellement illisible ; pas de débordement global du shell, pas de blocage fonctionnel) — **Statut** : confirmé (mesuré 2× identiques sur seed réel)
- **Environnement** : iPhone 13 390px, DB **seedée** (table markdown 12 colonnes, conversation `95190e83…`), renderer RÉEL de l'app.
- **Repro minimale (100%)** :
  1. Démarrer l'instance de test (port 8799) avec la DB contenant le seed (table 12 colonnes dans la conv `Conseil`).
  2. Login mobile 390px, attendre `.bclaude__conv` (~2,5 s pour que la liste charge), cliquer la conversation `Conseil`.
  3. Faire défiler jusqu'au message « Une table large » et observer la table.
- **Attendu** : la table large scrolle horizontalement dans un conteneur propre en conservant la largeur des cellules ; le shell `.bclaude` ne déborde pas.
- **Observé** : le shell ne déborde PAS (`shell_scrollW=390=clientW`, `doc_scrollW=390` — gate C31 « scrollWidth shell > viewport » = FALSE, OK). MAIS chaque cellule est compressée à ~1 caractère de large → le texte des en-têtes/cellules se brise verticalement (ex. « Colonne » rendu « C / o / l / o / n / n / e » empilé, « valeur cellule » empilé lettre par lettre). La table est techniquement scrollable via l'ancêtre `.thread` (`overflow-x:auto`) mais reste illisible ; le `.msg__body` parent est `overflow-x:visible` (`clientW=235`, `scrollW=337`) et n'enveloppe pas la table dans un scroller dédié à largeur de cellule préservée.
- **Preuve** : `/tmp/boby-qa/populated/C31-table-clip.png` (colonnes en texte vertical, dernières colonnes « …10 »/« …11 » au bord droit), `/tmp/boby-qa/populated/final-mobile-T1.png` & `final-mobile-T2.png` (mesures identiques 2×). Mesures : T1=T2 → `table.scrollW=337`, `parentClientW=235`, `parentOvx=visible`, `scrollableAncestor="thread"`.
- **Note** : zone à risque explicite du PRD. C29 (long token) et C30 (bloc de code) sur le MÊME seed = **OK** (cf. cas ci-dessous), seul le cas table est dégradé.

---

## Résultats par cas (C1–C41) — traçabilité

> Format : `Cn — verdict — preuve/mesure`.

### 5.1 PWA & metas
- **C1 — PASS** — `GET /manifest.webmanifest` 200, `display:standalone`, `theme_color:#c96442`, `background_color:#f3ead9`, 3 icônes, name "boby — cockpit IA". `/tmp/boby-qa/sw_metas.cjs` output. (Panneau DevTools Manifest indisponible en headless → valeurs parsées directement.)
- **C2 — PASS** — `/icon-192.png` `/icon-512.png` `/icon-512-maskable.png` `/apple-touch-icon.png` tous **200**, content-type image/png, tailles non nulles.
- **C3 — ANOMALIE (BUG-01)** — voir ci-dessus.
- **C4 — BLOQUÉ-device** — bouton « Installer » Chrome/Edge = action UI navigateur, non observable en Chromium headless/Playwright. Critères PWA techniques réunis (manifest valide + SW activé + icônes 200) ; l'install desktop est à valider sur navigateur réel.
- **C5 — BLOQUÉ-device** — Safari iOS « Sur l'écran d'accueil » : device requis. Méta `apple-mobile-web-app-title=boby` + `apple-touch-icon.png` (200) présents (cf. C7/C2).
- **C6 — PARTIEL / BLOQUÉ-device** — `matchMedia('(display-mode: standalone)').matches = false` en onglet (attendu) ; le lancement standalone réel exige une app installée (device).
- **C7 — PASS** — DOM rendu contient `viewport-fit=cover`, `apple-mobile-web-app-capable=yes`, `black-translucent`, `theme-color #c96442`, `apple-mobile-web-app-title=boby`, `<link rel=manifest>`, `<link rel=apple-touch-icon>`. `/tmp/boby-qa/sw_metas.cjs`.

### 5.2 Service Worker
- **C8 — PASS** — sur 127.0.0.1, `getRegistrations()` = 1, état **`activated`**, 0 « registration failed » en console.
- **C9 — PASS** — `localStorage['boby-sw-kill-v7']="done"` ; 2 reloads → exactement 2 navigations (pas de boucle de reload), flag conservé. `/tmp/boby-qa/sw_offline.cjs`.
- **C10 — PASS (stratégie vérifiée)** — réseau-first confirmé : fetch online `/` → 200, contenu live frais (`/assets/index-*.js` présent). Le swap complet « ancien shell après deploy » n'a PAS été simulé (modifier le fichier servi = interdit lecture-seule/no-build). `/tmp/boby-qa/final_confirm.cjs`.
- **C11 — PASS** — offline : reload `/` → **200** (shell servi du cache), `#root` présent, HTML contient « boby » ; `fetch('/api/conversations')` offline → **« Failed to fetch »** (non intercepté/non caché — bypass correct sw.js l.49-57). `/tmp/boby-qa/sw/C11-offline-shell.png`.
- **C12 — PASS** — `caches.keys()` = `["boby-shell-v7"]` uniquement (aucun cache d'ancienne version).

### 5.3 Safe-area (Chromium + injection d'insets — SIMULATION, documenté §6)
- **C13 — PASS (SIMULATION)** — injection `addStyleTag` insets top 47px/bottom 34px → `.bclaude` `padding-top:47px`, `padding-bottom:34px`. Baseline sans injection = 0px. `/tmp/boby-qa/safearea/C13-15-injected.png`.
- **C14 — PASS (SIMULATION)** — `.bclaude .cc-terminal` `padding-bottom:34px` après injection.
- **C15 — PASS (SIMULATION)** — `.bclaude__side` `padding-top:47px`, `padding-bottom:34px` (tiroir ouvert) après injection.
- **C16 — PASS (non-régression dure)** — desktop 1440px : `.bclaude` padding top/bottom/left/right = **0px**, terminal padBottom 0px, aucun padding parasite. Reproduit 2×. `/tmp/boby-qa/desktop/C16-desktop-noinset.png`.
- **C17 — PASS** — `.bclaude .cc-terminal` `bottom:0px` (override appliqué, pas 22px), collapsed ET open. `/tmp/boby-qa/terminal/`.

### 5.4 EditorPanel
- **C18 — PASS (non-régression dure)** — desktop : `flex-direction:row`, tree 220 / main 620 / ai 320, mêmes `top` (pas de chevauchement), main ≠ 0. Reproduit 2×. `/tmp/boby-qa/editor/C18-desktop.png`.
- **C19 — PASS** — 390px : `flex-direction:column`, `stacked:true`, tree/main/ai = 390px de large, tops empilés (56→151→516). `/tmp/boby-qa/editor/C19-mobile.png`.
- **C20 — PASS** — panel `--full` + fichier ouvert : `.editor-panel` height calculée `649.766px` (> wrap 608px) = `height:auto` bat le clamp `height:100%`, contenu non coupé. `/tmp/boby-qa/editor/C20-C23.png`.
- **C21 — PASS** — fichier `bienvenue.md` 390px : `textarea` `whiteSpace:pre`, `overflow-x:auto`, `scrollW=534 > clientW=390` (scroll DANS l'éditeur) ; shell `scrollW=390` (pas de scroll du shell). `/tmp/boby-qa/editor/C21-mobile-file.png`.
- **C22 — PASS** — instruction vide → bouton « Demander à l'IA » `disabled=true` ; aucun `POST /api/editor/ai-edit` (seul `GET /api/editor/tree` observé).
- **C23 — PASS** — fichier dirty, double-tap « Sauver » → **1 seul POST /api/editor/file**, 2e clic BLOQUÉ (bouton repassé `disabled` car `dirty=false` post-succès). Garde `disabled={!openPath || !dirty}` efficace. `/tmp/boby-qa/editor/C23-save.png`.

### 5.5 Shell mobile / perturbations
- **C24 — PASS** — hamburger `display:flex` à 390px ; tap → `.bclaude--sideopen`, `.bclaude__side transform:none` (left 0), backdrop `display:block`.
- **C25 — PASS (pas d'anomalie ; comportement observé documenté)** — double-tap réel à la position du hamburger (26,27.5) laisse le tiroir **ouvert** 2×/2 (le 2e tap atterrit sur le logo `.bclaude__side` qui recouvre le bouton). État final **cohérent** (tiroir ouvert + backdrop présent, classe `--sideopen` synchronisée) → critère « état incohérent » NON rempli. Le toggle est déterministe en programmatique (`.click()` ×2 → fermé). Fermeture utilisateur = backdrop (cf. C26). `/tmp/boby-qa/offcanvas/C25-real-doubletap-result.png`.
- **C26 — PASS** — tiroir ouvert, tap backdrop (370,450) → `.bclaude--sideopen` retiré, backdrop `display:none`.
- **C27 — PASS** — 390px : `.bclaude__stat display:none`, `.bclaude__sys` non rendu.
- **C28 — PASS (gate critique)** — `grid-template-columns:390px` (1fr résolu), reproduit 2×. Pas de grille `280px 1fr 332px`.
- **C29 — PASS** — seed réel : long token sans espace wrappe dans la bulle (`overflow-wrap:break-word`), shell `scrollW=390`. `/tmp/boby-qa/populated/final-mobile-T1.png`.
- **C30 — PASS** — seed réel : `.codeblock__pre overflow-x:auto`, `scrollW=233=clientW` (tient dans la colonne, pas de débordement), shell `scrollW=390`. (NB : une simulation par injection DOM brute donnait un pre de 21132px clipé, mais le renderer RÉEL contraint correctement → pas d'anomalie.)
- **C31 — ANOMALIE (BUG-02)** — voir ci-dessus.
- **C32 — PASS (gate critique)** — terminal `left:0px`, `width:390`, `rectLeft:0` (collapsed ET open), reproduit 2×. Pas de `left:280px`. `/tmp/boby-qa/terminal/C32-terminal-open-mobile.png`.
- **C33 — PASS (hors mid-stream)** — refresh ×2 → `.bclaude` remonté à chaque fois, `#root` non vide, pas de fallback ErrorBoundary, 0 pageError. Le refresh **pendant streaming LLM actif** n'a pas été exercé (déclenche un vrai run council via WS / CLIs — hors périmètre sûr). `/tmp/boby-qa/offcanvas/C33-remount.png`.
- **C34 — PASS (garde vérifiée ; envoi live non exercé)** — bouton « Envoyer » `disabled=true` sur texte vide (runtime). Double-envoi prévenu par `send()` qui `return` si `busy` + `disabled={busy || !text.trim() || …}` (source `Composer.tsx` l.127-128, 351). L'envoi réel n'est pas déclenché (run council/CLIs réels).
- **C35 — PASS** — portrait `grid:390px scrollW:390` → paysage 844px `grid:844px scrollW:844` (reflow propre, reste mobile, hamburger flex) → retour portrait `grid:390px scrollW:390`. Pas de débordement. `/tmp/boby-qa/rotation/C35-landscape.png`.
- **C36 — BLOQUÉ-device** — clavier virtuel / `visualViewport` non fidèle en émulation desktop ; device réel requis.
- **C37 — PASS (pas d'anomalie ; comportement SPA documenté)** — navigation par onglets n'empile PAS l'historique (`history.length` stable, hash vide) ; le tiroir se ferme bien à la navigation (`onSelectNav` → `setSideOpen(false)`). Bouton « back » après nav d'onglets **sort de l'app** (comportement SPA sans router pour les onglets — conforme à la note « à confirmer » du PRD) ; il ne corrompt pas l'état interne. Déterministe.
- **C38 — PASS** — viewport extrême 280px : `grid:280px`, `scrollW=clientW=doc_scrollW=280` (aucun débordement), hamburger visible. `/tmp/boby-qa/extreme/C38-280px.png`.

### 5.6 CSP & cohérence
- **C39 — PASS (gate critique)** — hash CSP `sha256-yByn3upImwbec4fUkXA7dRZiLYHrDisBxBCHq4kYG5A=` recalculé sur le `<script>` inline servi = **MATCH exact** ; 0 violation « refused to execute inline script » en console. Le kill-switch SW s'exécute (flag posté).
- **C40 — PASS** — 0 violation CSP (worker/manifest/img) au chargement et sur navigation Catalogue/Connecteurs/Réglages/Discussions, reproduit 2×. `default-src 'self'`, `img-src 'self' data: blob: https:`, `connect-src 'self' wss:`.
- **C41 — PASS (résolu)** — token bien matérialisé dans `/tmp/boby-mobile-dev/home/.config/council-chat/secrets.json` clé `council-chat:auth-token` sur ce host Linux ; login réussi (`.bclaude` monté). Le commentaire « Keychain macOS » de `auth.ts` n'empêche pas la matérialisation fichier ici.

---

## Cas non clos par device (justifiés, conformes §7.1)
- **BLOQUÉ-device (device iOS/navigateur réel requis)** : C4 (bouton Installer desktop), C5 (Ajouter à l'écran d'accueil iOS), C6 (lancement standalone réel), C13/C14/C15 (safe-area iOS RÉELLE — couverts en SIMULATION par injection d'insets, marqués comme tels), C36 (clavier virtuel).
- **Non exercé pour raison de sécurité/périmètre (garde vérifiée en source)** : C33 mid-stream et C34 envoi live (déclencheraient un run council réel via WS + CLIs locaux ; hors périmètre lecture-seule sûr). C10 swap-deploy complet (modifier le fichier servi = interdit no-build/lecture-seule).

## Note d'exécution (transparence)
- La liste des conversations met **~2,5 s** à se peupler après login (appel `/api/conversations` au boot) ; une inspection trop précoce affiche « Aucune conversation » transitoirement — **artefact de timing, PAS un bug** (vérifié : `.bclaude__conv` ×3 après attente, dont la conv seedée).
- Seed inséré dans la DB de test jetable (3 messages) ; 2 conversations vides « Conseil 05:57 PM » créées par mes clics de test sur « Nouvelle conversation » (sans effet sur les mesures). DB = `/tmp/boby-mobile-dev/dev.sqlite` isolée.
- Aucune modification de code, aucun build, aucun accès au port 8787/myboby.org.

## Inventaire des anomalies (numéroté)
1. **C3** — icône 512 maskable identique au any (mineur, confirmé).
2. **C31** — table large mobile : cellules écrasées en texte vertical 1-char, illisible (cosmétique→mineur, confirmé).

Aucune anomalie bloquante. Gates de sortie critiques (C16, C18, C28, C32, C39) tous PASS → **pas de FAIL global** côté gates ; les 2 anomalies sont mineures/cosmétiques.
