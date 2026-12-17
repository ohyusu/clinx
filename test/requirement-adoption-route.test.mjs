import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, rm, cp } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { startReview } from '../dist/review.js';
import { contract, json, put } from './helpers.mjs';
import { setup, archive } from './requirement-proposal-fixture.mjs';

async function serve(t, s, writes = false) {
  const server = await startReview(s.root, undefined, { allowTaskWrites: writes });
  t.after(() => server.stop());
  const url = new URL(server.url),
    headers = { Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token') },
    base = url.origin + '/tasks/change/api/agreement/proposals';
  return {
    origin: url.origin,
    base,
    headers,
    get: (path = '') => fetch(base + path, { headers }),
    post: (path, value, changes = {}) =>
      fetch(base + path, {
        method: 'POST',
        headers: {
          ...headers,
          Origin: url.origin,
          'Content-Type': 'application/json',
          ...changes,
        },
        body: JSON.stringify(value),
      }),
  };
}
async function body(response, status = 200) {
  const value = await response.json();
  assert.equal(response.status, status, JSON.stringify(value));
  return value;
}
const contractFile = (s) => join(s.root, 'clinx/tasks/change/contract.json');

test('requirement proposal HTTP reads authenticate and preview remains read-only while adoption requires explicit task-write permission', async (t) => {
  const s = await setup(t),
    original = await archive(s),
    reader = await serve(t, s),
    before = await readFile(contractFile(s));
  assert.equal((await fetch(reader.base)).status, 401);
  assert.equal(
    (
      await reader.post(
        '/read',
        { operation: original.operation },
        { Authorization: 'Bearer ' + 'f'.repeat(64) },
      )
    ).status,
    401,
  );
  assert.equal(
    (
      await reader.post(
        '/read',
        { operation: original.operation },
        { Origin: 'http://unrelated.invalid' },
      )
    ).status,
    403,
  );
  assert.equal(
    (await reader.post('/read', { operation: original.operation }, { Origin: '' })).status,
    403,
  );
  const index = await body(await reader.get()),
    inspected = await body(await reader.post('/read', { operation: original.operation })),
    preview = await body(
      await reader.post('/preview', { source: { operation: original.operation } }),
    );
  assert.deepEqual(
    index.candidates.map((item) => item.operation),
    [original.operation],
  );
  assert.equal(inspected.allowTaskWrites, false);
  assert.equal(inspected.current, 'current');
  assert.equal(preview.proposalDigest, inspected.proposalDigest);
  assert.equal((await reader.post('/save', preview.saveInput)).status, 403);
  const recovery = await body(await reader.get('/submissions/' + preview.submission));
  assert.equal(recovery.state, 'absent');
  assert.equal(recovery.saved, false);
  assert.deepEqual(await readFile(contractFile(s)), before);
  await assert.rejects(readdir(join(s.root, 'clinx/tasks/change/revisions')), { code: 'ENOENT' });
});

test('exact requirement HTTP preview, adoption and fresh read-only recovery preserve one stable identity without replay', async (t) => {
  const s = await setup(t),
    original = await archive(s),
    writer = await serve(t, s, true),
    source = { operation: original.operation },
    inspected = await body(await writer.post('/read', source)),
    preview = await body(await writer.post('/preview', { source })),
    saved = await body(await writer.post('/save', preview.saveInput));
  assert.equal(saved.state, 'saved');
  assert.equal(saved.requestDigest, preview.requestDigest);
  assert.equal(saved.adoption.proposalDigest, inspected.proposalDigest);
  assert.equal(saved.adoption.origin.operation, original.operation);
  const after = await readFile(contractFile(s)),
    reader = await serve(t, s),
    recovered = await body(await reader.get('/submissions/' + preview.submission)),
    repeated = await body(await writer.post('/save', preview.saveInput));
  assert.equal(recovered.state, 'saved');
  assert.equal(repeated.state, 'saved');
  assert.equal(recovered.requestDigest, preview.requestDigest);
  assert.equal(recovered.adoption.rawReply, inspected.rawReply);
  assert.deepEqual(await readFile(contractFile(s)), after);
  assert.deepEqual(await readdir(join(s.root, 'clinx/tasks/change/revisions')), [
    preview.submission + '.json',
  ]);
  assert.equal(
    (await writer.post('/save', { ...preview.saveInput, expectedPreviewDigest: 'f'.repeat(64) }))
      .status,
    400,
  );
  assert.deepEqual(await readFile(contractFile(s)), after);
  const current = JSON.parse(after.toString('utf8'));
  assert.equal(current.mode, 'design');
  assert.equal(current.intake.text, s.task.intake.text);
  assert.equal(current.intake.state, 'reviewed');
  await assert.rejects(readdir(join(s.root, '.clinx/runs')), { code: 'ENOENT' });
});

test('requirement endpoints reject malformed or cross-task originals and never fall back to another candidate', async (t) => {
  const s = await setup(t),
    original = await archive(s),
    other = await archive(s),
    writer = await serve(t, s, true),
    before = await readFile(contractFile(s));
  for (const input of [
    {},
    { text: 'No native original' },
    { operation: randomUUID() },
    { operation: original.operation, extra: true },
  ])
    assert.equal((await writer.post('/read', input)).status, 400);
  assert.equal((await writer.get('?operation=' + original.operation)).status, 400);
  assert.equal((await writer.get('/submissions/not-a-submission')).status, 400);
  assert.equal(
    (
      await writer.post('/preview', {
        source: { operation: original.operation },
        agreement: s.proposal.agreement,
      })
    ).status,
    400,
  );
  await json(join(s.root, 'clinx/tasks/another/contract.json'), { ...contract(), id: 'another' });
  await cp(
    original.directory,
    join(s.root, '.clinx/browser-host-operations/another', original.operation),
    { recursive: true },
  );
  const foreign = await fetch(writer.origin + '/tasks/another/api/agreement/proposals/read', {
    method: 'POST',
    headers: { ...writer.headers, Origin: writer.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ operation: original.operation }),
  });
  assert.equal(foreign.status, 400);
  await put(join(original.directory, 'output.json'), '{}');
  assert.equal((await writer.post('/read', { operation: original.operation })).status, 400);
  assert.equal(
    (await body(await writer.post('/read', { operation: other.operation }))).current,
    'current',
  );
  assert.deepEqual(await readFile(contractFile(s)), before);
});

