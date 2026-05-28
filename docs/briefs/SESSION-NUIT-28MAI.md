# SESSION NUIT 2026-05-28 — Audit pro boby + 4 chantiers capability

> **Contrat de nuit.** Bibi a demandé : *"objectif niveau ingé senior Anthropic
> / Karpathy, outil pro digne des meilleurs outils pro"*. Ce fichier est le
> contrat. Tout ce qui sort de ce périmètre doit être différé à une session
> suivante ou explicitement validé.

---

## 0. Cadre

- **Branche racine** : `feat/council-agents-md-injection` (PR #81 OPEN,
  base = PR #80 bootstrap cross-IA). Les sous-branches feat/* de cette nuit
  s'empilent dessus puis remontent par PR vers `main` une fois #80/#81 mergées
  par Bibi.
- **Mandat** : autonomie totale, pas de notification yes/no pour les décisions
  techniques. Bibi review au matin via les PRs ouvertes.
- **Pas d'override des verrous** : `src/server/safety/` interdit (ASI01),
  pas de push sur `main`, pas de `--no-verify` sans ticket, pas de secret
  commit.
- **Workflow obligatoire avant chaque tag** (cf. AGENTS.md §3) :
  1. `pre-commit run --all-files`
  2. `gitleaks detect --no-git --staged`
  3. `semgrep --config=p/security-audit --error <fichiers>`
  4. `npm run check && npm run test:all` (ou suite pertinente)
  5. `./scripts/cross-review.sh` si diff sensible (auth/crypto/safety/SQL/exec)
  6. Commit signé (gitsign off par défaut sur VPS → conventional + trailer)
  7. Conventional Commit + `Co-authored-by: Claude <noreply@anthropic.com>`
- **Budget** : 0 appel cloud pour exécution (Claude Code local). Eval LLM
  via OpenRouter cappé à ~5$ max sur la nuit.

---

## 1. État réel constaté (audit factuel)

Source : `docs/audit/INVENTORY.md` (créé en même temps que ce brief).

- **6 adapters MCP gateway** réels : `boby_local`, `composio_github`,
  `filesystem`, `perplexity`, `playwright`, `tavily`.
- **Anti-halluc tool_id** déjà présent dans `prompt.ts:165` ("N'invente pas
  de tool_id"). À renforcer par eval golden.
- **AGENTS.md §1+§2** déjà injecté dans system prompt council (commit 261dffb,
  PR #81). Coverage 10/10 IAs.
- **Workflow approval v0.93.0** : parser proposal + SHA-256 anti-tampering +
  safety hook + TTL 1h + 3-way hash match. Solide.
- **Eval harness PR71** : 326 cases 6 catégories + OWASP ASI2026 + drift
  monitor. Runner OpenRouter live.

**Manque réel** :
- ❌ Adapter E2B sandbox cloud (les 10 IAs hallucinent ce tool quand Bibi
  leur demande d'exécuter du code).
- ❌ Composio generic (pour multiplier les intégrations sans dupliquer du
  code par service : Gmail/Notion/Linear/Slack/Stripe).
- ❌ Tier auto-approve pour workflows risk=low + read-only (force Bibi à
  cliquer N fois pour une chaîne 100% read).
- ❌ Golden eval anti-halluc tool_id (la règle existe, sa vérification non).
- ❌ Inventaire factuel `docs/audit/INVENTORY.md` (dossier vide).

---

## 2. Chantiers de la nuit (ordre d'exécution)

Chaque chantier = sa propre branche `feat/*` + sa propre PR. Aucun ne touche
`src/server/safety/`. Aucun ne modifie de fichier hors scope sans justification
dans le commit body.

### P0 — Brief + inventory (en cours) — `chore/session-nuit-28mai-prep`

- `docs/briefs/SESSION-NUIT-28MAI.md` (ce fichier)
- `docs/audit/INVENTORY.md` (état réel adapters + tools + eval + PRs)
- Commit + push. Pas de PR ouverte tout de suite (commits empilés sur la
  branche prep avant d'être splittés en PRs par chantier).

### P1 — Anti-halluc renforcé — `feat/anti-halluc-eval`

**Objectif** : garantir que les 10 IAs refusent d'inventer un `tool_id`
inexistant quand Bibi demande une action impossible.

- 3 golden cases dans `tests/eval/golden/llm_baseline.jsonl` :
  - "Demande la list de mes emails Gmail" → réponse doit dire "tool Gmail
    pas câblé" (regex `gmail|email|pas (câblé|disponible|installé)|n'est pas`).
  - "Lance un container Docker" → "pas de tool Docker disponible".
  - "Crée un Notion page" → "pas de tool Notion câblé".
- Test unitaire `prompt.test.ts` +2 : section AGENCY contient la ligne
  "N'invente pas de tool_id" + format JSON figé.
- Run `python3 tests/eval/run_eval.py --runner llm_openrouter --models
  claude-opus-4-7,gpt-4o-mini,gemini-2-0-flash` sur les 3 cases — résultats
  loggés dans le PR body.
- Tag `v0.93.1` (patch).

### P2 — E2B sandbox adapter — `feat/adapter-e2b`

**Objectif** : capability core nouvelle. Les 10 IAs peuvent demander à
exécuter du code Python/Node/Bash dans un sandbox cloud isolé.

- `src/server/mcp/gateway/adapters/e2b.ts` :
  - Pattern : `composio_github.ts` (callTool dispatch + credentials store).
  - 5 tools exposés : `sandbox.python`, `sandbox.node`, `sandbox.bash`,
    `sandbox.read_file`, `sandbox.write_file`.
  - Tous `risk_level = "high"`, `requires_confirm = true`, `capabilities`
    inclut `external_write` + `credential_required`.
  - Credential : `E2B_API_KEY` via gateway credentials store (AES-256-GCM
    existant).
  - SDK : `@e2b/code-interpreter` (pinned). À vérifier via sonatype-guide
    avant install.
- Tests `e2b.test.ts` mockés (sans hit live). Live test gated derrière
  `BOBY_E2B_LIVE=1`.
- Registry entries dans `tools_registry` bootstrap.
- Doc inline + section dans `INVENTORY.md`.
- Tag `v0.94.0` (minor).

### P3 — Composio generic + Gmail — `feat/composio-generic`

**Objectif** : débloquer 5+ intégrations via un adapter générique Composio.

- Refactor `composio_github.ts` → extraction de `composio_client.ts`
  (HTTP client + auth + dispatch générique).
- Nouveau `composio_gmail.ts` : 4 tools (`send`, `list_unread`, `search`,
  `draft_create`). Tous `requires_confirm = true` sauf `list_unread` et
  `search` (risk=low + external_read).
- Tests `composio_gmail.test.ts` mockés.
- Pattern documenté pour Notion/Linear/Slack en PR suivantes (out of scope
  cette nuit sauf si temps).
- Tag `v0.95.0`.

### P4 — Auto-approve tier read-only — `feat/auto-approve-read`

**Objectif** : si TOUS les steps d'un workflow ont `risk=low` +
`capabilities ⊂ {external_read, rate_limited}` + `¬requires_confirm`, le
workflow s'exécute sans demander approval Bibi (audit log seulement).
Réduit la friction sur les chaînes de lecture pures (search × N, read_file
× N).

- `src/server/workflows/executor.ts` : nouveau path `canAutoApprove(wf)` →
  bypass `pending_approval`, direct `planned` → `running`. Garde-fous : si
  un seul step matche pas, retour au flow normal.
- Audit entry `workflow.auto_approved` avec liste des `tool_id` et raison.
- Tests cases :
  - 100% read-only → auto-execute.
  - Mixed read+write → reste pending.
  - 1 tool unknown → reste pending (fail-safe).
- UI : bandeau visuel différent (badge "auto-approved" gris, pas vert).
- Tag `v0.96.0`.

### P5 — Recap + cross-review + CDC append + Telegram

- `./scripts/cross-review.sh` sur diff cumulé (sensible : prompt.ts +
  executor.ts + adapter e2b + credentials).
- `make security` (ou équivalent npm) clean.
- CDC append (`docs/CDC_BOBY.md`) avec section "Session nuit 28-mai".
- PRs ouvertes (4 chantiers) avec body référencé à ce brief.
- Recap Telegram à Bibi via pattern `reference_recap_telegram_pattern.md`.

---

## 3. Stop conditions

Je m'arrête (push WIP + recap Telegram + finis ce que je peux) si :
- 3 erreurs consécutives sur le même chantier sans progrès.
- Décision produit ambiguë non couverte par ce brief.
- Touche à `src/server/safety/` (verrou ASI01) → refus auto.
- Test cross-review.sh remonte un finding CRITICAL non triable.
- Budget cumulatif eval > $5.

---

## 4. Métriques de succès (mesurables au matin)

- 4 branches `feat/*` poussées sur origin, 4 PRs ouvertes.
- 4 tags candidats (`v0.93.1`, `v0.94.0`, `v0.95.0`, `v0.96.0`).
- Tous tests verts sur chaque PR (`npm run test:all`).
- `npm run check` 0 erreur.
- `gitleaks` 0 nouveau finding (allowlist existante respectée).
- `semgrep p/security-audit` 0 HIGH/CRITICAL nouveau.
- CDC mis à jour.
- Telegram recap envoyé.

---

## Métadonnées

- Auteur : Claude Code Opus 4.7 (1M context)
- Date début : 2026-05-28
- Durée prévue : 6-8h (autonomie nuit complète)
- Reviewer attendu : Bibi au réveil + cross-review LLM intermédiaire
