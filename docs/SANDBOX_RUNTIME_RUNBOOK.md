# Sandbox Runtime Runbook (PR5/PR6)

**Public** : sysadmin boby. Pour installer, activer, vérifier ou
rollback le workspace-write réel en sandbox Docker rootless.

**Statut prod actuel** : `writeEnabled:true` après l'activation runtime
documentée ci-dessous. PR6 versionne tous les fixes nécessaires.

---

## 1. Pré-requis & installation

### 1.1 Linger systemd user

Le service Docker rootless tourne sous l'utilisateur `ubuntu` via
`systemctl --user`. Pour qu'il survive aux sessions et démarre au boot :

```bash
sudo loginctl enable-linger ubuntu
loginctl show-user ubuntu | grep Linger    # → Linger=yes
```

### 1.2 AppArmor profile (Ubuntu 23.10+)

Ubuntu 23.10+ restreint `kernel.apparmor_restrict_unprivileged_userns=1`
par défaut → `rootlesskit` ne peut pas créer son namespace sans un
profil dédié.

```bash
sudo cp deploy/apparmor/home.ubuntu.bin.rootlesskit /etc/apparmor.d/
sudo systemctl restart apparmor.service
sudo apparmor_status | grep rootlesskit
# → /home/ubuntu/bin/rootlesskit (enforce mode)
```

Le profil est **scopé strictement** à `/home/ubuntu/bin/rootlesskit` et
**strictement moins permissif** que désactiver
`apparmor_restrict_unprivileged_userns` globalement.

### 1.3 subuid/subgid

Vérifier que l'user `ubuntu` a une plage subuid/subgid mappable :

```bash
grep ^ubuntu: /etc/subuid /etc/subgid
# → /etc/subgid:ubuntu:100000:65536
# → /etc/subuid:ubuntu:100000:65536
```

Si absent : `sudo usermod --add-subuids 100000-165535 --add-subgids 100000-165535 ubuntu`

### 1.4 Docker rootless install

Le binaire `docker` rootless vit typiquement dans `~/bin/`. Installation
canonique (en user ubuntu, **PAS sudo**) :

```bash
cd /tmp
curl -fsSL https://get.docker.com/rootless -o get-docker-rootless.sh
sh get-docker-rootless.sh
# (échec à la première tentative si AppArmor non fixé : refaire 1.2)

export PATH="$HOME/bin:$PATH"
export DOCKER_HOST="unix:///run/user/$(id -u)/docker.sock"
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
dockerd-rootless-setuptool.sh install
```

### 1.5 Démarrer le service user

```bash
systemctl --user enable --now docker
sleep 3
docker version --format '{{.Server.Version}}'              # 29.x+
docker context inspect default --format '{{.Endpoints.docker.Host}}'
# → unix:///run/user/1000/docker.sock (rootless)
```

**Critère obligatoire** : endpoint doit commencer par
`unix:///run/user/<uid>/`. Tout autre endpoint = rootful → REFUS PR5.

---

## 2. Faire voir Docker rootless à `boby.service`

`boby.service` est un service systemd **system** (User=ubuntu) — il ne
récupère pas le PATH/DOCKER_HOST/XDG_RUNTIME_DIR du shell. Les
`Environment=` du unit sont versionnés dans `deploy/systemd/boby.service` :

```ini
Environment=PATH=/home/ubuntu/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
Environment=DOCKER_HOST=unix:///run/user/1000/docker.sock
Environment=XDG_RUNTIME_DIR=/run/user/1000
Environment=BOBY_SANDBOX_ACTIVE=true
```

**Déploiement** :

```bash
sudo cp deploy/systemd/boby.service /etc/systemd/system/boby.service
sudo systemctl daemon-reload
sudo systemctl restart boby.service
sleep 4
sudo systemctl status boby.service --no-pager -l | head -20
```

Vérifier la vue Docker côté boby :

```bash
curl -sS -b /tmp/boby-cookies.txt -H 'Origin: http://127.0.0.1:8787' \
  http://127.0.0.1:8787/api/sandbox/status | python3 -m json.tool
```

À ce stade attendu :
- `dockerAvailable:true`
- `dockerRootless:true`
- `dockerEndpoint:"unix:///run/user/1000/docker.sock"`
- `workspaceImageAvailable:false` (image pas encore buildée)
- `writeEnabled:false`

---

## 3. Build de l'image workspace

