import { updatePage } from './confluence.js';
import { createHash, sign } from 'node:crypto';
import { scan } from './rules.js';
import { updateWorkspace } from './workspace.js';
import { scanClone } from './clone.js';
import { findReleases, newerThan, retireOlder } from './pulls.js';
function jwt(client, key) {
    const now = Math.floor(Date.now() / 1000);
    const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const data = encode({ typ: 'JWT', alg: 'RS256' }) + '.' + encode({ iat: now - 60, exp: now + 540, iss: client });
    return data + '.' + sign('RSA-SHA256', Buffer.from(data), key.replaceAll('\\n', '\n')).toString('base64url');
}
async function request(token, path, data, method = data ? 'POST' : 'GET') {
    const res = await fetch('https://api.github.com' + path, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
        headers: {
            authorization: 'Bearer ' + token,
            accept: 'application/vnd.github+json',
            'content-type': 'application/json',
            'user-agent': 'downstream-release-sync'
        },
        body: JSON.stringify(data)
    });
    if (!res.ok) {
        const error = new Error(method + ' ' + path + ' returned HTTP ' + res.status);
        Object.assign(error, { status: res.status });
        throw error;
    }
    return (res.status === 204 ? undefined : await res.json());
}
export async function runTarget(target, env, api = request, clone = scanClone) {
    if (target.page !== undefined)
        return updatePage(target, env);
    if ('workspace' in target && target.workspace)
        return updateWorkspace(target.rules, env);
    if (!env.BOT_CLIENT || !env.BOT_KEY || !env.GITHUB_REPOSITORY)
        throw new Error('Missing GitHub Action environment');
    const { repo, event, payload } = target;
    const dry = env.BOT_DRY === 'true';
    const app = jwt(env.BOT_CLIENT, env.BOT_KEY);
    const root = '/repos/' + repo;
    const installation = await api(app, root + '/installation');
    const permissions = { contents: dry ? 'read' : 'write' };
    if (!event && (!dry || target.tag))
        permissions.pull_requests = dry ? 'read' : 'write';
    const { token } = await api(app, '/app/installations/' + installation.id + '/access_tokens', {
        repositories: [repo.split('/')[1]],
        permissions
    });
    const call = (path, data, method) => api(token, root + path, data, method);
    try {
        if (event !== undefined) {
            if (!dry)
                await call('/dispatches', { event_type: event, client_payload: payload });
            return { status: dry ? 'would-dispatch' : 'dispatched', event };
        }
        const { default_branch: base } = await call('');
        let scope, older = [];
        let result;
        if (target.tag) {
            const slug = installation.app_slug || (await api(app, '/app')).slug;
            if (!slug)
                throw new Error('Cannot identify GitHub App for PR tracking');
            scope = {
                repo,
                base,
                tag: target.tag,
                source: env.GITHUB_REPOSITORY,
                bot: slug.toLowerCase() + '[bot]'
            };
            const releases = await findReleases(call, scope);
            const { current } = releases;
            older = releases.older;
            if (current) {
                const newer = newerThan(current.tag, target.tag);
                result = { status: newer ? 'superseded' : 'existing', url: current.html_url, tag: current.tag };
                if (newer)
                    return result;
            }
        }
        if (!result) {
            const snapshot = repo.toLowerCase() === env.GITHUB_REPOSITORY.toLowerCase()
                ? await scanParent(call, base, target.rules)
                : await clone('https://github.com/' + repo + '.git', base, token, target.rules);
            result = await update(call, target, base, snapshot, dry, env);
        }
        if (scope && older?.length && result.status !== 'unchanged') {
            if (dry)
                result.wouldReview = older.map((pr) => pr.number);
            else if (result.url)
                Object.assign(result, await retireOlder(call, scope, older, result.url));
        }
        return result;
    }
    finally {
        await api(token, '/installation/token', undefined, 'DELETE');
    }
}
async function scanParent(call, base, rules) {
    const snapshot = await call('/commits/' + encodeURIComponent(base));
    const tree = snapshot.commit.tree.sha;
    const listing = await call('/git/trees/' + tree + '?recursive=1');
    const changes = await scan(listing, rules, async (sha) => {
        const blob = await call('/git/blobs/' + sha);
        if (blob.encoding !== 'base64')
            throw new Error('Expected base64 Git blob');
        return Buffer.from(blob.content, 'base64');
    });
    return { sha: snapshot.sha, tree, changes };
}
async function update(call, { repo, tag }, base, snapshot, dry, env) {
    const { tree, changes } = snapshot;
    const files = changes.map((change) => change.path);
    if (!files.length || dry)
        return { status: files.length ? 'would-update' : 'unchanged', files };
    const source = env.GITHUB_REPOSITORY;
    const title = 'Sync ' + source + ' ' + (tag || 'documentation');
    const fingerprint = createHash('sha256')
        .update(JSON.stringify([title, snapshot.sha, changes]))
        .digest('hex');
    const head = 'downstream/' + fingerprint.slice(0, 20);
    if (!tag) {
        const query = new URLSearchParams({ state: 'open', head: repo.split('/')[0] + ':' + head, base });
        const [existing] = await call('/pulls?' + query);
        if (existing)
            return { status: 'existing', files, url: existing.html_url };
    }
    const next = await call('/git/trees', { base_tree: tree, tree: changes });
    // A previous run might have stopped after creating the ref. Never force-push it.
    let ref;
    try {
        ref = await call('/git/ref/heads/' + head);
    }
    catch (error) {
        if (!(error instanceof Error) || !('status' in error) || error.status !== 404)
            throw error;
    }
    let headSha;
    if (ref) {
        headSha = ref.object.sha;
        const previous = await call('/git/commits/' + ref.object.sha);
        if (previous.tree.sha !== next.sha ||
            previous.parents.length !== 1 ||
            previous.parents[0].sha !== snapshot.sha)
            throw new Error('Unexpected existing branch contents');
    }
    else {
        const commit = await call('/git/commits', {
            message: title,
            tree: next.sha,
            parents: [snapshot.sha]
        });
        headSha = commit.sha;
        await call('/git/refs', { ref: 'refs/heads/' + head, sha: commit.sha });
    }
    let body = 'Generated by Downstream Release Sync from ' + source + '@' + env.BOT_SHA + '.';
    if (tag)
        body += '\n\n<!-- downstream ' + source + ' ' + tag + ' ' + headSha + ' -->';
    const pr = await call('/pulls', { title, head, base, body });
    if (pr.state !== 'open' || !pr.html_url)
        throw new Error('Could not confirm an open pull request');
    return { status: 'opened', files, url: pr.html_url };
}
