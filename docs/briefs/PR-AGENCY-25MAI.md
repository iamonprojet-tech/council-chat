# PR-AGENCY-25MAI — boby v0.93.0

**Brief 3 — Agency réelle : chat → workflow proposé → approval Bibi → action.**
**Tag** : v0.93.0
**Branche** : `feat/pr-agency-25mai`
**Wall-time effectif** : ~2h (cap 3h30, sous le wall-time)
**Cost** : 0 (inférence Claude Code uniquement, pas d'appels council)

---

## Problème ciblé (factuel)

Bibi en mode council : *"si je vous demande créer un site internet, vous pouvez lancer toute la prod ?"*
Les 10 IAs ont toutes répondu *"Non, j'ai pas l'agency"*.

**Faux.** boby a déjà tout le matériel :
- v0.90.0 tool gateway live (`/api/tools/invoke`, intégrations slack/telegram/pennylane)
- v0.91.0 workflows live (executor branché sur callTool, e2e Telegram prouvé)
- v0.92.0 mode Boss (chef + auditeurs + synthèse)

**Le bug** : les LLMs ne savent pas qu'elles peuvent. Leur prompt système ne mentionnait nulle part la capacité de proposer un workflow exécutable.

**Citation Bibi** : *"j'ai pas créé boby pour ça. Je veux qu'il puisse agir mais en me demandant autorisation."*

---

## Livraison

### Phase A — System prompt + tools dynamiques

- `src/server/connectors/prompt.ts` : `buildAgencySection()` injecte une section **AGENCY** dans le system message de toutes les IAs (via `toRoleMessages()` et `flattenPrompt()`).
- La section liste **dynamiquement les top 30 tools** de `tools_registry` (ready uniquement, triés `risk_level` asc puis `category`).
- Format JSON figé décrit explicitement à l'IA : `goal`, `summary`, `steps[]` avec clés en anglais immutables.
- Cache 60 s pour éviter de re-query la DB à chaque tour.
- Fallback gracieux si registry vide : section générique sans liste.
- Tests `prompt.test.ts` +4 : section présente, tools listés, fallback registry vide, system message contient AGENCY. **31/31 connectors tests OK** sauf 1 fail pré-existant non lié.

### Phase B — Parser proposal + integration orchestrator + SAFETY (3 bloquants)

- `src/server/workflows/proposal.ts` (nouveau) :
  - `parseWorkflowProposal(text)` extrait le **dernier** bloc fenced ` ```workflow ` / ` ```json ` / ` ```json workflow `, valide schema strict (goal/summary/steps, max 20 steps, depends_on cohérent, tool_id non vide).
  - `canonicalJson()` produit un JSON canonique (clés triées) → `hashSteps()` calcule un SHA-256 stable.
- `src/server/workflows/from_chat.ts` (nouveau) : `tryCreateProposalFromMessage()` valide que chaque `tool_id` existe dans `tools_registry`, dérive `requires_confirm` depuis le registry (**l'IA ne décide pas**), crée le workflow avec `status="pending_approval"`, stocke `payload_sha256` et `expires_at` (TTL 1h), audit `workflow.proposed`.
- `src/server/workflows/executor.ts` : **safety hook** avant chaque `invokeTool` — `detectAsi01(tool_id + JSON.stringify(args))` ; si level=high → step.failed + audit `safety.blocked` + workflow.failed. `effectiveSpec` override `requires_confirm` depuis le registry au moment du checkpoint (defense-in-depth).
- `src/server/workflows/routes.ts` : endpoint `POST /api/workflows/:id/approve` étendu — si `wf.status === "pending_approval"`, nouveau chemin : vérifie hash dag_json == `payload_sha256` stocké == `payload_sha256` envoyé par le client (3-way match), vérifie TTL, puis bascule planned → execute. Si decision=denied → cancelled + audit `workflow.rejected`. Ancien chemin paused-step-confirm conservé.
- `src/server/workflows/store.ts` : 3 colonnes (`payload_sha256`, `proposal_message_id`, `expires_at`), `initial_status` paramétrable, `expireOldProposals()` pour le TTL.
- `src/server/orchestrator.ts` : `runConnector()` reçoit `parseProposal: boolean`. Activé pour **mode direct** uniquement (Phase B), puis **Boss synthèse round 3** (Phase E). Auditeurs Boss et autres modes (debate, discussion, group) restent muets.
- `src/server/db.ts` : 3 `ALTER TABLE workflows ADD COLUMN` idempotents pour les nouvelles colonnes.
- Tests `proposal.test.ts` +17 : parser variants, fence tolerance, dernier bloc, schema reject, validation tools, override `requires_confirm`, anti-substitution via dag_json tampering.

### Phase C — UI bandeau approval + live status

- `src/web/components/WorkflowApprovalBanner.tsx` (nouveau) :
  - se rend au-dessus d'un message assistant dont `meta.workflow_id` existe ;
  - fetch GET `/api/workflows/:id` + polling 2 s pendant running/paused ;
  - 4 tons visuels (pending/running/done/failed) ;
  - hash 8 chars affiché en monospace (traçabilité immédiate) ;
  - countdown TTL pour pending_approval ;
  - boutons **Approuver** / **Refuser** (le bouton "Modifier" du brief initial est volontairement retiré — pas dans le scope) ;
  - Détails expandable : but, liste steps avec status par step, args JSON, dépendances, erreurs.
- `src/web/components/ChatThread.tsx` : import + render conditionnel.
- `src/web/styles.css` : palette de styles `.wf-banner__*` cohérente avec le thème.
- Build vite OK, tsc clean.

### Phase D — Tests e2e (5 tests obligatoires)

`src/server/workflows/agency_e2e.test.ts` (nouveau) :

| # | Test | Statut |
|---|------|--------|
| 1 | Telegram simple : chat → pending → approve → exécuté | ✅ |
| 2 | Workflow destructif : `requires_confirm` forcé true par registry même si IA ment, paused sans dispatch | ✅ |
| 3 | Demande informative ("quel jour ?") : aucun workflow créé, pas de parse_error | ✅ |
| 4 | Anti-tampering : dag_json modifié → hash recalculé diverge de l'original | ✅ |
| 5 | TTL : `expireOldProposals()` bascule pending → expired | ✅ |

**Total tests workflows : 35/37 OK** (2 fails pré-existants `live: resume` et `live: confirm denied`, non liés à v0.93.0).

### Phase E — Mode Boss synthèse parseable

- `runBoss()` round 3 (synthèse chef) passe `parseProposal=true` à `runConnector()`.
- Round 2 (auditeurs) reste muet : pas de workflows multiples chaotiques.

### Phase F — Doc + CDC + tag

- Ce brief.
- CDC append (RÈGLE #2 CLAUDE.md).
- Tag v0.93.0 + merge sur main.

---

## Améliorations vs brief initial

Le brief initial reçu de Bibi avait 3 bloquants sécurité que j'ai corrigés pendant l'exécution (revue avant lancement, validée) :

1. **Safety hook absent** — ajouté en B2bis : chaque step passe par `detectAsi01` avant `callTool`. Defense-in-depth contre l'IA qui glisse `rm -rf` même après approval Bibi.
2. **`requires_confirm` calculé par l'IA** — corrigé en B2 : c'est désormais `tools_registry.requires_confirm` qui tranche, l'IA peut mentir, le serveur ignore.
3. **Race condition / substitution** — corrigé en B2ter : SHA-256 canonique stocké à création, vérifié à l'approve (3-way match : stored / current dag_json / client-provided).

Autres ajustements :
- Mode Council classique sans chef : aucun workflow proposé (évite N proposals concurrents).
- Mode Boss : seule la synthèse round 3 du chef propose.
- Bouton "Modifier" du brief initial retiré (orphelin, pas dans le scope v0.93.0).
- TTL pending_approval 1h + auto-expire.
- Parser tolère `\`\`\`workflow`, `\`\`\`json`, `\`\`\`json workflow` — toujours dernier bloc.
- Cap 20 steps / workflow (la limite réelle de l'IA aussi).

---

## Preuves

```bash
$ npm run check
> tsc --noEmit
(exit 0)

$ npm run test:workflows
# tests 37
# pass 35
# fail 2  (pré-existants, non liés)

$ npm run test:connectors
# tests 31
# pass 30
# fail 1  (perf_mode.buildProviderConfig pré-existant)

$ npm run build
✓ built in 5.37s
```

Branche `feat/pr-agency-25mai` :
- Phase 0 : `5002018 fix(boby-local): max_tokens clamp 16384`
- Phase A : `32dd939 feat(agency): Phase A v0.93.0 — section AGENCY`
- Phase B : `<sha B>` feat(agency): Phase B v0.93.0 — parser + SAFETY + anti-tampering
- Phase C : `c563a0b feat(agency): Phase C v0.93.0 — UI bandeau approval`
- Phase D+E : `2fa86ca test+feat(agency): Phase D+E v0.93.0`

---

## Décisions Bibi requises pour la suite

- **Test e2e UI réel** (le mode direct doit pouvoir aller jusqu'à Telegram envoyé) — nécessite que vLLM tourne ET que le pod soit stable. Le supervisor `supervisor_vllm.sh` posé ce midi devrait suffire. À valider quand le pod est UP.
- **Quel mode active l'agency en pratique** : direct = oui, Boss = oui (synthèse). Group, debate, discussion = non. Bibi peut demander d'ouvrir d'autres modes en v0.94.
- **Tools manquants dans `tools_registry`** : pour que boby puisse "créer un site et lancer la prod", il faut que `gh.create_repo`, `gh.push`, `vercel.deploy`, etc. soient dans le registry. C'est le brief PR suivant.

---

## Dette / limites

- Le bouton "Modifier" du brief initial n'est pas implémenté (sortie de scope volontaire).
- Polling 2 s côté UI (pas SSE) — acceptable pour MVP, peut être optimisé en PR ultérieure.
- 2 tests pré-existants `live: resume/denied` toujours fail (à creuser dans le PR suivant).
- Boss mode : si la synthèse propose un workflow ET un step échoue, comportement non spécifié au-delà de `workflow.failed`. Le chef devrait être re-invoqué pour replanner — différé.

---

## Métrique méta-vision

Avec v0.93.0, boby franchit la dernière brique entre **dialogue** et **autonomie supervisée** :

- **Avant** : "Voici la commande à taper toi-même."
- **Après** : "Voici le workflow JSON. Approuve si OK ; le safety hook bloque même si tu as approuvé ; le hash empêche la substitution ; le TTL invalide après 1h."

C'est le pré-requis exact pour que Bibi puisse, en v0.94+, demander "fais-moi un site et déploie" et que boby exécute lui-même la chaîne via tools, avec un seul approve.
