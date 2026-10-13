# Environnement de travail des agents IA sur boby : audit et plan (13 octobre 2026)

Question de Bibi : que faut-il améliorer dans le dépôt `council-chat` et son outillage pour que Claude Code et Codex y travaillent à pleine puissance ?

Périmètre : worktree `/Users/sami/council-chat-intel` (branche `docs/spec-020-decisions-20261013`, HEAD `8bd5cb7`). Je l'ai lu sans rien y modifier. Les mesures d'exécution ont tourné dans une copie jetable placée dans le scratchpad : `rsync` du worktree, `node_modules` lié par symlink, dépôt git local d'un seul commit. Les chiffres sont mesurés sur ce Mac (Darwin 27, Node v26.3.0) et sur l'API GitHub, sauf mention contraire.

## Résumé en 10 lignes

1. Claude Code ne lit pas `AGENTS.md`, le fichier de 13 Ko censé être la « source de vérité unique », parce qu'un `CLAUDE.md` existe et ne l'importe pas.
2. La première consigne de `CLAUDE.md` et de `.codex/instructions.md` est inapplicable. Elle demande de lire `~/council-chat/docs/CDC_BOBY.md`, un chemin qui n'existe pas : ce checkout est sur une branche de mai, 820 commits derrière `origin/main`. Le vrai CDC pèse 465 Ko, soit environ 116 000 tokens.
3. Les documents pour agents se contredisent sur au moins 9 points : seuil de couverture 80 % ou 99 %, `make test` qui exige `BASE_REF`/`TARGET_REF`, symlinks annoncés qui n'existent pas, entre autres.
4. Sur le Mac, le workflow obligatoire « avant fait » est impossible :
   - `pre-commit`, `semgrep`, `gitsign` et `timeout` sont absents ;
   - `core.hooksPath` n'est pas configuré, donc aucun hook git ne tourne ;
   - `cross-review.sh` s'arrête net sur « outil requis absent : timeout » ;
   - `npm run build` exige `/usr/bin/bwrap`, qui n'existe que sous Linux.
5. Les boucles de feedback rapides existent mais ne sont pas outillées :
   - `tsc` : 0,75 s ;
   - un fichier de test ciblé : 0,7 à 1 s ;
   - la campagne `npm test` locale : 280 s ;
   - la CI : 16,5 min.
   Aucune commande « vérifie seulement ce que j'ai touché » n'existe, et `test-all.mjs` n'accepte aucun filtre.
6. Lancer un fichier de test à la main peut écrire dans la base de prod du checkout : seuls 44 fichiers de test sur 489 importent la garde `force_test_db`.
7. Campagne locale mesurée : 3 954 tests, 19 échecs dans 2 dossiers, 182 skips, 4 dossiers non exécutés faute de cage Docker. Aucune baseline versionnée ne permet à un agent de distinguer échec préexistant et régression.
8. Le dépôt privé n'a aucune protection de branche : l'API renvoie 403 et demande GitHub Pro. Les jobs CI « required » ne sont donc que déclaratifs, et rien n'empêche techniquement un merge rouge ou une modification de `src/server/safety/`.
9. Le dépôt ne versionne aucune skill, aucun subagent, aucun hook Claude Code ni aucune config Codex de projet. La config Codex globale est en `sandbox_mode = "danger-full-access"`, ce qui contredit l'interdit §2 d'`AGENTS.md`.
10. Les trois premières actions coûtent moins d'une journée et lèvent la majorité des frictions : point d'entrée unique et court, commande `verify` rapide et isolée, bootstrap de l'outillage Mac.

---

## 1. Audit du dépôt tel qu'il est

### 1.1 Fichiers d'instructions pour agents

| Fichier | Taille | Constat |
|---|---|---|
| `AGENTS.md` | 13 198 o, ~3 300 tokens, v2.2 du 2026-09-08 | Contenu riche (conventions, interdits, workflow, périmètres). Il affirme que `CLAUDE.md` en est un symlink ou l'importe via `@AGENTS.md` : **faux**. |
| `CLAUDE.md` | 6 499 o, fichier autonome | N'importe pas `AGENTS.md`. Duplique une partie des règles avec des écarts. §0 demande `cat ~/council-chat/docs/CDC_BOBY.md`. |
| `GEMINI.md`, `.codex/AGENTS.md`, `.cursor/AGENTS.md`, `.windsurf/AGENTS.md`, `.github/copilot-instructions.md` | symlinks | Vers `AGENTS.md`, correct. |
| `.codex/instructions.md` et `.agy/instructions.md` | 2 379 o, identiques | Ce nom de fichier n'est chargé par aucun mécanisme documenté de Codex, qui lit `AGENTS.md`. Version v1.0 du 2026-05-24, périmée : elle liste des briefs PR v0.84 à v0.92. |
| `BOBY_AGENT_CONTEXT.md` | 2 294 o | Préambule du produit (council), pas une consigne de dev. Il cite encore MiniMax comme connecteur, alors qu'`AGENTS.md` le dit soft-removed. |
| `docs/CDC_BOBY.md` | 465 682 o, 5 566 lignes, ~116 000 tokens | Le lire en entier en début de session consomme plus de la moitié d'une fenêtre de 200k avant toute tâche. |
| `~/.codex/AGENTS.md` (global) | 3 666 o, fichier ordinaire | `AGENTS.md` §7 affirme qu'il s'agit d'un symlink vers celui de boby : **faux**. |
| `~/.claude/CLAUDE.md` | absent | Le symlink GENGIS signalé en mémoire n'existe plus. |

