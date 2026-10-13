# 08. Réglages et gates

Une **gate** est un interrupteur qui coupe une fonction tant qu'on ne l'a pas activée. Il en
existe de quatre sortes, selon l'endroit où on la change.

## Quatre façons de changer un réglage

**1. Dans l'interface.** Réglages (dont la section Fonctions), page Mémoire ou onglet
Routines (colonne « Où » du tableau).

**2. Par l'API.** Se connecter une fois, puis appeler la route :

```bash
JAR=$(mktemp)
security find-generic-password -a auth-token -s council-chat -w \
  | awk '{printf "{\"token\":\"%s\"}", $0}' \
  | curl -s -c "$JAR" -H 'Content-Type: application/json' -d @- \
    http://127.0.0.1:8787/api/auth/login
curl -s -b "$JAR" -H 'Content-Type: application/json' \
  -d '{"enabled": true}' http://127.0.0.1:8787/api/cli-hooks/settings
rm -f "$JAR"
```

Le token ne passe jamais en argument de commande. Sur Linux, remplacer la commande
`security` par la lecture de la clé `council-chat:auth-token` de `~/.config/council-chat/secrets.json`.
Les changements par API sont inscrits au
journal d'audit.

**3. En base.** Les gates sans route s'écrivent dans la table `settings` de
`data/council.sqlite` (ou `BOBY_DB_PATH`) :

```bash
sqlite3 data/council.sqlite \
  "INSERT INTO settings(key, value) VALUES ('engine.enabled', 'true')
   ON CONFLICT(key) DO UPDATE SET value = excluded.value;"
```

Utiliser `'true'` ou `'false'` (exception : `oauth.allow_localhost` attend `'1'`). La valeur
est relue à chaque usage, sans redémarrage, sauf
`autonomy.daemon.enabled` (lu au démarrage). Une écriture directe **n'est pas auditée**. Ne
jamais toucher aux clés `audit.chain.*`.

**4. Par variable d'environnement.** Dans `.env` (local) ou Doppler (production), puis
redémarrer le serveur.

## Gates coupées par défaut

| Gate | Fonction | Où |
|---|---|---|
| `routines.enabled` | Routines planifiées | Onglet Routines, ou `POST /api/routines/enabled` |
| `ask_human.enabled` | Les IA peuvent poser une question | Réglages, ou `POST /api/questions/settings` |
| `ask_human.auto_resume` | La réponse relance le tour | idem |
| `skills.enabled` | Injection des skills dans les prompts | Page Mémoire, ou `POST /api/skills/settings` |
| `skills.agent_write.enabled` | Les IA peuvent écrire des skills | idem |
| `skills.auto_archive.enabled` | Archivage automatique des skills | idem |
| `cli_hooks.enabled` | Événements du CLI Claude vers le cockpit | Réglages → Fonctions, ou `POST /api/cli-hooks/settings` |
| `cli_hooks.enforce` | Refus d'outils par les hooks | idem |
| `guard.hard_stop` | Le garde-fou peut arrêter un run | Réglages → Fonctions, ou `POST /api/settings/guard {"hard_stop": true}` |
| `cyber_mode.enabled` | Contexte cybersécurité dans le prompt | Réglages → Fonctions, ou `POST /api/settings/cyber-mode` |
| `engine.enabled` | Mode Projet, missions | Réglages → Fonctions |
| `engine.plan_approval.enabled` | Pause après le plan d'une mission | Réglages → Fonctions |
| `engine.telegram.enabled` | Les tâches Telegram partent au moteur | Réglages → Fonctions |
| `agentic.loop.enabled` | Mode Agentique, runs agentiques | Réglages → Fonctions |
| `autonomy.daemon.enabled` | Démon d'autonomie (redémarrage) | Réglages → Fonctions |
| `council.fast_pool.enabled` | Council réduit à un sous-groupe rapide | Réglages → Fonctions |
| `workorder.policy.enabled` | « Avis de la politique de sécurité » : à l'approbation d'un ordre de travail, l'avis du Policy Engine est écrit dans le journal d'audit (ne bloque rien) | Réglages → Fonctions |
| `council.chatham_house.enabled` | Débat anonymisé | Réglages → Fonctions |
| `brain.router.enabled` | Routage par IA en mode boby | Réglages → Fonctions |
| `answer.search_grounding.enabled` | Recherche web avant le council | Réglages → Fonctions |
| `oauth.allow_localhost` | OAuth sans URL publique (débogage) | Base |
| `TELEGRAM_BOT_TOKEN` + `TELEGRAM_ALLOWED_CHAT_IDS` | Bot Telegram | Environnement |
| `BOBY_TERMINAL_ENABLED=1` | Terminal intégré | Environnement |
| `BOBY_CLASSROOM_ENABLED=1` | Onglet Atelier (Classroom) | Environnement |
| `BOBY_ENABLE_SANDBOX=1` | Cage Docker des jobs | Environnement |
| `BOBY_GATEWAY_AUTO_INSTALL_ENABLED=1` | Installation réelle d'outils découverts | Environnement |
| `BOBY_AUDIT_API_ENABLED=1` | Lecture du journal d'audit par API | Environnement |
| `WORM_R2_ENABLED=true` | Ancrage externe du journal d'audit | Environnement |

## Actives par défaut

| Réglage | Fonction | Comment couper |
|---|---|---|
| `guard.enabled` | Garde-fou des runs | `POST /api/settings/guard {"enabled": false}` |
| `auto_verify` | Vérification croisée après exécution | Réglages, `/verify` |
| `push.triggers.enabled` | Push sur approbations et fins de run | Réglages → Notifications mobile |
| `boby.memory.v2.enabled` | Mémoire v2 | Page Mémoire, ou `BOBY_MEMORY_V2_ENABLED=0` |
| `boby_context.enabled` | Injection de `BOBY_AGENT_CONTEXT.md` | `POST /api/settings/boby-context` |
| `skills.bundled.enabled` | Copie de la bibliothèque de skills fournie au démarrage (en `draft`) | Base, ou `BOBY_SKILLS_BUNDLED=0` (lu au démarrage) |
| `council.consensus.enabled` | Consensus en débat | Base |
| `council.consensus_gate.enabled` | Scrutin de fin de discussion | Base |
| `engine.review.enabled`, `engine.verify.enabled` | Revue et vérification des missions | Base |
| `perf_mode.enabled` | Options de débit des appels OpenRouter | `POST /api/settings/perf-mode` |
| `health_monitor.enabled` | Sonde des connecteurs toutes les 60 s | Base |
| `mcp.external.routes.enabled` | Serveurs MCP externes | Base |
| `mcp.marketplace.enabled` | Catalogue MCP (API) | Base |
| `BOBY_COUNCIL_ENABLED` | Revue Claude + Codex des jobs | `BOBY_COUNCIL_ENABLED=0` |

## Ce que montre l'écran Réglages

Fonctions (les 14 interrupteurs marqués « Réglages → Fonctions » ci-dessus, en deux groupes :
Essentiel, et Avancé qui demande confirmation), Mes IA (connexion Codex), Council (membres,
tests, kill switch), Serveurs MCP, Questions à l'humain, Exécutant (dossiers autorisés),
Session, Vérification croisée, Affichage des pensées, Notifications mobile.
