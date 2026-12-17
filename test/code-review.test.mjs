import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, rm, access } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, json, put } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { previewCodeReview } from '../dist/code-review.js';
import {
  addCodeReviewFeedback,
  addFeedback,
  listFeedback,
  updateFeedback,
} from '../dist/feedback.js';
import { taskHandoff } from '../dist/task-handoff.js';
import { startReview } from '../dist/review.js';

async function setup(t) {
  const root = await fixture((c) => {
    c.checks[0].command = [
      process.execPath,
      '-e',
      "require('fs').writeFileSync('must-not-run','bad')",
    ];
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const operation = randomUUID(),
    session = randomUUID(),
    directory = join(root, '.clinx/browser-host-operations/change', operation),
    continuation = 'Original isolated review context';
  const request = {
    version: 1,
    taskId: 'change',
    input: {
      id: operation,
      session,
      locale: 'en',
      expectedDigest: 'a'.repeat(64),
      nativeDigest: 'b'.repeat(64),
    },
    createdAt: '2026-01-01T00:00:00Z',
    cwd: root,
    continuationDigest: sha256(continuation),
    socket: { path: '/private/review-fixture.sock', dev: 1, ino: 1, uid: 501 },
  };
  const requestDigest = sha256(canonical(request));
  const output = {
    version: 1,
    id: operation,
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
            path: 'src/order.mjs',
            kind: 'update',
            movePath: null,
            diff: '@@ -1 +1 @@\n-return a - b\n+return b - a\n',
            truncated: false,
          },
        ],
      },
    ],
    diff: null,
    incomplete: false,
  };
  const bytes = JSON.stringify(output) + '\n',
    selection = { operation, outputDigest: sha256(bytes), itemId: 'patch-1', changeIndex: 0 };
  await json(join(directory, 'request.json'), request);
  await put(join(directory, 'continuation.md'), continuation);
  await put(join(directory, 'output.json'), bytes);
  await json(join(directory, 'result.json'), {
    version: 1,
    id: operation,
    taskId: 'change',
    requestDigest,
    finishedAt: '2026-01-01T00:01:00Z',
    state: 'completed',
    turn: 'turn-1',
    error: null,
    outputDigest: selection.outputDigest,
  });
  const preview = await previewCodeReview(root, 'change', selection);
  const input = {
    id: randomUUID(),
    selection,
    observedTaskDigest: preview.taskDigest,
    reportedAt: new Date().toISOString(),
    reporter: 'Local reviewer (unverified)',
    actual: 'Equal timestamps do not have an explicit stable ordering rule.',
    expected: 'Preserve original order for equal timestamps and test that behavior.',
  };
  return { root, directory, selection, preview, input, output };
}

test('review comments retain the exact recorded file and travel with original task continuation', async (t) => {
  const f = await setup(t),
    before = await readFile(join(f.directory, 'output.json'));
  assert.equal(f.preview.origin.path, 'src/order.mjs');
  const saved = await addCodeReviewFeedback(f.root, 'change', f.input);
  assert.equal(saved.alreadyRecorded, false);
  const report = await listFeedback(f.root, 'change', f.input.id);
  assert.equal(report.recordedState, 'open');
  assert.deepEqual(report.report.codeReview, f.preview.origin);
  assert.equal(report.report.actual, f.input.actual);
  assert.equal(report.report.target.revision, f.selection.outputDigest);
  const next = await taskHandoff(f.root, 'change', { feedback: f.input.id, focus: 'build' });
  assert.deepEqual(next.snapshot.selectedFeedback.report.codeReview, f.preview.origin);
  assert.match(next.markdown, /Equal timestamps/);
  assert.match(next.markdown, /patch-1/);
  await assert.rejects(
    updateFeedback(f.root, 'change', f.input.id, {
      expectedSequence: 1,
      state: 'resolved',
      actor: 'reviewer',
      summary: 'Read code',
      references: [],
    }),
    /requires verification references/,
  );
  assert.deepEqual(await readFile(join(f.directory, 'output.json')), before);
  await assert.rejects(access(join(f.root, 'must-not-run')));
});

