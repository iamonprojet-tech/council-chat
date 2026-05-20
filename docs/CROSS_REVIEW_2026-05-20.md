# Cross-Review : 5 PRs ORANGE de la nuit 2026-05-20

**Date** : 2026-05-20 (nuit)
**Auditeurs** : Codex (gpt-5.5) + Gemini 2.5 Pro + auto-relecture Claude Opus 4.7
**Objet** : revue contradictoire des 5 PRs ORANGE en attente validation Bibi

## PRs auditées

| PR | Branche | Thème |
|---|---|---|
| #8 | feature/policy-engine | Policy Engine + Autopilot Levels L0-L4 |
| #9 | safety/council-chat-hardening | Hardening chat council |
| #11 | feature/mcp-scaffolding | MCP scaffolding + security layer |
| #12 | feature/web-search-mcp | DuckDuckGo + Brave Search MCP |
| #13 | feature/perplexity-mcp | Perplexity Sonar API |

## Méthode

- Audit lecture-seule sur branche `feature/perplexity-mcp` (rebase chain inclut #9/#11/#12/#13) + fichiers `src/server/policy/` cherry-pickés depuis #8.
- **Gemini** : `gemini -p` (3 KB de retour synthétique, ~60s)
- **Codex** : `codex exec` sans flags restrictifs (résultat final synthétique, ~3 min). Premier essai avec `--sandbox read-only` est resté bloqué en exploration → fix : exécuter sans sandbox restrictif.
- **Claude (moi)** : compilation + relecture critique.

---

## 🔵 Avis Codex (gpt-5.5)

> Cité tel quel — version condensée. Texte intégral : `/tmp/codex-audit3.txt`.

### `src/server/policy/patterns.ts`

- **Lignes 47-55** : `NEVER_AUTO_TOPICS` rate des sujets auth réels (**`oauth`, `jwt`, `session`, `login`, `permissions`, `rbac`**). Scénario : WO "fix OAuth callback / session cookie" peut ne pas déclencher le "never auto".
- **Lignes 10-24** : chemins sensibles **incomplets** — `.aws/credentials`, `.ssh/config`, `authorized_keys`, `.envrc`, `*.p8`, backslashes Windows. Scénario : modification de secrets cloud non bloquée.

### `src/server/policy/rules.ts`

- **Lignes 13-20 vs commentaire 51** : `woTextBlob` inclut aussi `acceptance_criteria`, mais la règle décrit seulement goal/tasks/constraints. Faux positif bloquant si un critère mentionne "ne pas toucher prod".
- **Lignes 23-25** : seuls `files_to_create` et `files_to_modify` sont contrôlés. Si le WO supporte ailleurs suppressions/renommages/commandes → fichiers sensibles contournent le blocage.

### `src/server/policy/engine.ts` ⚠️ critique

- **Lignes 27-32 et 45-49** : `disabledRuleIds` permet de **désactiver les règles critiques, y compris `block-sensitive-paths`**. Scénario : appelant compromis passe `disabledRuleIds` et obtient auto-approve. **Faille majeure.**
- **Lignes 140-147** : L4 auto-approve avec warnings tolérés, **scope illimité**, tant que risk != high et pas "never auto". Scénario : WO large/risqué mais mal classé `medium` auto-approuvé.

### `src/server/safety/prompt_injection.ts`

- **Lignes 150-152** : une seule occurrence par pattern via `exec`, pas de scan global. Payload long avec plusieurs injections → reporting sous-estimé.
- **Lignes 48-144** : détection purement regex, facilement contournable par obfuscation (`ign0re`, espaces unicode, homoglyphes, base64). Résultat web injecte une consigne masquée non détectée.

### `src/server/safety/message_validation.ts`

- **Lignes 115-120** : `isMessageAcceptable` accepte tout après sanitisation, warnings seulement informatifs. Scénario : URL webhook/base64 exfil flaggés mais **quand même persistés/propagés**.
- **Lignes 90-100** : détection domaine par `includes`. Faux positifs et faux négatifs (`webhook.site.evil.com`, URL encodée, markdown sans http).

### `src/server/mcp/security.ts` ⚠️ critique

- **Lignes 59-79** : allowlist serveur = **autorisation de TOUS ses outils non bloqués, malgré `defaultDisabled`**. Scénario : outil nouveau/cher/dangereux ajouté à un serveur autorisé devient utilisable par défaut. **`defaultDisabled` ne fait rien.**
- **Lignes 81-107 + 112-133** : budgets comptés après succès uniquement et en mémoire. Appels parallèles dépassent quota, redémarrage remet budgets à zéro.
- **Lignes 150-152** : `JSON.stringify(result.content)` peut throw sur objet circulaire. Serveur MCP malveillant casse le pipeline de sanitisation/audit.

### `src/server/mcp/perplexity.ts`

- **Lignes 113-122** : validation runtime plus faible que le schema : pas de limite réelle `query` 2000 si appelé directement, modèle fallback silencieux.
- **Lignes 124-142** : `clearTimeout` absent en cas d'exception avant ligne 142. Timers pendants après abort/erreur réseau.
- **Lignes 157-162** : coût calculé **après** l'appel → budget pré-call dépend d'une estimation externe.

### Verdict global Codex

> - **Approuvés sans fix bloquant** : `prompt_injection.ts`, `message_validation.ts` (uniquement si ces modules restent "flag/log" et non barrière de sécurité).
> - **Fix avant merge** : `engine.ts`, `mcp/security.ts`, `mcp/perplexity.ts`, `patterns.ts`. `rules.ts` à corriger si le schéma WO contient suppressions/renommages/commandes.
> - **Risque #1 pour Bibi** : `mcp/security.ts` autorise implicitement tous les outils d'un serveur allowlisté et compte les budgets après coup/en mémoire. C'est le contournement le plus direct vers appels MCP non prévus, surcoût ou exécution d'outils ajoutés plus tard.

---

## 🟢 Avis Gemini 2.5 Pro

### PR #8 Policy Engine — **🔴 NEEDS-FIX**

- **Bypass regex** : ancres `$` permettent `id_rsa.bak`, `id_rsa.tmp`, `id_rsa.old` qui contiennent la clé privée mais ne matchent pas. Corriger en `/\bid_rsa\b/i`.
- **Confiance aveugle au `risk_level`** : c'est l'IA qui le déclare. Une IA manipulée peut mettre `risk_level: "low"` sur action destructive. Override forcé si fichier sensible touché.
- **Obfuscation sémantique** : `goal: "refacto mineur"` mais `tasks` cache suppression. Pas de vérif goal/files.
- **Fragmentation** : L2 autorise 5 fichiers → 10 WO de 5 fichiers chacun.
- **Faux négatifs** : manquent `wipe`, `destroy`, `purge`, `effacer`.

### PR #9 Safety hardening — **🟢 APPROVE**

- Exfiltration via domaine arbitraire (vercel.app, raccourcisseurs URL) non bloquée
- Fragmentation base64 : seuil 500 chars contournable par 5 messages de 100
- Homoglyphes Unicode (`pгоmpt` cyrillique) bypass les regex
- Faux positif "you are now" (confidence 0.7) — phrase courante anglaise
- Marqueurs structurels manquants : `[INST]`, `### Instruction`, `<|im_start|>`

### PR #11 MCP security layer — **🟢 APPROVE**

- Budgets en mémoire : crash reset les quotas
- Race condition `recordMCPCall` : 2 appels parallèles voient même budget
- `JSON.stringify` sur objet : injection nichée peut survivre

### PR #12 DDG + Brave — **🟢 APPROVE**

- Aucune faille critique
- USER_AGENT identifie boby (info mineure)

### PR #13 Perplexity — **🟢 APPROVE**

- Coût post-appel imprécis : budget peut être dépassé d'un appel
- Manipulation modèle : `sonar-pro` 15× plus cher en output

---

## 🟣 Synthèse Claude Opus 4.7

### Convergences Codex × Gemini

Les **deux** auditeurs identifient indépendamment :

1. **PR #8 = NEEDS-FIX** (filet de sécurité troué)
2. **Budgets MCP en mémoire** (PR #11) = vulnérabilité de robustesse
3. **Coût Perplexity post-appel** (PR #13) = budget mou
4. **Sanitization peut être contournée** par obfuscation (PR #9)

### Findings UNIQUES à Codex (Gemini les a manqués)

🔥 **Les 3 plus graves** :

1. **`disabledRuleIds` désactive `block-sensitive-paths`** dans `engine.ts:27-32` → **un appelant peut neutraliser le filet rouge**. C'est une faille **structurelle**, pas une regex à durcir.
2. **`defaultDisabled` ne fait rien** dans `mcp/security.ts:59-79` → allowlist serveur = tous ses outils. Si on ajoute un outil dangereux à un serveur autorisé, il est utilisable. **Le flag `defaultDisabled: true` sur Perplexity ne le protège pas.**
3. **Sujets auth manquants** : `oauth`, `jwt`, `session`, `login`, `permissions`, `rbac` ne sont pas dans `NEVER_AUTO_TOPICS`. **Énorme gap.**

### Findings UNIQUES à Gemini (Codex les a manqués)

1. **Faux positif "you are now"** à confidence 0.7 — précis et actionnable
2. **Homoglyphes Unicode** — vrai vecteur d'attaque non couvert
3. **Manipulation du modèle Perplexity** (sonar-pro 15× plus cher) — économique

### Findings UNIQUES à Claude (auto-relecture)

1. **`sanitizeMCPResult` ne traite QUE `ok: true`** — un MCP server malveillant peut injecter via `error` (line 158 security.ts). À fixer.
2. **`warn-medium-risk` n'a aucun effet concret** (juste un warning, pas testé dans engine.ts). Le brancher ou le supprimer.
3. **Le compteur de fragmentation** (cross-WO sur fenêtre temporelle) n'existe pas — facilement contournable.

---

## 📋 Recommandations finales pour Bibi

### 🔴 BLOQUANT avant merge — PR #8 (Policy Engine)

| Fix | Effort | Source |
|---|---|---|
| **Empêcher `disabledRuleIds` de désactiver les règles `block-*`** | 10 min | Codex |
| **Override `risk_level = high` si fichier sensible touché** | 10 min | Gemini |
| **Regex `\bid_rsa\b` au lieu de `id_rsa$`** + élargir paths (`.aws/credentials`, `.ssh/config`, `authorized_keys`, `.envrc`, `*.p8`) | 15 min | Gemini + Codex |
| **Ajouter `oauth`, `jwt`, `session`, `login`, `permissions`, `rbac` à `NEVER_AUTO_TOPICS`** | 5 min | Codex |
| **Synonymes suppression** : wipe, destroy, purge, effacer | 5 min | Gemini |
| **Cap scope sur L4** (max 20 fichiers même si "tolérables") | 5 min | Codex |

**Total** : ~50 min de fix. Puis re-test smoke. **Ensuite mergeable.**

### 🟠 BLOQUANT recommandé avant merge — PR #11 (MCP security)

| Fix | Effort | Source |
|---|---|---|
| **`defaultDisabled` doit BLOQUER l'outil même dans serveur allowlisté** | 15 min | Codex |
| **Try/catch autour de `JSON.stringify`** dans sanitize | 5 min | Codex |
| **Sanitize aussi sur `ok: false`** (injection via `error`) | 10 min | Claude |

**Total** : ~30 min.

### 🟠 BLOQUANT recommandé avant merge — PR #13 (Perplexity)

| Fix | Effort | Source |
|---|---|---|
| **Coût MAX pré-appel** : calculer worst-case avec `maxTokens` et bloquer si dépasse budget | 30 min | Gemini + Codex |
| **`clearTimeout` dans le path d'erreur** | 5 min | Codex |
| **Whitelist modèle par projet** (éviter forçage `sonar-pro`) | 15 min | Gemini |

**Total** : ~50 min.

### 🟡 Polish optionnel — PR #9 et PR #12

PR #9 :
- Resserrer "you are now" pour éviter faux positif (10 min)
- `matchAll` au lieu de `exec` pour récup toutes les occurrences (15 min)
- *(homoglyphes Unicode = trop gros pour ce PR, à mettre en backlog Phase 2.5b)*

PR #12 :
- Aucun fix. **Mergeable tel quel.**

---

## 🚦 Ordre de merge recommandé

1. **Fix PR #8 (50 min de patches) → merge PR #8**
2. Merge PR #9 (tel quel, polish ultérieur en backlog)
3. **Fix PR #11 (30 min) → merge PR #11**
4. Merge PR #12 (tel quel)
5. **Fix PR #13 (50 min) → merge PR #13**

**Total fixes obligatoires** : ~2h15 de travail concentré.

**Alternative pragmatique** : Bibi merge PR #9, #12 tel quels (déjà bons), et reporte le merge de #8, #11, #13 à demain matin après les fixes ci-dessus.

---

## Décisions Bibi (à compléter au réveil)

- [ ] PR #8 : 🔴 **NEEDS-FIX** → corriger 6 items (~50 min) avant merge
- [ ] PR #9 : 🟢 **APPROVE** (polish optionnel, mergeable)
- [ ] PR #11 : 🟠 **NEEDS-FIX léger** → corriger 3 items (~30 min) avant merge
- [ ] PR #12 : 🟢 **APPROVE** (mergeable tel quel)
- [ ] PR #13 : 🟠 **NEEDS-FIX léger** → corriger 3 items (~50 min) avant merge

---

## 🧪 Observation méta sur la cross-review

Cette première cross-review boby valide le pattern :

| Auditeur | Force | Faiblesse |
|---|---|---|
| **Gemini** | Rapide (60s), format clair, identifie faux positifs/regex | Manque les bugs structurels (disabledRuleIds, defaultDisabled) |
| **Codex (gpt-5.5)** | Détecte les **failles d'archi** (bugs logique pas juste regex) | Plus lent (3 min), sensible aux flags sandbox |
| **Claude (moi)** | Synthèse + relecture + recommandations actionnables | Auto-audit donc biais (mais utile en complément) |

→ **Pattern recommandé** : Gemini en première passe (rapide), Codex en deuxième passe (profondeur), Claude en synthèse. C'est exactement le triangle proposé par Bibi en début de soirée.

### Note technique

- Codex CLI 0.132 : préférer `codex exec` **SANS** `--sandbox read-only` pour des audits (semble bloquer en exploration silencieuse). Le sandbox `workspace-write` par défaut est OK pour audit lecture.
- Gemini CLI 0.42 : `-p` non-interactif marche bien pour un audit unique. Pas d'accès aux outils mais c'est OK pour lecture statique.

---

*Documente la première cross-review formelle de boby v0.4. À répéter
pour chaque pile de PRs ORANGE significative.*
