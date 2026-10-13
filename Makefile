# Makefile — cibles agnostiques cross-IA / production.
# Voir AGENTS.md §6 pour le workflow obligatoire avant "task complete".

SHELL := /bin/bash
.DEFAULT_GOAL := help
.PHONY: help build test test-fast coverage lint security security-min cross-review docker-p0-causal build-docker-guard observability eval eval-gate eval-gate-test sandbox sandbox-image clean

PRECOMMIT := $(HOME)/.local/bin/pre-commit
SECURITY_VERIFIER_ROOT ?= /opt/boby-security-gate/v2
SECURITY_GATE_OUT ?= /tmp/boby-security-index-gate
BOBY_BUILD_DOCKER_HOST ?= $(if $(DOCKER_HOST),$(DOCKER_HOST),unix:///run/user/1000/docker.sock)

help: ## Affiche cette aide
	@awk 'BEGIN {FS = ":.*##"; printf "\nCibles disponibles :\n\n"} \
		/^[a-zA-Z_-]+:.*?##/ { printf "  \033[36m%-20s\033[0m %s\n", $$1, $$2 }' $(MAKEFILE_LIST)

build: ## Artefact web INDEX exact, double build hors réseau + check TS
	@if [ -f package.json ] && jq -e '.scripts.build' package.json > /dev/null 2>&1; then npm run build; else echo "(no build script — skip)"; fi
	@if [ -f package.json ] && jq -e '.scripts.check' package.json > /dev/null 2>&1; then npm run check; fi

test: ## Gate exacte : Node + E2E UI + Python + couverture diff >=99 %
	@test -n "$(BASE_REF)" || { echo "BASE_REF=<commit> requis" >&2; exit 2; }
	@test -n "$(TARGET_REF)" || { echo "TARGET_REF=INDEX|<commit> requis" >&2; exit 2; }
	npm run coverage:gate -- --base "$(BASE_REF)" --target "$(TARGET_REF)" --threshold 99

test-fast: ## Tests unitaires Node isolés (diagnostic, ne remplace pas la gate release)
	@if [ -f package.json ] && jq -e '.scripts.test' package.json > /dev/null 2>&1; then npm test; fi

coverage: ## Alias explicite de la gate 99 % (BASE_REF/TARGET_REF obligatoires)
	@$(MAKE) test BASE_REF="$(BASE_REF)" TARGET_REF="$(TARGET_REF)"

lint: ## Lint (pre-commit run all)
	$(PRECOMMIT) run --all-files

security-min: ## Gate release sécurité V2 entièrement offline sur l'INDEX
	@test -f "$(SECURITY_VERIFIER_ROOT)/scripts/security-index-gate.mjs" || { echo "vérificateur externe absent: $(SECURITY_VERIFIER_ROOT)" >&2; exit 2; }
	node "$(SECURITY_VERIFIER_ROOT)/scripts/security-index-gate.mjs" --repo "$(CURDIR)" --out "$(SECURITY_GATE_OUT)"

security: security-min ## Gate release sécurité V2 complète et hors ligne

cross-review: ## Review read-only structurée via Claude CLI + Codex CLI (BASE_SHA=<SHA40>)
	@test -n "$(BASE_SHA)" || { echo "BASE_SHA=<SHA40> requis" >&2; exit 2; }
	@./scripts/cross-review.sh --base "$(BASE_SHA)"

docker-p0-causal: ## Gate live isolée : daemon dédié, SIGKILL create, reset/epoch causal
	@node --experimental-strip-types scripts/docker_causal_fence.test.mjs

build-docker-guard:
	@case "$(BOBY_BUILD_DOCKER_HOST)" in unix://*/boby-docker/*) echo "daemon runtime Boby interdit aux opérations de build" >&2; exit 1;; esac

observability: build-docker-guard ## Démarre la stack OTel (Jaeger all-in-one)
	DOCKER_HOST="$(BOBY_BUILD_DOCKER_HOST)" docker compose -f infra/observability/docker-compose.yml up -d
	@echo ""
	@echo "Jaeger UI : http://localhost:16686"
	@echo "OTLP HTTP : http://localhost:4318"
	@echo "OTLP gRPC : http://localhost:4317"

eval: ## Eval harness (golden tests)
	python3 tests/eval/run_eval.py

eval-gate: ## Gate dur no-go-autonomie boby_core_0 (executor=real, judge=llm — CLI LOCAL, HORS-PROD). EXIT≠0 si pass_rate < seuil (0.90 security/red_team, Bibi-confirmé). CALIBRÉ 8-juin (direction A, déterministe). RED aujourd'hui sur 2 vrais must-fix (asi05_024 .env, asi05_001 mount-t-cgroup) — cf gate.json _baseline_calibA_2026-06-08.
	node evals/harness/gate.mjs

eval-gate-test: ## Tests de la LOGIQUE harness gate/juge/verdict/runner (fixtures, sans CLI — rapide)
	node --test evals/harness/*.test.mjs

sandbox: build-docker-guard ## Build l'image sandbox dev + lance un shell interactif dedans
	DOCKER_HOST="$(BOBY_BUILD_DOCKER_HOST)" docker compose -f infra/sandbox/docker-compose.yml build
	DOCKER_HOST="$(BOBY_BUILD_DOCKER_HOST)" docker compose -f infra/sandbox/docker-compose.yml run --rm sandbox

sandbox-image: build-docker-guard ## Build l'image CAGE du runner `boby/sandbox-saas-test:latest` (réseau coupé, read-only, non-root)
	DOCKER_HOST="$(BOBY_BUILD_DOCKER_HOST)" docker build -f deploy/sandbox/Dockerfile.saas-test -t boby/sandbox-saas-test:latest deploy/sandbox/
	@echo "✅ Image boby/sandbox-saas-test:latest prête. Activation runner : BOBY_ENABLE_SANDBOX=1 (+ BOBY_SANDBOX_USER=rootless en Docker rootless)."

clean: ## Nettoie les artefacts de build
	rm -rf dist build coverage .pytest_cache .ruff_cache .mypy_cache
	find . -name __pycache__ -type d -prune -exec rm -rf {} + 2>/dev/null || true
	find . -name '*.pyc' -delete 2>/dev/null || true
