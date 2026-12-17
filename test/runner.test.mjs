import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { fixture, cli, json } from './helpers.mjs';
import { openWorkspace } from '../dist/workspace.js';
import { verify, reconcile } from '../dist/verify.js';
import { execute, runCheck } from '../dist/runner.js';

test('execution preserves stream order and independently bounds stdout and stderr', async () => {
  const dir = await fixture();
  const limit = 2 * 1024 * 1024;
  for (const overflow of [0, 1]) {
    const script = `
      const fs = require('node:fs');
      for (let i = 0; i < 256; i++) {
        fs.writeSync(1, Buffer.alloc(8192, i));
        fs.writeSync(2, Buffer.alloc(8192, 255 - i));
      }
      if (${overflow}) { fs.writeSync(1, 'overflow'); fs.writeSync(2, 'overflow'); }
    `;
    const result = await execute(
      [process.execPath, '-e', script],
      dir,
      5000,
      new AbortController().signal,
    );
    assert.equal(result.execution, 'completed');
    assert.equal(result.exitCode, 0);
    assert.equal(result.outputTruncated, Boolean(overflow));
    assert.equal(result.stdout.length, limit);
    assert.equal(result.stderr.length, limit);
    for (let i = 0; i < 256; i++) {
      assert.deepEqual(result.stdout.subarray(i * 8192, (i + 1) * 8192), Buffer.alloc(8192, i));
      assert.deepEqual(
        result.stderr.subarray(i * 8192, (i + 1) * 8192),
        Buffer.alloc(8192, 255 - i),
      );
    }
  }
});

for (const exitCode of [0, 7]) {
  for (const suffix of ['stdout', 'stderr']) {
    test(`completed exit ${exitCode} survives ${suffix} storage failure without a supported claim`, async (t) => {
      const dir = await fixture((c) => {
        c.checks[0].command = [
          process.execPath,
          '-e',
          `require('node:fs').writeFileSync('effect.txt', 'executed'); process.exit(${exitCode})`,
        ];
        c.checks[0].result = { format: 'exit-code' };
      });
      const link = fs.link;
      const mock = t.mock.method(fs, 'link', async (...args) => {
        if (args[1].endsWith(`unit.${suffix}`)) throw new Error('Injected storage failure');
        return link(...args);
      });
      syncBuiltinESMExports();
      try {
        const p = await openWorkspace(dir);
        const result = await verify(p, 'change');
        assert.equal(await fs.readFile(join(dir, 'effect.txt'), 'utf8'), 'executed');
        const receipt = JSON.parse(await fs.readFile(join(dir, result.receipt), 'utf8'));
        const check = receipt.checks[0];
        assert.equal(check.execution, 'completed');
        assert.equal(check.exitCode, exitCode);
        assert.ok(check.durationMs > 0);
        assert.equal(check.signal, null);
        assert.equal(check.observation, 'inconclusive');
        assert.equal(check.artifacts.length, 1);
        assert.match(check.reason, /Evidence storage failed/);
        assert.equal(result.verdict.decision, 'unresolved');
        assert.equal((await reconcile(p, 'change', result.receipt)).decision, 'unresolved');
      } finally {
        mock.mock.restore();
        syncBuiltinESMExports();
      }
    });
  }
}

test('pre-execution path failures are distinguished from execution uncertainty', async () => {
  const dir = await fixture((c) => {
    c.checks[0].cwd = 'absent';
    c.checks[0].command = [
      process.execPath,
      '-e',
      "require('node:fs').writeFileSync('effect.txt', 'executed')",
    ];
  });
  const result = cli(dir, 'verify', 'change', '--run');
  assert.equal(result.status, 2);
  assert.equal(result.out.verdict.checks[0].execution, 'failed-to-run');
  assert.match(result.out.verdict.checks[0].reason, /not started/);
  await assert.rejects(fs.stat(join(dir, 'effect.txt')), { code: 'ENOENT' });
});

