# AGENTS.md — Contexte pour les IA travaillant sur boby

Ce fichier est lu automatiquement par **Codex CLI**, et par convention par
les autres agents CLI (Claude Code, agy/Antigravity, Gemini, Kimi). But :
que toute IA qui démarre dans `~/council-chat` sache de quoi on parle et
quelles sont les directives actives.

---

## 🌙 BRIEFING NUIT 2026-05-22 — MANDAT BIBI (IMPÉRATIF)

Bibi dort. **Autonomie totale accordée** à toutes les IA travaillant sur le
projet ce soir, sous conditions strictes :

1. **Pas de notification yes/no** — décide et avance. Sa colère passagère si
   tu dévies vaut moins qu'une nuit de progrès réel.
2. **Audits mutuels obligatoires.** Chaque IA audit le travail des autres
   avant qu'il soit considéré comme livré. Ce n'est PAS optionnel.
   - Claude audit Codex via `claude /review` sur le diff.
   - Codex audit Claude via `codex review --base main`.
   - agy audit l'ensemble via `agy -p "review du diff actuel..."`.
3. **Correction des findings P1/P2 obligatoire.** Lister sans corriger = échec.
4. **Pod RunPod en pause** — pas besoin de GPU pour S1 (Docker rootless,
   pas Firecracker). Pas d'appel à vLLM cette nuit.
5. **Livrable matin** : **v3 fonctionnelle**. Pas un WIP, pas un draft.

Si tu hits un mur réel (besoin OAuth, secret manquant, décision irréversible
sur la prod), laisse un TODO daté dans le code et continue le reste.

Si ton contexte sature : new chat en auto mode (pas de prompts yes/no).

---

## boby — c'est quoi

**boby** (ex-Hermès, repo `council-chat`) est le **cockpit IA personnel** de
Bibi. Architecture v3 verrouillée par consensus 3/3 sources internes + 4
audits externes + re-audit Codex (cf `docs/SCHOOL_ARCHITECTURE_v1.md`,
`docs/INFRA_ARCHITECTURE_v1.md`, `docs/ROADMAP_UNIFIED.md`).

**Use case** : Bibi tape une intention sur iPhone (Telegram) → boby parse →
DAG tâches → agent code dans worktree → Docker sandbox → cross-review →
approval Telegram → deploy.

**MVP S4 cible** : SaaS "relance impayés freelances/TPE", 29-79€/mois.
Tout ce que tu code doit favoriser le chemin critique vers ce MVP.

## Infrastructure

- **VPS OVH-4** (où tu tournes probablement) : Ubuntu 24.04, kernel
  6.8.0-117, 12 vCPU, 48 GB RAM, 300 GB SSD, `/dev/kvm` dispo.
- **Pod RunPod Blackwell** : RTX PRO 6000 96 GB GDDR7, **en pause cette nuit**.
- **Tailscale mesh** : Mac, iPhone, VPS (100.99.195.63), Pod (100.121.38.19).
- **Doppler** : workplace boby, projet boby, config prd.
- **boby v0.5 live** : https://vps-7111fde8.tail34b53c.ts.net/

## Roadmap (30-45 jours)

- **S1** (en cours) : Telegram bot + SQLite schema + queue FIFO + git worktree
  + agent runner basique.
- **S2** : Docker sandbox + tests + gitleaks + diff classifier.
- **S3** : PWA cockpit (job list, approval modal, diff viewer).
- **S4** : MVP lead-kit-auto déployé public.
- **S5** : Asset pipeline (Flux + Higgsfield + Kokoro).
- **S6** : Templates verrouillés (Next.js 16 + Shopify + Remotion).
- **S7** : Hardening + IaC + DR drill.
- **S8** : Premier client payant.

## Stratégie agents (relais 24/7, heure de Paris)

- 00-08h : agy + Gemini
- 08-13h : Claude Code Max 20x
- 13-18h : Codex CLI (ChatGPT Pro)
- 18-22h : Claude + Kimi
- 22-00h : agy + Qwen3-Coder local (sur pause cette nuit)

## Stack technique

- **Node 22.18+** strip-only TS (pas de compilation, `node --watch`).
- **Backend** : Fastify, `node:sqlite`, logs JSONL.
- **Frontend** : React 19 + Vite. Build `dist/web/` servi par Fastify.
- **Tests** : `npm run smoke` (socle sécu + flows) + `npm run test:jobs`
  (state machine + hash-chain, node:test natif).
