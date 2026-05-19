# Audit Codex — résilience mobile / lancement de prod depuis le tel

Audit réalisé par **Codex** (`codex exec`, lecture seule) sur la question :
permettre à Bibi de lancer des work orders depuis son tel et garantir que
la prod **continue** même si le réseau du tel tombe, si la PWA se ferme,
si le Mac dort ou redémarre. Question annexe : **tmux est-il pertinent ?**

## Verdict

> « L'architecture actuelle ne garantit pas ça : le WS ne parle qu'aux clients
> présents, `activeRuns` est mémoire-only, l'UI recrée une conversation au
> reload, et le client WS rejoue une queue locale aveugle. »
>
> Solution propre : **API = control plane, worker durable = exécution,
> SQLite = source de vérité, event store = replay, launchd = supervision**.
> Le téléphone ne pilote jamais directement le process claude/codex.

**Garantie réaliste** : pas de perte de commande, pas de double exécution,
état conservé, reprise/reconciliation automatique au redémarrage. Si le Mac
est éteint ou rebooté, le run en cours est `interrupted` puis repris selon
policy.

## Architecture cible

```
PWA mobile/desktop
   |
   |  REST idempotent (approve, launch, cancel, settings)
   |  WS/SSE downlink (events seq + replay)
   v
┌── API Fastify (launchd) ──────┐    ┌── Worker durable (launchd) ──┐
│  /api/* + WS                  │    │  claim jobs DB                │
│  broadcaster (lit events DB,  │ <- │  spawn caffeinate + claude/   │
│   pousse aux clients)         │    │   codex                       │
│                                │    │  logs/status -> DB + events   │
└────────────────────────────────┘    └───────────────────────────────┘
              ↕
   SQLite WAL : commands, runs, attempts, events, logs, push_subs
```

## Propositions (résumé)

| Proposition | Décision | Complexité | Roadmap v3 |
|---|---|---|---|
| Worker durable séparé (claim jobs DB, API ne spawn plus) | RETENU | L | **v0.2.0b** |
| launchd × 2 services (api + worker), KeepAlive, LaunchAgent (pas Daemon) | RETENU | M/L | **v0.2.0b** |
| Sleep protection : wrapper `caffeinate -dimsu` par run | RETENU | S | **v0.2.0b** |
| Event store séquencé + replay par `lastEventId` | RETENU | M | **v0.2.5** (mobile blindé) |
| REST idempotent (Idempotency-Key, table `client_commands`) | RETENU | M | **v0.2.0** pour approve/run ; **v0.2.5** côté mobile |
| Approval one-shot (`consumed_at`, `UNIQUE(work_order_id)` côté runs) | RETENU | M | **v0.2.0** |
| Run attempts (`run_attempts` + heartbeat + reconciliation) | RETENU | M/L | **v0.2.0b** |
| UI mobile/PC : **une seule PWA responsive**, pas d'app séparée | RETENU | M | **v0.2.5** |
| Web Push (VAPID + service worker + table `push_subscriptions`) | RETENU avec fallback | M/L | **v0.2.5b** |
| Fallback ntfy/Pushover si Web Push iOS fragile | RETENU plan B | S | **v0.2.5b** |

## tmux ?

> « Non comme brique d'architecture. tmux aide à garder un shell après
> déconnexion terminal, mais ne donne ni event store, ni replay mobile,
> ni idempotency, ni audit, ni push, ni survie reboot. Il peut servir en
> debug manuel pour attacher un run, pas pour Hermès prod. »

Alternative propre = **job queue SQLite + worker launchd + logs DB/fichiers +
event replay**. Si une CLI exige un TTY : `node-pty` ou `script` dans le
worker, toujours avec logs structurés. Acté dans plan v3.

## Trade-off launchd (à documenter)

- **LaunchAgent** : par utilisateur, simple, **ne survit pas au logout**.
  → choisi pour cockpit perso. Contrainte documentée : « ne pas logout ».
- **LaunchDaemon** : survit au logout, mais privilégié et complique l'auth
  CLI (Keychain/ `~/.claude`). Reporté.

## Top 5 actions Codex — atterrissage

1. **v0.2.0** : approval/run transactionnels + idempotents (`consumed`, `UNIQUE`).
2. **v0.2.0b** : extraction worker durable + `run_attempts`/`run_logs`/heartbeat/recovery.
3. **v0.2.0b** : launchd API + worker, wrapper `caffeinate`, validation reboot/crash/logout.
4. **v0.2.5** : event store séquencé + bootstrap/replay client, suppression de la queue WS aveugle.
5. **v0.2.5b** : PWA responsive + Web Push HTTPS, fallback ntfy si iOS fragile.

Plan v3 dans `HERMES_V0.2_PLAN.md`.
