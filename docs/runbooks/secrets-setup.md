# Runbook — Configuration des secrets boby

## Vue d'ensemble

boby utilise Doppler comme coffre-fort secret de prod. Les secrets sont
injectés au lancement du service via `doppler run -- npm start` (déclaré
dans `boby.service`). En dev local, un `.env` à la racine est lu par
dotenv au boot (gitignored, jamais commit).

Liste des secrets actuellement consommés par boby :

| Variable                           | Obligatoire | Usage                                                   | Génération                                   |
|------------------------------------|-------------|---------------------------------------------------------|----------------------------------------------|
| `BOBY_GATEWAY_KEY`                 | **OUI (prod)** | Master AES-256-GCM pour le coffre credentials gateway   | `openssl rand -hex 32`                       |
| `OPENROUTER_API_KEY`               | OUI         | Clé OpenRouter pour pool council (GPT/Claude/Gemini/etc.) | openrouter.ai → Keys → Create               |
| `ANTHROPIC_API_KEY`                | Optionnel   | Override pour CLI Claude headless (sinon login CLI)     | console.anthropic.com → API Keys             |
| `OPENAI_API_KEY`                   | Optionnel   | Override pour CLI Codex headless                        | platform.openai.com → API keys               |
| `GOOGLE_APPLICATION_CREDENTIALS`   | Optionnel   | Service account Gemini (sinon login gemini CLI)         | console.cloud.google.com → IAM → Service acc |
| `MOONSHOT_API_KEY`                 | Optionnel   | Kimi via API (sinon CLI kimi /login)                    | platform.moonshot.cn                         |
| `TAVILY_API_KEY`                   | Recommandé  | Tool gateway adapter tavily.search                      | tavily.com → API                             |
| `PERPLEXITY_API_KEY`               | Recommandé  | Tool gateway adapter perplexity.search (v0.90.0+)       | perplexity.ai/settings/api                   |
| `COMPOSIO_API_KEY`                 | Recommandé  | Tool gateway adapter composio_github                    | composio.dev                                 |
| `TELEGRAM_BOT_TOKEN`               | Recommandé  | Notifications + integration telegram.send_message       | @BotFather sur Telegram                      |
| `TELEGRAM_ALLOWED_CHAT_IDS`        | Recommandé  | chat_id autorisés (CSV) ; les autres chats sont ignorés | `getUpdates` après /start au bot             |
| `TELEGRAM_ALLOWED_USER_IDS`        | Optionnel   | user_id autorisés à agir (tout message, bouton, /halt)  | `getUpdates` après /start au bot             |
| `SLACK_BOT_TOKEN`                  | Optionnel   | Integration slack.post_message                          | api.slack.com → Apps → OAuth                 |
| `FAL_KEY`                          | Optionnel   | Multimodal génération vidéo/image (PR-OMEGA-2)          | fal.ai/dashboard/keys                        |

L'accès au cockpit ne passe par aucune variable d'environnement : le token de
connexion est généré au premier boot et conservé dans le Keychain (macOS) ou
dans `~/.config/council-chat/secrets.json` (Linux, mode 0600). Pour en émettre
un nouveau : `npm run rotate-token` sur le serveur.

## Procédure setup en prod (VPS)

### 1. Générer BOBY_GATEWAY_KEY (CRITIQUE — sans elle, boby refuse de booter)

```bash
openssl rand -hex 32
# → ex: 8f2c1a4b9e7d6f3a5c8b9e7d6f3a5c8b9e7d6f3a5c8b9e7d6f3a5c8b9e7d6f3a
```

Ajouter à Doppler :

```bash
doppler secrets set BOBY_GATEWAY_KEY=<hex_64_chars> --config prd
```

Vérifier :

```bash
doppler secrets get BOBY_GATEWAY_KEY --config prd --plain | wc -c
# Doit afficher 65 (64 hex + newline)
```

### 2. Ajouter les autres secrets

```bash
doppler secrets set OPENROUTER_API_KEY=sk-or-v1-...   --config prd
doppler secrets set TAVILY_API_KEY=tvly-...           --config prd
doppler secrets set PERPLEXITY_API_KEY=pplx-...       --config prd
doppler secrets set TELEGRAM_BOT_TOKEN=12345:AAA...   --config prd
doppler secrets set TELEGRAM_ALLOWED_CHAT_IDS=<id>    --config prd
# … etc.
```

### 3. Restart boby

```bash
sudo systemctl restart boby
sudo journalctl -u boby -n 50 --no-pager
# Vérifier qu'il n'y a PAS le message :
#   "FATAL: BOBY_GATEWAY_KEY required in production"
# Et que `boby listening on :8787` apparaît.
```

### 4. Vérification fonctionnelle

```bash
curl -sS http://localhost:8787/health
# {"ok":true,"version":"...","uptime_s":N}
```

## Procédure dev local

En dev (`NODE_ENV != "production"`), boby tolère l'absence de
`BOBY_GATEWAY_KEY` : il génère une master key fraîche au premier boot
et la range dans le coffre de secrets de Boby (Trousseau macOS, ou fichier
`BOBY_KEYCHAIN_FILE` hors production). Une clé déjà présente dans
`settings.gateway.master_key` y est déplacée puis retirée de la base ; si le
coffre est indisponible, l'ancien rangement en base est gardé avec un warning.
Si le coffre existe mais est illisible, boby refuse de créer une clé plutôt
que d'écraser l'existante.

Pour bénéficier de la même protection en dev, créer un `.env` à la
racine :

```env
BOBY_GATEWAY_KEY=<hex_64_chars depuis openssl rand -hex 32>
```

## Rotation des clés

### `BOBY_GATEWAY_KEY`

⚠️ La rotation invalide tous les credentials chiffrés stockés dans
`tools_credentials`. Procédure :

1. Exporter les credentials en clair (depuis l'ancienne clé) :
   ```bash
   node scripts/export-credentials.ts > /tmp/creds.json   # à créer si pas existant
   ```
2. Tout supprimer :
   ```sql
   DELETE FROM tools_credentials;
   ```
3. Set nouvelle clé dans Doppler, restart boby.
4. Réimporter les credentials :
   ```bash
   node scripts/import-credentials.ts < /tmp/creds.json
   ```

### Autres clés (OPENROUTER, TAVILY, …)

Rotation simple côté provider, update Doppler, restart boby. Aucun
impact data side.

## Audit / vérification d'absence de fuite

- `git log --all --full-history -p -- .env*` ne doit JAMAIS retourner
  de contenu de secret. `.env*` est `gitignored` mais si une fuite
  passée a eu lieu, elle est dans l'historique. Cf BFG repo-cleaner.
- Les agents spawnés par `runner.ts` reçoivent un env whitelist depuis
  Brief 1 v0.89.4 (cf `src/server/jobs/safe-env.ts`). Aucun secret boby
  n'est visible côté agent.
- Les ciphertexts dans `tools_credentials` sont AES-256-GCM avec IV
  random unique. Sans `BOBY_GATEWAY_KEY`, ils sont inexploitables.
