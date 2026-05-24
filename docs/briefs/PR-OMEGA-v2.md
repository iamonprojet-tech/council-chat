PR-OMEGA v2 — MASTER BRIEF Boby OS IA omni-capable (SOTA mai 2026 vérifié web)

CONTEXTE
- Repo ~/council-chat, main @ v0.83.0
- En cours: v0.84.0 PR-WIRE-5IA + v0.85.0 PR-MEM-V2 (À RÉVISER selon Hindsight findings ci-dessous)
- Master source vérité: docs/CDC_BOBY.md
- Branche maître: feat/pr-omega-master (from main @ v0.85.0 quand mergée)

VISION (Bibi)
Boby = OS IA personnel omni-capable + multi-tenant ready:
1. Tous outils branchés sur PLATEFORME boby (pas par IA), via MCP Gateway central
2. Les 10 IAs council partagent les tools via API standardisée MCP
3. Auto-discovery dynamique: IA détecte manque outil → suggère MCP → user valide → install auto
4. Capabilities: dev coding, business ops (Shopify/Stripe/Ads/compta FR), média (Veo 3.1/Flux 2), auto-amélioration bordée
5. Mémoire massive permanente (Hindsight ou MemMachine)
6. Thinking visible toutes IAs tous modes (PR-WIRE-5IA en cours)
7. Multi-tenancy ready: credentials encrypted AES-256 per user_id

PRÉREQUIS WEB SEARCH OBLIGATOIRE PAR PHASE
À chaque PR, web search "[techno] May 2026" pour valider la version actuelle.

MASTER ORCHESTRATOR (Claude Code agent)
Tu lis ce brief. Tu attends v0.84+v0.85 mergées (poll git tag /5min, max 8h wait). Puis dispatch séquentiel 5 sous-PRs sur sessions tmux dédiées. Master log: docs/PR_OMEGA_MASTER_LOG.md (état + décisions + commits + cost cumulé).

═══════════════════════════════════════════════════
PR-MEM-V2-REVISED — Décision Hindsight vs custom (v0.85.0)
═══════════════════════════════════════════════════
AVANT de dispatcher PR-OMEGA, si PR-MEM-V2 (claude-memv2) n'est pas encore mergé, INTERVENIR pour réorienter:
- Évaluer Hindsight (91.4% LongMemEval, MCP-native, MIT Docker) vs custom FTS5+sqlite-vec
- Si Hindsight gagne (probable): refactor pour intégration Hindsight as MCP server
- Sinon: custom mais avec FAISS au lieu de sqlite-vec (meilleure perf 2026)
- TOUJOURS: CDC_BOBY.md injecté priorité absolue
- Cost embeddings: <$30 one-time + $0.01/jour delta

═══════════════════════════════════════════════════
SOUS-PR-1 — TOOL-GATEWAY-MCP (v0.86.0) | session: claude-gateway
═══════════════════════════════════════════════════
- Branche: feat/pr-tool-gateway-mcp
- ARCHITECTURE: MCP Gateway central comme ContextForge pattern
  Web search avant: "ContextForge MCP gateway 2026" + "TrueFoundry MCP discovery"
  Choisir: integrate ContextForge ou implémenter custom inspired (Python/TS)
- src/server/mcp/gateway/ refactor (registry central + dynamic discovery)
- API:
  GET /api/tools?query=NL → semantic search FAISS sur descriptions tools (intelligent_tool_finder pattern)
  POST /api/tools/invoke {tool_id, args, agent_caller, user_id}
  POST /api/tools/install {package, source, auto_approved} → install auto (npm/pip) après audit
  GET /api/tools/discover?keywords=X → web search MCP catalog pour outils manquants
- DB: tools_registry, tools_credentials (AES-256-GCM encrypted per user_id), tools_audit_log
- OAuth 2.1 flow standard (Stripe MCP compliant)
- OpenTelemetry traces sur toutes invocations
- IDENTITY/POLICY-SCOPED DISCOVERY (TrueFoundry pattern): agents voient seulement tools autorisés par leur identity+workspace
- HUMAN CONFIRMATION OBLIGATOIRE pour actions monétaires/irréversibles (Stripe MCP recommendation)
- Toutes IAs council appellent via gateway, plus direct
- Backward compat MCPs existants (composio + claude-cli + codex-cli)
- Tag v0.86.0

