# PR-V100 — Extension Browser boby + OAuth maison

## Décision Bibi (26-mai 2026)

"Sans MCP, sans CLI, sans API, trouvons une solution type OAuth ou en créer une."

Voie 2 retenue : **extension navigateur boby + OAuth qu'on crée nous-mêmes**. Boby devient l'Authorization Server pour ses propres tokens, l'extension est le client OAuth, et chaque SaaS reste piloté via le DOM du browser de Bibi déjà loggé.

## Pourquoi ce design

- **MFA gratuite** : Bibi se logue normalement sur ses SaaS dans Chrome. L'extension hérite de la session.
- **ToS respectés** : Bibi est l'acteur (son browser, sa session). L'extension étend ses capacités sans usurper.
- **Universel** : marche sur N'IMPORTE QUEL site web sans config par service.
- **Pas de cookies à stocker côté boby** : zéro fuite possible.
- **Consent explicit par action** : popup type OAuth scope (« autoriser boby à créer une page Notion ? »).

## Architecture cible

```
┌────────────┐     WS auth tokenized     ┌──────────────────┐
│  boby      │ ◄────────────────────────►│ Extension Chrome │
│  /api/ext  │                            │ (background.js)  │
└────────────┘                            └─────────┬────────┘
       ▲                                            │
       │ /api/oauth/authorize                       ▼
       │ /api/oauth/token                  ┌─────────────────┐
       │ /api/oauth/refresh                │ content.js      │
       │ (PKCE flow)                       │ injecté tab     │
       └───────────────────────────────────┴─────────────────┘
                                                    │
                                                    ▼
                                         ┌──────────────────┐
                                         │ DOM SaaS         │
                                         │ (notion, slack,  │
                                         │ figma, etc.)     │
                                         └──────────────────┘
```

## Scope MVP (3 jours, 5 modules)

### Module 1 — OAuth Server boby (J1 matin, ~3h)

Endpoints à créer dans `src/server/oauth/extension.ts` :

- `POST /api/oauth/authorize` : crée un authorization_code à partir d'un code_challenge PKCE. UI consent à afficher dans le browser. Body : `{client_id, redirect_uri, code_challenge, code_challenge_method:"S256", scope, state}`.
- `POST /api/oauth/token` : exchange code → access_token + refresh_token. Vérifie le code_verifier vs challenge. Body : `{grant_type:"authorization_code", code, code_verifier, client_id}`.
- `POST /api/oauth/refresh` : refresh_token → nouveau access_token.

Nouvelles tables SQLite :
- `oauth_extension_clients` (client_id, name, registered_at)
- `oauth_extension_authorizations` (code, client_id, code_challenge, scope, expires_at)
- `oauth_extension_tokens` (access_token_hash, refresh_token_hash, client_id, scope, expires_at, revoked_at)

Tokens : 1h access, 30 jours refresh. Stockage hash SHA-256 (jamais clair).

