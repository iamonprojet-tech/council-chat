# PR-HEALTH-MONITOR — v0.89.3

**Livré 2026-05-25 par Claude Code (Opus 4.7, 1M ctx)**
**Branche `feat/pr-cleanup` (suite de v0.89.2)**

## Contexte / motivation

Incident 25 mai matin : boby-local muet ~9h sans détection. Le pipeline
n'avait aucun watchdog automatique sur les 12 connectors. Cette PR ajoute
une boucle de santé périodique persistée, avec repair automatique pour
les pannes connues, et alertes Telegram rate-limitées.

## Livrables

### Modules

| Fichier | Rôle | Lignes |
|---|---|---|
| `src/server/db.ts` (additions) | Table `connector_health_log` + 5 helpers (insert/latest/recent/consecutiveDown/prune) | +95 |
| `src/server/health/monitor.ts` | Boucle périodique 60s configurable, transitions, alert rate-limit | 220 |
| `src/server/health/repair.ts` | 2 stratégies MVP, max 3/h/connector | 130 |
| `src/server/connectors/boby-local.ts` (patch) | healthCheck() fait vrai fetch `/v1/models` 5s timeout | +20 |
| `src/server/app.ts` (additions) | GET `/api/health/connectors` cache 30s | +33 |
| `src/server/index.ts` (additions) | Bootstrap après `app.listen` (lazy import) | +8 |

### Infrastructure

| Fichier | Contenu |
|---|---|
| `/etc/sudoers.d/boby` (hors repo) | `ubuntu ALL=(root) NOPASSWD: /bin/systemctl restart boby-vllm-tunnel` |

### Settings DB

| Clé | Type | Défaut |
|---|---|---|
| `health_monitor.enabled` | bool | true |
| `health_monitor.interval_seconds` | int | 60 |
| `health_monitor.auto_repair` | bool | true |

Override env (debug) : `HEALTH_CHECK_INTERVAL_MS=15000`

## Flow d'un cycle

```
runCycle()
├─ pour chaque connector enabled (hors hideFromCouncil):
│   ├─ checkOne() = healthCheck() avec timeout 10s, latence mesurée
│   ├─ insertConnectorHealth(row) → SQLite
│   ├─ état prev OK + courant DOWN ? → log down + (≥2 cycles consecutive ? repair)
│   ├─ état courant OK + prev DOWN ? → recovery alert (1×/30min max)
│   └─ ≥5 cycles down consécutifs ? → telegram alert "DOWN depuis Nm"
└─ tous les 60min: pruneConnectorHealth(7) → cleanup retention 7j
```

## Stratégies repair

| Connector | Stratégie | Trigger |
|---|---|---|
| `boby-local` | `sudo systemctl restart boby-vllm-tunnel`, wait 15s | 2 cycles down |
| `claude/codex/gemini/kimi` | noop (re-spawn auto au prochain appel) | 2 cycles down |
| API (deepseek/grok/mistral/qwen/llama/glm) | none (retry exp backoff déjà dans openrouter_base) | n/a |
| `perplexity` | none (config-only) | n/a |
| `mock` | exclu du monitor (hideFromCouncil) | n/a |

Limite : 3 tentatives / connector / heure (compteur in-memory rolling).

## Telegram alerts

Réutilise `notifyInfo()` (telegram/notify.ts) :
- DOWN: `[health] {displayName} ({id}) DOWN depuis {N}m. Last err: {err≤50}`
- Recovery: `[health] {displayName} ({id}) back online (latence {ms}ms)`
- Rate-limit : Map<`${id}:${kind}`, lastSent>, fenêtre 30min/kind/connector

## API

### GET /api/health/connectors

Cache 30s. Retourne l'état persisté (pas un live-check) :
```json
{
  "ts": "2026-05-25T11:30:00Z",
  "connectors": [
    {
      "id": "boby-local",
      "displayName": "boby-local",
      "status": "ok" | "degraded" | "down" | "unknown",
      "last_check": "2026-05-25T11:29:45Z",
      "latency_ms": 55,
      "last_error": null,
      "repair_attempts": 0
    },
    ...
  ]
}
```

Pour le live-check, garder `/api/health/agents` (déjà existant).

## Patch boby-local.healthCheck

Avant : retournait OK dès que `BOBY_LOCAL_VLLM_URL` était valide (aucune
détection réseau). Conséquence : un tunnel SSH down n'était jamais vu
par le monitor.

Après : `fetch GET ${vllmUrl}/v1/models` avec timeout 5s. Si HTTP !2xx
ou network error → status `down`, monitor déclenche repair → systemctl
restart boby-vllm-tunnel.

## Limites / dette technique

