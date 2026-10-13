# 007 — Garde-fou gradué des runs autonomes

- **Statut** : draft (spec seule, code à venir après revue)
- **Auteur** : Claude (mandat Bibi, session du 13 octobre 2026)
- **Date** : 2026-10-13
- **Lien PR** : <à remplir au merge>
- **Supersedes** : —
- **Veille** : `docs/briefs/VEILLE-FEATURES-2026-10-13.md` §3 ligne 6 (Munder Difflin
  breaker `healthy→steering→constrained→stopped`, Devin plafonds ACU ; boby « partiel » :
  cap $ par run, budget quotidien, kill-switch, mais ni détection de boucle ni palier
  « steer »).

---

## Goal

Quand un run autonome de boby tourne en rond, enchaîne les erreurs ou brûle du budget,
boby le redresse d'abord (message de pilotage), le bride ensuite (outils à effet de bord
refusés), et ne l'arrête qu'en dernier recours, un cran par battement, en laissant dans
l'audit et le cockpit la trace lisible du pourquoi.

## Non-goals

- Pas de nouveau kill-switch : `autonomy.halt`, le plafond $ par run (`cost_exceeded`),
  `maxIterations`/`maxToolCalls` et la coupure sur échec identique répété (`failureKey`)
  restent tels quels ; le garde-fou s'intercale **en amont** d'eux.
- Pas de retry des erreurs du driver : `driver.complete` qui lève reste terminal
  (`agentic/loop.ts:616-621`). La série d'erreurs comptée est celle des **outils**.
- Pas de pilotage d'un processus CLI enfant en vol (`claude -p`, `codex exec`) : sans
  hooks, un job ne peut être que différé ou gelé. Les hooks `--settings` sont la vague 2.
- Pas de comptage de tokens réels : `ChatWithToolsResult` ne porte pas de `usage`
  (`connectors/openrouter_base.ts:340-349`) ; la vélocité reste une estimation par
  caractères, désactivée par défaut.
- Pas de garde-fou sur le chat conversationnel ni sur les workflows DAG (`executor.ts`) ;
  pas d'écran de réglage : une route settings et des badges, rien de plus.

## Constraints

