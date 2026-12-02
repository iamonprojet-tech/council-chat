# 06. Sécurité et budgets

## Accès

- Le serveur écoute sur `127.0.0.1` uniquement (port `COUNCIL_PORT`, 8787 par défaut).
- Connexion par **token d'accès** (trousseau, 30 jours de validité, `npm run rotate-token`),
  puis cookie de session HttpOnly de 12 h. 5 échecs de connexion en une minute bloquent
  l'adresse 5 minutes.
- Les requêtes venant d'une page web ne sont acceptées que depuis les origines connues
  (localhost au port `COUNCIL_PORT`, plus `BOBY_EXTRA_ORIGINS` ; le port 5173 de Vite
  seulement en développement, avec `BOBY_DEV=1`).
- Sessions et révocation : `GET /api/auth/sessions`, `POST /api/auth/sessions/revoke`
  (pas d'écran). Se déconnecter : Réglages → Session.

## Secrets

| Secret | Où il vit |
|---|---|
| Token d'accès, clés VAPID du push, clé Perplexity | Trousseau, service `council-chat` (macOS) ou `~/.config/council-chat/secrets.json` (Linux, 0600) |
| Clés API saisies dans Catalogue ou Connecteurs | Base SQLite, chiffrées en AES-256-GCM avec `BOBY_GATEWAY_KEY` |
| Clés des fournisseurs, token Telegram | Variables d'environnement (`.env` en local, Doppler en production) |

`BOBY_GATEWAY_KEY` (64 caractères hexadécimaux, `openssl rand -hex 32`) est **obligatoire en
production** : sans elle, le serveur refuse de démarrer. Hors production, une clé est générée
et stockée en base, avec un avertissement. Liste des secrets de production :
`docs/runbooks/secrets-setup.md`.

## Ce que les IA peuvent toucher

- **Dossiers autorisés** : l'exécutant ne travaille que dans les dossiers listés dans
  Réglages → Exécutant (refus de `/` et des liens vers `/`). En production, ils doivent en
  plus rester sous l'enveloppe `BOBY_ALLOWED_ROOTS_CONFINEMENT`, sans quoi le serveur ne
  démarre pas.
- **Cage d'exécution** : ordres de travail en conteneur Docker rootless sur worktree jetable.
- **Jobs** : vrai agent seulement avec `BOBY_ENABLE_SANDBOX=1` et Docker rootless.
- **Terminal intégré** : OFF, `BOBY_TERMINAL_ENABLED=1` pour l'activer (et
  `BOBY_TERMINAL_ALLOW_HOST_IN_PROD=1` en production). Les commandes destructrices restent
  bloquées.
- Les sorties d'outils sont filtrées contre l'injection de prompt avant de revenir au modèle.

## Garde-fou des runs (spec 007)

**Actif par défaut** (`guard.enabled` ON), sans écran : réglage par
`POST /api/settings/guard` (voir [08](08-reglages-et-gates.md)).

Il surveille les runs (boucle agentique, missions, jobs, routines) et monte d'un palier
par battement anormal : `healthy → steering → constrained → stopped`.

- **steering** : l'agent reçoit un message de recadrage ;
- **constrained** : les outils qui écrivent sont refusés ;
- **stopped** : le run s'arrête. Ce palier n'est atteint qu'avec `guard.hard_stop` (OFF).

Déclencheurs par défaut : 3 appels d'outil identiques, 4 erreurs de suite, 2 battements
sans progrès, 75 % du plafond du run, 80 % du budget du jour. Plafonds : 6 $ par mission
(la mission s'arrête à 100 %, même sans `hard_stop`), 0,50 $ par job.

## Hooks CLI (spec 008)

**Gates `cli_hooks.enabled` et `cli_hooks.enforce`, OFF**, sans écran :
`POST /api/cli-hooks/settings {"enabled": true}`.

Activé, chaque run du CLI `claude` lancé par boby rapporte ses événements au cockpit (outils
appelés, contexte, fin de run). Avec `enforce`, boby peut aussi refuser un outil : kill
switch d'autonomie posé, budget du jour atteint, outil d'écriture dans un run en lecture
seule, détection d'injection, boucle de plus de 8 appels identiques. Codex n'est pas
encore branché.

## Budgets

| Budget | Défaut | Réglage |
|---|---|---|
| Budget quotidien des agents | 5 $ | Réglages › Budget (prime) ; sinon `BOBY_DAILY_BUDGET_USD` (0 = sans plafond) |
| Par run agentique | 2 $ | `agentic.cost.max_usd_per_run` (base) |
| Par mission | 6 $ | `guard.engine.max_usd_per_mission` |
| Par job | 0,50 $ | `guard.job.max_usd` |
| Recherche `/search` | 1 $ par jour, 60 appels par heure | `CHAT_MCP_MAX_USD_PER_DAY`, `CHAT_MCP_MAX_CALLS_PER_HOUR` |
| Génération de médias (API) | 10 $ par jour, 200 $ par mois | `POST /api/media/budget` |

Les coûts sont des **estimations** forfaitaires par appel, pas des factures. Sur Telegram,
`/budget` donne le coût du jour face au plafond. Le graphique « Usage estimé 7j » de
l'interface trace le plafond réel du serveur (réglage de l'écran, sinon `BOBY_DAILY_BUDGET_USD`), sans ligne s'il est
à 0. Les barres montrent l'usage des conversations ; un jour passe en rouge quand la dépense
des agents (jobs, routines, boucle agentique), celle que borne ce plafond, l'atteint. La barre d'état affiche ce même plafond : « Modifier le budget quotidien » (Réglages › Budget)
l'enregistre sur le serveur, où il prime sur la variable d'environnement.

## Coupe-circuits

- **Par IA** : interrupteur dans Réglages → Council (kill switch).
- **Autonomie entière** : bouton d'arrêt d'urgence (octogone rouge) dans l'en-tête du
  cockpit, commande Telegram `/halt`, ou `POST /api/autonomy/halt {"halt": true}`. Arrête
  démon, boucle agentique, missions, workflows et routines, et tue les processus en cours.
  Le même bouton, `/resume` (sans argument) ou `{"halt": false}` lèvent l'arrêt ; le bouton
  demande toujours confirmation.

## Journal d'audit

Les actions sensibles (connexions, réglages, approbations, kill switch) sont inscrites dans
une chaîne SHA-256 en ajout seul (signée en HMAC une fois ce mode activé), avec masquage
des clés connues. Vérification : `node scripts/verify_audit_chain.ts`, qui contrôle les deux
segments ; le segment HMAC demande la clé `BOBY_GATEWAY_KEY`. Consultation par API seulement si
`BOBY_AUDIT_API_ENABLED=1` (`GET /api/audit`). L'ancrage externe sur R2 est OFF
(`WORM_R2_ENABLED`, voir `docs/RUNBOOK_WORM_R2.md`).
