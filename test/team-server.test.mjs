import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { request, createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTeamServer } from '../dist/team-server.js';
import {
  initTeamStore,
  addTeamMember,
  revokeTeamMember,
  rotateTeamMemberCredential,
} from '../dist/team-store.js';

function call(server, token, path, options = {}) {
  const raw =
    options.raw ?? (options.value === undefined ? undefined : JSON.stringify(options.value));
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: server.port,
        method: options.method ?? 'GET',
        path,
        headers: {
          Host: '127.0.0.1:' + server.port,
          ...(options.origin === false ? {} : { Origin: server.origin }),
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
          ...(raw === undefined
            ? {}
            : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(raw) }),
          ...options.headers,
        },
      },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let data;
          try {
            data = JSON.parse(text);
          } catch {
            data = text;
          }
          resolve({ status: response.statusCode, headers: response.headers, data, text });
        });
      },
    );
    req.setTimeout(7000, () => req.destroy(new Error('Synthetic HTTP request timed out')));
    req.on('error', reject);
    req.end(raw);
  });
}
const newRequirement = (id = 'recover') => ({
  requestId: randomUUID(),
  requirement: {
    id,
    title: 'Recover a saved change',
    outcome: 'A consumer can retry explicitly.',
    acceptance: [],
  },
});
async function setup(t, options = {}) {
  const root = await fs.mkdtemp(join(tmpdir(), 'clinx-team-server-'));
  await initTeamStore(root, { name: 'Synthetic private workspace name' });
  const contributor = await addTeamMember(root, {
    id: 'author',
    name: 'Fixture author',
    role: 'contributor',
  });
  const reviewer = await addTeamMember(root, {
    id: 'reviewer',
    name: 'Fixture reviewer',
    role: 'reviewer',
  });
  const viewer = await addTeamMember(root, {
    id: 'reader',
    name: 'Fixture reader',
    role: 'viewer',
  });
  const server = await startTeamServer(root, options);
  const servers = [server];
  t.after(async () => {
    await Promise.all(servers.map((current) => current.close()));
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, server, servers, contributor, reviewer, viewer };
}

test('authenticated collaboration views expose exact events and metadata without credentials or execution claims', async (t) => {
  const { root, server, contributor, reviewer, viewer } = await setup(t);
  const requirement = newRequirement();
  await call(server, contributor.credential, '/api/team/requirements', {
    method: 'POST',
    value: requirement,
  });
  assert.equal((await call(server, null, '/api/team/members')).status, 401);
  const directory = await call(server, viewer.credential, '/api/team/members');
  assert.equal(directory.status, 200);
  assert.equal(directory.data.members.length, 3);
  assert.ok(!directory.text.includes('credentialDigest'));
  for (const credential of [contributor.credential, reviewer.credential, viewer.credential])
    assert.ok(!directory.text.includes(credential));
  const path = '/api/team/requirements/recover';
  const empty = await call(server, viewer.credential, path + '/responsibility');
  assert.equal(empty.status, 200);
  assert.equal(empty.data.responsibility.owner, null);
  const claim = {
    requestId: randomUUID(),
    expectedRevision: 1,
    responsibility: { action: 'claim', reason: 'I will deliver this work.' },
  };
  assert.equal(
    (
      await call(server, reviewer.credential, path + '/responsibility', {
        method: 'POST',
        value: claim,
      })
    ).status,
    403,
  );
  const claimed = await call(server, contributor.credential, path + '/responsibility', {
    method: 'POST',
    value: claim,
  });
  assert.equal(claimed.status, 200);
  assert.equal(claimed.data.receipt.operation, 'responsibility');
  const detail = await call(server, viewer.credential, path + '/events/' + claim.requestId);
  assert.equal(detail.status, 200);
  assert.match(detail.data.digest, /^[a-f0-9]{64}$/);
  assert.equal(detail.data.event.kind, 'responsibility');
  assert.equal(detail.data.event.actor.id, contributor.member.id);
  assert.equal(
    (await call(server, viewer.credential, path + '/events/' + randomUUID())).status,
    404,
  );
  assert.equal(
    (await call(server, viewer.credential, path + '/events/' + claim.requestId + '?extra=1'))
      .status,
    400,
  );
  const work = await call(server, viewer.credential, '/api/team/work?limit=1');
  assert.equal(work.status, 200);
  assert.equal(work.data.items[0].requirement.revision, 2);
  assert.equal(work.data.items[0].responsibility.owner.id, contributor.member.id);
  assert.equal(work.data.items[0].summary.openFeedbackCount, 0);
  assert.equal(work.data.items[0].summary.pendingCandidateCount, 0);
  assert.equal(work.data.items[0].summary.delivery, null);
  assert.equal('execution' in work.data.items[0], false);
  const next = await addTeamMember(root, {
    id: 'next',
    name: 'Next deliverer',
    role: 'contributor',
  });
  const offerInput = {
    requestId: randomUUID(),
    expectedRevision: 2,
    responsibility: {
      action: 'offer',
      toMemberId: 'next',
      reason: 'A deliberate delivery handoff.',
    },
  };
  assert.equal(
    (
      await call(server, contributor.credential, path + '/responsibility', {
        method: 'POST',
        value: offerInput,
      })
    ).status,
    200,
  );
  const pending = (await call(server, next.credential, path + '/responsibility')).data;
  assert.equal(pending.responsibility.owner.id, contributor.member.id);
  const offer = {
    id: pending.responsibility.pendingHandoff.id,
    digest: pending.responsibility.pendingHandoff.digest,
  };
  const accept = {
    requestId: randomUUID(),
    expectedRevision: 3,
    responsibility: { action: 'accept', offer, reason: 'I accept the delivery responsibility.' },
  };
  assert.equal(
    (
      await call(server, contributor.credential, path + '/responsibility', {
        method: 'POST',
        value: accept,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await call(server, next.credential, path + '/responsibility', {
        method: 'POST',
        value: accept,
      })
    ).status,
    200,
  );
  const accepted = (await call(server, viewer.credential, path + '/responsibility')).data;
  assert.equal(accepted.responsibility.owner.id, 'next');
  assert.equal(accepted.responsibility.pendingHandoff, null);
  const replay = await call(server, next.credential, path + '/responsibility', {
    method: 'POST',
    value: accept,
  });
  assert.equal(replay.data.replayed, true);
  assert.equal(replay.data.receipt.revision, 4);
});

test('HTTP feedback handling projects full history while addressed remains a member statement', async (t) => {
  const { server, contributor, reviewer, viewer } = await setup(t);
  await call(server, contributor.credential, '/api/team/requirements', {
    method: 'POST',
    value: newRequirement(),
  });
  const path = '/api/team/requirements/recover';
  await call(server, contributor.credential, path + '/responsibility', {
    method: 'POST',
    value: {
      requestId: randomUUID(),
      expectedRevision: 1,
      responsibility: { action: 'claim', reason: 'Own this delivery.' },
    },
  });
  const feedbackId = randomUUID();
  const reported = await call(server, reviewer.credential, path + '/feedback', {
    method: 'POST',
    value: {
      requestId: feedbackId,
      expectedRevision: 2,
      feedback: { requirementRevision: 1, text: 'Keep the saved input after failure.' },
    },
  });
  assert.equal(reported.status, 200);
  const original = (await call(server, viewer.credential, path + '/events/' + feedbackId)).data;
  const feedback = { id: feedbackId, digest: original.digest };
  const handling = {
    requestId: randomUUID(),
    expectedRevision: 3,
    handling: { feedback, state: 'working', summary: 'Investigating this exact report.' },
  };
  assert.equal(
    (
      await call(server, reviewer.credential, path + '/feedback-handling', {
        method: 'POST',
        value: handling,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await call(server, contributor.credential, path + '/feedback-handling', {
        method: 'POST',
        value: handling,
      })
    ).status,
    200,
  );
  assert.equal(
    (await call(server, viewer.credential, '/api/team/work')).data.items[0].summary
      .openFeedbackCount,
    1,
  );
  const published = await call(server, contributor.credential, path + '/candidates', {
    method: 'POST',
    value: {
      requestId: randomUUID(),
      expectedRevision: 4,
      candidate: {
        id: 'repair',
        requirementRevision: 1,
        sourceRevision: 'source-fixture',
        artifactRevision: 'build-fixture',
        url: 'https://example.test/repair',
        summary: 'The member-provided repair candidate.',
      },
    },
  });
  assert.equal(published.status, 200);
  const candidate = (
    await call(server, viewer.credential, path + '/events/' + published.data.receipt.eventId)
  ).data.event.data;
  const addressed = {
    requestId: randomUUID(),
    expectedRevision: 5,
    handling: {
      feedback,
      state: 'addressed',
      summary: 'Please review this candidate.',
      candidate: { id: candidate.id, digest: candidate.digest },
    },
  };
  assert.equal(
    (
      await call(server, contributor.credential, path + '/feedback-handling', {
        method: 'POST',
        value: addressed,
      })
    ).status,
    200,
  );
  const snapshot = (await call(server, viewer.credential, path + '/feedback-handling')).data;
  assert.equal(snapshot.revision, 6);
  assert.equal(snapshot.items.length, 1);
  assert.equal(snapshot.items[0].state, 'addressed');
  assert.deepEqual(snapshot.items[0].feedback, feedback);
  assert.equal(snapshot.items[0].actor.id, contributor.member.id);
  assert.equal(
    (await call(server, viewer.credential, path + '/events?kind=decision')).data.items.length,
    0,
  );
  const summary = (await call(server, viewer.credential, '/api/team/work')).data.items[0].summary;
  assert.equal(summary.openFeedbackCount, 0);
  assert.equal(summary.pendingCandidateCount, 1);
  assert.equal(summary.delivery.state, 'pending');
  const stale = await call(server, contributor.credential, path + '/feedback-handling', {
    method: 'POST',
    value: { ...addressed, requestId: randomUUID() },
  });
  assert.equal(stale.status, 409);
});

test('the optional server exposes a public shell and authenticates each shared API', async (t) => {
  const { server, contributor, viewer, root } = await setup(t);
  assert.match(server.origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
  assert.equal(new URL(server.url).hash, '');
  const shell = await call(server, undefined, '/');
  assert.equal(shell.status, 200);
  assert.equal(shell.headers['cache-control'], 'no-store');
  assert.equal(shell.headers['referrer-policy'], 'no-referrer');
  assert.equal(shell.headers['x-frame-options'], 'DENY');
  assert.ok(!shell.text.includes('Synthetic private workspace name'));
  assert.ok(!shell.text.includes(root));
  assert.ok(!shell.text.includes(contributor.credential));
  for (const path of [
    '/api/team/me',
    '/api/team/requirements',
    '/api/team/requirements/recover',
    '/api/team/members',
  ]) {
    const response = await call(server, undefined, path);
    assert.equal(response.status, 401);
    assert.equal(response.data.error.code, 'unauthorized');
  }
  const me = await call(server, contributor.credential, '/api/team/me', { origin: false });
  assert.equal(me.status, 200);
  assert.equal(me.data.member.id, 'author');
  assert.equal(me.data.member.role, 'contributor');
  assert.equal('credentialDigest' in me.data.member, false);
  const forbidden = await call(server, viewer.credential, '/api/team/requirements', {
    method: 'POST',
    value: newRequirement(),
  });
  assert.equal(forbidden.status, 403);
  assert.equal(
    (await call(server, viewer.credential, '/api/team/requirements')).data.items.length,
    0,
  );
  assert.equal(
    (await call(server, contributor.credential, '/api/team/members', { method: 'POST', value: {} }))
      .status,
    403,
  );
  assert.equal(
    (await call(server, contributor.credential, '/api/team/execute', { method: 'POST', value: {} }))
      .status,
    404,
  );
});

test('HTTP writes retain individual actors, exact candidate references and stale-write conflicts', async (t) => {
  const { server, contributor, reviewer, viewer } = await setup(t);
  const creation = newRequirement();
  const created = await call(server, contributor.credential, '/api/team/requirements', {
    method: 'POST',
    value: creation,
  });
  assert.equal(created.status, 200);
  assert.equal(created.data.receipt.actorId, 'author');
  assert.equal(created.data.receipt.revision, 1);
  const retried = await call(server, contributor.credential, '/api/team/requirements', {
    method: 'POST',
    value: creation,
  });
  assert.equal(retried.data.replayed, true);
  assert.deepEqual(retried.data.receipt, created.data.receipt);
  const candidateInput = {
    requestId: randomUUID(),
    expectedRevision: 1,
    candidate: {
      id: 'build-one',
      requirementRevision: 1,
      sourceRevision: 'fixture-source-1',
      artifactRevision: 'fixture-build-1',
      url: 'https://example.test/fixture-result',
      summary: 'A member supplied result reference; no server verification is implied.',
    },
  };
  const candidateSaved = await call(
    server,
    contributor.credential,
    '/api/team/requirements/recover/candidates',
    {
      method: 'POST',
      value: candidateInput,
    },
  );
  assert.equal(candidateSaved.status, 200);
  const candidates = await call(
    server,
    viewer.credential,
    '/api/team/requirements/recover/events?kind=candidate&order=desc&limit=1',
  );
  assert.equal(candidates.status, 200);
  const candidate = candidates.data.items[0].data;
  assert.match(candidate.digest, /^[a-f0-9]{64}$/);
  assert.equal(candidate.trust, 'member-supplied-reference');
  const decisionInput = {
    requestId: randomUUID(),
    expectedRevision: 2,
    decision: {
      kind: 'candidate',
      requirementRevision: 1,
      candidate: { id: candidate.id, digest: candidate.digest },
      verdict: 'accepted',
      reason: 'This fixture reviewer explicitly records a scoped opinion.',
    },
  };
  assert.equal(
    (
      await call(server, contributor.credential, '/api/team/requirements/recover/decisions', {
        method: 'POST',
        value: decisionInput,
      })
    ).status,
    403,
  );
  const decision = await call(
    server,
    reviewer.credential,
    '/api/team/requirements/recover/decisions',
    {
      method: 'POST',
      value: decisionInput,
    },
  );
  assert.equal(decision.status, 200);
  assert.equal(decision.data.receipt.actorId, 'reviewer');
  const stale = await call(
    server,
    contributor.credential,
    '/api/team/requirements/recover/revisions',
    {
      method: 'POST',
      value: {
        requestId: randomUUID(),
        expectedRevision: 2,
        content: {
          title: 'Stale overwrite',
          outcome: 'Must not replace a newer decision.',
          acceptance: [],
        },
        reason: 'Synthetic conflicting request.',
      },
    },
  );
  assert.equal(stale.status, 409);
  const detail = await call(server, viewer.credential, '/api/team/requirements/recover');
  assert.equal(detail.data.requirement.revision, 3);
  assert.equal(detail.data.requirement.contentRevision, 1);
  assert.equal('status' in detail.data.requirement, false);
  assert.equal(
    detail.data.events.items.find((event) => event.kind === 'decision').actor.id,
    'reviewer',
  );
  const receipt = await call(
    server,
    reviewer.credential,
    '/api/team/requirements/recover/requests/' + decisionInput.requestId,
  );
  assert.deepEqual(receipt.data, decision.data.receipt);
  const unknown = await call(
    server,
    contributor.credential,
    '/api/team/requirements/recover/requests/' + randomUUID(),
  );
  assert.equal(unknown.status, 404);
  assert.match(unknown.data.error.message, /not inferred/);
});

test('credential rotation and revocation affect an already-running server', async (t) => {
  const { root, server, contributor } = await setup(t);
  const rotated = await rotateTeamMemberCredential(root, 'author');
  assert.equal((await call(server, contributor.credential, '/api/team/me')).status, 401);
  assert.equal((await call(server, rotated.credential, '/api/team/me')).status, 200);
  await revokeTeamMember(root, 'author');
  assert.equal((await call(server, rotated.credential, '/api/team/me')).status, 401);
  assert.equal(
    (
      await call(server, rotated.credential, '/api/team/requirements', {
        method: 'POST',
        value: newRequirement(),
      })
    ).status,
    401,
  );
});

test('Host and Origin boundaries cannot be changed by forwarded headers', async (t) => {
  const { server, contributor } = await setup(t);
  for (const headers of [
    { Host: 'attacker.example.test' },
    { Origin: 'https://attacker.example.test' },
    { Origin: 'null' },
    { 'Sec-Fetch-Site': 'cross-site' },
    {
      Host: 'attacker.example.test',
      'X-Forwarded-Host': '127.0.0.1:' + server.port,
      'X-Forwarded-Proto': 'http',
    },
  ]) {
    const response = await call(server, contributor.credential, '/api/team/me', { headers });
    assert.equal(response.status, 403);
    assert.equal(response.headers['access-control-allow-origin'], undefined);
  }
  const duplicate = await call(server, contributor.credential, '/api/team/me', {
    headers: {
      Authorization: ['Bearer ' + contributor.credential, 'Bearer ' + contributor.credential],
    },
  });
  assert.equal(duplicate.status, 400);
});

test('an explicit HTTPS public origin only configures reverse-proxy headers while the listener stays local', async (t) => {
  // This checks the local deployment boundary. It is not a TLS proxy or remote deployment test.
  const { server, contributor, root } = await setup(t, {
    publicOrigin: 'https://team.example.test',
  });
  assert.equal(server.origin, 'https://team.example.test');
  const allowed = await call(server, contributor.credential, '/api/team/me', {
    headers: { Host: 'team.example.test' },
  });
  assert.equal(allowed.status, 200);
  assert.equal(
    (
      await call(server, contributor.credential, '/api/team/me', {
        headers: { 'X-Forwarded-Host': 'team.example.test', 'X-Forwarded-Proto': 'https' },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await call(server, contributor.credential, '/api/team/me', {
        headers: {
          Host: 'team.example.test',
          'X-Forwarded-Host': 'attacker.example.test',
          'X-Forwarded-Proto': 'http',
        },
      })
    ).status,
    200,
  );
  for (const publicOrigin of [
    'http://team.example.test',
    'https://user:secret@team.example.test',
    'https://team.example.test/path',
    'https://team.example.test/?query=1',
    'https://team.example.test/#fragment',
    ' https://team.example.test',
    'https://@team.example.test',
    'https://team.example.test/?',
    'https://team.example.test/#',
    'https://team.example.test/a/..',
  ])
    await assert.rejects(
      startTeamServer(root, { publicOrigin }),
      (error) => error.code === 'invalid_request',
    );
});

test('input bounds, canonical request IDs and filesystem ID aliases fail without extra writes', async (t) => {
  const { server, contributor } = await setup(t);
  const token = contributor.credential;
  const bad = await call(server, token, '/api/team/requirements', {
    method: 'POST',
    raw: '{broken',
  });
  assert.equal(bad.status, 400);
  const media = await call(server, token, '/api/team/requirements', {
    method: 'POST',
    value: newRequirement(),
    headers: { 'Content-Type': 'text/plain' },
  });
  assert.equal(media.status, 400);
  const over = await call(server, token, '/api/team/requirements', {
    method: 'POST',
    raw: 'x',
    headers: { 'Content-Length': String(1024 * 1024 + 1) },
  });
  assert.equal(over.status, 413);
  assert.match(over.data.error.message, /1 MiB/);
  // A legal substantial PRD should not be rejected by the former 64 KiB HTTP limit.
  const long = newRequirement('large-prd');
  long.requirement.acceptance = Array.from(
    { length: 50 },
    (_, index) => 'Criterion ' + index + ': ' + 'x'.repeat(1600),
  );
  assert.ok(Buffer.byteLength(JSON.stringify(long)) > 64 * 1024);
  assert.equal(
    (await call(server, token, '/api/team/requirements', { method: 'POST', value: long })).status,
    200,
  );
  const created = newRequirement('MixedCase');
  created.requestId = 'abcdef12-1234-4abc-8def-123456abcdef';
  assert.equal(
    (await call(server, token, '/api/team/requirements', { method: 'POST', value: created }))
      .status,
    200,
  );
  assert.equal(
    (
      await call(server, token, '/api/team/requirements', {
        method: 'POST',
        value: { ...created, requestId: created.requestId.toUpperCase() },
      })
    ).status,
    400,
  );
  assert.equal((await call(server, token, '/api/team/requirements/mixedcase')).status, 404);
  assert.equal(
    (
      await call(server, token, '/api/team/requirements', {
        method: 'POST',
        value: newRequirement('mixedcase'),
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await call(
        server,
        token,
        '/api/team/requirements/MixedCase/requests/' + created.requestId.toUpperCase(),
      )
    ).status,
    400,
  );
  for (const query of ['limit=0', 'limit=51', 'limit=1&limit=2', 'cursor=', 'unknown=value'])
    assert.equal((await call(server, token, '/api/team/requirements?' + query)).status, 400);
  const forged = await call(server, token, '/api/team/requirements', {
    method: 'POST',
    value: {
      ...newRequirement('forged'),
      actor: { id: 'reviewer', role: 'maintainer', name: 'Forged' },
    },
  });
  assert.equal(forged.status, 400);
  assert.equal((await call(server, token, '/api/team/requirements')).data.items.length, 2);
});

test('saved receipts and member identity survive server restart and do not cause an implicit new write', async (t) => {
  const { server, servers, contributor, root } = await setup(t);
  const given = newRequirement();
  const saved = await call(server, contributor.credential, '/api/team/requirements', {
    method: 'POST',
    value: given,
  });
  assert.equal(saved.status, 200);
  await server.close();
  const restarted = await startTeamServer(root);
  servers.push(restarted);
  const receipt = await call(
    restarted,
    contributor.credential,
    '/api/team/requirements/recover/requests/' + given.requestId,
  );
  assert.deepEqual(receipt.data, saved.data.receipt);
  const detail = await call(restarted, contributor.credential, '/api/team/requirements/recover');
  assert.equal(detail.data.requirement.revision, 1);
  assert.equal(detail.data.events.items.length, 1);
  const replay = await call(restarted, contributor.credential, '/api/team/requirements', {
    method: 'POST',
    value: given,
  });
  assert.equal(replay.data.replayed, true);
  assert.deepEqual(replay.data.receipt, saved.data.receipt);
});

test('browser handoffs replace the presented session at capacity without inheriting its permissions', async (t) => {
  const { root, server, contributor, reviewer, viewer } = await setup(t);
  const redeem = async (token, previousCookie) => {
    const handoff = await server.createBrowserSession(token);
    const url = new URL(handoff.href);
    return call(server, null, url.pathname + url.search, {
      headers: previousCookie ? { Cookie: previousCookie } : {},
    });
  };
  const cookieOf = (response) => {
    assert.equal(response.status, 303, response.text);
    const cookie = response.headers['set-cookie']?.[0]?.split(';')[0];
    assert.match(cookie, /^clinx_team_[a-f0-9]{32}=[a-f0-9]{64}$/);
    return cookie;
  };
  const identity = (cookie) => call(server, null, '/api/team/me', { headers: { Cookie: cookie } });

  const firstCookie = cookieOf(await redeem(contributor.credential));
  let otherCookie;
  for (let index = 1; index < 256; index++)
    otherCookie = cookieOf(await redeem(contributor.credential));

  const full = await redeem(viewer.credential);
  assert.equal(full.status, 429);
  assert.equal(full.headers['set-cookie'], undefined);
  const ambiguous = await redeem(viewer.credential, firstCookie + '; ' + firstCookie);
  assert.equal(ambiguous.status, 429);
  assert.equal((await identity(firstCookie)).status, 200);

  const replacement = await redeem(viewer.credential, firstCookie);
  const viewerCookie = cookieOf(replacement);
  assert.notEqual(viewerCookie, firstCookie);
  assert.equal((await identity(firstCookie)).status, 401);
  assert.equal((await identity(otherCookie)).status, 200);
  const current = await identity(viewerCookie);
  assert.equal(current.status, 200);
  assert.equal(current.data.member.id, viewer.member.id);
  assert.equal(current.data.member.role, 'viewer');
  const deniedWrite = await call(server, null, '/api/team/requirements', {
    method: 'POST',
    value: newRequirement('viewer-cannot-write'),
    headers: { Cookie: viewerCookie },
  });
  assert.equal(deniedWrite.status, 403);

  const pending = await server.createBrowserSession(reviewer.credential);
  await revokeTeamMember(root, reviewer.member.id);
  const pendingUrl = new URL(pending.href);
  const rejected = await call(server, null, pendingUrl.pathname + pendingUrl.search, {
    headers: { Cookie: viewerCookie },
  });
  assert.equal(rejected.status, 401);
  assert.equal(rejected.headers['set-cookie'], undefined);
  assert.equal((await identity(viewerCookie)).status, 200);

  const signedOut = await call(server, null, '/api/team/session/logout', {
    method: 'POST',
    headers: { Cookie: viewerCookie },
  });
  assert.equal(signedOut.status, 200);
  assert.equal((await identity(viewerCookie)).status, 401);
  const available = cookieOf(await redeem(contributor.credential));
  assert.equal((await identity(available)).status, 200);
});

test('a full team backup restores catalog history, files and project work at a new path', async (t) => {
  const { root, server, servers, contributor, viewer } = await setup(t);
  const state = JSON.parse(await fs.readFile(join(root, 'team.json'), 'utf8'));
  assert.equal(state.catalogNamespace, 'workspace-uuid-v1');
  const admin = await addTeamMember(root, {
    id: 'maintainer',
    name: 'Fixture maintainer',
    role: 'maintainer',
  });
  const restoredRoot = await fs.mkdtemp(join(tmpdir(), 'clinx-team-restored-'));
  t.after(() => fs.rm(restoredRoot, { recursive: true, force: true }));

  const mutate = async (path, value, method = 'POST', status = 200) => {
    const result = await call(server, admin.credential, path, { method, value });
    assert.equal(result.status, status, result.text);
    return result.data;
  };
  const read = async (current, path) => {
    const result = await call(current, viewer.credential, path);
    assert.equal(result.status, 200, result.text);
    return result.data;
  };
  await mutate('/api/team/requirements', newRequirement());
  await mutate('/api/team/requirements', newRequirement('unassigned'));
  const project = (
    await mutate(
      '/api/product/projects',
      { requestId: randomUUID(), project: { name: 'Release project', description: 'First scope' } },
      'POST',
      201,
    )
  ).project;
  await mutate(
    '/api/product/projects/' + project.id,
    {
      requestId: randomUUID(),
      expectedRevision: project.revision,
      changes: { description: 'Reviewed scope' },
    },
    'PATCH',
  );
  await mutate('/api/product/assignments', {
    requestId: randomUUID(),
    projectId: project.id,
    workId: 'recover',
    expectedRevision: 2,
  });
  const resources = [];
  for (const type of ['knowledge', 'skill']) {
    const created = await mutate(
      '/api/product/resources',
      {
        requestId: randomUUID(),
        resource: {
          type,
          name: type === 'knowledge' ? 'Release notes' : 'Verify a release',
          ...(type === 'skill'
            ? {
                skillName: 'verify-release-backup',
                description:
                  'Use when checking that a team backup restores the release catalog and its evidence.',
              }
            : {}),
          content:
            type === 'skill'
              ? 'Compare project assignments, resource history, and saved artifacts before backup and after restore.'
              : 'First version',
          projectIds: type === 'knowledge' ? [project.id] : [],
        },
      },
      'POST',
      201,
    );
    await mutate(
      '/api/product/resources/' + created.resource.id,
      {
        requestId: randomUUID(),
        expectedRevision: 1,
        changes: { content: 'Reviewed ' + type + ' content' },
      },
      'PATCH',
    );
    resources.push(created.resource.id);
  }

  const artifactId = randomUUID();
  const bytes = Buffer.from('Saved release evidence.\n', 'utf8');
  const upload = await call(
    server,
    contributor.credential,
    '/api/product/artifacts/' + artifactId,
    {
      method: 'POST',
      raw: bytes,
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Clinx-File-Name': 'release-evidence.txt',
        'X-Clinx-Media-Type': 'text/plain',
      },
    },
  );
  assert.equal(upload.status, 201, upload.text);

  const paths = [
    '/api/team/me',
    '/api/team/requirements/recover',
    '/api/product/catalog',
    '/api/product/projects/' + project.id,
    '/api/product/projects/' + project.id + '/history',
    '/api/product/projects/' + project.id + '/work',
    '/api/team/work?project=' + project.id,
    '/api/team/work?project=unassigned',
    ...resources.flatMap((id) => [
      '/api/product/resources/' + id,
      '/api/product/resources/' + id + '/history',
    ]),
    '/api/product/artifacts/' + artifactId,
  ];
  const before = new Map();
  for (const path of paths) before.set(path, await read(server, path));
  assert.deepEqual(
    before.get('/api/team/work?project=' + project.id).items.map((item) => item.requirement.id),
    ['recover'],
  );
  assert.deepEqual(
    before.get('/api/team/work?project=unassigned').items.map((item) => item.requirement.id),
    ['unassigned'],
  );
  assert.equal(before.get('/api/product/catalog').resources.length, 2);

  await server.close();
  await fs.cp(root, restoredRoot, { recursive: true });
  const restored = await startTeamServer(restoredRoot);
  servers.push(restored);
  for (const path of paths)
    assert.deepEqual(await read(restored, path), before.get(path), 'Restored ' + path);
  const download = await call(
    restored,
    viewer.credential,
    '/api/product/artifacts/' + artifactId + '/content',
  );
  assert.equal(download.status, 200);
  assert.equal(download.text, bytes.toString('utf8'));
  assert.equal(download.headers['x-clinx-sha256'], upload.data.artifact.sha256);

  const fresh = await setup(t);
  const freshIdentity = await call(fresh.server, fresh.viewer.credential, '/api/team/me');
  assert.equal(freshIdentity.status, 200);
  assert.equal(freshIdentity.data.workspace.name, before.get('/api/team/me').workspace.name);
  assert.notEqual(freshIdentity.data.workspace.id, before.get('/api/team/me').workspace.id);
  assert.equal((await call(fresh.server, viewer.credential, '/api/team/me')).status, 401);
  const empty = await call(fresh.server, fresh.viewer.credential, '/api/product/catalog');
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.data.projects, []);
  assert.deepEqual(empty.data.resources, []);
  assert.equal(
    (await call(fresh.server, fresh.viewer.credential, '/api/product/projects/' + project.id))
      .status,
    404,
  );
  assert.equal(
    (await call(fresh.server, fresh.viewer.credential, '/api/team/work?project=' + project.id))
      .status,
    404,
  );
});

test('a candidate URL is never fetched and store failures do not disclose local paths or credentials', async (t) => {
  const { server, contributor, root } = await setup(t);
  let fetched = 0;
  const artifactServer = createServer((_request, response) => {
    fetched++;
    response.end('Synthetic artifact');
  });
  await new Promise((resolve) => artifactServer.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise((resolve, reject) =>
        artifactServer.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  await call(server, contributor.credential, '/api/team/requirements', {
    method: 'POST',
    value: newRequirement(),
  });
  const saved = await call(
    server,
    contributor.credential,
    '/api/team/requirements/recover/candidates',
    {
      method: 'POST',
      value: {
        requestId: randomUUID(),
        expectedRevision: 1,
        candidate: {
          id: 'unfetched',
          requirementRevision: 1,
          sourceRevision: 'fixture-source',
          artifactRevision: 'fixture-artifact',
          url: 'http://127.0.0.1:' + artifactServer.address().port + '/artifact',
          summary: 'Only a supplied reference.',
        },
      },
    },
  );
  assert.equal(saved.status, 200);
  assert.equal(fetched, 0);
  await fs.writeFile(join(root, 'requirements/recover.json'), '{invalid', { mode: 0o600 });
  const broken = await call(server, contributor.credential, '/api/team/requirements/recover');
  assert.equal(broken.status, 500);
  assert.ok(!broken.text.includes(root));
  assert.ok(!broken.text.includes(contributor.credential));
  assert.ok(!broken.text.includes('credentialDigest'));
});
