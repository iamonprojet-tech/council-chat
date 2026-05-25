# CDC boby + classroom

Source unique de vérité. Màj 2026-05-24.

## 1. VISION

**boby** = OS IA personnel multi-domaine (sites/e-commerce/vidéo/marketing/logiciels/trading/prospection/training open-source). Pas SaaS. Pour Bibi seul.

**classroom** = pilot fine-tune local pour indépendance APIs frontier. Cible boby-code + boby-devops sur terrain boby (PRs, diffs, reviews, mémoires, work orders).

**Pourquoi** : autonomie économique, contrôle total (audit/safety/isolation/on-prem), multi-domaine, effet levier 3 IA codeuses parallèle ~3.5×.

## 2. ARCHITECTURE

### Council multi-LLM
Actuel 3 fixes (Claude Opus 4.7 + Codex GPT-5 + Gemini 2.5 Pro). Cible pool 10 IA (arxiv 2603.20324 selection bottleneck) activation 3-5/tâche (intent classifier pas implémenté). Validé +30 pts ASI01 isolés council vs claude standalone.

### MCP Gateway in-process (src/server/mcp/gateway/)
4 adapters opérationnels :
- tavily v0.74.0 — HTTP REST web search, allowlist domains
- filesystem v0.75.0+v0.77.0 — stdio JSON-RPC, per-conv isolation Map<conv_id>, max 50 LRU, perms 0700
- composio_github v0.76.0+v0.76.1 — HTTP MCP server a8d61b91, 12 tools, auth ac_kedurE8PDrjI scopes repo+user
- playwright v0.78.0+PR77.1 — Node lib direct, Chromium headless, allowlist GitHub/Wiki/SO, 6 safety patterns

Safety_verdict unifié, audit R2 hash-chained + OTLP, scopes par-tool, allowlist server-side. Écart : custom REST/JSON-RPC pas SDK officiel.

### Safety layer
Verdict 3-judge majority. ADMIN_DENIED_TOOLS hard-deny + allowlist. Per-conv isolation. Subprocess hygiene detached:true + kill(-pgid). Sandbox Docker rootless + E2B option.

### Memory
V1 memory_items + FTS5 (PR68 100% réel). V2 benchmark cible MemMachine 93%. Mem0 rejeté.

### Eval harness
326 cases (golden 56/memory 40/security 132/red_team 60/tool_policy 40/ui_smoke 30). OWASP ASI01-10. Judge LLM 3-judge majority. Runner v0.75.1 health-check + dead detection.

### Classroom
Base Qwen3.6-27B (Apache 2.0, 262K, SWE-bench V 77.2%). HW 2× RTX PRO 6000 Blackwell 96GB (~$8.5K/c), single-GPU train + 2e vLLM serving, Spheron $0.88/h burst. Axolotl QLoRA r=128. ChatML multi-turn. Pipeline 11 étapes (baseline→corpus→Curator→Distilabel 5 profs→rejection sampling 3 judges≥9/10→SFT→preference→DPO/SimPO→canary→substitution). Eval boby + benchmarks publics. Déploiement vLLM adapter MCP boby-local.

### Infra VPS
ubuntu@100.99.195.63, repo /home/ubuntu/council-chat, systemd boby port 8787, logs /var/log/boby/, .env gitignored COMPOSIO_<TOOLKIT>_*.

## 3. ÉTAT ACTUEL (2026-05-24)

Tags : v0.74.0→v0.78.0 (Tavily, Filesystem, Runner safety, Composio GH, per-conv iso, Playwright).
Commits récents : b0abad7 handoff, bb1718c PR77.1 registry, 41df238 PR76.1 slugs+admin removed.
Incidents résolus : 682 zombies subprocess (process-group kill fix), crash loop EADDRINUSE auto-résolu 01h52, BOBY_EVAL_URL 8989→8787, incident sécu Composio May 23 (nouvelle auth+server).
Baselines : gemini full 326 polluée, claude-opus-4-7 standalone full en cours tmux claude-baseline.

