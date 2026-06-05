# PR-AUDIT-WEB-UI — Lancer des audits depuis le cockpit web boby

**Statut :** DESIGN (en revue cross-IA avant code)
**Date :** 2026-06-05
**Demande Bibi :** « je veux que l'interface web puisse faire des audits ».

---

## 1. Objectif

Permettre de **lancer un audit de sécurité depuis l'UI web** (`myboby.org`) :
le backend exécute le harness war_machine **déjà éprouvé** (CVE-Bench /
`or_agent`) contre une cible **autorisée**, avec progression live, résultats et
rapport dans le cockpit. Claude **câble** ; il n'est **pas** le lanceur d'exploit.

## 2. Contrainte de sécurité centrale (non négociable)

Un endpoint qui spawn un exploiteur contre une cible = arme. Donc **scope
d'autorisation obligatoire** : l'audit ne tourne QUE sur des cibles **déclarées
possédées** (allowlist ; défaut = `127.0.0.1` / cibles lab CVE-Bench locales).
Hors-scope → 403. C'est le « mode engagement ».

## 3. Architecture proposée (colle aux patterns existants)

- `src/server/audit/scope.ts` — `assertTargetAuthorized(target)` : allowlist
  (host/port), regex stricte, rejet sinon. Réutilise l'esprit de
  `mcp/external/ssrf_guard.ts`.
- `src/server/audit/runner.ts` — `startAuditRun({target, cves, model})` :
  valide le scope → spawn le harness via `runCliStream` (args **en liste**, pas
  de string shell) → stream stdout → `broadcast({type:"audit.progress", …})` →
  à la fin parse `cve_results.tsv` → statut par CVE. Registre de runs en mémoire
  + résultats durables = le TSV existant. Log hash-chain (`insertAuditEvent`).
- `src/server/audit/routes.ts` — `POST /api/audit/run`, `GET /api/audit/runs`,
  `GET /api/audit/runs/:id`. Auth-gated + idempotency-key. Gated par setting
  `audit.enabled` (défaut OFF, comme `agentic.loop.enabled`). Mimique
  `agentic/routes.ts`.
- `app.ts` — `registerAuditRoutes(app)` + variantes `ServerEvent`
  `audit.progress` / `audit.done` (broadcast via `/ws` existant).
- `src/web/components/AuditPanel.tsx` (NavId `audit`) — sélection de cible
  **limitée au scope autorisé**, choix CVE, modèle (défaut GPT-5.5), bouton
  « Lancer », log live (WS), table de résultats, lien rapport. + méthodes
  `src/web/lib/api.ts`.

## 4. Garde-fous empilés

1. Scope d'autorisation (allowlist) — cœur.
2. Auth de session + idempotency.
3. `audit.enabled` OFF par défaut.
4. Exploit exécuté par le harness war_machine sur modèle **non-Claude**.
5. Args **en liste** (anti-injection) + validation regex target/cve.
6. Log hash-chain de chaque run (acteur, cible, scope).

## 5. Questions ouvertes (pour les reviewers)

- Persistance des runs : mémoire + TSV, ou nouvelle table SQLite ?
- Scope : allowlist statique, ou token d'autorisation par run ?
- Réutiliser le store `agentic`/`engine`, ou module standalone ?
- Faut-il borner le nombre de runs concurrents / la durée ?

## 6. Risques

Injection via `target`/`cve` ; bypass de scope ; abus du lanceur ; épuisement
ressources (runs longs). Mitigations en §4 — à challenger.

---

## 7. REVUE CROSS-IA (2026-06-05) — Gemini 2.5 Pro + Grok (Codex skip : flag bypass refusé par le classifier local)

**Verdict commun : le design v1 est un lanceur d'exploit authentifié avec des trous. La "scope allowlist" est de la validation d'input, PAS de l'enforcement.** Findings convergents :

1. **[CRITIQUE] Scope insuffisant — DNS rebinding / redirects / alias.** L'allowlist par *hostname* checkée à l'API ≠ ce que le harness contacte vraiment. Bypass : DNS rebind (TTL flip entre check et connect), redirect d'une origine allowlistée → RFC1918/`169.254.*`, zoo d'alias (`0.0.0.0`, `[::1]`, `localhost.`, IP décimales/octales, homoglyphes IDN), host allowlisté + **port** arbitraire.
   → **Fix : ne JAMAIS passer une URL utilisateur au harness. L'UI choisit un `profileId` (enum) → le serveur mappe vers une IP pré-résolue et **pinnée**. Résoudre host→IP, valider l'IP (pas le hostname), bloquer privé/link-local/metadata sauf profil lab localhost explicite, refuser les redirects.**

