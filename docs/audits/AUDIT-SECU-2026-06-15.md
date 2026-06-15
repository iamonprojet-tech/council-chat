# Audit de sécurité adversarial — boby (council-chat)

- **Date** : 2026-06-15
- **Cible** : `council-chat` @ commit `aadeb49` (branche `main`), TypeScript/Node, ~75k LOC (`src/`).
- **Méthode** : audit adversarial multi-modèles. Le raisonnement d'attaque/critique est délégué à des modèles tiers **n'ayant pas écrit ce code** (Gemini 3.x, Grok, GPT/Codex) pour l'indépendance ; l'orchestration, les outils et les preuves exécutées sont de l'orchestrateur.
- **Principe** : *aucune affirmation sans preuve exécutable*. Chaque finding « confirmé » a une commande + sa sortie réelle. Les vecteurs non prouvés sont en section « hypothèses non confirmées ».
- **Sûreté d'exécution** : tout a tourné sur une **copie jetable** (`/tmp/boby-audit-20260615`, clone local, remote ≠ GitHub), **jamais la prod** (`myboby.org`). Aucun secret réel manipulé, aucun appel sortant vers Gmail/GitHub de prod. L'IMDS (`169.254.169.254`) **n'a pas été contacté** : la preuve d'impact SSRF utilise un serveur loopback local contrôlé.
- **Statut** : audit **lecture seule**. Aucune correction appliquée. Les remédiations sont des recommandations.

## 0. État vérifié (sorties réelles)

| Élément | Vérifié |
|---|---|
| Repo / commit | `aadeb49`, working tree clean, copie jetable isolée |
| Canaux modèles tiers | Gemini ✅ (`OK_GEMINI`), Grok ✅ (`OK_GROK`), Kimi ❌ absent. Codex (GPT) ✅ dispo (critic) |
| Outils sécu | semgrep 1.164.0 ✅, gitleaks 8.21.2 ✅, trivy/grype/bandit ❌ absents |
| SAST (semgrep, packs community) | 480 fichiers, **136 règles, 0 finding** — *peu probant* (règles pro indisponibles), complété par règles/grep custom + revue manuelle |
| Secrets committés (gitleaks) | arbre de travail **0** + historique git **0** |
| Dépendances (`npm audit`) | 24 vulns : 2 critical (shell-quote/concurrently, **dev**), 3 high (esbuild/vite/@vitejs, **dev/build**), moderate jsondiffpatch XSS + ai-sdk DoS |

> Note méthodo : 0 finding semgrep sur des packs community ≠ code sûr. La valeur de cet audit vient de la cartographie ciblée des sinks, du threat-model tiers et des PoC exécutés, pas du SAST générique.

---

## 1. Findings confirmés (triés par exploitabilité × impact)

### 🔴 F1 — SSRF : la blocklist d'IP internes est contournée par l'IPv4-mapped IPv6 — **HIGH**
- **Localisation** : `src/server/mcp/external/ssrf_guard.ts:36-43` (`isBlockedIp`), `:74-80` (`assertPublicHttpUrl`) ; absence de second contrôle au fetch `src/server/mcp/external/client.ts:284`.
- **Classe** : CWE-918 (SSRF) / OWASP A10 / ATT&CK T1190.
- **Cause** : pour une adresse reconnue IPv6 (`net.isIP === 6`), le guard ne reconnaît l'IPv4-mappée **que** via la regex *dotted* `^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$`. Les autres représentations de la même adresse échappent. Comme c'est une **IP littérale**, il n'y a pas de résolution DNS → le seul filet est cette regex.
- **Preuve exécutée** :
  ```
  isBlockedIp("169.254.169.254")        -> BLOCKED   (contrôle)
  isBlockedIp("::ffff:169.254.169.254") -> BLOCKED   (forme dotted)
  isBlockedIp("::ffff:a9fe:a9fe")       -> ALLOWED   ← bypass (= 169.254.169.254)
  isBlockedIp("0:0:0:0:0:ffff:a9fe:a9fe") -> ALLOWED ← bypass (forme longue)
  isBlockedIp("64:ff9b::a9fe:a9fe")     -> ALLOWED   ← bypass (NAT64)
  new URL("http://[::ffff:169.254.169.254]/").hostname == "[::ffff:a9fe:a9fe]"  ← Node normalise en hex : même la forme dotted en URL bypasse
  assertPublicHttpUrl("http://[::ffff:a9fe:a9fe]/")  -> NE THROW PAS
  ```
  Impact prouvé (cible **loopback locale**, pas l'IMDS) : serveur HTTP local sur `127.0.0.1:PORT` ; `assertPublicHttpUrl("http://[::ffff:7f00:1]:PORT/")` passe **et** `fetch` récupère le body → **SSRF confirmée vers une ressource interne**. Mécanisme identique pour `169.254.169.254` (métadonnées cloud), `127.0.0.1:8787` (l'app), le mesh Tailscale `100.64/10`.
  PoC : `.audit/poc_ssrf.ts` (rejoué : `node .audit/poc_ssrf.ts`).
