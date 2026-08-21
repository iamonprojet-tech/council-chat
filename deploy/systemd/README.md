# Déploiement systemd

Service systemd pour faire tourner boby (`council-chat`) en service always-on
sur le VPS OVH-4 always-on (voir `docs/INFRA_ARCHITECTURE_v1.md`).

> **⚠️ Ne jamais arrêter `boby.service` par un `systemctl stop` nu.**
> `boby.service` porte `OnFailure=boby-docker-reset.service`, et son processus
> sort avec le statut **255** pendant l'arrêt : l'unité entre en `failed` **même
> pour un arrêt demandé**, ce qui déclenche l'unité de reset — laquelle se
> termine par `systemctl start boby.service`. C'est exactement l'enchaînement
> qui a annulé le rollback du 2026-08-20. Tout arrêt passe par la barrière
> (§ Arrêt et rollback).

## Installation

Depuis le VPS, repo cloné dans `/home/ubuntu/council-chat` :

```bash
cd ~/council-chat
sudo install -o root -g root -m 0644 deploy/systemd/boby.service /etc/systemd/system/boby.service
# Le OnFailure de boby.service exige que l'unité de reset existe, sinon la
# cible est `not-found` et la référence reste pendante.
sudo install -o root -g root -m 0644 deploy/systemd/boby-docker-reset.service /etc/systemd/system/
sudo install -d -o root -g root -m 0755 /etc/systemd/system/boby.service.d
sudo install -o root -g root -m 0644 deploy/systemd/boby.service.d/*.conf /etc/systemd/system/boby.service.d/
sudo systemctl daemon-reload
sudo systemctl enable boby.service
sudo systemctl start boby.service
sudo systemctl status boby.service --no-pager
```

Le daemon Docker dédié tourne dans le manager **utilisateur** (uid 1000) :

```bash
install -d -m 0755 ~/.config/systemd/user
install -m 0644 deploy/systemd/user/boby-docker.service ~/.config/systemd/user/
install -m 0644 deploy/systemd/user/boby-docker.slice   ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now boby-docker.service
```

## Logs

```bash
sudo journalctl -u boby.service -f          # follow live
sudo journalctl -u boby.service --since today
sudo journalctl -u boby.service -p err      # erreurs uniquement
sudo journalctl -u boby-docker-reset.service --since today   # a-t-il tourné ?
```

## Arrêt et rollback

> **Ce dépôt ne fournit ni commande de bascule ni commande de rollback.**
> La bascule de cette release est exécutée par un **runbook opérateur externe**,
> qualifié et audité séparément.

Une révision précédente documentait ici une CLI (`src/server/deploy/driver_cli.ts`)
comme le moyen d'arrêter et de basculer Boby. Elle a été **retirée du candidat** :
elle ne faisait ni sauvegarde, ni build, ni installation systemd/Docker, ni
restauration des données, et son retour arrière ne stoppait pas le processus
candidat avant de remettre l'ancien code. La présenter comme un rollback
opérationnel était faux. Elle n'est pas remplacée.

Ce que le runbook doit savoir de cet hôte, et qu'un `systemctl stop` nu ne
garantit pas (détail dans `docs/DEPLOY_ROLLBACK_2026-08-20.md` §1.2) :
`boby.service` sort en statut 255 pendant son arrêt, passe donc en `failed`,
ce qui déclenche `OnFailure=boby-docker-reset.service`, dont le script se
termine par `systemctl start boby.service`. **Un arrêt nu peut donc se solder
par un redémarrage.** Un `--runtime mask` n'y suffit pas : il écrit dans
`/run/systemd/system`, moins prioritaire que le fragment de
`/etc/systemd/system`.

L'arrêt manuel sûr, à la main de l'opérateur, est :

```bash
sudo install -o root -g root -m 0644 /dev/stdin \
  /etc/systemd/system/boby.service.d/zz-boby-deploy-fence.conf <<'EOF'
[Unit]
OnFailure=

[Service]
Restart=no
EOF
sudo systemctl daemon-reload
test -z "$(systemctl show boby.service -p OnFailure --value)"   # DOIT être vide
test "$(systemctl show boby.service -p Restart --value)" = no    # DOIT être no
sudo systemctl stop boby.service
# … puis retirer le drop-in et recharger une fois l'opération terminée.
```

`sudo systemctl disable boby.service` reste sans danger : il ne touche qu'au
lien `multi-user.target.wants`.

## Sécurité

Le service tourne sous `User=ubuntu` (pas root) avec :
- `ProtectSystem=strict` : système en read-only
- `ProtectHome=read-only` : home en read-only, sauf `ReadWritePaths`
- `NoNewPrivileges=true` : pas d'élévation possible (no setuid)
- `PrivateTmp=true` : `/tmp` isolé par service

Doppler injecte les secrets via `doppler run --` (workplace `boby`, config `prd`).
