import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, rename, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { cli, fixture, put, json, contract, bin } from './helpers.mjs';
import { addFeedback, updateFeedback, listFeedback } from '../dist/feedback.js';
import { sha256 } from '../dist/files.js';
import { delivery } from '../dist/delivery.js';
import { renderDeliveryHtml } from '../dist/delivery-view.js';

const report = () => ({
  id: 'consumer-error',
  title: 'Consumer sees the wrong result',
  reportedAt: '2026-01-01T00:00:00.000Z',
  reporter: 'Synthetic reviewer',
  target: { identity: 'isolated consumer', revision: 'test-build' },
  expected: 'The consumer sees the saved value',
  actual: 'The consumer shows an old value',
  steps: ['Save a value', 'Reload the consumer'],
  references: [],
});
const update = (expectedSequence, state = 'investigating') => ({
  expectedSequence,
  state,
  actor: 'Synthetic maintainer',
  summary: 'Inspect the consumer boundary',
  next: 'Reproduce against the stated target',
  references: [],
});
const writeInput = async (dir, name, value) => {
  const path = join(dir, name);
  await json(path, value);
  return path;
};
const eventPath = (dir, sequence) =>
  join(dir, `.clinx/feedback/change/consumer-error/${String(sequence).padStart(8, '0')}.json`);

test('feedback retains an original task and deduplicates only the identical report', async () => {
  const dir = await fixture();
  const value = report();
  const added = await addFeedback(dir, 'change', value);
  assert.equal(added.sequence, 1);
  assert.equal(added.alreadyRecorded, false);
  const before = await readFile(eventPath(dir, 1));
  const repeated = await addFeedback(dir, 'change', value);
  assert.equal(repeated.alreadyRecorded, true);
  await assert.rejects(
    addFeedback(dir, 'change', { ...value, actual: 'Different report' }),
    /already exists/,
  );
  assert.deepEqual(await readFile(eventPath(dir, 1)), before);
  const listed = await listFeedback(dir, 'change', 'consumer-error');
  assert.equal(listed.recordedState, 'open');
  assert.equal(listed.localBinding, 'matches');
  assert.equal(listed.reviewRequired, true);
  assert.equal(listed.reportBasis, 'not-specified');
  assert.equal(listed.events.length, 1);
  const restored = cli(dir, 'context', 'change');
  assert.equal(restored.out.feedback.records[0].report.actual, value.actual);
  const view = cli(dir, 'delivery', 'change');
  assert.equal(view.out.feedback, undefined);
  assert.equal(view.out.delivery.feedback.records[0].recordedState, 'open');
  assert.ok(view.out.delivery.next.some((n) => n.kind === 'feedback'));
  assert.ok(!(await readdir(join(dir, '.clinx'))).includes('runs'));
});

test('updates append history, preserve original meaning and support safe immediate retries', async () => {
  const dir = await fixture();
  await addFeedback(dir, 'change', report());
  const first = await readFile(eventPath(dir, 1));
  const input = update(1);
  const appended = await updateFeedback(dir, 'change', 'consumer-error', input);
  assert.equal(appended.sequence, 2);
  assert.deepEqual(await readFile(eventPath(dir, 1)), first);
  assert.equal(
    (await updateFeedback(dir, 'change', 'consumer-error', input)).alreadyRecorded,
    true,
  );
  await assert.rejects(
    updateFeedback(dir, 'change', 'consumer-error', { ...input, summary: 'Conflicting work' }),
    /changed since/,
  );
  await assert.rejects(
    updateFeedback(dir, 'change', 'consumer-error', { ...update(2), next: null }),
    /concrete next/,
  );
  assert.equal((await listFeedback(dir, 'change', 'consumer-error')).latest.sequence, 2);
});

