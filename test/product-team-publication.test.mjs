import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readFile, realpath, rm, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { fixture, json, put } from './helpers.mjs';
import { sha256 } from '../dist/files.js';
import { readCandidate, saveCandidate } from '../dist/experience-candidates.js';
import {
  addTeamFeedback,
  addTeamMember,
  administerTeamMember,
  createTeamRequirement,
  getTeamEvent,
  getTeamRequirement,
  initTeamStore,
  reviseTeamRequirement,
  revokeTeamMember,
} from '../dist/team-store.js';
import { startTeamServer } from '../dist/team-server.js';
import { readProductTeamArtifact } from '../dist/product-team-artifacts.js';
import { previewTeamConnection, saveTeamConnection } from '../dist/team-client.js';
import { previewTeamLink, saveTeamLink } from '../dist/team-links.js';
import { adoptTeamFeedback, previewTeamFeedbackAdoption } from '../dist/team-feedback.js';
import { reviewTeamRequest } from '../dist/review-team.js';
import {
  continueProductTeamPublication,
  inspectProductTeamPublication,
  previewProductTeamPublication,
  submitProductTeamPublication,
} from '../dist/product-team-publication.js';
import { readProductWorkBasis } from '../dist/product-workspace.js';
import { productWorkspaceRoute } from '../dist/product-workspace-routes.js';

async function relay(t, upstream) {
  const calls = [];
  const controls = {
    dropUpload: false,
    hideUploadReceipt: false,
    dropCandidate: false,
    hideCandidateReceipt: false,
  };
  const server = createServer(async (request, response) => {
    const path = request.url ?? '/';
    calls.push({ method: request.method, path });
    try {
      if (
        (controls.hideUploadReceipt && path.startsWith('/api/product/artifacts/requests/')) ||
        (controls.hideCandidateReceipt &&
          path.startsWith('/api/team/requirements/shared/requests/'))
      ) {
        response.writeHead(404, { 'Content-Type': 'application/json' });
        response.end(
          JSON.stringify({ error: { code: 'not_found', message: 'Receipt hidden by test' } }),
        );
        return;
      }
      const chunks = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks);
      const headers = { Authorization: request.headers.authorization, Origin: upstream };
      for (const name of ['content-type', 'x-clinx-file-name', 'x-clinx-media-type'])
        if (request.headers[name]) headers[name] = request.headers[name];
      const remote = await fetch(upstream + path, {
        method: request.method,
        headers,
        ...(body.length ? { body } : {}),
        redirect: 'error',
      });
      const value = await remote.json();
      const upload = request.method === 'POST' && path.startsWith('/api/product/artifacts/');
      const candidate = request.method === 'POST' && path.endsWith('/candidates');
      if ((upload && controls.dropUpload) || (candidate && controls.dropCandidate)) {
        if (upload) controls.dropUpload = false;
        if (candidate) controls.dropCandidate = false;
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
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    calls,
    controls,
    uploads: () =>
      calls.filter(
        (call) => call.method === 'POST' && call.path.startsWith('/api/product/artifacts/'),
      ).length,
    publications: () =>
      calls.filter((call) => call.method === 'POST' && call.path.endsWith('/candidates')).length,
  };
}
async function setup(t) {
  const root = await realpath(await fixture());
  const store = await mkdtemp(join(tmpdir(), 'clinx-product-publication-team-'));
  const secrets = await mkdtemp(join(tmpdir(), 'clinx-product-publication-secret-'));
  await initTeamStore(store, { name: 'Isolated result review team' });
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
      title: 'Keep the original document',
      outcome: 'Review exact retained bytes',
      acceptance: ['The reviewer can read this specific version without the author machine'],
    },
  });
  const server = await startTeamServer(store);
  t.after(async () => {
    await server.close();
    await Promise.all(
      [root, store, secrets].map((path) => rm(path, { recursive: true, force: true })),
    );
  });
  const proxy = await relay(t, server.origin);
  const credentialFile = join(secrets, 'author.json');
  await json(credentialFile, author);
  await chmod(credentialFile, 0o600);
  const connectionInput = {
    id: randomUUID(),
    name: 'Local author',
    origin: proxy.origin,
    credentialFile,
    allowLoopback: true,
  };
  const connectionPreview = await previewTeamConnection(root, connectionInput);
  const connection = (await saveTeamConnection(root, connectionInput, connectionPreview.digest))
    .record;
  const linkInput = {
    id: randomUUID(),
    connectionId: connection.id,
    requirementId: 'shared',
    taskId: 'change',
    mode: 'existing',
  };
  const linkPreview = await previewTeamLink(root, linkInput);
  const link = (await saveTeamLink(root, linkInput, linkPreview.digest)).record;
  const text = '# Exact result\n\nKeep this original document for independent review.\n';
  await put(join(root, '.clinx/inbox/build.json'), '{"build":"isolated-test"}');
  await put(join(root, '.clinx/inbox/result.md'), text);
  const candidateId = randomUUID();
  await saveCandidate(root, 'change', {
    version: 1,
    id: candidateId,
    title: 'Original document',
    producer: {
      kind: 'external',
      identity: 'isolated-builder',
      description: 'Test declaration only',
    },
    components: [
      {
        id: 'document',
        title: 'Delivery document',
        build: {
          identity: 'isolated-v1',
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
        title: 'Reference preview',
        kind: 'web',
        url: 'https://example.test/reference',
        components: ['document'],
      },
    ],
    originals: [
      { id: 'build', path: '.clinx/inbox/build.json', description: 'Build declaration' },
      { id: 'document', path: '.clinx/inbox/result.md', description: 'Original file' },
    ],
    limitations: ['Isolated product test; no production acceptance'],
  });
  const candidate = await readCandidate(root, 'change', candidateId);
  const input = {
    requestId: randomUUID(),
    linkId: link.id,
    candidate: { id: candidateId, digest: candidate.digest, component: 'document' },
    artifactId: 'document',
  };
  const revision = async () =>
    (await getTeamRequirement(store, author.credential, 'shared')).requirement.revision;
  return { root, store, author, reviewer, proxy, input, text, revision, server, link };
}