Scopes :
- `extension:control` (de base, ouvre WebSocket)
- `site:<domain>:read` (lire DOM d'un site)
- `site:<domain>:write` (cliquer, fill un site)
- `site:<domain>:navigate` (changer URL)

### Module 2 — Extension Manifest V3 squelette (J1 après-midi, ~3h)

`extension/boby-bridge/` :
- `manifest.json` (MV3, permissions minimales : `activeTab`, `storage`, `scripting`)
- `background.js` (service worker) — gère OAuth flow + WebSocket vers boby
- `content.js` — injecté par `chrome.scripting.executeScript` sur demande
- `sidepanel.html` + `sidepanel.js` — UI consent + log d'actions
- `offscreen.html` — pour OAuth flow nécessitant DOM (MV3 spec)
- `icons/` — 16/48/128

OAuth flow extension :
1. Première installation : Bibi clique l'icône → side panel s'ouvre → bouton "Pair with boby"
2. Extension génère `code_verifier` + `code_challenge`, ouvre `https://myboby.org/oauth/authorize?...` dans un onglet
3. Bibi confirme dans l'onglet boby → redirect vers `chrome-extension://<id>/callback?code=...`
4. Extension exchange code → tokens, stocke encrypted dans `chrome.storage.local`
5. WebSocket ouverte vers `wss://myboby.org/api/extension/ws` avec Bearer token

### Module 3 — Side panel + consent UI (J2 matin, ~3h)

Quand boby envoie une commande via WS :
- Extension reçoit `{action:"dom.click", site:"notion.so", selector:"...", reason:"créer page PR-V098"}`
- Side panel affiche un popup avec :
  - **Site** : notion.so
  - **Action** : Cliquer sur le bouton "Nouvelle page"
  - **Raison** : créer page PR-V098
  - 3 boutons : [Autoriser une fois] [Autoriser 1h pour ce site] [Refuser]
- Réponse renvoyée à boby

Si auth déjà donnée (mémoire 1h par site:action) → exécution direct sans popup.

### Module 4 — DOM primitives + LLM semantic layer (J2 après-midi, ~3h)

`content.js` expose 3 primitives :
- `dom.read({selector})` → texte du sélecteur
- `dom.click({selector})` → clic
- `dom.fill({selector, value})` → remplit input/textarea

Pour les actions complexes (« crée page Notion 'PR-V098' »), boby envoie l'intent et le LLM choisi (Claude par défaut) :
- Reçoit le HTML simplifié du site (via dom.read)
- Génère la séquence d'actions (click+fill+click)
- Extension exécute pas à pas
- Renvoie le résultat à boby

Pattern Stagehand mais en self-hosted dans l'extension.

### Module 5 — Test E2E sur Notion (J3 matin, ~3h)

Scénario :
1. Bibi dans chat boby : "Crée une page Notion intitulée 'PR-V098'"
2. Boby détecte intent → appelle `extension.semantic_action({site:"notion.so", intent:"créer page 'PR-V098'"})`
3. Extension ouvre/active tab notion.so si pas déjà ouvert
4. Side panel popup → Bibi clique "Autoriser une fois"
5. LLM analyse le DOM Notion, génère séquence
6. Extension exécute : click "+", type "PR-V098", press Enter
7. Renvoie l'URL de la page créée à boby
8. Boby affiche dans le chat : "✓ Page créée → https://notion.so/..."

Si OK → marketplace inclut une carte "Extension boby" avec install instructions.

## Sécurité

- **Token boby ↔ extension** : rotation forced tous les 30j, scope par site
- **Whitelist sites par défaut** : seuls les sites explicitement autorisés (via consent) peuvent recevoir des actions
- **Audit log** : chaque action exécutée loggée côté boby (jsonl) ET côté extension (chrome.storage)
- **Pas de stockage de cookies SaaS** : l'extension hérite simplement de la session active
- **CSP strict** : MV3 force CSP par défaut, pas de eval/inline scripts

## Out of scope (PR-V101+)

- Firefox/Safari support (commencer Chrome MV3)
- Distribution Chrome Web Store (sideload .crx au début)
- iOS Safari extension (compatible MV3 mais flow différent)
- Mobile Android (Chrome Android supporte MV3 mais limité)
- Apps natives Mac (AppleScript bridge = autre voie)
- Email-as-bus (autre voie)
- Backup/recovery extension settings via boby cloud

## Décisions à valider avant code

1. **PKCE method** : S256 only (recommandé 2026) ou plain aussi ?
2. **Token storage côté extension** : `chrome.storage.local` brut ou encrypted via crypto API ?
3. **Multi-tab** : si Bibi a 3 tabs notion ouverts, lequel ciblé ? Le tab actif uniquement, ou n'importe lequel sur le bon domaine ?
4. **Boby pendant que Bibi est offline** : extension reste connectée WebSocket ? Reconnect auto ?
5. **Pairing initial** : QR code OAuth ou juste un bouton "Pair with myboby.org" ?

## Estimation

- Module 1 (OAuth server) : 3h
- Module 2 (extension squelette) : 3h
- Module 3 (consent UI) : 3h
- Module 4 (DOM + semantic) : 3h
- Module 5 (test Notion) : 3h

Total ~15h sur 3 jours focus. Multi-IA possible (codex sur extension JS, claude sur backend TS, gemini sur QA).
