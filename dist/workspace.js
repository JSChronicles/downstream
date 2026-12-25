import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git } from './clone.js';
import { scan } from './rules.js';
// The index can still list an ordinary file after a local symlink swap.
function regularFile(root, path) {
    let file = root;
    const parts = path.split('/');
    for (const [i, part] of parts.entries()) {
        if (!part || part === '.' || part === '..' || /^\.git$/i.test(part) || /[\\:]/.test(part))
            throw new Error('Unsafe workspace path');
        file = join(file, part);
        const stat = lstatSync(file);
        if (stat.isSymbolicLink())
            throw new Error('Unexpected workspace symlink');
        if (i === parts.length - 1 ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory())
            throw new Error('Unsafe workspace file');
    }
    return file;
}
export async function updateWorkspace(rules, env) {
    if (!env.GITHUB_WORKSPACE)
        throw new Error('Missing GITHUB_WORKSPACE');
    const root = realpathSync(env.GITHUB_WORKSPACE);
    const index = git(root, ['ls-files', '--stage', '-z']);
    const entries = new TextDecoder('utf-8', { fatal: true }).decode(index).split('\0');
    const tree = entries.filter(Boolean).map((entry) => {
        const match = /^(\d+) [0-9a-f]+ 0\t(.+)$/s.exec(entry);
        if (!match)
            throw new Error('Expected a resolved Git index');
        const [, mode, path] = match;
        // Use paths as read keys because identical index blobs may have different local edits.
        return { mode, path, sha: path };
    });
    const changes = await scan({ tree }, rules, async (path) => readFileSync(regularFile(root, path)));
    const files = changes.map((change) => change.path);
    if (!files.length || env.BOT_DRY === 'true')
        return { status: files.length ? 'would-update' : 'unchanged', files };
    for (const { path, content } of changes)
        writeFileSync(regularFile(root, path), content);
    return { status: 'updated', files };
}