test('feedback target context round-trips without losing retry identity or promoting recorded state', async () => {
  const dir = await fixture(),
    value = report();
  value.target.environment = 'Device <lab>\u001b[2J';
  value.target.dataIdentity = 'fixture & version-2';
  await addFeedback(dir, 'change', value);
  assert.equal((await addFeedback(dir, 'change', value)).alreadyRecorded, true);
  const original = await readFile(eventPath(dir, 1));
  for (const key of ['environment', 'dataIdentity']) {
    await assert.rejects(
      addFeedback(dir, 'change', {
        ...value,
        target: { ...value.target, [key]: 'changed' },
      }),
      /already exists/,
    );
    for (const invalid of ['', ' ', null, 42]) {
      await assert.rejects(
        addFeedback(dir, 'change', {
          ...value,
          id: 'invalid-context',
          target: { ...value.target, [key]: invalid },
        }),
      );
    }
  }
  assert.deepEqual(await readFile(eventPath(dir, 1)), original);
  const history = await listFeedback(dir, 'change', value.id);
  assert.deepEqual(history.report.target, value.target);
  assert.equal(history.recordedState, 'open');
  assert.equal(history.reviewRequired, true);
  const jsonView = cli(dir, 'feedback', 'list', 'change', '--record', value.id);
  assert.deepEqual(jsonView.out.report.target, value.target);
  const text = spawnSync(
    process.execPath,
    [bin, '--root', dir, 'feedback', 'list', 'change', '--record', value.id],
    { encoding: 'utf8' },
  );
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /Observed environment: Device <lab>/);
  assert.match(text.stdout, /Observed data identity: fixture & version-2/);
  assert.doesNotMatch(text.stdout, /\u001b/);
  const snapshot = (await delivery(dir, 'change')).delivery;
  assert.equal(snapshot.receipt.verdict, null);
  for (const locale of ['en', 'zh-CN']) {
    const html = renderDeliveryHtml(snapshot, locale);
    assert.match(html, /Device &lt;lab&gt;/);
    assert.match(html, /fixture &amp; version-2/);
    assert.doesNotMatch(html, /Device <lab>|\u001b/);
  }
});

test('a passing check never automatically closes feedback and a recorded resolution needs current passing evidence', async () => {
  const dir = await fixture();
  await addFeedback(dir, 'change', report());
  const run = cli(dir, 'verify', 'change', '--run');
  assert.equal(run.status, 0, run.err);
  assert.equal((await listFeedback(dir, 'change', 'consumer-error')).recordedState, 'open');
  await assert.rejects(
    updateFeedback(dir, 'change', 'consumer-error', { ...update(1, 'resolved'), next: null }),
    /requires verification references/,
  );
  const input = {
    ...update(1, 'resolved'),
    summary: 'Reviewed the repaired behavior against its acceptance',
    next: null,
    references: [{ kind: 'receipt', path: run.out.receipt }],
  };
  assert.equal((await updateFeedback(dir, 'change', 'consumer-error', input)).sequence, 2);
  let listed = await listFeedback(dir, 'change', 'consumer-error');
  assert.equal(listed.recordedState, 'resolved');
  assert.equal(listed.references[0].supportsResolution, true);
  assert.equal(listed.reviewRequired, false);
  await put(join(dir, 'src/input.txt'), 'new revision');
  listed = await listFeedback(dir, 'change', 'consumer-error');
  assert.equal(listed.recordedState, 'resolved');
  assert.equal(listed.localBinding, 'changed');
  assert.equal(listed.reviewRequired, true);
  assert.equal(listed.references[0].supportsResolution, false);
  await assert.rejects(
    updateFeedback(dir, 'change', 'consumer-error', { ...input, expectedSequence: 2 }),
    /not a current passing/,
  );
  await updateFeedback(dir, 'change', 'consumer-error', {
    ...update(2, 'open'),
    summary: 'Reopen after the consumer reproduces the failure',
  });
  assert.equal((await listFeedback(dir, 'change', 'consumer-error')).recordedState, 'open');
});

