# Audit complet de boby - 10 juillet 2026

## 1. Verdict exécutif

**Décision : NO-GO pour une exploitation production autonome ou l'exécution de dépôts non fiables.**

Boby fonctionne nominalement : service actif, `/health` répond, interface web rendue, build
TypeScript/Vite vert et 32 groupes de tests principaux verts. Les bases sont sérieuses : comparaison
constante des secrets, cookies durcis, SQL paramétré, CSP forte, chaîne d'audit HMAC/HKDF, ancrage R2,
actions GitHub épinglées par SHA et cages Docker bien orientées.

Une chaîne critique à deux maillons rend néanmoins l'état live inacceptable :

1. Boby télécharge et exécute automatiquement au démarrage un paquet npm non versionné via `npx -y`,
   sur l'hôte, sous l'UID backend.
2. Cet UID possède effectivement `sudo NOPASSWD: ALL` et un drop-in live désactive
   `NoNewPrivileges`. La RCE sous UID devient alors root sans mot de passe.

Les voyants verts donnent aussi une assurance excessive : Trivy ne bloque pas, les audits npm/pip sont
neutralisés par `|| true`, aucune couverture n'est mesurée, 21 tests échappent au runner et `make test`
altère les artefacts d'audit sous `data/`.

### Décision par usage

| Usage | Décision | Motif |
|---|---|---|
| UI personnelle, supervision humaine | **Tolérable après P0 infra** | Fonctionnel, blast radius root actuel |
| Agent autonome sur dépôt de confiance | **Suspendre** | Vérification pouvant retomber sur l'hôte |
| Dépôt, plugin ou MCP non fiable | **Interdit** | Exécution hôte et supply chain runtime |
| Audit hostile via cage | **Non démontré** | Cages prometteuses, chaîne/egress incomplets |
| Continuité après perte VPS | **Non démontrée** | Backup Ubuntu et restore drill absents |
| Audit infalsifiable localement | **Base solide, exploitation incomplète** | HMAC + R2 bons; readback et tests à corriger |

## 2. Portée et méthode

Audit de `main` au commit `dcf4f6eefb5ddac29340e6dc2137e388773d01ee`, rapport isolé sur
`chore/audit-boby-2026-07-10`.

Périmètre : Fastify/routes/auth/sessions/WS/MCP/agents/engine/jobs; React/Vite/CSP; SQLite/JSONL/
HMAC/HKDF/AES-GCM/WORM; systemd live, permissions, Cloudflare, RunPod, Docker; CI, dépendances,
secrets/SAST, backup, observabilité; tests, evals, frontend/E2E et couverture.

Méthodes : lecture statique multi-passes, recherche sources/sinks, configuration effective, builds/tests/
scanners, comparaison dépôt-runtime, processus/services et vérification web officielle. Aucun exploit,
fuzzing agressif, test de charge, écriture R2, appel payant intentionnel ou test destructif.

Sévérités : **critique** = hôte/root sans barrière crédible; **haute** = vol/RCE conditionnelle/gate inopérant/
récupération perdue; **moyenne** = préconditions/disponibilité/assurance; **basse** = hygiène/dérive.

## 3. Matrice de vérification

| Contrôle | Résultat | Lecture correcte |
|---|---|---|
| `make build` | **VERT** | Vite + `tsc`; bundle principal 605,50 kB, warning >500 kB |
| `make test` | **VERT** | 32 groupes; incomplet et pollue `data/` |
| ASI01 direct | **28/28** | Vert, hors gate |
| `evals/harness` | **192/192** | Vert, hors CI |
| Ancien `run_eval.py` | **5/12, rouge** | Runner echo obsolète |
| Semgrep large | **0 finding** | 532 règles; exclusions et architecture non couvertes |
| `pre-commit --all-files` | **ROUGE** | 18 fichiers baseline reformattés; ASI01 exclu par config mais rescanné par le hook |
| Gitleaks historique | **0 leak** | 659 commits; allowlists trop larges |
| Gitleaks arbre complet | **201 détections** | `mythos/` ignoré/non suivi; à isoler |
| TruffleHog filesystem | **0 verified/unverified** | Environ 2,98 Go scannés |
| npm runtime | **25 vulnérabilités** | 4 high, 4 moderate, 17 low |
| npm complet | **29 vulnérabilités** | 2 critical, 5 high, 4 moderate, 18 low |
| npm signatures | **VERT** | 528 signatures, 53 attestations provenance |
| `boby.service` | **ACTIF** | Health local/externe 200, 0 restart |
| Tunnel GPU | **ROUGE** | Plus de 2 300 restarts, connexion refusée |
| Backup/restore | **ROUGE** | Aucun backup Ubuntu récent/restore démontré |
| Frontend live | **RENDU** | Headers forts; Access Cloudflare non observé |

