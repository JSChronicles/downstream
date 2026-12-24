import assert from 'node:assert/strict'
import test from 'node:test'
import { canPublish, prepareRelease } from '../tools/release.ts'

test('only main pushes and manual main runs may publish', () => {
  const main = { GITHUB_ACTIONS: 'true', GITHUB_REF: 'refs/heads/main', GITHUB_EVENT_NAME: 'push' }
  assert.ok(canPublish(main, []))
  assert.ok(canPublish({ ...main, GITHUB_EVENT_NAME: 'workflow_dispatch' }, []))
  assert.equal(canPublish({}, []), false)
  assert.equal(canPublish(main, ['--dry-run']), false)
  assert.equal(canPublish({ ...main, GITHUB_EVENT_NAME: 'pull_request' }, []), false)
  assert.equal(canPublish({ ...main, GITHUB_REF: 'refs/heads/topic' }, []), false)
})

test('the release engine loads the GitHub-only plugin pipeline', async () => {
  const { context, plugins } = await prepareRelease()
  assert.deepEqual(
    context.options.plugins?.map((p) => (Array.isArray(p) ? p[0] : p)),
    [
      '@semantic-release/commit-analyzer',
      '@semantic-release/release-notes-generator',
      '@semantic-release/github'
    ]
  )
  assert.equal(typeof plugins.publish, 'function')
})