```bash
cd /home/ubuntu/council-chat
chmod +x deploy/sandbox/build-workspace-executor.sh
./deploy/sandbox/build-workspace-executor.sh
```

Le script :
1. Vérifie Docker rootless (refus rootful).
2. Build `boby-workspace-executor:v1` (debian-slim + git + node 22 + python3 deps).
3. Lance un **smoke réel** : repo tmp → git init → patch → apply --check → apply → add → commit avec EXACTEMENT les flags du runner. Vérifie HEAD changé, fichier modifié côté host, `git status` clean.

**Options** :
- `BOBY_FORCE_REBUILD=1` : force rebuild de l'image.
- `BOBY_SKIP_SMOKE=1` : build uniquement, skip le smoke réel (utile sans Docker dispo).
- `BOBY_USE_BUILDX=1` : utilise `docker buildx` (BuildKit) au lieu du legacy builder. Logs plus lisibles si buildx installé.

Si le smoke échoue → STOP. Ne pas activer `BOBY_SANDBOX_ACTIVE`. Lire les logs et corriger.

Après succès :

```bash
docker image inspect boby-workspace-executor:v1 --format '{{.Id}}'
```

`/api/sandbox/status` doit maintenant montrer `workspaceImageAvailable:true`.

---

## 4. Activation `BOBY_SANDBOX_ACTIVE`

Méthode versionnée : variable dans le systemd unit
(`deploy/systemd/boby.service`). Cf §2.

Alternative non-versionnée (à utiliser uniquement en cas de pivot
Doppler ultérieur) :

```bash
doppler secrets set BOBY_SANDBOX_ACTIVE=true
sudo systemctl restart boby.service
```

**`BOBY_SANDBOX_ACTIVE=true` n'est PAS un secret** — c'est un toggle
opérateur visible et auditable via `systemctl cat boby.service`.

Après restart, `/api/sandbox/status` doit montrer :

```json
{
  "optIn": true,
  "dockerAvailable": true,
  "dockerRootless": true,
  "dockerEndpoint": "unix:///run/user/1000/docker.sock",
  "workspaceImageAvailable": true,
  "realWorkspaceSandboxWired": true,
  "writeEnabled": true
}
```

---

## 5. Vérification end-to-end (smoke API)

### 5.1 Command runner

```bash
# Login
TOKEN=$(security find-generic-password -a auth-token -s council-chat -w 2>/dev/null \
        || cat ~/.config/council-chat/secrets.json | jq -r '."council-chat:auth-token"')
curl -sS -X POST http://127.0.0.1:8787/api/auth/login \
  -H 'Content-Type: application/json' -H 'Origin: http://127.0.0.1:8787' \
  -c /tmp/boby-cookies.txt -d "{\"token\":\"$TOKEN\"}" > /dev/null

# Projet smoke
PROJ=$(curl -sS -X POST -H 'Content-Type: application/json' -H 'Origin: http://127.0.0.1:8787' \
  -b /tmp/boby-cookies.txt \
  -d '{"name":"sandbox-runtime-smoke","slug":"sandbox-runtime-smoke"}' \
  http://127.0.0.1:8787/api/projects)
PID=$(echo "$PROJ" | python3 -c "import json,sys; print(json.load(sys.stdin)['id'])")

# Command via Docker rootless
curl -sS -X POST -H 'Content-Type: application/json' -H 'Origin: http://127.0.0.1:8787' \
  -b /tmp/boby-cookies.txt -d '{"commandKey":"git.status"}' \
  "http://127.0.0.1:8787/api/projects/$PID/commands"
# Attendu : ok:true exitCode:0 stdout:""
```

### 5.2 Patch apply

