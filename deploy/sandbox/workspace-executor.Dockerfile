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

# Configuration système : utilisable par le USER non-root par défaut comme
# par l'override uid 0 du runner Docker rootless.
RUN git config --system user.name "boby" \
 && git config --system user.email "boby@local" \
 && git config --system init.defaultBranch main \
 && git config --system safe.directory /workspace \
 && groupadd --system --gid 65532 boby \
 && useradd --system --uid 65532 --gid 65532 --home-dir /tmp --shell /usr/sbin/nologin boby

# Working dir par défaut. Bind-mount depuis le host se fait sur /workspace.
WORKDIR /workspace
USER 65532:65532

# Aucun ENTRYPOINT : `docker run` reçoit l'argv exacte depuis le runner
# (cf workspace-sandbox.ts WORKSPACE_COMMAND_ARGV).
CMD ["git", "status", "--short"]
