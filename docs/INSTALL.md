# Installation

## 1. Pré-requis

- **macOS** (testé sur macOS 26).
- **Node.js ≥ 22.18** (le projet utilise `node:sqlite` natif et l'exécution
  directe de TypeScript — aucune compilation). Vérifier : `node --version`.
- Les **CLI des IA** que tu veux utiliser (voir §3). Aucune n'est obligatoire :
  un connecteur dont le CLI est absent apparaît simplement « KO » dans l'UI.

## 2. Installer le projet

```bash
cd ~/council-chat
npm install
cp .env.example .env      # optionnel : ajuste les variables si besoin
```

## 3. Configurer les connecteurs

Council Chat n'embarque aucune clé : chaque CLI gère sa propre authentification.

### Claude — `claude`
Déjà installé si tu utilises Claude Code. Le connecteur appelle `claude -p`.
Login : géré par le CLI Claude.

### Codex — `codex`
CLI officiel OpenAI. Le connecteur l'utilise en `codex exec --sandbox read-only`
comme participant de chat. Login : géré par le CLI Codex.

### Gemini — `gemini`
```bash
npm install -g @google/gemini-cli
gemini            # première fois : login Google
```

### Kimi — `kimi`
```bash
uv tool install kimi-cli      # nécessite uv (https://docs.astral.sh/uv/)
kimi                          # première fois : taper /login (OAuth « Kimi Code »)
```
Le connecteur utilise `kimi --print --prompt …`.

### Ollama (modèles locaux, dont DeepSeek)
```bash
brew install ollama           # si pas déjà installé
ollama serve                  # démarre le démon (à laisser tourner)
ollama pull llama3.2          # modèle généraliste par défaut
ollama pull deepseek-r1       # pour le connecteur « DeepSeek (local) »
```
Modèles configurables via `OLLAMA_MODEL` et `DEEPSEEK_MODEL` dans `.env`.

## 4. Lancer

```bash
npm run dev
```
- Backend local : `http://127.0.0.1:8787`
- Interface : `http://localhost:5173`

Pour un lancement en un seul service (UI servie par le backend) :
```bash
npm run build && npm start    # tout sur http://127.0.0.1:8787
```

## 4 bis. Accès mobile

Pour ouvrir boby depuis un téléphone, active l'écoute réseau :

```bash
echo 'COUNCIL_HOST=0.0.0.0' >> .env
npm start
```

Puis ouvre **Paramètres → Accès mobile** dans boby pour copier le lien Wi-Fi
ou Tailscale détecté. Détails : [`docs/MOBILE.md`](MOBILE.md).

## 5. Vérifier

```bash
npm run check     # type-check TypeScript
npm run smoke     # test end-to-end du backend (connecteur mock, sans réseau)
```

## Dépannage

| Symptôme | Cause / solution |
|---|---|
| Un connecteur affiche « CLI introuvable » | Le CLI n'est pas installé ou hors `PATH`. Voir §3. |
| Ollama / DeepSeek « injoignable » | Lancer `ollama serve`. |
| Ollama « modèle absent » | `ollama pull <modèle>`. |
| Kimi renvoie une erreur de login | Lancer `kimi` puis `/login` une fois. |
| Port 8787 occupé | Changer `COUNCIL_PORT` dans `.env`. |
