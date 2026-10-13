# 008 — Pont hooks CLI → cockpit : Claude Code et Codex pilotés par boby

- **Statut** : draft (spec seule, code à venir après revue)
- **Auteur** : Claude (mandat Bibi, session du 13 octobre 2026)
- **Date** : 2026-10-13
- **Lien PR** : <à remplir au merge>
- **Supersedes** : —
- **Veille** : `docs/briefs/VEILLE-FEATURES-2026-10-13.md` §3 ligne 11 (Munder Difflin
  `--settings` + shim → socket Unix ; Cursor `hookExecutor` ; boby : **absent**, `claude -p`
  sans hooks) et §2 (patrons `hookExecutor` / `hookContextCollector` observés dans Cursor).
- **Lignée citée** : `origin/release/prod-vps-20261012` (fichier:ligne). Docs : Claude Code
  `hooks`, `statusline`, `monitoring-usage`, `cli-reference`, `headless`
  (code.claude.com/docs/en/…) ; Codex `learn.chatgpt.com/docs/hooks`.

---

## Goal

Quand boby lance `claude` (executor, jobs runner, agent-builder, council), le cockpit voit
en direct chaque outil appelé, refuse un appel interdit par la policy, affiche la jauge de
contexte et le coût exacts, détecte sans heuristique la fin ou l'attente d'un run et garde
le `session_id` pour une reprise — sans rien de volatil dans le prompt système.

## Non-goals

- Pas de reprise `--resume` automatique : on **persiste** `session_id` ; la reprise (nouvelle
  approbation) viendra dans une spec dédiée (`continuity/lease.ts:28` porte déjà
  `provider_session_id`).
- Pas de garde-fou gradué (`healthy → steering → constrained → stopped`) : on expose
  seulement les compteurs qu'il consommera (appels identiques consécutifs, refus, erreurs).
- Pas de `permissionDecision: "ask"` : en `-p` une demande non résolue est refusée (doc
  headless « Turn off permission prompts ») et Codex ne le supporte pas ; les approbations
  lentes restent celles de boby (`needs_confirm`, work orders).
- Pas d'injection de contexte métier (`additionalContext`) ni de skills : specs à part.
- Pas de port TCP, même loopback : socket Unix uniquement (règle « aucun port public »).
- Pas de collecteur OTLP en v1 : coût et jauge viennent du `result` stream-json et de la
  `statusLine` ; OTLP = phase 2 optionnelle derrière `cli_hooks.otlp.enabled` (OFF).
- Pas de nouvelle dépendance npm : `node:net`, `node:crypto`, `node:fs` suffisent.

## Constraints

- **Sécurité** : gate `cli_hooks.enabled` défaut **OFF** → aucun `--settings` injecté, argv et
  env identiques à aujourd'hui ; `cli_hooks.enforce` défaut **OFF** (observabilité seule,
  jamais de refus). Tout payload de hook est **UNTRUSTED** (il reflète une sortie LLM/outil) :
  validé structurellement, tronqué, passé par `redactDeep` (`redact.ts:157`) avant WS, DB et
  audit, jamais interprété comme commande. `src/server/safety/` est importé (`detect`,
  `asi01_detector.ts:119`) et **jamais modifié**. Jeton aléatoire 32 octets par run, comparé
  en temps constant (patron `jobs/auth_gateway.ts:194-210`), stocké haché. Socket `0600` sous
  `dataPath("cli-hooks")` (`data_root.ts:88` ; en prod `boby.service` a PrivateTmp, cf.
  `agentic/cli_driver.ts:434-441`). Shim `0500` dans un dossier run `0700`, supprimé à la fin.
- **Gouvernance** : `isAutonomyHalted()` (`autonomy/halt.ts:61`) → `{ "continue": false }` à la
  prochaine frontière de hook, en plus du SIGKILL déjà câblé (`index.ts:112`
  `registerOnHalt(killAllActiveRuns)`) ; budget quotidien atteint (`billing/budget.ts:66,120`)
  → refus + arrêt, audité ; coût réel enregistré via `recordAgentCall` (`budget.ts:133`).
- **Prompt cache-stable** : aucune valeur volatile (run_id, jeton, chemin, horodatage) dans
  `--append-system-prompt` ; tout le per-run passe par env + `--settings`.
