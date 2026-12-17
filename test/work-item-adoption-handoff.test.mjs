import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, contract, json, put } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { taskHandoff } from '../dist/task-handoff.js';
import { previewWorkItemProposal, saveWorkItemProposal } from '../dist/work-item-proposals.js';

const item = (id) => ({
  id,
  title: id + ' output',
  outcome: 'An inspectable ' + id + ' outcome',
  sources: ['main'],
  dependsOn: [],
});
async function adopted(t, edit = () => {}) {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = { ...contract(), mode: 'design', workItems: [item('interface')] };
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  const basis = await taskHandoff(root, 'change', { purpose: 'work-items' });
  const proposal = {
    version: 1,
    kind: 'clinx-work-items',
    taskId: 'change',
    basisDigest: basis.digest,
    summary: 'Keep the interface and review a separate consumer outcome',
    questions: ['Which consumer owns the timeout recovery decision?'],
    workItems: [item('interface'), item('consumer')],
  };
  edit(proposal);
  const rawReply = '```clinx-work-items\n' + JSON.stringify(proposal) + '\n```';
  const workItems = proposal.workItems.map((work, index) =>
    index === 1 ? { ...work, title: 'Reviewed consumer outcome' } : work,
  );
  const input = { source: { text: rawReply }, workItems, reason: 'Reviewed with the owner' };
  const preview = await previewWorkItemProposal(root, 'change', input);
  const saved = await saveWorkItemProposal(root, 'change', {
    ...input,
    expectedProposalDigest: preview.proposalDigest,
    expectedPreviewDigest: preview.previewDigest,
  });
  return {
    root,
    task,
    proposal,
    workItems,
    rawReply,
    reference: saved.workItemAdoption,
    recordPath: join(root, 'clinx/tasks/change/revisions', saved.revision + '.json'),
  };
}

test('ordinary continuation retains reviewed suggestion history while binding current work normally', async (t) => {
  const s = await adopted(t);
  const receiptDirectory = join(s.root, '.clinx/task-revisions/change');
  const receiptName = s.reference.revision + '.json';
  assert.deepEqual(await readdir(receiptDirectory), [receiptName]);
  const receiptBytes = await readFile(join(receiptDirectory, receiptName));
  const handoff = await taskHandoff(s.root, 'change', { locale: 'zh-CN' });
  assert.equal(handoff.purpose, undefined);
  assert.equal(handoff.snapshot.purpose, undefined);
  assert.equal(handoff.snapshot.task.mode, 'design');
  const historical = handoff.snapshot.workItemAdoption;
  assert.deepEqual(historical.reference, s.reference);
  assert.equal(historical.declarationMatch, 'matches');
  assert.deepEqual(historical.content.proposal.questions, s.proposal.questions);
  assert.deepEqual(historical.content.proposal.workItems, s.proposal.workItems);
  assert.deepEqual(historical.content.adoptedWorkItems, s.workItems);
  assert.equal(historical.content.origin.kind, 'pasted');
  assert.equal(historical.contentTruncated, false);
  assert.equal(
    historical.recordPath,
    'clinx/tasks/change/revisions/' + s.reference.revision + '.json',
  );
  assert.equal(historical.adoptionDigest, s.reference.digest);
  assert.equal(historical.recordDigest, sha256(await readFile(s.recordPath)));
  assert.equal(Object.hasOwn(historical.content, 'rawReply'), false);
  assert.match(handoff.markdown, /历史记录数据/);
  assert.match(handoff.markdown, /正常继续当前任务/);
  assert.match(handoff.markdown, /已解决或未解决/);
  assert.equal(handoff.markdown.includes(s.rawReply), false);
  const proposalTurn = await taskHandoff(s.root, 'change', { purpose: 'work-items' });
  assert.equal(proposalTurn.purpose, 'work-items');
  assert.deepEqual(proposalTurn.snapshot.workItemAdoption, historical);
  await put(join(s.root, 'src/input.txt'), 'current requirement implementation changed');
  await assert.rejects(
    taskHandoff(s.root, 'change', { expectedDigest: handoff.digest }),
    /changed since inspection/,
  );
  const current = await taskHandoff(s.root, 'change');
  assert.deepEqual(
    current.snapshot.workItemAdoption.content.proposal.questions,
    s.proposal.questions,
  );
  assert.notDeepEqual(current.snapshot.inputs, handoff.snapshot.inputs);
  assert.equal(current.purpose, undefined);
  // The adoption committed one durable revision receipt; read-only handoffs
  // must neither create new authority nor change that retained observation.
  assert.deepEqual(await readdir(join(s.root, '.clinx')), ['task-revisions']);
  assert.deepEqual(await readdir(join(s.root, '.clinx/task-revisions')), ['change']);
  assert.deepEqual(await readdir(receiptDirectory), [receiptName]);
  assert.deepEqual(await readFile(join(receiptDirectory, receiptName)), receiptBytes);
});

