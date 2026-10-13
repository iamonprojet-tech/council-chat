#!/usr/bin/env bash
# Déploiement boby sur le VPS depuis GitHub main — exécuté SUR le VPS (ssh hermes-vps 'bash -s' < deploy-vps.sh <sha>).
# Suit docs/RUNBOOK_DEPLOIEMENT_VPS.md : préconditions, sauvegarde, fast-forward obligatoire, build isolé, restart, santé bloquante.
set -euo pipefail
TARGET="${1:?usage: deploy-vps.sh <sha-de-main-attendu>}"
REPO=/home/ubuntu/council-chat
cd "$REPO"

echo "== 0. préconditions"
RESTARTS=$(sudo -n journalctl -u boby.service -o short-iso --since "-15min" --no-pager 2>/dev/null | grep -cE "Started|Stopped" || true)
[ "${RESTARTS:-0}" = 0 ] || { echo "REFUS : restart de boby.service dans les 15 dernières minutes ($RESTARTS)"; exit 1; }
FREE_GB=$(df -BG --output=avail / | tail -1 | tr -dc '0-9')
[ "$FREE_GB" -ge 10 ] || { echo "REFUS : $FREE_GB Go libres (< 10)"; exit 1; }
OLD=$(git rev-parse HEAD)
echo "HEAD servi : ${OLD:0:7} ; modifs locales : $(git status --short | wc -l)"

echo "== 1. sauvegarde"
TS=$(date -u +%Y%m%dT%H%M%SZ)
B="/home/ubuntu/boby-deploy-backups/${TS}-pre-${OLD:0:7}"
mkdir -p "$B"
echo "$OLD" > "$B/HEAD.txt"
cp package-lock.json "$B/"
tar -czf "$B/dist-web.tgz" dist/web
# SQLite : un chemin de fichier se cite entre apostrophes (les guillemets doubles désignent un identifiant).
node -e 'const {DatabaseSync}=require("node:sqlite");const db=new DatabaseSync("data/council.sqlite",{readOnly:true});const dest=process.argv[1]+"/council.sqlite";if(dest.includes("\x27"))throw new Error("chemin avec apostrophe");db.exec("VACUUM INTO \x27"+dest+"\x27");db.close();' "$B"
ls -la "$B/council.sqlite" >/dev/null
if [ -n "$(git status --short)" ]; then
  git diff > "$B/uncommitted.patch"
  git status --short > "$B/uncommitted.status"
  git stash push -u -m "deploy-${TS}: modifications locales avant bascule" >/dev/null
  echo "modifications locales sauvegardées : $B/uncommitted.patch + stash 'deploy-${TS}'"
fi
ls -la "$B" | tail -n +2 | awk '{print "  ", $5, $9}'

echo "== 2. fast-forward depuis GitHub"
git remote get-url github >/dev/null 2>&1 || git remote add github git@github.com:iamonprojet-tech/council-chat.git
git fetch -q github main
NEW=$(git rev-parse github/main)
[ "${NEW:0:${#TARGET}}" = "$TARGET" ] || { echo "REFUS : github/main = ${NEW:0:7}, attendu $TARGET"; exit 1; }
git merge-base --is-ancestor "$OLD" "$NEW" || { echo "REFUS : ${OLD:0:7} n'est pas ancêtre de ${NEW:0:7} (la prod serait rétrogradée)"; exit 1; }
echo "fast-forward ${OLD:0:7} → ${NEW:0:7} : $(git rev-list --count "$OLD".."$NEW") commits"
git checkout -q --detach "$NEW"

echo "== 3. dépendances, typage, build isolé"
node -e 'const s=require("./package.json").scripts.build; if(!/build-web-release/.test(s)){console.error("REFUS : build = "+s+" (pas d isolation bubblewrap)");process.exit(1)}'
npm ci --no-audit --no-fund 2>&1 | tail -1
npm run check 2>&1 | tail -1
BUILD_OUT=$(npm run build 2>&1)
echo "$BUILD_OUT" | tail -2
# Le build isolé dépose un artefact attesté dans /tmp (jamais dans le dépôt) : l'installation
# dans dist/web est une étape distincte, vérifiée par le SHA-256 annoncé (WEB_RELEASE_PASS).
PASS_SHA=$(echo "$BUILD_OUT" | sed -n 's/^WEB_RELEASE_PASS \([0-9a-f]*\)$/\1/p' | tail -1)
[ -n "$PASS_SHA" ] || { echo "REFUS : pas de WEB_RELEASE_PASS dans la sortie du build"; exit 1; }
ART=$(echo "$BUILD_OUT" | sed -n 's/^ *"artifact_dir": *"\([^"]*\)".*$/\1/p' | tail -1)
[ -d "$ART/web-dist" ] || { echo "REFUS : artefact introuvable ($ART)"; exit 1; }
ART_SHA=$(node -e 'const r=require(process.argv[1]+"/result.json");process.stdout.write(r.output.sha256)' "$ART")
[ "$ART_SHA" = "$PASS_SHA" ] || { echo "REFUS : SHA artefact $ART_SHA ≠ WEB_RELEASE_PASS $PASS_SHA"; exit 1; }
cp -a "$ART/web-dist" "dist/web.new-$TS" && mv dist/web "dist/web.old-$TS" && mv "dist/web.new-$TS" dist/web
echo "dist/web installé depuis $ART/web-dist (sha $PASS_SHA) ; ancien conservé : dist/web.old-$TS"
ls -la dist/web/index.html | awk '{print "  dist/web/index.html", $5, $6, $7, $8}'

echo "== 4. restart et santé"
sudo -n systemctl restart boby.service
systemctl is-active --quiet boby.service || { echo "SERVICE KO"; sudo -n journalctl -u boby.service -o short-iso --since "-3min" --no-pager | tail -30; exit 1; }
ok=0; for i in $(seq 1 12); do curl -fsS -o /dev/null http://127.0.0.1:8787/api/health && ok=1 && break; sleep 5; done
[ "$ok" = 1 ] || { echo "SANTÉ LOCALE KO après 60 s"; sudo -n journalctl -u boby.service -o short-iso --since "-3min" --no-pager | tail -30; exit 1; }
echo "santé locale : 200"
curl -fsS -o /dev/null https://myboby.org/api/health || { echo "SANTÉ PUBLIQUE KO"; exit 1; }
echo "santé publique : 200"
WANT=$(grep -o 'assets/index-[A-Za-z0-9_-]*\.js' dist/web/index.html | head -1)
GOT=$(curl -fsS http://127.0.0.1:8787/ | grep -o 'assets/index-[A-Za-z0-9_-]*\.js' | head -1)
[ -n "$WANT" ] && [ "$WANT" = "$GOT" ] || { echo "BUNDLE SERVI KO : attendu $WANT, servi $GOT"; exit 1; }
echo "bundle servi : $GOT"
ERR=$(sudo -n journalctl -u boby.service -o short-iso --since "-2min" -p err --no-pager | wc -l)
echo "erreurs journal depuis le restart : $ERR"
echo "== DÉPLOYÉ ${NEW:0:7} (sauvegarde $B)"
