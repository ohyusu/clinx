import { aggregateResults } from './aggregate-core.mjs';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const dir = resolve(process.argv[2] ?? '.');
const output = await aggregateResults(dir);
await writeFile(join(dir, 'aggregate.json'), JSON.stringify(output, null, 2) + '\n');
console.log(JSON.stringify(output, null, 2));
