import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fixture, contract, json, put } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { openWorkspace } from '../dist/workspace.js';
import { readTask, reviseTask } from '../dist/task.js';
import { readCandidate, saveCandidate } from '../dist/experience-candidates.js';
import { teamAcceptanceItems } from '../dist/schema.js';
import {
  initTeamStore,
  addTeamMember,
  createTeamRequirement,
  reviseTeamRequirement,
  getTeamRequirement,
  addTeamCandidate,
  addTeamDecision,
  getTeamCandidate,
  getTeamEvent,
  listTeamWork,
} from '../dist/team-store.js';
import { startTeamServer } from '../dist/team-server.js';
import {
  previewTeamConnection,
  saveTeamConnection,
  inspectRemoteTeamCandidate,
} from '../dist/team-client.js';
import { previewTeamLink, saveTeamLink } from '../dist/team-links.js';
import {
  previewTeamScopeAdoption,
  saveTeamScopeAdoption,
  inspectTeamScopeAdoption,
  abandonTeamScopeAdoption,
  listTeamScopeAdoptions,
  TeamScopeNotRecordedError,
} from '../dist/team-scope-adoption.js';
import { previewTeamCandidatePublication, publishTeamCandidate } from '../dist/team-candidates.js';
import { previewTeamFeedbackAdoption, adoptTeamFeedback } from '../dist/team-feedback.js';
import { reviewTeamRequest } from '../dist/review-team.js';
import { verify } from '../dist/verify.js';
import { inspectReceiptArtifacts } from '../dist/review-receipts.js';
import { addFeedback } from '../dist/feedback.js';
import { feedbackIndex, readFeedback } from '../dist/feedback-store.js';
import { inspectFeedbackContinuation } from '../dist/feedback-continuation.js';