- **Sécurité** : `src/server/safety/` intouchable. Le message de pilotage est un gabarit
  statique du serveur (jamais de texte modèle ni de sortie d'outil dedans). Les motifs
  persistés passent par `redactText` comme les erreurs de `terminal()` (`loop.ts:747`).
  Sortie LLM et MCP restent UNTRUSTED (`UNTRUSTED_TOOL_OUTPUT_GUARD`, `loop.ts:361`).
- **Gouvernance** : `guard.enabled` défaut **ON** mais échelle plafonnée à `constrained` ;
  `guard.hard_stop` défaut **OFF** (comme Munder `hardStop:false`, `breaker.ts:91`, et
  Hermes `hard_stop_enabled=False`, `tool_guardrails.py:72`). Sans opt-in de Bibi le
  garde-fou retire des capacités, il ne tue rien. Les arrêts durs existants sont inchangés.
- **Kill-switch** : `isAutonomyHalted()` est évalué avant le garde-fou à chaque battement
  (`loop.ts:572-581`) ; un halt prime sur tout palier.
- **Budget** : le plafond $ par run (`agentic.cost.max_usd_per_run`, défaut 2,00 $,
  `agentic/cost.ts:89-100`) reste la borne dure. Le budget quotidien (`billing/budget.ts`,
  `assertWithinBudget` 120-127) devient un déclencheur gradué à 80 %, et la boucle
  agentique y enregistre enfin sa dépense via `recordAgentCall` (133-146) avec un
  `CallKind` `"agentic"` : aujourd'hui seuls `jobs/runner.ts:150-187`,
  `jobs/council-runner.ts:292-294` et les routines le font.
- **Chirurgie** : un module pur `src/server/guard/run_guard.ts` (politique sans I/O, patron
  Munder `breaker.ts:1-25`), un `guard/config.ts` (settings), puis des ancrages minimaux :
  4 dans `agentic/loop.ts`, 2 dans `engine/run_engine.ts`, 1 dans `jobs/pipeline.ts`,
  1 dans `routines/scheduler.ts`, 1 méthode de recorder, 2 colonnes, 1 route, 2 badges.
- **Données** : colonnes `guard_level TEXT`, `guard_reason TEXT` sur `agentic_runs` et
  `engine_runs` par `ALTER TABLE … ADD COLUMN` dans un `try` (patron `db.ts:124-125`).
  Compteurs de palier **en mémoire** par run, non persistés : une reprise après
  `needs_confirm` repart `healthy`, comme `failureStreaks` (`loop.ts:294-300`).
- **Plateforme / tests** : Node 22, aucune dépendance npm. Tests `node --test` à côté des
  modules ; `src/server/agentic` tourne en parallèle dans `scripts/test-all.mjs:37-52`,
  donc tests du garde-fou purs, horloge injectée, sans timers réels. Diff couvert ≥ 80 %.

## Mécanisme

### Paliers et battement

| Palier | Effet (boucle agentique) | Notification |
|---|---|---|
| `healthy` | aucun | — |
| `steering` | un message `role:"user"` ≤ 600 car. poussé avant le prochain `driver.complete` : « [Garde-fou boby — pilotage] Signal : <motif>. Ne répète pas le même appel, résume ce que tu as essayé, conclus ou propose une autre voie. » | audit seulement |
| `constrained` | message de palier + refus au dispatch des outils à effet de bord (∈ `ENGINE_WORKSPACE_PATCH_TOOLS`, `workflows/dispatch.ts:61-65` ; capability `monetary`/`irreversible` ; ou `toolRequiresHumanConfirm`) par un résultat d'outil synthétique `{ ok:false, error:"garde-fou : palier constrained — outil à effet de bord refusé" }`. **`maxIterations` inchangé** : sans `guard.hard_stop`, le garde-fou retire des capacités, jamais des tours (finding Codex #193 : réduire `maxIterations` ici aurait été un arrêt dur déguisé, contraire à la garantie « Gouvernance ») | push `guard-<run_id>` |
| `stopped` (si `guard.hard_stop`) | au passage en `constrained`, préavis : `maxIterations` ramené à `iteration + 2` ; puis `terminal(deps, state, "guard_stopped", null, { error })` à la frontière d'itération, coopératif comme `cost_exceeded` (`loop.ts:595-605`) | push + Telegram `notifyInfo` |

Règles d'échelle : montée d'**un seul cran par battement** quand au moins un déclencheur est
actif, descente d'un cran par battement sain (récupération), `stopped` terminal ; l'action
n'est émise qu'à l'escalade, pas répétée à chaque battement (Munder `breaker.ts:42-51`,
`306-322`). Battement par surface :

- **Boucle agentique** : une itération de `driveLoop` ; évaluation après les checks halt et
  abort, avant le tour modèle (`loop.ts:572-611`).
- **Moteur** : chaque frontière de phase (`plan→execute`, `run_engine.ts:854-867`) et
  chaque tentative d'auto-fix (`1085-1108`, bornée par `getAutofixMaxAttempts`,
  `engine/autofix.ts:25-28`). Le garde-fou de mission agrège les runs agentiques de la
  mission (`mission_id = run.id`, `run_engine.ts:1020`, `1092`).
- **Jobs** : les paliers existent déjà dans la machine d'états : `RETRY_WAIT` + backoff +
  une seule relance (`advanceRetryWait`, `pipeline.ts:302-333`) joue `constrained`,
  `FROZEN` (quarantaine `quarantineJob` 644-662, compteurs durables
  `quarantine.ts:231-282`) joue `stopped`. On n'ajoute que le cap $ par job avant spawn,
  à côté de `assertWithinBudget` (`runner.ts:143-164`), et l'audit `job.guard`.
- **Routines** (`routines/scheduler.ts` sur `origin/main`) : un battement = un run
  (`runRoutine` 123-146).

### Déclencheurs

