# INVENTORY — Phase 0 audit pro boby

**Date** : 2026-05-27
**Branche** : feat/pr-v101-workflow-fixes @ 52cfda6
**Méthode** : 6 sous-agents Claude Explore en parallèle, scope = faits objectifs (LOC, tests, commits, deps, TODOs), zéro jugement.
**Durée Phase 0** : ~15min (réelle)
**Source** : sortie brute des sous-agents consolidée. Cellules `?` = info non récoltée à recouvrir Phase 1.

---

## Vue d'ensemble (résumé exécutif factuel)

| Métrique | Valeur |
|---|---|
| LOC backend (sans frontend ni extension) | ~33 000 |
| LOC frontend | 6 804 |
| LOC extension Chrome | 1 372 |
| **LOC total** | **~41 200** |
| Zones identifiées | 23 (16 backend + 1 frontend + 1 extension + 4 infra/devops + 1 safety) |
| Tests files total recensés | ~50 |
| Tests run pass | 42 workflows + 73 gateway + 31 connectors (1 fail pré-existant) + ~14 autres ≈ 160+ pass / 1 fail |
| TODO/FIXME total | ~4 (3 frontend + 1 gateway) |
| Commit le plus récent | 2026-05-27 (orchestrator, app.ts, frontend) |
| Commit le plus ancien | 2026-05-20 (eval) |
| Pipeline CI/CD | **Absent** (pas de .github/workflows/, pas de pre-commit hook) |
| Déploiement | systemd `boby.service` + Doppler (secrets), restart on-failure 5s |
| Reverse proxy | Cloudflare Tunnel (HTTP/2 → forçage SSE car WS bloqué) |
| Audit chain | 200+ `insertAuditEvent` dans src/server/ |
| Health endpoints | 5 (/health, /api/health, readiness, agents, connectors) |
| Monitoring externe | **Aucun** (Sentry/DataDog/Grafana absents) |
| Bundle frontend | 574 KB minified / 172 KB gzip (warning >500KB Vite) |
| Composants frontend > 500 LOC | 5 (BobyClaudeThemeV3Monolith 826, V2 754, ChatThread 612, ProjectWorkspace 545, WorkOrderPanel 525) |

---

## I. Backend core

### Zone : Backend API (Fastify)
- **Path** : src/server/app.ts (monolithique)
- **LOC** : 2 042
- **Fichiers** : 1 (toute la registration API + WS dans un seul fichier)
- **Endpoints** : 67 routes REST/WS exposées
- **Last commit** : 2026-05-27 (68fe622, Cache-Control no-store tarball)
- **Tests dédiés** : 0 (couvert indirectement via tests workflow/gateway)
- **Itérations PR-V mentionnées** : PR-V099, PR-V100, PR-V101
- **Deps** : @fastify/cookie, @fastify/static, @fastify/websocket, fastify
- **TODO/FIXME** : 0

### Zone : Database (SQLite via node:sqlite)
- **Path** : src/server/db.ts
- **LOC** : 2 501
- **Fichiers** : 1 (monolithique)
- **Exports** : 118 fonctions (CRUD + helpers + audit + migrations)
- **Last commit** : 2026-05-25 (5223e52)
- **Tests dédiés** : 0
- **Itérations PR-V** : PR-V099, PR-V100
- **Spécificités** : migrations douces (ALTER TABLE try/catch), audit_events triggers SQL, indices sur messages(conversation_id, created_at), pas de migration tool tiers (drizzle/prisma/etc.)
- **TODO/FIXME** : 0

### Zone : OAuth + sessions
- **Path** : src/server/oauth/
- **LOC** : 1 904 (8 fichiers, dont extension.ts gros morceau)
- **Last commit** : 2026-05-26 (281ee6a, PR-V101)
- **Tests** : 3 (.test.ts) — extension, providers, store
- **Tests run** : 73/73 pass (bundle gateway+oauth)
- **TODO/FIXME** : 0

### Zone : Orchestrator (logique council)
- **Path** : src/server/orchestrator.ts
- **LOC** : 1 008
- **Exports** : 3 (runTurn, resolveParticipants, +)
- **Last commit** : 2026-05-27 (4f2cc16, PR-V101.6 typed emit)
- **Tests dédiés** : 0
- **Deps internes** : db, logger, protocol, circuit_breaker, memory injectors, safety
- **TODO/FIXME** : 0
- **Notes** : streaming temps réel, cooldowns Tier 2, circuit breaker, memory V1+V2 injection, workflow proposal parsing

---

