import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { configure, scan } from '#action/rules'

const env = {
  GITHUB_WORKSPACE: fileURLToPath(new URL('../', import.meta.url)),
  GITHUB_REPOSITORY: 'org/docs',
  BOT_TAG: 'v2.3.4',
  BOT_SHA: 'a'.repeat(40),
  BOT_CLIENT: 'client',
  BOT_KEY: 'key',
  BOT_DRY: 'true'
}

test('file configuration updates README, Markdown and MDX without touching JSX or other paths', async () => {
  const [docs, consumer] = configure({ ...env, BOT_CONFIG: 'examples/downstream.yml' })
  assert.equal(docs.repo, 'org/docs')
  assert.equal(consumer.repo, 'example-org/consumer')
  const paths = ['README.md', 'docs/start.md', 'docs/api/guide.mdx', 'docs/ignore.html', 'other.md']
  const tree = paths.map((path) => ({ path, mode: '100644', sha: path }))
  const input = '<Badge color="blue" />\r\nCurrent release: v1.0.0\r\n'
  assert.ok(docs.rules)
  const changes = await scan({ tree }, docs.rules, async () => input)
  assert.deepEqual(
    changes.map((c) => c.path),
    paths.slice(0, 3)
  )
  for (const change of changes) assert.equal(change.content, input.replace('v1.0.0', env.BOT_TAG))
  assert.deepEqual(await scan({ tree }, docs.rules, async () => changes[0].content), [])
})

test('inline YAML supports multiline Markdown replacements without a tag', () => {
  const [target] = configure({
    ...env,
    BOT_TAG: '',
    BOT_TARGETS: [
      '- repo: self',
      '  rules:',
      '    - files: ["**/*.md"]',
      '      pattern: old',
      '      replace: |-',
      '        # Title',
      '        Paragraph'
    ].join('\n')
  })
  assert.ok(target.rules)
  assert.equal(target.rules[0].apply('old').text, '# Title\nParagraph')
})

test('use the caller default only when no explicit file or inline targets are supplied', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'bot-defaults-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const inputs = { ...env, GITHUB_WORKSPACE: root, BOT_CONFIG: '', BOT_TARGETS: '' }
  assert.throws(() => configure(inputs), /Missing \.github\/downstream-release-sync\.yml/)
  mkdirSync(join(root, '.github'))
  writeFileSync(join(root, '.github/downstream.yml'), 'targets: [{repo: self, event: legacy_event}]')
  assert.throws(() => configure(inputs), /Missing \.github\/downstream-release-sync\.yml/)
  const defaultFile = '.github/downstream-release-sync.yml'
  assert.throws(() => configure({ ...inputs, BOT_CONFIG: defaultFile }), /Missing/)
  writeFileSync(join(root, defaultFile), 'targets: [')
  assert.throws(() => configure(inputs), /Invalid YAML in .*downstream-release-sync/)
  writeFileSync(join(root, defaultFile), 'targets: [{repo: self, event: default_event}]')
  writeFileSync(join(root, 'custom.yml'), 'targets: [{repo: self, event: custom_event}]')
  assert.equal(configure(inputs)[0].event, 'default_event')
  assert.equal(configure({ ...inputs, BOT_CONFIG: 'custom.yml' })[0].event, 'custom_event')
  assert.equal(configure({ ...inputs, BOT_TARGETS: '- {repo: self, event: inline}' })[0].event, 'inline')
  assert.throws(() => configure({ ...inputs, BOT_CONFIG: 'missing.yml' }), /Missing missing.yml/)
})

test('reject conflicting, malformed or ambiguous configuration', () => {
  for (const inputs of [
    { BOT_CONFIG: '../outside.yaml' },
    { BOT_CONFIG: 'examples/downstream.yml', BOT_TARGETS: '[]' },
    { BOT_TARGETS: '- repo: [' },
    { BOT_TARGETS: '- repo: self\n  repo: org/child\n  event: test' },
    { BOT_TARGETS: 'targets: []\nother: true' },
    { BOT_TARGETS: '- &item {repo: self, event: test}\n- *item' }
  ])
    assert.throws(() => configure({ ...env, ...inputs }))
})