| # | Déclencheur | Signal boby | Seuil défaut (setting) | Observé chez |
|---|---|---|---|---|
| 1 | Appels d'outil identiques consécutifs | clé `tool_id` + sha256 des args canonisés (clés triées, chaînes tronquées à 4 096 car.), succès inclus | 3 (`guard.repeated_calls`) | Munder 8 (`breaker.ts:92`, `228-250`) ; Hermes warn 2 / block 5 (`tool_guardrails.py:73-74`) |
| 2 | Erreurs d'outil consécutives, tout outil | événements `ok:false` sans succès intercalé | 4 (`guard.error_streak`) | Munder `errorStormLimit` 5 (`:93`) ; Hermes warn 3 / halt 8 (`:75-76`) |
| 3 | Vélocité de tokens | Σ tokens de sortie estimés (chars/4, `cost.ts:39-41`) sur 3 battements ÷ minutes | 0 = désactivé (`guard.token_velocity_per_min`) | Munder 60 000/min sur Δ cumulés (`:94`, `372-379`) |
| 4 | Cap $ par run (seuil doux) | `state.costUsd ≥ 0,75 × maxCostUsd` | 0,75 (`guard.run_cost_soft_ratio`) ; 100 % = `cost_exceeded` inchangé | boby `loop.ts:595-605` |
| 5 | Cap $ global | `getDailyCostUsd() + coût estimé du tour ≥ ratio × getDailyBudgetUsd()` ; **blâme du seul run actif le plus dépensier** ; `assertWithinBudget` qui lève = arrêt dur immédiat (`cost_exceeded`) même sans `hard_stop` | 0,80 (`guard.daily_budget_soft_ratio`) ; mission moteur : 6,00 $ (`guard.engine.max_usd_per_mission`) sur Σ `cost_usd` des runs agentiques | Munder `271-282` (floor-wide, top spender) |
| 6 | Absence de progrès | 3 horloges : (a) signature jamais vue dans le run, (b) succès d'un outil ∈ `ENGINE_WORKSPACE_PATCH_TOOLS` (fichier touché), (c) texte assistant non vide ; aucune n'avance pendant N battements | 2 (`guard.no_progress_beats`) | Munder `NO_PROGRESS_BEATS` 2, 3 horloges (`:103-108`, `391-411`) |
| 7 | Jobs : coût cumulé | nb de transitions `RUNNING` × `estimateCallCostUsd(agent,"pipeline")` | 0,50 $ (`guard.job.max_usd`) → `CANCELLED via guard_cost_cap` (patron `budget_exceeded`, `runner.ts:152-162`) | — |
| 8 | Routines : runs `error` consécutifs | `finishRun(…, "error")` | 2 → `steering` (notification), 3 → `constrained` (run suivant `skipped`), 4 → `stopped` (`enabled=false`) ; un `ok` remet à zéro | — |

Le déclencheur 1 complète `failureKey` (`loop.ts:315-320`), qui ne compte que les **échecs**
identiques et coupe dur à 2 (`685-706`) : il attrape les boucles d'appels **réussis**
identiques (relecture infinie), que rien ne voit aujourd'hui.

### Exemptions

- **Grâce au démarrage** : les `guard.grace_iterations` = 2 premières itérations sont
  exemptées des déclencheurs 3 et 6, jamais de 1, 2 ni des caps $.
- **Compaction** : la boucle n'a pas de compaction aujourd'hui (fenêtre bornée
  `TOOL_RESULT_CHAR_CAP`, `renderBoundedToolResult`, `loop.ts:173`, `371-372`). L'API
  `guard.exempt("compaction", 2)` est posée pour qu'un futur résumé de contexte neutralise
  3 et 6 pendant deux battements (Munder PreCompact/PostCompact, `hooks.ts:481-488`,
  `breaker.ts:97-102` ; Hermes anti-thrashing `context_compressor.py:493-505`). Aucun
  appelant dans cette spec.
- **Pause `needs_confirm`** : aucun battement pendant l'attente de Bibi ; la reprise
  (`resumeAgenticLoop`, `loop.ts:873`) repart `healthy`.
- **Simulation / `test_mode`** : garde-fou évalué, coût 0 (comme `provider === "simulation"`,
  `loop.ts:628`).

### Points d'ancrage (lignée `release/prod-vps-20261012`)