## II. Connectors / Adapters / Marketplace

### Zone : Connectors IA
- **Path** : src/server/connectors/
- **LOC** : 3 272 — **Fichiers** : 23
- **Items distincts** : 14 (Claude, Codex, Gemini, Kimi, DeepSeek, Grok, Mistral, Qwen, Llama, GLM, OpenRouter base, Ollama, Perplexity, Boby-local)
- **Tests** : 3/14 ont un .test.ts (perf_mode + 2 autres). **31/32 pass** (1 fail = `perf_mode SOTA mai 2026 keys`, pré-existant)
- **Last commit** : 2026-05-26
- **TODO/FIXME** : 0
- **Marqueurs WIP** : 0

### Zone : Marketplace
- **Path** : src/server/connectors_marketplace/ (707 LOC) + src/server/mcp/marketplace/ (596 LOC) = 1 303
- **Fichiers** : 5
- **Items catalogue** : 40 entrées définies
- **`coming_soon: true`** : 7/40 (17,5 %)
- **Tests dédiés** : 0
- **Last commit** : 2026-05-26
- **TODO/FIXME** : 0
- **Notes** : 2 marketplaces côte à côte (legacy connectors + nouveau MCP), à clarifier en Phase 1

### Zone : MCP Adapters
- **Path** : src/server/mcp/gateway/adapters/
- **LOC** : 4 274 — **Fichiers** : 22
- **Items distincts** : 14 (boby_local, browser_agent, browser_extension, composio_github, e2b_sandbox, filesystem, gh_local, git_local, higgsfield, npm_local, perplexity, playwright, tavily, dev_tools_registry)
- **Tests** : 9/14 ont .test.ts (couverture 64%). Adapters sans test : boby_local, browser_extension, perplexity, playwright, tavily
- **Last commit** : 2026-05-26
- **TODO/FIXME** : 0

---

## III. Workflows / MCP Gateway / Safety

### Zone : Workflows
- **Path** : src/server/workflows/
- **LOC** : 3 136 — **Fichiers** : 14
- **Tests** : 4 .test.ts — **42/42 pass**
- **Last commit** : 2026-05-26
- **TODO/FIXME** : 0
- **Cross-audit refs** : 4 mentions (Codex/Gemini/Kimi)
- **Modules** : executor, checkpoints, store, from_chat, routes, proposal, discovery, audit_log, planner
- **Workflow states** : 6 (pending_approval, planned, running, done, failed, pending)

### Zone : MCP Gateway (hors adapters/)
- **Path** : src/server/mcp/gateway/
- **LOC** : 4 059 — **Fichiers** : 24
- **Tests** : 9 .test.ts — **73/73 pass**
- **Last commit** : 2026-05-26
- **TODO/FIXME** : **1** (le seul du backend recensé)
- **Cross-audit refs** : 0
- **Transports supportés** : stdio (gated), HTTP, SSE planifié
- **Modules** : gateway, routes, routes_v2, install, discovery, audit, safety, policy, human_confirm, credentials, bootstrap, state, types, tools_registry, adapter_registry

### Zone : Safety (ASI01 — verrou CLAUDE.md, lecture interdite)
- **Path** : src/server/safety/
- **LOC** : 1 029 — **Fichiers** : 8
- **Tests** : 2 .test.ts identifiés (auth_guards, auth_inject) — non lancés ici
- **Last commit** : 2026-05-25
- **Modules externes recensés** : asi01_detector, auth_guards, auth_inject, chat_audit, message_validation, prompt_injection + asi01_patterns.json (11.9 KB)
- **Cross-audit refs** : 0
- **Note** : non auditable par Claude per CLAUDE.md règle #4

---

## IV. Zones backend secondaires

| Zone | Path | LOC | Files | Tests | Last commit | Endpoints/jobs | Itér. PR-V |
|---|---|---|---|---|---|---|---|
| Memory V2 | src/server/memory_v2/ | 1 505 | 7 | 1 (non run) | 2026-05-24 | 0 | 0 |
| Eval | src/server/eval/ | 479 | 4 | **0** | 2026-05-20 | 0 CLI | 0 |
| Telegram bridge | src/server/telegram/ + jobs/ | 3 050 | 17 | 2 | 2026-05-22 | 2 jobs + poller | 0 |
| Classroom | src/server/classroom/ | 919 | 4 | 1 | 2026-05-24 | 0 | 0 |
| Autonomy daemon | src/server/autonomy/ | 448 | 7 | 1 | 2026-05-25 | 2 REST | 0 (PR-ROCKET) |
| Projects lifecycle | src/server/projects/ | 4 005 | 20 | **10** | 2026-05-25 | 5 REST | 0 (PR-B) |

