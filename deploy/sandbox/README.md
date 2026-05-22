# boby — Sandboxes Docker (T#S2)

Images Docker pour isoler l'exécution des agents IA (claude / codex / agy)
qui modifient un worktree boby. Une image par profil, sélectionnée au
runtime via `BOBY_SANDBOX_PROFILE` (cf `src/server/index.ts`).

## Profils

| Profil | Statut S2 | Image tag | Usage |
|---|---|---|---|
| `saas-test` | livré | `boby/sandbox-saas-test:latest` | défaut, projets Node/TS du MVP S4 |
| `asset-render` | TODO S5 | `boby/sandbox-asset-render:latest` | Flux/Higgsfield/Kokoro |
| `hostile-cyber` | TODO | `boby/sandbox-hostile-cyber:latest` | scans/recon (réseau ouvert ciblé) |

## Build (host VPS)

```bash
docker build \
  -f deploy/sandbox/Dockerfile.saas-test \
  -t boby/sandbox-saas-test:latest \
  deploy/sandbox/
```

Build idéalement fait par Ansible / Dockerfile pre-pull dans
`/etc/systemd/system/boby.service` avant le démarrage du serveur.

## Activation

```bash
# Dans .env / Doppler boby/prd
BOBY_ENABLE_SANDBOX=1
BOBY_SANDBOX_PROFILE=saas-test
```

Sans `BOBY_ENABLE_SANDBOX=1`, le runner exécute l'agent en direct (mode
stub S1 actuel). Le toggle est `available` uniquement si le binaire
`docker` répond (`isDockerAvailable()` dans `docker-sandbox.ts`).

## Garanties sécurité (verrouillées dans `buildDockerArgs`)

- `--network=none` → zero outbound, l'agent ne peut pas exfiltrer ni
  fetch de payload distant.
- `--cap-drop=ALL` + `--security-opt=no-new-privileges` → zéro escalade.
- `--read-only` rootfs, `/tmp` en tmpfs 64 MB.
- `--user 1000:1000` (match host UID), pas root dedans.
- `--memory=1g --cpus=1 --pids-limit=256` → caps anti-DoS.
- Bind-mount UNIQUE : le worktree du job. Pas le socket Docker, pas le
  PATH host, pas les secrets.
- `tini` PID 1 (image) → reap zombies, propage SIGTERM.

## Rootless Docker (recommandé)

Sur le VPS, install rootless docker (cf
<https://docs.docker.com/engine/security/rootless/>) :

```bash
curl -fsSL https://get.docker.com/rootless | sh
systemctl --user enable --now docker
```

`docker-sandbox.ts` détecte automatiquement et tombe sur `sudo docker`
si l'utilisateur courant n'a pas accès au daemon — TODO : préférer
strict rootless en production pour éliminer le `sudo`.

## v2 (2026-05-22) — Agents IA bundlés dans l'image

L'image `saas-test` inclut maintenant les binaires claude + codex pour
que les agents tournent **dedans** la sandbox (au lieu de l'host).

### Build

```bash
sudo bash deploy/sandbox/build.sh
```

Le script :
1. Cherche le binaire claude (`/home/ubuntu/.local/bin/claude` ou
   `BOBY_CLAUDE_BIN`), suit le symlink, copie le vrai ELF dans
   `deploy/sandbox/bin/claude`.
2. `docker build -f Dockerfile.saas-test -t boby/sandbox-saas-test:latest .`
3. Smoke test `claude --version` + `codex --version` dans le container.

### Compromis sécurité v2

- ✅ `--cap-drop=ALL`, `--security-opt=no-new-privileges`, `--read-only`,
  `--user 1000:1000`, limites RAM/CPU/PID, FS isolé au worktree
- ⚠️ **PAS de `--network=none`** : claude/codex ont besoin d'appeler
  `api.anthropic.com` / `api.openai.com`. Compromis accepté pour MVP.
  Hardening futur : tinyproxy + iptables allowlist domaines spécifiques.
- ⚠️ Mounts `-v ~/.claude:/home/boby/.claude:ro` + `~/.codex` en
  read-only — les creds sont accessibles à l'agent (qui en a besoin),
  mais il ne peut pas les modifier.

### Runtime mounts requis

Le runner doit passer au minimum :
```
-v /home/ubuntu/.claude:/home/boby/.claude:ro
-v /home/ubuntu/.codex:/home/boby/.codex:ro
-e HOME=/home/boby
-v /path/to/worktree:/workspace:rw
-w /workspace
```

(à wirer dans `docker-sandbox.ts` une fois Docker installé — issue
`sandbox-v2-network-cred-mounts`).

## TODO / Blockers

- [ ] **Bloquant** : Docker rootless install sur OVH-4 VPS — patch
  AppArmor requis : `sudo bash /tmp/apparmor-rootlesskit-fix.sh`.
- [ ] Wire `docker-sandbox.ts` pour profil `saas-test-v2` (mounts creds
  + network ouvert, distinct du profil strict actuel).
- [ ] Build l'image via `build.sh` une fois Docker dispo.
- [ ] Dockerfile `asset-render` (S5, deps Flux/Higgsfield/Kokoro).
- [ ] Dockerfile `hostile-cyber` (réseau ciblé, profil seccomp custom).
- [ ] Hardening réseau : tinyproxy + iptables allowlist
  api.anthropic.com / api.openai.com / github.com / npm.
