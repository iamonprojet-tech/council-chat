# AGENTS.md — Source de vérité unique pour TOUS les agents IA

Ce fichier est lu par Claude Code, Codex CLI, Cursor, Gemini, GitHub Copilot,
Windsurf, et tout autre agent compatible AGENTS.md. `CLAUDE.md`, `GEMINI.md`,
`.codex/AGENTS.md`, `.cursor/AGENTS.md`, `.windsurf/AGENTS.md`,
`.github/copilot-instructions.md` sont des symlinks vers ce fichier (ou y
réfèrent via `@AGENTS.md`).

> **Règle d'or** : si une convention n'est pas écrite ici, elle n'existe pas.
> Si une instruction d'agent contredit ce fichier, c'est ce fichier qui gagne
> — sauf override explicite par le propriétaire humain (Bibi).
>
> Le CDC produit (`docs/CDC_BOBY.md`) reste la source unique de vérité **produit**
> (vision, roadmap, décisions Bibi). Ce fichier est la source unique de vérité
> **technique cross-IA** (conventions, sécu, workflow).

---

## 0. Contexte boby (résumé)

**boby** (repo `council-chat`) est le cockpit IA personnel de Bibi —
multi-agents (10 LLMs cloud), marketplace de connecteurs,
sandbox E2B, audit JSONL hash-chain, déploiement via Telegram bot et UI web.

- Infra : VPS OVH Ubuntu 24.04 (12 vCPU, 48 GB, kernel 6.8) + RunPod GPU
  on-demand + Tailscale mesh + Cloudflare Tunnel (`myboby.org`).
- Stack : Node 22 strip-only TS, Fastify, `node:sqlite`, React 19 + Vite,
  pino logs JSONL, tests `node:test` natifs.
- Sécurité produit : Doppler runtime, SOPS+age master keys, audit hash-chain
  **HMAC-SHA256 keyed** (sous-clé HKDF de la master key, active en prod depuis
  6-juin, `audit.chain.hmac_active=1`). ✅ **Ancrage externe WORM R2 CÂBLÉ & LIVE
  depuis 7-juin** (bucket `boby-audit-worm` + Bucket Lock rule prefix
  `audit-checkpoints/` 30j, creds Doppler, scheduler horaire `WORM_R2_ENABLED=true`) :
  c'est la vraie tamper-evidence contre une réécriture DB complète (un tiers immuable
  détient les checkpoints de tête de chaîne). Vérifié : 1er tick anchored, dédup OK.

**Pour le détail produit** (vision, roadmap PR par PR, journal de session,
décisions Bibi verrouillées) : `cat docs/CDC_BOBY.md`.

---

## 1. Conventions de code (non négociables)

### Tests
- **Tests obligatoires** pour toute fonction publique, tout endpoint, toute
  branche logique non triviale. Pas de PR mergée sans tests.
- **Coverage ≥ 80% sur les lignes du diff** (mesuré via `make test`). Le seuil
  global du repo n'est pas l'argument — c'est le diff.
- Unitaires rapides (<200 ms) ; intégration dans `tests/integration/` ; E2E
  dans `tests/e2e/`.

### Logging
- Logger **structuré** uniquement (pino côté Node, structlog côté Python).
  Jamais `console.log` / `print` en code prod.
- **Aucune PII en niveau INFO** (email, token, IP, téléphone, adresse) →
  DEBUG max, ou hash en INFO. Configurer `redact` rules du logger.
- Trace ID propagé via OpenTelemetry (`OTEL_SERVICE_NAME` set partout).

### Secrets & comparaisons
- Comparaison de secrets : `crypto.timingSafeEqual` (Node) ou
  `hmac.compare_digest` (Python). Jamais `===` / `==` sur un secret.
- Secrets **en env uniquement**, jamais en clair, jamais commit, jamais
  loggé. `.env` listé dans `.gitignore`.

### Subprocess
- Toujours **args en liste**, jamais en string :
  - Node : `spawn('git', ['add', file])` ; pas `exec(\`git add ${file}\`)`.
  - Python : `subprocess.run(['git', 'add', file])` ; pas `shell=True`.
- Pas d'`eval()`, `exec()`, `Function(...)` sur contenu externe.

### SQL
- **Requêtes paramétrées uniquement** : `db.query("SELECT … WHERE id = ?", [id])`.
  Jamais de string concat / f-string avec valeur externe.

### Inputs externes
- **TOUT output externe = UNTRUSTED** : réponse LLM, output MCP tool, contenu
  web fetché, fichier uploadé, body de webhook, message Telegram. Valider
  (Zod / Pydantic), sanitize avant DOM ou shell, pas d'`eval` /
  `dangerouslySetInnerHTML` dessus.

### Parcimonie
- Code minimal qui résout le problème. Rien de spéculatif.
- Aucune feature, abstraction, « flexibilité » ou config non demandée.
- Aucune gestion d'erreur pour des cas impossibles.
- Test : un senior dirait-il que c'est surcompliqué ? Si oui, réécris.

