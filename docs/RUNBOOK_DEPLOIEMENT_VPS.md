# Runbook — déployer `main` GitHub sur le VPS boby

Contexte vérifié le 13 octobre 2026 : VPS `hermes-vps` (OVH, utilisateur `ubuntu`,
`sudo -n` autorisé), service `boby.service` (`WorkingDirectory=/home/ubuntu/council-chat`,
`ExecStart=/usr/bin/doppler run -- /usr/bin/npm start`, `ExecStartPre=deploy/sandbox/ensure-boby-docker.sh`),
checkout servi en HEAD détaché, build web via `scripts/build-web-release.mjs --repo .` (bubblewrap,
Linux uniquement), santé `http://127.0.0.1:8787/api/health` et `https://myboby.org/api/health`.
Clé SSH du VPS autorisée sur GitHub ; `known_hosts` GitHub installé le 13 octobre (empreintes vérifiées).

## 0. Préconditions (lecture seule, tout doit être vrai)

```bash
ssh hermes-vps '
  echo "codex actifs: $(pgrep -fc "codex app-server") (attendre si une session a < 10 min)";
  ps -eo etime,args | grep "codex app-server proxy" | grep -v grep;
  sudo -n journalctl -u boby.service -o short-iso --since "-15min" | grep -E "Started|Stopped" || echo "aucun restart depuis 15 min";
  cd /home/ubuntu/council-chat && git status --short | head -5 && echo "HEAD=$(git rev-parse --short HEAD)";
  df -h / | tail -1'
```

Refuser de continuer si : une session Codex a démarré il y a moins de 10 minutes, un restart a eu lieu
dans les 15 dernières minutes, le checkout servi a des modifications non commitées, ou moins de 10 Go libres.

## 1. Sauvegarde avant bascule

```bash
ssh hermes-vps '
  set -e; TS=$(date -u +%Y%m%dT%H%M%SZ); B=/home/ubuntu/boby-deploy-backups/$TS-pre-$(git -C /home/ubuntu/council-chat rev-parse --short HEAD);
  mkdir -p "$B"; cd /home/ubuntu/council-chat;
  git rev-parse HEAD > "$B/HEAD.txt"; cp package-lock.json "$B/"; tar -czf "$B/dist-web.tgz" dist/web;
  node -e "const {DatabaseSync}=require(\"node:sqlite\");const db=new DatabaseSync(\"data/council.sqlite\",{readOnly:true});db.exec(\"VACUUM INTO \x27$B/council.sqlite\x27\");db.close();";
  ls -la "$B"; echo "backup=$B"'
```

## 2. Mise à jour depuis GitHub (fast-forward obligatoire)

```bash
ssh hermes-vps '
  set -e; cd /home/ubuntu/council-chat;
  git remote get-url github >/dev/null 2>&1 || git remote add github git@github.com:iamonprojet-tech/council-chat.git;
  git fetch github main;
  NEW=$(git rev-parse github/main); OLD=$(git rev-parse HEAD);
  git merge-base --is-ancestor "$OLD" "$NEW" || { echo "REFUS : $OLD n est pas ancêtre de $NEW (la prod serait rétrogradée)"; exit 1; };
  echo "fast-forward $OLD → $NEW : $(git rev-list --count $OLD..$NEW) commits";
  git checkout --detach "$NEW"'
```

## 3. Dépendances et build (sur le VPS, Linux)

```bash
ssh hermes-vps 'set -e; cd /home/ubuntu/council-chat && node -e "const s=require(\"./package.json\").scripts.build; if(!/build-web-release/.test(s)){console.error(\"REFUS : build = \"+s+\" (pas d isolation bubblewrap sur ce commit)\");process.exit(1)}" && npm ci --no-audit --no-fund && npm run check && npm run build && ls -la dist/web/index.html'
```

