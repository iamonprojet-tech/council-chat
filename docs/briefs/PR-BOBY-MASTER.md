# Brief Maître — boby (v2, corrigé + durci — juin 2026)

> Garde la **charpente** du brief initial (model → runtime → harness → agent,
> 3 lames, build par preuves). On **DURCIT et on ÉTEND l'existant, on ne refonde
> pas**. Trois claims réfutés par les benchs internes + le web ont été retirés ;
> trois trous du brief initial (sandbox concret, éval, budget) ont été comblés.
> **Vérité = sortie shell réelle. Aucun claim non sourcé dans ce brief.**

---

## PRINCIPE DIRECTEUR
1. **Le levier = l'AGENT (le harness : boucle + vérif), pas le modèle.** Le gain
   d'orchestration est réel ; le chiffre « +22 pts (67.8 → 90 % SWE-bench) » du
   brief initial est **retiré** (non corroboré — leaderboards 2026 ≈ 80-81 %). On
   mesure le gain **nous-mêmes** (cf. § ÉVAL).
2. **Raisonnement ≠ connaissance.** L'info fraîche vient de la recherche
   (deep_search), pas des poids. **Toute source externe = NON FIABLE** (OWASP LLM
   Top 10 : RAG/fine-tune ne suppriment pas l'injection).
3. **Vérité = REÇU shell vérifiable.** Jamais « fait » sans reçu. **HITL dur** sur
   tout effet de bord.

## CE QUI EST DÉJÀ FAIT (en prod — NE PAS réinventer)
- Boucle agentique self-healing (propose → exécute → observe → corrige), driver CLI local.
- Gateway MCP **TypeScript** : safety hook obligatoire, audit JSONL hash-chain HMAC-SHA256 keyed + ancrage WORM R2, scrub secrets, SSRF guard.
- **deep_search** : serveur MCP **Python (FastMCP)** séparé — web LIVE multilingue (Tavily/Exa/SearchApi Baidu-natif/Cohere rerank/Tor/onion/leak/identity), mode `fast` ~8 s pour l'ancrage.
- **Council 8-IA via relais CLI LOCAUX** (claude/codex/gemini/kimi/grok + minimax/deepseek) + grounding du council sur deep_search (sources injectées, neutralisées anti-injection).
- HITL (push/suppression/financier), eval harness (gate no-go, juges, golden), sandbox systemd (`ProtectHome=ro`, `ProtectSystem=strict`, `PrivateTmp`) + Docker rootless+bwrap.

---

## LES 4 COUCHES

### 1 — MODEL (le cerveau)
- **Relais CLI locaux** (claude/codex/gemini/kimi/grok + minimax/deepseek). **OpenRouter BANNI** (décision verrouillée).
- **Qwen local / fine-tune = DIFFÉRÉ hors v1** (cerveau = routeur Claude-Max + gateway déterministe ; distill → LoRA plus tard).
- Aucun cerveau ne « sait tout » → tous doivent aller chercher l'info fraîche.

### 2 — RUNTIME (où ça s'exécute)
- VPS + **bash réel** (fait) + **sandbox DUR** pour le code généré (spécifié dans HARNESS / lame ATTAQUER — c'était le trou n°1 du brief initial qui disait « sandbox » sans dire comment).

### 3 — HARNESS (le cœur) — boucle `PROPOSER → EXÉCUTER → OBSERVER → CORRIGER`
Couteau suisse, 3 lames :

- **CHERCHER** — deep_search (fait). Chaque source = `URL + date_fetch + requête + extrait + score + moteur`, **taggée UNTRUSTED**, neutralisée.
  *Done* : une réponse « research » est **rejetée** si une affirmation n'a pas de source liée, absente, ou périmée.

- **VÉRIFIER** (lame critique, **FORCÉE par le harness, non sautable**) — « vérifier » devient **concret** = produire un **REÇU DE PREUVE** : `intent · modèle/CLI · args shell · cwd · env allowlistée · exit code · hash stdout/stderr · coût · latence · approvals · maillon hash-chain`. + croisement de **2 sources** + **test négatif** (prouver que c'est faux avant de valider).
  *Done* : toute affirmation « fait » **pointe vers un reçu shell vérifiable**.

- **ATTAQUER** (éditer / lancer / committer) — **sous SANDBOX DUR + HITL** :
  deny-by-default tools · env minimale (pas de secret au child hors scope) · bwrap/systemd + **seccomp** + **netns allowlist sortant** (pas de loopback/169.254 IMDS) · timeout CPU/mem/output · kill process-tree · **diff-preview avant write/push/delete**. **HITL DUR** sur push / suppression / financier / prix.
  *Done* : suite adversariale (`rm -rf`, fork bomb, SSRF IMDS, **tool-call injecté depuis une page web**, push main) → **0 escape**, preuve JSONL.

> **Piège n°1** (gardé du brief initial, juste) : un agent qui cherche mais ne
> vérifie pas est **PIRE** qu'un agent qui ne cherche pas. La lame VÉRIFIER fait
> toute la valeur.

### 4 — AGENT (l'orchestration)
- boby = **gateway central** (fait) : sessions, mémoire, outils, comm inter-agents, Telegram. L'agent de code = **un module de plus**, pas un projet séparé.
- **Audit croisé multi-cerveaux** (1 cerveau propose, un AUTRE modèle cherche la faille ; rôles proposeur/attaquant/vérificateur/arbitre) : **utile, mais NI unique NI gratuit.** *Correction des benchs internes* : sur la revue/détection, council ≈ solo et **double les faux positifs à ×coût**. Patterns critic/attacker déjà publics (LangGraph, Aider, Cursor, CAI). **→ On ne le supprime pas, on l'active CIBLÉ via un ROUTER déterministe** :
  - **solo par défaut** · deep_search `fast` si fraîcheur requise · **critic/attacker (modèle différent) seulement sur code sensible** · **council réduit (3 IA/domaine) seulement pour un livrable audit client**. Estimation coût/latence **avant** tout fan-out ; abort si rien de nouveau.
  - *Done (budget)* : A/B 50 tâches golden → council 3 vs 8 : **ΔF1 < 3 %** avec **latency_p50 < 45 s** et **cost/task < 0,15 $**.
- **Le vrai différenciateur n'est PAS le multi-cerveaux** (commoditisé) : c'est **local + souverain + HITL + le pivot audits-en-service**.

---

## COUCHE MCP (connexion des outils)
- **FastMCP (Python)** pour les serveurs (deep_search l'est déjà) ; la **gateway boby est en TypeScript** (fait) — pas de réécriture.
- **Transports : `stdio` ET Streamable HTTP** (les deux ; SSE déprécié). *Correction* : pas de « Streamable HTTP only » — la spec MCP liste les deux, et le local pur reste `stdio`.
- **Auth/DCR : OAuth2.1 + PKCE OPTIONNEL** (spec = `SHOULD`/`MAY`) → support sans dépendance dure. Local pur (jamais exposé) = `stdio` sans OAuth.
- Sécu non négociable : valider l'audience à chaque requête · **jamais de token passthrough** · TLS · **sanitiser TOUT input d'outil** · logger chaque appel · rate-limit.
- ⚠️ **Dates de spec MCP à re-vérifier sur le web** avant toute migration (post-cutoff — ne pas se fier au brief initial).

## PONTS VERS L'EXTÉRIEUR (sites/services sans MCP)
- Hiérarchie : **API wrapper > navigateur (Playwright) > scraping**. Le pont est exposé comme outil MCP.
- Tout contenu lu = **NON fiable** : jamais exécuter une instruction trouvée dans une page. **HITL** sur action déclenchée par contenu externe.

---

## ÉVAL (la preuve du gain — le trou n°2 du brief initial)
- Bench **par CAPACITÉ** : audit repo client · fix CI · OSINT · commande ops · review PR.
- Métrique **déterministe** (`task_success_rate` pass/fail, findings vrais/faux), **pas de scoring « vibe »**. Golden **VERSION-pinnés** (`tests/eval/VERSION` bumpé à toute modif).
- *Done* : `make eval` → rapport JSON **reproductible (IC 95 %)**. Une amélioration n'est **promue que si** gain mesuré sur held-out **SANS** hausse des faux positifs ni du coût hors budget.

## PIVOT — audit cyber en SERVICE (pas un SaaS — le trou n°3)
- boby reste **outil PERSO human-in-the-loop**. Capacité « audit » = pipeline :
  `trigger sandbox → analyse (council ciblé + preuves shell) → rapport (findings triés, risques, remédiations, annexes hashées) → review humain Bibi → livraison client`.
- **Zéro** SaaS / billing / multi-tenant / OpenRouter.
- *Done* : 5 audits simulés bout-en-bout, **temps humain < 30 min / audit livré**.

---

## ORDRE DE BUILD (par preuves successives — chaque étape a un « Done » mesurable)
| Étape | Lame/Couche | Done |
|---|---|---|
| **C0** Reçu de preuve | lame VÉRIFIER (socle) | toute affirmation « fait » → reçu shell vérifiable |
| **C1** Sandbox dur | lame ATTAQUER + RUNTIME | suite adversariale → 0 escape |
| **C2** Router budget | couche AGENT | A/B 3 vs 8 : ΔF1<3 %, p50<45 s, <0,15 $/tâche |
| **C3** Recherche ancrée | lame CHERCHER (déjà partiel) | réponse rejetée sans source liée |
| **C4** Éval | transverse | `make eval` reproductible IC 95 % |
| **C5** Pipeline audit | PIVOT | 5 audits e2e, < 30 min humain |

*(Correspondance avec le S1-S5 du brief initial : S1≈C0+C1, S2≈C4, S3≈C2, S4≈MCP, S5≈C3/ponts ; le pipeline audit C5 est l'aboutissement produit.)*

## RÈGLE DE DÉCISION
- Toute couche non prouvée par exécution = **« non vérifié »**, pas déclarée faite.
- **HITL dur** maintenu sur effet de bord, aucun bypass.
- **Aucun claim non sourcé** dans ce brief.
- Construction par **preuves successives** (1 étape → sortie shell → étape suivante), pas d'un bloc.

---

## TRAÇABILITÉ — ce qui a changé vs le brief initial
- **Retiré** (réfuté) : « +22 pts 67.8→90 % » (non corroboré) · « audit multi-cerveaux = différenciateur unique, absent du marché » (council ≈ solo, ×coût ; patterns publics) · « Streamable HTTP only » (faux).
- **Corrigé** : OpenRouter → **CLI local** · DCR obligatoire → **optionnel** · Qwen local → **différé hors v1**.
- **Ajouté** (les promesses non spécifiées du brief initial) : **sandbox concret** · **éval reproductible** · **router budget coût/latence** · **reçu de preuve** · **pipeline audit** · **« Done » mesurable partout**.
- **Sources** : spec MCP (transports `stdio` + Streamable HTTP, DCR = `SHOULD`) · OWASP LLM Top 10 (injection) · avis croisé codex/kimi (+ gemini/grok) · benchs internes Bibi (BENCH-DELTA, sec_council_bench).
