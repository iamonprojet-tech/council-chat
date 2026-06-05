# AUDIT SANDBOX / EGRESS — Boby v1.0 Phase 0 (2026-06-05)

> **Verdict : ⛔ NO-GO** sur le prérequis « sandbox durci avec egress restreint
> AVANT autonomie write ». La coupure réseau (`--network=none`) existe et est
> câblée, **mais pas sur le chemin d'exécution agent qui compte** — celui-ci
> tourne sur l'hôte VPS, réseau plein. Le contrôle d'egress host-level est
> **totalement absent**.
>
> Méthode : audit read-only, 7 lecteurs de sous-systèmes parallèles + 1 probe
> host live (vraies commandes shell, RULE #4) + 1 verdict adversarial. Périmètre
> = sandbox **produit** uniquement (`mythos/war_machine/` exclu). Tout cité
> `file:line` + sortie shell réelle. Pièce maîtresse (`executor.ts`) re-vérifiée
> à la main par l'orchestrateur.

---

## TL;DR (3 lignes)

1. **2 sandboxes `--network=none` réels existent** (`docker-sandbox.ts`, `workspace-sandbox.ts`) — egress = coupure totale, cap-drop ALL, no-new-privileges, read-only, limites ressources.
2. **Le chemin d'exécution agent autonome (`executor.ts:348-356`) NE PASSE PAS par eux** : `spawn(caffeinate, [claude/codex/gemini …])` directement sur l'hôte, réseau **illimité**, seul garde = allowlist de chemin.
3. **Aucun egress control host-level** : UFW `outgoing=allow`, `ufw-user-output` vide, `IPAddressDeny=` vide en systemd. E2B non configuré (et egress ouvert par design même activé).

---

## 1. Ce qui EXISTE et est durci (les vrais sandboxes)

| Module | `--network=none` | cap-drop | autres | Câblé ? | Actif prod ? |
|---|---|---|---|---|---|
| `src/server/jobs/docker-sandbox.ts:199` (job-runner agent) | ✅ | `--cap-drop=ALL` (:200) | `no-new-privileges` (:201), `--read-only` (:202), tmpfs 64m, `--memory/--cpus/--pids-limit=256`, cidfile+kill anti-zombie (:342-400), env whitelisté (:241-252) | ✅ via `runner.ts:147-149` (`opts.sandbox ? runViaSandbox : spawnWithTimeout`) | ❌ **OFF** — toggle `BOBY_ENABLE_SANDBOX` **absent** du unit → `index.ts` force `BOBY_AGENT=stub` (fail-closed). Ce path ne tourne pas. |
| `src/server/projects/workspace-sandbox.ts:85` (write/patch + verify) | ✅ | `--cap-drop=ALL` (:86) | `no-new-privileges` (:87), `--read-only` (:88), tmpfs, limites, mount **unique** du repo canonique, argv allowlisté `WORKSPACE_COMMAND_ARGV` (:31-38) | ✅ via `apply.ts:203`, `commands.ts:94`, `verify_step.ts:185` | ✅ **conditionnel** — `BOBY_SANDBOX_ACTIVE=true` (unit), image `boby-workspace-executor:v1` présente (sha256:6871f7…), service pointe le socket rootless `DOCKER_HOST=/run/user/1000/docker.sock`, `REAL_WORKSPACE_SANDBOX_WIRED=true` (`guards.ts:43`), gate `writeEnabled` (`guards.ts:114-120`). |
| `src/server/covenant/enforce.ts:18-21` `BASE_HARDENING` | ✅ | ✅ | constante de durcissement réutilisée par les 2 ci-dessus | — | — |
| `src/server/sandbox/runner.ts` + `git_sandbox.ts` (`runSandboxed`/`applyDecision`, worktrees) | (worktrees, pas de container) | — | — | ❌ **CODE MORT** — exportés (`runner.ts:71,207`), **0 caller live** (grep). ~708 LOC. | NON |

**Conclusion §1 :** la coupure réseau réelle protège **write-patch + verify-en-mode-sandbox** (`workspace-sandbox.ts`, actif) et le **job-runner** (`docker-sandbox.ts`, câblé mais OFF). Elle **ne couvre pas** l'exécution de l'agent CLI lui-même.

---

## 2. Le TROU — le chemin d'exécution agent autonome tourne sur l'HÔTE

`src/server/executor.ts:348-356` (work-order executor, câblé via `app.ts:1778 startExecution`, et `workflows/routes.ts`) :

```js
const wrappedCmd = "/usr/bin/caffeinate";
const wrappedArgs = ["-dimsu", cmd, ...args];
child = spawn(wrappedCmd, wrappedArgs, { cwd: wo.project_path, env: execEnv, detached: true });
```

avec `cmd` =
- `claude -p --permission-mode acceptEdits …` (l.317)
- `gemini --approval-mode auto_edit --skip-trust …` (l.328)
- `codex exec --sandbox workspace-write …` (l.332 — borne le **FS**, **PAS** le réseau)

**Aucun `docker`, aucun `--network`, aucun check sandbox.** Seul garde avant spawn = `isPathAllowed(wo.project_path)` (l.248) — allowlist de **chemin**, pas d'isolation. Egress de ces agents = **illimité** (seul filtre théorique = firewall host → absent, §3).

Chemin moteur (`engine.enabled` / `agentic.loop.enabled`) : `run_engine.ts:230 → runAgenticLoop → loop.ts:595 dispatch:dispatchTool → dispatch.ts:92 dispatchToServer → gateway.callTool`. Le gateway expose :
- `e2b` (exec code arbitraire, **egress ouvert**, §4) ;
- `filesystem.write_file/edit_file/create_directory` (`filesystem.ts:299-301`) = écriture **sur l'hôte** (server-filesystem spawné host `filesystem.ts:212`, **pas** dans un container network=none).

**Verify** (`verify_step.ts:69-73`) : défaut `"auto"` (setting `engine.verify.isolation` **absent** du unit) → en `"auto"`, si sandbox indispo → `runOnHost()` (:214) « exécuté sur l'HÔTE — non isolé », **réseau ouvert**. Le mode `"sandbox"` fail-closed existe mais **n'est pas le défaut**.

**Terminal PTY** (`services/terminal_pty.ts`) : `/bin/bash` host, gate `BOBY_TERMINAL_ENABLED=1` **absent** (OFF), « sandbox » = regex de patterns destructeurs **contournable** via `BOBY_TERMINAL_ALLOW_DANGEROUS=1`, zéro egress control.

---

## 3. Egress host-level — ABSENT (probe live, sortie réelle)

| Check | Commande | Résultat réel | Verdict |
|---|---|---|---|
| Docker | `docker version` | `/home/ubuntu/bin/docker ; Server 29.5.2` | UP |
| Bridge | `docker network inspect bridge` | `Gateway 172.17.0.1, Internal:false` | egress **ouvert** par défaut (les sandboxes produit forcent `--network=none`, n'utilisent pas bridge) |
| Firewall egress | `sudo -n ufw status verbose ; iptables -L OUTPUT` | `Default: allow (outgoing)` ; `ufw-user-output {}` **VIDE** ; `OUTPUT policy ACCEPT` | **aucun** contrôle egress host |
| systemd | `systemctl show boby.service -p IPAddressDeny …` | `IPAddressAllow=` vide, `IPAddressDeny=` vide, `RestrictAddressFamilies=~` vide, `PrivateNetwork=no` | durcissement **FS** oui (`ProtectSystem=strict`, `ProtectHome=read-only`, `PrivateTmp=true`) — durcissement **réseau** = **zéro** |
| systemd (régression) | `systemctl cat boby.service` | `NoNewPrivileges=true` puis **`=false`** en fin de unit (drop-in `grok-rw.conf`, ligne 59) | `NoNewPrivileges` **ré-écrit à false** après les durcissements |
| Isolation tools | `ip netns list ; command -v bwrap firejail unshare` | netns **vide** ; `bwrap`+`unshare` présents ; `firejail` **absent** | outils dispo mais **non utilisés** pour l'egress |

---

## 4. E2B — non opérationnel + egress ouvert par design

- Probe live : `node -e` → **`E2B_API_KEY set: false`**. La clé figure nominalement dans `.env` mais n'est **pas exportée** au process boby. `connect()` → `ok:false "E2B_API_KEY missing"` (`e2b.ts:111-114`), `install_status='pending'` (`bootstrap.ts:182`).
- E2B = microVM Firecracker tierce **egress ouvert par design** (commentaire verbatim `e2b.ts:18-26` « accès Internet sortant ouvert dans le sandbox »). Aucun cap-drop/seccomp/allowlist côté boby. **Même activé, E2B AGGRAVE l'egress** (exec arbitraire → Internet plein) — il ne « secourt » rien.
- Trou bonus : pas de `detectAsi01()` dans `e2b.ts` avant dispatch (l'ASI01 du loop porte sur le tool-id, pas sur le contenu shell `wget/curl/nc`).

---

## 5. Les 10 trous à fermer (ordonnés par criticité)

| # | Sév. | Trou | Fichier | Action |
|---|---|---|---|---|
| 1 | **CRIT** | Exec agent autonome host-spawn sans sandbox ni egress | `executor.ts:348-356` | Router le spawn CLI via un sandbox egress-pinné (allowlist endpoints LLM, deny le reste — `--network=none` impossible ici car l'agent a besoin de l'API LLM) + check `getSandboxStatus()` AVANT spawn, fail-closed. |
| 2 | **CRIT** | Aucun egress control host (UFW/nft/systemd/netns) | `boby.service` unit + UFW/nft | `IPAddressDeny=any` + `IPAddressAllow=` allowlist endpoints LLM (api.anthropic.com…) ; OU egress proxy + `ufw-user-output` deny par défaut. Couvre **tout** path host. |
| 3 | **CRIT** | E2B adapter exec arbitraire egress ouvert, câblé gateway | `mcp/gateway/adapters/e2b.ts` | Désactiver par défaut (déjà `pending`) ; si activé un jour, exiger egress policy E2B + `detectAsi01()` sur le contenu avant `adapter.call`. |
| 4 | HAUTE | `filesystem.write_file/edit_file` écrivent sur l'hôte hors container | `mcp/gateway/adapters/filesystem.ts:299-301,212` | Confiner server-filesystem dans le container, ou borner strictement `allowedRoots` + gate write. |
| 5 | HAUTE | Verify défaut `"auto"` → fallback host réseau ouvert | `verify_step.ts:69-73,214` ou unit | Forcer `engine.verify.isolation=sandbox` (fail-closed). |
| 6 | HAUTE | `NoNewPrivileges=false` réécrit en fin de unit | `boby.service.d/grok-rw.conf` (:59) | Retirer la ré-écriture ; `~/.grok` en `ReadWritePaths` sans toucher NoNewPrivileges. |
| 7 | MOY | Job-runner sandbox (vrai network=none) non activé | unit | Activer `BOBY_ENABLE_SANDBOX=1` **une fois #1 résolu** (sinon force stub). |
| 8 | MOY | Terminal PTY host bash, sandbox = regex contournable | `services/terminal_pty.ts` | Garder OFF ; si activé, exec en container, supprimer `BOBY_TERMINAL_ALLOW_DANGEROUS`. |
| 9 | BAS | `sandbox/runner.ts`+`git_sandbox.ts` code mort (~708 LOC) | `src/server/sandbox/` | Supprimer ou câbler — ne pas le compter comme protection. |
| 10 | BAS | Pas de seccomp/AppArmor sur les sandbox container | `docker-sandbox.ts`/`workspace-sandbox.ts` | Ajouter `--security-opt seccomp=` profil. |

---

## 6. Conséquence pour la roadmap v1

- **Phase 0 = TERMINÉE** (cet audit clôt le dernier point read-only).
- Le prérequis « egress durci avant autonomie write » est **NON rempli** → il **hard-bloque l'étape 9 (Autonomy Console)** et confirme la critique GPT #2 (« gate sans sandbox prouvé = théâtre »).
- **Nuance architecturale clé :** le path d'autonomie a besoin d'egress **vers l'endpoint LLM** mais doit refuser tout le reste → la solution est un **egress-PINNED** (allowlist/proxy), **pas** `--network=none` (qui couperait l'API LLM). C'est pourquoi le Sandbox Hardening reste une **phase à part entière** (étape 7), non triviale, à ne pas bâcler inline.
- **Ne bloque PAS l'étape 2 (LE CERVEAU)** : le routeur LLM + réutilisation gateway/policy = décisions de routage, n'élargit **pas** l'autonomie write ; au contraire il fait passer **plus** de tool-calls par le gateway gouvernant.
- **Risque LIVE à arbitrer :** aujourd'hui, `engine.enabled=true` + `executor.ts` host-spawn = des agents CLI (acceptEdits/auto_edit/workspace-write) **peuvent tourner sur l'hôte, egress plein**, joignables via `app.ts:1778 startExecution`. Décision Bibi : appliquer une containment egress intérimaire maintenant, ou enchaîner le cerveau et traiter le hardening en étape 7.

---

*Audit Claude (Opus 4.8) — 2026-06-05. Workflow 7-lecteurs + probe live + verdict adversarial (8 agents, ~1,18M tokens). Pièce maîtresse `executor.ts` re-vérifiée manuellement. Zéro invention : code + sortie shell réelle.*
