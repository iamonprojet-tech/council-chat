# boby bridge — extension Chrome MV3

Pont entre **boby** (ton OS IA perso) et tes SaaS web (Notion, Slack, Figma, Linear, etc.) via ton browser quotidien.

## Pourquoi

- Pas d'API à brancher service par service
- Pas de MCP server à héberger
- Pas de session/cookie à stocker côté boby (zéro fuite possible)
- Tu te logues normalement sur tes SaaS dans Chrome → l'extension hérite de ta session (MFA déjà passée)
- Boby envoie des commandes à l'extension via WebSocket authentifié → l'extension exécute sur le DOM du tab
- Chaque action sensible déclenche un consent popup explicite

## Installation (dev mode)

1. Cloner ou copier le dossier `extension/boby-bridge/` quelque part stable
2. Ouvrir Chrome → `chrome://extensions/`
3. Activer le mode développeur (toggle en haut à droite)
4. Cliquer **« Charger l'extension non empaquetée »**
5. Sélectionner le dossier `extension/boby-bridge/`
6. Épingler l'extension dans la barre

## Premier pairing

1. Cliquer l'icône boby → side panel s'ouvre
2. Cliquer **« Pair with boby »**
3. Un onglet `https://myboby.org/api/oauth/extension/authorize?...` s'ouvre
4. Tu te logues sur boby (si pas déjà fait), tu vois l'UI consent qui liste les scopes demandés
5. Cliquer **« Autoriser »** → redirect chrome-extension://
6. Extension stocke les tokens chiffrés dans `chrome.storage.local`
7. WebSocket ouverte automatiquement vers boby

## Workflow type

Dans le chat boby :
- Toi : « Crée une page Notion intitulée PR-V098 »
- Boby détecte l'intent → envoie commande via WS à l'extension
- Extension reçoit `{action:"dom.click", site:"notion.so", selector:"...", reason:"créer page PR-V098"}`
- Side panel affiche le popup consent → tu cliques **« Autoriser une fois »**
- Extension exécute sur le tab notion.so déjà ouvert et loggé
- Renvoie le résultat à boby
- Boby affiche dans le chat : « ✓ Page créée → https://notion.so/... »

## Sécurité

- Tokens OAuth (access 1h + refresh 30j) stockés chiffrés via AES-GCM (clé dérivée extension ID)
- PKCE S256 obligatoire pour le pairing initial
- WebSocket utilise Bearer access_token, refresh auto avant expiration
- Toute commande boby passe par consent popup (sauf si tu as autorisé « 1h pour ce site »)
- Bouton **« Unpair »** révoque tous les tokens côté boby + clear local storage

## Architecture

```
boby (myboby.org)
  ├── /api/oauth/extension/authorize  → UI consent HTML
  ├── /api/oauth/extension/token       → PKCE exchange
  ├── /api/oauth/extension/refresh     → token rotation
  └── /api/extension/ws                → WebSocket commandes

extension/boby-bridge/
  ├── manifest.json    MV3
  ├── background.js    service worker (OAuth + WS + dispatch)
  ├── content.js       injecté on-demand (dom primitives)
  ├── sidepanel.html   UI consent + statut
  ├── sidepanel.js     logique side panel
  └── icons/
```

## Limites connues (MVP)

- Chrome only (Firefox/Safari MV3 supportés en théorie mais flow OAuth différent)
- 1 seul user (multi-account boby = futur)
- Multi-tab : ciblage du tab actif uniquement (pas de cross-tab)
- LLM semantic layer pas encore wired (juste les primitives DOM brutes pour l'instant)

## Status

- PR-V100 Module 1 : OAuth server boby ✓
- PR-V100 Module 2 : Extension squelette (ce dossier) ✓
- PR-V100 Module 3 : Consent UI polish — partiel
- PR-V100 Module 4 : LLM semantic layer (intent → séquence DOM) — à faire
- PR-V100 Module 5 : Test E2E Notion — à faire
