import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, realpath, readdir, rm, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, put, json, cli, contract, xml } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { openWorkspace } from '../dist/workspace.js';
import { readTask } from '../dist/task.js';
import { verify } from '../dist/verify.js';
import { reviewResults } from '../dist/review-results.js';
import {
  previewReviewExecution,
  reviewExecutions,
  verifyFromWork,
} from '../dist/review-execution.js';
import { hostCheckout } from '../dist/host-checkout.js';
import { saveCandidate } from '../dist/experience-candidates.js';
import { inspectReceiptArtifacts } from '../dist/review-receipts.js';

async function setup(t) {
  const fail =
    '<testsuite tests="1" failures="1"><testcase classname="C" name="works"><failure>Actual fixture failure</failure></testcase></testsuite>';
  const root = await realpath(
    await fixture((config) => {
      config.checks[0].command = [
        process.execPath,
        '-e',
        `const fs=require('fs');fs.appendFileSync('invocations.txt','run\n');process.stdout.write(fs.readFileSync('src/input.txt','utf8')==='fail'?${JSON.stringify(fail)}:${JSON.stringify(xml)})`.replace(
          "'run\n'",
          "'run\\n'",
        ),
      ];
    }),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const id = randomUUID(),
    continuation = 'Original work instructions',
    directory = join(root, '.clinx/browser-host-operations/change', id);
  const request = {
    version: 1,
    taskId: 'change',
    input: {
      id,
      session: randomUUID(),
      locale: 'en',
      expectedDigest: 'a'.repeat(64),
      nativeDigest: 'b'.repeat(64),
    },
    createdAt: new Date().toISOString(),
    cwd: root,
    taskDigest: (await readTask(await openWorkspace(root), 'change')).taskDigest,
    continuationDigest: sha256(continuation),
    socket: { path: '/tmp/original-fixture.sock', dev: 1, ino: 1, uid: 1 },
  };
  await json(join(directory, 'request.json'), request);
  await put(join(directory, 'continuation.md'), continuation);
  await json(join(directory, 'ack.json'), {
    requestDigest: sha256(canonical(request)),
    turn: 'original-turn',
  });
  return { root, id, directory, request, work: { id, digest: sha256(canonical(request)) } };
}

test('a linked recheck preview and execution retain the exact AI work identity', async (t) => {
  const f = await setup(t),
    preview = await previewReviewExecution(
      f.root,
      'change',
      undefined,
      undefined,
      undefined,
      f.work,
    );
  assert.deepEqual(preview.work, f.work);
  assert.notEqual(preview.digest, preview.boundDigest);
  const manager = reviewExecutions(f.root);
  t.after(() => manager.stop());
  const id = randomUUID();
  await manager.start('change', {
    id,
    claim: preview.plan.claim,
    expectedDigest: preview.digest,
    allowExternal: false,
    work: f.work,
  });
  const record = await manager.wait('change', id);
  assert.deepEqual(record.request.input.work, f.work);
  assert.equal(record.receiptAvailable, true);
});

test('work and candidate are orthogonal, rechecks preserve target identity and operation receipts cannot be relabelled', async (t) => {
  const f = await setup(t);
  const bytes = await readFile(join(f.root, 'src/input.txt'));
  await put(join(f.root, 'artifacts/result.txt'), 'built result');
  const registered = await saveCandidate(f.root, 'change', {
    version: 1,
    id: randomUUID(),
    title: 'Exact result',
    producer: {
      kind: 'external',
      identity: 'fixture-builder',
      description: 'Explicit source result',
    },
    components: [
      {
        id: 'web',
        title: 'Web',
        build: {
          identity: 'build-a',
          inputs: [
            {
              source: 'main',
              scope: 'source',
              files: [{ path: 'src/input.txt', sha256: sha256(bytes) }],
            },
          ],
          configuration: [],
          records: ['result'],
        },
        artifacts: ['web'],
        dependsOn: [],
      },
    ],
    originals: [
      { id: 'result', path: 'artifacts/result.txt', description: 'Original result bytes' },
    ],
    artifacts: [{ id: 'web', kind: 'local', original: 'result' }],
    entries: [],
    limitations: [],
  });
  const candidate = { id: registered.id, digest: registered.digest };
  const preview = await previewReviewExecution(
    f.root,
    'change',
    undefined,
    undefined,
    undefined,
    f.work,
    candidate,
  );
  assert.deepEqual(preview.work, f.work);
  assert.deepEqual(preview.candidate, candidate);
  const run = cli(
    f.root,
    'verify',
    'change',
    '--run',
    '--work',
    f.id,
    '--candidate',
    JSON.stringify(candidate),
  );
  assert.equal(run.status, 0, run.err);
  const service = reviewExecutions(f.root);
  t.after(() => service.stop());
  const record = await service.inspect('change', run.out.execution);
  assert.deepEqual(record.request.input.work, f.work);
  assert.deepEqual(record.request.input.candidate, candidate);
  assert.equal(record.receiptAvailable, true);
  const proof = await inspectReceiptArtifacts(f.root, 'change', run.out.receipt, run.out.execution);
  assert.deepEqual(proof.candidate.selection, candidate);
  const original = { receipt: run.out.receipt, claim: 'local', digest: proof.receiptDigest };
  const recheck = await previewReviewExecution(
    f.root,
    'change',
    undefined,
    undefined,
    original,
    f.work,
  );
  assert.deepEqual(recheck.candidate, candidate);
  const input = {
    id: randomUUID(),
    claim: recheck.plan.claim,
    expectedDigest: recheck.digest,
    allowExternal: false,
    work: f.work,
    verification: original,
  };
  await assert.rejects(service.start('change', input), /exact candidate selection/);
  assert.equal(await readFile(join(f.root, 'invocations.txt'), 'utf8'), 'run\n');
  await service.start('change', { ...input, candidate });
  const second = await service.wait('change', input.id);
  assert.equal(second.receiptAvailable, true);
  assert.deepEqual(second.request.input.candidate, candidate);
  const proofB = await inspectReceiptArtifacts(f.root, 'change', second.receipt, input.id);
  assert.deepEqual(proofB.candidate.selection, candidate);
  const receiptPath = join(f.root, second.receipt);
  const changed = JSON.parse(await readFile(receiptPath, 'utf8'));
  changed.candidate.selection.digest = 'f'.repeat(64);
  await json(receiptPath, changed);
  assert.equal((await service.inspect('change', input.id)).receiptAvailable, false);
  await assert.rejects(
    inspectReceiptArtifacts(f.root, 'change', second.receipt, input.id),
    /does not bind/,
  );
});

test('CLI checks explicitly link to their work and results select that attempt without selecting unrelated newer runs', async (t) => {
  const f = await setup(t);
  const run = cli(f.root, 'verify', 'change', '--run', '--work', f.id);
  assert.equal(run.status, 0, run.err);
  assert.deepEqual(run.out.work, f.work);
  const execution = await reviewExecutions(f.root).inspect('change', run.out.execution);
  assert.deepEqual(execution.request.input.work, f.work);
  assert.equal(execution.receipt, run.out.receipt);
  const unlinked = await verify(await openWorkspace(f.root), 'change');
  const result = await reviewResults(f.root, 'change', { work: f.id });
  assert.equal(result.selection.execution, run.out.execution);
  assert.equal(result.selection.receipt, run.out.receipt);
  assert.notEqual(result.selection.receipt, unlinked.receipt);
  assert.equal(result.selection.claimSource, 'work');
  assert.equal(result.workChecks.automatic, true);
  assert.equal(result.delivery.receipt.verdict.decision, 'supported');
  assert.equal(await readFile(join(f.root, 'invocations.txt'), 'utf8'), 'run\nrun\n');
});

test('a later linked failure is selected over an earlier pass, while an explicitly selected older attempt stays selected', async (t) => {
  const f = await setup(t);
  const first = await verifyFromWork(f.root, 'change', f.id);
  await put(join(f.root, 'src/input.txt'), 'fail');
  const second = await verifyFromWork(f.root, 'change', f.id);
  const result = await reviewResults(f.root, 'change', { work: f.id });
  assert.equal(result.selection.execution, second.execution);
  assert.equal(result.delivery.receipt.verdict.decision, 'failed');
  assert.equal(result.workChecks.records.length, 2);
  const older = await reviewResults(f.root, 'change', { work: f.id, execution: first.execution });
  assert.equal(older.selection.execution, first.execution);
  assert.equal(older.workChecks.automatic, false);
  assert.equal(older.delivery.receipt.verdict.applicability, 'stale');
});

test('a newer unfinished attempt never falls back to the older passing receipt', async (t) => {
  const f = await setup(t),
    first = await verifyFromWork(f.root, 'change', f.id);
  const execution = await reviewExecutions(f.root).inspect('change', first.execution),
    later = randomUUID();
  await json(join(f.root, '.clinx/review-operations/change', later, 'request.json'), {
    ...execution.request,
    input: { ...execution.request.input, id: later },
    runId: randomUUID(),
    createdAt: new Date(Date.parse(execution.request.createdAt) + 1000).toISOString(),
  });
  const result = await reviewResults(f.root, 'change', { work: f.id });
  assert.equal(result.selection.execution, later);
  assert.equal(result.execution.state, 'unknown');
  assert.equal(result.receiptDetails, null);
  assert.equal(result.delivery.receipt.verdict, null);
  assert.notEqual(result.selection.receipt, first.receipt);
});

test('incomplete, mismatched and ambiguously ordered associated histories require explicit selection', async (t) => {
  const f = await setup(t),
    first = await verifyFromWork(f.root, 'change', f.id);
  const service = reviewExecutions(f.root),
    execution = await service.inspect('change', first.execution),
    later = randomUUID();
  const path = join(f.root, '.clinx/review-operations/change', later, 'request.json');
  const request = {
    ...execution.request,
    input: { ...execution.request.input, id: later },
    runId: randomUUID(),
  };
  await json(path, request);
  let result = await reviewResults(f.root, 'change', { work: f.id });
  assert.equal(result.selection.receipt, null);
  assert.match(result.workChecks.issue, /ambiguous/);
  await json(path, {
    ...request,
    input: { ...request.input, work: { id: f.id, digest: 'f'.repeat(64) } },
  });
  result = await reviewResults(f.root, 'change', { work: f.id });
  assert.equal(result.selection.receipt, null);
  assert.match(result.workChecks.issue, /incomplete|inconsistent/);
  await put(path, '{damaged');
  result = await reviewResults(f.root, 'change', { work: f.id });
  assert.equal(result.selection.receipt, null);
  assert.match(result.workChecks.issue, /incomplete|inconsistent/);
  const explicit = await reviewResults(f.root, 'change', {
    work: f.id,
    execution: first.execution,
  });
  assert.equal(explicit.selection.execution, first.execution);
  assert.ok(explicit.receiptDetails);
});

test('changed task, unconfirmed work and damaged context reject commands before execution', async (t) => {
  const f = await setup(t);
  const misuse = cli(f.root, 'verify', 'change', '--work', f.id);
  assert.equal(misuse.status, 3);
  assert.equal(JSON.parse(misuse.err).code, 'USAGE');
  await json(join(f.root, 'clinx/tasks/change/contract.json'), {
    ...contract(),
    outcome: 'A changed outcome',
  });
  await assert.rejects(verifyFromWork(f.root, 'change', f.id), /agreement changed/);
  await json(join(f.root, 'clinx/tasks/change/contract.json'), contract());
  await rm(join(f.directory, 'ack.json'));
  await assert.rejects(verifyFromWork(f.root, 'change', f.id), /confirmed native turn/);
  await json(join(f.directory, 'ack.json'), {
    requestDigest: f.work.digest,
    turn: 'original-turn',
  });
  await put(join(f.directory, 'continuation.md'), 'changed original');
  await assert.rejects(verifyFromWork(f.root, 'change', f.id), /context cannot be verified/);
  assert.ok(!(await readdir(f.root)).includes('invocations.txt'));
});

test('history changing during a read withdraws an automatically selected assessment', async (t) => {
  const f = await setup(t);
  await verifyFromWork(f.root, 'change', f.id);
  const service = reviewExecutions(f.root);
  let reads = 0;
  const result = await reviewResults(
    f.root,
    'change',
    { work: f.id },
    {
      executions: {
        inspect: service.inspect,
        async list(task) {
          const index = await service.list(task);
          if (++reads > 1) index.truncated = true;
          return index;
        },
      },
    },
  );
  assert.equal(result.receiptDetails, null);
  assert.equal(result.delivery.receipt.verdict, null);
  assert.match(result.workChecks.issue, /history changed/);
});

test('an indexed attempt replaced with an unrelated work request cannot lend its result to this work', async (t) => {
  const f = await setup(t);
  await verifyFromWork(f.root, 'change', f.id);
  const service = reviewExecutions(f.root);
  const result = await reviewResults(
    f.root,
    'change',
    { work: f.id },
    {
      executions: {
        list: service.list,
        async inspect(task, id) {
          const record = await service.inspect(task, id);
          record.request.input.work = { id: randomUUID(), digest: 'e'.repeat(64) };
          return record;
        },
      },
    },
  );
  assert.equal(result.execution, null);
  assert.equal(result.receiptDetails, null);
  assert.equal(result.delivery.receipt.verdict, null);
  assert.ok(result.issues.some((issue) => /no longer matches/.test(issue.message)));
});

test('work verification permits progress on the same branch but rejects a different checkout before executing', async (t) => {
  const { execFileSync } = await import('node:child_process');
  const f = await setup(t);
  const git = (...args) => execFileSync('git', args, { cwd: f.root, encoding: 'utf8' });
  git('init', '--initial-branch=work');
  git('add', 'src/input.txt');
  git(
    '-c',
    'user.name=Original fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '-m',
    'Initial',
  );
  const request = { ...f.request, checkout: await hostCheckout(f.root) };
  assert.equal(request.checkout.state, 'observed');
  await json(join(f.directory, 'request.json'), request);
  await json(join(f.directory, 'ack.json'), {
    requestDigest: sha256(canonical(request)),
    turn: 'original-turn',
  });
  await put(join(f.root, 'src/input.txt'), 'same branch progress');
  git('add', 'src/input.txt');
  git(
    '-c',
    'user.name=Original fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '-m',
    'Progress',
  );
  const run = await verifyFromWork(f.root, 'change', f.id);
  assert.equal(run.verdict.decision, 'supported');
  git('checkout', '-b', 'different');
  await assert.rejects(verifyFromWork(f.root, 'change', f.id), /checkout changed/);
  assert.equal(await readFile(join(f.root, 'invocations.txt'), 'utf8'), 'run\n');
});

test('an unavailable current checkout reports a recoverable read failure without executing checks or changing the observed baseline', async (t) => {
  const { execFileSync } = await import('node:child_process');
  const f = await setup(t);
  const executable = execFileSync('/bin/sh', ['-c', 'command -v git'], {
    encoding: 'utf8',
  }).trim();
  const git = (...args) => execFileSync(executable, args, { cwd: f.root, encoding: 'utf8' });
  git('init', '--template=', '--initial-branch=work');
  git('add', 'src/input.txt');
  git(
    '-c',
    'user.name=Original fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'commit.gpgSign=false',
    'commit',
    '-m',
    'Original baseline',
  );
  const request = { ...f.request, checkout: await hostCheckout(f.root) };
  assert.equal(request.checkout.state, 'observed');
  const requestPath = join(f.directory, 'request.json'),
    ackPath = join(f.directory, 'ack.json');
  await json(requestPath, request);
  await json(ackPath, {
    requestDigest: sha256(canonical(request)),
    turn: 'original-turn',
  });
  const before = [await readFile(requestPath, 'utf8'), await readFile(ackPath, 'utf8')];
  const previous = process.env.PATH;
  const proxy = join(f.root, 'read-proxy');
  await put(
    join(proxy, 'git'),
    `#!${process.execPath}
const fs=require('node:fs'),args=process.argv.slice(2),marker=__dirname+'/timeout-once';
if(args.includes('--absolute-git-dir')&&!fs.existsSync(marker)){fs.writeFileSync(marker,'attempted');setTimeout(()=>{},30000);return;}
const result=require('node:child_process').spawnSync(${JSON.stringify(executable)},args,{encoding:'buffer'});
if(result.stdout)process.stdout.write(result.stdout);if(result.stderr)process.stderr.write(result.stderr);process.exit(result.status??1);
`,
  );
  await chmod(join(proxy, 'git'), 0o700);
  try {
    process.env.PATH = '';
    await assert.rejects(verifyFromWork(f.root, 'change', f.id), (error) => {
      assert.equal(error.code, 'WORK_VERIFICATION_GIT_UNAVAILABLE');
      assert.match(error.message, /reader could not be started.*checks were not started/);
      assert.match(error.hint, /retry this read/i);
      assert.doesNotMatch(error.message, /checkout changed/);
      return true;
    });
    assert.ok(!(await readdir(f.root)).includes('invocations.txt'));
    process.env.PATH = proxy + ':' + (previous ?? '');
    await assert.rejects(verifyFromWork(f.root, 'change', f.id), (error) => {
      assert.equal(error.code, 'WORK_VERIFICATION_RETRY_READ');
      assert.match(error.message, /exceeded its time limit.*checks were not started/);
      assert.match(error.hint, /retry this read/i);
      assert.doesNotMatch(error.message, /checkout changed/);
      return true;
    });
    assert.ok(!(await readdir(f.root)).includes('invocations.txt'));
    assert.ok(!(await readdir(join(f.root, '.clinx'))).includes('review-operations'));
    assert.deepEqual(
      [await readFile(requestPath, 'utf8'), await readFile(ackPath, 'utf8')],
      before,
    );
  } finally {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
  }
  const run = await verifyFromWork(f.root, 'change', f.id);
  assert.equal(run.verdict.decision, 'supported');
  assert.deepEqual(await hostCheckout(f.root), request.checkout);
  assert.equal(await readFile(join(f.root, 'invocations.txt'), 'utf8'), 'run\n');
});

test('CLI interruption retains an interrupted linked attempt and does not report a pass', async (t) => {
  const { spawn } = await import('node:child_process');
  const { once } = await import('node:events');
  const { bin } = await import('./helpers.mjs');
  const f = await setup(t),
    configPath = join(f.root, 'clinx.config.json');
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  config.checks[0].command = [
    process.execPath,
    '-e',
    "require('fs').writeFileSync('started.txt','started');setTimeout(()=>{},10000)",
  ];
  await json(configPath, config);
  const child = spawn(
    process.execPath,
    [bin, '--root', f.root, 'verify', 'change', '--run', '--work', f.id, '--json'],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });
  let output = '',
    errors = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    errors += chunk;
  });
  const closed = once(child, 'exit');
  let started = false;
  for (let i = 0; i < 500; i++) {
    try {
      await readFile(join(f.root, 'started.txt'));
      started = true;
      break;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(started, errors);
  child.kill('SIGTERM');
  const [code, signal] = await closed;
  assert.equal(signal, null);
  assert.equal(code, 2, output + errors);
  const result = JSON.parse(output);
  const receipt = JSON.parse(await readFile(join(f.root, result.receipt), 'utf8'));
  assert.equal(receipt.checks[0].execution, 'interrupted');
  const review = await reviewResults(f.root, 'change', { work: f.id });
  assert.equal(review.selection.execution, result.execution);
  assert.notEqual(review.delivery.receipt.verdict.decision, 'supported');
});