**Effet de bord découvert :** `make build` s'exécute dans le checkout servi et écrit `dist/web`. Le build
de cet audit a remplacé les assets live sans restart. Les sources étaient identiques au commit courant,
mais ce comportement est le finding MED-22.

## 4. Finding critique

### CRIT-01 - Chaîne supply chain runtime vers root

Ce finding est une **seule chaîne à deux maillons**. Le premier maillon est haut isolément; la combinaison
observée avec le second produit l'impact critique.

#### Maillon A - MCP npm non épinglé exécuté automatiquement

**Preuves** : `src/server/app.ts:1896`, `src/server/mcp/gateway/bootstrap.ts:193-203,258-265`,
`src/server/mcp/gateway/adapters/filesystem.ts:181-224`.

Au boot, `bootstrapToolsRegistry()` connecte l'adaptateur filesystem qui lance
`npx -y @modelcontextprotocol/server-filesystem`. Le paquet n'est ni dépendance exacte, ni locké, ni
vérifié par digest. Process et cache npm live ont été observés. npm confirme qu'un paquet absent est
téléchargé dans le cache puis exécuté et que `--yes` supprime la confirmation :
[documentation officielle npm exec](https://docs.npmjs.com/cli/v11/commands/npm-exec/).

`safeEnv` n'est pas une frontière : le child conserve le même UID et HOME. Le socket Docker rootless et
le `/proc` parent sont potentiellement accessibles avec ce même UID; ils doivent être considérés exposés
tant qu'une isolation par UID/namespace distinct n'en apporte pas la preuve contraire.

**P0** : supprimer tout `npx -y` runtime; dépendance exacte verrouillée/vérifiée au build; child sous UID
distinct ou micro-VM/conteneur rootless, HOME vide, proc parent masqué, aucun Docker, FS minimal RO et egress
refusé.

#### Maillon B - RCE backend vers root sans mot de passe

**Preuve dépôt** : `deploy/systemd/boby.service:36-45`. **Runtime** : le service tourne sous `ubuntu`;
`/etc/systemd/system/boby.service.d/repair.conf` force `NoNewPrivileges=false`; `sudo -n -l -U ubuntu`
retourne `(ALL) NOPASSWD: ALL`. Le live contredit donc l'unité versionnée.

Cette configuration transforme la RCE du maillon A, un MCP, une dépendance ou une vérification de dépôt
compromise en root immédiat.

**P0 immédiat** : retirer `NOPASSWD: ALL`; rétablir NNP; compte `boby` dédié sans shell/SSH/Docker/sudo;
opérations privilégiées derrière un broker minimal à protocole fermé; contrôle automatique de dérive.

## 5. Findings hauts

### HIGH-01 - Vérification automatique de dépôts avec fallback hôte

**Preuves** : `src/server/engine/verify_step.ts:46-72,79-107,174-218,221-251`,
`src/server/engine/run_engine.ts:349-363`.

La vérification active par défaut découvre `package.json`, `Makefile` et pytest; le mode `auto` peut retomber
sur l'hôte. `make` et pytest n'ont pas de backend sandbox équivalent. Un dépôt contrôlé peut faire exécuter
ses scripts après un run. **Fix** : supprimer le fallback; sandbox obligatoire et exception ponctuelle
confirmée.

### HIGH-02 - Bearers de session en clair et fichiers lisibles localement

**Preuves** : `src/server/db.ts:1838-1877`, `src/server/app.ts:716-729,753-765,787-801`.

`auth_sessions.id` contient le cookie brut et le SID est journalisé comme acteur/payload. En live,
`data/council.sqlite` est `0644`, `data/audit.jsonl` `0664`, plusieurs dossiers/logs `0755/0775`.
Un autre compte/process local peut voler une session. **Fix** : UMask 0077, 0700/0600, HMAC de lookup du SID,
identifiant audit différent, puis révocation globale.

### HIGH-03 - SSRF MCP par redirect, rebinding et HTTP clair

**Preuves** : `src/server/mcp/external/ssrf_guard.ts:133-162`,
`src/server/mcp/external/client.ts:287-307,372-386`.

Seule l'URL initiale est validée; `fetch` suit les redirects et la résolution n'est pas liée à la connexion.
Un serveur public peut atteindre loopback, privé, Tailscale ou metadata. `http:` peut aussi exposer bearer et
données. **Fix** : HTTPS obligatoire; redirects manuels revalidés; connexion à l'IP résolue validée;
limite de hops et egress proxy fail-closed.

### HIGH-04 - Le MCP externe décide lui-même de la confirmation

**Preuves** : `src/server/mcp/external/discovery.ts:55-70,95-123`,
`src/server/agentic/loop.ts:407-428`.

`readOnlyHint` distant ou un nom ressemblant à une lecture peut mettre `requires_confirm=false`.
**Fix** : tout externe confirmé par défaut; exception seulement par politique locale versionnée, liée au
serveur, version et schéma exacts.

### HIGH-06 - Les tests altèrent le miroir d'audit production

**Preuves** : `scripts/test-all.mjs:85-88`, `src/server/db.ts:1297-1302,1390-1396`,
`src/server/workflows/audit_log.ts:11-23`.

Le runner isole DB/logs mais pas `BOBY_AUDIT_JSONL_PATH` ni les artefacts workflows. `make test` a modifié
`data/audit.jsonl`, `data/workflows/audit.log.jsonl` et `missing_tools.md`; des DB temporaires alimentent donc
le miroir live. **Fix** : `mkdtemp` unique, redirection de tous artefacts/cache et test sentinelle avant/après.

### HIGH-07 - Gates sécurité CI faux-verts

**Preuves** : `Makefile:27-32`, `.github/workflows/security.yml:46-78,116-121`.

`npm audit`/`pip-audit` finissent par `|| true`; Trivy n'a pas `exit-code: '1'`; SARIF est non bloquant et
Code Scanning non actif. Le défaut Trivy est bien 0 même avec findings :
[Trivy Action](https://github.com/aquasecurity/trivy-action),
[codes de sortie Trivy](https://github.com/aquasecurity/trivy/blob/main/docs/guide/configuration/others.md).

**Fix** : audit runtime et Trivy bloquants; exceptions VEX justifiées, datées et expirables; erreur si SARIF
attendu mais non ingéré.

### HIGH-08 - Dépendances runtime vulnérables et WS sans plafond

`npm audit --omit=dev` retourne 4 high. `ws@8.20.1` est atteignable via `@fastify/websocket`; aucun
`maxPayload` n'est fixé, avant l'assemblage des fragments. L'avis OOM est corrigé en `8.21.0` :
[GHSA-96hv-2xvq-fx4p](https://github.com/advisories/GHSA-96hv-2xvq-fx4p).

Les autres chemins high passent par `form-data`, `hono` et `undici` via Stagehand/MCP/E2B. **Fix** : mettre
à jour `ws` et chaînes transitives; `maxPayload`, quotas, timeouts; VEX seulement après preuve d'inatteignabilité.

### HIGH-09 - Backup et restauration VPS non démontrés

**Preuves** : `scripts/backup.sh:25-48`, `docs/OPS.md`.

Le script dépend du Keychain macOS `security`, absent sur Ubuntu. Aucun timer/service versionné; deux
snapshots locales en clair et `0644` ont été observées, sans preuve de fraîcheur ni restore drill. Le lock peut rester après crash et certaines
absences sortent 0. **Fix** : snapshot SQLite cohérent, chiffrement avant sortie hôte, offsite immuable,
métriques d'âge/échec et restauration automatisée sur environnement jetable.

### HIGH-10 - Modèle distant par défaut en HTTP public

**Preuves** : `src/server/mcp/gateway/adapters/boby_local.ts:8,55-63,100-110`, `.env.example:27`.

L'adaptateur a une URL publique `http://` par défaut et transmet les prompts sans TLS/token; le tunnel sûr est
actuellement en boucle de restart. **Fix** : aucune URL par défaut; endpoint explicite; loopback via tunnel à
host key épinglée, Tailnet ou mTLS; jamais de fallback public.

### HIGH-11 - Projets, logs et backups trop lisibles

**Preuves** : `deploy/systemd/boby.service:36-45`, `src/server/logger.ts:12`, modes live.

Au-delà de la DB/session traitée en HIGH-02, les logs, backups, projets et worktrees sont trop lisibles;
pas de `UMask=0077`, modes non forcés à la création. **Fix** : migration atomique, UID dédié, ACL minimales,
modes explicites et contrôle au boot.

## 6. Findings moyens

| ID | Finding et preuve | Impact | Correctif |
|---|---|---|---|
| MED-01 | WS authentifié seulement au handshake, `app.ts:593-652` | Logout/revoke/expiration n'arrêtent pas le socket | Registre session->sockets, fermeture et durée max |
| MED-02 | Origin très large/absent accepté, `app.ts:400-458` | CSWSH/clients privés plus faciles sous préconditions | Allowlist exacte par environnement |
| MED-03 | `trustProxy` absent + lockout, `app.ts:488,550` | 5 échecs peuvent verrouiller l'IP cloudflared partagée | Proxy local explicite, identité fiable, rate limit edge |
| MED-04 | Classroom WS sans auth/Origin si la feature est activée, `routes/classroom.ts:12,145-176` | UUID divulgué expose logs/coûts/statut | Même guard que WS principal |
| MED-05 | Web Push valide seulement `https://`, `push/routes.ts:63-87`, `notify.ts:39-52` | SSRF privé/link-local/rebinding | Validation host/IP aux deux étapes ou allowlist providers |
| MED-06 | HMAC confirmation signe seulement args, `human_confirm.ts:38-45`; AES-GCM sans AAD, `credentials.ts:94-118` | Altération tool/user/expiry/décision ou transplant ciphertext si DB modifiée | Sous-clés HKDF, enveloppe canonique, MAC décision, AAD |
| MED-07 | WORM ancre malgré chaîne invalide, `audit_worm_wire.ts:68-85`, `index.ts:126` | Checkpoint d'une tête compromise, pas de reconcile | Bloquer, alerter, readback et contrôle Bucket Lock |
| MED-08 | 21 fichiers de tests hors runner, aucune couverture | Régressions non vues, règle 80 % fictive | Découverte unique, LCOV, diff coverage, zéro-test/skips bloquants |
| MED-09 | `tests/server/connectors/pool.test.ts:8-115` peut appeler de vrais providers | Coûts/fuite et test obsolète | Réécriture hermétique avec réseau refusé |
| MED-10 | Ancien eval echo 5/12 et zéro cas peut sortir 0 | Signal qualité faux | Migrer vers harness moderne, échec sur zéro cas |
| MED-11 | Timer boot health non stocké, pas anti-overlap, `health/monitor.ts:189-237` | Intervalles fantômes et checks concurrents | Pattern `bootTimer + cycleRunning`, tests lifecycle |
| MED-12 | Sorties child non bornées, kill incomplet, `connectors/process.ts:117-215`, `telegram/council.ts:170-202` | OOM/enfants survivants | Caps, troncature, groupe contrôlé, SIGKILL garanti |
| MED-13 | PTY lance bash sans quota/TTL, `terminal_pty.ts:181` | DoS processus | Quotas global/session, TTL idle/pending, cleanup |
| MED-14 | Telegram groupe autorisé par chat, `handlers.ts:63-67,223-228` | Membre déclenche coûts/jobs | User allowlist sur toute entrée active |
| MED-15 | Tags mutables dans `docker-sandbox.ts:158` et `egress_net.ts:32`; images lab sur le daemon rootless partagé observées au runtime | Substitution et blast radius entre prod/lab | Digests/attestations; daemon ou hôte cyber séparé |
| MED-16 | Allowlist large, `.gitleaks.toml:32-53`; `asi01_detector.ts` exclu par `.semgrepignore:11-20` mais rescanné par pre-commit; le hook reformate aussi 18 fichiers baseline | Gate obligatoire rouge et scans incohérents | Allowlists précises; aligner l'exclusion hook; nettoyer la baseline dans un commit séparé humain |
| MED-17 | OTel absent de `package.json`/unité; compose Jaeger public en mémoire, `infra/observability/docker-compose.yml:18` | Incidents invisibles et promesse non tenue | OTel/pino/SLO, bind local/Tailnet et alertes |
| MED-18 | Aucun IaC trouvé pour UFW/Access/Tailscale/RunPod/drop-ins/timers; dérive systemd live démontrée | VPS non reconstructible | IaC sans secrets, drift checks et exercice rebuild |
| MED-19 | Access MFA annoncé, `docs/INFRA_ARCHITECTURE_v1.md:94`; requête HTTP observée directement en 200 | L'observation ne prouve pas l'absence de policy, mais révèle une dérive possible | Vérifier la console/policy ou corriger la doc |
| MED-20 | Tunnel GPU live en auto-restart et `StrictHostKeyChecking=no` dans l'unité non versionnée | Indisponibilité et MITM | Host key pin, backoff, circuit breaker, health gate |
| MED-21 | `run_code` E2B absent des maps, `e2b_sandbox.ts:45`, `bootstrap.ts:91-96,135-140` | Rupture de confirmation/coût/egress; exécution distante, pas RCE hôte démontrée | Confirmation forcée, budgets et test bootstrap |
| MED-22 | `make build` écrit dans `dist/web` servi live | Promotion/rollback contournés par un opérateur autorisé | Build hors prod, release immuable et promotion atomique |
| MED-23 | Logger maison avec `console.log/error` et sans niveaux pino, `logger.ts:1-54` | Violation AGENTS, PII INFO non gouvernable malgré le redactor utile | Pino structuré, redact rules et niveaux explicites |
| MED-24 | Egress accepte IPv4 privées/link-local canoniques, `egress_net.ts:21-23,64-85`, gate OFF par défaut | SSRF interne/IMDS si la cage est activée | Rejet post-DNS, deny privé/link-local sauf cible explicite |
| MED-25 | Snapshot marketplace contient de nombreux `npx -y` non versionnés, `marketplace/snapshot.ts:48-359`; gate stdio OFF | Supply chain hôte conditionnelle à l'opt-in | Versions/digests exacts et exécution isolée |
| MED-26 | Le marketplace stocke les secrets stdio, `install.ts:124-139`, mais le client ne les injecte pas au child, `external/client.ts:122-132,372-386` | Installations one-click à secret déclarées OK mais non fonctionnelles | Env allowlist dédiée au serveur, jamais héritage global |
| MED-27 | Auto-install npm/pip hôte si flag + execute, `gateway/install.ts:224-262`, env hérité | Package non fiable exécutable avec secrets sous préconditions | Garder OFF; sandbox/UID/env vide/version exacte |
| MED-28 | Cloudflared observé root sans sandbox systemd | Compromission du tunnel à fort impact | UID dédié et protections systemd minimales |
| MED-29 | SSH live autorise root par clé et forwarding; port 22 public | Surface admin plus large que nécessaire | AllowUsers, root interdit, forwarding fermé, source Tailnet/VPN |
| MED-30 | Compose dit isolation max mais rootfs/repo RW, egress et host gateway, `infra/sandbox/docker-compose.yml:1-82` | Agent dev peut modifier dépôt et sortir sur Internet | Profil distinct, RO par défaut, egress explicite, aucun host gateway |

Fastify précise que les informations proxy sont non fiables sans `trustProxy` configuré :
[Fastify Request](https://fastify.dev/docs/latest/Reference/Request/). Cloudflare fournit l'IP client à
l'origine via `CF-Connecting-IP` :
[Cloudflare HTTP headers](https://developers.cloudflare.com/fundamentals/reference/http-headers/).

Pour MED-07, Bucket Lock protège bien suppression/écrasement pendant la rétention et ses règles sont
relisibles : [R2 Bucket Locks](https://developers.cloudflare.com/changelog/post/2025-03-06-r2-bucket-locks/),
[API Bucket Lock](https://developers.cloudflare.com/api/resources/r2/subresources/buckets/subresources/locks/).

Node permet nativement couverture et seuils ligne/branche/fonction; l'absence de gate n'est donc pas une
limite de l'outil : [Node.js test coverage](https://nodejs.org/api/test.html).

## 7. Findings bas et dette

- **LOW-01** : `/health` expose version/uptime; versions divergentes : health `0.92.0`, package `0.1.0`,
  API `0.2.1-audit-fixes`.
- **LOW-02** : apex et `www` servent l'app sans redirection canonique.
- **LOW-03** : bundle principal >500 kB; découpage différé après les P0.
- **LOW-04** : `--test-force-exit` masque des handles; `/tmp` déterministe; assertions parfois ambiguës.
- **LOW-05** : 60 fichiers web TS/TSX, un seul test pur, aucun test composant/E2E boby en CI.
- **LOW-06** : `db.ts` ~2 976 lignes, `app.ts` ~2 034, `orchestrator.ts` ~1 292, 105 imports du singleton DB,
  frontend/CSS monolithiques.
- **LOW-07** : `tsconfig` ne couvre que `src`; tests externes/Python hors typecheck/lint; pytest absent.
- **LOW-08** : Node 22 reste LTS mais Node 24 est la LTS récente; planifier et tester la migration :
  [calendrier officiel Node.js](https://nodejs.org/en/about/previous-releases).

## 8. Ce qui est bon et doit être gardé

1. Chaîne d'audit HMAC-SHA256 avec sous-clé HKDF et tests d'atomicité.
2. R2 WORM : endpoint account-bound, HTTPS, SigV4, timeout, erreurs scrubées, dédup/single-flight; 37 tests
   ciblés verts et tick/journal local récent observé. Objet distant et Bucket Lock non vérifiés indépendamment.
3. Auth : token 256 bits, comparaison constante, cookie HttpOnly/Strict/Secure, hook `/api` fail-closed,
   OAuth state/PKCE/consume atomique.
4. HSTS, CSP stricte, XFO DENY, nosniff, COOP/CORP et referrer policy.
5. SQL paramétré, subprocess généralement args/sans shell, redirects média revalidés, sorties LLM/tool
   considérées non fiables, aucun XSS React concret trouvé.
6. Docker rootless et profils avec cap-drop ALL, NNP, rootfs RO, limites CPU/RAM/PID, réseau coupé.
7. Actions tierces épinglées par SHA et signatures/provenance npm vérifiées.
8. Bonne densité backend sur audit, auth, SSRF, workflows, abort/timeout/concurrence; DB temporaires et DI.
9. Backend sur loopback, UFW inbound deny, Tunnel actif, socket Docker non public.
10. Capacité CPU/RAM/disque saine.

## 9. Ce qui est à jeter ou remplacer

| Élément | Décision |
|---|---|
| `npx -y` non versionné au runtime | **Supprimer** |
| `NOPASSWD: ALL` et drop-in retirant NNP | **Supprimer immédiatement** |
| Fallback sandbox -> hôte pour vérifier un dépôt | **Supprimer** |
| URL RunPod publique HTTP par défaut | **Supprimer** |
| `|| true` sur audits et Trivy non bloquant | **Supprimer** |
| `pool.test.ts` actuel | **Réécrire hermétiquement** |
| Ancien eval echo comme signal qualité | **Supprimer des workflows/docs ou remplacer par le harness moderne** |
| Backup macOS présenté comme backup Ubuntu | **Remplacer** |
| Tags Docker sans digest | **Remplacer par digest attesté** |
| Checkout/build partagé avec production | **Remplacer par releases immuables** |

## 10. Plan de remédiation

### P0 - 0 à 24 heures

1. Révoquer `NOPASSWD: ALL`, remettre NNP, UID dédié et preuve effective après restart.
2. Désactiver auto-bootstrap filesystem jusqu'au remplacement de `npx -y` par artefact exact isolé.
3. Désactiver tout fallback de vérification sur l'hôte.
4. Fermer permissions DB/audit/logs/backups/projets et révoquer toutes les sessions.
5. Retirer l'endpoint modèle HTTP public; garder l'adapter indisponible tant que le tunnel sûr est HS.
6. Séparer checkout live et build/test; release immuable/rollbackable.
7. Geler les déploiements autonomes jusqu'à preuve des six points.

**Sortie P0** : UID sans sudo/Docker, NNP effectif, aucun package/script non verrouillé sur hôte, fichiers
0600/dossiers 0700, sessions renouvelées, release immuable, tests d'acceptation verts.

### P1 - 2 à 7 jours

1. Corriger SSRF redirect/rebinding/HTTP et confirmations MCP/E2B.
2. Hacher les sessions; corriger WS revoke, Origin, proxy IP et quotas PTY/WS.
3. Mettre à jour les high, `ws`, `maxPayload`; audits npm/Trivy bloquants.
4. Isoler tests; découverte unique; ASI01/evals modernes en CI; diff coverage >=80 % réel.
5. Backup Ubuntu chiffré/offsite et restore drill réussi.
6. Tunnel GPU : host key, health gate, backoff/circuit breaker.
7. WORM : refuser chaîne invalide, readback R2, contrôle Lock et alertes.

### P2 - 2 à 6 semaines

1. Versionner l'infra réelle; séparer daemon/images cyber de production.
2. Câbler OTel/pino/SLO et alertes auth/audit/WORM/backup/tunnel/queues/sandbox.
3. Enveloppes cryptographiques complètes, AAD et sous-clés dédiées.
4. Tests composants et E2E login/chat/mission/approval/cancel/outils/erreurs réseau.
5. Extraire progressivement routes/repositories des monolithes, sans réécriture globale.
6. Digests/attestations, SBOM, VEX et provenance de release.

## 11. Critères de réouverture autonome

- aucun process Boby/child ne peut obtenir root, Docker ou secrets hors périmètre ;
- aucun package/script non verrouillé ne s'exécute au runtime ou sur l'hôte ;
- sessions jamais stockées/loggées en bearer, permissions minimales ;
- SSRF et confirmations externes fail-closed avec tests adversariaux ;
- build/test/déploiement séparés, reproductibles et rollbackables ;
- gates dependency/Trivy/secret/coverage réellement bloquants ;
- backup chiffré récent, restauration prouvée et alerting ;
- WORM refuse chaîne invalide et vérifie l'ancre distante ;
- tunnel modèle et cages authentifiés, observables, sans fallback public/hôte.

## 12. Limites

- Pas de pentest authentifié UI, charge, fuzzing protocolaire ou exploitation réelle.
- Pas d'accès de contrôle aux consoles Cloudflare Access/R2, Doppler, Tailscale, E2B ou RunPod; seul le
  tick/journal WORM local a été observé, pas l'objet distant ni sa règle de rétention.
- Pas de scan CVE exhaustif de chaque image ni validation complète de provenance binaire.
- Les 201 détections Gitleaks de `mythos/` sont des données lab non suivies; aucun secret n'est reproduit.
- Semgrep zéro ne remplace pas la revue architecturale. Le workflow obligatoire `pre-commit --all-files`
  reste rouge sur la baseline; les modifications automatiques hors périmètre ont été annulées.
- Le build d'audit a révélé et déclenché le remplacement implicite des assets live; sources inchangées.
- Ce rapport décrit une chaîne d'élévation root live. Ne pas le pousser dans un dépôt public avant P0;
  produire une version publique expurgée si nécessaire.

## 13. Conclusion

Boby n'est pas à jeter. Son noyau sécurité contient de vraies bonnes décisions, surtout audit HMAC, ancrage
externe, primitives auth, headers et cages. Le problème est leur jonction avec l'hôte réel : process trop
privilégié, exécutions dynamiques hors frontière, permissions faibles, CI non bloquante et exploitation non
reconstructible.

La bonne stratégie n'est pas une réécriture : casser d'abord la chaîne
`entrée non fiable -> exécution UID backend -> sudo root`, rendre les gates honnêtes, prouver la récupération
et rendre les releases immuables. Le socle restant mérite d'être conservé et renforcé.