test('no explicit adoption pointer means no archive discovery or changed legacy continuation digest', async (t) => {
  const s = await adopted(t);
  const path = join(s.root, 'clinx/tasks/change/contract.json');
  const saved = JSON.parse(await readFile(path, 'utf8'));
  delete saved.workItemAdoption;
  await json(path, saved);
  const before = await taskHandoff(s.root, 'change');
  assert.equal(Object.hasOwn(before.snapshot, 'workItemAdoption'), false);
  await put(s.recordPath, 'an unreferenced and invalid archive');
  const after = await taskHandoff(s.root, 'change', { expectedDigest: before.digest });
  assert.equal(after.digest, before.digest);
  assert.equal(Object.hasOwn(after.snapshot, 'workItemAdoption'), false);
  assert.doesNotMatch(after.markdown, /Reviewed work-item suggestion history/);
});

test('missing or corrupt selected history stays an explicit gap and invalidates an old continuation', async (t) => {
  const s = await adopted(t);
  const before = await taskHandoff(s.root, 'change');
  await rm(s.recordPath);
  await assert.rejects(taskHandoff(s.root, 'change', { expectedDigest: before.digest }), /changed/);
  const missing = await taskHandoff(s.root, 'change');
  assert.deepEqual(missing.snapshot.workItemAdoption.reference, s.reference);
  assert.equal(missing.snapshot.workItemAdoption.content, null);
  assert.equal(missing.snapshot.workItemAdoption.adoptionDigest, null);
  assert.equal(missing.snapshot.workItemAdoption.recordDigest, null);
  assert.match(missing.snapshot.workItemAdoption.issues[0].path, /revisions/);
  assert.match(missing.snapshot.changes.join('\n'), /adoption context gap/);
  assert.equal(missing.snapshot.task.id, 'change');
  assert.equal(missing.snapshot.task.mode, 'design');
  await put(s.recordPath, 'not an adoption archive');
  const corrupt = await taskHandoff(s.root, 'change');
  assert.equal(corrupt.snapshot.workItemAdoption.content, null);
  assert.notEqual(corrupt.digest, missing.digest);
  assert.match(corrupt.snapshot.changes.join('\n'), /adoption context gap/);
});

test('replacing archive bytes invalidates a prepared continuation even when parsed adoption is unchanged', async (t) => {
  const s = await adopted(t);
  const before = await taskHandoff(s.root, 'change');
  await put(s.recordPath, (await readFile(s.recordPath, 'utf8')) + '\n');
  await assert.rejects(
    taskHandoff(s.root, 'change', { expectedDigest: before.digest }),
    /changed since inspection/,
  );
  const after = await taskHandoff(s.root, 'change');
  assert.equal(
    after.snapshot.workItemAdoption.adoptionDigest,
    before.snapshot.workItemAdoption.adoptionDigest,
  );
  assert.notEqual(
    after.snapshot.workItemAdoption.recordDigest,
    before.snapshot.workItemAdoption.recordDigest,
  );
  assert.equal(after.snapshot.workItemAdoption.declarationMatch, 'matches');
});

