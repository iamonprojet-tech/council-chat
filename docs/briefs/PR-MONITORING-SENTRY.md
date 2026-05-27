PR-MONITORING-SENTRY — Observabilité externe (Sentry) pour boby prod
Branche: feat/pr-monitoring-sentry (from main)

PROBLÈME RÉSOLU
===============
Inventory PR-AUDIT-PRO Phase 0 a recensé : **aucune intégration de
monitoring externe active** (Sentry/DataDog/Grafana absents). Les bugs
sont découverts uniquement quand Bibi teste live et signale. Pour un
produit qui veut être "pro", c'est intenable :

- Pas de notification quand le serveur crash ou throw silencieusement
- Pas de visibilité sur les rates d'erreur connecteur par connecteur
- Pas de tracing des slow queries / endpoints lents
- Pas d'aggregation des erreurs frontend (uncaught exceptions, fetch fails)
- Audit chain interne (200+ insertAuditEvent) reste read-only sans alerting

OBJECTIF
========
Intégrer Sentry (le plus simple, free tier généreux 5K events/mois)
pour :
1. Backend : capture des throw / unhandled rejection / express errors
2. Frontend : capture des React errors + uncaught exceptions navigateur
3. Performance : tracing des endpoints lents (>1s)
4. Tags par release (link avec git SHA / version manifest extension)
5. Alerting basique : ping Telegram si > 10 errors/heure

ARCHITECTURE
============

Backend (Fastify) :
-------------------
NOUVEAU : src/server/monitoring/sentry.ts
  - initSentry({ dsn, env, release }) au boot de index.ts
  - Fastify plugin officiel @sentry/node for transactions automatiques
  - beforeSend : scrub des secrets (réutilise src/server/jobs/safe-env.ts
    logic + redact.ts)
  - Tag user_id, conversation_id sur chaque event quand dispo

MODIFIÉ : src/server/index.ts
  - initSentry() en premier (avant Fastify start)
  - process.on('uncaughtException') + 'unhandledRejection' → captureException

MODIFIÉ : src/server/orchestrator.ts
  - try/catch top-level avec captureException + tag connector_id
  - Sentry.startTransaction sur runTurn pour mesurer la latence council

MODIFIÉ : src/server/mcp/gateway/audit.ts
  - mcp.tool.call.error → push aussi vers Sentry avec breadcrumb
    (déjà loggé en DB, double layer pour query-ability)

Frontend (React) :
------------------
NOUVEAU : src/web/lib/sentry.ts
  - initSentry({ dsn: import.meta.env.VITE_SENTRY_DSN }) dans main.tsx
  - Sentry.ErrorBoundary wrapper autour de <App />
  - Capture des fetch failures (intercepter dans api.ts)
  - Tag userAgent, connection type

NOUVEAU : src/web/components/ErrorFallback.tsx
  - UI propre quand l'ErrorBoundary catch (au lieu d'écran blanc)
  - Bouton "Recharger" + "Copier les détails" (event ID Sentry)

Configuration :
--------------
.env (template à mettre à jour, JAMAIS commit la vraie clé) :
  SENTRY_DSN_BACKEND=https://...@sentry.io/...
  VITE_SENTRY_DSN=https://...@sentry.io/...
  SENTRY_ENVIRONMENT=production
  SENTRY_RELEASE=v0.101.X (auto-injecté depuis git describe)

Doppler integration (boby.service utilise déjà doppler run) : add les
DSN dans Doppler vault, plus rien à toucher en prod.

Alerting Sentry → Telegram :
---------------------------
- Sentry rule : "More than 10 events in 1 hour" → webhook
- Boby endpoint POST /api/internal/sentry-webhook :
  - Vérifie signature Sentry HMAC
  - Forward vers Telegram via notify.sendCritical()

TESTS
=====
- sentry.test.ts : mock @sentry/node, vérifie que captureException est
  appelé sur les erreurs du orchestrator
- frontend : ErrorBoundary test rendu (jsdom) avec un composant qui throw
- Smoke live test : npm run smoke:sentry envoie un test event, vérifie
  qu'il apparaît dans le dashboard

NON-OBJECTIFS
=============
- PAS de remplacement de l'audit chain interne (les 200+ insertAuditEvent
  restent, Sentry les complète pour query-ability et alerting)
- PAS de session replay (gros impact perf + privacy, à voir plus tard)
- PAS de profiling continu (overhead non-justifié pour boby solo)

PHASES (estimation : 4-6h focus)
=================================
Phase 1 (1h)   : Compte Sentry Bibi + project boby créé + DSN obtenus
                 (à faire par Bibi, j'attends)
Phase 2 (1h)   : Backend init + Fastify integration + tests
Phase 3 (1h)   : Frontend init + ErrorBoundary + tests
Phase 4 (1h)   : Scrub secrets pipeline + breadcrumb audit
Phase 5 (1h)   : Webhook Sentry → Telegram + smoke test live
Phase 6 (30min): Doc déploiement (ajout DSN dans Doppler vault)

PRÉREQUIS
=========
- Compte Sentry (free tier 5K events/mois)
- 2 DSN distincts (backend + frontend) pour pouvoir router les alertes
- Doppler vault Bibi accessible pour add les secrets

ROI
===
Avant : bug découvert quand Bibi teste live (parfois plusieurs jours après)
Après : notification < 1 min après le crash, stack trace + breadcrumbs +
         user concerné. Temps moyen découverte → fix divisé par 10.

ALTERNATIVES ÉCARTÉES
=====================
- DataDog : trop cher pour solo (~$100/mois min), overkill métriques
- Self-hosted Glitchtip : maintenance supplémentaire, on veut justement
  EXTERNALISER l'observabilité
- Pino logs vers Loki + Grafana : plus de setup, pas d'alerting natif
- Logflare : moins mature, écosystème Sentry plus large
