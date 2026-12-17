import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, contract, json } from './helpers.mjs';
import { startReview } from '../dist/review.js';

async function setup(t, options = {}) {
  const root = await fixture();
  await json(join(root, 'clinx/tasks/change/contract.json'), {
    ...contract(),
    scenarios: [
      {
        id: 'read-list',
        title: 'Read the original list',
        surfaces: ['web'],
        entry: 'Original fixture',
        preconditions: [],
        steps: ['Read'],
        expected: ['Items visible'],
        recovery: 'Close fixture',
        obligations: ['behavior'],
      },
    ],
  });
  const server = await startReview(root, undefined, options),
    url = new URL(server.url),
    token = new URLSearchParams(url.hash.slice(1)).get('token');
  t.after(async () => {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  });
  return {
    base: url.origin + '/tasks/change',
    origin: url.origin,
    headers: { Authorization: 'Bearer ' + token },
  };
}
const get = (s, path) => fetch(s.base + path, { headers: s.headers });
const post = (s, value, headers = {}) =>
  fetch(s.base + '/api/scenario-reviews', {
    method: 'POST',
    headers: { ...s.headers, Origin: s.origin, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(value),
  });
const draft = (preview) => ({
  id: randomUUID(),
  scenario: 'read-list',
  expectedBasisDigest: preview.digest,
  expectedHead: preview.head,
  decision: 'inconclusive',
  actor: 'Original reviewer',
  reason: 'Actual target is not supplied yet',
  observations: [],
  acknowledgedFailures: [],
});

test('scenario review routes read without write access and require explicit task-write capability', async (t) => {
  const s = await setup(t, { allowFeedback: true });
  assert.equal((await fetch(s.base + '/api/scenario-reviews?scenario=read-list')).status, 401);
  assert.equal((await get(s, '/api/scenario-reviews?scenario=read-list')).status, 200);
  const preview = await (await get(s, '/api/scenario-reviews/prepare?scenario=read-list')).json();
  assert.equal((await post(s, draft(preview))).status, 403);
  const results = await (await get(s, '/api/results')).json();
  assert.equal(results.capabilities.allowTaskWrites, false);
  assert.match(results.bindings.evidenceDigest, /^[a-f0-9]{64}$/);
  assert.match(results.bindings.feedbackDigest, /^[a-f0-9]{64}$/);
});
test('explicit review save and exact original recovery preserve identity without claiming acceptance', async (t) => {
  const s = await setup(t, { allowTaskWrites: true });
  const preview = await (await get(s, '/api/scenario-reviews/prepare?scenario=read-list')).json(),
    input = draft(preview);
  assert.equal((await post(s, input, { Origin: 'https://example.invalid' })).status, 403);
  const saved = await post(s, input);
  assert.equal(saved.status, 200);
  const ack = await saved.json();
  assert.equal(ack.id, input.id);
  assert.equal(ack.record.input.decision, 'inconclusive');
  const exact = await get(s, '/api/scenario-reviews/' + input.id + '?scenario=read-list');
  assert.equal(exact.status, 200);
  const value = await exact.json();
  assert.deepEqual(value.record.input, input);
  assert.equal(value.sha256, ack.sha256);
  assert.equal(
    (await get(s, '/api/scenario-reviews/' + randomUUID() + '?scenario=read-list')).status,
    404,
  );
  assert.equal((await post(s, input)).status, 200);
  const history = await (await get(s, '/api/scenario-reviews?scenario=read-list')).json();
  assert.equal(history.records.length, 1);
  assert.equal(history.latest.record.id, input.id);
  assert.equal(history.latest.record.trust, 'local-review-not-attested');
});
test('scenario review query ambiguity and incomplete receipt selectors are rejected', async (t) => {
  const s = await setup(t, { allowTaskWrites: true });
  for (const path of [
    '/api/scenario-reviews',
    '/api/scenario-reviews?scenario=read-list&scenario=other',
    '/api/scenario-reviews?scenario=read-list&receipt=x',
    '/api/scenario-reviews/prepare?scenario=read-list&receipt=.clinx/runs/x/receipt.json',
    '/api/scenario-reviews/prepare?scenario=read-list&claim=local&sha256=' + 'a'.repeat(64),
    '/api/scenario-reviews/not-a-uuid?scenario=read-list',
  ])
    assert.equal((await get(s, path)).status, 400, path);
});
