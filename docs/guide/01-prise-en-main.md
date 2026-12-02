# 01. Prise en main

## Prérequis

- **Node.js 22.18 ou plus** (`package.json`, champ `engines`). Le serveur exécute le
  TypeScript directement et utilise `node:sqlite` : aucune compilation du serveur.
- Au moins une IA branchée (voir [02. Brancher ses IA](02-brancher-ses-ia.md)). Sans IA
  joignable, l'interface s'ouvre mais personne ne répond.
- macOS ou Linux. La production tourne sur un VPS Linux (systemd + Doppler) ; le
  développement se fait sur Mac.

## Installer

```bash
git clone https://github.com/iamonprojet-tech/council-chat.git council-chat
cd council-chat
npm ci
cp .env.example .env    # optionnel, puis ajuster
```

Le serveur lit `.env` au démarrage s'il existe (`src/server/index.ts`). `.env.example` ne
contient pas toutes les variables : les pages suivantes indiquent celles dont chaque
fonction a besoin.

## Lancer

**Développement** (serveur + interface avec rechargement) :

```bash
npm run dev
```

- interface : `http://localhost:5173` (Vite relaie `/api` et `/ws` vers le serveur) ;
- serveur : `http://127.0.0.1:8787`, port réglable par `COUNCIL_PORT`.

**Service unique sur la machine locale** (le serveur sert l'interface compilée) :

```bash
npx vite build    # écrit l'interface dans dist/web
npm start         # tout sur http://127.0.0.1:8787
```

`npm run build` sert à la mise en production : il compile deux fois dans une cage
bubblewrap sans réseau, exige `/usr/bin/bwrap` (donc Linux) et dépose le résultat dans un
dossier temporaire, pas dans `dist/web`. Sur le VPS, c'est `deploy/deploy-vps.sh <sha>` qui
enchaîne build, installation de `dist/web`, redémarrage et contrôles de santé (voir
`docs/RUNBOOK_DEPLOIEMENT_VPS.md`).

Le serveur n'écoute que sur `127.0.0.1`. Pour y accéder depuis un téléphone, il faut un
proxy HTTPS devant (c'est le cas de la production) et déclarer l'origine dans
`BOBY_EXTRA_ORIGINS`.

## Se connecter

Au premier démarrage, le serveur crée un **token d'accès** aléatoire et le range dans le
trousseau. Il ne l'affiche pas ; il indique où le lire :

```bash
# macOS
security find-generic-password -a auth-token -s council-chat -w
# Linux : clé "council-chat:auth-token" de ~/.config/council-chat/secrets.json
```

Coller ce token dans l'écran « Token d'accès ». La session dure 12 heures (cookie
HttpOnly). Le token expire au bout de 30 jours ; pour en créer un nouveau :

```bash
npm run rotate-token
```

## Se repérer

L'interface par défaut a une barre de navigation à gauche :

| Onglet | Rôle |
|---|---|
| Discussions | Le chat multi-IA ([03](03-le-council.md)) |
| Studio | Éditeur de code, missions, mémoire projet, outils MCP |
| Projets | Tableau de bord des projets, patches, diff |
| Missions | Runs du moteur « Projet » (gate `engine.enabled`) |
| Runs agentiques | Runs de la boucle agentique (gate `agentic.loop.enabled`) |
| Propositions | Workflows en attente de validation |
| Catalogue | Catalogue de connecteurs à installer |
| Connecteurs | Serveurs MCP externes, clés API |
| Ordres de travail | Génération, validation et exécution des ordres de travail |
| Atelier | Classroom (gate `BOBY_CLASSROOM_ENABLED=1`, sinon vide) |
| Mémoire | Mémoire v2 et bibliothèque de skills |
| Routines | Tâches planifiées (gate `routines.enabled`) |
| Réglages | IA, council, MCP, questions à l'humain, dossiers autorisés, notifications |

Raccourcis : **⌘K / Ctrl+K** ouvre la palette de commandes, **⌘F / Ctrl+F** bascule le mode
focus. L'ancien cockpit reste accessible avec `?ui=legacy` dans l'URL.

## Vérifier l'installation

```bash
npm run check    # typage TypeScript
npm run smoke    # test de bout en bout du serveur, connecteur factice
npm test         # suite complète
curl -s http://127.0.0.1:8787/api/health    # serveur lancé, sans session
```

Sur macOS, une partie de `npm test` échoue pour des raisons d'environnement (tests écrits
pour le VPS Linux) ; la CI Linux fait foi.
