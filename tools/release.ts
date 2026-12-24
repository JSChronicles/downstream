import release, { getLogger, resolveConfig, resolveEnvCi } from '@semantic-release/core'

// The core engine leaves CI policy to the caller.
export function canPublish(env: NodeJS.ProcessEnv, args: string[]): boolean {
  return (
    env.GITHUB_ACTIONS === 'true' &&
    env.GITHUB_REF === 'refs/heads/main' &&
    ['push', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME ?? '') &&
    !args.includes('--dry-run')
  )
}

export async function prepareRelease() {
  const { stdout, stderr } = process
  const cwd = process.cwd()
  const env = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)
  )
  const envCi = resolveEnvCi({ cwd, env })
  const logger = getLogger({ stdout, stderr })
  const context = { cwd, env, envCi, logger, stdout, stderr }
  const dryRun = !canPublish(env, process.argv.slice(2))
  const { options, plugins } = await resolveConfig(context, { dryRun }, { buildPlugins: true })
  if (!plugins) throw new Error('Missing release plugins')
  // Core resolves the full branch list from Git before running plugins.
  return { context: { ...context, options, branch: { name: envCi.branch }, branches: [] }, plugins }
}

if (import.meta.main) await release(await prepareRelease())