Total : 10 406 LOC / 59 fichiers / 15 tests / 9 endpoints+jobs

**Faits notables :**
- **Eval harness** : 0 test, plus ancien commit (1 semaine), 0 endpoint = composant probablement dormant
- **Projects lifecycle** : suite de tests la plus complète du backend (10 fichiers)
- **Memory V2** : fraîchement intégré (1 test pas lancé routinièrement)
- **Autonomy daemon** : opt-in par défaut (setting `autonomy.daemon.enabled=false`)

---

## V. Frontend React

### Structure
- **LOC** : 6 804 (54 fichiers : 43 .tsx + 11 .ts)
- **Components** : 39 dans src/web/components/
- **Pages** : 1 (Memory.tsx)
- **Stores** : 1 Zustand (uiStore.ts, 132 LOC)
- **Hooks custom** : 1 fichier (useThrottledValue.ts)
- **Router** : aucun (pas react-router) — nav via NavId enum + state local
- **Tests** : **1 seul** (web/lib/consensus.test.ts) — pas d'infra test composants

### Composants > 500 LOC (signal complexité)
1. BobyClaudeThemeV3Monolith.tsx — 826
2. BobyClaudeThemeV2.tsx — 754 (legacy)
3. ChatThread.tsx — 612
4. ProjectWorkspace.tsx — 545
5. WorkOrderPanel.tsx — 525

Soit 3 262 LOC concentrées dans 5 fichiers (47 % du total frontend).

### Bundle
- Initial : 574 KB minified / 172 KB gzip
- TerminalPanel : 340 KB minified / 87 KB gzip
- 39 chunks générés
- Warning Vite : > 500 KB

### Lazy-load actif
SettingsPanel, ClassroomPanel, TerminalPanel, MemoryPage, ProjectDashboard, ConnectorsMarketplace, ConnectorsAdmin, BobyClaudeThemeV3Monolith → React.lazy()

Eager : ChatThread, Composer, Topbar, NavDock (entry bundle)

### TODO/FIXME (3)
- BobyClaudeThemeV2.tsx : "refacto par section"
- ConversationsList.tsx : "wiring runtime ultérieur" (mockées)
- WorkOrderPanel.tsx : "implémenter la logique spécifique"

### Last commit src/web/
2026-05-27 (51ff53c, PR-V101.7)

---

## VI. Extension Chrome boby-bridge

- **Manifest** : MV3 v0.1.7
- **LOC total JS** : 1 372 (background 720, offscreen-sse-worker 234, sidepanel 192, offscreen 120, content 106)
- **Permissions** : 9 (activeTab, tabs, scripting, storage, sidePanel, offscreen, identity, alarms, notifications)
- **Features MV3** : sidePanel ✓, offscreen ✓, alarms ✓
- **Tests** : **0**
- **Build/bundler** : aucun (plain .js servis tels quels, tarball via `tar czf`)
- **CSP** : restrictive (origin myboby.org seulement)
- **Last commit** : 2026-05-27 (90b6bc4)
- **Notes** : SSE via offscreen document (workaround MV3 SW sleep) + Cloudflare HTTP/2 (pas de WS)

---

## VII. Infra / DevOps / Observabilité

### CI/CD
- `.github/workflows/` : **absent**
- `.git/hooks/` : **vide**
- Pre-commit hooks : **non configurés**
- Scripts npm : 14 (dev, dev:server, dev:web, start, build, check, smoke, smoke:telegram, eval, test:jobs, test:web, test:workflows, test:gateway, test:connectors, test:all)

### Déploiement
- **systemd** : `boby.service` (loaded, **mais inactive** depuis 2026-05-25 — process actuel hors systemd)
- **ExecStart** prévu : `/usr/bin/doppler run -- /usr/bin/npm start`
- **Restart policy** : on-failure + 5s delay (quand systemd actif)
- **Process actuel en prod** : PID 2801660 `node src/server/index.ts`, **lancé manuellement nohup** (PPID=1, hors systemd)
- **Watch/hot-reload prod** : non (--watch en dev uniquement)
- **Docker** : rootless activé via service env (`DOCKER_HOST=/run/user/1000/docker.sock`)
- **Reverse proxy** : Cloudflare Tunnel (HTTPS public)

