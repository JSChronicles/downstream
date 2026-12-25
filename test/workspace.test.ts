import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { configure } from '#action/rules'
import { runTarget } from '#action/github'

const rule = { files: ['**/*'], pattern: 'sdk = "[0-9.]+"', replace: 'sdk = "{{version}}"' }
const env = {
  BOT_MODE: 'workspace',
  BOT_TAG: 'v0.3.1',
  BOT_SHA: 'a'.repeat(40),
  BOT_DRY: 'false',
  GITHUB_REPOSITORY: 'org/sdk',
  BOT_TARGETS: JSON.stringify([{ repo: 'self', rules: [rule] }])
}
const old = 'sdk = "0.3"\r\n'
function checkout(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'sync workspace-'))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd: root, encoding: 'utf8' })
  git('init', '-q')
  mkdirSync(join(root, '.github/workflows'), { recursive: true })
  mkdirSync(join(root, 'docs'))
  for (const file of ['docs/quick start.md', '.github/workflows/test.yml', 'Cargo.lock'])
    writeFileSync(join(root, file), old)
  git('add', '.')
  writeFileSync(join(root, 'untracked.md'), old)
  const run = (inputs: NodeJS.ProcessEnv = {}) => {
    const options = { ...env, GITHUB_WORKSPACE: root, ...inputs }
    return runTarget(configure(options)[0], options)
  }
  return { root, git, run, file: join(root, 'docs/quick start.md') }
}

test('workspace previews and updates local edits without staging or credentials', async (t) => {
  const { root, file, git, run } = checkout(t)
  writeFileSync(file, 'local\r\n' + old)
  const files = ['docs/quick start.md']
  assert.deepEqual(await run({ BOT_DRY: 'true' }), { status: 'would-update', files })
  assert.equal(readFileSync(file, 'utf8'), 'local\r\n' + old)
  assert.deepEqual(await run(), { status: 'updated', files })
  assert.equal(readFileSync(file, 'utf8'), 'local\r\nsdk = "0.3.1"\r\n')
  assert.equal(git('show', ':docs/quick start.md'), old)
  for (const name of ['untracked.md', 'Cargo.lock', '.github/workflows/test.yml'])
    assert.equal(readFileSync(join(root, name), 'utf8'), old)
  assert.deepEqual(await run(), { status: 'unchanged', files: [] })
})

test('workspace validates all required matches before writing', async (t) => {
  const { file, run } = checkout(t)
  await assert.rejects(
    run({ BOT_TARGETS: JSON.stringify([{ repo: 'self', rules: [rule, { ...rule, pattern: 'missing' }] }]) }),
    /No matches for rule 2/
  )
  assert.equal(readFileSync(file, 'utf8'), old)
})

test('workspace refuses linked files and directory substitutions', async (t) => {
  const { file, root, run } = checkout(t)
  const copy = join(root, 'copy')
  linkSync(file, copy)
  await assert.rejects(run(), /Unsafe workspace file/)
  renameSync(join(root, 'docs'), join(root, 'original'))
  symlinkSync(join(root, 'original'), join(root, 'docs'), 'junction')
  await assert.rejects(run(), /workspace symlink/)
  assert.equal(readFileSync(copy, 'utf8'), old)
})

test('workspace rejects remote operations even with credentials', () => {
  const self = { repo: 'self', rules: [rule] }
  for (const targets of [
    [{ repo: 'org/sdk', rules: [rule] }],
    [{ page: '123' }],
    [self, self],
    [{ repo: 'self', event: 'sync' }]
  ]) {
    assert.throws(
      () => configure({ ...env, BOT_CLIENT: 'id', BOT_KEY: 'key', BOT_TARGETS: JSON.stringify(targets) }),
      /one self target|Unexpected configuration field/
    )
  }
  assert.throws(() => configure({ ...env, BOT_MODE: 'typo' }), /Invalid mode/)
  assert.throws(() => configure({ ...env, BOT_MODE: 'remote' }), /Missing client-id/)
})
