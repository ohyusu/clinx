import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, contract, json, put } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { taskHandoff } from '../dist/task-handoff.js';
import {
  parseWorkItemProposal,
  readWorkItemProposal,
  previewWorkItemProposal,
  saveWorkItemProposal,
  workItemProposalCandidates,
} from '../dist/work-item-proposals.js';
import { startReview } from '../dist/review.js';

const item = (id, dependsOn = []) => ({
  id,
  title: id + ' output',
  outcome: 'Produce an inspectable ' + id + ' output',
  sources: ['main'],
  dependsOn,
});
const fenced = (proposal) =>
  'Proposed division of work:\n\n```clinx-work-items\n' + JSON.stringify(proposal) + '\n```';
async function setup(t) {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  await json(join(root, 'clinx/tasks/change/contract.json'), {
    ...contract(),
    workItems: [item('interface')],
  });
  const handoff = await taskHandoff(root, 'change', { purpose: 'work-items' });
  const proposal = {
    version: 1,
    kind: 'clinx-work-items',
    taskId: 'change',
    basisDigest: handoff.digest,
    summary: 'Keep the interface and add its consumer',
    questions: ['Confirm the retry policy with the requirement owner.'],
    workItems: [item('interface'), item('consumer', ['interface'])],
  };
  return { root, handoff, proposal };
}
async function archive(s, overrides = {}) {
  const operation = randomUUID(),
    session = randomUUID(),
    turn = 'fixture-turn',
    directory = join(s.root, '.clinx/browser-host-operations/change', operation),
    request = {
      version: 1,
      taskId: 'change',
      input: {
        id: operation,
        session,
        locale: 'en',
        focus: 'contract',
        purpose: 'work-items',
        expectedDigest: s.handoff.digest,
        nativeDigest: 'b'.repeat(64),
        ...overrides.input,
      },
      createdAt: '2026-01-01T00:00:00Z',
      cwd: s.root,
      continuationDigest: sha256(s.handoff.markdown),
      socket: { path: join(s.root, 'unused.sock'), dev: 1, ino: 1, uid: 501 },
    };
  for (const key of Object.keys(request.input))
    if (request.input[key] === undefined) delete request.input[key];
  const requestDigest = sha256(canonical(request));
  const output = {
    version: 1,
    id: operation,
    taskId: 'change',
    requestDigest,
    threadId: session,
    turnId: turn,
    recordedAt: '2026-01-01T00:01:00Z',
    messages: [
      { id: 'message-1', text: fenced(s.proposal), truncated: false, phase: 'final_answer' },
    ],
    fileChanges: [],
    diff: null,
    incomplete: false,
    ...overrides.output,
  };
  const outputBytes = JSON.stringify(output) + '\n';
  await json(join(directory, 'request.json'), request);
  await put(join(directory, 'continuation.md'), s.handoff.markdown);
  await put(join(directory, 'output.json'), outputBytes);
  await json(join(directory, 'result.json'), {
    version: 1,
    id: operation,
    taskId: 'change',
    requestDigest,
    state: 'completed',
    finishedAt: '2026-01-01T00:01:00Z',
    turn,
    error: null,
    outputDigest: sha256(outputBytes),
    ...overrides.result,
  });
  return { operation, directory };
}
const draft = (s, source = { text: fenced(s.proposal) }) => ({
  source,
  workItems: s.proposal.workItems,
  reason: 'Reviewed the proposed division of work',
});

test('proposals are bounded structured data; ambiguous, malformed and future output is not guessed', async (t) => {
  const s = await setup(t);
  assert.deepEqual(parseWorkItemProposal(fenced(s.proposal)), s.proposal);
  assert.deepEqual(parseWorkItemProposal(JSON.stringify(s.proposal)), s.proposal);
  for (const bad of [
    fenced(s.proposal) + '\n' + fenced(s.proposal),
    '```clinx-work-items\n' + JSON.stringify(s.proposal),
    '```json\n' + JSON.stringify(s.proposal) + '\n```',
    JSON.stringify({ ...s.proposal, version: 2 }),
    JSON.stringify({ ...s.proposal, execute: true }),
    JSON.stringify({ ...s.proposal, workItems: [{ ...item('x'), id: '../x' }] }),
    '💡'.repeat(100000),
  ])
    assert.throws(() => parseWorkItemProposal(bad));
});

