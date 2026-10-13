# Architecture

> **Document historique.** Il décrit une version antérieure de boby et ne fait plus foi pour l'usage. Version actuelle : [guide utilisateur](guide/README.md).

Council Chat est une application **locale** en deux processus de dev (backend
Node + frontend Vite), réunis en un seul service en production.

## Schéma des couches

```
┌──────────────────────────────────────────────────────────────┐
│  FRONTEND  (React + Vite, src/web)                             │
│  ChatThread · Composer · SettingsPanel · WorkOrderPanel        │
│        │  REST /api/*            │  WebSocket /ws (streaming)   │
└────────┼─────────────────────────┼─────────────────────────────┘
         ▼                         ▼
┌──────────────────────────────────────────────────────────────┐
│  SERVEUR  (Fastify, src/server/index.ts)                       │
│  ┌──────────────┐  ┌──────────────┐  ┌─────────────────────┐  │
│  │ Orchestrateur│  │ Work order   │  │ Executor            │  │
│  │ direct/group/│→ │ generator +  │→ │ claude/codex/gemini │  │
│  │ debate + juge│  │ validation   │  │ (allowlist, gate)   │  │
│  └──────┬───────┘  └──────────────┘  └─────────────────────┘  │
│         ▼                                                      │
│  ┌────────────────────────────────────────────────────────┐  │
│  │ Registre de connecteurs (kill switch, santé)            │  │
│  │  Connector : sendMessage · fetchReply · healthCheck ·   │  │
│  │  requiresManualLogin · supportsGroupDebate · streaming  │  │
│  └───┬────────┬────────┬────────┬────────┬────────┬────────┘  │
│      ▼        ▼        ▼        ▼        ▼        ▼            │
│   claude    codex    gemini    kimi   ollama    mock           │
│   (CLI)     (CLI)    (CLI)    (CLI)   (HTTP)   (Tier 0)        │
│                                                                │
│  Persistance : SQLite (node:sqlite)  ·  Logs : JSONL           │
└──────────────────────────────────────────────────────────────┘
```

## Les 10 couches du MVP

1. **Chat UI** — `src/web/` : fil unique, bulles, modes, panneaux.
2. **Orchestration** — `src/server/orchestrator.ts` : modes direct / groupe / débat.
3. **Participants IA** — registre `src/server/connectors/registry.ts`.
4. **Connecteurs / adaptateurs** — `src/server/connectors/*` : un adaptateur par fournisseur.
5. **Mode débat** — rounds 1/2/3 dans l'orchestrateur.
6. **Juge / synthèse** — `src/server/judge.ts`.
7. **Work order generator** — `src/server/workorder.ts` + schéma JSON.
8. **Executor** — `src/server/executor.ts` : délégation à `claude` / `codex` / `gemini`.
9. **Journalisation / statuts** — `src/server/logger.ts` (JSONL) + statuts en DB.
10. **Écran paramètres / fournisseurs** — `src/web/components/SettingsPanel.tsx`.

## Carte des fichiers

```
src/server/
  index.ts          API REST + WebSocket, écoute 127.0.0.1
  db.ts             schéma SQLite + accès (conversations, messages, work_orders, runs)
  logger.ts         journalisation JSONL (un fichier par jour)
  keychain.ts       accès secrets via Keychain macOS
  orchestrator.ts   moteur direct / groupe / débat
  judge.ts          consignes de rounds + synthèse
  workorder.ts      génération + validation (Ajv) du work order
  executor.ts       spawn claude/codex/gemini, allowlist realpath, timeout, kill-tree,
                    streaming des logs, vérification croisée post-exécution
  protocol.ts       types des événements temps réel
  smoke.ts          test end-to-end (mock)
  connectors/
    types.ts        interface Connector commune
    registry.ts     instanciation, kill switch, santé
    process.ts      helper de lancement de CLI
    prompt.ts       aplatissement AskRequest → prompt / messages
    mock.ts         Tier 0
    claude-cli.ts codex-cli.ts gemini-cli.ts kimi-cli.ts   Tier 1 (CLI)
    ollama.ts       Tier 1 (HTTP local, instanciable par modèle)
src/web/
  App.tsx           état global, WebSocket, mise en page
  components/       ChatThread, Composer, SettingsPanel, WorkOrderPanel
  lib/              types, client REST, client WebSocket
```

## Flux d'un tour de conversation

1. Le frontend envoie une commande `send` sur la WebSocket.
2. `orchestrator.runTurn` persiste le message utilisateur, puis selon le mode
   appelle les connecteurs (en parallèle en direct/round 1, en séquentiel en groupe).
3. Chaque connecteur : `sendMessage()` → `fetchReply()` (itérable de chunks).
4. Les chunks sont diffusés en temps réel à tous les clients WebSocket.
5. Tout est persisté en SQLite et journalisé en JSONL.

## Choix techniques

- **Node natif** : exécution directe du TypeScript (strip-only) et `node:sqlite` —
  zéro étape de build côté serveur, zéro dépendance native à compiler.
- **WebSocket** pour le streaming des réponses et des logs d'exécution.
- **Adaptateurs** : ajouter un fournisseur = un fichier implémentant `Connector`
  + une ligne dans le registre.