| Fichier | Point | Changement |
|---|---|---|
| `src/server/guard/run_guard.ts` (nouveau) | — | `class RunGuard { recordTool(tool_id, args, ok); recordTurn(content, outChars, nowMs); exempt(reason, beats); beat(input): Decision }`, pur, horloge injectée ; registre en mémoire des coûts des runs actifs pour le blâme, `forget(run_id)` au terminal |
| `src/server/guard/config.ts` (nouveau) | — | lecture `guard.*` avec défauts, parse strict (patron `cost.ts:95-100`) |
| `agentic/loop.ts` | `DriveDeps` 273-301, `buildDeps` 809-827 | champ `guard: RunGuard`, construit par run |
| `agentic/loop.ts` | `emit()` 424-446 | `deps.guard.recordTool(...)` à côté de `failureStreaks` |
| `agentic/loop.ts` | `driveLoop` entre 584 et 586 | `beat()` → pousser le message, filtrer `bundle.specs`/clamper, ou `terminal("guard_stopped")` ; `recordAgentCall` après `estimateCallCostUsd` (628-636) |
| `agentic/loop.ts` | `processQueueHead` avant 544 | refus synthétique des outils à effet de bord en `constrained` |
| `agentic/loop.ts` | `RunRecorder` 95-114 ; `AgenticStatus` 51-58 | `onGuard?(level, reason)` ; statut `guard_stopped` |
| `agentic/run_recorder.ts` 14-57 ; `agentic/store.ts` 13-21, 305 | — | `onGuard` → `updateRun({ guard_level, guard_reason })` ; statut + colonnes |
| `agentic/routes.ts` 163-173 | `GET /api/agentic/runs` | expose `guard_level`, `guard_reason`, `guard_defaults` |
| `engine/run_engine.ts` 854-867, 1085-1108 ; `engine/store.ts` 236 | frontières de phase | `missionGuard.beat()`, cap $ mission, `guard_level` sur `engine_runs` |
| `billing/budget.ts` 27, 32-37 | `CallKind` | ajouter `"agentic"` (estimation 0, montant réel en 3e argument) |
| `jobs/pipeline.ts` 471 | avant `runAgent` | cap $ par job (déclencheur 7) |
| `routines/scheduler.ts` (`origin/main`) 137-141 | `catch` de `runRoutine` | compteur d'erreurs consécutives + paliers (déclencheur 8) |
| `db.ts` après 125 | migrations | `ALTER TABLE agentic_runs/engine_runs ADD COLUMN guard_level, guard_reason` |
| `app.ts` à côté de 2510 | settings | `POST /api/settings/guard`, audité `settings.guard` |
| `src/web/components/AgenticRunsPanel.tsx` 65-72, 402 ; `EngineRunsPanel.tsx` | statuts | badge palier + motif ; `guard_stopped` relançable |

### Sources observées (mécanismes cités, jamais copiés)

- **Munder Difflin** (MIT, `src/main/breaker.ts`) : échelle `BreakerLevel` (31), action à
  l'escalade seulement (42-51), un cran par battement et récupération (306-322), blâme du
  plus gros dépensier (271-282), clé = hash des args tronqués (228-250), no-progress
  débouncé à 3 horloges (103-108, 391-411), exemption compaction (97-102, 211-226) ;
  enforcement `index.ts:1259-1276` (steer = message, constrain = message + toast, stop =
  kill du PTY), battement 30 s / fenêtre 300 s (`index.ts:5283`), hooks `hooks.ts:465-488`.
- **Hermes Agent** (MIT, `agent/tool_guardrails.py`) : signature outil + args canonisés
  (127-136, 175-185), warn-then-block avec hard stop opt-in (62-80, 238-280, 295-345),
  résultat d'outil synthétique (383-391), guidance ajoutée au résultat (394-403), outils
  idempotents vs mutants (19, 40).
- **Cursor 3.24** (propriétaire) : REA `ev_2c4be725679e005f797270a2df2c09a80b40accb04aeee9c17d1e525607ed080`
  (677 fichiers JS parsés, 3 315 modules, 15 814 findings) ; traces `jatr_35ef7c68…`,
  `jatr_1d1debe1…`, `jatr_729496f5…` sans correspondance dans le graphe partiel. Lecture
  directe de `cursor-agent-host/dist/main.js` : détecteur de boucle de sortie
  `@anysphere/agent:loop-detection` (L2@byte374263-379970) qui coupe le tour « Agent Looping
  Detected », `isRetryable:false` (L2@byte381756) ; `consecutiveFailures` par outil
  (L2@byte1449338) ; `BackoffScheduler.recordFailure` (L2@byte5116084) ; hooks `preToolUse`
  (permission `deny`/`ask`), `postToolUse`, `postToolUseFailure`, `preCompact`, `subagentStart`
  via `hookExecutor.executeHookForStep` / `hasFailClosedHooksForStep` (L2@byte406220-410455,
  L2@byte2832879-2833536) ; `maxTurns` sur le proto `SendToAgentToolCall` (L5@byte6118564).