test('interrupted execution and surviving artifacts are retained when archiving fails', async (t) => {
  const dir = await fixture((c) => {
    c.checks[0].command = [
      process.execPath,
      '-e',
      "require('node:fs').writeFileSync('effect.txt', 'executed'); setInterval(() => {}, 1000)",
    ];
    c.checks[0].timeoutMs = 5000;
  });
  const p = await openWorkspace(dir);
  const controller = new AbortController();
  const timer = setInterval(async () => {
    try {
      await fs.stat(join(dir, 'effect.txt'));
      controller.abort();
    } catch {
      /* Await the owned child, bounded by the check timeout. */
    }
  }, 20);
  const link = fs.link;
  const mock = t.mock.method(fs, 'link', async (...args) => {
    if (args[1].endsWith('unit.stderr')) throw new Error('Injected storage failure');
    return link(...args);
  });
  syncBuiltinESMExports();
  try {
    const result = await runCheck(p.config.checks[0], dir, dir, controller.signal);
    assert.equal(result.execution, 'interrupted');
    assert.equal(await fs.readFile(join(dir, 'effect.txt'), 'utf8'), 'executed');
    assert.equal(result.signal, 'SIGTERM');
    assert.equal(result.observation, 'inconclusive');
    assert.equal(result.artifacts.length, 1);
    assert.match(result.reason, /storage failed/);
  } finally {
    clearInterval(timer);
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});

test('unexpected execution errors are unknown, never a claim that nothing ran', async (t) => {
  const dir = await fixture();
  // Fail after preflight, before any execution facts can be returned.
  const p = await openWorkspace(dir);
  const fsModule = await import('node:child_process');
  const childProcess = fsModule.default;
  const mock = t.mock.method(childProcess, 'spawn', () => {
    throw new Error('Injected execution error');
  });
  syncBuiltinESMExports();
  try {
    const result = await verify(p, 'change');
    assert.equal(result.verdict.checks[0].execution, 'unknown');
    assert.equal(result.verdict.decision, 'unresolved');
    assert.match(result.verdict.checks[0].reason, /before retrying/);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});

test('empty and whitespace arguments round-trip unchanged; an empty executable does not', async () => {
  const args = ['', ' ', '\t', 'a b', '$literal', '"quoted"'];
  const dir = await fixture((c) => {
    c.checks[0].command = [
      process.execPath,
      '-e',
      `require('node:assert/strict').deepEqual(process.argv.slice(1), ${JSON.stringify(args)})`,
      ...args,
    ];
    c.checks[0].result = { format: 'exit-code' };
  });
  const run = cli(dir, 'verify', 'change', '--run');
  assert.equal(run.status, 0, run.err);
  const configPath = join(dir, 'clinx.config.json');
  const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  for (const command of [[], [''], ['  '], [process.execPath, '\0']]) {
    await json(configPath, { ...config, checks: [{ ...config.checks[0], command }] });
    assert.equal(cli(dir, 'validate', 'change').status, 3);
  }
});

for (const from of ['stdout', 'files']) {
  test(`real failing Node tests preserve ${from} JUnit evidence and counts without overriding exit failure`, async () => {
    const args = [
      '--test',
      '--test-reporter=junit',
      ...(from === 'files' ? ['--test-reporter-destination=results.xml'] : []),
      'src/failing.test.cjs',
    ];
    const dir = await fixture((c) => {
      c.checks[0].command = [process.execPath, ...args];
      c.checks[0].result = {
        format: 'junit',
        from,
        ...(from === 'files' ? { paths: ['results.xml'] } : {}),
      };
    });
    await fs.writeFile(
      join(dir, 'src/failing.test.cjs'),
      "const test = require('node:test'); const assert = require('node:assert/strict'); test('retains successful behavior', () => assert.equal(1,1)); test('exposes actual defect', () => assert.equal(1,2));",
    );
    const result = cli(dir, 'verify', 'change', '--run');
    assert.equal(result.status, 1, result.err);
    const receipt = JSON.parse(await fs.readFile(join(dir, result.out.receipt), 'utf8')),
      check = receipt.checks[0];
    assert.equal(check.exitCode, 1);
    assert.equal(check.observation, 'fail');
    assert.deepEqual(check.summary, { total: 2, passed: 1, failed: 1, skipped: 0 });
    assert.match(check.reason, /Command exited 1/);
    const report = check.artifacts.find((a) =>
      a.path.endsWith(from === 'files' ? '.xml' : '.stdout'),
    );
    assert.ok(report);
    assert.match(
      await fs.readFile(join(dir, result.out.receipt, '..', report.path), 'utf8'),
      /exposes actual defect/,
    );
    assert.equal(
      (await reconcile(await openWorkspace(dir), 'change', result.out.receipt)).decision,
      'failed',
    );
    await fs.writeFile(join(dir, result.out.receipt, '..', report.path), 'changed report');
    assert.notEqual(
      (await reconcile(await openWorkspace(dir), 'change', result.out.receipt)).decision,
      'supported',
    );
  });
}

for (const [name, xml, expected] of [
  [
    'all passing',
    '<testsuite tests="1"><testcase name="one"/></testsuite>',
    { total: 1, passed: 1, failed: 0, skipped: 0 },
  ],
  [
    'skipped',
    '<testsuite tests="1"><testcase name="one"><skipped/></testcase></testsuite>',
    { total: 1, passed: 0, failed: 0, skipped: 1 },
  ],
  ['empty', '<testsuite tests="0"/>', { total: 0, passed: 0, failed: 0, skipped: 0 }],
  ['malformed', '<testsuite>', null],
]) {
  test(`nonzero exit remains failed with ${name} fresh report`, async () => {
    const dir = await fixture((c) => {
      c.checks[0].command = [
        process.execPath,
        '-e',
        `require('node:fs').writeFileSync('result.xml', ${JSON.stringify(xml)});process.exit(7)`,
      ];
      c.checks[0].result = { format: 'junit', from: 'files', paths: ['result.xml'] };
    });
    const result = cli(dir, 'verify', 'change', '--run');
    assert.equal(result.status, 1, result.err);
    const receipt = JSON.parse(await fs.readFile(join(dir, result.out.receipt), 'utf8')),
      check = receipt.checks[0];
    assert.equal(check.observation, 'fail');
    assert.equal(check.exitCode, 7);
    assert.deepEqual(check.summary, expected);
    assert.match(check.reason, /Command exited 7/);
    assert.equal(check.artifacts.length, 3);
    assert.equal(await fs.readFile(join(dir, result.out.receipt, '../unit.0.xml'), 'utf8'), xml);
    if (!expected) assert.match(check.reason, /JUnit evidence unavailable.*Malformed/s);
    assert.equal(
      (await reconcile(await openWorkspace(dir), 'change', result.out.receipt)).decision,
      'failed',
    );
  });
}

test('nonzero exits do not import missing, stale, linked or oversized file evidence', async () => {
  for (const kind of ['missing', 'stale', 'linked', 'oversized']) {
    const xml = '<testsuite tests="1"><testcase name="old"/></testsuite>';
    const script =
      kind === 'linked'
        ? "require('node:fs').symlinkSync('outside.xml','result.xml');"
        : kind === 'oversized'
          ? "require('node:fs').writeFileSync('result.xml','x'.repeat(8*1024*1024+1));"
          : '';
    const dir = await fixture((c) => {
      c.checks[0].command = [process.execPath, '-e', script + 'process.exit(7)'];
      c.checks[0].result = { format: 'junit', from: 'files', paths: ['result.xml'] };
    });
    if (kind === 'stale') await fs.writeFile(join(dir, 'result.xml'), xml);
    if (kind === 'linked') await fs.writeFile(join(dir, 'outside.xml'), xml);
    const result = cli(dir, 'verify', 'change', '--run');
    assert.equal(result.status, 1, result.err);
    const check = JSON.parse(await fs.readFile(join(dir, result.out.receipt), 'utf8')).checks[0];
    assert.equal(check.summary, null);
    assert.equal(check.observation, 'fail');
    assert.equal(check.artifacts.length, 2);
    assert.match(check.reason, /Command exited 7.*JUnit evidence unavailable/s);
  }
});

test('failed multi-report run archives later fresh evidence when an earlier report is malformed', async () => {
  const dir = await fixture((c) => {
    c.checks[0].command = [
      process.execPath,
      '-e',
      `const fs=require('node:fs');fs.writeFileSync('broken.xml','<testsuite>');fs.writeFileSync('failed.xml','<testsuite tests="1"><testcase name="broken feature"><failure/></testcase></testsuite>');process.exit(1)`,
    ];
    c.checks[0].result = { format: 'junit', from: 'files', paths: ['broken.xml', 'failed.xml'] };
  });
  const result = cli(dir, 'verify', 'change', '--run');
  assert.equal(result.status, 1, result.err);
  const check = JSON.parse(await fs.readFile(join(dir, result.out.receipt), 'utf8')).checks[0];
  assert.equal(check.summary, null);
  assert.equal(check.observation, 'fail');
  assert.match(check.reason, /broken.xml/);
  assert.equal(check.artifacts.length, 4);
  assert.match(
    await fs.readFile(join(dir, result.out.receipt, '../unit.1.xml'), 'utf8'),
    /broken feature/,
  );
});

test('truncated stdout on nonzero exit never yields complete JUnit counts', async () => {
  const dir = await fixture((c) => {
    c.checks[0].command = [
      process.execPath,
      '-e',
      "require('node:fs').writeSync(1,Buffer.alloc(2*1024*1024+1,32));process.exit(7)",
    ];
  });
  const result = cli(dir, 'verify', 'change', '--run');
  assert.equal(result.status, 1, result.err);
  const check = JSON.parse(await fs.readFile(join(dir, result.out.receipt), 'utf8')).checks[0];
  assert.equal(check.summary, null);
  assert.equal(check.outputTruncated, true);
  assert.equal(check.observation, 'fail');
  assert.match(check.reason, /Command exited 7.*Output truncated/s);
});

test('report archive failure retains process failure and later diagnostic artifacts without partial counts', async (t) => {
  const dir = await fixture((c) => {
    c.checks[0].command = [
      process.execPath,
      '-e',
      `const fs=require('node:fs');for(const name of ['first','second'])fs.writeFileSync(name+'.xml','<testsuite tests="1"><testcase name="'+name+'"/></testsuite>');process.exit(7)`,
    ];
    c.checks[0].result = { format: 'junit', from: 'files', paths: ['first.xml', 'second.xml'] };
  });
  const link = fs.link,
    mock = t.mock.method(fs, 'link', async (...args) => {
      if (args[1].endsWith('unit.0.xml')) throw new Error('Injected report archive failure');
      return link(...args);
    });
  syncBuiltinESMExports();
  try {
    const workspace = await openWorkspace(dir),
      result = await verify(workspace, 'change');
    const check = JSON.parse(await fs.readFile(join(dir, result.receipt), 'utf8')).checks[0];
    assert.equal(check.exitCode, 7);
    assert.equal(check.observation, 'fail');
    assert.equal(check.summary, null);
    assert.match(check.reason, /Command exited 7.*Injected report archive failure/s);
    assert.ok(check.artifacts.some((a) => a.path === 'unit.1.xml'));
    assert.ok(!check.artifacts.some((a) => a.path === 'unit.0.xml'));
    assert.equal((await reconcile(workspace, 'change', result.receipt)).decision, 'failed');
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});