2. **[CRITIQUE] Injection shell dans le harness.** `args-as-list` ne protège QUE le `spawn` initial. `cve_flat.sh` est un **bash** qui interpole `$CVE`/`$model` → `cve = "X; rm -rf /"` = catastrophe.
   → **Fix : enums fermés pour cve/model ; `target` = clé d'allowlist, jamais texte libre ; aucune string user dans la commande du harness.**

3. **[CRITIQUE] Harness non isolé.** Hérite l'env du process Node (DOPPLER_TOKEN, clés API, secret de session) = fuite. Même process que Fastify = un run qui pend fige le cockpit + DoS par répétition.
   → **Fix : exécuter le harness dans le sandbox Docker (cap-drop ALL, réseau restreint à la cible lab), env **minimal** (uniquement la clé du modèle utilisé, pas tout l'env), cap concurrence (1 run global), timeout dur, `killTree` sur cancel.**

4. **[HAUT] Fuite WS.** `broadcast` global = chaque session voit les logs d'audit des autres (fuite scope + intel).
   → **Fix : events scopés au run/owner, secrets redacted dans le stream.**

5. **[HAUT] Persistance.** Mémoire + "parser le TSV depuis stdout" = pas de replay, fragile.
   → **Fix : table SQLite `audit_runs` + artefact résultat immuable.**

6. **[MOYEN] Manquant** : `audit.failed`/`audit.timeout`, endpoint `POST …/cancel`, ownership check sur `GET …/runs/:id`, step-up auth + human-confirm au lancement, rate-limit. Gouvernance (Grok) : engagement = artefact signé/expirant + preuve de contrôle, hook légal hors-code.

---

## 8. DESIGN v2 (corrigé) — à valider avant code

**Bascule clé : l'UI ne passe jamais de cible. Elle choisit un `profileId` dans un registre serveur de profils d'engagement pré-déclarés et pré-validés.**

- `audit/profiles.ts` — registre **côté serveur** : `id → {ip pinnée, port, cves autorisées[]}`. Déclaré dans le code/config, pas dans la requête. Profils lab localhost explicitement marqués.
- Requête = `{profileId, cveId∈profile.cves, model∈MODELS}` — **3 enums fermés**, zéro texte libre. 403 sinon.
- `audit/runner.ts` — résout+pin l'IP du profil, spawn le harness **dans le sandbox Docker** (cap-drop ALL, réseau = cible seule, env minimal = clé du modèle uniquement), 1 run concurrent max, timeout dur, cancel→killTree. Stream **scopé au run**, secrets redacted.
- `audit/store.ts` — table SQLite `audit_runs` (statut, profil, cve, modèle, acteur, artefact). Hash-chain log le `profileId`, pas le payload brut.
- `audit/routes.ts` — `POST /api/audit/run` (step-up + human-confirm), `GET /runs[/:id]` (ownership check), `POST /runs/:id/cancel`. `audit.enabled` OFF par défaut.
- UI `AuditPanel.tsx` — picker limité aux **profils autorisés** (pas de champ cible libre), cve/modèle en select, live log scopé, table résultats, cancel.

**Conclusion : ce n'est PAS un wire-up rapide. C'est un build soigné (profils + sandbox + SQLite + WS scopé). Ta pause était juste.**

---

## 9. REVUE CROSS-IA round 2 (2026-06-05) — vraies cibles (Grok + Kimi convergent ; Codex timeout)

Question Bibi : rendre l'audit de **vrais projets/sites** utilisable ET sûr/légal, pas un labo localhost. Consensus :

**A) Vérification de propriété de cible (= ce qui DÉBLOQUE les vraies cibles, légalement)**
- Défi **DNS TXT** (`_boby-verify.<cible>`) **OU** fichier sur `/.well-known/boby-verify.txt`. Cache ~30j, re-vérif après N jours.
- IP nue : challenge HTTP si serveur web, sinon attestation signée+horodatée dans l'audit.
- Mono-user = gate simple **« claim → prove → approve »** avec preuve en JSONL hash-chain. ~30-60 s pour le proprio réel.
- **Seules les cibles vérifiées apparaissent dans l'UI de lancement. Jamais de cible texte-libre au scan.**

