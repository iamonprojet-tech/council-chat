# Boby Workspace

**Espace de travail privé où plusieurs IA collaborent sur les mêmes projets,
leurs fichiers, leur mémoire, leur salle de classe et leurs critères de validation.**

> Usage personnel. Le serveur écoute localement par défaut, les secrets ne sont
> jamais versionnés et aucun fournisseur facturé à l’appel n’est chargé dans le
> conseil principal.

## Ce que Boby réunit

- **Travail multi-IA** — Direct, Équipe et Revue avec historique commun.
- **Projets réels** — dépôt Git, diff, propositions de patch, commandes
  autorisées, revue croisée et mémoire de projet.
- **Exécution contrôlée** — Claude Code, Codex ou l’exécutant configuré ne
  travaillent que dans les dossiers explicitement autorisés.
- **Context OS** — les messages bruts restent archivés, mais chaque appel reçoit
  une fenêtre récente bornée et l’objectif initial. La mémoire projet complète
  le contexte sans renvoyer toute la conversation à chaque tour.
- **Salle de classe** — les CLI d’abonnement servent de professeurs et de juges,
  avec plafond d’appels, anonymisation des réponses et jeux SFT/préférence
  produits seulement après validation par plusieurs juges indépendants.
- **Vérification croisée** — un agent différent relit le résultat et rend un
  verdict PASS/FAIL sur les critères d’acceptation.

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
| **Ollama** | daemon local | seulement si `BOBY_ENABLE_OLLAMA=1` ou `OLLAMA_MODEL` est défini |
| **Mock** | connecteur déterministe | tests uniquement, masqué de l’interface |

Les anciens adaptateurs HTTP/API peuvent rester dans l’historique du dépôt,
mais ils ne sont pas instanciés par le roster du workspace. Les outils cloud
historiques sont eux aussi désactivés par défaut et exigent
`BOBY_ENABLE_CLOUD_TOOLS=1`.

## Salle de classe sans API

Une session exploitable nécessite au minimum :

- **un professeur** ;
- **deux juges indépendants** ;
- aucun connecteur utilisé simultanément comme professeur et juge ;
- un plafond `maxCalls` couvrant le cursus demandé, sans dépassement automatique.

Le mode canari utilise trois problèmes au maximum et ne lance ni entraînement
GPU ni évaluation lourde. Il sert à valider les connexions, le classement JSON,
les garde-fous et les datasets avant toute dépense de calcul.

Les anciens scripts OpenRouter et leur configuration en dollars ont été retirés.
L’extraction des exercices reste locale ; les professeurs et juges passent par
les mêmes connecteurs CLI bornés que le conseil.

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

La CI exécute le typecheck, les tests, le build et les contrôles de sécurité sur
chaque branche et chaque pull request.

## Sécurité et maîtrise des coûts

- `OPENAI_API_KEY` et `ANTHROPIC_API_KEY` ne sont jamais transmis aux CLI du
  conseil ; elles utilisent leur propre authentification d’abonnement.
- Aucun fallback silencieux vers OpenRouter ou une API payante n’est présent
  dans le roster principal ou la salle de classe.
- E2B a été retiré du runtime ; les anciens outils cloud sont opt-in.
- Le contexte conversationnel envoyé à chaque modèle est borné par défaut à
  48 000 caractères et 24 tours ; les originaux restent en base.
- Les écritures projet sont limitées par allowlist, sandbox, approbation humaine
  et journaux d’audit.
- Les modèles locaux sont opt-in : un service absent ne ralentit pas le
  démarrage ni les vérifications de santé.
- Aucun B200 n’est nécessaire pour développer, tester et valider ce workspace.

## Documentation

| Fichier | Contenu |
|---|---|
| [`docs/INSTALL.md`](docs/INSTALL.md) | installation et authentification des CLI |
| [`docs/USAGE.md`](docs/USAGE.md) | utilisation du workspace |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | architecture serveur et interface |
| [`docs/CONNECTORS.md`](docs/CONNECTORS.md) | connecteurs, limites et sécurité |
| [`docs/WORKSPACE_REFACTOR.md`](docs/WORKSPACE_REFACTOR.md) | décisions, gates et canaris de la refonte |
| [`docs/work_order.schema.json`](docs/work_order.schema.json) | contrat des ordres de travail |

## Stack

Node.js 22 · TypeScript strict · Fastify · WebSocket · React · Vite · SQLite ·
FTS5 · journaux JSONL.
