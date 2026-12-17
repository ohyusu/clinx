import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { chmod, mkdtemp, readFile, readdir, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture, contract, json, put } from './helpers.mjs';
import { sha256 } from '../dist/files.js';
import { saveCandidate } from '../dist/experience-candidates.js';
import { startReview } from '../dist/review.js';
import { startTeamServer } from '../dist/team-server.js';
import {
  addTeamFeedback,
  addTeamMember,
  createTeamRequirement,
  getTeamEvent,
  getTeamRequirement,
  initTeamStore,
} from '../dist/team-store.js';

const writable = { allowTeamWrites: true, allowTaskWrites: true, allowFeedback: true };
const taskPath = (task, suffix) => '/tasks/' + task + '/api/team/' + suffix;
const teamRequirement = (task) => 'shared-' + task;
const reviewToken = (review) => new URLSearchParams(new URL(review.url).hash.slice(1)).get('token');

async function call(review, path, method = 'GET', input, extraHeaders = {}) {
  const headers = {
    Authorization: 'Bearer ' + reviewToken(review),
    Origin: review.origin,
    'Content-Type': 'application/json',
    ...extraHeaders,
  };
  for (const key of Object.keys(headers)) if (headers[key] === null) delete headers[key];
  const response = await fetch(review.origin + path, {
    method,
    headers,
    ...(input === undefined ? {} : { body: JSON.stringify(input) }),
  });
  const text = await response.text();
  return { status: response.status, data: JSON.parse(text), text };
}

function ok(response) {
  assert.equal(response.status, 200, JSON.stringify(response.data));
  return response.data;
}

async function preview(review, path, input) {
  const url = new URL(path, 'http://local.invalid');
  const result = ok(await call(review, url.pathname + '/preview' + url.search, 'POST', input));
  assert.match(result.digest, /^[a-f0-9]{64}$/);
  assert.equal(result.executed, false);
  return result;
}

async function apply(review, path, input) {
  const prepared = await preview(review, path, input);
  const result = ok(
    await call(review, path, 'POST', {
      input,
      expectedPreviewDigest: prepared.digest,
    }),
  );
  return { prepared, result };
}

async function tree(directory, prefix = '') {
  const rows = [];
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return rows;
    throw error;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(directory, entry.name);
    const name = prefix + entry.name;
    if (entry.isDirectory()) {
      rows.push([name, 'directory']);
      rows.push(...(await tree(path, name + '/')));
    } else {
      rows.push([name, sha256(await readFile(path))]);
    }
  }
  return rows;
}

async function retainedText(directory) {
  let value = '';
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    value += entry.isDirectory() ? await retainedText(path) : await readFile(path, 'utf8');
  }
  return value;
}

async function assertNoExecution(root) {
  await assert.rejects(stat(join(root, 'bridge-must-not-run')), { code: 'ENOENT' });
  await assert.rejects(stat(join(root, '.clinx/runs')), { code: 'ENOENT' });
}