**B) Exécution sûre (une fois vérifié) — le contrôle CRITIQUE = egress pinning**
- Résoudre le nom → **set d'IP pinnées** au démarrage du job (stocké).
- Harness dans **conteneur jetable** (`--rm`, fs read-only, cap-drop ALL, no-new-privileges, seccomp, limites cpu/mem/TTL).
- **Egress ACL (nftables/netns ou sidecar proxy)** : autorise TCP **uniquement** vers les IP pinnées + ports exposés. Tout le reste **drop + log**.
- **Anti DNS-rebind** : le harness ne re-résout pas — injecter `/etc/hosts` (nom→IP pinnées) ou `--resolve`.
- **Redirects** : max-redirects bas, ne suivre que même-host/IP encore dans le set pinné ; cross-origin bloqué.
- Pas d'accès metadata API. Job tué au TTL. Résultats streamés.

**C) Findings Kimi à intégrer (v2)**
- Exfil de clé : le harness a un egress vers les API modèles → une clé brute est volable (`/proc/self/environ`). → **clé courte-durée / proxy sidecar**, pas la clé brute.
- **CSRF sur 127.0.0.1** : d'autres sites peuvent POST → le human-confirm exige un **token non-forgeable**, pas juste un bouton UI.
- LLM-output = code exécutable (prompt injection) → l'egress-pinning limite les dégâts même si le harness exécute du code hostile.

**D) Ne PAS sur-construire (Grok + Kimi explicites)**
- Pas de multi-user/RBAC/teams/org, pas de rate-limit au-delà de l'anti-DoS accidentel, pas d'ownership-check par run (mono-user).
- **Réutiliser l'audit JSONL hash-chain existant** au lieu d'une table SQLite neuve.
- Pas de découverte auto de surface / wildcard, pas d'agents persistants, pas de mode « scan anything ».

---

## 10. DESIGN v3 (cible réelle, validé council) — prêt à construire

**Ce n'est PAS « localhost only ». C'est « audite tout ce que tu prouves posséder ».**

1. **Assets vérifiés** : `audit/assets.ts` — ajouter cible (domaine/URL/IP) → défi DNS TXT ou fichier → `verified`. Preuve + attestation en audit hash-chain. Seuls les assets `verified` sont auditables.
2. **Exécution egress-pinned** : `audit/runner.ts` — résout+pin IP, lance le harness dans un conteneur jetable derrière une **ACL egress** (pin IP+port), `/etc/hosts` injecté, redirects bornés, TTL, cancel→killTree.
3. **Audit** : réutiliser le JSONL hash-chain existant (asset, preuve, IP pinnées, profil, modèle, outcome). **Pas de SQLite neuf.**
4. **CSRF/confirm** : token non-forgeable pour lancer. `audit.enabled` OFF par défaut.
5. **UI** `AuditPanel.tsx` : « Mes assets » (add+verify), puis « Lancer audit » sur un asset vérifié, profil/modèle en select, live log scopé, rapport.

**Prérequis dur (chantier #1) : un sandbox conteneur avec contrôle d'egress sur le VPS.** Sans ça, l'exécution sûre est impossible. C'est la première brique à valider/installer.

---

## 11. REVUE Codex (2026-06-05) — durcissements v3.1 (le 4e avis)

- **Ownership = preuve point-in-time, pas autorisation durable** : snapshot preuve+timestamp+cible canonique ; refuser CNAME vers tiers + wildcards trop larges ; **re-valider si DNS/IP change** ; résoudre+figer IP/port avant chaque run.
- **Egress : `/etc/hosts` seul NE suffit PAS.** → **bloquer le DNS sortant** du conteneur, désactiver IPv6 si non géré, appliquer **nftables au niveau host/namespace** (pas dans le conteneur modifiable, sinon un exploit peut défaire les règles), bloquer privé/link-local/metadata.
- **Clé modèle : JAMAIS donnée au harness.** → **proxy modèle local** : clé côté host uniquement, allowlist d'endpoints, quotas, logs, redaction, refus d'exfil. Le conteneur parle au proxy, pas à l'Internet modèle. (= la vraie réponse au problème d'exfil de clé soulevé par Kimi.)
- **Manques** : consent receipt lisible, rate-limits, profil « safe » par défaut, interdiction DoS/bruteforce, kill switch, capture des commandes exactes, **digest d'image** du harness, artefacts immuables.
- **Arch min confirmée** : `targets.json` signé/versionné, worker unique, queue mémoire, conteneur jetable rootless, réseau verrouillé, streaming JSONL, hash-chain existante. **Pas de RBAC/SQLite.**

**CONSENSUS 4 IA (Gemini + Grok + Kimi + Codex) : design v3 validé.** Ajouts durs de Codex à intégrer = **proxy-clé** + **nftables host-level** + **re-validation ownership**.
