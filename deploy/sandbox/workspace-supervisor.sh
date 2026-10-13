#!/usr/bin/env bash
# Superviseur de workspace scellé Boby.
#
# La source Git de l'hôte est montée en lecture seule sur /source. L'agent écrit
# uniquement dans /workspace (tmpfs à taille + inodes bornés par Docker). Après
# extinction de TOUS ses processus, le superviseur root du userns produit un
# patch Git borné dans deux fichiers courier montés individuellement. L'agent
# (uid/gid 65532) ne peut ni toucher la source ni les fichiers résultat.
set -euo pipefail

readonly SOURCE_ARCHIVE=/run/boby-source.tar
readonly WORKSPACE=/workspace
readonly CONTROL=/control
readonly PATCH_OUT=/run/boby-workspace.patch
readonly MANIFEST_OUT=/run/boby-workspace-manifest.json
readonly AGENT_UID=65532
readonly AGENT_GID=65532
readonly PATCH_LIMIT_BYTES=$((32 * 1024 * 1024))
readonly RESULT_FILE_LIMIT_BYTES=$((32 * 1024 * 1024))
readonly RESULT_TREE_LIMIT_BYTES=$((96 * 1024 * 1024))
readonly RESULT_ENTRY_LIMIT=12000

fail() {
  printf 'boby workspace supervisor: %s\n' "$*" >&2
  exit 125
}

trusted_git() {
  env HOME=/nonexistent-boby-supervisor \
    GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_ATTR_NOSYSTEM=1 \
    GIT_TERMINAL_PROMPT=0 GIT_OPTIONAL_LOCKS=0 GIT_LITERAL_PATHSPECS=1 git "$@"
}

[ "$#" -ge 1 ] || fail "commande agent absente"
[ -f "$SOURCE_ARCHIVE" ] && [ ! -L "$SOURCE_ARCHIVE" ] || fail "archive source absente"
[ -d "$WORKSPACE" ] || fail "/workspace absent"
[ -d "$CONTROL" ] || fail "/control absent"
[ -f "$PATCH_OUT" ] && [ ! -L "$PATCH_OUT" ] || fail "courier patch invalide"
[ -f "$MANIFEST_OUT" ] && [ ! -L "$MANIFEST_OUT" ] || fail "courier manifeste invalide"
[[ "${BOBY_BASE_SHA:-}" =~ ^[0-9a-f]{40,64}$ ]] || fail "BOBY_BASE_SHA invalide"
[[ "${BOBY_SOURCE_SHA256:-}" =~ ^[0-9a-f]{64}$ ]] || fail "BOBY_SOURCE_SHA256 invalide"

# L'archive est produite côté hôte directement depuis les blobs du SHA de base,
# sans lire le worktree ni appliquer les attributs `git archive`.
# Le hash empêche toute substitution entre le préflight et le démarrage Docker.
source_sha=$(sha256sum "$SOURCE_ARCHIVE" | awk '{print $1}')
[ "$source_sha" = "$BOBY_SOURCE_SHA256" ] || fail "hash archive source incohérent"
tar -C "$WORKSPACE" --no-same-owner -xf "$SOURCE_ARCHIVE"

# Freeze the exact extracted HEAD whitelist before Git creates `.git`.  This
# safely preserves a tracked file that happens to match `.gitignore`, without
# ever force-adding a file created later by the agent.
baseline_paths="$CONTROL/baseline-paths"
while IFS= read -r -d '' source_path; do
  printf '%s\0' "${source_path#./}"
done < <(cd "$WORKSPACE" && find . -xdev \( -type f -o -type l \) -print0) >"$baseline_paths"

git_init_args=(-q "--separate-git-dir=$CONTROL/git")
if [ "${#BOBY_BASE_SHA}" -eq 64 ]; then
  git_init_args+=(--object-format=sha256)
else
  git_init_args+=(--object-format=sha1)
fi
trusted_git init "${git_init_args[@]}" "$WORKSPACE"
trusted_git --git-dir="$CONTROL/git" --work-tree="$WORKSPACE" config core.hooksPath /dev/null
trusted_git --git-dir="$CONTROL/git" --work-tree="$WORKSPACE" config core.autocrlf false
trusted_git --git-dir="$CONTROL/git" --work-tree="$WORKSPACE" config core.fileMode true
trusted_git --git-dir="$CONTROL/git" --work-tree="$WORKSPACE" config user.name boby-sandbox-baseline
trusted_git --git-dir="$CONTROL/git" --work-tree="$WORKSPACE" config user.email boby-sandbox@invalid
trusted_git -c safe.directory="$WORKSPACE" --git-dir="$CONTROL/git" --work-tree="$WORKSPACE" \
  add -f --pathspec-from-file="$baseline_paths" --pathspec-file-nul
trusted_git -c safe.directory="$WORKSPACE" --git-dir="$CONTROL/git" --work-tree="$WORKSPACE" \
  commit -q --allow-empty --no-verify -m baseline

# L'agent peut lire le baseline Git mais jamais modifier son index/config.
chown -R "$AGENT_UID:$AGENT_GID" "$WORKSPACE"
chown -R 0:0 "$CONTROL"
chmod -R a-w "$CONTROL"
chmod 0555 "$CONTROL"
chown 0:0 "$WORKSPACE/.git"
chmod 0444 "$WORKSPACE/.git"

# Le worktree appartient à l'agent tandis que son git-dir de référence reste
# root/read-only. Cette exception fixe permet `git status/diff` sans autoriser
# une configuration hôte ni une écriture dans /control.
export GIT_CONFIG_COUNT=1
export GIT_CONFIG_KEY_0=safe.directory
export GIT_CONFIG_VALUE_0="$WORKSPACE"
export GIT_OPTIONAL_LOCKS=0

