import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { releaseTag } from '#action/config'
import { configure } from '#action/rules'

function fixture(t: import('node:test').TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'tag-event-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const file = join(root, 'event.json')
  return (name: string, event: unknown, tag = '') => {
    writeFileSync(file, JSON.stringify(event))
    return releaseTag({ GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: file, BOT_TAG: tag })
  }
}

test('automatic tag fills rule templates and dispatch payloads, explicit tag wins', (t) => {
  const detect = fixture(t)
  const event = { action: 'published', release: { tag_name: 'v2.3.4', draft: false, prerelease: false } }
  assert.equal(detect('release', event, 'v1.0.0'), 'v1.0.0')
  assert.equal(detect('release', { ...event, action: 'released' }), 'v2.3.4')
  assert.equal(detect('push', { ref: 'refs/tags/v4.0.0', deleted: false }), 'v4.0.0')
  const env = {
    BOT_TAG: detect('release', event),
    BOT_CLIENT: 'id',
    BOT_KEY: 'key',
    BOT_DRY: 'true',
    GITHUB_REPOSITORY: 'org/parent',
    BOT_SHA: 'b'.repeat(40),
    BOT_TARGETS: JSON.stringify([
      { repo: 'self', rules: [{ files: ['README.md'], pattern: 'old', replace: '{{tag}}' }] },
      { repo: 'org/child', event: 'update' }
    ])
  }
  const [parent, child] = configure(env)
  assert.ok(parent.rules && child.payload)
  assert.equal(parent.rules[0].apply('old').text, 'v2.3.4')
  assert.equal(child.payload.version, '2.3.4')
  assert.equal(child.payload.tag, 'v2.3.4')
  assert.throws(
    () => configure({ ...env, BOT_TAG: detect('push', { ref: 'refs/tags/latest' }) }),
    /Expected tag/
  )
})

test('no implicit tag on manual runs, branch pushes, deletions or unpublished releases', (t) => {
  const detect = fixture(t)
  assert.equal(detect('workflow_dispatch', { ref: 'refs/tags/v1.2.3' }), '')
  assert.equal(detect('push', { ref: 'refs/heads/v1.2.3' }), '')
  assert.equal(detect('push', { ref: 'refs/tags/v1.2.3', deleted: true }), '')
  const release = { tag_name: 'v1.2.3' }
  assert.equal(detect('release', { action: 'unpublished', release }), '')
  assert.equal(detect('release', { action: 'published', release: { ...release, prerelease: true } }), '')
  assert.equal(detect('release', { action: 'published', release: { ...release, draft: true } }), '')
})

test('manual and detected versions apply to all targets', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'manual-event-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const file = join(root, 'push.json')
  writeFileSync(file, JSON.stringify({ ref: 'refs/tags/v7.0.0' }))
  const env = {
    BOT_CLIENT: 'client',
    BOT_KEY: 'key',
    BOT_SHA: 'a'.repeat(40),
    BOT_DRY: 'true',
    GITHUB_REPOSITORY: 'org/parent',
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    BOT_TAG: '',
    BOT_TARGETS: [
      '- repo: self',
      '  rules:',
      '    - files: [README.md]',
      '      pattern: old',
      '      replace: "{{tag}} / {{version}}"',
      '- repo: org/child',
      '  event: update'
    ].join('\n')
  }
  assert.throws(() => configure(env), /needs a tag/)
  const [parent, child] = configure({ ...env, BOT_TAG: 'v1.2.3' })
  assert.ok(parent.rules && child.payload)
  assert.equal(parent.rules[0].apply('old').text, 'v1.2.3 / 1.2.3')
  assert.equal(child.payload.tag, 'v1.2.3')
  assert.equal(child.payload.version, '1.2.3')
  const push = { ...env, GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_PATH: file }
  assert.deepEqual(
    configure(push).map((t) => t.tag),
    ['v7.0.0', 'v7.0.0']
  )
  assert.deepEqual(
    configure({ ...push, BOT_TAG: 'v9.8.7' }).map((t) => t.tag),
    ['v9.8.7', 'v9.8.7']
  )
})
