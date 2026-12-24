import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CORE_SCHEMA, EVENT_SCALAR, eventsToAst, parseEvents } from '../vendor/js-yaml.mjs';
function manifest(text, { ecosystem, dependency }, version) {
    const xml = ecosystem !== 'powershell';
    const script = fileURLToPath(new URL(xml ? '../src/Get-XmlVersion.ps1' : '../src/Get-ManifestVersion.ps1', import.meta.url));
    const env = Object.fromEntries(['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'TEMP', 'TMP', 'LANG']
        .filter((key) => process.env[key])
        .map((key) => [key, process.env[key]]));
    const result = spawnSync('pwsh', ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', script], {
        input: JSON.stringify({ text, dependency, ecosystem }),
        encoding: 'utf8',
        timeout: 30000,
        env
    });
    if (result.error || result.status !== 0) {
        throw new Error('Cannot parse ' + ecosystem + ' manifest. Check syntax and availability of PowerShell 7.6+');
    }
    const locations = JSON.parse(result.stdout);
    if (!xml)
        return replaceSpans(text, locations, version);
    const starts = [0, ...Array.from(text.matchAll(/\r\n?|\n/g), (m) => m.index + m[0].length)];
    const spans = locations.map(({ line, column, attribute, value }) => {
        const offset = starts[line - 1] + column - 1;
        const prefix = attribute ? /^Version\s*=\s*["']/ : /^(?:[\w.-]+:)?[Vv]ersion\s*>/;
        const match = text.slice(offset).match(prefix);
        if (!match || !text.startsWith(value, offset + match[0].length))
            throw new Error('Unexpected XML version location');
        const start = offset + match[0].length;
        return { start, end: start + value.length };
    });
    return replaceSpans(text, spans, version);
}
function replaceSpans(text, spans, version) {
    for (const { start, end } of spans.sort((a, b) => b.start - a.start)) {
        text = text.slice(0, start) + version + text.slice(end);
    }
    return { text, count: spans.length };
}
function yamlManifest(text, rule, version) {
    const events = [...parseEvents(text, { maxDepth: 50 })];
    const docs = eventsToAst(events, { source: text, schema: CORE_SCHEMA });
    if (docs.length !== 1)
        throw new Error('Expected one YAML manifest');
    const scalars = events.filter((e) => e.type === EVENT_SCALAR);
    const positions = new Map();
    let index = 0;
    function visit(node) {
        if (node.kind === 'scalar')
            positions.set(node, scalars[index++]);
        if (node.kind === 'mapping')
            for (const pair of node.items) {
                visit(pair.key);
                visit(pair.value);
            }
        if (node.kind === 'sequence')
            node.items.forEach(visit);
    }
    const root = docs[0].contents;
    visit(root);
    const field = (node, key) => node?.kind === 'mapping' ? node.items.find((item) => item.key.value === key)?.value : undefined;
    let selected;
    if (rule.key)
        selected = [field(root, 'version')];
    else if (rule.ecosystem === 'helm') {
        const deps = field(root, 'dependencies');
        selected =
            deps?.kind === 'sequence'
                ? deps.items
                    .filter((item) => field(item, 'name')?.value === rule.dependency)
                    .map((item) => field(item, 'version'))
                : [];
    }
    else {
        selected = ['dependencies', 'dev_dependencies'].map((key) => field(field(root, key), rule.dependency));
    }
    const spans = [];
    for (const node of selected) {
        if (node?.kind !== 'scalar')
            continue;
        const event = positions.get(node);
        if (!event || !/^[~^]?\d+\.\d+\.\d+$/.test(node.value))
            continue;
        const { valueStart, valueEnd } = event;
        if (text.slice(valueStart, valueEnd) !== node.value)
            throw new Error('Unexpected YAML version location');
        spans.push({ start: valueStart + (/^[~^]/.test(node.value) ? 1 : 0), end: valueEnd });
    }
    return replaceSpans(text, spans, version);
}
const jsonScopes = {
    npm: ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'],
    composer: ['require', 'require-dev'],
    deno: ['imports'],
    bower: ['dependencies', 'devDependencies']
};
// Validate first, then touch only string tokens at the requested JSON path.
function jsonManifest(text, rule, version) {
    try {
        JSON.parse(text.replace(/^\uFEFF/, ''));
    }
    catch {
        throw new Error('Invalid JSON manifest');
    }
    const parents = [];
    let key, count = 0;
    const tokens = /"(?:\\.|[^"\\])*"\s*:|"(?:\\.|[^"\\])*"|[{}[\],]/g;
    text = text.replace(tokens, (token) => {
        if (token.endsWith(':'))
            key = JSON.parse(token.slice(0, -1));
        else if (token === '{' || token === '[') {
            parents.push(key);
            key = undefined;
        }
        else if (token === '}' || token === ']')
            parents.pop();
        else if (token === ',')
            key = undefined;
        else {
            const selected = rule.key
                ? parents.length === 1 && key === 'version'
                : parents.length === 2 &&
                    jsonScopes[rule.ecosystem].includes(parents[1] ?? '') &&
                    key === rule.dependency;
            if (selected) {
                const spec = JSON.parse(token);
                const prefix = rule.ecosystem === 'deno' && !rule.key
                    ? /^((?:jsr|npm):[^ ]+@[~^]?)\d+\.\d+\.\d+$/
                    : /^([~^=]?v?)\d+\.\d+\.\d+$/;
                const match = spec.match(prefix);
                if (match) {
                    count++;
                    return JSON.stringify(match[1] + version);
                }
            }
        }
        return token;
    });
    return { text, count };
}
function cargo(text, rule, version) {
    let table = '', count = 0;
    const dep = rule.dependency;
    const key = dep ? RegExp.escape(dep) : 'version';
    const assignment = new RegExp('^([ \\t]*(?:' + key + '|"' + key + '"|\\x27' + key + '\\x27)[ \\t]*=[ \\t]*)');
    const spec = /^(["'][~^=]?)\d+\.\d+\.\d+(?=["'])/;
    const update = (value) => value.replace(spec, (_, prefix) => {
        count++;
        return prefix + version;
    });
    // Skip full lines containing multiline strings, including embedded table examples.
    const opaque = new Set();
    for (const match of text.matchAll(/#[^\n]*|"""(?:\\[\s\S]|[^"\\]|"(?!""))*"{3,5}|'''[^]*?'{3,5}|"(?:\\.|[^"\\\n])*"|'[^'\n]*'/g)) {
        if (!/^(?:"""|''')/.test(match[0]))
            continue;
        let start = text.lastIndexOf('\n', match.index - 1) + 1;
        for (const part of text.slice(start, match.index + match[0].length).split('\n')) {
            opaque.add(start);
            start += part.length + 1;
        }
    }
    text = text.replace(/^.+/gm, (line, offset) => {
        if (opaque.has(offset))
            return line;
        const header = line.match(/^\s*\[(.+?)\]\s*(?:#.*)?$/);
        if (header) {
            table = header[1].trim();
            return line;
        }
        const dependencyTable = /^(?:(?:workspace|target\..+)\.)?(?:dev-|build-)?dependencies$/;
        if (!dep && table !== (rule.table ?? 'package'))
            return line;
        if (dep && !dependencyTable.test(table)) {
            const dot = table.lastIndexOf('.');
            if (!dependencyTable.test(table.slice(0, dot)) || table.slice(dot + 1) !== dep)
                return line;
            return line.replace(/^(\s*version\s*=\s*)(.*)$/, (_, prefix, value) => prefix + update(value));
        }
        const prefix = line.match(assignment)?.[0];
        if (!prefix)
            return line;
        const value = line.slice(prefix.length);
        if (!dep || !value.startsWith('{'))
            return prefix + update(value);
        let depth = 0, field = false;
        return (prefix +
            value.replace(/"(?:\\.|[^"\\])*"|'[^']*'|#.*|[{}\[\],]|\bversion\s*=\s*/g, (token) => {
                if (token === '{' || token === '[')
                    depth++;
                if (token === '}' || token === ']')
                    depth--;
                if (field) {
                    field = false;
                    return update(token);
                }
                field = depth === 1 && token.startsWith('version');
                return token;
            }));
    });
    return { text, count };
}
function goModule(text, name, version) {
    let inGroup = false, count = 0;
    const spec = new RegExp('^([ \\t]*' + RegExp.escape(name) + '[ \\t]+v)\\d+\\.\\d+\\.\\d+(?=[ \\t]*(?://|\\r?$))');
    text = text
        .split('\n')
        .map((line) => {
        if (/^\s*require\s*\(/.test(line))
            inGroup = true;
        else if (/^\s*\)/.test(line))
            inGroup = false;
        else {
            const prefix = inGroup ? '' : line.match(/^[ \t]*require[ \t]+/)?.[0];
            if (prefix !== undefined)
                return (prefix +
                    line.slice(prefix.length).replace(spec, (_, start) => {
                        count++;
                        return start + version;
                    }));
        }
        return line;
    })
        .join('\n');
    return { text, count };
}
function lineRule(pattern, version) {
    return (text) => {
        let count = 0;
        text = text.replace(pattern, (_, prefix) => {
            count++;
            return prefix + version;
        });
        return { text, count };
    };
}
export function ecosystemRule(rule, version, selected) {
    const { ecosystem, dependency, key } = rule;
    if (dependency !== undefined && (typeof dependency !== 'string' || !dependency.trim())) {
        throw new Error('Expected a dependency name');
    }
    const name = RegExp.escape(dependency ?? '');
    const requirements = new RegExp('^([ \\t]*' +
        name +
        '(?:\\[[\\w,.-]+\\])?[ \\t]*(?:==|>=|~=)[ \\t]*)\\d+\\.\\d+\\.\\d+(?=[ \\t]*(?:[,;#]|$))', 'gmi');
    const gem = new RegExp('^([ \\t]*gem[ \\t]+["\']' +
        name +
        '["\'][ \\t]*,[ \\t]*["\'](?:~>|>=|=)?[ \\t]*)\\d+\\.\\d+\\.\\d+(?=["\'])', 'gm');
    const image = new RegExp('^([ \\t]*[Ff][Rr][Oo][Mm][ \\t]+(?:--platform=\\S+[ \\t]+)?' +
        name +
        ':v?)\\d+\\.\\d+\\.\\d+(?=[ \\t]|$)', 'gm');
    const handlers = new Map([
        ['powershell', [/\.psd1$/i, (text) => manifest(text, rule, version)]],
        ['nuget', [/\.(?:csproj|fsproj|vbproj|props)$/i, (text) => manifest(text, rule, version)]],
        ['maven', [/(^|\/)pom\.xml$/, (text) => manifest(text, rule, version)]],
        ['dart', [/(^|\/)pubspec\.yaml$/, (text) => yamlManifest(text, rule, version)]],
        ['helm', [/(^|\/)Chart\.yaml$/, (text) => yamlManifest(text, rule, version)]],
        [
            'gradle',
            [
                /(^|\/)build\.gradle(?:\.kts)?$/,
                lineRule(new RegExp('^([ \\t]*\\w+[ \\t]*\\(?[ \\t]*["\']' + name + ':)\\d+\\.\\d+\\.\\d+(?=["\'])', 'gm'), version)
            ]
        ],
        ['cargo', [/(^|\/)Cargo\.toml$/, (text) => cargo(text, rule, version)]],
        ['go', [/(^|\/)go\.mod$/, (text) => goModule(text, dependency ?? '', version)]],
        ['requirements', [/\.(txt|in)$/, lineRule(requirements, version)]],
        ['rubygems', [/(^|\/)Gemfile$/, lineRule(gem, version)]],
        ['docker', [/(^|\/)(?:Dockerfile|Containerfile)(?:\..+)?$/, lineRule(image, version)]],
        ...Object.keys(jsonScopes).map((name) => [
            name,
            [
                new RegExp('(^|/)' + (name === 'npm' ? 'package' : name) + '\\.json$'),
                (text) => jsonManifest(text, rule, version)
            ]
        ])
    ]);
    const handler = handlers.get(ecosystem);
    if (!handler)
        throw new Error('Unknown ecosystem ' + ecosystem);
    if (rule.pattern ||
        rule.replace !== undefined ||
        (rule.table !== undefined && !(key && ecosystem === 'cargo'))) {
        throw new Error('Invalid fields for ecosystem ' + ecosystem);
    }
    if (key &&
        (['go', 'docker', 'requirements', 'rubygems', 'gradle'].includes(ecosystem) ||
            key !== (ecosystem === 'powershell' ? 'ModuleVersion' : 'version'))) {
        throw new Error('Invalid version key for ' + ecosystem);
    }
    return {
        matches: (path) => handler[0].test(path) && selected(path),
        optional: rule.optional,
        apply: handler[1]
    };
}
