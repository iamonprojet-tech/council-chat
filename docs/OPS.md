# Ops — sauvegarde, restauration, recovery

La production de boby est un **VPS Linux (Ubuntu, systemd, Doppler)**. Ce
document décrit cette cible. Les commandes macOS de l'ancienne version de ce
runbook (`security`, `launchctl`, `caffeinate`, chemins `/Users/sami`) ne
s'exécutent pas ici : c'est ce qui a rendu la procédure de sauvegarde
inopérante — et invisible — pendant deux mois.

Le poste de Bibi (macOS) reste supporté par les scripts : ils détectent la
plateforme. Seuls les chemins et l'ordonnancement ci-dessous sont spécifiques
au serveur.

## Sauvegarde de la base

Snapshot SQLite cohérent (gère le WAL) + chiffrement AES-256-CBC / PBKDF2
200 000 itérations + sidecar HMAC-SHA256.

```bash
cd ~/council-chat && doppler run -- scripts/backup.sh
```

Lors du passage depuis la version à verrou par répertoire, attendre la fin d’une éventuelle sauvegarde en cours avant de relancer la tâche planifiée. Un ancien répertoire `.backup.lock` abandonné ne bloque pas la nouvelle version. Une exécution concurrente renvoie 75 et doit être retentée. Une base introuvable renvoie une erreur. La supervision doit vérifier également l’âge de la dernière archive et de son HMAC.

Sortie : `~/council-chat/data/backups/<timestamp>-<suffixe>.sqlite.enc` en `600`, dossier
`data/backups/` en `700`, plus le `.hmac` associé. Rotation : 7 jours.

### Où vit la passphrase

Le script la résout dans cet ordre :

1. **`BACKUP_PASSPHRASE`** (Doppler) — voie recommandée sur le serveur ;
2. Keychain macOS (`security`) — poste de Bibi uniquement ;
3. `~/.config/council-chat/backup-passphrase` (0600) — repli autonome, généré
   au premier lancement si rien d'autre n'est disponible.

> **Sans la passphrase, les archives ne valent rien.** Conserve-la hors de
> cette machine. Le script refuse d'en générer une neuve si des archives
> existent déjà : les rendre indéchiffrables en silence serait pire que
> l'échec.

Pour la poser dans Doppler :

```bash
doppler secrets set BACKUP_PASSPHRASE="$(openssl rand -base64 32)"
```

## Planification (systemd timer)

`cron` ne rattrape pas une fenêtre manquée : si la machine est éteinte à
l'heure dite, la sauvegarde est perdue sans un bruit. Le timer systemd, lui,
rattrape (`Persistent=true`).

```bash
sudo install -o root -g root -m 0644 \
  deploy/systemd/boby-backup.service /etc/systemd/system/boby-backup.service
sudo install -o root -g root -m 0644 \
  deploy/systemd/boby-backup.timer /etc/systemd/system/boby-backup.timer
sudo systemctl daemon-reload
sudo systemctl enable --now boby-backup.timer
```

Vérifier :

```bash
systemctl list-timers boby-backup.timer     # prochaine échéance
sudo systemctl start boby-backup.service    # déclenchement manuel
journalctl -u boby-backup.service -n 30     # résultat du dernier run
ls -lh ~/council-chat/data/backups/         # artefacts réellement produits
```

**La vérification qui compte, c'est la dernière** : un timer actif ne prouve
rien, un fichier `.sqlite.enc` daté d'aujourd'hui si.

## Copie hors-site (R2)

Sans copie hors-site, une panne du disque `/dev/sda1` détruit la base ET ses
sauvegardes — elles vivent sur le même disque. L'ancrage WORM R2
(`docs/RUNBOOK_WORM_R2.md`) ne remplace pas ça : il ancre des **empreintes**
d'audit, pas les données.

