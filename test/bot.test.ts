import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { configure, scan } from '#action/rules'
import { runTarget } from '#action/github'

type Api = NonNullable<Parameters<typeof runTarget>[2]>
type Body = {
  title?: string
  head?: string
  body?: string
  state?: string
  tree?: unknown[]
  permissions?: unknown
  repositories?: string[]
  parents?: string[]
  base_tree?: string
}
const env = {
  GITHUB_REPOSITORY: 'org/parent',
  BOT_DRY: 'false',
  BOT_CLIENT: 'client',
  BOT_KEY: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs8',
    format: 'pem'
  }),
  BOT_SHA: 'a'.repeat(40),
  BOT_TAG: 'v2.1.0'
}
const rules = [{ files: ['**/*.toml'], exclude: ['**/fixtures/**'], dependency: 'widget' }]
const config = (targets: unknown, overrides: NodeJS.ProcessEnv = {}) =>
  configure({ ...env, ...overrides, BOT_TARGETS: JSON.stringify(targets) })
const [target] = config([{ repo: 'self', rules }])
assert.ok(target.rules)
const entry = (path: string, mode = '100644') => ({ path, mode, sha: path })

test('root and nested manifests, exclusions, comments, boundaries and ranges', async () => {
  const tree = ['pyproject.toml', 'a/b/pins.toml', 'a/fixtures/test.toml', 'README.md'].map((p) => entry(p))
  tree.push(entry('link.toml', '120000'))
  const before = 'deps = ["widget>=1.0.0,<3","other-widget==1.0.0",\'widget==1.0.0\'] # "widget==1.0.0"\r\n'
  const changes = await scan({ tree }, target.rules!, async () => before)
  assert.deepEqual(
    changes.map((c) => c.path),
    ['pyproject.toml', 'a/b/pins.toml']
  )
  assert.equal(
    changes[0].content,
    before.replace('>=1.0.0', '>=2.1.0').replace("'widget==1.0.0", "'widget==2.1.0")
  )
  assert.deepEqual(await scan({ tree }, target.rules!, async () => changes[0].content), [])
})

test('table scope and docs capture replacements preserve whitespace', async () => {
  const [t] = config([
    {
      repo: 'self',
      rules: [
        { files: ['**/*.toml'], table: 'project', key: 'version' },
        { files: ['**/*.md'], pattern: '(install v)[0-9.]+', replace: '{{1}}{{version}}' }
      ]
    }
  ])
  const input = '[project]\r\nversion = "1.0.0" # keep\r\n[other]\r\nversion = "1.0.0"'
  assert.ok(t.rules)
  const out = await scan({ tree: [entry('a.toml'), entry('docs/README.md')] }, t.rules, async (path) =>
    path === 'a.toml' ? input : 'install v0.1.2'
  )
  assert.deepEqual(
    out.map((x) => x.content),
    [input.replace('1.0.0', '2.1.0'), 'install v2.1.0']
  )
})

test('reject incomplete scans and invalid configuration', async () => {
  await assert.rejects(
    scan({ truncated: true, tree: [] }, target.rules!, async () => assert.fail()),
    /truncated/
  )
  await assert.rejects(
    scan({ tree: [] }, target.rules!, async () => assert.fail()),
    /No matches/
  )
  for (const repo of ['../evil', 'org/..', 'org/foo?']) assert.throws(() => config([{ repo, rules }]))
  assert.throws(() =>
    config([
      { repo: 'self', rules },
      { repo: 'org/parent', rules }
    ])
  )
  assert.throws(() => config([{ repo: 'self', rules }], { BOT_TAG: '' }))
  assert.throws(() => config([{ repo: 'self', rules }], { BOT_TAG: 'bad' }))
})