═══════════════════════════════════════════════════
SOUS-PR-2 — MULTIMODAL (v0.87.0) | session: claude-multimodal
═══════════════════════════════════════════════════
- Branche: feat/pr-multimodal
- WEB SEARCH "video generation models May 2026" + "image generation models May 2026" avant code
- VIDÉO (modèles confirmés mai 2026):
  * Veo 3.1 (Google, native 4K, vertical, leader prompt adherence)
  * Runway Gen-4.5 (#1 benchmark, motion brushes)
  * Kling 3.0 (action physics, 2min videos, free tier)
  * Seedance 2.0 (ByteDance fév 2026, premier unifié audio-vidéo, lip-sync 8+ langues)
  * Luma Ray3 (Hi-Fi 4K HDR, physics)
  * Wan 2.6 (Alibaba, OPEN-SOURCE local deploy possible)
  * Pika 2.5 (budget viral)
  * NE PAS inclure Sora 2/2.5 — DISCONTINUÉ (web avril 2026, API septembre 2026)
- IMAGE (modèles confirmés mai 2026):
  * Flux 2 (Black Forest Labs, photoréalisme leader)
  * Imagen 4 (Google avril 2026, S-tier photoréalisme + text rendering)
  * Midjourney v7 (artistic king)
  * GPT Image 1.5 / DALL-E 4 (instruction following)
  * Recraft V4 (vectors + brand consistency)
  * Ideogram 3.0 (text in images)
  * Adobe Firefly 3 (commercial license safe + indemnification)
  * Stable Diffusion 4 (open-source self-host)
- ROUTAGE via aggregators:
  * Fal.ai (industry standard, fastest, cost-effective) — PRIMARY
  * Replicate (fallback)
  * OpenRouter (LLM only, pas media)
  * Direct API providers comme fallback (Google Vertex AI, OpenAI, Black Forest Labs)
- Connecteurs branchés sur TOOL-GATEWAY (PR-1), PAS sur IA spécifique
- UI: preview inline chat + galerie /media (search, filter, download)
- Stockage data/media/ avec metadata + thumbnails + duration + cost
- Cost tracking par génération + budget cap user-defined
- Tag v0.87.0

═══════════════════════════════════════════════════
SOUS-PR-3 — INTEGRATIONS-MAX (v0.88.0) | session: claude-integrations
═══════════════════════════════════════════════════
- Branche: feat/pr-integrations-max
- WEB SEARCH "[service] MCP server 2026 official" pour CHAQUE intégration
- MCPs OFFICIELS confirmés (priorité absolue):
  E-COMM: Shopify (4 servers: Storefront/Customer/Checkout preview/Dev), Stripe (mcp.stripe.com remote), PayPal (2025+), Your Next Store (/api/mcp), Razorpay
  COMMS: Slack (officiel), Telegram (community mature), Gmail (Google MCP officiel)
  DB: Supabase (RLS-aware), Postgres officiel, Prisma (npx prisma mcp)
  CLOUD: AWS (awslabs/mcp 9K stars), Filesystem, Git, Memory officiels
- À CONSTRUIRE ou trouver community (vérifier disponibilité):
  ADS: Google Ads, Meta Ads Manager, TikTok Ads (rare community)
  AMAZON: SP-API (pas de MCP officiel connu, custom wrapper)
  COMPTA FR: Pennylane (custom wrapper basé sur leur API), Indy (custom)
  PRODUCTIVITÉ: Notion (officiel), Linear (officiel), Airtable (community)
- Chaque intégration:
  * OAuth flow dans UI Settings/Integrations (one-click install)
  * Credentials encrypted dans tools_credentials (AES-256-GCM)
  * Audit log toutes invocations
  * Rate limiting per user
  * Sandbox mode test avant prod
- Doc docs/integrations/MCP_CATALOG_2026.md (liste complète + setup guides + cost estimates)
- Tag v0.88.0

═══════════════════════════════════════════════════
SOUS-PR-4 — AGENTIC-WORKFLOWS (v0.89.0) | session: claude-workflows
═══════════════════════════════════════════════════
- Branche: feat/pr-agentic-workflows
- FRAMEWORK: décider entre:
  * Claude Agent SDK (Anthropic-native, alimente Claude Code, MCP-natif) — RECOMMANDÉ pour boby (cohérence stack)
  * LangGraph (#1 production stateful, mature, plus de community)
- Boby reçoit objectif haut niveau ("gère mon Shopify Q3 2026")
- Planner LLM (Claude Opus 4.7) décompose en sous-tâches → DAG
- Exécution multi-step via tools du gateway PR-1
- Retry policies, circuit breakers, budget enforcement par workflow
- HUMAN-IN-THE-LOOP CHECKPOINTS (Anthropic Claude SDK pattern + Arthur 2026 pattern):
  * Actions critiques (publish product, ads spend > $50, transferts $, edit prod DB) → approval Bibi obligatoire
  * UI modal avec preview, coût estimé, risque level (LOW/MED/HIGH)
- DB persistence workflows (resume après crash boby)
- UI /workflows: créer (templates + custom), monitorer (live progress XState-like), history, replay
- AUTO-DISCOVERY OUTILS MANQUANTS (la demande spéciale Bibi):
  * Detect: IA tente d'invoquer tool inexistant → trigger discovery flow
  * Search: web search "MCP for X" + "MCP server X 2026" + "npm package X MCP"
  * Evaluate: lire README, GitHub stars (>50 favoris), last commit (<6 mois), license OSI-approved, security audit basique (pas de exec arbitraire)
  * Suggest: UI modal présente à Bibi {tool name, source URL, GitHub stars, license, coût estimé, niveau risque, capabilities}
  * Install: après OK Bibi, npm/pip install dans sandbox → smoke test → register dans gateway → soft restart
  * Audit: log dans memory + commit docs/integrations/AUTO_INSTALLED.md
  * Rollback: bouton "désinstaller" pour chaque auto-install (1-click)
  * Whitelist anti-malware: refuse install si nom proche d'un package legit (typosquatting check)
- Tag v0.89.0

═══════════════════════════════════════════════════
SOUS-PR-5 — AUTO-IMPROVE-V1 (v0.90.0) | session: claude-autoimprove
═══════════════════════════════════════════════════
- Branche: feat/pr-auto-improve-v1
- Basé SOTA 2026 vérifié: ICLR RSI Workshop 2026, NIST autonomous AI standards Feb 2026, GUARDRAILS.md protocol
- 7 GARDE-FOUS OBLIGATOIRES non-négociables:
  1. Holdout figé hash SHA256 vérifié à chaque eval, jamais touché par fine-tune
  2. 3 métriques simultanées tracking (task_success_rate ≥85%, unit_cost_per_task ≤$X, risk_score ≤Y)
     Si UNE régresse > 5% sur 7 jours → STOP auto-improve + alerte Telegram Bibi
  3. 4 niveaux autonomie (L0-L3, default L1, L3 jamais accordé)
     L0=observe / L1=propose Bibi click / L2=dispatch auto pas merge / L3=auto-merge INTERDIT
  4. GUARDRAILS.md persistant cross-context (docs/safety/GUARDRAILS.md), injecté priorité absolue dans system prompt
  5. Refinement-based PAS naive fine-tuning (cf arxiv 2405.16236, évite pièce PR-CLASS-0)
  6. OpenTelemetry observability sur tous les loops (Arthur 2026 pattern)
  7. Kill switch BOBY_AUTO_IMPROVE=0 dans .env
- 5 MODULES:
  * Self-eval nightly 02h00 UTC (Promptfoo holdout + HumanEval + MMLU-pro), log memory, alerte si régression
  * Self-prompt PR generator: lit CDC + memory + git log + open issues → propose briefs triés par valeur (cost/benefit), Bibi clique pour dispatch (jamais auto)
  * Self-bench continuous: Promptfoo intégré service, lancé sur chaque release tag, dashboard /bench
  * Self-fine-tune programmé mensuel: génère dataset filtré 3-juges (Claude Sonnet + DeepSeek + Gemini Flash), dispatch fine-tune RunPod, rapport pour validation Bibi AVANT merge
  * Self-monitor: uptime, cost daily, taux erreur, latence p95, alerte Telegram/email seuils dépassés, auto-restart boby si crash systemd détecté
- Cost cap auto: $5-15/jour total (avec alerting si dépassement)
- SANDBAGGING DETECTION (ICLR 2026 warning): rotation aléatoire des holdouts pour éviter que le modèle reconnaisse les test cases
- Tag v0.90.0

ORDRE DE DISPATCH
1. ATTENDRE v0.84 + v0.85 mergées (poll git tag /10min, max 8h wait)
2. SÉQUENTIEL avec dépendances:
   - PR-1 (gateway) seul d'abord
   - PR-2 (multimodal) + PR-3 (integrations) parallèle après PR-1
   - PR-4 (workflows) après PR-2+PR-3 (dépend du gateway + tools)
   - PR-5 (auto-improve) en dernier (dépend du reste pour self-prompt PR generator)
3. Chaque PR: décision rule strict + tag + merge main avant dispatch suivant
4. Master log mis à jour à chaque event

DECISION RULES MASTER
- Cost cap total OMEGA: $250 ($50/PR moyenne)
- Si une PR dépasse 8h sans progresser → alerte Bibi Telegram, freeze
- Garde-fous SAFETY: jamais modif src/server/safety/* (ASI01 v0.79.0 verrou absolu)
- .env jamais indexé en memory, jamais commit, jamais exposé via terminal
- Credentials encrypted AES-256-GCM minimum (Stripe MCP pattern)
- Audit log every tool invocation + every auto-install + every workflow execution
- Human confirmation OBLIGATOIRE pour: monetary actions, prod DB writes, ads spend, public publish, fine-tune merge
- Sandbagging check: rotation holdout aléatoire

GO en autonome après v0.84+v0.85 mergées.
