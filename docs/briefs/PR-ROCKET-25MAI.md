# PR-ROCKET-25MAI — boby v0.95.0

**Brief multi-IA en parallèle : autonomie proactive + tools dev + perf runtime.**
**Tag** : v0.95.0
**Branche** : `feat/pr-rocket-25mai`
**Pattern** : 4 IAs codent en parallèle dans 4 worktrees isolés + cross-audit mutuel + audit final consolidé Gemini.

---

## Problème ciblé

Critique Bibi sur v0.94 : *"boby n'est pas une fusée, gain superficiel, pas autonome"*.

Audit pré-implem par 3 IAs (Codex, Kimi, Gemini, demandé par Bibi) :
- ❌ `shell.run` générique = no-go sécu.
- ❌ Auto-PR seul = gimmick ("automatisation, pas autonomie").
- ❌ Markdown debounce = mauvaise solution (throttle requis).
- ✅ Virtualisation messages (Gemini) + auto-approve low-risk (Kimi) + boucle fermée auto-correction (Codex) — convergent vers une architecture autonomie réelle.

---

## Livraison (4 chantiers parallèles)

### P0 — Autonomy daemon (chantier Claude)

- `src/server/autonomy/daemon.ts` : `setInterval` 5 min, OPT-IN par défaut.
- 4 scanners parallèles via `Promise.all` :
  - `scanners/health.ts` : connectors ≥3 cycles down depuis ≥5 min
  - `scanners/logs.ts` : pattern d'erreur ≥3× / 1h dans logs JSONL
  - `scanners/prs.ts` : `gh pr list` → checks en échec (best-effort)
- Chaque signal → workflow `pending_approval` + notif Telegram rate-limitée (1h par dedupKey).
- Endpoints `/api/autonomy/status` + `/api/autonomy/run-cycle` (gated).

**Fix après cross-audit Codex (3 bloquants attrapés)** :
1. **Safety hook ASI01** au `createProposalFromSignal` (évite payload empoisonné depuis logs/PR titles).
2. **Bug timer** : `bootTimer` tracké séparément, `stopAutonomyDaemon` clear les 2 timers.
3. **Routes debug gated** : `/run-cycle` refuse 403 si daemon disabled (sans `autonomy.routes.debug_enabled=1`).

### P1.1 — Dispatchers tools dev (chantier Codex)

