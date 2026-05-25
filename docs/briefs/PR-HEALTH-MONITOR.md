PR-HEALTH-MONITOR — Détection auto-déconnexion IA + auto-repair (v0.89.3)

CONTEXTE
- Incident 25 mai: Tailscale crash pod RunPod, boby-local mute 9h sans détection
- INFRA EXISTANTE (vérifié dans audit):
  * c.healthCheck() méthode déjà sur chaque connector
  * /api/health/readiness + /api/health/agents endpoints
  * Killswitch + cooldown déjà en place
- DONC: scope = juste ajouter polling périodique + persistance + 2 repair stratégies + alerts
- Branche: feat/pr-health-monitor (from main @ v0.89.2 post-cleanup)

ARCHITECTURE MINIMALE (pas overengineered)

src/server/health/monitor.ts (~150 lignes)
- HealthMonitor class avec setInterval (60s default, configurable env HEALTH_CHECK_INTERVAL)
- Pour chaque connector enabled: appel c.healthCheck() existant
- Stocke dans table connector_health_log (création via migration db.ts)
- Tracking: status transitions (ok→degraded→down et inverse)
- Si status DOWN > 2 cycles consécutifs (2 min) → trigger repair
- Si DOWN > 5 cycles (5 min) → Telegram alert

src/server/health/repair.ts (~100 lignes)
Stratégies actuelles MVP (les autres viendront en v2):

A. boby-local DOWN (healthCheck timeout ou connection refused)
   → exec: sudo systemctl restart boby-vllm-tunnel
   (nécessite sudoers entry pour user ubuntu: voir sudoers.d/boby)
   → wait 15s, re-test, success ou alert
   
B. CLI process mort (claude-cli, codex-cli, gemini-cli, kimi-cli)
   → respawn via process.ts existant
   → vérif via test prompt simple

Pour API connectors (Claude, OpenRouter): pas de repair auto.
Le retry exp backoff existe déjà via PR-PERFORMANCE-MODE.
Si DOWN persistant > 5 min → Telegram alert uniquement.

src/server/health/schema.ts (migration SQLite)
- Table connector_health_log: id, connector_id, checked_at, status, latency_ms, error
- Index: connector_id + checked_at (queries dashboard rapides)
- Retention: 7 jours (cron daily cleanup)

src/server/health/routes.ts
- GET /api/health/connectors → état actuel des 11 IAs (cache 30s)
- GET /api/health/history?connector=X&hours=24 → historique
- POST /api/health/repair/:connectorId → force repair manuel

src/server/health/alerts.ts
- Telegram alert via bot existant (telegram/client.ts déjà connecté)
- Rate limit: max 1 alert / connector / 30 min
- Message: "🔴 Connector X down depuis Y minutes. Last error: Z"
- Reset après recovery: "✅ Connector X back online"

UI (post-MVP, pas v0.89.3)
- Widget React /dashboard avec 11 IAs status colorés
- À ajouter en v0.89.4 si Bibi veut

CONFIGURATION
- Settings UI: toggle "Auto-repair" (default ON), période check
- sudoers.d/boby file: `ubuntu ALL=(root) NOPASSWD: /bin/systemctl restart boby-vllm-tunnel`

DECISION RULE merge+tag v0.89.3:
- Monitor tourne en boucle 60s
- Stratégie A (boby-local) testée: stop tunnel → monitor détecte → repair → recovery <30s
- Stratégie B (CLI) testée: kill claude-cli process → monitor détecte → respawn → recovery
- API endpoints répondent
- Telegram alert testée en mode mock (sans envoi réel)
- tsc strict + smoke pass
- cost cap $3

GARDE-FOUS
- safety/* jamais touché
- Auto-repair LIMIT: max 3 tentatives par connector par heure
- Si repair échoue 3× consécutifs → "manual intervention required"
- Logs structurés (no PII, no secrets)
- Toggle OFF possible → revert au comportement actuel
