# PR5 — Workspace executor image (boby-workspace-executor:v1).
#
# Image MINIMALE pour exécuter :
#   - git status/diff/log/apply/add/commit
#   - npm test/build/lint
#
# Aucune CLI agent IA (Claude/Codex/etc.) — cette image ne sert qu'à
# exécuter du code dans la sandbox. Aucun secret. Aucun network par
# défaut (--network=none côté docker run).
#
# Build : ./build-workspace-executor.sh
# Tag   : boby-workspace-executor:v1

FROM debian:12-slim

# Install : git + make + Python/pytest + utilitaires minimaux. Ces runtimes
# couvrent strictement les commandes de vérification allowlistées.
# DEBIAN_FRONTEND noninteractive pour éviter tout prompt apt.
RUN export DEBIAN_FRONTEND=noninteractive \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      git make python3 python3-pytest ca-certificates curl gnupg xz-utils \
 && rm -rf /var/lib/apt/lists/*

# Node 22 LTS via dépôt APT SIGNÉ NodeSource. Audit P1 : plus de
# `curl ... | bash` (qui exécuterait un script distant arbitraire). La clé est
# dearmorée puis vérifiée par apt à chaque `apt-get update`.
RUN export DEBIAN_FRONTEND=noninteractive \
 && curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor -o /usr/share/keyrings/nodesource.gpg \
 && echo "deb [signed-by=/usr/share/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" > /etc/apt/sources.list.d/nodesource.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends nodejs \
 && rm -rf /var/lib/apt/lists/* \
 && node --version && npm --version && git --version

# Audit Bibi PR5 : "non-root si compatible rootless". Avec un bind mount
# RW d'un repo owned ubuntu(uid 1000) host, un USER non-root dans le
# container ne peut PAS écrire (le user mapping userns rootless mappe
# uid container → uid host distinct du propriétaire host des fichiers).
#
# Choix : on garde l'image SANS USER explicite. Le container tournera en
# root container, MAIS via userns rootless ce "root" = uid 1000 host
# (= ubuntu, le vrai propriétaire des fichiers). PAS le vrai root système.
#
# Défense en profondeur conservée par les flags docker run :
#   --cap-drop=ALL, --network=none, --read-only, --no-new-privileges,
#   --pids-limit, --memory, --cpus, mount unique repo.
# Cf src/server/projects/workspace-sandbox.ts buildBaseRunArgs.

# Configure git globalement pour root container (= ubuntu host via userns).
RUN git config --global user.name "boby" \
 && git config --global user.email "boby@local" \
 && git config --global init.defaultBranch main \
 && git config --global safe.directory /workspace

# Working dir par défaut. Bind-mount depuis le host se fait sur /workspace.
WORKDIR /workspace

# Aucun ENTRYPOINT : `docker run` reçoit l'argv exacte depuis le runner
# (cf workspace-sandbox.ts WORKSPACE_COMMAND_ARGV).
#
# Pas de USER non-root dans l'image : le confinement repose sur le runtime
# `docker run` (workspace-sandbox.ts) qui impose --cap-drop=ALL +
# --security-opt=no-new-privileges + --read-only + --network=none. Le passage
# à un USER non-root dans l'image nécessite de refaire le git config global
# (lié au HOME root du build) pour le nouvel UID + un test du sandbox — suivi
# comme durcissement dédié, cf mémoire dette CI.
# nosemgrep: dockerfile.security.missing-user.missing-user
CMD ["git", "status", "--short"]
