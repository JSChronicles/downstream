# Downstream Release Sync

When you publish a release, Downstream Release Sync carries the change to the repositories that use it. In one workflow, this GitHub Action can open a pull request to update install commands in your docs, propose the new version in an app’s manifest, and trigger compatibility tests in another repository.

- **Pull request** scans the default branch and proposes all changed files in one commit. Use `self` to update the repository running the workflow.
- **Dispatch** sends a `repository_dispatch` event to a repository that already handles its own tests, generated files or releases.

**No repositories or events are preconfigured.** Only repositories listed in `targets` are processed. A target with `rules` never sends a dispatch. A target with `event` sends only the named event when `dry-run` is false. Example files are never loaded automatically.

Uses the GitHub.com REST API. The YAML parser is bundled. Inline configuration needs no checkout. File configuration reads from a trusted checkout of the caller.

## Set up the GitHub App

You can register a new GitHub App or reuse one with the permissions and repository access below.

1. Open the owning organization’s **Settings → Developer settings → GitHub Apps → New GitHub App** or [register a personal GitHub App](https://github.com/settings/apps/new). Choose a unique name and enter a homepage such as your repository URL. Leave callback URLs empty and uncheck **Active** under Webhook. The workflow initiates every request.
2. Under **Repository permissions**, grant **Contents → Read and write**. For PR targets also grant **Pull requests → Read and write**. Keep the default Metadata read access. No organization permissions, event subscriptions or branch protection bypass are needed.
3. Choose installation access appropriate to the owners of your targets. For one organization, choose **Only on this account**. Create the App. On its General page copy the **Client ID**. Under **Private keys**, select **Generate a private key** and save the downloaded PEM securely.
4. Under **Install App**, choose each target owner and **Only select repositories**. Include every destination, including the caller when using `self`. Approve any pending permission changes on existing installations. For multiple owners the App must allow those installations.
5. In each **calling** repo open **Settings → Secrets and variables → Actions → Secrets → New repository secret**. Alternatively use organization Actions secrets restricted to trusted calling repositories.

| Actions secret | Value |
| --- | --- |
| `DOWNSTREAM_BOT_CLIENT_ID` | App Client ID from General. The numeric installation ID and OAuth client secret are unrelated. |
| `DOWNSTREAM_BOT_PRIVATE_KEY` | Entire PEM text, including BEGIN and END lines and original line breaks. |

A destination only needs these secrets if its own workflow authenticates as the App too. Keep the PEM out of git, logs and artifacts. Rotate by generating a new key, updating the secret, testing and deleting the old key. Anyone who can use the key can act across the App's installations. Protect the caller workflow and configuration, pin the Action to a reviewed commit, and never run it on untrusted pull request code.

See GitHub's [App registration guide](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app) and [installation tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app).

## Run a preview

The examples pin [Downstream Release Sync v0.1.1](https://github.com/JSChronicles/downstream-release-sync/releases/tag/v0.1.1) by its full commit SHA. When upgrading, review the [release notes](https://github.com/JSChronicles/downstream-release-sync/releases) and update both the SHA and the version comment. For private Actions, allow the calling repositories under **Settings → Actions → General → Access**.

Save [this example](examples/downstream.yml) as `.github/downstream-release-sync.yml` in the caller.

```yaml
targets:
  # Update the caller's README and nested Markdown or MDX documentation.
  - repo: self
    rules:
      - files:
          - README.md
          - 'docs/**/*.md'
          - 'docs/**/*.mdx'
        pattern: '(Current release: )v\d+\.\d+\.\d+'
        replace: '{{1}}{{tag}}'

  # Replace this placeholder with a repository where the App is installed.
  - repo: example-org/consumer
    rules:
      - files: ['**/*.toml']
        exclude: ['**/fixtures/**', 'vendor/**']
        dependency: widget
```

Next, add `.github/workflows/downstream-release-sync.yml`. Adapt the repository names and match patterns to your files. This example expects a README line like `Current release: v1.2.3` and a `widget` dependency in the consumer repository.

```yaml
name: Update downstream repositories
on:
  workflow_dispatch:
    inputs:
      tag:
        description: Optional version override for all targets (v1.2.3)
        type: string
      preview:
        description: Preview only
        type: boolean
        default: true

permissions:
  contents: read
concurrency:
  group: downstream-release-sync-${{ github.repository }}
  cancel-in-progress: false

jobs:
  sync:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: JSChronicles/downstream-release-sync@9748d05a6e41d8804f32e3319c5cbbb4be93d6fa # v0.1.1
        id: sync
        with:
          config: .github/downstream-release-sync.yml
          client-id: ${{ secrets.DOWNSTREAM_BOT_CLIENT_ID }}
          private-key: ${{ secrets.DOWNSTREAM_BOT_PRIVATE_KEY }}
          dry-run: ${{ inputs.preview }}
          tag: ${{ inputs.tag }}
```

Run **Actions → Update downstream repositories → Run workflow** on a trusted branch. For the sample above, enter a tag such as `v1.2.3`. Leave **Preview only** checked. Inspect the filenames in the step log, then rerun with it unchecked to open PRs or send events. A preview uses read access and cannot confirm write permissions or receiver success. To automate after publishing, call the same step in your release job with its tag and commit outputs and `dry-run: 'false'`.

When you omit `config` and `targets`, the Action reads only `.github/downstream-release-sync.yml`. The examples specify this path explicitly for compatibility with v0.1.1. GitHub [does not expose the secrets context to composite actions](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#secrets-context), so pass the two credentials explicitly under `with`. Keep them out of the YAML configuration file.

## Run manually without publishing a release

Use the `workflow_dispatch` workflow above and enter one `tag` for all targets. With [the manual example](examples/manual.yml), entering `v2.0.0` updates the parent README to `v2.0.0` and the downstream docs to `widget==2.0.0`. These rules propose pull requests without creating a Git tag or publishing a release. The input does not change `release-sha`.

## Run automatically on release

After previewing your rules, use this workflow in the parent repository. The checkout supplies `.github/downstream-release-sync.yml` from the released commit, so make sure the file exists there.

```yaml
name: Sync downstream on release
on:
  release:
    types: [published]

concurrency:
  group: downstream-release-sync-${{ github.repository }}
  cancel-in-progress: false

permissions:
  contents: read

jobs:
  sync:
    if: ${{ !github.event.release.prerelease }}
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: JSChronicles/downstream-release-sync@9748d05a6e41d8804f32e3319c5cbbb4be93d6fa # v0.1.1
        with:
          config: .github/downstream-release-sync.yml
          client-id: ${{ secrets.DOWNSTREAM_BOT_CLIENT_ID }}
          private-key: ${{ secrets.DOWNSTREAM_BOT_PRIVATE_KEY }}
```

The explicit `tag` input takes priority for all targets. Otherwise, the Action reads the tag from a published or released non-draft, non-prerelease GitHub release, or from a non-deletion push to `refs/tags/`. For example, `v1.2.3` supplies `{{tag}}` as `v1.2.3` and `{{version}}` as `1.2.3`. Detected tags must match `vX.Y.Z`. To run on tag pushes, replace the release trigger with the following and remove the job's release-specific `if`. Choose one trigger to avoid duplicate dispatches.

```yaml
on:
  push:
    tags: ['v[0-9]+.[0-9]+.[0-9]+']
```

For manual runs or a workflow that creates a tag during a branch build, use the `tag` input when your rules need a version. The Action reads the original event and never guesses from the latest repository release. Plain text edits without version placeholders can still run without a tag.

## Inline YAML

For a short workflow, omit the checkout and add this block under `with`. The list goes directly under the multiline input. This example matches Markdown and MDX anywhere in the repository, including the root README.

```yaml
targets: |
  - repo: self
    rules:
      - files: ['**/*.md', '**/*.mdx']
        pattern: 'widget==\d+\.\d+\.\d+'
        replace: 'widget=={{version}}'
```

Inline `targets` bypasses the default file. Do not supply both `config` and `targets`. Use one entry per repository with either `rules` or `event`. Quote globs, regexes and template strings. Use one YAML document without aliases or duplicate keys. Existing inline JSON arrays remain valid.

## Inputs and results

| Input | Meaning |
| --- | --- |
| `client-id`, `private-key` | Required App credentials |
| `config` | Optional path relative to the checked-out workspace. Defaults to `.github/downstream-release-sync.yml`. The YAML file must contain a top-level `targets` list. |
| `targets` | Inline YAML list of repositories. |
| `tag` | Optional `vX.Y.Z` override for every target. Leave blank for automatic detection. |
| `release-sha` | Full Git commit ID in lowercase hexadecimal (40 digits for SHA-1 or 64 for SHA-256). Defaults to the workflow SHA. Supply the actual published commit if it differs, especially for manual runs. |
| `image-digest` | Optional `sha256:` followed by 64 lowercase hex digits. |
| `dry-run` | Defaults to `false`. Set to `true` for a preview. |

`steps.sync.outputs.results` is a JSON array. Each entry gives the repo and status, with paths, PR URL or event when applicable. Status values are `would-update`, `would-dispatch`, `unchanged`, `opened`, `existing`, `superseded`, `dispatched` and `failed`. A failed target fails the step after remaining targets run. Successful targets are independent. Retrying sends dispatch events again.

## How release PRs are handled

The same rules apply to the caller and child repositories. For a versioned update the bot looks for open PRs from the same GitHub App and source repository, targeting the same repo and base branch. It checks the branch name and generated PR metadata. Keep the hidden tracking comment in the PR description.

- **Same tag.** Return the existing PR link without rescanning or overwriting edits. To regenerate a PR for changed rules at the same tag, close the existing PR first.
- **Newer tag already open.** Return its link with status `superseded`. This check only covers open PRs, not versions already merged.
- **Older tags open.** Open the replacement first. Comment on each eligible older PR with the new version and PR link, then close it. For example, PR #41 might receive “Superseded by v1.10.0 in https://github.com/example-org/consumer/pull/42.” The bot does not delete branches or merge PRs.
- **Cleanup incomplete.** Changed branches or failed comments and closes produce a warning. The older PR remains available for review. Rerun the same tag to retry without repeating a successful comment.
- **No version.** Documentation changes reuse the same generated branch for identical edits on the same base commit. They never close release PRs.

Dry runs do not comment or close PRs. Results may include `wouldReview` for candidate PR numbers, `closed` for successful closures and `pending` for PRs that need review. Use the same concurrency group across workflows updating the same targets to avoid simultaneous release runs.

## Where the repositories live

Run the workflow in the parent repository. Use `actions/checkout` there to make the parent's YAML configuration available, or pass inline `targets` without a checkout. List each destination explicitly. No extra checkout steps or bot workflows are needed in child repositories for pull request updates.

| Target | How the bot gets files |
| --- | --- |
| Child with `rules` | Automatically makes a temporary bare Git clone of the default branch at depth one, including during a dry run. |
| `self` with `rules` | Reads the default branch via GitHub's API. The workflow checkout may be a release tag or contain local edits, so it is only used for configuration. |
| Any target with `event` | Sends the configured dispatch without cloning or scanning. A preview skips the dispatch. |

For child edits, put Git on the runner's PATH and allow HTTPS access to github.com. The bot passes the repository-scoped App token to the clone process without storing it in the remote URL or on disk. It reads committed files directly from Git's object database, preserving their original bytes without running checkout filters or initializing submodules. It uses the cloned commit as the parent of the proposed change. GitHub's API still handles branch and PR creation.

The runner needs temporary space for one repository's latest snapshot at a time. The bot removes each clone after scanning, including when scanning fails. Large binary assets still contribute to clone size. Git LFS entries are pointers and the Action does not fetch the LFS objects.

## Supported files

Pattern rules can edit any regular UTF-8 text file, including Markdown (`.md`), MDX (`.mdx`), plain text, YAML, JSON, TOML, XML, HTML and source code. Matching is textual, so scope patterns to avoid unintended changes in code examples or JSX. Binary files and invalid UTF-8 fail the target. Symlinks, submodules and `.github/workflows/` are skipped.

## Ecosystem rules

Use `ecosystem` with either `key` for the project's own version or `dependency` for a named package. All targets share the same version for a run. For example, a Widget release can update its own PowerShell manifest and the Widget requirement in another repo. Replace the paths and repo names in [the sample](examples/powershell.yml) before use.

```yaml
targets:
  - repo: self
    rules:
      - files: ['modules/**/Widget.psd1']
        ecosystem: powershell
        key: ModuleVersion
  - repo: example-org/consumer
    rules:
      - files: ['**/*.psd1']
        ecosystem: powershell
        dependency: Widget
```

With `tag: v2.3.4`, the first rule sets the top-level `ModuleVersion` to `'2.3.4'`. The second changes existing `ModuleVersion` or `RequiredVersion` values for Widget in `RequiredModules`. It leaves other modules, upper bounds and unversioned names alone. PowerShell module names are case-insensitive. Use UTF-8 manifests with a single top-level hashtable. Dynamic expressions are skipped.

PowerShell, NuGet and Maven rules require **PowerShell 7.6+** (`pwsh` on PATH). These rules parse syntax or XML without importing the module, running the project or evaluating expressions. Other rules run entirely in Node.

| Ecosystem | File | Supported selectors and forms |
| --- | --- | --- |
| `powershell` | `*.psd1` | `key: ModuleVersion` or `dependency: Widget` for quoted versions with two to four numeric components |
| `cargo` | `Cargo.toml` | `key: version` in `[package]` or set `table: workspace.package`. Named dependencies support strings, single-line inline tables and dependency subtables, including workspace, dev and build dependencies. |
| `python` | `*.toml` | `key: version` defaults to `[project]`. Named requirements use the TOML rules below. |
| `requirements` | `*.txt`, `*.in` | Named Python packages at the start of a line with `==`, `>=` or `~=` |
| `npm` | `package.json` | `key: version` or dependencies in dependencies, devDependencies, peerDependencies and optionalDependencies. Also works with Yarn, pnpm and Bun projects. |
| `deno` | `deno.json` | `key: version` or an imports alias with a versioned `npm:` or `jsr:` specifier |
| `composer` | `composer.json` | `key: version` or a package in require or require-dev |
| `bower` | `bower.json` | `key: version` or a package in dependencies or devDependencies |
| `go` | `go.mod` | Module path in a single or grouped require directive |
| `rubygems` | `Gemfile` | Literal gem calls such as `gem 'widget', '~> 1.2.3'` |
| `docker` | Dockerfile, Containerfile and dot suffixes | Exact image name in a FROM line with a numeric tag, optionally prefixed by v. Digest pins stay unchanged. |
| `nuget` | `*.csproj`, `*.fsproj`, `*.vbproj`, `*.props` | `key: version` for PropertyGroup Version or package ID in PackageReference and PackageVersion entries |
| `maven` | `pom.xml` | `key: version` for the project or `dependency: groupId:artifactId` for dependency elements |
| `gradle` | `build.gradle`, `build.gradle.kts` | `dependency: group:artifact` in single-line literal calls such as `implementation("org:widget:1.2.3")` |
| `dart` | `pubspec.yaml` | `key: version` or scalar package constraints in dependencies and dev_dependencies, including Flutter projects |
| `helm` | `Chart.yaml` | `key: version` or a named entry in the dependencies list |

For example, these two rules belong under a target's `rules` list. Use them together when both projects consume the same release.

```yaml
- files: ['**/Cargo.toml']
  ecosystem: cargo
  dependency: widget
- files: ['**/package.json']
  ecosystem: npm
  dependency: '@example/widget'
```

Use literal three-part versions unless noted above. The bot edits existing values and preserves common prefixes like `^` and `~` where supported. It does not resolve ranges, update package hashes, insert missing dependencies or interpret build scripts. Review changes to upper bounds, major versions and generated files separately.

**Lockfiles are excluded from scanning and editing**, even for pattern rules. The scanner recognizes `*.lock`, `*.lockfile`, common structured lock names such as `package-lock.json`, `pnpm-lock.yaml`, `packages.lock.json` and `.terraform.lock.hcl`, plus files such as `go.sum`, `bun.lockb` and `Package.resolved`. Add custom lockfile names to `exclude`. A shallow clone includes the tracked lockfiles in its Git objects, but the scanner skips their contents. The Action never runs package managers to regenerate them.

## Write rules

Rules run in order on each matching UTF-8 file. Use repository-relative paths with forward slashes. Node's [glob matcher](https://nodejs.org/api/path.html#pathmatchesglobpath-pattern) supports `*` and `**`. Include hidden directories explicitly, for example `.github/*.toml`. A rule must match text at least once across its files unless `optional: true`. An already current version counts as a match. Include both old and new text in a pattern when you want repeatable literal edits.

**Set a TOML string in one table** across packages, preserving comments and spacing. Use an empty table name for top-level keys. Narrow the glob when packages have independent versions.

```yaml
files: ['packages/**/Cargo.toml']
table: package
key: version
```

**Update Python requirements** in TOML strings. A dependency rule matches exact names, optional extras and `==`, `>=` or `~=`. For example `"widget>=0.45.0,<0.80.0"` becomes `"widget>=0.46.0,<0.80.0"` for tag `v0.46.0`. Review upper bounds separately. The rule scans quoted requirements in any table.

```yaml
files: ['**/pyproject.toml', '**/constraints.toml']
dependency: widget
```

These TOML shortcuts target quoted three-part versions and skip comments and multiline strings. They do not parse all TOML syntax, compare version order or regenerate lockfiles. Use a dispatch for dependency solving or generated files.

**Update a documentation section** without a release. Put the two HTML comments in the file first.

```yaml
- repo: self
  rules:
    - files: [README.md, 'docs/**/*.md', 'docs/**/*.mdx']
      pattern: '(<!-- install:start -->)[\s\S]*?(<!-- install:end -->)'
      replace: |-
        {{1}}
        Run `uv tool install widget` to install Widget.
        {{2}}
```

Patterns are global, multiline, Unicode JavaScript regular expressions. Single-quoted YAML strings preserve regex backslashes. Replacements accept `{{0}}` for the full match, numbered captures like `{{1}}`, and the same variables as dispatch payloads, including `{{source}}` (owner/repo), `{{tag}}`, `{{version}}` (without v), `{{release_sha}}` and `{{image_digest}}`. Use trusted patterns and avoid interpolating untrusted event strings into YAML.

## Send an optional repository event

Choose an event name that your receiving workflow listens for. For example, a release workflow can ask a consumer to run its compatibility tests.

```yaml
- repo: example-org/consumer
  event: package_released
```

An event without an explicit payload requires a detected or explicit release tag. The Action sends `tag`, `version`, `release_sha` and, when supplied, `image_digest`. A custom payload replaces those defaults with up to ten string fields. This documentation example needs no release tag.

```yaml
- repo: example-org/docs
  event: refresh_docs
  payload:
    repository: '{{source}}'
    revision: '{{release_sha}}'
```

The receiver needs a matching [repository_dispatch workflow](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#repository_dispatch) on its default branch. Dispatch confirms GitHub accepted the request. Check the receiver's Actions tab for completion. Avoid sending an event back into the same workflow.

## Test performance locally

Run `node tools/benchmark.ts C:/src/project` for a read-only scan across 30 file extensions. See the [benchmark guide](tools/README.md) for testing your own YAML, sample results and GitHub API costs.

## Operational notes

- The Action requests a separate installation token per target and attempts to revoke it after use. A 404 often means a missing installation or incorrect name. For 403 check approved App permissions and repository rules.
- The scanner reads only matching regular files. Symlinks, submodules and workflow files under `.github/workflows/` are skipped. Truncated API trees and invalid UTF-8 in selected files fail the target.
- Unchanged files produce no PR. The Action never merges or force-pushes.
- To build and test locally, run `npm ci --ignore-scripts`, `npm run build`, `npm run typecheck` and `npm test`. See the [release workflow](.github/workflows/release.yml) for publication steps.

The bundled [js-yaml](https://github.com/nodeca/js-yaml) 5.6.1 parser in `vendor/` comes from the npm package’s `dist/js-yaml.mjs` and is distributed under its [MIT license](vendor/LICENSE).
