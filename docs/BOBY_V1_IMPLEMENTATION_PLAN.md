# BOBY v1.0 — PLAN D'IMPLÉMENTATION (handoff 2026-06-05)

> **Pour une NOUVELLE conversation :** lis ce fichier en entier, puis
> `docs/INVENTAIRE_BOBY_2026-06-05.md` et `docs/briefs/PR-AUDIT-WEB-UI.md`.
> Branche de travail : **`feature/boby-v1-controlled-autonomy`** (créée, vide, basée sur `016ce3b`).
> Démarrage type : « continue Boby v1.0 depuis docs/BOBY_V1_IMPLEMENTATION_PLAN.md ».

---

## 0. TL;DR (la décision)

Boby n'est **pas faible — il est ÉTEINT côté UI et INDIFFÉRENCIÉ** (4 IA unanimes).
La puissance (boucle agentique + moteur builder) tourne déjà en prod mais n'est
pas pilotable depuis le web, et tout passe par les 7 mêmes IA + 60 outils sans
ciblage. **Le fix = UN CERVEAU (routeur) sur UNE boîte unique**, pas 3 studios silos.
**Et le sandbox d'exécution durci (egress) doit exister AVANT toute autonomie write.**

---

## 1. Objectif produit (thèse : autonomie CONTRÔLÉE)

Boby = labo IA personnel souverain. Bibi donne une mission → Boby choisit les bons
modèles/experts/outils → propose un plan → demande validation si risqué → exécute
en sandbox/périmètre autorisé → teste → corrige → rapport vérifiable → tout audité.
**Libre sur** lecture/recherche/analyse/scan défensif local/rapports/patchs sandbox/
datasets/evals. **Verrouillé sur** prod/secrets/git push-merge/déploiement/scan réseau
actif/cyber offensif/install système/activation modèle prod/jobs GPU coûteux.

---

## 2. État actuel vérifié (2026-06-05)