Ce que dit la doc officielle, vérifiée par l'agent de recherche (§2) : depuis la v2.1.277, Claude Code ne lit `AGENTS.md` que s'il n'existe ni `CLAUDE.md` ni `CLAUDE.local.md`, sauf mode `claude-md-and-agents-md`. La version locale est 2.1.296. Conséquence : toutes les sessions Claude Code sur boby ignorent les sections propres à `AGENTS.md` :
- §5, périmètres par dossier ;
- §6, cheatsheet ;
- §7, modèles ;
- §11, communication inter-IA ;
- la règle des actions pinnées par SHA.

Contradictions et dérives relevées, toutes vérifiées par lecture :

1. Couverture : `AGENTS.md` §1 et `CLAUDE.md` §8 disent « ≥ 80 % sur le diff ». Le `Makefile` (`test`) impose `--threshold 99`.
2. `AGENTS.md` §3 étape 4 et `CLAUDE.md` §8 disent « `make test` → vert ». Or `make test` sort en code 2 sans `BASE_REF` et `TARGET_REF`. Le nom désigne la gate de release, pas un test de dev.
3. `CLAUDE.md` est annoncé comme symlink ou import d'`AGENTS.md` : faux.
4. `~/.codex/AGENTS.md` est annoncé comme symlink : faux.
5. `.githooks/README.md` décrit encore `prepare-commit-msg` comme ajoutant le trailer `Co-authored-by`, alors que le hook est neutralisé.
6. Chemin du CDC : `~/council-chat/...` dans `CLAUDE.md` et `.codex/instructions.md`, alors que le worktree de travail est `~/council-chat-intel`. La note mémoire dit « jamais `~/council-chat` ».
7. `AGENTS.md` §3 rend gitsign obligatoire, `CLAUDE.md` §8 le rend facultatif.
8. `AGENTS.md` §6 cite `trufflehog filesystem`, absent du Mac.
9. `docs/ARCHITECTURE.md` se déclare lui-même « document historique ». Aucune carte du code à jour n'existe pour un agent.

### 1.2 Structure et taille

- Code source hors tests : 119 278 lignes TS/TSX. Code de test dans `src/` : 89 589 lignes. Fichiers de test : 428 dans `src/` et 100 dans `tests/` et `test/` (`*.test.*`), répartis sur 45 dossiers.
- `src/server/` compte 121 entrées à plat (modules et tests mêlés), sans index.
- Fichiers géants : 9 fichiers de `src/` dépassent 1 500 lignes. Les plus coûteux à lire pour un agent :
  - `src/server/continuity/runtime.test.ts` : 5 251 lignes ;
  - `src/server/db.ts` : 3 296 ;
  - `src/server/app.ts` : 2 883 ;
  - `src/server/continuity/foundation.test.ts` : 2 052 ;
  - `src/web/App.tsx` : 1 862 ;
  - `src/server/smoke.ts` : 1 859 ;
  - `src/server/continuity/migration.ts` : 1 852 ;
  - `src/server/jobs/sealed_workspace.ts` : 1 673 ;
  - `src/server/orchestrator.ts` : 1 512.

  `app.ts` et `App.tsx` figuraient déjà parmi les 7 fichiers en conflit lors de la synchronisation prod/main du 13 octobre.
