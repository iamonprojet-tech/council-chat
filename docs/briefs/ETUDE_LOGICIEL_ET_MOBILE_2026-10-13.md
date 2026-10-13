# boby : logiciel à télécharger (Windows, Mac, Linux) puis application mobile

Étude produit et technique du 13 octobre 2026. Lecture seule du dépôt `~/council-chat-intel`
(aucun fichier du dépôt modifié). Sources web consultées le 13 octobre 2026, avec l'URL à
chaque fois ; les versions viennent du registre npm et de `nodejs.org/dist/index.json`
interrogés le même jour. Ce qui n'a pas pu être vérifié est écrit « non vérifié » ou
« estimation ».

Rappel des décisions déjà prises (plan v3.3, `docs/PLAN_ATTAQUE_BOBY_2026-2027.md`) :
licence propriétaire sans droit de modification (décision 7) ; application packagée
« Tauri/Electron, runtime hermétique, Windows inclus », choix technique en S9, livraison T2
(§4-E, décision g) ; validation sur l'ordinateur en profil Local, sur le téléphone en offre
en ligne (décision i) ; offre Local sur devis (décision b) ; spec 020 : passer d'abord par
WSL2 sous Windows (question fermée 2, recommandé oui).

---

## 0. La réponse en 10 lignes

1. **Bureau : Electron**, pas Tauri. boby est un serveur Node ; Electron embarque déjà Node
   (Electron 44.7.0 = Node 24.21.0), Tauri obligerait à livrer quand même un Node à côté
   (sidecar) et à tester l'interface sur trois moteurs web différents.
2. **Avant Electron, une étape « serveur local + navigateur »** signée, pour les pilotes
   techniques : rapide, et c'est le même serveur que celui qu'Electron lancera ensuite.
3. **Windows : WSL2 d'abord**, avec une distribution Linux « boby » fournie par nous
   (fichier `.wsl`). Le portage natif est un gros chantier (cage d'exécution, process,
   chemins, coffre) et touche du code de sécurité verrouillé.
4. **Protection du code : le contrat protège, la technique ralentit.** On empaquette,
   on minifie, on signe, on vérifie l'intégrité, on met une licence signée, et on garde
   côté serveur ce qui a de la valeur (relais mobile, catalogue, mises à jour, licences).
5. **Mobile : garder la PWA actuelle** (elle fait déjà les notifications et la dictée),
   ajouter un **appairage par QR code et un relais chiffré** pour joindre le boby installé,
   puis une **app Capacitor** (même code React) quand il faudra l'App Store et Face ID.
6. Coûts fixes de départ : environ **99 $/an Apple**, **25 $ une fois Google**,
   **120 $/an à 300 €/an pour la signature Windows** selon la voie.

---

## 1. Ce qu'est boby aujourd'hui (constaté dans le dépôt)

| Point | Constat | Où |
|---|---|---|
| Serveur | Node ≥ 22.18, TypeScript exécuté directement, Fastify, WebSocket, `node:sqlite` | `package.json`, guide 01 |
| Interface | React + Vite, compilée dans `dist/web` (7 Mo), servie par le serveur | guide 01 |
| PWA | `manifest.webmanifest`, `sw.js` (cache du shell, `push`, `notificationclick`) | `src/web/public/` |
| Écoute | `127.0.0.1:8787` seulement ; un proxy HTTPS est requis pour le téléphone | guide 01 |
| Connexion | token d'accès rangé dans le trousseau (macOS) ou `~/.config/council-chat/secrets.json` 0600 (Linux) | `src/server/keychain.ts` l. 1-24 |
| IA | lance les CLI officiels (claude, codex, gemini, kimi, grok) : 49 appels `spawn(...)` dans `src/server` | grep du 13 oct. |
| Cage | Docker rootless exigé (`runInSandbox: daemon Docker rootless requis`) | `src/server/jobs/docker-sandbox.ts` l. 673 |
| Build | `npm run build` exige `/usr/bin/bwrap` (Linux) ; ne concerne que la fabrication, pas le client | guide 01 |
| Module natif | `node-pty` 1.1.0 (préconstruit pour darwin et win32, arm64 et x64) | `node_modules/node-pty/prebuilds` |
| Taille | `node_modules` 366 Mo (dont Playwright) ; environ 99 000 lignes de serveur hors tests ; 524 fichiers de tests | `du`, `wc` du 13 oct. |
| Plateformes | macOS et Linux ; tests pensés pour le VPS Linux | guide 01, README |

