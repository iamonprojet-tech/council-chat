# Boby Workspace

**Espace de travail privé où plusieurs IA collaborent sur les mêmes projets,
leurs fichiers, leur mémoire et leurs critères de validation.**

> Usage personnel. Le serveur écoute localement par défaut, aucun secret n'est
> versionné et aucun connecteur facturé à l'appel n'est chargé dans le conseil
> principal.

## Parcours principal

- **Travail** — échange direct, équipe multi-IA, revue contradictoire ou routage
  automatique par Boby ;
- **Projet** — dépôt Git réel, diff, propositions de changement, commandes
  autorisées, mémoire et revue croisée ;
- **Missions** — planification, exécution, tests, vérification et livraison ;
- **Code** — éditeur et terminal reliés au workspace autorisé ;
- **Classe** — exercices, professeurs, juges, datasets et évaluations ;
- **Mémoire** — sources persistantes et récupération ciblée ;
- **Réglages** — santé des IA, allowlist d'exécution et préférences.

Les écrans historiques ou expérimentaux restent disponibles dans le code pour
compatibilité, mais ne polluent plus la navigation quotidienne.

## IA chargées par défaut

| Agent | Authentification | Usage |
|---|---|---|
| **Claude** | `claude -p`, abonnement Claude | raisonnement, critique, revue |
| **Codex** | `codex exec`, abonnement ChatGPT | code, tests, revue |
| **Gemini** | `agy`, OAuth Antigravity | recherche et contradiction |
| **Kimi** | `kimi --print`, OAuth Kimi Code | code et analyse longue |

Modèles facultatifs :

- `boby-local` si `BOBY_LOCAL_VLLM_URL` est défini ;
- Ollama si `BOBY_ENABLE_OLLAMA=1` ou `OLLAMA_MODEL` est défini ;
- Mock uniquement pour les tests, masqué de l'interface.

Les adaptateurs API historiques restent dans le dépôt, mais ne sont pas
instanciés par `src/server/connectors/registry.ts`.

## Context OS

Les conversations brutes restent archivées dans SQLite. Avant chaque appel,
Boby fabrique une fenêtre bornée :

- 48 000 caractères maximum par défaut ;
- 24 tours maximum ;
- priorité aux échanges récents ;
- conservation d'une ancre de l'objectif initial ;
- mémoire projet injectée séparément par récupération ciblée.

Cela réduit la consommation des abonnements et évite que les longues
conversations écrasent la mission actuelle.

## Démarrage

```bash
cd ~/council-chat
npm install
npm run dev
```

- interface : `http://localhost:5173` ;
- backend : `http://127.0.0.1:8787`.

Configuration détaillée : [`docs/INSTALL.md`](docs/INSTALL.md).

## Validation

```bash
npm run check
npm test
npm run build
npm run smoke
```

## Principes de sécurité et de coût

- les clés API connues sont retirées de l'environnement des CLI ;
- aucun fallback silencieux vers OpenRouter ou une API payante ;
- les modèles locaux sont strictement opt-in ;
- les écritures projet sont limitées par allowlist, sandbox, approbation et
  journaux d'audit ;
- un agent ne valide pas seul le changement qu'il vient d'écrire ;
- l'historique complet n'est jamais renvoyé à chaque tour.

## Documentation

| Fichier | Contenu |
|---|---|
| [`docs/INSTALL.md`](docs/INSTALL.md) | installation et authentification |
| [`docs/USAGE.md`](docs/USAGE.md) | utilisation quotidienne |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | serveur, interface et flux |
| [`docs/CONNECTORS.md`](docs/CONNECTORS.md) | connecteurs et limites |
| [`docs/work_order.schema.json`](docs/work_order.schema.json) | contrat des ordres de travail |

## Stack

Node.js 22 · TypeScript strict · Fastify · WebSocket · React · Vite · SQLite ·
FTS5 · journaux JSONL.