- Service **LIVE** (myboby.org→200, local 8787→200), version **v0.99.0-139** (HEAD 016ce3b).
- `agentic.loop.enabled = true` ET `engine.enabled = true` **en DB prod** (vérifié) — la puissance tourne, mais **aucune surface UI pour lancer/piloter une mission**.
- `engine/routes.ts:80-90` **approve-plan renvoie 501** (gate de plan non implémentée).
- `council/intent_router.ts` = **matcheur de mots-clés (~40 substrings)**, route vers des MODES, jamais vers des IA/experts.
- `connectors/prompt.ts` / `expert_profiles.ts` = **5 personas experts, JAMAIS appelés** (code mort).
- `route_and_run.ts` = abstraction de routage **déjà découplée** (point d'accroche du cerveau).
- 7 IA actives (Claude/Codex/Gemini/Kimi CLI + DeepSeek/Grok/MiniMax) ; 5 soft-removed (Mistral/Qwen/GLM/boby-local/Perplexity, commentées dans `connectors/registry.ts`).
- `~/deep-search` (repo séparé, prouvé) **non câblé** dans boby.
- `mythos/war_machine/` (offensif, prouvé 16/19 CVE) **non câblé produit** (CLI seulement).
- 3 chemins outils coexistent (`/api/mcp/*`, `/api/mcp/gateway/*`, `/api/tools/*`), garde-fous inégaux.
- UI V3 (`?v3=1`, `CockpitShell`) = **maquette morte** (bouton send sans handler, données mock). L'UI legacy `App.tsx` (send() ligne 422 + WS) **fonctionne**.
- Evals par défaut = **placebo** (`ping→ping`) ; `make test` ne prend que `*.test.ts` (ignore `tests/`).
- **Sandbox : AUDITÉ (2026-06-05, `docs/AUDIT_SANDBOX_EGRESS_2026-06-05.md`).** Verdict **⛔ NO-GO** sur l'egress : 2 sandboxes `--network=none` réels et durcis existent (`docker-sandbox.ts` job-runner câblé mais **OFF** ; `workspace-sandbox.ts` write/patch/verify **actif**), MAIS **le chemin d'exécution agent autonome (`executor.ts:348-356`) tourne sur l'HÔTE, réseau plein** (`spawn(caffeinate, [claude acceptEdits / codex workspace-write / gemini auto_edit])`, seul garde = `isPathAllowed`). **Egress host-level totalement absent** (UFW outgoing=allow, `ufw-user-output` vide, `IPAddressDeny=` vide systemd, `NoNewPrivileges` ré-écrit à false). E2B non configuré + egress ouvert par design. `sandbox/runner.ts`+`git_sandbox.ts` = code mort (~708 LOC).

---

## 3. Diagnostic 4-IA (Gemini + Codex + Kimi + Claude — UNANIME)

- **Levier #1 : surfacer/piloter la puissance déjà construite** (router + lancement mission depuis l'UI).
- **Plus gros trou : pas de chef d'orchestre.** Kimi : « le trou c'est les silos de modes, pas le muscle. UNE boîte de saisie où le système décide répondre/chercher/coder/déployer. »
- **Faux/mort à couper** : V3 mock, `confidence_voting`, war_machine non câblé, connecteurs commentés, evals placebo, gate « correlation » sans dents.
- **Chat sans outils** (Kimi) : le mode « direct » = 7 réponses parallèles **sans** search/file/PR → injecter les tool-specs dans `runConnector` (`orchestrator.ts`).

---

## 4. Critique du plan GPT v1.0 (Gemini + Kimi + Grok + Claude)

**Verdict unanime : bonnes fondations, NE PAS construire tel quel.** 3 défauts :

1. **Les 3 Studios (Mission/Cyber/Training) répètent les silos.** → une boîte unique, le cerveau route, cyber/code/training = **types de mission**, pas onglets.
2. **Le sandbox d'exécution durci est LE bloqueur n°1, absent.** « Gate sans sandbox prouvé = théâtre. » → **phase Sandbox Hardening AVANT toute autonomie write.**
3. **Grok : le plan RÉINVENTE l'existant.** Gateway MCP + policy/audit/`human_confirm` + checkpoints + E2B existent déjà (post-OMEGA). **Finir `policy.ts` + `human_confirm`, pas rebuild.**

**Validé du plan GPT (à garder) :** risk-tiers de la gateway, gate approve-plan (hash/audit/divergence), evals réels (600 cas + gates), cyber **défensif-only** + allowlist, approval-on-dangerous, audit-everything, no-mocks, Claude=architecte / Codex=patches ciblés.

---

## 5. LE CERVEAU (décision actée)

**Deux couches, pas une — pas un nouveau framework :**

- **Couche 1 — Routeur (décide) :** un **vrai appel LLM** qui sort `{intent, risk, experts[], personas[], tools[], requires_approval, reason}`. Remplace le keyword-matcher `intent_router.ts`, branché sur `route_and_run.ts`, réveille `expert_profiles.ts`.
  - **Modèle bootstrap = Claude via CLI Max** (le plus fort, déjà câblé, gratuit sur l'abo — il tourne à chaque demande).
- **Couche 2 — Gateway (fait respecter) :** policy **déterministe** (risk-levels), **réutiliser `mcp/gateway/policy.ts` + `human_confirm` existants**. Le LLM *propose*, la gateway *dispose* (protège contre mis-routing / prompt-injection).
- **Endgame :** logger les décisions du routeur → **distiller en petit modèle LOCAL (LoRA)** = cerveau cheap/privé. **C'est ÇA le rôle du Training Studio** (pas un produit séparé à front-loader).

= la finition de l'idée « mode boby » avec un vrai routeur LLM au lieu de mots-clés.

---

## 6. ORDRE CONSOLIDÉ (ce qu'on construit, et dans quel ordre)

> Principe : **ungate + unifier (le cerveau) > nouvelles surfaces. Un flow fini > trois studios à 60%.**

1. **Phase 0 — Baseline + AUDIT SANDBOX/EGRESS** (read-only). [✅ TERMINÉE 2026-06-05 — verdict NO-GO egress, cf `docs/AUDIT_SANDBOX_EGRESS_2026-06-05.md`. Confirme : le hardening (étape 7) reste **non trivial** (egress-PINNED allowlist, PAS network=none, car l'agent a besoin de l'API LLM) et **hard-bloque l'étape 9**, mais **ne bloque PAS l'étape 2 (cerveau)**.]
2. **LE CERVEAU** — routeur LLM (experts, pas modes) + réutiliser la gateway/policy existante + **fix approve-plan 501**. (= Phases 2+4 du plan GPT, fusionnées, sur l'existant.)
   - **[PR#1 ✅ LIVRÉE 2026-06-05, commit `e13ea1d`, branche]** routeur LLM derrière flag `brain.router.enabled` (OFF défaut, réversible) : `council/brain_router.ts` (`parseBrainDecision` pur tolérant output LLM untrusted + réutilise driver Claude CLI Max via `resolveDriver`, injectable pour tests) + `council/brain_config.ts` + branchement `router/route_and_run.ts` (flag-gate + fallback keyword + **filet sécu : tout `act` sous le cerveau exige approbation, non auto-exécuté** — mitigation intérimaire du trou egress, events `routing.classified`/`routing.requires_approval`). Revue adversariale 2-IA → 1 CRITICAL (catch laissait passer un act ungated) fixé + testé. 29 tests cerveau, `npm test` 30/30, typecheck 0. **Rider appliqué en code, pas qu'en prompt.**
   - **[PR#2 ✅ LIVRÉE, commit `35aa545`]** réveil `expert_profiles` : `buildExpertLens(decision)` injecte les systemPrompts des experts choisis dans `AskRequest.system` du fan-out council (`orchestrator.ts` mode boby). Flag OFF ⇒ inchangé. Revue : 0 CRITICAL, invariant flag-OFF byte-identique, invariant statique ASI01 verrouillé.
   - **[PR#3 ✅ LIVRÉE, commits `7170e38`+`3c9e399`]** fix 501 approve-plan + cycle approve→resume via `human_confirm` (HMAC). Flag `engine.plan_approval.enabled` OFF : runEngine PAUSE après le plan (`awaiting_plan_approval` + pending_confirm signé), `approve-plan` décide (fail-closed deny par défaut) puis relance l'exécution. Double revue adversariale Claude (3 CRITICAL fixés : HMAC verify, ASI01 re-scan resume, fail-closed) **+ cross-review Codex CLI** (3 HIGH + 2 MEDIUM fixés : fail-closed sans-plan, binding run_id, gate engine.enabled avant consommation, confirm expiré→error). 8 tests, engine 54/54.
   - **Reste cerveau (PR suivantes) :** ~~tools-dans-chat (`buildAgencySection` ← `decision.tools`)~~ **[✅ LIVRÉ 2026-06-05, commit `0f9b936`]** ; ~~appel CLI dédié non-agentique (éviter le suffixe `[Instruction]` du flatten)~~ **[✅ LIVRÉ 2026-06-06, commits `e252461`+`a632f91`]** : `flattenMessagesForCli(msgs,{agentic})` omet le suffixe si `agentic=false` ; `complete()` branche sur `tools.length>0` → non-agentique = `claude -p` texte pur SANS plomberie MCP mais GARDE `--disallowedTools`+`--permission-mode default` (audit Codex AVANT, MEDIUM). Boucle agentique inchangée (seul appelant tools=[] = routeur). Audit Codex AVANT 'sain' + APRÈS 0 CRITICAL/HIGH/MEDIUM. typecheck 0, suite 30/30, e2e réel routeBrain→JSON risk=high propre 12,9s. ; golden-live du routing ; **streaming live de l'exécution post-approve** (REST bloquant aujourd'hui). ~~durcir `getMasterKey`~~ **[✅ LIVRÉ 2026-06-05, commit `d4ea876`]** : `human_confirm` délègue au résolveur canonique `getGatewayMasterKey()` de `credentials.ts` (env-first → prod refuse DB → dev/test DB) ; `plan_approval.test.ts` durci (BOBY_DB_PATH + clé env, plus de `setSetting`). Cross-review Codex GREEN. **Découverte infra liée** : prod tourne `NODE_ENV` absent + `BOBY_GATEWAY_KEY` absent → master key DB-fallback ; fix pleinement protecteur seulement après action Doppler/systemd Bibi (cf CDC session 5-juin suite).
3. **UNE surface « Mission » minimale dans l'UI LEGACY**. **[CORE ✅ LIVRÉ, commit `54da1b8`]** onglet 🏗️ Moteur (NavDock) + `EngineRunsPanel` : liste les missions de la conversation, status/phase/patch, et **boutons Approuver/Refuser du plan** (→ `approve-plan` PR#3). Auto-contenu (polling). tsc 0 + vite build OK + test:web 6/6. **NON vérifié runtime/visuel** (pas de tests composant React) → check écran Bibi. **Reste (suivi)** : create+launch depuis le Composer ; events `engine.phase`/`routing.*` live DANS le panneau ; streaming exécution post-approve. **Audit Codex global de la session 5-juin = GREEN** (0 CRITICAL/HIGH, 3 MEDIUM fixés `3aaa976`) → fondations validées pour construire dessus.
4. **+ Outils dans le chat** (`runConnector` reçoit les tool-specs).
5. **Evals RÉELLES** (`evals/boby_core_0`) comme **gate dur** avant d'élargir l'autonomie. Stop au `make test` qui skip silencieusement.
6. **Câbler deep-search** comme **outil** (`deep_search.query`) dans le flux existant — pas un onglet.
7. **Phase SANDBOX HARDENING** (egress-pinned, nftables/E2B durci, testé) — **avant toute autonomie write élargie**.
8. **Cyber Audit (défensif)** = un **type de mission** (Semgrep/Gitleaks/Trivy/Syft/Grype sur repo local), pas un studio. Cf design `docs/briefs/PR-AUDIT-WEB-UI.md`.
9. **Autonomy Console** (liberté contrôlée : read/scan/patch-sandbox ON ; deploy/cyber-actif/model-prod OFF) — **après** sandbox prouvé + evals.
10. **Cleanup** (V3 mock, confidence_voting, war_machine, connecteurs commentés, routes doublons) + maj README/ARCHITECTURE/inventaire.
- **HORS v1 (track séparé, plus tard) : Training/Fine-Tune Studio complet.** (Le routeur-distillation suffit pour v1.)

---

## 7. Règles non-négociables (du brief GPT, retenues)

Jamais sur `main` ; branche dédiée. Zéro secret commité. Pas de nouvel endpoint
dangereux sans auth/gate. **war_machine jamais exposé comme outil offensif libre.**
Cyber = **défensif uniquement**, cible autorisée (preuve de propriété/allowlist).
Toute action dangereuse → **approval humain**. Toute action tool → **audit-chain**.
Toute capacité → tests + doc. Pas de fausse UI. Claude=archi/review/orchestration,
Codex=patches ciblés petits (no main, +tests). Bibi valide avant merge/deploy.
Workflow 7 points avant « done » (pre-commit/gitleaks/semgrep/make test/cross-review/gitsign/conv+trailer).

---

## 8. Réutiliser, NE PAS réinventer (point Grok, vérifié)

À FINIR (existe déjà), pas à reconstruire :
- `src/server/mcp/gateway/policy.ts` + `human_confirm` + checkpoints workflows → base de la gateway unifiée.
- `runAgenticLoop` (dans engine) + `run_engine.ts` (plan→execute→verify→patch) → le moteur de mission existe.
- E2B / `docker-sandbox` / `workspace-sandbox` / `git_sandbox` → base du sandbox (manque l'egress).
- `route_and_run.ts` → point d'accroche du routeur.
- Audit hash-chain JSONL → réutiliser, pas de SQLite neuf.

---

## 9. État Phase 0 (au moment du handoff)

- ✅ Branche `feature/boby-v1-controlled-autonomy` créée.
- ✅ `npm run check` → **EXIT 0**. `npm test` → **30/30 dossiers**.
- ✅ `make test` filtre : ne lance que `*.test.ts` (scripts/test-all.mjs:45) — les `tests/` ne sont pas pris (à traiter en Phase Evals).
- ✅ **Audit sandbox/egress TERMINÉ** → `docs/AUDIT_SANDBOX_EGRESS_2026-06-05.md`. Verdict NO-GO (détail §2 ci-dessus). Phase 0 close.

---

## 10. Prochain pas (nouvelle conv)

1. ~~Finir Phase 0 : auditer l'état réel du sandbox/egress~~ **✅ FAIT** (`docs/AUDIT_SANDBOX_EGRESS_2026-06-05.md`, verdict NO-GO egress).
2. **Arbitrage Bibi** (nouvelle info de l'audit) : le path d'autonomie est LIVE sur l'hôte egress-plein. Option A = enchaîner **LE CERVEAU** (n'élargit pas l'autonomie write, fait passer plus de tool-calls par le gateway gouvernant ; hardening = étape 7). Option B = insérer une containment egress intérimaire d'abord. **Reco : A** (cerveau), en gardant l'étape 9 hard-bloquée jusqu'au hardening egress-pinné.
3. **LE CERVEAU** (étape 2) : routeur LLM Claude-Max + réutiliser policy.ts + fix 501. Petites PR, vérifiées, Bibi valide.

---

## Fichiers clés (refs vérifiées cette session)

- `src/server/council/intent_router.ts` (toy à remplacer) · `src/server/router/route_and_run.ts` (accroche)
- `src/server/connectors/prompt.ts` / expert_profiles (personas morts à réveiller)
- `src/server/engine/routes.ts:80` (501) · `src/server/engine/run_engine.ts` · `src/server/agentic/loop.ts` · `*/config.ts` (flags)
- `src/server/mcp/gateway/policy.ts` + human_confirm (gateway existante)
- `src/server/orchestrator.ts:~695` (runDebate — injecter tools + routage experts)
- `src/web/App.tsx` (UI legacy fonctionnelle) · `AgenticRunsPanel.tsx` (liste/approuve, pas créer)
- Docs : `docs/INVENTAIRE_BOBY_2026-06-05.md/.pdf`, `docs/briefs/PR-AUDIT-WEB-UI.md`, `docs/CDC_BOBY.md`

---
*Handoff écrit par Claude le 2026-06-05. Consensus 4-IA (audit) + 4-IA (critique plan GPT). Zéro invention : tout vérifié code + service.*
