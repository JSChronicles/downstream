import { isGitObjectId } from './git-id.js';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scan } from './rules.js';
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
// Do not pass App credentials, caller Git overrides or tracing settings to Git.
function gitEnvironment() {
    const keys = [
        'PATH',
        'SystemRoot',
        'TEMP',
        'TMP',
        'TMPDIR',
        'HTTPS_PROXY',
        'NO_PROXY',
        'SSL_CERT_FILE',
        'GIT_SSL_CAINFO'
    ];
    return {
        ...Object.fromEntries(keys.filter((k) => process.env[k]).map((k) => [k, process.env[k]])),
        GIT_TERMINAL_PROMPT: '0',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null'
    };
}
function git(cwd, args, env = gitEnvironment()) {
    try {
        return execFileSync('git', args, {
            cwd,
            env,
            timeout: 300_000,
            maxBuffer: 128 * 1024 * 1024,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true
        });
    }
    catch (error) {
        const { code, status } = error;
        if (code === 'ENOENT')
            throw new Error('Git is required on PATH to clone child repositories');
        // Never include raw Git diagnostics in Actions logs.
        throw new Error('Git ' + args[0] + ' failed (' + (code ?? status) + ')');
    }
}
// A single local process serves only the blobs requested by scan. Git emits a
// header and an exact byte count, so no filename or text delimiters are assumed.
async function scanObjects(cwd, tree, rules) {
    const child = spawn('git', ['cat-file', '--batch'], {
        cwd,
        env: gitEnvironment(),
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true
    });
    const closed = new Promise((resolve) => {
        child.once('error', () => resolve(-1));
        child.once('close', resolve);
    });
    child.stdin.on('error', () => child.stdout.destroy(new Error('Git input failed')));
    const stream = child.stdout[Symbol.asyncIterator]();
    let chunk = Buffer.alloc(0);
    async function take(length) {
        const result = Buffer.allocUnsafe(length);
        let offset = 0;
        while (offset < length) {
            if (!chunk.length) {
                const { value, done } = await stream.next();
                if (done)
                    throw new Error('Unexpected end of Git object stream');
                chunk = value;
            }
            const used = chunk.copy(result, offset);
            offset += used;
            chunk = chunk.subarray(used);
        }
        return result;
    }
    try {
        const changes = await scan({ tree }, rules, async (sha) => {
            child.stdin.write(sha + '\n');
            let header = '';
            while (!header.endsWith('\n')) {
                if (header.length > 128)
                    throw new Error('Invalid Git blob header');
                header += (await take(1)).toString('ascii');
            }
            const match = header.trim().match(/^(\S+) blob (\d+)$/);
            if (!match || !isGitObjectId(match[1]) || match[1] !== sha)
                throw new Error('Missing local Git blob');
            const bytes = await take(Number(match[2]));
            if ((await take(1))[0] !== 10)
                throw new Error('Invalid Git blob terminator');
            if (bytes.includes(0))
                throw new Error('Cannot update binary file');
            return utf8.decode(bytes);
        });
        child.stdin.end();
        if ((await closed) !== 0)
            throw new Error('Git object reader failed');
        return changes;
    }
    finally {
        if (child.exitCode === null)
            child.kill();
        await closed;
    }
}
export async function scanClone(url, base, token, rules, temp = process.env.RUNNER_TEMP || tmpdir()) {
    const dir = await mkdtemp(join(temp, 'downstream-release-sync-'));
    try {
        const credentials = Buffer.from('x-access-token:' + token).toString('base64');
        git(dir, [
            'clone',
            '--bare',
            '--depth=1',
            '--single-branch',
            '--no-tags',
            '--no-recurse-submodules',
            '--branch',
            base,
            '--',
            url,
            '.'
        ], {
            ...gitEnvironment(),
            GIT_CONFIG_COUNT: '2',
            GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
            GIT_CONFIG_VALUE_0: 'Authorization: Basic ' + credentials,
            GIT_CONFIG_KEY_1: 'http.followRedirects',
            GIT_CONFIG_VALUE_1: 'false'
        });
        // The cloned tip is the sole source of both the scan and the eventual PR parent.
        const sha = git(dir, ['rev-parse', '--verify', 'refs/heads/' + base])
            .toString()
            .trim();
        const treeSha = git(dir, ['rev-parse', sha + '^{tree}'])
            .toString()
            .trim();
        const entries = utf8
            .decode(git(dir, ['ls-tree', '-rz', sha]))
            .split('\0')
            .slice(0, -1)
            .map((line) => {
            const tab = line.indexOf('\t');
            const [mode, , id] = line.slice(0, tab).split(' ');
            return { mode, sha: id, path: line.slice(tab + 1) };
        });
        return { sha, tree: treeSha, changes: await scanObjects(dir, entries, rules) };
    }
    finally {
        await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    }
}
