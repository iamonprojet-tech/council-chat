# Audit Codex du PLAN v0.2 — relevés et décisions

Audit réalisé par **Codex** (`codex exec`, lecture seule) sur
`docs/HERMES_V0.2_PLAN.md` (v1) à la lumière du code existant.
Verdict : **plan non validable en l'état** — il ajoutait des outils avant
de solidifier autorité, récupération, logs et secrets.

Ce document liste les relevés, ce qui a été retenu pour le plan v2, et le
seul point sur lequel j'ai poussé en arrière de façon argumentée.

## Relevés et suites données

### 1. Complétude

| # | Sévérité | Relevé | Décision plan v2 |
|---|---|---|---|
| C1 | BLOQUANT | Pas de sauvegarde/restauration DB, logs, notes | Backup chiffré + test restore dans v0.2.0 |
| C2 | BLOQUANT | Aucun recovery des runs interrompus (`activeRuns` mémoire-only) | Reconciliation startup + statut `interrupted` dans v0.2.0 |
| C3 | BLOQUANT | Pas d'audit log immuable (`decideWorkOrder` mute) | Table append-only `audit_events` dans v0.2.0 |
| C4 | MAJEUR | Approbation réutilisable (WO `approved` peut relancer plusieurs runs) | Approval **one-shot** + statut `consumed` dans v0.2.0 |
| C5 | MAJEUR | Pas de rate-limit REST/WS/modèles | Quotas basiques par session dans v0.2.0 |
| C6 | BLOQUANT | Fuite tokens/logs (logger sans redaction, stderr brut WS) | **Redactor central** AVANT logs/UI/trace dans v0.2.0 |
| C7 | MAJEUR | `/api/health` ne dit que `{ok:true}` | Readiness DB/disk/Docker/CLI/MCP dans v0.2.0 |
| C8 | BLOQUANT | Langfuse avant redaction = fuite | Observabilité **après** redaction + opt-in, déplacée en v0.2.1 |

### 2. Sécurité / Architecture

| # | Sévérité | Relevé | Décision plan v2 |
|---|---|---|---|
| S1 | BLOQUANT | Origin check ≠ auth ; absence Origin acceptée | Auth applicative (cookie HttpOnly/SameSite + token WS + expiration) dans v0.2.0 |
| S2 | BLOQUANT | Tailscale + Origin mal posé (clients non-browser sans Origin) | Mode remote explicite + bind IP Tailscale + auth obligatoire ; déplacé en v0.2.3 (après auth) |
| S3 | BLOQUANT | Docker proposé avec `--network=host`, RO ≠ blindé contre exfiltration | Durcissement complet (non-root, cap-drop, read-only, no-new-privileges, limits, egress contrôlé) ; v0.2.2 entièrement consacré |
| S4 | MAJEUR | Contexte code + WebSearch sur même profil (mélange code privé / web) | **Profils d'outils séparés** : avec contexte code, pas de web par défaut. v0.2.1 |
| S5 | MAJEUR | Pas de replay WS conçu (`broadcast` aux clients présents seulement) | **Event store séquencé + replay par `lastEventId`** dans v0.2.3 |
| S6 | MAJEUR | Queue WS flush rejoue commandes périmées | Idempotency key + TTL + confirmation reconnect dans v0.2.3 |

### 3. Intégrations

| # | Sévérité | Relevé | Décision plan v2 |
|---|---|---|---|
| I1 | MAJEUR | gbrain n'est pas qu'une mémoire (brain agentique, embeddings externes) | Privacy/data residency/offline review **avant** intégration v0.2.5 |
| I2 | MAJEUR | Fallback « écriture directe `~/.gbrain` » dangereux | Supprimé du plan |
| I3 | BLOQUANT | Source Semgrep MCP fausse (`semgrep/mcp` archivé) | Bascule sur **Semgrep CLI déterministe côté backend** ; plus de pilotage LLM ; v0.2.4 |
| I4 | MAJEUR | Semgrep piloté par LLM ≠ vérif fiable | Idem : exécution backend, config pinnée, SARIF, seuil fail |
| I5 | MAJEUR | Tavily : clés API en URL dans certains exemples | Jamais de clé en URL + egress/cost limits + sanitization ; v0.2.6 |
| I6 | MAJEUR | « MCP officiel Anthropic » ≠ audité par Anthropic | SBOM + lockfiles + hashes + revue tool descriptions ; v0.2.6 |
| I7 | MAJEUR | Pas de matrice licences/transitives | Tableau package/source/version/hash/license ; v0.2.6 |

