import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { fixture, contract, json, put } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { taskHandoff } from '../dist/task-handoff.js';
import { showTask } from '../dist/task.js';
import { previewWorkItemProposal, saveWorkItemProposal } from '../dist/work-item-proposals.js';
import { readWorkItemAdoption } from '../dist/work-item-adoptions.js';
import {
  previewWorkItems,
  reviewWorkItemProgress,
  reviewWorkItems,
  saveWorkItemProgress,
  saveWorkItems,
} from '../dist/work-items.js';

const item = (id, dependencies = []) => ({
  id,
  title: id + ' output',
  outcome: 'An inspectable ' + id + ' output',
  sources: ['main'],
  dependsOn: dependencies,
});
const reply = (proposal) =>
  'Original suggested split, including unanswered questions:\n\n```clinx-work-items\n' +
  JSON.stringify(proposal) +
  '\n```\n';
async function setup(t, editProposal) {
  const root = await fs.realpath(await fixture());
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const taskPath = join(root, 'clinx/tasks/change'),
    contractPath = join(taskPath, 'contract.json');
  await json(contractPath, { ...contract(), workItems: [item('interface')] });
  const handoff = await taskHandoff(root, 'change', { purpose: 'work-items' }),
    proposal = {
      version: 1,
      kind: 'clinx-work-items',
      taskId: 'change',
      basisDigest: handoff.digest,
      summary: 'Keep the shared interface and add an independently inspectable consumer',
      questions: ['Confirm the consumer timeout policy with the requirement owner.'],
      workItems: [item('interface'), item('consumer', ['interface'])],
    };
  if (editProposal) editProposal(proposal);
  const rawReply = reply(proposal),
    input = {
      source: { text: rawReply },
      workItems: [
        proposal.workItems[0],
        { ...proposal.workItems[1], title: 'Reviewed consumer output' },
      ],
      reason: 'Reviewed and edited the suggested consumer deliverable',
    };
  const preview = await previewWorkItemProposal(root, 'change', input);
  return {
    root,
    taskPath,
    contractPath,
    handoff,
    proposal,
    rawReply,
    input: {
      ...input,
      expectedProposalDigest: preview.proposalDigest,
      expectedPreviewDigest: preview.previewDigest,
    },
    original: await fs.readFile(contractPath),
  };
}
async function save(s) {
  const result = await saveWorkItemProposal(s.root, 'change', s.input);
  return {
    result,
    path: join(s.taskPath, 'revisions', result.revision + '.json'),
    current: JSON.parse(await fs.readFile(s.contractPath, 'utf8')),
  };
}
async function unlocked(root) {
  await assert.rejects(fs.stat(join(root, '.clinx/write.lock')), { code: 'ENOENT' });
}
async function nativeArchive(s) {
  const operation = randomUUID(),
    session = randomUUID(),
    turn = 'fixture-proposal-turn',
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
        nativeDigest: 'a'.repeat(64),
      },
      createdAt: '2026-01-01T00:00:00Z',
      cwd: s.root,
      continuationDigest: sha256(s.handoff.markdown),
      socket: { path: join(s.root, 'unused.sock'), dev: 1, ino: 1, uid: 501 },
    },
    requestDigest = sha256(canonical(request)),
    output = {
      version: 1,
      id: operation,
      taskId: 'change',
      requestDigest,
      threadId: session,
      turnId: turn,
      recordedAt: '2026-01-01T00:01:00Z',
      messages: [
        { id: 'final-proposal', phase: 'final_answer', text: s.rawReply, truncated: false },
      ],
      fileChanges: [],
      diff: null,
      incomplete: false,
    },
    outputBytes = JSON.stringify(output) + '\n';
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
  });
  return { operation, directory };
}