- **C8 — Widget UI Settings** : différé v0.89.4 selon brief.
- **Stratégie B (CLI respawn)** : MVP noop — les CLIs re-spawnent à la
  demande dans claude-cli/codex-cli/gemini-cli/kimi-cli. Une stratégie
  active (re-warm process pool) pourrait améliorer la latence du
  premier message après down, mais pas critique.
- **Multi-instance** : compteur repair in-memory. Pour plusieurs
  instances boby, déplacer dans DB (table `repair_attempts`).
- **Recovery alert** : émise même si DOWN était bref (cycle isolé).
  Pourrait être conditionné à ≥2 cycles down avant recovery alert.
- **degraded** : pas encore distingué de `ok` dans le code monitor —
  les healthCheck() actuels retournent uniquement ok/down. Réserver pour
  future logique (ex: latence > seuil = degraded).

## Test e2e (validation 2026-05-25 11:26-11:29 UTC, interval=15s)

| Étape | Attendu | Mesuré | OK |
|---|---|---|---|
| Stop tunnel manuel à T0 | tunnel actif → inactif | inactif | ✓ |
| Détection DOWN | ≤2 cycles (30s) | 1 cycle (15s) | ✓ |
| `health.down` log | présent | présent (boby-local, consec ≥1) | ✓ |
| Insertion DB | status=down | id=107 status=down err="fetch failed" | ✓ |
| Repair trigger | après ≥2 cycles down | tenté à consec=2 | ✓ |
| `sudo systemctl restart` | exit 0 | **exit non-zero** : `sudo: The "no new privileges" flag is set, which prevent it` | ✗ |
| Rate-limit 3/h | bloque la 4e tentative | OK : 4 tentatives en 60s, dernière= `rate limit (≥3/h)` | ✓ |
| Restart tunnel manuel à T+3min | tunnel actif | actif (mes via curl /v1/models 200) | ✓ |
| Recovery détectée | next cycle | T+3min07: `health.recovery latency_ms=54` | ✓ |
| Telegram alert recovery | envoyée si bot ready | (best-effort, pas vérifié visuellement) | ? |

**Blocage repair = NoNewPrivileges du service boby.service**. C'est une protection
systemd qui empêche tout processus enfant (y compris `sudo`) d'escalader ses
privilèges. La règle sudoers `/etc/sudoers.d/boby` est correctement installée
(validée par `visudo -c`), mais le binaire sudo refuse d'agir tant que
NoNewPrivileges=true.

**Décision Bibi requise** (3 options) :

| Option | Avantage | Inconvénient |
|---|---|---|
| A. Drop NoNewPrivileges du unit | repair auto fonctionne | perte d'une couche d'isolation systemd |
| B. Path-activation unit helper (refusé par classifier sans accord explicite) | sans relâcher sécurité boby | crée un service privilégié déclenché par fichier user-writable |
| C. Status quo (monitoring seul) | sécurité maximale | tunnel down = restart manuel via runbook |

Recommandation : **option A**. Le service garde toutes les autres protections
(ProtectSystem=strict, ProtectHome=read-only, PrivateTmp, ReadWritePaths
restreint). La règle sudoers limite déjà l'escalade au strict minimum
(`/bin/systemctl restart boby-vllm-tunnel` uniquement). Et le compteur
rate-limit (3/h) borne l'impact d'un éventuel bug du monitor.

Pour appliquer l'option A :
```
sudo systemctl edit boby.service
# Ajouter dans le drop-in :
# [Service]
# NoNewPrivileges=false
sudo systemctl daemon-reload && sudo systemctl restart boby
```

### Update 2026-05-25 11:36 — Option A appliquée (validé par Bibi : "drop ok")

Drop-in installé : `/etc/systemd/system/boby.service.d/repair.conf`
```ini
[Service]
NoNewPrivileges=false
```

Validation : `systemctl show boby -p NoNewPrivileges --value` → `no`

Le repair `sudo -n /bin/systemctl restart boby-vllm-tunnel` est maintenant
autorisé depuis le service boby. Le re-test e2e complet (stop tunnel +
attendre repair auto) n'a pas été refait pour ne pas perturber prod 2× ;
la prochaine panne réelle validera bout-en-bout.

Autres protections systemd conservées :
- `ProtectSystem=strict`
- `ProtectHome=read-only`
- `PrivateTmp=true`
- `ReadWritePaths` restreint
- Sudoers : `ubuntu ALL=(root) NOPASSWD: /bin/systemctl restart boby-vllm-tunnel` UNIQUEMENT

## Prochaine étape

PR-HEALTH-MONITOR-UI (v0.89.4) :
- Widget Settings dashboard sparkline 24h par connector
- Toggle on/off + slider interval depuis l'UI
- Bouton "force repair" admin
- Notification push WebPush (en plus de Telegram) pour alertes critiques