- **Robustesse** : observabilité = fail-open (shim : exit 0, stdout vide = « allow » pour le
  CLI) ; `enforce` = fail-closed sur `PreToolUse` (pont injoignable → `deny` motivé). Shim
  5 s max, `statusLine` fire-and-forget 1,5 s ; décision serveur < 50 ms ; trame ≤ 256 Kio
  sinon rejet compté ; payload stocké ≤ 8 Kio ; ≤ 2 000 événements par run puis `dropped`.
- **Données** : tables créées à l'import du store (`CREATE TABLE IF NOT EXISTS`, patron
  `jobs/store.ts:42-52`) ; colonnes ajoutées par `ALTER` idempotent (patron `db.ts:124-125`).
- **Plateforme** : Node 22, Fastify 5, React 19 ; VPS Linux (systemd, Docker rootless) et
  macOS dev ; chemin de socket < 100 octets.
- **Chirurgie** : ancrages minimaux (§ Points d'ancrage), aucun refactor adjacent.
- **Tests** : couverture ≥ 80 % des lignes du diff ; unitaires sans `claude` réel (fake CLI
  qui exécute le shim) ; un test live `skip` si `claude` absent.

## Mécanisme

1. `registerRun({ runId, kind, enforce })` crée `<dataPath>/cli-hooks/runs/<runId>/` avec
   `shim.cjs` et `settings.json`, et renvoie `{ args: ["--settings", <path>], env:
   { BOBY_HOOK_SOCK, BOBY_HOOK_RUN, BOBY_HOOK_TOKEN } }` (un hook `command` est un shell enfant
   du CLI et hérite de son env : Munder s'y appuie avec `HIVE_SOCK`, `hive.ts:1000` ; le test
   live le confirme chez nous).
2. `settings.json` : hooks `SessionStart`, `UserPromptSubmit`, `PreToolUse` (`matcher:"*"`),
   `PostToolUse` (`"*"`), `Notification`, `Stop`, `SubagentStop`, `PreCompact`, `PostCompact`,
   `SessionEnd`, chacun `{ "type": "command", "command": "<node> <shim>", "timeout": 10 }` ;
   `statusLine: { "type": "command", "command": "<node> <shim> --status", "padding": 0 }`.
   Aucune clé `permissions`, `mcpServers`, `env` : le fichier n'élargit aucun droit.
   `--settings` « override les mêmes clés pour la session, le reste garde sa valeur fichier »
   (cli-reference) ; les hooks des settings s'exécutent en `-p` sans dialogue (doc hooks
   « Workspace trust »).