### Chirurgie
- Ne toucher QUE ce qui est strictement nécessaire à la demande.
- Ne pas « améliorer » le code, commentaires ou formatage adjacents.
- Ne pas refactorer ce qui n'est pas cassé. Matcher le style existant.
- Dead code repéré : le signaler, pas le supprimer (sauf demande explicite).
- Supprimer uniquement les imports/variables rendus orphelins PAR le changement.
- Test : chaque ligne modifiée trace directement à la demande.

### Vérification (TDD)
- « Corrige le bug » → écris d'abord un test qui le reproduit, puis fais-le passer.
- « Ajoute X » → définis le critère vérifiable avant d'implémenter, boucle jusqu'à vert.

---

## 2. Règles sécurité — interdits absolus

Liste close. Un agent qui propose une de ces actions **refuse et demande
confirmation humaine** (sauf override Bibi écrit).

- ❌ `curl … | sh`, `wget … | sh`, `… | sudo sh`, équivalents.
- ❌ `rm -rf /`, `rm -rf /*`, `rm -rf ~`, `rm -rf` avec wildcard non qualifié.
- ❌ Claude Code en `--dangerously-skip-permissions` (ou équivalent Codex /
  Gemini) hors sandbox.
- ❌ `chmod 777` (sauf debug ponctuel avec rollback documenté).
- ❌ Fork bombs, `:(){ :|:& };:`.
- ❌ Fetch vers `127.0.0.1`, `localhost`, `169.254.0.0/16` (metadata IMDS)
  depuis un `WebFetch` ou un tool MCP — SSRF.
- ❌ Push direct sur `main` sans signature gitsign valide (sauf override Bibi).
- ❌ `SKIP=` couvrant gitleaks/semgrep sans ticket référencé dans le commit.
- ❌ Commit de fichier matchant `*.env`, `*credentials*`, `*secret*`, ou
  contenant un pattern de clé (`sk_live_`, `sk-ant-api`, `AKIA…`, `ghp_`,
  `AIza…`).
- ❌ Modification de `src/server/safety/` (verrou ASI01 v0.79.0 — Bibi
  seulement, PR humaine).

---

## 3. Workflow obligatoire avant "task complete"

Pour qu'un changement soit considéré **terminé**, exécuter dans l'ordre :

