import { execFileSync } from 'node:child_process'
import { configure } from '#action/rules'
import { runTarget } from '#action/github'

interface Release {
  cwd: string
  nextRelease: { gitHead: string; gitTag: string }
  env: NodeJS.ProcessEnv
}

export async function prepare(_options: unknown, { cwd, env, nextRelease }: Release) {
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  if (
    git('rev-parse', 'HEAD') !== nextRelease.gitHead ||
    git('status', '--porcelain', '--untracked-files=no')
  )
    throw new Error('Expected a clean checkout at the release commit')
  const inputs = {
    GITHUB_WORKSPACE: cwd,
    GITHUB_REPOSITORY: env.GITHUB_REPOSITORY,
    BOT_CONFIG: 'tools/readme.yml',
    BOT_MODE: 'workspace',
    BOT_TAG: nextRelease.gitTag,
    BOT_SHA: nextRelease.gitHead,
    BOT_DRY: 'false'
  }
  const [target] = configure(inputs)
  const { status, files } = await runTarget(target, inputs)
  if (status === 'unchanged') return
  if (status !== 'updated' || files?.length !== 1 || files[0] !== 'README.md')
    throw new Error('Expected only README.md to change')
  git('diff', '--check', '--', 'README.md')
  git(
    '-c',
    'user.name=python-release-bot[bot]',
    '-c',
    'user.email=python-release-bot[bot]@users.noreply.github.com',
    'commit',
    '-m',
    'docs: sync action examples for ' + nextRelease.gitTag,
    '--',
    'README.md'
  )
  // Core tags the new HEAD after prepare. A rejected main update must stop tagging.
  git('push', 'origin', 'HEAD:refs/heads/main')
}
