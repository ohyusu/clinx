import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readFile, readdir, realpath, rm, unlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture, json, put } from './helpers.mjs';
import { nativeGoalFixture, nativeTurn, untilGoal } from './host-goal-fixture.mjs';
import { deliveryDelegations } from '../dist/delivery-delegation.js';
import { reviewHostGoals } from '../dist/review-host-goals.js';
import { readNativeGoalResults } from '../dist/review-goal-results.js';
import { candidateGoalProducer } from '../dist/candidate-goal-producer.js';
import { validateNativeGoalFeedbackContinuation } from '../dist/native-goal-feedback.js';
import { canonical, sha256 } from '../dist/files.js';
import { addFeedback } from '../dist/feedback.js';
import { readTask } from '../dist/task.js';
import { openWorkspace } from '../dist/workspace.js';
import { previewProductContinuation } from '../dist/product-workspace.js';
import { readCandidate, saveCandidate } from '../dist/experience-candidates.js';
import {
  addTeamCandidate,
  addTeamDecision,
  addTeamFeedback,
  addTeamMember,
  createTeamRequirement,
  getTeamEvent,
  getTeamRequirement,
  getTeamResponsibility,
  initTeamStore,
  reviseTeamRequirement,
  rotateTeamMemberCredential,
} from '../dist/team-store.js';
import { startTeamServer } from '../dist/team-server.js';
import {
  inspectRemoteTeamRequirement,
  inspectTeamAction,
  listRemoteTeamMembers,
  listRemoteTeamWork,
  listTeamConnections,
  previewTeamAction,
  previewTeamConnection,
  readTeamConnection,
  saveTeamConnection,
  submitTeamAction,
} from '../dist/team-client.js';
import {
  listTeamLinks,
  previewTeamLink,
  readTeamLink,
  resumeTeamLink,
  saveTeamLink,
} from '../dist/team-links.js';
import {
  inspectTeamCandidatePublication,
  listTeamCandidatePublications,
  previewTeamCandidatePublication,
  publishTeamCandidate,
} from '../dist/team-candidates.js';
import {
  adoptTeamFeedback,
  inspectTeamFeedbackAdoption,
  listTeamFeedbackAdoptions,
  previewTeamFeedbackAdoption,
  resumeTeamFeedbackAdoption,
} from '../dist/team-feedback.js';