test('one revision commits the original reply, edited adoption, questions and explicit contract reference', async (t) => {
  const s = await setup(t),
    { result, path, current } = await save(s),
    record = JSON.parse(await fs.readFile(path, 'utf8')),
    payload = record.workItemAdoption.payload;
  assert.equal(record.version, 2);
  assert.equal(record.taskId, 'change');
  assert.equal(record.revision, result.revision);
  assert.deepEqual(result.workItemAdoption, current.workItemAdoption);
  assert.equal(current.workItemAdoption.revision, result.revision);
  assert.equal(current.workItemAdoption.digest, sha256(canonical(payload)));
  assert.equal(record.nextContractDigest, sha256(canonical(current)));
  assert.equal(record.previousContractDigest, sha256(canonical(JSON.parse(s.original))));
  assert.equal(payload.rawReply, s.rawReply);
  assert.deepEqual(payload.proposal, s.proposal);
  assert.deepEqual(payload.proposal.questions, s.proposal.questions);
  assert.deepEqual(payload.adoptedWorkItems, s.input.workItems);
  assert.notDeepEqual(payload.adoptedWorkItems, payload.proposal.workItems);
  assert.equal(payload.reason, s.input.reason);
  assert.equal(payload.proposalDigest, s.input.expectedProposalDigest);
  assert.equal(payload.previewDigest, s.input.expectedPreviewDigest);
  assert.deepEqual(payload.origin, { kind: 'pasted' });
  const read = await readWorkItemAdoption(s.root, 'change');
  assert.deepEqual(read.reference, current.workItemAdoption);
  assert.deepEqual(read.adoption, payload);
  assert.equal(read.declarationMatch, 'matches');
  assert.deepEqual(read.issues, []);
  await unlocked(s.root);
  await assert.rejects(fs.stat(join(s.root, '.clinx/work-item-progress')), { code: 'ENOENT' });
});

test('saved provenance is readable without current configuration or original pasted text in browser storage', async (t) => {
  const s = await setup(t);
  await save(s);
  await put(join(s.root, 'clinx.config.json'), '{broken current configuration');
  const read = await readWorkItemAdoption(s.root, 'change');
  assert.equal(read.adoption.rawReply, s.rawReply);
  assert.deepEqual(read.adoption.proposal.questions, s.proposal.questions);
  assert.equal(read.declarationMatch, 'matches');
  assert.deepEqual(read.issues, []);
});

test('later ordinary work-item changes retain the explicit origin and report the adopted list as changed', async (t) => {
  const s = await setup(t),
    original = await save(s),
    before = await reviewWorkItems(s.root, 'change'),
    draft = {
      expectedConfigDigest: before.configDigest,
      expectedContractDigest: before.contractDigest,
      reason: 'Adjust a later consumer declaration',
      workItems: before.items.map(({ item: current }) =>
        current.id === 'consumer' ? { ...current, title: 'A later edit' } : current,
      ),
    },
    preview = await previewWorkItems(s.root, 'change', draft);
  await saveWorkItems(s.root, 'change', { ...draft, expectedPreviewDigest: preview.digest });
  const read = await readWorkItemAdoption(s.root, 'change');
  assert.deepEqual(read.reference, original.current.workItemAdoption);
  assert.equal(read.declarationMatch, 'changed');
  assert.deepEqual(read.adoption.adoptedWorkItems, s.input.workItems);
  assert.deepEqual(read.issues, []);
});

