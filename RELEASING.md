# Development and releases

Use Node.js 26.13 or newer in the 26.x line, Git and PowerShell 7.6+. From the repository root, run

```sh
npm ci --ignore-scripts
npm run build
npm run typecheck
npm test
```

Edit TypeScript in `src/` and commit the generated `dist/` files with each change. The composite Action runs `dist/main.js` directly and uses the PowerShell helpers in `src/` and the parser in `vendor/`. Callers need no npm install. Tests use local Git repositories and mocked GitHub requests.

## Publishing

A push to `main` or a manual **Release** run on `main` builds the Action, checks the committed output and runs the tests. The first successful run publishes `v0.1.0` from the initial version in `package.json`. After that, Git tags are the version source. The package stays private and its initial version stays unchanged.

Use Conventional Commits on main, including the title when squash merging.

| Commit | Release during 0.x |
| --- | --- |
| `feat:`, `feature:`, breaking change | Minor |
| `fix:`, `perf:`, revert, `chore(deps):`, `build(deps):` | Patch |
| Routine documentation, CI or test changes | None |

Semantic Release generates notes and publishes to GitHub using the workflow token with contents write access. No npm publishing or downstream App credentials are involved. Allow the workflow to create version tags and update the floating major tag. Only a published stable release advances `v0`. Consumers can pin a full reviewed commit SHA to avoid automatic updates.

If publication stops after creating a tag, verify the tag points to the intended tested commit and finish publishing its GitHub Release before rerunning **Release** on main. Reruns reconcile the major tag even when no version bump is due. Before moving to 1.x, review the breaking-change rule in `.releaserc.json`.
