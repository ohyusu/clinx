import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { delegationFixture, waitFor } from './investigation-delegation-fixture.mjs';
import { json, put } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { reviewHostTurns } from '../dist/review-host-turns.js';
import {
  investigationDelegations,
  nativeInvestigationPolicyDigest,
} from '../dist/investigation-delegation.js';
import { readRequirementProposalSource } from '../dist/requirement-proposal-archive.js';
import { readInvestigationArchive } from '../dist/investigation-archive.js';
import { prepareInvestigation } from '../dist/investigations.js';

// This is an archive/protocol integration fixture, not a real model or a claim
// that its two synthetic preceding turns were executed by the native fixture.
async function completed(root, preview, binding, value) {
  const operation = preview.input.id;
  const directory = join(root, '.clinx/browser-host-operations/change', operation);
  const request = {
    version: 1,
    taskId: 'change',
    input: preview.input,
    createdAt: new Date().toISOString(),
    cwd: binding.cwd,
    checkout: binding.checkout,
    taskDigest: binding.taskDigest,
    continuationDigest: sha256(preview.markdown),
    socket: binding.socket,
  };
  const requestDigest = sha256(canonical(request));
  const turn = 'original-inquiry-fixture-turn-' + operation;
  const output = {
    version: 1,
    id: operation,
    taskId: 'change',
    requestDigest,
    threadId: request.input.session,
    turnId: turn,
    recordedAt: new Date().toISOString(),
    messages: [
      {
        id: 'original-final',
        text: JSON.stringify(value),
        truncated: false,
        phase: 'final_answer',
      },
    ],
    fileChanges: [],
    diff: null,
    incomplete: false,
  };
  const bytes = JSON.stringify(output) + '\n';
  await json(join(directory, 'request.json'), request);
  await put(join(directory, 'continuation.md'), preview.markdown);
  await put(join(directory, 'output.json'), bytes);
  await json(join(directory, 'result.json'), {
    version: 1,
    id: operation,
    taskId: 'change',
    requestDigest,
    state: 'completed',
    finishedAt: new Date().toISOString(),
    turn,
    error: null,
    outputDigest: sha256(bytes),
  });
}

async function setup(t, options = {}) {
  const s = await delegationFixture(t, options);
  const turns = await reviewHostTurns(s.root, s.endpoint.path);
  const child = investigationDelegations(s.root, { turns: () => turns, enabled: () => true });
  t.after(async () => {
    await child.stop();
    await turns.stop();
  });
  const initial = await turns.prepare('change', {
    session: s.state.session,
    purpose: 'requirement',
  });
  const inquiry = randomUUID();
  const adopted = turns.acquirePreparedDelegation(inquiry, 'change', initial.input);
  const binding = adopted.preview;
  const proposal = {
    version: 1,
    kind: 'clinx-requirement-proposal',
    taskId: 'change',
    basisDigest: initial.input.expectedDigest,
    summary: 'Inspect the retained original questions.',
    agreement: {
      title: 'Original fixture inquiry',
      outcome: 'Inspect current behavior before proposing changes.',
      scope: ['Original fixture source'],
      invariants: ['Do not change current behavior'],
      nonGoals: [],
    },
    questions: s.proposal.questions,
    citations: [{ kind: 'file', ...s.citation }],
    decisionReferences: [],
    supports: ['title', 'outcome', 'scope', 'invariants', 'nonGoals'].map((field) => ({
      path: '/agreement/' + field,
      citations: [0],
      decisions: [],
    })),
  };
  await completed(s.root, initial, binding, proposal);
  const source = await readRequirementProposalSource(s.root, 'change', {
    operation: initial.input.id,
  });
  const preparation = await prepareInvestigation(s.root, 'change', {
    id: randomUUID(),
    requirement: { operation: initial.input.id },
    expectedProposalDigest: source.proposalDigest,
  });
  const first = await adopted.lease.prepare(
    'change',
    {
      session: s.state.session,
      purpose: 'investigate',
      investigation: preparation.selection,
    },
    randomUUID(),
  );
  await completed(s.root, first, binding, { ...s.report, basisDigest: first.input.expectedDigest });
  const origin = await readInvestigationArchive(s.root, 'change', first.input.id);
  const startedAt = new Date(Date.now() - 2000).toISOString();
  const expiresAt = new Date(Date.parse(startedAt) + 900000).toISOString();
  const request = {
    version: 1,
    kind: 'clinx-requirement-inquiry-request',
    taskId: 'change',
    input: {
      version: 1,
      kind: 'clinx-requirement-inquiry',
      id: inquiry,
      expectedPreview: initial.input,
    },
    scope: 'understand-and-investigate',
    createdAt: startedAt,
    expiresAt,
    taskDigest: binding.taskDigest,
    sourceDigest: binding.sourceDigest,
    native: binding.native,
    policyDigest: nativeInvestigationPolicyDigest(binding.native),
    cwd: binding.cwd,
    checkout: binding.checkout,
    socket: binding.socket,
    investigationInput: preparation.selection.id,
    investigationOperation: first.input.id,
    delegation: randomUUID(),
    limits: { nativeTurns: 6, milliseconds: 900000, reads: 16, bytes: 2097152 },
  };
  const handoff = {
    version: 1,
    kind: 'clinx-requirement-inquiry-handoff',
    taskId: 'change',
    inquiry,
    requestDigest: sha256(canonical(request)),
    initialOperation: initial.input.id,
    investigation: preparation.selection,
    origin: { operation: origin.operation, reportDigest: origin.reportDigest },
    delegation: request.delegation,
    policyDigest: request.policyDigest,
    startedAt,
    expiresAt,
    precedingNativeTurns: 2,
    maximumNativeTurns: 6,
  };
  const parentPath = join(s.root, '.clinx/requirement-inquiries/change', inquiry);
  const prepared = {
    requestDigest: handoff.requestDigest,
    input: first.input,
    native: first.native,
    policyDigest: nativeInvestigationPolicyDigest(first.native),
    expiresAt: first.expiresAt,
  };
  await json(join(parentPath, 'request.json'), request);
  await json(join(parentPath, 'handoff.json'), handoff);
  await json(join(parentPath, 'investigation-prepared.json'), prepared);
  const input = {
    id: handoff.delegation,
    operation: origin.operation,
    expectedReportDigest: origin.reportDigest,
  };
  return {
    ...s,
    turns,
    child,
    lease: adopted.lease,
    request,
    handoff,
    input,
    prepared,
    parentPath,
  };
}

