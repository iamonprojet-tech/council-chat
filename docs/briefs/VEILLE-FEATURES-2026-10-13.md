# Veille features — outils agents IA vs boby (13 octobre 2026)

- **Auteur** : Claude (session Claude Code, mandat Bibi : « analyse les meilleures
  features de Hermes, Cursor, Devin, LibreChat, Munder Difflin et ajoute-les à boby »).
- **Méthode** : artefacts livrés analysés avec REA (Cursor, Antigravity), lecture de
  source pour les projets ouverts (Hermes Agent, LibreChat, Munder Difflin), docs et
  changelogs officiels pour les produits cloud (Devin, Devin Desktop ex-Windsurf).
  Aucune ligne de code tierce n'est copiée : on reprend des **mécanismes**, pas du code.
- **Référentiel boby** : `origin/main` `9adb94b` (merge PR #183, 10 août 2026).
- **Ce document est une veille.** La priorisation et le découpage en PR sont dans
  `docs/ROADMAP_FEATURES_2026-10.md`. Chaque feature retenue a sa spec `docs/spec/NNN`.

## 1. Cibles et preuves

| Cible | Version | Type de preuve | Référence |
|---|---|---|---|
| Cursor | 3.24.12 (`/Applications/Cursor.app`) | REA `analyze-javascript-application` sur `Resources/app` (13 922 fichiers) et `extensions/` (1 171 fichiers, 3 315 modules, 15 814 findings) ; manifestes `cursor-*/package.json` | evidence locale `cursor-evidence.json`, `cursor-ext-evidence.json` (hors dépôt) |
| Antigravity (hôte) | 2.22.0 (`app.asar`) | REA `ev_2cb48c85…` : 776 fichiers, 560 modules, 3 BrowserWindow, 73 opérations IPC | modules `dist/hostBridgeServer`, `dist/tray`, `dist/ideInstall/*` ; canal IPC `agent:update-active-count` |
| Antigravity IDE | 2.5.5 (fork VS Code 1.107) | manifestes : `antigravity`, `antigravity-code-executor`, `antigravity-dev-containers`, `mermaid-chat-features`, `prompt-basics` ; `product.json` `aiGeneratedWorkspaceTrust` | lecture directe |
| Hermes Agent (Nous Research, MIT) | v0.13.0, commit `dd0923b` | lecture source `~/.hermes/hermes-agent` | citations `fichier:ligne` dans le rapport d'analyse |
| LibreChat (MIT) | v0.8.8, HEAD `e1dfc10` (2026-10-06) | clone shallow, lecture source | idem |
| Munder Difflin (MIT) | 0.4.6 dans le dépôt, 0.5.5 côté site | clone shallow + site + blog | idem ; Pro/Teams/Stapler **hors dépôt** |
| Devin / Devin Desktop | Devin 2.2 + modes ; Desktop 3.9.x (Cascade retiré le 8 sept. 2026) | docs et release notes officielles | `docs.devin.ai/release-notes/2026` |

Limites : l'analyse statique REA n'observe pas l'exécution ; les features Pro de
Munder Difflin et les prix Devin ne sont pas vérifiables sur source officielle.

## 2. Ce que les artefacts Cursor révèlent (observé)

Les extensions propriétaires embarquées donnent l'architecture agentique sans
ambiguïté (noms d'extensions et identifiants de code, pas de supposition) :

- `cursor-agent-host` / `cursor-agent-exec` / `cursor-agent-worker` : daemon
  d'orchestration. Identifiants dominants : `subagent*` (462 occurrences dans
  agent-host : `subagentType`, `subagentModelOverrides`, `subagentStart/Stop`,
  `subagentRunsByParentToolCallId`), `hookExecutor`, `hookContextCollector`,
  `hookAdditionalContexts`, `hookEventName`, `sandboxPolicy`, `sandboxEnabled`,
  `mcpLease`, `mcpMetaToolOptions`, `mcpFileSystemOptions`, `computerUse`,
  `worktreeMainPath`, `checkpoint(s)`, `memory`, `ruleId/ruleType/ruleText`,
  `bugbotAutofixMode`, `bugbotAutofixSeverityFilter`, `bugbotRules`, `bugbotLocal`.
- `cursor-shadow-workspace` : fenêtre cachée pour valider les éditions avant de les
  montrer. `cursor-browser-automation` : serveur MCP. `cursor-computer-use`.
- `cursor-ndjson-ingest` : serveur HTTP qui écrit les logs applicatifs dans
  `workspace/.cursor/debug.log` pour que l'agent les lise.
- `cursor-resolver` / `cursor-socket` : autorité distante `background-composer`
  (agents en arrière-plan sur machine distante). `cursor-retrieval` : indexation,
  `grepClient`, `codebaseTelemetry`. `cursor-local-agent-runtime` : inférence privée.

Patrons à retenir : sous-agents typés avec modèle par type ; hooks à événements qui
injectent du contexte ; politique de sandbox explicite ; bail (« lease ») MCP ;
review locale avec autofix filtré par sévérité ; checkpoints ; worktrees par agent.

## 3. Matrice : patrons 2026 × meilleur acteur × état boby

Statuts boby : **OK** (présent et actif), **partiel**, **absent**.

| # | Patron | Meilleur acteur observé | Mécanisme clé | boby aujourd'hui | Verdict |
|---|---|---|---|---|---|
| 1 | Exécutions planifiées / routines | Devin Automations ; Hermes cron ; LibreChat Scheduled Chats ; Claude Code Routines | cron + bail (`leaseUntil/claimToken`), `no_agent` data-first, chaînage `context_from`, livraison vers le canal d'origine | **absent** (seulement des `setInterval` ad hoc : daemon autonomie, memory_v2, health) | **P0** |
| 2 | Notifications mobiles métier | Devin inbox de notifications ; Munder toasts OS ; Antigravity tray + `notification:send` | push déclenché par approbation en attente, fin de run, question posée | **partiel** : infra Web Push complète, mais seul `/api/push/test` envoie | **P0** |
| 3 | Questions libres à l'humain | Munder « Ask me » (`humanQA` sur la carte) ; LibreChat `ask_user_question` ; Claude Code AskUserQuestion | l'agent pose une question structurée (≤ 700 caractères, options), run `blocked`, réponse par Telegram/UI, reprise | **partiel** : approbations oui/non seulement | **P0** |
| 4 | Capture vocale | Munder Stapler (local) ; Hermes TTS/STT ; Cline, Devin voix live | dictée maintenue, transcript ajouté au brouillon, **jamais** auto-envoyé | **absent** | **P1** |
| 5 | Fork / branches de conversation | LibreChat (3 options : niveau cible, chemin direct, branches) | copie des messages jusqu'à la cible dans une nouvelle conversation | **absent** (messages linéaires, pas de `parent_id`) | **P1** |
| 6 | Garde-fous de dépense gradués | Munder breaker `healthy→steering→constrained→stopped` ; Devin plafonds ACU par session/PR | 1 cran par battement ; déclencheurs : 8 appels d'outil identiques, 5 erreurs API, vélocité tokens, cap $ global, « no-progress » à 3 horloges ; blâme du plus gros dépensier | **partiel** : cap $ par run agentique, budget quotidien, kill-switch ; pas de détection de boucle ni de palier « steer » | **P1** |
| 7 | Skills `SKILL.md` = mémoire procédurale | Hermes (skills + Curator stale/archived) ; Devin Knowledge→Skills ; LibreChat ; Claude Code | dossier de skills partagé, `alwaysApply`, commande `$`, cycle de vie sans suppression | **absent** (mémoire = faits, pas de procédures) | **P1** |
| 8 | Bibliothèque de prompts + commandes composer | LibreChat (`/` prompts, `@` modèles, `$` skills, variables `{{current_date}}`) | groupes versionnés avec `productionId`, variables spéciales | **absent** | **P2** |
| 9 | Jauge de contexte + coût par tour | LibreChat `on_context_usage` ; Munder `ctx NN%` injecté au roster | événement avec `breakdown`, `contextBudget`, cache read/write | **partiel** : estimation avant envoi, fenêtre bornée, « Résumer et repartir » | **P2** |
| 10 | Reprise de génération | LibreChat generation jobs (`GET /stream/:id?resume=true`, `sync` + `pendingEvents`) | job persistant, ring buffer d'événements, seul `/abort` tue | **partiel** : `run_attempts` + rechargement sur chunk obsolète | **P2** |
| 11 | Hooks CLI → cockpit | Munder (`--settings` hooks + shim NDJSON → socket Unix) ; Cursor `hookExecutor` | `Stop`, `Notification idle`, `PreToolUse deny`, `statusLine` → jauge exacte, `session_id` → `--resume` | **absent** (`claude -p` sans hooks) | **P2** |
| 12 | Review bot local avec autofix | Cursor Bugbot (`bugbotAutofixSeverityFilter`) ; Devin Review (lit `AGENTS.md`, `REVIEW.md`) | findings groupés, sévérité, autofix proposé | **partiel** : deploy gate, `self_audit`, `autofix` moteur, cross-review scripts | **P2** |
| 13 | Compression de contexte structurée | Hermes (`reference only`, `## Active Task`, `focus_topic`) | résumé structuré, outils élagués avant résumé, mémoire déclarée autoritaire | **partiel** : `summarize-restart` | **P2** |
| 14 | Spill des gros résultats d'outils | Hermes (3 couches : cap, spill disque > 100k, budget par tour) | aperçu 1 500 caractères + chemin lisible | **absent** | **P2** |
| 15 | Approbation d'outils par agent | LibreChat (`Inherited / Always ask / Always approve / Ask once per chat / Ask once then always`) ; Hermes plancher « hardline » | grants mémorisés, invalidés si le schéma change | **partiel** : `human_confirm` gateway, policy L0-L4 | **P3** |
| 16 | Model specs enforcées | LibreChat (`enforce`, `prioritize`) ; Windsurf Adaptive/Fusion | spec = fournisseur + modèle + preset + outils autorisés | **partiel** : roster + Mode Boss | **P3** |
| 17 | Artifacts | LibreChat (`:::artifact{identifier type title}`, Sandpack, Monaco) | directive markdown → panneau latéral, versions | **absent** | **P3** |
| 18 | Trace viewer / insights | LibreChat (OTel + Langfuse) ; Munder `log.jsonl` + collecteur OTel | timeline des appels modèle, coûts | **partiel** : audit hash-chain, pas d'OTel | **P3** |
| 19 | Secret broker loopback | Munder (`integrationBroker`, token-capacité, agent ne voit jamais la clé) | proxy local, révocation à la mort du job | **partiel** : credentials gateway, OAuth | **P3** |
| 20 | Wiki de dépôt auto-généré | Devin DeepWiki (`.devin/wiki.json`, 30 pages) | génération par effort, diagrammes, Q&A ancré | **absent** | **P3** |
| 21 | Messagerie inter-agents | Munder FIPA-lite (`act`, `requires_reply`, `hops ≤ 12`, bounce) ; LibreChat handoff/subagents ; Cursor `subagentType` | boîtes atomiques, routeur, « to:human → orchestrateur » | **partiel** : council synchrone, pas d'inbox durable | **P3** |
| 22 | Mémoire inter-sessions | Munder Markdown-first + index local ; Devin « dreaming » nocturne ; LibreChat clé/valeur bornée par agent | fichiers lisibles + index jetable ; extraction en parallèle (≤ 3 s) | **OK** (v1 FTS5 + v2 BM25) ; pas d'extraction automatique parallèle ni de réflexion nocturne | **P3** |

Patrons déjà couverts par boby au niveau des leaders : council multi-CLI avec gates
contradictoires, budgets $, approbations Telegram, worktrees jetables, pipeline de
jobs à états explicites, audit hash-chain WORM, PWA mobile.

## 4. Points de vigilance avant d'imiter

- **Munder Difflin** : `autoMode` = `--permission-mode bypassPermissions` pour tous ;
  écriture silencieuse de `~/.claude/settings.json` ; PostHog activé par défaut ;
  nudges par frappe dans le PTY (heuristiques 12 s / 35 s / 4,5 s). On reprend les
  mécanismes « hooks » et « breaker », pas la politique de permissions.
- **LibreChat** : empreinte infra lourde (Mongo, Meilisearch, pgvector, RAG API,
  Code API) ; `GenerationJobManager` 9 785 lignes pensé multi-réplicas. boby reste
  SQLite mono-processus : prendre les protocoles, pas l'implémentation.
- **Hermes** : pas de plafond $ dur (budget en itérations) ; monolithes 15 k lignes.
- **Cursor / Antigravity** : propriétaires ; seuls les patrons observés sont repris.
- **Règles boby qui bornent tout** : `src/server/safety/` verrouillé ; spec avant code ;
  ≥ 80 % des lignes du diff testées ; sortie LLM/MCP toujours UNTRUSTED ; aucun port
  public ; jamais de build dans le checkout servi.