test('pasted replies remain unverified-origin drafts; reading and preview never publish or run anything', async (t) => {
  const s = await setup(t),
    path = join(s.root, 'clinx/tasks/change/contract.json'),
    before = await readFile(path);
  const inspected = await readWorkItemProposal(s.root, 'change', draft(s).source);
  assert.equal(inspected.current, true);
  assert.deepEqual(inspected.origin, { kind: 'pasted' });
  assert.deepEqual(inspected.changes.added, ['consumer']);
  const input = draft(s),
    preview = await previewWorkItemProposal(s.root, 'change', input);
  assert.equal(preview.executed, false);
  assert.deepEqual(await readFile(path), before);
  await assert.rejects(readdir(join(s.root, '.clinx/runs')), { code: 'ENOENT' });
  await assert.rejects(readdir(join(s.root, '.clinx/browser-host-operations')), { code: 'ENOENT' });
  await saveWorkItemProposal(s.root, 'change', {
    ...input,
    expectedProposalDigest: preview.proposalDigest,
    expectedPreviewDigest: preview.previewDigest,
  });
  const saved = JSON.parse(await readFile(path, 'utf8'));
  assert.deepEqual(saved.workItems, input.workItems);
  assert.deepEqual(saved.obligations, contract().obligations);
  assert.equal(saved.mode, 'implementation');
  await assert.rejects(readdir(join(s.root, '.clinx/work-item-progress')), { code: 'ENOENT' });
  await assert.rejects(
    saveWorkItemProposal(s.root, 'change', {
      ...input,
      expectedProposalDigest: preview.proposalDigest,
      expectedPreviewDigest: preview.previewDigest,
    }),
    /changed since/,
  );
});

test('native proposals require an explicit purpose, exact original basis and one intact completed final reply', async (t) => {
  const s = await setup(t),
    archived = await archive(s);
  const inspected = await readWorkItemProposal(s.root, 'change', { operation: archived.operation });
  assert.equal(inspected.current, true);
  assert.equal(inspected.origin.operation, archived.operation);
  assert.equal(inspected.origin.kind, 'native');
  assert.equal(inspected.origin.outputDigest.length, 64);
  const list = await workItemProposalCandidates(s.root, 'change');
  assert.deepEqual(
    list.candidates.map((entry) => entry.operation),
    [archived.operation],
  );
  const different = await archive(s, { input: { expectedDigest: 'c'.repeat(64) } });
  await assert.rejects(
    readWorkItemProposal(s.root, 'change', { operation: different.operation }),
    /prepared for this AI/,
  );
  const unknown = await archive(s, { result: { state: 'unknown' } });
  await assert.rejects(
    readWorkItemProposal(s.root, 'change', { operation: unknown.operation }),
    /no confirmed completed/,
  );
  const partial = await archive(s, { output: { incomplete: true } });
  await assert.rejects(
    readWorkItemProposal(s.root, 'change', { operation: partial.operation }),
    /incomplete/,
  );
  const truncated = await archive(s, {
    output: {
      messages: [{ id: 'm', text: fenced(s.proposal), phase: 'final_answer', truncated: true }],
    },
  });
  await assert.rejects(
    readWorkItemProposal(s.root, 'change', { operation: truncated.operation }),
    /single complete final/,
  );
  const duplicate = await archive(s, {
    output: {
      messages: ['a', 'b'].map((id) => ({
        id,
        text: fenced(s.proposal),
        phase: 'final_answer',
        truncated: false,
      })),
    },
  });
  await assert.rejects(
    readWorkItemProposal(s.root, 'change', { operation: duplicate.operation }),
    /single complete final/,
  );
  const commentary = await archive(s, {
    output: {
      messages: [{ id: 'm', text: fenced(s.proposal), phase: 'commentary', truncated: false }],
    },
  });
  await assert.rejects(
    readWorkItemProposal(s.root, 'change', { operation: commentary.operation }),
    /single complete final/,
  );
  await put(join(archived.directory, 'output.json'), '{}');
  await assert.rejects(
    readWorkItemProposal(s.root, 'change', { operation: archived.operation }),
    /cannot be verified/,
  );
});