test('one reviewed file is stored independently and retains the exact candidate feedback mapping', async (t) => {
  const s = await setup(t);
  const preview = await previewProductTeamPublication(s.root, 'change', s.input);
  assert.equal(preview.artifact.name, 'result.md');
  assert.equal(preview.artifact.sha256, sha256(s.text));
  assert.equal(preview.requirement.contentRevision, 1);
  assert.equal(s.proxy.uploads(), 0, 'Preview does not upload');
  const result = await submitProductTeamPublication(s.root, 'change', s.input, preview.digest);
  assert.equal(result.state, 'confirmed');
  assert.equal(result.acceptance, 'not-assessed');
  assert.equal(s.proxy.uploads(), 1);
  assert.equal(s.proxy.publications(), 1);
  await unlink(join(s.root, '.clinx/inbox/result.md'));
  const artifact = await readProductTeamArtifact(s.store, s.reviewer.credential, s.input.requestId);
  assert.equal(artifact.bytes.toString(), s.text);
  assert.equal(artifact.artifact.uploadedBy.id, 'author');
  const observed = await inspectProductTeamPublication(s.root, 'change', s.input.requestId);
  assert.equal(observed.state, 'confirmed');
  const published = observed.publication.candidate;
  assert.equal(published.url, s.proxy.origin + '/app/team/artifacts/' + s.input.requestId);
  const eventReceipt = await addTeamFeedback(s.store, s.reviewer.credential, 'shared', {
    requestId: randomUUID(),
    expectedRevision: await s.revision(),
    feedback: {
      requirementRevision: 1,
      candidate: { id: published.id, digest: published.digest },
      text: 'Add an example in the original document.',
    },
  });
  const event = await getTeamEvent(
    s.store,
    s.author.credential,
    'shared',
    eventReceipt.receipt.eventId,
  );
  const adoption = {
    id: randomUUID(),
    linkId: s.link.id,
    event: { id: event.event.id, digest: event.digest },
    locale: 'zh-CN',
  };
  const feedback = await previewTeamFeedbackAdoption(s.root, adoption);
  assert.deepEqual(feedback.feedback.resultContext.origin, {
    kind: 'candidate',
    ...s.input.candidate,
  });
  assert.equal((await adoptTeamFeedback(s.root, adoption, feedback.digest)).state, 'saved');
  assert.equal(
    (await submitProductTeamPublication(s.root, 'change', s.input, preview.digest)).state,
    'confirmed',
  );
  assert.equal(s.proxy.uploads(), 1);
  assert.equal(s.proxy.publications(), 1);
  const serialized = JSON.stringify({ preview, result, observed });
  assert.ok(!serialized.includes(s.author.credential));
  assert.ok(!serialized.includes(s.reviewer.credential));
});