- `docs/` : 161 fichiers, 2,4 Mo, dont environ 80 entrées à la racine. Rapports de PR, audits et plans y sont mêlés à des documents encore vivants (specs, runbooks), sans index.
- `.agent/memory/` (pattern COALA d'`AGENTS.md` §9) ne contient que des README vides : la convention existe sur le papier, sans contenu.
- 10 worktrees actifs, dont 6 avec leur propre `node_modules` de 366 Mo, soit environ 2,2 Go.

### 1.3 Scripts npm et Makefile

- Scripts présents : `check`, `test` (alias de `test:all`), `test:jobs`, `test:web`, `test:workflows`, `test:gateway`, `test:connectors`, `test:e2e`, `build`, `smoke`, `eval`, `coverage:*`.
- Aucun script de vérification rapide : pas de `verify`, `test:changed` ni `test:file`, pas de lint JS/TS (aucun eslint ni biome), pas de formateur.
- Les scripts `test:jobs`, `test:web` et autres lancent `node --test` **sans** l'isolation de `test-all.mjs` (DB, data root, HOME, env). Seule la garde `force_test_db` protège, et elle n'est importée que par 44 fichiers de test sur 489. Un incident est documenté dans le helper : le 11 juin, la base de prod a été mutée par un `node --test` lancé à la main.
- `Makefile` : `test` est la gate 99 % de release, `test-fast` vaut `npm test`, et `lint` utilise `$(HOME)/.local/bin/pre-commit`, absent. `security` dépend d'un vérificateur externe `/opt/boby-security-gate/v2`, absent du Mac.

### 1.4 Vitesse et fiabilité des tests (mesures du 13 octobre)

| Commande | Durée | Résultat |
|---|---|---|
| `npm run check` (tsc 7.0.2, 902 fichiers) | **0,75 s** | vert |
| `node --test` sur 2 fichiers ciblés (`consensus_gate_ballot`, `verify_identity`), isolés | **0,70 à 1,03 s** | 38/38, **5 runs sur 5 verts** : flake non reproduit en local |
| `npx vite build` | 0,84 s (vite 8) | vert |
| `npm run build` (release) | échec immédiat | exige `/usr/bin/bwrap` (Linux). Dans ma copie, il a d'abord buté sur le symlink `node_modules`, artefact de la copie. |
| `npm test` (`BOBY_TEST_ALLOW_MISSING_DOCKER=1`) | **280 s** | 3 954 tests, 3 753 pass, **19 fail**, 182 skip ; dossiers 40/46 ok, 2 en échec (`src/server`, `tests/server`), 4 non exécutés (`continuity`, `jobs/live`, `live`, `projects/live`) |

- Dossiers les plus lents : `tests/server` 125 s (45 % de la campagne), `jobs` 42 s, `connectors` 22 s, `src/server` 14 s, `engine` 11,5 s.
- Les 19 échecs sont des assertions dépendantes de la plateforme : sid d'audit, révocation WS, claims concurrents, helper installé (10 cas `ready-*`/`failure-*`), postconditions web, enfants forcés. Réserve : la copie n'a pas le vrai historique git ni de `node_modules` physique, donc 1 ou 2 échecs peuvent venir de la copie. La note du 13 octobre comptait 26 échecs sur 5 dossiers avant la PR #194 « tests portables macOS ».
- Sans Docker (daemon absent), 4 dossiers ne s'exécutent jamais en local. Le runner le dit honnêtement (« NON EXÉCUTÉ ») et échoue par défaut, ce qui est bien conçu.
- Flakes connus côté CI : `engine/verify_identity.test.ts` (1 échec sur 2 runs de #197) et `consensus_gate_ballot`, sensibles à la charge du runner. Il n'existe ni registre de flakes ni quarantaine : la consigne actuelle se résume à `gh run rerun --failed`.

### 1.5 CI (`.github/workflows`)

- `ci.yml` : 3 jobs (tsc, tests, build). Les actions sont pinnées par SHA et l'environnement est très durci (bwrap vérifié par SHA, Node 22.23.2 réinstallé en root, Docker rootless 28.0.4 vérifié). C'est un point fort sécurité.
- Durées réelles (run `38428991113`, main) : Tests **16 min 33 s**, Typecheck 47 s, Build 71 s. Le chemin critique est le job Tests, monolithique et non shardé.
- Déclenchement `push` (toutes les branches) **et** `pull_request`. Chaque commit d'une branche avec PR lance donc deux campagnes de 16 min : c'est visible dans `gh run list`, avec des paires `ci` à la même seconde. Les PR docs-only lancent aussi la campagne complète, faute de filtre `paths`.
- Sur les 200 derniers runs `ci` : 87 succès, 37 échecs, 69 annulés (`cancel-in-progress`), 7 en cours.
- `security.yml` (Trivy, Semgrep, Gitleaks) passe en 40 à 60 s, vert sur les runs récents. La dette Trivy du matin semble résorbée.
- **Aucune protection de branche** : `gh api .../branches/main/protection` et `/rulesets` renvoient « Upgrade to GitHub Pro or make this repository public » (403). Pas de `CODEOWNERS` non plus.

### 1.6 Hooks, sécurité locale, outillage Mac

- `.githooks/` (pre-commit, commit-msg) fait le pont vers le framework `pre-commit`, en fail-closed s'il est absent. Mais `git config core.hooksPath` est **vide** dans ce worktree comme dans le dépôt principal : les hooks ne sont pas branchés.
- Outils absents : `pre-commit`, `semgrep`, `trufflehog`, `gitsign`, `timeout`/`gtimeout` (coreutils), `bwrap`, `shellcheck`, `mise`/`nix`/`devbox`/`direnv`. Le daemon Docker n'est pas lancé : `docker info` échoue sur le socket.
- Outils présents : `gitleaks`, `gh` 2.92, `claude` 2.1.296, `codex` 0.153.4, `uv`, `pipx`, `jq`, `rg`, `sha256sum` (/sbin).
- `scripts/cross-review.sh`, obligatoire pour le code sensible selon `AGENTS.md` §3.5, échoue immédiatement sur le Mac. Constaté : `ERR: outil requis absent : timeout`, rc=2.
- Version de Node : il n'y a ni `.nvmrc`, ni `.node-version`, ni `packageManager`. Local v26.3.0, CI et prod 22.23.2, `engines` `>=22.18.0`. Une partie des écarts macOS/Linux peut venir de là ; c'est une hypothèse non vérifiée.
- `.claude/settings.json` :
  - 19 règles `deny` Bash et WebFetch : rm, curl|sh, chmod 777, IMDS ;
  - **aucune** règle `deny` sur `Edit`/`Write` de `src/server/safety/**`, ni `Read` de `.env*` ;
  - pas de hooks, pas de sandbox ;
  - 6 plugins activés, dont 3 désactivés en local.
- `.claude/claude-security-guidance.md` et `.claude/security-patterns.yaml` ne sont référencés nulle part dans le dépôt. Leur usage par le plugin `security-guidance` n'est pas vérifié.
- Pas de `.claude/skills/`, `.claude/agents/`, `.claude/rules/`, `.mcp.json`, `.agents/skills/`, `.codex/config.toml`, `.devcontainer/` ni `.worktreeinclude`.
- Codex global (`~/.codex/config.toml`) :
  - `sandbox_mode = "danger-full-access"` ;
  - projets « trusted » très larges : `/Users/sami` en entier, `/private/tmp`, `~/Downloads` ;
  - `council-chat` est trusted, `council-chat-intel` n'a pas d'entrée propre (héritage par le parent `/Users/sami` non vérifié) ;
  - `~/.codex/rules/default.rules` (36 règles) autorise `ssh -o BatchMode=yes` et `scp` sans confirmation.

### 1.7 Specs, évaluations, mémoire

- Specs : `docs/spec/NNN` avec template (Goal, Non-goals, Constraints, Inputs, Outputs, Acceptance), ce qui est un bon socle pour des agents. La numérotation saute de 010 à 019, et les specs 021/022 sont dans d'autres worktrees.
- Évaluations : `evals/` porte sur le **produit** (golden, red team, OWASP ASI, gate `boby_core_0`). Aucune évaluation ne mesure **les agents développeurs** sur ce dépôt : pas de tâches de référence, pas de taux de réussite Claude/Codex, pas de mesure de l'effet d'une modification d'`AGENTS.md`.
- Revue croisée : `cross-review.sh` (Claude CLI + Codex CLI, lecture seule, schéma JSON commun, fail-closed) est d'excellente conception, mais n'est pas exécutable sur le poste principal (§1.6). Dans les faits, la revue utilisée est `codex review --base`, qui a trouvé de vrais P1 sur #187, #189 et #190.

---

## 2. État de l'art vérifié (sources consultées le 13 octobre 2026)

Les pages de documentation officielles (code.claude.com, learn.chatgpt.com, agents.md) n'affichent pas de date. Elles sont marquées « nd », consultées le 2026-10-13.

### 2.1 Fichiers d'instructions
- **AGENTS.md** est un format ouvert, maintenu par l'Agentic AI Foundation (Linux Foundation). Markdown libre. En monorepo, le fichier le plus proche du code prime. https://agents.md/ (nd)
- **Leçons de GitHub sur plus de 2 500 dépôts** : commandes exécutables en premier, exemples plutôt que prose, limites sur trois niveaux (toujours / demander / jamais), stack avec versions. https://github.blog/ai-and-ml/github-copilot/how-to-write-a-great-agents-md-lessons-from-over-2500-repositories/ (19 nov. 2025, MAJ 25 nov. 2025)
- **Chargement par Codex** :
  - par dossier, ordre `AGENTS.override.md` puis `AGENTS.md`, concaténation de la racine vers le répertoire courant ;
  - `project_doc_max_bytes` = 32 KiB par défaut ;
  - pas de cache : il faut redémarrer après une modification.
  https://learn.chatgpt.com/docs/agent-configuration/agents-md (nd ; developers.openai.com/codex redirige en 308 vers ce domaine)
- **OpenAI** : « A short, accurate AGENTS.md is more useful than a long file full of vague rules ». N'ajouter une règle qu'après une erreur répétée. https://learn.chatgpt.com/guides/best-practices (nd)
- **Contrepoint empirique** : « Evaluating AGENTS.md » (ETH Zurich / LogicStar) constate que les fichiers de contexte n'améliorent pas en général le taux de succès et coûtent plus de 20 % d'inférence. Ils restent utiles pour les pratiques non standard, à condition de **mesurer**. https://arxiv.org/abs/2602.11988 (v1 12 fév. 2026, v3 29 sept. 2026)
- **CLAUDE.md** :
  - viser moins de 200 lignes ;
  - les imports `@` se chargent au démarrage, donc n'économisent rien ;
  - `.claude/rules/*.md` avec frontmatter `paths:` se charge à la demande ;
  - **Claude Code ne lit `AGENTS.md` que s'il n'existe ni `CLAUDE.md` ni `CLAUDE.local.md`** (depuis la v2.1.277), sauf mode `claude-md-and-agents-md` ;
  - `/doctor prompt-audit` détecte les consignes contradictoires.
  https://code.claude.com/docs/en/memory (nd)
- **Bonnes pratiques Anthropic** : pour chaque ligne, se demander « would removing this cause Claude to make mistakes? ». Ce qui doit *toujours* arriver va dans un hook, le savoir ponctuel va dans une skill. https://code.claude.com/docs/en/best-practices (nd ; l'ancienne URL anthropic.com/engineering/claude-code-best-practices redirige ici)

### 2.2 Outillage Claude Code
- **Skills** : standard agentskills.io, `.claude/commands/` fusionné dans les skills, frontmatter `allowed-tools`, `context: fork`, `disable-model-invocation`. https://code.claude.com/docs/en/skills (nd)
- **Hooks** :
  - 33 événements, dont PreToolUse (blocage par exit 2 ou `permissionDecision: "deny"`), PostToolUse, Stop et SessionStart (variables injectées via `$CLAUDE_ENV_FILE`) ;
  - un hook Stop peut empêcher la fin du tour tant qu'une vérification échoue.
  https://code.claude.com/docs/en/hooks (nd)
- **Subagents** `.claude/agents/*.md` : relecture du diff par un contexte neuf. https://code.claude.com/docs/en/sub-agents (nd)
- **Sandbox Bash** :
  - Seatbelt sur macOS, bubblewrap sur Linux ;
  - proxy réseau avec `allowedDomains` ;
  - Read, Edit et WebFetch hors sandbox, donc régis par les permissions ;
  - durcissement par `allowUnsandboxedCommands: false`.
  https://code.claude.com/docs/en/sandboxing (nd)
- **Article d'ingénierie sur la sandbox** : 84 % de demandes de permission en moins. https://www.anthropic.com/engineering/claude-code-sandboxing (20 oct. 2025)
- **Secrets** : `Read(./.env)` en deny, car `.claudeignore` n'a aucun effet. https://code.claude.com/docs/en/permissions (nd)
- **Worktrees** : `claude --worktree <nom>`, avec `.worktreeinclude` pour recopier les fichiers ignorés nécessaires. https://code.claude.com/docs/en/worktrees (nd)
- **Headless et CI** : `claude -p --output-format json`, `/batch` (5 à 30 subagents en worktrees), `anthropics/claude-code-action@v1` avec OIDC. https://code.claude.com/docs/en/github-actions (nd)
- **Devcontainer de référence** :
  - pare-feu sortant `init-firewall.sh` ;
  - utilisateur non-root ;
  - pas de `~/.ssh` monté ;
  - `DISABLE_AUTOUPDATER=1` pour la reproductibilité.
  https://code.claude.com/docs/en/devcontainer (nd), https://containers.dev/ (nd)

### 2.3 Outillage Codex
- **Config** : `.codex/config.toml` de projet, pris en compte seulement si le projet est trusted ; hooks stables. https://learn.chatgpt.com/docs/config-file/config-basic.md (nd)
- **Sandbox** : `read-only` / `workspace-write` (par défaut) / `danger-full-access`, `approval_policy` on-request ou never, `approvals_reviewer = "auto_review"`, `writable_roots`. https://learn.chatgpt.com/docs/sandboxing (nd)
- **Skills Codex** : `.agents/skills/`, même standard agentskills.io ; liste plafonnée à 2 % du contexte ; invocation par `$nom`. https://learn.chatgpt.com/docs/build-skills (nd)
- **Revue Codex** :
  - sur GitHub, ne remonte que les P0 et P1 ;
  - règles dans une section `## Code Review Rules` de l'AGENTS.md le plus proche (les anciennes pages disent « Review guidelines ») ;
  - `/review` en CLI, avec `review_model`.
  https://learn.chatgpt.com/docs/code-review (nd)
- **Cloud** : script d'installation, caches conservés, réseau limité aux gestionnaires de paquets ou à une allowlist. https://learn.chatgpt.com/docs/environments/cloud-environments (nd)
- **Best practices OpenAI** : prompt objectif + contexte + contraintes + « done when », `/plan` et `PLANS.md` pour le long, worktrees parallèles, sandbox stricte par défaut, tout prompt réutilisé devient une skill. (best-practices, nd)
- **« Harness engineering »** (OpenAI, 11 fév. 2026), https://openai.com/index/harness-engineering/ : l'article renvoie 403, il n'a pas été lu directement. D'après InfoQ (21 fév. 2026, https://www.infoq.com/news/2026/02/openai-harness-engineering-codex) :
  - `docs/` comme source de vérité ;
  - AGENTS.md court (~100 lignes) conçu comme table des matières ;
  - linters structurels pour faire respecter l'architecture ;
  - logs, métriques et traces lisibles par les agents.

### 2.4 Boucles de feedback, évaluations, contexte
- **Anthropic** : « Give Claude a check it can run ». Tests ciblés plutôt que la suite complète, typecheck après chaque série d'éditions, preuve par sortie de commande. (best-practices, nd)
- **Compilateur C multi-agents** : vérificateur quasi parfait, CI anti-régression, sortie console courte avec détail en fichiers, mot-clé ERROR grep-able, mode `--fast` échantillonné et déterministe. https://www.anthropic.com/engineering/building-c-compiler (5 fév. 2026)
- **Agents longue durée** : `init.sh`, fichier de progression, liste de fonctionnalités en JSON, une fonctionnalité par commit. https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents (26 nov. 2025)
- **Context engineering** : le plus petit ensemble de tokens à fort signal, récupéré au moment où il sert. https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents (29 sept. 2025)
- **Évaluations d'agents** : 20 à 50 tâches issues d'échecs réels, correcteurs déterministes d'abord, pass^k pour la fiabilité. https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents (9 janv. 2026)
- **Outils pour agents** : messages d'erreur qui disent quoi corriger, sorties paginées et tronquées. https://www.anthropic.com/engineering/writing-tools-for-agents (11 sept. 2025)
- **Tests instables** : aucune source officielle Anthropic ou OpenAI. Sources secondaires : quarantaine suivie et temporaire, pas de relance en boucle. https://tianpan.co/blog/2026-07-02-flaky-tests-poison-agent-loops (2 juil. 2026)
- **MCP** :
  - tool search actif par défaut ;
  - sorties plafonnées à 25 000 tokens ;
  - les `.mcp.json` d'un dépôt cloné exigent une approbation.
  https://code.claude.com/docs/en/mcp (nd)
- **Risque « lethal trifecta »** (données privées + contenu non fiable + sortie réseau) : ne jamais réunir les trois dans un même agent. https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/ (16 juin 2025)

### 2.5 Supply chain
- **gitleaks** : hook pre-commit et action. https://github.com/gitleaks/gitleaks (nd)
- **gitsign** : signature sans clé via Sigstore, pas de badge « Verified » sur GitHub. https://github.com/sigstore/gitsign (nd)
- **Moindre privilège** : `disableBypassPermissionsMode`, OIDC plutôt que secrets longs. https://code.claude.com/docs/en/security (nd)

Non vérifié : contenu direct d'openai.com (403), doc Semgrep MCP (405), source officielle pour Nix, devbox ou mise.

---

## 3. Recommandations classées par gain / effort

Effort : S = moins d'une demi-journée, M = 1 à 3 jours, L = plus de 3 jours. Gain : estimation qualitative (forte / moyenne). Chaque ligne indique le problème, la solution et la preuve attendue.

### Gain fort, effort S

**R1. Un seul point d'entrée court, et que Claude le lise vraiment.**
- Problème : Claude Code ignore `AGENTS.md`. `CLAUDE.md` renvoie vers un CDC introuvable de 116k tokens. 9 contradictions entre documents.
- Solution :
  - `AGENTS.md` devient la table des matières (≤ 150 lignes) : commandes exactes, limites toujours / demander / jamais, carte des dossiers, liens ;
  - `CLAUDE.md` se réduit à `@AGENTS.md` plus les spécificités Claude (ou activer le mode `claude-md-and-agents-md`) ;
  - remplacer « cat CDC » par `docs/CDC_INDEX.md` (≤ 100 lignes : décisions verrouillées, état courant, liens) et la consigne « `rg` dans le CDC à la demande » ;
  - supprimer `.codex/instructions.md` et `.agy/instructions.md` périmés, ou les réduire à un renvoi ;
  - aligner le seuil de couverture et renommer `make test` en `make gate`.
- Preuve :
  - tokens du contexte de démarrage via `/context` : avant ≥ 3 000 (règles) + 116 000 si le CDC est lu, après ≤ 4 000 ;
  - `/doctor prompt-audit` : 0 contradiction ;
  - grep des 9 contradictions listées en §1.1 : 0.

**R2. `npm run verify` : la boucle rapide, isolée, que tout agent lance avant de dire « fait ».**
- Problème :
  - aucune commande ciblée ;
  - `test-all.mjs` sans filtre ;
  - campagne de 280 s en local et 16,5 min en CI, alors qu'un fichier ciblé prend 0,7 s et `tsc` 0,75 s.
- Solution :
  - `test-all.mjs` accepte des chemins ou un `--changed` (fichiers de test du diff, et tests voisins des fichiers source touchés) en gardant toute l'isolation existante (DB, data root, HOME, env allowlisté) ;
  - `verify` = `tsc` + tests ciblés + `gitleaks git --staged`, sortie courte et détail dans un fichier de log, ligne `ERROR` grep-able (pattern du compilateur C d'Anthropic).
- Preuve : durée médiane de `verify` sur 10 diffs récents < 30 s (cible), contre 280 s pour `npm test`.

**R3. Rendre la base de prod inatteignable depuis un test, quel que soit le mode de lancement.**
- Problème : 445 fichiers de test sur 489 sans `force_test_db`. Les scripts `test:jobs`, `test:web` et autres n'isolent pas. Incident du 11 juin.
- Solution, au choix :
  - `db.ts` refuse le chemin par défaut quand `NODE_TEST_CONTEXT` est défini (variable posée par `node --test` ; à vérifier sur Node 22.23) ;
  - ou `--import=./scripts/test-preload.mjs` ajouté à tous les scripts `test:*`.
- Preuve : un test de garde qui lance `node --test` sur un fichier sans variables, puis compare le hash de `data/council.sqlite` avant et après (identique), et vérifie le refus explicite.

**R4. Bootstrap outillage Mac : `make doctor` + `Brewfile` + `.nvmrc`.**
- Problème :
  - `pre-commit`, `semgrep`, `gitsign`, `timeout` absents ;
  - `core.hooksPath` vide ;
  - `cross-review.sh` inutilisable ;
  - Node 26 en local contre 22.23.2 en CI.
- Solution :
  - `Brewfile` (pre-commit, semgrep, gitsign, coreutils, shellcheck, gitleaks) ;
  - `.nvmrc` à `22.23.2`, avec `engine-strict` ou un contrôle de version dans `verify` ;
  - `make doctor` vérifie outils, versions et `core.hooksPath`, et explique quoi faire ;
  - `cross-review.sh` accepte `gtimeout`.
  - Installer des paquets reste une action à faire valider par Bibi.
- Preuve : `make doctor` tout vert ; `./scripts/cross-review.sh --base <sha>` atteint l'étape des revues au lieu de rc=2 ; `pre-commit run --all-files` exécutable.

**R5. Faire respecter les interdits par la machine, pas par la prose (Claude Code et Codex).**
- Problème :
  - le verrou `src/server/safety/` et l'interdit sur `.env` ne sont que du texte ;
  - Codex global est en `danger-full-access`, contraire à `AGENTS.md` §2.
- Solution :
  - `.claude/settings.json` : `deny` sur `Edit(src/server/safety/**)`, `Write(src/server/safety/**)`, `Read(./.env*)` ;
  - hook PostToolUse qui lance `tsc` (0,75 s) après chaque édition `.ts` ;
  - hook Stop qui bloque la fin du tour si `verify` est rouge ;
  - `.codex/config.toml` de projet avec `sandbox_mode = "workspace-write"` et `writable_roots` explicites, plus un hook Codex équivalent ;
  - ramener la config Codex globale à `workspace-write` (décision Bibi : c'est sa config personnelle).
- Preuve : une tentative scriptée d'édition de `src/server/safety/x.ts` est refusée (Claude) ou hors des racines inscriptibles (Codex) ; un tour se terminant avec un `tsc` rouge est bloqué.

### Gain fort, effort M

**R6. Baseline versionnée des échecs connus et quarantaine des flakes.**
- Problème : 19 échecs macOS et des flakes CI (`verify_identity`, `consensus_gate_ballot`) sans registre. Chaque agent refait la comparaison avec `origin/main` à la main.
- Solution :
  - `tests/known-failures.json` : test, plateforme, raison, ticket, date d'expiration ;
  - le runner classe chaque échec en « connu » ou « NOUVEAU » et n'échoue que sur les nouveaux en mode dev ;
  - la gate de release reste stricte.
- Preuve : sur `main` propre, sur Mac, `npm test` affiche « 19 connus, 0 nouveau » et rc=0 en mode dev ; le nombre de `gh run rerun` par semaine baisse.

**R7. CI 3 fois plus rapide.**
- Problème : job Tests de 16,5 min ; double déclenchement push et pull_request ; campagne complète pour les PR docs-only ; `tests/server` pèse 45 % du temps local.
- Solution :
  - `push` limité à `main` ;
  - filtre `paths` ou job de détection pour sauter les tests sur les diffs `docs/**` ;
  - matrice de shards par dossier (Docker live / `tests/server` / reste) ;
  - cache npm déjà présent, à garder.
- Preuve : médiane du temps PR→vert sur 20 runs : avant 16,5 min, cible < 6 min ; nombre de runs par commit : avant 2, après 1.

**R8. Protection de branche réelle.**
- Problème : le dépôt privé sur offre gratuite n'a ni protection ni rulesets (403), et pas de `CODEOWNERS`. Les jobs « required » ne bloquent rien.
- Solution :
  - passer en GitHub Pro ou Team (**décision financière de Bibi**, prix à vérifier) ;
  - rendre obligatoires tsc, Tests, Build et security ;
  - `CODEOWNERS` avec `src/server/safety/ @iamonprojet-tech` et revue obligatoire.
- Preuve : `gh api .../branches/main/protection` renvoie 200 ; un merge de test avec CI rouge est refusé.

**R9. Skills et subagents versionnés, partagés Claude et Codex.**
- Problème : les procédures récurrentes vivent en prose dans le CDC, la mémoire et les briefs, et chaque session les redécouvre :
  - déploiement VPS (pièges `dist/web`, `VACUUM INTO`) ;
  - revue Codex ;
  - rejeu de tests (piège `BOBY_DB_PATH` commun) ;
  - rédaction de spec.
- Solution :
  - `.agents/skills/` (lu par Codex), symlinké ou copié dans `.claude/skills/` (format commun agentskills.io) : `boby-verify`, `boby-spec`, `boby-cross-review`, `boby-deploy-vps` (`disable-model-invocation: true`), `boby-test-baseline` ;
  - `.claude/agents/reviewer.md`, en lecture seule, qui ne voit que le diff et les critères ;
  - section `## Code Review Rules` dans `AGENTS.md` pour `@codex review`.
- Preuve : nombre de sessions qui redécouvrent un piège déjà noté (suivi via le journal CDC) ; taille des briefs Hermes ; mêmes P1 attrapés par la revue.

**R10. Carte du code générée pour agents.**
- Problème : 121 entrées à plat dans `src/server/`, `ARCHITECTURE.md` historique, 80 documents à la racine de `docs/`.
- Solution :
  - `scripts/gen-codemap.mjs` produit `docs/agents/CODEMAP.md` : par module, rôle en 1 ligne (tiré de l'en-tête du fichier), points d'entrée, dossier de tests, commande de test ciblée ;
  - contrôle de fraîcheur en CI ;
  - archiver les rapports de PR dans `docs/archive/`.
- Preuve : sur 10 tâches types, nombre d'appels Read/Grep avant le premier fichier pertinent, avant et après.

### Gain moyen ou fort, effort L

**R11. Parité Linux locale pour la gate complète.**
- Problème : 4 dossiers jamais exécutés en local ; `npm run build` impossible sur Mac (bwrap) ; daemon Docker absent.
- Solution, au choix :
  - `.devcontainer/` Ubuntu 24.04 reprenant le provisioning de `ci.yml` (bwrap pinné, Docker rootless, Node 22.23.2, pare-feu sortant du devcontainer de référence Anthropic) ;
  - ou runner dédié sur le VPS ou dans un environnement cloud Codex.
- Preuve : `npm test` complet en local avec 0 « NON EXÉCUTÉ » et `npm run build` `WEB_RELEASE_PASS`.

**R12. Suite d'évaluation des agents développeurs sur boby.**
- Problème : aucune mesure de l'effet des instructions ou de l'outillage. L'étude ETH montre que les fichiers de contexte peuvent coûter plus de 20 % sans gain.
- Solution :
  - 20 à 30 tâches tirées d'échecs réels (P1 Codex de #187, #189, #190 ; bug DST cron ; header `Permissions-Policy`) ;
  - exécution headless (`claude -p`, `codex exec`) dans des worktrees jetables ;
  - correcteurs déterministes (tests cachés) ;
  - mesures pass^3, coût et durée.
- Preuve : tableau avant/après pour R1, R2, R5 et R9 ; aucune modification d'`AGENTS.md` mergée sans delta mesuré.

**R13. Découper les fichiers géants, par PR dédiées et à tests identiques.**
- Problème :
  - `db.ts` (3 296 lignes), `app.ts` (2 883), `App.tsx` (1 862) et `runtime.test.ts` (5 251) coûtent cher à chaque lecture ;
  - ce sont des points chauds de conflits entre agents parallèles.
- Solution :
  - découpage mécanique par domaine (routes, migrations, composants) ;
  - aucun changement de comportement ;
  - « tests verts avant et après, identiques » (`CLAUDE.md` §4) ;
  - une PR par fichier.
- Preuve : nombre de fichiers en conflit par synchronisation de branches ; tokens lus par tâche (via R12).

**R14. Mutualiser les worktrees.**
- Problème : 10 worktrees, dont 6 `node_modules` de 366 Mo, et aucune convention de nettoyage.
- Solution :
  - `.worktreeinclude` pour les fichiers ignorés utiles ;
  - script `wt new/rm` (crée depuis `origin/main`, `npm ci` avec cache, `core.hooksPath`, ports dédiés) ;
  - purge des worktrees mergés.
- Preuve : temps de création d'un worktree prêt à tester ; espace disque.

---

## 4. Ordre d'exécution proposé

1. Jour 1 (S) : R1, R3, R4, R5, puis R2. Faire une mesure avant pour chacune avec les commandes ci-dessus.
2. Semaine 1 (M) : R6 et R7 en parallèle, R8 dès la décision de Bibi, puis R9 et R10.
3. Mois 1 (L) : d'abord R12, pour mesurer les suivantes, puis R11, R13 et R14.

Décisions qui reviennent à Bibi : passage à une offre GitHub payante (R8), durcissement de sa config Codex globale (R5), installation des outils sur le Mac (R4), découpage des fichiers géants (R13, hors règle « ne pas refactorer ce qui n'est pas cassé »).
