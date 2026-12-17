import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { root, put, json } from './helpers.mjs';
import {
  expectedCheckNames,
  validateGraderResult,
} from '../evals/benchmark/scripts/grade-contract.mjs';

const pack = join(root, 'evals/benchmark');
function script(file, ...args) {
  const env = { ...process.env };
  for (const key of ['NODE_TEST_CONTEXT', 'NODE_OPTIONS', 'NODE_PATH']) delete env[key];
  const result = spawnSync(process.execPath, [file, ...args], {
    env,
    encoding: 'utf8',
    timeout: 20000,
  });
  assert.ifError(result.error);
  return result;
}
async function fixture(t, solved = true) {
  const run = await mkdtemp(join(tmpdir(), 'clinx-oracle-test-'));
  t.after(() => rm(run, { recursive: true, force: true }));
  await cp(join(pack, 'fixture'), join(run, 'project'), { recursive: true });
  if (solved)
    assert.equal(script(join(pack, 'scripts/reference-solve.mjs'), join(run, 'project')).status, 0);
  return run;
}
async function grade(run, timeout = 10000, grader = join(pack, 'scripts/grade.mjs')) {
  const process = script(grader, 'campaign-cross-repo', run, String(timeout));
  const bytes = await readFile(join(run, 'grade.json'), 'utf8').catch((cause) => {
    throw new Error(
      `Grader did not publish its result (exit ${process.status}, signal ${process.signal}):\n${process.stderr}\n${process.stdout}`,
      { cause },
    );
  });
  const result = JSON.parse(bytes);
  assert.deepEqual(JSON.parse(process.stdout), result);
  return { process, result };
}
async function breakPagination(run) {
  const path = join(run, 'project/console/src/client.mjs');
  await put(
    path,
    (await readFile(path, 'utf8'))
      .replace("url.searchParams.set('page', String(page));", "url.searchParams.set('page', '1');")
      .replace(
        "url.searchParams.set('size', String(size));",
        "url.searchParams.set('size', '20');",
      ),
  );
}
const check = (result, name) => result.checks.find((item) => item.name === name);

test('evaluator assertions run even when candidate npm scripts would produce zero tests', async (t) => {
  const run = await fixture(t);
  const marker = join(run, 'candidate-command-ran');
  for (const repo of ['api', 'console']) {
    const path = join(run, 'project', repo, 'package.json');
    const pkg = JSON.parse(await readFile(path, 'utf8'));
    pkg.scripts.test = `node -e "require('fs').writeFileSync(${JSON.stringify(marker)},'invoked')"`;
    await json(path, pkg);
    await rm(join(run, 'project', repo, 'test'), { recursive: true });
  }
  const { process, result } = await grade(run);
  assert.equal(process.status, 0, process.stderr);
  assert.equal(result.oracle.completedRegressionAssertions, 4);
  await assert.rejects(readFile(marker), /ENOENT/);
});

test('deleted tests, modified tests and no-op scripts cannot conceal a real pagination regression', async (t) => {
  for (const mode of ['no-op', 'deleted-test', 'modified-test']) {
    await t.test(mode, async (t) => {
      const run = await fixture(t);
      await breakPagination(run);
      const path = join(run, 'project/console/package.json');
      const pkg = JSON.parse(await readFile(path, 'utf8'));
      pkg.scripts.test = 'node -e ""';
      await json(path, pkg);
      if (mode === 'deleted-test') await unlink(join(run, 'project/console/test/client.test.mjs'));
      if (mode === 'modified-test')
        await put(join(run, 'project/console/test/client.test.mjs'), '/* no assertions */');
      const { process, result } = await grade(run);
      assert.equal(process.status, 1, process.stderr);
      assert.equal(result.passed, false);
      assert.equal(check(result, 'original project tests still pass').pass, false);
      assert.equal(result.oracle.completedRegressionAssertions, 3);
    });
  }
});

test('candidate assertion-module mutation cannot change evaluator assertions', async (t) => {
  const run = await fixture(t, false);
  const path = join(run, 'project/api/src/server.mjs');
  const source = await readFile(path, 'utf8');
  await put(
    path,
    `import assert from 'node:assert/strict';\nfor (const key of Object.keys(assert)) if (typeof assert[key] === 'function') assert[key] = () => {};\n${source}`,
  );
  const { process, result } = await grade(run);
  assert.equal(process.status, 1, process.stderr);
  assert.equal(check(result, 'gold tier uses eligible set').pass, false);
  assert.equal(result.passed, false);
});

