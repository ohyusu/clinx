import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chmod, mkdtemp } from 'node:fs/promises';
import { initTeamStore, addTeamMember, revokeTeamMember } from '../dist/team-store.js';
import { startTeamServer } from '../dist/team-server.js';
import { previewTeamConnection, saveTeamConnection } from '../dist/team-client.js';
import { readMaterialResourceDetail } from '../dist/product-resource-adapters.js';
import { fixture, cli, json } from './helpers.mjs';
import {
  createProductResource,
  updateProductResource,
  readProductResourceDetail,
  listProductResources,
} from '../dist/product-catalog.js';
import {
  resolveResourceCollection,
  previewResourceCollectionUse,
  applyResourceCollectionUse,
  readResourceCollectionDecision,
  listResourceCollectionHistory,
} from '../dist/product-resource-collections.js';
import {
  readProductMaterial,
  listProductMaterials,
  readResourceSnapshot,
} from '../dist/product-materials.js';
import { captureProductResource } from '../dist/product-resource-adapters.js';
import { productMaterialRoute } from '../dist/product-material-routes.js';

const contractFile = (root) => join(root, 'clinx/tasks/change/contract.json');
const noFile = (path) => assert.rejects(stat(path), { code: 'ENOENT' });
const journalPath = (root, id) =>
  join(root, '.clinx/product-materials/collection-operations/pending', id + '.json');
const receiptPath = (root, id) =>
  join(root, '.clinx/product-materials/collection-operations/receipts', id + '.json');
async function create(root, resource) {
  return (await createProductResource(root, { requestId: randomUUID(), resource })).resource;
}
async function setup(t) {
  const root = await realpath(await fixture());
  t.after(() => rm(root, { recursive: true, force: true }));
  const skill = await create(root, {
    type: 'skill',
    name: 'Boundary review',
    skillName: 'boundary-review',
    description: 'Review the actual boundary.',
    content: 'Read [the guide](references/guide.md).',
    defaultUse: 'method',
    skillFiles: [
      {
        path: 'references/guide.md',
        dataBase64: Buffer.from('Original method guide.\n').toString('base64'),
      },
    ],
  });
  const knowledge = await create(root, {
    type: 'knowledge',
    name: 'Business rules',
    description: 'Actual business constraints.',
    content: 'Original eligibility rules.',
  });
  const service = await create(root, {
    type: 'service',
    name: 'Example service',
    description: 'Open the original tool.',
    url: 'https://example.invalid/service',
  });
  const group = await create(root, {
    type: 'collection',
    name: 'Engineering review',
    description: 'Choose reusable review methods.',
    collectionMembers: [
      { resourceId: skill.id, useAs: 'method' },
      { resourceId: knowledge.id, useAs: 'reference' },
      { resourceId: service.id, useAs: 'reference' },
    ],
  });
  const detail = await readProductResourceDetail(root, group.id);
  const selection = {
    connectionId: null,
    collectionId: group.id,
    expectedRevision: group.revision,
    expectedDigest: detail.digest,
  };
  const choose = async (ids = [skill.id, knowledge.id]) => {
    const resolved = await resolveResourceCollection(root, selection);
    return {
      id: randomUUID(),
      taskId: 'change',
      selection,
      members: resolved.members
        .filter((item) => ids.includes(item.resourceId))
        .map((item) => ({
          snapshotId: randomUUID(),
          resourceId: item.resourceId,
          expectedRevision: item.revision,
          expectedDigest: item.digest,
          useAs: item.useAs,
        })),
      reason: 'Review and adopt the selected capability versions.',
    };
  };
  return { root, skill, knowledge, service, group, selection, choose };
}
const apply = (root, input, preview) =>
  applyResourceCollectionUse(root, { ...input, expectedPreviewDigest: preview.previewDigest });
