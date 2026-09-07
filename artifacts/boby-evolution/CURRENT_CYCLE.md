# CURRENT_CYCLE — SELF_EVOLUTION_INTAKE_V1

Fichier d'état unique du cycle (avec `FEATURE_LEDGER.json`). Mis à jour à chaque étape.
Statuts : VERIFIED / UNPROVEN / NOT_RUN / CANDIDATE / FAILED / BLOCKED / DO_NOT_DEPLOY.

## Objectif courant

Construire et vérifier le premier parcours d'évolution de Boby : depuis l'écran Moteur,
saisir un objectif d'évolution → mission persistante, distincte d'un auto-audit, préparée
dans le clone isolé `boby-self`, présentée à l'approbation (statut `awaiting_plan_approval`).

## Base vérifiée (2026-09-04)

- Dépôt live : `/home/ubuntu/council-chat` (checkout de production, service `boby.service` actif,
  `https://myboby.org` → HTTP 200 observé le 2026-09-04).
- Branche : `feat/v330-proof-pack-canary-lot2`, HEAD `13a690cf12062fa8d53be6a6cc06ca4dfb263c45`,
  37 commits d'avance sur origin, 0 de retard — conforme aux éléments de départ.
- Non commité dans le live : `docs/CDC_BOBY.md` (+166 lignes, sha256
  `3688d43756e620195836193364ae18f991d3c775d0433e97960522338b9802a8`). À PRÉSERVER : jamais
  touché par ce cycle (le worktree part du HEAD commité, sans cette modification).
- Gemini : `killswitch:gemini=1` dans `settings` (lecture seule `sqlite3 -readonly`). Suspendu.
- Prod : `engine.enabled=true`, `engine.plan_approval.enabled=true` (lecture seule).

## Workspace

- Worktree isolé : `/home/ubuntu/boby-evolution/intake-v1`
  (`git worktree add … -b feat/self-evolution-intake-v1 13a690cf…`, arbre propre au départ).
- `node_modules` = lien symbolique vers `/home/ubuntu/council-chat/node_modules` (usage lecture).
- Preuves : `/home/ubuntu/boby-evolution/proofs-intake-v1/` (hors dépôt : `/home/ubuntu/boby-evolution/proofs-intake-v1/`).

## Faits observés dans le code (base 13a690c)