TODOs priorité décroissante :
1. Routing ASI01 option C — brief PR-ASI01 prêt à dispatcher (voir output shell ci-dessous)
2. Récupérer baseline claude propre (~3h35)
3. Brief PR-CLASS-0 classroom
4. PR72 hardening sécu (ASI02/05/08) sautée
5. Fix gemini-cli crash formats longs
6. Cleanup Composio orphelin 48f7ade3 UI dashboard
7. Rotation préventive COMPOSIO_API_KEY
8. Pool 10 IA dynamique
9. Skills auto-actifs intent classifier
10. Memory V2 benchmark
11. Adapters business + content
12. Cleanup untracked V3_STEP1_REPORT.md, real_boby_iso.jsonl

## 4. ROADMAP

Court (semaine) : routing ASI01 C, brief PR-CLASS-0, baseline claude récupéré, PR72 hardening.
Moyen (sem +1-2) : Memory V2, skills auto-actifs, adapters business+content, pool 10 IA.
Long (sem +3-28) : classroom pilot sem+3-4, télémétrie 30j → H24, boby V2 ~11 sem, HGM self-evolving sem+12+.

## 5. DÉCISIONS CLÉS

Stack adopté : vLLM, SGLang, R2 hash-chained, OTLP, Docker rootless + E2B option, subprocess claude -p + APIs officielles.
Rejeté : LangGraph (redondant), CrewAI (4 CVE 2026), AutoGen (maintenance), Mem0 (MemMachine supérieur), SDK MCP officiel (écart documenté).
Naming : env COMPOSIO_<TOOLKIT>_<USAGE>, branches feat/pr<N>-<short>, tags vMAJOR.MINOR.PATCH, commits PR<N>: <verb>.
Sécurité : OWASP ASI01-10 couvert, hard-deny admin + allowlist server-side, per-conv isolation, audit R2 immuable.
Légal classroom : distillation multi-teacher perso non-commercial = zone grise tolérée. Commercial = exclu.

## 6. CONSTITUTION BIBI

Zéro flatterie/invention/hedging/laziness. Vérification web/code avant assertion. Single bloc copy-pasteable jamais fichier downloader. Brief Hermes multi-step >5min. Français direct abrégé. Pas mémoire business/IA projets/juridique.
Règle ouverture : vérif shell concrète avant assertion système. Sans sortie réelle = "non vérifié".
Budget : eval cost-stop $10, Spheron $0.88/h, H24 ≥60M tokens/mois 30j.

## 7. JOURNAL

### 2026-05-24 nuit (mandat autonomie multi-IA — Bibi parti)
**Mandat** : Claude + Codex + agy parallèles, 3 PRs cibles (v0.80.0 Codex, v0.81.0 Claude, v0.82.0 agy), pas de validation humaine.
**Réalisé Claude (v0.81.0 — PR-CLASS-INTEGRATION, SHA 74172d4)** : classroom native dans boby. DB (7 tables idempotentes), API REST + WS, runner TS pipeline 7 phases avec stream events + cancel, service pod_runner SSH (stopVllm/trainSft/trainDpo/restartVllm/evalLocal) avec eager capture stdout/stderr, UI standalone `?classroom=1` (liste + wizard + détail timeline + eval + logs WS), gated `BOBY_CLASSROOM_ENABLED=1`. 9/9 tests nouveaux, 162/162 jobs existants, 267/267 smoke, tsc clean. INTEGRATION.md complet.
**Phase 2 docs** : migration scripts Python → TS, council wrap teachers/judges (attend PR-COUNCIL-10IA), e2e GPU réelle.
**Codex en cours** : SFT loss 1.21→0.55 mi-course (~58min bg term), DPO chaîné après. Tag v0.80.x quand adapter validé.
**agy en cours** : ajout 6 connecteurs (DeepSeek/Grok/Mistral/Qwen/Llama/boby-local), council 10 IAs (3 fixes + 7 pool). Tag v0.82.0 attendu.

