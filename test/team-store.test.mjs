import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import {
  initTeamStore,
  addTeamMember,
  listTeamMembers,
  rotateTeamMemberCredential,
  revokeTeamMember,
  getTeamIdentity,
  createTeamRequirement,
  reviseTeamRequirement,
  addTeamCandidate,
  addTeamDecision,
  addTeamFeedback,
  listTeamRequirements,
  getTeamRequirement,
  listTeamEvents,
  getTeamRequestReceipt,
  getTeamMemberDirectory,
  getTeamResponsibility,
  changeTeamResponsibility,
  getTeamEvent,
  addTeamFeedbackHandling,
  getTeamFeedbackHandling,
  listTeamWork,
} from '../dist/team-store.js';

const errorCode = (code) => (error) => error.code === code;
const content = (title = 'Retry a saved change') => ({
  title,
  outcome: 'A consumer can recover a failed save without losing their change.',
  acceptance: ['The original change remains available after a failed save.'],
});
const createInput = (id = 'recover-save') => ({
  requestId: randomUUID(),
  requirement: {
    id,
    ...content(),
    externalRef: {
      workspaceId: 'local-workspace',
      taskId: 'local-task',
      taskDigest: 'a'.repeat(64),
    },
  },
});
const candidateInput = (expectedRevision = 1, id = 'candidate-a', requirementRevision = 1) => ({
  requestId: randomUUID(),
  expectedRevision,
  candidate: {
    id,
    requirementRevision,
    sourceRevision: 'git-commit-fixture',
    artifactRevision: 'build-fixture-1',
    url: 'https://example.test/results/fixture',
    summary: 'Member supplied fixture result',
    sha256: 'b'.repeat(64),
  },
});
async function setup(t) {
  const root = await fs.mkdtemp(join(tmpdir(), 'clinx-team-store-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const workspace = await initTeamStore(root, { name: 'Synthetic team workspace' });
  const members = {};
  for (const role of ['maintainer', 'contributor', 'reviewer', 'viewer'])
    members[role] = await addTeamMember(root, { id: role, name: 'Fixture ' + role, role });
  return { root, workspace, members, token: members.contributor.credential };
}
async function selected(root, token, id = 'recover-save') {
  const events = await listTeamEvents(root, token, id, { kind: 'candidate', order: 'desc' });
  const candidate = events.items[0].data;
  return { id: candidate.id, digest: candidate.digest };
}

test('responsibility requires self-claim and an exact handoff accepted by its target', async (t) => {
  const { root, token, members } = await setup(t);
  const next = await addTeamMember(root, { id: 'next', name: 'Next owner', role: 'contributor' });
  const original = createInput();
  await createTeamRequirement(root, token, original);
  assert.deepEqual((await getTeamResponsibility(root, token, 'recover-save')).responsibility, {
    owner: null,
    pendingHandoff: null,
    lastEvent: null,
  });
  const claim = {
    requestId: randomUUID(),
    expectedRevision: 1,
    responsibility: { action: 'claim', reason: 'I will deliver this work.' },
  };
  await changeTeamResponsibility(root, token, 'recover-save', claim);
  for (const credential of [next.credential, members.maintainer.credential])
    await assert.rejects(
      changeTeamResponsibility(root, credential, 'recover-save', {
        requestId: randomUUID(),
        expectedRevision: 2,
        responsibility: { action: 'claim', reason: 'Cannot take an occupied responsibility.' },
      }),
      errorCode('conflict'),
    );
  await assert.rejects(
    changeTeamResponsibility(root, next.credential, 'recover-save', {
      requestId: randomUUID(),
      expectedRevision: 2,
      responsibility: { action: 'offer', toMemberId: 'maintainer', reason: 'Not my work.' },
    }),
    errorCode('forbidden'),
  );
  await assert.rejects(
    changeTeamResponsibility(root, token, 'recover-save', {
      requestId: randomUUID(),
      expectedRevision: 2,
      responsibility: {
        action: 'offer',
        toMemberId: 'viewer',
        reason: 'A viewer cannot own delivery.',
      },
    }),
    errorCode('conflict'),
  );
  const offer = {
    requestId: randomUUID(),
    expectedRevision: 2,
    responsibility: { action: 'offer', toMemberId: 'next', reason: 'Please take over delivery.' },
  };
  const offered = await changeTeamResponsibility(root, token, 'recover-save', offer);
  const pending = await getTeamResponsibility(root, token, 'recover-save');
  assert.equal(pending.responsibility.owner.id, 'contributor');
  assert.equal(pending.responsibility.pendingHandoff.to.id, 'next');
  const reference = {
    id: pending.responsibility.pendingHandoff.id,
    digest: pending.responsibility.pendingHandoff.digest,
  };
  for (const credential of [token, members.maintainer.credential])
    await assert.rejects(
      changeTeamResponsibility(root, credential, 'recover-save', {
        requestId: randomUUID(),
        expectedRevision: 3,
        responsibility: {
          action: 'accept',
          offer: reference,
          reason: 'Only the target can accept.',
        },
      }),
      errorCode('forbidden'),
    );
  await assert.rejects(
    changeTeamResponsibility(root, next.credential, 'recover-save', {
      requestId: randomUUID(),
      expectedRevision: 3,
      responsibility: {
        action: 'accept',
        offer: { ...reference, digest: '0'.repeat(64) },
        reason: 'The original offer bytes must match.',
      },
    }),
    errorCode('conflict'),
  );
  await changeTeamResponsibility(root, next.credential, 'recover-save', {
    requestId: randomUUID(),
    expectedRevision: 3,
    responsibility: { action: 'accept', offer: reference, reason: 'I accept the current handoff.' },
  });
  const accepted = await getTeamResponsibility(root, token, 'recover-save');
  assert.equal(accepted.responsibility.owner.id, 'next');
  assert.equal(accepted.responsibility.pendingHandoff, null);
  assert.deepEqual(
    (await changeTeamResponsibility(root, token, 'recover-save', offer)).receipt,
    offered.receipt,
  );
  assert.equal((await changeTeamResponsibility(root, token, 'recover-save', claim)).replayed, true);
  await assert.rejects(
    changeTeamResponsibility(root, token, 'recover-save', {
      requestId: randomUUID(),
      expectedRevision: 4,
      responsibility: {
        action: 'release',
        reason: 'The previous owner cannot release another owner.',
      },
    }),
    errorCode('forbidden'),
  );
  const release = {
    requestId: randomUUID(),
    expectedRevision: 4,
    responsibility: { action: 'release', reason: 'Delivery responsibility is available again.' },
  };
  await changeTeamResponsibility(root, next.credential, 'recover-save', release);
  await changeTeamResponsibility(root, token, 'recover-save', {
    requestId: randomUUID(),
    expectedRevision: 5,
    responsibility: { action: 'claim', reason: 'A new explicit responsibility.' },
  });
  assert.equal(
    (await changeTeamResponsibility(root, next.credential, 'recover-save', release)).replayed,
    true,
  );
  const final = await getTeamRequirement(root, token, 'recover-save');
  assert.deepEqual(final.requirement.externalRef, original.requirement.externalRef);
  assert.equal(final.requirement.contentRevision, 1);
  assert.equal(
    (await getTeamResponsibility(root, token, 'recover-save')).responsibility.owner.id,
    'contributor',
  );
  assert.equal('execution' in final.requirement, false);
});

test('competing claims cannot steal responsibility and a revoked target cannot accept', async (t) => {
  const { root, token, members } = await setup(t);
  const next = await addTeamMember(root, { id: 'next', name: 'Next owner', role: 'contributor' });
  await createTeamRequirement(root, token, createInput());
  const first = {
    requestId: randomUUID(),
    expectedRevision: 1,
    responsibility: { action: 'claim', reason: 'First concurrent claim.' },
  };
  const second = {
    ...first,
    requestId: randomUUID(),
    responsibility: { action: 'claim', reason: 'Second concurrent claim.' },
  };
  const results = await Promise.allSettled([
    changeTeamResponsibility(root, token, 'recover-save', first),
    changeTeamResponsibility(root, next.credential, 'recover-save', second),
  ]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  const loserIndex = results.findIndex((result) => result.status === 'rejected');
  assert.ok(['conflict', 'busy'].includes(results[loserIndex].reason.code));
  const loser = loserIndex === 0 ? members.contributor : next;
  const loserInput = loserIndex === 0 ? first : second;
  const owner = loserIndex === 0 ? next : members.contributor;
  await assert.rejects(
    changeTeamResponsibility(root, loser.credential, 'recover-save', loserInput),
    errorCode('conflict'),
  );
  await assert.rejects(
    getTeamRequestReceipt(root, token, 'recover-save', loserInput.requestId),
    errorCode('not_found'),
  );
  await changeTeamResponsibility(root, owner.credential, 'recover-save', {
    requestId: randomUUID(),
    expectedRevision: 2,
    responsibility: {
      action: 'offer',
      toMemberId: loser.member.id,
      reason: 'A deliberate handoff.',
    },
  });
  const offer = (await getTeamResponsibility(root, members.maintainer.credential, 'recover-save'))
    .responsibility.pendingHandoff;
  await revokeTeamMember(root, loser.member.id);
  await assert.rejects(
    changeTeamResponsibility(root, loser.credential, 'recover-save', {
      requestId: randomUUID(),
      expectedRevision: 3,
      responsibility: {
        action: 'accept',
        offer: { id: offer.id, digest: offer.digest },
        reason: 'Revocation applies to an already offered handoff.',
      },
    }),
    errorCode('unauthorized'),
  );
  await changeTeamResponsibility(root, members.maintainer.credential, 'recover-save', {
    requestId: randomUUID(),
    expectedRevision: 3,
    responsibility: {
      action: 'cancel',
      offer: { id: offer.id, digest: offer.digest },
      reason: 'The target is unavailable; preserve the existing owner.',
    },
  });
  const current = await getTeamResponsibility(root, members.maintainer.credential, 'recover-save');
  assert.equal(current.responsibility.owner.id, owner.member.id);
  assert.equal(current.responsibility.pendingHandoff, null);
  await changeTeamResponsibility(root, members.maintainer.credential, 'recover-save', {
    requestId: randomUUID(),
    expectedRevision: 4,
    responsibility: {
      action: 'release',
      reason: 'Explicit administrative release, not process cancellation.',
    },
  });
  assert.equal(
    (await getTeamResponsibility(root, members.maintainer.credential, 'recover-save'))
      .responsibility.owner,
    null,
  );
});

test('feedback handling binds an actionable event, its version and an exact candidate without accepting it', async (t) => {
  const { root, token, members } = await setup(t);
  const other = await addTeamMember(root, {
    id: 'other',
    name: 'Other contributor',
    role: 'contributor',
  });
  await createTeamRequirement(root, token, createInput());
  await changeTeamResponsibility(root, token, 'recover-save', {
    requestId: randomUUID(),
    expectedRevision: 1,
    responsibility: { action: 'claim', reason: 'I will handle this delivery.' },
  });
  await addTeamCandidate(root, token, 'recover-save', candidateInput(2));
  const candidate = await selected(root, token);
  const feedback = await addTeamFeedback(root, members.reviewer.credential, 'recover-save', {
    requestId: randomUUID(),
    expectedRevision: 3,
    feedback: {
      requirementRevision: 1,
      candidate,
      text: 'Preserve the original input after a failed save.',
    },
  });
  const observed = await getTeamEvent(root, token, 'recover-save', feedback.receipt.eventId);
  const reference = { id: observed.event.id, digest: observed.digest };
  const handling = {
    requestId: randomUUID(),
    expectedRevision: 4,
    handling: {
      feedback: reference,
      state: 'working',
      summary: 'Investigating the reported behavior.',
    },
  };
  for (const credential of [other.credential, members.reviewer.credential])
    await assert.rejects(
      addTeamFeedbackHandling(root, credential, 'recover-save', handling),
      errorCode('forbidden'),
    );
  await assert.rejects(
    addTeamFeedbackHandling(root, token, 'recover-save', {
      ...handling,
      handling: { ...handling.handling, feedback: { ...reference, digest: '0'.repeat(64) } },
    }),
    errorCode('conflict'),
  );
  await assert.rejects(
    addTeamFeedbackHandling(root, token, 'recover-save', {
      ...handling,
      handling: { ...handling.handling, state: 'addressed' },
    }),
    errorCode('invalid_request'),
  );
  await addTeamFeedbackHandling(root, token, 'recover-save', handling);
  assert.equal((await listTeamWork(root, token)).items[0].summary.openFeedbackCount, 1);
  await addTeamCandidate(root, token, 'recover-save', candidateInput(5, 'candidate-b'));
  const nextCandidate = await selected(root, token);
  await addTeamFeedbackHandling(root, token, 'recover-save', {
    requestId: randomUUID(),
    expectedRevision: 6,
    handling: {
      feedback: reference,
      state: 'addressed',
      summary: 'The change is in this candidate.',
      candidate: nextCandidate,
    },
  });
  const projected = await getTeamFeedbackHandling(root, token, 'recover-save');
  assert.equal(projected.items.length, 1);
  assert.equal(projected.items[0].state, 'addressed');
  assert.deepEqual(projected.items[0].candidate, nextCandidate);
  assert.equal((await listTeamWork(root, token)).items[0].summary.openFeedbackCount, 0);
  assert.equal(
    (await listTeamEvents(root, token, 'recover-save', { kind: 'decision' })).items.length,
    0,
  );
  const needsWork = await addTeamDecision(root, members.reviewer.credential, 'recover-save', {
    requestId: randomUUID(),
    expectedRevision: 7,
    decision: {
      kind: 'candidate',
      requirementRevision: 1,
      candidate,
      verdict: 'needs-work',
      reason: 'This exact result still needs another improvement.',
    },
  });
  const needsWorkEvent = await getTeamEvent(root, token, 'recover-save', needsWork.receipt.eventId);
  const needsWorkRef = { id: needsWorkEvent.event.id, digest: needsWorkEvent.digest };
  await addTeamFeedbackHandling(root, token, 'recover-save', {
    requestId: randomUUID(),
    expectedRevision: 8,
    handling: {
      feedback: needsWorkRef,
      state: 'received',
      summary: 'Received this reviewer decision.',
    },
  });
  const accepted = await addTeamDecision(root, members.reviewer.credential, 'recover-save', {
    requestId: randomUUID(),
    expectedRevision: 9,
    decision: {
      kind: 'candidate',
      requirementRevision: 1,
      candidate,
      verdict: 'accepted',
      reason: 'A later explicit reviewer decision supersedes the request.',
    },
  });
  const acceptedEvent = await getTeamEvent(root, token, 'recover-save', accepted.receipt.eventId);
  await assert.rejects(
    addTeamFeedbackHandling(root, token, 'recover-save', {
      requestId: randomUUID(),
      expectedRevision: 10,
      handling: {
        feedback: needsWorkRef,
        state: 'working',
        summary: 'Do not restart superseded feedback.',
      },
    }),
    errorCode('conflict'),
  );
  await assert.rejects(
    addTeamFeedbackHandling(root, token, 'recover-save', {
      requestId: randomUUID(),
      expectedRevision: 10,
      handling: {
        feedback: { id: acceptedEvent.event.id, digest: acceptedEvent.digest },
        state: 'working',
        summary: 'An acceptance is not a repair request.',
      },
    }),
    errorCode('conflict'),
  );
  await reviseTeamRequirement(root, token, 'recover-save', {
    requestId: randomUUID(),
    expectedRevision: 10,
    content: content('A revised requirement'),
    reason: 'The delivery scope changed.',
  });
  const historical = await getTeamEvent(root, token, 'recover-save', reference.id);
  assert.equal(historical.digest, observed.digest);
  assert.equal(historical.event.appliesToCurrentRequirement, false);
  await assert.rejects(
    addTeamFeedbackHandling(root, token, 'recover-save', {
      requestId: randomUUID(),
      expectedRevision: 11,
      handling: {
        feedback: reference,
        state: 'working',
        summary: 'Old scope is not current work.',
      },
    }),
    errorCode('conflict'),
  );
  await addTeamFeedbackHandling(root, members.maintainer.credential, 'recover-save', {
    requestId: randomUUID(),
    expectedRevision: 11,
    handling: {
      feedback: reference,
      state: 'declined',
      summary: 'This report belongs to the superseded scope.',
    },
  });
  const final = await getTeamFeedbackHandling(root, token, 'recover-save');
  assert.equal(
    final.items.find((item) => item.feedback.id === reference.id).appliesToCurrentRequirement,
    false,
  );
  const summary = (await listTeamWork(root, token)).items[0].summary;
  assert.equal(summary.openFeedbackCount, 0);
  assert.equal(summary.pendingCandidateCount, 0);
  // Nothing has been delivered yet, and the list says so instead of implying
  // the requirement is simply idle.
  assert.equal(summary.delivery, null);
});

test('team directory and business source preserve metadata and upstream identity', async (t) => {
  const { root, token, members } = await setup(t);
  const directory = await getTeamMemberDirectory(root, members.viewer.credential);
  assert.equal(directory.members.length, 4);
  assert.ok(!JSON.stringify(directory).includes('credentialDigest'));
  for (const member of Object.values(members))
    assert.ok(!JSON.stringify(directory).includes(member.credential));
  const given = createInput();
  given.requirement.businessSource = {
    system: 'Issue system',
    reference: 'ISSUE-17',
    url: 'https://example.test/issues/17',
    observedVersion: 'revision-1',
  };
  await createTeamRequirement(root, token, given);
  await reviseTeamRequirement(root, token, 'recover-save', {
    requestId: randomUUID(),
    expectedRevision: 1,
    content: content('A local delivery view'),
    reason: 'Legacy fields must retain upstream provenance.',
  });
  assert.deepEqual(
    (await getTeamRequirement(root, token, 'recover-save')).requirement.businessSource,
    given.requirement.businessSource,
  );
  await reviseTeamRequirement(root, token, 'recover-save', {
    requestId: randomUUID(),
    expectedRevision: 2,
    content: {
      ...content(),
      businessSource: { ...given.requirement.businessSource, observedVersion: 'revision-2' },
    },
    reason: 'Explicitly record a newly observed upstream version.',
  });
  await assert.rejects(
    reviseTeamRequirement(root, token, 'recover-save', {
      requestId: randomUUID(),
      expectedRevision: 3,
      content: {
        ...content(),
        businessSource: { ...given.requirement.businessSource, reference: 'ISSUE-18' },
      },
      reason: 'Do not rebind the original authoritative system.',
    }),
    errorCode('conflict'),
  );
  const unsafe = createInput('unsafe-source');
  unsafe.requirement.businessSource = {
    system: 'Issue system',
    reference: 'bad',
    url: 'https://user:secret@example.test/private',
  };
  await assert.rejects(createTeamRequirement(root, token, unsafe), errorCode('invalid_request'));
  assert.equal(
    (await getTeamRequirement(root, token, 'recover-save')).requirement.businessSource
      .observedVersion,
    'revision-2',
  );
});

test('a lost responsibility response is reconciled from its original receipt and does not repeat', async (t) => {
  const { root, token } = await setup(t);
  await createTeamRequirement(root, token, createInput());
  const given = {
    requestId: randomUUID(),
    expectedRevision: 1,
    responsibility: {
      action: 'claim',
      reason: 'Persist responsibility before returning a response.',
    },
  };
  const originalRename = fs.rename;
  fs.rename = async (from, to) => {
    await originalRename(from, to);
    if (to === join(await fs.realpath(root), 'requirements', 'recover-save.json'))
      throw new Error('Synthetic lost responsibility response');
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(
      changeTeamResponsibility(root, token, 'recover-save', given),
      /Synthetic lost responsibility response/,
    );
  } finally {
    fs.rename = originalRename;
    syncBuiltinESMExports();
  }
  const saved = await getTeamRequestReceipt(root, token, 'recover-save', given.requestId);
  assert.equal(saved.operation, 'responsibility');
  assert.equal(saved.revision, 2);
  assert.equal((await changeTeamResponsibility(root, token, 'recover-save', given)).replayed, true);
  assert.equal((await getTeamResponsibility(root, token, 'recover-save')).revision, 2);
  await assert.rejects(
    changeTeamResponsibility(root, token, 'recover-save', {
      ...given,
      responsibility: { action: 'claim', reason: 'Different input cannot reuse the receipt.' },
    }),
    errorCode('request_id_conflict'),
  );
});

test('members have independent digests, roles, rotation and persistent revocation', async (t) => {
  const { root, members, token } = await setup(t);
  const raw = await fs.readFile(join(root, 'team.json'), 'utf8');
  const views = await listTeamMembers(root);
  assert.equal(views.length, 4);
  for (const { member, credential } of Object.values(members)) {
    assert.match(credential, /^[a-f0-9]{64}$/);
    assert.ok(!raw.includes(credential));
    assert.ok(!JSON.stringify(views).includes('credentialDigest'));
    assert.equal((await getTeamIdentity(root, credential)).member.id, member.id);
  }
  await assert.rejects(
    createTeamRequirement(root, members.viewer.credential, createInput()),
    errorCode('forbidden'),
  );
  await assert.rejects(
    createTeamRequirement(root, members.reviewer.credential, createInput()),
    errorCode('forbidden'),
  );
  await createTeamRequirement(root, token, createInput());
  const rotated = await rotateTeamMemberCredential(root, 'contributor');
  assert.equal(rotated.member.credentialVersion, 2);
  assert.notEqual(rotated.credential, token);
  await assert.rejects(getTeamIdentity(root, token), errorCode('unauthorized'));
  assert.equal((await getTeamIdentity(root, rotated.credential)).member.id, 'contributor');
  await revokeTeamMember(root, 'contributor');
  await assert.rejects(getTeamIdentity(root, rotated.credential), errorCode('unauthorized'));
  await assert.rejects(
    addTeamFeedback(root, rotated.credential, 'recover-save', {
      requestId: randomUUID(),
      expectedRevision: 1,
      feedback: { requirementRevision: 1, text: 'This revoked member cannot write.' },
    }),
    errorCode('unauthorized'),
  );
  await assert.rejects(rotateTeamMemberCredential(root, 'contributor'), errorCode('conflict'));
  assert.equal(
    (await listTeamMembers(root)).find((member) => member.id === 'contributor').status,
    'revoked',
  );
});

test('CAS admits one competing member decision and refuses a stale overwrite', async (t) => {
  const { root, members, token } = await setup(t);
  await createTeamRequirement(root, token, createInput());
  const first = {
    requestId: randomUUID(),
    expectedRevision: 1,
    decision: {
      kind: 'requirement',
      requirementRevision: 1,
      questionId: 'retry-owner',
      question: 'Who retries the failed change?',
      answer: 'The consumer',
      reason: 'Preserve explicit control.',
    },
  };
  const second = {
    ...first,
    requestId: randomUUID(),
    decision: {
      ...first.decision,
      answer: 'A maintainer',
      reason: 'This conflicting answer must be reviewed.',
    },
  };
  const results = await Promise.allSettled([
    addTeamDecision(root, members.reviewer.credential, 'recover-save', first),
    addTeamDecision(root, members.maintainer.credential, 'recover-save', second),
  ]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  const rejected = results.find((result) => result.status === 'rejected');
  assert.ok(['conflict', 'busy'].includes(rejected.reason.code));
  const losingInput = results[0].status === 'rejected' ? first : second;
  const losingToken =
    results[0].status === 'rejected' ? members.reviewer.credential : members.maintainer.credential;
  await assert.rejects(
    addTeamDecision(root, losingToken, 'recover-save', losingInput),
    errorCode('conflict'),
  );
  const detail = await getTeamRequirement(root, token, 'recover-save');
  assert.equal(detail.requirement.revision, 2);
  assert.equal(detail.requirement.contentRevision, 1);
  assert.equal(detail.events.items.filter((event) => event.kind === 'decision').length, 1);
  await assert.rejects(
    getTeamRequestReceipt(root, token, 'recover-save', losingInput.requestId),
    errorCode('not_found'),
  );
});

test('request receipts survive intervening writes and reject changed input or actor', async (t) => {
  const { root, token, members } = await setup(t);
  const creation = createInput();
  const original = await createTeamRequirement(root, token, creation);
  await addTeamFeedback(root, token, 'recover-save', {
    requestId: randomUUID(),
    expectedRevision: 1,
    feedback: { requirementRevision: 1, text: 'A second record exists before the original retry.' },
  });
  const retry = await createTeamRequirement(root, token, creation);
  assert.equal(retry.replayed, true);
  assert.deepEqual(retry.receipt, original.receipt);
  assert.deepEqual(
    await getTeamRequestReceipt(
      root,
      members.viewer.credential,
      'recover-save',
      creation.requestId,
    ),
    original.receipt,
  );
  await assert.rejects(
    createTeamRequirement(root, token, {
      ...creation,
      requirement: { ...creation.requirement, title: 'Different input under the same ID' },
    }),
    errorCode('request_id_conflict'),
  );
  await assert.rejects(
    createTeamRequirement(root, members.maintainer.credential, creation),
    errorCode('request_id_conflict'),
  );
  assert.equal((await getTeamRequirement(root, token, 'recover-save')).requirement.revision, 2);
  await assert.rejects(
    createTeamRequirement(root, token, {
      ...createInput('forged'),
      actor: { id: 'reviewer', name: 'Forged', role: 'maintainer' },
    }),
    errorCode('invalid_request'),
  );
});

test('a completed atomic publication remains readable with a crash-left temporary hard link', async (t) => {
  const { root, token } = await setup(t);
  const creation = createInput();
  const original = await createTeamRequirement(root, token, creation);
  // writeNew can leave this extra name if the process exits immediately after link().
  const residue = join(root, 'requirements', '.clinx-write-' + randomUUID() + '.tmp');
  await fs.link(join(root, 'requirements/recover-save.json'), residue);
  assert.equal((await fs.stat(residue)).nlink, 2);
  assert.deepEqual(
    await getTeamRequestReceipt(root, token, 'recover-save', creation.requestId),
    original.receipt,
  );
  assert.equal((await listTeamRequirements(root, token)).items.length, 1);
  const retry = await createTeamRequirement(root, token, creation);
  assert.equal(retry.replayed, true);
  assert.deepEqual(retry.receipt, original.receipt);
  await fs.unlink(residue);
});

test('candidate identity is immutable and historical decisions never apply to revised content', async (t) => {
  const { root, token, members } = await setup(t);
  await createTeamRequirement(root, token, createInput());
  await addTeamCandidate(root, token, 'recover-save', candidateInput());
  const reference = await selected(root, token);
  const decision = {
    requestId: randomUUID(),
    expectedRevision: 2,
    decision: {
      kind: 'candidate',
      requirementRevision: 1,
      candidate: reference,
      verdict: 'accepted',
      reason: 'A named reviewer accepts this exact supplied fixture reference.',
    },
  };
  await assert.rejects(
    addTeamDecision(root, token, 'recover-save', decision),
    errorCode('forbidden'),
  );
  await addTeamDecision(root, members.reviewer.credential, 'recover-save', decision);
  await assert.rejects(
    addTeamCandidate(root, token, 'recover-save', {
      ...candidateInput(3),
      candidate: { ...candidateInput().candidate, url: 'https://example.test/replaced' },
    }),
    errorCode('conflict'),
  );
  await reviseTeamRequirement(root, token, 'recover-save', {
    requestId: randomUUID(),
    expectedRevision: 3,
    content: content('Recover with a changed acceptance contract'),
    reason: 'The requirement changed after the first review.',
  });
  const detail = await getTeamRequirement(root, token, 'recover-save');
  assert.equal(detail.requirement.revision, 4);
  assert.equal(detail.requirement.contentRevision, 2);
  assert.equal(detail.requirement.externalRef.taskId, 'local-task');
  const oldDecision = detail.events.items.find((event) => event.id === decision.requestId);
  assert.equal(oldDecision.appliesToCurrentRequirement, false);
  assert.equal(oldDecision.data.candidate.digest, reference.digest);
  assert.equal('status' in detail.requirement, false);
  await addTeamFeedback(root, members.reviewer.credential, 'recover-save', {
    requestId: randomUUID(),
    expectedRevision: 4,
    feedback: {
      requirementRevision: 1,
      candidate: reference,
      text: 'This feedback explicitly concerns the historical result.',
    },
  });
  await assert.rejects(
    addTeamFeedback(root, token, 'recover-save', {
      requestId: randomUUID(),
      expectedRevision: 5,
      feedback: {
        requirementRevision: 2,
        candidate: reference,
        text: 'An old candidate must not silently inherit the new requirement.',
      },
    }),
    errorCode('conflict'),
  );
  await assert.rejects(
    addTeamFeedback(root, token, 'recover-save', {
      requestId: randomUUID(),
      expectedRevision: 5,
      feedback: {
        requirementRevision: 1,
        candidate: { ...reference, digest: '0'.repeat(64) },
        text: 'A wrong digest cannot select a candidate.',
      },
    }),
    errorCode('conflict'),
  );
  await assert.rejects(
    reviseTeamRequirement(root, token, 'recover-save', {
      requestId: randomUUID(),
      expectedRevision: 5,
      content: { ...content(), externalRef: { workspaceId: 'elsewhere', taskId: 'other-task' } },
      reason: 'Attempted silent rebinding.',
    }),
    errorCode('conflict'),
  );
  await addTeamCandidate(root, token, 'recover-save', {
    ...candidateInput(5, 'candidate-b', 2),
    candidate: { ...candidateInput(5, 'candidate-b', 2).candidate, sha256: 'c'.repeat(64) },
  });
  const current = await selected(root, token);
  assert.notEqual(current.digest, reference.digest);
  const all = await listTeamEvents(root, token, 'recover-save');
  assert.equal(
    all.items.find((event) => event.kind === 'feedback').appliesToCurrentRequirement,
    false,
  );
  assert.equal(
    all.items.find((event) => event.id === decision.requestId).appliesToCurrentRequirement,
    false,
  );
});

test('a later explicit answer supersedes only the same question in the same content revision', async (t) => {
  const { root, token, members } = await setup(t);
  await createTeamRequirement(root, token, createInput());
  const first = {
    requestId: randomUUID(),
    expectedRevision: 1,
    decision: {
      kind: 'requirement',
      requirementRevision: 1,
      questionId: 'retry-policy',
      question: 'May this change be retried automatically?',
      answer: 'No',
      reason: 'The owner must retain control.',
    },
  };
  await addTeamDecision(root, members.reviewer.credential, 'recover-save', first);
  const second = {
    ...first,
    requestId: randomUUID(),
    expectedRevision: 2,
    decision: {
      ...first.decision,
      answer: 'Only after explicit confirmation',
      reason: 'The team clarified the same question.',
    },
  };
  await addTeamDecision(root, members.maintainer.credential, 'recover-save', second);
  const history = await listTeamEvents(root, token, 'recover-save', { kind: 'decision' });
  assert.equal(history.items[0].supersededBy, second.requestId);
  assert.equal(history.items[1].supersededBy, null);
  assert.equal(history.items[0].data.answer, 'No');
  await assert.rejects(
    addTeamDecision(root, members.reviewer.credential, 'recover-save', {
      ...second,
      requestId: randomUUID(),
      expectedRevision: 3,
      decision: { ...second.decision, question: 'A different question must have another ID.' },
    }),
    errorCode('conflict'),
  );
  await reviseTeamRequirement(root, token, 'recover-save', {
    requestId: randomUUID(),
    expectedRevision: 3,
    content: content('New requirement revision'),
    reason: 'New scope.',
  });
  await addTeamDecision(root, members.reviewer.credential, 'recover-save', {
    ...first,
    requestId: randomUUID(),
    expectedRevision: 4,
    decision: { ...first.decision, requirementRevision: 2 },
  });
  const later = await listTeamEvents(root, token, 'recover-save', { kind: 'decision' });
  assert.equal(later.items[1].supersededBy, null);
  assert.equal(later.items[1].appliesToCurrentRequirement, false);
  assert.equal(later.items[2].appliesToCurrentRequirement, true);
});

test('event pages bind filters and ordering to a finite snapshot and stop on PRD revision changes', async (t) => {
  const { root, token } = await setup(t);
  await createTeamRequirement(root, token, createInput());
  for (let index = 0; index < 3; index++)
    await addTeamCandidate(
      root,
      token,
      'recover-save',
      candidateInput(index + 1, 'candidate-' + index),
    );
  const page = await listTeamEvents(root, token, 'recover-save', {
    kind: 'candidate',
    order: 'desc',
    limit: 1,
  });
  assert.equal(page.items[0].data.id, 'candidate-2');
  assert.ok(page.nextCursor);
  await addTeamCandidate(root, token, 'recover-save', candidateInput(4, 'candidate-3'));
  const second = await listTeamEvents(root, token, 'recover-save', {
    kind: 'candidate',
    order: 'desc',
    limit: 2,
    cursor: page.nextCursor,
  });
  assert.deepEqual(
    second.items.map((event) => event.data.id),
    ['candidate-1', 'candidate-0'],
  );
  assert.equal(second.nextCursor, null);
  await assert.rejects(
    listTeamEvents(root, token, 'recover-save', {
      kind: 'feedback',
      order: 'desc',
      cursor: page.nextCursor,
    }),
    errorCode('invalid_request'),
  );
  await assert.rejects(
    listTeamEvents(root, token, 'recover-save', {
      kind: 'candidate',
      order: 'asc',
      cursor: page.nextCursor,
    }),
    errorCode('invalid_request'),
  );
  await assert.rejects(
    listTeamEvents(root, token, 'recover-save', { limit: 51 }),
    errorCode('invalid_request'),
  );
  await reviseTeamRequirement(root, token, 'recover-save', {
    requestId: randomUUID(),
    expectedRevision: 5,
    content: content('Revised during paging'),
    reason: 'New acceptance scope.',
  });
  await assert.rejects(
    listTeamEvents(root, token, 'recover-save', {
      kind: 'candidate',
      order: 'desc',
      cursor: page.nextCursor,
    }),
    errorCode('conflict'),
  );
  const fresh = await listTeamEvents(root, token, 'recover-save', {
    kind: 'candidate',
    order: 'desc',
  });
  assert.equal(fresh.items.length, 4);
  assert.ok(fresh.items.every((event) => !event.appliesToCurrentRequirement));
});

test('requirement inventory is paginated and empty acceptance remains explicitly undecided', async (t) => {
  const { root, token } = await setup(t);
  await createTeamRequirement(root, token, {
    ...createInput('early'),
    requirement: { id: 'early', ...content(), acceptance: [] },
  });
  await createTeamRequirement(root, token, createInput('later'));
  const first = await listTeamRequirements(root, token, { limit: 1 });
  assert.equal(first.items[0].id, 'early');
  assert.deepEqual(first.items[0].acceptance, []);
  assert.ok(first.nextCursor);
  const second = await listTeamRequirements(root, token, { limit: 1, cursor: first.nextCursor });
  assert.equal(second.items[0].id, 'later');
  assert.equal(second.nextCursor, null);
  await assert.rejects(
    listTeamRequirements(root, token, { limit: 0 }),
    errorCode('invalid_request'),
  );
});

test('a failure after atomic publication is reconciled from the saved receipt without a second event', async (t) => {
  const { root, token } = await setup(t);
  await createTeamRequirement(root, token, createInput());
  const given = {
    requestId: randomUUID(),
    expectedRevision: 1,
    feedback: { requirementRevision: 1, text: 'The response is lost after the one durable write.' },
  };
  const originalRename = fs.rename;
  fs.rename = async (from, to) => {
    await originalRename(from, to);
    if (to === join(await fs.realpath(root), 'requirements', 'recover-save.json'))
      throw new Error('Synthetic failure after publication');
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(
      addTeamFeedback(root, token, 'recover-save', given),
      /Synthetic failure after publication/,
    );
  } finally {
    fs.rename = originalRename;
    syncBuiltinESMExports();
  }
  const receipt = await getTeamRequestReceipt(root, token, 'recover-save', given.requestId);
  assert.equal(receipt.revision, 2);
  const retry = await addTeamFeedback(root, token, 'recover-save', given);
  assert.equal(retry.replayed, true);
  assert.deepEqual(retry.receipt, receipt);
  const record = JSON.parse(
    await fs.readFile(join(root, 'requirements/recover-save.json'), 'utf8'),
  );
  assert.equal(record.events.length, 2);
  assert.equal(record.receipts.length, 2);
  assert.ok(!(await fs.readdir(join(root, 'requirements'))).some((name) => name.endsWith('.tmp')));
});

test('private storage rejects symlink roots, insecure permissions, malformed history and stale writer locks', async (t) => {
  const { root, token } = await setup(t);
  await createTeamRequirement(root, token, createInput());
  const link = root + '-link';
  await fs.symlink(root, link, 'dir');
  t.after(() => fs.unlink(link));
  await assert.rejects(getTeamIdentity(link, token), errorCode('unsafe_directory'));
  await fs.chmod(root, 0o755);
  await assert.rejects(getTeamIdentity(root, token), errorCode('unsafe_directory'));
  await fs.chmod(root, 0o700);
  await fs.writeFile(
    join(root, '.clinx/write.lock'),
    JSON.stringify({ pid: -1, nonce: 'synthetic-owner' }),
    { mode: 0o600 },
  );
  await assert.rejects(
    addTeamFeedback(root, token, 'recover-save', {
      requestId: randomUUID(),
      expectedRevision: 1,
      feedback: { requirementRevision: 1, text: 'Cannot steal the writer lock.' },
    }),
    errorCode('busy'),
  );
  assert.equal(
    JSON.parse(await fs.readFile(join(root, '.clinx/write.lock'), 'utf8')).nonce,
    'synthetic-owner',
  );
  await fs.unlink(join(root, '.clinx/write.lock'));
  const path = join(root, 'requirements/recover-save.json');
  const record = JSON.parse(await fs.readFile(path, 'utf8'));
  record.events[0].sequence = 9;
  await fs.writeFile(path, JSON.stringify(record), { mode: 0o600 });
  await assert.rejects(getTeamRequirement(root, token, 'recover-save'), errorCode('invalid_store'));
});

test('candidate URLs are references, reject user information and unsafe schemes, and do not rebind IDs', async (t) => {
  const { root, token } = await setup(t);
  await createTeamRequirement(root, token, createInput());
  for (const url of [
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://user:secret@example.test/a',
    'https://@example.test/a',
    'https://example.test/a b',
    'https:\\\\example.test\\a',
  ])
    await assert.rejects(
      addTeamCandidate(root, token, 'recover-save', {
        ...candidateInput(),
        candidate: { ...candidateInput().candidate, url },
      }),
      errorCode('invalid_request'),
    );
  await assert.rejects(getTeamRequirement(root, token, '../outside'), errorCode('invalid_request'));
  await addTeamCandidate(root, token, 'recover-save', candidateInput());
  const candidate = (await listTeamEvents(root, token, 'recover-save', { kind: 'candidate' }))
    .items[0].data;
  assert.equal(candidate.trust, 'member-supplied-reference');
  assert.equal(candidate.url, 'https://example.test/results/fixture');
});