function mock(pulls: ReturnType<typeof botPull>[] = []) {
  const calls: { path: string; body?: Body; method?: string }[] = []
  const api = async (token: string, url: string, data?: unknown, method?: string) => {
    const body = data as Body | undefined
    const path = url.replace(/^\/repos\/org\/\w+/, '')
    calls.push({ path, body, method })
    if (path === '/installation') return { id: 7, app_slug: 'sync' }
    if (path === '/app/installations/7/access_tokens') return { token: 'temporary' }
    assert.equal(token, 'temporary')
    if (!path) return { default_branch: 'main' }
    if (path === '/commits/main') return { sha: 'base', commit: { tree: { sha: 'tree' } } }
    if (path.startsWith('/git/trees/')) return { tree: [entry('a.toml'), entry('b.toml')] }
    if (path.startsWith('/git/blobs/'))
      return { encoding: 'base64', content: Buffer.from('a=["widget==1.0.0"]').toString('base64') }
    if (path.startsWith('/pulls?')) return pulls.filter((pr) => pr.state === 'open')
    if (path.startsWith('/git/ref/')) throw Object.assign(new Error(), { status: 404 })
    if (path === '/git/trees' || path === '/git/commits') return { sha: 'c'.repeat(40) }
    if (path === '/pulls') {
      assert.ok(body?.title && body.head)
      const pr = botPull(42, body.title.split(' ').at(-1)!)
      Object.assign(pr, { body: body.body, title: body.title, html_url: 'pr' })
      pr.head.ref = body.head
      pulls.push(pr)
      return pr
    }
    if (path.startsWith('/pulls/')) {
      const pr = pulls.find((item) => item.number === Number(path.split('/')[2]))
      assert.ok(pr)
      if (method === 'PATCH') {
        assert.ok(body?.state)
        pr.state = body.state
      }
      return pr
    }
    if (path.startsWith('/issues/')) {
      if (!body) return []
      return { body: body.body }
    }
    assert.ok(['/git/refs', '/dispatches', '/installation/token'].includes(path))
  }
  return { api: api as Api, calls }
}

test('skip binary and invalid UTF-8 blobs without masking real read or rule failures', async (t) => {
  const warning = t.mock.method(console, 'warn', () => {})
  const { api, calls } = mock()
  const blobs = new Map([
    ['a.toml', Buffer.from([65, 0, 66])],
    ['b.toml', Buffer.from([0xff])]
  ])
  const read = (async (token: string, url: string, data?: unknown, method?: string) => {
    const blob = blobs.get(url.split('/').at(-1)!)
    if (blob) return { encoding: 'base64', content: blob.toString('base64') }
    return api(token, url, data, method)
  }) as Api
  assert.deepEqual(await runTarget(target, env, read), { status: 'unchanged', files: [] })
  assert.equal(warning.mock.callCount(), 2)
  assert.ok(!calls.some((c) => c.path === '/pulls'))
  blobs.set('b.toml', Buffer.from('unrelated'))
  await assert.rejects(runTarget(target, env, read), /No matches/)
  blobs.delete('b.toml')
  const result = await runTarget(target, env, read)
  assert.equal(result.status, 'opened')
  assert.deepEqual(result.files, ['b.toml'])
  await assert.rejects(
    scan({ tree: [entry('a.toml')] }, target.rules!, async () => {
      throw new Error('Read failed')
    }),
    /Read failed/
  )
})

test('one scoped token, multi-file commit and PR, duplicate run reuses PR', async () => {
  const { api, calls } = mock()
  assert.equal((await runTarget(target, env, api)).status, 'opened')
  assert.deepEqual(calls[1].body, {
    repositories: ['parent'],
    permissions: { contents: 'write', pull_requests: 'write' }
  })
  assert.equal(calls.find((c) => c.path === '/git/trees')?.body?.tree?.length, 2)
  assert.equal((await runTarget(target, env, api)).status, 'existing')
  assert.equal(calls.filter((c) => c.path === '/pulls').length, 1)
  const body = calls.find((call) => call.path === '/pulls')?.body?.body
  assert.ok(body?.startsWith('Generated by Downstream Release Sync from org/parent@'))
  assert.equal(
    calls.some((c) => c.path === '/dispatches'),
    false
  )
  assert.equal(calls.at(-1)?.method, 'DELETE')
})

test('dry run uses read-only access and avoids writes', async () => {
  const { api, calls } = mock()
  const dry = { ...env, BOT_DRY: 'true' }
  assert.equal((await runTarget(target, dry, api)).status, 'would-update')
  const [child] = config([{ repo: 'org/child', event: 'widget_released' }])
  assert.equal((await runTarget(child, dry, api)).status, 'would-dispatch')
  assert.deepEqual(
    calls.filter((c) => c.body).map((c) => c.body?.permissions),
    [{ contents: 'read', pull_requests: 'read' }, { contents: 'read' }]
  )
})