test('resolution checks the selected receipt claim and preserves external obligations', async () => {
  const dir = await fixture();
  const task = contract();
  task.claims.push('other', 'product');
  task.obligations[0].claims.push('other', 'product');
  task.obligations.push({
    id: 'real-consumer',
    description: 'Actual consumer',
    claims: ['product'],
    external: 'Observe the real target',
  });
  await json(join(dir, 'clinx/tasks/change/contract.json'), task);
  await addFeedback(dir, 'change', report());
  const other = cli(dir, 'verify', 'change', '--claim', 'other', '--run');
  assert.equal(other.status, 0);
  await updateFeedback(dir, 'change', 'consumer-error', {
    ...update(1, 'resolved'),
    next: null,
    references: [{ kind: 'receipt', path: other.out.receipt }],
  });
  const product = cli(dir, 'verify', 'change', '--claim', 'product', '--run');
  assert.equal(product.status, 2);
  await assert.rejects(
    updateFeedback(dir, 'change', 'consumer-error', {
      ...update(2, 'resolved'),
      next: null,
      references: [{ kind: 'receipt', path: product.out.receipt }],
    }),
    /not a current passing/,
  );
  assert.equal(
    cli(dir, 'reconcile', 'change', '--claim', 'product', '--receipt', product.out.receipt).out
      .verdict.decision,
    'unresolved',
  );
});

test('failed and malformed checks cannot resolve a report', async () => {
  for (const command of [
    [process.execPath, '-e', 'process.exit(1)'],
    [process.execPath, '-e', 'process.stdout.write("not junit")'],
  ]) {
    const dir = await fixture((c) => {
      c.checks[0].command = command;
    });
    await addFeedback(dir, 'change', report());
    const run = cli(dir, 'verify', 'change', '--run');
    assert.notEqual(run.status, 0);
    await assert.rejects(
      updateFeedback(dir, 'change', 'consumer-error', {
        ...update(1, 'resolved'),
        next: null,
        references: [{ kind: 'receipt', path: run.out.receipt }],
      }),
      /not a current passing/,
    );
    assert.equal((await listFeedback(dir, 'change', 'consumer-error')).latest.sequence, 1);
  }
});

test('native observer references retain artifacts and cannot turn a failed or tampered assertion into resolution', async () => {
  const dir = await fixture();
  await addFeedback(dir, 'change', report());
  await put(join(dir, 'observation.txt'), 'Actual synthetic device report');
  const input = {
    obligations: ['behavior'],
    observedAt: '2026-01-01T00:00:00.000Z',
    observer: 'Synthetic device observer',
    method: 'tool',
    target: { identity: 'synthetic consumer', revision: 'test-build' },
    outcome: 'fail',
    summary: 'Consumer failure',
    artifacts: [{ path: 'observation.txt', description: 'Native output' }],
  };
  const failed = cli(
    dir,
    'evidence',
    'attach',
    'change',
    '--file',
    await writeInput(dir, 'observation.json', input),
  );
  assert.equal(failed.status, 0, failed.err);
  const resolve = (id) => ({
    ...update(1, 'resolved'),
    next: null,
    references: [{ kind: 'observation', id }],
  });
  await assert.rejects(
    updateFeedback(dir, 'change', 'consumer-error', resolve(failed.out.record.id)),
    /not a current passing/,
  );
  const passed = cli(
    dir,
    'evidence',
    'attach',
    'change',
    '--file',
    await writeInput(dir, 'observation.json', {
      ...input,
      outcome: 'pass',
      summary: 'Consumer behavior observed',
    }),
  );
  assert.equal(passed.status, 0);
  await updateFeedback(dir, 'change', 'consumer-error', resolve(passed.out.record.id));
  const artifact = join(
    dir,
    `.clinx/evidence/change/${passed.out.record.id}/${passed.out.record.artifacts[0].path}`,
  );
  await put(artifact, 'Changed report');
  const listed = await listFeedback(dir, 'change', 'consumer-error');
  assert.equal(listed.reviewRequired, true);
  assert.equal(listed.references[0].supportsResolution, false);
  assert.match(listed.references[0].reason, /invalid/);
});

