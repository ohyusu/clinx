import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, realpath, chmod, readFile, rm } from 'node:fs/promises';
import { fixture, contract, json, put } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { readCandidate, saveCandidate } from '../dist/experience-candidates.js';
import { openWorkspace } from '../dist/workspace.js';
import { readTask, reviseTask } from '../dist/task.js';
import { verify } from '../dist/verify.js';
import {
  initTeamStore,
  addTeamMember,
  createTeamRequirement,
  getTeamRequirement,
  listTeamEvents,
  getTeamCandidate,
} from '../dist/team-store.js';
import { startTeamServer } from '../dist/team-server.js';
import {
  previewTeamConnection,
  saveTeamConnection,
  openTeamClient,
  writeTeamLocal,
} from '../dist/team-client.js';
import { previewTeamLink, saveTeamLink } from '../dist/team-links.js';
import { previewTeamScopeAdoption, saveTeamScopeAdoption } from '../dist/team-scope-adoption.js';
import { readProductArtifact } from '../dist/product-workspace.js';
import { readProductTeamArtifact } from '../dist/product-team-artifacts.js';
import { previewTeamCandidatePublication } from '../dist/team-candidates.js';
import {
  previewProductTeamPublication,
  submitProductTeamPublication,
  inspectProductTeamPublication,
  continueProductTeamPublication,
  productTeamVerificationChoices,
} from '../dist/product-team-publication.js';

