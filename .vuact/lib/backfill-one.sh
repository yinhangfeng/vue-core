#!/usr/bin/env bash
# Publish one backfilled upstream version.
#
# Deliberately a separate process: bash ignores `set -e` for a function invoked
# in a conditional context (`if ! fn`), which is how an earlier loop shipped
# release tags for versions whose publish had just failed.

set -euo pipefail

v="${1:?version}"
base="${2:?patch base}"
latest="${3:-}"
publish="${4:-true}"
kit="${VUACT_KIT:?VUACT_KIT must point at the copied .vuact directory}"

echo "::group::backfill ${v}"

# Start from the pristine upstream tag every time, so a failed attempt cannot
# poison the next one.
git reset --hard -q
git clean -fdq
git checkout -B "backfill/v${v}" "v${v}"

# Replay whatever dev carries on top of its own upstream base: the patch series
# plus the .vuact tooling.
commits=$(git rev-list --reverse "${base}..origin/dev")
if [ -n "$commits" ]; then git cherry-pick $commits; fi

# pnpm is pinned per tag; a single setup-pnpm action cannot switch per iteration.
pm=$(node -p "require('./package.json').packageManager.replace(/^pnpm@/, '')")
echo "pnpm ${pm}"
npx --yes "pnpm@${pm}" install --frozen-lockfile
npx --yes "pnpm@${pm}" run build runtime-dom
npx --yes "pnpm@${pm}" run build-dts

ver=$(node "${kit}/lib/version.mjs" --upstream "$v" --plain)
echo "release version: ${ver}"
node "${kit}/lib/stamp.mjs" --upstream "$v" --version "$ver"
git add packages/runtime-dom/package.json
git commit --no-verify -m "chore(release): @vuact/runtime-dom@${ver}"
node "${kit}/lib/verify.mjs" --upstream "$v" --version "$ver"

if [ "${publish}" != "false" ]; then
  # Only the newest stable upstream version may claim `latest`; everything else
  # lands on a helper tag so backfilling an old kernel cannot move it backwards.
  if [ "$v" = "$latest" ]; then tag=latest; else tag=backfill; fi
  ( cd packages/runtime-dom && npm publish --access public --tag "$tag" --provenance )
  git tag -f "pkg/vuact-runtime-dom/${ver}"
  git push origin "refs/tags/pkg/vuact-runtime-dom/${ver}" --force
fi

echo "::endgroup::"
