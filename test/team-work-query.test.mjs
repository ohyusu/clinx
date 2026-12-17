import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  initTeamStore,
  addTeamMember,
  createTeamRequirement,
  changeTeamResponsibility,
  addTeamCandidate,
  addTeamDecision,
  addTeamFeedback,
  getTeamCandidate,
  getTeamRequirement,
  listTeamEvents,
  revokeTeamMember,
} from '../dist/team-store.js';
import { startTeamServer } from '../dist/team-server.js';
import { createProductProject, updateProductProject } from '../dist/product-catalog.js';

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'clinx-work-query-'));
  const workspace = await initTeamStore(root, { name: 'Synthetic query workspace' });
  const members = {};
  for (const [id, role] of [
    ['admin', 'maintainer'],
    ['author', 'contributor'],
    ['next', 'contributor'],
    ['reviewer', 'reviewer'],
    ['viewer', 'viewer'],
  ])
    members[id] = await addTeamMember(root, { id, role, name: 'Fixture ' + id });
  const server = await startTeamServer(root);
  t.after(async () => {
    await server.close();
    await rm(root, { recursive: true, force: true });
  });
  return { root, server, workspace, ...members };
}
async function create(s, id, fields = {}) {
  await createTeamRequirement(s.root, s.author.credential, {
    requestId: randomUUID(),
    requirement: {
      id,
      title: 'Inventory item ' + id,
      outcome: 'A synthetic requirement for a bounded inventory.',
      acceptance: ['Retain the requested content.'],
      ...fields,
    },
  });
}
async function request(s, path, member = s.author) {
  const response = await fetch(s.server.origin + path, {
    headers: { Authorization: 'Bearer ' + member.credential, Origin: s.server.origin },
  });
  return { status: response.status, data: await response.json() };
}
const path = (options = {}) => '/api/team/work?' + new URLSearchParams(options);
function ok(response) {
  assert.equal(response.status, 200, JSON.stringify(response.data));
  return response.data;
}
const ids = (page) => page.items.map((row) => row.requirement.id);
async function collect(s, selection, member = s.author) {
  const records = [];
  let cursor;
  for (let page = 0; page < 20; page++) {
    const result = ok(
      await request(s, path({ ...selection, ...(cursor ? { cursor } : {}) }), member),
    );
    records.push(...result.items);
    if (!result.nextCursor) {
      assert.equal(result.coverage.complete, true);
      return records;
    }
    assert.notEqual(result.nextCursor, cursor, 'A nonfinal batch must make progress.');
    assert.equal(result.coverage.complete, false);
    cursor = result.nextCursor;
  }
  assert.fail('The synthetic query did not finish within its bounded dataset.');
}

test('created work follows the original author across ownership and keeps cursors scoped', async (t) => {
  const s = await setup(t);
  await create(s, 'alpha-authored');
  await create(s, 'beta-authored');
  await createTeamRequirement(s.root, s.next.credential, {
    requestId: randomUUID(),
    requirement: {
      id: 'other-authored',
      title: 'Another author',
      outcome: 'A separate team request.',
    },
  });
  await changeTeamResponsibility(s.root, s.next.credential, 'alpha-authored', {
    requestId: randomUUID(),
    expectedRevision: 1,
    responsibility: { action: 'claim', reason: 'Handle the request created by another member.' },
  });
  const authored = await collect(s, { view: 'created', limit: '1' });
  assert.deepEqual(
    authored.map((row) => row.requirement.id),
    ['alpha-authored', 'beta-authored'],
  );
  assert.ok(authored.every((row) => row.createdBy.id === 'author'));
  assert.equal(authored[0].responsibility.owner.id, 'next');
  assert.deepEqual(
    (await collect(s, { view: 'created' }, s.next)).map((row) => row.requirement.id),
    ['other-authored'],
  );
  assert.deepEqual(
    (await collect(s, { view: 'mine' }, s.next)).map((row) => row.requirement.id),
    ['alpha-authored'],
  );
  assert.deepEqual(await collect(s, { view: 'created' }, s.viewer), []);
  const first = ok(await request(s, path({ view: 'created', limit: '1' })));
  assert.ok(first.nextCursor);
  assert.equal(
    (await request(s, path({ view: 'mine', limit: '1', cursor: first.nextCursor }))).status,
    409,
  );
  assert.equal(
    (await request(s, path({ view: 'created', limit: '1', cursor: first.nextCursor }), s.next))
      .status,
    409,
  );
});

