import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { scanClone } from '../src/clone.mjs'

test('clone one branch at depth one, read raw blobs and clean up on success and failure', async t => {
  const root = mkdtempSync(join(tmpdir(),'clone-test-'))
  t.after(() => rmSync(root,{recursive:true,force:true,maxRetries:3}))
  const repo = join(root,'origin')
  const temp = join(root,'runner temp')
  mkdirSync(temp)
  mkdirSync(repo)
  function git(...args) {
    return execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.org',
      '-c','commit.gpgSign=false','-c','core.autocrlf=false',...args],{cwd:repo}).toString().trim()
  }
  git('init','-q','-b','main')
  git('commit','-qm','initial','--allow-empty')
  git('switch','-qc','other/branch')
  const original = '\uFEFF' + 'é'.repeat(100000) + '\r\nold\r\n'
  writeFileSync(join(repo,'guide with spaces.md'),original)
  writeFileSync(join(repo,'README.md'),'old\n')
  writeFileSync(join(repo,'Cargo.lock'),Buffer.from([0]))
  git('add','.')
  git('commit','-qm','release')
  const head = git('rev-parse','HEAD')
  const tree = git('rev-parse','HEAD^{tree}')
  git('switch','-q','main')
  const url = pathToFileURL(repo).href
  const clone = (rule, branch = 'other/branch') => scanClone(url,branch,'test-token',[rule],temp)
  const result = await clone({
    matches: () => true,
    apply(text) {
      const [folder] = readdirSync(temp)
      const dir = join(temp,folder)
      assert.equal(readFileSync(join(dir,'shallow'),'utf8').trim(),head)
      const config = readFileSync(join(dir,'config'),'utf8')
      assert.doesNotMatch(config,/test-token|authorization|extraheader/i)
      assert.equal(execFileSync('git',['branch','--format=%(refname:short)'],{cwd:dir}).toString().trim(),'other/branch')
      return {text:text.replace('old','new'),count:1}
    }
  })
  assert.equal(result.sha, head)
  assert.equal(result.tree, tree)
  assert.deepEqual(result.changes.map(c => c.content), ['new\n',original.replace('old','new')])
  assert.deepEqual(readdirSync(temp),[])
  await assert.rejects(clone({matches:()=>true,apply(){throw new Error('test failure')}}),/test failure/)
  assert.deepEqual(readdirSync(temp),[])
  await assert.rejects(clone({},'missing'),/Git clone failed/)
  assert.deepEqual(readdirSync(temp),[])
})
