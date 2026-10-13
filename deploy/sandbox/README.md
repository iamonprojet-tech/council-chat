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

Le drop-in versionné
`deploy/systemd/boby.service.d/99-boby-process-fence.conf` est également
obligatoire : il force systemd à vider le cgroup complet (processus Node et
enfants Git/Docker) avant tout redémarrage. Il ne vide toutefois pas les
handlers déjà acceptés par le daemon Docker rootless partagé, qui vit dans un
autre cgroup. Après un arrêt non gracieux d'un run lié à Docker, Boby conserve
donc le journal et désactive la sandbox jusqu'à réconciliation manuelle ; il ne
revendique aucune récupération automatique. L'installation du drop-in et ses
propriétés effectives doivent être vérifiées par le gate Linux ; sa seule
présence dans le dépôt n'est pas une preuve de déploiement.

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
# Sécu (audit P1) : télécharger PUIS inspecter le script avant de l'exécuter.
# Ne jamais piper un script distant directement dans sh (curl ... | sh).
curl -fsSL https://get.docker.com/rootless -o rootless-install.sh
less rootless-install.sh          # revue rapide du contenu
sh rootless-install.sh
systemctl --user enable --now docker
```

`docker-sandbox.ts` détecte automatiquement et tombe sur `sudo docker`
si l'utilisateur courant n'a pas accès au daemon — TODO : préférer
strict rootless en production pour éliminer le `sudo`.

## TODO / Blockers

- [ ] Installer Docker (rootless) sur OVH-4 VPS — actuellement absent
  (`which docker` → introuvable). C'est le blocker principal pour
  activer la sandbox en prod.
- [ ] Build l'image `saas-test` via Ansible avant le déploiement.
- [ ] Ajouter claude CLI / codex CLI dans l'image (offline-friendly,
  pré-bundle des dépendances npm dans un layer).
- [ ] Dockerfile `asset-render` (S5, deps Flux/Higgsfield/Kokoro).
- [ ] Dockerfile `hostile-cyber` (réseau ciblé, profil seccomp custom).
- [ ] Hydratation des deps host-side : `npm ci` dans le worktree
  AVANT `docker run`, pour que le container n'ait pas besoin du
  registry (toujours `--network=none`).
