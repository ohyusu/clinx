import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, contract, json } from './helpers.mjs';
import { startReview } from '../dist/review.js';
import { taskHandoff } from '../dist/task-handoff.js';

async function setup(t) {
  const root = await fixture();
  const item = {
    id: 'interface',
    title: 'Shared interface',
    outcome: 'An agreed response and recovery contract',
    sources: ['main'],
    dependsOn: [],
  };
  await json(join(root, 'clinx/tasks/change/contract.json'), {
    ...contract(),
    workItems: [item],
  });
  const servers = [];
  t.after(async () => {
    for (const server of servers) await server.stop();
    await rm(root, { recursive: true, force: true });
  });
  async function server(write = false) {
    const value = await startReview(root, 'change', { allowTaskWrites: write });
    servers.push(value);
    const url = new URL(value.url);
    return {
      origin: url.origin,
      url: url.origin + '/api/work-items/proposals/adoption',
      headers: {
        Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token'),
      },
    };
  }
  return { root, item, server };
}

test('adoption reading is authenticated, read-only and explicit about absent archives', async (t) => {
  const s = await setup(t),
    view = await s.server();
  assert.equal((await fetch(view.url)).status, 401);
  assert.equal(
    (
      await fetch(view.url, {
        headers: { ...view.headers, Origin: 'http://unrelated.invalid' },
      })
    ).status,
    403,
  );
  const before = await readFile(join(s.root, 'clinx/tasks/change/contract.json'));
  for (const suffix of ['', '?']) {
    const response = await fetch(view.url + suffix, { headers: view.headers });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.taskId, 'change');
    assert.equal(result.reference, null);
    assert.equal(result.adoption, null);
    assert.deepEqual(result.issues, []);
  }
  for (const query of ['?revision=other', '?revision=a&revision=b', '?unknown=value'])
    assert.equal((await fetch(view.url + query, { headers: view.headers })).status, 400);
  assert.equal(
    (
      await fetch(view.origin + '/api/work-items/proposals/save', {
        method: 'POST',
        headers: { ...view.headers, 'Content-Type': 'application/json' },
        body: '{}',
      })
    ).status,
    403,
  );
  assert.deepEqual(await readFile(join(s.root, 'clinx/tasks/change/contract.json')), before);
});

test('adopted original text and edits survive a fresh read-only server and unreadable archive remains a gap', async (t) => {
  const s = await setup(t),
    writer = await s.server(true),
    context = await taskHandoff(s.root, 'change', { purpose: 'work-items' }),
    proposal = {
      version: 1,
      kind: 'clinx-work-items',
      taskId: 'change',
      basisDigest: context.digest,
      summary: 'Inspect an original interface proposal',
      questions: ['Which result confirms an uncertain save?'],
      workItems: [s.item],
    },
    source = {
      text: 'An original suggestion.\n```clinx-work-items\n' + JSON.stringify(proposal) + '\n```',
    },
    workItems = [{ ...s.item, title: 'Reviewed shared interface' }],
    input = { source, workItems, reason: 'Keep the reviewed contract and its open question' },
    post = (path, value) =>
      fetch(writer.origin + '/api/work-items/proposals/' + path, {
        method: 'POST',
        headers: {
          ...writer.headers,
          Origin: writer.origin,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(value),
      });
  const previewResponse = await post('preview', input);
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json();
  const saved = await post('save', {
    ...input,
    expectedProposalDigest: preview.proposalDigest,
    expectedPreviewDigest: preview.previewDigest,
  });
  assert.equal(saved.status, 200, await saved.text());
  const readOnly = await s.server(),
    response = await fetch(readOnly.url, { headers: readOnly.headers });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.adoption.rawReply, source.text);
  assert.deepEqual(data.adoption.proposal.questions, proposal.questions);
  assert.deepEqual(data.adoption.adoptedWorkItems, workItems);
  assert.equal(data.adoption.previewDigest, preview.previewDigest);
  assert.equal(data.declarationMatch, 'matches');
  assert.match(data.recordDigest, /^[a-f0-9]{64}$/);
  const original = await readFile(join(s.root, 'clinx/tasks/change/contract.json'));
  await rm(join(s.root, 'clinx/tasks/change/revisions', data.reference.revision + '.json'));
  const damaged = await fetch(readOnly.url, { headers: readOnly.headers });
  assert.equal(damaged.status, 200);
  const missing = await damaged.json();
  assert.deepEqual(missing.reference, data.reference);
  assert.equal(missing.adoption, null);
  assert.ok(missing.issues.length > 0);
  assert.deepEqual(await readFile(join(s.root, 'clinx/tasks/change/contract.json')), original);
});
