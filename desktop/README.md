# boby pour Mac (`desktop/`)

App Electron autour de boby : une fenêtre native qui ouvre **Mon boby en ligne (myboby.org)** ou
**boby sur ce Mac (127.0.0.1:8787)**, avec le badge « À valider » dans le Dock, les notifications
natives, l'icône dans la barre des menus et ⌥Espace pour une nouvelle demande.

## Lancer en développement

```sh
cd desktop && npm ci && npm start       # compile (esbuild) puis lance Electron
npm run check && npm test               # tsc + tests de logique (node:test)
```

Après `npm run desktop:dist` (qui refait `npm ci` dans `desktop/`), le binaire Electron de
développement est retéléchargé au premier `npm start`.

Pour « boby sur ce Mac », l'interface web doit être compilée à la racine du dépôt
(`node node_modules/vite/bin/vite.js build` → `dist/web` ; `npm run build` exige bubblewrap, donc Linux).

## Construire le `.dmg`

```sh
npm run desktop:dist          # depuis la racine du dépôt
```

Enchaîne : build web (`vite build` → `dist/web`), `npm ci` et compilation de l'app, puis
`scripts/stage-server.mjs` (copie du serveur boby avec ses dépendances de production dans
`desktop/build/server`, téléchargement de Node v24.21.0 arm64 et x64 avec vérification des sommes
SHA-256, fusion en un binaire universel dans `desktop/build/node`), enfin `electron-builder`.
Résultat : `desktop/release/boby-<version>-universal.dmg` (Apple Silicon et Intel).

L'app n'est **pas signée** (signature ad hoc seulement, sans laquelle macOS refuse un binaire
arm64). Au premier lancement d'une app téléchargée, macOS la bloque : clic droit > Ouvrir, ou
Réglages Système > Confidentialité et sécurité > « Ouvrir quand même ». Installée depuis le `.dmg`
construit sur le même Mac, elle s'ouvre directement.

Piège des versions non signées : l'app chiffre ses cookies avec une clé du Trousseau
(« boby Safe Storage »). Chaque nouvelle construction ad hoc a une signature différente, donc macOS
redemande l'accès à cette clé (« boby souhaite utiliser des informations confidentielles… ») et
l'app attend la réponse : cliquer « Toujours autoriser ». Avec une signature Developer ID, la
question ne revient plus d'une version à l'autre.

### Durcissement de l'app empaquetée

- Fusibles Electron (`electron-builder.config.cjs`) : `RunAsNode`, `NODE_OPTIONS` et
  `--inspect` coupés ; intégrité de l'archive ASAR vérifiée et app chargée seulement depuis elle ;
  cookies chiffrés ; pas de privilèges supplémentaires pour `file://` (les pages de l'app sont
  servies par `boby://app/`, jamais `file://`).
- Runtime renforcé avec trois droits (`entitlements.mac.plist`) : JIT, chargement des modules natifs
  (node-pty), micro pour la dictée (`NSMicrophoneUsageDescription`).
- Fenêtre boby : `contextIsolation`, `sandbox`, pas de `nodeIntegration`, aucun preload ; navigation
  limitée à l'origine boby ; permissions refusées sauf micro et copie.

### Signer et notariser (rien n'est fait ici)

Pour une app qui s'ouvre sans avertissement chez n'importe qui :

