# Dérive runtime : ce qui est installé sur l'hôte face aux sources versionnées

BOBY-AUDIT-0007. L'audit externe du 2026-09-04 a mesuré, fichier par fichier,
l'écart entre les unités systemd et les scripts `libexec` INSTALLÉS sur le VPS et
leurs sources dans le dépôt : 11 MATCH, **19 non versionnés**, 1 divergent,
1 illisible, 1 versionné non installé.

Un fichier installé sans source versionnée est une décision de production que
personne ne peut relire, comparer ni restaurer. Ce document et les fichiers
ajoutés sous `deploy/` ferment cet écart.

Vérification automatisable : `node scripts/check-runtime-drift.mjs`.

## 1. Désormais VERSIONNÉS (copie conforme de l'installé)

Unités systemd — `deploy/systemd/` :
- `boby-docker-monitor.service` — clôture continue de Boby sur son daemon Docker UID 2001 attesté
- `boby-docker-monitor-failure.service` — observation durable d'un échec du moniteur
- `boby-docker-ready.service` — démarrage et attestation du daemon rootless dédié
- `boby-reset-reconcile.service` — réconciliation des transactions de reset avant admission runtime

Drop-ins — `deploy/systemd/boby.service.d/` :
- `grok-rw.conf` — `ReadWritePaths=/home/ubuntu/.grok` (le CLI Grok écrit sa session)
- `nodeenv.conf` — `NODE_ENV=production`
- `zz-g1a-security.conf` — `NoNewPrivileges=yes` **et `Restart=no`**

  ⚠️ C'est ICI que vit `Restart=no`, pas dans `boby.service`. Un incident de
  démarrage ne se répare donc PAS tout seul : le service reste arrêté jusqu'à une
  action humaine. Le préfixe `zz-` est fonctionnel, pas décoratif : systemd
  applique les drop-ins par ordre alphabétique, et c'est ce qui permet à ce
  fichier de REPRENDRE le `NoNewPrivileges=false` posé par `repair.conf`.

Drop-ins — `deploy/systemd/boby-docker-reset.service.d/` :
- `10-root-helper.conf` — redirige `ExecStart` vers le helper root
- `zz-g1a-operator-gate.conf` — `ConditionPathExists=/run/boby-reset-authorized`
  (le reset exige une autorisation opérateur explicite)