async function relay(t, upstream) {
  const control = { dropUploadId: null, hiddenReceiptId: null },
    calls = [];
  const server = createServer(async (request, response) => {
    const path = request.url;
    calls.push({ method: request.method, path });
    try {
      if (
        control.hiddenReceiptId &&
        path === '/api/product/artifacts/requests/' + control.hiddenReceiptId
      ) {
        response.writeHead(404, { 'Content-Type': 'application/json' });
        response.end(
          JSON.stringify({
            error: { code: 'not_found', message: 'Injected hidden exact receipt' },
          }),
        );
        return;
      }
      const chunks = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks),
        headers = { Authorization: request.headers.authorization, Origin: upstream };
      for (const name of ['content-type', 'x-clinx-file-name', 'x-clinx-media-type'])
        if (request.headers[name]) headers[name] = request.headers[name];
      const remote = await fetch(upstream + path, {
        method: request.method,
        headers,
        ...(body.length ? { body } : {}),
      });
      const text = await remote.text();
      if (
        request.method === 'POST' &&
        control.dropUploadId &&
        path.endsWith('/' + control.dropUploadId)
      ) {
        control.dropUploadId = null;
        response.destroy();
        return;
      }
      response.writeHead(remote.status, { 'Content-Type': 'application/json' });
      response.end(text);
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
    control,
    calls,
    uploads: () =>
      calls.filter(
        (row) => row.method === 'POST' && row.path.startsWith('/api/product/artifacts/'),
      ),
    publications: () =>
      calls.filter((row) => row.method === 'POST' && row.path.endsWith('/candidates')),
  };
}
async function setup(t, legacy = false) {
  const root = await realpath(
    await fixture((config) => config.sources.push({ id: 'api', path: 'api', inputs: ['src'] })),
  );
  await put(join(root, 'api/src/input.txt'), 'api baseline');
  await json(join(root, 'clinx/tasks/change/contract.json'), {
    ...contract(),
    sources: ['main', 'api'],
  });
  const store = await mkdtemp(join(tmpdir(), 'clinx-composition-team-')),
    secrets = await mkdtemp(join(tmpdir(), 'clinx-composition-secrets-'));
  await initTeamStore(store, { name: 'Isolated multiple-original team' });
  const author = await addTeamMember(store, { id: 'author', name: 'Author', role: 'maintainer' });
  await createTeamRequirement(store, author.credential, {
    requestId: randomUUID(),
    requirement: {
      id: 'shared',
      title: 'Read and review one composed result',
      outcome: 'Retain both declared components',
      acceptance: legacy
        ? ['Read the exact result']
        : [{ id: 'read', text: 'Read the exact result' }],
    },
  });
  const server = await startTeamServer(store);
  const proxy = await relay(t, server.origin);
  t.after(async () => {
    await server.close();
    await Promise.all(
      [root, store, secrets].map((path) => rm(path, { recursive: true, force: true })),
    );
  });
  const credentialFile = join(secrets, 'author.json');
  await json(credentialFile, author);
  await chmod(credentialFile, 0o600);
  const ci = {
    id: randomUUID(),
    name: 'Composition author',
    origin: proxy.origin,
    credentialFile,
    allowLoopback: true,
  };
  const cp = await previewTeamConnection(root, ci),
    connection = (await saveTeamConnection(root, ci, cp.digest)).record;
  const li = {
    id: randomUUID(),
    connectionId: connection.id,
    requirementId: 'shared',
    taskId: 'change',
    mode: 'existing',
  };
  const lp = await previewTeamLink(root, li),
    link = (await saveTeamLink(root, li, lp.digest)).record;
  if (!legacy) {
    const sp = await previewTeamScopeAdoption(root, 'change', { linkId: link.id });
    await saveTeamScopeAdoption(root, 'change', sp.input, sp.digest);
    const workspace = await openWorkspace(root),
      current = await readTask(workspace, 'change');
    const managed = new Set(current.task.teamScopes[0].acceptance.map((row) => row.obligationId));
    await reviseTask(
      workspace,
      'change',
      {
        ...current.task,
        obligations: current.task.obligations.map((row) =>
          managed.has(row.id)
            ? { id: row.id, description: row.description, claims: row.claims, checks: ['unit'] }
            : row,
        ),
      },
      'Attach declared fixture checks',
    );
  }
  const bytes = {
    ui: 'Exact web original',
    api: 'Exact API original',
    guide: '{"same":"candidate"}',
  };
  await put(join(root, '.clinx/inbox/build.json'), '{"build":"two-sources"}');
  await put(join(root, '.clinx/inbox/web/result.txt'), bytes.ui);
  await put(join(root, '.clinx/inbox/api/result.txt'), bytes.api);
  await put(join(root, '.clinx/inbox/api/guide.json'), bytes.guide);
  const id = randomUUID();
  await saveCandidate(root, 'change', {
    version: 1,
    id,
    title: 'One candidate with two components',
    producer: {
      kind: 'external',
      identity: 'fixture-author',
      description: 'Explicit synthetic declaration',
    },
    components: [
      {
        id: 'web',
        title: 'Web result',
        build: {
          identity: 'web-v1',
          inputs: [
            {
              source: 'main',
              scope: 'Web source',
              files: [{ path: 'src/input.txt', sha256: sha256('baseline') }],
            },
          ],
          configuration: [],
          records: ['build'],
        },
        artifacts: ['ui'],
        dependsOn: ['api'],
      },
      {
        id: 'api',
        title: 'API result',
        build: {
          identity: 'api-v1',
          inputs: [
            {
              source: 'api',
              scope: 'API source',
              files: [{ path: 'src/input.txt', sha256: sha256('api baseline') }],
            },
          ],
          configuration: [],
          records: ['build'],
        },
        artifacts: ['api', 'guide'],
        dependsOn: [],
      },
    ],
    artifacts: [
      { id: 'ui', kind: 'local', original: 'ui' },
      { id: 'api', kind: 'local', original: 'api' },
      { id: 'guide', kind: 'local', original: 'guide' },
    ],
    entries: [
      {
        id: 'review',
        title: 'Review entry',
        kind: 'web',
        url: 'https://example.test/composition',
        components: ['web', 'api'],
      },
    ],
    originals: [
      { id: 'build', path: '.clinx/inbox/build.json', description: 'Fixed build record' },
      { id: 'ui', path: '.clinx/inbox/web/result.txt', description: 'Fixed web original' },
      { id: 'api', path: '.clinx/inbox/api/result.txt', description: 'Fixed API original' },
      { id: 'guide', path: '.clinx/inbox/api/guide.json', description: 'Fixed API guidance' },
    ],
    limitations: ['Synthetic fixture only'],
  });
  const candidate = await readCandidate(root, 'change', id);
  const input = {
    requestId: randomUUID(),
    linkId: link.id,
    candidate: { id, digest: candidate.digest, component: 'web', components: ['web', 'api'] },
    artifactIds: ['ui', 'api', 'guide'],
  };
  return { root, store, secrets, server, proxy, author, connection, link, input, bytes };
}

test('three exact originals from two sources form one fixed candidate and partial upload resumes without replay', async (t) => {
  const s = await setup(t),
    preview = await previewProductTeamPublication(s.root, 'change', s.input);
  assert.equal(preview.composition.components.length, 2);
  assert.equal(preview.artifacts.length, 3);
  assert.equal(preview.artifacts.filter((file) => file.name === 'result.txt').length, 2);
  assert.equal(new Set(preview.artifacts.map((file) => file.teamArtifactId)).size, 3);
  const second = preview.artifacts[1];
  s.proxy.control.dropUploadId = second.teamArtifactId;
  s.proxy.control.hiddenReceiptId = second.teamArtifactId;
  let result = await submitProductTeamPublication(s.root, 'change', preview.input, preview.digest);
  assert.equal(result.state, 'upload-unknown');
  assert.deepEqual(
    result.artifacts.map((file) => file.uploadState),
    ['stored', 'unknown', 'not-started'],
  );
  assert.equal(s.proxy.uploads().length, 2);
  assert.equal(s.proxy.publications().length, 0);
  await submitProductTeamPublication(s.root, 'change', preview.input, preview.digest);
  await continueProductTeamPublication(s.root, 'change', s.input.requestId, preview.digest);
  assert.equal(s.proxy.uploads().length, 2);
  s.proxy.control.hiddenReceiptId = null;
  result = await inspectProductTeamPublication(s.root, 'change', s.input.requestId);
  assert.equal(result.state, 'upload-pending');
  assert.equal(result.canContinue, true);
  assert.deepEqual(
    result.artifacts.map((file) => file.uploadState),
    ['stored', 'stored', 'not-started'],
  );
  const results = await Promise.allSettled([
    continueProductTeamPublication(s.root, 'change', s.input.requestId, preview.digest),
    continueProductTeamPublication(s.root, 'change', s.input.requestId, preview.digest),
  ]);
  assert.equal(
    results.some((item) => item.status === 'fulfilled'),
    true,
  );
  const firstConfirmation = results.find(
    (item) => item.status === 'fulfilled' && item.value.state === 'confirmed',
  );
  assert.ok(firstConfirmation);
  assert.equal(firstConfirmation.value.publication.candidate.id, s.input.requestId);
  assert.match(firstConfirmation.value.publication.candidate.digest, /^[a-f0-9]{64}$/);
  result = await inspectProductTeamPublication(s.root, 'change', s.input.requestId);
  assert.equal(result.state, 'confirmed');
  assert.equal(
    result.publication.candidate.digest,
    firstConfirmation.value.publication.candidate.digest,
  );
  assert.equal(result.url, preview.artifacts[0].url);
  assert.equal(s.proxy.uploads().length, 3);
  assert.equal(s.proxy.publications().length, 1);
  const events = await listTeamEvents(s.store, s.author.credential, 'shared', {
    kind: 'candidate',
    order: 'desc',
  });
  assert.equal(events.items.length, 1);
  const saved = events.items[0].data;
  assert.equal(saved.composition.candidate.digest, s.input.candidate.digest);
  assert.equal(saved.composition.components[0].dependsOn[0], 'api');
  assert.match(saved.artifactRevision, /composition-sha256:/);
  for (const file of saved.composition.artifacts) {
    const original = await readProductTeamArtifact(
      s.store,
      s.author.credential,
      file.teamArtifactId,
    );
    assert.equal(original.bytes.toString(), s.bytes[file.id]);
    assert.equal(original.artifact.sha256, file.sha256);
  }
  assert.equal(
    (
      await getTeamCandidate(
        s.store,
        s.author.credential,
        'shared',
        s.input.requestId,
        saved.digest,
      )
    ).event.data.digest,
    saved.digest,
  );
});

test('missing dependencies, omitted original files and substituted bytes are refused before reservation', async (t) => {
  const s = await setup(t);
  await assert.rejects(
    previewProductTeamPublication(s.root, 'change', {
      ...s.input,
      candidate: { ...s.input.candidate, components: ['web'] },
      artifactIds: ['ui'],
    }),
    /required components/,
  );
  await assert.rejects(
    previewProductTeamPublication(s.root, 'change', { ...s.input, artifactIds: ['ui', 'api'] }),
    /required original files/,
  );
  await assert.rejects(
    previewProductTeamPublication(s.root, 'change', {
      ...s.input,
      candidate: { ...s.input.candidate, digest: 'a'.repeat(64) },
    }),
    /exact|changed|unavailable/i,
  );
  assert.equal(s.proxy.uploads().length, 0);
  assert.equal(
    (await inspectProductTeamPublication(s.root, 'change', s.input.requestId)).state,
    'not-recorded',
  );
});

test('verification choices are exact retained checks and no selection never implies support', async (t) => {
  const s = await setup(t);
  const empty = await productTeamVerificationChoices(
    s.root,
    'change',
    s.input.candidate.id,
    s.input.candidate.digest,
  );
  assert.equal(empty.choices.length, 0);
  assert.equal(empty.executed, false);
  const without = await previewProductTeamPublication(s.root, 'change', s.input);
  assert.equal(
    without.evidence.items.every((item) => item.disposition === 'unresolved'),
    true,
  );
  await verify(await openWorkspace(s.root), 'change', 'local', { handleSignals: false });
  const choices = await productTeamVerificationChoices(
    s.root,
    'change',
    s.input.candidate.id,
    s.input.candidate.digest,
  );
  assert.equal(choices.choices.length, 1);
  assert.equal(choices.choices[0].applicability, 'current');
  const selected = { ...s.input, verification: choices.choices[0].selection };
  const withChecks = await previewProductTeamPublication(s.root, 'change', selected);
  assert.equal(withChecks.evidence.items[0].disposition, 'satisfied');
  assert.equal(withChecks.evidence.verification.receiptDigest, selected.verification.digest);
  assert.equal(withChecks.evidence.verification.finishedAt, choices.choices[0].finishedAt);
  await put(join(s.root, 'api/src/input.txt'), 'changed source after check');
  const stale = await productTeamVerificationChoices(
    s.root,
    'change',
    s.input.candidate.id,
    s.input.candidate.digest,
  );
  assert.equal(stale.choices[0].applicability, 'stale');
  await assert.rejects(
    submitProductTeamPublication(s.root, 'change', withChecks.input, withChecks.digest),
    /changed after preview/,
  );
  assert.equal(s.proxy.uploads().length, 0);
});

test('a real version-one stored request retains original digest and bytes while its exact upload is completed', async (t) => {
  const s = await setup(t, true);
  const requestId = randomUUID(),
    selection = { id: s.input.candidate.id, digest: s.input.candidate.digest, component: 'web' };
  const input = { requestId, linkId: s.link.id, candidate: selection, artifactId: 'ui' };
  const client = await openTeamClient(s.root, s.connection.id);
  const original = await readProductArtifact(
    s.root,
    'change',
    selection.id,
    'ui',
    selection.digest,
  );
  const url = client.record.origin + '/app/team/artifacts/' + requestId;
  const publicationInput = {
    requestId,
    linkId: s.link.id,
    candidate: selection,
    url,
    summary: 'Legacy original file',
  };
  const publication = await previewTeamCandidatePublication(s.root, publicationInput);
  const req = (await getTeamRequirement(s.store, s.author.credential, 'shared')).requirement;
  const prepared = {
    input,
    taskId: 'change',
    linkDigest: s.link.digest,
    connectionId: s.connection.id,
    connectionDigest: client.record.digest,
    target: {
      origin: client.record.origin,
      teamId: client.identity.workspace.id,
      memberId: client.identity.member.id,
    },
    team: {
      id: client.identity.workspace.id,
      name: client.identity.workspace.name,
      memberId: client.identity.member.id,
      memberName: client.identity.member.name,
    },
    requirement: { id: 'shared', title: req.title, contentRevision: req.contentRevision },
    candidate: {
      id: selection.id,
      digest: selection.digest,
      component: 'web',
      title: 'Web result',
    },
    artifact: {
      id: 'ui',
      name: original.content.name,
      size: original.bytes.length,
      sha256: original.content.sha256,
      mediaType: 'text/plain',
    },
    url,
    publicationInput,
    binding: publication.record.context.local,
  };
  const digest = sha256(canonical(prepared));
  await writeTeamLocal(s.root, '.clinx/team-product-publications/' + requestId + '/request.json', {
    ...prepared,
    version: 1,
    digest,
    createdAt: new Date().toISOString(),
  });
  await client.uploadArtifact(requestId, {
    name: original.content.name,
    mediaType: 'text/plain',
    bytes: original.bytes,
  });
  const path = join(s.root, '.clinx/team-product-publications', requestId, 'request.json'),
    before = await readFile(path);
  const observed = await inspectProductTeamPublication(s.root, 'change', requestId);
  assert.equal(observed.state, 'ready');
  assert.equal(observed.digest, digest);
  assert.equal(observed.artifacts[0].id, 'ui');
  assert.equal(
    (await continueProductTeamPublication(s.root, 'change', requestId, digest)).state,
    'confirmed',
  );
  assert.deepEqual(await readFile(path), before);
  assert.equal(s.proxy.uploads().length, 1);
  assert.equal(s.proxy.publications().length, 1);
});
