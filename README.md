# Council Chat

**Cockpit personnel local : un chat de groupe où plusieurs IA débattent, concluent,
et l'on délègue la conclusion à Claude Code ou Codex sur un vrai projet local.**

> Outil **strictement personnel et non commercial**. Tourne en local sur macOS,
> écoute uniquement sur `127.0.0.1`. Aucun secret n'est versionné.

---

## Ce que ça fait

- **Un fil unique** où plusieurs IA participent comme les membres d'un groupe.
- **3 modes de conversation + 1 mode exécution** :
  - **Direct** — tu écris, tu choisis `@une`, `@plusieurs` ou `@Tous` ; les réponses arrivent dans le fil.
  - **Groupe** — chaque IA répond en voyant les réponses précédentes du tour.
  - **Débat** — round 1 (réponses indépendantes) → round 2 (critiques croisées) → round 3 (synthèse d'un juge).
  - **Work order** (panneau dédié) — le conseil produit un ordre de travail JSON structuré.
- **Exécution réelle** — un work order validé à la main est délégué à `claude` ou `codex`
  sur un dossier projet local ; les logs reviennent dans l'interface.
- **Vérification croisée** — après exécution, l'agent opposé (Codex ↔ Claude Code) relit
  les fichiers réels et rend un verdict PASS/FAIL par critère, directement dans le fil.

## Le conseil — connecteurs

Council Chat n'utilise **que des CLI officiels et des modèles locaux**. Pas de
scraping web, pas de contournement de détection, pas de risque de bannissement.

| Connecteur | Voie | Statut |
|---|---|---|
| **Claude** | CLI officiel `claude` (mode `-p`) | stable |
| **Codex** | CLI officiel `codex` (mode `exec`, sandbox read-only en chat) | stable |
| **Gemini** | CLI officiel `gemini` (`@google/gemini-cli`) | stable |
| **Kimi** | CLI officiel `kimi` (Moonshot, mode `--print`) | stable |
| **Ollama** | modèles locaux (Llama, Qwen, Mistral…) via `localhost:11434` | stable, local |
| **DeepSeek** | modèle `deepseek-r1` servi en local par Ollama | stable, local |
| **Mock** | connecteur factice déterministe | dev / tests |

> Le choix « tout en CLI officiel » a remplacé une première piste de connecteurs
> web automatisés. Le détail honnête de cette décision est dans
> [`docs/CONNECTORS.md`](docs/CONNECTORS.md).

## Démarrage rapide

```bash
cd ~/council-chat
npm install
npm run dev          # backend + UI ; ouvre http://localhost:5173
```

Pré-requis et configuration des CLI : [`docs/INSTALL.md`](docs/INSTALL.md).
Mode d'emploi complet (avec un exemple débat → exécution) : [`docs/USAGE.md`](docs/USAGE.md).

## Sécurité

- Le serveur n'écoute que sur `127.0.0.1`.
- Les secrets éventuels passent par le **Keychain macOS** ; jamais de fichier en clair, jamais dans le repo.
- L'**executor** ne travaille que dans les dossiers d'une **allowlist** explicite,
  lance `claude` en `--permission-mode acceptEdits` et `codex` en sandbox
  `workspace-write` — **jamais** de contournement des permissions.
- Aucun work order n'est exécuté sans **validation humaine**.

## Documentation

| Fichier | Contenu |
|---|---|
| [`docs/INSTALL.md`](docs/INSTALL.md) | Installation et configuration des CLI |
| [`docs/USAGE.md`](docs/USAGE.md) | Mode d'emploi + exemple débat → exécution |
| [`docs/MOBILE.md`](docs/MOBILE.md) | Accès depuis téléphone via Wi-Fi / Tailscale |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Couches, schéma, carte des fichiers |
| [`docs/CONNECTORS.md`](docs/CONNECTORS.md) | Connecteurs, limites, décisions honnêtes |
| [`docs/work_order.schema.json`](docs/work_order.schema.json) | Schéma JSON du work order |
| [`docs/CODEX_AUDIT_REQUEST.md`](docs/CODEX_AUDIT_REQUEST.md) | Demande d'audit croisé pour Codex |

## Statut

MVP fonctionnel — version `0.1.0`. Stack : Node.js / TypeScript, Fastify + WebSocket,
React + Vite, SQLite (`node:sqlite`), logs JSONL.