test('late feedback identifies its reported basis independently of capture-time inputs', async () => {
  const dir = await fixture();
  const current = cli(dir, 'context', 'change').out.taskDigest;
  await assert.rejects(
    addFeedback(dir, 'change', { ...report(), scenario: 'retired' }),
    /Unknown feedback scenario/,
  );
  await assert.rejects(
    addFeedback(dir, 'change', { ...report(), scenario: 'retired', observedTaskDigest: current }),
    /Unknown feedback scenario/,
  );
  await addFeedback(dir, 'change', {
    ...report(),
    scenario: 'retired',
    observedTaskDigest: 'f'.repeat(64),
  });
  const listed = await listFeedback(dir, 'change', 'consumer-error');
  assert.equal(listed.reportBasis, 'different-from-capture');
  assert.equal(listed.localBinding, 'matches');
});

test('configuration and source loss do not hide readable feedback history', async () => {
  const dir = await fixture();
  await addFeedback(dir, 'change', report());
  await rename(join(dir, 'clinx.config.json'), join(dir, 'config.saved.json'));
  const listed = cli(dir, 'feedback', 'list', 'change', '--record', 'consumer-error');
  assert.equal(listed.status, 0, listed.err);
  assert.equal(listed.out.localBinding, 'unknown');
  assert.equal(listed.out.report.actual, report().actual);
  assert.ok(listed.out.issues.length);
  assert.equal(cli(dir, 'feedback', 'list', 'change').out.records.length, 1);
});

test('history corruption, missing events and interrupted writes are visible; no silent fallback or overwrite', async () => {
  const dir = await fixture();
  await addFeedback(dir, 'change', report());
  await updateFeedback(dir, 'change', 'consumer-error', update(1));
  const first = JSON.parse(await readFile(eventPath(dir, 1)));
  first.event.report.actual = 'Edited report';
  await json(eventPath(dir, 1), first);
  assert.equal(cli(dir, 'feedback', 'list', 'change', '--record', 'consumer-error').status, 3);
  await assert.rejects(
    updateFeedback(dir, 'change', 'consumer-error', update(2)),
    /digest mismatch/,
  );
  await put(eventPath(dir, 2), '{"secret":"do-not-echo"');
  const index = cli(dir, 'feedback', 'list', 'change');
  assert.equal(index.out.records.length, 0);
  assert.ok(index.out.issues.length);
  assert.doesNotMatch(JSON.stringify(index.out), /do-not-echo/);
  assert.ok(cli(dir, 'context', 'change').out.feedback.issues.length);
  const missing = await fixture();
  await addFeedback(missing, 'change', report());
  await rename(eventPath(missing, 1), eventPath(missing, 2));
  assert.equal(cli(missing, 'feedback', 'list', 'change', '--record', 'consumer-error').status, 3);
  const partial = await fixture();
  await put(
    join(partial, '.clinx/feedback/change/consumer-error/.clinx-write-interrupted.tmp'),
    'incomplete',
  );
  await assert.rejects(addFeedback(partial, 'change', report()), /Unexpected feedback file/);
});

test('feedback rejects path escapes, symlinked references, future reports and oversized events', async () => {
  const dir = await fixture();
  await assert.rejects(addFeedback(dir, 'change', { ...report(), id: '../escape' }));
  await assert.rejects(
    addFeedback(dir, 'change', { ...report(), reportedAt: '9999-01-01T00:00:00.000Z' }),
    /future/,
  );
  await assert.rejects(
    addFeedback(dir, 'change', {
      ...report(),
      references: [{ kind: 'receipt', path: '../escape.json' }],
    }),
    /escapes/,
  );
  const run = cli(dir, 'verify', 'change', '--run');
  await symlink(join(dir, run.out.receipt), join(dir, 'alias.json'));
  await assert.rejects(
    addFeedback(dir, 'change', {
      ...report(),
      references: [{ kind: 'receipt', path: 'alias.json' }],
    }),
    /Symlink/,
  );
  await assert.rejects(
    addFeedback(dir, 'change', { ...report(), steps: Array(12).fill('x'.repeat(16384)) }),
    /64 KiB/,
  );
  await addFeedback(dir, 'change', report());
  assert.equal((await listFeedback(dir, 'change', 'consumer-error')).latest.sequence, 1);
});

