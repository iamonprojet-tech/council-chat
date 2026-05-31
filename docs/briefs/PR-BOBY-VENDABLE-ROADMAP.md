# BOBY — Roadmap "vendable + qui marque" (synthèse 4-IA + vérif code)

> Source : challenge externe GPT + Kimi + Gemini + Claude(Opus 4.8) sur le CDC,
> **vérifié dans le code** (workflow 4-agents, 31-mai-2026). Ne garde que le
> viable. Juge = Claude Code avec ground-truth. À reprendre dans la prochaine conv.

---

## 0. THÈSE (l'identité défendable de boby)

Pas "un agent de plus". Pas "OS IA multi-domaine" (trop large). Pas "council 10 IA"
(coûteux + non prouvé). L'identité unique que **personne** ne combine :

**AUTONOMIE GOUVERNÉE** — l'agent que tu *supervises*, qui *prouve* chaque action
réelle, sur *tes propres outils*, sans que ton code/tes données quittent ton périmètre.

Accroche : **« Les autres agents te demandent de leur faire confiance. boby te demande
d'approuver — et te prouve ce qu'il a fait. »**

Wedge : transformer une tâche en **changement audité, relu, testé en isolation**, sur
des outils privés — pour ceux qui *ne peuvent pas légalement* utiliser un agent cloud
(défense, fintech, santé, secteur public, souveraineté EU, cabinets sécu).

---

## 0bis. PRINCIPE D'ORGANISATION — DUAL-TRACK (décision Bibi 31-mai)

On ne tue pas, on **scope** : ce qui est non-vendable reste en PERSO, hors de la version PRODUIT.

