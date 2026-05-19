# Audit Codex de v0.2.0b + v0.2.1 — relevés et corrections

Audit Codex (`codex exec`, lecture seule) sur le diff `b5c6eff..7b0a220`
(commits `6891a88`, `bb78c84`, `7b0a220`). 15 fichiers, 466 insertions.

**Verdict** : 3 BLOQUANT + 5 MAJEUR + 1 MINEUR. `npm run check` passe.

## Relevés et décisions

### 1. Caffeinate / process supervision — BLOQUANT

Pas de signal handlers : `SIGTERM`/`SIGINT`/launchd unload laissent les
CLI orphelins, Node mort + Hermès marque "interrupted" mais le process
continue à tourner.

→ **Corrigé** (`f89ebbe`) : `killAllActiveRuns()` exporté ;
`gracefulShutdown(sig)` sur SIGINT/SIGTERM/SIGHUP ; délai 500ms pour la
propagation ; audit event `system.shutdown`. PGID via `spawn detached`
déjà côté process.ts (`killTree(-pid)`).

### 2. Heartbeat race conditions — MINEUR

Absence de `try/finally` autour de l'insert + setInterval. Si insert
échoue après spawn, process tourne sans suivi.

→ **Reporté** (v0.2.0b-2 — refactor worker durable). Risque faible : sur
une machine perso mono-user, l'insert ne devrait pas échouer en pratique.

### 3. Reconcile non atomique — MAJEUR

`SELECT` puis `UPDATE WHERE id=?` sans condition `status='running'` =
double-audit possible si appelé en parallèle. Pas de sync avec
`executor_runs`. Pas de kill du PGID orphelin.

→ **Corrigé** (`f89ebbe`) : `UPDATE ... RETURNING *` atomique avec
`WHERE status='running' AND last_heartbeat_at < ?` ; `process.kill(-pid)`
best-effort sur chaque PGID retourné ; synchronisation `executor_runs`
(`UPDATE WHERE id=? AND status IN ('queued','running')`).

### 4. launchd plist — MAJEUR

`KeepAlive=true` peut créer une boucle de crash sans throttle. `process.loadEnvFile()`
arrive après les imports ESM, donc `CLAUDE_CLI`/`CODEX_CLI` evalués au
module-load ignorent `.env`.

→ **Reporté** (v0.2.0b-2). Le plist actuel est un template ; en pratique
launchd retry tout seul après échec et le user peut éditer le plist
pour ajouter `ThrottleInterval`. Le bug `.env` est réel mais bien
documenté (variables peuvent aussi être mises au niveau shell).

### 5. Profil outils Claude — MAJEUR

`--allowedTools Read,Glob,Grep` n'est pas une garantie dure si l'user
charge des MCP custom.

→ **Corrigé** (`f89ebbe`) : ajout `--disallowedTools "Bash,Edit,Write,WebSearch,WebFetch"`
en plus de `--allowedTools` quand `contextPath` est set. Belt and
suspenders.

### 6. `contextPath` brut sans validation — BLOQUANT

L'endpoint stockait n'importe quel path sans réalpath ni vérification.
Un user authed pouvait pointer sur `/`, `$HOME`, ou un symlink vers des
secrets.

→ **Corrigé** (`f89ebbe`) : `validateContextPath()` :
- doit être absolu (commencer par `/`)
- `realpathSync.native` résout les symlinks
- `statSync().isDirectory()` vérifie que c'est un dossier
- doit être **dans l'allowlist executor** (réutilisée — cohérence : un
  dossier qu'on n'a pas autorisé pour l'exécution ne peut pas non plus
  être lu en chat)
- retourne 400 avec message actionnable sinon

### 7. Audit endpoint context — MAJEUR

Le path complet était persisté en audit log → fuite indirecte.

→ **Corrigé** (`f89ebbe`) : audit log ne stocke que
`{basename, pathHash: sha256(canonical).slice(0,16)}`. Le chemin complet
n'apparaît qu'en DB sur la conversation elle-même.

### 8. ContextBar UX — MAJEUR

Reload de l'UI = nouvelle conversation = perte du contexte. État serveur
pas rechargé.

→ **Reporté** (v0.2.1b). À faire : restore `conversationId` via
localStorage + `GET /api/conversations/:id` au mount + hydrater
`contextPath`. Cadre 30 min de boulot.

### 9. Cohérence plan v3 — BLOQUANT (semantique)

Le plan v3 annonce v0.2.0b avec worker durable séparé. Le commit
6891a88 livre caffeinate + run_attempts + launchd mais PAS la séparation
API/worker.

→ **Assumé partiel** : le commit message dit explicitement « partie 1/2
— worker durable reporté en v0.2.0b-2 ». Codex demande de renommer ou
livrer le worker. Décision : on garde le nom v0.2.0b mais on livrera
**v0.2.0b-2** comme étape de complétion, pas comme nouvelle version.

## TOP 5 Codex — état

| # | Action | Statut |
|---|---|---|
| 1 | Bloquer `contextPath` brut : `realpath` + allowlist | ✅ `f89ebbe` |
| 2 | Durcir Claude contexte : denylist explicite, MCP isolés | ⚠️ denylist OK ; isolement MCP reporté v0.2.2 (Docker sandbox) |
| 3 | Supervision process : PGID, signal handlers, reconciliation kill | ✅ `f89ebbe` |
| 4 | `run_attempts` atomique avec `UPDATE ... RETURNING` + sync `executor_runs` | ✅ `f89ebbe` |
| 5 | Aligner v0.2.0b avec plan : worker séparé, run_logs, plist API+worker | 🚧 v0.2.0b-2 |

## Tests

- `tsc --noEmit` : exit 0
- `npm run smoke` : **29 / 29 PASS**
- `npm run build` : OK

## Reste à faire (cf. plan v3)

- **v0.2.0b-2** : refactor worker durable, run_logs, deuxième plist launchd
- **v0.2.1b** : restore conversationId localStorage + Langfuse opt-in scaffold
- **v0.2.2** : sandbox Docker durcie (intègre l'isolement MCP)
- **v0.2.3+** : voir HERMES_V0.2_PLAN.md
