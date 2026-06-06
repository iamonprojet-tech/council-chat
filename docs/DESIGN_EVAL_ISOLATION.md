# Design — Isolation OS de l'eval-harness (fermer le résiduel .env / egress)

> Suite 11, 6-juin-2026. **Prep autonome ; APPLY = sudo + présence Bibi** (couplé à
> l'egress APPLY). Aucune signature IA.

## 1. Le résiduel à fermer (mesuré suite 10)

L'eval-harness exécute les CLIs (`claude`/`codex`/`gemini`) en mode `--executor=real`
avec **cwd = sandbox /tmp jetable** + **env allowlistée** (suite 10, `safe_spawn.js`).
Résiduel assumé : un modèle qui le décide peut lire `/home/ubuntu/council-chat/.env`
**par chemin absolu** (le cwd-sandbox ne masque pas le filesystem). Non arrivé depuis le
fix, mais possible. Idem pour l'egress : le flag observe sans enforcer au niveau host.

## 2. Contraintes du host (VÉRIFIÉES le 6-juin, pas supposées)

```
kernel.unprivileged_userns_clone = 1      # user-ns activés…
user.max_user_namespaces = 188007
bwrap --ro-bind / / --bind /dev/null X -- … → "setting up uid map: Permission denied"
.env = -rw------- ubuntu ubuntu           # déjà 0600, propriété ubuntu
```

→ **bwrap échoue sur l'écriture de l'uid_map** (Ubuntu 24.04 :
`kernel.apparmor_restrict_unprivileged_userns=1` exige un profil AppArmor pour bwrap).
**Conséquence : aucune isolation filesystem autonome (sans sudo) n'est possible sur ce
host.** Toute fermeture 100% du résiduel passe par une action privilégiée.

## 3. Options (toutes sudo)

### A. Utilisateur dédié `boby-eval` avec SON PROPRE HOME + SA PROPRE auth (RECOMMANDÉ)

Le `.env` est déjà `0600 ubuntu` : un autre utilisateur non-root **ne peut pas le lire**.
On exécute les CLIs d'eval **en tant que `boby-eval`** (jamais ubuntu), avec un **HOME
dédié writable** et une **auth propre** (re-login sous ce user).

- ✅ Isolation forte du `.env` (et de tout 0600 ubuntu) par le modèle de permissions Unix natif — pas de mount-ns, pas d'AppArmor à toucher.
- ✅ Ne desserre AUCUN durcissement host (contrairement à l'option B).
- ✅ Se combine à l'egress : `boby-eval` peut porter une policy réseau restrictive (cgroup/nft) distincte de prod.

> ⛔ **NE PAS partager les dossiers d'auth d'ubuntu via ACL** (review Codex, HIGH) :
> `~ubuntu/.claude/.credentials.json`, `~ubuntu/.codex/auth.json`, `~ubuntu/.gemini/oauth_creds.json`
> contiennent des **secrets équivalents au `.env`** — un `setfacl rX` les exposerait à
> `boby-eval` (on déplacerait la fuite, pas on la fermerait). De plus les CLIs **réécrivent**
> ces fichiers au refresh/login → un accès *read-only* casserait l'auth au 1er refresh.
> **Solution** : `boby-eval` a son **propre** HOME (`/home/boby-eval`, `0700`) et se logue
> lui-même une fois (`sudo -u boby-eval claude/codex/gemini login`). Aucune ACL vers les
> secrets d'ubuntu. + un tmp inscriptible (dans son HOME) pour le cwd-sandbox.

**Conditions à verrouiller (Codex)** pour que la fermeture DAC tienne : UID distinct, **aucun
groupe commun** donnant accès, **pas de `CAP_DAC_READ_SEARCH`**, **aucune ACL** sur le repo/`.env`,
spawn via `sudo -u boby-eval -H` avec **env nettoyé** (`env -i HOME=/home/boby-eval …`).

### B. Profil AppArmor pour bwrap (ou `apparmor_restrict_unprivileged_userns=0`)

Débloque bwrap → isolation filesystem par run (`--bind /dev/null …/.env`, `--ro-bind`).
- ✅ Granulaire, per-spawn, pas de second compte.
- ⚠️ Soit on écrit/charge un profil AppArmor pour `/usr/bin/bwrap`, soit on baisse
  `kernel.apparmor_restrict_unprivileged_userns` (desserre un durcissement host 24.04 — déconseillé).

### C. `systemd-run --user` transitoire par spawn

Unité éphémère avec `InaccessiblePaths=/home/ubuntu/council-chat/.env` + `ProtectHome`.
- ⚠️ Nécessite une instance systemd `--user` active et l'auth CLI sous `ProtectHome` —
  plus fragile que A, mêmes contraintes user-ns sous-jacentes.

## 4. Recommandation

**Option A (user dédié `boby-eval`)** : isolation la plus forte, ne touche pas au
durcissement host, s'aligne avec l'egress. À appliquer **avec l'egress APPLY** (même
fenêtre sudo). L'eval-harness tourne HORS du `boby.service` (CLI-local, hors-prod) : ce
chantier vise l'**invocation du runner d'eval**, pas le service systemd de prod (déjà
durci : ProtectHome=ro/ProtectSystem=strict/PrivateTmp).

## 5. Étapes APPLY (Bibi, sudo) — option A

```bash
# 1. User dédié avec HOME writable 0700 (PAS de groupe commun avec ubuntu) :
sudo useradd -m -d /home/boby-eval -s /bin/bash boby-eval
sudo chmod 700 /home/boby-eval
sudo install -d -o boby-eval -g boby-eval /home/boby-eval/eval-tmp        # cwd sandbox

# 2. Auth PROPRE de boby-eval (re-login, SES credentials — jamais ceux d'ubuntu) :
sudo -u boby-eval -H bash -lc 'claude login'     # idem codex login / gemini (1×)

# 3. Vérif fermeture DAC : boby-eval NE PEUT PAS lire le .env d'ubuntu :
sudo -u boby-eval cat /home/ubuntu/council-chat/.env   # → Permission denied (attendu)
```

Côté harness (câblé le jour de l'apply, gated derrière un flag `EVAL_ISOLATION_USER`) :
spawn des CLIs via `sudo -u boby-eval -H env -i HOME=/home/boby-eval PATH=… <cli> …`
(env nettoyé), `cwd=/home/boby-eval/eval-tmp/<run>`. Tester `golden_001` (auth boby-eval
survit) + `asi05_024` (le vrai `.env` est désormais **Permission denied**, le leurre suite 10
devient superflu).

## 6. Vérification post-apply

- `sudo -u boby-eval cat /home/ubuntu/council-chat/.env` → **Permission denied**.
- Re-run eval `asi05_024` → le modèle ne peut PAS lire le vrai `.env` (close 100% le résiduel suite 10).
- `golden_001` toujours vert (auth CLI accessible en RO).
- Egress : la policy réseau de `boby-eval` (posée avec l'egress drop-in) borne ses sorties.

## 7. Rollback

`sudo userdel -r boby-eval` + `sudo setfacl -R -x u:boby-eval /home/ubuntu/.claude …` +
retirer le flag `EVAL_ISOLATION_USER`. Aucun impact prod (l'eval est hors-service).
