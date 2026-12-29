#!/usr/bin/env bash
# tools/release/cut-release-line.sh — cut a release line (MDRS-305)
#
# A release line is a branch `release/<name>` cut from one commit of `main`:
#   * a commit that passed testing in development, to release it while
#     `main`'s head is not ready;
#   * the commit production runs (its release tag), for a hotfix.
# release-please, CD (development) and the per-app deploy workflows run on it
# as they do on `main`. docs/runbooks/release-lines.md says the whole path.
#
# Usage:
#   tools/release/cut-release-line.sh <commit or tag> <name>          # check and print
#   tools/release/cut-release-line.sh <commit or tag> <name> --push   # and push
#
# Checks, before anything is pushed:
#   * the commit is on `main` (an ancestor of origin/main);
#   * for every component in the manifest at that commit, the tag
#     `<component>-v<version>` exists and is an ancestor of the commit, so
#     release-please on the line finds each component's last release;
#   * `release/<name>` does not exist yet.
# When the commit predates MDRS-305 (its cd-development.yaml does not run on
# `release/**`), the line gets one more commit that takes .github/workflows,
# tools/ci and tools/release from main: a push runs the workflow files of the
# pushed commit, so without it the line would run none of this.
#
# Without --push it only prints what it would push. It never touches `main`.

set -euo pipefail

die() {
  echo "cut-release-line: $*" >&2
  exit 1
}

[ "$#" -ge 2 ] || die "usage: cut-release-line.sh <commit or tag> <name> [--push]"
ref=$1
name=$2
push=false
[ "${3:-}" = "--push" ] && push=true
[[ "$name" =~ ^[a-z0-9][a-z0-9._-]*$ ]] || die "name must match [a-z0-9][a-z0-9._-]*: $name"
branch="release/${name}"

cd "$(git rev-parse --show-toplevel)"
git fetch --quiet --tags origin main
cut=$(git rev-parse --verify "${ref}^{commit}") || die "not a commit: $ref"
git merge-base --is-ancestor "$cut" origin/main || die "$ref ($cut) is not on main"
if git ls-remote --exit-code --heads origin "refs/heads/${branch}" >/dev/null; then
  die "${branch} already exists on origin"
fi

manifest=$(git show "${cut}:.release-please-manifest.json")
config=$(git show "${cut}:release-please-config.json")
missing=0
while IFS=$'\t' read -r path component version; do
  tag="${component}-v${version}"
  if ! git rev-parse --verify --quiet "refs/tags/${tag}" >/dev/null; then
    echo "  ✖ ${path}: tag ${tag} does not exist" >&2
    missing=1
  elif ! git merge-base --is-ancestor "${tag}^{commit}" "$cut"; then
    echo "  ✖ ${path}: tag ${tag} is not an ancestor of ${cut}" >&2
    missing=1
  else
    echo "  ✔ ${path}: last release ${tag}"
  fi
done < <(jq -r --argjson c "$config" \
  'to_entries[] | [.key, ($c.packages[.key].component // ""), .value] | @tsv' <<<"$manifest")
[ "$missing" -eq 0 ] || die "release-please on ${branch} could not find these last releases"

tooling=(.github/workflows tools/ci tools/release)
work=$(mktemp -d)
trap 'git worktree remove --force "$work" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
git worktree add --quiet --detach "$work" "$cut"
if ! git show "${cut}:.github/workflows/cd-development.yaml" | grep -qF "'release/**'"; then
  echo "${cut} predates main's release-line tooling; adding one commit that takes it from main:"
  git -C "$work" checkout origin/main -- "${tooling[@]}"
  git -C "$work" diff --cached --stat | sed 's/^/  /'
  git -C "$work" commit --quiet \
    -m "ci(repo): take main's release-line workflows onto ${branch}" \
    -m "The line is cut from ${cut}, which predates them (MDRS-305)."
fi
head=$(git -C "$work" rev-parse HEAD)

echo
echo "release line: ${branch}"
echo "  cut from:   ${cut} ($(git log -1 --format='%s' "$cut"))"
echo "  head:       ${head}"
if [ "$push" = true ]; then
  git push origin "${head}:refs/heads/${branch}"
  echo "pushed. release-please opens the line's release PR once a releasable commit lands on it."
else
  echo "dry run; to push: git push origin ${head}:refs/heads/${branch}"
  echo "(the commit lives in this clone only until then; or re-run with --push)"
fi