test('pure provenance and unrelated additions preserve existing scoped work progress', async (t) => {
  const s = await setup(t),
    initial = await reviewWorkItemProgress(s.root, 'change', 'interface');
  await saveWorkItemProgress(s.root, 'change', 'interface', {
    id: randomUUID(),
    expectedHead: initial.head,
    expectedBasisDigest: initial.basisDigest,
    state: 'active',
    actor: 'Local original fixture engineer',
    summary: 'The interface work is in progress',
    next: 'Inspect the interface output',
    blockers: [],
  });
  // Progress is part of the handoff snapshot, so the proposal must be requested
  // against that current snapshot before adoption.
  const handoff = await taskHandoff(s.root, 'change', { purpose: 'work-items' });
  s.proposal.basisDigest = handoff.digest;
  const input = {
      source: { text: reply(s.proposal) },
      workItems: s.input.workItems,
      reason: s.input.reason,
    },
    preview = await previewWorkItemProposal(s.root, 'change', input);
  await saveWorkItemProposal(s.root, 'change', {
    source: input.source,
    workItems: input.workItems,
    reason: input.reason,
    expectedProposalDigest: preview.proposalDigest,
    expectedPreviewDigest: preview.previewDigest,
  });
  const current = await reviewWorkItemProgress(s.root, 'change', 'interface');
  assert.equal(current.current.applicability, 'current');
  assert.deepEqual(current.current.changes, []);
  assert.notEqual(current.basis.taskDigest, initial.basis.taskDigest);
  assert.equal(current.basis.sharedTaskDigest, initial.basis.sharedTaskDigest);
});

test('a failed archive publication leaves the original declaration untouched', async (t) => {
  const s = await setup(t),
    originalLink = fs.link;
  let injected = false;
  fs.link = async (from, to) => {
    if (String(to).includes('/revisions/') && String(to).endsWith('.json')) {
      injected = true;
      throw new Error('injected archive publication failure');
    }
    return originalLink(from, to);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(save(s), /injected archive publication failure/);
  } finally {
    fs.link = originalLink;
    syncBuiltinESMExports();
  }
  assert.equal(injected, true);
  assert.deepEqual(await fs.readFile(s.contractPath), s.original);
  assert.deepEqual(await fs.readdir(join(s.taskPath, 'revisions')), []);
  assert.equal((await readWorkItemAdoption(s.root, 'change')).adoption, null);
  await unlocked(s.root);
});

test('an orphan archive before replacement is retained for inspection and never inferred as adopted', async (t) => {
  const s = await setup(t),
    originalRename = fs.rename;
  fs.rename = async (from, to) => {
    if (to === s.contractPath)
      throw Object.assign(new Error('injected uncertain replacement'), { code: 'EIO' });
    return originalRename(from, to);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(save(s), /uncertain replacement.*Replacement outcome uncertain/);
  } finally {
    fs.rename = originalRename;
    syncBuiltinESMExports();
  }
  assert.deepEqual(await fs.readFile(s.contractPath), s.original);
  const read = await readWorkItemAdoption(s.root, 'change');
  assert.deepEqual(read, {
    taskId: 'change',
    reference: null,
    recordDigest: null,
    adoption: null,
    declarationMatch: null,
    issues: [],
  });
  const [name] = await fs.readdir(join(s.taskPath, 'revisions')),
    historical = await readWorkItemAdoption(s.root, 'change', { revision: name.slice(0, -5) });
  assert.equal(historical.adoption.rawReply, s.rawReply);
  assert.match(historical.issues[0].error, /not selected by the current task/);
  await unlocked(s.root);
});

test('an uncertain response after visible replacement retains an exactly selected readable archive', async (t) => {
  const s = await setup(t),
    originalRename = fs.rename;
  fs.rename = async (from, to) => {
    const result = await originalRename(from, to);
    if (to === s.contractPath)
      throw Object.assign(new Error('injected lost replacement acknowledgement'), { code: 'EIO' });
    return result;
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(
      save(s),
      /lost replacement acknowledgement.*Replacement outcome uncertain/,
    );
  } finally {
    fs.rename = originalRename;
    syncBuiltinESMExports();
  }
  const read = await readWorkItemAdoption(s.root, 'change');
  assert.equal(read.declarationMatch, 'matches');
  assert.equal(read.adoption.previewDigest, s.input.expectedPreviewDigest);
  assert.equal(read.adoption.proposalDigest, s.input.expectedProposalDigest);
  assert.deepEqual(read.adoption.adoptedWorkItems, s.input.workItems);
  assert.deepEqual(read.issues, []);
  await unlocked(s.root);
});