test('a proposal for another task or a normal AI operation is not adopted as a proposal', async (t) => {
  const s = await setup(t);
  await assert.rejects(
    readWorkItemProposal(s.root, 'change', { text: fenced({ ...s.proposal, taskId: 'other' }) }),
    /another task/,
  );
  const normal = await archive(s, { input: { purpose: undefined } });
  await assert.rejects(
    readWorkItemProposal(s.root, 'change', { operation: normal.operation }),
    /not prepared/,
  );
  assert.deepEqual((await workItemProposalCandidates(s.root, 'change')).candidates, []);
});

test('invalid graph suggestions are readable and editable, while only validated edits can be saved', async (t) => {
  const s = await setup(t),
    invalid = {
      ...s.proposal,
      workItems: [item('interface', ['consumer']), item('consumer', ['interface'])],
    };
  const input = draft(s, { text: fenced(invalid) });
  assert.equal((await readWorkItemProposal(s.root, 'change', input.source)).current, true);
  await assert.rejects(
    previewWorkItemProposal(s.root, 'change', { ...input, workItems: invalid.workItems }),
    /cycle/i,
  );
  await assert.rejects(
    previewWorkItemProposal(s.root, 'change', {
      ...input,
      workItems: [item('interface'), { ...item('consumer'), sources: ['unregistered'] }],
    }),
  );
  await assert.rejects(
    previewWorkItemProposal(s.root, 'change', {
      ...input,
      workItems: [item('interface'), item('consumer', ['missing'])],
    }),
  );
  const fixed = await previewWorkItemProposal(s.root, 'change', input);
  assert.deepEqual(fixed.workItems, s.proposal.workItems);
});

test('task, shared reference and source changes retain readable proposals but reject stale saves', async (t) => {
  for (const kind of ['task', 'source', 'reference']) {
    const s = await setup(t);
    if (kind === 'reference') {
      const path = join(s.root, 'clinx/tasks/change/contract.json');
      const task = JSON.parse(await readFile(path, 'utf8'));
      task.context = [{ path: 'requirement.md', why: 'The business requirement' }];
      await put(join(s.root, 'requirement.md'), 'Original requirement');
      await json(path, task);
      s.handoff = await taskHandoff(s.root, 'change', { purpose: 'work-items' });
      s.proposal.basisDigest = s.handoff.digest;
    }
    const input = draft(s),
      preview = await previewWorkItemProposal(s.root, 'change', input);
    if (kind === 'source') await put(join(s.root, 'src/input.txt'), 'Changed implementation');
    else if (kind === 'reference') await put(join(s.root, 'requirement.md'), 'Changed requirement');
    else {
      const path = join(s.root, 'clinx/tasks/change/contract.json');
      const task = JSON.parse(await readFile(path, 'utf8'));
      task.outcome = 'A different requested result';
      await json(path, task);
    }
    const read = await readWorkItemProposal(s.root, 'change', input.source);
    assert.equal(read.current, false, kind);
    assert.deepEqual(read.proposal.workItems, s.proposal.workItems);
    await assert.rejects(
      saveWorkItemProposal(s.root, 'change', {
        ...input,
        expectedProposalDigest: preview.proposalDigest,
        expectedPreviewDigest: preview.previewDigest,
      }),
      /changed since/,
    );
  }
});

test('edited rows and replaced native artifacts invalidate a prepared save without overwriting task state', async (t) => {
  const s = await setup(t),
    a = await archive(s),
    input = draft(s, { operation: a.operation }),
    preview = await previewWorkItemProposal(s.root, 'change', input),
    before = await readFile(join(s.root, 'clinx/tasks/change/contract.json'));
  await assert.rejects(
    saveWorkItemProposal(s.root, 'change', {
      ...input,
      workItems: [item('interface')],
      expectedProposalDigest: preview.proposalDigest,
      expectedPreviewDigest: preview.previewDigest,
    }),
    /edited proposal changed/,
  );
  const output = JSON.parse(await readFile(join(a.directory, 'output.json'), 'utf8'));
  output.messages[0].text = fenced({
    ...s.proposal,
    summary: 'Changed advice from the same operation',
  });
  const bytes = JSON.stringify(output) + '\n';
  await put(join(a.directory, 'output.json'), bytes);
  const result = JSON.parse(await readFile(join(a.directory, 'result.json'), 'utf8'));
  result.outputDigest = sha256(bytes);
  await json(join(a.directory, 'result.json'), result);
  await assert.rejects(
    saveWorkItemProposal(s.root, 'change', {
      ...input,
      expectedProposalDigest: preview.proposalDigest,
      expectedPreviewDigest: preview.previewDigest,
    }),
    /proposal source changed/,
  );
  assert.deepEqual(await readFile(join(s.root, 'clinx/tasks/change/contract.json')), before);
});