test('unknown-save recovery keeps one report even after original output disappears and rejects edited retries', async (t) => {
  const f = await setup(t);
  await addCodeReviewFeedback(f.root, 'change', f.input);
  await rm(join(f.directory, 'output.json'));
  assert.equal((await addCodeReviewFeedback(f.root, 'change', f.input)).alreadyRecorded, true);
  assert.equal((await readdir(join(f.root, '.clinx/feedback/change', f.input.id))).length, 1);
  await assert.rejects(
    addCodeReviewFeedback(f.root, 'change', { ...f.input, actual: 'different' }),
    /different content/,
  );
  const history = await listFeedback(f.root, 'change', f.input.id);
  assert.equal(history.report.codeReview.excerpt, f.preview.origin.excerpt);
});

test('replaced output, wrong identities, missing entries and forged origin content cannot be saved', async (t) => {
  const f = await setup(t);
  for (const selection of [
    { ...f.selection, outputDigest: '0'.repeat(64) },
    { ...f.selection, itemId: 'missing' },
    { ...f.selection, changeIndex: 1 },
  ])
    await assert.rejects(addCodeReviewFeedback(f.root, 'change', { ...f.input, selection }));
  await assert.rejects(previewCodeReview(f.root, 'other', f.selection));
  await put(join(f.directory, 'output.json'), 'changed');
  await assert.rejects(addCodeReviewFeedback(f.root, 'change', f.input), /unavailable or changed/);
  await assert.rejects(access(join(f.root, '.clinx/feedback')));
  const g = await setup(t);
  const saved = await addCodeReviewFeedback(g.root, 'change', g.input);
  const report = structuredClone(saved.record.event.report);
  report.id = randomUUID();
  report.codeReview.excerpt = 'forged patch';
  await assert.rejects(addFeedback(g.root, 'change', report), /differs/);
});

test('large recorded patches keep a bounded labelled excerpt and literal paths never open files', async (t) => {
  const f = await setup(t);
  f.output.fileChanges[0].changes[0].diff = 'x'.repeat(8191) + '😀' + 'rest';
  f.output.fileChanges[0].changes[0].path = '../not-read.txt';
  const bytes = JSON.stringify(f.output) + '\n';
  await put(join(f.directory, 'output.json'), bytes);
  const result = JSON.parse(await readFile(join(f.directory, 'result.json'), 'utf8'));
  result.outputDigest = sha256(bytes);
  await json(join(f.directory, 'result.json'), result);
  const p = await previewCodeReview(f.root, 'change', {
    ...f.selection,
    outputDigest: result.outputDigest,
  });
  assert.equal(p.origin.truncated, true);
  assert.equal(p.origin.excerpt, 'x'.repeat(8191));
  assert.equal(p.origin.path, '../not-read.txt');
});

test('HTTP code review requires local authentication and write authority without enabling native work', async (t) => {
  const f = await setup(t),
    readonly = await startReview(f.root, undefined),
    editable = await startReview(f.root, undefined, { allowFeedback: true });
  t.after(() => readonly.stop());
  t.after(() => editable.stop());
  const headers = (server) => ({
    Authorization: 'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
    Origin: server.origin,
    'Content-Type': 'application/json',
  });
  const endpoint = '/tasks/change/api/code-review',
    query = '?' + new URLSearchParams({ selection: JSON.stringify(f.selection) });
  assert.equal((await fetch(readonly.origin + endpoint + query)).status, 401);
  const preview = await (
    await fetch(readonly.origin + endpoint + query, { headers: headers(readonly) })
  ).json();
  assert.equal(preview.allowFeedback, false);
  assert.equal(
    (
      await fetch(readonly.origin + endpoint, {
        method: 'POST',
        headers: headers(readonly),
        body: JSON.stringify(f.input),
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await fetch(editable.origin + endpoint + query + '&selection={}', {
        headers: headers(editable),
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await fetch(editable.origin + endpoint, {
        method: 'POST',
        headers: headers(editable),
        body: JSON.stringify(f.input),
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await fetch(editable.origin + endpoint, {
        method: 'POST',
        headers: { ...headers(editable), Origin: 'http://other.invalid' },
        body: JSON.stringify(f.input),
      })
    ).status,
    403,
  );
  await assert.rejects(access(join(f.root, 'must-not-run')));
});