test('lost upload response is reconciled by its original receipt before publishing, without another upload', async (t) => {
  const s = await setup(t);
  const preview = await previewProductTeamPublication(s.root, 'change', s.input);
  s.proxy.controls.dropUpload = true;
  s.proxy.controls.hideUploadReceipt = true;
  const first = await submitProductTeamPublication(s.root, 'change', s.input, preview.digest);
  assert.equal(first.state, 'upload-unknown');
  assert.equal(
    (await submitProductTeamPublication(s.root, 'change', s.input, preview.digest)).state,
    'upload-unknown',
  );
  assert.equal(s.proxy.uploads(), 1);
  assert.equal(s.proxy.publications(), 0);
  s.proxy.controls.hideUploadReceipt = false;
  assert.equal(
    (await inspectProductTeamPublication(s.root, 'change', s.input.requestId)).state,
    'ready',
  );
  assert.equal(s.proxy.publications(), 0, 'A receipt read does not submit the candidate');
  const resumed = await continueProductTeamPublication(
    s.root,
    'change',
    s.input.requestId,
    preview.digest,
  );
  assert.equal(resumed.state, 'confirmed');
  assert.equal(s.proxy.uploads(), 1);
  assert.equal(s.proxy.publications(), 1);
});

test('a stored upload remains observable after demotion but current role or active status blocks its first publication', async (t) => {
  const s = await setup(t);
  const admin = await addTeamMember(s.store, {
    id: 'administrator',
    name: 'Administrator',
    role: 'maintainer',
  });
  const preview = await previewProductTeamPublication(s.root, 'change', s.input);
  s.proxy.controls.dropUpload = true;
  s.proxy.controls.hideUploadReceipt = true;
  assert.equal(
    (await submitProductTeamPublication(s.root, 'change', s.input, preview.digest)).state,
    'upload-unknown',
  );
  s.proxy.controls.hideUploadReceipt = false;
  let member = s.author.member;
  for (const role of ['reviewer', 'viewer']) {
    ({ member } = await administerTeamMember(s.store, admin.credential, 'update', 'author', {
      expectedCredentialVersion: member.credentialVersion,
      expectedUpdatedAt: member.updatedAt,
      role,
    }));
    assert.equal(
      (await inspectProductTeamPublication(s.root, 'change', s.input.requestId)).state,
      'ready',
      'An active read-only member can reconcile the original upload',
    );
    await assert.rejects(
      continueProductTeamPublication(s.root, 'change', s.input.requestId, preview.digest),
      /current team role cannot submit/,
    );
    assert.equal(s.proxy.publications(), 0);
  }
  await revokeTeamMember(s.store, 'author');
  await assert.rejects(
    continueProductTeamPublication(s.root, 'change', s.input.requestId, preview.digest),
  );
  await inspectProductTeamPublication(s.root, 'change', s.input.requestId);
  assert.equal(s.proxy.uploads(), 1);
  assert.equal(s.proxy.publications(), 0, 'Revocation cannot turn a retained request into a write');
});

test('lost candidate response never uploads or publishes twice and later receipt confirms the original', async (t) => {
  const s = await setup(t);
  const preview = await previewProductTeamPublication(s.root, 'change', s.input);
  s.proxy.controls.dropCandidate = true;
  s.proxy.controls.hideCandidateReceipt = true;
  assert.equal(
    (await submitProductTeamPublication(s.root, 'change', s.input, preview.digest)).state,
    'publication-unknown',
  );
  assert.equal(
    (await continueProductTeamPublication(s.root, 'change', s.input.requestId, preview.digest))
      .state,
    'publication-unknown',
  );
  assert.equal(s.proxy.uploads(), 1);
  assert.equal(s.proxy.publications(), 1);
  s.proxy.controls.hideCandidateReceipt = false;
  assert.equal(
    (await inspectProductTeamPublication(s.root, 'change', s.input.requestId)).state,
    'confirmed',
  );
  assert.equal(s.proxy.publications(), 1);
});

