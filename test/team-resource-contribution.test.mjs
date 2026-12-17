import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fixture, json } from './helpers.mjs';
import { initTeamStore, addTeamMember, revokeTeamMember } from '../dist/team-store.js';
import { startTeamServer } from '../dist/team-server.js';
import { previewTeamConnection, saveTeamConnection } from '../dist/team-client.js';
import {
  createProductResource,
  readProductResourceDetail,
  readProductResourceHistory,
  updateProductResource,
  readTeamResourceContribution,
} from '../dist/product-catalog.js';
import { captureProductResource } from '../dist/product-resource-adapters.js';
import {
  previewMaterialAdoption,
  decideProductMaterial,
  readResourceSnapshot,
} from '../dist/product-materials.js';
import { previewResourceReview, applyResourceReview } from '../dist/resource-learning.js';
import {
  previewTeamResourceContribution,
  applyTeamResourceContribution,
  inspectTeamResourceContribution,
} from '../dist/team-resource-contribution.js';

async function setup(t) {
  const root = await realpath(await fixture());
  const store = await realpath(await mkdtemp(join(tmpdir(), 'clinx-contribution-team-')));
  const secrets = await mkdtemp(join(tmpdir(), 'clinx-contribution-credentials-'));
  const team = await initTeamStore(store, { name: 'Synthetic contribution team' });
  const admin = await addTeamMember(store, { id: 'maintainer', name: 'Owner', role: 'maintainer' });
  const member = await addTeamMember(store, {
    id: 'contributor',
    name: 'Contributor',
    role: 'contributor',
  });
  const viewer = await addTeamMember(store, { id: 'viewer', name: 'Viewer', role: 'viewer' });
  const access = { mode: 'team', credential: admin.credential, space: team.id };
  const resource = (
    await createProductResource(
      store,
      {
        requestId: randomUUID(),
        resource: {
          type: 'skill',
          name: 'Boundary review',
          description: 'Review the actual boundary.',
          skillName: 'boundary-review',
          content: 'Read [guide](references/guide.md). Check positive stock.',
          skillFiles: [
            {
              path: 'references/guide.md',
              dataBase64: Buffer.from('Exact shared guide.\n').toString('base64'),
            },
          ],
          defaultUse: 'method',
        },
      },
      access,
    )
  ).resource;
  const server = await startTeamServer(store);
  t.after(async () => {
    await server.close();
    for (const dir of [root, store, secrets]) await rm(dir, { recursive: true, force: true });
  });
  const request = async (who, path, body) => {
    const response = await fetch(server.origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: 'Bearer ' + who.credential,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };
  const base = '/api/product/resources/' + resource.id;
  const detail = await readProductResourceDetail(store, resource.id, access);
  const proposal = (overrides = {}) => ({
    id: randomUUID(),
    resourceId: resource.id,
    expectedRevision: detail.resource.revision,
    expectedDigest: detail.digest,
    summary: 'Public suggestion for a zero boundary.',
    content: 'Read [guide](references/guide.md). Check positive and zero stock.',
    ...overrides,
  });
  const credentialFile = join(secrets, 'member.json');
  await json(credentialFile, member);
  await chmod(credentialFile, 0o600);
  const connect = {
    id: randomUUID(),
    name: 'Original team',
    origin: server.origin,
    credentialFile,
    allowLoopback: true,
  };
  const cp = await previewTeamConnection(root, connect);
  const connection = (await saveTeamConnection(root, connect, cp.digest)).record;
  const snapshot = await captureProductResource(root, {
    id: randomUUID(),
    taskId: 'change',
    connectionId: connection.id,
    resourceId: resource.id,
    expectedRevision: 1,
    expectedDigest: detail.digest,
  });
  const adoption = await previewMaterialAdoption(root, 'change', snapshot.id, { useAs: 'method' });
  await decideProductMaterial(root, {
    id: randomUUID(),
    taskId: 'change',
    snapshotId: snapshot.id,
    decision: 'adopt',
    useAs: 'method',
    reason: 'Adopt exact shared method.',
    expectedPreviewDigest: adoption.previewDigest,
  });
  const review = {
    id: randomUUID(),
    taskId: 'change',
    snapshotId: snapshot.id,
    contentDigest: snapshot.contentDigest,
    reportedUse: 'unknown',
    assessment: 'unknown',
    note: 'PRIVATE-RETROSPECTIVE-NOTE',
    improvement: 'PRIVATE-UNREVIEWED-IMPROVEMENT',
  };
  const rp = await previewResourceReview(root, review);
  const receipt = await applyResourceReview(root, { review, previewDigest: rp.previewDigest });
  const input = (contribution = proposal()) => ({
    taskId: 'change',
    reviewId: review.id,
    reviewDigest: receipt.digest,
    contribution,
  });
  return {
    root,
    store,
    team,
    admin,
    member,
    viewer,
    access,
    resource,
    detail,
    server,
    request,
    base,
    proposal,
    input,
    review,
    snapshot,
    receipt,
    connection,
  };
}
test('local retrospective shares only explicitly selected text; actual team maintainer decides the same immutable proposal and original task stays fixed', async (t) => {
  const f = await setup(t),
    input = f.input();
  const preview = await previewTeamResourceContribution(f.root, input);
  assert.equal(preview.applied, false);
  assert.deepEqual(preview.payload, input.contribution);
  assert.equal(preview.teamId, f.team.id);
  const localPath = join(
    f.root,
    '.clinx/product-materials/team-contributions',
    input.contribution.id + '.json',
  );
  await assert.rejects(stat(localPath), { code: 'ENOENT' });
  assert.equal((await f.request(f.admin, f.base + '/contributions')).body.items.length, 0);
  await assert.rejects(
    applyTeamResourceContribution(f.root, { ...input, previewDigest: '0'.repeat(64) }),
    /Review a new preview/,
  );
  const observed = await applyTeamResourceContribution(f.root, {
    ...input,
    previewDigest: preview.previewDigest,
  });
  assert.equal(observed.state, 'observed');
  assert.equal(observed.view.state, 'pending');
  assert.deepEqual(observed.view.proposal.input, input.contribution);
  const path = f.base + '/contributions/' + input.contribution.id;
  const publicView = (await f.request(f.admin, path)).body;
  const serialized = JSON.stringify(publicView);
  assert.equal(serialized.includes('acceptanceRequestId'), false);
  assert.equal(serialized.includes('storageDigest'), false);
  for (const value of [
    f.review.note,
    f.review.improvement,
    f.review.id,
    f.snapshot.id,
    f.root,
    f.member.credential,
  ])
    assert.equal(serialized.includes(value), false);
  assert.equal(publicView.proposal.author.id, 'contributor');
  assert.equal(
    (
      await f.request(f.member, path + '/decision', {
        decision: 'accept',
        proposalDigest: publicView.digest,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await f.request(f.admin, path + '/decision', {
        decision: 'accept',
        proposalDigest: '0'.repeat(64),
      })
    ).status,
    409,
  );
  assert.equal(
    (await readProductResourceDetail(f.store, f.resource.id, f.access)).resource.revision,
    1,
  );
  const accepted = await f.request(f.admin, path + '/decision', {
    decision: 'accept',
    proposalDigest: publicView.digest,
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.equal(accepted.body.state, 'accepted');
  assert.equal(accepted.body.accepted.revision, 2);
  assert.equal(accepted.body.accepted.actor.id, 'maintainer');
  assert.equal(
    (await readProductResourceDetail(f.store, f.resource.id, f.access)).resource.content,
    input.contribution.content,
  );
  assert.deepEqual(
    (await readProductResourceHistory(f.store, f.resource.id, f.access)).items.map(
      (r) => r.revision,
    ),
    [2, 1],
  );
  assert.equal(
    (await inspectTeamResourceContribution(f.root, input.contribution.id)).view.state,
    'accepted',
  );
  assert.equal(
    (
      await applyTeamResourceContribution(f.root, {
        ...input,
        previewDigest: preview.previewDigest,
      })
    ).view.state,
    'accepted',
  );
  assert.equal(
    (
      await f.request(f.admin, path + '/decision', {
        decision: 'accept',
        proposalDigest: publicView.digest,
      })
    ).body.accepted.revision,
    2,
  );
  assert.equal(
    (
      await f.request(f.admin, path + '/decision', {
        decision: 'reject',
        proposalDigest: publicView.digest,
        reason: 'Do not accept',
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await readResourceSnapshot(
        f.root,
        f.snapshot.id,
        f.snapshot.contentDigest,
        undefined,
        'change',
      )
    ).content,
    f.resource.content,
  );
  await assert.rejects(stat(join(f.root, '.agents/skills/boundary-review')), { code: 'ENOENT' });
});
test('team permissions, namespace, strict payload, stale base and immutable rejection', async (t) => {
  const f = await setup(t),
    input = f.proposal();
  assert.equal((await f.request(f.viewer, f.base + '/contributions', input)).status, 403);
  assert.equal(
    (await f.request(f.member, f.base + '/contributions', { ...input, privateNote: 'Do not send' }))
      .status,
    400,
  );
  assert.equal(
    (await f.request(f.member, f.base + '/contributions', { ...input, resourceId: randomUUID() }))
      .status,
    400,
  );
  assert.equal(
    (
      await f.request(f.member, f.base + '/contributions', {
        ...input,
        content: 'Read [missing](references/missing.md).',
      })
    ).status,
    400,
  );
  const submitted = await f.request(f.member, f.base + '/contributions', input);
  assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
  const path = f.base + '/contributions/' + input.id;
  await assert.rejects(
    readTeamResourceContribution(f.store, f.resource.id, input.id, {
      ...f.access,
      space: randomUUID(),
    }),
    /catalog identity changed/,
  );
  assert.equal((await f.request(f.admin, f.base + '/contributions', input)).status, 409);
  const other = await updateProductResource(
    f.store,
    f.resource.id,
    { requestId: randomUUID(), expectedRevision: 1, changes: { name: 'Newer catalog title' } },
    f.access,
  );
  assert.equal(other.resource.revision, 2);
  const stale = await f.request(f.admin, path);
  assert.equal(stale.body.stale, true);
  assert.equal(stale.body.state, 'pending');
  assert.equal(
    (
      await f.request(f.admin, path + '/decision', {
        decision: 'accept',
        proposalDigest: submitted.body.digest,
      })
    ).status,
    409,
  );
  const rejection = {
    decision: 'reject',
    proposalDigest: submitted.body.digest,
    reason: 'The reviewed base changed.',
  };
  assert.equal((await f.request(f.admin, path + '/decision', rejection)).body.state, 'rejected');
  assert.equal((await f.request(f.admin, path + '/decision', rejection)).body.state, 'rejected');
  assert.equal(
    (await f.request(f.admin, path + '/decision', { ...rejection, reason: 'Different decision' }))
      .status,
    409,
  );
  assert.equal(
    (
      await f.request(f.admin, path + '/decision', {
        decision: 'accept',
        proposalDigest: submitted.body.digest,
      })
    ).status,
    409,
  );
  assert.equal(
    (await readProductResourceDetail(f.store, f.resource.id, f.access)).resource.revision,
    2,
  );
});
test('reserved acceptance can be observed and reconciled through the existing catalog transaction without double publication', async (t) => {
  const f = await setup(t),
    input = f.proposal();
  const submitted = (await f.request(f.member, f.base + '/contributions', input)).body;
  const path = f.base + '/contributions/' + input.id;
  const indexFile = join(f.store, '.clinx/product-catalog/spaces', f.team.id, 'index.json');
  const before = await readFile(indexFile);
  const decision = { decision: 'accept', proposalDigest: submitted.digest };
  assert.equal((await f.request(f.admin, path + '/decision', decision)).body.state, 'accepted');
  // Restore only the original index in this synthetic isolated fixture to
  // represent a process interruption after transaction reservation.
  await writeFile(indexFile, before, { mode: 0o600 });
  const reserved = await f.request(f.admin, path);
  assert.equal(reserved.body.state, 'reserved');
  assert.equal(
    (await readProductResourceDetail(f.store, f.resource.id, f.access)).resource.revision,
    1,
  );
  const resumed = await f.request(f.admin, path + '/decision', decision);
  assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
  assert.equal(resumed.body.state, 'accepted');
  assert.equal(resumed.body.accepted.revision, 2);
  assert.deepEqual(
    (await readProductResourceHistory(f.store, f.resource.id, f.access)).items.map(
      (r) => r.revision,
    ),
    [2, 1],
  );
});
test('explicit local submission uses CLI original IDs and revocation does not masquerade as missing proposal', async (t) => {
  const f = await setup(t),
    input = f.input();
  const file = join(f.root, 'contribution-selection.json');
  await json(file, input);
  // A fresh CLI must use async exec when the fixture server shares this event loop.
  const { spawn } = await import('node:child_process');
  const { bin } = await import('./helpers.mjs');
  const call = (...args) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [bin, '--root', f.root, '--json', ...args], {
        env: Object.fromEntries(
          Object.entries(process.env).filter(([key]) => key !== 'NODE_TEST_CONTEXT'),
        ),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '',
        err = '';
      child.stdout.on('data', (b) => (out += b));
      child.stderr.on('data', (b) => (err += b));
      child.once('error', reject);
      child.once('close', (status) => resolve({ status, out: out ? JSON.parse(out) : null, err }));
    });
  const preview = await call('resource', 'contribute', '--file', file);
  assert.equal(preview.status, 0, preview.err);
  assert.equal((await call('resource', 'contribute', '--file', file, '--apply')).status, 3);
  const submitted = await call(
    'resource',
    'contribute',
    '--file',
    file,
    '--apply',
    '--digest',
    preview.out.previewDigest,
  );
  assert.equal(submitted.status, 0, submitted.err);
  const status = await call('resource', 'contribution-status', input.contribution.id);
  assert.equal(status.status, 0, status.err);
  assert.equal(status.out.view.digest, submitted.out.view.digest);
  await revokeTeamMember(f.store, 'contributor');
  await assert.rejects(inspectTeamResourceContribution(f.root, input.contribution.id));
  await assert.rejects(
    applyTeamResourceContribution(f.root, { ...input, previewDigest: preview.out.previewDigest }),
  );
  assert.equal((await f.request(f.admin, f.base + '/contributions')).body.items.length, 1);
});
