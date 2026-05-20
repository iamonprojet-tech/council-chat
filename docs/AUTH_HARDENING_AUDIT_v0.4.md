# Auth Hardening Audit v0.4

**Date** : 2026-05-20 (nuit)
**Auditeur** : Claude Opus 4.7
**Périmètre** : tous les chemins d'accès au serveur boby
**Objectif** : Bibi-only — personne d'autre ne doit pouvoir atteindre boby

---

## 1. État actuel (mai 2026)

### 1.1 Bind réseau

✅ **Bonne défense en profondeur**.

| Chemin | État |
|---|---|
| `app.listen({ port, host: "127.0.0.1" })` | ✅ `src/server/index.ts:809` — uniquement loopback |
| Pas de bind 0.0.0.0 | ✅ pas accessible LAN sans tunnel |
| CORS strict | ✅ `src/server/index.ts:73-78` — origines fixes localhost:5173, 127.0.0.1:PORT |
| Accès distant Bibi | ✅ via Tailscale (mesh privé E2E chiffré, mémoire MEMORY.md) |

**Conclusion** : aucun moyen pour un attaquant externe de joindre boby
sans accéder préalablement au Mac de Bibi ou au tailnet privé.

### 1.2 Authentification applicative

✅ **Token maître + cookie session — base saine**.

| Chemin | État |
|---|---|
| Token maître Keychain | ✅ `src/server/auth.ts:7-15` — `randomBytes(32)`, base64url |
| Comparaison temps constant | ✅ `auth.ts:24-32` — `timingSafeEqual` |
| Cookie session | ✅ `src/server/index.ts:371` — `sameSite: "strict"` |
| HttpOnly cookie | ⚠️ à vérifier (pas vu dans grep — à confirmer dans la config) |
| Rotation token | ✅ `auth.ts:34-38` — `rotateAuthToken()` disponible (manuelle) |

### 1.3 Audit log

✅ **Append-only via trigger SQL**.

