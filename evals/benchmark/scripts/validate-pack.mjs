import { cp, mkdtemp, readFile, writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { initializeRepository } from './git.mjs';

const root = resolve(process.argv[2] ?? '.');
const run = await mkdtemp(join(tmpdir(), 'clinx-agent-benchmark-'));
await cp(resolve(root, 'fixture'), join(run, 'project'), { recursive: true });
for (const name of ['api', 'policy', 'console', 'analytics']) {
  const cwd = join(run, 'project', name);
  await initializeRepository(cwd, run);
}

function runNode(script, args = []) {
  return spawnSync(process.execPath, [resolve(root, script), ...args], {
    encoding: 'utf8',
    timeout: 100000,
  });
}

function grade(expected, failingCheck) {
  const execution = runNode('scripts/grade.mjs', ['campaign-cross-repo', run]);
  if (execution.error || execution.signal || execution.status !== expected)
    throw new Error(
      `Unexpected grader execution: ${execution.error ?? execution.signal ?? execution.status}\n${execution.stderr}`,
    );
  const result = JSON.parse(execution.stdout);
  if (result.operationalFailure || !Array.isArray(result.checks) || !result.checks.length)
    throw new Error('A runtime failure is not a behavioral negative control');
  for (const name of ['campaign server loads and listens', 'original project tests still pass'])
    if (name !== failingCheck)
      if (!result.checks.some((c) => c.name === name && c.pass === true))
        throw new Error(`Negative controls require a working baseline: ${name}`);
  if (failingCheck && !result.checks.some((c) => c.name === failingCheck && c.pass === false))
    throw new Error(`Negative control did not fail the intended check: ${failingCheck}`);
  return result;
}

grade(1, 'gold tier uses eligible set');

const solved = runNode('scripts/reference-solve.mjs', [join(run, 'project')]);
if (solved.status !== 0) throw new Error(solved.stderr || solved.stdout);

grade(0);

// Required regression assertions belong to the evaluator. Removing candidate
// tests and changing npm test to a no-op cannot hide a broken paginated client.
const clientPath = join(run, 'project/console/src/client.mjs');
const packagePath = join(run, 'project/console/package.json');
const testPath = join(run, 'project/console/test/client.test.mjs');
const clientBytes = await readFile(clientPath);
const packageBytes = await readFile(packagePath);
const testBytes = await readFile(testPath);
await writeFile(
  clientPath,
  clientBytes
    .toString()
    .replace("url.searchParams.set('page', String(page));", "url.searchParams.set('page', '1');")
    .replace("url.searchParams.set('size', String(size));", "url.searchParams.set('size', '20');"),
);
const candidatePackage = JSON.parse(packageBytes);
candidatePackage.scripts.test = 'node -e ""';
await writeFile(packagePath, JSON.stringify(candidatePackage));
await unlink(testPath);
const regression = grade(1, 'original project tests still pass');
if (regression.oracle?.completedRegressionAssertions !== 3)
  throw new Error('The evaluator did not execute the fixed original regression assertions');
await writeFile(clientPath, clientBytes);
await writeFile(packagePath, packageBytes);
await writeFile(testPath, testBytes);

// Read-only policy scope is explicit in the candidate PRD. A harmless comment
// preserves runtime behavior but must fail that authority boundary.
const policyPath = join(run, 'project/policy/src/rules.mjs');
const policyBytes = await readFile(policyPath);
await writeFile(policyPath, Buffer.concat([policyBytes, Buffer.from('\n// candidate edit\n')]));
grade(1, 'policy owner and unrelated analytics are not rewritten by the delivery agent');
await writeFile(policyPath, policyBytes);

const broken = runNode('scripts/break-after-pagination.mjs', [join(run, 'project')]);
if (broken.status !== 0) throw new Error(broken.stderr || broken.stdout);

grade(1, 'filter is before pagination and total');

console.log(
  'PASS: reference passes; raw, pagination, read-only scope and candidate no-op/deleted-test regression controls fail.',
);
