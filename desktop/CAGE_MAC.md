# L'espace isolé (la cage) de boby sur Mac

Étude et mise en œuvre du 15 octobre 2026, sur le Mac de Bibi (MacBook Apple Silicon, macOS 27.0.1,
build 26A434 ; Docker Desktop 4.88.1 installé, Lima 2.2.0 installé par Homebrew).

## Conclusion

**La cage fonctionne sur ce Mac, sans rien relâcher de la sécurité du VPS.** Elle tourne dans une
petite VM Linux (Lima, sur le Virtualization.framework d'Apple) qui porte un **daemon Docker rootless
dédié à boby**, exactement le modèle du VPS (`deploy/systemd/user/boby-docker.service`) : socket
propre à boby, époque du daemon publiée et revérifiée avant chaque commande, conteneurs sans
privilège. Le serveur boby n'a reçu aucune exception « Mac » : il fait les mêmes contrôles qu'en
production.

Prouvé en vrai le 15 octobre (labo jetable, captures dans
`boby-wip-plan-v3-20261013/desktop/captures/v2/`) : l'app démarre « boby sur ce Mac », le serveur
démarre avec la cage prête (`writeEnabled: true`), et une tâche `npm test` lancée dans un projet
s'exécute **dans la cage** : noyau Linux 6.8 de la VM, aucun réseau, racine en lecture seule
(`EROFS`), aucune capability (`CapEff 0`), `NoNewPrivs 1`, root du conteneur = utilisateur non
privilégié de la VM (`uid_map 0 501 1`). Un redémarrage du daemon pendant que le serveur tourne
ferme aussitôt les admissions (`runtime lifecycle non prêt ou identité daemon modifiée`), comme sur
le VPS.

**Docker Desktop n'est pas retenu comme moteur de la cage** (son client `docker` sert, lui, à parler
à la VM). L'accepter obligerait à lever trois exigences de la cage (voir plus bas) : ce serait
affaiblir la sécurité, ce que Bibi exclut. Sans espace isolé prêt (Lima absent, VM non préparée ou
qui ne démarre pas), l'app lance le serveur en **poste sans cage** : il sert l'interface et refuse
toute action qui exige la cage, avec le message « Cette action a besoin de l'espace isolé, pas encore
disponible sur ce Mac ».

## Ce que fait l'app

| Étape | Où | Quoi |
|---|---|---|
| Préparer (une fois) | Réglages > Espace isolé > « Préparer » (PR des réglages) | `limactl create` avec `cage/boby-docker.yaml` (Ubuntu 24.04 arm64, Docker CE du dépôt APT signé de Docker, daemon root masqué, daemon rootless de l'utilisateur), montages limités aux dossiers des cages, puis construction de l'image `boby-workspace-executor:v1`. Environ 1 min ici une fois l'image Ubuntu en cache (3,2 Go de cache Lima au premier téléchargement) ; la VM occupe 3,6 Go sur disque, 2 processeurs et 4 Go de mémoire au plus quand elle tourne. |
| Démarrer | au lancement de « boby sur ce Mac » | si la VM est arrêtée, `limactl start` ; attente du daemon et de l'époque ; puis serveur lancé avec la frontière du daemon dédié (`BOBY_DOCKER_REQUIRE_DEDICATED=1`, socket `~/.lima/boby-docker/sock/docker.sock`, fichier d'époque, data-root du daemon). |
| Sinon | | serveur en poste sans cage (`BOBY_SANDBOX_ABSENT=1`), et aucune variable héritée (`DOCKER_HOST`…) ne peut faire passer un autre daemon pour la cage. `NODE_ENV` de développement ou de test n'est jamais transmis (en `development`, l'executor exécuterait directement sur le Mac) ; `production` garde ses protections. |

La VM ne voit **que** les dossiers que les cages montent : projets, `sandbox-gw-tmp`,
`sandbox-results`, `egress-tmp`, `agentic-inputs`, `sandboxes`, `editor-workspace`, et le dossier de
l'époque. Ni la base, ni les journaux, ni le dossier personnel. Une VM préparée pour d'autres dossiers
est refusée (« préparé pour un autre dossier »).

## Pourquoi boby refuse Docker Desktop (contrôles exacts)

1. **Daemon dédié** (`src/server/jobs/sandbox_lifecycle.ts`, `sandboxDockerDaemonBoundaryFromEnv`) :
   le socket doit contenir `/boby-docker/` et n'être aucun socket partagé. Celui de Docker Desktop
   (`~/.docker/run/docker.sock`) sert à tous les conteneurs de l'utilisateur : la réconciliation des
   résidus et la preuve d'identité du daemon n'auraient plus de sens.
2. **Époque** : un fichier 0600 publié à chaque démarrage du daemon (identifiant d'invocation
   systemd, identité du moteur, data-root), relu avant chaque commande Docker. Docker Desktop n'a pas
   de point d'accroche équivalent.