test('inquiry policy identity removes only the exact session-creation provenance marker', () => {
  const policy = {
    model: 'original-fixture-model',
    sandbox: { type: 'readOnly', networkAccess: false },
    approvalPolicy: 'on-request',
    approvalReviewer: 'user',
    reasoningEffort: 'high',
    serviceTier: 'original-fixture-tier',
    cwd: '/original-fixture',
  };
  const expected = nativeInvestigationPolicyDigest(policy);
  assert.equal(
    nativeInvestigationPolicyDigest({ ...policy, policyOrigin: 'session-creation' }),
    expected,
  );
  assert.equal(expected, sha256(canonical(policy)));
  for (const [key, value] of Object.entries({
    model: 'different-fixture-model',
    sandbox: { type: 'readOnly', networkAccess: true },
    approvalPolicy: 'never',
    approvalReviewer: 'different-reviewer',
    reasoningEffort: 'low',
    serviceTier: 'different-fixture-tier',
    cwd: '/another-fixture',
    additionalPolicy: 'must-still-be-bound',
  })) {
    assert.notEqual(nativeInvestigationPolicyDigest({ ...policy, [key]: value }), expected, key);
  }
  for (const policyOrigin of ['unknown', null, undefined, true, {}])
    assert.throws(
      () => nativeInvestigationPolicyDigest({ ...policy, policyOrigin }),
      /unknown provenance marker/,
    );
  for (const value of [null, [], 'read-only'])
    assert.throws(() => nativeInvestigationPolicyDigest(value), /must be an object/);
});

test(
  'an exact inquiry handoff keeps its lease, four remaining turns and common deadline',
  // Allow the actual linked native operations and read-only replay checks to
  // complete under concurrent load without changing the shared owner budget.
  { timeout: 90000 },
  async (t) => {
    const s = await setup(t);
    const result = await s.child.startFromInquiry('change', s.input, {
      lease: s.lease,
      turns: s.turns,
      handoff: s.handoff,
    });
    assert.equal(result.id, s.handoff.delegation);
    const finished = await waitFor(async () => {
      if (s.state.error) throw s.state.error;
      const state = await s.child.inspect('change', s.input.id);
      return ['completed', 'failed', 'unknown', 'stopped'].includes(state.state) ? state : null;
    });
    assert.equal(finished.state, 'completed', JSON.stringify(finished));
    const request = JSON.parse(
      await readFile(
        join(s.root, '.clinx/investigation-delegations/change', s.input.id, 'request.json'),
        'utf8',
      ),
    );
    assert.deepEqual(request.inquiry, s.handoff);
    assert.equal(request.expiresAt, s.request.expiresAt);
    assert.equal(request.limits.nativeTurns, 4);
    assert.ok(s.state.starts <= 4);
    const before = s.state.starts;
    const reader = investigationDelegations(s.root, { turns: () => s.turns, enabled: () => false });
    t.after(() => reader.stop());
    assert.equal((await reader.inspect('change', s.input.id)).state, 'completed');
    await assert.rejects(
      reader.startFromInquiry('change', s.input, {
        lease: s.lease,
        turns: s.turns,
        handoff: s.handoff,
      }),
      /already archived/,
    );
    assert.equal(s.state.starts, before);
    await json(join(s.parentPath, 'handoff.json'), {
      ...s.handoff,
      initialOperation: randomUUID(),
    });
    await assert.rejects(reader.inspect('change', s.input.id), /handoff/);
    assert.equal(s.state.starts, before, 'invalid historical membership never starts work');
    await json(join(s.parentPath, 'handoff.json'), s.handoff);
  },
);

