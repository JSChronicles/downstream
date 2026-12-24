# Benchmark the scanner locally

Run these commands from the `downstream-release-sync` repository root with Node 26. Point the tool at a clean source directory. It never calls GitHub, sends events or writes changes. PowerShell, Maven and NuGet rules also need PowerShell 7.6+.

```powershell
node tools/benchmark.ts C:/src/project
node tools/benchmark.ts C:/src/project C:/src/project/.github/downstream-release-sync.yml v2.3.4 5
```

The first command runs Markdown and 30-extension text workloads. The synthetic search replaces literal 0.14.0 versions in memory to exercise the scanner. It is a stress test, not a release plan. The second command benchmarks your actual YAML rules with a simulated tag and five passes. Use a trusted edit-only config. Each target is tested against the same directory. For different repositories, run separately with the matching target. The source placeholder is `sample/self`.

The timer includes path matching, local reads, UTF-8 decoding and transformations. It excludes directory enumeration, configuration loading, authentication, network requests and PR creation. The walker skips .git and symlinks but includes untracked files, so use a clean checkout without dependency directories. Compare the first pass with the median to see caching effects.

## Reference run

Windows, AMD Ryzen 7 9850X3D, Node 26.15.1, five passes over a [pinned uv snapshot](https://github.com/astral-sh/uv/tree/088beee13e32d7c6c15ec163c8df6bda1a120311) with 1,933 regular files. Results depend on the machine and filesystem cache.

| Workload | Files read | Files changed in memory | First pass | Median |
| --- | ---: | ---: | ---: | ---: |
| Root Cargo dependency and crates/uv package version | 2 | 2 | 19 ms | 4 ms |
| Named uv dependency in Cargo manifests | 94 | 1 | 415 ms | 28 ms |
| Markdown text search | 208 | 78 | 1,271 ms | 51 ms |
| 30 extension-specific text rules | 1,729 | 99 | 8,539 ms | 481 ms |

For the two Cargo workloads run `node tools/benchmark.ts C:/src/uv tools/uv-benchmark.yml`. The sample names label offline workloads only.

A separate synthetic run with one small manifest per ecosystem took a median 4 ms for the 13 Node-only rules and 1,725 ms for all 16. PowerShell, Maven and NuGet each launched a separate pwsh process. Restrict these rules to relevant paths.

## Estimate remote cost

Child edits use one depth-one Git clone per target. The offline timer excludes clone time and reads a local directory instead of Git objects. For child repositories, measure a dry run on the intended runner to include network transfer and Git processing. For self edits, the Action still requests one blob per matching file from GitHub. Overlapping rules share the read. Previews consume API quota but do not open pull requests.
