import { test } from 'node:test'
import assert from 'node:assert/strict'
import { configure } from '#action/rules'
import { updatePage } from '#action/confluence'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const rule = { pattern: '(Widget )v\\d+\\.\\d+\\.\\d+', replace: '{{1}}{{tag}}' }
const page = { page: '123', rules: [rule] }
const env = {
  BOT_CLOUD_ID: '12345678-abcd-1234-abcd-123456789abc',
  BOT_EMAIL: 'user@example.org',
  BOT_TOKEN: 'token',
  BOT_SHA: 'a'.repeat(40),
  BOT_TAG: 'v2.1.0',
  BOT_DRY: 'false',
  BOT_TARGETS: JSON.stringify([page])
}
const [target] = configure(env)
assert.ok(target.page)

test('sync a workflow and prose together, preserving other blocks and literal expressions', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sync-block-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'examples'))
  const workflow = 'name: Demo\non: push\n# ${{ github.sha }} & {{tag}} <test> Widget v1.0.0\n'
  const file = 'examples/demo.yml'
  writeFileSync(join(root, file), workflow)
  const config = (path: string, rules: typeof page.rules = []) =>
    configure({
      ...env,
      GITHUB_WORKSPACE: root,
      BOT_TARGETS: JSON.stringify([{ page: '123', rules, blocks: [{ heading: 'Build & test', file: path }] }])
    })[0]
  const mixed = config(file, page.rules)
  const only = config(file)
  assert.ok(mixed.page && only.page)
  const heading = '<h2 id="demo"><strong>Build &amp; test</strong></h2>'
  const macro = (body: string) =>
    '<ac:structured-macro ac:name="code" ac:schema-version="1"><ac:parameter ac:name="language">yaml</ac:parameter><ac:plain-text-body><![CDATA[' +
    body +
    ']]></ac:plain-text-body></ac:structured-macro>'
  const other = '<h2>Other</h2>' + macro('other')
  const before = heading + '<p>Widget v1.0.0</p>' + macro('old') + other
  const after = heading + '<p>Widget v2.1.0</p>' + macro(workflow) + other
  let writes = 0
  await updatePage(mixed, env, async (_, init) => {
    if (!init?.method) return read(before)
    writes++
    assert.equal(JSON.parse(String(init.body)).body.value, after)
    return Response.json({})
  })
  assert.equal(writes, 1)
  const run = (body: string, dry = 'false') =>
    updatePage(only, { ...env, BOT_DRY: dry }, async (_, init) => {
      assert.equal(init?.method, undefined)
      return read(body)
    })
  assert.equal((await run(after)).status, 'unchanged')
  assert.equal((await run(before, 'true')).status, 'would-update')
  await assert.rejects(run(other), /Missing Confluence heading/)
  await assert.rejects(run(before + before), /Duplicate Confluence heading/)
  await assert.rejects(run(heading + other), /Expected one code block/)
  await assert.rejects(run(heading + macro('a') + macro('b')), /Expected one code block/)
  assert.throws(() => config('outside.yml'), /examples/)
  assert.throws(() => config('examples/../private.yml'), /relative/)
  writeFileSync(join(root, file), ']]>')
  assert.throws(() => config(file), /example text/)
})
const current = { id: '123', title: 'Versions', status: 'current' }
function read(value: string) {
  return Response.json({ ...current, version: { number: 7 }, body: { storage: { value } } })
}

test('Confluence publishes one new version and preserves storage markup', async () => {
  const prefix = '<a title="Widget v1.0.0">Link</a><!--Widget v1.0.0--><![CDATA[Widget v1.0.0]]>&amp;'
  const url = 'https://api.atlassian.com/ex/confluence/' + env.BOT_CLOUD_ID + '/wiki/api/v2/pages/123'
  const calls: string[] = []
  const result = await updatePage(target, env, async (path, init) => {
    calls.push(String(path))
    assert.equal(init?.redirect, 'error')
    assert.equal(
      new Headers(init.headers).get('authorization'),
      'Basic ' + Buffer.from('user@example.org:token').toString('base64')
    )
    if (!init.method) return read(prefix + '<p>Widget v1.0.0</p>')
    assert.equal(init.method, 'PUT')
    assert.deepEqual(JSON.parse(String(init.body)), {
      ...current,
      version: { number: 8 },
      body: { representation: 'storage', value: prefix + '<p>Widget v2.1.0</p>' }
    })
    return Response.json({})
  })
  assert.deepEqual(calls, [url + '?body-format=storage', url])
  assert.equal(result.status, 'updated')
})

test('preview, unchanged, missing and ambiguous matches never publish', async () => {
  const run = (body: string, dry = 'false') =>
    updatePage(target, { ...env, BOT_DRY: dry }, async (_, init) => {
      assert.equal(init?.method, undefined)
      return read(body)
    })
  assert.equal((await run('Widget v1.0.0', 'true')).status, 'would-update')
  assert.equal((await run('Widget v2.1.0')).status, 'unchanged')
  await assert.rejects(run('Other v1.0.0'), /found 0/)
  await assert.rejects(run('Widget v1.0.0<br/>Widget v2.0.0'), /found 2/)
})

test('page errors omit response content and stale edits are not retried', async () => {
  await assert.rejects(
    updatePage(target, env, async () => new Response('private', { status: 403 })),
    /HTTP 403\)$/
  )
  await assert.rejects(
    updatePage(target, env, async () => Response.json(current)),
    /Invalid or unpublished/
  )
  let calls = 0
  await assert.rejects(
    updatePage(target, env, async () =>
      ++calls === 1 ? read('Widget v1.0.0') : new Response('private', { status: 409 })
    ),
    /HTTP 409\)$/
  )
  assert.equal(calls, 2)
})

test('validate credentials, page IDs and text-only rules before running targets', () => {
  for (const targets of [
    [page, page],
    [{ ...page, page: '../123' }],
    [{ ...page, repo: 'self' }],
    [{ ...page, rules: [{ ...rule, replace: '<b>{{tag}}</b>' }] }]
  ]) {
    assert.throws(() => configure({ ...env, BOT_TARGETS: JSON.stringify(targets) }))
  }
  assert.throws(() => configure({ ...env, BOT_TOKEN: '' }), /confluence-token/)
  assert.throws(() => configure({ ...env, BOT_CLOUD_ID: 'invalid' }), /confluence-cloud-id/)
  assert.throws(
    () => configure({ ...env, BOT_TARGETS: JSON.stringify([page, { repo: 'org/docs', event: 'release' }]) }),
    /client-id/
  )
})
