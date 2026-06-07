# DESIGN — Sandbox egress containment (Boby v1 étape 7)

> Suite de l'audit `docs/AUDIT_SANDBOX_EGRESS_2026-06-05.md` (verdict ⛔ NO-GO).
> **Livrable = design + prototype RÉVERSIBLE gated OFF, testable en isolation SANS
> sudo prod.** Activation prod (systemd/sudo) = runbook pour Bibi, pas un flip auto.
> Méthode : workflow 4-approches (designs indépendants, vérifs live) + synthèse +
> re-vérification manuelle de l'orchestrateur (RULE #4). Zéro invention.

---

## 0. TL;DR — recommandation

- **Primaire v1 = Approche A (egress host-level systemd)** : drop-in `IPAddressDeny=any`
  + `IPAddressAllow=` allowlist (Anthropic + localhost + tailscale + resolver) sur
  `boby.service`. **Contient le VRAI path d'autonomie write live** (le `claude` host-spawn
  reste dans le cgroup `boby.service`, donc le filtre BPF cgroup le couvre) **sans
  réécrire le code** ni casser le MCP-stdio. Robuste car **`api.anthropic.com` est sur
  un bloc IP DÉDIÉ Anthropic stable**, pas un CDN rotatif (vérifié, §3).
- **Future-proof v2 = Approche D (CLI conteneurisé + proxy allowlist par DOMAINE)** :
  prouvée e2e en isolation, immunisée à la rotation d'IP (filtrage par hostname).
  **PAS drop-in tout de suite** : trou d'intégration MCP-stdio-en-conteneur à résoudre (§5).
- **Cette session = design + scripts de preuve + drop-in candidat (NON appliqué).**
  Le câblage dans `cli_driver.ts` est **différé** (présence Bibi + résolution MCP).

---

## 1. Modèle de menace — CORRIGÉ vs l'audit du 5-juin (RULE #4)

L'audit 5-juin pointait `executor.ts:348` (host-spawn `caffeinate ...`) comme CRIT #1.
**Correction vérifiée** : `caffeinate` est **ABSENT** sur ce VPS Linux (`command -v
caffeinate` → rien) → `spawn("/usr/bin/caffeinate", ...)` échoue ENOENT → ce path est
**mort-sur-Linux**, pas le risque live.