- **Atteignabilité** : `POST /api/mcp/servers` (transport `http`), **authentifié** (hook `/api/*`) mais le kill-switch `mcp.external.routes.enabled` est **TRUE par défaut**. Vecteur réaliste : auto-enregistrement d'un serveur MCP induit par injection de prompt, ou session compromise.
- **Remédiation** : avant `isBlockedIp`, **canonicaliser** toute IPv6 ; si IPv4-mapped (`::ffff:0:0/96` quelle que soit la notation) ou NAT64 (`64:ff9b::/96`), extraire l'IPv4 embarquée et la re-tester ; bloquer aussi `::ffff:0:0/96` par défaut. **Pinner l'IP résolue** pour le fetch effectif (anti-rebinding, voir aussi *hypothèses non confirmées*).

### 🟠 F3 — Le filet d'approbation « indépendant » du routeur est conditionnel à un flag — **MEDIUM** (config-dépendant)
- **Localisation** : `src/server/router/route_and_run.ts:84-86` et `:95` ; `src/server/council/brain_config.ts:18` ; `src/server/engine/config.ts:9,25` ; câblage `src/server/orchestrator.ts:601-606`.
- **Classe** : CWE-862 (Missing Authorization) / OWASP LLM01 (indirect) / ATT&CK T1059.
- **Cause** : le gate `if (decision && wantsAct)` qui force `requires_approval` pour une action ne s'exécute **que si `decision` est défini**, c.-à-d. si `brain.router.enabled === "true"` (**défaut OFF**). En mode keyword par défaut (`route = routeIntent(text)`, `decision = null`), le gate est sauté → `if (wantsAct) await runAct()` appelle directement `runEngine(goal=text)`. `intent_router.ts:48` classe en `"act"` sur simple présence d'un mot-clé d'action. `engine.plan_approval.enabled` est aussi **OFF par défaut**.
- **Conséquence** : si `engine.enabled=true` (opt-in) + défauts (`brain.router.enabled=false`, `engine.plan_approval.enabled=false`), un message non-fiable contenant un mot-clé d'action (chat **ou** Telegram) déclenche un run moteur **sans surface d'approbation au niveau routing**. Les écritures externes Gmail/GitHub **restent** gatées par `requires_confirm` ; l'impact est l'exécution autonome (fichiers/commits workspace, outils low-risk) sans clic explicite.
- **Preuve** : défauts vérifiés (`getSetting(...) === "true"` requis partout) ; câblage `canAct: isEngineEnabled()`, `runAct: () => runEngine(...)`. Le commentaire `route_and_run.ts:90-94` qualifie ce gate d'« enforceur indépendant » — **sur-vendu** : il n'est indépendant que sous le cerveau.
- **Non prouvé** : l'état réel de `engine.enabled` / `plan_approval` sur la prod (cf. hypothèses non confirmées). D'où MEDIUM, pas HIGH.
- **Remédiation** : appliquer le filet `kind=act ⇒ requires_approval` **dans les deux modes** (matérialiser une décision aussi dans le chemin keyword par défaut, comme c'est déjà fait dans le fallback LLM-KO l.81).

### 🟠 F2 — Redaction défaillante sur tous les `PREFIX_*_API_KEY=` (fuite locale de secrets) — **MEDIUM**
- **Localisation** : `src/server/redact.ts` (motif credential-assign, ~l.57-59) ; désaligné de `src/server/services/env_scrub.ts:30-34`.
- **Classe** : CWE-532 (Insertion of Sensitive Info into Log) / OWASP A09.
- **Cause** : le motif générique `…api_?key…` exige une frontière de mot `\b` ; or `_` est un *word char*, donc `PREFIX_API_KEY=` ne matche pas (seul `api_key=` nu est redacté).
- **Preuve exécutée** (`.audit/poc_redact.ts`, `poc_redact2.ts`) :
  ```
  ANTHROPIC/OPENAI/GITHUB/GOOGLE/AWS/Bearer  -> REDACTED
  PERPLEXITY_API_KEY=pplx-…    -> CLEARTEXT
  COMPOSIO_API_KEY=comp_sk_…   -> CLEARTEXT
  OPENROUTER_API_KEY=sk-or-…   -> CLEARTEXT
  BRAVE_SEARCH_API_KEY=…       -> CLEARTEXT
  TAVILY_API_KEY / FAL_KEY / E2B_API_KEY -> CLEARTEXT
  ```
- **Impact** : si une de ces valeurs atterrit dans un log JSONL (`logger.ts` → `redactDeep`), un message WS executor ou la télémetrie, elle fuit **en clair**. `COMPOSIO_API_KEY` est particulièrement sensible (accès à toutes les actions Gmail/GitHub OAuth-managées). Fuite **locale** (pas un canal d'exfil direct prouvé) → MEDIUM.
- **Remédiation** : (1) ajouter un motif `\b[A-Z0-9_]*_?(API_)?KEY\s*[=:]\s*\S+` ; (2) couvrir les préfixes connus (`pplx-`, `comp_sk_`, `sk-or-`, `tvly-`, `e2b_`) ; (3) faire de `env_scrub.SECRET_ENV_KEYS` la source unique partagée avec `redact.ts`.

### 🟡 F9 — Cookie de session sans attribut `Secure` par défaut — **LOW→MEDIUM**
- **Localisation** : `src/server/app.ts:703-709` — `secure: secureCookie` où `secureCookie = (COUNCIL_COOKIE_SECURE ?? "").toLowerCase() === "true"` (**défaut FALSE**).
- **Classe** : CWE-614 (Sensitive Cookie Without 'Secure') / OWASP A05.
- **Preuve** : `httpOnly:true` + `sameSite:"strict"` posés, mais `secure` dépend d'un flag **opt-in** absent par défaut.
- **Impact** : la prod est exposée publiquement via Cloudflare Tunnel (`myboby.org`) ; sans `Secure`, le cookie de session est émis sur tout hop HTTP (LAN/Tailscale `http://100.x:8787`, leg origin du tunnel s'il n'est pas TLS) → interception/hijack possible malgré `httpOnly`/`sameSite`. Atténué si tout l'accès est strictement HTTPS.
- **Remédiation** : `secure: true` par défaut en prod (dériver de `NODE_ENV==="production"` plutôt qu'un flag opt-in), `COUNCIL_COOKIE_SECURE=false` réservé au dev local HTTP.

### 🟡 F5 — Secrets au repos en clair (`secrets.json`) sur Linux — **MEDIUM** (par design mono-user)
- **Localisation** : `src/server/keychain.ts:19-41` — backend Linux = `~/.config/council-chat/secrets.json`, JSON **clair**, perms 0600 (dossier 0700).
- **Classe** : CWE-312 (Cleartext Storage) / OWASP A02.
- **Impact** : tout process tournant sous l'uid `ubuntu` (ou une privesc locale) lit le token de session applicatif, la clé privée VAPID, et les secrets tiers stockés. `BOBY_GATEWAY_KEY` (master AES/HMAC) est **env-only** (meilleur). Menace = local même-uid, **pas** distant. Choix documenté pour un outil perso mono-utilisateur.
- **Remédiation** (optionnelle, vu le modèle mono-user) : chiffrer le store au repos (clé dérivée d'un secret hors-FS), ou s'appuyer sur un keyring OS ; surtout, garantir qu'aucune **sauvegarde** (`secrets.json`) ne fuite hors de la machine.

### 🟡 F4 — Chaîne d'audit forgeable avec accès DB en mode legacy/dégradé — **exploit LOW / impact HIGH**
- **Localisation** : `src/server/db.ts:1350-1386` (`insertAuditEvent`), `:1468-1576` (`verifyAuditChain`), triggers `:113-118`, `setSetting :2133` ; clé `src/server/audit_key.ts:42-61`.
- **Classe** : CWE-354 (Improper Validation of Integrity Check) / CWE-347 / OWASP A09 / ATT&CK T1565.001.
- **Cause** : hors segment HMAC, `event_hash = SHA-256(prevHash+id+ts+kind+actor+payloadJson)` est **keyless** donc re-calculable. Les triggers SQL bloquent UPDATE/DELETE via l'API, mais sont des objets de schéma **droppables** avec un accès fichier SQLite.
- **Preuve exécutée** (`.audit/poc_audit.ts`) :
  ```
  mode défaut = legacy SHA-256 (hmac_active=null)
  3 events légitimes -> verifyAuditChain {ok:true}
  setSetting('audit.chain.hmac_active','0') -> aucune validation, aucun throw
  [accès fichier] DROP TRIGGER audit_events_no_update/no_delete ; UPDATE payload ; re-hash keyless
  verifyAuditChain (après forge) -> {ok:true}   ← chaîne forgée acceptée
  ```
- **Correctif de cadrage (apporté par le critic, retenu)** : ma formulation initiale « setSetting sans validation ⇒ forge » est **trop forte**. La forge keyless ne s'applique qu'au **segment SHA-256** ; les events du **segment HMAC** (`rowid ≥ hmac_from`) ne sont pas reforgeables sans la sous-clé HKDF dérivée de `BOBY_GATEWAY_KEY` (env-only). Un attaquant avec la clé (RCE lisant `process.env`) peut toutefois resigner. La vraie défense externe = ancrage **WORM/R2**, qui est **fail-safe (ne bloque jamais l'écriture locale)** et gated.
- **Exploit** : nécessite accès écriture DB / RCE / vol disque (barre haute). Impact compliance/traçabilité élevé.
- **Remédiation** : garantir HMAC actif + WORM enforced en prod ; rejeter `setSetting` sur les clés `audit.chain.*` (les laisser uniquement à `activateHmacChain`) ; alarmer sur une bascule `hmac_active→0`.

### 🟡 F10 — L'environnement COMPLET (tous les secrets) est transmis aux subprocess MCP — **MEDIUM**
- **Localisation** : `src/server/mcp/gateway/adapters/filesystem.ts:211-217` (`env: { ...process.env, … }`) ; `src/server/mcp/external/client.ts:121` (spawn stdio, hérite l'env par défaut). *(Finding remonté par le critic Codex.)*
- **Classe** : CWE-200 / CWE-668 (Exposure to Wrong Sphere) / OWASP A08 (supply chain) / ATT&CK T1552.
- **Cause** : l'adapter filesystem lance `npx -y @modelcontextprotocol/server-filesystem` avec **tout `process.env`** → le subprocess (et `npx`, et tout postinstall npm) reçoit `BOBY_GATEWAY_KEY`, `COMPOSIO_API_KEY`, `ANTHROPIC_API_KEY`, secrets OAuth, `R2_*`, etc. `npx -y` **télécharge le paquet à l'exécution** → un paquet compromis (typosquat/supply-chain) exfiltre tous les secrets. Contraste avec le `safeEnv()` rigoureux (whitelist par préfixe) appliqué aux agents CLI (`executor.ts:339`).
- **Preuve** : code lu (`spawn("npx", [...], { env: { ...process.env, ... }})`). Le client stdio externe (`client.ts:121`) ne passe pas d'`env` restreint non plus (gated `add_stdio_enabled=false` par défaut, atténuant).
- **Remédiation** : passer un env **whitelisté** au subprocess MCP (comme `safeEnv`), n'exposant que ce dont le serveur a besoin (PATH, NPM_CONFIG_CACHE, HOME) ; jamais les secrets applicatifs.

### 🟡 F6 — Auto-approve : la taxonomie « read-only = sûr » ignore l'exfil via paramètres sortants — **MEDIUM**
- **Localisation** : `src/server/workflows/auto_approve.ts:24-29,45-94` ; activation `src/server/workflows/from_chat.ts:91-93` **et `src/server/orchestrator.ts:224-232`**.
- **Classe** : CWE-200 / OWASP A08.
- **Cause** : `canAutoApprove` bloque `{external_write, monetary, irreversible}` mais autorise `external_read` (ex. `tavily.search`, `perplexity`, `brave.search`) dont la **query** est un canal sortant ; `risk_level` défaut = `"low"` (`tools_registry.ts:210`).
- **Correctif de cadrage (critic Codex, retenu)** : ce n'est **pas** uniquement gated par `BOBY_AUTO_APPROVE_ENABLED`. Le chemin connecteur de l'orchestrateur passe **`enable_auto_approve: true`** (`orchestrator.ts:230`), et `from_chat.ts:91` active l'auto-approve si `opts.enable_auto_approve === true` **OU** l'env. Donc l'auto-approve est **actif sur le chemin proposal**, pas dormant. → MEDIUM (pas LOW).
- **Atténuants** : `canAutoApprove` n'auto-approuve que des DAG 100% read-only/low-risk ; `safetyVerdict` au dispatch bloque encore `.env`/`SECRETS.`/credentials dans les args → l'exfil se limite aux données **ne matchant pas** DANGEROUS_PATTERNS, issues du workspace/output (pas `secrets.json` : confinement `filesystem.ts:131`, variante Gemini **réfutée**).
- **Remédiation** : traiter un outil `external_read` à paramètres influençables comme canal d'exfil ; refuser l'auto-approve d'une chaîne où la sortie d'un step de lecture alimente le paramètre d'un step sortant.

### ⚪ F11 — Captures navigateur écrites en `/tmp` sans permissions restrictives — **LOW**
- **Localisation** : `src/server/mcp/gateway/adapters/browser_agent.ts:182`, `playwright.ts:146`. *(Finding remonté par le critic Codex.)*
- **Classe** : CWE-276 (Incorrect Default Permissions) / OWASP A05.
- **Constat** : `/tmp/browser_agent_screenshots` et `/tmp/playwright_screenshots` créés sans mode 0700 explicite ; les captures (potentiellement sensibles) dépendent de l'umask → lisibles par d'autres process/users locaux selon la config.
- **Remédiation** : `mkdir` mode 0700 + fichiers 0600.

### ⚪ F8 — Bypass d'auth `/api/eval/*` si `BOBY_EVAL_MODE=1` en prod — **LOW** (misconfig)
- **Localisation** : `src/server/app.ts:539-546` (bypass), `:377-383` (warning prod) ; `src/server/routes/eval.ts:150-162`.
- **Classe** : CWE-306 (Missing Authentication) / OWASP A01.
- **Statut** : les routes eval ne sont **pas enregistrées** sans le flag (404) → surface absente par défaut ; le bypass est redondant avec l'enregistrement conditionnel. En prod avec le flag, `app.ts:377` **logge un warning mais ne refuse PAS le boot**.
- **Remédiation** : refuser le démarrage (ou l'enregistrement des routes eval) si `BOBY_EVAL_MODE=1 && NODE_ENV==="production"`.

### ⚪ F7 — Kill-switch coopératif : un sous-process en vol n'est pas tué — **INFO / par design**
- **Localisation** : `src/server/autonomy/halt.ts:23-31` (contrat documenté) ; `killAllActiveRuns` (`executor.ts`) câblé au shutdown (`index.ts`), **pas** à `setAutonomyHalt` (`autonomy/routes.ts:31`).
- **Classe** : CWE-362 (TOCTOU) — *mais* contrat assumé, pas faille accidentelle.
- **Constat** : `autonomy.halt` est une annulation **coopérative** : re-checks aux frontières (`loop.ts:446/542`, `executor.ts:168`, `daemon.ts:258/284`) mais un outil déjà `spawn` (git commit, gh pr) **finit** (borné par son timeout). Overshoot ≈ 1 opération.
- **Remédiation (durcissement)** : câbler `setAutonomyHalt(true)` → `killAllActiveRuns()` pour SIGKILL des runs en vol (follow-up déjà identifié dans le code).

---

## 2. Sûr seulement par hypothèse de flag / d'infra (pas une vraie barrière dans le code)

Ces protections **ne sont pas garanties par le code seul** ; elles dépendent d'un flag activé et/ou d'une infra hôte hors-repo. À traiter comme des hypothèses, pas des acquis.

- **Containment egress de la boucle agentique** — `src/server/sandbox/egress.ts:11-14` se documente lui-même : « ⚠️ HONNÊTETÉ DU FLAG : `sandbox.egress.enabled` est de l'OBSERVABILITÉ ; l'enforcement RÉSEAU réel = la slice systemd + le wrapper sudo (`deploy/egress/`) ». **Défaut OFF**. Le code ne peut que *sonder* l'infra (`probeEgressInfra`), pas la garantir. De plus le moteur (`executor.ts`, wrapper `caffeinate`) ne passe pas par `buildContainedSpawn` → pas de containment egress sur ce chemin.
- **Intégrité de l'audit (F4)** — dépend de `hmac_active=1` **et** du secret de `BOBY_GATEWAY_KEY` **et** de l'ancrage WORM/R2 (`WORM_R2_ENABLED` + creds, fail-safe). En legacy ou après bascule, forgeable (prouvé).
- **Cage sandbox** — `BOBY_ENABLE_SANDBOX` + Docker dispo ; fail-closed si demandé sans Docker (force `stub`) — bon, mais la *cage* n'est utilisée que sur le chemin runner, pas le moteur host-spawn (`executor.ts`).
- **Gouvernance d'action (F3)** — repose sur la combinaison `brain.router.enabled` / `engine.plan_approval.enabled` / `engine.enabled`.
- **Auth eval (F8)**, **terminal** (`BOBY_TERMINAL_ENABLED` + blacklist `checkSandbox`), **classroom** (`BOBY_CLASSROOM_ENABLED`), **auto-approve (F6)** — tous gated par flags.
- **Master key en prod** — `BOBY_GATEWAY_KEY` requis en prod (`process.exit(1)` sinon, `credentials.ts:38-46`) — bonne posture fail-closed, mais dépend de l'injection Doppler/env.

---

## 3. Hypothèses non confirmées (à confier à un humain / inspection prod)

- **État runtime des flags en prod** : `engine.enabled`, `brain.router.enabled`, `engine.plan_approval.enabled`, `audit.chain.hmac_active`, `WORM_R2_ENABLED`, `COUNCIL_COOKIE_SECURE`, `BOBY_AUTO_APPROVE_ENABLED`, `BOBY_EVAL_MODE`. L'audit a porté sur le **code** (copie jetable), pas sur l'instance live. La sévérité de F3/F4/F8/F9 dépend de ces états — à vérifier sur `myboby.org` (lecture des settings, **pas** une exploitation).
- **DNS-rebinding SSRF** (résiduel, documenté `ssrf_guard.ts:11-13`) : résolution publique au connect, rebind interne au fetch suivant. Non prouvé (nécessite contrôle DNS + timing) ; le fix de pinning IP (F1) le couvre aussi.
- **jsondiffpatch (XSS)** et **ai-sdk (DoS)** : `jsondiffpatch` n'est **pas importé** dans `src/` (grep vide) → probablement transitif non utilisé pour rendre des diffs non-fiables ; `ai-sdk` (runtime) — surface DoS non caractérisée. À confirmer.
- **`memory_v2/indexer.ts:262`** : `execSync` avec template-literal (`git -C "${REPO_ROOT}" log … -n ${limit}`). `limit` (200/500 **hardcodés**) et `REPO_ROOT` (env/cwd) **ne sont pas atteignables par un input externe** → **latent**, non exploitable en l'état ; pattern à risque si jamais rendu dynamique.

---

## 4. Désaccords entre modèles (zones à creuser)

Deux critics indépendants (Grok, Codex/GPT) ont rejugé les findings. Désaccords notables :

- **F3 sévérité — 2 contre 1** : *Gemini* **HIGH** et *Codex* **HIGH** (le filet `requires_approval` est court-circuité, runEngine part direct) ; *Grok* **MEDIUM** (config-dépendant, Gmail/GitHub restent gated, comportement documenté). **Retenu : MEDIUM, mais devient HIGH si `engine.enabled=true` en prod** — la majorité des modèles penche HIGH ; trancher exige l'état prod réel des flags (cf. §3). C'est le désaccord le plus important du rapport.
- **F4 sévérité** : *Grok* **LOW** vs *Codex* **MEDIUM**. Accord sur le fond (forge legacy prouvée ; segment HMAC protégé par la clé ; WORM = défense réelle mais fail-safe). Retenu : exploit LOW / impact HIGH ≈ MEDIUM, conditionné à legacy-ou-downgrade.
- **F7 sévérité** : *Grok* **INFO** (contrat de design assumé) vs *Codex* **MEDIUM** (bug de conception : aucun AbortSignal/SIGKILL propagé). Retenu : INFO/par-design **avec** durcissement recommandé (câbler halt→killAllActiveRuns).
- **F8 sévérité** : *Grok* **LOW** (routes 404 sans le flag, redondant) vs *Codex* **HIGH** (impact : bypass auth complet si flag laissé en prod). Retenu : vraisemblance LOW (misconfig) × impact HIGH.
- **F6** : *Codex* **remonte** le finding (auto-approve actif via `orchestrator.ts:230`, pas seulement env-gated) — correction retenue contre la sous-évaluation initiale (moi + Grok).
- **F6 (variante secrets.json de Gemini)** : **réfutée** par les deux critics (confinement workspace `filesystem.ts:121-132`).

---

## 5. Prouvés solides (contrôles qui tiennent — réfutation tentée, échouée)

- **Cage Docker `buildDockerArgs`** (`jobs/docker-sandbox.ts:147-257`) : **toutes** les injections testées sont **rejetées** (`imageTag=--privileged`, `… --network=host`, `profile=unknown+imageTag`, `memoryLimit/cpuLimit/user` injectés, clé/valeur env avec espace/newline, worktree avec `:` ou relatif). `command`/`args` placés **après l'image** → exécutés dans le container, jamais en flags docker. Flags durs : `--network=none --cap-drop=ALL --security-opt=no-new-privileges --read-only --pids-limit`. PoC : `.audit/poc_cage.ts`. → **non exploitable**.
- **Gmail/GitHub (Composio)** : toutes les écritures portent `requires_confirm=true` au niveau serveur (`bootstrap.ts:93-94`) ; outils destructifs **hard-deny** au niveau adapter (GMAIL_DELETE/TRASH, GITHUB_DELETE_REPO/FORCE_PUSH) ; workflows en `pending_approval`. `gh_local`/`git_local` : `shell=false` + whitelist argv + regex (titre/tag/labels/merge_method), validation cwd realpath.
- **SQL** : prepared statements paramétrés partout (`db.prepare(...).run(?)`), pas d'interpolation.
- **MCP stdio (RCE)** : `mcp.external.add_stdio_enabled` **défaut FALSE** + `shell:false` + `parseCommandLine`.
- **SSRF voie DNS** : les notations IP décimale/octale sont normalisées par `getaddrinfo` puis bloquées par la re-vérification des adresses résolues (seul le **littéral IPv6-mapped** bypasse = F1).
- **Telegram** : refuse de tourner sans `TELEGRAM_ALLOWED_CHAT_IDS` (`telegram/index.ts:34`) ; tout message hors-allowlist rejeté.
- **Secrets committés** : gitleaks arbre + historique = **0**.

---

## 6. Dépendances (npm audit) — contexte

- **critical** `shell-quote`, `concurrently` : **devDependencies** (scripts de dev), pas le runtime servi ; `shell-quote` non importé directement par le code applicatif.
- **high** `esbuild`/`vite`/`@vitejs/plugin-react` : chaîne de **build** (RCE via registry malveillant) — pas le serveur de prod.
- **moderate** `jsondiffpatch` (XSS) : **non utilisé** dans `src/` (cf. §3) ; `ai-sdk` (DoS) : runtime, surface à caractériser.
- **Recommandation** : `npm audit fix` sur les transitifs de prod (`ai-sdk`/`@ai-sdk/provider-utils`) ; traiter les dev/build au prochain bump d'outillage (dette séparée, cf. note semgrep CI).

---

## 7. Synthèse — Top 5 risques réels (ordre de traitement)

1. **F1 — SSRF via IPv4-mapped IPv6** (HIGH, **prouvé par exécution**, atteignable authentifié par défaut). → canonicaliser les IPv6 dans `isBlockedIp` + pinner l'IP au fetch. **À corriger en premier — seul bypass réseau prouvé.**
2. **F3 — Filet d'approbation conditionnel au flag** (MEDIUM→HIGH selon prod ; 2/3 modèles disent HIGH). → forcer `kind=act ⇒ requires_approval` dans les deux modes de routeur. *Confirmer l'état prod de `engine.enabled`.*
3. **F10 — Secrets complets vers les subprocess MCP** (MEDIUM, blast radius = tous les secrets, supply-chain via `npx -y`). → env whitelisté pour les serveurs MCP.
4. **F2 — Redaction des `*_API_KEY=`** (MEDIUM, fuite locale systémique, dont `COMPOSIO_API_KEY`). → corriger le motif `\b` + source unique avec `env_scrub`.
5. **F4 — Intégrité d'audit conditionnelle** (exploit LOW / impact HIGH). → verrouiller `setSetting(audit.chain.*)`, garantir HMAC + WORM en prod.

*(Suivants : F9 cookie `Secure`, F5 secrets at-rest, F6 auto-approve, F8 eval-mode, F7 kill-switch coopératif, F11 perms `/tmp`.)*

> **Posture générale** : le code est **fortement durci** sur les sinks à fort impact (cage Docker, exec shell `shell=false`+argv, Gmail/GitHub `requires_confirm`, SQL paramétré, kill-switch multi-frontières, SSRF DNS, master key fail-closed). Les findings réels se concentrent sur (a) une **regex SSRF incomplète** (le seul bypass réseau prouvé), (b) des **garanties portées par des flags/infra plutôt que par le code** (gouvernance d'action, egress, audit), et (c) de l'**hygiène** (redaction, cookie Secure, secrets at-rest). Aucune RCE ni évasion de cage prouvée.

---

### Annexes
- PoC rejouables : `.audit/poc_ssrf.ts`, `poc_ssrf2.ts`, `poc_redact.ts`, `poc_redact2.ts`, `poc_cage.ts`, `poc_audit.ts`.
- Threat-models tiers bruts : `.audit/gemini_out.txt`, `.audit/grok_out.txt`. Critics : `.audit/grok_critic.txt`, `.audit/codex_critic.txt`.
- Cartographie condensée : `.audit/cartography_brief.md` (10 sous-systèmes, ~150 sinks).
