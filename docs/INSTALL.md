# Installation de Boby Workspace

## 1. Pré-requis

- macOS ou Ubuntu récent ;
- **Node.js ≥ 22.18** ;
- Git ;
- au moins une CLI d’IA authentifiée par abonnement/OAuth.

```bash
node --version
git --version
```

Aucune API OpenAI, Anthropic, OpenRouter, DeepSeek, Grok ou MiniMax n’est
nécessaire au conseil principal.

## 2. Installer le projet

```bash
cd ~/council-chat
npm install
cp .env.example .env
```

Le fichier `.env` est optionnel en développement. N’y ajoute pas de clé API
simplement pour le chat : les connecteurs du workspace utilisent leur propre
session CLI.

## 3. Connecter les abonnements

### Claude — `claude`

Installe Claude Code avec la procédure officielle puis lance une session
interactive une fois :

```bash
claude
claude --version
```

Boby appelle ensuite `claude -p` avec un profil conversationnel borné et sans
permission d’écriture dans le conseil.

### Codex — `codex`

Installe le CLI officiel Codex et connecte-le à ton compte ChatGPT :

```bash
codex
codex --version
```

Dans le conseil, Boby l’utilise via `codex exec --sandbox read-only`. Les
écritures projet passent par le moteur d’exécution et l’allowlist, jamais par
le participant de chat.

### Gemini — Antigravity CLI `agy`

Les comptes individuels utilisent Antigravity CLI, pas l’ancien binaire
`gemini`. Installe-le depuis le dépôt ou la documentation officielle, puis :

```bash
agy
agy --version
agy models
```

Boby exige **agy ≥ 1.0.6**, car la garantie `--sandbox` du mode non interactif
est utilisée pour rendre le participant du conseil effectivement read-only.
L’authentification OAuth est conservée par Antigravity.

### Kimi — `kimi`

```bash
uv tool install kimi-cli
kimi
```

Lors du premier lancement, utilise `/login`. Le connecteur Boby impose un
profil sans outil, sans MCP, sans plugin et sans sous-agent pour les échanges du
conseil.

## 4. Modèles locaux optionnels

Ils ne sont chargés que lorsqu’ils sont explicitement configurés afin de ne pas
ralentir un VPS qui n’en possède pas.

### Ollama

```bash
brew install ollama       # macOS ; utiliser le paquet officiel sur Linux
ollama serve
ollama pull llama3.2
```

Puis dans `.env` :

```bash
BOBY_ENABLE_OLLAMA=1
OLLAMA_MODEL=llama3.2
```

`OLLAMA_MODEL` choisit le modèle mais n’active pas le connecteur. Le flag
`BOBY_ENABLE_OLLAMA=1` est obligatoire afin qu’une valeur de modèle oubliée ne
ralentisse pas le workspace.

### Serveur vLLM privé

```bash
BOBY_LOCAL_VLLM_URL=http://127.0.0.1:8000
```

Sans cette variable, `boby-local` n’est pas instancié et aucun faux participant
ne s’affiche.

## 5. Context OS

Valeurs par défaut : 24 tours et environ 48 000 caractères d’historique
conversationnel par appel. Les messages originaux restent archivés dans la base.

Overrides optionnels :

```bash
BOBY_CONTEXT_MAX_TURNS=24
BOBY_CONTEXT_MAX_CHARS=48000
BOBY_CONTEXT_ANCHOR_CHARS=2000
```

N’augmente pas ces limites par réflexe : le but est d’envoyer les éléments
pertinents, pas de recopier toute la conversation à chaque requête.

## 6. Lancer

```bash
npm run dev
```

- interface : `http://localhost:5173` ;
- backend : `http://127.0.0.1:8787`.

Mode service unique :

```bash
npm run build
npm start
```

## 7. Vérifier avant utilisation

```bash
npm run check
npm test
npm run build
npm run smoke
```

Dans **Réglages**, lance ensuite le health-check du connecteur souhaité. Les
agents non sondés restent sélectionnables ; un échec réel les rend indisponibles
jusqu’à correction ou réactivation.

Pour une revue indépendante du diff avec les deux abonnements principaux :

```bash
npm run review:workspace -- --base main
```

La revue n’utilise aucune clé API et bloque la livraison en présence d’un finding
CRITICAL ou HIGH. Elle complète les tests ; elle ne les remplace pas.

## Dépannage

| Symptôme | Cause probable / action |
|---|---|
| `claude` ou `codex` introuvable | CLI absent du `PATH` du service |
| Claude utilise des crédits API | retirer `ANTHROPIC_API_KEY` du service ; Boby la filtre déjà pour ses sous-processus |
| Codex utilise une clé API | retirer `OPENAI_API_KEY` du service ; utiliser le login ChatGPT du CLI |
| Gemini indisponible | utiliser `agy`, vérifier la version et refaire le login OAuth |
| Kimi non configuré | lancer `kimi`, puis `/login` |
| Ollama absent de l’interface | définir `BOBY_ENABLE_OLLAMA=1` puis redémarrer Boby |
| Modèle Ollama absent | `ollama pull <modèle>` |
| `boby-local` absent | définir `BOBY_LOCAL_VLLM_URL` |
| Port 8787 occupé | changer `COUNCIL_PORT` |