test('current declaration changes and native source gaps remain historical data, not task authority', async (t) => {
  const s = await adopted(t);
  const path = join(s.root, 'clinx/tasks/change/contract.json');
  const saved = JSON.parse(await readFile(path, 'utf8'));
  saved.workItems[0].outcome = 'Current reviewed interface outcome';
  await json(path, saved);
  const changed = await taskHandoff(s.root, 'change');
  assert.equal(changed.snapshot.workItemAdoption.declarationMatch, 'changed');
  assert.equal(
    changed.snapshot.workItemAdoption.content.adoptedWorkItems[0].outcome,
    item('interface').outcome,
  );
  assert.equal(changed.snapshot.task.workItems[0].outcome, saved.workItems[0].outcome);
  assert.match(changed.snapshot.changes.join('\n'), /history/);

  // An original fixture deliberately references a missing native operation.
  // It tests truthful source diagnostics, not a claim of real AI authorship.
  const archive = JSON.parse(await readFile(s.recordPath, 'utf8'));
  const payload = archive.workItemAdoption.payload;
  payload.origin = {
    kind: 'native',
    operation: '11111111-1111-4111-8111-111111111111',
    requestDigest: 'b'.repeat(64),
    outputDigest: 'c'.repeat(64),
    messageId: 'original-fixture-message',
  };
  payload.proposalDigest = sha256(
    canonical({ proposal: payload.proposal, origin: payload.origin }),
  );
  archive.workItemAdoption.digest = sha256(canonical(payload));
  saved.workItemAdoption.digest = archive.workItemAdoption.digest;
  await json(s.recordPath, archive);
  await json(path, saved);
  const sourceGap = await taskHandoff(s.root, 'change');
  assert.equal(sourceGap.snapshot.workItemAdoption.content.origin.kind, 'native');
  assert.match(sourceGap.snapshot.workItemAdoption.issues[0].path, /browser-host-operations/);
  assert.match(sourceGap.snapshot.changes.join('\n'), /adoption context gap/);
  assert.equal(sourceGap.purpose, undefined);
  assert.equal(sourceGap.snapshot.task.mode, 'design');
  assert.deepEqual(sourceGap.snapshot.task.authority, []);
});

test('large historical text uses a bounded excerpt and retains its exact checked locator', async (t) => {
  const s = await adopted(t, (proposal) => {
    proposal.summary = '摘要'.repeat(2000);
    proposal.questions = Array.from(
      { length: 32 },
      (_, i) => `Question ${i}: ` + 'detail '.repeat(170),
    );
    proposal.workItems = Array.from({ length: 20 }, (_, i) => ({
      ...item('work-' + i),
      outcome: 'Expected observable outcome '.repeat(120),
    }));
  });
  const handoff = await taskHandoff(s.root, 'change');
  const context = handoff.snapshot.workItemAdoption;
  assert.equal(context.contentTruncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(context.content, null, 2)) < 32 * 1024);
  assert.ok(context.content.adoptedWorkItems.length > 0);
  assert.ok(context.content.proposal.questions.length > 0);
  assert.equal(context.adoptionDigest, s.reference.digest);
  assert.equal(context.recordPath.endsWith(s.reference.revision + '.json'), true);
  assert.equal(Object.hasOwn(context.content, 'rawReply'), false);
  assert.match(handoff.markdown, /truncated excerpt omits original content/);

  const path = join(s.root, 'clinx/tasks/change/contract.json');
  const current = JSON.parse(await readFile(path, 'utf8'));
  current.scope = Array.from({ length: 4 }, () => '范围'.repeat(8000));
  await json(path, current);
  const locatorOnly = await taskHandoff(s.root, 'change');
  assert.equal(locatorOnly.content, 'locator-only');
  assert.equal(locatorOnly.snapshot, null);
  assert.match(locatorOnly.markdown, /Reviewed work-item suggestion history/);
  assert.equal(locatorOnly.markdown.includes(context.recordPath), true);
  assert.equal(locatorOnly.markdown.includes('Question 0:'), true);
  assert.equal(locatorOnly.markdown.includes(s.rawReply), false);
});
