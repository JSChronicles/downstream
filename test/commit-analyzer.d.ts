declare module '@semantic-release/commit-analyzer' {
  export function analyzeCommits(
    config: unknown,
    context: { cwd: string; commits: { message: string; hash: string }[]; logger: { log: () => void } }
  ): Promise<'major' | 'minor' | 'patch' | null>
}