test('proposal routes keep read and write authority separate and reject cross-origin or ambiguous selectors', async (t) => {
  const s = await setup(t),
    a = await archive(s),
    server = await startReview(s.root, undefined, { allowFeedback: true });
  t.after(() => server.stop());
  const url = new URL(server.url),
    endpoint = url.origin + '/tasks/change/api/work-items/proposals';
  const headers = {
    Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token'),
    Origin: url.origin,
    'Content-Type': 'application/json',
  };
  const post = (path, body, extra = {}) =>
    fetch(endpoint + path, {
      method: 'POST',
      headers: { ...headers, ...extra },
      body: JSON.stringify(body),
    });
  assert.equal((await fetch(endpoint)).status, 401);
  const candidates = await (await fetch(endpoint, { headers })).json();
  assert.equal(candidates.allowTaskWrites, false);
  assert.equal(candidates.candidates[0].operation, a.operation);
  assert.equal((await post('/read', { operation: a.operation })).status, 200);
  assert.equal((await post('/read?', { operation: a.operation })).status, 200);
  assert.equal(
    (await post('/read', { operation: a.operation }, { Origin: 'https://example.invalid' })).status,
    403,
  );
  assert.equal(
    (await post('/read', { operation: a.operation, text: fenced(s.proposal) })).status,
    400,
  );
  // The real model can finish a turn but omit required work-item fields. This
  // is a producer-output failure, not a malformed client request or acceptance.
  const before = await readFile(join(s.root, 'clinx/tasks/change/contract.json'));
  const marker = 'untrusted-model-output-must-not-leak';
  const malformed = await archive(s, {
    output: {
      messages: [
        {
          id: 'invalid-output',
          phase: 'final_answer',
          truncated: false,
          text: fenced({
            ...s.proposal,
            workItems: [
              {
                title: 'Incomplete suggestion',
                sources: ['main'],
                dependsOn: [],
                [marker]: marker,
              },
            ],
          }),
        },
      ],
    },
  });
  const productEndpoint = url.origin + '/api/product/work/change/work-items/proposals/read';
  const invalid = await fetch(productEndpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({ operation: malformed.operation }),
  });
  assert.equal(invalid.status, 422);
  const diagnostic = await invalid.json();
  assert.equal(diagnostic.code, 'invalid_native_work_item_proposal');
  assert.ok(diagnostic.issues.some((issue) => issue.path === 'workItems.0.id'));
  assert.ok(diagnostic.issues.some((issue) => issue.path === 'workItems.0.outcome'));
  assert.ok(!JSON.stringify(diagnostic).includes(marker));
  assert.deepEqual(await readFile(join(s.root, 'clinx/tasks/change/contract.json')), before);
  await assert.rejects(readdir(join(s.root, '.clinx/runs')), { code: 'ENOENT' });
  assert.equal((await post('/preview', draft(s))).status, 403);
  assert.equal((await post('/save', {})).status, 403);
  assert.equal((await fetch(endpoint + '?operation=x', { headers })).status, 400);
  const context = await (
    await fetch(url.origin + '/tasks/change/api/continuation?purpose=work-items', { headers })
  ).json();
  assert.equal(context.purpose, 'work-items');
  assert.equal(context.focus, 'contract');
  assert.equal(
    (
      await fetch(
        url.origin + '/tasks/change/api/continuation?purpose=work-items&purpose=work-items',
        { headers },
      )
    ).status,
    400,
  );
});
