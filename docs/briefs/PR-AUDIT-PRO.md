PR-AUDIT-PRO — Audit complet boby + roadmap stabilisation pro
Branche: feat/pr-audit-pro (from main @ v0.101.7)

OBJECTIF
========
Décider, zone par zone, ce qui est PRO vs BRICOLAGE vs DETTE_BLOQUANTE
dans boby. Sortir une roadmap de stabilisation priorisée P0→P3 que
Bibi peut exécuter (ou faire exécuter) sans re-débattre les choix.

PAS un audit security (déjà fait par ASI01 + GUARDRAILS).
PAS un refactor immédiat. C'est de la décision, pas du code.

DÉCLENCHEUR
===========
Bibi 27-mai-2026 : "boby c'est du bricolage j'ai l'impression, je veux
un truc pro. Demande aux autres IA et toi-même d'éplucher au peigne
fin tous boby et voir ce qui fonctionne ou pas ce qu'il faut bétonner
ou changer."

MÉTHODE (top-down 4 phases)
===========================

PHASE 0 — Inventaire objectif (Claude solo, ~30-45min, pré-session)
  Données factuelles par zone, zéro opinion :
    - Lignes de code (cloc)
    - Nombre de fichiers
    - Date dernier commit (git log)
    - Tests existants + pass rate
    - Bundle size impact (frontend)
    - Endpoints exposés (count + verb)
    - Dépendances tierces (npm + leur âge/maintenance)
  Output : docs/audit/INVENTORY.md (tableau structuré)

PHASE 1 — Verdict shallow par zone (Claude + Bibi en review temps réel)
  Pour chaque zone de l'inventaire :
    - Statut : 🟢 PRO / 🟡 OK_MAIS_DETTE / 🔴 BRICOLAGE_BLOQUANT
    - Raison (1-2 phrases)
    - Reco : BÉTONNER / REFACTOR / JETER / LAISSER_TEL_QUEL
    - Effort : XS (<2h) / S (½-1j) / M (2-3j) / L (>1 semaine)
  Output : docs/audit/VERDICT.md
  Durée : 1-2h en session avec Bibi.

PHASE 2 — Multi-IA cross-check (parallèle Phase 1)
  Bibi lance pendant Phase 1 :
    - /code-review ultra sur la branche en cours (multi-agent cloud)
    - Optionnel : codex-cli + gemini-cli sur des chunks ciblés
  Findings consolidés avec ceux de Phase 1 → flag les divergences,
  les vrais bloquants ressortent en double.
  Output : docs/audit/CROSS_CHECK.md

PHASE 3 — Deep-dive zones rouges (Claude + Bibi)
  Pour CHAQUE zone 🔴 BRICOLAGE_BLOQUANT, audit profond :
    - Lecture intégrale du code
    - Identification des causes racines (pas symptômes)
    - Reco architecturale précise (pas vague "refactor")
    - Brief PR dédié drafté pour exécution future
  Output : docs/audit/DEEP_<zone>.md + docs/briefs/PR-<zone>-FIX.md

PHASE 4 — Roadmap consolidée
  Synthèse exécutable :
    - Top 10 actions par priorité (P0 bloquant, P1 important, P2 utile, P3 nice)
    - Effort estimé total par priorité
    - Dépendances entre actions
    - Premier sprint suggéré (2 semaines, P0+P1)
  Output : docs/audit/ROADMAP_PRO.md
  Décision Bibi : valide / amende / re-prio.

ZONES À AUDITER (liste exhaustive, ~20)
=======================================
Backend
  1. Backend API (Fastify, src/server/app.ts, ~2000+ lignes)
  2. Database layer (src/server/db.ts, migrations, schema)
  3. Auth / sessions / OAuth (src/server/oauth/, sessions)
  4. Council orchestrator (src/server/orchestrator.ts)
  5. Connectors (src/server/connectors/, ~11 IAs)
  6. Workflows (src/server/workflows/, executor, checkpoints, store)
  7. MCP Gateway (src/server/mcp/gateway/)
  8. MCP Adapters (src/server/mcp/gateway/adapters/, ~10 adapters)
  9. Marketplace (src/server/connectors_marketplace/ + src/server/mcp/marketplace/)
  10. Safety (src/server/safety/, ASI01 — NE PAS TOUCHER selon CLAUDE.md)
  11. Memory V2 (src/server/memory_v2/)
  12. Eval harness (src/server/eval/)
  13. Telegram bridge (src/server/telegram/, src/server/jobs/telegram*)
  14. Classroom (src/server/classroom/, Docker sandbox)
  15. Autonomy daemon (src/server/autonomy/)
  16. Projects lifecycle (src/server/projects/)

Frontend
  17. Frontend React (src/web/, composants + stores + routes)
  18. Bundle splitting / perf (bundle 574KB > 500KB warning)

Extension Chrome
  19. Extension boby-bridge (extension/boby-bridge/, MV3, side panel, OAuth)

Infra
  20. Déploiement (manuel actuellement : node + nohup, restart à la main)
  21. CI/CD (inexistant — pas de pre-commit hooks, pas de pipeline)
  22. Monitoring / observabilité (logs JSON locaux, pas de dashboard)
  23. Backup / DR (data/council.sqlite, .env — stratégie ?)

CRITÈRES D'ÉVALUATION (appliqués par zone)
==========================================
  - Code quality : types stricts, tests > 60%, faible couplage
  - Architecture : séparation concerns, scalabilité raisonnable
  - Tests : unit + integration, scenarios edge cases
  - Reliability : error handling, retries, graceful degradation
  - Observability : logs structurés, audit chain, métriques
  - Documentation : code self-documented, briefs à jour
  - UX (si applicable) : onboarding clair, erreurs actionnables
  - Sécurité (audit existant, juste valider) : ASI01, secrets, validation input

LIVRABLES FINAUX
================
  docs/audit/
    INVENTORY.md           (Phase 0)
    VERDICT.md             (Phase 1)
    CROSS_CHECK.md         (Phase 2)
    DEEP_<zone>.md × N     (Phase 3, une par zone rouge)
    ROADMAP_PRO.md         (Phase 4)
  docs/briefs/
    PR-<zone>-FIX.md × N   (1 brief par zone à bétonner, prêt à exécuter)

NON-OBJECTIFS (explicites pour éviter scope creep)
==================================================
  - PAS de refactor pendant l'audit lui-même
  - PAS de nouvelles features
  - PAS de réécriture from scratch (sauf si vraiment seul moyen)
  - PAS de jugement sur les décisions passées de Bibi (audit du code, pas du process)
  - PAS de touch à src/server/safety/* (verrou ASI01)
  - PAS d'audit security profond (déjà couvert)

EFFORT TOTAL ESTIMÉ
===================
  Phase 0 : 30-45min (solo Claude, en background possible)
  Phase 1 : 1-2h    (session avec Bibi)
  Phase 2 : 1-2h    (parallèle, ultrareview tournant)
  Phase 3 : 2-4h    (dépend du nombre de zones rouges, estimation 3-5)
  Phase 4 : 1h      (consolidation finale)
  TOTAL   : 5-10h sur 1-2 sessions focused

EXÉCUTION POST-AUDIT
====================
Le résultat sera une roadmap exécutable. Chaque P0/P1 aura :
  - Son brief PR dédié dans docs/briefs/
  - Son estimation effort
  - Ses dépendances
Bibi décide l'ordre et le rythme d'exécution. L'audit ne fait pas
le travail — il dit où le travail doit aller.