### 2026-05-24 (incident Composio + cleanup + CDC V1)
Décisions : continue PR74-78 as-is, vision OS IA personnel confirmée, CDC créé.
Réalisé : incident Composio résolu (auth ac_kedurE8PDrjI + server a8d61b91), 3 commits cleanup (b0abad7/bb1718c/41df238), baseline claude lancé tmux, CDC V1.
Pending : routing ASI01 C dispatch, brief PR-CLASS-0, récupérer baseline.

### 2026-05-23 (nuit empilement PR74-78)
6 tags livrés 24h, bug zombies fixé, crash loop auto-résolu.
4 adapters MCP opérationnels, 682 zombies cleanupés.
Pending : routing ASI01 (4 fails gemini), PR72 sautée.

## 8. BRIEFS HERMES EN ATTENTE

PR-ASI01 routing defense-in-depth : généré via echo en sortie shell au moment du dispatch (regénérable session Claude).

### 2026-05-25 nuit (PR-WIRE-5IA-FIX-V2 — v0.84.1, Claude autonome)
**Cible** : refactor 5 connectors API directes → OpenRouter (clé unique) + ajout GLM 11ᵉ IA + capture thinking unifiée.
**Livré sur feat/pr-wire-5ia-fix-v2, tag v0.84.1** :
- Helper partagé `src/server/connectors/openrouter_client.ts` (streamOpenRouter avec headers HTTP-Referer/X-Title + capture `reasoning`→`thinking`).
- 5 connectors refactos (DeepSeek/Grok/Mistral/Qwen/Llama) : OpenRouter prioritaire, fallback API directe (backward compat), reasoning configurable via env `<PROVIDER>_REASONING`.
- 1 nouveau connector `glm_api.ts` (z-ai/glm-5.1, OpenRouter-only, tier 1).
- Modèles défaut OpenRouter mai 2026 : `deepseek-v4-flash` ($0.10/$0.20), `grok-4.3` ($1.25/$2.50), `mistral-medium-3.1` ($0.40/$2.00), `qwen3.5-plus-20260420` ($0.30/$1.80), `llama-4-maverick` ($0.15/$0.60), `glm-5.1` ($0.98/$3.08).
- Registry pool 10→11 IAs ; `/api/council/pool` retourne 11 ; UI Settings/Council card GLM + libellé "11 IAs".
- Tests live : 6/6 OK via OpenRouter (latence 314-5835ms), thinking visible pour DeepSeek/Grok/Qwen/GLM (4 modèles à reasoning configurable).
- tsc strict clean, smoke 267/267 PASS. Coût test < $0.001.
**Coexistence claude-master (PR-OMEGA parallèle)** : décisions D1-D4 dans `docs/AUTONOMOUS_DECISIONS_PR_WIRE_5IA.md`. Helper concurrent `openrouter_base.ts` (v3.2 model) reste sur la branche PR-OMEGA ; isolation par branche.

## ANNEXE — PRINCIPES KARPATHY + AUTORESEARCH (2026-05-25)
Référence multica-ai/andrej-karpathy-skills (152k stars) + karpathy/autoresearch (66k stars).
4 principes ajoutés à AGENTS.md/CLAUDE.md/AUTONOMOUS_DIRECTIVE.md.
Pattern Karpathy Loop = moteur de référence pour:
- PR-AUTO-IMPROVE-V1 (v0.90.0) — boucles self-eval/self-improve
- PR-BOBY-LAB (v0.95.0) — dissection/reproduction outils OSS
- PR-CLASS-1 — fine-tune Qwen via micro-experiments overnight (vs gros run risqué)
- Toute optim future: time budget + single metric + git rollback
