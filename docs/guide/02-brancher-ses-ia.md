# 02. Brancher ses IA

## Les membres du council

Le council compte sept IA (`src/server/connectors/registry.ts`). boby n'embarque aucun
abonnement : chaque IA passe par **son CLI officiel** connecté à votre compte, ou par une
**clé API**.

| IA | Voie | Binaire ou clé | Modèle par défaut (variable pour changer) |
|---|---|---|---|
| Claude | CLI officiel | `claude` (`CLAUDE_CLI`) | `opus` (`CLAUDE_CLI_MODEL`) |
| Codex | CLI officiel, compte ChatGPT | `codex` (`CODEX_CLI`) | `gpt-6-astra` (`CODEX_CLI_MODEL`) |
| Gemini | CLI Antigravity | `agy` (`GEMINI_CLI`) | `GEMINI_CLI_MODEL` |
| Kimi | CLI officiel | `kimi` (`KIMI_CLI`) | `kimi-code/k3` (`KIMI_CLI_MODEL`) |
| Grok | CLI officiel, abonnement xAI | `grok` (`GROK_CLI`) | `grok-4.6` (`GROK_CLI_MODEL`) |
| DeepSeek | API | `DEEPSEEK_API_KEY`, sinon `OPENROUTER_API_KEY` | `deepseek-v4-pro` |
| GLM | API | `GLM_API_KEY` ou `ZAI_API_KEY`, sinon `OPENROUTER_API_KEY` | |

Pour chaque CLI : l'installer, puis le lancer une fois **dans un terminal** et suivre sa
procédure de connexion (par exemple `/login` dans `claude` et dans `kimi`, `codex login`
pour Codex). boby ne fait jamais le login à votre place. Sur le VPS, la procédure par CLI
est décrite dans `docs/runbooks/cli-auth.md`.

Un CLI absent du `PATH` ou non connecté apparaît simplement en erreur dans l'interface ;
les autres membres continuent de répondre. Pour Codex, la carte « Mes IA » des Réglages
montre l'état de la connexion et permet de la lancer.

DeepSeek et GLM sans aucune clé tombent sur un connecteur factice et restent marqués
« hors service » : ils ne répondent pas pour de vrai.

Ne font **plus** partie du council : Mistral (exclu), Ollama et les modèles locaux, Qwen,
MiniMax, Perplexity comme membre de chat. Le code de certains connecteurs subsiste mais
n'est pas branché. Ajouter une IA sans écrire de code relève de la spec 010, **prévue**.

## Santé des connecteurs

Un membre n'est appelé que s'il a réussi une sonde depuis moins de 15 minutes et que son
disjoncteur est fermé. Le disjoncteur s'ouvre après 3 échecs ; il attend 30 s, puis double
l'attente à chaque nouvel échec, jusqu'à 10 min. Un moniteur sonde tout le monde toutes les
60 s et envoie une alerte Telegram après 5 cycles en panne.

Dans **Réglages → Council** :

- « Tester tous les connecteurs » et « Tester » par membre ;
- l'interrupteur de chaque membre, qui pose son **kill switch** (le membre ne sera plus
  appelé du tout).

Côté API : `GET /api/health/connectors`, `POST /api/connectors/:id/health`,
`POST /api/connectors/:id/killswitch {"killed": true}`,
`POST /api/connectors/:id/cooldown/clear`, `POST /api/health/connectors/:id/repair`.

## Recherche web

- **`/search <question>`** dans le composer interroge Perplexity et insère la réponse dans
  le fil (sans la sauvegarder). Clé : `PERPLEXITY_API_KEY`, ou le trousseau
  (`security add-generic-password -a perplexity-api-key -s council-chat -w`). Plafonds par
  défaut : 60 appels par heure et 1 $ par jour.
- **Ancrage des réponses** : la gate `answer.search_grounding.enabled` (OFF) lance une
  recherche avant le council en modes boby et direct et injecte les sources.
- **Outils des IA** : Tavily, Perplexity, Playwright, GitHub et Gmail (via Composio),
  E2B, système de fichiers, git et npm locaux, skills, question à l'humain passent par la
  passerelle MCP. Un outil n'est utilisable que si sa clé ou son URL est fournie
  (`TAVILY_API_KEY`, `PERPLEXITY_API_KEY`, `E2B_API_KEY`, `COMPOSIO_GITHUB_MCP_URL`,
  `COMPOSIO_GMAIL_MCP_URL`, `BROWSERBASE_API_KEY`, etc.). Chaque serveur est **coupé par
  défaut dans chaque conversation** ; on l'ouvre dans Réglages → Serveurs MCP.

## Passerelle MCP et catalogue

- **Réglages → Serveurs MCP** : outils de la passerelle pour la conversation courante,
  case par serveur.
- **Connecteurs** : ajouter un serveur MCP externe (`/api/mcp/external/servers`), saisir
  des clés API.
- **Catalogue** : connecteurs installables ; la clé saisie est chiffrée en base
  (AES-256-GCM, clé maître `BOBY_GATEWAY_KEY`).
- L'installation automatique d'outils découverts (`POST /api/tools/install` avec
  `execute: true`) ne fait rien tant que `BOBY_GATEWAY_AUTO_INSTALL_ENABLED=1` n'est pas
  posé : par défaut c'est un essai à blanc.
- Les connexions OAuth (GitHub, Slack, Notion) exigent une URL publique HTTPS dans
  `BOBY_OAUTH_REDIRECT_BASE` et les identifiants `<FOURNISSEUR>_OAUTH_CLIENT_ID` /
  `_SECRET`.