async function relay(t, upstream) {
  const calls = [],
    controls = { dropPost: false, hideReceipts: false, beforeEvents: null, echoCredential: false };
  const server = createServer(async (request, response) => {
    const path = request.url ?? '/';
    calls.push({ method: request.method, path });
    try {
      if (controls.hideReceipts && path.includes('/requests/')) {
        response.writeHead(404, { 'Content-Type': 'application/json' });
        response.end(
          JSON.stringify({ error: { code: 'not_found', message: 'Fixture receipt not observed' } }),
        );
        return;
      }
      if (controls.beforeEvents && path.includes('/events?')) {
        const hook = controls.beforeEvents;
        controls.beforeEvents = null;
        await hook();
      }
      const chunks = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks);
      const remote = await fetch(upstream + path, {
        method: request.method,
        headers: {
          Authorization: request.headers.authorization,
          Origin: upstream,
          ...(body.length ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body.length ? { body } : {}),
        redirect: 'error',
      });
      const value = await remote.json();
      if (controls.echoCredential && path === '/api/team/me')
        value.member.name = request.headers.authorization.slice(7);
      if (request.method === 'POST' && controls.dropPost) {
        controls.dropPost = false;
        response.destroy();
        return;
      }
      response.writeHead(remote.status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(value));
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
  return { origin: 'http://127.0.0.1:' + server.address().port, calls, controls };
}
async function setup(t) {
  const root = await realpath(
    await fixture((config) => {
      config.checks[0].command = [
        process.execPath,
        '-e',
        "require('node:fs').writeFileSync('must-not-run','bad')",
      ];
    }),
  );
  const store = await mkdtemp(join(tmpdir(), 'clinx-team-local-store-'));
  const secrets = await mkdtemp(join(tmpdir(), 'clinx-team-local-secret-'));
  await initTeamStore(store, { name: 'Two-member fixture team' });
  const author = await addTeamMember(store, {
    id: 'author',
    name: 'Original work author',
    role: 'maintainer',
  });
  const member = await addTeamMember(store, {
    id: 'member',
    name: 'Local collaborating member',
    role: 'contributor',
  });
  await createTeamRequirement(store, author.credential, {
    requestId: randomUUID(),
    requirement: {
      id: 'shared',
      title: 'Shared requirement',
      outcome: 'Preserve user-entered values',
      acceptance: ['Values remain after returning'],
      externalRef: { workspaceId: 'original-workspace', taskId: 'original-task' },
    },
  });
  const credentialFile = join(secrets, 'member.json');
  await json(credentialFile, member);
  await chmod(credentialFile, 0o600);
  const server = await startTeamServer(store);
  t.after(async () => {
    await server.close();
    await Promise.all(
      [root, store, secrets].map((path) => rm(path, { recursive: true, force: true })),
    );
  });
  const proxy = await relay(t, server.origin);
  const input = {
    id: randomUUID(),
    name: 'My team identity',
    origin: proxy.origin,
    credentialFile,
    allowLoopback: true,
  };
  const preview = await previewTeamConnection(root, input);
  const connection = await saveTeamConnection(root, preview.input, preview.digest);
  const revision = async () =>
    (await getTeamRequirement(store, author.credential, 'shared')).requirement.revision;
  const event = async (result) =>
    getTeamEvent(store, author.credential, 'shared', result.receipt.eventId);
  return {
    root,
    store,
    author,
    member,
    credentialFile,
    proxy,
    connection: connection.record,
    revision,
    event,
  };
}
async function linkWork(s, overrides = {}) {
  const input = {
    id: randomUUID(),
    connectionId: s.connection.id,
    requirementId: 'shared',
    taskId: 'change',
    mode: 'existing',
    ...overrides,
  };
  const preview = await previewTeamLink(s.root, input);
  return (await saveTeamLink(s.root, input, preview.digest)).record;
}
async function candidate(
  s,
  producer = {
    kind: 'external',
    identity: 'fixture-builder',
    description: 'Local build declaration, no runtime observation',
  },
) {
  await put(join(s.root, '.clinx/inbox/build.json'), '{"build":"fixture"}');
  await put(join(s.root, '.clinx/inbox/module.js'), 'export const value = "original";');
  const input = {
    version: 1,
    id: randomUUID(),
    title: 'Exact local fixture candidate',
    producer,
    components: [
      {
        id: 'web',
        title: 'Value form',
        build: {
          identity: 'fixture-build',
          inputs: [
            {
              source: 'main',
              scope: 'Declared input',
              files: [{ path: 'src/input.txt', sha256: sha256('baseline') }],
            },
          ],
          configuration: [{ name: 'runtime', identity: 'fixture-runtime' }],
          records: ['build-record'],
        },
        artifacts: ['module'],
        dependsOn: [],
      },
    ],
    artifacts: [{ id: 'module', kind: 'local', original: 'module-original' }],
    entries: [
      {
        id: 'page',
        title: 'Form',
        kind: 'web',
        url: 'https://example.test/result',
        components: ['web'],
      },
    ],
    originals: [
      {
        id: 'build-record',
        path: '.clinx/inbox/build.json',
        description: 'Original build declaration',
      },
      { id: 'module-original', path: '.clinx/inbox/module.js', description: 'Original bytes' },
    ],
    limitations: ['No model, runtime, or user acceptance has been exercised'],
  };
  await saveCandidate(s.root, 'change', input);
  const saved = await readCandidate(s.root, 'change', input.id);
  return { id: input.id, digest: saved.digest, component: 'web' };
}
async function publication(s, link, localCandidate) {
  const input = {
    requestId: randomUUID(),
    linkId: link.id,
    candidate: localCandidate,
    url: 'http://localhost:4000/result',
    summary: 'Member-supplied candidate URL',
  };
  const preview = await previewTeamCandidatePublication(s.root, input);
  const saved = await publishTeamCandidate(s.root, input, preview.digest);
  return { input, preview, saved, candidate: preview.candidate };
}
async function remoteFeedback(s, selection) {
  return s.event(
    await addTeamFeedback(s.store, s.author.credential, 'shared', {
      requestId: randomUUID(),
      expectedRevision: await s.revision(),
      feedback: {
        requirementRevision: 1,
        ...(selection ? { candidate: { id: selection.id, digest: selection.digest } } : {}),
        text: 'Returning to the form loses the entered values.',
      },
    }),
  );
}

test('connections retain only a private credential reference and use the collaborating member identity', async (t) => {
  const s = await setup(t);
  assert.equal(s.connection.identity.member.id, 'member');
  assert.equal((await readTeamConnection(s.root, s.connection.id)).digest, s.connection.digest);
  const records = await listTeamConnections(s.root);
  assert.equal(records.records.length, 1);
  const bytes = await readFile(
    join(s.root, '.clinx/team-connections', s.connection.id + '.json'),
    'utf8',
  );
  assert.ok(!bytes.includes(s.member.credential));
  assert.ok(!bytes.includes(s.author.credential));
  assert.equal((await listRemoteTeamMembers(s.root, s.connection.id)).members.length, 2);
  assert.equal(
    (await listRemoteTeamWork(s.root, s.connection.id)).records[0].requirement.externalRef.taskId,
    'original-task',
  );
  const rotated = await rotateTeamMemberCredential(s.store, 'member');
  await json(s.credentialFile, rotated);
  await chmod(s.credentialFile, 0o600);
  assert.equal(
    (await listRemoteTeamWork(s.root, s.connection.id)).identity.member.credentialVersion,
    2,
  );
  await json(s.credentialFile, s.author);
  await chmod(s.credentialFile, 0o600);
  await assert.rejects(listRemoteTeamWork(s.root, s.connection.id), /identity differs/);
});

test('connection reuse rejects credential echoes and changed saved destinations before forwarding secrets', async (t) => {
  const s = await setup(t);
  s.proxy.controls.echoCredential = true;
  await assert.rejects(
    listRemoteTeamWork(s.root, s.connection.id),
    (error) =>
      /credential material/.test(error.message) && !error.message.includes(s.member.credential),
  );
  s.proxy.controls.echoCredential = false;
  const trap = await relay(t, s.proxy.origin);
  const path = join(s.root, '.clinx/team-connections', s.connection.id + '.json');
  const original = JSON.parse(await readFile(path, 'utf8'));
  const calls = s.proxy.calls.length;
  for (const patch of [
    { origin: trap.origin },
    { credentialFile: join(s.root, 'unreviewed-credential.json') },
  ]) {
    await json(path, { ...original, ...patch });
    await assert.rejects(readTeamConnection(s.root, s.connection.id), /reviewed connection/);
    await assert.rejects(listRemoteTeamWork(s.root, s.connection.id), /reviewed connection/);
  }
  assert.equal(trap.calls.length, 0);
  assert.equal(s.proxy.calls.length, calls);
  await json(path, original);
  assert.equal((await readTeamConnection(s.root, s.connection.id)).digest, s.connection.digest);
});

test('local association pins work and sources, leaves ownership unchanged, and explicitly resumes a partial create', async (t) => {
  const s = await setup(t);
  const noSources = {
    id: randomUUID(),
    connectionId: s.connection.id,
    requirementId: 'shared',
    taskId: 'received',
    mode: 'create',
  };
  const calls = s.proxy.calls.length;
  await assert.rejects(previewTeamLink(s.root, noSources), /Explicitly select/);
  assert.equal(s.proxy.calls.length, calls);
  const input = { ...noSources, sources: ['main'] };
  const preview = await previewTeamLink(s.root, input);
  const saved = await saveTeamLink(s.root, input, preview.digest);
  assert.equal(saved.record.state, 'saved');
  const task = (await readTask(await openWorkspace(s.root), 'received')).task;
  assert.equal(task.mode, 'design');
  assert.equal(task.intake.state, 'needs-review');
  assert.deepEqual(task.sources, ['main']);
  assert.deepEqual(task.authority, []);
  assert.equal(
    (await getTeamResponsibility(s.store, s.member.credential, 'shared')).responsibility.owner,
    null,
  );
  assert.deepEqual(
    (await getTeamRequirement(s.store, s.author.credential, 'shared')).requirement.externalRef,
    { workspaceId: 'original-workspace', taskId: 'original-task' },
  );
  await unlink(join(s.root, '.clinx/team-links', input.id, 'record.json'));
  await rm(join(s.root, 'clinx/tasks/received'), { recursive: true });
  const pending = await readTeamLink(s.root, input.id);
  assert.equal(pending.state, 'pending');
  const beforeResume = s.proxy.calls.length;
  await assert.rejects(resumeTeamLink(s.root, input.id, pending.digest, 'change'), /scope differs/);
  await assert.rejects(resumeTeamLink(s.root, input.id, 'f'.repeat(64), 'received'), /differs/);
  const configFile = join(s.root, 'clinx.config.json'),
    originalConfig = await readFile(configFile, 'utf8');
  await json(configFile, { ...JSON.parse(originalConfig), name: 'intervening-config' });
  await assert.rejects(
    resumeTeamLink(s.root, input.id, pending.digest, 'received'),
    /configuration changed/,
  );
  await put(configFile, originalConfig);
  const resumed = await resumeTeamLink(s.root, input.id, pending.digest, 'received');
  assert.equal(resumed.record.state, 'saved');
  assert.equal(resumed.record.digest, pending.digest);
  assert.equal(s.proxy.calls.length, beforeResume);
  assert.equal((await listTeamLinks(s.root, 'received')).records.length, 1);
  assert.equal(s.proxy.calls.filter((call) => call.method === 'POST').length, 0);
  await assert.rejects(readFile(join(s.root, 'must-not-run')), /ENOENT/);
});

test('candidate publication retains one request and recovers an exact receipt without a second POST', async (t) => {
  const s = await setup(t),
    link = await linkWork(s),
    localCandidate = await candidate(s);
  const input = {
    requestId: randomUUID(),
    linkId: link.id,
    candidate: localCandidate,
    url: 'http://127.0.0.1:4999/local-only',
  };
  const preview = await previewTeamCandidatePublication(s.root, input);
  assert.equal(preview.urlReference.access, 'not-checked');
  assert.equal(preview.urlReference.loopback, true);
  s.proxy.controls.dropPost = true;
  s.proxy.controls.hideReceipts = true;
  const first = await publishTeamCandidate(s.root, input, preview.digest);
  assert.equal(first.state, 'unknown');
  const count = s.proxy.calls.length;
  const list = await listTeamCandidatePublications(s.root, 'change');
  assert.equal(list.records[0].state, 'unknown');
  assert.equal(s.proxy.calls.length, count);
  await assert.rejects(
    inspectTeamCandidatePublication(s.root, input.requestId, 'another-task'),
    /another local task/,
  );
  assert.equal(s.proxy.calls.length, count);
  assert.equal((await publishTeamCandidate(s.root, input, preview.digest)).state, 'unknown');
  s.proxy.controls.hideReceipts = false;
  const observed = await inspectTeamCandidatePublication(s.root, input.requestId, 'change');
  assert.equal(observed.state, 'confirmed');
  assert.equal(observed.receipt.actorId, 'member');
  assert.deepEqual(observed.context.localCandidate, localCandidate);
  assert.equal(observed.candidate.digest, preview.candidate.digest);
  assert.equal(s.proxy.calls.filter((call) => call.method === 'POST').length, 1);
  assert.ok(s.proxy.calls.every((call) => call.path.startsWith('/api/team/')));
  assert.equal(observed.acceptance, 'not-assessed');
});

test('remote revisions and local source configuration drift invalidate reviewed candidate publication', async (t) => {
  const s = await setup(t),
    link = await linkWork(s),
    localCandidate = await candidate(s);
  const input = {
    requestId: randomUUID(),
    linkId: link.id,
    candidate: localCandidate,
    url: 'https://example.test/result',
  };
  const preview = await previewTeamCandidatePublication(s.root, input);
  await remoteFeedback(s);
  await assert.rejects(
    publishTeamCandidate(s.root, input, preview.digest),
    /changed since preview/,
  );
  const refreshed = await previewTeamCandidatePublication(s.root, input);
  const configFile = join(s.root, 'clinx.config.json');
  const config = JSON.parse(await readFile(configFile, 'utf8'));
  config.sources[0].inputs.push('README.md');
  await put(join(s.root, 'README.md'), 'New declared source input');
  await json(configFile, config);
  await assert.rejects(
    publishTeamCandidate(s.root, input, refreshed.digest),
    /changed since preview/,
  );
  await reviseTeamRequirement(s.store, s.author.credential, 'shared', {
    requestId: randomUUID(),
    expectedRevision: await s.revision(),
    content: {
      title: 'Revised shared requirement',
      outcome: 'New intended behavior',
      acceptance: ['New behavior'],
      externalRef: { workspaceId: 'original-workspace', taskId: 'original-task' },
    },
    reason: 'Explicit content revision',
  });
  await assert.rejects(previewTeamCandidatePublication(s.root, input), /content changed/);
  assert.equal(s.proxy.calls.filter((call) => call.method === 'POST').length, 0);
});

test('exact shared candidate feedback preserves attribution without starting delivery from a non-native handoff', async (t) => {
  const s = await setup(t),
    link = await linkWork(s),
    localCandidate = await candidate(s),
    published = await publication(s, link, localCandidate);
  const event = await remoteFeedback(s, published.candidate);
  const input = {
    id: randomUUID(),
    linkId: link.id,
    event: { id: event.event.id, digest: event.digest },
    locale: 'en',
  };
  const preview = await previewTeamFeedbackAdoption(s.root, input);
  assert.deepEqual(preview.feedback.resultContext.origin, { kind: 'candidate', ...localCandidate });
  assert.equal(preview.feedback.teamSource.actor.id, 'author');
  assert.equal(preview.feedback.teamSource.event.digest, event.digest);
  const before = s.proxy.calls.filter((call) => call.method === 'POST').length;
  const adopted = await adoptTeamFeedback(s.root, input, preview.digest);
  assert.equal(adopted.state, 'saved');
  assert.equal(adopted.feedback.latest.trust, 'local-feedback-not-attested');
  assert.equal(adopted.nextAction.kind, 'feedback-handoff');
  assert.equal(adopted.nextAction.prepareFields.feedback, adopted.feedback.id);
  assert.equal(adopted.nextAction.prepareFields.feedbackSelection.digest, adopted.selection.digest);
  let preparedInput = null;
  const continuationOwner = {
    hostConnection: {
      enabled: true,
      status: () => ({ enabled: true }),
      turns: {
        activity: () => null,
        prepare: async (taskId, value) => {
          assert.equal(taskId, 'change');
          preparedInput = value;
          return { input: { ...value, id: randomUUID() } };
        },
      },
    },
  };
  const continued = await previewProductContinuation(
    s.root,
    'change',
    {
      text: 'Resolve the selected reviewer feedback',
      source: 'main',
      teamFeedbackAdoption: input.id,
    },
    { options: { allowHostTurns: true }, owner: continuationOwner },
  );
  assert.equal(continued.state, 'feedback-blocked');
  assert.equal(continued.submitUrl, undefined);
  assert.equal(continued.feedbackContext.adoptionId, input.id);
  assert.equal(continued.feedbackContext.feedbackId, adopted.feedback.id);
  assert.deepEqual(continued.feedbackContext.selection, adopted.selection);
  assert.equal(preparedInput, null);
  await assert.rejects(
    previewProductContinuation(
      s.root,
      'another-task',
      {
        text: 'Do not cross task boundaries',
        teamFeedbackAdoption: input.id,
      },
      { options: {}, owner: continuationOwner },
    ),
    /another local task/,
  );
  assert.equal(adopted.responseAction.data.state, 'received');
  assert.equal(s.proxy.calls.filter((call) => call.method === 'POST').length, before);
  assert.equal(
    (await adoptTeamFeedback(s.root, input, preview.digest)).feedback.id,
    adopted.feedback.id,
  );
  const calls = s.proxy.calls.length;
  assert.equal((await listTeamFeedbackAdoptions(s.root, 'change')).records[0].nextAction, null);
  await assert.rejects(
    inspectTeamFeedbackAdoption(s.root, input.id, 'another-task'),
    /another local task/,
  );
  assert.equal(s.proxy.calls.length, calls);
  assert.equal(
    (await inspectTeamFeedbackAdoption(s.root, input.id, 'change')).selection.digest,
    adopted.selection.digest,
  );
  assert.equal((await readdir(join(s.root, '.clinx/feedback/change'))).length, 1);
  await assert.rejects(readFile(join(s.root, 'must-not-run')), /ENOENT/);
});

test('unmapped feedback stays ordinary, accepted verdicts cannot become problems, and local adoption resumes only its fixed source', async (t) => {
  const s = await setup(t),
    link = await linkWork(s);
  const external = await s.event(
    await addTeamCandidate(s.store, s.author.credential, 'shared', {
      requestId: randomUUID(),
      expectedRevision: await s.revision(),
      candidate: {
        id: 'remote-only',
        requirementRevision: 1,
        sourceRevision: 'external-v1',
        artifactRevision: 'artifact-v1',
        url: 'https://example.test/remote',
        summary: 'A result from another member',
      },
    }),
  );
  const selected = { id: external.event.data.id, digest: external.event.data.digest };
  const accepted = await s.event(
    await addTeamDecision(s.store, s.author.credential, 'shared', {
      requestId: randomUUID(),
      expectedRevision: await s.revision(),
      decision: {
        kind: 'candidate',
        requirementRevision: 1,
        candidate: selected,
        verdict: 'accepted',
        reason: 'Business review assertion only',
      },
    }),
  );
  await assert.rejects(
    previewTeamFeedbackAdoption(s.root, {
      id: randomUUID(),
      linkId: link.id,
      event: { id: accepted.event.id, digest: accepted.digest },
    }),
    /Only an exact feedback/,
  );
  const event = await remoteFeedback(s, selected);
  const input = {
    id: randomUUID(),
    linkId: link.id,
    event: { id: event.event.id, digest: event.digest },
    locale: 'en',
  };
  const preview = await previewTeamFeedbackAdoption(s.root, input);
  assert.equal(preview.feedback.resultContext, undefined);
  assert.equal(preview.feedback.observedTaskDigest, null);
  const adopted = await adoptTeamFeedback(s.root, input, preview.digest);
  await unlink(join(s.root, '.clinx/team-feedback', input.id, 'record.json'));
  const calls = s.proxy.calls.length;
  await assert.rejects(
    resumeTeamFeedbackAdoption(s.root, input.id, adopted.record.digest, 'another-task'),
    /scope differs/,
  );
  const resumed = await resumeTeamFeedbackAdoption(
    s.root,
    input.id,
    adopted.record.digest,
    'change',
  );
  assert.equal(resumed.feedback.id, adopted.feedback.id);
  assert.equal(resumed.selection.digest, adopted.selection.digest);
  assert.equal(resumed.nextAction.kind, 'feedback-handoff');
  assert.equal(s.proxy.calls.length, calls);
  await unlink(join(s.root, '.clinx/team-feedback', input.id, 'record.json'));
  await rm(join(s.root, '.clinx/feedback/change', adopted.feedback.id), { recursive: true });
  const pending = await inspectTeamFeedbackAdoption(s.root, input.id, 'change');
  assert.equal(pending.state, 'pending');
  const blocked = await previewProductContinuation(
    s.root,
    'change',
    {
      text: 'Continue only after the adoption is saved',
      teamFeedbackAdoption: input.id,
    },
    { options: {} },
  );
  assert.equal(blocked.state, 'feedback-blocked');
  assert.equal(blocked.submission, undefined);
  assert.equal(pending.nextAction, null);
  const finished = await resumeTeamFeedbackAdoption(
    s.root,
    input.id,
    pending.record.digest,
    'change',
  );
  assert.equal(finished.state, 'saved');
  assert.deepEqual(finished.feedback.report, adopted.feedback.report);
  assert.equal(s.proxy.calls.length, calls);
  assert.equal(
    (await getTeamRequirement(s.store, s.author.credential, 'shared')).requirement.contentRevision,
    1,
  );
});

test('responsibility and received reports are separate explicit actions; exact scope is checked before receipt reads', async (t) => {
  const s = await setup(t),
    link = await linkWork(s),
    event = await remoteFeedback(s);
  const input = {
    requestId: randomUUID(),
    connectionId: s.connection.id,
    requirementId: 'shared',
    operation: 'responsibility',
    data: { action: 'claim', reason: 'I explicitly accept this responsibility' },
  };
  const preview = await previewTeamAction(s.root, input);
  const saved = await submitTeamAction(s.root, input, preview.digest);
  assert.equal(saved.state, 'confirmed');
  assert.equal(
    (await getTeamResponsibility(s.store, s.member.credential, 'shared')).responsibility.owner.id,
    'member',
  );
  const calls = s.proxy.calls.length;
  await assert.rejects(
    inspectTeamAction(s.root, input.requestId, {
      connectionId: s.connection.id,
      requirementId: 'different',
    }),
    /another selected work/,
  );
  assert.equal(s.proxy.calls.length, calls);
  const report = {
    requestId: randomUUID(),
    connectionId: s.connection.id,
    requirementId: 'shared',
    operation: 'feedback-handling',
    data: {
      feedback: { id: event.event.id, digest: event.digest },
      state: 'received',
      summary: 'Explicit acknowledgement without execution or resolution',
    },
  };
  const reportPreview = await previewTeamAction(s.root, report);
  assert.equal((await submitTeamAction(s.root, report, reportPreview.digest)).state, 'confirmed');
  assert.equal((await readTeamLink(s.root, link.id)).remote.requirement.contentRevision, 1);
  await assert.rejects(readFile(join(s.root, 'must-not-run')), /ENOENT/);
});

test('mixed remote pages and invalid local records remain visible errors, never empty successful projections', async (t) => {
  const s = await setup(t),
    link = await linkWork(s);
  s.proxy.controls.beforeEvents = () => remoteFeedback(s);
  await assert.rejects(
    inspectRemoteTeamRequirement(s.root, s.connection.id, 'shared'),
    /changed|inconsistent/,
  );
  const file = join(s.root, '.clinx/team-links', link.id, 'record.json');
  await put(file, '{broken');
  const listing = await listTeamLinks(s.root, 'change');
  assert.equal(listing.records.length, 0);
  assert.equal(listing.issues.length, 1);
  await assert.rejects(readTeamLink(s.root, link.id), /invalid/);
});

test('team feedback continues the exact completed candidate declaration while preserving its in-progress producer original', async (t) => {
  // The real Unix WebSocket JSON-RPC fixture never invokes a model or project command.
  const s = await setup(t);
  const contractPath = join(s.root, 'clinx/tasks/change/contract.json');
  await json(contractPath, {
    ...JSON.parse(await readFile(contractPath, 'utf8')),
    mode: 'design',
    intake: {
      text: 'Deliver the original shared requirement and retain a candidate.',
      state: 'needs-review',
    },
  });
  const f = await nativeGoalFixture(t, { root: s.root });
  const goals = await reviewHostGoals(s.root, f.socket, true);
  const manager = deliveryDelegations(s.root, {
    goals: () => goals,
    enabled: () => true,
    taskWrites: () => true,
    turns: () => ({
      acquireDelegation() {
        return { release() {} };
      },
    }),
  });
  t.after(() => manager.stop());
  const prepared = await manager.prepare('change', {
    driver: 'native-goal',
    source: 'main',
    locale: 'en',
  });
  const delivery = prepared.delivery.input.id;
  await manager.start('change', prepared.delivery.input);
  await untilGoal(async () => (await manager.inspect('change', delivery)).state === 'running');
  const active = nativeTurn(
    'registered-producer',
    'inProgress',
    'Building the actual fixture candidate',
  );
  f.state.turns = [active];
  const observed = await goals.observe('change', delivery);
  assert.equal(observed.nativeIssue, null);
  const registration = await candidateGoalProducer(s.root, 'change', delivery);
  assert.equal(registration.state, 'inProgress');
  const producerPath = join(
    s.root,
    '.clinx/delivery-delegations/change',
    delivery,
    'native',
    registration.producer.turnFile,
  );
  const producerBytes = await readFile(producerPath);
  const localCandidate = await candidate(s, registration.producer);
  const report = {
    version: 1,
    kind: 'clinx-goal-results',
    taskId: 'change',
    delivery,
    summary: 'Exact saved fixture result',
    results: [],
    candidates: [{ id: localCandidate.id, digest: localCandidate.digest }],
  };
  const unrelated = nativeTurn(
    'unrelated-newer',
    'completed',
    JSON.stringify({ ...report, candidates: [] }),
  );
  const completed = nativeTurn(active.id, 'completed', JSON.stringify(report));
  f.complete([unrelated, completed]);
  await untilGoal(async () => {
    const view = await manager.inspect('change', delivery);
    const native = view.nativeGoal;
    const turn = native?.turns.find((item) => item.turnId === active.id);
    return view.state === 'awaiting-review' &&
      view.issue === null &&
      view.nativeState === 'complete' &&
      native?.nativeIssue === null &&
      native.requestDigest === registration.producer.requestDigest &&
      native.threadId === registration.producer.threadId &&
      native.goalIdentityDigest === registration.producer.goalIdentityDigest &&
      native.historyComplete &&
      !native.historyPending &&
      native.historyIssue === null &&
      native.turns.length === 2 &&
      turn?.state === 'completed' &&
      turn.itemsView === 'full' &&
      turn.digest !== registration.producer.turnDigest &&
      native.observation?.thread.status.type === 'idle'
      ? view
      : null;
  });
  // Keep the observer alive until test cleanup. Detaching mid-refresh closes its
  // RPC and can truthfully retain an unknown observation before this exact read.
  const original = await readNativeGoalResults(s.root, 'change', delivery, { turn: active.id });
  assert.equal(original.turns.length, 1);
  assert.notEqual(original.turns[0].digest, registration.producer.turnDigest);
  assert.ok(original.feedbackContinuationBasis);
  assert.ok(
    original.selectedResults.some(
      (selection) =>
        selection.origin.turnId === active.id &&
        selection.origin.turnDigest === original.turns[0].digest &&
        selection.report.candidates?.some(
          (item) => item.id === localCandidate.id && item.digest === localCandidate.digest,
        ),
    ),
  );
  const beforeMutations = f.calls.filter((call) =>
    ['thread/start', 'thread/goal/set', 'thread/resume', 'turn/start', 'turn/interrupt'].includes(
      call.method,
    ),
  );
  const link = await linkWork(s);
  const published = await publication(s, link, localCandidate);
  assert.equal(published.saved.state, 'confirmed');
  const event = await remoteFeedback(s, published.candidate);
  const input = {
    id: randomUUID(),
    linkId: link.id,
    event: { id: event.event.id, digest: event.digest },
    locale: 'en',
  };
  const preview = await previewTeamFeedbackAdoption(s.root, input);
  const adopted = await adoptTeamFeedback(s.root, input, preview.digest);
  assert.equal(adopted.state, 'saved');
  assert.equal(adopted.nextAction.kind, 'native-goal-feedback');
  const continued = await previewProductContinuation(
    s.root,
    'change',
    {
      text: 'Improve the original selected result from its saved feedback',
      source: 'main',
      teamFeedbackAdoption: input.id,
    },
    {
      options: { allowHostTurns: true, allowTaskWrites: true },
      owner: {
        hostConnection: {
          enabled: true,
          allowCreate: true,
          status: () => ({ enabled: true, allowCreate: true }),
        },
        deliveries: manager,
      },
    },
  );
  assert.equal(continued.state, 'ready');
  assert.equal(continued.driver, 'native-goal');
  assert.equal(continued.submitUrl, '/tasks/change/api/deliveries');
  assert.equal(continued.submission.version, 2);
  assert.deepEqual(
    continued.submission.selection.feedbackContinuation,
    adopted.nextAction.preparation.feedbackContinuation,
  );
  assert.equal(continued.feedbackContext.adoptionId, input.id);
  await assert.rejects(
    previewProductContinuation(
      s.root,
      'change',
      {
        text: 'Do not substitute a new session for the selected native result',
        session: randomUUID(),
        teamFeedbackAdoption: input.id,
      },
      {
        options: { allowHostTurns: true },
        owner: {
          hostConnection: {
            enabled: true,
            allowCreate: true,
            status: () => ({ enabled: true, allowCreate: true }),
          },
          deliveries: manager,
        },
      },
    ),
    /Continuous delivery does not select a turn session/,
  );
  const continuation = adopted.nextAction.preparation.feedbackContinuation;
  assert.deepEqual(continuation.originalTurn, {
    turnId: active.id,
    turnDigest: original.turns[0].digest,
  });
  assert.notEqual(continuation.originalTurn.turnDigest, registration.producer.turnDigest);
  const validated = await validateNativeGoalFeedbackContinuation(s.root, 'change', continuation);
  assert.deepEqual(
    validated.selectedBy.map((item) => item.turnId),
    [active.id],
  );
  assert.equal(validated.origin.id, localCandidate.id);
  assert.equal(validated.origin.digest, localCandidate.digest);
  await assert.rejects(
    validateNativeGoalFeedbackContinuation(s.root, 'change', {
      ...continuation,
      originalTurn: { turnId: active.id, turnDigest: registration.producer.turnDigest },
    }),
    /exact bytes differ/,
  );
  assert.deepEqual(
    (await readCandidate(s.root, 'change', localCandidate.id)).manifest.input.producer,
    registration.producer,
  );
  assert.deepEqual(await readFile(producerPath), producerBytes);
  assert.deepEqual(
    f.calls.filter((call) =>
      ['thread/start', 'thread/goal/set', 'thread/resume', 'turn/start', 'turn/interrupt'].includes(
        call.method,
      ),
    ),
    beforeMutations,
  );
  await assert.rejects(readFile(join(s.root, 'must-not-run')), /ENOENT/);
});

test('optional feedback capture guard refuses reviewed task/config drift while preserving exact same-ID recovery', async (t) => {
  const root = await realpath(await fixture());
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = await openWorkspace(root),
    current = await readTask(workspace, 'change');
  const guard = {
    expectedTaskDigest: current.taskDigest,
    expectedConfigDigest: sha256(canonical(workspace.config)),
  };
  const report = {
    id: 'guarded-feedback',
    title: 'Pinned report',
    reporter: 'Unverified fixture reviewer',
    reportedAt: '2026-01-01T00:00:00Z',
    target: { identity: 'Fixture', revision: 'original' },
    actual: 'A behavior needs review',
    expected: 'Review intended behavior',
    steps: ['Inspect the original fixture'],
  };
  await assert.rejects(
    addFeedback(root, 'change', report, { ...guard, expectedConfigDigest: 'f'.repeat(64) }),
    /changed since feedback preview/,
  );
  await assert.rejects(
    addFeedback(root, 'change', report, { ...guard, expectedTaskDigest: 'f'.repeat(64) }),
    /changed since feedback preview/,
  );
  await addFeedback(root, 'change', report, guard);
  const changed = { ...workspace.config, name: 'changed-after-save' };
  await json(join(root, 'clinx.config.json'), changed);
  assert.equal((await addFeedback(root, 'change', report, guard)).alreadyRecorded, true);
  await assert.rejects(
    addFeedback(root, 'change', { ...report, actual: 'Different report' }, guard),
    /different report content/,
  );
  await assert.rejects(
    addFeedback(root, 'change', report, { ...guard, expectedTaskDigest: 'f'.repeat(64) }),
    /different reviewed task/,
  );
});
