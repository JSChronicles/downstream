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
function workspaceFile(workspace, file) {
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
    return readFileSync(path, 'utf8');
}
export function loadTargets(env) {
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
        return parsed;
    if (!parsed ||
        typeof parsed !== 'object' ||
        !('targets' in parsed) ||
        !Object.hasOwn(parsed, 'targets') ||
        Object.keys(parsed).length !== 1) {
        throw new Error('Expected a single top-level targets key');
    }
    return parsed.targets;
}
