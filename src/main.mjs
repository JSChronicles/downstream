import { appendFileSync } from 'node:fs'
import { configure } from './rules.mjs'
import { runTarget } from './github.mjs'

function report(error) {
  process.exitCode = 1
  console.error('::error::' + error.message.replaceAll('%','%25').replaceAll('\r','%0D').replaceAll('\n','%0A'))
}

try {
  const results = []
  for (const target of configure(process.env)) {
    const { repo } = target
    try {
      results.push({ repo, ...await runTarget(target, process.env) })
    } catch (error) {
      report(new Error(repo + ' ' + error.message))
      results.push({ repo, status: 'failed' })
    }
    console.log(JSON.stringify(results.at(-1)))
  }
  appendFileSync(process.env.GITHUB_OUTPUT, 'results=' + JSON.stringify(results) + '\n')
} catch (error) {
  report(error)
}
