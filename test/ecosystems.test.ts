import { test } from 'node:test'
import assert from 'node:assert/strict'
import { configure, scan } from '#action/rules'

function compile(ecosystem: string, selector: Record<string, string>) {
  const [target] = configure({
    GITHUB_REPOSITORY: 'org/app',
    BOT_CLIENT: 'client',
    BOT_KEY: 'key',
    BOT_DRY: 'true',
    BOT_TAG: 'v2.3.4',
    BOT_SHA: 'a'.repeat(40),
    BOT_TARGETS: JSON.stringify([{ repo: 'self', rules: [{ ecosystem, files: ['**/*'], ...selector }] }])
  })
  assert.ok(target.rules)
  return target.rules[0]
}

const cases: [string, string, Record<string, string>, string[]][] = [
  [
    'helm',
    'Chart.yaml',
    { dependency: 'widget' },
    ['name: widget', 'version: 1.0.0', 'dependencies:', '  - name: widget', "    version: '^OLD' # comment"]
  ],
  [
    'dart',
    'pubspec.yaml',
    { dependency: 'widget' },
    ['dependencies:', '  widget: ^OLD', 'dev_dependencies:', '  other: 1.0.0']
  ],
  [
    'gradle',
    'build.gradle.kts',
    { dependency: 'org:lib' },
    ['  implementation("org:lib:OLD")', '  // api("org:lib:1.0.0")']
  ],
  [
    'nuget',
    'Directory.Packages.props',
    { dependency: 'Lib' },
    [
      '<Project><ItemGroup>',
      '  <PackageVersion Include="Lib" Version="OLD" />',
      '  <PackageReference Include="Lib"><Version>OLD</Version></PackageReference>',
      '  <!-- <PackageVersion Include="Lib" Version="1.0.0" /> -->',
      '</ItemGroup></Project>'
    ]
  ],
  [
    'maven',
    'pom.xml',
    { dependency: 'org:lib' },
    [
      '<project xmlns="urn:example"><version>1.0.0</version><dependencies>',
      '<dependency><groupId>org</groupId><artifactId>lib</artifactId><version>OLD</version></dependency>',
      '</dependencies></project>'
    ]
  ],
  [
    'powershell',
    'module.psd1',
    { key: 'ModuleVersion' },
    [
      '# ModuleVersion = "1.0.0"',
      '@{',
      '  ModuleVersion = "OLD" # 😀',
      "  RequiredModules = @(@{ModuleName='Test'; ModuleVersion='1.0.0'})",
      '}'
    ]
  ],
  [
    'powershell',
    'module.psd1',
    { dependency: 'Pester' },
    [
      "@{ModuleVersion='1.0.0';RequiredModules=@(",
      "  @{ ModuleName='PESTER'; ModuleVersion='OLD'; MaximumVersion='8.0.0' },",
      "  @{ ModuleName='other'; RequiredVersion='1.0.0' },",
      '  @{ "ModuleName"="Pester"; RequiredVersion="OLD" }',
      ')}'
    ]
  ],
  [
    'cargo',
    'Cargo.toml',
    { dependency: 'serde' },
    [
      '[package]',
      'description = """',
      '[dependencies]',
      'serde = "1.0.0"',
      '"""',
      '[dependencies]',
      'serde = "^OLD" # keep',
      'other = "1.0.0"',
      '[workspace.dependencies]',
      'serde = { features = ["derive"], version = "OLD", default-features = false }',
      '[dev-dependencies.serde]',
      "version = '=OLD'",
      '[package.metadata]',
      'serde = "1.0.0"'
    ]
  ],
  [
    'cargo',
    'Cargo.toml',
    { key: 'version' },
    ['[package]', 'version = "OLD"', '[dependencies]', 'other = "1.0.0"']
  ],
  ['python', 'pyproject.toml', { key: 'version' }, ['[project]', 'version = "OLD"']],
  [
    'npm',
    'package.json',
    { dependency: '@org/a' },
    [
      '{"dependencies":{"@org/a":"^OLD","a":"1.0.0"},',
      '"devDependencies":{"@org/a":"~OLD"},"scripts":{"@org/a":"1.0.0"}}'
    ]
  ],
  ['npm', 'package.json', { key: 'version' }, ['{"version":"OLD","config":{"version":"1.0.0"}}']],
  ['deno', 'deno.json', { dependency: 'lib' }, ['{"imports":{"lib":"jsr:@org/lib@^OLD"}}']],
  ['composer', 'composer.json', { dependency: 'org/lib' }, ['{"require-dev":{"org/lib":"~OLD"}}']],
  ['bower', 'bower.json', { dependency: 'lib' }, ['{"dependencies":{"lib":"OLD"}}']],
  [
    'go',
    'go.mod',
    { dependency: 'org.io/lib' },
    [
      'require org.io/lib vOLD',
      'require (',
      '  org.io/lib vOLD // indirect',
      ')',
      'replace org.io/lib v1.0.0 => ../lib'
    ]
  ],
  ['requirements', 'requirements.txt', { dependency: 'lib' }, ['lib[test]==OLD # keep', 'other-lib==1.0.0']],
  ['rubygems', 'Gemfile', { dependency: 'lib' }, ["gem 'lib', '~> OLD'", "# gem 'lib', '1.0.0'"]],
  [
    'docker',
    'Dockerfile',
    { dependency: 'org/image' },
    ['FROM org/image:vOLD AS base', 'FROM org/image:1.0.0@sha256:abc', 'FROM org/other:1.0.0']
  ]
]
for (const [name, file, selector, lines] of cases) {
  test(name + ' ' + JSON.stringify(selector) + ' keeps unrelated text and CRLF', async () => {
    const source = lines.join('\r\n')
    const rule = compile(name, selector)
    const tree = [{ path: 'sub/' + file, mode: '100644', sha: 'a' }]
    const changes = await scan({ tree }, [rule], async () => source.replaceAll('OLD', '1.0.0'))
    assert.equal(changes[0].content, source.replaceAll('OLD', '2.3.4'))
    assert.deepEqual(await scan({ tree }, [rule], async () => changes[0].content), [])
  })
}

test('reject unsupported ecosystem names and keys', () => {
  assert.throws(() => compile('unknown', { dependency: 'x' }), /Unknown ecosystem/)
  assert.throws(() => compile('powershell', { key: 'version' }), /Invalid version key/)
})

test('PowerShell ignores dynamic expressions and bare module names', () => {
  const rule = compile('powershell', { dependency: 'Pester' })
  const input = "@{RequiredModules=@('Pester', @{ ModuleName='Pester'; ModuleVersion=$(throw 'never run') })}"
  assert.equal(rule.apply(input).count, 0)
})

test('lockfiles are never fetched, even by a broad text rule', async () => {
  const paths = [
    'Cargo.lock',
    'uv.lock',
    'Gemfile.lock',
    'package-lock.json',
    'npm-shrinkwrap.json',
    'packages.lock.json',
    'pnpm-lock.yaml',
    'go.sum',
    'go.work.sum',
    'Package.resolved',
    'bun.lockb',
    'yarn.lock',
    'gradle.lockfile',
    '.terraform.lock.hcl',
    'Pipfile.lock',
    'composer.lock',
    'pubspec.lock',
    'Chart.lock'
  ]
  const tree = paths.map((path) => ({ path: 'dir/' + path, sha: path, mode: '100644' }))
  const rule = { matches: () => true, optional: true, apply: () => assert.fail('applied rule') }
  assert.deepEqual(await scan({ tree }, [rule], () => assert.fail('read lockfile')), [])
})