const criteria = [
  { id: 'read', text: 'Read the original result' },
  { id: 'recover', text: 'Recover a failed save' },
];
async function relay(t, upstream) {
  const control = { requirementReads: 0, beforeRequirement: null };
  const server = createServer(async (request, response) => {
    try {
      if (request.method === 'GET' && request.url === '/api/team/requirements/shared') {
        control.requirementReads++;
        if (control.beforeRequirement) await control.beforeRequirement(control.requirementReads);
      }
      const chunks = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks);
      const remote = await fetch(upstream + request.url, {
        method: request.method,
        headers: {
          Authorization: request.headers.authorization,
          Origin: upstream,
          ...(body.length ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body.length ? { body } : {}),
      });
      response.writeHead(remote.status, { 'Content-Type': 'application/json' });
      response.end(await remote.text());
    } catch {
      response.destroy();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return { control, origin: 'http://127.0.0.1:' + server.address().port };
}
async function setup(t, acceptance = criteria) {
  const root = await fs.realpath(await fixture());
  const store = await fs.mkdtemp(join(tmpdir(), 'clinx-scope-team-'));
  const secrets = await fs.mkdtemp(join(tmpdir(), 'clinx-scope-credential-'));
  const initial = {
    ...contract(),
    mode: 'design',
    sources: ['main'],
    authority: ['Inspect fixture only'],
    intake: { text: 'Original user request', state: 'needs-review' },
    context: [],
    scenarios: [
      {
        id: 'local-journey',
        title: 'Local behavior',
        surfaces: ['web'],
        entry: 'Open fixture',
        preconditions: [],
        steps: ['Inspect local behavior'],
        expected: ['Behavior remains'],
        recovery: 'Keep local record',
        obligations: ['behavior'],
      },
    ],
  };
  await json(join(root, 'clinx/tasks/change/contract.json'), initial);
  await initTeamStore(store, { name: 'Isolated scope acceptance team' });
  const author = await addTeamMember(store, { id: 'author', name: 'Author', role: 'maintainer' });
  const reviewer = await addTeamMember(store, {
    id: 'reviewer',
    name: 'Reviewer',
    role: 'reviewer',
  });
  await createTeamRequirement(store, author.credential, {
    requestId: randomUUID(),
    requirement: {
      id: 'shared',
      title: 'Shared work',
      outcome: 'Deliver a readable and recoverable result',
      acceptance,
    },
  });
  const server = await startTeamServer(store);
  t.after(async () => {
    await server.close();
    await Promise.all(
      [root, store, secrets].map((path) => fs.rm(path, { recursive: true, force: true })),
    );
  });
  const proxy = await relay(t, server.origin);
  const credentialFile = join(secrets, 'author.json');
  await json(credentialFile, author);
  await fs.chmod(credentialFile, 0o600);
  const connectionInput = {
    id: randomUUID(),
    name: 'Author fixture',
    origin: proxy.origin,
    credentialFile,
    allowLoopback: true,
  };
  const cp = await previewTeamConnection(root, connectionInput);
  const connection = (await saveTeamConnection(root, connectionInput, cp.digest)).record;
  const linkInput = {
    id: randomUUID(),
    connectionId: connection.id,
    requirementId: 'shared',
    taskId: 'change',
    mode: 'existing',
  };
  const lp = await previewTeamLink(root, linkInput);
  const link = (await saveTeamLink(root, linkInput, lp.digest)).record;
  const requirement = async () =>
    (await getTeamRequirement(store, author.credential, 'shared')).requirement;
  const revise = async (acceptance, title = 'Shared work') => {
    const current = await requirement();
    return reviseTeamRequirement(store, author.credential, 'shared', {
      requestId: randomUUID(),
      expectedRevision: current.revision,
      reason: 'Reviewed fixture scope update',
      content: { title, outcome: 'Deliver a readable and recoverable result', acceptance },
    });
  };
  return {
    root,
    store,
    secrets,
    server,
    proxy,
    author,
    reviewer,
    connection,
    link,
    requirement,
    revise,
    initial,
  };
}
async function adopt(s) {
  const preview = await previewTeamScopeAdoption(s.root, 'change', { linkId: s.link.id });
  const saved = await saveTeamScopeAdoption(s.root, 'change', preview.input, preview.digest);
  assert.equal(saved.applied, true);
  return { preview, saved };
}
async function candidate(s) {
  const id = randomUUID();
  await put(join(s.root, '.clinx/inbox/build.json'), '{"build":"scope-fixture"}');
  await put(join(s.root, '.clinx/inbox/result.md'), '# Exact scope fixture\n');
  await saveCandidate(s.root, 'change', {
    version: 1,
    id,
    title: 'Scope fixture result',
    producer: { kind: 'external', identity: 'fixture', description: 'Isolated authored bytes' },
    components: [
      {
        id: 'document',
        title: 'Document',
        build: {
          identity: 'scope-fixture',
          inputs: [
            {
              source: 'main',
              scope: 'Synthetic source',
              files: [{ path: 'src/input.txt', sha256: sha256('baseline') }],
            },
          ],
          configuration: [],
          records: ['build'],
        },
        artifacts: ['document'],
        dependsOn: [],
      },
    ],
    artifacts: [{ id: 'document', kind: 'local', original: 'document' }],
    entries: [
      {
        id: 'preview',
        title: 'Reference',
        kind: 'web',
        url: 'https://example.test/fixture',
        components: ['document'],
      },
    ],
    originals: [
      { id: 'build', path: '.clinx/inbox/build.json', description: 'Build record' },
      { id: 'document', path: '.clinx/inbox/result.md', description: 'Original document' },
    ],
    limitations: ['Synthetic test only'],
  });
  const saved = await readCandidate(s.root, 'change', id);
  return { id, digest: saved.digest, component: 'document' };
}
async function directCandidate(s, id = 'selected-result') {
  const req = await s.requirement();
  await addTeamCandidate(s.store, s.author.credential, 'shared', {
    requestId: randomUUID(),
    expectedRevision: req.revision,
    candidate: {
      id,
      requirementRevision: req.contentRevision,
      sourceRevision: 'fixture-source',
      artifactRevision: 'fixed-result',
      url: 'https://example.test/result',
      summary: 'Exact isolated member reference',
    },
  });
  return getTeamCandidate(s.store, s.author.credential, 'shared', id);
}
async function decision(s, selected, acceptanceId, verdict, reason = 'Isolated review') {
  const req = await s.requirement();
  return addTeamDecision(s.store, s.reviewer.credential, 'shared', {
    requestId: randomUUID(),
    expectedRevision: req.revision,
    decision: {
      kind: 'acceptance',
      requirementRevision: selected.event.requirementRevision,
      candidate: { id: selected.event.data.id, digest: selected.event.data.digest },
      acceptanceId,
      verdict,
      reason,
    },
  });
}

test('legacy acceptance normalization never rewrites historical candidate/event identities', async (t) => {
  const s = await setup(t, ['Legacy readable result']);
  const original = await directCandidate(s);
  const raw = await getTeamEvent(s.store, s.author.credential, 'shared', original.event.id);
  assert.deepEqual(teamAcceptanceItems(await s.requirement()), [
    { id: 'legacy-r1-i1', text: 'Legacy readable result' },
  ]);
  await s.revise([{ id: 'legacy-r1-i1', text: 'Legacy readable result' }]);
  const old = await getTeamCandidate(
    s.store,
    s.author.credential,
    'shared',
    'selected-result',
    original.event.data.digest,
  );
  assert.equal(old.digest, raw.digest);
  assert.equal(old.event.data.digest, original.event.data.digest);
  assert.equal(old.event.review.appliesToCurrentRequirement, false);
  assert.equal(old.event.review.items[0].id, 'legacy-r1-i1');
  await assert.rejects(decision(s, original, 'legacy-r1-i1', 'accepted'), /current|revision/i);
  await assert.rejects(s.revise(['Legacy readable result']), /identit/i);
});

test('partial review, needs-work and all-accepted share the candidate/work projection', async (t) => {
  const s = await setup(t);
  const selected = await directCandidate(s);
  await decision(s, selected, 'read', 'accepted');
  let observed = await getTeamCandidate(
    s.store,
    s.author.credential,
    'shared',
    selected.event.data.id,
  );
  assert.equal(observed.event.review.acceptedCount, 1);
  assert.equal(observed.event.review.pending, true);
  assert.equal(
    (await listTeamWork(s.store, s.author.credential, { limit: 50 })).items[0].summary
      .pendingCandidateCount,
    1,
  );
  const needs = await decision(s, selected, 'recover', 'needs-work', 'The saved change is lost');
  observed = await inspectRemoteTeamCandidate(
    s.root,
    s.connection.id,
    'shared',
    selected.event.data.id,
    selected.event.data.digest,
  );
  assert.equal(observed.event.review.state, 'needs-work');
  assert.equal(observed.event.review.pending, false);
  assert.equal(
    (await getTeamEvent(s.store, s.author.credential, 'shared', needs.receipt.eventId)).event.data
      .kind,
    'acceptance',
  );
  assert.equal(
    (await listTeamWork(s.store, s.author.credential, { limit: 50 })).items[0].summary
      .openFeedbackCount,
    1,
  );
  await decision(s, selected, 'recover', 'accepted', 'Retested exact original result');
  assert.equal(
    (await getTeamCandidate(s.store, s.author.credential, 'shared', selected.event.data.id)).event
      .review.state,
    'accepted',
  );
  await s.revise([...criteria].reverse());
  assert.equal(
    (await getTeamCandidate(s.store, s.author.credential, 'shared', selected.event.data.id)).event
      .review.appliesToCurrentRequirement,
    false,
  );
});

test('scope adoption updates the real contract and keeps unrelated authority, claims and journeys', async (t) => {
  const s = await setup(t);
  const before = (await readTask(await openWorkspace(s.root), 'change')).task;
  const first = await adopt(s);
  let current = (await readTask(await openWorkspace(s.root), 'change')).task;
  for (const field of ['mode', 'sources', 'authority', 'intake', 'context', 'scenarios'])
    assert.deepEqual(current[field], before[field], field);
  assert.deepEqual(
    current.obligations.find((item) => item.id === 'behavior'),
    before.obligations[0],
  );
  const mapping = current.teamScopes[0].acceptance;
  assert.equal(current.obligations.length, 3);
  assert.equal(current.teamScopes[0].adoption.digest, first.saved.digest);
  for (const item of mapping)
    assert.equal(
      'external' in current.obligations.find((row) => row.id === item.obligationId),
      true,
    );
  assert.equal(
    (await previewTeamScopeAdoption(s.root, 'change', { linkId: s.link.id })).alreadyCurrent,
    true,
  );
  await s.revise([{ id: 'recover', text: 'Recover without losing content' }, criteria[0]]);
  const second = await adopt(s);
  current = (await readTask(await openWorkspace(s.root), 'change')).task;
  assert.equal(current.obligations.length, 3);
  assert.deepEqual(current.scenarios, before.scenarios);
  assert.equal(current.teamScopes[0].contentRevision, 2);
  assert.equal(
    current.teamScopes[0].acceptance.find((row) => row.id === 'recover').obligationId,
    mapping.find((row) => row.id === 'recover').obligationId,
  );
  assert.equal(second.preview.criteria.find((row) => row.id === 'recover').change, 'changed');
  assert.equal(
    (await listTeamScopeAdoptions(s.root, 'change', s.link.id)).items[0].requirement
      .contentRevision,
    2,
  );
  assert.equal(
    (await saveTeamScopeAdoption(s.root, 'change', second.preview.input, second.preview.digest))
      .applied,
    true,
  );
});

test('scope refusal before reservation reports notRecorded without changing contract', async (t) => {
  const s = await setup(t);
  const preview = await previewTeamScopeAdoption(s.root, 'change', { linkId: s.link.id });
  await s.revise([{ id: 'read', text: 'A newer requirement' }]);
  const before = await fs.readFile(join(s.root, 'clinx/tasks/change/contract.json'));
  const reply = await reviewTeamRequest({
    root: s.root,
    taskId: 'change',
    pathname: '/api/team/scope',
    method: 'POST',
    options: { allowTeamWrites: true, allowTaskWrites: true },
    readBody: async () => ({ input: preview.input, expectedPreviewDigest: preview.digest }),
  });
  assert.equal(reply.body.notRecorded, true);
  assert.equal(reply.status, 400);
  assert.deepEqual(await fs.readFile(join(s.root, 'clinx/tasks/change/contract.json')), before);
  const absent = await inspectTeamScopeAdoption(s.root, 'change', preview.input.id);
  assert.equal(absent.state, 'absent');
  assert.match(absent.issue, /may still be preparing/);
  await assert.rejects(
    saveTeamScopeAdoption(s.root, 'change', preview.input, preview.digest),
    TeamScopeNotRecordedError,
  );
});

test('known post-reservation CAS rejection is a terminal record and a fresh preview can recover', async (t) => {
  const s = await setup(t);
  const preview = await previewTeamScopeAdoption(s.root, 'change', { linkId: s.link.id });
  const rejectRead = s.proxy.control.requirementReads + 2;
  s.proxy.control.beforeRequirement = async (read) => {
    if (read === rejectRead) await s.revise([{ id: 'read', text: 'Changed just before commit' }]);
  };
  const rejected = await saveTeamScopeAdoption(s.root, 'change', preview.input, preview.digest);
  assert.equal(rejected.state, 'rejected');
  assert.equal(rejected.recorded, true);
  assert.equal(rejected.applied, false);
  assert.equal(rejected.canStartNewPreview, true);
  const reads = s.proxy.control.requirementReads;
  assert.equal(
    (await saveTeamScopeAdoption(s.root, 'change', preview.input, preview.digest)).state,
    'rejected',
  );
  assert.equal(s.proxy.control.requirementReads, reads);
  s.proxy.control.beforeRequirement = null;
  const fresh = await adopt(s);
  assert.notEqual(fresh.preview.input.id, preview.input.id);
  assert.equal(fresh.saved.requirement.contentRevision, 2);
});

test('an archived but unselected contract commit remains unknown and never replays', async (t) => {
  const s = await setup(t);
  const preview = await previewTeamScopeAdoption(s.root, 'change', { linkId: s.link.id });
  const originalRename = fs.rename;
  let fault = true;
  fs.rename = async (from, to) => {
    if (fault && String(to) === join(s.root, 'clinx/tasks/change/contract.json')) {
      fault = false;
      throw Object.assign(new Error('Injected pre-contract rename failure'), { code: 'EIO' });
    }
    return originalRename(from, to);
  };
  syncBuiltinESMExports();
  let result;
  try {
    result = await saveTeamScopeAdoption(s.root, 'change', preview.input, preview.digest);
  } finally {
    fs.rename = originalRename;
    syncBuiltinESMExports();
  }
  assert.equal(fault, false);
  assert.equal(result.state, 'unknown');
  assert.equal(result.applied, false);
  assert.equal(result.canStartNewPreview, false);
  const before = await fs.readFile(join(s.root, 'clinx/tasks/change/contract.json'));
  assert.equal(
    (await saveTeamScopeAdoption(s.root, 'change', preview.input, preview.digest)).state,
    'unknown',
  );
  assert.deepEqual(await fs.readFile(join(s.root, 'clinx/tasks/change/contract.json')), before);
});

test('publication uses the adopted new version, rejects old result bindings and carries exact selected checks', async (t) => {
  const s = await setup(t);
  await adopt(s);
  const oldCandidate = await candidate(s);
  await s.revise([
    { id: 'read', text: 'Read the newest exact document' },
    { id: 'recover', text: 'Recover a failed save' },
  ]);
  await adopt(s);
  const inputFor = (selected) => ({
    requestId: randomUUID(),
    linkId: s.link.id,
    candidate: selected,
    url: 'https://example.test/exact',
  });
  await assert.rejects(
    previewTeamCandidatePublication(s.root, inputFor(oldCandidate)),
    /captured before/,
  );
  const currentCandidate = await candidate(s);
  const unresolved = await previewTeamCandidatePublication(s.root, inputFor(currentCandidate));
  assert.equal(unresolved.candidate.requirementRevision, 2);
  assert.equal(unresolved.requirement.contentRevision, 2);
  assert.equal(
    unresolved.candidate.evidence.items.every((item) => item.disposition === 'unresolved'),
    true,
  );
  let workspace = await openWorkspace(s.root);
  const current = await readTask(workspace, 'change');
  const mapped = new Set(current.task.teamScopes[0].acceptance.map((item) => item.obligationId));
  const next = {
    ...current.task,
    obligations: current.task.obligations.map((item) =>
      mapped.has(item.id)
        ? { id: item.id, description: item.description, claims: item.claims, checks: ['unit'] }
        : item,
    ),
  };
  await reviseTask(workspace, 'change', next, 'Attach explicit fixture checks');
  const selected = await candidate(s);
  workspace = await openWorkspace(s.root);
  const checked = await verify(workspace, 'change', 'local', { handleSignals: false });
  const receipt = await inspectReceiptArtifacts(s.root, 'change', checked.receipt);
  const input = {
    ...inputFor(selected),
    verification: { receipt: checked.receipt, claim: 'local', digest: receipt.receiptDigest },
  };
  const preview = await previewTeamCandidatePublication(s.root, input);
  assert.equal(preview.candidate.evidence.verification.applicability, 'current');
  assert.equal(
    preview.candidate.evidence.items.every((item) => item.disposition === 'satisfied'),
    true,
  );
  const published = await publishTeamCandidate(s.root, input, preview.digest);
  assert.equal(published.state, 'confirmed');
  const exact = await getTeamCandidate(s.store, s.author.credential, 'shared', input.requestId);
  assert.equal(exact.event.data.requirementRevision, 2);
  const needs = await decision(
    s,
    exact,
    'recover',
    'needs-work',
    'Save recovery still loses changes',
  );
  const feedback = await getTeamEvent(
    s.store,
    s.author.credential,
    'shared',
    needs.receipt.eventId,
  );
  const adoptionInput = {
    id: randomUUID(),
    linkId: s.link.id,
    event: { id: feedback.event.id, digest: feedback.digest },
  };
  const adoption = await previewTeamFeedbackAdoption(s.root, adoptionInput);
  const saved = await adoptTeamFeedback(s.root, adoptionInput, adoption.digest);
  assert.equal(saved.state, 'saved');
  assert.equal(saved.record.remote.requirement.contentRevision, 2);
  assert.equal(saved.record.mapping.localCandidate.id, selected.id);
  await put(join(s.root, 'src/input.txt'), 'changed after selected checks');
  const stale = await previewTeamCandidatePublication(s.root, {
    ...input,
    requestId: randomUUID(),
  });
  assert.equal(stale.candidate.evidence.verification.applicability, 'stale');
  assert.equal(
    stale.candidate.evidence.items.every((item) => item.disposition === 'unresolved'),
    true,
  );
});

test('ordinary feedback continuation pins original event bytes and does not create new reports', async (t) => {
  const root = await fs.realpath(await fixture());
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await addFeedback(root, 'change', {
    id: 'ordinary',
    title: 'Pinned issue',
    reporter: 'Fixture',
    reportedAt: '2026-01-01T00:00:00Z',
    target: { identity: 'Fixture', revision: 'original' },
    actual: 'Saved change disappears',
    expected: 'Keep the original change',
    steps: ['Save and reopen'],
  });
  const index = await feedbackIndex(root, 'change');
  const row = index.records.find((item) => item.id === 'ordinary');
  const feedback = await readFeedback(root, 'change', 'ordinary');
  assert.deepEqual(row.selection, { sequence: feedback.latest.sequence, digest: feedback.digest });
  const exact = await inspectFeedbackContinuation(root, 'change', { id: row.id, ...row.selection });
  assert.equal(exact.executed, false);
  assert.equal(exact.nextAction.prepareFields.feedback, 'ordinary');
  assert.deepEqual(exact.nextAction.prepareFields.feedbackSelection, row.selection);
  await assert.rejects(
    inspectFeedbackContinuation(root, 'change', {
      id: row.id,
      ...row.selection,
      digest: '0'.repeat(64),
    }),
    /selected feedback changed/,
  );
  assert.equal((await feedbackIndex(root, 'change')).records.length, 1);
});
test('a process exit after reservation can be explicitly ended without replaying adoption', async (t) => {
  const s = await setup(t);
  const preview = await previewTeamScopeAdoption(s.root, 'change', { linkId: s.link.id });
  const script = [
    "import fs from 'node:fs/promises';",
    "import {syncBuiltinESMExports} from 'node:module';",
    'const [moduleUrl,root,input,digest]=process.argv.slice(1);',
    'const {saveTeamScopeAdoption}=await import(moduleUrl);',
    'const unlink=fs.unlink;let interrupted=false;',
    "fs.unlink=async path=>{const value=await unlink(path);if(!interrupted&&String(path)===root+'/.clinx/write.lock'){interrupted=true;process.exit(77);}return value;};",
    'syncBuiltinESMExports();',
    "await saveTeamScopeAdoption(root,'change',JSON.parse(input),digest);process.exit(78);",
  ].join('\n');
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      script,
      new URL('../dist/team-scope-adoption.js', import.meta.url).href,
      s.root,
      JSON.stringify(preview.input),
      preview.digest,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let errors = '';
  child.stderr.on('data', (chunk) => (errors += chunk.toString()));
  const [exit] = await once(child, 'exit');
  assert.equal(exit, 77, errors);
  const pending = await inspectTeamScopeAdoption(s.root, 'change', preview.input.id);
  assert.equal(pending.state, 'unknown');
  assert.equal(pending.canAbandon, true);
  const ended = await abandonTeamScopeAdoption(s.root, 'change', preview.input.id, pending.digest);
  assert.equal(ended.state, 'rejected');
  assert.equal(ended.applied, false);
  assert.equal(
    (await saveTeamScopeAdoption(s.root, 'change', preview.input, preview.digest)).state,
    'rejected',
  );
  await adopt(s);
});

test('a late reserved writer cannot commit after explicit abandonment', async (t) => {
  const s = await setup(t);
  const preview = await previewTeamScopeAdoption(s.root, 'change', { linkId: s.link.id });
  const originalUnlink = fs.unlink;
  let release,
    signal,
    paused = false;
  const gate = new Promise((resolve) => (release = resolve)),
    arrived = new Promise((resolve) => (signal = resolve));
  fs.unlink = async (path) => {
    const result = await originalUnlink(path);
    if (!paused && String(path) === join(s.root, '.clinx/write.lock')) {
      paused = true;
      signal();
      await gate;
    }
    return result;
  };
  syncBuiltinESMExports();
  const writer = saveTeamScopeAdoption(s.root, 'change', preview.input, preview.digest);
  let ended, late;
  try {
    await arrived;
    const pending = await inspectTeamScopeAdoption(s.root, 'change', preview.input.id);
    ended = await abandonTeamScopeAdoption(s.root, 'change', preview.input.id, pending.digest);
    release();
    late = await writer;
  } finally {
    release();
    fs.unlink = originalUnlink;
    syncBuiltinESMExports();
  }
  assert.equal(ended.state, 'rejected');
  assert.equal(late.state, 'rejected');
  assert.equal((await readTask(await openWorkspace(s.root), 'change')).task.teamScopes, undefined);
});