test('dispatch release metadata and revoke on failure', async () => {
  const { api, calls } = mock()
  const image_digest = 'sha256:' + 'b'.repeat(64)
  const [child] = config([{ repo: 'org/child', event: 'widget_released' }], { BOT_DIGEST: image_digest })
  await runTarget(child, env, api)
  assert.deepEqual(calls[2].body, {
    event_type: 'widget_released',
    client_payload: {
      source: env.GITHUB_REPOSITORY,
      tag: 'v2.1.0',
      version: '2.1.0',
      image_digest,
      release_sha: env.BOT_SHA
    }
  })
  await assert.rejects(
    runTarget(child, env, async (...args) => {
      if (args[1].endsWith('/dispatches')) throw new Error('dispatch failed')
      return api(...args)
    }),
    /dispatch failed/
  )
  assert.equal(calls.at(-1)?.method, 'DELETE')
})
test('skip example assignments in multiline TOML commands and comments', async () => {
  const [t] = config([
    { repo: 'self', rules: [{ files: ['*.toml'], table: 'project', key: 'version' }, ...rules] }
  ])
  const input =
    '[project]\nbuild = """\nversion = "4.5.6"\n"widget==4.5.6"\n[other]\n"""\n' +
    '# "widget==4.5.6"\nversion = "1.0.0"\ndeps = ["widget==1.0.0"]'
  assert.ok(t.rules)
  const out = await scan({ tree: [entry('pkg.toml')] }, t.rules, async () => input)
  assert.equal(out[0].content, input.replaceAll('1.0.0', '2.1.0'))
})

test('docs only, custom payload and optional rule', async () => {
  const [t, dispatch] = config(
    [
      {
        repo: 'self',
        rules: [
          { files: ['README.md'], pattern: 'old link', replace: 'new link' },
          { files: ['docs/*.md'], pattern: 'missing', replace: 'new', optional: true }
        ]
      },
      { repo: 'org/child', event: 'sync', payload: { from: '{{source}}' } }
    ],
    { BOT_TAG: '' }
  )
  assert.ok(t.rules)
  const out = await scan({ tree: [entry('README.md')] }, t.rules, async () => 'old link')
  assert.equal(out[0].content, 'new link')
  assert.deepEqual(dispatch.payload, { source: 'org/parent', from: 'org/parent' })
})

