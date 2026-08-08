# Installation — Boby Workspace

## 1. Pré-requis

- **macOS ou Linux** ;
- **Node.js ≥ 22.18** (`node:sqlite` natif et TypeScript exécuté directement) ;
- au moins une CLI d'IA déjà authentifiée par abonnement ou OAuth.

Une CLI absente n'empêche pas Boby de démarrer : son agent apparaît simplement
indisponible. Aucun connecteur HTTP facturé à l'appel n'est chargé par défaut.

## 2. Installer le dépôt

```bash
cd ~/council-chat
npm install
cp .env.example .env   # optionnel
```

## 3. Authentifier les IA

### Claude — abonnement Claude

Le connecteur utilise le CLI officiel en mode non interactif :

```bash
claude --version
claude                 # effectuer le login si nécessaire
```

Boby appelle ensuite `claude -p`. La variable `ANTHROPIC_API_KEY` est supprimée
de l'environnement transmis au processus afin d'éviter une facturation API
silencieuse.

### Codex — abonnement ChatGPT

```bash
codex --version
codex                  # effectuer le login ChatGPT si nécessaire
```

Le participant utilise `codex exec --sandbox read-only`. Les exécutions qui
modifient un projet passent par le moteur séparé, l'allowlist et les validations.

### Gemini — abonnement/OAuth Antigravity

Boby utilise `agy`, pas l'ancien binaire `gemini` :

```bash
agy --version
agy                    # login OAuth si nécessaire
```

La version doit être au moins `1.0.6`, car le mode lecture seule du participant
dépend de son sandbox.

### Kimi — OAuth Kimi Code

```bash
uv tool install kimi-cli
kimi
# puis /login
```

Le connecteur utilise un profil sans outil, sans sous-agent et sans MCP. Les
variables `KIMI_API_KEY` et `MOONSHOT_API_KEY` sont retirées de son environnement.

## 4. Modèles locaux facultatifs

Ils ne sont chargés que sur activation explicite, afin de ne pas ralentir le
boot ni les vérifications de santé.

### vLLM privé

```bash
BOBY_LOCAL_VLLM_URL=http://127.0.0.1:8000
```

### Ollama

```bash
brew install ollama           # macOS
ollama serve
ollama pull qwen3:8b

BOBY_ENABLE_OLLAMA=1
OLLAMA_MODEL=qwen3:8b
```

## 5. Context OS

Les messages originaux restent en base, mais Boby n'envoie pas tout l'historique
à chaque IA. Les plafonds sont configurables :

```bash
BOBY_CONTEXT_MAX_CHARS=48000
BOBY_CONTEXT_MAX_TURNS=24
BOBY_CONTEXT_ANCHOR_CHARS=2000
```

Les valeurs par défaut favorisent les échanges récents et conservent une ancre
de l'objectif initial. La mémoire projet complète ce contexte.

## 6. Lancer

```bash
npm run dev
```

- backend : `http://127.0.0.1:8787` ;
- interface : `http://localhost:5173`.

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

## Dépannage

| Symptôme | Correction |
|---|---|
| `CLI introuvable` | Installer le CLI concerné et vérifier le `PATH`. |
| Claude ou Codex semble utiliser une clé API | Retirer la clé du service parent ; Boby la filtre aussi côté enfant. |
| `agy` refusé | Mettre Antigravity CLI à jour vers `1.0.6` ou plus récent. |
| Kimi non configuré | Lancer `kimi`, puis `/login`. |
| Ollama absent de l'interface | Définir `BOBY_ENABLE_OLLAMA=1` ou `OLLAMA_MODEL`. |
| Modèle Ollama absent | Exécuter `ollama pull <modèle>`. |
| Port occupé | Modifier `COUNCIL_PORT` dans `.env`. |
