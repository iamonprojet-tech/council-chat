# Roadmap features — octobre 2026

Issue de `docs/briefs/VEILLE-FEATURES-2026-10-13.md`. Objectif : porter dans boby
les patrons que tous les leaders 2026 partagent et que boby n'a pas encore, sans
rien casser de l'existant (0 régression, tout gated OFF par défaut quand il y a un
effet de bord).

Principes de découpage :

1. **Une spec par feature** (`docs/spec/NNN`), une branche datée, une PR, revue
   croisée Codex et Bibi merge. Aucune PR ne dépend d'une autre.
2. **Pas de nouvelle dépendance npm** pour la vague 1 (cron parsé en interne,
   dictée via l'API Web Speech du navigateur, push via `web-push` déjà présent).
3. **Chaque feature livre une preuve** : tests unitaires sur ≥ 80 % des lignes du
   diff, `npm run check`, build Vite, smoke si la DB bouge.
4. **Zéro code tiers copié** : on reprend les mécanismes documentés dans la veille.

## Vague 1 — ce qui manque à tous les étages et tient en une PR chacune

**Statut (13 octobre 2026)** : livrée. PR #187 routines, #188 push métier, #189 dictée, #190 fork (mergées le 13 oct. ~00:30, déployées avec #192) ; #195 questions à l'humain (spec 006, variante brouillon + réglage `ask_human.auto_resume`, mergée le 13 oct. 06:40). Gates `routines.enabled` et `ask_human.enabled` OFF par défaut.

| Ordre | Feature | Spec | Branche | Effort | Ce que ça change pour Bibi |
|---|---|---|---|---|---|
| 1 | **Routines** : exécutions planifiées (cron 5 champs, fuseau Europe/Paris), action `council_prompt` (question posée au council comme depuis Telegram) ou `notify` (texte sans LLM), livraison Telegram et push, historique des runs, `run-now`, gate `routines.enabled` OFF | 002 | `feat/routines-20261013` | M | « Chaque matin 8 h, boby me fait le point sur X » sans Mac allumé ni cron shell |
| 2 | **Notifications push métier** : la stack Web Push existante est câblée sur trois déclencheurs (approbation créée, run terminé ou en erreur, question posée à l'humain), un réglage pour couper, déduplication par événement | 003 | `feat/push-triggers-20261013` | S | Le téléphone vibre quand boby attend Bibi, pas seulement sur `/api/push/test` |
| 3 | **Dictée dans le composer** : bouton micro, reconnaissance via l'API Web Speech du navigateur (iOS Safari et Chrome, sur l'appareil), transcript **ajouté au brouillon, jamais envoyé seul**, masqué si l'API est absente | 004 | `feat/composer-dictation-20261013` | S | Parler à boby depuis le téléphone sans taper |
| 4 | **Fork de conversation** : « Repartir d'ici » sur n'importe quel message, copie des messages jusqu'à la cible dans une nouvelle conversation du même projet, lien vers l'origine | 005 | `feat/conversation-fork-20261013` | S | Explorer une variante sans polluer le fil principal |
| 5 | **Questions à l'humain** : type d'approbation `question` avec texte libre et options, posée par les workflows et le moteur, réponse par Telegram ou UI, run `blocked` puis reprise | 006 | `feat/ask-human-20261013` | M | Les agents arrêtent de deviner : ils demandent, et attendent |

## Vague 2 — gouvernance de l'autonomie (lève des P1 de l'audit NO-GO)

**Statut (13 octobre 2026)** : les trois premières lignes sont livrées — #197 garde-fou gradué (spec 007), #196 hooks CLI → cockpit (spec 008), #198 skills (spec 009), chacune revue par Codex avant fusion ; gates `guard.enabled` (ON plafonné à `constrained`, `guard.hard_stop` OFF), `cli_hooks.enabled` / `cli_hooks.enforce` OFF, `skills.agent_write.enabled` OFF. Spill et compression de contexte : non commencés.

| Feature | Mécanisme (source) | Effort |
|---|---|---|
| **Garde-fou gradué des runs** : paliers `healthy → steering → constrained → stopped`, un cran par battement, déclencheurs : appels d'outil identiques répétés, erreurs API consécutives, vélocité tokens, cap $ global, « no-progress » | breaker Munder Difflin ; guardrails Hermes | M |
| **Hooks CLI → cockpit** : lancer `claude` avec un `--settings` par run déclarant `Stop`, `Notification`, `PreToolUse`, `statusLine` vers un endpoint loopback boby ; jauge de contexte exacte, refus d'outil, `session_id` pour `--resume` | Munder Difflin ; Cursor `hookExecutor` | M/L |
| **Skills `SKILL.md`** : dossier de procédures partagé, `alwaysApply`, cycle de vie `active → stale → archived` sans suppression, commande `$` dans le composer | Hermes Curator ; LibreChat ; Devin Knowledge→Skills | M |
| **Spill des gros résultats d'outils** : aperçu borné + fichier sur disque | Hermes `tool_result_storage` | S |
| **Compression de contexte structurée** : résumé « reference only », section tâche active, outils élagués avant résumé | Hermes `context_compressor` | M |

## Vague 3 — confort et profondeur

| Feature | Source | Effort |
|---|---|---|
| Bibliothèque de prompts + commandes `/` `@` `$` avec variables | LibreChat | S/M |
| Jauge de contexte + coût par tour en temps réel | LibreChat `on_context_usage`, Munder roster | S/M |
| Reprise de génération (job persistant + rejeu) | LibreChat generation jobs | M |
| Review bot local avec autofix filtré par sévérité | Cursor Bugbot, Devin Review | M |
| Approbation d'outils par agent (5 modes, grants invalidés au changement de schéma) | LibreChat | M |
| Artifacts (html, svg, mermaid en iframe `static`) | LibreChat | M |
| Trace viewer + OTel | LibreChat, Munder | L |
| Messagerie inter-agents durable (FIPA-lite) | Munder Difflin | L |
| Secret broker loopback à capacités | Munder Difflin | L |
| Wiki de dépôt auto-généré | Devin DeepWiki | L |

## Ce qu'on ne fait pas

- Pas de `bypassPermissions` généralisé (Munder) : les approbations restent.
- Pas de Mongo, Meilisearch, pgvector ni Redis (LibreChat) : SQLite reste la base.
- Pas de télémétrie tierce (PostHog, Langfuse cloud).
- Pas de voix cloud payante par défaut : dictée sur l'appareil d'abord.
- Pas de modification de `src/server/safety/` (verrouillé ASI01).