Le script pousse vers R2 si les quatre variables sont présentes et qu'un client
S3 est installé (`aws` n'est pas présent sur ce VPS à ce jour) :

```
R2_BACKUP_ENDPOINT   https://<account>.r2.cloudflarestorage.com
R2_BACKUP_BUCKET     ex. boby-backups (Object Lock rétention 30 j recommandé)
R2_BACKUP_KEY        access key id
R2_BACKUP_SECRET     secret access key
```

Tant qu'elles manquent, le script réussit mais affiche `OFF-SITE: NON` en
avertissement. Passer `BACKUP_REQUIRE_OFFSITE=1` transforme cette situation en
échec franc — à activer une fois R2 configuré, pour que l'absence de copie
distante ne puisse plus passer inaperçue.

## Restauration

```bash
# 1) Passphrase (adapte la source à l'endroit où elle vit).
export PASS=$(doppler secrets get BACKUP_PASSPHRASE --plain)

STAMP=<timestamp-du-backup>
ENC=~/council-chat/data/backups/${STAMP}.sqlite.enc
MAC=${ENC}.hmac

# 2) Vérifie le HMAC AVANT de déchiffrer : authentification indépendante du
#    chiffrement, détecte toute altération de l'archive.
EXPECTED=$(cat "$MAC")
GOT=$(openssl dgst -sha256 -hmac "$PASS" -binary "$ENC" | openssl base64)
if [ "$EXPECTED" != "$GOT" ]; then
  echo "HMAC invalide — archive altérée, on N'INSTALLE PAS." >&2
  exit 1
fi

# 3) Déchiffre vers un fichier temporaire (jamais directement sur la prod).
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 \
  -in "$ENC" -out /tmp/restored.sqlite -pass env:PASS

# 4) Vérifie l'intégrité avant de toucher à quoi que ce soit.
sqlite3 /tmp/restored.sqlite "PRAGMA integrity_check;"
unset PASS

# 5) Arrête le backend AVANT de remplacer la base.
sudo systemctl stop boby.service

cd ~/council-chat/data
mv council.sqlite council.sqlite.before-restore
# Les WAL/SHM de l'ancienne base doivent partir, sinon SQLite peut rejouer
# des transactions qui n'appartiennent plus à la base restaurée.
rm -f council.sqlite-wal council.sqlite-shm
cp /tmp/restored.sqlite council.sqlite
chmod 600 council.sqlite

sudo systemctl start boby.service
curl -s http://127.0.0.1:8787/api/health
```

### Ce que la restauration ne rend pas

`scripts/backup.sh` ne sauvegarde que `data/council.sqlite`. Restent hors
périmètre, et donc perdus en cas de sinistre :

- `data/audit.jsonl` — le miroir anti-falsification du journal d'audit. Sans
  lui, le recoupement base ↔ miroir devient impossible pour toute la période ;
- `/var/lib/boby/projects/` — les workspaces de projet ;
- `data/logs/` — les journaux quotidiens.

C'est une limite assumée à ce jour, pas un oubli : à élargir quand la copie
hors-site sera en place.

## Le test qui prouve que tout ça marche

`src/server/backup_script.test.ts` exerce la chaîne complète (sauvegarde →
HMAC → déchiffrement → `integrity_check` → données identiques) sur une
arborescence jetable via `BOBY_BACKUP_ROOT`. Il échoue si le script redevient
non exécutable sur cette plateforme.

```bash
node --test --test-force-exit src/server/backup_script.test.ts
```

## Recovery au démarrage du backend

Au démarrage, le serveur :

1. marque tout `executor_runs` en `running`/`queued` comme `interrupted` (un
   process Node ne peut pas reprendre seul après être tombé) ;
2. émet un événement d'audit `executor.interrupted` pour chacun ;
3. démarre normalement.

Les work orders correspondants restent `consumed` (one-shot, pas de relance
automatique). Pour rejouer, génère un nouveau work order.

Les tentatives orphelines sont réconciliées séparément : chaque tentative écrit
un heartbeat toutes les 5 s dans `run_attempts` ; celles sans heartbeat depuis
plus de 60 s passent en `interrupted` au démarrage et toutes les 5 minutes.

## Journal d'audit

Table SQLite `audit_events`, append-only (triggers SQL interdisant UPDATE et
DELETE), doublée d'un miroir JSONL.

```bash
sqlite3 ~/council-chat/data/council.sqlite \
  "SELECT ts, kind, actor, payload_json FROM audit_events ORDER BY rowid DESC LIMIT 50;"
```

Ou via l'API authentifiée : `GET /api/audit`.

## Token d'authentification (perte)

Le stockage est abstrait par `src/server/keychain.ts` :

- **Linux** : `~/.config/council-chat/secrets.json` (fichier 0600, dossier 0700)
- macOS : Keychain, service `council-chat`, account `auth-token`

Lecture sur le serveur :

Les clés y sont préfixées par le service (`<service>:<account>`) :

```bash
python3 -c "import json;print(json.load(open('$HOME/.config/council-chat/secrets.json'))['council-chat:auth-token'])"
```

Rotation manuelle (invalide tous les cookies existants) : supprime l'entrée
puis relance le backend, un nouveau token est généré au premier démarrage.
L'endpoint authentifié `POST /api/auth/rotate` change le token sans arrêt de
service et ferme toutes les sessions sauf celle qui l'appelle ; `npm run
rotate-token` les ferme toutes. Une session vit au plus 7 jours.