test('collection is a catalog reference list; selected exact versions enter one task revision without installing anything', async (t) => {
  const f = await setup(t),
    { root } = f;
  const before = await readFile(contractFile(root));
  const resolved = await resolveResourceCollection(root, f.selection);
  assert.deepEqual(
    resolved.members.map((x) => x.available),
    [true, true, true],
  );
  assert.equal(resolved.members[0].useAs, 'method');
  assert.equal((await listProductResources(root, { type: 'collection' })).items.length, 1);
  await assert.rejects(
    captureProductResource(root, {
      id: randomUUID(),
      resourceId: f.group.id,
      expectedRevision: 1,
      expectedDigest: f.selection.expectedDigest,
    }),
    /expanded/,
  );
  const input = await f.choose(),
    preview = await previewResourceCollectionUse(root, input);
  assert.equal(preview.applied, false);
  assert.equal(preview.members.length, 2);
  assert.equal(preview.contents[1].content, 'Original eligibility rules.');
  assert.deepEqual(await readFile(contractFile(root)), before);
  await noFile(journalPath(root, input.id));
  for (const item of input.members)
    await noFile(join(root, '.clinx/product-materials/snapshots', item.snapshotId + '.json'));
  await assert.rejects(
    applyResourceCollectionUse(root, { ...input, expectedPreviewDigest: '0'.repeat(64) }),
    /Review a new preview/,
  );
  const receipt = await apply(root, input, preview);
  assert.equal(receipt.state, 'adopted');
  assert.equal(receipt.executed, false);
  assert.deepEqual(
    receipt.snapshotIds,
    input.members.map((x) => x.snapshotId),
  );
  const task = JSON.parse(await readFile(contractFile(root), 'utf8'));
  const refs = task.context.filter((x) => x.material?.source.kind === 'resource');
  assert.equal(refs.length, 2);
  assert.deepEqual(
    refs.map((x) => x.material.snapshotId),
    receipt.snapshotIds,
  );
  assert.deepEqual(
    refs.map((x) => x.role),
    ['method', 'reference'],
  );
  assert.equal(
    (await readdir(join(root, 'clinx/tasks/change/revisions'))).filter((x) => x.endsWith('.json'))
      .length,
    1,
  );
  const original = JSON.parse(before);
  for (const key of ['title', 'outcome', 'scope', 'claims', 'obligations', 'mode'])
    assert.deepEqual(task[key], original[key]);
  const list = await listProductMaterials(root, 'change');
  assert.equal(list.snapshots.filter((x) => x.active).length, 2);
  const history = await listResourceCollectionHistory(root, 'change');
  assert.equal(history.items.length, 1);
  assert.equal(history.items[0].state, 'saved');
  assert.equal(history.items[0].memberCount, 2);
  const snapshot = await readProductMaterial(root, receipt.snapshotIds[0]);
  assert.equal(
    (
      await readResourceSnapshot(
        root,
        snapshot.id,
        snapshot.contentDigest,
        'references/guide.md',
        'change',
      )
    ).attachment.text,
    'Original method guide.\n',
  );
  await noFile(join(root, '.agents/skills/boundary-review'));
  const replay = await apply(root, input, preview);
  assert.deepEqual(replay, receipt);
  assert.equal((await readResourceCollectionDecision(root, input.id)).state, 'saved');
  await updateProductResource(root, f.skill.id, {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { content: 'New version without a link.' },
  });
  assert.deepEqual(await apply(root, input, preview), receipt);
  assert.equal(
    (await readProductMaterial(root, snapshot.id)).contentDigest,
    snapshot.contentDigest,
  );
  await assert.rejects(
    applyResourceCollectionUse(root, {
      ...input,
      reason: 'Different request',
      expectedPreviewDigest: preview.previewDigest,
    }),
    /different reviewed input/,
  );
});

test('invalid or nested membership and unsupported use are refused without publishing a collection', async (t) => {
  const f = await setup(t),
    { root } = f;
  for (const collectionMembers of [
    [{ resourceId: f.group.id, useAs: 'reference' }],
    [{ resourceId: f.service.id, useAs: 'method' }],
    [
      { resourceId: f.skill.id, useAs: 'method' },
      { resourceId: f.skill.id, useAs: 'reference' },
    ],
    [{ resourceId: randomUUID(), useAs: 'reference' }],
  ])
    await assert.rejects(
      create(root, { type: 'collection', name: 'Invalid collection', collectionMembers }),
    );
  await assert.rejects(
    create(root, {
      type: 'knowledge',
      name: 'Invalid leaf',
      content: 'Leaf',
      collectionMembers: [{ resourceId: f.skill.id, useAs: 'method' }],
    }),
  );
  await assert.rejects(
    updateProductResource(root, f.knowledge.id, {
      requestId: randomUUID(),
      expectedRevision: 1,
      changes: {
        type: 'collection',
        collectionMembers: [{ resourceId: f.skill.id, useAs: 'method' }],
      },
    }),
  );
  assert.equal((await listProductResources(root, { type: 'collection' })).items.length, 1);
});