1. **Compte Apple Developer Program** : 99 $ par an, au nom de la société de Bibi
   (https://developer.apple.com/programs/). Aucun compte n'a été créé.
2. **Certificat « Developer ID Application »** créé dans ce compte et installé dans le Trousseau
   du Mac qui construit.
3. Construire avec ce certificat : `CSC_NAME="Developer ID Application: <Nom> (<TEAMID>)" npm run desktop:dist`
   (la config passe alors de l'ad hoc à cette identité ; runtime renforcé et droits ci-dessus sont
   déjà prêts).
4. **Notariser** le `.dmg` avec `notarytool` (Xcode) : créer un mot de passe d'app sur
   appleid.apple.com, puis
   `xcrun notarytool submit release/boby-*.dmg --apple-id <id> --team-id <TEAMID> --password <mot de passe d'app> --wait`,
   puis agrafer le ticket : `xcrun stapler staple release/boby-*.dmg`.
   electron-builder sait le faire lui-même (`mac.notarize`, variables `APPLE_ID`,
   `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`) une fois le compte ouvert.
5. Les mises à jour automatiques (`electron-updater`) exigent une app signée : à faire après.

## boby sur ce Mac : le serveur lancé par l'app

Si rien ne répond sur `127.0.0.1:8787`, l'app démarre elle-même le serveur boby
(`src/server-host.ts`) :

- dans un **vrai Node** lancé comme processus enfant : celui embarqué dans l'app
  (`Contents/Resources/node/`), ou le premier `node` du PATH en développement ; entrée
  `src/server/index.ts` du dépôt en développement, de `Contents/Resources/server/` une fois
  empaqueté ;
- environnement de l'utilisateur, plus le `PATH` de son shell de connexion (une app lancée du Finder
  n'a que `/usr/bin:/bin:…` : sans lui, ni `claude` ni `codex` ne seraient trouvés) ;
  données dans `~/Library/Application Support/boby/data` (`BOBY_DATA_ROOT`), jamais `<dépôt>/data` ;
- santé par `GET /api/health`, relance après un arrêt inattendu (1, 2, 4, 8, 16 s ; au-delà de
  5 échecs rapprochés, page « boby ne répond pas ») ;
- arrêt propre à la fermeture de l'app (SIGTERM, le serveur vide ses travaux ; forcé après 40 s) ;
  un serveur lancé à la main n'est jamais arrêté par l'app ;
- journal `~/Library/Application Support/boby/logs/serveur.log`, tournant à 10 Mo (3 anciens gardés),
  ouvrable par le menu Aide.

### Points à prouver de l'étude (§2.4), mesurés le 15 octobre 2026 sur ce Mac (Electron 44.5.1)

| Point | Résultat |
|---|---|
| `node:sqlite` dans le Node d'Electron | **OK** : Node 24.21.0, `DatabaseSync` en mémoire, lecture et écriture. |
| Serveur compilé en un seul fichier JS | **Inutile et bloqué.** Inutile : le Node d'Electron lit le TypeScript directement (`process.features.typescript = "strip"`), dans un `utilityProcess` aussi. Bloqué : esbuild produit bien un fichier de 5,7 Mo, mais 8 modules lisent des fichiers à côté de leur source (`import.meta.url`), dont `src/server/safety/asi01_detector.ts` (verrouillé) ; un seul fichier casserait ces lectures. Le serveur est donc livré tel quel, sources TypeScript + `node_modules`. |
| `node-pty` pour l'ABI d'Electron | **OK sans recompilation** : `node-pty` 1.1.0 est N-API (`node-addon-api`), le binaire préconstruit marche dans Electron. Piège : `spawn-helper` doit être exécutable (`chmod +x`), sinon « posix_spawnp failed ». |
| Le serveur lancé par `utilityProcess` lance les CLI et Docker | **Les CLI oui, le serveur entier non.** Depuis un `utilityProcess`, `claude --version` (2.1.300), `codex --version` (0.162.1), `node-pty` et le client `docker` s'exécutent (démon Docker non démarré sur ce Mac). Mais le serveur se relance lui-même par `process.execPath` (serveur MCP fichiers, `agentic/cli_driver.ts`, hooks Claude) : dans un `utilityProcess` c'est l'exécutable Electron, inutilisable comme Node sans RunAsNode, fusible que l'on coupe. **Repli retenu : un vrai Node en processus enfant**, embarqué dans l'app. |
| Fusibles Electron | **OK** : posés à l'empaquetage (voir plus haut), relus dans l'app construite (`npx @electron/fuses read`). |

### Point bloquant : le serveur actuel ne démarre pas sur un Mac

Depuis le confinement des missions (`src/server/jobs/sandbox_lifecycle.ts`, appelé par
`src/server/index.ts` au démarrage), le serveur **refuse de démarrer** sans un démon Docker
**dédié** décrit par l'environnement (`BOBY_DOCKER_REQUIRE_DEDICATED=1`, `DOCKER_HOST`, socket
contenant `/boby-docker/`, fichier d'époque publié et moteur en marche). C'est la configuration du
VPS (`deploy/systemd/boby.service`). Sur un Mac sans ce démon, le serveur s'arrête aussitôt
(« sandbox lifecycle: daemon Docker dédié non exigé ») : vrai aussi avec `npm start`, l'app n'y est
pour rien. L'app relance 5 fois puis affiche « boby ne répond pas » et le journal dit pourquoi.

Toute la mécanique de l'app (démarrage, santé, PATH, relance après `kill -9`, arrêt propre, port
libéré, aucun processus restant) a été prouvée avec le serveur laboratoire e2e de boby à la place
de `index.ts`. Replis possibles, à décider par Bibi (code de sécurité, hors de ce dossier) :

1. **Mode « poste Mac »** côté serveur : sans démon dédié, démarrer avec la cage marquée
   indisponible (les missions qui l'exigent sont refusées), comme le fait déjà `lifecycleProbe`
   quand la réconciliation n'est pas prouvée, au lieu d'un arrêt fatal. Recommandé.
2. Fournir sur Mac un démon dédié (Docker Desktop ou Colima avec un contexte à part) et le script
   qui publie son époque, comme sur le VPS. Lourd pour un utilisateur non technicien.