### Monitoring / observabilité
- **Audit events** : 200+ `insertAuditEvent` dans src/server/
- **Logger** : Pino (JSON structuré, pas de console.log brut)
- **Health endpoints** : 5 (/health, /api/health, /api/health/readiness, /api/health/agents, /api/health/connectors)
- **Circuit breaker** : présent (health/circuit_breaker.ts pour connectors)
- **Health monitor actif** : `startHealthMonitor()` en index.ts + repair module
- **Sentry/DataDog/Prometheus/Grafana** : **aucune intégration runtime active**
- **Sentry** mentionné dans redact.ts + snapshot marketplace MCP, pas wiré

---

## VIII. Anomalies / questions ouvertes détectées Phase 0

À résoudre en Phase 1 (verdict) :

1. **systemd boby.service inactive depuis 2 jours** alors qu'il est censé être le mode de prod → le process actuel est manuel (PPID=1). Risque : si crash, pas de restart auto.
2. **Eval harness** : 0 test, dernier commit 7j → mort-vivant ?
3. **2 marketplaces parallèles** (connectors_marketplace + mcp/marketplace) → confusion ?
4. **BobyClaudeThemeV2.tsx 754 LOC** marqué "legacy" → à supprimer ?
5. **ConversationsList.tsx mocké runtime** (TODO wiring) → impact UX ?
6. **WorkOrderPanel.tsx TODO logique spécifique** → 525 LOC partiellement vide ?
7. **5/14 MCP adapters sans test** (boby_local, browser_extension, perplexity, playwright, tavily) → couverture trouée
8. **11/14 connectors IA sans test** dédié → comportement vérifié seulement live
9. **Bundle frontend 574 KB > seuil Vite** → split à pousser
10. **Pas de CI/CD** → chaque release manuelle, risque humain élevé
11. **Pas de monitoring externe (Sentry/etc.)** → on découvre les bugs via Bibi qui teste
12. **Composio adapter générique manquant** (mentionné session 27-mai) → 1 adapter custom par outil = pas scalable
13. **14 cartes api_key marketplace sans adapter** (CDC) → faux positifs UI
14. **7 cartes mcp_url jamais testées live** (CDC) → unknown unknowns

---

## IX. Métriques cross-zone

### Densité tests / LOC
| Zone | LOC | Tests files | Ratio (LOC/test) |
|---|---:|---:|---:|
| Workflows | 3 136 | 4 | 784 |
| MCP Gateway | 4 059 | 9 | 451 |
| MCP Adapters | 4 274 | 9 | 475 |
| Projects lifecycle | 4 005 | 10 | 400 |
| OAuth | 1 904 | 3 | 635 |
| Connectors IA | 3 272 | 3 | 1 091 |
| Backend API (app.ts) | 2 042 | 0 | ∞ |
| Database (db.ts) | 2 501 | 0 | ∞ |
| Orchestrator | 1 008 | 0 | ∞ |
| Marketplace | 1 303 | 0 | ∞ |
| Memory V2 | 1 505 | 1 | 1 505 |
| Eval | 479 | 0 | ∞ |
| Telegram | 3 050 | 2 | 1 525 |
| Classroom | 919 | 1 | 919 |
| Autonomy | 448 | 1 | 448 |
| Frontend | 6 804 | 1 | 6 804 |
| Extension | 1 372 | 0 | ∞ |

**Lecture rapide** : zones SANS test = app.ts, db.ts, orchestrator, marketplace, eval, extension. Zones bien couvertes = autonomy, projects, gateway, workflows, adapters.

### Fraîcheur commits
| Période | Zones touchées |
|---|---|
| Aujourd'hui (27-mai) | Backend API, Orchestrator, Frontend, Extension, app.ts |
| Hier (26-mai) | Connectors, Marketplace, Adapters, Workflows, MCP Gateway, OAuth |
| 25-mai | Database, Safety, Autonomy, Projects, Frontend |
| 24-mai | Memory V2, Classroom |
| 22-mai | Telegram |
| 20-mai | Eval (le plus ancien) |

---

## X. Prochaines étapes (Phase 1)

Cette inventaire = données brutes. Pour Phase 1 (verdict 🟢/🟡/🔴) on a besoin de :

1. Lecture intégrale ou partielle des modules zone par zone (en session avec Bibi)
2. Résolution des 14 anomalies / questions ouvertes ci-dessus
3. Pondération par criticité produit (qu'est-ce qui bloque les use cases de Bibi)
4. Cross-check via `/code-review ultra` lancé par Bibi (multi-IA externe)

Estimation Phase 1 : 1-2h focus avec Bibi.
