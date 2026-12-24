import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { analyzeCommits } from '@semantic-release/commit-analyzer'
import config from '../.releaserc.json' with { type: 'json' }
import { load } from '../vendor/js-yaml.mjs'

const plugin = config.plugins.find(([name]) => name === '@semantic-release/commit-analyzer')

assert.ok(plugin)
const [, rules] = plugin
const dependabot = load(readFileSync(new URL('../.github/dependabot.yml', import.meta.url), 'utf8'), {
  maxAliases: 0,
  maxDepth: 30
}) as { updates: { 'package-ecosystem': string; 'commit-message': { prefix: string } }[] }

for (const ecosystem of ['github-actions', 'npm']) {
  test(`Dependabot updates for ${ecosystem} trigger patch releases`, async () => {
    const update = dependabot.updates.find((item) => item['package-ecosystem'] === ecosystem)
    assert.ok(update)
    const message = `${update['commit-message'].prefix}: bump the ${ecosystem} group`
    const result = await analyzeCommits(rules, {
      cwd: process.cwd(),
      commits: [{ message, hash: 'a'.repeat(40) }],
      logger: { log() {} }
    })
    assert.equal(result, 'patch')
  })
}

for (const [message, expected] of [
  ['feat: support a new manifest', 'minor'],
  ['fix!: change the input contract', 'minor'],
  ['fix: preserve filenames', 'patch'],
  ['perf: batch reads', 'patch'],
  ['chore(deps): upgrade parser', 'patch'],
  ['docs: clarify inputs', null],
  ['ci: update test workflow', null]
] as const) {
  test(`release decision for ${message}`, async () => {
    const result = await analyzeCommits(rules, {
      cwd: process.cwd(),
      commits: [{ message, hash: 'a'.repeat(40) }],
      logger: { log() {} }
    })
    assert.equal(result, expected)
  })
}
