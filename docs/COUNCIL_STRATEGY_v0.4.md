# Council Strategy v0.4 — "Boby Sovereign Council, élargi"

**Date** : 2026-05-20 (nuit)
**Statut** : addendum à v0.3 (mêmes principes, scope élargi)
**Version précédente** : [v0.3](COUNCIL_STRATEGY_v0.3.md) (cadre de référence)

---

## 0. Pourquoi cette v0.4

v0.3 a posé la stratégie globale (5 phases + safety). Cette v0.4
**élargit le scope** suite à la triple revue Claude/Codex/Gemini du
même soir et aux décisions de Bibi :

1. **Outils gratuits uniquement** comme contrainte économique (sauf
   APIs avec budget plafonné explicite, ex: Perplexity).
2. **Web search via MCP** (Phase 2.2 confirmé) avec **plusieurs
   couches** : DuckDuckGo gratuit sans clé + Brave Search (free tier)
   + Perplexity API (Sonar) pour les besoins haut de gamme.
3. **Hardening accès** : surface d'attaque cross-IA + accès Bibi-only
   au serveur boby.
4. **Patterns externes éprouvés** intégrés à la roadmap : OpenHands,
   Plandex, ChatDev/MetaGPT, MCP standardisé.

v0.4 **n'invalide rien** de v0.3 — elle complète.

---

## 1. Patterns externes adoptés (recommandation Codex)

Le bon réflexe : ne pas copier un seul outil, mais **piquer les meilleurs
patterns** chez chacun.