test('cleanup failure after commit does not erase adopted provenance or trigger replay', async (t) => {
  const s = await setup(t),
    originalUnlink = fs.unlink;
  fs.unlink = async (path) => {
    if (
      String(path).includes('/revisions/.') &&
      !String(path).includes('.clinx-write-') &&
      String(path).endsWith('.tmp')
    )
      throw new Error('injected adoption staging cleanup failure');
    return originalUnlink(path);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(save(s), /Contract replaced; revision cleanup incomplete/);
  } finally {
    fs.unlink = originalUnlink;
    syncBuiltinESMExports();
  }
  const read = await readWorkItemAdoption(s.root, 'change');
  assert.equal(read.adoption.rawReply, s.rawReply);
  assert.equal(read.declarationMatch, 'matches');
  assert.deepEqual(read.issues, []);
  assert.equal(
    (await fs.readdir(join(s.taskPath, 'revisions'))).filter((n) => n.endsWith('.json')).length,
    1,
  );
  await unlocked(s.root);
});

test('archive corruption, forged fields and invalid graphs never become recovered adoption', async (t) => {
  for (const kind of [
    'payload-hash',
    'raw-reply',
    'proposal-hash',
    'task-id',
    'previous-hash',
    'duplicate-items',
    'cycle',
    'future-version',
    'pointer-hash',
  ]) {
    const s = await setup(t),
      saved = await save(s),
      record = JSON.parse(await fs.readFile(saved.path, 'utf8')),
      payload = record.workItemAdoption.payload;
    if (kind === 'payload-hash') payload.reason = 'An external change';
    if (kind === 'raw-reply')
      payload.rawReply = reply({ ...payload.proposal, summary: 'A different suggestion' });
    if (kind === 'proposal-hash') payload.proposalDigest = 'b'.repeat(64);
    if (kind === 'task-id') payload.taskId = 'other';
    if (kind === 'previous-hash') record.previousContractDigest = 'b'.repeat(64);
    if (kind === 'duplicate-items') payload.adoptedWorkItems.push(payload.adoptedWorkItems[0]);
    if (kind === 'cycle') payload.adoptedWorkItems[0].dependsOn = ['consumer'];
    if (kind === 'future-version') record.version = 9;
    if (kind !== 'payload-hash') record.workItemAdoption.digest = sha256(canonical(payload));
    saved.current.workItemAdoption.digest =
      kind === 'pointer-hash' ? 'b'.repeat(64) : record.workItemAdoption.digest;
    await json(saved.path, record);
    await json(s.contractPath, saved.current);
    const read = await readWorkItemAdoption(s.root, 'change');
    assert.equal(read.adoption, null, kind);
    assert.equal(read.declarationMatch, null, kind);
    assert.ok(read.issues.length, kind);
  }
});

test('missing or symlinked archives and escaping selectors are reported without guessing an older record', async (t) => {
  for (const kind of ['missing', 'file-symlink', 'directory-symlink']) {
    const s = await setup(t),
      saved = await save(s);
    if (kind === 'missing') await fs.unlink(saved.path);
    if (kind === 'file-symlink') {
      const copy = join(s.root, 'external-copy.json');
      await fs.copyFile(saved.path, copy);
      await fs.unlink(saved.path);
      await fs.symlink(copy, saved.path);
    }
    if (kind === 'directory-symlink') {
      const moved = join(s.root, 'moved-archives');
      await fs.rename(join(s.taskPath, 'revisions'), moved);
      await fs.symlink(moved, join(s.taskPath, 'revisions'));
    }
    const read = await readWorkItemAdoption(s.root, 'change');
    assert.deepEqual(read.reference, saved.current.workItemAdoption);
    assert.equal(read.adoption, null);
    assert.ok(read.issues.length);
  }
  const s = await setup(t);
  await assert.rejects(readWorkItemAdoption(s.root, 'change', { revision: '../contract' }));
  await assert.rejects(readWorkItemAdoption(s.root, '../other'));
});