| Fait | Où |
|---|---|
| `POST /api/engine/audit-self` : gouvernance (403) → kill-switch (403) → anti-concurrence longue (409) → verrou court (409) → `ensureSelfAuditWorkspace()` → `createConversation("Auto-audit de boby","projet",projectId)` → `runEngine(...)` en arrière-plan → 202 | `src/server/engine/routes.ts:165-233` |
| `/api/engine/run` valide le body (400) AVANT `engine.enabled` (403) — précédent pour l'ordre des gardes | `src/server/engine/routes.ts:102-131` |
| Clone shallow `file://<live>` sous `PROJECTS_ROOT/boby-self/repo`, live jamais écrit | `src/server/engine/self_audit.ts` |
| `engine_runs` n'a AUCUN champ distinguant audit / évolution ; migrations idempotentes par `ALTER TABLE … ADD COLUMN` | `src/server/db.ts:761-786` |
| `runEngine` crée le run (sync, avant le 1er await) puis audite `engine.start` ; avec 0 participant et `plan_approval` ON → pause `awaiting_plan_approval` sans appel IA | `src/server/engine/run_engine.ts:456-720` |
| Aucune route ne crée d'événement d'audit dédié au lancement d'un self-audit (seul `engine.start` générique) | `routes.ts:165-233` |
| `reconcileEngineRunsAtBoot()` passe `awaiting_plan_approval` → `interrupted` au redémarrage (`src/server/index.ts:376`) | `src/server/engine/store.ts:263-273` |
| `getOperationalConnectors()` dépend d'une santé d'inférence EN MÉMOIRE → processus neuf = 0 participant | `src/server/connectors/registry.ts:133` |
| Panneau Moteur : un seul bouton « Auto-audit de boby », POST body `{}` ; missions actives via `GET /api/engine/runs?scope=active` | `src/web/components/EngineRunsPanel.tsx:387-440` |
| Aucun test de composant React (pas de jsdom) ; tests UI = Playwright `tests/e2e/*.e2e.test.mjs` sur instance labo (`harness.mjs`, SQLite jetable, login par jeton) | `tests/e2e/harness.mjs`, `tests/e2e/lab-server.mjs` |
| `GET /api/audit` exige `BOBY_AUDIT_API_ENABLED=1` (absent de l'allowlist labo) | `src/server/app.ts:1261` |
| `engine.enabled` n'a pas d'API de bascule : setting SQLite | `src/server/engine/config.ts:9` |

## Baseline — 12 parcours structurants (passe unique, lecture seule + tests existants)

| # | Parcours | Statut baseline | Preuve minimale | Conséquence sur la tranche |
|---|---|---|---|---|
| 1 | Racine publique | VERIFIED | `curl https://myboby.org/` → 200 (2026-09-04, session) | aucune |
| 2 | Authentification | VERIFIED (candidate) / NOT_RUN (prod) | labo : login par jeton 200 + cookie `hermes_session` réutilisé après redémarrage (`green/evolve_self_restart.txt`, `green/evolve_self.e2e.txt`) ; prod non testée (pas de compte de test) | aucune |
| 3 | Conversation | VERIFIED (candidate) | conversation 'projet' « Évolution de boby — … » créée et rouverte (`e2e/journal.json`, `green/evolve_self_restart.txt`) | aucune |
| 4 | Connecteurs | NOT_RUN | hors tranche | aucune (0 participant en labo, voulu : 0 appel IA) |
| 5 | Projet | VERIFIED (candidate) | projet `boby-self` + clone peuplé, cible affichée « boby (self-audit) (boby-self) » (`e2e/03-mission-creee.png`) | aucune |
| 6 | Affichage Moteur | VERIFIED (candidate) | `e2e/01-moteur-avant.png` ; suites existantes `dev_studio` 10/10 et `a11y` 12/12 (`green/`) | aucune |
| 7 | Création run moteur | VERIFIED (unitaire) | `/home/ubuntu/boby-evolution/proofs-intake-v1/baseline/routes_audit_self.test.txt` : 3/3 PASS (202, conversation, projet, clone, live intact) | pipeline réutilisé |
| 8 | Persistance run | VERIFIED (candidate) | rafraîchissement (`e2e/04-*.png`) + redémarrage processus (`green/evolve_self_restart.txt`, `e2e/05-*.png`) : mission, mode, objectif retrouvés | aucune |
| 9 | Approbation plan | NOT_RUN | `POST /api/engine/runs/:id/approve-plan` (`routes.ts:440+`) ; hors tranche (déclencherait l'exécution) | aucune |
| 10 | Missions actives | VERIFIED (candidate) | `GET /api/engine/runs?scope=active` contient la mission (mode=evolution) — `journal.json` étape « mission active listée » | aucune |
| 11 | Journal d'audit | VERIFIED (base) / NOT_RUN (API) | événement `engine.evolve_self` en base (`green/routes_evolve_self+audit_self.txt`) ; `GET /api/audit` exige `BOBY_AUDIT_API_ENABLED=1`, absent en labo | aucune |
| 12 | Redémarrage / récupération | VERIFIED (candidate, labo) | 2 processus, même base : conversation/mission/mode/objectif retrouvés, statut `awaiting_plan_approval` ; en prod `reconcileEngineRunsAtBoot` le passerait à `interrupted` (`store.ts:263`) | reprise = MISSION_RESUME_V1 (hors cycle) |

Suite moteur complète à la base (`/home/ubuntu/boby-evolution/proofs-intake-v1/baseline/engine_suite_base.txt`) : 137 PASS / 5 FAIL,
les 5 échecs = `verify_step.test.ts` + tests sandbox (Docker/runner non joignables depuis ce
worktree, hors tranche). Référence de comparaison après implémentation : mêmes 5, pas un de plus.

## Décision d'architecture (avant tout changement)

- Route distincte `POST /api/engine/evolve-self` ; `POST /api/engine/audit-self` conservée.
- Factorisation dans `routes.ts` d'une fonction commune (gardes → verrou → clone → conversation →
  `runEngine`) paramétrée par `{ mode, title, goal }`. Aucun second orchestrateur.
- Persistance du mode : colonne `engine_runs.mode` (`engine` | `audit` | `evolution`, défaut
  `engine`) par `ALTER TABLE` idempotent (même pattern que `confirm_id`). Pas de nouvelle table.
- Validation serveur : objectif string obligatoire, longueur (après trim) 20 ≤ n ≤ 4000, 400 sinon,
  AVANT les gardes 403/409 (précédent `/api/engine/run`).
- Événement d'audit distinct `engine.evolve_self` (acteur = utilisateur) au moment de la création.
- UI : section « Faire évoluer Boby » dans `EngineRunsPanel.tsx` (textarea + compteur + bouton
  désactivé < 20), garde double-clic (`startingRef` existant), erreur dans la bannière existante.

## Fichiers qui seront modifiés (et pourquoi)

| Fichier | Raison |
|---|---|
| `src/server/db.ts` | colonne `engine_runs.mode` (ALTER idempotent) |
| `src/server/engine/store.ts` | type `EngineRunRow.mode`, INSERT, mapping ligne → run |
| `src/server/engine/run_engine.ts` | `RunEngineOptions.mode` transmis à `createEngineRun` |
| `src/server/engine/routes.ts` | route `evolve-self`, validation, factorisation, audit |
| `src/server/engine/routes_evolve_self.test.ts` | tests serveur (nouveau) |
| `src/server/engine/evolve_self_restart.test.ts` | test persistance/redémarrage (nouveau) |
| `src/server/db_migrate_add_column.test.ts` | test fail-closed de la migration `mode` (nouveau, finalisation) |
| `src/web/components/EngineRunsPanel.tsx` | section « Faire évoluer Boby », affichage du mode |
| `tests/e2e/evolve_self.e2e.test.mjs` | tests navigateur (nouveau) |
| `artifacts/boby-evolution/*` | état du cycle |

Hors périmètre explicite : `docs/CDC_BOBY.md`, `src/server/safety/**`, `self_audit.ts` (clone
inchangé), `plan_approval.ts`, connecteurs/Gemini, `deploy/**`, réseau, sudo, `.gitignore`.

## Tests rouges (avant implémentation, base 13a690c)

- `src/server/engine/routes_evolve_self.test.ts` : 0 PASS / 10 FAIL — raison attendue : `404 !== 400`
  (route `/api/engine/evolve-self` absente) et `mode` `undefined` sur l'auto-audit.
  Preuve : `/home/ubuntu/boby-evolution/proofs-intake-v1/red/routes_evolve_self.red.txt`.
- `src/server/engine/evolve_self_restart.test.ts` : preuve `/home/ubuntu/boby-evolution/proofs-intake-v1/red/evolve_self_restart.red.txt`.
- `tests/e2e/evolve_self.e2e.test.mjs` : preuve `/home/ubuntu/boby-evolution/proofs-intake-v1/red/evolve_self.e2e.red.txt` (+ `red/e2e/`).
- Harnais e2e : ajout additif `restartServer()` dans `tests/e2e/harness.mjs` (relance du serveur
  labo sur la même base) — requis par le parcours navigateur « redémarrage ».

## Tests verts (après implémentation, worktree = base 13a690c + diff candidat)

| Contrôle | Résultat | Preuve |
|---|---|---|
| Serveur ciblé : `routes_evolve_self.test.ts` (10) + `routes_audit_self.test.ts` (3) | 13/13 PASS | `/home/ubuntu/boby-evolution/proofs-intake-v1/green/routes_evolve_self+audit_self.txt` |
| Persistance / redémarrage : `evolve_self_restart.test.ts` (2 processus, même base) | 1/1 PASS — statut après redémarrage labo : `awaiting_plan_approval` | `/home/ubuntu/boby-evolution/proofs-intake-v1/green/evolve_self_restart.txt` |
| Navigateur candidat : `tests/e2e/evolve_self.e2e.test.mjs` (Chromium, port 8823) | 4/4 PASS — 3 tests contrat UI + 1 parcours réel (création, refus court, actives, rafraîchissement, redémarrage, auto-audit, live inchangé) | `/home/ubuntu/boby-evolution/proofs-intake-v1/green/evolve_self.e2e.txt`, captures `/home/ubuntu/boby-evolution/proofs-intake-v1/e2e/01..05-*.png`, `/home/ubuntu/boby-evolution/proofs-intake-v1/e2e/journal.json` |
| TypeScript `tsc --noEmit` | PASS (exit 0) | `/home/ubuntu/boby-evolution/proofs-intake-v1/green/tsc.txt` |
| Suite `src/web/lib` (`npm run test:web`) | 124/124 PASS | `/home/ubuntu/boby-evolution/proofs-intake-v1/green/test_web.txt` |
| Secrets `gitleaks git --staged --redact` | 0 fuite | `/home/ubuntu/boby-evolution/proofs-intake-v1/green/gitleaks.txt` |
| Suite moteur complète (`src/server/engine/*.test.ts`, série) | 148 PASS / 5 FAIL — les 5 mêmes qu'à la base (verify_step/sandbox Docker), aucun nouveau | `/home/ubuntu/boby-evolution/proofs-intake-v1/green/engine_suite_after.txt` |
| Suites navigateur existantes `dev_studio.e2e` / `a11y.e2e` | 10/10 et 12/12 PASS | `/home/ubuntu/boby-evolution/proofs-intake-v1/green/dev_studio.e2e.txt`, `a11y.e2e.txt` |
| Build web release (`npm run build`, 2 exécutions) | PASS, empreinte identique `WEB_RELEASE_PASS 68a9a687…` ×2 → déterministe ; aucun fichier suivi modifié | `/home/ubuntu/boby-evolution/proofs-intake-v1/green/build1.txt`, `build2.txt` |
| Analyse statique `semgrep` (p/default + p/security-audit + p/secrets, --error) | 0 finding | `/home/ubuntu/boby-evolution/proofs-intake-v1/green/semgrep.txt` |
| Hooks du dépôt `pre-commit run --files …` | 12 hooks PASS (whitespace, EOF, secrets, semgrep…), aucun fichier modifié | `/home/ubuntu/boby-evolution/proofs-intake-v1/green/pre-commit.txt` |
| Revue indépendante `scripts/cross-review.sh --base 13a690cf…` (Claude CLI + Codex CLI, lecture seule) | PASS (2e passe après correctifs : 0 CRITICAL / 0 HIGH ; Claude opus-4-7 : 0 finding ; Codex gpt-5.6-sol : 1 MEDIUM non bloquant consigné P3-MIGRATION-CATCH-ALL). 1re passe : FAIL (1 HIGH objectif brut dans l'audit WORM + 1 MEDIUM verrou non relâché) → corrigés, test ajouté | `/home/ubuntu/boby-evolution/proofs-intake-v1/green/cross-review.json`, `cross-review.err` |
| Couverture du diff (`npm run coverage:gate`) | FAILED (environnement) — la campagne `npm test` de la gate s'arrête sur 5 échecs de `src/server/continuity/runtime.test.ts` (sandbox Docker jugée indisponible par le runner de la gate), tous PRÉEXISTANTS à la base : le même fichier échoue 12/61 à `13a690c` sans le diff (`/home/ubuntu/boby-evolution/proofs-intake-v1/baseline/continuity_runtime_base.txt`). Pourcentage de couverture du diff NON CALCULÉ (campagne interrompue avant la mesure) → NOT_RUN. Aucun test de la tranche en échec ; gate release du dépôt non franchie sur ce VPS (même constat que le candidat du 24/08) | `/home/ubuntu/boby-evolution/proofs-intake-v1/green/coverage_gate.txt` |

Erreur factuelle de test consignée : `evolve_self_restart.test.ts` lisait deux fois le corps de
la réponse (`await created.text()` dans le message d'assertion puis `.json()`) → `Body is unusable`.
Corrigé (corps lu une fois, `JSON.parse`) sans toucher aux critères ; relance : PASS.

## Décisions

- Pas de trailer d'attribution IA dans le commit candidat : règle AGENTS.md §4 / CLAUDE.md §8
  (décision Bibi 6-juin) prime sur l'attribution par défaut de l'outil.
- `docs/CDC_BOBY.md` non modifié malgré AGENTS.md §5 : la mission l'interdit sans décision humaine.

## Tentatives échouées

- 1re exécution de `evolve_self_restart.test.ts` après implémentation : `Body is unusable` — erreur du test
  lui-même (double lecture du corps), corrigée ; aucune tentative échouée côté produit.

## Preuves (hors dépôt : `/home/ubuntu/boby-evolution/proofs-intake-v1/`)

- `baseline/` : `routes_audit_self.test.txt`, `engine_suite_base.txt`
- `red/` : `routes_evolve_self.red.txt`, `evolve_self_restart.red.txt`, `evolve_self.e2e.red.txt`
- `green/` : tests serveur, redémarrage, e2e, tsc, test_web, gitleaks, semgrep, pre-commit, suites
  moteur/dev_studio/a11y, build ×2, cross-review, coverage_gate
- `e2e/` : `01-moteur-avant.png`, `02-objectif-trop-court.png`, `03-mission-creee.png`,
  `04-apres-rafraichissement.png`, `05-apres-redemarrage.png`, `journal.json` (URL candidate
  `http://127.0.0.1:8823`, commit testé `13a690cf` + diff candidat, mission_id, résultat de chaque
  clic, erreurs console = les deux 400 attendus, appels réseau `/api/engine/*`)

## État Git

- Worktree `/home/ubuntu/boby-evolution/intake-v1`, branche `feat/self-evolution-intake-v1`, HEAD = `13a690c`
  (aucun commit créé). Index = diff fonctionnel exact (10 fichiers) de hash `2d52ba1cc79b19a24589b212563b46623e5fb1543612db08185d70932d38722d` ;
  `artifacts/boby-evolution/*` restaurés NON indexés ; aucune modification non indexée.
- **Signature = cérémonie Sigstore de Bibi** (`commit.gpgsign` + `gitsign`, OAuth interactif). Aucun code
  OAuth réutilisé, signature jamais désactivée, aucun commit non signé.
  Vérification du hash juste avant signature, puis les deux commits :
  ```
  cd ~/boby-evolution/intake-v1 && \
  git diff --no-color --no-ext-diff --no-textconv 13a690cf12062fa8d53be6a6cc06ca4dfb263c45 -- | sha256sum && \
  git commit -F ~/boby-evolution/proofs-intake-v1/final/commit_feat.txt && \
  git add artifacts/boby-evolution && git commit -F ~/boby-evolution/proofs-intake-v1/final/commit_docs.txt
  ```
  (le premier sha256 affiché doit être `2d52ba1cc79b19a24589b212563b46623e5fb1543612db08185d70932d38722d`).
- Live `/home/ubuntu/council-chat` : HEAD `13a690cf` inchangé, `git status` = `docs/CDC_BOBY.md` seul
  (préexistant, sha256 `3688d437…` identique). Rien poussé, rien mergé, rien déployé.

## Finalisation (2026-09-04, cycle de clôture)

- **Migration `engine_runs.mode` fail-closed** (`src/server/db.ts`, `migrateAddColumn`) : seule l'erreur
  `duplicate column name: mode` est tolérée ; toute autre erreur SQLite est relancée telle quelle (même objet :
  message, `code`, `errcode` intacts) et interrompt le démarrage. Les autres migrations ne sont pas modifiées.
- **Test `src/server/db_migrate_add_column.test.ts`** — rouge avant (3/4 : helper absent, et le démarrage sous
  verrou d'écriture s'arrêtait dans `applyContinuityMigrations` après avoir avalé « database is locked » sur
  la colonne `mode`, colonne absente) ; vert après (4/4 : idempotence unitaire et sur 2 démarrages réels,
  propagation de « Cannot add a PRIMARY KEY column », « no such table », doublon d'une autre colonne, et
  démarrage réel sous verrou interrompu DANS `migrateAddColumn` avec « database is locked »).
  Correction factuelle consignée : le cas « NOT NULL sans défaut » n'est plus une erreur sur une table vide
  (SQLite 3.51.3) → remplacé par « PRIMARY KEY », refusé quel que soit le contenu. Critères inchangés.
- **Gates finales** (`/home/ubuntu/boby-evolution/proofs-intake-v1/final/`) : migration 4/4 ; serveur 13/13 ;
  redémarrage 1/1 ; Playwright 4/4 (`final/e2e/`) ; `tsc` 0 ; `test:web` 124/124 ; suite moteur 148 PASS /
  5 FAIL identiques à `13a690cf` (`final/engine_suite_base_13a690cf.txt`, reproduits sur la base) ; build
  release ×2 `WEB_RELEASE_PASS 68a9a687…` identique ; gitleaks 0 ; semgrep 0 ; pre-commit PASS ;
  `git diff --cached --check` 0.
- **Diff fonctionnel exact à signer** (code + migrations + tests, sans `artifacts/`) :
  `git diff --no-color --no-ext-diff --no-textconv 13a690cf12062fa8d53be6a6cc06ca4dfb263c45 -- | sha256sum`
  = `2d52ba1cc79b19a24589b212563b46623e5fb1543612db08185d70932d38722d` (10 fichiers, +1033/−45).
- **Revue indépendante finale** (`scripts/cross-review.sh --base 13a690cf…`, `final/cross-review-final.json`) :
  `diff_sha256` = `reconstruction_sha256` = `2d52ba1cc79b19a24589b212563b46623e5fb1543612db08185d70932d38722d`,
  Claude Code 2.1.260 / claude-opus-4-7 COMPLETED 0 finding ; Codex CLI 0.149.0 / gpt-5.6-sol COMPLETED
  0 finding ; counts CRITICAL 0 / HIGH 0 / MEDIUM 0 / LOW 0 ; postconditions `git_unchanged=true`,
  `chunks_reconstruct_diff=true` ; verdict **PASS**. Hash recalculé après la revue : identique
  (`final/functional_diff_sha256_after_review.txt`). Aucun fichier fonctionnel modifié depuis.
- Les deux artefacts de ce dossier ont été placés hors du worktree pendant la revue
  (`final/artifacts-backup/`, sauvegarde avec SHA256SUMS), puis restaurés NON indexés : le premier commit
  ne contient que le diff fonctionnel ; le second (`docs(evolution): preuves finales de
  SELF_EVOLUTION_INTAKE_V1`) les ajoute.

## Statut de la tranche

SELF_EVOLUTION_INTAKE_V1 = **DEPLOYED** (mis à jour le 2026-09-05, cf. « Clôture » en fin de fichier).

> Historique conservé : au moment de la rédaction initiale, la tranche était VERIFIED avec
> DO_NOT_DEPLOY=true et une décision Bibi requise. Cette phrase est datée et n'est plus l'état
> courant — la suite a eu lieu.

## Comparaison limitée au parcours d'intake (docs officielles consultées le 2026-09-04)

Périmètre strict : lancement d'une tâche produit, travail en arrière-plan, persistance, isolation,
preuves, coût observable. Statuts : VERIFIED_PRESENT / VERIFIED_ABSENT / PARTIAL / UNKNOWN.
L'absence d'information n'est jamais VERIFIED_ABSENT.

| Critère | Boby (INTAKE_V1, ce cycle) | Devin (docs.devin.ai) | Cursor Cloud Agents (cursor.com/docs/cloud-agent) | Codex cloud (learn.chatgpt.com/docs/cloud) | Hermes Agent (Nous Research, open-source MIT — hermes-agent.nousresearch.com) |
|---|---|---|---|---|---|
| Lancement d'une tâche produit | VERIFIED_PRESENT — section « Faire évoluer Boby » → mission | VERIFIED_PRESENT — app web, Slack/Teams, CLI, API | VERIFIED_PRESENT — web, desktop, iOS, Slack, GitHub/Bitbucket, Linear, API | VERIFIED_PRESENT — Codex cloud, GitHub, GitLab, Linear, Slack | VERIFIED_PRESENT — chat CLI / plateformes de messagerie |
| Travail en arrière-plan | PARTIAL — `runEngine` non bloquant (202), mais s'arrête à l'approbation ; pas de reprise après redémarrage (MISSION_RESUME_V1) | PARTIAL — sessions autonomes, reprise `devin -c` / `-r` ; asynchronisme non explicité dans la page consultée | VERIFIED_PRESENT — agents parallèles en VM cloud, suivi multi-appareils | VERIFIED_PRESENT — « let them continue while you work on something else », tâches parallèles | VERIFIED_PRESENT — tâches planifiées (cron), pause/reprise |
| Persistance | VERIFIED_PRESENT — mission, mode, objectif retrouvés après redémarrage (labo) ; statut passe `interrupted` en prod | PARTIAL — workspace réinitialisé à un snapshot à chaque session ; fichiers non commités perdus ; reprise de session possible | PARTIAL — follow-ups possibles ; mécanique de persistance non détaillée | PARTIAL — historique des tâches, follow-ups | VERIFIED_PRESENT — mémoire `MEMORY.md`/`USER.md` persistante entre sessions |
| Isolation | VERIFIED_PRESENT — clone shallow `boby-self`, live jamais écrit (test git status vide) | VERIFIED_PRESENT — VM/sandbox par session, snapshot machine | VERIFIED_PRESENT — VM isolée, branche séparée | VERIFIED_PRESENT — environnements cloud isolés | PARTIAL — `delegate_task` isolé, exécution RPC sandboxée ; détails conteneur non vus |
| Preuves | PARTIAL — plan à juger + tests/captures de CE cycle ; pas encore de preuve produite PAR la mission (PROOF_V1) | PARTIAL — PR + CI ; captures non vues dans la page consultée | VERIFIED_PRESENT — PR, captures, vidéos, logs | VERIFIED_PRESENT — résumé + diff, revues, PR | PARTIAL — checkpoints/snapshots, diffs |
| Coût observable | UNKNOWN — 0 appel fournisseur dans ce parcours ; compteur UI local ; pas de coût par mission (COST_GOVERNANCE_V1) | VERIFIED_PRESENT — ACU par session, cumulés à la reprise | VERIFIED_PRESENT — tarif API + plafond de dépense | UNKNOWN — non traité dans la page consultée | UNKNOWN — non traité dans la page consultée |

Sources : https://docs.devin.ai/ , https://docs.devin.ai/product-guides/session-insights , https://docs.devin.ai/admin/billing/usage ,
https://docs.devin.ai/cli/essential-commands , https://cursor.com/docs/cloud-agent , https://learn.chatgpt.com/docs/cloud ,
https://hermes-agent.nousresearch.com/docs/user-guide/features/overview .

## Prochaine action unique

~~Ouvrir une nouvelle cérémonie Sigstore…~~ **FAITE.** Voir « Clôture » ci-dessous.

## Clôture du cycle — 2026-09-05 (BOBY-AUDIT-0010)

L'audit externe du 2026-09-04 a relevé que ce fichier et `FEATURE_LEDGER.json` décrivaient
encore la base `13a690cf`, une « signature à réaliser » et `DO_NOT_DEPLOY=true`, alors que la
suite avait déjà eu lieu. Un registre qui décrit un état révolu est pire qu'un registre absent :
il fait croire qu'une décision reste à prendre.

État réel, vérifié sur les artefacts (audit externe §22) :

| Fait | Valeur |
|---|---|
| Cérémonie de signature | FAITE — 7 commits de la PR #185 signés Sigstore/gitsign, entrée Rekor validée, claims de certificat validés |
| Fusion | PR #185 fusionnée ; merge `07979092fb1adc0efcef4b8e6af1a5b56c7e6b52` signé PGP web-flow GitHub |
| Déploiement | FAIT — `boby.service` sert ce commit (arbre `b4ccd15f1f14f8faaf787c8b84ea6535733ef511`) |
| `DO_NOT_DEPLOY` | LEVÉ (obsolète) |
| Base du registre | `07979092…` (était `13a690cf…`) |

Ce que la clôture NE dit pas : que la tranche est sans défaut. L'audit externe a ouvert
13 contrôles en échec et 16 findings sur ce même commit ; leur remédiation est un chantier
distinct, tracé hors de ce registre. En particulier, la ligne « Persistance » du tableau
comparatif ci-dessus — « statut passe `interrupted` en prod » — était un défaut RÉEL
(BOBY-AUDIT-0003 / MISSION_RESUME_V1) et non une limite acceptée ; il est corrigé par la
remédiation, pas par ce cycle.