test('only the latest delivery drives the review queue while older candidate review stays historical', async (t) => {
  const s = await setup(t);
  const requirementId = 'latest-delivery-review';
  await create(s, requirementId, { acceptance: [] });
  for (const [index, id] of ['candidate-a', 'candidate-b'].entries()) {
    await addTeamCandidate(s.root, s.author.credential, requirementId, {
      requestId: randomUUID(),
      expectedRevision: index + 1,
      candidate: {
        id,
        requirementRevision: 1,
        sourceRevision: 'fixture-source-' + id,
        artifactRevision: 'fixture-artifact-' + id,
        url: 'https://example.test/' + id,
        summary: 'Synthetic delivery ' + id,
      },
    });
  }
  const original = await getTeamCandidate(
    s.root,
    s.reviewer.credential,
    requirementId,
    'candidate-a',
  );
  const latest = await getTeamCandidate(
    s.root,
    s.reviewer.credential,
    requirementId,
    'candidate-b',
  );
  assert.equal(original.event.review.pending, true);
  assert.equal(latest.event.review.pending, true);
  const awaiting = ok(await request(s, path({ view: 'review' }), s.reviewer));
  assert.deepEqual(ids(awaiting), [requirementId]);
  assert.equal(awaiting.items[0].summary.pendingCandidateCount, 1);
  assert.equal(awaiting.items[0].summary.delivery.candidateId, 'candidate-b');

  await addTeamDecision(s.root, s.reviewer.credential, requirementId, {
    requestId: randomUUID(),
    expectedRevision: 3,
    decision: {
      kind: 'candidate',
      requirementRevision: 1,
      candidate: { id: latest.event.data.id, digest: latest.event.data.digest },
      verdict: 'accepted',
      reason: 'The latest delivery meets this requirement as a whole.',
    },
  });
  const work = ok(
    await request(s, '/api/team/requirements/' + requirementId + '/work', s.reviewer),
  );
  assert.equal(work.summary.pendingCandidateCount, 0);
  assert.deepEqual(work.summary.delivery, {
    candidateId: 'candidate-b',
    state: 'accepted',
    acceptedCount: 0,
    totalCount: 0,
  });
  assert.deepEqual(ids(ok(await request(s, path({ view: 'review' }), s.reviewer))), []);

  const older = await getTeamCandidate(
    s.root,
    s.reviewer.credential,
    requirementId,
    'candidate-a',
    original.event.data.digest,
  );
  assert.deepEqual(older.event.data, original.event.data);
  assert.equal(older.digest, original.digest);
  assert.equal(older.event.review.pending, true);
  assert.equal(older.event.review.state, 'pending');
  const decisions = await listTeamEvents(s.root, s.reviewer.credential, requirementId, {
    kind: 'decision',
  });
  assert.equal(decisions.items.length, 1);
  assert.deepEqual(decisions.items[0].data.candidate, {
    id: latest.event.data.id,
    digest: latest.event.data.digest,
  });
});

