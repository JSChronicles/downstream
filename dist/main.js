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
        const { repo } = target;
        try {
            results.push({ repo, ...(await runTarget(target, process.env)) });
        }
        catch (error) {
            report(new Error(repo + ' ' + (error instanceof Error ? error.message : 'Unexpected error')));
            results.push({ repo, status: 'failed' });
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
