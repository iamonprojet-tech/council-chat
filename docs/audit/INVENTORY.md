# INVENTORY — état réel boby au 2026-05-28

> Audit factuel des capabilities exposées. Lecture du code uniquement, aucune
> affirmation sans `grep`/`find` correspondant.

## 1. Adapters MCP gateway (`src/server/mcp/gateway/adapters/`)

| Adapter            | Fichier (loc)               | Statut    | Source des tools     | Risk |
|--------------------|------------------------------|-----------|----------------------|------|
| `boby_local`       | `boby_local.ts` (4159o)     | built-in  | introspection boby   | med  |
| `composio_github`  | `composio_github.ts` (11731o)| built-in  | Composio platform   | high |
| `composio_gmail`   | `composio_gmail.ts` (P3 nuit 28-mai) | built-in | Composio Gmail | high |
| `e2b`              | `e2b.ts` (P2 nuit 28-mai)   | built-in  | E2B Cloud HTTP API  | high |
| `filesystem`       | `filesystem.ts` (12873o)    | built-in  | MCP filesystem spec  | med  |
| `perplexity`       | `perplexity.ts` (5221o)     | built-in  | Perplexity API       | low  |
| `playwright`       | `playwright.ts` (11994o)    | built-in  | Playwright lib       | med  |
| `tavily`           | `tavily.ts` (3044o)         | built-in  | Tavily API           | low  |

Total : **8 adapters réels** (`e2b` + `gmail` en `install_status=pending`
tant que `E2B_API_KEY` / `COMPOSIO_GMAIL_MCP_URL` absent → pas listés dans
Agency section, anti-halluc respecté).

### Tools exposés (échantillon)

- `filesystem` : `read_text_file`, `list_directory`, `search_files`,
  `write_file`, `create_directory`, `edit_file` (+ alias).
- `composio_github` : opérations github via Composio (issues, PRs, repos).
- `playwright` : browse, click, fill, screenshot, get_text.
- `tavily`, `perplexity` : web search + deep research.
- `boby_local` : introspection (état boby, telemetry, runtime).

Tous les tool_ids vrais sont sourcés au runtime via `bootstrap.ts` →
`tools_registry` (SQLite). Le système Agency liste les 30 premiers ready.

## 2. Capability gaps (mis à jour fin de session)

| Capability             | Statut       | Effort estimé | Notes                         |
|------------------------|--------------|---------------|-------------------------------|
| E2B sandbox cloud      | ✅ livré (P2) | -             | Adapter + 10/10 tests + bootstrap pending |
| Gmail (send/list/search) | ✅ livré (P3) | -            | Composio Gmail + tests + bootstrap pending |
| Auto-approve tier read-only | ✅ livré (P4) | -        | canAutoApprove + 11/11 tests   |
| Anti-halluc tool_id    | ✅ livré (P1) | -            | Golden eval 3/3 sur 3 modèles  |
| Notion (page/db)       | ❌ manquant  | 4-6h          | Pattern composio_gmail à dupliquer ; refactor commune _composio_core en PR suivante |
| Linear (issues)        | ❌ manquant  | 4-6h          | Idem Notion                    |
| Slack messaging        | ❌ manquant  | 4-6h          | Idem Notion                    |
| Stripe ops             | ❌ wired     | 1 jour        | Crédential AES-256-GCM en place ; juste les calls à câbler |
| Extension Chrome bridge serveur-side | ❌ manquant | 1 jour | Bridge WebSocket extension existe ; manque adapter serveur |
| Workflow branching (if/for_each/retry) | ❌ manquant | 2-3 jours | Hors scope nuit |
| Refactor composio_core (Gmail+GitHub dupes) | dette tech | 2-3h | Reconnu dans P3 — à faire après 3+ services Composio |

## 3. Agency + safety état

- `src/server/connectors/prompt.ts` : `buildAgencySection()` injecte top 30
  tools `install_status=ready` triés par risk asc puis category. Cache 60s.
- Anti-halluc tool_id : ligne 165 — "N'invente pas de tool_id : si rien dans
  la liste ne convient, dis-le clairement au lieu de bricoler."
- AGENTS.md §1+§2 injecté (PR #81) dans flattenPrompt + toRoleMessages.
- Workflow approval v0.93.0 : parser + SHA-256 anti-tampering + safety hook +
  TTL 1h + 3-way hash match (proposal.ts, from_chat.ts, executor.ts).

## 4. Eval harness

- `tests/eval/run_eval.py` (runner principal)
- Runners : `llm_openrouter.py` (live OpenRouter)
- Golden : `llm_baseline.jsonl` (6 cases), `smoke.jsonl` (3 cases)
- VERSION : `0.3.0`
- À étoffer : golden cases anti-halluc tool_id (cf P1 ce soir).

## 5. Cross-review

- Script : `scripts/cross-review.sh` (191 lignes)
- Branches : A = Claude via Anthropic API (skip si pas de clé), B = OpenRouter
  (défaut `google/gemini-2.5-pro`)
- Verdict : exit 1 si ≥1 CRITICAL agrégé.
- CLIs locaux disponibles : `codex`, `gemini`, `agy`, `claude` (en `/usr/bin/`
  ou `~/.local/bin/`).

## 6. PRs ouvertes (au 2026-05-28)

| #  | Branche                                | Base                       | Sujet                          |
|----|----------------------------------------|----------------------------|--------------------------------|
| 81 | `feat/council-agents-md-injection`    | `chore/bootstrap-cross-ia-prod` | AGENTS.md §1+§2 inject 10 LLMs |
| 80 | `chore/bootstrap-cross-ia-prod`       | `main`                      | Stack cross-IA prod            |
| 79 | `feat/pr-wire-5ia-fix-v2`             | `main`                      | 6 IAs live (v0.84.1)           |
| 63 | `feat/s3-sandbox-dockerfile-bundle`   | `main`                      | Dockerfile saas-test v2        |
| 62 | `feat/s3-budget-cap`                  | `main`                      | Budget cap daily               |
| 55 | `feat/job-61f61571-...`               | `main`                      | Foo.md placeholder             |

## 7. Pile technique vérifiée

- Node ≥22.18.0 strip-only TS (cf `package.json`).
- Tests : `npm run test:all` (test-all.mjs) qui agrège jobs/web/workflows/gateway/connectors.
- TS check : `npm run check`.
- Sec tools installés : gitleaks 8.21.2, semgrep 1.164.0, pre-commit 4.6.0,
  trufflehog 3.86.1 (cf CDC 27-mai).
- Pas de `Makefile` (les invocations `make test` dans AGENTS.md sont des
  conventions pour le futur Makefile; aujourd'hui = `npm run test:all`).

## 8. Périmètres verrouillés

- `src/server/safety/` (ASI01 v0.79.0) : aucun agent IA n'y touche.
- `.env*` (sauf `.env.example`) : pas commit.
- `tests/eval/golden/` : bump `tests/eval/VERSION` à chaque modif.

---

Maintenu via session nuit 2026-05-28. À régénérer à chaque session structurante
(append plutôt que rewrite — l'historique fait foi).