test('team work queries filter records before pagination and disclose incomplete scans', async (t) => {
  const s = await setup(t);
  for (let i = 0; i < 205; i++) await create(s, 'a-' + String(i).padStart(3, '0'));
  await create(s, 'z-checkout-a', {
    title: 'Checkout resilience',
    outcome: 'Keep GREEN values after returning.',
    acceptance: ['Keyboard access remains available.'],
  });
  await create(s, 'z-checkout-b', {
    title: 'Checkout accessibility',
    outcome: 'Keep GREEN values when validation fails.',
    acceptance: ['Keyboard access remains available.'],
  });
  await create(s, 'z-unclaimed');
  for (const id of ['z-checkout-a', 'z-checkout-b'])
    await changeTeamResponsibility(s.root, s.author.credential, id, {
      requestId: randomUUID(),
      expectedRevision: 1,
      responsibility: { action: 'claim', reason: 'I will deliver this fixture requirement.' },
    });
  await changeTeamResponsibility(s.root, s.author.credential, 'z-checkout-a', {
    requestId: randomUUID(),
    expectedRevision: 2,
    responsibility: {
      action: 'offer',
      toMemberId: 'next',
      reason: 'Please continue this fixture.',
    },
  });
  await addTeamCandidate(s.root, s.author.credential, 'z-checkout-b', {
    requestId: randomUUID(),
    expectedRevision: 2,
    candidate: {
      id: 'candidate',
      requirementRevision: 1,
      sourceRevision: 'fixture-source',
      artifactRevision: 'fixture-artifact',
      url: 'https://example.test/result',
      summary: 'Synthetic result for review',
    },
  });
  const candidateEvent = (
    await listTeamEvents(s.root, s.author.credential, 'z-checkout-b', {
      kind: 'candidate',
    })
  ).items[0];
  await addTeamFeedback(s.root, s.reviewer.credential, 'z-checkout-b', {
    requestId: randomUUID(),
    expectedRevision: 3,
    feedback: {
      requirementRevision: 1,
      candidate: { id: candidateEvent.data.id, digest: candidateEvent.data.digest },
      text: 'Keep the keyboard focus after returning.',
    },
  });
  const access = { mode: 'team', credential: s.admin.credential, space: s.workspace.id };
  let project = (
    await createProductProject(
      s.root,
      {
        requestId: randomUUID(),
        project: { name: 'Checkout project', workIds: ['z-checkout-a', 'z-checkout-b'] },
      },
      access,
    )
  ).project;
  let first;

  await t.test(
    'zero matches in a bounded batch retain a continuation instead of claiming absence',
    async () => {
      first = ok(await request(s, path({ q: 'CHECKOUT  ＧＲＥＥＮ', limit: '50' })));
      assert.deepEqual(first.items, []);
      assert.deepEqual(first.coverage, { scanned: 200, complete: false });
      assert.ok(first.nextCursor);
      const last = ok(
        await request(
          s,
          path({
            q: ' green checkout GREEN ',
            cursor: first.nextCursor,
            limit: '50',
          }),
        ),
      );
      assert.deepEqual(ids(last), ['z-checkout-a', 'z-checkout-b']);
      assert.equal(last.coverage.complete, true);
      assert.equal(last.nextCursor, null);
    },
  );

  await t.test('project membership is selected before unrelated team pages', async () => {
    const start = ok(await request(s, path({ project: project.id, limit: '1' })));
    assert.deepEqual(ids(start), ['z-checkout-a']);
    assert.equal(start.coverage.scanned, 1);
    const end = ok(
      await request(s, path({ project: project.id, limit: '1', cursor: start.nextCursor })),
    );
    assert.deepEqual(ids(end), ['z-checkout-b']);
    assert.equal(end.nextCursor, null);
    assert.deepEqual(
      ids(ok(await request(s, path({ project: project.id, q: 'ACCESSIBILITY keyboard' })))),
      ['z-checkout-b'],
    );
    assert.deepEqual(await collect(s, { project: 'unassigned', q: 'checkout green' }), []);
    assert.equal((await request(s, path({ project: randomUUID() }))).status, 404);
  });

  await t.test(
    'mine uses the authenticated owner or handoff target, while review and feedback use exact summaries',
    async () => {
      assert.deepEqual(
        (await collect(s, { view: 'mine' })).map((row) => row.requirement.id),
        ['z-checkout-a', 'z-checkout-b'],
      );
      assert.deepEqual(
        (await collect(s, { view: 'mine' }, s.next)).map((row) => row.requirement.id),
        ['z-checkout-a'],
      );
      assert.deepEqual(await collect(s, { view: 'mine' }, s.viewer), []);
      assert.deepEqual(
        (await collect(s, { view: 'unclaimed', q: 'z-unclaimed' })).map(
          (row) => row.requirement.id,
        ),
        ['z-unclaimed'],
      );
      for (const view of ['review', 'feedback']) {
        const rows = await collect(s, { view }, s.reviewer);
        assert.deepEqual(
          rows.map((row) => row.requirement.id),
          ['z-checkout-b'],
        );
        assert.equal(rows[0].summary.openFeedbackCount, 1);
        assert.equal(rows[0].summary.pendingCandidateCount, 1);
        assert.equal(rows[0].summary.delivery.state, 'pending');
      }
      assert.deepEqual(
        (await collect(s, { q: 'next keyboard' })).map((row) => row.requirement.id),
        ['z-checkout-a'],
      );
    },
  );

  await t.test('query, identity, workspace and project changes reject old cursors', async () => {
    assert.equal((await request(s, path({ q: 'other', cursor: first.nextCursor }))).status, 409);
    assert.equal(
      (await request(s, path({ q: 'checkout green', view: 'mine', cursor: first.nextCursor })))
        .status,
      409,
    );
    assert.equal(
      (await request(s, path({ q: 'checkout green', cursor: first.nextCursor }), s.next)).status,
      409,
    );
    const other = await setup(t);
    assert.equal(
      (await request(other, path({ q: 'checkout green', cursor: first.nextCursor }))).status,
      409,
    );
    const start = ok(await request(s, path({ project: project.id, limit: '1' })));
    project = (
      await updateProductProject(
        s.root,
        project.id,
        {
          requestId: randomUUID(),
          expectedRevision: project.revision,
          changes: { description: 'Changed project scope metadata' },
        },
        access,
      )
    ).project;
    assert.equal(
      (await request(s, path({ project: project.id, cursor: start.nextCursor }))).status,
      409,
    );
  });

  await t.test(
    'HTTP input validation rejects spoofed identity, ambiguous queries and overlong normalized text',
    async () => {
      for (const query of [
        'view=mine&actor=next',
        'q=one&q=two',
        'view=linked',
        'view=invalid',
        'project=not-a-project',
        'cursor=not-a-cursor',
        'limit=0',
        'limit=51',
        'q=' + encodeURIComponent('\nsecret'),
        'q=' + encodeURIComponent('㍿'.repeat(60)),
      ])
        assert.equal((await request(s, '/api/team/work?' + query)).status, 400, query);
    },
  );

  await t.test(
    'exact work reads reuse one record snapshot and enforce authentication',
    async () => {
      const exact = ok(await request(s, '/api/team/requirements/z-checkout-b/work', s.viewer));
      assert.equal(exact.requirement.id, 'z-checkout-b');
      assert.equal(
        exact.requirement.revision,
        (await getTeamRequirement(s.root, s.viewer.credential, 'z-checkout-b')).requirement
          .revision,
      );
      assert.equal(exact.responsibility.owner.id, s.author.member.id);
      assert.equal(exact.summary.openFeedbackCount, 1);
      assert.equal(exact.summary.pendingCandidateCount, 1);
      // The list must also say what the delivery looks like, otherwise a fully
      // accepted requirement is indistinguishable from one nobody touched.
      assert.equal(exact.summary.delivery.state, 'pending');
      assert.equal(exact.summary.delivery.acceptedCount, 0);
      assert.equal(exact.summary.delivery.totalCount, 1);
      assert.equal((await request(s, '/api/team/requirements/missing/work')).status, 404);
      assert.equal(
        (await request(s, '/api/team/requirements/z-checkout-b/work?view=mine')).status,
        400,
      );
      await revokeTeamMember(s.root, s.author.member.id);
      assert.equal(
        (await request(s, path({ q: 'checkout green', cursor: first.nextCursor }))).status,
        401,
      );
      assert.equal((await request(s, '/api/team/requirements/z-checkout-b/work')).status, 401);
      assert.equal(
        (await request(s, '/api/team/requirements/z-checkout-b/work', s.viewer)).status,
        200,
      );
    },
  );
});
