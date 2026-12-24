import assert from 'node:assert/strict'
import test from 'node:test'
import { analyzeCommits } from '@semantic-release/commit-analyzer'
import config from '../.releaserc.json' with { type: 'json' }

const plugin = config.plugins.find(([name]) => name === '@semantic-release/commit-analyzer')

assert.ok(plugin)
const [, rules] = plugin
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
