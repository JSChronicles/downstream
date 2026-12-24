import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { configure, scan } from '#action/rules'

const [dir, config, tag = 'v99.99.99', iterations = '5'] = process.argv.slice(2)
const runs = Number(iterations)
if (!dir || !Number.isInteger(runs) || runs < 1 || runs > 100) {
  throw new Error('Usage: node tools/benchmark.ts DIRECTORY [CONFIG.yml] [vX.Y.Z] [RUNS 1-100]')
}

// Use a clean source directory. Include hidden files, but never follow symlinks.
const root = resolve(dir)
const tree: import('../src/types.js').Entry[] = []
function list(folder: string) {
  for (const item of readdirSync(join(root, folder), { withFileTypes: true })) {
    if (item.name === '.git' || item.isSymbolicLink()) continue
    const path = folder + item.name
    if (item.isDirectory()) list(path + '/')
    else if (item.isFile()) tree.push({ path, mode: '100644', sha: path })
  }
}
list('')

const extensions =
  'rs toml md py snap yml txt sh in json ps1 svg bat yaml h typed html xsh patch js json5 c cfg cmd nu csh csv dockerfile fish css'.split(
    ' '
  )
const rule = (ext: string) => ({
  files: ['**/*.' + ext, '.github/**/*.' + ext, 'docs/.overrides/**/*.' + ext],
  pattern: '\\b0\\.14\\.0\\b',
  replace: '{{version}}',
  optional: true
})
const presets = [
  { repo: 'sample/docs', rules: [rule('md')] },
  { repo: 'sample/mixed', rules: extensions.map(rule) }
]
const targets = configure({
  BOT_TARGETS: config ? readFileSync(config, 'utf8') : JSON.stringify(presets),
  BOT_TAG: tag,
  BOT_DRY: 'true',
  BOT_SHA: '0'.repeat(40),
  BOT_CLIENT: 'offline',
  BOT_KEY: 'offline',
  GITHUB_REPOSITORY: 'sample/self'
})
console.log(JSON.stringify({ node: process.version, files: tree.length, runs }))
for (const { repo, rules } of targets) {
  if (!rules) throw new Error('Only edit targets can be benchmarked')
  const times = []
  let stats
  for (let i = 0; i < runs; i++) {
    let reads = 0,
      bytes = 0
    const start = performance.now()
    const changes = await scan({ tree }, rules, async (path) => {
      const data = readFileSync(join(root, path))
      if (data.includes(0)) throw new Error('Binary input ' + path)
      reads++
      bytes += data.length
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data)
    })
    times.push(Math.round(performance.now() - start))
    stats = { repo, rules: rules.length, reads, bytes, changed: changes.length }
  }
  const sorted = times.toSorted((a, b) => a - b)
  const medianMs = (sorted[Math.floor((runs - 1) / 2)] + sorted[Math.floor(runs / 2)]) / 2
  console.log(JSON.stringify({ ...stats, medianMs, timesMs: times }))
}