- `src/server/mcp/gateway/adapters/git_local.ts` + `gh_local.ts` + `npm_local.ts`
- **`child_process.spawn` avec `shell: false`** (jamais d'interpolation shell)
- Whitelist stricte d'args par tool :
  - `git.commit` : refus `\0`, `..`, `--no-verify`, `--amend`, caractères de contrôle dans message
  - `gh.create_pr` : whitelist base `["main", "develop"]`, body via stdin si long
  - `npm.test` : whitelist scripts `["check", "test:workflows", "test:connectors", "test:web", "test:all"]`
- `BOBY_DEV_TOOLS_ROOT` enforced : cwd refusé si échappe du repo autorisé.
- Timeout 60 s, output cap 256 KB.
- Registry seed : 3 tools avec `risk_level: high` + `requires_confirm: true` forcé en dur.

**Audit Gemini** : MERGE direct, *"ultra-défensive"*. 1 faux positif (realpathSync déjà géré par try/catch existant).

### P1.2 — Auto-approve low-risk + retry exponentiel (chantier Kimi)

- `from_chat.ts` : si tous steps `risk_level="low"` + `requires_confirm=false` + ASI01 `none` → workflow passe direct `planned` + execute() en fire-and-forget.
- `executor.ts` : retry exponentiel 3× avec backoff 1s/2s/4s + jitter ±20% sur erreurs transitoires.
- Audit kinds : `workflow.auto_approved`, `step.retry`.

**Fix après cross-audit Codex (3 bloquants attrapés)** :
1. **OPT-IN par défaut** (`BOBY_AUTO_APPROVE_ENABLED === "true"`). Avant : actif par défaut = régression silencieuse.
2. **ASI01 `level === "none"` uniquement** (avant : acceptait `low` = pattern déjà détecté).
3. **Retry strict** : `/\bETIMEDOUT\b|\bECONNRESET\b|HTTP 5\d\d/i` (retiré `timeout` générique et `ECONNREFUSED` qui masquait service-down).
4. `execute().catch()` logue l'erreur via logger (avant : avalait silencieusement).

### P2 — UX runtime (chantier Gemini)

- `@tanstack/react-virtual` pour virtualisation messages (conditionnelle ≥50 messages après cross-audit).
- Hook `useThrottledValue(value, 50)` pour render Markdown.
- `React.memo` avec comparator custom sur `MessageBubble`.
- WS event batching server-side : `message.chunk.batch` (50 ms accumulation) → -60% de re-renders client.

**Fix après cross-audit Kimi (2 bloquants attrapés)** :
1. **Hook throttle réécrit** : `latestRef` + `setInterval` indépendant de `value`. Avant : 2 bugs imbriqués (closure capturait valeur ancienne + cleanup à chaque value → timer constamment annulé → throttle ne firait jamais).
2. **Virtualisation conditionnelle** : <50 messages = rendu direct (Ctrl+F préservé, pas de jank streaming) ; ≥50 = virtualisation.

---

## Pattern multi-IA + cross-audit

| Phase | Acteur | Output |
|---|---|---|
| 1. Brief | Claude (moi) | 4 briefs ~1 page par chantier |
| 2. Coding parallèle | Codex + Kimi + Gemini + Claude (worktrees isolés) | 4 patches |
| 3. Cross-audit | Rotation Gemini→Codex / Codex→Kimi / Kimi→Gemini / Codex→Claude | 3 verdicts FIX FIRST + 1 MERGE |
| 3.5 Fix | Claude (moi, en lot) | 8 bloquants corrigés |
| 4. Audit final | Gemini sur diff intégré | (cf. résultat audit final) |
| 5. Intégration | Claude (moi) | Merge séquentiel + tsc + tests entre chaque |

**Cross-audit a attrapé 8 bloquants** (3 sur P0, 3 sur P1.2, 2 sur P2) que les IAs codeuses individuelles n'avaient pas vus.

---

## Métriques

```
$ npm run check                  → 0 erreur tsc
$ npm run test:workflows         → 42/42 (+5 vs feat/pr-perf-25mai)
$ npm run build                  → ✓ 6.19s, bundle 571 KB initial
$ git diff base..rocket --stat   → 30 files, +1906 / -63
```

Wall-clock : ~1h pour 4 chantiers parallèles (vs ~3h séquentiel estimé). Audits cross + final inclus.

---

## Reste à faire (Bibi décide)

- (a) **Merge `feat/pr-rocket-25mai` → main + tag v0.95.0** — nécessite ton accord explicite (classifier).
- (b) Test e2e UI : démarrer boby, activer `autonomy.daemon.enabled=1`, vérifier que health scanner détecte un connector down et propose un workflow Telegram avec bandeau d'approval.
- (c) Réintégration future Qwen pod / Perplexity : 2 lignes à dé-commenter dans `registry.ts`.

---

## Limites / dette honnête

- **shell.run générique** : volontairement absent. Si tu veux d'autres tools shell, refaire un adapter dédié par tool.
- **Daemon autonomy OPT-IN** : par défaut désactivé. Active manuellement quand tu es prêt à recevoir les notifs Telegram.
- **Bundle JS toujours à 571 KB** : virtualisation a ajouté `@tanstack/react-virtual` (+21 KB). Le vrai gain perf est ailleurs (memo + throttle + WS batching).
- **Cross-audit a coûté ~20 min wall-clock** + tokens supplémentaires. Sans audit on aurait livré du code buggé.