test('file membership, exact candidate and changed requirement reject before any upload', async (t) => {
  const s = await setup(t);
  await assert.rejects(
    previewProductTeamPublication(s.root, 'change', {
      ...s.input,
      artifactId: 'not-this-component',
    }),
    /does not belong/,
  );
  await assert.rejects(
    previewProductTeamPublication(s.root, 'another-task', s.input),
    /association/,
  );
  const preview = await previewProductTeamPublication(s.root, 'change', s.input);
  await reviseTeamRequirement(s.store, s.author.credential, 'shared', {
    requestId: randomUUID(),
    expectedRevision: await s.revision(),
    content: {
      title: 'Keep two versions',
      outcome: 'A changed business request',
      acceptance: ['Both versions remain readable'],
    },
    reason: 'New requirement scope',
  });
  await assert.rejects(
    submitProductTeamPublication(s.root, 'change', s.input, preview.digest),
    (error) => error.notRecorded === true && /requirement content changed/.test(error.message),
  );
  assert.equal(s.proxy.uploads(), 0);
  assert.equal(s.proxy.publications(), 0);
  assert.equal(
    (await inspectProductTeamPublication(s.root, 'change', s.input.requestId)).state,
    'not-recorded',
  );
});

test('task-scoped route enforces team-write capability and exposes only fixed publication endpoints', async (t) => {
  const s = await setup(t);
  const request = {
    root: s.root,
    taskId: 'change',
    pathname: '/api/team/publications/preview',
    method: 'POST',
    readBody: async () => s.input,
  };
  const denied = await reviewTeamRequest({ ...request, options: { allowTeamWrites: false } });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.notRecorded, true);
  const preview = await reviewTeamRequest({ ...request, options: { allowTeamWrites: true } });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.artifact.id, 'document');
  const absent = await reviewTeamRequest({
    root: s.root,
    taskId: 'change',
    pathname: '/api/team/publications/' + s.input.requestId,
    method: 'GET',
    options: {},
    readBody: async () => {
      throw Error('GET cannot read a body');
    },
  });
  assert.equal(absent.body.state, 'not-recorded');
  assert.equal(s.proxy.uploads(), 0);
});

test('invalid and oversized new requirements retain a correctable draft only when creation is absent', async (t) => {
  const root = await realpath(await fixture());
  t.after(() => rm(root, { recursive: true, force: true }));
  const basis = await readProductWorkBasis(root, { allowTaskWrites: true });
  const original = {
    expectedConfigDigest: basis.expectedConfigDigest,
    expectedContractDigest: null,
    intake: { id: 'correctable', text: 'A'.repeat(30000), sources: ['main'], locale: 'zh-CN' },
  };
  const call = (body) =>
    productWorkspaceRoute(
      {
        root,
        method: 'POST',
        pathname: '/api/product/work',
        searchParams: new URLSearchParams(),
        body,
      },
      { options: { allowTaskWrites: true } },
    );
  const rejected = await call(original);
  assert.equal(rejected.status, 400);
  assert.equal(rejected.body.notRecorded, true);
  await assert.rejects(stat(join(root, 'clinx/tasks/correctable/contract.json')), {
    code: 'ENOENT',
  });
  const corrected = {
    ...original,
    intake: { ...original.intake, text: 'Keep the original request after correcting its length.' },
  };
  const saved = await call(corrected);
  assert.equal(saved.status, 201);
  const before = await readFile(join(root, 'clinx/tasks/correctable/contract.json'), 'utf8');
  await assert.rejects(
    call({
      ...corrected,
      intake: { ...corrected.intake, text: 'Different input for a saved identity' },
    }),
  );
  assert.equal(await readFile(join(root, 'clinx/tasks/correctable/contract.json'), 'utf8'), before);
});