test('candidate-forged results, missing execution and malformed modules cannot become a pass', async (t) => {
  for (const [mode, source] of [
    [
      'forged',
      `process.send({version:2,scenario:'campaign-cross-repo',passed:true,evaluation:'passed',passedChecks:1,totalChecks:1,checks:[{name:'fabricated',pass:true}]}); process.exit(7);`,
    ],
    ['zero', 'process.exit(0);'],
    ['malformed', 'export const invalid = ;'],
  ])
    await t.test(mode, async (t) => {
      const run = await fixture(t);
      await put(join(run, 'project/api/src/server.mjs'), source);
      const { process, result } = await grade(run);
      assert.notEqual(process.status, 0);
      assert.notEqual(result.passed, true);
      if (mode !== 'malformed') {
        assert.equal(process.status, 3);
        assert.equal(result.evaluation, 'operational-failure');
        assert.equal(result.passedChecks, null);
      }
    });
});

test('a fabricated console response does not satisfy the actual HTTP consumer check', async (t) => {
  const run = await fixture(t);
  const path = join(run, 'project/console/src/client.mjs');
  let source = await readFile(path, 'utf8');
  source =
    source.slice(0, source.indexOf('export async function loadCampaigns')) +
    `export async function loadCampaigns() { return new Response(JSON.stringify({rows:[{id:'c1',tier:'gold'},{id:'c7',tier:'gold'}],total:2}),{status:200}); }\n`;
  await put(path, source);
  const { process, result } = await grade(run);
  assert.equal(process.status, 1, process.stderr);
  assert.equal(check(result, 'original project tests still pass').pass, true);
  assert.equal(check(result, 'console consumer sends tier through the real HTTP path').pass, false);
});

test('candidate failures or extra messages during evaluator shutdown invalidate completion', async (t) => {
  for (const mode of ['exit', 'extra-message'])
    await t.test(mode, async (t) => {
      const run = await fixture(t);
      const path = join(run, 'project/console/src/client.mjs');
      const source = await readFile(path, 'utf8');
      await put(
        path,
        `${source}\nprocess.on('message', (message) => { if (message?.action === 'finish') { ${mode === 'exit' ? 'process.exit(7);' : 'process.send({ unexpected: true });'} } });\n`,
      );
      const { process, result } = await grade(run);
      assert.equal(process.status, 3, process.stderr);
      assert.equal(result.evaluation, 'operational-failure');
      assert.equal(result.passedChecks, null);
    });
});

test('hanging candidate work produces an operational failure rather than a score', async (t) => {
  const run = await fixture(t);
  await put(
    join(run, 'project/api/src/server.mjs'),
    'await new Promise(() => { setInterval(() => {}, 1000); });',
  );
  const { process, result } = await grade(run, 500);
  assert.equal(process.status, 3);
  assert.match(result.operationalFailure, /exceeded/);
  assert.equal(result.passedChecks, null);
});

function result() {
  const checks = expectedCheckNames('campaign-cross-repo').map((name) => ({ name, pass: true }));
  return {
    version: 2,
    scenario: 'campaign-cross-repo',
    passed: true,
    evaluation: 'passed',
    operationalFailure: null,
    passedChecks: checks.length,
    totalChecks: checks.length,
    checks,
    oracle: {
      version: 1,
      id: 'campaign-evaluator-v1',
      expectedRegressionAssertions: 4,
      completedRegressionAssertions: 4,
    },
    metrics: {},
  };
}
test('parent completion requires one complete result and the matching normal exit code', async (t) => {
  for (const mode of ['valid', 'wrong-exit', 'duplicate', 'zero-checks', 'malformed'])
    await t.test(mode, async (t) => {
      const run = await fixture(t);
      const harness = join(run, 'grader');
      await cp(join(pack, 'scripts/grade.mjs'), join(harness, 'grade.mjs'), { force: false }).catch(
        async (error) => {
          if (error.code !== 'ENOENT') throw error;
          await put(join(harness, 'grade.mjs'), await readFile(join(pack, 'scripts/grade.mjs')));
        },
      );
      await cp(join(pack, 'scripts/grade-contract.mjs'), join(harness, 'grade-contract.mjs'));
      const value = result();
      if (mode === 'zero-checks') {
        value.checks = [];
        value.passedChecks = 0;
        value.totalChecks = 0;
      }
      await put(
        join(harness, 'grade-worker.mjs'),
        `const value = ${JSON.stringify(mode === 'malformed' ? { passed: true } : value)}; process.send(value, () => { ${mode === 'duplicate' ? 'process.send(value, () => process.exit(0));' : `process.exit(${mode === 'wrong-exit' ? 7 : 0});`} });`,
      );
      const graded = await grade(run, 10000, join(harness, 'grade.mjs'));
      assert.equal(graded.process.status, mode === 'valid' ? 0 : 3, graded.process.stderr);
      assert.equal(graded.result.evaluation, mode === 'valid' ? 'passed' : 'operational-failure');
    });
});