| Chemin | État |
|---|---|
| Table `audit_events` | ✅ trigger SQL bloque UPDATE (smoke test #6) |
| Miroir JSONL | ✅ `data/audit.jsonl` (audit Codex v0.2.0) |
| Events dédiés sécurité | ✅ `auth.*`, `executor.run.*`, `mcp.tool.*` (avec PR #11) |

### 1.4 Sandbox des CLIs

✅ **Très bon — déjà couvert**.

| CLI | Sandbox | Source |
|---|---|---|
| Claude Code | `--permission-mode acceptEdits` | `executor.ts:251` |
| Codex | `--sandbox workspace-write` | `executor.ts:262` |
| Gemini | `--approval-mode auto_edit` | `executor.ts:262` (PR #3) |
| **JAMAIS** `--yolo` ou `--dangerously-skip-permissions` | ✅ commentaire explicite | `executor.ts:11-14` |
| Env scoppé par fournisseur | ✅ `ENV_PROFILES` | `connectors/process.ts:65-71` |

### 1.5 Secrets

✅ **Bon — pas de fichier en clair**.

| Chemin | État |
|---|---|
| Keychain macOS pour secrets | ✅ `keychain.ts` |
| `.env` jamais commité | ✅ `.gitignore` |
| Redaction des sorties agent | ✅ `redact.ts` (avec patterns Anthropic/GitHub) |
| Redaction renforcée chat | ✅ PR #9 (safety/) |

---

## 2. Gaps identifiés

### 2.1 Rate limit auth

❌ **Aucune protection bruteforce sur les tentatives de login.**

Un attaquant qui arrive sur 127.0.0.1 (donc déjà à l'intérieur du
Mac) peut tenter des milliers de tokens / seconde sans frein.

**Recommandation AH3** :
- Compteur en mémoire `tentatives par IP/session par minute`
- Seuil : 5 tentatives ratées en 60s → lockout 5 min de l'IP
- Log `auth.bruteforce.detected` dans audit

### 2.2 Expiration / rotation token

⚠️ **Token Keychain ne s'expire pas automatiquement.**

Si Bibi compromet son Mac un jour et que l'attaquant lit le Keychain,
le token reste valide indéfiniment.

**Recommandation AH2** :
- Stocker dans le Keychain `auth-token` + `auth-token-created-at`
- Vérifier à chaque request que `now - created_at < 30 jours`
- Si expiré → forcer ré-auth (Bibi doit lire et coller un nouveau token)
- Bouton "Rotation immédiate" dans le panneau Settings

### 2.3 Audit log sessions

⚠️ **Pas de log détaillé des sessions actives.**

Pas de visibilité sur :
- Quelles IPs (Tailscale) se sont connectées
- Combien de temps une session est restée ouverte
- Quelles actions ont été faites depuis quelle session

**Recommandation AH4** :
- Nouvelle table `auth_sessions` : id, token_hash, started_at, last_seen_at, ip_source, user_agent
- Insert à chaque login, update `last_seen_at` à chaque request
- Panneau UI Settings : "Sessions actives" avec bouton "Révoquer toutes"
- Audit event `auth.session.opened` / `auth.session.closed`

### 2.4 WebAuthn / 2FA

❌ **Aucun second facteur pour les actions L4.**

Le Policy Engine (PR #8) prévoit L4 = merge auto. Sans 2FA, un
attaquant qui vole le token peut déclencher des auto-merges.

**Recommandation AH5 (Phase 4+)** :
- Implémenter WebAuthn (clé hardware ou Touch ID Mac)
- Demander 2FA pour TOUTE action L4 (même si "auto")
- Ce qui rendrait L4 effectivement "auto + Touch ID en 1 sec"

### 2.5 Cookie HttpOnly à confirmer

⚠️ **Pas trouvé `httpOnly: true` explicite dans le code.**

Si non, un XSS dans l'UI pourrait voler le cookie session.

**Recommandation** : audit du code `setCookie` et ajout `httpOnly: true` si absent. Vérifier aussi `secure: true` pour HTTPS-only.

### 2.6 Pas de CSP (Content Security Policy)

⚠️ **Aucun header CSP dans les réponses HTML.**

Une dépendance npm compromise (supply chain) pourrait injecter du
JS qui contacte un domaine externe. Une CSP stricte limiterait
l'attaque.

**Recommandation** : ajouter middleware Fastify qui pose :
```
Content-Security-Policy: default-src 'self'; connect-src 'self' wss://; ...
```

---

## 3. Plan de durcissement (Phase 2.6)

Issu de COUNCIL_STRATEGY_v0.4 §3, priorité décroissante :

| ID | Item | Effort | Classif | Phase |
|---|---|---|---|---|
| AH1 | **Audit doc** (ce document) | 30 min | 🟢 VERT | 2.6 ← **fait** |
| AH3 | **Rate limit auth + lockout** (bruteforce) | 1-2h | 🟠 ORANGE | 2.6 |
| AH4 | **Audit log sessions** (table + UI Settings) | 2-3h | 🟠 ORANGE | 2.6 |
| AH2 | **Expiration token** (30j + rotation forcée) | 1-2h | 🟠 ORANGE | 2.6 |
| AH6 | **Cookie httpOnly + secure audit/fix** | 30 min | 🟠 ORANGE | 2.6 |
| AH7 | **CSP header** | 1h | 🟠 ORANGE | 2.6 |
| AH5 | **WebAuthn / 2FA** | 4-6h | 🟠 ORANGE | 4+ |

**Total Phase 2.6 (sans AH5)** : ~5-8h cumulées.

---

## 4. Recommandations cross-cutting

### 4.1 Logs immutables vers stockage externe

⚠️ Actuellement l'audit log vit dans la même DB SQLite que les
données. Un attaquant qui détruit le fichier `data/boby.sqlite`
perd l'audit aussi.

**Idée future** : miroir append-only vers un fichier protégé en
écriture (chattr +a sur Linux, fseventsd snapshots macOS), ou
upload périodique vers un bucket S3 / R2 avec retention.

### 4.2 Hardware-bound encryption pour le Keychain

Le Keychain macOS est hardware-bound (Secure Enclave sur Apple
Silicon, donc Mac M5 de Bibi = OK). Aucun changement nécessaire.

### 4.3 Pas d'API token long-lived sur disque

Vérifier qu'aucun token (Anthropic, OpenAI, Google, Brave,
Perplexity, GitHub) n'est écrit sur disque hors Keychain. Une
session de check rapide à faire dans Phase 2.6.

---

## 5. Conclusion

**État actuel** : niveau de sécurité solide pour usage personnel
local. La défense en profondeur (bind 127.0.0.1 + Tailscale + token
Keychain + cookie strict + audit append-only + sandbox CLI) couvre
les attaques opportunistes.

**Gaps critiques pour atteindre "Bibi-only-strict"** :
1. Rate limit auth (AH3)
2. Audit sessions (AH4)
3. Expiration token (AH2)

**Pour activer L4 (merge auto)** : ajouter WebAuthn (AH5).

**Aucun changement de code dans ce PR** — c'est un audit, le code
viendra dans des PRs séparées sous Phase 2.6.

---

*Auditeur : Claude Opus 4.7. À réviser avec Codex (audit
sécurité) et Bibi avant implémentation.*