test('concurrent updates preserve exactly one winner and leave the rejected work inspectable to its caller', async () => {
  const dir = await fixture();
  await addFeedback(dir, 'change', report());
  const files = [];
  for (const actor of ['one', 'two'])
    files.push(
      await writeInput(dir, `${actor}.json`, { ...update(1), actor, summary: `Work by ${actor}` }),
    );
  const run = (file) =>
    new Promise((resolve, reject) => {
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      const p = spawn(
        process.execPath,
        [
          bin,
          '--root',
          dir,
          'feedback',
          'update',
          'change',
          '--record',
          'consumer-error',
          '--file',
          file,
          '--json',
        ],
        { env, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let stdout = '',
        stderr = '';
      p.stdout.on('data', (c) => (stdout += c));
      p.stderr.on('data', (c) => (stderr += c));
      p.on('error', reject);
      p.on('exit', (code) => resolve({ code, stdout, stderr }));
    });
  const results = await Promise.all(files.map(run));
  assert.deepEqual(results.map((r) => r.code).sort(), [0, 3]);
  const listed = await listFeedback(dir, 'change', 'consumer-error');
  assert.equal(listed.events.length, 2);
  assert.equal(listed.integrity, 'consistent');
});

test('feedback text and HTML preserve the problem without executing control text', async () => {
  const dir = await fixture();
  await addFeedback(dir, 'change', {
    ...report(),
    title: 'Report <script>alert(1)</script>\u001b[2J',
  });
  const view = cli(
    dir,
    'delivery',
    'change',
    '--to',
    join(dir, 'feedback.html'),
    '--locale',
    'zh-CN',
  );
  assert.equal(view.status, 0, view.err);
  const html = await readFile(view.out.exported, 'utf8');
  assert.match(html, /消费者反馈/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>alert|\u001b/);
  const human = spawnSync(
    process.execPath,
    [bin, '--root', dir, 'feedback', 'list', 'change', '--record', 'consumer-error'],
    { encoding: 'utf8' },
  );
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /Actual: The consumer shows an old value/);
  assert.doesNotMatch(human.stdout, /\u001b/);
  assert.equal(
    cli(
      dir,
      'feedback',
      'update',
      'change',
      '--file',
      await writeInput(dir, 'update.json', update(1)),
    ).status,
    3,
  );
  assert.equal(cli(dir, 'feedback', 'list', 'change', '--run').status, 3);
});

test('bounded discovery reports truncation and retains direct access to a known report', async () => {
  const dir = await fixture();
  for (let index = 0; index < 65; index++)
    await addFeedback(dir, 'change', {
      ...report(),
      id: `report-${String(index).padStart(3, '0')}`,
    });
  const index = await listFeedback(dir, 'change');
  assert.equal(index.records.length, 64);
  assert.equal(index.truncated, true);
  const selected = await listFeedback(dir, 'change', 'report-064');
  assert.equal(selected.report.id, 'report-064');
  assert.equal(selected.integrity, 'consistent');
});

test('event limits stop appends without discarding the existing history', async () => {
  const dir = await fixture();
  await addFeedback(dir, 'change', report());
  const first = JSON.parse(await readFile(eventPath(dir, 1)));
  let previous = sha256(await readFile(eventPath(dir, 1)));
  for (let sequence = 2; sequence <= 256; sequence++) {
    const event = {
      ...first,
      sequence,
      previousDigest: previous,
      event: { kind: 'update', update: update(sequence - 1) },
    };
    await json(eventPath(dir, sequence), event);
    previous = sha256(await readFile(eventPath(dir, sequence)));
  }
  const history = await listFeedback(dir, 'change', 'consumer-error');
  assert.equal(history.latest.sequence, 256);
  await assert.rejects(
    updateFeedback(dir, 'change', 'consumer-error', update(256)),
    /256-event limit/,
  );
  assert.equal((await readdir(join(dir, '.clinx/feedback/change/consumer-error'))).length, 256);
});

test('inspected receipt digests reject replacement before report publication and preserve exact retries', async () => {
  const dir = await fixture(),
    run = cli(dir, 'verify', 'change', '--run');
  const bytes = await readFile(join(dir, run.out.receipt));
  const reference = { kind: 'receipt', path: run.out.receipt, sha256: sha256(bytes) };
  const input = { ...report(), references: [reference] };
  await put(join(dir, run.out.receipt), Buffer.concat([bytes, Buffer.from('\n')]));
  await assert.rejects(addFeedback(dir, 'change', input), /changed since inspection/);
  assert.ok(!(await readdir(join(dir, '.clinx'))).includes('feedback'));
  await put(join(dir, run.out.receipt), bytes);
  const saved = await addFeedback(dir, 'change', input);
  assert.equal(saved.record.links[0].sha256, reference.sha256);
  await put(join(dir, run.out.receipt), Buffer.concat([bytes, Buffer.from('\n')]));
  assert.equal((await addFeedback(dir, 'change', input)).alreadyRecorded, true);
  const history = await listFeedback(dir, 'change', 'consumer-error');
  assert.equal(history.latest.sequence, 1);
  assert.equal(history.reviewRequired, true);
  assert.match(history.references[0].reason, /changed since inspection/);
});

test('pinned references cannot duplicate a location or certify different captured bytes', async () => {
  const { validateFeedbackEvent } = await import('../dist/feedback-store.js');
  const dir = await fixture(),
    run = cli(dir, 'verify', 'change', '--run');
  const reference = {
    kind: 'receipt',
    path: run.out.receipt,
    sha256: sha256(await readFile(join(dir, run.out.receipt))),
  };
  await assert.rejects(
    addFeedback(dir, 'change', {
      ...report(),
      references: [reference, { kind: 'receipt', path: reference.path }],
    }),
    /Duplicate/,
  );
  const saved = await addFeedback(dir, 'change', { ...report(), references: [reference] });
  const changed = structuredClone(saved.record);
  changed.links[0].sha256 = '0'.repeat(64);
  assert.throws(
    () => validateFeedbackEvent(changed, 'change', 'consumer-error', 1),
    /inspected reference digest/,
  );
  await assert.rejects(
    updateFeedback(dir, 'change', 'consumer-error', {
      ...update(1, 'resolved'),
      next: null,
      references: [{ ...reference, sha256: '0'.repeat(64) }],
    }),
    /changed since inspection/,
  );
  assert.equal((await listFeedback(dir, 'change', 'consumer-error')).latest.sequence, 1);
  await updateFeedback(dir, 'change', 'consumer-error', {
    ...update(1, 'resolved'),
    next: null,
    references: [reference],
  });
  assert.equal((await listFeedback(dir, 'change', 'consumer-error')).recordedState, 'resolved');
});

test('observation reference pins bind original record bytes without promoting an assertion', async () => {
  const dir = await fixture();
  await put(join(dir, 'observation.txt'), 'Original local observation');
  const input = {
    obligations: ['behavior'],
    observedAt: '2026-01-01T00:00:00.000Z',
    observer: 'Fixture',
    method: 'manual',
    target: { identity: 'fixture', revision: 'one' },
    outcome: 'fail',
    summary: 'Observed failure',
    artifacts: [{ path: 'observation.txt', description: 'Original output' }],
  };
  const attached = cli(
    dir,
    'evidence',
    'attach',
    'change',
    '--file',
    await writeInput(dir, 'observation.json', input),
  );
  assert.equal(attached.status, 0);
  const id = attached.out.record.id,
    bytes = await readFile(join(dir, `.clinx/evidence/change/${id}/record.json`));
  const ref = { kind: 'observation', id, sha256: sha256(bytes) };
  const saved = await addFeedback(dir, 'change', { ...report(), references: [ref] });
  assert.equal(saved.record.links[0].sha256, ref.sha256);
  await assert.rejects(
    updateFeedback(dir, 'change', 'consumer-error', {
      ...update(1, 'resolved'),
      next: null,
      references: [ref],
    }),
    /not a current passing/,
  );
  const history = await listFeedback(dir, 'change', 'consumer-error');
  assert.equal(history.recordedState, 'open');
  assert.equal(history.references[0].supportsResolution, false);
});
