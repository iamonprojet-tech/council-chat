PR-TESTS-ORCHESTRATOR — Suite de tests pour src/server/orchestrator.ts
Branche: feat/pr-tests-orchestrator (from main)

PROBLÈME RÉSOLU
===============
Inventory PR-AUDIT-PRO Phase 0 a recensé :

- orchestrator.ts = **1008 LOC, 0 test dédié**
- C'est le CŒUR du council : streaming temps réel, cooldowns Tier 2,
  circuit breaker, memory V1+V2 injection, parsing workflow proposals,
  gestion erreurs CooldownError + safety + abort signal
- Toute régression dans ce fichier peut casser le council entier en
  silence (les tests workflow/gateway ne couvrent pas ce code path)
- Bibi découvre les régressions en live = exactement ce qu'on veut
  éliminer pour atteindre "pro"

Risque concret aujourd'hui : un refactor d'orchestrator.ts a 0% de
filet de sécurité. La dernière session a vu PR-V101.6 modifier ce
fichier sans test — ça a marché par chance, pas par garantie.

OBJECTIF
========
Couvrir orchestrator.ts avec une suite de tests :
- **Unit** : fonctions pures isolables (resolveParticipants, parsing
  proposals)
- **Integration** : runTurn() avec mock connector + mock DB
- **Edge cases** : cooldown, abort, safety reject, connector error,
  empty content, thinking tokens

Cible : ≥ 60% de couverture sur orchestrator.ts.

ARCHITECTURE
============

NOUVEAU : src/server/orchestrator.test.ts
-----------------------------------------
Suite unique avec sub-tests par scenario. Pattern node:test.

Mocks :
- MockConnector implements Connector : permet de contrôler stream chunks,
  thinking, cooldown, error
- Mock emit : capture les events émis pour assertions
- In-memory DB (via process.env.BOBY_DB_PATH = /tmp/orchestrator-test.sqlite)

Tests à écrire (~25-30 tests) :

A. resolveParticipants (fonction pure) — 5 tests
  - IDs valides → liste de connectors correspondants
  - ID inconnu → emit error event + filtré de la sortie
  - Liste vide → retourne []
  - Connector disabled → filtré ?
  - Connector en cooldown → filtré ou marqué ?

B. runTurn — direct mode — 8 tests
  - Happy path : 1 connector, content stream, message.done émis
  - Cooldown reçu via CooldownError → cooldown event émis + setCooldown
  - Connector error → message.done status=error
  - Empty content (connector renvoie "") → message.done status=done quand même
  - Abort signal triggered mid-stream → ne pousse pas le dernier chunk
  - Thinking tokens → message.thinking events émis
  - parseProposal=true + valid workflow proposal → updateMessage(meta) +
    workflow.proposed event
  - parseProposal=true + invalid proposal → log warning, message normal

C. runTurn — group/debate/discussion modes — 6 tests
  - 3 connectors group → 3 messages.created/done en parallèle
  - Debate avec shareThinking=true → thinking inclus dans le prompt suivant
  - Discussion 3 rounds → round.start events + round_id incrémenté
  - Boss mode avec judge → message judge final
  - Stop command mid-turn → discussion.stopped event

D. Safety integration — 3 tests
  - Prompt injection détecté → message bloqué, audit event
  - High-risk workflow proposal → exclude high-risk connectors (cf. PR79)
  - Safety hook throw → graceful degradation, message status=error

E. Memory V2 integration — 3 tests
  - Memory chunks récupérés → injectés dans system prompt
  - Memory désactivé (setting) → pas d'injection
  - Memory throw → message normal, warn loggé

F. Circuit breaker integration — 3 tests
  - Connector tombe N fois → ouvert circuit, skip connector pendant TTL
  - Circuit half-open après TTL → retry tentative
  - Circuit fermé après succès → reset count

G. Edge cases divers — 5 tests
  - conversationId invalide → 400 error event
  - participantIds vide → emit error "no participants"
  - mode invalide → emit error "unknown mode"
  - JSON.parse échoue sur SSE chunk → graceful, skip chunk
  - DB write fail (disk full simulé) → emit error, ne crash pas le serveur

UTILS PARTAGÉS (à factoriser pour DRY)
======================================

NOUVEAU : src/server/orchestrator_test_utils.ts (export-only)
- makeMockConnector(behavior) : factory MockConnector configurable
- captureEvents(): renvoie un emit + l'array events accumulés
- setupTestDb(): init DB SQLite temp + cleanup

INTÉGRATION CI
==============
- Suite ajoutée à scripts/test-all.mjs (SUITES array)
- Ajoutée au matrix CI (.github/workflows/ci.yml jobs.test.strategy.matrix.suite)
- npm script : "test:orchestrator": "node --test src/server/orchestrator.test.ts"

COUVERTURE MESURE
=================
Utiliser node:test --experimental-test-coverage (Node 22+) pour générer
un rapport. Cible CI : fail si coverage orchestrator.ts < 60%.

NON-OBJECTIFS
=============
- PAS de refacto orchestrator.ts (ce PR ajoute des tests, le splitting
  est un PR séparé PR-REFACTO-ORCHESTRATOR)
- PAS de remplacement du mock connector par un vrai test live (smoke
  test séparé existant npm run smoke)
- PAS de e2e UI ↔ orchestrator (out of scope, c'est un autre brief)

PHASES (estimation : 4-6h focus, peut s'étaler sur 2 sessions)
==============================================================
Phase 1 (1h)   : Setup mocks + utils (orchestrator_test_utils.ts)
Phase 2 (1h)   : Tests A + B (resolveParticipants + direct mode happy paths)
Phase 3 (1h)   : Tests C (group/debate/discussion)
Phase 4 (1h)   : Tests D + E (safety + memory)
Phase 5 (1h)   : Tests F + G (circuit breaker + edge cases)
Phase 6 (30min): Wiring CI + coverage gate + doc

PRÉREQUIS
=========
- Node 22+ (déjà en prod)
- npm run check 0 erreur (déjà)
- Comprendre le contrat actuel orchestrator.ts (lecture intégrale avant de
  mocker — sinon les mocks divergent de la réalité)

VALIDATION FINALE
=================
- npm run test:orchestrator → ≥ 25 tests, 100% pass
- Coverage orchestrator.ts ≥ 60% (mesure node --experimental-test-coverage)
- CI vert sur la nouvelle suite
- Smoke live (npm run smoke) toujours OK = pas de régression mocks vs réalité

POURQUOI EN P0/P1
=================
orchestrator.ts est touché à chaque session (4f2cc16 la dernière fois pour
v101.6, PR-MEM-V2 prochainement, PR-MONITORING-SENTRY aussi). Plus on
ajoute de fonctionnalités sans tests, plus le risque de régression
silencieuse augmente. Investir dans cette suite MAINTENANT économisera des
heures de debug live plus tard.
