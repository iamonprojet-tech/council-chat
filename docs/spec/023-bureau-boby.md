# 023 : Le bureau de boby (les IA au travail, puis le bureau d'entreprise)

- **Statut** : draft (spec seule, aucun code avant revue ; partie B bloquée tant que les specs
  014 et 011 ne sont pas livrées et que la note juridique de la section B.6 n'est pas validée)
- **Auteur** : mandat Bibi (session du 13 octobre 2026)
- **Date** : 2026-10-13
- **Lien PR** : <à remplir au merge>
- **Supersedes** : aucune. S'appuie sur les specs 007 (garde-fou), 008 (pont hooks CLI),
  017 prévue (jauge et bascule, `docs/briefs/JAUGE_ABONNEMENTS_2026-10-13.md`), 019 (« Ma
  journée »), 020 (petite IA locale), 021 (écran Fonctions), et sur le plan
  (`docs/PLAN_ATTAQUE_BOBY_2026-2027.md` §4-E multi-sièges, §7 édition Équipe, §8 juridique).
- **Décisions de Bibi (finales)** : « il faut faire ça mais très bien fait » ; cliquer sur une IA
  donne accès à son travail et à ce qu'elle fait ; ensuite une version entreprise avec tous les
  salariés qui ont l'abonnement boby, pour savoir où chacun en est dans son travail, les quotas,
  etc. Précision de Bibi sur la version entreprise, reprise telle quelle : « ce n'est pas une IA
  pour gérer des salariés, mais un outil où l'on peut voir où en est chaque salarié dans boby, et
  pas autre chose ».
- **Recherches lues** : `/Users/sami/boby-wip-plan-v3-20261013/research/UI_UX_2026-10-13.md`
  (P4 suivi des travaux, P9 WCAG 2.2, P10 mobile, P20 animations sobres) et
  `FUN_FIDELITE_2026-10-13.md` (P7 Conseil visible « n'afficher que les échanges réels », P9
  mascotte indicateur désactivable, P18 tableau du décideur « surveillance des salariés », §4.B
  dark patterns, §5 charte de design loyal). Hors dépôt, non réexécutées.
- **Code lu** : `origin/main` au commit `ac5e621` (fichier:ligne ci-dessous).

---

## Goal

Un client ouvre « Le bureau » et comprend en moins de 10 secondes quelle IA fait quoi : chaque IA
branchée (Claude, Codex, Gemini, Kimi, Grok, DeepSeek, GLM, la petite IA locale de la spec 020)
est un personnage propre à boby, placé dans un lieu qui a un sens (son poste, la salle de réunion
du council, l'étagère des skills, ton bureau quand elle attend ta validation, la machine à café
quand son quota est épuisé), avec une bulle courte qui ne dit que ce qui se passe réellement. Un
clic sur une IA ouvre son travail : tâche, plan, étape en cours, fichiers et outils touchés, coût
et quota en temps réel, historique, et les boutons Pause, Arrêter, Valider quand ils ont un sens.

Ensuite (partie B, offre Équipe), le responsable d'une entreprise voit un poste par salarié
abonné : l'état des travaux boby de chacun, ses quotas et budgets, et les validations qui
l'attendent. Rien d'autre.

## Non-goals

- **Aucune activité inventée.** Le bureau n'est pas une simulation : un personnage ne bouge, ne
  tape et ne parle que sur un événement réel (section A.3). Au repos, il est au repos. Pas de
  « faux travail » d'ambiance pour faire vivant.
- **Aucune reprise de Munder Difflin ni de The Office.** Ni personnages, ni noms, ni dessins, ni
  décor, ni tileset, ni texte. Lecture seule de leur dépôt pour la licence (section A.9).
- **Pas un nouvel écran d'accueil.** L'accueil reste « Ma journée » (spec 019 §5). Le bureau est
  une vue de l'espace « Travaux » (UI_UX P2, P4), qui partage ses données avec la liste des
  travaux.
- **Pas de texte de modèle dans la scène.** Les bulles sont des libellés fixes de boby. Le texte
  produit par une IA (réponse, raisonnement, sortie d'outil) n'apparaît que dans le panneau
  détaillé, échappé et rédigé, jamais dans une bulle.
- **Pas de nouvelle capacité d'action.** Pause, Arrêter et Valider appellent les mécanismes
  existants ou des routes dédiées listées ici ; « Valider » ouvre l'objet d'approbation avec
  l'effet résolu (spec 011), il n'approuve jamais en un clic depuis la scène.
- **Partie B : aucune IA ne gère, n'évalue, ne note, ne classe ni ne recommande quoi que ce soit
  sur un salarié.** Pas de score, pas de comparaison entre salariés, pas de classement, pas de
  temps d'écran, pas de frappes, pas de captures, pas d'heures de connexion, pas de résumé par IA
  de la journée d'un salarié, pas de déduction d'humeur ou d'émotion.
- **Pas de son par défaut, pas de notification nouvelle, pas de série, pas de récompense.**
  Charte de design loyal (FUN_FIDELITE §5).
- Pas de nouvelle dépendance npm en partie A v1 (section A.7). `src/server/safety/` intouché.

## Constraints

- **Vérité de l'affichage** : chaque état affiché porte sa source (`event`, `snapshot`) et son
  âge ; un état « au travail » sans événement depuis `bureau.stale_after_s` (défaut 120 s)
  devient « pas de nouvelles depuis N min » au lieu de continuer à taper (patron
  `service_honesty.ts` cité par la spec 019 §5). Une IA dont la source ne remonte rien (Gemini,
  Kimi, Grok sans hooks ni quota machine, brief jauge §1) affiche « état inconnu », pas « au
  repos ».
- **Gates** : tout OFF par défaut (section « Gates »). Le bureau ne change rien au comportement
  des runs : il lit, il ne décide pas.
- **Sécurité** : les événements de hooks sont UNTRUSTED (spec 008, Constraints) ; la projection
  ne transporte que des énumérations, des identifiants et des nombres bornés ; le seul texte libre
  admis dans `bureau.update` est le titre de tâche, ≤ 80 caractères, passé par `redactText`, rendu
  comme texte (jamais `innerHTML`). Les chemins de fichiers du panneau passent par `redactDeep`
  comme les payloads `cli_hook_events` (spec 008, Outputs).
- **Diffusion** : `broadcast` envoie aujourd'hui chaque événement à toutes les sockets, sans
  filtre de session (`src/server/app.ts:829-838`, commentaire 808-814). Acceptable pour la
  partie A (un seul utilisateur par instance). **Bloquant pour la partie B** : aucun événement de
  la vue entreprise ne part avant le routage par utilisateur (section C.3).
- **Accessibilité** : WCAG 2.2 AA (https://www.w3.org/TR/WCAG22/, Recommandation du 12/12/2024,
  citée par UI_UX §2.4) ; en particulier 2.2.2 « Pause, Stop, Hide » (niveau A : tout contenu qui
  bouge plus de 5 s de lui-même doit pouvoir être mis en pause), 1.4.1 (pas d'information par la
  seule couleur), 2.4.7 et 2.4.11 (focus visible, non masqué), 2.5.8 (cibles ≥ 24 px), 2.3.1
  (aucun flash), 1.4.10 (refusion à 320 px). La vue « liste simple » est complète et équivalente,
  pas une version dégradée.
- **Mouvement réduit** : `prefers-reduced-motion: reduce` coupe déplacements et boucles ; boby
  n'a aujourd'hui qu'une règle de ce type (`src/web/styles.css:753-755`, `.skeleton`).
- **Langage** : vouvoiement ou tutoiement selon le réglage de ton (FUN_FIDELITE P8), libellés en
  français simple, pas de jargon en mode Simple (UI_UX P6) : « cherche sur le web », pas
  « WebFetch ».
- **Tests** : `node --test` à côté des modules ; projection pure testée sans DOM ; couverture
  des lignes du diff ≥ 80 % ; e2e Playwright et axe-core sur la vue (UI_UX P9).

---

## Partie A : « Mon bureau »

### A.1 Ce que voit le client

```
┌──────────────────────────────── Le bureau ─────────────────── [Liste] [⏸ Animations] ┐
│  ┌────────── Salle de réunion ──────────┐   ┌─ Étagère ─┐   ┌─ Machine à café ─┐     │
│  │  (Codex)  « prend la parole, tour 2 » │   │           │   │ (Grok) « quota    │     │
│  │  (Kimi)   « écoute »                  │   │ (Gemini)  │   │  épuisé, reprise  │     │
│  └───────────────────────────────────────┘   │ « prend   │   │  à 18 h 20 »      │     │
│                                              │ une skill »│   └──────────────────┘     │
│  [Poste Claude]  « modifie un fichier »      └───────────┘                            │
│  [Poste DeepSeek] au repos                    ┌─ Ton bureau ───────────────────┐       │
│  [Poste IA locale] au repos                   │ (Claude) « attend ton feu vert »│ ◉ 1  │
│                                               └────────────────────────────────┘       │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

Un clic (ou Entrée) sur un personnage ouvre le panneau détaillé (A.5). La touche « Liste »
bascule vers la vue équivalente (A.6). Le compteur ◉ de « Ton bureau » est le même que celui
d'« À valider » (UI_UX P3).

### A.2 Personnages et lieux

**Personnages.** Un personnage par IA branchée, dessiné pour boby (A.9). Le nom affiché est le
nom de l'IA tel que le catalogue de la spec 010 le donne (« Claude », « Codex »), en texte, sans
logo du fournisseur dans le dessin ni imitation de sa charte (question 13). Recommandation : des
personnages **non humains** (petits robots ou créatures), pour trois raisons : rappeler qu'il
s'agit d'IA (AI Act art. 50(1), FUN_FIDELITE §2.2 point 3), éviter le registre affectif
(FUN_FIDELITE §3.9), et ne jamais ressembler à un salarié réel dans la partie B. boby lui-même
(le chien du logo, `CommandCenter.tsx`, `cc-welcome__hero-logo`) est le **chef de bureau** : il
n'apparaît que quand boby agit sur un run (garde-fou, refus d'outil, arrêt d'urgence), jamais
pour vendre, jamais triste (FUN_FIDELITE P9).

**Lieux.** Chaque décor fournit les mêmes lieux sémantiques ; seul le dessin change.

| Lieu | Sens | Qui y va |
|---|---|---|
| Poste de l'IA | elle travaille sur une tâche (lire, écrire, lancer une commande) | l'IA concernée |
| Salle de réunion | council, débat, discussion, revue croisée | les participants du tour en cours |
| Étagère | une skill est utilisée (spec 009) | l'IA du run qui l'utilise |
| Tableau | plan en préparation, liste de tâches mise à jour | l'IA qui planifie |
| Borne de recherche | recherche web, lecture d'une page | l'IA qui cherche |
| Ton bureau | une validation ou une question t'attend | l'IA qui attend |
| Machine à café | pause imposée : quota épuisé, limite du fournisseur, pause demandée | l'IA concernée |
| Porte d'entrée | une tâche arrive d'une routine, de Telegram ou du téléphone | l'IA désignée |

### A.3 Table de correspondance événement → lieu, animation, bulle

Les bulles sont des clés fixes (`bubble`) traduites côté client ; les paramètres entre accolades
sont bornés (nombres, heures, noms tirés d'une liste fermée). Colonne « Source » : **existant**
= déjà émis sur `origin/main` ; **nouveau** = à émettre dans les PR A2 et A7.

| # | Source | Condition | Lieu | Animation | Bulle |
|---|---|---|---|---|---|
| 1 | existant `cli.state` (`protocol.ts:109-116`) | `started` | poste | s'assoit, allume l'écran | « commence » |
| 2 | existant `cli.hook` (`protocol.ts:86-99`) | `PreToolUse`, `toolName` ∈ {Read, Grep, Glob, LS} | poste | lit | « lit des fichiers » |
| 3 | idem | `toolName` ∈ {Edit, Write, MultiEdit, NotebookEdit} | poste | tape | « modifie un fichier » |
| 4 | idem | `toolName` = Bash | poste | tape, petit terminal | « lance une commande » |
| 5 | idem | `toolName` ∈ {WebFetch, WebSearch} | borne de recherche | marche, lit | « cherche sur le web » |
| 6 | idem | `toolName` = Task | poste | passe un dossier | « confie une sous-tâche » |
| 7 | idem | `toolName` = TodoWrite | tableau | écrit au tableau | « met à jour sa liste » |
| 8 | idem | `toolName` = Skill | étagère | prend un classeur | « prend une skill » |
| 9 | idem | `toolName` commence par `mcp__` | poste | tape | « utilise l'outil {serveur} » si le serveur est au catalogue, sinon « utilise un outil externe » |
| 10 | idem | `decision` = `deny` | poste | boby le chien arrive, lève la patte | « action refusée par boby » |
| 11 | existant `cli.state` | `waiting_permission` | ton bureau | marche, attend | « attend ton feu vert » |
| 12 | existant `cli.state` | `waiting_human` | ton bureau | attend | « a une question pour toi » |
| 13 | existant `cli.state` | `compacting` / retour `working` | poste | range son bureau | « fait de la place dans sa mémoire » |
| 14 | existant `cli.state` | `stopped` | poste | se recule | « a terminé, à relire » |
| 15 | existant `cli.state` | `ended` | poste | repos | aucune |
| 16 | existant `cli.context` (`protocol.ts:100-108`) | `usedPct` ≥ 80 | inchangé | pastille sur le personnage, pas de mouvement | « mémoire presque pleine ({pct} %) » |
| 17 | existant `round.start` (`protocol.ts:10`) | mode débat, discussion, boss, groupe | salle de réunion | les participants s'assoient | « tour {n} » |
| 18 | existant `message.created` / `message.chunk` | auteur = connecteur, statut en cours | salle de réunion si un tour est ouvert, sinon poste | parle | « prend la parole » |
| 19 | existant `message.done` | statut `done` / `error` | inchangé | se tait | « a répondu » / « n'a pas pu répondre » |
| 20 | existant `cooldown` (`protocol.ts:11-17`) | `until` futur | machine à café | marche, boit un café | « en pause jusqu'à {heure} (limite du fournisseur) » |
| 21 | nouveau `quota.update` (spec 017) | fenêtre ≥ 100 % | machine à café | idem | « quota épuisé, reprise à {heure} » |
| 22 | nouveau `quota.update` | fenêtre ≥ 80 % | inchangé | jauge orange sur le personnage | « quota à {pct} % » |
| 23 | existant `engine.phase` (`protocol.ts:44-51`) | `plan` | tableau | écrit | « prépare le plan » |
| 24 | idem | `execute` | poste | tape | « exécute l'étape {n} » |
| 25 | idem | `verify` | poste | relit | « vérifie » |
| 26 | idem | `review` | salle de réunion | relecture à deux | « relecture croisée » |
| 27 | idem | `deliver` | ton bureau | dépose un dossier | « livre le résultat » |
| 28 | existant `run.guard` (`protocol.ts:52-59`) | `steering` | poste | boby le chien passe | « boby lui demande de changer d'approche » |
| 29 | idem | `constrained` | poste | pastille « restreint » | « travaille en mode restreint » |
| 30 | idem | `stopped` | poste | repos, pastille | « arrêtée par le garde-fou » |
| 31 | existant `executor.status` (`protocol.ts:37-43`) | `running` / `review` / `done` / `error` | poste / ton bureau / poste / poste | | « exécute » / « attend ta relecture » / « a terminé » / « s'est arrêtée sur une erreur » |
| 32 | existant `routing.requires_approval` (`protocol.ts:69-76`) | | ton bureau | attend | « attend ton accord pour agir » |
| 33 | nouveau `skill.used` (depuis `skills/inject.ts:161`) | skill injectée dans le tour | étagère | prend un classeur | « utilise la skill {nom} » (nom de la bibliothèque locale) |
| 34 | nouveau `question.opened` / `question.closed` (store `questions/`) | question `ask_human` ouverte | ton bureau | attend | « a une question pour toi » |
| 35 | nouveau `approval.pending` / `approval.resolved` | ordre de travail en brouillon, run agentique `needs_confirm` (`agentic/loop.ts:55-64`), plan de mission, outil en attente (`tools_pending_confirm`, `db.ts:541`) | ton bureau | attend | « attend ta validation » |
| 36 | nouveau `autonomy.halted` (route `POST /api/autonomy/halt`) | arrêt d'urgence posé | chacun à son poste | tout s'arrête, boby à la porte | « arrêt d'urgence activé » |
| 37 | nouveau `routine.run` (spec 002) | run de routine démarré | porte d'entrée puis poste | entre | « tâche programmée : {nom de la routine} » |
| 38 | aucun événement depuis `stale_after_s` alors que l'état est actif | | inchangé | animation figée | « pas de nouvelles depuis {n} min » |
| 39 | source muette pour cette IA (pas de hooks, pas de quota machine) | | poste | silhouette grisée | « état inconnu » |

**Noms d'outils.** Les noms des lignes 2 à 9 (Read, Grep, Glob, LS, Edit, Write, MultiEdit,
NotebookEdit, Bash, WebFetch, WebSearch, Task, TodoWrite, Skill) sont ceux de Claude Code tels
que la spec 008 les cite, **non vérifiés** pour la version épinglée : la PR A1 les relève sur une
capture réelle de hooks (test live de la spec 008) et tout nom inconnu tombe sur la bulle
générique « travaille », jamais sur une bulle devinée. Codex aura sa propre table quand ses hooks
seront branchés (spec 008, phase 2).

**Attribution d'un événement à une IA.** `cli.*` porte un `runId` et un `kind`
(`protocol.ts:119-129`) mais pas l'IA : la PR A2 ajoute `agentId` à `RegisterCliRunInput`
(`cli_hooks/bridge.ts:76-82`) et le garde dans la projection. Les messages portent l'auteur
(identifiant du connecteur, `connectors/registry.ts:35-49`). Pour `engine.phase`, l'IA d'une phase
vient de l'affectation du run moteur, à confirmer au code dans la PR A1 ; à défaut, la phase est
affichée sur le poste « Mission » sans IA attribuée, plutôt que sur une IA devinée.

**Priorité quand plusieurs événements tombent ensemble** : arrêt d'urgence > attend une validation
ou une question > garde-fou > quota épuisé > travail en cours > repos. Une IA engagée dans deux
runs à la fois a un seul personnage ; son panneau liste les deux runs, la bulle montre le plus
prioritaire et un badge « 2 tâches ».

### A.4 Animations et rythme

- Déplacement d'un lieu à l'autre : 300 à 500 ms (UI_UX §2.3), interrompu par tout nouvel
  événement ; bulles : apparition 150 ms, durée de vie tant que l'état dure, au plus une bulle par
  personnage.
- Boucles de travail (taper, lire) en 2 à 4 images à 6-8 images par seconde, coupées dès que
  l'état change. Au repos : immobile, pas de respiration ni de clignement (règle « pas d'activité
  inventée »).
- Coalescence : au plus 4 mises à jour par personnage et par seconde côté serveur ; les rafales de
  `PreToolUse`/`PostToolUse` d'un même outil gardent la bulle sans relancer l'animation.
- Trois niveaux d'animation, réglables par l'utilisateur et mémorisés : **complètes**,
  **réduites** (pas de déplacement : le personnage apparaît directement dans le lieu ; pas de
  boucle ; bulles statiques), **aucune** (scène figée mise à jour à chaque événement). Défaut :
  **réduites** si `prefers-reduced-motion: reduce`, sinon complètes. Le bouton « ⏸ Animations »
  de la barre (critère WCAG 2.2.2) fige tout en un geste.
- Aucun son par défaut ; un son « validation demandée » optionnel réutilise `src/web/lib/sounds.ts`
  s'il existe un réglage son global, sinon rien.

### A.5 Panneau détaillé d'une IA

Ouvert par clic, Entrée ou Espace sur un personnage ou une ligne de la liste ; tiroir latéral sur
ordinateur, feuille du bas sur téléphone ; focus piégé et Échap qui ferme (patron
`useDrawerFocus.ts`, spec 021).

| Bloc | Contenu | Source |
|---|---|---|
| En-tête | nom de l'IA, voie (abonnement, API, local), état et depuis quand, lieu | projection |
| Tâche en cours | titre (≤ 80 car.), surface (conversation, mission, run agentique, ordre de travail, job, routine), lien vers la vue d'origine | `agentic_runs`, `engine_runs`, `executor_runs`, `cli_hook_runs` |
| Plan et étapes | étapes numérotées, étape courante, étapes faites | plan du moteur (`engine.phase`), plan approuvé (`engine/plan_approval.ts`), dernière `TodoWrite` reçue par hooks |
| Fichiers et outils touchés | 50 derniers : outil en langage simple, chemin rédigé, décision allow/deny | `GET /api/cli-hooks/runs/:runId/events` (spec 008), événements d'outils de la boucle agentique |
| Coût et quota | coût du run (réel si `result`, estimé sinon, avec la mention), contexte utilisé (`cli.context`), quota de l'abonnement par fenêtre et date de remise à zéro, solde API | spec 008 `cli.context`, spec 017 `quota.update` ; « inconnu » si la source manque (brief jauge §3.2) |
| Garde-fou | palier et motif | `run.guard`, colonnes `guard_level`/`guard_reason` (spec 007) |
| Historique | 20 dernières tâches de cette IA : titre, surface, statut, coût, date | requêtes existantes par surface, fusionnées |
| Actions | Pause, Arrêter, Valider (ci-dessous) | |

**Boutons, honnêtes sur ce qu'ils peuvent faire.**

| Bouton | Disponible quand | Effet | Existant / à créer |
|---|---|---|---|
| Valider | une approbation ou une question attend pour cette IA | ouvre l'objet d'approbation dans « À valider » avec l'effet résolu ; jamais d'approbation directe depuis la scène | existant : `POST /api/agentic/runs/:id/approve` (`agentic/routes.ts:193`), `POST /api/workorder/:id/decision` (`app.ts:2414`), plan moteur (`engine/routes.ts:512`), questions (`questions/routes.ts`) |
| Arrêter | un run est en cours | arrêt coopératif à la prochaine frontière, confirmation en une étape, audité | existant : `POST /api/executor/cancel` (`app.ts:2485`) ; boucle agentique : signal d'abandon déjà géré (`agentic/loop.ts:634-635`) mais aucune route ne l'expose sur `main` (à confirmer), route dédiée en PR A6 ; moteur et jobs : à vérifier au code, route dédiée sinon |
| Pause | boucle agentique ou mission moteur, à une frontière d'itération ou de phase | met le run en attente sans rien perdre ; « Reprendre » le relance | **à créer** (PR A6b) : statut de pause demandée par l'humain, distinct de `needs_confirm` |
| Pause (Claude Code, Codex) | jamais en v1 | bouton grisé avec la raison : « cette IA ne peut pas être mise en pause pendant une action ; vous pouvez l'arrêter » | spec 007 Non-goals : pas de pilotage d'un CLI enfant en vol ; la reprise par `session_id` (spec 008) viendra avec sa spec |

Chaque action écrit l'audit (`bureau.action { agentId, runId, action, surface }`) et passe par
l'authentification de session et le contrôle d'origine existants.

### A.6 Vue « liste simple » (accessibilité et mouvement réduit)

Une table, une ligne par IA, mêmes données que la scène : IA, état (icône + texte), lieu, tâche,
étape, coût, quota, action principale. Tri par priorité (A.3), puis par nom. Lecteur d'écran :
région `aria-live="polite"` qui annonce seulement les changements importants (attend ta
validation, erreur, terminé, quota épuisé), au plus une annonce toutes les 10 secondes. La liste
est la vue par défaut sous 640 px de large et quand l'utilisateur choisit « Animations : aucune »
(réglable). La scène elle-même est navigable au clavier : chaque personnage est un `<button>` avec
un nom accessible complet (« Claude, au poste, modifie un fichier, tâche : Promo d'hiver »).

### A.7 Rendu et performances

**Choix technique.** Deux voies mesurées le 13 octobre 2026 :

| Voie | Poids | Pour | Contre |
|---|---|---|---|
| DOM + CSS (planches de sprites, `transform`, `steps()`, `image-rendering: pixelated`) | 0 dépendance ; module du bureau visé ≤ 60 Ko gzip hors React | accessibilité native (boutons, focus), mouvement réduit en CSS, pas de canvas à doubler par de l'ARIA | au-delà de quelques dizaines de personnages animés, coût de mise en page à surveiller |
| PixiJS 8.22.0 (MIT, publié sur npm le 2026-10-01 ; `@pixi/react` 8.0.5 du 2025-12-01, pair `pixi.js ^8.2.6`, `react >=19`) | mesuré : ≈ 171 Ko gzip pour l'ensemble des morceaux produits (esbuild 0.25.10, minifié, ESM avec découpage, moteurs WebGL, WebGPU et Canvas inclus), `pixi.js` 76 Mo décompressé dans `node_modules` | rendu GPU, des centaines de sprites, ce que Munder Difflin utilise (README, « Electron · React · TypeScript · Pixi.js ») | canvas opaque pour les lecteurs d'écran (couche DOM d'accessibilité à maintenir en parallèle), dépendance lourde, initialisation asynchrone (`await app.init()`) |

**Décision proposée** : partie A en DOM + CSS (une instance a moins de 15 IA). PixiJS n'est
envisagé que pour la partie B si la mesure montre que le DOM ne tient pas le budget au-delà de
50 postes ; décision prise sur mesure, dans la PR B3, pas avant.

**Budgets (critères d'acceptation, A.11)** :

- Code : module du bureau chargé à la demande (`import()` dynamique, patron des panneaux lourds
  signalé par UI_UX §1.11), ≤ 60 Ko gzip.
- Images : planches WebP sans perte (repli PNG), ≤ 40 Ko par personnage, ≤ 350 Ko par décor,
  ≤ 600 Ko pour la première vue complète ; mises en cache par le service worker (`public/sw.js`).
- Images par seconde : boucles de sprites ≤ 8 i/s, déplacements à la fréquence de l'écran via
  `transform` uniquement ; aucune image calculée quand l'onglet est caché
  (`document.visibilityState`) ou la scène hors écran (`IntersectionObserver`).
- Temps du fil principal : ≤ 4 ms par image en animation complète sur la machine de référence
  (MacBook Air M1 et iPhone de génération équivalente, à fixer dans la PR A11) ; CPU au repos de
  la page ≤ 3 % sur la machine de référence, mesuré 60 s, aucune IA active.
- Interaction : INP ≤ 200 ms sur l'ouverture du panneau ; affichage de la vue ≤ 1 s après le
  chargement du module sur réseau local.
- Réseau : au plus 10 messages `bureau.update` par seconde et par client, coalescés côté serveur.

### A.8 Décors par métier et thèmes saisonniers

- **Décors** : trois en v1, liés aux packs de la spec 019 : **open space** (ingénieur, défaut),
  **boutique** (commerçant : comptoir, réserve, caisse en décor seulement), **atelier** (créatif :
  tables à dessin, présentoir). Chaque décor fournit les huit lieux de A.2 et rien de plus ; un
  pack de la spec 019 peut proposer un décor, le client le change d'un geste.
- **Thèmes saisonniers** : quatre saisons neutres (hiver, printemps, été, automne), purement
  décoratifs (couleurs, quelques objets), **désactivés par défaut** et désactivables d'un geste ;
  aucune fête religieuse ou nationale sans choix explicite (question 7) ; aucun thème n'ajoute
  d'animation en mode réduit, ne masque une information ni ne flashe.

### A.9 Univers propre, droits sur les dessins et Munder Difflin

**Munder Difflin, constaté le 13 octobre 2026 (lecture seule).** Page https://munderdiffl.in :
« Free and open source, MIT licensed », offre Pro 200 $ (150 $ au lancement), Teams sur appel ;
bureau en pixel art « Classic » présenté comme une simulation qui ne consomme pas de jetons.
Dépôt `HarnessMD/munder-difflin` (redirigé depuis `chaitanyagiri/munder-difflin`, API GitHub :
licence `MIT`, dernier push 2026-10-13T17:49:38Z, README version 0.5.3) :

- `LICENSE` : MIT, « Copyright (c) 2026 Chaitanya Giri », couvre **le code seulement** ;
- `LICENSE-ASSETS` : les tilesets et cartes sont « Modern Interiors - RPG Tileset [16X16] » de
  LimeZu sous licence « Complete Version », crédit obligatoire ; ils ne sont pas sous MIT ;
- les personnages sont « drawn procedurally in src/renderer/src/scene/office/portraitArt.ts »
  (MIT), mais ils représentent la distribution de *The Office* (NBC), « an affectionate parody and
  is not affiliated with NBC's The Office or Dunder Mifflin » : la licence MIT du code ne donne
  **aucun droit** sur ces personnages ni sur la série ;
- remerciements : `shahar061/the-office` pour la carte du bureau.

Règles pour boby : aucun fichier, dessin, nom, carte, tileset ou texte de Munder Difflin, de
LimeZu ou de *The Office* dans le dépôt ; aucun personnage qui évoque la série. Si un mécanisme de
leur code est un jour cité (comme la spec 007 le fait pour `breaker.ts`), la citation porte le
fichier et la ligne, sans copie, et la notice MIT est respectée si un extrait devait être repris.

**Nos dessins.** Deux voies (question 5) :

1. **Illustrateur** (recommandé) : contrat de cession écrit au profit de l'éditeur de boby.
   L'article L131-3 du Code de la propriété intellectuelle exige que chaque droit cédé fasse
   l'objet d'une mention distincte et que le domaine d'exploitation soit délimité quant à son
   étendue, sa destination, son lieu et sa durée (texte reproduit par plusieurs sources
   secondaires consultées le 13 octobre 2026, dont la Revue de droit Henri Capitant,
   https://www.henricapitant.org/wp-content/uploads/2022/08/N°12-Revue-de-Droit-Article-L.131-3-du-Code-de-la-Propriete-intellectuelle.pdf ;
   portée discutée par la jurisprudence ; version consolidée à relire sur Légifrance par
   l'avocat). Le contrat liste : reproduction, représentation, adaptation (déclinaisons, saisons,
   animations), usage dans le logiciel, le site, la publicité et les supports de vente, monde
   entier, durée légale des droits, droit de sous-licencier aux clients, garantie d'originalité,
   fichiers sources livrés.
2. **Génération par IA** : l'outil et ses conditions d'utilisation sont notés ; une retouche
   humaine substantielle est documentée. Aux États-Unis, l'U.S. Copyright Office (rapport
   « Copyright and Artificial Intelligence, Part 2: Copyrightability », 29 janvier 2025,
   https://blogs.loc.gov/copyright/2025/02/inside-the-copyright-offices-report-copyright-and-artificial-intelligence-part-2-copyrightability/)
   estime qu'un prompt seul ne fait pas de l'utilisateur un auteur : des dessins purement générés
   risquent de n'être protégés par personne, donc copiables par un concurrent. Position du droit
   français à confirmer par l'avocat.

Dans les deux cas : fichier `src/web/public/bureau/ATTRIBUTION.md` (auteur, contrat ou outil,
date, droits), chaque planche versionnée avec son empreinte SHA-256, et aucun dessin accepté sans
ce fichier (test en PR A8).

### A.10 Mobile

Sous 640 px : liste simple par défaut (A.6) avec mini-portraits ; « Voir le bureau » montre la
scène en défilement vertical, un lieu par bloc, sans déplacement entre blocs (le personnage
change de bloc). Le panneau s'ouvre en feuille du bas, boutons d'action ≥ 44 px, Arrêter à deux
touchers avec libellé (UI_UX P10). La pastille « Ton bureau » rejoint le badge « À valider » de la
barre basse. Aucune animation quand l'appareil signale le mouvement réduit ; aucune mise à jour
graphique quand la page est en arrière-plan.

### A.11 Critères d'acceptation, partie A

- [ ] **Compréhension en moins de 10 s** (test utilisateur) : 8 participants dont au moins 4
      non-développeurs, scène avec 4 IA dans 4 états différents (travaille sur un fichier, en
      réunion, attend ta validation, quota épuisé) ; consigne « dites qui fait quoi » ; au moins
      7 participants sur 8 nomment correctement les 4 états en moins de 10 s, chronométrés ; même
      test sur la vue liste, résultat au moins égal ; question « saviez-vous ce que faisait
      boby ? » ≥ 4/5 en moyenne (UI_UX P4).
- [ ] **Vérité** : `bureau/projection.test.ts` rejoue des traces d'événements figées (dont une
      capture réelle de `claude -p` avec hooks) et vérifie lieu et bulle pour chacune des 39
      lignes de A.3 ; sans événement, aucune IA n'est « au travail » ; après `stale_after_s`,
      bulle « pas de nouvelles » ; source muette → « état inconnu ».
- [ ] **Aucun texte de modèle dans `bureau.update`** : un `tool_input` et une réponse contenant
      un secret factice et du HTML ne se retrouvent ni dans le WS, ni dans le DOM de la scène ;
      le titre de tâche est tronqué à 80 caractères et rédigé.
- [ ] **Gate OFF** : `bureau.enabled` absent → aucune route `/api/bureau*` (404), aucun
      `bureau.update` émis, aucun module chargé côté web.
- [ ] **Actions** : Valider ouvre l'objet d'approbation sans l'approuver ; Arrêter demande
      confirmation puis termine le run (statut `aborted` ou équivalent par surface) avec audit
      `bureau.action` ; Pause indisponible sur un run Claude Code affiche la raison.
- [ ] **Accessibilité** : axe-core 0 violation « serious » ou « critical » sur la scène et la
      liste ; parcours clavier seul et VoiceOver : ouvrir le panneau d'une IA, arrêter un run,
      changer de vue ; bouton « ⏸ Animations » fonctionnel (2.2.2) ; aucune cible < 24 px ;
      contraste des bulles ≥ 4,5:1 en clair et en sombre.
- [ ] **Mouvement réduit** : avec `prefers-reduced-motion: reduce` émulé, aucune `animation` ni
      `transition` de déplacement active (vérifié par `getAnimations()` en e2e).
- [ ] **Performances** : budgets de A.7 mesurés en e2e (taille des morceaux au build, CPU au repos,
      aucune image calculée onglet caché, INP du panneau).
- [ ] **Mobile** : 390×844, pas de débordement horizontal, liste par défaut, feuille du bas.
- [ ] **Droits** : `ATTRIBUTION.md` présent et complet pour chaque planche ; aucun fichier issu de
      Munder Difflin, LimeZu ou *The Office* (contrôle d'empreintes et revue).
- [ ] `npm run check`, `npm run build` verts ; couverture du diff ≥ 80 % ;
      `gitleaks git --staged --no-banner --redact` propre ;
      `git diff --stat -- src/server/safety/` vide.

---

## Partie B : « Bureau d'entreprise » (offre Équipe)

### B.1 Principe

Reprise de la précision de Bibi : « ce n'est pas une IA pour gérer des salariés, mais un outil où
l'on peut voir où en est chaque salarié dans boby, et pas autre chose ». Conséquences écrites :

1. **Aucune IA n'évalue, ne note, ne classe ni ne recommande quoi que ce soit sur un salarié.**
   La vue entreprise est produite par du code déterministe (agrégation d'états), sans modèle ; la
   petite IA de la spec 020 et les IA du council n'y ont pas accès.
2. La vue affiche **seulement** : l'état des travaux boby de chaque salarié, ses quotas et budgets,
   les validations qui attendent le responsable.
3. Le droit du travail français et le RGPD s'appliquent à **tout** outil qui rend visible
   l'activité des salariés, IA ou non (B.6).

### B.2 Ce que voit le responsable

Un poste par salarié abonné (siège de la spec 014), dans un open space ; le salarié choisit son
nom affiché et son avatar (initiales par défaut, aucune photo imposée). Sur chaque poste, de
petits personnages pour les IA du salarié. Trois **niveaux de détail**, choisis par l'entreprise
pour toute l'équipe, annoncés aux salariés avant d'entrer en vigueur (B.5) :

| Niveau | Le responsable voit | Il ne voit jamais |
|---|---|---|
| 1, défaut | par IA : catégorie d'état (au repos, en cours, attend une validation, bloquée, terminée) ; nombre de travaux par catégorie ; budget du mois utilisé / plafond (spec 011) ; quotas par fournisseur en % avec remise à zéro (spec 017) ; validations qui l'attendent | titres, contenus, fichiers, outils, conversations, heures |
| 2 | niveau 1 + titre des travaux en cours et numéro d'étape | contenus, fichiers, outils, conversations, heures |
| 3 | niveau 2 + panneau détaillé (A.5) **d'un travail que le salarié a lui-même partagé** (« Partager avec mon responsable », retirable) | tout travail non partagé |

Les validations qui attendent le responsable (validation par un responsable, plan §4-E et §7)
montrent l'effet résolu nécessaire pour décider (spec 011) quel que soit le niveau, et rien de
plus que ce qui est soumis.

**Jamais, quel que soit le réglage** : score, note, comparaison ou moyenne entre salariés,
classement, tri par consommation ou par volume, temps d'écran, heures de connexion, horodatage
des actions du salarié (seul l'âge d'une validation en attente est montré), frappes, captures,
contenu des conversations, déduction d'humeur ou d'émotion, résumé par IA du travail d'un
salarié, historique de l'activité d'un salarié dans la vue entreprise (la vue montre l'état
présent ; l'historique des travaux reste dans l'espace du salarié). Tri des postes : ordre
alphabétique, ou « attend ma validation » d'abord.

### B.3 Ce que voit le salarié

- **« Ce que voit mon responsable »** : un bouton dans son propre bureau affiche exactement la
  vue de son poste telle que son responsable la voit, au même niveau de détail, en direct.
- **« Qui a consulté mon poste »** : le journal des consultations de son poste (qui, quand,
  niveau), tiré de l'audit.
- Le niveau en vigueur, la date de l'information reçue, et le texte de la notice d'information
  de l'entreprise, accessibles en permanence depuis le bureau.
- Ses quotas et budgets avec le même chiffre que celui du responsable.

### B.4 Ce que règle l'entreprise

Écran d'administration Équipe (rôle « administrateur », spec 014) : activation de la vue,
niveau de détail, rattachement responsable → salariés, affichage ou non des quotas, plage
horaire d'affichage (hors plage, les postes apparaissent « hors service », sans état ; droit à
la déconnexion à qualifier par le juriste), durée de conservation du journal des consultations.
Chaque changement est audité (`bureau.team.settings { before, after, actor }`) et notifié aux
salariés concernés avant de prendre effet (B.5).

### B.5 Garde-fous techniques (imposés par le code, pas seulement par la notice)

- **Activation conditionnée** : `bureau.team.enabled` ne passe à ON que si l'administrateur a
  renseigné, dans l'écran : la date d'information des salariés et la notice remise ; l'effectif
  (moins de 50 ou au moins 50 salariés) et, au-delà de 50, la date de consultation du CSE ; la
  mise à jour du registre des traitements. boby ne peut pas vérifier ces déclarations : il les
  enregistre, horodate et audite (`bureau.team.attestation`), et les rend visibles aux salariés.
- **Préavis** : un nouveau niveau de détail plus large ne s'applique qu'après un délai affiché aux
  salariés (valeur proposée 15 jours, à valider par le juriste, question 18) ; un niveau plus
  restreint s'applique tout de suite.
- **Journal d'accès** : chaque ouverture de la vue entreprise et de chaque poste écrit
  `bureau.team.view { viewer, seat, level }` dans l'audit à chaîne HMAC ; le salarié le voit
  (B.3) ; la conservation suit le réglage de l'entreprise, défaut 12 mois (à valider).
- **Minimisation à la source** : la projection d'équipe est calculée côté serveur et ne contient
  que les champs du niveau en vigueur ; un client web modifié ne peut pas obtenir plus (test
  d'API, B.8).
- **Pas de détournement par les API** : les routes d'équipe n'exposent ni export CSV ni historique ;
  pas de webhook ; pas d'accès des IA à ces données (aucun outil MCP ne les lit).
- **Usage contractuel** : les CGV de l'offre Équipe (plan §8) interdisent l'usage de la vue pour
  évaluer, noter ou sanctionner, et rappellent les obligations d'information et de consultation de
  l'employeur.

### B.6 Cadre légal (vérifié sur le web le 13 octobre 2026 ; analyse à faire valider par un juriste)

| Texte | Ce qu'il dit (source, date de consultation) | Conséquence pour la partie B |
|---|---|---|
| Code du travail **L1121-1** | Nul ne peut apporter aux droits des personnes et aux libertés individuelles et collectives de restrictions qui ne seraient pas justifiées par la nature de la tâche ni proportionnées au but recherché. https://code.travail.gouv.fr/code-du-travail/l1121-1 (mis à jour le 01/05/2008), consulté le 13/10/2026 | finalité unique (suivre l'avancement des travaux boby et les coûts), niveau 1 par défaut, pas de mesure de productivité individuelle |
| Code du travail **L1222-4** | « Aucune information concernant personnellement un salarié ne peut être collectée par un dispositif qui n'a pas été porté préalablement à sa connaissance. » https://code.travail.gouv.fr/code-du-travail/l1222-4 (mis à jour le 01/05/2008), consulté le 13/10/2026 | activation conditionnée à l'information (B.5), notice visible, préavis |
| Code du travail **L2312-38** | 3e alinéa : « Le comité est informé et consulté, préalablement à la décision de mise en œuvre dans l'entreprise, sur les moyens ou les techniques permettant un contrôle de l'activité des salariés. » 2e alinéa : information préalable sur les traitements automatisés de gestion du personnel. https://code.travail.gouv.fr/code-du-travail/l2312-38 (mis à jour le 01/01/2018), consulté le 13/10/2026. Article situé parmi les attributions du CSE des entreprises d'au moins 50 salariés (sources secondaires, dont https://content.preventionbtp.fr/pdf/droit_de_la_prevention/article-l2312-38-du-code-du-travail-cse-entreprises-d-au-moins-50-salaries.pdf ; seuil confirmé par la CNIL ci-dessous) | case « consultation du CSE » obligatoire au-delà de 50 salariés ; la vue est vraisemblablement un « moyen permettant un contrôle de l'activité » même sans IA : on le traite comme tel |
| **CNIL**, « Travail, ressources humaines : le contrôle de l'activité des personnes employées » | Page datée du 9 juillet 2026 : finalité définie à l'avance, pas de finalité cachée ; pas de surveillance constante (en général excessive) ; moyen le moins intrusif ; données strictement nécessaires, durées de conservation, accès restreints ; information avant déploiement ; consultation du CSE dans les entreprises privées d'au moins 50 salariés ; enregistreurs de frappe disproportionnés ; un suivi périodique et transparent des résultats est cité comme proportionné. https://www.cnil.fr/fr/controle-de-lactivite-des-personnes-employees, consultée le 13/10/2026 | état présent seulement, pas d'historique ni d'horodatage, accès journalisés, pas de frappes |
| **CNIL**, sanction de 40 000 € (délibération SAN-2024-021 du 19 décembre 2024, publiée le 4 février 2025) | logiciel mesurant l'inactivité (clavier et souris, seuil 3 à 15 min), le temps passé sur des sites « non productifs » et des captures d'écran périodiques : absence de base légale, information insuffisante, défaut de sécurité (compte administrateur partagé), pas d'analyse d'impact. https://www.cnil.fr/fr/surveillance-excessive-des-salaries-sanction-de-40-000-euros-entreprise-secteur-immobilier, consultée le 13/10/2026 | exactement ce que la partie B s'interdit ; comptes nominatifs pour les responsables ; analyse d'impact à envisager |
| **CNIL**, sanction Amazon France Logistique, 32 M€ (27 décembre 2023) | indicateurs de productivité et d'inactivité par salarié tirés des scanners, conservation 31 jours. Page CNIL https://www.cnil.fr/fr/surveillance-des-salaries-la-cnil-sanctionne-amazon-france-logistique-dune-amende-de-32-millions (texte retiré du site à la consultation du 13/10/2026) ; détails par sources secondaires, dont https://www.actu-juridique.fr/breves/travail-2/la-cnil-sanctionne-amazon-pour-utilisation-dun-systeme-de-surveillance-excessivement-intrusif/ | pas d'indicateur d'inactivité ni de productivité par personne |
| **RGPD** | art. 5(1)(c) minimisation, art. 13 information, art. 30 registre, art. 32 sécurité, art. 35 analyse d'impact quand un traitement est susceptible d'engendrer un risque élevé (liste CNIL des traitements soumis à analyse d'impact, dont la surveillance de l'activité des employés : à vérifier par le juriste) ; art. 28 contrat de sous-traitance si l'éditeur héberge (offre en ligne, plan §8) | l'entreprise cliente est responsable de traitement ; boby lui fournit un modèle de notice, une fiche de registre et les éléments d'analyse d'impact |
| **AI Act**, annexe III point 4 b) | systèmes d'IA destinés à prendre des décisions affectant les relations de travail, la promotion ou la fin du contrat, à attribuer des tâches selon le comportement ou les traits personnels, ou à surveiller et évaluer la performance et le comportement des personnes dans ces relations (texte consolidé, https://artificialintelligenceact.eu/annex/3/, consulté le 13/10/2026 ; EUR-Lex non lisible par l'outil ce jour, comme lors de l'audit v3 du plan §8) ; applicable aux systèmes de l'annexe III au 2 décembre 2027 après l'omnibus (https://artificialintelligenceact.eu/article/6/ consulté le 13/10/2026, et sources secondaires du plan §8) | voir l'analyse ci-dessous |
| AI Act art. 3(1) et art. 6(3) | définition d'un système d'IA (système qui infère, à partir des entrées, comment générer des sorties telles que prédictions, recommandations ou décisions) ; dérogation de l'art. 6(3) exclue en cas de profilage (https://artificialintelligenceact.eu/article/6/, consulté le 13/10/2026) | la vue entreprise n'infère rien et ne profile personne |
| AI Act art. 5(1)(f) | interdiction des systèmes d'IA qui infèrent les émotions d'une personne sur le lieu de travail, sauf raisons médicales ou de sécurité ; applicable depuis le 2 février 2025 (https://artificialintelligenceact.eu/article/5/, consulté le 13/10/2026) | aucune déduction d'humeur, de stress ou d'émotion, nulle part dans boby |
| AI Act art. 26(7) | un employeur qui déploie un système à haut risque informe les représentants des travailleurs et les travailleurs concernés (https://artificialintelligenceact.eu/article/26/, consulté le 13/10/2026) | ne s'applique que si la vue était un jour qualifiée haut risque ; l'information est de toute façon faite au titre du Code du travail |

**Analyse AI Act (prudente, à confirmer par un juriste).** La vue entreprise affiche des états
calculés par du code déterministe à partir des événements des travaux ; elle n'utilise aucune IA
pour évaluer, noter, classer, recommander ou décider à propos d'un salarié, et sa finalité
déclarée (documentation, CGV) est le suivi des travaux boby et des coûts, pas l'évaluation des
personnes. Tant que cela reste vrai, elle ne paraît pas viser l'annexe III point 4 b), qui porte
sur des **systèmes d'IA destinés** à surveiller et évaluer la performance et le comportement des
travailleurs. Trois réserves : la qualification dépend de la destination déclarée et de l'usage
réel ; boby contient par ailleurs des IA, et toute évolution qui ferait intervenir un modèle dans
la vue entreprise (résumé, alerte « intelligente », suggestion) rouvrirait la question et est
interdite par cette spec ; un client qui détournerait l'outil pour évaluer ses salariés en porte
la responsabilité de déployeur, d'où l'interdiction contractuelle (B.5). Le droit du travail et
le RGPD s'appliquent quoi qu'il en soit.

**Reste à faire valider par un juriste avant la vente de l'offre Équipe** : (1) la qualification
de la vue au regard de L2312-38 et le seuil d'effectif ; (2) le besoin d'une analyse d'impact
(art. 35) et le modèle fourni au client ; (3) l'analyse AI Act ci-dessus ; (4) la durée de
conservation du journal des consultations et le préavis de changement de niveau ; (5) la plage
horaire et le droit à la déconnexion (texte non vérifié en ligne ce jour) ; (6) la rédaction des
CGV (interdiction d'usage évaluatif) et du modèle de notice aux salariés ; (7) la situation des
salariés hors de France dans l'UE (règles nationales d'information et de consultation) ; (8) le
rôle de l'éditeur (sous-traitant ou non) selon le profil d'exécution (spec 016).

### B.7 Dépendances

- **Spec 014** (multi-sièges, non rédigée) : utilisateurs, sièges, rôles (salarié, responsable,
  administrateur), rattachements, coffre séparé par siège. Rien de la partie B ne démarre avant.
- **Spec 011** : budgets par personne, validation par un responsable (objet d'approbation lié).
- **Spec 017** : quotas par fournisseur et par siège (chaque salarié avec ses propres CLI et
  clés, plan §8 : boby ne mutualise jamais un abonnement).
- **Spec 016** : profil d'exécution (hébergé ou installé), qui fixe le rôle RGPD de l'éditeur.

### B.8 Critères d'acceptation, partie B

- [ ] **Isolement** : un salarié ne reçoit jamais un `bureau.*` d'un autre salarié ; un
      responsable ne reçoit que les postes qui lui sont rattachés ; vérifié par test WS avec trois
      sessions (deux salariés, un responsable) et un client modifié qui s'abonne à `team` sans le
      rôle (refus, audit).
- [ ] **Minimisation** : au niveau 1, la réponse d'API et les trames WS ne contiennent aucun
      titre, chemin, nom d'outil, contenu ni horodatage d'action (test de schéma strict) ; au
      niveau 3, seul le travail partagé est lisible, et le retrait du partage le rend illisible
      immédiatement.
- [ ] **Interdits** : aucun champ de score, rang, moyenne, comparaison, temps d'écran, inactivité,
      émotion dans le schéma ; un test échoue si un tel champ apparaît (liste noire de noms).
- [ ] **Miroir** : « Ce que voit mon responsable » rend un contenu identique, champ pour champ, à
      la vue du responsable pour ce poste.
- [ ] **Journal** : chaque consultation écrit `bureau.team.view` ; le salarié voit la ligne dans
      « Qui a consulté mon poste » ; la purge suit la durée réglée.
- [ ] **Activation** : `POST` d'activation refusé (400) tant que les attestations de B.5 manquent ;
      au-delà de 50 salariés, refusé sans date de consultation du CSE ; préavis appliqué à un
      niveau plus large.
- [ ] **Aucune IA** : le module `bureau/team_*` n'importe aucun connecteur, aucun driver, ni la
      petite IA (test d'imports).
- [ ] **Test utilisateur** : un responsable comprend en moins de 10 s quel salarié a une
      validation en attente et quel quota est épuisé (même protocole que A.11).
- [ ] Note juridique validée et référencée dans la PR B1.

---

## Architecture

### C.1 Données

**Existant réutilisé** : événements WS `cli.hook`, `cli.state`, `cli.context`, `run.guard`,
`engine.phase`, `executor.status`, `round.start`, `message.*`, `cooldown`,
`routing.requires_approval` (`src/server/protocol.ts:4-116`) ; tables `cli_hook_runs`,
`cli_hook_events` (spec 008), `agentic_runs` et `engine_runs` avec `guard_level` (spec 007),
`executor_runs`, questions, approbations ; audit `skill.invoked` (`skills/inject.ts:161-163`) ;
réducteur client `src/web/lib/cli_hooks_view.ts` (modèle de projection pure).

**Nouveau** :

- `src/server/bureau/projection.ts` (pur, horloge injectée) : `apply(state, signal) → { state,
  updates[] }` ; table de A.3 codée comme données ; priorité ; coalescence ; staleness.
- `src/server/bureau/sources.ts` : branche la projection sur l'`Emit` existant (un observateur de
  `broadcast`, sans modifier les émetteurs) et lit l'instantané au démarrage depuis les tables.
- Événements nouveaux (`protocol.ts`) :
  - `skill.used { agentId?, conversationId, skillName }` (émis à côté de l'audit `skill.invoked`) ;
  - `question.opened` / `question.closed { questionId, conversationId, agentId? }` ;
  - `approval.pending` / `approval.resolved { approvalId, surface, runId, agentId? }` ;
  - `autonomy.halted { on: boolean }` ;
  - `routine.run { routineId, name, agentId? }` (si la spec 002 est sur la lignée) ;
  - `quota.update` (défini par la spec 017, modèle du brief jauge §3.4) ;
  - `bureau.update { seq, agentId, place, activity, bubble, params?, runId?, taskTitle?, since,
    source: "event" | "snapshot", stale }`, `place`, `activity`, `bubble` en énumérations.
- `RegisterCliRunInput.agentId` (`cli_hooks/bridge.ts:76-82`) et colonne `agent_id` sur
  `cli_hook_runs` par `ALTER TABLE … ADD COLUMN` idempotent (patron `db.ts:124-125`).
- Aucune nouvelle table en partie A : l'état du bureau est en mémoire, reconstruit au démarrage.
- Partie B : `bureau_team_settings` (niveau, plage, conservation, attestations) et
  `bureau_team_shares (seat_id, run_ref, shared_at, revoked_at)` ; la projection d'équipe reste
  en mémoire ; les consultations vont dans l'audit existant.

### C.2 Routes

| Route | Partie | Contenu |
|---|---|---|
| `GET /api/bureau` | A | instantané : IA, lieu, activité, bulle, âge, compteur « À valider » |
| `GET /api/bureau/agents/:agentId` | A | données du panneau A.5 (agrégées depuis les routes existantes, mêmes contrôles) |
| `POST /api/bureau/settings` | A | `{ enabled?, animations?: "full" \| "reduced" \| "none", decor?, seasonal? }`, strict, audité `settings.bureau` |
| `POST /api/agentic/runs/:id/cancel`, `/pause`, `/resume` | A | si absentes au moment du code (A.5) ; mêmes protections que `/approve` |
| `GET /api/bureau/team` | B | projection d'équipe au niveau en vigueur, postes rattachés au demandeur |
| `GET /api/bureau/team/seats/:seatId` | B | un poste ; écrit `bureau.team.view` |
| `GET /api/bureau/me/visibility` | B | miroir « Ce que voit mon responsable » et journal des consultations |
| `POST /api/bureau/team/settings`, `POST /api/bureau/team/attestation` | B | administrateur seulement ; refus sans attestations |
| `POST /api/bureau/me/shares` | B | partager ou retirer un travail (niveau 3) |

### C.3 Transport WebSocket

- **Partie A** : `bureau.update` passe par le `/ws` existant (`app.ts:913`) ; le client applique un
  réducteur pur `src/web/lib/bureau_view.ts` ; à la reconnexion, rechargement de l'instantané
  (`onReconnect`, `src/web/lib/ws.ts:13-20`), comme pour les autres vues ; aucun nouvel
  endpoint WS.
- **Partie B, prérequis bloquant** : routage par destinataire. Aujourd'hui `broadcast` écrit sur
  toutes les sockets de `clients` (`app.ts:829-838`) et seule `authedSockets` relie une socket à
  sa session (`app.ts:800-806`). La PR B1 ajoute la liaison socket → utilisateur (spec 014),
  une fonction `sendTo(userIds, event)` et l'abonnement explicite `{ type: "bureau.subscribe",
  scope: "me" | "team" }`, vérifié côté serveur à chaque émission (rôle et rattachement relus,
  pas seulement à l'abonnement). Les événements bruts (`cli.*`, `message.*`) d'un salarié ne sont
  jamais envoyés à un autre utilisateur ; seule la projection d'équipe minimisée l'est.

### C.4 Sécurité et permissions

- Toutes les routes derrière l'authentification de session globale et le contrôle d'origine
  (`app.ts:720-749` cités par la spec 008) ; corps stricts, 400 sur champ inconnu (patron spec
  021).
- Partie A : un seul rôle (le propriétaire de l'instance). Partie B : salarié (son bureau, son
  miroir, ses partages), responsable (postes rattachés, ses validations), administrateur
  (réglages, attestations, sans accès aux postes s'il n'est pas responsable).
- Les données de la vue d'équipe ne sont exposées à aucune IA (aucun outil MCP, aucun contexte
  injecté), ni à Telegram, ni aux notifications push au-delà de « une validation vous attend ».
- Audit : `settings.bureau`, `bureau.action`, `bureau.team.settings`, `bureau.team.attestation`,
  `bureau.team.view`, `bureau.team.share` ; clés ajoutées à `CHAMPS_AUDIT_AUTORISES`
  (`audit_view.ts`, spec 008) ; payloads sans contenu.
- Le kill-switch `autonomy.halt` prime : le bureau le montre, ne le contourne pas.

---

## Gates

| Gate | Défaut | Effet |
|---|---|---|
| `bureau.enabled` | OFF | routes, événements `bureau.update` et module web absents tant qu'OFF ; s'ajoute à l'écran Fonctions (spec 021, groupe Essentiel) |
| `bureau.animations` | suit `prefers-reduced-motion` | `full`, `reduced`, `none` ; réglage par utilisateur |
| `bureau.seasonal.enabled` | OFF | thèmes saisonniers |
| `bureau.stale_after_s` | 120 | délai avant « pas de nouvelles » |
| `bureau.team.enabled` | OFF | partie B ; activable seulement en édition Équipe, après attestations (B.5) ; groupe Avancé avec confirmation |
| `bureau.team.level` | 1 | niveau de détail |

## Ordre de livraison (PR ≤ 400 lignes, tests compris, gates OFF à chaque étape)

| # | Branche | Contenu | Dépend de | Taille |
|---|---|---|---|---|
| A1 | `feat/bureau-projection-*` | `bureau/projection.ts` pur, table A.3 en données, priorité, coalescence, staleness ; traces figées | | ~380 |
| A2 | `feat/bureau-sources-*` | `agentId` sur les runs CLI, `skill.used`, `question.*`, `approval.*`, `autonomy.halted`, observateur de `broadcast`, `GET /api/bureau`, gate | A1 | ~380 |
| A3 | `feat/bureau-liste-*` | vue liste simple accessible, `bureau_view.ts`, région live, entrée dans « Travaux » | A2 | ~300 |
| A4 | `feat/bureau-scene-*` | scène DOM + CSS avec dessins provisoires géométriques, lieux, bulles, trois niveaux d'animation, bouton pause des animations | A3 | ~400 |
| A5 | `feat/bureau-panneau-*` | panneau détaillé (tâche, plan, étapes, fichiers et outils, coût, garde-fou, historique), `GET /api/bureau/agents/:id` | A3 | ~400 |
| A6a | `feat/bureau-arreter-*` | Arrêter par surface, routes manquantes, confirmation, audit | A5 | ~300 |
| A6b | `feat/bureau-pause-*` | pause coopérative boucle agentique et moteur, Reprendre, bouton grisé motivé pour les CLI | A6a | ~350 |
| A7 | `feat/bureau-quota-*` | branchement `quota.update` (machine à café, jauges) | A4, spec 017 livrée | ~200 |
| A8 | `feat/bureau-dessins-v1-*` | dessins définitifs, `ATTRIBUTION.md`, test d'empreintes | A4, contrat signé | dessins + ~80 |
| A9 | `feat/bureau-decors-saisons-*` | trois décors, quatre saisons, réglages | A8 | ~300 |
| A10 | `feat/bureau-mobile-*` | liste par défaut, scène en blocs, feuille du bas | A4, A5 | ~250 |
| A11 | `test/bureau-e2e-a11y-*` | e2e, axe-core, budgets de performance, mouvement réduit | A4 à A10 | ~350 |
| | **Point de décision** | test utilisateur « moins de 10 s » (A.11) ; Bibi décide la mise en avant | A11 | |
| B0 | `docs/bureau-equipe-juridique-*` | note juridique validée, modèle de notice salariés, fiche de registre | juriste | doc |
| B1 | `feat/ws-routage-utilisateur-*` | liaison socket → utilisateur, `sendTo`, abonnement vérifié | spec 014 livrée | ~350 |
| B2 | `feat/bureau-equipe-projection-*` | projection d'équipe minimisée par niveau, schéma strict, liste noire de champs | B1, A1 | ~400 |
| B3 | `feat/bureau-equipe-vue-*` | open space des postes (DOM ; PixiJS seulement si la mesure l'exige), journal des consultations | B2 | ~400 |
| B4 | `feat/bureau-equipe-salarie-*` | miroir « Ce que voit mon responsable », « Qui a consulté mon poste », partages | B2 | ~350 |
| B5 | `feat/bureau-equipe-admin-*` | réglages, attestations, préavis, plage horaire | B2, B0 | ~350 |
| B6 | `feat/bureau-equipe-validations-budgets-*` | validations du responsable, budgets et quotas par personne | B3, specs 011 et 017 | ~300 |

## Risques et parades

- **Théâtre au lieu de vérité** (une scène qui a l'air de travailler alors que rien ne se passe).
  *Parade* : règle « événement réel ou rien », staleness, « état inconnu », test de A.11.
- **Mauvaise attribution** (une action montrée sur la mauvaise IA). *Parade* : `agentId` posé au
  lancement du run, jamais deviné ; à défaut, poste « Mission » neutre.
- **Distraction** : on regarde le bureau au lieu de travailler. *Parade* : pas de son, pas de
  notification nouvelle, animations réduites possibles, la liste reste la vue de travail ;
  mesurer l'usage dans les pilotes (spec 018), sans optimiser le temps passé.
- **Coût et délai des dessins.** *Parade* : dessins provisoires géométriques dès A4, produit
  utilisable sans illustrateur ; devis comparés (question 6).
- **Ressemblance involontaire** avec Munder Difflin ou *The Office*. *Parade* : brief d'illustration
  qui l'interdit, revue de Bibi avant achat, aucun asset tiers.
- **Marques des fournisseurs** (noms et couleurs de Claude, Codex, Gemini…). *Parade* : nom en
  texte seulement, aucun logo dans le personnage, avis du juriste (question 13).
- **Performances sur machine modeste.** *Parade* : budgets mesurés en CI, mode réduit, arrêt hors
  écran.
- **Fuite entre utilisateurs** (partie B) par le `broadcast` global. *Parade* : B1 bloquante,
  tests à trois sessions.
- **Perception de surveillance** et risque légal (partie B). *Parade* : section B.5, niveau 1 par
  défaut, miroir, journal, activation conditionnée, CGV, juriste avant la vente.
- **Glissement vers l'évaluation** (demande client d'un « classement » ou d'un résumé par IA).
  *Parade* : interdit par cette spec et par la question 16 ; toute demande de ce type rouvre la
  qualification AI Act et passe par Bibi.
- **Pause trompeuse** sur un CLI qui ne sait pas s'arrêter proprement. *Parade* : bouton grisé avec
  la raison, seul Arrêter est proposé.

## Questions fermées pour Bibi

Réponds par oui ou non ; la recommandation est indiquée.

1. **Style** : des personnages en pixel art vus de dessus, mais avec nos propres couleurs, nos
   propres personnages et nos propres décors ? *Recommandé : oui.* (Sinon : dessin plat moderne.)
2. **Personnages** : des petits robots ou créatures plutôt que des humains, pour qu'on voie tout de
   suite que ce sont des IA ? *Recommandé : oui.*
3. **boby le chien** : le chien du logo devient le chef de bureau, qui n'apparaît que quand boby
   protège un travail (refus, garde-fou, arrêt d'urgence) ? *Recommandé : oui.*
4. **Nom** : l'écran s'appelle « Le bureau » ? *Recommandé : oui.*
5. **Dessins** : on fait dessiner les personnages et les décors par un illustrateur, avec un
   contrat écrit qui cède les droits à l'éditeur de boby, plutôt que par une IA ?
   *Recommandé : oui.*
6. **Devis** : on demande au moins trois devis d'illustrateurs et tu fixes le plafond avant de
   signer ? *Recommandé : oui.*
7. **Saisons** : thèmes saisonniers coupés par défaut, quatre saisons neutres seulement, sans fêtes
   religieuses ou nationales ? *Recommandé : oui.*
8. **Son** : aucun son par défaut ? *Recommandé : oui.*
9. **Téléphone** : sur téléphone, la liste simple s'affiche d'abord, le bureau dessiné en option ?
   *Recommandé : oui.*
10. **Place** : le bureau est une vue de « Travaux », et « Ma journée » reste l'écran d'accueil ?
    *Recommandé : oui.*
11. **Pause** : on accepte que « Pause » ne marche que sur les tâches que boby pilote lui-même, et
    que pour Claude Code et Codex il n'y ait que « Arrêter » au début ? *Recommandé : oui.*
12. **Rendu** : on commence sans bibliothèque graphique (HTML et CSS), et on ne prend PixiJS que si
    la version entreprise avec beaucoup de postes le rend nécessaire ? *Recommandé : oui.*
13. **Noms des IA** : les personnages portent le nom de l'IA (« Claude », « Codex ») en texte, sans
    logo, et on fait vérifier par le juriste ? *Recommandé : oui.*
14. **Décors** : trois décors au départ (open space, boutique, atelier) ? *Recommandé : oui.*
15. **Test** : on ne met le bureau en avant qu'après le test « qui fait quoi en moins de 10
    secondes » réussi ? *Recommandé : oui.*
16. **Version entreprise, pas de score** : confirmes-tu que la vue entreprise ne contiendra jamais
    de score, de note, de classement ni de comparaison entre salariés ? *Recommandé : oui.*
17. **Version entreprise, détail** : par défaut le responsable voit seulement l'état des travaux,
    les quotas, les budgets et ses validations ; les titres sont une option de l'entreprise ; le
    détail d'un travail n'est visible que si le salarié le partage lui-même ? *Recommandé : oui.*
18. **Version entreprise, mise en route** : la vue entreprise reste bloquée tant que l'entreprise
    n'a pas déclaré avoir informé ses salariés (et consulté son CSE si elle a 50 salariés ou
    plus), et un niveau de détail plus large n'entre en vigueur qu'après un préavis affiché aux
    salariés ? *Recommandé : oui.*
19. **Juriste** : on fait valider la partie B (droit du travail, RGPD, AI Act, CGV) par un juriste
    avant de vendre l'offre Équipe ? *Recommandé : oui.*
20. **Ordre** : partie A d'abord, partie B seulement après la spec 014 (plusieurs sièges) et la
    validation du juriste ? *Recommandé : oui.*
