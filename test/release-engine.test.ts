import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import test from 'node:test'
import { canPublish, prepareRelease } from '../tools/release.ts'
import { configure, scan } from '#action/rules'

test('README sync preserves step names, IDs, inline comments and unrelated refs', async () => {
  const [target] = configure({
    GITHUB_WORKSPACE: process.cwd(),
    GITHUB_REPOSITORY: 'JSChronicles/downstream-release-sync',
    BOT_MODE: 'workspace',
    BOT_CONFIG: 'tools/readme.yml',
    BOT_SHA: 'a'.repeat(40),
    BOT_TAG: 'v0.5.1',
    BOT_DRY: 'true'
  })
  assert.ok(target.rules)
  const action = 'JSChronicles/downstream-release-sync@'
  const sample = (version: string) =>
    [
      '- uses: ' + action + version,
      '- name: Sync docs',
      '  uses: ' + action + version,
      '- id: sync_first',
      '  uses: ' + action + version,
      '- uses: ' + action + version,
      '  id: sync_last',
      '- name: Update documentation',
      '  id: sync_docs',
      '  uses: ' + action + version,
      '- uses: ' + action + version + ' # docs',
      '- uses: other/action@v0.5.0',
      '- uses: ' + action + 'v0.5.0-beta.1',
      'Example: ' + action + 'v0.5.0'
    ].join('\r\n')
  const tree = [{ path: 'README.md', mode: '100644', sha: 'readme' }]
  const [change] = await scan({ tree }, target.rules, async () => sample('v0.5.0'))
  assert.equal(change.content, sample('v0.5.1'))
})

test('only main pushes and manual main runs may publish', () => {
  const main = { GITHUB_ACTIONS: 'true', GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'push' }
  assert.ok(canPublish(main, []))
  assert.ok(canPublish({ ...main, GITHUB_EVENT_NAME: 'workflow_dispatch' }, []))
  assert.equal(canPublish({}, []), false)
  assert.equal(canPublish(main, ['--dry-run']), false)
  assert.equal(canPublish({ ...main, GITHUB_EVENT_NAME: 'pull_request' }, []), false)
  assert.equal(canPublish({ ...main, GITHUB_REF: 'refs/heads/topic' }, []), false)
})

test('the release engine loads the README and GitHub plugin pipeline', async () => {
  const { context, plugins } = await prepareRelease()
  assert.deepEqual(
    context.options.plugins?.map((p) => (Array.isArray(p) ? p[0] : p)),
    [
      '@semantic-release/commit-analyzer',
      '@semantic-release/release-notes-generator',
      './tools/readme.ts',
      '@semantic-release/github'
    ]
  )
  assert.equal(typeof plugins.prepare, 'function')
  assert.equal(typeof plugins.publish, 'function')
})

test('release preparation commits only action examples and is safe to retry', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'readme-release-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }))
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'main')
  git('config', 'core.autocrlf', 'false')
  git('config', 'commit.gpgSign', 'false')
  mkdirSync(join(cwd, 'tools'))
  for (const file of ['README.md', 'tools/readme.yml']) copyFileSync(file, join(cwd, file))
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'initial')
  const env = { GITHUB_REPOSITORY: 'JSChronicles/downstream-release-sync' }
  const gitTag = 'v99.2.3'
  const head = () => git('rev-parse', 'HEAD')
  const first = head()
  const { context, plugins } = await prepareRelease()
  const run = async (dryRun = false) => {
    const nextRelease = { gitHead: head(), gitTag, version: gitTag.slice(1) }
    await plugins.prepare({
      ...context,
      cwd,
      env,
      nextRelease,
      commits: [],
      lastRelease: {},
      options: { ...context.options, dryRun, repositoryUrl: 'https://github.com/' + env.GITHUB_REPOSITORY }
    })
    return nextRelease.gitHead
  }
  git('init', '--bare', '-q', '-b', 'main', 'remote.git')
  git('remote', 'add', 'origin', './remote.git')
  git('push', '-q', 'origin', 'main')
  assert.equal(await run(true), first)
  assert.equal(head(), first)
  const releaseHead = await run()
  const updated = head()
  assert.notEqual(updated, first)
  assert.equal(git('diff', '--name-only', first, updated), 'README.md')
  assert.equal(releaseHead, updated)
  assert.equal(git('--git-dir=remote.git', 'rev-parse', 'main'), updated)
  git('tag', gitTag, releaseHead)
  const expected = git('show', first + ':README.md').replaceAll(
    /JSChronicles\/downstream-release-sync@\S+/g,
    'JSChronicles/downstream-release-sync@' + gitTag
  )
  assert.equal(git('show', gitTag + ':README.md'), expected)
  await run()
  assert.equal(head(), updated)
  const file = join(cwd, 'README.md')
  writeFileSync(file, readFileSync(file, 'utf8') + '\nlocal change\n')
  await assert.rejects(run(), /clean checkout/)
  git('restore', 'README.md')
  git('switch', '-q', '--detach', first)
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.org',
    'commit',
    '--allow-empty',
    '-qm',
    'diverged'
  )
  await assert.rejects(run(), /git push/)
  assert.equal(git('--git-dir=remote.git', 'rev-parse', 'main'), updated)
})