test('changed requirement context and unresolved questions stay inspectable but cannot be adopted over HTTP', async (t) => {
  const s = await setup(t);
  s.proposal.questions = ['Determine the behavior from the original source.'];
  const pending = await archive(s),
    writer = await serve(t, s, true),
    read = await body(await writer.post('/read', { operation: pending.operation })),
    before = await readFile(contractFile(s));
  assert.deepEqual(read.proposal.questions, s.proposal.questions);
  assert.equal(
    (await writer.post('/preview', { source: { operation: pending.operation } })).status,
    400,
  );
  s.proposal.questions = [];
  const ready = await archive(s),
    preview = await body(await writer.post('/preview', { source: { operation: ready.operation } }));
  await put(join(s.root, 'src/input.txt'), 'Current engineering context changed after preview');
  assert.equal((await writer.post('/save', preview.saveInput)).status, 409);
  const history = await body(await writer.post('/read', { operation: ready.operation }));
  assert.equal(history.current, 'changed');
  assert.equal(history.origin.operation, ready.operation);
  assert.deepEqual(await readFile(contractFile(s)), before);
  assert.equal(
    (await body(await writer.get('/submissions/' + preview.submission))).state,
    'absent',
  );
});

test('requirement recovery reports missing or corrupt commit evidence without claiming saved or resubmitting', async (t) => {
  const s = await setup(t),
    original = await archive(s),
    writer = await serve(t, s, true),
    preview = await body(
      await writer.post('/preview', { source: { operation: original.operation } }),
    );
  await body(await writer.post('/save', preview.saveInput));
  const contractBytes = await readFile(contractFile(s)),
    revisionPath = join(s.root, 'clinx/tasks/change/revisions', preview.submission + '.json'),
    revision = await readFile(revisionPath);
  await rm(revisionPath);
  const missing = await body(await writer.get('/submissions/' + preview.submission));
  assert.equal(missing.state, 'unknown');
  assert.equal(missing.saved, false);
  assert.equal((await body(await writer.post('/save', preview.saveInput))).state, 'unknown');
  await put(revisionPath, revision);
  await put(join(original.directory, 'output.json'), '{}');
  const corrupt = await body(await writer.get('/submissions/' + preview.submission));
  assert.equal(corrupt.state, 'unavailable');
  assert.equal(corrupt.saved, false);
  assert.equal(corrupt.adoption, null);
  assert.equal((await body(await writer.post('/save', preview.saveInput))).state, 'unavailable');
  assert.deepEqual(await readFile(contractFile(s)), contractBytes);
  assert.deepEqual(await readFile(revisionPath), revision);
});
