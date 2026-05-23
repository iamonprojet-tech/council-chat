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

# Install : git + nodejs + npm + utilitaires minimaux. Pas de build-essential
# par défaut (si un projet a besoin, on ajoutera un layer custom).
# DEBIAN_FRONTEND noninteractive pour éviter tout prompt apt.
RUN export DEBIAN_FRONTEND=noninteractive \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      git ca-certificates curl gnupg xz-utils \
 && rm -rf /var/lib/apt/lists/*

# Node 22 LTS via NodeSource (compat boby/council-chat qui exige Node 22+).
RUN curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
 && export DEBIAN_FRONTEND=noninteractive \
 && apt-get install -y --no-install-recommends nodejs \
 && rm -rf /var/lib/apt/lists/* \
 && node --version && npm --version && git --version

# Utilisateur non-root pour double défense (en plus du userns rootless host).
# uid 1000 pour matcher l'ownership des fichiers mountés depuis le host
# (ubuntu uid 1000 sur le VPS).
RUN useradd --create-home --uid 1000 --shell /usr/sbin/nologin boby

# Configure git globalement pour ce user (committer name/email par défaut,
# overridable via GIT_AUTHOR_NAME/EMAIL et GIT_COMMITTER_NAME/EMAIL).
USER boby
RUN git config --global user.name "boby" \
 && git config --global user.email "boby@local" \
 && git config --global init.defaultBranch main \
 && git config --global safe.directory /workspace

# Working dir par défaut. Bind-mount depuis le host se fait sur /workspace.
WORKDIR /workspace

# Aucun ENTRYPOINT : `docker run` reçoit l'argv exacte depuis le runner
# (cf workspace-sandbox.ts WORKSPACE_COMMAND_ARGV).
CMD ["git", "status", "--short"]