test(
  'handoff rejection preserves the external lease and never starts a child for a changed parent',
  { timeout: 30000 },
  async (t) => {
    const s = await setup(t);
    const changed = { ...s.request, investigationInput: randomUUID() };
    const handoff = { ...s.handoff, requestDigest: sha256(canonical(changed)) };
    await json(join(s.parentPath, 'request.json'), changed);
    await json(join(s.parentPath, 'handoff.json'), handoff);
    await assert.rejects(
      s.child.startFromInquiry('change', s.input, { lease: s.lease, turns: s.turns, handoff }),
      /handoff does not match/,
    );
    assert.equal(s.state.starts, 0);
    // The failed child did not release ownership that still belongs to its parent.
    await assert.rejects(
      s.turns.prepare('change', { session: s.state.session }),
      /delegated operation owns/,
    );
    await s.lease.prepare('change', { session: s.state.session }, randomUUID());
    s.lease.release();
  },
);

test('inquiry handoff never extends an expired parent budget', { timeout: 30000 }, async (t) => {
  const s = await setup(t);
  const startedAt = new Date(Date.now() - 901000).toISOString();
  const expiresAt = new Date(Date.parse(startedAt) + 900000).toISOString();
  const request = { ...s.request, createdAt: startedAt, expiresAt };
  const handoff = { ...s.handoff, startedAt, expiresAt, requestDigest: sha256(canonical(request)) };
  await json(join(s.parentPath, 'request.json'), request);
  await json(join(s.parentPath, 'handoff.json'), handoff);
  await json(join(s.parentPath, 'investigation-prepared.json'), {
    ...s.prepared,
    requestDigest: handoff.requestDigest,
  });
  await assert.rejects(
    s.child.startFromInquiry('change', s.input, { lease: s.lease, turns: s.turns, handoff }),
    /time budget expired/,
  );
  assert.equal(s.state.starts, 0);
  await assert.rejects(
    s.turns.prepare('change', { session: s.state.session }),
    /delegated operation owns/,
  );
  s.lease.release();
});

test(
  'the first investigation keeps its own exact native snapshot',
  { timeout: 30000 },
  async (t) => {
    for (const kind of ['missing', 'different-raw-native', 'different-input', 'unknown-marker']) {
      await t.test(kind, async (t) => {
        const s = await setup(t);
        const path = join(s.parentPath, 'investigation-prepared.json');
        if (kind === 'missing') await rm(path);
        else {
          const prepared = structuredClone(s.prepared);
          if (kind === 'different-raw-native') {
            prepared.native = { ...prepared.native, policyOrigin: 'session-creation' };
            assert.equal(
              nativeInvestigationPolicyDigest(prepared.native),
              prepared.policyDigest,
              'equal effective policy does not substitute for this turn’s exact native digest',
            );
          } else if (kind === 'different-input') prepared.input.id = randomUUID();
          else prepared.native = { ...prepared.native, policyOrigin: 'unknown-origin' };
          await json(path, prepared);
        }
        await assert.rejects(
          s.child.startFromInquiry('change', s.input, {
            lease: s.lease,
            turns: s.turns,
            handoff: s.handoff,
          }),
          /handoff does not match|unknown provenance marker|ENOENT/,
        );
        assert.equal(s.state.starts, 0);
        await assert.rejects(
          s.turns.prepare('change', { session: s.state.session }),
          /delegated operation owns/,
        );
        s.lease.release();
      });
    }
  },
);

test(
  'changing the stored parent policy cannot establish a new child policy',
  { timeout: 30000 },
  async (t) => {
    const s = await setup(t);
    // Altering the handoff and parent hashes cannot detach policy from the exact
    // native digest already retained by the two completed original operations.
    const request = {
      ...s.request,
      native: { ...s.request.native, serviceTier: 'different-tier' },
    };
    request.policyDigest = nativeInvestigationPolicyDigest(request.native);
    const handoff = {
      ...s.handoff,
      policyDigest: request.policyDigest,
      requestDigest: sha256(canonical(request)),
    };
    await json(join(s.parentPath, 'request.json'), request);
    await json(join(s.parentPath, 'handoff.json'), handoff);
    await assert.rejects(
      s.child.startFromInquiry('change', s.input, { lease: s.lease, turns: s.turns, handoff }),
      /handoff does not match/,
    );
    assert.equal(s.state.starts, 0);
    s.lease.release();
  },
);

test('the first child turn must retain the parent native policy', { timeout: 30000 }, async (t) => {
  const options = {};
  const s = await setup(t, options);
  options.writable = true;
  await s.child.startFromInquiry('change', s.input, {
    lease: s.lease,
    turns: s.turns,
    handoff: s.handoff,
  });
  const result = await waitFor(async () => {
    const value = await s.child.inspect('change', s.input.id);
    return ['failed', 'unknown', 'stopped', 'completed'].includes(value.state) ? value : null;
  });
  assert.equal(result.state, 'unknown');
  assert.equal(result.activeOperationRequestReady, false);
  assert.equal(s.state.starts, 0, 'no child turn is submitted under a changed native policy');
});
