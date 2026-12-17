import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, rm, access, mkdir, symlink } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fixture, contract, json, put } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { readTask } from '../dist/task.js';
import { openWorkspace } from '../dist/workspace.js';
import { startReview } from '../dist/review.js';
import { inspectHostTurn } from '../dist/review-host-turns.js';
import { inspectObservation } from '../dist/review-observations.js';
import { inspectCheckReference } from '../dist/operation-reference.js';
import { addEvidence } from '../dist/evidence.js';
import { previewBoundChecks } from '../dist/verify.js';
import {
  addResultFeedback,
  resolveResultFeedback,
  resultFeedbackMatches,
  resultFeedbackNotRecorded,
} from '../dist/result-feedback.js';

const scenario = (id = 'reading') => ({
  id,
  title: `Read the ${id} list`,
  surfaces: ['web'],
  entry: 'Saved items',
  preconditions: [],
  steps: ['Read the list'],
  expected: ['The saved items appear'],
  recovery: 'Close the isolated view',
  obligations: ['behavior'],
});
async function setup(t) {
  const root = await fixture((c) => {
    c.checks[0].command = [
      process.execPath,
      '-e',
      "require('fs').writeFileSync('must-not-run','bad')",
    ];
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = { ...contract(), scenarios: [scenario(), scenario('other')] };
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  const { taskDigest } = await readTask(await openWorkspace(root), 'change');
  return { root, task, taskDigest };
}
const input = (origin) => ({
  id: randomUUID(),
  reportedAt: '2026-01-02T00:00:00.000Z',
  actual: '保存后列表没有显示新项目。',
  origin,
});
async function savedWork(root, scenarioId, focus) {
  const id = randomUUID(),
    session = randomUUID(),
    directory = join(root, '.clinx/browser-host-operations/change', id),
    continuation = 'Original isolated implementation context';
  const request = {
    version: 1,
    taskId: 'change',
    input: {
      id,
      session,
      locale: 'zh-CN',
      expectedDigest: 'a'.repeat(64),
      nativeDigest: 'b'.repeat(64),
      ...(scenarioId ? { scenario: scenarioId } : {}),
      ...(focus ? { focus } : {}),
    },
    createdAt: '2026-01-01T00:00:00Z',
    cwd: root,
    continuationDigest: sha256(continuation),
    socket: { path: '/private/result-feedback-fixture.sock', dev: 1, ino: 1, uid: 501 },
  };
  const requestDigest = sha256(canonical(request));
  const output = {
    version: 1,
    id,
    taskId: 'change',
    requestDigest,
    threadId: session,
    turnId: 'turn-1',
    recordedAt: '2026-01-01T00:01:00Z',
    messages: [],
    fileChanges: [
      {
        id: 'patch-1',
        status: 'completed',
        changes: [
          {
            path: 'src/list.mjs',
            kind: 'update',
            movePath: null,
            diff: '@@ -1 +1 @@\n-return []\n+return saved\n',
            truncated: false,
          },
        ],
      },
    ],
    diff: null,
    incomplete: false,
  };
  const bytes = JSON.stringify(output) + '\n';
  const result = {
    version: 1,
    id,
    taskId: 'change',
    requestDigest,
    finishedAt: '2026-01-01T00:01:00Z',
    state: 'completed',
    turn: 'turn-1',
    error: null,
    outputDigest: sha256(bytes),
  };
  await json(join(directory, 'request.json'), request);
  await put(join(directory, 'continuation.md'), continuation);
  await put(join(directory, 'output.json'), bytes);
  await json(join(directory, 'result.json'), result);
  const work = (await inspectHostTurn(root, 'change', id)).continuationBasis;
  assert.ok(work);
  return {
    id,
    directory,
    request,
    result,
    work,
    selection: { operation: id, outputDigest: sha256(bytes), itemId: 'patch-1', changeIndex: 0 },
  };
}
async function savedObservation(root, work, requestDigest) {
  let operation, check;
  if (work) {
    const preview = await previewBoundChecks(await openWorkspace(root), 'change');
    const id = randomUUID();
    const request = {
      version: 1,
      taskId: 'change',
      input: {
        id,
        claim: 'local',
        expectedDigest: preview.digest,
        allowExternal: false,
        work: { id: work.id, digest: requestDigest ?? sha256(canonical(work.request)) },
      },
      runId: randomUUID(),
      createdAt: '2026-01-01T00:00:00Z',
      taskDigest: preview.taskDigest,
      definition: { sources: preview.plan.sources, checks: preview.plan.checks },
      directories: preview.directories,
    };
    const path = join(root, '.clinx/review-operations/change', id, 'request.json');
    await json(path, request);
    operation = (await inspectCheckReference(root, 'change', id)).reference;
    check = { request, path };
  }
  await put(join(root, '.clinx/inbox/list.txt'), 'Original fixture observation');
  const saved = await addEvidence(await openWorkspace(root), 'change', {
    ...(operation ? { operation } : {}),
    scenario: 'reading',
    obligations: ['behavior'],
    observedAt: '2026-01-01T00:02:00Z',
    observer: 'Synthetic observer',
    method: 'manual',
    target: {
      identity: 'isolated saved list',
      revision: 'original-1',
      dataIdentity: 'fixture-data',
    },
    outcome: 'fail',
    summary: 'Recorded fixture output',
    artifacts: [{ path: '.clinx/inbox/list.txt', description: 'Recorded text' }],
  });
  const entry = (await inspectObservation(root, 'change', saved.record.id)).records[0];
  return {
    origin: { kind: 'observation', id: saved.record.id, sha256: entry.recordSha256 },
    entry,
    check,
    path: join(root, dirname(saved.path), 'record.json'),
  };
}

test('a single problem preserves source context without inventing expected behavior, a target or reproduction', async (t) => {
  const f = await setup(t),
    value = input({ kind: 'scenario', id: 'reading', taskDigest: f.taskDigest });
  const resolved = await resolveResultFeedback(f.root, 'change', value);
  assert.equal(resolved.original, null);
  assert.match(resolved.originalIssue, /原 AI 工作/);
  const saved = await addResultFeedback(f.root, 'change', value);
  assert.equal(saved.report.actual, value.actual);
  assert.equal(saved.report.expected, '未提供具体预期；需结合原需求与所选成果查证。');
  assert.match(saved.report.target.identity, /已声明场景/);
  assert.match(saved.report.target.environment, /尚未提供实际执行目标/);
  assert.match(saved.report.steps[0], /并非已确认的复现步骤/);
  assert.equal(saved.recordedState, 'open');
  assert.equal(saved.reportBasis, 'matches-capture');
  assert.equal(resultFeedbackMatches(saved.report, value), true);
  await assert.rejects(access(join(f.root, 'must-not-run')));
  assert.ok(!(await readdir(join(f.root, '.clinx'))).includes('browser-host-operations'));
});

test('task-level and matching-scenario implementation feedback retain exact work without dispatch', async (t) => {
  for (const scope of [undefined, 'reading']) {
    const f = await setup(t),
      work = await savedWork(f.root, scope, 'build'),
      value = {
        ...input({ kind: 'scenario', id: 'reading', taskDigest: f.taskDigest }),
        work: work.work,
      };
    const resolved = await resolveResultFeedback(f.root, 'change', value);
    assert.deepEqual(resolved.original, work.work);
    assert.equal(resolved.originalIssue, null);
    assert.equal(resolved.report.scenario, 'reading');
    assert.deepEqual(resolved.report.resultContext.work, work.work);
    const recorded = await addResultFeedback(f.root, 'change', value);
    assert.deepEqual(recorded.report.resultContext.work, work.work);
    assert.equal(recorded.recordedState, 'open');
    assert.deepEqual(await readdir(join(f.root, '.clinx/browser-host-operations/change')), [
      work.id,
    ]);
    await assert.rejects(access(join(f.root, 'must-not-run')));
    await rm(join(work.directory, 'result.json'));
    await assert.rejects(resolveResultFeedback(f.root, 'change', value), /work changed/);
  }
});

test('scenario scope is pinned and another scenario or stale work cannot be silently selected', async (t) => {
  const f = await setup(t),
    work = await savedWork(f.root, 'other');
  const value = input({ kind: 'scenario', id: 'reading', taskDigest: f.taskDigest });
  await assert.rejects(
    resolveResultFeedback(f.root, 'change', { ...value, work: work.work }),
    /work changed/,
  );
  await assert.rejects(
    resolveResultFeedback(f.root, 'change', {
      ...value,
      origin: { ...value.origin, id: 'missing' },
    }),
    /no longer declared/,
  );
  await json(join(f.root, 'clinx/tasks/change/contract.json'), {
    ...f.task,
    outcome: 'A changed requirement',
  });
  await assert.rejects(resolveResultFeedback(f.root, 'change', value), /requirement changed/);
});

test('code feedback pins exact raw output and continuation; a request digest is not a continuation digest', async (t) => {
  const f = await setup(t),
    work = await savedWork(f.root);
  const value = input({ kind: 'code-review', selection: work.selection, taskDigest: f.taskDigest });
  const resolved = await resolveResultFeedback(f.root, 'change', value);
  assert.deepEqual(resolved.original, work.work);
  assert.equal(resolved.report.target.revision, work.selection.outputDigest);
  assert.match(resolved.report.target.environment, /尚未观察/);
  assert.equal(resolved.report.codeReview.path, 'src/list.mjs');
  await assert.rejects(
    resolveResultFeedback(f.root, 'change', {
      ...value,
      work: { id: work.id, digest: sha256(canonical(work.request)) },
    }),
    /work changed/,
  );
  await assert.rejects(
    resolveResultFeedback(f.root, 'change', { ...value, work: { ...work.work, id: randomUUID() } }),
    /does not match/,
  );
  await assert.rejects(
    resolveResultFeedback(f.root, 'change', {
      ...value,
      origin: { ...value.origin, taskDigest: '0'.repeat(64) },
    }),
    /requirements changed/,
  );
  await put(
    join(work.directory, 'output.json'),
    (await readFile(join(work.directory, 'output.json'), 'utf8')) + ' ',
  );
  await assert.rejects(resolveResultFeedback(f.root, 'change', value), /unavailable or changed/);
});

test('identical save recovery retains the original report after configuration and output disappear', async (t) => {
  const f = await setup(t),
    work = await savedWork(f.root);
  const value = {
    ...input({ kind: 'code-review', selection: work.selection, taskDigest: f.taskDigest }),
    work: work.work,
    expected: '保持所有已保存的项目。',
  };
  const saved = await addResultFeedback(f.root, 'change', value);
  const first = await readFile(join(f.root, '.clinx/feedback/change', value.id, '00000001.json'));
  await rm(join(work.directory, 'output.json'));
  await rm(join(f.root, 'clinx.config.json'));
  const recovered = await addResultFeedback(f.root, 'change', value);
  assert.deepEqual(recovered.report, saved.report);
  assert.equal(recovered.localBinding, 'unknown');
  assert.equal(recovered.events.length, 1);
  assert.deepEqual(
    await readFile(join(f.root, '.clinx/feedback/change', value.id, '00000001.json')),
    first,
  );
  await assert.rejects(
    addResultFeedback(f.root, 'change', { ...value, actual: 'Different problem' }),
    /different input/,
  );
  await assert.rejects(
    addResultFeedback(f.root, 'change', {
      ...value,
      work: { ...work.work, digest: '0'.repeat(64) },
    }),
    /different input/,
  );
});

test('observation feedback uses raw record bytes and follows check work to the exact original AI request', async (t) => {
  const f = await setup(t),
    work = await savedWork(f.root, 'reading'),
    observation = await savedObservation(f.root, work);
  const value = input(observation.origin);
  const resolved = await resolveResultFeedback(f.root, 'change', value);
  assert.deepEqual(resolved.original, work.work);
  assert.equal(
    resolved.report.observedTaskDigest,
    observation.entry.record.capturedInputs.taskDigest,
  );
  assert.equal(resolved.report.target.revision, 'original-1');
  assert.equal(resolved.report.target.dataIdentity, 'fixture-data');
  assert.match(resolved.report.target.environment, /未独立核对/);
  const saved = await addResultFeedback(f.root, 'change', { ...value, work: work.work });
  assert.deepEqual(saved.report.references, [
    { kind: 'observation', id: observation.origin.id, sha256: observation.origin.sha256 },
  ]);
  await put(observation.path, (await readFile(observation.path, 'utf8')) + '\n');
  await assert.rejects(resolveResultFeedback(f.root, 'change', value), /observation changed/);
});

test('wrong and missing check-to-native references remain recordable without granting repair authority', async (t) => {
  for (const mode of ['wrong-digest', 'missing-native', 'changed-check']) {
    const f = await setup(t),
      work = await savedWork(f.root),
      observation = await savedObservation(
        f.root,
        work,
        mode === 'wrong-digest' ? '0'.repeat(64) : undefined,
      );
    if (mode === 'missing-native') await rm(work.directory, { recursive: true });
    if (mode === 'changed-check')
      await json(observation.check.path, {
        ...observation.check.request,
        createdAt: '2026-01-01T00:00:01Z',
      });
    const value = input(observation.origin),
      resolved = await resolveResultFeedback(f.root, 'change', value);
    assert.equal(resolved.original, null, mode);
    assert.ok(resolved.originalIssue, mode);
    assert.equal((await addResultFeedback(f.root, 'change', value)).recordedState, 'open');
    await assert.rejects(resolveResultFeedback(f.root, 'change', { ...value, work: work.work }));
    await assert.rejects(access(join(f.root, 'must-not-run')));
  }
});

test('unlinked observations cannot acquire arbitrary original work and cross-task records are rejected', async (t) => {
  const f = await setup(t),
    work = await savedWork(f.root),
    observation = await savedObservation(f.root);
  const value = input(observation.origin);
  assert.equal((await resolveResultFeedback(f.root, 'change', value)).original, null);
  await assert.rejects(
    resolveResultFeedback(f.root, 'change', { ...value, work: work.work }),
    /does not match/,
  );
  await json(join(f.root, 'clinx/tasks/other/contract.json'), { ...f.task, id: 'other' });
  await assert.rejects(resolveResultFeedback(f.root, 'other', value));
  await assert.rejects(resolveResultFeedback(f.root, '../change', value));
  await assert.rejects(
    resolveResultFeedback(f.root, 'change', {
      ...value,
      origin: { ...value.origin, id: '../record' },
    }),
  );
});

test('the browser matcher checks original input and remains standalone with exact optional context', async (t) => {
  const f = await setup(t),
    value = {
      ...input({ kind: 'scenario', id: 'reading', taskDigest: f.taskDigest }),
      locale: 'en',
    };
  const { report } = await resolveResultFeedback(f.root, 'change', value);
  const standalone = Function('return (' + resultFeedbackMatches.toString() + ')')();
  assert.equal(standalone(report, value), true);
  for (const edit of [
    { actual: 'altered' },
    { expected: 'invented' },
    { reportedAt: '2026-01-01T00:00:00Z' },
    { reporter: 'authenticated administrator' },
    {
      resultContext: {
        ...report.resultContext,
        work: { id: randomUUID(), digest: 'a'.repeat(64) },
      },
    },
  ])
    assert.equal(standalone({ ...report, ...edit }, value), false);
  assert.equal(standalone({ success: true }, value), false);
  assert.equal(standalone(report, null), false);
});

test('definite non-recording requires absent whole archives and no repair ownership or competing writer', async (t) => {
  const f = await setup(t);
  const value = input({ kind: 'scenario', id: 'reading', taskDigest: f.taskDigest });
  assert.equal(await resultFeedbackNotRecorded(f.root, 'change', value), true);
  const reportPath = join(f.root, '.clinx/feedback/change', value.id);
  await mkdir(reportPath, { recursive: true });
  assert.equal(await resultFeedbackNotRecorded(f.root, 'change', value), false);
  await rm(reportPath, { recursive: true });
  await symlink(join(f.root, 'missing'), reportPath);
  assert.equal(await resultFeedbackNotRecorded(f.root, 'change', value), false);
  await rm(reportPath);
  const claimPath = join(f.root, '.clinx/feedback-repair-claims/change', value.id + '.json');
  await put(claimPath, '{partial');
  assert.equal(await resultFeedbackNotRecorded(f.root, 'change', value), false);
  await rm(claimPath);
  await put(join(f.root, '.clinx/write.lock'), 'another writer');
  assert.equal(await resultFeedbackNotRecorded(f.root, 'change', value), false);
  assert.equal(await readFile(join(f.root, '.clinx/write.lock'), 'utf8'), 'another writer');
  await rm(join(f.root, '.clinx/write.lock'));
  assert.equal(await resultFeedbackNotRecorded(f.root, '../change', value), false);
  assert.equal(
    await resultFeedbackNotRecorded(f.root, 'change', { ...value, id: '../escape' }),
    false,
  );
  await addResultFeedback(f.root, 'change', value);
  assert.equal(await resultFeedbackNotRecorded(f.root, 'change', value), false);
  await assert.rejects(access(join(f.root, 'must-not-run')));
});

test('exact feedback HTTP reads distinguish confirmed absence from auth and incomplete writes', async (t) => {
  const f = await setup(t);
  const server = await startReview(f.root, 'change', { allowFeedback: true });
  t.after(() => server.stop());
  const headers = {
    Authorization: 'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
  };
  const value = input({ kind: 'scenario', id: 'reading', taskDigest: f.taskDigest });
  const url = server.origin + '/api/feedback/' + value.id;
  const read = async (authenticated = true) => {
    const response = await fetch(url, {
      ...(authenticated ? { headers } : {}),
      signal: AbortSignal.timeout(7000),
    });
    return { status: response.status, data: await response.json() };
  };
  const rejected = await read(false);
  assert.equal(rejected.status, 401);
  assert.equal(Object.hasOwn(rejected.data, 'notRecorded'), false);

  const absent = await read();
  assert.equal(absent.status, 404);
  assert.equal(absent.data.notRecorded, true);
  assert.equal(absent.data.taskId, 'change');
  assert.equal(absent.data.id, value.id);

  const uncertain = async (reason) => {
    const response = await read();
    assert.notEqual(response.status, 404, reason);
    assert.ok(response.status >= 400, reason);
    assert.equal(Object.hasOwn(response.data, 'notRecorded'), false, reason);
  };
  const recordPath = join(f.root, '.clinx/feedback/change', value.id);
  await mkdir(recordPath, { recursive: true });
  await uncertain('An empty record directory is an incomplete write, not confirmed absence.');
  await rm(recordPath, { recursive: true });

  const claimPath = join(f.root, '.clinx/feedback-repair-claims/change', value.id + '.json');
  await put(claimPath, '{partial');
  await uncertain('Repair ownership prevents a safe absence claim.');
  assert.equal(await readFile(claimPath, 'utf8'), '{partial');
  await rm(claimPath);

  const lockPath = join(f.root, '.clinx/write.lock');
  await put(lockPath, 'another writer');
  await uncertain('A competing writer prevents a safe absence claim.');
  assert.equal(await readFile(lockPath, 'utf8'), 'another writer');
  await rm(lockPath);

  const writeHeaders = {
    ...headers,
    Origin: server.origin,
    'Content-Type': 'application/json',
  };
  const saved = await fetch(server.origin + '/api/result-feedback', {
    method: 'POST',
    headers: writeHeaders,
    body: JSON.stringify(value),
    signal: AbortSignal.timeout(7000),
  });
  assert.equal(saved.status, 200);
  assert.equal(resultFeedbackMatches((await saved.json()).report, value), true);
  const recorded = await read();
  assert.equal(recorded.status, 200);
  assert.equal(recorded.data.taskId, 'change');
  assert.equal(recorded.data.id, value.id);
  assert.equal(resultFeedbackMatches(recorded.data.report, value), true);
  assert.equal(Object.hasOwn(recorded.data, 'notRecorded'), false);

  const updated = await fetch(url, {
    method: 'PATCH',
    headers: writeHeaders,
    body: JSON.stringify({
      expectedSequence: 1,
      state: 'investigating',
      actor: 'Synthetic maintainer',
      summary: 'Inspect the original saved report.',
      next: 'Compare the recorded result with the requirement.',
      references: [],
    }),
    signal: AbortSignal.timeout(7000),
  });
  assert.equal(updated.status, 200);
  await updated.json();
  const firstEventPath = join(recordPath, '00000001.json');
  const firstEventBytes = await readFile(firstEventPath);
  await rm(firstEventPath);
  await uncertain('A missing first event with later history is not confirmed absence.');
  assert.deepEqual(await readdir(recordPath), ['00000002.json']);
  await put(firstEventPath, firstEventBytes);
  const restored = await read();
  assert.equal(restored.status, 200);
  assert.equal(restored.data.events.length, 2);
  assert.equal(resultFeedbackMatches(restored.data.report, value), true);
  await assert.rejects(access(join(f.root, 'must-not-run')));
  await assert.rejects(access(join(f.root, '.clinx/browser-host-operations')));
});