test('member and collection drift, task changes, and exclusions block the entire adoption', async (t) => {
  const f = await setup(t),
    { root } = f;
  let input = await f.choose(),
    preview = await previewResourceCollectionUse(root, input);
  const before = await readFile(contractFile(root));
  await updateProductResource(root, f.knowledge.id, {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { content: 'New business rules.' },
  });
  await assert.rejects(apply(root, input, preview), /resource changed/);
  assert.deepEqual(await readFile(contractFile(root)), before);
  assert.equal((await readResourceCollectionDecision(root, input.id)).state, 'absent');
  input = await f.choose();
  preview = await previewResourceCollectionUse(root, input);
  await updateProductResource(root, f.skill.id, {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { status: 'archived' },
  });
  const resolved = await resolveResourceCollection(root, f.selection);
  assert.equal(resolved.members[0].available, false);
  await assert.rejects(apply(root, input, preview), /archived/);
  assert.deepEqual(await readFile(contractFile(root)), before);
  input = await f.choose([f.knowledge.id]);
  const cfg = join(root, 'clinx.config.json'),
    config = JSON.parse(await readFile(cfg, 'utf8'));
  await json(cfg, {
    ...config,
    context: [
      {
        path: '.clinx/product-materials/content',
        description: 'Exclude saved material',
        when: ['always'],
        use: 'exclude',
      },
    ],
  });
  await assert.rejects(previewResourceCollectionUse(root, input), /context excludes/);
  await json(cfg, config);
  preview = await previewResourceCollectionUse(root, input);
  await json(contractFile(root), {
    ...JSON.parse(before),
    title: 'Another writer changes the task',
  });
  await assert.rejects(apply(root, input, preview), /Review a new preview/);
  assert.equal(
    JSON.parse(await readFile(contractFile(root))).title,
    'Another writer changes the task',
  );
  await updateProductResource(root, f.group.id, {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { name: 'Different collection title' },
  });
  await assert.rejects(
    resolveResourceCollection(root, f.selection),
    /collection is archived, changed/,
  );
});

test('an interrupted reservation with only one exact snapshot recovers without partial task adoption or a new operation', async (t) => {
  const f = await setup(t),
    { root } = f;
  const input = await f.choose(),
    preview = await previewResourceCollectionUse(root, input);
  const before = await readFile(contractFile(root));
  const second = input.members[1].snapshotId;
  // Reserve a conflicting second snapshot file. This causes a real write
  // failure after the first member was saved, before reviseTask.
  const bad = join(root, '.clinx/product-materials/snapshots', second + '.json');
  await mkdir(join(bad, '..'), { recursive: true, mode: 0o700 });
  await writeFile(bad, '{}', { mode: 0o600 });
  await assert.rejects(apply(root, input, preview));
  assert.deepEqual(await readFile(contractFile(root)), before);
  const state = await readResourceCollectionDecision(root, input.id);
  assert.equal(state.state, 'unconfirmed');
  assert.equal(state.observed, 'before');
  assert.equal((await listResourceCollectionHistory(root, 'change')).items[0].state, 'unconfirmed');
  const original = await readProductMaterial(root, input.members[0].snapshotId);
  await unlink(bad);
  const result = await apply(root, input, preview);
  assert.equal(result.state, 'adopted');
  assert.deepEqual(await readProductMaterial(root, original.id), original);
  // Reconcile a lost final receipt with the actual committed task, not a
  // blind second revise. The original snapshots are retained.
  await unlink(receiptPath(root, input.id));
  assert.equal((await readResourceCollectionDecision(root, input.id)).observed, 'after');
  const recovered = await apply(root, input, preview);
  assert.equal(recovered.recovered, true);
  assert.equal(recovered.state, 'adopted');
  assert.equal(
    (await readdir(join(root, 'clinx/tasks/change/revisions'))).filter((x) => x.endsWith('.json'))
      .length,
    1,
  );
});

test('a corrupt operation or changed task after unconfirmed commit never authorizes replay', async (t) => {
  const f = await setup(t),
    { root } = f,
    input = await f.choose(),
    preview = await previewResourceCollectionUse(root, input);
  await apply(root, input, preview);
  await unlink(receiptPath(root, input.id));
  const old = JSON.parse(await readFile(contractFile(root), 'utf8'));
  await json(contractFile(root), { ...old, title: 'Newer task' });
  assert.equal((await readResourceCollectionDecision(root, input.id)).observed, 'changed');
  await assert.rejects(apply(root, input, preview), /outcome is unconfirmed/);
  const journal = JSON.parse(await readFile(journalPath(root, input.id), 'utf8'));
  await writeFile(
    journalPath(root, input.id),
    JSON.stringify({ ...journal, digest: '0'.repeat(64) }),
  );
  await assert.rejects(readResourceCollectionDecision(root, input.id), /journal identity changed/);
});