**Le vrai path d'autonomie write LIVE** = la boucle agentique :
`run_engine.ts → runAgenticLoop → loop.ts:475 driver.complete() →
ClaudeCliToolDriver.spawnAndCapture (cli_driver.ts:316)` = `spawn("claude",
["-p","--mcp-config",…,"--allowedTools","mcp__boby__*", …], {detached:true})`
**directement sur l'hôte, réseau plein**. Les ACTIONS de l'agent sont gated aux outils
gateway `mcp__boby__*` (politique), mais le **PROCESS claude CLI a l'egress hôte complet**.
`detached:true` = setsid (nouvelle session) mais **PAS** nouveau cgroup → l'enfant reste
dans le cgroup `boby.service` (point clé pour l'approche A).

Autres surfaces : `e2b` (egress ouvert by design, **OFF**/non-configuré), `filesystem`
(écrit sur l'hôte, pas d'egress). Pas de contrôle egress host (UFW allow, `IPAddress*`
vides — confirmé audit).

---

## 2. Les 4 approches évaluées (workflow)

| # | Approche | Filtrage | Proto sans sudo | Couvre path live | CDN-robuste | Effort |
|---|---|---|---|---|---|---|
| A | systemd `IPAddressDeny/Allow` (BPF cgroup) | par **IP/CIDR** | prédicat oui (nft conteneur), directive systemd NON (sudo) | **OUI** (cgroup, 0 code) | non (mais Anthropic = /21 dédié stable) | M |
| B | proxy egress host (tinyproxy) + nft, `HTTPS_PROXY` injecté | par **domaine** | non (nft host = sudo) | via wrapper | oui | M |
| C | netns per-spawn (`ip netns` + nft) | par **IP** | via docker rootless | via wrapper | non | L |
| D | CLI **conteneurisé** (docker rootless `--internal`) + sidecar tinyproxy CONNECT | par **domaine** | **OUI, prouvé e2e** | via wrapper (voir §5) | **oui** | M |

**Faits vérifiés live (par les designers ET re-vérifiés ici)** :
- `unshare --net`/`bwrap --unshare-net` **échouent** sur cet hôte
  (`kernel.apparmor_restrict_unprivileged_userns=1`) → le banc no-sudo passe par
  **docker rootless** (socket `/run/user/1000/docker.sock`, slirp4netns).
- `systemd-run --user -p IPAddressDeny=any` = **NO-OP silencieux** (la slice user-1000
  n'a pas le controller BPF/net délégué) → la directive systemd ne se valide qu'en
  **system-scope (sudo)** → d'où le dry-run du runbook.

---

## 3. La découverte qui tranche : Anthropic = bloc IP DÉDIÉ (pas un CDN)

Vérifié ici (`getent` + `whois`) :
- `api.anthropic.com` → **160.79.104.10** (A) / **2607:6bc0::10** (AAAA).
- `whois 160.79.104.10` → **NetRange 160.79.104.0 – 160.79.111.255 = CIDR 160.79.104.0/21,
  Organization "Anthropic, PBC" (AP-2440)**. C'est un bloc **possédé par Anthropic**,
  pas un edge CDN multi-tenant.
- Par contraste : `api.openai.com` → 162.159.140.x / 172.66.x (**Cloudflare**),
  `generativelanguage.googleapis.com` → 216.239.32-38.x (**Google**) = CDN partagés,
  **non-containables par allowlist IP statique**.

⇒ Pour le **seul driver du path live (Claude)**, `IPAddressAllow=160.79.104.0/21` est
**robuste et stable** (aucune rotation à gérer). codex/gemini ne sont **pas** sur le path
d'autonomie write v1 → leur egress par-IP n'est pas requis (et serait inefficace : whitelister
un /16 Cloudflare = pas de containment).

**Prédicat A re-vérifié ici** (nft en conteneur rootless, sans sudo, sans toucher le host) :
```
policy drop ; oif lo ; ct established ; udp/tcp dport 53 ; ip daddr 160.79.104.0/21 tcp dport 443 ; ip6 daddr 2607:6bc0::/32 tcp dport 443 ; counter
```
→ `api.anthropic.com → 405` (TLS établi = **JOIGNABLE**), `1.1.1.1 → 000`,
`www.google.com → 000` (**BLOQUÉS**), drop counter = 58 paquets. **Le filtrage marche.**

---

## 4. Approche A — design (PRIMAIRE v1)

**Mécanisme.** systemd traduit `IPAddressAllow=`/`IPAddressDeny=` en un programme BPF
cgroup/skb attaché au cgroup de l'unité (kernel 6.8, systemd 255 OK). Drop-in
`/etc/systemd/system/boby.service.d/egress.conf` (candidat versionné
`deploy/egress/boby-egress.conf`, **NON appliqué auto**) :
```
[Service]
IPAddressDeny=any
IPAddressAllow=localhost
IPAddressAllow=160.79.104.0/21          # Anthropic (bloc dédié, vérifié whois)
IPAddressAllow=2607:6bc0::/32           # Anthropic IPv6
IPAddressAllow=213.186.33.99/32         # resolver OVH (si resolv.conf bascule hors 127.0.0.53)
IPAccounting=yes                        # compter les paquets bloqués (observabilité)
# Tailscale (100.64.0.0/10 / fd7a:115c:a1e0::/48) : VOLONTAIREMENT ABSENT (audit Codex HIGH).
#   /10 = exfil possible vers TOUT peer du tailnet. À n'ajouter QUE par IP /32 exacte si la
#   boucle agentique a réellement besoin de joindre un service meshé (ex. RunPod GPU) — à
#   auditer côté Bibi avant activation, défaut = retiré.
# Doppler (api.doppler.com) : VOIR §7 — `doppler run` au boot fetche les secrets ; vérifier
#   que le fallback offline ~/.doppler suffit SOUS le filtre, sinon le restart échoue.
```
**Couverture** : le `claude` host-spawn (detached, même cgroup) est filtré
automatiquement, ainsi que `npm`, `doppler`, e2b, tout sous-process de `boby.service`.
Filtre par **adresse IP destination** au niveau cgroup, indépendant du DNS.

**⚠️ Ce que A NE couvre PAS — formulation HONNÊTE (audit Codex HIGH, ne pas dire « tout
egress sauf LLM »)** :
- **Pas de filtrage de PORT** : `IPAddressAllow=160.79.104.0/21` autorise **tous ports/protocoles**
  vers ce /21 (mon test nft était port-scopé `tcp dport 443` = PLUS strict que systemd ;
  ne pas confondre les deux). Risque assumé v1 = « tout le /21 Anthropic, tous ports »
  (acceptable car bloc dédié Anthropic). Port-scoping = nft cgroup ou approche D.
- **DNS = canal d'exfil résiduel** : `IPAddressAllow=localhost` couvre `127.0.0.53`, mais
  `systemd-resolved` relaie ensuite vers l'upstream depuis **son propre cgroup** (≠ celui de
  `boby.service`) → le DNS upstream n'est **pas** filtré par cette allowlist → exfiltration
  possible via noms encodés (DNS tunneling). Mitigation (hors v1) : DNS proxy local
  allowlist/log/rate-limit, ou résolution statique Anthropic, ou approche D (`--internal`).
- **localhost / AF_UNIX / sockets** : `IPAddressDeny` ne couvre PAS les sockets Unix
  (docker rootless `/run/user/1000/docker.sock`, DBus, tailscaled local API, SSH agent) ni
  les services TCP locaux (`localhost` autorise le 8787 de boby lui-même). Pivot local possible
  → **audit explicite requis** des sockets/proxies joignables par l'uid du service (§8).

**Réversibilité** : `sudo rm /etc/systemd/system/boby.service.d/egress.conf &&
sudo systemctl daemon-reload && sudo systemctl restart boby.service` (1 séquence,
idempotente, retour exact à l'état actuel). Flag applicatif `sandbox.egress.enabled`
(défaut false) = drapeau de cohérence/observabilité côté boby (NE touche RIEN au réseau ;
l'enforcement réel = présence du drop-in).

**Risque #1 (casser le LLM)** : couper api.anthropic.com tue l'agent. Mitigations :
(a) sonde no-sudo déjà verte ; (b) **dry-run système-scope AVANT** (runbook §6) ; (c) si
Anthropic migrait de range → échec **bruyant** (pas de fuite silencieuse), rollback 1 cmd ;
(d) /21 entier (couvre le pool). DNS = 127.0.0.53 (localhost, couvert) ; resolver OVH /32 ajouté.

**Limite assumée** : par-IP seulement (pas codex/gemini CDN — hors path live) ; DNS exfil
résiduel (53 ouvert vers resolver) ; le BPF systemd ne se valide qu'en sudo (d'où dry-run).

---

## 5. Approche D — design (FUTURE-PROOF v2) + le trou MCP

**Mécanisme** (prouvé e2e par le designer, mécanisme egress reproductible) : 2 réseaux
docker rootless (`boby-egress-int` **`--internal`** = zéro route ; `boby-egress-ext` =
NAT) + sidecar **tinyproxy** (CONNECT, `FilterDefaultDeny Yes`, allowlist hostname ancrée
`^api\.anthropic\.com$`, `ConnectPort 443`) attaché aux deux. Le spawn CLI tourne sur le
réseau `--internal` avec `https_proxy=http://boby-egress-proxy:8888` → seule sortie = CONNECT
vers le proxy → le proxy n'ouvre que si le **hostname** matche (immunisé rotation IP).
Anti-spoof CONNECT vérifié (un `--resolve` forgé vers une IP github → 404 du vrai edge
Anthropic, pas github). Réutilise le durcissement `docker-sandbox.ts` (cap-drop ALL,
no-new-privileges, read-only, pids-limit).

**🚩 TROU D'INTÉGRATION (raison de NE PAS câbler D dans la boucle live maintenant)** :
le proof D ne testait qu'un **« PONG » nu**. Or la boucle agentique réelle lance
`claude --mcp-config <tmp>` qui parle à la **gateway boby MCP en STDIO** (outils
`mcp__boby__*`). Containeriser `claude` **rompt ce stdio** : depuis le conteneur, le
serveur MCP (process boby sur l'hôte) n'est plus joignable → l'agent parlerait au LLM mais
ne pourrait **plus appeler ses outils** = boucle sans actions. **Résoudre avant câblage** :
exposer le MCP gateway au conteneur (sidecar MCP, socket monté, ou MCP-HTTP au lieu de
stdio) — non trivial, non prouvé. C'est pourquoi D = v2.

**Autres** : image `vimagick/tinyproxy` tierce → **pinner par SHA256 + scan sonatype** ou
image maison (règle AGENTS.md actions tierces) avant tout usage prod ; persistance reboot
du sidecar = unit `systemd --user` (sinon fail-closed au reboot) ; token Max copié dans le
conteneur `--rm` (agent compromis peut brûler le quota mais **pas exfiltrer** — egress non-LLM
bloqué).

---

## 6. Prototype livré cette session (réversible, gated OFF, no-sudo)

1. `deploy/egress/proto_egress_test.sh` — **preuve reproductible SANS sudo** :
   (A) prédicat nft IP-allowlist (anthropic joint / cloudflare+google bloqués) **et**
   (D) matrice domaine-proxy (anthropic joint / github+google+raw-IP/DoH bloqués) +
   anti-spoof. Idempotent (teardown `docker rm -f` + `network rm`). Timeout sur chaque sonde.
2. `deploy/egress/boby-egress.conf` — drop-in systemd couche A (candidat, **NON appliqué**).
3. (Différé) `src/server/sandbox/egress.ts` (`isEgressEnabled()` + `assertEgressInfraUp()`
   fail-closed) + câblage `cli_driver.ts:316` = **sous-étape suivante**, après résolution
   du trou MCP (§5) et go Bibi (touche le path d'exécution le plus critique).

---

## 6bis. REFONTE 7-juin — containment PER-SUBPROCESS (audit Codex avant+après)

Le drop-in `IPAddressDeny` sur `boby.service` ENTIER (couche A ci-dessus) **casse TOUS les
connecteurs** (perplexity/tavily/e2b/github/composio — vérifié en prod le 7-juin), pas seulement
la boucle. **SUPERSEDED.** Nouveau mécanisme, scopé au sous-processus de la boucle :

- **`boby-agent.slice`** (deploy/egress/) : slice systemd dédiée avec `IPAddressDeny=any` +
  allow `localhost` + bloc Anthropic. SEUL le claude host-spawn y tourne ; boby.service reste libre.
- **`boby-agent-egress`** (wrapper sudo verrouillé, root:root 0755) : lance claude via
  `env -i … systemd-run --scope --slice=boby-agent.slice --uid=1000 --expand-environment=no`.
  ENV PURGÉ (`env -i`) → le sous-processus n'hérite PAS les secrets connecteurs de boby.service.
  Durci : shebang absolu, PATH figé, binaire claude hardcodé, `--unit` regex stricte, refus de
  tout autre argv. Sudoers : ce wrapper seul, NOPASSWD, pas SETENV.
- **cli_driver.ts** (gated OFF) : si `sandbox.egress.enabled`, spawn `sudo -n boby-agent-egress
  --unit <scope> -- claude …` (pas detached), kill via `systemctl kill+stop <scope>`. FAIL-CLOSED
  via `assertEgressInfraUp` qui vérifie wrapper sécurisé (root-owned/non-symlink/non-writable) +
  slice deny-all IPv4+IPv6 + allowlist Anthropic + self-test.
- **Activation** = présence Bibi : installer slice+wrapper+sudoers (cf. en-têtes des fichiers), puis
  dry-run §7 (Anthropic joignable / hors-Anthropic bloqué / boby.service connecteurs intacts) avant flip.

## 7. Runbook activation PROD (présence Bibi, sudo) — couche A

1. `git pull` ; vérifier `deploy/egress/boby-egress.conf` ; flag OFF ; `myboby.org` 200.
2. **DRY-RUN ISOLÉ d'abord** (valide que le BPF systemd s'attache — durci, audit Codex) :
   ```
   sudo systemd-run --scope -p IPAddressDeny=any -p IPAddressAllow=localhost \
     -p IPAddressAllow=160.79.104.0/21 \
     curl -4 --noproxy '*' --connect-timeout 3 -s -o /dev/null -w '%{http_code}\n' \
     https://api.anthropic.com/v1/messages         # attendu 405/401 (JOIGNABLE)
   # même scope, doit TIMEOUT (bloqué) :  ... https://1.1.1.1   et  ... https://www.google.com
   # répéter en -6 (IPv6) pour valider 2607:6bc0::/32.
   ```
3. **TEST CRITIQUE Doppler/boot AVANT le drop-in permanent** (audit Codex HIGH) :
   `boby.service` démarre via `doppler run -- npm start` → `doppler` fetche les secrets
   depuis `api.doppler.com` au boot. Sous le filtre, ce fetch peut échouer → **service down**.
   Vérifier que le **fallback offline `~/.doppler`** suffit SOUS le filtre, OU allowlister
   l'endpoint Doppler. Test : `sudo systemd-run --scope -p IPAddressDeny=any
   -p IPAddressAllow=localhost -p IPAddressAllow=160.79.104.0/21 doppler run -- node -e
   'console.log(!!process.env.BOBY_GATEWAY_KEY)'` → doit imprimer `true` SANS hang. Si KO :
   ajouter l'IP Doppler résolue ou forcer `doppler run --fallback-only` dans le unit.
4. Si OK : `sudo cp deploy/egress/boby-egress.conf /etc/systemd/system/boby.service.d/egress.conf`
   `&& sudo systemctl daemon-reload && sudo systemctl restart boby.service`. **Tester le VRAI
   restart**, pas seulement un curl : `systemctl is-active boby.service` = `active` + `myboby.org` 200.
5. **VERIFY** : `systemctl show boby.service -p IPAddressDeny -p IPAddressAllow` (non vide) ;
   **1 cycle de boucle agentique réel** (driver.complete() retourne, pas de timeout réseau) ;
   `systemctl show boby.service -p IPAccounting` (paquets bloqués comptés).
6. (option) `sandbox.egress.enabled=true` (cohérence/observabilité — n'enforce RIEN).
7. **ROLLBACK** (si restart KO / boucle timeout / myboby 5xx) : `sudo rm .../egress.conf &&
   sudo systemctl daemon-reload && sudo systemctl restart boby.service` ; re-check `active` + 200.
   Note : `net.ipv4.ip_forward=0` n'a pas bloqué le test rootless (rootlesskit forwarde dans
   son netns) mais à documenter pour la couche D.

---

## 8. Risques résiduels & points d'audit Codex

**HIGH (audit Codex avant) — limites RÉELLES de l'approche A, à assumer explicitement :**
- **A ne filtre pas les PORTS** : `IPAddressAllow=160.79.104.0/21` = tous ports vers le /21
  Anthropic (≠ mon test nft port-443). Risque assumé v1 (bloc dédié). Port-scoping = nft/D.
- **DNS upstream non filtré** : `systemd-resolved` relaie depuis son propre cgroup → canal
  d'exfil par noms encodés. **Ne pas présenter A comme « tout egress sauf LLM »** mais comme
  « egress IP direct du cgroup limité, AVEC exceptions DNS/localhost/sockets ». Mitig. = DNS
  proxy allowlist (hors v1) ou D.
- **localhost / AF_UNIX / docker-socket / DBus / tailscaled / SSH-agent** : NON couverts par
  `IPAddressDeny` → **audit obligatoire** des sockets/services locaux joignables par l'uid du
  service avant de déclarer le containment (pivot local possible).
- **Tailscale `100.64.0.0/10` RETIRÉ** du candidat (exfil tout-tailnet) → IPs /32 exactes si besoin.
- **Doppler au boot** : `doppler run` fetche les secrets → si bloqué, **restart KO** → tester
  le fallback offline `~/.doppler` SOUS le filtre (runbook §7.3), sinon allowlister Doppler.

**Autres :**
- **/21 Anthropic non « garanti » contractuellement** : monitoring DNS/whois + alerte si
  `api.anthropic.com` sort du range (échec bruyant, pas de fuite silencieuse).
- **Domain-fronting** (D) : proxy CONNECT ne déchiffre pas le TLS ; atténué (allowlist minuscule
  + range dédié + anti-spoof prouvé), fermeture 100% = MITM (hors v1). **Risque accepté v1.**
- **Spawn hors-wrapper** : un futur appelant qui spawn `claude` hors du chemin gated retombe en
  egress plein → la **couche A (cgroup) est le filet**. Audit grep de tous les `spawn(... claude ...)`.
- **executor.ts (caffeinate ENOENT) + e2b** : hors scope v1, à fermer séparément avant de
  **déclarer** l'autonomie write contenue.
- **Image tierce tinyproxy (D)** : pinner SHA + sonatype, ou image maison.
- **Fail-closed** : `assertEgressInfraUp()` AVANT spawn (D) = refus net, jamais timeout
  silencieux (règle apprise [[feedback_test_before_long_runs]]).
- **Flag honnête** : `sandbox.egress.enabled` est nommé/documenté comme **observabilité/cohérence**
  qui **n'enforce RIEN** au réseau (l'enforcement = drop-in systemd / infra D). Ne jamais le
  présenter en UI/logs comme « réseau contenu ».
- **src/server/safety/ NON touché** (ASI01).

---

## 9. Conséquence roadmap

L'étape 7 passe de NO-GO à **« design validé + containment prouvé en isolation +
runbook prod prêt »**. La couche A (sudo, présence Bibi) ferme le hard-bloqueur de
l'**étape 9 (Autonomy Console)** pour le path live. Le câblage code (D, ou A+flag) reste
la sous-étape suivante. **Rien activé en prod sans Bibi.**

*Design Claude (Opus 4.8) — 2026-06-06. Workflow 4-approches (5 agents, ~315k tokens) +
re-vérif manuelle orchestrateur (Anthropic /21 whois, prédicat nft rc=0). Zéro invention.*
