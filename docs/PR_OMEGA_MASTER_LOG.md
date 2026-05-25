# PR-OMEGA v2 — MASTER LOG

Source: brief Bibi 2026-05-24 (master orchestrator: Claude Opus 4.7 1M, session claude-uxv2).
Branche maître prévue: `feat/pr-omega-master` (depuis main @ v0.85.0 quand mergée).

## ÉTAT INITIAL (T0 = 2026-05-24)

- main @ **v0.83.0** (PR-UX-V2 cockpit boby v2, commit f15c651)
- v0.84.0 PR-WIRE-5IA : **non démarré** (aucune branche, aucun tag, aucun remote)
- v0.85.0 PR-MEM-V2  : **non démarré** (aucune branche, aucun tag, aucun remote)
- Session orchestrateur : `claude-uxv2` (Claude Opus 4.7 1M)
- Sessions tmux actives : antigravity-council, boby, claude (×3), claude-asi01, claude-integration, claude-master, claude-uxv2, codex-class0
- Cost cap total OMEGA : **$250** (≈$50/PR)
- Wait timeout : 8h (poll tag /10min)

## DÉCISIONS LOAD-BEARING (résumé brief)

| ID | Décision | Mode | Garde-fous |
|---|---|---|---|
| PR-MEM-V2 (rev) | Hindsight vs custom FTS5+vec — si Hindsight gagne (probable) → MCP intégration | conditionnel | CDC injecté priorité absolue |
| PR-1 GATEWAY v0.86 | MCP Gateway central (ContextForge pattern ou custom) + AES-256-GCM creds + OAuth 2.1 | seul d'abord | identity/policy-scoped discovery |
| PR-2 MULTIMODAL v0.87 | Veo 3.1 / Runway G4.5 / Kling 3 / Seedance 2 / Wan 2.6 / Flux 2 / Imagen 4 — via Fal.ai primary | parallèle avec PR-3 | NE PAS inclure Sora 2/2.5 (discontinué) |
| PR-3 INTEGRATIONS v0.88 | MCPs officiels (Shopify×4, Stripe, PayPal, Slack, Telegram, Gmail, Supabase, AWS, Notion, Linear...) + custom FR (Pennylane/Indy/SP-API) | parallèle avec PR-2 | OAuth UI + AES-256-GCM + rate limiting |
| PR-4 WORKFLOWS v0.89 | Claude Agent SDK (recommandé) ou LangGraph + planner Opus 4.7 + human-in-the-loop + **auto-discovery outils** | après PR-2+PR-3 | typosquatting check, rollback 1-click |
| PR-5 AUTO-IMPROVE v0.90 | 5 modules (self-eval/self-prompt/self-bench/self-fine-tune/self-monitor) | en dernier | 7 garde-fous + L3 INTERDIT + kill switch + sandbagging detection |

## ORDRE DE DISPATCH

1. **WAIT** v0.84 + v0.85 mergées (poll /10min, max 8h)
2. PR-1 seul (gateway = dépendance des autres)
3. PR-2 ∥ PR-3 après PR-1
4. PR-4 après PR-2+PR-3
5. PR-5 en dernier

## DECISION RULES (verrous absolus, non négociables)

- Garde-fous safety : jamais modif `src/server/safety/*` (ASI01 v0.79.0 verrou absolu)
- `.env` jamais indexé en memory, jamais commit, jamais exposé via terminal
- Credentials encrypted AES-256-GCM minimum (Stripe MCP pattern)
- Audit log every tool invocation + every auto-install + every workflow execution
- Human confirmation OBLIGATOIRE pour : monetary actions, prod DB writes, ads spend, public publish, fine-tune merge
- Sandbagging check : rotation holdout aléatoire
- Si une PR dépasse 8h sans progresser → alerte Telegram Bibi, freeze

## WEB SEARCH OBLIGATOIRE PAR PHASE

À chaque PR : web search "[techno] May 2026" pour valider versions actuelles.

## SUIVI

| Phase | Statut | Tag | Commit | Cost | Notes |
|---|---|---|---|---|---|
| WAIT v0.84/v0.85 | en attente | — | — | $0 | branches inexistantes au T0 |
| PR-MEM-V2 (rev) | non démarré | v0.85.0 | — | — | décision Hindsight conditionnelle |
| PR-1 GATEWAY | non démarré | v0.86.0 | — | — | session `claude-gateway` |
| PR-2 MULTIMODAL | non démarré | v0.87.0 | — | — | session `claude-multimodal` |
| PR-3 INTEGRATIONS | non démarré | v0.88.0 | — | — | session `claude-integrations` |
| PR-4 WORKFLOWS | non démarré | v0.89.0 | — | — | session `claude-workflows` |
| PR-5 AUTO-IMPROVE | non démarré | v0.90.0 | — | — | session `claude-autoimprove` |

## JOURNAL

### T0 — 2026-05-24 (création master log)
- Brief reçu et figé ici.
- Vérif état : v0.83 sur main, v0.84/v0.85 absents (local + remote + tags).
- 2 points bloquants soulevés à Bibi avant lancement du loop polling :
  1. Qui dispatche PR-WIRE-5IA + PR-MEM-V2 (autre agent / moi / personne) ?
  2. Master orchestrator = je lance Claude Code dans les sessions tmux nommées avec mini-briefs, ou je code séquentiellement seul ?