test('local selection HTTP/CLI surfaces enforce task-write capability and exact original IDs', async (t) => {
  const f = await setup(t),
    { root } = f;
  const request = {
    root,
    method: 'POST',
    pathname: '/api/product/materials/collections/resolve',
    searchParams: new URLSearchParams(),
    body: f.selection,
  };
  assert.equal((await productMaterialRoute(request, {})).status, 200);
  const input = await f.choose([f.knowledge.id]);
  assert.equal(
    (
      await productMaterialRoute(
        { ...request, pathname: '/api/product/materials/collections/preview', body: input },
        {},
      )
    ).status,
    403,
  );
  const file = join(root, 'collection.json');
  await json(file, f.selection);
  const resolved = cli(root, 'resource', 'collection', '--file', file);
  assert.equal(resolved.status, 0, resolved.err);
  assert.equal(resolved.out.members.length, 3);
  await json(file, input);
  const preview = cli(root, 'resource', 'collection-use', '--file', file);
  assert.equal(preview.status, 0, preview.err);
  assert.equal(cli(root, 'resource', 'collection-use', '--file', file, '--apply').status, 3);
  const result = cli(
    root,
    'resource',
    'collection-use',
    '--file',
    file,
    '--apply',
    '--digest',
    preview.out.previewDigest,
  );
  assert.equal(result.status, 0, result.err);
  assert.equal(result.out.state, 'adopted');
  const receipt = cli(root, 'resource', 'collection-status', input.id);
  assert.equal(receipt.status, 0, receipt.err);
  assert.deepEqual(receipt.out.receipt.snapshotIds, result.out.snapshotIds);
});

test('a real team collection resolves only members in the selected catalog; saved local adoption survives team revocation', async (t) => {
  const root = await realpath(await fixture());
  const store = await mkdtemp(join(tmpdir(), 'clinx-collection-team-'));
  const secrets = await mkdtemp(join(tmpdir(), 'clinx-collection-credentials-'));
  const team = await initTeamStore(store, { name: 'Isolated collection team' });
  const author = await addTeamMember(store, {
    id: 'author',
    name: 'Team maintainer',
    role: 'maintainer',
  });
  const access = { mode: 'team', credential: author.credential, space: team.id };
  let server;
  t.after(async () => {
    if (server) await server.close();
    for (const path of [root, store, secrets]) await rm(path, { recursive: true, force: true });
  });
  const teamCreate = async (resource) =>
    (await createProductResource(store, { requestId: randomUUID(), resource }, access)).resource;
  const member = await teamCreate({
    type: 'knowledge',
    name: 'Shared rules',
    content: 'Exact team rules for this fixture.',
  });
  const local = await create(store, {
    type: 'knowledge',
    name: 'Other catalog resource',
    content: 'Do not resolve through the team.',
  });
  await assert.rejects(
    teamCreate({
      type: 'collection',
      name: 'Invalid cross-catalog references',
      collectionMembers: [{ resourceId: local.id, useAs: 'reference' }],
    }),
  );
  const group = await teamCreate({
    type: 'collection',
    name: 'Shared collection',
    collectionMembers: [{ resourceId: member.id, useAs: 'reference' }],
  });
  server = await startTeamServer(store);
  const credentialFile = join(secrets, 'author.json');
  await json(credentialFile, author);
  await chmod(credentialFile, 0o600);
  const connect = {
    id: randomUUID(),
    name: 'Collection team',
    origin: server.origin,
    credentialFile,
    allowLoopback: true,
  };
  const cp = await previewTeamConnection(root, connect);
  const connection = (await saveTeamConnection(root, connect, cp.digest)).record;
  const detail = await readMaterialResourceDetail(root, connection.id, group.id);
  const selection = {
    connectionId: connection.id,
    collectionId: group.id,
    expectedRevision: 1,
    expectedDigest: detail.digest,
  };
  const resolved = await resolveResourceCollection(root, selection);
  assert.equal(resolved.members.length, 1);
  assert.equal(resolved.members[0].resourceId, member.id);
  const chosen = resolved.members[0];
  const input = {
    id: randomUUID(),
    taskId: 'change',
    selection,
    members: [
      {
        snapshotId: randomUUID(),
        resourceId: chosen.resourceId,
        expectedRevision: chosen.revision,
        expectedDigest: chosen.digest,
        useAs: chosen.useAs,
      },
    ],
    reason: 'Use exact reviewed team material.',
  };
  const preview = await previewResourceCollectionUse(root, input);
  assert.equal(preview.members[0].origin.teamId, team.id);
  assert.equal(preview.members[0].origin.memberId, 'author');
  assert.equal(JSON.stringify(preview).includes(author.credential), false);
  const receipt = await apply(root, input, preview);
  await revokeTeamMember(store, 'author');
  await assert.rejects(resolveResourceCollection(root, selection));
  assert.deepEqual(await apply(root, input, preview), receipt);
  const saved = await readProductMaterial(root, receipt.snapshotIds[0]);
  assert.equal(
    (await readResourceSnapshot(root, saved.id, saved.contentDigest, undefined, 'change')).content,
    'Exact team rules for this fixture.',
  );
  assert.equal(JSON.stringify(saved).includes(author.credential), false);
});