**Point d'attention : Node 22.** Node 22 est en maintenance et s'arrête le **30 avril
2027** ; Node 24 est LTS jusqu'au 30 avril 2028 ; Node 26 devient LTS le 28 octobre 2026
(https://raw.githubusercontent.com/nodejs/Release/main/schedule.json, consulté le 13 oct.).
Un logiciel vendu en 2027 doit tourner sur Node 24 au minimum. C'est justement la version
qu'embarque Electron 44.

---

## 2. Question 1 : logiciel de bureau

### 2.1 Les trois options

**A. Serveur local + navigateur.** Un installateur signé dépose un Node privé et boby,
déclare un service (launchd sur Mac, systemd utilisateur sur Linux, service ou tâche au
démarrage sous Windows), puis ouvre `http://127.0.0.1:8787` dans le navigateur. Chrome et
Edge proposent alors « Installer l'application » grâce au manifeste existant, ce qui donne
une fenêtre et une icône. C'est presque ce qui existe déjà.

**B. Electron.** Une application qui contient Chromium et Node. Le processus principal
lance le serveur boby dans un processus séparé (`utilityProcess.fork`, « avec Node.js et les
Message ports activés », https://www.electronjs.org/docs/latest/api/utility-process) et
affiche l'interface dans une fenêtre. Version du jour : **electron 44.7.0** (npm, publiée le
7 oct. 2026), qui embarque **Chromium 152.0.7977.130 et Node.js 24.21.0**
(https://releases.electronjs.org/release/v44.7.0). Outils : **electron-builder 26.15.3**,
**electron-updater 6.8.9** (npm, 13 oct.).

**C. Tauri 2.** Une coquille en Rust qui utilise le moteur web du système : WebView2 sous
Windows, WebKitGTK 4.1 sous Linux (https://v2.tauri.app/start/prerequisites/), WebKit sous
macOS (non affiché sur la page consultée). Version du jour : **@tauri-apps/cli 2.12.2**,
**@tauri-apps/plugin-updater 2.13.3** (npm, 10 oct.). Pour un serveur Node, la doc Tauri
recommande de compiler le programme Node en binaire (avec `@yao-pkg/pkg`) et de le livrer en
« sidecar » ; elle précise que cela vaut « pour les systèmes de bureau seulement » et qu'un
processus long (un serveur) pose des questions de sécurité propres
(https://v2.tauri.app/learn/sidecar-nodejs/).

### 2.2 Comparaison

| Critère | A. Serveur + navigateur | B. Electron | C. Tauri 2 |
|---|---|---|---|
| Embarquer le serveur Node | Node privé livré à côté | **natif** (Node 24.21 dedans) | sidecar Node compilé à part (pkg ou SEA) |
| Taille de l'installateur | Node (~40-50 Mo, estimation) + boby | Chromium + Node + boby : ~100-150 Mo (estimation) | coquille < 600 Ko (chiffre Tauri, https://v2.tauri.app/start/) **+ Node sidecar** : le gain réel est faible pour boby |
| Mémoire | rien en plus du navigateur déjà ouvert | un Chromium de plus | moteur web du système, plus léger |
| Rendu de l'interface | le navigateur du client (variable) | **un seul moteur, figé** | trois moteurs (WebView2, WebKit, WebKitGTK) à tester |
| Sécurité de la coquille | rien à durcir ; risque : autre site du navigateur qui appelle `127.0.0.1` (déjà traité par la liste d'origines de boby) | checklist de 20 règles (isolation de contexte, sandbox, CSP, fusibles) https://www.electronjs.org/docs/latest/tutorial/security ; intégrité ASAR (macOS depuis Electron 16, Windows depuis 30) https://www.electronjs.org/docs/latest/tutorial/asar-integrity | modèle de permissions par capacités, coquille Rust ; le serveur Node reste aussi exposé que dans B |
| Coffre de secrets | à coder par OS (Windows : DPAPI à ajouter) | `safeStorage` : Trousseau (Mac), **DPAPI (Windows)**, libsecret ou kwallet (Linux) https://www.electronjs.org/docs/latest/api/safe-storage | plugin Stronghold ou trousseau (non vérifié) |
| Mises à jour signées | à construire soi-même (télécharger, vérifier une signature, remplacer, relancer) | `autoUpdater` intégré (Squirrel Mac et Windows) ; update.electronjs.org exige une app signée sous macOS https://www.electronjs.org/docs/latest/tutorial/updates ; electron-updater couvre aussi Linux AppImage (doc electron-builder non joignable le 13 oct., **non vérifié**) | plugin updater : signature **obligatoire et impossible à désactiver** (clé `tauri signer generate`) https://v2.tauri.app/plugin/updater/ |
| Signature de code | installateur `.pkg` / `.msi` / `.deb` à signer | outils intégrés (osx-sign, notarize, signature Windows via Artifact Signing ou jsign) https://www.electronjs.org/docs/latest/tutorial/code-signing | intégrée au bundler (non vérifié en détail) |
| Installation non-technicien | double-clic, puis un onglet de navigateur : moins « logiciel » | **double-clic, une icône, une fenêtre** : ce qu'attend un non-technicien | idem B |
| CLI d'IA et Docker | inchangé | inchangé (le serveur reste un processus Node normal) | inchangé dans le sidecar |
| Compétences | Node seulement | Node seulement | Node **+ Rust** |
| Retouche du code boby | faible | faible (lancement, coffre, chemins) | faible côté serveur + chaîne Rust à maintenir |

### 2.3 Ce qui compte vraiment pour boby

- **boby n'est pas une page web, c'est un serveur qui lance des programmes.** Le gros du
  travail (CLI, cage, base, routines) est dans Node. Electron l'héberge sans changer de
  langage ; Tauri ajoute une couche Rust qui ne fait que démarrer ce même Node.
- **La taille n'est pas un argument décisif ici** : avec Tauri il faut quand même livrer un
  Node complet (dizaines de Mo), et Playwright, s'il reste dans le produit, pèse plus que
  la coquille.
- **Une seule cible de rendu** évite des bugs d'interface propres à Safari/WebKit sur Mac et
  WebKitGTK sur Linux (terminal xterm, WebSocket, dictée).
- **Un même serveur pour tout** : le serveur reste lançable seul (`npm start` sur VPS, image
  Docker pour les techniciens, offre Local sur devis) ; Electron n'est qu'une façon de plus
  de le démarrer.

### 2.4 Points à prouver au prototype (jour 1 et 2)

1. `node:sqlite` disponible et stable dans le Node d'Electron 44 (**non vérifié**).
2. Exécution du TypeScript : ne pas compter sur l'exécution directe ; compiler le serveur en
   un seul fichier JavaScript (esbuild ou équivalent) avant l'empaquetage. Cela sert aussi la
   protection (§4).
3. `node-pty` recompilé pour l'ABI d'Electron.
4. Le serveur lancé par `utilityProcess` peut-il lancer à son tour les CLI et Docker ? (la
   page Electron ne le dit pas : **non vérifié**). Repli : processus Node séparé.
5. Fusibles Electron : couper `RunAsNode`, `NODE_OPTIONS`, `--inspect`, activer l'intégrité
   ASAR et « charger l'app seulement depuis l'ASAR ».

### 2.5 Signature de code et coûts annuels

| Plateforme | Ce qu'il faut | Coût | Source |
|---|---|---|---|
| macOS | Apple Developer Program : certificat Developer ID + notarisation (envoi à Apple, puis « agrafage » du ticket) | **99 $/an** ; le même compte sert pour iOS | https://developer.apple.com/programs/ |
| Windows, voie 1 | **Azure Artifact Signing** (ex Trusted Signing) : 9,99 $/mois (5 000 signatures), 99,99 $/mois (100 000) | **~120 $/an** | https://azure.microsoft.com/en-us/products/artifact-signing |
| | Conditions : abonnement Azure payant ; **personne physique : seulement États-Unis et Canada** ; **organisation : UE acceptée** (France donc OK via la société de Bibi) ; validation d'identité de 1 à 20 jours ouvrés ; pas de certificat EV ; la réputation SmartScreen « se construit automatiquement » avec les téléchargements | | https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart (mis à jour le 8 oct. 2026) ; https://learn.microsoft.com/en-us/azure/artifact-signing/faq (6 oct. 2026) |
| Windows, voie 2 | Certificat OV « dans le cloud » chez une autorité (Certum, SSL.com, DigiCert…) | ~110 à 190 €/an selon revendeurs (indicatif) | revendeurs, https://www.sslpoint.com/eu/code-signing/ ; **prix officiel non consulté** |
| Windows, voie 3 | Certificat EV | ~200 à 310 €/an (indicatif, revendeurs) ; **n'apporte plus de réputation SmartScreen immédiate** depuis 2024 selon SSL.com (`[source secondaire]`) | https://ssl.com/faqs/which-code-signing-certificate-do-i-need-ev-ov/ |
| Toutes | Durée maximale d'un certificat de signature de code : **460 jours** depuis le 1er mars 2026 (ballot CSC-31) ; donc renouvellement environ tous les 15 mois | | https://www.digicert.com/blog/understanding-the-new-code-signing-certificate-validity-change (`[source secondaire]`, texte du CA/B Forum non consulté) |
| Linux | Pas de signature imposée ; signer les dépôts apt/rpm et un manifeste de sommes de contrôle avec une clé GPG (comme Anthropic pour Claude Code) | 0 € | https://code.claude.com/docs/en/setup |

**Recommandation signature Windows** : voie 1 (Artifact Signing) au nom de la société de
Bibi, dès qu'elle a un identifiant d'entreprise et un domaine à son nom ; voie 2 en secours
si la validation échoue. Ne pas payer un EV pour SmartScreen.

### 2.6 Recommandation question 1

- **Étape 1 (pilotes techniques, S9)** : option A, « serveur local + navigateur », avec un
  installateur signé par plateforme et un service qui démarre seul. Peu de code, utile tout
  de suite, et c'est la base de l'étape 2.
- **Étape 2 (T2, tous métiers)** : **Electron** autour du même serveur, avec mises à jour
  signées, coffre `safeStorage`, fenêtre, icône dans la barre, assistant du premier
  lancement. Tauri reste une option si un jour le serveur quitte Node, ce qui n'est pas prévu.

---

## 3. Question 2 : Windows

### 3.1 Ce qui casse en natif (relevé dans le code le 13 octobre)

| Sujet | Constat dans boby | Ce qu'il faut sous Windows | Poids |
|---|---|---|---|
| **Cage d'exécution** | Docker **rootless** exigé, refus sinon (`docker-sandbox.ts` l. 673, `workspace-sandbox.ts` l. 204) ; 26 fichiers parlent de Docker | Docker rootless n'existe pas sous Windows. Docker Desktop tourne lui-même dans WSL2 et est **payant** au-delà de 250 salariés ou 10 M$ de chiffre d'affaires (https://docs.docker.com/subscription/desktop-license/). Il faut un autre moteur de cage (spec 015 : « Windows : moteur à instruire ») | **très lourd**, touche la sécurité |
| bubblewrap | seulement au build (`npm run build`) et en TODO dans `jobs/runner.ts` | rien côté client : on construit sur une CI Linux | nul |
| Lancement des CLI | 49 `spawn(...)` ; les CLI installés par npm sont des `.cmd` sous Windows | depuis avril 2024, Node **refuse** de lancer un `.cmd` ou `.bat` sans `shell: true` (erreur `EINVAL`, CVE-2024-27980, https://nodejs.org/en/blog/vulnerability/april-2024-security-releases-2) ; or `shell: true` rouvre le risque d'injection : il faut résoudre le vrai binaire `.exe` ou le script `.js` | moyen |
| Arrêt des processus | 11 `detached: true` et 10 `process.kill(-pid)` (tuer tout un groupe) | les groupes de processus POSIX n'existent pas : `taskkill /T /F` ou Job Objects | moyen, touche le garde-fou et les coupe-circuits |
| Shell | 49 usages de `bash` ou `sh -c` ; 28 chemins en dur `/usr/bin`, `/bin` (dont `/usr/bin/security`) | PowerShell ou Git Bash, chemins à résoudre | moyen |
| Droits fichiers | 106 `chmod` ou `mode: 0o…` (secrets 0600, dossiers 0700) | sans effet sous Windows : ACL ou DPAPI | moyen, touche les secrets |
| Coffre | `keychain.ts` : Trousseau macOS ou fichier 0600 Linux | DPAPI ou Gestionnaire d'identifiants (ou `safeStorage` d'Electron) | faible à moyen |
| Confinement des chemins | 328 usages de `realpath`, `lstat`, liens symboliques (dossiers autorisés, worktrees) | lettres de lecteur, casse ignorée, chemins UNC, jonctions : **toute la logique de confinement est à revalider** ; une partie est dans `src/server/safety/`, **verrouillé (ASI01), modifiable par Bibi seul** | lourd, sécurité |
| Dossiers de données | 25 fichiers utilisent `homedir()`, `.config`… | `%APPDATA%` / `%LOCALAPPDATA%` | faible |
| Tests | 524 fichiers de tests pensés pour Linux | CI Windows à créer, tests à adapter | lourd |

**Côté CLI d'IA, la situation est bonne** :
- Claude Code tourne nativement sous Windows 10 1809+ ; Git for Windows optionnel ; mais
  **sa sandbox n'est « pas supportée » en natif, seulement sous WSL2**
  (https://code.claude.com/docs/en/setup, consulté le 13 oct.).
- Codex tourne nativement avec une sandbox Windows (mode `mxc` recommandé, sinon `elevated`
  ou `unelevated`) ; WSL2 est optionnel (https://learn.chatgpt.com/docs/windows/windows-sandbox).
- Gemini, Kimi, Grok sous Windows : **non vérifié**.

### 3.2 WSL2 : ce que ça donne

- Installation : `wsl --install` dans un PowerShell **administrateur**, puis **redémarrage** ;
  Windows 10 2004 (build 19041) ou plus, ou Windows 11
  (https://learn.microsoft.com/en-us/windows/wsl/install, mis à jour le 2 juin 2026).
- **On peut livrer notre propre distribution** : un fichier `.wsl` (archive Linux renommée),
  installable par **double-clic** ou `wsl --install --from-file`, avec un premier lancement
  scripté, une icône dans le menu Démarrer ; WSL 2.4.4 ou plus
  (https://learn.microsoft.com/en-us/windows/wsl/build-custom-distro).
- Dans cette distribution, boby est **le même serveur Linux** : Docker rootless,
  bubblewrap, tests, coffre fichier 0600, CLI Linux. **Zéro portage, même modèle de sécurité.**
- Limites : droits administrateur et redémarrage la première fois ; la virtualisation doit
  être active dans le BIOS ; certains PC d'entreprise bloquent WSL ; les fichiers du client
  sous `C:\` sont lents vus depuis Linux (à mesurer) ; l'accès à `localhost` depuis Windows
  vers WSL2 est normalement transmis (**non vérifié** pour notre cas, à tester).

### 3.3 Effort estimé (estimations, pas des devis)

| Voie | Contenu | Effort |
|---|---|---|
| **W1. WSL2 « technique »** | distribution `.wsl` boby (Node, boby, Docker rootless, outils), script de premier lancement, doc | **S** : 1 à 2 semaines |
| **W2. Application Windows qui pilote WSL2** | l'app Electron Windows vérifie WSL, propose de l'installer (une fois, avec redémarrage), importe la distribution boby, démarre le serveur dedans, ouvre la fenêtre ; mises à jour de la distribution par l'app | **M** : 3 à 5 semaines |
| **W3. Portage natif** | tout le tableau 3.1, plus un moteur de cage Windows à choisir et à faire auditer, plus une CI Windows | **L** : 2 à 4 mois, avec une revue de sécurité tierce ; une partie relève de Bibi seul (`safety/`) |

### 3.4 Recommandation question 2

1. **W1 tout de suite** pour les pilotes Windows techniques (conforme à la spec 020,
   question 2).
2. **W2 avec l'application Electron (T2)** : le client voit un logiciel Windows normal ;
   dessous, c'est le boby Linux. Une seule base de code à sécuriser.
3. **W3 seulement si** des clients refusent WSL (PC verrouillés) en nombre mesuré, et après
   que la spec 015 a choisi le moteur de cage Windows. Pas avant.

---

## 4. Question 3 : protéger le code d'un logiciel propriétaire installé

Le plan le dit déjà (§7, l. 264) : une application Node installée est lisible par son
détenteur. Ce qui suit dit ce que chaque technique apporte vraiment.

| Technique | Ce qu'elle fait | Limite honnête |
|---|---|---|
| **Empaquetage en un fichier + minification** (esbuild ou équivalent) | supprime noms, commentaires, structure des dossiers | se relit avec un reformateur ; c'est surtout de l'hygiène |
| **Archive ASAR + intégrité ASAR** (Electron) | l'app refuse de démarrer si l'archive est modifiée (macOS, Windows) | vérifie l'intégrité, **ne cache pas** le contenu ; l'archive s'extrait |
| **Obscurcissement** (javascript-obfuscator 5.9.0, npm 13 oct.) | renomme, chiffre les chaînes, brouille le flux | ralentit l'exécution et rend les incidents client difficiles à déboguer ; se défait en partie |
| **Bytecode V8** (bytenode 1.7.0) | livre du bytecode au lieu du source | lié à la version exacte de V8 : casse à chaque mise à jour d'Electron ou de Node ; reste analysable |
| **Exécutable unique Node (SEA)** | `node --build-sea` (depuis Node 25.5), un seul binaire, cache de code optionnel ; statut « 1.1, développement actif » ; les modules natifs (`node-pty`) doivent être extraits sur disque pour être chargés (https://nodejs.org/api/single-executable-applications.html, doc v26.11.1) | le script est dans le binaire, **pas chiffré** ; et Electron rend SEA inutile pour le bureau |
| **Binaire compilé** (réécrire en Rust ou Go) | vraie difficulté de lecture | réécriture complète : hors de question |
| **Licence par clé signée** | fichier de licence signé (Ed25519) vérifié au démarrage, hors ligne possible ; activation en ligne en option | une vérification côté client **se contourne** en modifiant le code ; elle sert à garder les clients honnêtes honnêtes et à prouver une violation |
| **Partie hébergée par l'éditeur** | ce qui ne tourne pas chez le client ne se copie pas | doit rester compatible avec l'offre Local sur devis (sans sortie réseau) |
| **Marquage par client** | identifiant de licence glissé dans chaque build | ne bloque rien ; permet de **remonter une fuite** |

Preuve par l'exemple : l'outil REA de Bibi expose déjà `recover_javascript_sources`,
`analyze_javascript_application` et `capture_electron_scenario`. Ce que Bibi sait faire,
un concurrent le sait aussi.

**Recommandation question 3** :
1. **Le contrat d'abord** (CLUF propriétaire, CGV, décision 7) : c'est la vraie protection.
2. **Hygiène technique** : serveur compilé en un fichier minifié, ASAR + intégrité + fusibles,
   binaires signés, licence signée vérifiée au démarrage, marquage par client.
3. **Valeur côté serveur** pour les offres en ligne : relais mobile (§5), catalogue d'outils
   et packs métier mis à jour, service de licences, mises à jour. Pour l'offre Local sur
   devis : licence signée hors ligne + contrat + accès support journalisé.
4. **Pas d'obscurcissement lourd ni de bytecode** : coût de maintenance élevé pour un gain
   faible.

---

## 5. Question 4 : le mobile, plus tard

### 5.1 Ce que la PWA fait déjà (constaté)

- Manifeste et icônes ; service worker qui met en cache le shell de l'interface.
- **Notifications Web Push** (clés VAPID créées au premier démarrage) : approbations,
  confirmations d'outil, fins de run, garde-fou, résultats de routines
  (guide 07, `sw.js` l. 74 et 94).
- Dictée dans Safari iOS et Chrome Android (guide 03).
- Limite actuelle : il faut un **HTTPS joignable** depuis le téléphone (aujourd'hui le
  proxy du VPS) ; un boby installé sur un PC chez le client ne l'est pas.

### 5.2 Limites iOS de la PWA

- Web Push seulement depuis **iOS/iPadOS 16.4**, seulement pour une app **ajoutée à l'écran
  d'accueil** (`display: standalone`), et l'autorisation doit suivre un geste de
  l'utilisateur (https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/,
  16 févr. 2023). L'étape « Partager → Sur l'écran d'accueil » perd des non-techniciens.
- Pas de présence dans l'App Store (recherche, confiance).
- Pas de Face ID natif pour signer une approbation (WebAuthn, une clé d'accès, est possible
  en PWA : piste à étudier, **non vérifié** pour notre usage).
- Pas d'exécution en arrière-plan ; widgets impossibles.

### 5.3 Les options d'application

| Option | Version du jour (npm, 13 oct.) | Réutilise l'interface React | Notifications | Avis |
|---|---|---|---|---|
| **PWA actuelle** | (déjà là) | oui, c'est elle | Web Push | **v1 du mobile** |
| **Capacitor** | @capacitor/core 8.5.3, push-notifications 8.1.3 | **oui** (enveloppe native autour du même code web) | APNs sur iOS, Firebase (FCM) sur Android (https://capacitorjs.com/docs/apis/push-notifications) | **meilleur rapport effort/résultat** |
| React Native + Expo | react-native 0.87.1, expo 57.0.28 | **non** : interface à réécrire en composants natifs | APNs + FCM, nécessite un « development build » (https://docs.expo.dev/push-notifications/push-notifications-setup/) | trop cher pour une télécommande |
| Tauri mobile | Tauri 2.12 | oui en principe | à brancher | iOS demande Xcode complet, Android Studio + NDK, plus Rust (https://v2.tauri.app/start/prerequisites/) ; écosystème mobile plus jeune (avis, non mesuré) |

### 5.4 Rôle du mobile : une télécommande

Le téléphone ne fait pas travailler les IA. Il sert à :
1. **Valider** (approuver ou refuser un effet précis : PR, envoi, commande) ;
2. **Être prévenu** (notifications) ;
3. **« Ma journée »** (ce qui attend, ce qui a été fait, coûts) ;
4. **La voix** (dicter une demande, écouter un résumé).

### 5.5 Joindre le boby installé de façon sûre

| Voie | Principe | Pour | Contre |
|---|---|---|---|
| **Relais boby (éditeur)** | le PC ouvre une connexion **sortante** vers un relais ; le téléphone se connecte au relais ; appairage par **QR code** affiché par le PC ; messages **chiffrés de bout en bout** avec des clés échangées au QR (le relais ne voit que des métadonnées) | rien à configurer chez le client ; aucun port ouvert ; c'est une **partie serveur** qui a de la valeur (§4) ; colle à la décision i (validation sur le téléphone en offre en ligne) | à construire et à exploiter ; doit apparaître dans la matrice des flux (spec 016) |
| Tailscale | réseau privé entre PC et téléphone | gratuit jusqu'à 6 utilisateurs, appareils illimités ; 8 $/utilisateur/mois en Standard (https://tailscale.com/pricing) | une app de plus à installer chez le client ; dépendance à un tiers américain |
| Ouvrir un port ou un tunnel public | exposer boby sur Internet | | **à proscrire** pour un poste client |

Deux règles de sécurité :
- Une approbation venue du téléphone est un **objet lié** (spec 011 : action, arguments,
  expiration), **signé par une clé de l'appareil** créée à l'appairage ; le serveur
  revérifie avant exécution. Un appareil se révoque depuis le PC.
- En profil **Local** (offre Local sur devis), pas de relais : la validation se fait sur
  l'ordinateur (décision i). Le relais est une option des offres en ligne.

### 5.6 Recommandation question 4 et prérequis

1. **Maintenant** : rien à refaire, la PWA suffit pour Bibi et les pilotes servis par le VPS.
2. **Avec l'application de bureau** : appairage QR + relais chiffré, pour que la PWA joigne
   un boby installé. Écrans téléphone dédiés : « À valider », « Ma journée », dictée.
3. **Ensuite** : app **Capacitor** (iOS puis Android) quand il faut l'App Store, des
   notifications iOS sans l'étape écran d'accueil, et Face ID pour signer les approbations.
4. Prérequis : compte Apple (le même que pour macOS, 99 $/an) ; compte Google Play **25 $
   une fois**, avec, pour les comptes personnels créés après le 13 nov. 2023, des exigences
   de test avant publication (https://support.google.com/googleplay/android-developer/answer/6112435 ;
   détail non consulté) : un **compte organisation** au nom de la société évite d'en dépendre
   (**non vérifié**) ; projet Firebase pour les notifications Android ; relais déployé.
   Risque App Store : une app qui n'est qu'un site enveloppé peut être refusée pour
   « fonctionnalité minimale » (règle connue des guidelines Apple, **non vérifiée** à la date
   du jour) : d'où l'intérêt des fonctions natives (Face ID, notifications actionnables).

---

## 6. Question 5 : plan par étapes, coûts, risques

### 6.1 Plan

| Étape | Taille | Contenu | Quand (plan v3.3) |
|---|---|---|---|
| 0 | S | Passer le serveur sur **Node 24** ; compiler le serveur en un fichier (esbuild) ; vérifier `node:sqlite` et `node-pty` | avant S9 |
| 1 | S | Installateur « serveur local + navigateur » signé (Mac `.pkg` notarisé, Linux `.deb`/AppImage + GPG) ; service qui démarre seul ; token remis automatiquement au navigateur (fini le copier-coller du trousseau) | S9 |
| 2 | S | Windows W1 : distribution `.wsl` boby pour pilotes techniques | S9-S10 |
| 3 | M | Prototype Electron (Mac d'abord) : serveur en processus séparé, fusibles, ASAR + intégrité, `safeStorage`, mises à jour signées, assistant du premier lancement | S10-S12 |
| 4 | M | Electron Windows piloteur de WSL2 (W2) ; signature Artifact Signing ; CI de build sur les trois OS | T2 |
| 5 | M | Licence signée + marquage par client ; service de licences | T2 |
| 6 | M | Relais chiffré + appairage QR ; écrans téléphone « À valider », « Ma journée » | T2 |
| 7 | L | App Capacitor iOS et Android | T3 |
| 8 | L | Portage Windows natif (W3), seulement si la demande est mesurée | T3-T4 ou jamais |

### 6.2 Coûts fixes

| Poste | Coût | Remarque |
|---|---|---|
| Apple Developer Program | 99 $/an | macOS (Developer ID, notarisation) + iOS |
| Signature Windows | ~120 $/an (Artifact Signing Basic) ou ~110-190 €/an (OV cloud, indicatif) | Artifact Signing exige une **organisation** en France |
| Google Play | 25 $ une fois | Android |
| Linux | 0 € | clé GPG |
| Relais mobile | quelques €/mois sur le VPS existant (estimation) | à chiffrer avec la spec 016 |
| Tailscale (si choisi par un client) | 0 à 8 $/utilisateur/mois, payé par le client | optionnel |
| Machines de build | Mac obligatoire pour signer et notariser ; Windows en CI | estimation : CI hébergée, à chiffrer |
| **Total de départ** | **environ 250 à 350 €/an** hors temps de travail | |

### 6.3 Risques et parades

| Risque | Parade |
|---|---|
| `node:sqlite` ou `node-pty` ne fonctionnent pas dans Electron | prototype jour 1 ; repli : serveur dans un Node séparé livré avec l'app |
| Electron trop lourd pour des PC 8 Go avec la petite IA (spec 020) | mesurer sur les trois machines de la spec 020 avant de promettre |
| WSL2 bloqué (PC d'entreprise, BIOS) | détecter et le dire avant l'achat ; offre en ligne ou W3 si la demande le justifie |
| Validation d'identité Azure refusée ou longue (1 à 20 jours ouvrés) | lancer dès que la société existe ; OV cloud en secours |
| Avertissement SmartScreen sur les premières versions | signer toujours avec la même identité ; prévenir les pilotes ; la réputation monte avec les téléchargements |
| Copie du code | contrat + licence signée + marquage + valeur côté serveur ; pas de promesse « code illisible » |
| Mise à jour automatique compromise | signatures vérifiées (Tauri l'impose, Electron via la signature OS), clés en HSM ou service cloud, retour arrière prévu (spec 014) |
| Refus App Store | fonctions natives réelles (Face ID, notifications actionnables) ; la PWA reste en place |
| Cage d'exécution absente sur Mac client | sujet de la spec 015 (moteur par plateforme) : ne pas vendre l'exécution isolée sur Mac avant |

---

## 7. Questions fermées pour Bibi

1. **Bureau** : on part sur **Electron** pour l'application packagée (et on abandonne Tauri) ?
   *Recommandé : oui.*
2. **Étape 1** : on livre d'abord un installateur « serveur local + navigateur » signé pour
   les pilotes, avant l'application Electron ? *Recommandé : oui.*
3. **Windows** : WSL2 avec une distribution boby fournie par nous, puis une application
   Windows qui la pilote, et **pas** de portage natif avant d'avoir des clients qui le
   demandent ? *Recommandé : oui.*
4. **Société** : la signature Windows et les comptes Apple et Google sont pris **au nom de
   la société** (pas en nom propre) ? *Recommandé : oui* (Artifact Signing refuse les
   particuliers hors États-Unis et Canada).
5. **Node 24** : on passe le serveur de Node 22 à Node 24 avant le packaging ?
   *Recommandé : oui* (Node 22 s'arrête le 30 avril 2027).
6. **Protection** : on renonce à l'obscurcissement lourd et au bytecode, et on mise sur
   contrat + licence signée + marquage + valeur côté serveur ? *Recommandé : oui.*
7. **Mobile** : la PWA reste l'application mobile jusqu'à l'app Capacitor, avec un relais
   chiffré par QR code construit par nous (et non Tailscale imposé au client) ?
   *Recommandé : oui.*
8. **Playwright** : on le sort de l'installateur de base (téléchargé à la demande) pour
   alléger le logiciel ? *Recommandé : oui* (il sert à l'adaptateur MCP `mcp/gateway/adapters/playwright.ts`, qui peut télécharger son navigateur au premier usage).

---

## Sources consultées le 13 octobre 2026

- Registre npm (`npm view`) : electron 44.7.0, electron-builder 26.15.3, electron-updater 6.8.9,
  @tauri-apps/cli 2.12.2, @tauri-apps/plugin-updater 2.13.3, @capacitor/core 8.5.3,
  @capacitor/push-notifications 8.1.3, expo 57.0.28, react-native 0.87.1, bytenode 1.7.0,
  javascript-obfuscator 5.9.0, node-pty 1.1.0.
- https://nodejs.org/dist/index.json (Node 26.11.1 du 7 oct., Node 24.21.0 LTS) ;
  https://raw.githubusercontent.com/nodejs/Release/main/schedule.json
- https://releases.electronjs.org/release/v44.7.0
- https://www.electronjs.org/docs/latest/tutorial/security ;
  https://www.electronjs.org/docs/latest/tutorial/asar-integrity ;
  https://www.electronjs.org/docs/latest/tutorial/updates ;
  https://www.electronjs.org/docs/latest/tutorial/code-signing ;
  https://www.electronjs.org/docs/latest/api/safe-storage ;
  https://www.electronjs.org/docs/latest/api/utility-process
- https://v2.tauri.app/start/ ; https://v2.tauri.app/start/prerequisites/ ;
  https://v2.tauri.app/learn/sidecar-nodejs/ ; https://v2.tauri.app/plugin/updater/
- https://github.com/yao-pkg/pkg
- https://nodejs.org/api/single-executable-applications.html (doc v26.11.1)
- https://nodejs.org/en/blog/vulnerability/april-2024-security-releases-2
- https://developer.apple.com/programs/
- https://azure.microsoft.com/en-us/products/artifact-signing ;
  https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart ;
  https://learn.microsoft.com/en-us/azure/artifact-signing/faq
- https://www.digicert.com/blog/understanding-the-new-code-signing-certificate-validity-change
- https://ssl.com/faqs/which-code-signing-certificate-do-i-need-ev-ov/ ;
  https://www.sslpoint.com/eu/code-signing/ (prix revendeur, indicatifs)
- https://code.claude.com/docs/en/setup ;
  https://learn.chatgpt.com/docs/windows/windows-sandbox
- https://learn.microsoft.com/en-us/windows/wsl/install ;
  https://learn.microsoft.com/en-us/windows/wsl/build-custom-distro
- https://docs.docker.com/subscription/desktop-license/
- https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/
- https://capacitorjs.com/docs/apis/push-notifications ;
  https://docs.expo.dev/push-notifications/push-notifications-setup/
- https://support.google.com/googleplay/android-developer/answer/6112435
- https://tailscale.com/pricing

Non consultés ou non joignables : doc electron-builder sur l'auto-update (404 le 13 oct.),
page Apple sur la notarisation (contenu non rendu), texte officiel du CA/B Forum, grille
officielle Certum.