test('native source identity is retained while missing or changed operation records become separate issues', async (t) => {
  const s = await setup(t),
    native = await nativeArchive(s),
    input = {
      source: { operation: native.operation },
      workItems: s.input.workItems,
      reason: s.input.reason,
    },
    preview = await previewWorkItemProposal(s.root, 'change', input);
  s.input = {
    ...input,
    expectedProposalDigest: preview.proposalDigest,
    expectedPreviewDigest: preview.previewDigest,
  };
  await save(s);
  const intact = await readWorkItemAdoption(s.root, 'change');
  assert.equal(intact.adoption.origin.kind, 'native');
  assert.equal(intact.adoption.origin.operation, native.operation);
  assert.equal(intact.adoption.rawReply, s.rawReply);
  assert.deepEqual(intact.issues, []);
  await put(join(native.directory, 'output.json'), '{changed output');
  const changed = await readWorkItemAdoption(s.root, 'change');
  assert.deepEqual(changed.adoption, intact.adoption);
  assert.equal(changed.declarationMatch, 'matches');
  assert.ok(changed.issues.some(({ path }) => path.includes(native.operation)));
  await fs.rm(native.directory, { recursive: true });
  const unavailable = await readWorkItemAdoption(s.root, 'change');
  assert.deepEqual(unavailable.adoption, intact.adoption);
  assert.equal(unavailable.declarationMatch, 'matches');
  assert.ok(unavailable.issues.some(({ path }) => path.includes(native.operation)));
});

test('large complete adoption archives remain discoverable as history summaries and exactly readable', async (t) => {
  const s = await setup(t, (proposal) => {
    proposal.summary = 'A'.repeat(4000);
    proposal.questions = Array.from({ length: 32 }, (_, i) => `Question ${i}: ` + 'B'.repeat(4000));
  });
  const saved = await save(s);
  assert.ok((await fs.stat(saved.path)).size > 256 * 1024);
  const shown = await showTask(s.root, 'change');
  assert.deepEqual(shown.issues, []);
  assert.equal(shown.revisions.length, 1);
  assert.equal(shown.revisions[0].content, 'locator-only');
  assert.equal(
    shown.revisions[0].recordPath,
    `clinx/tasks/change/revisions/${saved.result.revision}.json`,
  );
  assert.equal(shown.revisions[0].workItemAdoption.questions, 32);
  assert.ok(Buffer.byteLength(JSON.stringify(shown.revisions)) < 4096);
  const exact = await readWorkItemAdoption(s.root, 'change');
  assert.equal(exact.adoption.rawReply, s.rawReply);
  assert.equal(exact.adoption.proposal.questions.length, 32);
  assert.deepEqual(exact.issues, []);
});

test('archive or contract replacement during exact inspection preserves the first-read identity and rejects recovery', async (t) => {
  for (const kind of ['archive', 'contract']) {
    const s = await setup(t),
      saved = await save(s),
      originalOpen = fs.open,
      observedPath = kind === 'archive' ? saved.path : s.contractPath,
      originalBytes = await fs.readFile(saved.path);
    let reads = 0;
    fs.open = async (path, ...options) => {
      if (path === observedPath && ++reads === 2) await fs.appendFile(observedPath, '\n');
      return originalOpen(path, ...options);
    };
    syncBuiltinESMExports();
    let inspected;
    try {
      inspected = await readWorkItemAdoption(s.root, 'change');
    } finally {
      fs.open = originalOpen;
      syncBuiltinESMExports();
    }
    assert.equal(reads, 2, kind);
    assert.equal(inspected.recordDigest, sha256(originalBytes), kind);
    assert.equal(inspected.adoption, null, kind);
    assert.equal(inspected.declarationMatch, null, kind);
    assert.ok(
      inspected.issues.some(({ error }) => /changed during/.test(error)),
      kind,
    );
  }
});