async function relayTo(upstream) {
  const controls = { dropPost: false, hideReceipts: false };
  const calls = [];
  const server = createServer(async (incoming, outgoing) => {
    const path = incoming.url ?? '/';
    calls.push({ method: incoming.method, path });
    try {
      if (controls.hideReceipts && path.includes('/requests/')) {
        outgoing.writeHead(404, { 'Content-Type': 'application/json' });
        outgoing.end(
          JSON.stringify({
            error: { code: 'not_found', message: 'No receipt observed in this test response' },
          }),
        );
        return;
      }
      const chunks = [];
      for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks);
      const remote = await fetch(upstream + path, {
        method: incoming.method,
        headers: {
          Authorization: incoming.headers.authorization,
          Origin: upstream,
          ...(body.length ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body.length ? { body } : {}),
        redirect: 'error',
      });
      const text = await remote.text();
      // Drop only after the real service has completed the original mutation.
      if (incoming.method === 'POST' && controls.dropPost) {
        controls.dropPost = false;
        outgoing.destroy();
        return;
      }
      outgoing.writeHead(remote.status, { 'Content-Type': 'application/json' });
      outgoing.end(text);
    } catch {
      outgoing.destroy();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    controls,
    calls,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function setup(t, options = writable) {
  const root = await realpath(
    await fixture((config) => {
      config.checks[0].command = [
        process.execPath,
        '-e',
        "require('node:fs').writeFileSync('bridge-must-not-run', 'unexpected execution')",
      ];
    }),
  );
  const store = await mkdtemp(join(tmpdir(), 'clinx-review-team-store-'));
  const credentials = await mkdtemp(join(tmpdir(), 'clinx-review-team-credentials-'));
  const reviews = [];
  let server, relay;
  t.after(async () => {
    await Promise.all(reviews.map((review) => review.stop()));
    if (relay) await relay.close();
    if (server) await server.close();
    await Promise.all(
      [root, store, credentials].map((path) => rm(path, { recursive: true, force: true })),
    );
  });
  await json(join(root, 'clinx/tasks/other/contract.json'), {
    ...contract(),
    id: 'other',
    title: 'Other independent fixture task',
  });
  await initTeamStore(store, { name: 'Synthetic bridge team' });
  const author = await addTeamMember(store, {
    id: 'author',
    name: 'Fixture author',
    role: 'contributor',
  });
  const reviewer = await addTeamMember(store, {
    id: 'reviewer',
    name: 'Fixture reviewer',
    role: 'maintainer',
  });
  const credentialFiles = {};
  for (const [name, issued] of Object.entries({ author, reviewer })) {
    credentialFiles[name] = join(credentials, name + '.json');
    await json(credentialFiles[name], issued);
    await chmod(credentialFiles[name], 0o600);
  }
  for (const task of ['change', 'other']) {
    await createTeamRequirement(store, author.credential, {
      requestId: randomUUID(),
      requirement: {
        id: teamRequirement(task),
        title: 'Shared fixture ' + task,
        outcome: 'Review the exact proposed result for ' + task,
        acceptance: ['A member can inspect the proposed result and report a problem.'],
      },
    });
  }
  server = await startTeamServer(store);
  relay = await relayTo(server.origin);
  const start = async (selectedOptions, task) => {
    const review = await startReview(root, task, selectedOptions);
    reviews.push(review);
    return review;
  };
  const review = await start(options);
  return { root, store, author, reviewer, credentialFiles, server, relay, review, start };
}

async function connect(local, member = 'author') {
  const input = {
    id: randomUUID(),
    name: 'Explicit fixture ' + member,
    origin: local.relay.origin,
    credentialFile: local.credentialFiles[member],
    allowLoopback: true,
  };
  const saved = await apply(local.review, '/api/team/connections', input);
  assert.equal(saved.result.state, 'saved');
  return { input, ...saved, id: input.id };
}

async function link(local, connection, task = 'change') {
  const input = {
    id: randomUUID(),
    connectionId: connection.id,
    requirementId: teamRequirement(task),
    taskId: task,
    mode: 'existing',
  };
  const saved = await apply(local.review, taskPath(task, 'links'), input);
  assert.equal(saved.result.state, 'saved');
  assert.equal(saved.result.record.taskId, task);
  return { input, ...saved, id: input.id, task };
}

async function registerCandidate(local, task = 'change') {
  const id = randomUUID();
  const directory = '.clinx/inbox/' + id;
  await json(join(local.root, directory, 'build.json'), {
    fixture: 'external-declaration',
    task,
    execution: 'not-observed',
  });
  await put(join(local.root, directory, 'app.js'), 'export const fixture = "candidate";');
  const sourceDigest = sha256(await readFile(join(local.root, 'src/input.txt')));
  const saved = await saveCandidate(local.root, task, {
    version: 1,
    id,
    title: 'Synthetic candidate for ' + task,
    producer: {
      kind: 'external',
      identity: 'bridge-test-builder',
      description: 'Explicit fixture declaration, without a native execution claim',
    },
    components: [
      {
        id: 'web',
        title: 'Fixture page',
        build: {
          identity: 'fixture-' + id,
          inputs: [
            {
              source: 'main',
              scope: 'Explicit fixture source',
              files: [{ path: 'src/input.txt', sha256: sourceDigest }],
            },
          ],
          configuration: [],
          records: ['build'],
        },
        artifacts: ['page'],
        dependsOn: [],
      },
    ],
    artifacts: [{ id: 'page', kind: 'local', original: 'module' }],
    entries: [],
    originals: [
      { id: 'build', path: directory + '/build.json', description: 'Fixture build declaration' },
      { id: 'module', path: directory + '/app.js', description: 'Fixture artifact bytes' },
    ],
    limitations: ['No runtime behavior or business acceptance is asserted by this fixture.'],
  });
  return { id: saved.id, digest: saved.digest, component: 'web' };
}

async function publish(local, association) {
  const candidate = await registerCandidate(local, association.task);
  const input = {
    requestId: randomUUID(),
    linkId: association.id,
    candidate,
    url: 'https://artifact.invalid/fixture/' + candidate.id,
    summary: 'Candidate reference for explicit member inspection',
  };
  const saved = await apply(local.review, taskPath(association.task, 'candidates'), input);
  assert.equal(saved.result.state, 'confirmed');
  const inspected = ok(
    await call(local.review, taskPath(association.task, 'candidates/' + input.requestId)),
  );
  return { input, candidate, inspected, ...saved };
}

async function reportRemoteFeedback(local, task = 'change', candidate) {
  const requirementId = teamRequirement(task);
  const current = await getTeamRequirement(local.store, local.reviewer.credential, requirementId);
  const input = {
    requestId: randomUUID(),
    expectedRevision: current.requirement.revision,
    feedback: {
      requirementRevision: current.requirement.contentRevision,
      text: 'The fixture result needs a clearly explained retry action.',
      ...(candidate ? { candidate } : {}),
    },
  };
  await addTeamFeedback(local.store, local.reviewer.credential, requirementId, input);
  return getTeamEvent(local.store, local.reviewer.credential, requirementId, input.requestId);
}

async function adopt(local, association, event) {
  const input = {
    id: randomUUID(),
    linkId: association.id,
    event: { id: event.event.id, digest: event.digest },
    locale: 'en',
  };
  const saved = await apply(local.review, taskPath(association.task, 'feedback'), input);
  assert.equal(saved.result.state, 'saved');
  return { input, ...saved };
}

const posts = (relay) => relay.calls.filter((entry) => entry.method === 'POST').length;

test('team HTTP endpoints retain authentication, Origin and default read-only capabilities', async (t) => {
  const local = await setup(t, {});
  const { review } = local;
  const before = await tree(local.root);
  const routes = [
    '/api/team/connections/preview',
    '/api/team/connections',
    taskPath('change', 'links/preview'),
    taskPath('change', 'links'),
    taskPath('change', 'links/' + randomUUID() + '/resume'),
    taskPath('change', 'candidates/preview'),
    taskPath('change', 'candidates'),
    taskPath('change', 'feedback/preview'),
    taskPath('change', 'feedback'),
    taskPath('change', 'feedback/' + randomUUID() + '/resume'),
    taskPath('change', 'actions/preview'),
    taskPath('change', 'actions'),
  ];
  const list = ok(await call(review, '/api/team/connections'));
  assert.deepEqual(list.records, []);
  assert.deepEqual(list.capabilities, {
    allowTeamWrites: false,
    allowTaskWrites: false,
    allowFeedback: false,
  });
  assert.equal((await fetch(review.origin + '/api/team/connections')).status, 401);
  assert.equal(
    (
      await call(review, '/api/team/connections', 'GET', undefined, {
        Authorization: 'Bearer ' + '0'.repeat(64),
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await call(review, '/api/team/connections', 'GET', undefined, {
        Origin: 'https://outside.invalid',
      })
    ).status,
    403,
  );
  for (const path of routes) {
    const denied = await call(review, path, 'POST', {});
    assert.equal(denied.status, 403, path);
    assert.equal(denied.data.notRecorded, true, path);
  }
  const enabled = await local.start(writable);
  for (const Origin of [null, 'https://outside.invalid']) {
    assert.equal(
      (
        await call(
          enabled,
          '/api/team/connections/preview',
          'POST',
          {},
          {
            Origin,
          },
        )
      ).status,
      403,
    );
  }
  const hostStatus = await new Promise((resolve, reject) => {
    const req = request(
      enabled.origin + '/api/team/connections',
      {
        headers: { Host: 'outside.invalid' },
      },
      (response) => {
        response.resume();
        resolve(response.statusCode);
      },
    );
    req.on('error', reject);
    req.end();
  });
  assert.equal(hostStatus, 421);
  assert.equal((await call(enabled, '/api/team/connections', 'PUT', {})).status, 405);
  assert.equal(local.relay.calls.length, 0);
  assert.deepEqual(await tree(local.root), before);
  await assertNoExecution(local.root);
});

test('team writes additionally require task permission for links and feedback permission for adoption', async (t) => {
  const local = await setup(t, { allowTeamWrites: true });
  const connection = await connect(local);
  const before = await tree(local.root);
  const remoteCalls = local.relay.calls.length;
  for (const suffix of [
    'links/preview',
    'links',
    'links/' + randomUUID() + '/resume',
    'feedback/preview',
    'feedback',
    'feedback/' + randomUUID() + '/resume',
  ]) {
    const result = await call(local.review, taskPath('change', suffix), 'POST', {});
    assert.equal(result.status, 403, suffix);
    assert.equal(result.data.notRecorded, true);
  }
  const tasksOnly = await local.start({ allowTeamWrites: true, allowTaskWrites: true });
  const feedbackOnly = await local.start({ allowTeamWrites: true, allowFeedback: true });
  assert.equal(
    (await call(tasksOnly, taskPath('change', 'feedback/preview'), 'POST', {})).status,
    403,
  );
  assert.equal(
    (await call(feedbackOnly, taskPath('change', 'links/preview'), 'POST', {})).status,
    403,
  );
  assert.equal(
    (
      await call(tasksOnly, taskPath('change', 'feedback/' + randomUUID() + '/resume'), 'POST', {
        expectedDigest: '0'.repeat(64),
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await call(feedbackOnly, taskPath('change', 'links/' + randomUUID() + '/resume'), 'POST', {
        expectedDigest: '0'.repeat(64),
      })
    ).status,
    403,
  );
  assert.equal(local.relay.calls.length, remoteCalls);
  assert.deepEqual(await tree(local.root), before);
  assert.equal(ok(await call(local.review, '/api/team/connections')).records[0].id, connection.id);
  await assertNoExecution(local.root);
});

test('team HTTP bridge connects, links, publishes and adopts exact member feedback without executing or accepting it', async (t) => {
  const local = await setup(t);
  const initial = await tree(local.root);
  const connectionInput = {
    id: randomUUID(),
    name: 'Reviewed fixture connection',
    origin: local.relay.origin,
    credentialFile: local.credentialFiles.author,
    allowLoopback: true,
  };
  const connectionPreview = await preview(local.review, '/api/team/connections', connectionInput);
  assert.deepEqual(await tree(local.root), initial);
  const connectionSaved = ok(
    await call(local.review, '/api/team/connections', 'POST', {
      input: connectionInput,
      expectedPreviewDigest: connectionPreview.digest,
    }),
  );
  const connection = { id: connectionInput.id };
  assert.equal(connectionSaved.state, 'saved');
  assert.equal(connectionSaved.record.target.memberId, local.author.member.id);
  assert.equal(
    ok(await call(local.review, '/api/team/connections/' + connection.id)).id,
    connection.id,
  );
  assert.equal(ok(await call(local.review, '/api/team/connections')).records.length, 1);
  const members = await call(local.review, '/api/team/members?connectionId=' + connection.id);
  assert.deepEqual(
    ok(members)
      .members.map((member) => member.id)
      .sort(),
    ['author', 'reviewer'],
  );
  assert.ok(!members.text.includes('credentialDigest'));
  const work = ok(await call(local.review, '/api/team/work?connectionId=' + connection.id));
  assert.deepEqual(work.records.map((item) => item.requirement.id).sort(), [
    'shared-change',
    'shared-other',
  ]);
  assert.ok(work.records.every((item) => item.responsibility.owner === null));

  const change = await link(local, connection);
  const other = await link(local, connection, 'other');
  const linked = ok(await call(local.review, '/api/team/links'));
  assert.equal(linked.records.length, 2);
  assert.deepEqual(linked.workspace.tasks.map((item) => item.id).sort(), ['change', 'other']);
  const scopedChange = ok(await call(local.review, taskPath('change', 'links')));
  assert.deepEqual(
    scopedChange.records.map((item) => item.id),
    [change.id],
  );
  assert.equal(scopedChange.taskId, 'change');
  assert.equal(
    scopedChange.taskTitle,
    linked.workspace.tasks.find((item) => item.id === 'change').title,
  );
  assert.notEqual(scopedChange.taskTitle, 'change');
  assert.deepEqual(
    ok(await call(local.review, taskPath('other', 'links'))).records.map((item) => item.id),
    [other.id],
  );

  const claim = {
    requestId: randomUUID(),
    connectionId: connection.id,
    requirementId: teamRequirement('change'),
    operation: 'responsibility',
    data: { action: 'claim', reason: 'I explicitly accept delivery responsibility.' },
  };
  const actionPath = taskPath('change', 'actions') + '?linkId=' + change.id;
  const claimed = await apply(local.review, actionPath, claim);
  assert.equal(claimed.result.state, 'confirmed');
  assert.equal(claimed.result.acceptance, 'not-assessed');
  const publication = await publish(local, change);
  assert.deepEqual(publication.inspected.context.localCandidate, publication.candidate);
  assert.equal(publication.inspected.candidate.trust, 'member-supplied-reference');
  assert.deepEqual(publication.inspected.urlReference, {
    url: publication.input.url,
    access: 'not-checked',
    loopback: false,
  });
  assert.equal(publication.inspected.acceptance, 'not-assessed');
  const remoteCandidate = {
    id: publication.inspected.candidate.id,
    digest: publication.inspected.candidate.digest,
  };
  const remoteEvent = await reportRemoteFeedback(local, 'change', remoteCandidate);
  const event = ok(
    await call(
      local.review,
      taskPath('change', 'events/' + remoteEvent.event.id) + '?linkId=' + change.id,
    ),
  );
  assert.equal(event.digest, remoteEvent.digest);
  assert.equal(event.event.actor.id, local.reviewer.member.id);
  const beforeAdoptionPosts = posts(local.relay);
  const adoption = await adopt(local, change, event);
  assert.equal(posts(local.relay), beforeAdoptionPosts);
  assert.equal(adoption.result.executed, false);
  assert.deepEqual(adoption.result.feedback.report.teamSource, {
    version: 1,
    origin: local.relay.origin,
    teamId: connectionSaved.record.target.teamId,
    requirementId: teamRequirement('change'),
    requirementRevision: 1,
    event: { id: event.event.id, digest: event.digest },
    actor: event.event.actor,
    candidate: remoteCandidate,
  });
  assert.deepEqual(adoption.result.feedback.report.resultContext.origin, {
    kind: 'candidate',
    ...publication.candidate,
  });
  assert.equal(adoption.result.nextAction.kind, 'feedback-handoff');
  assert.equal(adoption.result.nextAction.prepareFields.feedback, adoption.result.feedback.id);
  assert.equal(adoption.result.nextAction.blockedReason, null);
  const adoptionRead = ok(
    await call(local.review, taskPath('change', 'feedback/' + adoption.input.id)),
  );
  assert.deepEqual(adoptionRead.selection, adoption.result.selection);
  const beforeResumeCalls = local.relay.calls.length;
  for (const [suffix, digest] of [
    ['links/' + change.id + '/resume', change.result.record.digest],
    ['feedback/' + adoption.input.id + '/resume', adoption.result.record.digest],
  ]) {
    assert.equal(
      (
        await call(local.review, taskPath('change', suffix), 'POST', {
          expectedDigest: '0'.repeat(64),
        })
      ).status,
      400,
    );
    const resumed = ok(
      await call(local.review, taskPath('change', suffix), 'POST', {
        expectedDigest: digest,
      }),
    );
    assert.equal(resumed.state, 'saved');
    assert.equal(resumed.executed, false);
    assert.equal(local.relay.calls.length, beforeResumeCalls);
  }
  assert.equal(ok(await call(local.review, taskPath('change', 'feedback'))).records.length, 1);
  assert.equal(ok(await call(local.review, taskPath('other', 'feedback'))).records.length, 0);

  for (const state of ['received', 'working', 'addressed']) {
    const handling = {
      requestId: randomUUID(),
      connectionId: connection.id,
      requirementId: teamRequirement('change'),
      operation: 'feedback-handling',
      data: {
        feedback: { id: event.event.id, digest: event.digest },
        state,
        summary: 'Explicit fixture member handling statement: ' + state,
        ...(state === 'addressed' ? { candidate: remoteCandidate } : {}),
      },
    };
    const recorded = await apply(local.review, actionPath, handling);
    assert.equal(recorded.result.state, 'confirmed');
    assert.equal(recorded.result.executed, false);
    assert.equal(recorded.result.acceptance, 'not-assessed');
  }
  const updates = ok(
    await call(local.review, taskPath('change', 'updates') + '?linkId=' + change.id),
  );
  assert.equal(updates.responsibility.responsibility.owner.id, 'author');
  assert.equal(updates.feedbackHandling.items[0].state, 'addressed');
  assert.deepEqual(updates.feedbackHandling.items[0].candidate, remoteCandidate);
  assert.ok(
    updates.events.items.every(
      (item) => !(item.kind === 'decision' && item.data.verdict === 'accepted'),
    ),
  );
  const listed = ok(await call(local.review, taskPath('change', 'candidates')));
  assert.equal(listed.candidates.acceptance, 'not-assessed');
  assert.equal(listed.publications.records.length, 1);
  assert.equal(listed.publications.records[0].requestId, publication.input.requestId);
  const retained = await retainedText(local.root);
  for (const credential of [local.author.credential, local.reviewer.credential]) {
    assert.ok(!retained.includes(credential));
    assert.ok(!members.text.includes(credential));
  }
  await assertNoExecution(local.root);
});

test('task-scoped team HTTP requests reject another task before remote reads or local writes', async (t) => {
  const local = await setup(t);
  const connection = await connect(local);
  const change = await link(local, connection);
  const other = await link(local, connection, 'other');
  const publication = await publish(local, other);
  const event = await reportRemoteFeedback(local, 'other', {
    id: publication.inspected.candidate.id,
    digest: publication.inspected.candidate.digest,
  });
  const adoption = await adopt(local, other, event);
  const otherAction = {
    requestId: randomUUID(),
    connectionId: connection.id,
    requirementId: teamRequirement('other'),
    operation: 'responsibility',
    data: { action: 'claim', reason: 'Own the other work item.' },
  };
  const action = await apply(
    local.review,
    taskPath('other', 'actions') + '?linkId=' + other.id,
    otherAction,
  );
  assert.equal(action.result.state, 'confirmed');

  const before = await tree(local.root);
  const remoteCalls = local.relay.calls.length;
  const save = (input) => ({ input, expectedPreviewDigest: 'a'.repeat(64) });
  const cases = [
    ['GET', 'links/' + other.id],
    ['GET', 'updates?linkId=' + other.id],
    ['GET', 'events/' + event.event.id + '?linkId=' + other.id],
    ['GET', 'candidates/' + publication.input.requestId],
    ['GET', 'feedback/' + adoption.input.id],
    ['GET', 'actions/' + otherAction.requestId + '?linkId=' + change.id],
    ['POST', 'links/preview', other.input],
    ['POST', 'links', save(other.input)],
    ['POST', 'links/' + other.id + '/resume', { expectedDigest: other.result.record.digest }],
    ['POST', 'links/preview', { ...change.input, id: randomUUID(), mode: 'create' }],
    ['POST', 'candidates/preview', publication.input],
    ['POST', 'candidates', save(publication.input)],
    ['POST', 'feedback/preview', adoption.input],
    ['POST', 'feedback', save(adoption.input)],
    [
      'POST',
      'feedback/' + adoption.input.id + '/resume',
      { expectedDigest: adoption.result.record.digest },
    ],
    ['POST', 'actions/preview?linkId=' + other.id, otherAction],
    ['POST', 'actions?linkId=' + other.id, save(otherAction)],
    ['POST', 'actions/preview?linkId=' + change.id, otherAction],
    ['POST', 'actions?linkId=' + change.id, save(otherAction)],
    ['POST', 'actions/preview', otherAction],
  ];
  for (const [method, suffix, input] of cases) {
    const result = await call(local.review, taskPath('change', suffix), method, input);
    assert.equal(result.status, 400, suffix + ': ' + JSON.stringify(result.data));
    if (method === 'POST') {
      // Adoption recovery checks scope inside the bridge; preserve its conservative
      // response once dispatched, even when the underlying guard prevented effects.
      const expected = suffix === 'feedback/' + adoption.input.id + '/resume' ? undefined : true;
      assert.equal(result.data.notRecorded, expected, suffix);
    }
    assert.equal(local.relay.calls.length, remoteCalls, suffix + ' reached the remote service');
  }
  assert.deepEqual(await tree(local.root), before);
  await assertNoExecution(local.root);
});

for (const kind of ['candidate', 'responsibility']) {
  test(
    'unknown ' +
      kind +
      ' HTTP submission only queries its exact original receipt and never re-POSTs',
    async (t) => {
      const local = await setup(t);
      const connection = await connect(local);
      const association = await link(local, connection);
      const input =
        kind === 'candidate'
          ? {
              requestId: randomUUID(),
              linkId: association.id,
              candidate: await registerCandidate(local),
              url: 'https://artifact.invalid/lost-response',
            }
          : {
              requestId: randomUUID(),
              connectionId: connection.id,
              requirementId: teamRequirement('change'),
              operation: 'responsibility',
              data: { action: 'claim', reason: 'Explicit responsibility with a lost response.' },
            };
      const path =
        kind === 'candidate'
          ? taskPath('change', 'candidates')
          : taskPath('change', 'actions') + '?linkId=' + association.id;
      const inspectPath =
        kind === 'candidate'
          ? taskPath('change', 'candidates/' + input.requestId)
          : taskPath('change', 'actions/' + input.requestId) + '?linkId=' + association.id;
      const prepared = await preview(local.review, path, input);
      const envelope = { input, expectedPreviewDigest: prepared.digest };
      const beforePosts = posts(local.relay);
      local.relay.controls.dropPost = true;
      local.relay.controls.hideReceipts = true;
      const initial = ok(await call(local.review, path, 'POST', envelope));
      assert.equal(initial.state, 'unknown');
      assert.equal(initial.receipt, null);
      assert.equal(initial.executed, false);
      assert.equal(initial.acceptance, 'not-assessed');
      assert.equal(initial.notRecorded, undefined);
      assert.equal(posts(local.relay), beforePosts + 1);
      const originalPath = join(
        local.root,
        '.clinx/team-requests',
        input.requestId,
        'request.json',
      );
      const originalBytes = await readFile(originalPath, 'utf8');
      const committed = await getTeamRequirement(
        local.store,
        local.author.credential,
        teamRequirement('change'),
      );
      assert.ok(committed.events.items.some((event) => event.id === input.requestId));

      const recoveryCalls = local.relay.calls.length;
      assert.equal(ok(await call(local.review, inspectPath)).state, 'unknown');
      assert.equal(ok(await call(local.review, path, 'POST', envelope)).state, 'unknown');
      assert.equal(posts(local.relay), beforePosts + 1);
      // A later member event changes the current revision, not the original operation identity.
      await reportRemoteFeedback(local);
      local.relay.controls.hideReceipts = false;
      const recovered = ok(await call(local.review, inspectPath));
      assert.equal(recovered.state, 'confirmed');
      assert.equal(recovered.receipt.requestId, input.requestId);
      assert.equal(recovered.receipt.inputDigest, initial.record.inputDigest);
      assert.deepEqual(recovered.record, initial.record);
      const repeated = ok(await call(local.review, path, 'POST', envelope));
      assert.equal(repeated.state, 'confirmed');
      assert.deepEqual(repeated.receipt, recovered.receipt);
      assert.equal(posts(local.relay), beforePosts + 1);
      assert.equal(await readFile(originalPath, 'utf8'), originalBytes);
      const receiptPath = '/api/team/requirements/shared-change/requests/' + input.requestId;
      assert.ok(local.relay.calls.slice(recoveryCalls).some((entry) => entry.path === receiptPath));
      assert.ok(
        local.relay.calls
          .slice(recoveryCalls)
          .every(
            (entry) => entry.method === 'GET' && ['/api/team/me', receiptPath].includes(entry.path),
          ),
      );
      await assertNoExecution(local.root);
    },
  );
}

test('team HTTP previews retain exact versions and reject changed input without inventing an absent-operation claim', async (t) => {
  const local = await setup(t);
  const connection = await connect(local);
  const association = await link(local, connection);
  const input = {
    requestId: randomUUID(),
    connectionId: connection.id,
    requirementId: teamRequirement('change'),
    operation: 'responsibility',
    data: { action: 'claim', reason: 'A claim with a reviewed version.' },
  };
  const path = taskPath('change', 'actions') + '?linkId=' + association.id;
  const prepared = await preview(local.review, path, input);
  const event = await reportRemoteFeedback(local);
  const before = await tree(local.root);
  const beforePosts = posts(local.relay);
  const changed = await call(local.review, path, 'POST', {
    input,
    expectedPreviewDigest: prepared.digest,
  });
  assert.equal(changed.status, 400);
  assert.match(changed.data.error, /changed since preview/i);
  assert.equal(changed.data.notRecorded, undefined);
  assert.equal(posts(local.relay), beforePosts);
  assert.deepEqual(await tree(local.root), before);
  const wrongDigest = {
    id: randomUUID(),
    linkId: association.id,
    event: { id: event.event.id, digest: '0'.repeat(64) },
    locale: 'en',
  };
  const rejected = await call(
    local.review,
    taskPath('change', 'feedback/preview'),
    'POST',
    wrongDigest,
  );
  assert.equal(rejected.status, 400);
  assert.match(rejected.data.error, /digest differs/i);
  assert.equal(rejected.data.notRecorded, undefined);
  assert.deepEqual(await tree(local.root), before);
  const calls = local.relay.calls.length;
  for (const suffix of [
    'updates?linkId=' + association.id + '&linkId=' + association.id,
    'updates?linkId=' + association.id + '&unknown=1',
    'events/' + event.event.id + '?linkId=' + association.id + '&extra=1',
  ]) {
    assert.equal((await call(local.review, taskPath('change', suffix))).status, 400);
    assert.equal(local.relay.calls.length, calls);
  }
  await assertNoExecution(local.root);
});
