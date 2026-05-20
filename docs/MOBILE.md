# Acces mobile

But : ouvrir boby depuis un telephone connecte au meme Wi-Fi ou au tailnet
Tailscale, sans desactiver l'auth ni le controle d'origine.

## 1. Activer l'ecoute reseau

Dans `~/council-chat/.env` :

```bash
COUNCIL_HOST=0.0.0.0
```

Puis relancer le backend (`npm start`, `npm run dev`, ou le LaunchAgent).

Par defaut boby reste volontairement sur `127.0.0.1`, donc inaccessible depuis
un telephone.

## 2. Recuperer le lien

Ouvre boby sur le Mac, va dans **Parametres -> Acces mobile**.

Le panneau affiche les adresses detectees :

- `Tailscale (...)` si une IP `100.64.0.0/10` est presente ;
- `Reseau local (...)` pour l'IP Wi-Fi/LAN ;
- `URL publique / Tailscale Serve` si `BOBY_PUBLIC_URL` est configuree.

Copie le lien et ouvre-le depuis le telephone. Le meme token d'acces boby est
demande au login.

## 3. Tailscale Serve / HTTPS

Si tu exposes boby via Tailscale Serve ou un reverse-proxy HTTPS, ajoute aussi :

```bash
BOBY_PUBLIC_URL=https://<mac>.<tailnet>.ts.net
COUNCIL_COOKIE_SECURE=true
```

`BOBY_PUBLIC_URL` sert uniquement a afficher le bon lien dans l'UI.
`COUNCIL_COOKIE_SECURE=true` force le cookie de session en mode HTTPS-only.

## Securite

- L'API exige toujours le cookie de session.
- Les requetes navigateur doivent venir soit d'une origine explicitement
  autorisee, soit de la meme origine que l'URL servie par le backend.
- Ne mets pas `COUNCIL_HOST=0.0.0.0` sur un reseau public non fiable sans
  Tailscale/VPN.
