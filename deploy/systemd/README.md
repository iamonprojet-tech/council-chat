# Déploiement systemd

Service systemd pour faire tourner boby (`council-chat`) en service always-on
sur le VPS OVH-4 always-on (voir `docs/INFRA_ARCHITECTURE_v1.md`).

## Installation

Depuis le VPS, repo cloné dans `/home/ubuntu/council-chat` :

```bash
cd ~/council-chat
sudo cp deploy/systemd/boby.service /etc/systemd/system/boby.service
sudo systemctl daemon-reload
sudo systemctl enable boby.service
sudo systemctl start boby.service
sudo systemctl status boby.service --no-pager
```

## Logs

```bash
sudo journalctl -u boby.service -f          # follow live
sudo journalctl -u boby.service --since today
sudo journalctl -u boby.service -p err      # erreurs uniquement
```

## Rollback / arrêt

```bash
sudo systemctl stop boby.service
sudo systemctl disable boby.service
```

## Sécurité

Le service tourne sous `User=ubuntu` (pas root) avec :
- `ProtectSystem=strict` : système en read-only
- `ProtectHome=read-only` : home en read-only, sauf `ReadWritePaths`
- `NoNewPrivileges=true` : pas d'élévation possible (no setuid)
- `PrivateTmp=true` : `/tmp` isolé par service

Doppler injecte les secrets via `doppler run --` (workplace `boby`, config `prd`).