3. Shim (Node, `process.execPath` du serveur sur l'hôte) : lit le JSON stdin, écrit une ligne
   NDJSON `{ "v": 1, "run_id", "token", "hook": <payload> }` sur le socket, relaie la réponse
   sur stdout, exit 0 (`--status` : imprime `ctx NNk/NNNk (P %)` puis envoie sans attendre).
4. Serveur `HookBridgeServer` (`node:net`, un seul socket pour tous les runs) : valide, décide
   (table ci-dessous), persiste, émet `cli.*` via l'`Emit` existant (`protocol.ts:79`), répond.
5. Fin de run (`close` du process, autoritaire) : `unregisterRun` supprime le dossier, les
   trames tardives sont rejetées et comptées.

| Règle (`enforce` ON seulement, sinon toujours `{}`) | Réponse | Audit |
|---|---|---|
| `isAutonomyHalted()` à toute frontière | `{ "continue": false, "stopReason": "kill-switch autonomy.halt" }` (+ `deny` si `PreToolUse`) | `cli_hooks.halt_stop` |
| `getDailyCostUsd() >= getDailyBudgetUsd()` (budget > 0) | `deny` + `continue:false` | `cli_hooks.budget_stop` |
| kind `council` / `chat` / `reviewer` et `tool_name` ∈ {Bash, Edit, Write, MultiEdit, NotebookEdit, WebFetch, WebSearch, Task} | `deny` « outil interdit pour un run lecture seule » | `cli_hooks.deny` |
| `detect(tool_name + "\n" + JSON.stringify(tool_input)).level === "high"` (même appel que `agentic/loop.ts:488-491`) | `deny` « BLOCKED BY SAFETY (ASI01) — hits: … » | `cli_hooks.deny` |
| `repeat_count ≥ cli_hooks.loop_cap` (défaut 8, 0 = off ; clé = `tool_name` + sha256(`tool_input`) consécutifs) | `deny` « boucle : N appels identiques » | `cli_hooks.deny` |
| pont injoignable (côté shim, mode enforce) | `deny` « pont boby injoignable » | `cli_hooks.bridge_unreachable` (au retour) |
| sinon | `{}` | — |

## Inputs

| Source | Forme | Validation | Notes |
|---|---|---|---|
| Sites de spawn `claude` (executor hôte et cage, agent-builder, jobs runner, council Telegram et job, connecteur chat, agentic) | argv `--settings <run>/settings.json` ; env `BOBY_HOOK_SOCK`, `BOBY_HOOK_RUN`, `BOBY_HOOK_TOKEN` | injecté **seulement** si `cli_hooks.enabled` ; `BOBY_JOB_ID` montre qu'un env `BOBY_*` explicite est déjà passé aux agents (`agent-builder.ts:177`) | kinds `executor`, `job`, `reviewer`, `council`, `chat`, `agentic` |
| Socket Unix `cli-hooks/bridge.sock` | trame NDJSON `{ v:1, run_id, token, hook }` ≤ 256 Kio | `run_id` actif ; jeton égal (temps constant) ; `hook.hook_event_name` ∈ liste §Mécanisme ou `Status` ; `session_id` ≤ 128 car. ; `tool_name` ≤ 128 ; `tool_input` ≤ 64 Kio ; sinon trame ignorée, `rejected_frames++`, jamais de réponse autre que `{}` | champs communs documentés : `session_id`, `transcript_path`, `cwd`, `permission_mode`, `hook_event_name` |
| Payload `statusLine` | `{ session_id, cost: { total_cost_usd, total_duration_ms }, context_window: { total_input_tokens, total_output_tokens, context_window_size, used_percentage, current_usage } }` (doc statusline, débounce 300 ms) | nombres finis ≥ 0 ; `context_window_size` > 0 | télémétrie pure : aucune décision, pas d'audit, pas d'écriture `session_id` |
| Événement `result` du stream-json (déjà parsé : `executor.ts:531`, `claude-cli.ts:95`, `cli_driver.ts:76`) | `session_id`, `total_cost_usd` (doc headless), `is_error` (déjà lu `claude-cli.ts:95`), `usage`/`num_turns` (à confirmer au test live) | types stricts ; champ absent → valeur nulle, jamais d'invention | source de vérité du coût et du `session_id` ; la `statusLine` n'est qu'un flux live |
| `POST /api/cli-hooks/settings` | `{ enabled?: boolean, enforce?: boolean, loop_cap?: 0-64 }` | 400 sinon ; `readBoolSetting` (`settings.ts:2`, fail-closed) | auth session globale `/api/*` (`app.ts:720-749`) |
| Codex — phase 2 | `CODEX_HOME=<run>/codex` contenant `config.toml` `[hooks]` ou `hooks.json` (doc Codex hooks : `~/.codex/hooks.json`, `~/.codex/config.toml`, événements `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`, `SessionEnd`… ; `hookSpecificOutput.permissionDecision: "deny"` ; `"ask"` non supporté ; timeout 600 s) | mêmes trames et même policy | `codex exec` : voir Risques |

## Outputs

| Destination | Forme | Garanties | Notes |
|---|---|---|---|
| WS `cli.hook` | `{ runId, kind, seq, ts, event, toolName?, toolUseId?, decision?: "allow" \| "deny", reason? }` | redigé, ordonné par `seq`, un message par trame acceptée | timeline d'outils du cockpit |
| WS `cli.context` | `{ runId, usedTokens, windowSize, usedPct, costUsd }` | dernier état gagne ; au plus 1 message par trame `Status` ou `result` | jauge exacte (`context_window_size` : 200 k ou 1 M) |
| WS `cli.state` | `{ runId, state, sessionId?, notificationType? }`, `state` ∈ `started`, `working`, `waiting_permission`, `waiting_human`, `compacting`, `stopped`, `ended` | `SessionStart→started` ; `PreToolUse/PostToolUse/UserPromptSubmit→working` ; `Notification.notification_type` `permission_prompt→waiting_permission`, `idle_prompt`/`agent_needs_input→waiting_human` ; `PreCompact→compacting`, `PostCompact→working` ; `Stop→stopped` ; `SessionEnd`/`close`→`ended` | fin/attente sans heuristique sur le texte |
| Réponse au shim | `{}` ; ou `{ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason } }` ; ou `{ continue: false, stopReason }` | `deny` uniquement si `enforce` ; jamais `ask` ; `Notification`, `PreCompact`, `PostCompact`, `SessionEnd` reçoivent toujours `{}` (le CLI ignore leur sortie) | schéma de sortie documenté (doc hooks « JSON output ») |
| `GET /api/cli-hooks/runs/:runId` | `{ ok, run: { kind, state, session_id, cost_usd, tokens_in, tokens_out, context_used, context_size, denied_count, repeat_max, enforce } }` | 404 inconnu ; jeton jamais exposé | |
| `GET /api/cli-hooks/runs/:runId/events?after=<seq>&limit=` | `{ ok, events: [...] }`, `limit` ≤ 500 | pagination par `seq` | |
| `GET /api/cli-hooks/status` | `{ ok, enabled, enforce, listening, active_runs, rejected_frames }` | | |
| SQLite | `cli_hook_runs(run_id, kind, token_sha256, started_at, ended_at, session_id, cost_usd, tokens_in, tokens_out, context_used, context_size, denied_count, repeat_max, dropped)` ; `cli_hook_events(run_id, seq, ts, event, tool_name, decision, payload_json)` ; `executor_runs.cli_session_id` ; `job_events` payload `cli_session_id`, `cost_usd` | `payload_json` redigé ≤ 8 Kio ; purge des runs > 30 jours au boot | `--resume <session_id>` possible plus tard (cli-reference) |
| Budget | à `Stop`/`result` : `recordAgentCall("claude", kind, usd_réel)` ; `assertWithinBudget` avant spawn inchangé (`jobs/runner.ts:150-170`) | remplace l'estimation forfaitaire annoncée « future » (`budget.ts:16-17`) sans doubler `count` | `usd_réel` = `total_cost_usd` (estimation client, doc headless) |
| Audit hash-chain (`db.ts:1516`) | `cli_hooks.settings`, `cli_hooks.deny`, `cli_hooks.halt_stop`, `cli_hooks.budget_stop`, `cli_hooks.bridge_unreachable` | payload = compteurs et verdicts seulement ; clés ajoutées à `CHAMPS_AUDIT_AUTORISES` (`audit_view.ts:29`, filtre l. 217) | |
| Push | `sendPushFireAndForget({ tag: "cli-wait-<runId>" })` (`push/notify.ts:102`) sur `waiting_*` | best-effort, une fois par état | |

## Points d'ancrage (lignée `origin/release/prod-vps-20261012`)

| Fichier : fonction | Changement minimal |
|---|---|
| `src/server/cli_hooks/{settings,shim,server,policy,store,routes}.ts` (nouveaux) | `buildClaudeHookSettings`, `writeShim`, `HookBridgeServer`, `decideHook`, store + routes ; tests `*.test.ts` à côté (patron `jobs/runner.test.ts`) |
| `src/server/executor.ts` : `execute()` l. 697 | hôte : args l. 847 + `["--settings", …]`, env l. 855 `{ ...safeEnv(envProfile), ...bridge.env }` ; cage : `hookBridge` dans les options l. 821-831 ; `formatClaudeLine` l. 531 extrait `session_id`/`total_cost_usd` du `result` ; `emitLog` l. 727 = modèle de redaction |
| `src/server/sandbox/executor_cage.ts` : `ExecutorCageRunOptions` l. 250, `runExecutorInCage` l. 276 | propage `hookBridge` à `runInSandbox` (l. 291-317) |
| `src/server/jobs/docker-sandbox.ts` : `SandboxRunOptions` l. 81, `buildDockerArgs` l. 266 | option `hookBridge?: { socketPath, shimDir }` → `-v <sock>:/run/boby/hooks.sock` + `-v <shimDir>:/run/boby/shim:ro` (après les montages l. 430-459) ; env via la whitelist l. 462-474 |
| `src/server/jobs/agent-builder.ts` : `buildClaudeAgent` l. 157, `buildClaudeAgentSandboxed` l. 192, `buildClaudeReviewerSandboxed` l. 220 | `--settings` dans `args`/`claudeArgs` (l. 164, 205, 224) ; env l. 174/210/229 |
| `src/server/jobs/runner.ts` : `runAgent` l. 123, `spawnWithTimeout` l. 306 | `registerRun` avant `appendRunEvent(jobId, "RUNNING")` l. 170 ; env déjà fusionné l. 323 ; `cli_session_id`/`cost_usd` dans le payload final l. 221 |
| `src/server/telegram/council.ts` : `spawnCapture` l. 170 (args l. 157) ; `src/server/jobs/council-runner.ts` : `spawnCapture` l. 371 (args l. 335) | kind `council`, `--settings`, env |
| `src/server/connectors/claude-cli.ts` : `buildClaudeCliArgs` l. 28, `fetchReply` l. 76 | paramètre optionnel `settingsPath` ; env l. 115-121 ; kind `chat` |
| `src/server/agentic/cli_driver.ts` : `complete` l. 219, `spawnAndCapture` l. 331, `runContained` l. 448 | kind `agentic`, observabilité seule (capture-and-stop inchangé) ; `hookBridge` dans les options sandbox l. 497-520 |
| `src/server/billing/budget.ts` l. 120/133 ; `src/server/agentic/cost.ts` : `estimateCallCostUsd(…, usage)` l. 67 | coût réel ; `usage` réel déjà accepté |
| `src/server/protocol.ts` l. 4 ; `src/web/lib/types.ts` l. 171 ; `src/web/App.tsx` l. 643-660 ; `src/web/components/WorkOrderPanel.tsx` : `ExecState` l. 19 | 3 événements `cli.*` ; `ExecState.hooks`, `context`, `state` ; liste « Timeline outils » + jauge dans le panneau existant (pas de nouvelle section nav) |
| `src/server/app.ts` l. 2577 ; `src/server/index.ts` l. 112, 305, 729 | `registerCliHooksRoutes(app)` ; démarrage/arrêt du socket au boot ; purge des dossiers run orphelins (patron `jobs/sandbox_gateway.ts:225 gcOrphanKeyDirs`) |

Réseau : la slice egress filtre AF_INET/AF_INET6 et **pas** AF_UNIX (`sandbox/egress.ts:16-17`,
`deploy/egress/boby-agent.slice` l. 15-18) ; la cage joint un réseau `--internal`
(`docker-sandbox.ts:717-740`) mais un socket Unix bind-monté ne dépend pas du réseau.

## Acceptance

- [ ] `settings.test.ts` : snapshot JSON = 10 hooks `type:"command"` + `statusLine`, timeouts
      10 s ; aucune clé `permissions`, `mcpServers`, `env`, `disableAllHooks` ; < 4 Kio.
- [ ] `shim.test.ts` (faux socket) : trame NDJSON conforme, réponse relayée octet pour octet,
      exit 0 ; socket absent → stdout vide, exit 0 en observabilité, `deny` en enforce ;
      `--status` imprime `ctx …` sans attendre ; trame > 256 Kio refusée côté serveur.
- [ ] `server.test.ts` : jeton faux, run inconnu, run terminé → trame ignorée,
      `rejected_frames++`, aucun WS ; `seq` strictement croissant ; secret factice dans
      `tool_input` absent du WS, de la DB et de l'audit ; 2 001ᵉ événement → `dropped`.
- [ ] `policy.test.ts` : enforce OFF → `{}` même avec halt posé ; enforce ON : halt →
      `continue:false` + audit `cli_hooks.halt_stop` ; budget atteint → `deny` +
      `continue:false` ; kind `council` + `Write` → `deny` ; ASI01 high → `deny` « BLOCKED BY
      SAFETY (ASI01) » ; 8 appels identiques → `deny`, 7 → `{}` ; `loop_cap` 0 → jamais.
- [ ] `state.test.ts` : `SessionStart → PreToolUse → PostToolUse → Notification(idle_prompt)
      → Stop → SessionEnd` produit `started, working, working, waiting_human, stopped, ended` ;
      `permission_prompt → waiting_permission` ; `PreCompact/PostCompact → compacting/working` ;
      `Stop` avec `stop_hook_active:true` ne change rien.
- [ ] `executor.test.ts` et `runner.test.ts` (étendus, fake CLI) : gate OFF → argv et env
      identiques au snapshot actuel ; gate ON → `--settings` présent, `BOBY_HOOK_*` présents,
      `cli_session_id` persisté depuis `result`, `recordAgentCall` reçoit le coût réel.
- [ ] `jobs/docker_sandbox_hook_bridge.test.ts` (nouveau, à côté des tests `docker-sandbox`
      existants) : `buildDockerArgs({ hookBridge })` ajoute exactement les deux `-v` ; sans
      l'option, args inchangés (snapshot).
- [ ] `routes_inject.test.ts` : 401 sans session, 404 run inconnu, 400 settings invalide,
      pagination `after`/`limit`, `GET /status` reflète `enabled`/`enforce`.
- [ ] Live (`skip` si `claude` absent) : `claude -p` réel avec `--settings` → `SessionStart`
      reçu ; `session_id` du hook = `result.session_id` ; `statusLine` reçue ≥ 1 fois, sinon
      le test écrit « statusLine non reçue en -p » et la jauge se rabat sur `result.usage`.
- [ ] `npm run check` vert ; `npm run build` vert ; couverture des lignes du diff ≥ 80 % ;
      `git diff --stat` ne liste pas `src/server/safety/` ; aucune dépendance ajoutée à
      `package.json`.
- [ ] `CHAMPS_AUDIT_AUTORISES` étendu (`event`, `denied_count`, `repeat_count`,
      `rejected_frames`) et le test qui interdit les noms sensibles reste vert.

## Risques / questions ouvertes

- **`statusLine` en `-p`** : la doc ne dit pas si elle s'exécute hors TUI ; Munder l'exploite en
  PTY interactif (`hooks.ts:390-418`). Si absente, la jauge n'arrive qu'à la fin (`result.usage`)
  et à la reprise (`SessionStart.context_tokens`). Tranché au premier test live.
- **Fusion des settings** : `--settings` se superpose à `~/.claude/settings.json` de l'hôte ;
  des hooks utilisateur peuvent aussi tourner. `--bare` les couperait mais désactive l'abo
  (doc headless) : exclu. On documente et on surveille `hook_response` via
  `--include-hook-events` au besoin.
- **Cage** : le shim suppose `node` dans `boby/sandbox-agent-claude:v1` ; non vérifié. Sans
  lui, la cage reste sans hooks (mode dégradé explicite dans `GET /status`) jusqu'à une image
  embarquant le shim.
- **Codex** : `CODEX_HOME` par run isole aussi `auth.json` sur l'hôte ; la cage passe déjà
  `--ignore-user-config` (`agent-builder.ts:270`) et un `CODEX_HOME` vierge
  (`agent-builder.ts:267-269`) ; la doc Codex hooks ne parle pas de `codex exec`. Phase 2
  après spike ; état « non vérifié ».
- **Ordre des événements** : le driver agentique tue le process au premier `tool_use`
  (`cli_driver.ts:13-15`) ; `PreToolUse` peut ne jamais arriver → kind `agentic` en
  observabilité seule.
- **Fin de run** : `Stop` est un signal (il peut rejouer avec `stop_hook_active`) ; le `close` du
  process reste l'autorité, comme aujourd'hui.
- **Fail-open vs fail-closed** : Munder choisit fail-open (`hooks.ts:56-60`) ; Cursor expose la
  notion de hook fail-closed (`main.js:L2:C2804494 hasFailClosedHooksForStep`). On tranche :
  observabilité fail-open, `enforce` fail-closed, et on l'écrit dans `GET /status`.
- **Patrons observés, non copiés** : Munder `hooks.ts:502-520` (deny immédiat, approbation
  humaine laissée au CLI), `hive.ts:3111-3159` (shim), `telemetry.ts:254-291` (OTLP loopback,
  phase 2) ; Cursor `main.js:L5:C119782` (`beforeShellExecution` → `"deny"` → exception),
  `L5:C129924` (`beforeMCPExecution` → `PostToolUseFailure`), `L2:C2496268` (statut de hook
  `success|blocked|failed|timeout`, `latencyMs`), `L2:C1497553` (`preCompact` avec
  `contextUsagePercent`, `contextTokens`, `contextWindowSize`) ; Hermes
  `tools/approval.py:258-284` (blocklist inconditionnelle, même en yolo),
  `agent/tool_guardrails.py:63-80` (seuils warn/block, hard stop OFF par défaut) ; LibreChat
  `hitl/hookLoader.ts:9-16` (module de hook → `{ decision }`), `hitl/policy.ts:383-392` (TTL).
  REA : évidence `ev_2c4be725…` (3 315 modules, 15 814 findings), vue `ev_eafd0c0e…`, traces
  `ev_203fa912…`/`ev_c247f9e6…` sans correspondance littérale (graphe partiel) — les
  citations ci-dessus viennent de la lecture du bundle.