| Source | Pattern adopté | Phase boby |
|---|---|---|
| [OpenHands / SWE-agent](https://github.com/All-Hands-AI/OpenHands) | Boucle **issue → code → test → fix → PR** | Phase 4 (Auto-draft corrective) |
| [Plandex](https://github.com/plandex-ai/plandex) | **Plan + diff sandbox** AVANT execution réelle | Phase 2.1 (Pre-exec sandbox 💎) |
| [ChatDev](https://github.com/OpenBMB/ChatDev) / [MetaGPT](https://github.com/geekan/MetaGPT) | **Rôles d'experts** (Architecte / Auditeur / Dev / PO) + débat structuré | Phase 3 (Council mature) |
| [Model Context Protocol](https://modelcontextprotocol.io/) | **Outils standardisés** cross-IA (Claude/Gemini/Codex tous compatibles) | Phase 2.2 (MCP infra) |

**Avantage compétitif unique de boby (à préserver)** :
- ✅ **Approval one-shot atomique** humain-in-the-loop
- ✅ **Work order JSON validé** (schéma strict)
- ✅ **Cross-verification** par une autre IA (lecture seule)
- ✅ **Local-first** (serveur 127.0.0.1, Keychain macOS, Tailscale)
- ✅ **Multi-modèles via CLIs officiels** (pas via API tiers/proxy)

Aucun projet trouvé ne combine ces 5 traits. **C'est le moat.**

---

## 2. Stack web search — 3 couches

Le chat council a besoin de **vision web** (Bibi a explicitement demandé
Perplexity en plus des MCP gratuits).

### Couche 1 — Gratuit sans clé (toujours dispo)

- **DuckDuckGo Instant Answer** via MCP
  - Pas de clé requise
  - Rate limit raisonnable, suffisant pour 95% des cas
  - Activé par défaut sur tous les projets en mode chat

### Couche 2 — Free tier avec clé (opt-in)

- **Brave Search MCP**
  - Clé gratuite (2000 req/mois) via brave.com/search/api
  - Activé si `BRAVE_SEARCH_API_KEY` présent dans env / Keychain
  - Résultats généralement meilleurs que DuckDuckGo

### Couche 3 — Payante, vision large (Perplexity)

- **Perplexity Sonar API**
  - Modèles `sonar`, `sonar-pro`, `sonar-reasoning`
  - **Citations natives** (chaque réponse vient avec sources)
  - Indexation web récente, parfait pour la "vision large"
  - Activé si `PERPLEXITY_API_KEY` présent
  - **Budget plafonné** par projet pour éviter le runaway

### Pourquoi 3 couches ?

- **Gratuit en premier** : si la question est simple, pas besoin de
  brûler des tokens Perplexity.
- **Failover automatique** : si DuckDuckGo timeout, fallback Brave,
  puis Perplexity en dernier recours (selon policy projet).
- **Diversité de sources** : DuckDuckGo et Brave indexent différemment ;
  Perplexity synthétise et cite.

---

## 3. Security layer (avant tout outil web/MCP)

**Principe** : aucun outil branché sans security layer en amont.

### Pour les outils web (DuckDuckGo, Brave, Perplexity)

| Mesure | Détail |
|---|---|
| **Allowlist par projet** | Liste explicite des MCP servers utilisables, par projet |
| **Budget temps/coût** | Timeout dur 10s, max N appels/heure, max $X/jour (Perplexity) |
| **Sanitization résultats** | Les résultats web passent par `safety/message_validation.ts` (PR #9) AVANT d'entrer dans le contexte des IA |
| **Détection injection** | Chaque résultat web passe par `safety/prompt_injection.ts` (PR #9) ; un résultat suspect est flag + audit log |
| **Audit log dédié** | `mcp.tool.call` + `mcp.tool.web-search.suspicious` pour chaque appel |
| **Domaines bloqués** | Liste de domaines connus pour exfiltration (webhook.site, etc.) — déjà dans `SUSPICIOUS_DOMAINS` |
| **Pas de fuite outbound** | Les outils web font OUTbound HTTP. Pas d'inbound. Tout est passif. |

### Pour l'accès au serveur boby (Bibi-only)

| Mesure | Détail |
|---|---|
| **Bind 127.0.0.1** | ✅ Déjà en place — pas d'accès LAN sans tunnel |
| **Tailscale** | ✅ Déjà en place — accès distant uniquement via mesh privé |
| **Auth token via Keychain** | ✅ Déjà en place — pas de fichier en clair |
| **Audit log sessions** | À renforcer : log de chaque session, IP source (Tailscale), durée, actions |
| **Rotation token** | Token avec expiration (1 mois), rotation au login |
| **Bruteforce protection** | Rate limit auth (5 tentatives/min/IP, lockout 5 min) |
| **WebAuthn / 2FA** | Roadmap : Phase 4+ pour les actions L4 (auto-merge) |

### Pour les CLIs (Claude / Codex / Gemini)

Déjà couvert :
- ✅ Env scoppé (`ENV_PROFILES.X`) — pas de fuite croisée
- ✅ Sandbox des executions (allowlist realpath, killTree, timeout)
- ✅ `--permission-mode acceptEdits` / `--approval-mode auto_edit` /
  `--sandbox workspace-write` — JAMAIS de `--yolo` /
  `--dangerously-skip-permissions`

---

## 4. Roadmap mise à jour (delta v0.3 → v0.4)

### Phase 2.2 enrichie (MCP infrastructure + Web)

| ID | Item | Origine | Classif |
|---|---|---|---|
| S2.a | **MCP scaffolding** : types, registry, security layer | v0.4 nouveau | 🟢 VERT |
| S2.b | **DuckDuckGo MCP wrapper** (gratuit, sans clé) | v0.4 nouveau | 🟠 ORANGE |
| S2.c | **Brave Search MCP** (free tier, clé opt-in) | v0.4 nouveau | 🟠 ORANGE |
| S2.d | **Perplexity Sonar connector** (citations, budget) | v0.4 nouveau | 🟠 ORANGE |
| S2.e | **Web-access policy** par projet (qui peut chercher quoi) | v0.4 nouveau | 🟠 ORANGE |

### Phase 2.6 — Auth hardening (nouveau dans v0.4)

| ID | Item | Classif |
|---|---|---|
| AH1 | Audit doc des chemins d'accès actuels | 🟢 VERT |
| AH2 | Token rotation + expiration | 🟠 ORANGE |
| AH3 | Rate limit auth + lockout | 🟠 ORANGE |
| AH4 | Audit log sessions (IP, durée, actions) | 🟠 ORANGE |
| AH5 | WebAuthn / 2FA pour L4 | 🟠 ORANGE (Phase 4+) |

### Phase 4 enrichie (Automation avancée)

| ID | Item | Origine | Classif |
|---|---|---|---|
| X1 | Auto-draft work order correctif | v0.3 | 🟠 ORANGE |
| X2 | Cross-project policy enforcement | v0.3 | 🟠 ORANGE |
| X3 | **Boucle issue → code → test → fix → PR** (pattern OpenHands) | v0.4 | 🟠 ORANGE |
| X4 | **Plan + diff sandbox AVANT exec** (pattern Plandex, intersection S1) | v0.4 | 🟠 ORANGE |

---

## 5. Décisions de Bibi (2026-05-20 nuit)

| Décision | Justification |
|---|---|
| ✅ Option B (MCP + web policy) plutôt qu'option A (web off) ou C (quick fix) | Le web est nécessaire pour Gemini ; on fait propre. |
| ✅ Perplexity API en complément | Vision large + citations natives |
| ✅ Outils gratuits par défaut | Contrainte économique, scaling raisonnable |
| ✅ Hardening accès (Bibi-only) | Surface d'attaque doit être minimale |
| ✅ Patterns externes adoptés | OpenHands, Plandex, ChatDev/MetaGPT, MCP |
| ✅ Demande review Gemini + Codex | Sur les PR ORANGE de cette nuit |

---

## 6. Métriques additionnelles

S'ajoutent à celles de v0.3 §6 :

- **% requêtes web servies en couche 1** (gratuit) vs couche 2 / 3
- **Coût Perplexity / jour** (avec alerting si seuil dépassé)
- **Latence par couche** (DuckDuckGo / Brave / Perplexity)
- **Taux d'injection détectée dans résultats web** (PR #9 actif)
- **Sessions auth refusées** par bruteforce protection (AH3)

---

## 7. Annexes

### A. Inspirations (toutes ouvertes / consultables)

- [OpenHands (All-Hands-AI)](https://github.com/All-Hands-AI/OpenHands)
- [Plandex](https://github.com/plandex-ai/plandex)
- [ChatDev (OpenBMB)](https://github.com/OpenBMB/ChatDev)
- [MetaGPT](https://github.com/geekan/MetaGPT)
- [MCP — Model Context Protocol](https://modelcontextprotocol.io/)
- [Mozilla Star Chamber](https://blog.mozilla.ai/the-star-chamber-multi-llm-consensus-for-code-quality/)
- [karpathy/llm-council](https://github.com/karpathy/llm-council)

### B. Historique

- v0.1 / v0.2 / v0.3 : voir [COUNCIL_STRATEGY_v0.3.md](COUNCIL_STRATEGY_v0.3.md)
- v0.4 : présent document (2026-05-20 nuit) — élargit v0.3 sans la
  contredire

---

*Document maintenu par Bibi + Claude Opus 4.7. Tout patch nécessite
PR + review. Les inspirations externes sont des sources d'idées, pas
des dépendances — boby reste indépendant.*