- **LibreChat** (MIT) : admission des outils HITL (`packages/api/src/agents/hitl/admission.ts:15-21`,
  `isToolDeniedByApprovalPolicy` / `isToolBlockedByApprovalPolicy`) : patron retenu pour le
  refus d'outil au palier `constrained`, pas pour l'échelle elle-même.

## Inputs

| Source | Forme | Validation | Notes |
|---|---|---|---|
| Événements d'outil (`emit`, `loop.ts:424`) | `{ tool_id, args, ok }` | args canonisés puis hachés, jamais conservés en clair dans le garde-fou | déclencheurs 1, 2, 6a, 6b |
| Tour modèle (`driver.complete`) | `{ content, tool_calls }` + `estimateCallCostUsd` | coût fini ≥ 0 sinon ignoré (`loop.ts:629`) | déclencheurs 3, 4, 5, 6c |
| Budget quotidien | `getDailyCostUsd()`, `getDailyBudgetUsd()` | `0` = cap désactivé (`budget.ts:122`) | déclencheur 5 |
| Settings `guard.*` | `getSetting` | parse strict, défaut sinon | relus à chaque battement |
| `POST /api/settings/guard` | `{ enabled?, hard_stop?, repeated_calls?, error_streak?, no_progress_beats?, token_velocity_per_min?, run_cost_soft_ratio?, daily_budget_soft_ratio?, grace_iterations?, engine_max_usd_per_mission?, job_max_usd? }` | booléens ; entiers 1-50 ; ratios 0,5-1 ; $ 0-100 ; 400 sinon | audité `settings.guard` |
| Kill-switch | `isAutonomyHalted()` | — | prime sur tout palier |
| Événements de job | `listJobEvents` (`RUNNING`) | existant | déclencheur 7 |
| Runs de routine | `finishRun(status)` | existant | déclencheur 8 |

## Outputs

| Destination | Forme | Garanties | Notes |
|---|---|---|---|
| Contexte du modèle | message `user` « [Garde-fou boby — pilotage] … » ≤ 600 car., ou résultat d'outil synthétique `ok:false` | gabarit statique sans interpolation externe ; une injection par escalade | `steering`, `constrained` |
| `AgenticResult` / `agentic_runs` | statut `guard_stopped` ; colonnes `guard_level`, `guard_reason` | via `terminal()` et `RunRecorder.onGuard` ; motif passé par `redactText` | |
| `engine_runs` | `guard_level`, `guard_reason` ; statut `error` motif « garde-fou » | `safeUpdate` existant | |
| Jobs | `CANCELLED` `via: "guard_cost_cap"` | hash-chain `appendRunEvent` | |
| Routines | run `skipped` motif « garde-fou » ; `enabled=false` | | |
| Audit | `agentic.guard`, `engine.guard`, `job.guard`, `routine.guard` payload `{ run_id, from, to, trigger, reason, beat }` ; `settings.guard` | hash-chain ; émis au changement de palier seulement | |
| WS cockpit | `run.guard { surface, runId, level, reason }` | best-effort, comme `engine.phase` | badges |
| Push / Telegram | `constrained` → push tag `guard-<run_id>` ; `stopped` → push + `notifyInfo` | best-effort, dédupliqué par tag (spec 003) | |
| `GET /api/agentic/runs` | `guard_level`, `guard_reason`, `guard_defaults` | | |

## Acceptance

- [ ] `guard/run_guard.test.ts` : un seul cran par battement avec trois déclencheurs actifs ;
      descente d'un cran par battement sain ; plafond `constrained` sans `hard_stop`,
      `stopped` avec ; grâce de 2 itérations ; `exempt("compaction", 2)` neutralise 3 et 6
      mais pas 1 ; même signature pour des args identiques à clés dans un autre ordre ;
      aucune valeur d'argument dans `reason`.
