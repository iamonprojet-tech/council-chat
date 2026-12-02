# boby (council-chat)

**Un cockpit d'IA : plusieurs IA répondent, débattent et travaillent ensemble sur vos
projets, et un humain valide tout ce qui écrit ou dépense.**

> Outil pensé pour un **usage personnel, auto-hébergé**. Le serveur écoute uniquement sur
> `127.0.0.1`. Aucun secret n'est versionné.
>
> Licence : [MIT](LICENSE).

---

## Ce que fait boby

- **Un fil, plusieurs IA.** Claude, Codex, Gemini, Kimi, Grok (par leur CLI officiel) et
  DeepSeek, GLM (par API) répondent dans la même conversation.
- **Des modes de travail.** Direct (réponses en parallèle), Débat (critiques croisées et
  synthèse d'un juge), Discussion (les IA se passent la parole puis votent), boby (routage
  automatique), plus Agentique et Projet derrière une gate.
- **De l'exécution contrôlée.** Un ordre de travail validé à la main est confié à Claude
  Code ou Codex dans une cage Docker rootless ; le diff attend votre accord ; l'IA opposée
  vérifie le résultat critère par critère.
- **Du travail en votre absence.** Routines planifiées, missions du moteur, jobs lancés
  depuis Telegram, propositions du démon d'autonomie : chacun derrière sa gate et ses
  validations.
- **Des garde-fous.** Dossiers autorisés, garde-fou gradué des runs, budgets, coupe-circuits
  par IA et global, journal d'audit chaîné.
- **Partout.** Bot Telegram, notifications push sur le téléphone (PWA), dictée vocale dans
  le composer.

## Démarrage rapide

Prérequis : Node.js 22.18 ou plus, au moins un CLI d'IA installé et connecté.

```bash
git clone https://github.com/iamonprojet-tech/council-chat.git council-chat
cd council-chat
npm ci
npm run dev          # interface sur http://localhost:5173, serveur sur 127.0.0.1:8787
```

Le token de connexion est créé au premier démarrage, dans le trousseau :

```bash
security find-generic-password -a auth-token -s council-chat -w    # macOS
```

Détails, mode service unique et production : [docs/guide/01-prise-en-main.md](docs/guide/01-prise-en-main.md).

La construction du paquet macOS depuis les sources et la vérification de son contenu sont décrites dans le [guide de l’application Mac](desktop/README.md#construire-le-dmg).

## Fonctions disponibles

| Fonction | État par défaut | Pour l'activer |
|---|---|---|
| Chat multi-IA : Direct, Débat, Discussion, boby | actif | |
| Santé des IA, disjoncteur, kill switch par IA | actif | |
| Ordres de travail, exécution en cage, vérification croisée | actif | dossier à autoriser dans Réglages ; Docker rootless |
| Fork « Repartir d'ici », résumer et repartir, archivage | actif | |
| Dictée vocale (navigateur) | actif | navigateur compatible |
| Recherche `/search` (Perplexity) | actif | clé Perplexity |
| Mémoire v2, mémoire projet | actif | |
| Notifications push | actif | abonner l'appareil dans Réglages |
| Garde-fou des runs | actif (arrêt dur `guard.hard_stop` OFF) | |
| Budget quotidien des agents (5 $) | actif | `BOBY_DAILY_BUDGET_USD` |
| Passerelle MCP, serveurs MCP externes, catalogue | actif | outils à ouvrir par conversation ; clés des services |
| Routines planifiées | **OFF** | onglet Routines |
| Questions à l'humain | **OFF** | Réglages |
| Skills (injection, écriture par les IA) | **OFF** | page Mémoire |
| Hooks CLI Claude vers le cockpit | **OFF** | `POST /api/cli-hooks/settings` |
| Mode Projet, missions du moteur | **OFF** | réglage `engine.enabled` |
| Mode Agentique | **OFF** | réglage `agentic.loop.enabled` |
| Démon d'autonomie | **OFF** | réglage `autonomy.daemon.enabled` |
| Bot Telegram, jobs | **OFF** | `TELEGRAM_BOT_TOKEN` et `TELEGRAM_ALLOWED_CHAT_IDS` |
| Terminal intégré | **OFF** | `BOBY_TERMINAL_ENABLED=1` |
| Atelier (Classroom) | **OFF** | `BOBY_CLASSROOM_ENABLED=1` |

Liste complète des gates et façon de les changer :
[docs/guide/08-reglages-et-gates.md](docs/guide/08-reglages-et-gates.md).

Les packs métier sont disponibles dans Bibliothèque → Packs. Un pack peut y être installé puis désinstallé.

**Prévu, pas disponible** : ajout d'une IA sans code (spec 010), jauge et bascule des
abonnements (spec 017), métriques (spec 018), spec 020, et la
vague 3 de [docs/ROADMAP_FEATURES_2026-10.md](docs/ROADMAP_FEATURES_2026-10.md).

## Documentation

| Document | Contenu |
|---|---|
| [docs/guide/](docs/guide/README.md) | Guide utilisateur (9 pages courtes) |
| [docs/RUNBOOK_DEPLOIEMENT_VPS.md](docs/RUNBOOK_DEPLOIEMENT_VPS.md) | Déployer `main` sur le VPS |
| [docs/OPS.md](docs/OPS.md) | Sauvegarde, restauration |
| [docs/runbooks/](docs/runbooks/) | Secrets, connexion des CLI |
| [docs/spec/](docs/spec/README.md) | Spécifications des fonctions |
| [docs/work_order.schema.json](docs/work_order.schema.json) | Schéma de l'ordre de travail |

## Technique

Node.js et TypeScript exécuté directement, Fastify et WebSocket, React et Vite, SQLite
(`node:sqlite`, base `data/council.sqlite`), journaux JSONL. Scripts : `npm run dev`,
`npm start`, `npm run check`, `npm test`, `npm run smoke`, `npm run rotate-token`.