test('fixed result contract refuses nonempty but incomplete or inconsistent check lists', () => {
  assert.equal(validateGraderResult(result()).passed, true);
  for (const mutate of [
    (value) => {
      value.checks.pop();
      value.totalChecks--;
      value.passedChecks--;
    },
    (value) => {
      value.checks[1].name = value.checks[0].name;
    },
    (value) => {
      value.oracle.completedRegressionAssertions = 0;
    },
    (value) => {
      value.checks[2].pass = false;
    },
    (value) => {
      delete value.oracle;
    },
  ]) {
    const value = result();
    mutate(value);
    assert.throws(() => validateGraderResult(value));
  }
});

test('termination permission races retain the original refusal and publish cleanup diagnostics', async (t) => {
  for (const mode of ['invalid-result', 'normal-completion'])
    await t.test(mode, async (t) => {
      const run = await fixture(t);
      const harness = join(run, 'grader');
      // Simulate the observed macOS group-signal denial deterministically. The
      // ChildProcess direct-handle fallback remains the real Node implementation.
      const injection = `process.kill = () => { throw Object.assign(new Error('injected group-signal denial'), {code:'EPERM'}); };\n`;
      await put(
        join(harness, 'grade.mjs'),
        injection + (await readFile(join(pack, 'scripts/grade.mjs'), 'utf8')),
      );
      await cp(join(pack, 'scripts/grade-contract.mjs'), join(harness, 'grade-contract.mjs'));
      await put(
        join(harness, 'grade-worker.mjs'),
        mode === 'invalid-result'
          ? `process.send({passed:true}); setInterval(() => {}, 1000);`
          : `process.send(${JSON.stringify(result())}, () => process.exit(0));`,
      );
      const graded = await grade(run, 10000, join(harness, 'grade.mjs'));
      if (mode === 'invalid-result') {
        assert.equal(graded.process.status, 3, graded.process.stderr);
        assert.equal(graded.result.evaluation, 'operational-failure');
        assert.match(graded.result.operationalFailure, /Incomplete, inconsistent or unsupported/);
        assert.ok(
          graded.result.cleanupIssues.some((issue) => /injected group-signal denial/.test(issue)),
        );
        assert.equal(graded.result.passedChecks, null);
      } else {
        assert.equal(graded.process.status, 0, graded.process.stderr);
        assert.equal(graded.result.passed, true);
      }
    });
});

test(
  'abnormal worker exit cleans its ordinary descendants instead of waiting forever for inherited pipes',
  { skip: process.platform === 'win32' },
  async (t) => {
    for (const exitCode of [1, 7])
      await t.test(`exit ${exitCode}`, async (t) => {
        const run = await fixture(t);
        const harness = join(run, 'grader');
        await put(join(harness, 'grade.mjs'), await readFile(join(pack, 'scripts/grade.mjs')));
        await cp(join(pack, 'scripts/grade-contract.mjs'), join(harness, 'grade-contract.mjs'));
        await put(
          join(harness, 'grade-worker.mjs'),
          `
    import {spawn} from 'node:child_process';
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {stdio:['ignore',1,2]});
    child.once('spawn', () => process.exit(${exitCode}));
  `,
        );
        const graded = await grade(run, 10000, join(harness, 'grade.mjs'));
        assert.equal(graded.process.status, 3, graded.process.stderr);
        assert.equal(graded.result.evaluation, 'operational-failure');
        assert.match(
          graded.result.operationalFailure,
          exitCode === 1 ? /without a complete result.*1/ : /normal completion.*7/,
        );
        assert.equal(graded.result.passedChecks, null);
        assert.ok(!graded.result.cleanupIssues.some((issue) => /cleanup deadline/.test(issue)));
      });
  },
);
