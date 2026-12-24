#!/usr/bin/env bash
set -euo pipefail

tip=$(gh api "repos/$GITHUB_REPOSITORY/commits/main" --jq .sha)
if [[ "$GITHUB_REF" != refs/heads/main || "$tip" != "$GITHUB_SHA" ]]; then
  echo "Skipping release outside the current main tip."
  exit 0
fi

latest_tag() {
  git tag --merged HEAD --sort=-version:refname |
    awk '/^v[0-9]+\.[0-9]+\.[0-9]+$/ && !seen++ { print }'
}

gh auth setup-git
tag=$(latest_tag)
if [[ -z "$tag" ]]; then
  # semantic-release would otherwise start at 1.0.0.
  tag="v$(node -p "require('./package.json').version")"
  [[ "$tag" =~ ^v0\.[0-9]+\.[0-9]+$ ]]
  gh release create "$tag" --target "$GITHUB_SHA" --generate-notes
else
  npm run release
fi

# Reconcile the alias on retries, even when no new release was required.
git fetch origin --tags
tag=$(latest_tag)
[[ -n "$tag" ]]
[[ "$(gh release view "$tag" --json isDraft,isPrerelease --jq '.isDraft or .isPrerelease')" == false ]]
major=${tag%%.*}
git push --force-with-lease="refs/tags/$major:$(git rev-parse --verify --quiet "refs/tags/$major" || true)" origin "refs/tags/$tag^{}:refs/tags/$major"
