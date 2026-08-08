# Boby Workspace

**Espace de travail privé où plusieurs IA collaborent sur les mêmes projets,
leurs fichiers, leur mémoire et leurs critères de validation.**

> Usage personnel. Le serveur écoute localement par défaut, les secrets ne sont
> jamais versionnés et aucun connecteur facturé à l’appel n’est chargé dans le
> conseil principal.

## Ce que Boby réunit

- **Travail multi-IA** — modes Direct, Discussion, Projet et Boby avec historique commun.
- **Projets réels** — dépôt Git, diff, propositions de patch, commandes
  autorisées, revue croisée et mémoire de projet.
- **Exécution contrôlée** — Claude Code, Codex ou l’exécutant configuré ne
  travaillent que dans les dossiers explicitement autorisés.
- **Context OS** — les messages bruts restent archivés, mais chaque appel reçoit
  une fenêtre récente bornée et l’objectif initial. La mémoire projet complète
  le contexte sans renvoyer toute la conversation à chaque tour.
- **Salle de classe et évaluations** — génération d’exercices, professeurs,
  juges, jeux de données et évaluations derrière des garde-fous explicites.
- **Vérification croisée** — un autre agent relit le résultat et rend un verdict
  PASS/FAIL sur les critères d’acceptation.

## IA disponibles

Le roster par défaut utilise exclusivement les authentifications des CLI
officielles déjà liées aux abonnements ou à OAuth.

| Agent | Connexion | Chargé par défaut |
|---|---|---:|
| **Claude** | `claude -p`, abonnement Claude | oui |
| **Codex** | `codex exec`, abonnement ChatGPT | oui |
| **Gemini** | `agy`, abonnement/OAuth Antigravity | oui |
| **Kimi** | `kimi --print`, OAuth Kimi Code | oui |
| **boby-local** | serveur vLLM privé | seulement si `BOBY_LOCAL_VLLM_URL` est défini |
| **Ollama** | daemon local | seulement si `BOBY_ENABLE_OLLAMA=1` |
| **Mock** | connecteur déterministe | tests uniquement, masqué de l’interface |

Les anciens adaptateurs HTTP/API peuvent rester dans l’historique du dépôt,
mais ils ne sont pas instanciés par `connectors/registry.ts`.

## Démarrage

```bash
cd ~/council-chat
npm install
npm run dev
```

Interface : `http://localhost:5173`  
Backend : `http://127.0.0.1:8787`

Avant le premier lancement, configure uniquement les CLI que tu utilises :
[`docs/INSTALL.md`](docs/INSTALL.md).

## Validation

```bash
npm run check      # TypeScript strict
npm test           # suites node:test isolées
npm run build      # build Vite
npm run smoke      # parcours backend minimal avec le mock
```

La CI exécute le typecheck, les tests et le build sur chaque branche et chaque
pull request.

## Sécurité et maîtrise des coûts

- `OPENAI_API_KEY` et `ANTHROPIC_API_KEY` ne sont jamais transmis aux CLI du
  conseil ; elles utilisent leur propre authentification d’abonnement.
- Aucun fallback silencieux vers OpenRouter ou une API payante n’est présent
  dans le roster principal.
- Le contexte conversationnel envoyé à chaque modèle est borné par défaut à
  48 000 caractères et 24 tours ; les originaux restent en base.
- Les écritures projet sont limitées par allowlist, sandbox, approbation humaine
  et journaux d’audit.
- Les modèles locaux sont opt-in : un service absent ne ralentit pas le
  démarrage ni les vérifications de santé.

## Documentation

| Fichier | Contenu |
|---|---|
| [`docs/INSTALL.md`](docs/INSTALL.md) | installation et authentification des CLI |
| [`docs/WORKSPACE_REFACTOR.md`](docs/WORKSPACE_REFACTOR.md) | périmètre, décisions et gates de la refonte |
| [`docs/USAGE.md`](docs/USAGE.md) | utilisation du workspace |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | architecture serveur et interface |
| [`docs/CONNECTORS.md`](docs/CONNECTORS.md) | connecteurs, limites et sécurité |
| [`docs/work_order.schema.json`](docs/work_order.schema.json) | contrat des ordres de travail |

## Stack

Node.js 22 · TypeScript strict · Fastify · WebSocket · React · Vite · SQLite ·
FTS5 · journaux JSONL.