| | **Perso (Bibi)** | **Produit (vendable)** |
|---|---|---|
| Council | jusqu'à 10 IA, expériences | **trio + escalade débat** |
| Connecteurs | **Composio self-host** | **connecteurs directs first-party** |
| Classroom/fine-tune | ✅ **gardé** (labo + données d'usage) | ❌ exclu |
| Modèles | CLI/Max (gratuit) | BYOK metered API |
| Scope | multi-domaine ok | wedge code + automation |

## 1. CE QU'ON SORT DE LA VERSION PRODUIT (consensus 4 critiques)

- **Multi-domaine** first-class → refocus wedge (reste perso).
- **Council 10 par défaut** → REMPLACÉ par **trio de rôles + escalade** (voir ci-dessous).
- **Classroom / fine-tune** → **perso uniquement, exclu du produit** (pas "tué").
- **"boby améliore boby" / self-evolving** → différé fort (risque max, valeur court-terme min).
- **"+30 pts ASI01" comme argument** → retiré jusqu'à un vrai chiffre externe (voir 2.5).
- **CLI/Max comme socle commercial** → invendable. Perso = CLI/Max ; **produit = BYOK metered**.
- **Marketplace en largeur** → profondeur sur 6-8 connecteurs fiables d'abord.
- **Daemon proactif qui agit** → reste propose-only (déjà le cas).

### Remplacement du council 10 → TRIO DE RÔLES + ESCALADE
- **Planner** = top raisonnement (Claude Opus / GPT-5-class).
- **Coder/Executor** = rapide + fort code + cheap (Claude Sonnet / Codex), tient la boucle.
- **Verifier** = **modèle d'une AUTRE famille** que le planner (Claude→Gemini/GPT) → casse la
  revue corrélée (2.3) par une vraie indépendance de lignée.
- **Débat multi-IA = TIER d'escalade** (pas le défaut) : déclenché si enjeu fort / ambigu /
  sensible sécu / verifier contredit coder. + **routeur solo|trio|débat** avec **budget
  tokens & itérations par tâche** (le "downgrade intelligent" manquant).

## CE QU'ON GARDE (le vrai moat — Gemini avait tort de couper l'audit)

- Pipeline **plan → exécution → VERIFY(isolé) → revue(indépendante) → gate humain**.
- **Audit tamper-evident (hash-chain)** = l'argument conformité du marché régulé. **GARDE.**
- `requires_confirm` (gate humain) = ton vrai garde-fou. **GARDE.**
- Multi-modèle **en opt-in** + revue **décorrélée**.

---

## 2. PHASE 0 — Crédibilité & trous LIVE (AVANT tout pitch)

Failles **vérifiées dans le code**. À fermer avant de re-dire "souverain"/"supérieur".

- **2.1 🔴 Scanner les SORTIES d'outils contre l'injection indirecte.** [VÉRIFIÉ : trou live]
  ASI01 scanne le message initial + les *arguments* d'outils + le goal/plan, mais **jamais
  les résultats** (`orchestrator.ts:253-262` réinjecte GitHub/Gmail/Tavily au LLM sans
  `detectAsi01`). Gmail/GitHub/web sont connectés → un email/issue/page piégé pilote l'agent
  **aujourd'hui**. Fix : passer chaque résultat d'outil par ASI01 (et un détecteur d'injection)
  avant de le renvoyer au LLM + cas d'éval "payload dans une réponse d'outil". **→ #1 priorité.**
- **2.2 🔴 Isoler l'exécution.** Le moteur + l'étape verify (`npm test`) tournent sur l'HÔTE.
  Fix : conteneur jetable (Docker rootless déjà là) ou E2B pour exec/tests. Day-1, pas roadmap.
- **2.3 🟠 Pool de revue disjoint du pool de plan.** [VÉRIFIÉ : partiellement corrélé]
  Revue hardcodée `[claude, codex]` = souvent identique au plan. Fix : forcer un reviewer
  d'un pool disjoint (ou un oracle/humain) pour casser les angles morts communs.
- **2.4 🔴 Sortir GitHub/Gmail de Composio managé.** [VÉRIFIÉ : `backend.composio.dev` cloud]
  Les tokens OAuth sont chez Composio → "souverain" faux là où ça compte. Remplacement DUAL :
  - **Perso/court terme** : **Composio self-hosted** (`localhost:3000`, ta DB/Redis) — même
    protocole MCP, migration mini, tokens rapatriés sur le VPS.
  - **Produit/régulé** : **connecteurs directs first-party, zéro broker** — GitHub via **GitHub
    App** (ou PAT fine-grained, token en Doppler/keychain) ; Gmail/Google via **OAuth propre**
    (ton client_id/secret + refresh token local) ou **service account Workspace** (delegation).
    Seule voie où "souverain" tient face à un RSSI (un broker, même self-host, sera recalé).
- **2.5 🔴 Un VRAI chiffre de succès externe.** [VÉRIFIÉ : "+30 pts" jamais mesuré, baseline=mock]
  Faire tourner boby sur un set NEUTRE (SWE-bench ou tâches tierces) → taux de succès réel,
  coût/tâche, latence/tâche. Sans ça, "council supérieur" se démonte en due diligence. C'est
  aussi un **asset de vente** (le seul chiffre qu'un acheteur croit).

---

## 3. PHASE 1 — Fondations vendables

- **3.1 Refocus scope sur le wedge** (code + automation privée + livrables vérifiés).
  Tout le reste = via connecteurs, pas first-class.
- **3.2 Council → trio par défaut** (planner / coder-rapide / verifier-sécu). Débat 10-IA
  en opt-in tâches coûteuses/ambiguës. Règle coût + latence.
- **3.3 BYOK metered** : chemin API facturée au token pour le produit (≠ CLI/Max perso).
- **3.4 UX d'approbation pour non-technicien** [Kimi] : "voici la tâche → le plan → les
  RISQUES en clair → le diff résumé en langage humain → approuver/refuser". C'est aussi un
  **différenciateur mémorable** (autonomie qu'un non-dev peut superviser).
- **3.5 Permission-engine comme CŒUR** [GPT — meilleure idée] : penser boby =
  *permission engine + audit engine + execution engine + model router*, pas
  *council + outils + safety autour*. + **séparation de rôles** (owner / requester /
  reviewer / executor-sandbox / tool-account / deploy) même en mono-instance.
- **3.6 Décision SQLite → Postgres** [Gemini — catch technique] AVANT le swarm parallèle :
  `node:sqlite` est synchrone → écritures concurrentes massives = blocage event-loop.

---

## 4. PHASE 2 — Parité concurrents (les manques comblés)

| Gap | Inspiré de | Action |
|-----|-----------|--------|
| **4.1 Boucle auto-fix (itère jusqu'au vert)** | Devin | Recâbler verify→fix→re-test (tu as ~80% : verify + self-heal existent). **Plus gros levier / plus petit effort.** |
| **4.2 RAG documentaire** | OpenWebUI, AnythingLLM | Uploader docs → embeddings → Q&A + citations (tu n'as que FTS5 mots-clés). |
| **4.3 Aperçu + deploy du livrable** | Replit, Manus | build→preview→deploy (`jobs/deploy.ts` existe, pas câblé au moteur). Le "wow". |
| **4.4 Profondeur connecteurs** | tous | 6-8 connecteurs *fiables* (GitHub, Google WS, Slack, FS, browser, deploy, secrets, CI) plutôt que 16 "wired". |
| **4.5 Observabilité / replay des runs** | LangGraph | UI run-graph + rejouable + step-debug. |

## 5. PHASE 3 — Scale & marque

- **5.1 Essaim d'agents parallèles** sur sous-tâches décomposées (après 3.6). L'effet levier
  multi-IA appliqué à l'EXÉCUTION, pas juste à la réponse.
- **5.2 Packaging open-core on-premise** : image "Boby Enterprise" (council, connecteurs
  hors-ligne certifiés, ASI01, audit) — pas de SaaS multi-tenant frontal.
- **5.3 GTM niche régulée** : défense / fintech / santé / public / cabinets sécu. Prix
  ultra-premium licence on-prem annuelle (5 chiffres) + support, BYOK/compute.
- **5.4 La marque "autonomie gouvernée"** : tout le marketing autour de la preuve + le contrôle
  humain + la souveraineté RÉELLE (post-2.4).

---

## ORDRE D'ATTAQUE (mon arbitrage de juge)

1. **2.1 scan sorties d'outils** (faille active, scopé, codable maintenant).
2. **2.2 isolation exécution**.
3. **4.1 boucle auto-fix** (gros levier, presque là).
4. **2.3 revue décorrélée** + **2.4 sortir de Composio managé**.
5. **2.5 benchmark externe** (le chiffre qui rend tout le reste crédible).
6. Puis Phase 1 (wedge, trio, permission-engine, UX approbation) → Phase 2 → Phase 3.

## 6. AJOUTS DU TOUR DE TABLE COMPLÉTUDE (ce que les 4 critiques + moi avions raté)

Sweep code 5-agents sur les dimensions non couvertes (les critiques n'avaient que le résumé).
Vérifié fichier:ligne. Triés signal/bruit.

### 6.A — À REMONTER EN PHASE 0 (trous réels, certains LIVE)
- **6.A.1 🔴 Aucun plafond de COÛT au runtime.** [VÉRIFIÉ : seul `media` a des caps]
  Le moteur ET le council n'ont PAS de budget $/tokens dur ni de kill-switch coût. `maxIterations=8`
  borne les *itérations* (pas le $). Un débat/loop peut brûler de l'argent sans stop. Fix : token
  accounting réel (`usage.input/output_tokens`) + table `cost_events` + cap $/tâche & $/jour +
  kill-switch. **Double usage** : c'est AUSSI le différenciateur "transparence des coûts" (6.B.2).
- **6.A.2 🔴 L'apply d'un patch ne scanne PAS le diff (injection indirecte → exécutée).** [`apply.ts` sans detectAsi01]
  Chaîne d'attaque complète : email/issue piégé → l'agent écrit un diff malveillant → tu approuves
  (illisible à 500 lignes) → appliqué. `git apply --check` ne valide que le format. Fix : `detectAsi01`
  sur `diff_text` à l'apply + tests "diff empoisonné". **Extension directe de 2.1.**
- **6.A.3 🟠 Le verdict council BLOCK n'EMPÊCHE PAS l'apply** (seul l'UI affiche un badge). [`apply.ts` ne lit pas le verdict]
  La "double action humaine" repose uniquement sur l'UX, pas sur le serveur. Fix : refuser l'apply si
  dernier verdict=BLOCK (ou override explicite + audité).
- **6.A.4 🔴 Backup off-site OPTIONNEL et silencieux → perte totale possible.** [`backup.sh:107` skip muet si pas de R2]
  Par défaut, backup local sur le MÊME VPS. Disk fail/wipe = perte conversations+projets+audit. Fix :
  R2 obligatoire (exit≠0 sinon) + restore TESTÉ avec vérif HMAC + alerte si backup >24h manquant.
- **6.A.5 🟠 Vérifier que le hash-chain est VRAIMENT tamper-evident.** [un agent doute du binding HMAC + pas de vérif au restore]
  Je VENDS l'audit comme moat conformité (§0bis) — donc il DOIT être HMAC(prev+data) vérifié au boot/restore.
  Si c'est juste un SHA append-only, le moat est surévalué. **Vérifier avant de re-pitcher "auditable".**

### 6.B — PRODUIT / VENDABLE (manques de la roadmap)
- **6.B.1 🔴 Install 1-commande / onboarding** (8+ CLI à installer manuellement aujourd'hui → tue l'adoption, cf. Gemini).
- **6.B.2 🔴 Transparence des coûts comme FEATURE** (estimation avant approbation, €/tâche, alertes) → retourne la "crise de facturation" du marché en avantage.
- **6.B.3 🔴 Workflows planifiés/déclenchés** (cron, webhook GitHub/Slack/email) — table-stakes automation ; boby est one-shot.
- **6.B.4 🔴 Rollback/undo d'un changement appliqué** (snapshot pré-état → revert 1-clic) — feature de confiance.
- **6.B.5 🔴 Incident-response + monitoring/alerting** (l'incident Tailscale = 3 jours de panne silencieuse → preuve du trou) — exigé par le marché régulé.
- **6.B.6 🟡 Templates/recettes** (time-to-value), **rapports de conformité** (SOC2/HIPAA/PCI export), **support/SLA/docs**, **HA/failover** (Phase 3), **collab équipe/RBAC** (multi-tenant Phase 4).

### 6.C — HYGIÈNE / FIABILITÉ (réel mais pas bloquant maintenant)
- Secrets at-rest : keychain Linux = JSON plaintext 0600 ; master-key fallback en settings DB en dev ;
  redact appliqué aux logs mais PAS à la sortie UI/WS (un secret écrit par une IA fuit côté client).
- Mémoire : croissance non bornée, **pas de compaction/oubli** (coût + contexte qui gonfle — Kimi).
- Reliability : recovery orphan patch sur crash, race killTree (cf. incident 682 zombies), timeouts fixes
  20min sans propagation de deadline, shutdown 500ms court.
- **Maintenabilité : `orchestrator.ts` = 1187 lignes monolithiques** (bus factor — Gemini/GPT confirmés).
  Modulariser (TurnRouter / ConnectorInvoker / ModeStrategies) avant d'empiler.
- **VERIFY ≠ correction** (Claude) : sur repo à tests faibles, c'est du théâtre → compléter avec
  tsc+lint+build+smoke comme oracles, et générer des tests quand absents.
- **Plafond du juge LLM** (Claude) : sur tâche dure, escalade HUMAINE si le verifier diverge, pas un juge-LLM de plus.

### 6.D — DOWNWEIGHTÉ (rec d'agents écartées)
- "better-sqlite3 async / worker pool" → non, la vraie réponse = décision Postgres (3.6) ou assumer
  node:sqlite en mono-user. "50+ runs concurrents" ne survient pas en perso.
- HA/multi-tenant/compliance-report/support-SLA = piste PRODUIT-régulé, pas perso-maintenant.

### Ordre d'attaque RÉVISÉ (Phase 0)
1. **2.1 + 6.A.2** scan injection sur sorties d'outils **ET** sur diff à l'apply (même faille, deux points).
2. **6.A.3** BLOCK council = vrai blocage serveur de l'apply.
3. **2.2** isolation exécution.
4. **6.A.1** cost cap + accounting + kill-switch (sécu $ + base du différenciateur 6.B.2).
5. **6.A.4** backup off-site obligatoire + restore testé. **6.A.5** vérifier le hash-chain.
6. **4.1** boucle auto-fix → **2.3** revue décorrélée → **2.4** hors-Composio → **2.5** benchmark externe.

## Garde-fous process (leçon de l'exercice)
- Le council de critiques marche **à condition** que le juge ait le ground-truth code
  (les 4 IA ont halluciné ; seule la vérif a trié). → Toute revue boby doit être
  **indépendante + ancrée dans le code**, jamais auto-déclarative.
- Ne plus jamais publier une métrique non mesurée (cf. "+30 pts"). Chiffre = run réel ou rien.
