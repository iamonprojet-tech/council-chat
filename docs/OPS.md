# Ops — sauvegarde, restauration, recovery

Cockpit personnel = un seul utilisateur, mais une vraie hygiène. Voici les
procédures pour ne rien perdre, et pour reprendre proprement après un crash
ou un reboot.

## Sauvegarde de la base

Snapshot SQLite cohérent + chiffrement AES-256 avec passphrase Keychain.

```bash
~/council-chat/scripts/backup.sh
```

Sortie : `~/council-chat/data/backups/<timestamp>.sqlite.enc`, permissions
`600`, dossier `data/backups/` en `700`. Rotation 7 jours (les fichiers
plus anciens sont supprimés automatiquement).

La passphrase est créée au premier lancement et stockée dans le **Keychain
macOS** :
- service : `council-chat`
- account : `backup-passphrase`

Tu peux la consulter :
```bash
security find-generic-password -a backup-passphrase -s council-chat -w
```

## Restauration

```bash
# Récupère la passphrase (depuis le Keychain) sans la rendre visible.
export PASS=$(security find-generic-password -a backup-passphrase -s council-chat -w)

STAMP=<le-timestamp-du-backup>
ENC=~/council-chat/data/backups/${STAMP}.sqlite.enc
MAC=~/council-chat/data/backups/${STAMP}.sqlite.enc.hmac

# 1) Vérifie le HMAC AVANT de déchiffrer (audit Codex v0.2.0 : authentification
#    indépendante du chiffrement, détection d'altération).
EXPECTED=$(cat "$MAC")
GOT=$(openssl dgst -sha256 -hmac "$PASS" -binary "$ENC" | openssl base64)
if [ "$EXPECTED" != "$GOT" ]; then
  echo "❌ HMAC invalide — backup altéré, on N'INSTALLE PAS."
  exit 1
fi

# 2) Décrypte vers un fichier temporaire (PAS sur la prod !).
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 \
  -in "$ENC" -out /tmp/restored.sqlite -pass env:PASS

# 3) Vérifie l'intégrité SQLite.
sqlite3 /tmp/restored.sqlite "PRAGMA integrity_check;"

unset PASS

# 4) Arrête le backend AVANT de remplacer la prod.
mv ~/council-chat/data/council.sqlite ~/council-chat/data/council.sqlite.before-restore
# Supprime aussi les fichiers WAL/SHM (sinon SQLite peut réutiliser des
# transactions de l'ancienne base).
rm -f ~/council-chat/data/council.sqlite-wal ~/council-chat/data/council.sqlite-shm
cp /tmp/restored.sqlite ~/council-chat/data/council.sqlite
# Relance le backend.
```

## Lancement permanent via launchd (v0.2.0b)

Hermès se relance tout seul après crash et au login si tu installes le
LaunchAgent :

```bash
~/council-chat/scripts/launchd/install.sh
```

Logs : `~/Library/Logs/hermes/api.log`.

Limitation assumée : `LaunchAgent` par-utilisateur — **ne survit pas au
logout**. Pour qu'il continue après une déconnexion, il faudrait un
`LaunchDaemon` (root), mais ça complique l'auth des CLI (`~/.claude`,
`~/.codex` sont attachés à la session). Choix Hermès : LaunchAgent + tu
ne te déconnectes pas tant qu'un run important tourne.

Désinstaller :
```bash
launchctl unload ~/Library/LaunchAgents/com.hermes.api.plist
rm ~/Library/LaunchAgents/com.hermes.api.plist
```

## Sleep protection (v0.2.0b)

Chaque run d'executor est lancé via `caffeinate -dimsu` : le Mac ne dort
pas tant que le run tourne. Aucun réglage requis côté toi.

## Reconciliation des tentatives orphelines (v0.2.0b)

Chaque tentative d'exécution écrit un heartbeat toutes les 5 s dans
`run_attempts`. Si le process Node meurt brutalement (kill -9, reboot),
les tentatives sans heartbeat depuis >60 s sont automatiquement marquées
`interrupted` au prochain démarrage du backend ET toutes les 5 min en
cours de vie.

## Automatiser (cron) — optionnel, v0.3

Pour un backup quotidien (3 h du matin) :

```bash
crontab -e
# Ajouter :
0 3 * * * /Users/sami/council-chat/scripts/backup.sh >> /Users/sami/council-chat/data/logs/backup.log 2>&1
```

(En v0.3 on bascule sur un LaunchAgent dédié pour mieux logger.)

## Recovery au démarrage du backend

Le serveur, au démarrage :
1. Marque tout `executor_runs` en état `running`/`queued` comme `interrupted`
   (un Node-process ne peut pas reprendre tout seul après être tombé) ;
2. Émet un événement d'audit `executor.interrupted` pour chaque ;
3. Démarre normalement.

Les work orders correspondants restent en statut `consumed` (one-shot, pas
de relance automatique). Si tu veux les rejouer, génère un nouveau work
order — un WO ne peut être exécuté qu'une fois.

## Audit log

Toute action sensible est consignée dans la table SQLite `audit_events`
(append-only, triggers SQL qui interdisent UPDATE/DELETE). Visible via :

```bash
sqlite3 ~/council-chat/data/council.sqlite \
  "SELECT ts, kind, actor, payload_json FROM audit_events ORDER BY rowid DESC LIMIT 50;"
```

Ou via l'API authentifiée : `GET /api/audit`.

## Token d'authentification (perte)

Stocké dans le Keychain :
- service : `council-chat`
- account : `auth-token`

Récupération :
```bash
security find-generic-password -a auth-token -s council-chat -w
```

Rotation manuelle (invalide tous les cookies existants) : supprime
l'entrée du Keychain ET relance le backend — un nouveau token sera généré
au premier démarrage.

```bash
security delete-generic-password -a auth-token -s council-chat
# puis relancer le backend
```