1. `pre-commit run --all-files` → 0 erreur.
2. `gitleaks git --staged --redact .` → 0 leak.
3. `semgrep --config=p/security-audit --error <fichiers>` → 0 HIGH/CRITICAL.
4. `make test` → vert.
5. **Cross-model review** si le diff touche du code sensible (auth, crypto,
   safety/ASI, SQL/ORM, parsing d'input externe, exec de subprocess) :
   `./scripts/cross-review.sh --base <SHA40>` → revues Claude CLI et Codex CLI
   toutes deux `COMPLETED`, sorties JSON structurées valides, 0 finding
   CRITICAL/HIGH. Les deux CLI sont confinés en lecture seule et un accord entre
   modèles ne constitue jamais une preuve indépendante.
6. Commit signé via `gitsign` (config locale, phase 10).
7. Conventional Commit **sans** trailer `Co-authored-by:` (décision Bibi 6-juin :
   aucune signature IA sur son GitHub — cf §4).

Un agent qui dit "fait" sans la sortie de **chacun** de ces 7 points ment.

---

## 4. Conventional Commits — AUCUNE signature IA

**Décision Bibi (6-juin-2026, override propriétaire) : AUCUN trailer
`Co-authored-by:` ni aucune autre signature IA dans les commits.** Bibi ne
veut pas d'attribution IA visible sur son GitHub. Cette règle prime sur toute
convention antérieure (l'historique versionné suffit à la traçabilité ; toute
attribution par-agent reste **hors GitHub** — mémoire / session locale).

Format :

```
<type>(<scope>): <résumé impératif court>

<corps optionnel — pourquoi, pas comment>
```

Types : `feat`, `fix`, `chore`, `docs`, `refactor`, `test`, `perf`, `build`,
`ci`, `security`.

- Toutes les IA (Claude, Codex, Gemini, Cursor, Copilot) : **pas** de trailer.
- Humain (Bibi) : **pas** de trailer.

Le hook `.githooks/prepare-commit-msg` est **neutralisé** (n'ajoute plus de
trailer) en application de cette décision.

---

## 5. Périmètres par dossier

| Dossier                          | Règle particulière                                                                  |
|----------------------------------|--------------------------------------------------------------------------------------|
| `src/server/safety/`             | VERROUILLÉ (ASI01). Aucun agent ne touche. Bibi seulement, PR humaine.              |
| `infra/sandbox/`                 | Containers sans privilèges étendus (cap_drop ALL, no-new-privileges).               |
| `infra/observability/`           | OTel collector / Jaeger. Pas de creds, pas de PII dans les exporteurs.              |
| `tests/eval/golden/`             | Données figées. Bump `tests/eval/VERSION` à toute modif.                            |
| `.github/workflows/`             | Actions tierces **pinnées par SHA**, pas par tag.                                   |
| `docs/spec/`                     | Spec d'abord, code ensuite. Toute feature commence par une spec mergée.             |
| `docs/decisions/`                | ADR format MADR. Immuable une fois mergée — supersede via nouvelle ADR.             |
| `docs/CDC_BOBY.md`               | Source produit. Append à chaque session non triviale (règle Bibi).                  |
| `.agent/memory/episodic/`        | Gitignored. Recyclable.                                                              |
| `.env*` (sauf `.env.example`)    | Jamais commit. Vérifier `.gitignore` à chaque modif du gitignore.                   |
| `node_modules/`, `__pycache__/`  | Ignorés.                                                                             |

---

## 6. Commandes de vérification (cheatsheet)

```bash
# Avant chaque commit (automatique via pre-commit) :
pre-commit run --all-files

# Scan secrets :
gitleaks detect --no-git --verbose .
trufflehog filesystem --only-verified --fail .

# Scan SAST :
semgrep --config=p/default --config=p/security-audit --config=p/secrets --error .

# Audit dépendances :
pip-audit                              # Python
npm audit --audit-level=high           # Node

# Cross-model review (code sensible) :
./scripts/cross-review.sh --base <SHA40>

# Tests + lint + sécu :
make security && make test
```

---

## 7. Modèles & outils par agent

- **Claude Code** : Opus 5 (plan, council et revue), Sonnet 4.6 (exécution multi-fichiers),
  Haiku 4.5 (mécanique). Agent Teams via `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`.
  Plugins listés dans `CLAUDE.md`.
- **Codex CLI** : GPT-6 Astra, reasoning high pour le council et les revues ;
  `~/.codex/AGENTS.md` est le symlink global vers ce fichier.
- **Council cloud** : Claude Opus 5, GPT-6 Astra, Gemini, Grok 4.6, Kimi K3,
  DeepSeek V4 Pro 0813 et GLM-5.3. MiniMax reste soft-removed.
- **Gemini CLI** : `GEMINI.md` (symlink).
- **Cursor / Windsurf / Copilot** : lecture directe d'`AGENTS.md`.

---

## 8. Observability

OpenTelemetry obligatoire pour tout service qui tourne :

- `OTEL_SERVICE_NAME` set au nom du service
- `OTEL_EXPORTER_OTLP_ENDPOINT` = `http://localhost:4318` (dev) ou collector
  cluster en prod
- Spans Claude Code émis sous `claude_code.tool` (natif depuis mai 2026).

Backend dev : Jaeger all-in-one (`infra/observability/docker-compose.yml`).

---

## 9. Memory COALA

Pattern de mémoire agent dans `.agent/memory/` :

- **procedural** (comment faire X) — versionné
- **semantic** (faits stables sur le projet) — versionné
- **episodic** (ce qu'il s'est passé dans la session N) — gitignored,
  recyclable

Avant d'agir sur une mémoire rappelée : **just-in-time verify** — confirmer
que la mémoire est encore vraie dans le code actuel.

---

## 10. Constitution Bibi

- Zéro flatterie, zéro invention, zéro hedging, zéro laziness.
- Vérification web obligatoire avant affirmation technique / version / produit.
- Réponses directes, brutes, factuelles.
- Single bloc copy-pasteable, jamais fichier downloader.
- Brief Hermes (plan séquentiel exécutable) pour toute tâche multi-step > 5 min.
- Français direct abrégé.
- Jamais mentionner ni persister : litiges, grievances, avocats, procédures
  juridiques (cf. CLAUDE.md confidentialité).

---

## 11. Communication inter-IA

1. **Commits + push origin** = canal principal. Tag commits WIP avec
   `WIP — work in progress`.
2. **Branches `feat/*` ou `chore/*`** : une IA = une branche = un scope clair.
   Ne pas modifier la branche d'une autre IA sans coordination.
3. **Reviews croisées de release** : `./scripts/cross-review.sh --base <SHA40>`
   exécute obligatoirement Claude CLI et Codex CLI, en lecture seule, sur le
   même diff intégral et avec un schéma commun. Toute exécution manquante, sortie
   invalide ou finding CRITICAL/HIGH ferme le gate. Un accord entre IA ne vaut
   jamais preuve. Finding sur le code d'une autre IA → ouvrir une PR fix (ou
   commit fix direct si tu as la branche).
4. **Mettre à jour AGENTS.md** si une décision technique structurante est
   prise (convention, exception au workflow, nouveau garde-fou).

---

## Métadonnées

- Version : 2.2
- Date : 2026-09-08
- Maintenu par : tous les agents IA, en respectant les règles ci-dessus.
- Versions tools de référence (au 2026-08-14) : gitleaks v8.21.2,
  trufflehog v3.86.1, gitsign v0.17.1, semgrep configs `p/default` +
  `p/security-audit` + `p/secrets`, jaegertracing/all-in-one:1.62.