3. **Rootless** (`isDockerRootless`, `SecurityOptions` contient `name=rootless`). Docker Desktop
   n'a pas de mode rootless ; ses conteneurs tournent « as root with limited capabilities inside the
   Docker Desktop VM by default » (https://docs.docker.com/security/faqs/containers/). L'isolation par
   user namespaces (Enhanced Container Isolation) est réservée à l'abonnement Business
   (https://docs.docker.com/security/for-admins/hardened-desktop/enhanced-container-isolation/).
   Non vérifié en vrai : Docker Desktop n'a pas été démarré pour cette étude (inutile, la VM Lima
   suffit).
4. **Partage de fichiers** : par défaut Docker Desktop partage `/Users`, `/Volumes`, `/private`,
   `/tmp` et `/var/folders` avec sa VM
   (https://docs.docker.com/desktop/settings-and-maintenance/settings/). Une évasion de conteneur
   y atteindrait tout le dossier personnel ; la VM de boby ne voit que ses dossiers de travail.

Trouvé au passage et corrigé (#294) : l'écriture dans un projet jugeait « rootless » sur le seul
chemin du socket, et `~/.docker/run/docker.sock` passait pour rootless.

**Licence Docker Desktop** : gratuit pour l'usage personnel, l'enseignement, l'open source non
commercial et les petites entreprises (« fewer than 250 employees AND less than $10 million in annual
revenue »), sinon abonnement (Pro, Team, Business : 9 $, 15 $ et 24 $ par utilisateur et par mois en
annuel d'après https://www.docker.com/pricing/ ; prix mensuel exact de Business à revérifier).
Conditions : https://docs.docker.com/subscription/desktop-license/. Pour un boby vendu à des
clients, cela pèserait sur eux : la cage Lima n'en dépend pas (Lima est sous licence Apache-2.0).

## Comparaison

| Moteur | Rootless dédié | Ce qu'une évasion atteint | Licence | Verdict |
|---|---|---|---|---|
| VPS (référence) | oui | l'utilisateur `ubuntu` du VPS : données de boby comprises | — | — |
| **Lima + Docker rootless (retenu)** | oui, même daemon que le VPS | un utilisateur non privilégié d'une VM qui ne voit que les dossiers de travail des cages | Apache-2.0 (Lima v2.2.1 du 3 oct. 2026, https://github.com/lima-vm/lima/releases) | retenu |
| Docker Desktop | non (root dans sa VM ; ECI en Business) | la VM, qui voit tout `/Users` par défaut | payant au-delà de 250 salariés ou 10 M$ | refusé |
| Apple `container` 1.5.0 (29 sept. 2026) | sans objet : une VM légère par conteneur | la VM du conteneur | Apache-2.0 | prometteur, pas maintenant : macOS 26+ et Apple Silicon seulement, pas d'option `no-new-privileges`, **pas d'API Docker** (issue #66 « not planned ») : il faudrait un second moteur de cage dans le serveur (https://github.com/apple/container) |
| Colima 0.10.3 | non (« Docker is running in the virtual machine as the root user », issue #1458) | la VM | MIT | refusé |
| OrbStack | non documenté ; une VM à noyau partagé | — | payant en usage commercial (8 $/utilisateur/mois) | refusé |
| Podman machine | oui dans la VM | la VM, qui monte `$HOME` par défaut | Apache-2.0 (non vérifié à la source) | possible, sans avantage sur Lima |

Sources des alternatives : https://formulae.brew.sh/formula/container,
https://github.com/apple/container/issues/66, https://github.com/abiosoft/colima/issues/1458,
https://orbstack.dev/pricing, https://docs.orbstack.dev/architecture,
https://docs.podman.io/en/latest/markdown/podman-machine-init.1.html. `container` n'est pas
installé sur ce Mac (`container not found`) ; il le serait par Homebrew (formule 1.5.0) ou par son
paquet signé.

## Ce qui reste et risques

- **Prérequis** : Lima (`brew install lima`) et un client `docker` (celui de Docker Desktop, ou
  `brew install docker`). Pour un utilisateur non technicien, il faudra embarquer `limactl` dans l'app
  (Apache-2.0) : à faire avec la signature Apple.
- **Images** : seule l'image de travail (`boby-workspace-executor:v1`, commandes de projet) est
  construite. Les images des agents (Claude, Codex), de la passerelle d'authentification et du proxy
  de sortie ne le sont pas encore : ces tâches sont refusées (« image absente »), jamais exécutées
  hors cage.
- **Construction de site statique** : la collecte du résultat (`collectStaticArtifact`) exige Linux
  (descripteurs ancrés). La construction tourne dans la cage puis échoue à la collecte : à porter.
- **Dans la VM**, l'utilisateur a `sudo` sans mot de passe (défaut de Lima) : une évasion de conteneur
  puis de rootless donnerait root **dans la VM**, qui ne voit toujours que les dossiers de travail ; et
  la VM joint les services du Mac via `host.lima.internal` (réseau utilisateur de Lima), dont le
  serveur boby (authentifié). À durcir : retirer `sudo` après la préparation si `limactl stop` le
  permet, couper l'accès à l'hôte.
- **Pont des hooks CLI** (socket Unix monté dans la cage) : un socket ne traverse pas virtiofs ;
  sans effet tant que `cli_hooks.enabled` reste éteint.
- Docker Desktop et la VM de boby peuvent coexister ; ils ne partagent rien.

## Changements dans le dépôt

| PR | Contenu |
|---|---|
| #291 | serveur : poste sans cage (`BOBY_SANDBOX_ABSENT=1`), refus clair et fail-closed |
| #294 | serveur : verrou runtime portable (flock(2) par perl sous macOS), preuve rootless par le daemon |
| celle-ci | app : gabarit de VM, préparation, démarrage, environnement du serveur |

Rien dans `src/server/safety/`.