- [ ] `agentic/loop_guard.test.ts` (MockToolDriver scripté, patron `loop.test.ts:744-790`) :
      3 appels identiques réussis → message de pilotage présent une seule fois dans
      `messages` avant le 4e tour ; 4 erreurs d'outil consécutives → `steering` puis
      `constrained` au battement suivant, `filesystem.write_file` refusé par résultat
      synthétique, outil de lecture toujours dispatché ; `hard_stop=true` → statut
      `guard_stopped`, `recorder.onTerminal` appelé, audit `agentic.guard` `to:"stopped"` ;
      halt posé → `aborted` sans message de pilotage ; 2 échecs identiques → `failureKey`
      coupe toujours en premier ; 75 % du cap → `steering`, 100 % → `cost_exceeded` inchangé.
- [ ] `agentic/loop_guard.test.ts`, sans `hard_stop` (défaut) : un run passé en `constrained`
      poursuit **au moins trois tours supplémentaires** avec des outils de lecture, redescend à
      `healthy` après deux battements sains et se termine par `done` ; `deps.maxIterations`
      est identique avant et après le palier (aucun arrêt dur déguisé, finding Codex #193).
- [ ] `billing/budget.test.ts` : `recordAgentCall("claude", "agentic", usd)` incrémente
      `daily_agent_calls` ; à 80 % du budget quotidien, seul le plus dépensier de deux runs
      simulés passe en `steering`.
- [ ] `engine/run_engine_guard.test.ts` : cap $ mission atteint entre `execute` et auto-fix →
      aucun nouveau `runAgenticLoop`, `guard_level="stopped"`, statut `error`, audit
      `engine.guard`.
- [ ] `jobs/pipeline_guard.test.ts` : 2e `RUNNING` dépassant `guard.job.max_usd` →
      `CANCELLED via guard_cost_cap`, aucun spawn.
- [ ] `routines/scheduler_guard.test.ts` (dès que `routines/` est sur la lignée) : erreurs
      2 / 3 / 4 → notification / `skipped` / `enabled=false` ; un `ok` remet à zéro.
- [ ] Route : `POST /api/settings/guard` 400 sur ratio hors bornes, 200 + audit sinon ;
      `GET /api/agentic/runs` expose `guard_level`.
- [ ] Web : badge palier + motif dans `AgenticRunsPanel` et `EngineRunsPanel` ;
      `guard_stopped` dans la liste des statuts relançables (`AgenticRunsPanel.tsx:402`).
- [ ] `npm run check` et `npm run build` verts ; `gitleaks git --staged --no-banner --redact`
      propre ; couverture des lignes du diff ≥ 80 % (`npm run coverage:gate`) ; aucun
      nouvel échec par rapport à `/tmp/boby-base-fail.txt`.
- [ ] `git diff --stat -- src/server/safety/` vide.

## Risques / questions ouvertes

- **Faux positifs** : relire trois fois le même fichier déclenche un message de pilotage ;
  le coût est un message, pas un arrêt — d'où le plafond `constrained` par défaut.
- **Classification des outils** : `constrained` ne refuse que ce que le registre déclare
  mutant, monétaire ou irréversible (`tools_registry.ts:43-49`) ; un connecteur mal déclaré
  passe. La classification du registre fait foi, hors scope ici.
- **Canal d'injection** : le message de pilotage est une instruction serveur dans un
  message `user`. Gabarit statique, aucune interpolation de texte externe, longueur bornée ;
  à faire relire par Codex sous l'angle injection.
- **Vélocité** : sans `usage` réel, le seuil serait aveugle ou bruyant ; désactivé tant que
  `cli_driver` ou OpenRouter ne remontent pas les tokens.
- **Routines** : la spec 002 n'est pas sur `release/prod-vps-20261012` ; l'ancrage est écrit
  contre `origin/main` et sera revérifié au moment du code.
- **Kill-switch invisible** : `autonomy.halt` n'a ni bouton web ni commande Telegram (aucune
  occurrence de « halt » dans `src/web/` ; seule la route `POST /api/autonomy/halt`,
  `autonomy/routes.ts:26`). Décision Bibi : bouton dans cette PR ou PR dédiée.
- **Décision Bibi** : `guard.enabled` ON par défaut (recommandé : il ne fait que retirer des
  capacités) ou OFF comme tout gate d'effet de bord autonome.
