import { isGitObjectId } from './git-id.js';
import { isUtf8 } from 'node:buffer';
import { posix } from 'node:path';
import { exampleFile, loadConfig, releaseTag } from './config.js';
import { ecosystemRule } from './ecosystems.js';
function check(ok, message) {
    if (!ok)
        throw new Error(message);
}
function keys(object, allowed) {
    check(object && typeof object === 'object' && !Array.isArray(object), 'Expected an object');
    for (const key of Object.keys(object))
        check(allowed.includes(key), 'Unexpected configuration field ' + key);
}
function patterns(list) {
    check(Array.isArray(list) &&
        list.every((p) => typeof p === 'string' && p && !p.startsWith('/') && !p.split('/').includes('..')), 'Expected repository-relative glob strings');
    return (path) => list.some((pattern) => posix.matchesGlob(path, pattern));
}
function compilePattern(pattern, replacement) {
    check(typeof pattern === 'string' && pattern, 'Expected a nonempty pattern');
    const regex = new RegExp(pattern, 'gmu');
    return (text) => {
        let count = 0;
        const result = text.replace(regex, (...args) => {
            count++;
            return replacement.replace(/\{\{(\d+)\}\}/g, (_, n) => {
                const end = args.length - (typeof args.at(-1) === 'object' ? 3 : 2);
                check(Number(n) < end, 'Missing capture group ' + n);
                return args[Number(n)] ?? '';
            });
        });
        return { text: result, count };
    };
}
function compile(rule, render) {
    keys(rule, [
        'files',
        'exclude',
        'pattern',
        'replace',
        'optional',
        'dependency',
        'table',
        'key',
        'ecosystem'
    ]);
    const include = patterns(rule.files);
    const exclude = patterns(rule.exclude ?? []);
    check(rule.files.length && [rule.pattern, rule.dependency, rule.key].filter(Boolean).length === 1, 'Specify files and one of pattern, dependency or key');
    check(rule.optional === undefined || typeof rule.optional === 'boolean', 'optional must be boolean');
    check(!rule.table || rule.key, 'table requires key');
    if (rule.ecosystem !== undefined && rule.ecosystem !== 'python') {
        return ecosystemRule({ ...rule, ecosystem: rule.ecosystem }, render('{{version}}'), (path) => include(path) && !exclude(path));
    }
    if (rule.ecosystem === 'python' && rule.pattern)
        throw new Error('Use key or dependency for python');
    let regex;
    if (rule.pattern) {
        check(typeof rule.pattern === 'string' && typeof rule.replace === 'string', 'pattern requires replace');
        return {
            matches: (path) => include(path) && !exclude(path),
            optional: rule.optional,
            apply: compilePattern(rule.pattern, render(rule.replace))
        };
    }
    check(rule.replace === undefined, 'replace is only valid for pattern');
    const replacement = render('{{version}}');
    if (rule.dependency) {
        check(/^[\w.-]+$/.test(rule.dependency), 'Invalid dependency name');
        regex = new RegExp('^(["\']' +
            RegExp.escape(rule.dependency) +
            '(?:\\[[\\w,.-]+\\])?[ \\t]*(?:==|>=|~=)[ \\t]*)\\d+\\.\\d+\\.\\d+(?=[ \\t]*[,"\';])', 'g');
    }
    else {
        if (rule.ecosystem === 'python')
            rule.table ??= 'project';
        check(typeof rule.key === 'string' && /^[\w-]+$/.test(rule.key) && typeof rule.table === 'string', 'Specify a TOML table and simple key');
        regex = new RegExp('^([ \\t]*' + RegExp.escape(rule.key) + '[ \\t]*=[ \\t]*["\'])\\d+\\.\\d+\\.\\d+(?=["\'])');
    }
    return {
        matches: (path) => include(path) && !exclude(path) && path.endsWith('.toml'),
        optional: rule.optional,
        apply(text) {
            let count = 0;
            const update = (line) => line.replace(regex, (...args) => {
                count++;
                return args[1] + replacement;
            });
            // Consume comments and complete strings before looking for another table.
            const tokens = /#[^\n]*|"""(?:\\[\s\S]|[^"\\]|"(?!""))*"{3,5}|'''[^]*?'{3,5}|^\s*\[[^\r\n#]+\](?=[ \t]*(?:#|$))|"(?:\\.|[^"\\\n])*"|'[^'\n]*'/gm;
            let table = '';
            const result = text.replace(tokens, (token, offset) => {
                if (token.trimStart().startsWith('[')) {
                    table = token.trim().slice(1, -1).trim();
                    return token;
                }
                if (/^(?:#|"""|''')/.test(token))
                    return token;
                if (rule.dependency)
                    return update(token);
                if (table !== rule.table)
                    return token;
                const prefix = text.slice(text.lastIndexOf('\n', offset - 1) + 1, offset);
                return update(prefix + token).slice(prefix.length);
            });
            return { text: result, count };
        }
    };
}
export function configure(env) {
    const { GITHUB_REPOSITORY: source, BOT_SHA: release_sha, BOT_DIGEST: image_digest } = env;
    const mode = env.BOT_MODE ?? 'remote';
    check(mode === 'remote' || mode === 'workspace', 'Invalid mode');
    const tag = releaseTag(env);
    check(!tag || /^v\d+\.\d+\.\d+$/.test(tag), 'Expected tag vX.Y.Z');
    check(['true', 'false'].includes(env.BOT_DRY ?? ''), 'Invalid dry-run');
    check(isGitObjectId(release_sha), 'Invalid release-sha');
    check(!image_digest || /^sha256:[a-f0-9]{64}$/.test(image_digest), 'Invalid image-digest');
    const { targets, variables } = loadConfig(env);
    check(Array.isArray(targets) && targets.length, 'Expected a nonempty targets array');
    const seen = new Set();
    return targets.map((target) => {
        keys(target, ['repo', 'event', 'payload', 'rules', 'page', 'blocks']);
        if (mode === 'workspace') {
            check(targets.length === 1 && target.repo === 'self', 'Workspace mode requires one self target');
            keys(target, ['repo', 'rules']);
        }
        const repo = target.repo === 'self' ? source : target.repo;
        const values = {
            ...variables,
            source,
            tag,
            version: tag.slice(1),
            release_sha,
            image_digest
        };
        const render = (text) => text.replace(/\{\{([a-z_][a-z0-9_]*)\}\}/g, (_, key) => {
            if (!tag && (key === 'tag' || key === 'version')) {
                throw new Error((repo ?? target.page) + ' needs a tag. Pass the tag input for manual runs.');
            }
            const value = values[key];
            check(Object.hasOwn(values, key) && value, 'Missing or unknown template value ' + key);
            return value;
        });
        if ('page' in target) {
            keys(target, ['page', 'rules', 'blocks']);
            const { page, rules = [], blocks: sources = [] } = target;
            check(typeof page === 'string' && /^[1-9]\d*$/.test(page), 'Expected a quoted Confluence page ID');
            check(!seen.has(page), 'Duplicate Confluence page ' + page);
            seen.add(page);
            check(/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(env.BOT_CLOUD_ID ?? ''), 'Invalid confluence-cloud-id');
            check(env.BOT_EMAIL && env.BOT_TOKEN, 'Missing confluence-email or confluence-token');
            check(Array.isArray(rules) && Array.isArray(sources) && (rules.length || sources.length), 'Expected Confluence rules or blocks');
            const blocks = new Map();
            for (const block of sources) {
                keys(block, ['heading', 'file']);
                const { heading, file } = block;
                check(typeof heading === 'string' && heading.trim() && typeof file === 'string', 'Expected heading and file');
                check(!blocks.has(heading.trim()), 'Duplicate Confluence heading ' + heading);
                blocks.set(heading.trim(), exampleFile(env.GITHUB_WORKSPACE, file));
            }
            const pageRules = rules.map((rule) => {
                keys(rule, ['pattern', 'replace']);
                check(typeof rule.replace === 'string' && rule.replace, 'Expected Confluence replacement');
                const replacement = render(rule.replace);
                check(!/[<>&]/.test(replacement), 'Expected plain text replacement');
                return compilePattern(rule.pattern, replacement);
            });
            return { page, tag, pageRules, blocks };
        }
        check(!('blocks' in target), 'blocks requires a Confluence page');
        if (mode === 'remote')
            check(env.BOT_CLIENT && env.BOT_KEY, 'Missing client-id or private-key');
        check(typeof repo === 'string' && /^[\w-]+\/[\w.-]+$/.test(repo) && !/\/\.\.?$/.test(repo), 'Invalid repo');
        const id = repo.toLowerCase();
        check(!seen.has(id), 'Duplicate target ' + repo);
        seen.add(id);
        if (target.event) {
            check(typeof target.event === 'string' && !target.rules && /^[\w.-]{1,100}$/.test(target.event), 'Invalid dispatch event or mixed modes');
            const payload = target.payload ?? {
                tag: '{{tag}}',
                version: '{{version}}',
                release_sha,
                ...(image_digest && { image_digest })
            };
            check(payload &&
                typeof payload === 'object' &&
                !Array.isArray(payload) &&
                Object.values(payload).every((v) => typeof v === 'string'), 'Expected string payload entries');
            const fields = { source: '{{source}}', ...payload };
            check(Object.keys(fields).length <= 10, 'Expected at most nine payload fields in addition to source');
            check(fields.source === '{{source}}' || fields.source === source, 'Dispatch source must match the caller repository');
            return {
                repo,
                tag,
                event: target.event,
                payload: Object.fromEntries(Object.entries(fields).map(([k, v]) => {
                    check(typeof v === 'string', 'Expected string payload');
                    return [k, render(v)];
                }))
            };
        }
        check(!target.payload && Array.isArray(target.rules) && target.rules.length, 'Expected rules or event');
        const rules = target.rules.map((rule) => compile(rule, render));
        return mode === 'workspace' ? { repo, tag, rules, workspace: true } : { repo, tag, rules };
    });
}
const lockNames = new Set([
    'npm-shrinkwrap.json',
    'shrinkwrap.yaml',
    'go.sum',
    'go.work.sum',
    'package.resolved',
    'bun.lockb',
    'lockfile',
    'manifest.toml',
    'juliamanifest.toml'
]);
function isLockfile(path) {
    const name = posix.basename(path).toLowerCase();
    return (lockNames.has(name) ||
        /\.(?:lock|lockfile)$/.test(name) ||
        /(?:^|[.-])lock\.(?:json|ya?ml|toml|hcl|xml)$/.test(name));
}
export async function scan(tree, rules, read) {
    check(!tree.truncated, 'GitHub truncated the recursive tree, refusing a partial update');
    const counts = rules.map(() => ({ matches: 0, skipped: false, scanned: false }));
    const changes = [];
    for (const { path, sha, mode } of tree.tree) {
        if (!['100644', '100755'].includes(mode) || path.startsWith('.github/workflows/') || isLockfile(path))
            continue;
        const active = rules.map((rule) => rule.matches(path));
        if (!active.some(Boolean))
            continue;
        const blob = await read(sha);
        if (typeof blob !== 'string' && (blob.includes(0) || !isUtf8(blob))) {
            const file = encodeURIComponent(path).replaceAll('%2F', '/');
            console.warn('::warning::Skipping binary or invalid UTF-8 file: ' + file);
            active.forEach((selected, i) => {
                if (selected)
                    counts[i].skipped = true;
            });
            continue;
        }
        const original = typeof blob === 'string' ? blob : blob.toString('utf8');
        let content = original;
        for (const [i, rule] of rules.entries()) {
            if (!active[i])
                continue;
            const result = rule.apply(content);
            counts[i].scanned = true;
            counts[i].matches += result.count;
            content = result.text;
        }
        if (content !== original)
            changes.push({ path, mode, type: 'blob', content });
    }
    counts.forEach(({ matches, skipped, scanned }, i) => {
        if (skipped && !scanned)
            return;
        check(matches || rules[i].optional, 'No matches for rule ' + (i + 1));
    });
    return changes;
}