set +e
/usr/bin/setpriv --reuid="$AGENT_UID" --regid="$AGENT_GID" --clear-groups \
  --bounding-set=-all --inh-caps=-all --ambient-caps=-all --no-new-privs -- "$@"
agent_status=$?
set -e

# Un agent ne peut pas garder un daemon vivant pendant la phase trusted.
/usr/bin/pkill -TERM -u "$AGENT_UID" 2>/dev/null || true
sleep 0.2
/usr/bin/pkill -KILL -u "$AGENT_UID" 2>/dev/null || true
sleep 0.05
if /usr/bin/pgrep -u "$AGENT_UID" >/dev/null 2>&1; then
  fail "processus agent encore vivant après SIGKILL"
fi

# Aucun FIFO/socket/device ne doit atteindre Git (risque blocage/lecture hôte).
if find "$WORKSPACE" -xdev \( -type p -o -type s -o -type b -o -type c \) -print -quit | grep -q .; then
  fail "workspace contient un fichier spécial"
fi

chmod -R u+w "$CONTROL"
trusted_tmp="$CONTROL/runtime"
mkdir -m 700 "$trusted_tmp"
trap 'rm -rf "$trusted_tmp"' EXIT
trusted_git -c safe.directory="$WORKSPACE" --git-dir="$CONTROL/git" --work-tree="$WORKSPACE" add -A

# Le superviseur est la première frontière à connaître l'arbre réellement
# produit. Il borne les tailles LOGIQUES (les sparse files comptent donc à
# leur taille finale), avant toute sérialisation Git du courier.
result_entries=0
result_bytes=0
tracked_paths="$trusted_tmp/tracked-paths"
trusted_git -c safe.directory="$WORKSPACE" --git-dir="$CONTROL/git" --work-tree="$WORKSPACE" \
  ls-files -z >"$tracked_paths"
while IFS= read -r -d '' tracked_path; do
  absolute="$WORKSPACE/$tracked_path"
  if [ ! -f "$absolute" ] && [ ! -L "$absolute" ]; then
    fail "entrée résultat non régulière"
  fi
  file_bytes=$(stat -c %s "$absolute")
  [[ "$file_bytes" =~ ^[0-9]+$ ]] || fail "taille résultat illisible"
  [ "$file_bytes" -le "$RESULT_FILE_LIMIT_BYTES" ] || fail "fichier résultat dépasse 32 Mio"
  result_entries=$((result_entries + 1))
  result_bytes=$((result_bytes + file_bytes))
  [ "$result_entries" -le "$RESULT_ENTRY_LIMIT" ] || fail "résultat dépasse 12000 entrées"
  [ "$result_bytes" -le "$RESULT_TREE_LIMIT_BYTES" ] || fail "résultat logique dépasse 96 Mio"
done <"$tracked_paths"

# Une règle checkout ajoutée par l'agent pourrait exécuter un driver hôte ou
# gonfler les octets lors de l'import. `--all` ne retourne que les attributs
# réellement présents : aucune ambiguïté avec les valeurs littérales
# "unspecified"/"unset".
attrs="$trusted_tmp/result-attrs"
trusted_git -c safe.directory="$WORKSPACE" --git-dir="$CONTROL/git" --work-tree="$WORKSPACE" \
  check-attr --cached -z --all --stdin <"$tracked_paths" >"$attrs"
while IFS= read -r -d '' attr_path && IFS= read -r -d '' attr_name && IFS= read -r -d '' attr_value; do
  case "$attr_name" in
    ident|filter|working-tree-encoding|text|eol|crlf|export-ignore|export-subst)
      fail "attribut checkout résultat interdit ($attr_name sur $attr_path)"
      ;;
  esac
done <"$attrs"

tmp_patch="$trusted_tmp/workspace.patch"
trusted_git -c safe.directory="$WORKSPACE" --git-dir="$CONTROL/git" --work-tree="$WORKSPACE" \
  diff --cached --binary --no-renames --no-ext-diff --no-textconv --src-prefix=a/ --dst-prefix=b/ >"$tmp_patch"
patch_bytes=$(wc -c <"$tmp_patch" | tr -d ' ')
[[ "$patch_bytes" =~ ^[0-9]+$ ]] || fail "taille patch illisible"
[ "$patch_bytes" -le "$PATCH_LIMIT_BYTES" ] || fail "patch dépasse 32 Mio"
if grep -Eq '^(old|new|deleted)( file)? mode (120000|160000)$|^index [0-9a-f]+\.\.[0-9a-f]+ (120000|160000)$' "$tmp_patch"; then
  fail "symlink ou gitlink modifié dans le patch"
fi
patch_sha=$(sha256sum "$tmp_patch" | awk '{print $1}')
[[ "$patch_sha" =~ ^[0-9a-f]{64}$ ]] || fail "hash patch invalide"

# Les fichiers montés existent déjà en 0600, appartenant à root du userns.
# Une absence de manifeste complet rend l'artefact inexploitable côté hôte.
: >"$PATCH_OUT"
cat "$tmp_patch" >"$PATCH_OUT"
sync
tmp_manifest="$trusted_tmp/workspace-manifest.json"
printf '{"version":2,"base_sha":"%s","patch_sha256":"%s","patch_bytes":%s,"agent_exit":%s,"result_entries":%s,"result_bytes":%s}\n' \
  "$BOBY_BASE_SHA" "$patch_sha" "$patch_bytes" "$agent_status" "$result_entries" "$result_bytes" >"$tmp_manifest"
: >"$MANIFEST_OUT"
cat "$tmp_manifest" >"$MANIFEST_OUT"
sync

exit "$agent_status"