Scripts — `deploy/libexec/` :
`boby-docker-monitor.mjs`, `boby-docker-monitor-failure.mjs`,
`boby-docker-ready.mjs`, `reset-gate.mjs`.
Vérifiés sans secret avant versionnement (aucun motif mot de passe / clé / jeton
porteur ; les occurrences de « token » dans `reset-gate.mjs` sont des variables
de code décrivant le jeton d'autorisation de reset, pas une valeur en dur).

## 2. Overrides d'hôte ASSUMÉS — non versionnés, documentés

- `/etc/systemd/system/boby.service.d/repair.conf` — pose `NoNewPrivileges=false`
  pour permettre `sudo systemctl restart boby-vllm-tunnel` depuis `health/repair.ts`.
  **Neutralisé en pratique** par `zz-g1a-security.conf`, appliqué après lui.
  À SUPPRIMER une fois `boby-vllm-tunnel` désactivé (§3). Action opérateur.
- `/home/ubuntu/.config/systemd/user/docker.service` — daemon Docker rootless de
  l'utilisateur, installé par `dockerd-rootless-setuptool.sh`. Artefact d'outil
  tiers : le versionner ferait diverger la copie du générateur amont.
- `/home/ubuntu/.config/systemd/user/ssh-tunnel-pod.service` — tunnel vers un pod
  externe. Même dette que §3.

## 3. Résidus à retirer — DETTE, aucune action prise dans cette mission

Aucun de ces fichiers n'a été modifié, déplacé ni supprimé ici : ce sont des
changements d'état système, qui appartiennent à l'opérateur.

- `boby-vllm-tunnel.service` — tunnel SSH vers une IP RunPod recyclée, en
  crash-loop depuis le 2026-05-25. Porte `StrictHostKeyChecking=no` et
  `UserKnownHostsFile=/dev/null` : le tunnel accepterait N'IMPORTE QUEL hôte
  répondant sur cette IP, qui n'appartient plus au projet. **Non versionné
  délibérément** : ce n'est pas une configuration à conserver, mais à retirer.
  Proposition : `systemctl disable --now boby-vllm-tunnel.service`, puis retrait
  de `repair.conf`.
- `boby.service.bak-1779447552` — sauvegarde manuelle d'une unité.
- `boby.service.d/deep-search.conf.disabled-20260727` — drop-in neutralisé par
  son extension.
  systemd ignore ces deux fichiers (extension non `.service` / non `.conf`),
  mais ils entretiennent le doute sur la configuration réelle.

## 4. Divergence NON résolue — décision opérateur requise

`/usr/local/libexec/boby/publish-docker-epoch.mjs` diverge de
`deploy/sandbox/publish-docker-epoch.mjs`. **L'installé est PLUS STRICT** : il
ajoute la vérification du mode `0750` et de la propriété du répertoire epoch,
ainsi que `normalizeDockerSocket()` (contrôle du type socket, du propriétaire,
du nombre de liens et des bits de mode, puis `lchownSync` avant scellement).

Ce durcissement a été appliqué directement en production. Il n'est PAS reporté
dans la source ici : `deploy/sandbox/publish-docker-epoch.mjs` est importé par
`scripts/rootless-build-test.mjs`, donc l'aligner change le comportement des
campagnes de test et de build. Le choix — aligner la source sur l'installé, ou
ramener l'installé à la source — appartient à l'opérateur.

## 5. Écart levé par rapport à l'audit

`/usr/local/libexec/boby/reset-boby-docker.sh` était classé `BLOCKED_UNREADABLE`
(mode 750, propriétaire root). Lu ici en LECTURE SEULE : il est **identique** à
`deploy/sandbox/reset-boby-docker.sh` (diff vide). Statut réel : MATCH.

## 6. Versionné mais NON installé

`deploy/systemd/boby.service.d/sandbox-gateway-codex.conf` existe dans le dépôt
et n'est pas déployé. Soit il est obsolète et doit être retiré du dépôt, soit il
manque sur l'hôte. Non tranché ici : cela demande de savoir si la passerelle
sandbox Codex est censée être active. Décision opérateur.

## 7. Défauts DÉCOUVERTS grâce à ce versionnement — CORRIGÉS le 2026-09-05

La revue indépendante du candidat a trouvé deux défauts dans les fichiers
ci-dessus, invisibles tant qu'ils n'étaient pas versionnés. Ils portaient sur
`/etc` et `/usr/local/libexec`. Corrigés sur décision de l'opérateur, l'installé
et la copie versionnée ayant été modifiés dans le même mouvement pour que
`check-runtime-drift.mjs` reste à 0 écart non déclaré.

- **HIGH — corrigé.** `boby-docker-reset.service.d/zz-g1a-operator-gate.conf`
  exigeait `/run/boby-reset-authorized`, un chemin que RIEN ne crée, alors que
  `reset-gate.mjs` publie dans `/run/boby-reset/authorized` (`CONFIG.root` +
  `authorized`). La condition n'était jamais satisfaite : systemd sautait l'unité
  **en silence**, `systemctl start` rendant malgré tout 0. Le reset du daemon
  Docker était donc inconditionnellement inopérant — une voie de récupération
  dont la panne ne ressemblait pas à une panne.
  Condition alignée sur le chemin réellement publié.
- **MEDIUM — corrigé.** `boby-docker-monitor-failure.mjs` n'acceptait que les
  attestations de readiness `version: 3`, alors que `boby-docker-ready.mjs` écrit
  `version: 4` et la valide comme telle. Toute attestation valide était classée
  `invalid` dans les reçus d'observation d'échec, faussant le diagnostic produit
  en cas de panne du daemon. Validateur aligné sur la version 4.

**Ce qui reste NON ÉPROUVÉ, et doit l'être un jour :** le cycle complet
`reset-gate.mjs recover` → démarrage effectif de `boby-docker-reset.service` n'a
jamais été exercé, ni avant ni après la correction. L'exercer arrête
`boby.service` (le script stoppe l'application avant de recréer le daemon) : c'est
une interruption de production, donc une décision distincte, à prendre à un moment
choisi et hors mission en vol.

Détail, preuves, sonde systemd isolée et retour arrière :
`boby-finalisation-20260904/07-etapeG-prod/FICHE-DECISION-reset-docker.md`.

## Atelier des discussions (18 oct. 2026)

Tout ce que l'atelier exige de l'hôte s'installe par `bash deploy/atelier/provision.sh`. Le script est idempotent et se vérifie lui-même dans les conditions du service. Chaque point a cassé la prod :
- `boby.service.d/atelier.conf` : racine courte `/var/lib/boby/at` (sockets Claude ≤ 108 caractères) et `ProtectKernelTunables=no` (bwrap monte son /proc). Ce fichier doit être trié après `99-hardening.conf`, qui remet `ProtectKernelTunables=true`.
- `apparmor/boby-bac-a-sable` : imbrication d'espace de noms pour `/usr/bin/bwrap` et le bwrap de Codex. Le profil Ubuntu `bwrap-userns-restrict` est désactivé.
- Paquets : `bubblewrap socat python3-reportlab python3-pypdf python3-docx python3-openpyxl python3-fitz`. Le bac à sable coupe le réseau : rien ne s'installe après coup.
- Doppler `CODEX_CLI=/usr/bin/codex`. La copie `~/.local` est invisible dans le bac à sable, et Doppler l'emporte sur `.env`.
