import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { load } from '../vendor/js-yaml.mjs';
// Resolve once so rule templates, dispatch payloads and PR titles use the same tag.
export function releaseTag(env) {
    if (env.BOT_TAG?.trim())
        return env.BOT_TAG.trim();
    const name = env.GITHUB_EVENT_NAME;
    if (name !== 'release' && name !== 'push')
        return '';
    if (!env.GITHUB_EVENT_PATH)
        throw new Error('Missing GITHUB_EVENT_PATH');
    const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
    if (name === 'release') {
        if (!['published', 'released'].includes(event.action) ||
            event.release?.prerelease ||
            event.release?.draft)
            return '';
        return event.release?.tag_name ?? '';
    }
    if (event.deleted || !event.ref?.startsWith('refs/tags/'))
        return '';
    return event.ref.slice('refs/tags/'.length);
}
function workspaceFile(workspace, file, example = false) {
    if (!workspace || isAbsolute(file) || file.split(/[\\/]/).includes('..')) {
        throw new Error('config must be relative to GITHUB_WORKSPACE');
    }
    const root = realpathSync(workspace);
    let path;
    try {
        path = realpathSync(resolve(root, file));
    }
    catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT')
            throw error;
        throw new Error('Missing ' + file + '. Check out the caller repository first, set config or pass inline targets.');
    }
    const local = relative(root, path);
    if (isAbsolute(local) || local.split(sep)[0] === '..' || !statSync(path).isFile()) {
        throw new Error('config must be a regular file inside GITHUB_WORKSPACE');
    }
    if (example) {
        if (local.split(sep)[0] !== 'examples')
            throw new Error('File must resolve inside examples/');
        const text = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path));
        if (!text.trim() || text.includes('\0') || text.includes(']]>'))
            throw new Error('Expected nonempty example text without NUL or ]]>');
        return text.replaceAll('\r\n', '\n');
    }
    return readFileSync(path, 'utf8');
}
export function exampleFile(workspace, file) {
    if (!file.startsWith('examples/') || /[:\\]/.test(file))
        throw new Error('Expected a path under examples/');
    return workspaceFile(workspace, file, true);
}
function readVariables(input, workspace) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error('Expected variables to be a mapping');
    }
    const values = {};
    for (const [name, definition] of Object.entries(input)) {
        if (!/^[a-z][a-z0-9_]*$/.test(name) ||
            ['source', 'tag', 'version', 'release_sha', 'image_digest'].includes(name)) {
            throw new Error('Invalid or reserved variable name: ' + name);
        }
        let value;
        if (typeof definition === 'string') {
            value = definition;
        }
        else {
            if (!definition ||
                typeof definition !== 'object' ||
                Array.isArray(definition) ||
                Object.keys(definition).some((key) => key !== 'file' && key !== 'pattern') ||
                typeof definition.file !== 'string' ||
                !definition.file) {
                throw new Error('Expected a version string or file for ' + name);
            }
            const text = workspaceFile(workspace, definition.file);
            if (definition.pattern === undefined) {
                value = text.trim();
            }
            else {
                if (typeof definition.pattern !== 'string' || !definition.pattern)
                    throw new Error('Invalid pattern for ' + name);
                const matches = text.matchAll(new RegExp(definition.pattern, 'gmu'));
                const match = matches.next().value;
                if (!match?.[1] || match.length !== 2 || !matches.next().done) {
                    throw new Error('Expected one match with one capture group for ' + name);
                }
                value = match[1];
            }
        }
        if (!/^v?\d+(?:\.\d+)*(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(value)) {
            throw new Error('Expected a single version for ' + name);
        }
        values[name] = value;
    }
    return values;
}
export function loadConfig(env) {
    const inline = env.BOT_TARGETS;
    const configured = env.BOT_CONFIG?.trim();
    if (configured && inline?.trim()) {
        throw new Error('Provide config or targets, not both');
    }
    const file = inline?.trim() ? undefined : configured || '.github/downstream-release-sync.yml';
    const text = file ? workspaceFile(env.GITHUB_WORKSPACE, file) : inline;
    let parsed;
    try {
        parsed = load(text ?? '', { maxAliases: 0, maxDepth: 30 });
    }
    catch (error) {
        throw new Error('Invalid YAML in ' +
            (file || 'targets') +
            ': ' +
            (error instanceof Error && 'reason' in error ? error.reason : 'check syntax'));
    }
    if (!file && Array.isArray(parsed))
        return { targets: parsed, variables: {} };
    if (!parsed ||
        typeof parsed !== 'object' ||
        !('targets' in parsed) ||
        !Object.hasOwn(parsed, 'targets') ||
        Object.keys(parsed).some((key) => key !== 'targets' && key !== 'variables')) {
        throw new Error('Expected targets and optional variables');
    }
    return {
        targets: parsed.targets,
        variables: 'variables' in parsed ? readVariables(parsed.variables, env.GITHUB_WORKSPACE) : {}
    };
}
