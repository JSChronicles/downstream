import { appendFileSync } from 'node:fs';
import { configure } from './rules.js';
import { runTarget } from './github.js';
function report(error) {
    process.exitCode = 1;
    console.error('::error::' +
        (error instanceof Error ? error.message : 'Unexpected error')
            .replaceAll('%', '%25')
            .replaceAll('\r', '%0D')
            .replaceAll('\n', '%0A'));
}
try {
    const results = [];
    for (const target of configure(process.env)) {
        const identity = target.page === undefined ? { repo: target.repo } : { page: target.page };
        try {
            results.push({ ...identity, ...(await runTarget(target, process.env)) });
        }
        catch (error) {
            const label = target.repo ?? 'Confluence page ' + target.page;
            report(new Error(label + ' ' + (error instanceof Error ? error.message : 'Unexpected error')));
            results.push({ ...identity, status: 'failed' });
        }
        console.log(JSON.stringify(results.at(-1)));
    }
    if (!process.env.GITHUB_OUTPUT)
        throw new Error('Missing GITHUB_OUTPUT');
    appendFileSync(process.env.GITHUB_OUTPUT, 'results=' + JSON.stringify(results) + '\n');
}
catch (error) {
    report(error);
}
