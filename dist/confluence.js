function syncBlocks(parts, blocks) {
    const headings = parts.flatMap((part, i) => (/^<h[1-6](?:\s|>)/.test(part) ? [i] : []));
    const updated = new Set();
    for (const [index, start] of headings.entries()) {
        const end = headings[index + 1] ?? parts.length;
        const section = parts.slice(start, end);
        const close = section.indexOf('</' + parts[start].slice(1, 3) + '>');
        if (close < 0)
            throw new Error('Invalid Confluence heading');
        const heading = section
            .slice(1, close)
            .filter((part) => !part.startsWith('<'))
            .join('')
            .trim()
            .replaceAll('&lt;', '<')
            .replaceAll('&gt;', '>')
            .replaceAll('&quot;', '"')
            .replaceAll('&apos;', "'")
            .replaceAll('&amp;', '&');
        const content = blocks.get(heading);
        if (content === undefined)
            continue;
        if (updated.has(heading))
            throw new Error('Duplicate Confluence heading ' + heading);
        const code = section.flatMap((part, i) => /^<ac:structured-macro\s/.test(part) && /\sac:name=(?:"code"|'code')/.test(part) ? [i] : []);
        if (code.length !== 1)
            throw new Error('Expected one code block under ' + heading);
        const stop = section.indexOf('</ac:structured-macro>', code[0] + 1);
        const body = section.indexOf('<ac:plain-text-body>', code[0] + 1);
        if (body < 0 ||
            stop <= body + 2 ||
            !section[body + 1].startsWith('<![CDATA[') ||
            section[body + 2] !== '</ac:plain-text-body>' ||
            section.slice(code[0] + 1, stop).some((part) => part.startsWith('<ac:structured-macro')))
            throw new Error('Unsupported Confluence code block under ' + heading);
        parts[start + body + 1] = '<![CDATA[' + content + ']]>';
        updated.add(heading);
    }
    for (const heading of blocks.keys()) {
        if (!updated.has(heading))
            throw new Error('Missing Confluence heading ' + heading);
    }
}
function edit(storage, target) {
    const tokens = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<(?![!])(?:[^<>"']|"[^"]*"|'[^']*')*>|&[#\w]+;|[^<&]+/gy;
    const parts = [];
    while (tokens.lastIndex < storage.length) {
        const match = tokens.exec(storage);
        if (!match)
            throw new Error('Unsupported Confluence storage markup');
        parts.push(match[0]);
    }
    if (target.blocks.size)
        syncBlocks(parts, target.blocks);
    for (const [index, apply] of target.pageRules.entries()) {
        let matches = 0;
        let parameter = false;
        for (const [i, part] of parts.entries()) {
            if (/^<ac:parameter[\s>]/.test(part))
                parameter = !part.endsWith('/>');
            if (part === '</ac:parameter>')
                parameter = false;
            if (parameter || /^[<&]/.test(part))
                continue;
            const { text, count } = apply(part);
            matches += count;
            parts[i] = text;
        }
        if (matches !== 1)
            throw new Error('Expected one match for Confluence rule ' + (index + 1) + ', found ' + matches);
    }
    return parts.join('');
}
export async function updatePage(target, env, request = fetch) {
    const id = target.page;
    const url = 'https://api.atlassian.com/ex/confluence/' + env.BOT_CLOUD_ID + '/wiki/api/v2/pages/' + id;
    const auth = Buffer.from(env.BOT_EMAIL + ':' + env.BOT_TOKEN).toString('base64');
    const headers = { Authorization: 'Basic ' + auth, Accept: 'application/json' };
    const response = await request(url + '?body-format=storage', {
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(30000)
    });
    if (!response.ok)
        throw new Error('Confluence read failed (HTTP ' + response.status + ')');
    const page = (await response.json());
    const original = page?.body?.storage?.value;
    const version = page?.version?.number;
    if (page?.id !== id ||
        page.status !== 'current' ||
        typeof page.title !== 'string' ||
        !page.title ||
        typeof original !== 'string' ||
        typeof version !== 'number' ||
        !Number.isSafeInteger(version) ||
        version < 1)
        throw new Error('Invalid or unpublished Confluence page');
    const value = edit(original, target);
    if (value === original)
        return { status: 'unchanged' };
    if (env.BOT_DRY === 'true')
        return { status: 'would-update' };
    const result = await request(url, {
        method: 'PUT',
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            id,
            status: 'current',
            title: page.title,
            version: { number: version + 1 },
            body: { representation: 'storage', value }
        })
    });
    if (!result.ok)
        throw new Error('Confluence update failed (HTTP ' + result.status + ')');
    return { status: 'updated' };
}