```bash
# Créer patch propre via git diff
TMP=$(mktemp -d)
( cd "$TMP" && git init -q && echo init > a && git add a && git commit -qm i \
  && echo "smoke ok" > sandbox-smoke.txt && git add sandbox-smoke.txt \
  && git diff --no-color --no-ext-diff --staged ) > /tmp/smoke.patch
rm -rf "$TMP"

DIFF=$(cat /tmp/smoke.patch)
BODY=$(python3 -c "import json,sys; print(json.dumps({'title':'smoke','diff':sys.argv[1]}))" "$DIFF")
PATCH=$(curl -sS -X POST -H 'Content-Type: application/json' -H 'Origin: http://127.0.0.1:8787' \
  -b /tmp/boby-cookies.txt -d "$BODY" \
  "http://127.0.0.1:8787/api/projects/$PID/patches")
PATCHID=$(echo "$PATCH" | python3 -c "import json,sys; print(json.load(sys.stdin)['id'])")

# Approve + apply
curl -sS -X POST -H 'Content-Type: application/json' -H 'Origin: http://127.0.0.1:8787' \
  -b /tmp/boby-cookies.txt -d '{"reason":"smoke"}' \
  "http://127.0.0.1:8787/api/patches/$PATCHID/approve" > /dev/null

curl -sS -X POST -H 'Content-Type: application/json' -H 'Origin: http://127.0.0.1:8787' \
  -b /tmp/boby-cookies.txt -d '{}' \
  "http://127.0.0.1:8787/api/patches/$PATCHID/apply"
# Attendu : ok:true applied:true commitSha:"..."

# Vérifs host
ls /var/lib/boby/projects/sandbox-runtime-smoke/repo/sandbox-smoke.txt
# → existe
```

### 5.3 Cleanup

```bash
# Archive en DB
curl -sS -X POST -H 'Content-Type: application/json' -H 'Origin: http://127.0.0.1:8787' \
  -b /tmp/boby-cookies.txt -d '{}' \
  "http://127.0.0.1:8787/api/projects/$PID/archive"

# Suppression disque EXACTE (jamais wildcard)
TARGET="/var/lib/boby/projects/sandbox-runtime-smoke"
CANONICAL=$(realpath "$TARGET")
[ "$CANONICAL" = "$TARGET" ] && rm -rf -- "$CANONICAL"
```

---

## 6. Rollback (désactiver le workspace-write)

### 6.1 Désactivation soft (opt-in OFF)

Éditer `/etc/systemd/system/boby.service` → remplacer
`Environment=BOBY_SANDBOX_ACTIVE=true` par `=false` (ou commenter).

```bash
sudo systemctl daemon-reload
sudo systemctl restart boby.service
```

`/api/sandbox/status` → `optIn:false`, `writeEnabled:false`. `POST
/commands` et `/apply` retournent immédiatement 403. **Aucun container
résiduel** (les flags `--rm` suppriment chaque container post-exit).

### 6.2 Désactivation hard (stop Docker user service)

```bash
systemctl --user stop docker.service
systemctl --user disable docker.service
```

`/api/sandbox/status` → `dockerAvailable:false`, `writeEnabled:false`.

### 6.3 Désactivation totale (kill switch absolu, code)

Dans `src/server/projects/guards.ts`, repasser
`export const REAL_WORKSPACE_SANDBOX_WIRED = false;`. Commit + deploy.
Aucune toggle env ne peut alors réactiver.

---

## 7. Risques connus

| Risque | Mitigation |
|---|---|
| **AppArmor profile** vit hors repo (sous `/etc/apparmor.d/`) | Versionné dans `deploy/apparmor/`. Step 1.2 à refaire à chaque réinstall. |
| **Image V1 ≠ stack projet** (juste git + node 22 + python deps) | Build un layer custom si projet exige Rust/Go/etc. (hors PR6) |
| **Mount `:rw`** nécessaire pour git apply | Compensé par `--cap-drop=ALL`, `--network=none`, `--read-only` rootfs, `--no-new-privileges`, userns rootless |
| **Container tourne en "root"** (pas USER non-root) | `root container` = `uid 1000 host` (ubuntu) via userns. Pas root système. Cf Dockerfile commentaire. |
| **Limites ressources** : 512m mem, 1.0 cpu, 256 pids | Hardcoded dans workspace-sandbox.ts. À tuner si nécessaire (commit + deploy). |
| **Patch via stdin** (pas bind file) | Compatible PrivateTmp=true. `\n` final ajouté défensivement. |
| **Réinstall fresh sans ce runbook** | Workspace executor invisible → writeEnabled redevient false. Procédure recovery = §1-§4. |

---

## 8. Cf aussi

- `deploy/sandbox/workspace-executor.Dockerfile` — image build spec
- `deploy/sandbox/build-workspace-executor.sh` — build + smoke réel
- `deploy/systemd/boby.service` — unit avec env Docker
- `deploy/apparmor/home.ubuntu.bin.rootlesskit` — profil AppArmor
- `src/server/projects/workspace-sandbox.ts` — runner Docker rootless
- `src/server/projects/guards.ts` — `REAL_WORKSPACE_SANDBOX_WIRED`, `writeEnabled` aggregation
- `docs/AUTH_HARDENING_AUDIT_v0.4.md` — contexte safety boby