test('child edits use the cloned commit and tree, without tree or blob GETs', async () => {
  const [child] = config([{ repo: 'org/child', rules }])
  const { api, calls } = mock()
  const clone: typeof import('#action/clone').scanClone = async (url, base, token, compiled) => {
    assert.equal(url, 'https://github.com/org/child.git')
    assert.equal(base, 'main')
    assert.equal(token, 'temporary')
    assert.equal(compiled, child.rules)
    return {
      sha: 'tip',
      tree: 'original',
      changes: [{ path: 'a.toml', mode: '100644', type: 'blob', content: 'updated' }]
    }
  }
  assert.equal((await runTarget(child, env, api, clone)).status, 'opened')
  assert.deepEqual(calls[1].body?.repositories, ['child'])
  assert.equal(calls.find((c) => c.path === '/git/trees')?.body?.base_tree, 'original')
  assert.deepEqual(calls.find((c) => c.path === '/git/commits')?.body?.parents, ['tip'])
  assert.equal(
    calls.some((c) => /^\/(commits|git\/(trees|blobs))\//.test(c.path)),
    false
  )
  assert.equal(calls.at(-1)?.method, 'DELETE')
})

test('child preview reads through Git without PR writes and clone errors revoke the token', async () => {
  const [child] = config([{ repo: 'org/child', rules }])
  const { api, calls } = mock()
  const dry = { ...env, BOT_DRY: 'true' }
  const result = await runTarget(child, dry, api, async () => ({
    sha: 'tip',
    tree: 'original',
    changes: [{ path: 'a.toml', mode: '100644', type: 'blob', content: 'updated' }]
  }))
  assert.deepEqual(result, { status: 'would-update', files: ['a.toml'] })
  assert.deepEqual(
    calls.filter((c) => c.body).map((c) => c.body?.permissions),
    [{ contents: 'read', pull_requests: 'read' }]
  )
  await assert.rejects(
    runTarget(child, env, api, async () => {
      throw new Error('clone failed')
    }),
    /clone failed/
  )
  assert.equal(calls.at(-1)?.method, 'DELETE')
})

function botPull(number: number, tag: string) {
  return {
    number,
    title: 'Sync org/parent ' + tag,
    state: 'open',
    commits: 1,
    html_url: 'https://github.com/org/parent/pull/' + number,
    user: { type: 'Bot', login: 'sync[bot]' },
    base: { ref: 'main' },
    head: { repo: { full_name: 'org/parent' }, ref: 'downstream/' + 'a'.repeat(20), sha: 'c'.repeat(40) },
    body: 'Generated by downstream from org/parent@' + env.BOT_SHA + '.'
  }
}

test('opens first, comments with new version and PR, then closes only older owned PRs', async () => {
  const pulls = Array.from({ length: 8 }, (_, i) => botPull(i + 1, 'v2.0.9'))
  pulls[1].user.type = 'User'
  pulls[2].user.login = 'another[bot]'
  pulls[3].head.repo.full_name = 'fork/parent'
  pulls[4].base.ref = 'other'
  pulls[5].body = pulls[5].body.replace('org/parent', 'org/other')
  pulls[6].head.ref = 'feature'
  pulls[7].body += '\n\n<!-- downstream org/parent v1.0.0 ' + 'c'.repeat(40) + ' -->'
  const { api, calls } = mock(pulls)
  const result = await runTarget(target, env, api)
  assert.deepEqual(result.closed, [1, 8])
  const writes = calls.filter((c) => c.body)
  const comment = writes.find((c) => c.path === '/issues/1/comments')
  assert.ok(comment?.body?.body)
  assert.ok(writes.indexOf(comment) > writes.findIndex((c) => c.path === '/pulls'))
  assert.match(comment.body.body, /v2\.1\.0.*pr/)
  assert.deepEqual(
    writes.filter((c) => c.method === 'PATCH').map((c) => c.path),
    ['/pulls/1', '/pulls/8']
  )
  assert.equal(pulls[0].state, 'closed')
  assert.ok(pulls.slice(1, 7).every((pr) => pr.state === 'open'))
})

test('same or newer releases skip scanning even if the base has moved', async () => {
  for (const [tag, status] of [
    ['v2.1.0', 'existing'],
    ['v2.10.0', 'superseded']
  ]) {
    const { api, calls } = mock([botPull(1, tag)])
    assert.equal((await runTarget(target, env, api)).status, status)
    assert.equal(
      calls.some((c) => c.path.startsWith('/commits/')),
      false
    )
    assert.equal(calls.filter((c) => c.body).length, 1)
  }
})

test('failed creation, previews and unversioned edits never retire old PRs', async () => {
  const { api, calls } = mock([botPull(1, 'v1.0.0')])
  await assert.rejects(
    runTarget(target, env, async (...args) => {
      if (args[1].endsWith('/pulls')) throw new Error('create failed')
      return api(...args)
    }),
    /create failed/
  )
  const preview = await runTarget(target, { ...env, BOT_DRY: 'true' }, api)
  assert.deepEqual(preview.wouldReview, [1])
  await runTarget({ ...target, tag: '' }, env, api)
  assert.equal(
    calls.some((c) => c.method === 'PATCH' || c.path.includes('comments')),
    false
  )
})

test('retry after a failed close does not duplicate the comment', async () => {
  const pulls = [botPull(1, 'v1.0.0'), botPull(2, 'v2.1.0')]
  const { api } = mock(pulls)
  const comments: { body: string; user: { type: string; login: string } }[] = []
  let attempts = 0
  const flaky = async (token: string, url: string, body?: unknown, method?: string) => {
    if (url.includes('/comments')) {
      if (!body) return comments
      assert.ok(typeof body === 'object' && 'body' in body && typeof body.body === 'string')
      comments.push({ body: body.body, user: pulls[0].user })
      return
    }
    if (method === 'PATCH' && attempts++ === 0) throw new Error('permission denied')
    return api(token, url, body, method)
  }
  assert.deepEqual((await runTarget(target, env, flaky as Api)).pending, [1])
  assert.equal(pulls[0].state, 'open')
  assert.deepEqual((await runTarget(target, env, flaky as Api)).closed, [1])
  assert.equal(comments.length, 1)
  assert.match(comments[0].body, /v2\.1\.0.*\/pull\/2/)
})

test('second page lookup, changed heads and denied comments protect older PRs', async () => {
  const pulls = [botPull(1, 'v1.0.0'), botPull(2, 'v1.1.0'), botPull(3, 'v2.1.0')]
  pulls[0].body += '<!-- downstream org/parent v1.0.0 ' + 'd'.repeat(40) + ' -->'
  const { api, calls } = mock(pulls)
  const limited = async (token: string, url: string, body?: unknown, method?: string) => {
    if (url.includes('/pulls?') && url.endsWith('&page=1')) return Array(100).fill({ user: { type: 'User' } })
    if (url.endsWith('/comments')) throw new Error('comment denied')
    return api(token, url, body, method)
  }
  const result = await runTarget(target, env, limited as Api)
  assert.equal(result.status, 'existing')
  assert.deepEqual(result.pending, [1, 2])
  assert.ok(pulls.every((pr) => pr.state === 'open'))
  assert.equal(
    calls.some((c) => c.method === 'PATCH'),
    false
  )
})

test('dispatch preserves full Git IDs and requires SHA-256 for image digests', () => {
  const targets = [{ repo: 'org/child', event: 'released' }]
  const digest = 'sha256:' + 'b'.repeat(64)
  for (const length of [40, 64]) {
    const sha = 'a'.repeat(length)
    const [child] = config(targets, { BOT_SHA: sha, BOT_DIGEST: digest })
    assert.ok(child.payload)
    assert.equal(child.payload.release_sha, sha)
    assert.equal(child.payload.image_digest, digest)
  }
  for (const sha of [39, 41, 63, 65]
    .map((n) => 'a'.repeat(n))
    .concat('A'.repeat(64), 'g'.repeat(40), digest)) {
    assert.throws(() => config(targets, { BOT_SHA: sha }), /Invalid release-sha/)
  }
  for (const value of ['sha1:' + env.BOT_SHA, 'sha256:' + env.BOT_SHA, 'b'.repeat(64)]) {
    assert.throws(() => config(targets, { BOT_DIGEST: value }), /Invalid image-digest/)
  }
})

test('recognizes full SHA-256 PR markers and legacy bodies, ignoring invalid IDs', async () => {
  for (const length of [64, 63]) {
    const sha = 'b'.repeat(length)
    const legacy = botPull(1, 'v1.0.0')
    legacy.body = 'Generated by downstream from org/parent@' + sha + '.'
    const marked = botPull(2, 'v1.0.0')
    marked.head.sha = sha
    marked.body += '\n\n<!-- downstream org/parent v1.0.0 ' + sha + ' -->'
    const { api } = mock([legacy, marked])
    const result = await runTarget(target, env, api)
    assert.deepEqual(result.closed ?? [], length === 64 ? [1, 2] : [])
  }
})

test('dispatch reserves one field for the caller and rejects conflicting sources', () => {
  const dispatch = (payload: Record<string, string>) =>
    config([{ repo: 'org/child', event: 'sync', payload }], { BOT_TAG: '' })[0].payload
  const fields = Object.fromEntries(Array.from({ length: 9 }, (_, i) => ['field' + i, 'value']))
  const expected = { ...fields, source: env.GITHUB_REPOSITORY }
  assert.deepEqual(dispatch(fields), expected)
  assert.deepEqual(dispatch({ ...fields, source: '{{source}}' }), expected)
  assert.deepEqual(dispatch({ source: env.GITHUB_REPOSITORY }), { source: env.GITHUB_REPOSITORY })
  assert.throws(() => dispatch({ ...fields, extra: 'value' }), /nine payload fields/)
  assert.throws(() => dispatch({ source: 'another/repo' }), /source must match/)
  assert.throws(
    () => config([{ repo: 'org/child', event: 'sync' }], { GITHUB_REPOSITORY: '' }),
    /template value source/
  )
})
