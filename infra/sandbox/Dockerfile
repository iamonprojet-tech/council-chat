# Sandbox dev pour agents IA (Claude Code, Codex CLI).
# Ubuntu 24.04 minimal, user non-root, droits limités au /workspace monté.
FROM ubuntu:24.04

ARG AGENT_UID=1001
ARG AGENT_GID=1001

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    NODE_VERSION=22 \
    PATH=/home/agent/.local/bin:/usr/local/bin:/usr/bin:/bin

# Base + Node 22 + Python 3 + git/curl/jq (couches stables d'abord)
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl gnupg git jq make build-essential \
      python3 python3-pip python3-venv pipx \
      ripgrep fd-find \
    && curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor -o /usr/share/keyrings/nodesource.gpg \
    && echo "deb [signed-by=/usr/share/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_VERSION}.x nodistro main" > /etc/apt/sources.list.d/nodesource.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/* /tmp/* /var/tmp/*

# Création user non-root
RUN /usr/sbin/groupadd -g ${AGENT_GID} agent \
    && /usr/sbin/useradd -m -u ${AGENT_UID} -g ${AGENT_GID} -s /bin/bash agent

# Outils sécu cross-IA (gitleaks + trufflehog + gitsign — pin par version)
ARG GITLEAKS_VERSION=8.21.2
ARG TRUFFLEHOG_VERSION=3.86.1
ARG GITSIGN_VERSION=0.17.1
ARG GITSIGN_SHA256=69213a8a0813a151e5a47d0060862952ff833a845d57309dff76f7ba6600abae
RUN set -eux \
    && curl -fsSL -o /tmp/gitleaks.tgz "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz" \
    && tar -xzf /tmp/gitleaks.tgz -C /usr/local/bin gitleaks \
    && curl -fsSL -o /tmp/trufflehog.tgz "https://github.com/trufflesecurity/trufflehog/releases/download/v${TRUFFLEHOG_VERSION}/trufflehog_${TRUFFLEHOG_VERSION}_linux_amd64.tar.gz" \
    && tar -xzf /tmp/trufflehog.tgz -C /usr/local/bin trufflehog \
    && curl -fsSL -o /usr/local/bin/gitsign "https://github.com/sigstore/gitsign/releases/download/v${GITSIGN_VERSION}/gitsign_${GITSIGN_VERSION}_linux_amd64" \
    && echo "${GITSIGN_SHA256}  /usr/local/bin/gitsign" | sha256sum -c - \
    && chmod +x /usr/local/bin/gitsign /usr/local/bin/gitleaks /usr/local/bin/trufflehog \
    && rm -f /tmp/*.tgz

# npm globals : Claude Code + Codex CLI
RUN npm install -g --no-audit --no-fund \
      @anthropic-ai/claude-code \
      @openai/codex \
    && npm cache clean --force

USER agent
WORKDIR /workspace

# Pré-install pip user tools (pre-commit, semgrep, pip-audit) via pipx
RUN pipx install pre-commit \
    && pipx install semgrep \
    && pipx install pip-audit

# Defaults (overridables par docker-compose)
ENV OTEL_EXPORTER_OTLP_ENDPOINT=http://host.docker.internal:4318 \
    DISABLE_TELEMETRY=0

CMD ["/bin/bash", "-l"]