### 4. Découpage versions

| # | Sévérité | Relevé | Décision plan v2 |
|---|---|---|---|
| D1 | BLOQUANT | v0.2.0 trop large (contexte + sandbox + Langfuse) | **Séparé en 3 versions** (socle / contexte / sandbox) |
| D2 | BLOQUANT | Observabilité externe avant redaction et audit | Redaction et audit en v0.2.0 ; Langfuse en v0.2.1 |
| D3 | MAJEUR | Mémoire gbrain avant audit immuable | Audit append-only en v0.2.0 ; mémoire en v0.2.5 |
| D4 | MAJEUR | MCP pack avant garde-fous runtime | MCP repoussé en v0.2.6 |
| D5 | MINEUR | Acceptation faible (`smoke/tsc/build` ≠ prod) | Tests dédiés ajoutés : crash/restart, reconnect mobile, redaction, escape, replay |

### 5. Mobile

| # | Sévérité | Relevé | Décision plan v2 |
|---|---|---|---|
| M1 | BLOQUANT | Double confirmation absente (boutons simples) | Confirmation forte (taper le basename projet) pour risk medium/high dans v0.2.3 |
| M2 | BLOQUANT | Reload mobile = nouvelle conversation | Persistance conversation côté client + restore messages + restore run ; v0.2.3 |
| M3 | MAJEUR | App suspendue = logs perdus | Event store + replay (S5) |
| M4 | MAJEUR | Queue offline rejouée | Pas de queue auto pour WO/settings ; revalidation reconnect ; v0.2.3 |
| M5 | MAJEUR | Pas de verrouillage settings sensibles | Confirmations + session expiry courte ; v0.2.3 |

### 6. Cohérence code

| # | Sévérité | Relevé | Décision plan v2 |
|---|---|---|---|
| K1 | MAJEUR | `context_path` annoncé « fait » mais type/getter/setter manquent | À compléter dans v0.2.1 |
| K2 | MAJEUR | `runTurn` n'appelle pas `getConversation` | Validation 404 + chargement contexte ; v0.2.1 |
| K3 | MAJEUR | `AskRequest.contextPath` absent du type | Ajouté v0.2.1 |
| K4 | MAJEUR | Rôle `subagent` absent du type `Message` | Étendu avant v0.2.7 |
| K5 | BLOQUANT | Sécu actuelle = local-only ; plan parle cockpit sérieux/mobile sans auth | Tailscale/mobile NE seront codés qu'**après** auth complète |
| K6 | MAJEUR | `safeEnv` transmet tous préfixes provider | **Env minimal par connecteur**, plus de prefixes globaux ; v0.2.0 |

## Point sur lequel j'ai poussé en arrière

**Audit log avec hash-chain** (sous-point de C3).
Pour un cockpit **mono-utilisateur** sur sa propre machine, une table
append-only avec `prev_event_id`, timestamp et payload immutable (WAL
fsync, contrainte `INSERT only` côté code, fichiers `.audit.jsonl`
miroir append-only) **suffit**. La hash-chain Merkle protège contre un
attaquant qui aurait déjà l'écriture DB — dans le modèle solo + sandbox
durcie c'est de la ceinture-bretelles.

Décision : append-only simple en v0.2.0. Hash-chain reportée en v0.3 si
le besoin se confirme. Tracé ici pour mémoire.

## Top 5 actions prioritaires Codex — comment elles atterrissent

1. **Bloquer v0.2.0 tel quel, créer v0.2.0a sécurité socle** → fait : v0.2.0 entièrement réorienté sécurité.
2. **Recovery + replay** → v0.2.0 (recovery) + v0.2.3 (replay).
3. **Redaction avant Langfuse/MCP** → v0.2.0 (redactor) ; Langfuse v0.2.1 ; MCP v0.2.6.
4. **Durcir sandbox avant Docker** → v0.2.2 entièrement consacré au durcissement.
5. **Replanifier intégrations** → Semgrep CLI v0.2.4 ; gbrain v0.2.5 ; MCP pack v0.2.6 ; sous-agents v0.2.7.

Plan v2 dans `HERMES_V0.2_PLAN.md`.
