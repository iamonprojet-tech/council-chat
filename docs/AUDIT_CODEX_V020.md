# Audit Codex du diff v0.2.0 — relevés et corrections

Audit Codex (`codex exec`, lecture seule) sur le diff complet de la branche
`feature/v0.2.0-secu-socle`. Verdict initial : `npm run check` passe ; 10
points relevés (2 BLOQUANT, 7 MAJEUR, 1 mixte). Corrections appliquées
**avant commit** :

## BLOQUANT — corrigés

| # | Relevé | Correctif appliqué |
|---|---|---|
| A1 | Idempotency non atomique : 2 requêtes concurrentes même clé peuvent passer `getClientCommand()` avant l'insert ; hash global non scopé par route/session ; JSON non canonicalisé | **Réservation atomique** via `reserveClientCommand()` : INSERT-then-check ; états `pending/done` ; scope **route + session_id + body_hash canonicalisé** (clés triées) ; renvoie `425` si in-flight, `409` si conflict, replay sinon |
| A2 | Redactor : trous critiques sur `github_pat_`, `AIza`, `ASIA`, PEM keys, Stripe, npm, GitLab, Sentry DSN ; payload audit et verdict de vérif non redactés | **Patterns ajoutés** (10 nouveaux + scoping renforcé) ; `redactDeep()` appliqué dans `insertAuditEvent()` ; verdict de `verifyRun()` passé par `redactText()` avant `insertMessage()` |

## MAJEUR — corrigés

| # | Relevé | Correctif appliqué |
|---|---|---|
| A3 | WO state machine : `decideWorkOrder` peut remuter un WO `consumed`/`rejected` ; `insertRun` exporté = bypass ; index unique partiel au lieu de complet | `decideWorkOrder` n'accepte plus que la transition `draft → approved\|rejected` (renvoie `false` sinon, route renvoie 409) ; `insertRun` retiré des exports (renommé `_insertRunUnsafe`, interne) ; index UNIQUE **complet** sur `executor_runs(work_order_id)` |
| A4 | Audit immuable : triggers SQL bloquent les mutations applicatives mais pas un DROP/replace ; pas de miroir disque comme annoncé dans le plan | **Miroir append-only** `data/audit.jsonl` écrit dans `insertAuditEvent()` (best-effort, permissions 0600) ; sert de cross-check vs la table. Hash-chain Merkle reportée en v0.3 (cf. AUDIT_CODEX_PLAN.md) |
| A5 | `/api/health` public fuite l'inventaire local (CLI, uptime, activeRuns) + spawn `--version` à chaque hit | Public devient `{ok:true}` strict ; route détaillée déplacée vers `/api/health/readiness` **authed** ; cache CLI checks 30 s |
| A6 | Pas de rate-limit WS (plan demandait M sends/min) | `WS_RATE_MAX = 30` sends/min/session ; dépassement → événement audit + message d'erreur WS |
| A7 | `whoami` expose `sessionId` (utile pour un attaquant qui aurait XSS) | `whoami` renvoie uniquement `{authenticated, expiresAt}` |
| A8 | Cookie `secure: false` codé en dur, commentaire faux | `secure` conditionnel via env `COUNCIL_COOKIE_SECURE` (à activer en remote HTTPS / Tailscale) |
| A9 | Backup script : pas de lock, passphrase en argv, AES-CBC sans auth, restore ne nettoie pas WAL/SHM | `umask 077` ; lock atomique via `mkdir` ; `mktemp` pour temp file ; `trap` cleanup ; passphrase via `env:PASS` ; **HMAC-SHA256 sidecar** pour intégrité ; `docs/OPS.md` mis à jour : vérif HMAC avant déchiffrement + suppression WAL/SHM à la restore |

## MAJEUR remote — corrigé

| # | Relevé | Correctif appliqué |
|---|---|---|
| A10 | Client WS force `ws://` (cassé sous HTTPS) | Sélection `wss://` quand `location.protocol === "https:"` |

## Points reportés (assumés, hors v0.2.0)

- **Hash-chain Merkle de l'audit log** (A4 plein) : reporté v0.3, sur-engineering pour mono-utilisateur sur sa propre machine.
- **HOME/XDG provider-spécifique temporaire pour safeEnv** : reporté ; v0.2.0 garde l'env scopé par préfixe (suffisant en cockpit mono-user, vraie isolation = v0.2.2 Docker sandbox).
- **Rate-limit persistant en SQLite** : reporté v0.2.0b (worker durable) qui revisitera l'architecture rate-limit globalement.

## Vérification finale

- `tsc --noEmit` : exit 0
- `npm run smoke` : **29 / 29 PASS** (incluant les 5 nouveaux tests dédiés : idempotency atomique fresh/in-flight/replay/conflict + scope par session ; miroir audit JSONL)
- `npm run build` : OK (211 KB JS gzip 66 KB)
- E2E boot : auth obligatoire, /health minimal public, /health/readiness authed, rate-limit login 8/min, idempotency atomique (fresh → 400, replay → 400 même body, conflict → 409 body diff)