Ce runbook suppose la lignée issue de la PR #192 (réalignement prod → main), où `build` =
`node scripts/build-web-release.mjs --repo .` : le bundle Vite est produit dans une cage
bubblewrap (`/usr/bin/bwrap` épinglé, cf. `docs/security/bubblewrap-provenance-20261012.md`).
Sur un commit où `build` vaut simplement `vite build` (anciens `main`), **il n'y a aucune
isolation** : le garde ci-dessus refuse alors de continuer. Ne pas contourner avec `vite build`
nu sans l'écrire dans le journal CDC et sans décision de Bibi.

## 4. Redémarrage et santé

```bash
ssh hermes-vps '
  set -e; sudo -n systemctl restart boby.service;
  systemctl is-active --quiet boby.service || { echo "SERVICE KO"; exit 1; };
  # Santé locale : jusqu à 12 tentatives (60 s), --fail rend les 5xx et les erreurs de transport bloquants.
  ok=0; for i in $(seq 1 12); do curl -fsS -o /dev/null http://127.0.0.1:8787/api/health && ok=1 && break; sleep 5; done;
  [ "$ok" = 1 ] || { echo "SANTÉ LOCALE KO après 60 s"; sudo -n journalctl -u boby.service -o short-iso --since "-3min" --no-pager | tail -20; exit 1; };
  echo "santé locale : 200";
  curl -fsS -o /dev/null https://myboby.org/api/health || { echo "SANTÉ PUBLIQUE KO (tunnel ou TLS)"; exit 1; };
  echo "santé publique : 200";
  sudo -n journalctl -u boby.service -o short-iso --since "-2min" -p err --no-pager | tail -5'
```

Si l'une des deux santés échoue, la procédure s'arrête ici : passer directement à l'étape 6.

## 5. Preuves post-déploiement

- Rejouer depuis le checkout servi les suites touchées par la livraison (bases SQLite temporaires,
  jamais la base de prod) : `node --test --test-force-exit <fichiers>`.
- Vérifier dans le cockpit : navigation « Routines » visible, interrupteur push dans Notifications,
  micro dans le composer (navigateur compatible), « Repartir d'ici » sur une bulle.
- Consigner dans `docs/CDC_BOBY.md` : commit déployé, heure, santé, suites rejouées.

## 6. Rollback

```bash
ssh hermes-vps '
  set -e; cd /home/ubuntu/council-chat; B=<dossier de sauvegarde de l étape 1>;
  git checkout --detach "$(cat $B/HEAD.txt)"; cp "$B/package-lock.json" .; npm ci --no-audit --no-fund;
  rm -rf dist/web && tar -xzf "$B/dist-web.tgz";
  sudo -n systemctl restart boby.service;
  ok=0; for i in $(seq 1 12); do curl -fsS -o /dev/null http://127.0.0.1:8787/api/health && ok=1 && break; sleep 5; done;
  [ "$ok" = 1 ] && echo "rollback : santé locale 200" || { echo "ROLLBACK KO : santé locale toujours en échec"; exit 1; }'
```

La base SQLite n'est restaurée que si une migration a échoué (copie `$B/council.sqlite`), service arrêté.

## Rejeu de suites après déploiement (ajout du 13 octobre)

Rejouer des fichiers de test depuis le VPS se fait dans un **worktree temporaire** détaché du
checkout servi (`git worktree add --detach /tmp/boby-replay-XXXX/src HEAD`, `node_modules` en
lien symbolique), avec `HOME`, `TMPDIR`, `BOBY_KEYCHAIN_FILE`, `BOBY_GATEWAY_MASTER_KEY`,
`BOBY_LOG_DIR`, `BOBY_AUDIT_JSONL_PATH`, `BOBY_WORKFLOWS_DIR`, `BOBY_MEDIA_DIR` pointés vers ce
dossier et `DOCKER_HOST` vers un socket inexistant. **Ne pas fixer `BOBY_DB_PATH` ni
`BOBY_DATA_ROOT`** : chaque fichier de test importe `test_helpers/force_test_db.ts`, qui crée
une base et une racine jetables par processus uniquement quand ces variables sont absentes ;
les fixer à une valeur commune fait partager l'état entre fichiers (constaté le 13 octobre :
5 échecs `skills/` sur 314, 314/314 une fois les variables retirées). `scripts/test-all.mjs`
isole, lui, par dossier.
