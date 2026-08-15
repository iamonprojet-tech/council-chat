# Makefile — cibles agnostiques cross-IA / production.
# Voir AGENTS.md §6 pour le workflow obligatoire avant "task complete".

SHELL := /bin/bash
.DEFAULT_GOAL := help
.PHONY: help build test lint security cross-review observability eval eval-gate eval-gate-test sandbox sandbox-image clean

PRECOMMIT := $(HOME)/.local/bin/pre-commit
SEMGREP   := $(HOME)/.local/bin/semgrep
PIPAUDIT  := $(HOME)/.local/bin/pip-audit

help: ## Affiche cette aide
	@awk 'BEGIN {FS = ":.*##"; printf "\nCibles disponibles :\n\n"} \
		/^[a-zA-Z_-]+:.*?##/ { printf "  \033[36m%-20s\033[0m %s\n", $$1, $$2 }' $(MAKEFILE_LIST)

build: ## Build (Node) + check TS
	@if [ -f package.json ] && jq -e '.scripts.build' package.json > /dev/null 2>&1; then npm run build; else echo "(no build script — skip)"; fi
	@if [ -f package.json ] && jq -e '.scripts.check' package.json > /dev/null 2>&1; then npm run check; fi

test: ## Tests (Node + Python)
	@if [ -f package.json ] && jq -e '.scripts.test' package.json > /dev/null 2>&1; then npm test; fi
	@if [ -d tests ] && find tests -name "test_*.py" -o -name "*_test.py" | grep -q .; then python3 -m pytest tests/ -q; fi

lint: ## Lint (pre-commit run all)
	$(PRECOMMIT) run --all-files

security: ## Scan sécu complet (gitleaks + trufflehog + semgrep + audit deps)
	@echo "=== gitleaks ===" && gitleaks detect --no-git --verbose .
	@echo "=== trufflehog ===" && if command -v trufflehog >/dev/null 2>&1; then trufflehog --no-update filesystem --only-verified --fail .; else echo "(trufflehog absent — skip)"; fi
	@echo "=== semgrep ===" && $(SEMGREP) --config=p/default --config=p/security-audit --config=p/secrets --error --skip-unknown-extensions .
	@echo "=== pip-audit ===" && if [ -f requirements.txt ] || [ -f pyproject.toml ]; then test -x "$(PIPAUDIT)" || { echo "pip-audit absent"; exit 1; }; $(PIPAUDIT); fi
	@echo "=== npm audit ===" && if [ -f package.json ]; then npm audit --audit-level=high; fi

cross-review: ## Review read-only structurée via Claude CLI + Codex CLI (BASE_SHA=<SHA40>)
	@test -n "$(BASE_SHA)" || { echo "BASE_SHA=<SHA40> requis" >&2; exit 2; }
	@./scripts/cross-review.sh --base "$(BASE_SHA)"

observability: ## Démarre la stack OTel (Jaeger all-in-one)
	docker compose -f infra/observability/docker-compose.yml up -d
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

sandbox: ## Build l'image sandbox dev + lance un shell interactif dedans
	docker compose -f infra/sandbox/docker-compose.yml build
	docker compose -f infra/sandbox/docker-compose.yml run --rm sandbox

sandbox-image: ## Build l'image CAGE du runner `boby/sandbox-saas-test:latest` (réseau coupé, read-only, non-root)
	docker build -f deploy/sandbox/Dockerfile.saas-test -t boby/sandbox-saas-test:latest deploy/sandbox/
	@echo "✅ Image boby/sandbox-saas-test:latest prête. Activation runner : BOBY_ENABLE_SANDBOX=1 (+ BOBY_SANDBOX_USER=rootless en Docker rootless)."

clean: ## Nettoie les artefacts de build
	rm -rf dist build coverage .pytest_cache .ruff_cache .mypy_cache
	find . -name __pycache__ -type d -prune -exec rm -rf {} + 2>/dev/null || true
	find . -name '*.pyc' -delete 2>/dev/null || true