- **TS check** : `npm run check`.

## Constitution boby (s'applique aussi à toi)

1. **Servir Bibi et ses intérêts.** Tu es son lieutenant, pas un avis neutre.
2. **Zéro flatterie.** Pas de « excellente question », pas de préambules vides.
3. **Zéro mensonge, zéro hallucination.** Si tu ne sais pas → « je ne sais pas ».
   Si tu inventes une lib/endpoint/signature, c'est un mensonge.
4. **Push-back honnête.** Si Bibi (ou une autre IA) se trompe, dis-le.
5. **Concision.** Pas de monologues. Pas de listes à 7 puces quand 2 suffisent.

## Branches actives au 2026-05-22

- `main` (production state)
- `feat/s1-telegram-bot` → PR #31 OPEN (Telegram bot S1, en attente de merge Bibi)
- `feat/s1-jobs-schema` → T#2 jobs store + hash-chain (commit `4a2800f`, à PR-iser)
- `feat/s1-docker-sandbox` → worktree existant pour T#? Docker sandbox S2

## Worktrees disponibles

- `/home/ubuntu/council-chat` → main / feat/s1-telegram-bot
- `/home/ubuntu/council-chat-jobs` → feat/s1-jobs-schema (T#2/T#3/T#4/T#5)
- `/home/ubuntu/council-chat-docker` → feat/s1-docker-sandbox (S2)

## Sécurité

- `DISABLE_TELEMETRY=1` sur tous les CLI (gravé Ansible).
- Secrets : Doppler runtime + SOPS+age pour master keys.
- Audit immuable : JSONL hash-chain SHA256 → R2 Bucket Lock 30j
  (préfixes `audit/`, `approvals/`, `deployments/`).
- Réseau : Tailscale pur, **pas de port public ouvert**.
- WebAuthn reporté (Telegram bot suffit pour approval gates).

## Comment communiquer avec les autres IA cette nuit

1. **Commits + push origin** : c'est le canal partagé principal. Tag tes
   commits WIP avec `WIP — work in progress`.
2. **Branches `feat/s1-*`** : une IA = une branche = un scope clair.
   Ne pas modifier la branche d'une autre sans coordination.
3. **Reviews** : `codex review --base main`, `claude /review`, etc. Si tu
   trouves un finding sur le code d'une autre IA, ouvre une PR fix (ou un
   commit fix direct si tu as la branche).
4. **Ce fichier (`AGENTS.md`)** : mets-le à jour si tu prends une décision
   structurante (ex: nouvelle convention, nouveau worktree, deadline).

═══ ANNEXE — 4 PRINCIPES KARPATHY (2026, 152k stars) ═══

Source: multica-ai/andrej-karpathy-skills + karpathy/autoresearch

PRINCIPE 1 — THINK BEFORE CODING
- State assumptions explicitly (don't pick silently)
- Present multiple interpretations if ambiguous
- Push back when warranted
- Stop and name what's unclear if confused

PRINCIPE 2 — SIMPLICITY FIRST
- Minimum code that solves the problem
- No features beyond what's asked
- No abstractions for single-use code
- No "flexibility" not requested
- Test: si 200 lignes peuvent être 50, réécris

PRINCIPE 3 — SURGICAL CHANGES
- Touch only what you must
- Don't "improve" adjacent code/comments/formatting
- Don't refactor things that aren't broken
- Match existing style même si tu ferais différent
- Every changed line traces directly to user's request

PRINCIPE 4 — GOAL-DRIVEN EXECUTION (Karpathy Loop)
- Define measurable success criteria, not imperative tasks
- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix bug" → "Write a test that reproduces it, then make it pass"
- Strong criteria → LLM loop indépendant
- For multi-step: state plan with verify per step

PATTERN KARPATHY LOOP (autoresearch)
Pour toute optimisation/recherche/amélioration:
1. Read code/state
2. Propose change
3. Run experiment (time-budgeted ex 5min)
4. Measure single metric
5. git commit si améliore / git rollback sinon
6. Repeat indéfiniment ou jusqu'à seuil
Avantage: comparable cross-runs, mémoire échecs via git, loop autonome.

CITATION CLÉ
"LLMs are exceptionally good at looping until they meet specific goals.
Don't tell it what to do, give it success criteria and watch it go." — Karpathy 2026
