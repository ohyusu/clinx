import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile, unlink, rm, mkdir, symlink, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createProductProject,
  updateProductProject,
  readProductCatalog,
  readProductProject,
  createProductResource,
  updateProductResource,
  readProductResourceHistory,
  readProductResource,
  readProductResourceDetail,
  listProductResources,
  listProductProjectSummaries,
  readProductProjectHistory,
  assignProductWork,
  inspectProductRequest,
  PRODUCT_RESOURCE_CONTENT_BYTES,
} from '../dist/product-catalog.js';
import { handleProductCatalogRequest } from '../dist/product-catalog-routes.js';
import {
  initTeamStore,
  addTeamMember,
  revokeTeamMember,
  administerTeamMember,
  createTeamRequirement,
  getTeamRequirement,
} from '../dist/team-store.js';
import { startTeamServer } from '../dist/team-server.js';
import { fixture } from './helpers.mjs';

test('a team requirement belongs to one project and is found by that project', async (t) => {
  const { directory, admin, space } = await team(t);
  const member = await addTeamMember(directory, {
    id: 'owner',
    name: 'Owner',
    role: 'contributor',
  });
  const access = { mode: 'team', credential: member.credential, space };

  const lottery = await createProductProject(directory, projectInput('抽奖项目'), admin);
  const gift = await createProductProject(directory, projectInput('赠品项目'), admin);

  const created = await createTeamRequirement(directory, member.credential, {
    requestId: randomUUID(),
    requirement: {
      id: 'lottery-round-2',
      title: '抽奖第二期',
      outcome: '用户能参与第二期抽奖',
      acceptance: ['参与后能看到抽奖结果'],
    },
  });
  assert.equal(created.receipt.requirementId, 'lottery-round-2');

  const read = await getTeamRequirement(directory, member.credential, 'lottery-round-2');
  assert.equal(Object.hasOwn(read.requirement, 'projectId'), false);

  // Assigning it makes the project's own work list contain the requirement, which
  // is what the project filter reads.
  await assignProductWork(
    directory,
    {
      requestId: randomUUID(),
      workId: 'lottery-round-2',
      projectId: lottery.project.id,
      expectedRevision: lottery.project.revision,
    },
    admin,
  );
  const withWork = await readProductProject(directory, lottery.project.id, admin);
  assert.deepEqual(withWork.workIds, ['lottery-round-2']);
  assert.deepEqual((await readProductProject(directory, gift.project.id, admin)).workIds, []);
});

const local = { mode: 'local' };

test('resource project associations describe applicability and do not create private project ACLs', async (t) => {
  const { directory, admin } = await team(t);
  const lottery = await createProductProject(directory, projectInput('抽奖项目'), admin);
  const gift = await createProductProject(directory, projectInput('赠品项目'), admin);

  // No project restriction means this shared resource applies to every team project.
  await createProductResource(directory, resourceInput('发布流程'), admin);
  await createProductResource(
    directory,
    resourceInput('概率配置', { projectIds: [lottery.project.id] }),
    admin,
  );

  const catalog = await readProductCatalog(directory, admin);
  const shared = catalog.resources.filter((resource) => resource.projectIds.length === 0);
  const scoped = catalog.resources.filter((resource) => resource.projectIds.length > 0);
  assert.deepEqual(
    shared.map((resource) => resource.name),
    ['发布流程'],
    'team knowledge carries no project scope',
  );
  assert.deepEqual(
    scoped.map((resource) => resource.name),
    ['概率配置'],
    'project knowledge names its owner project',
  );
  // The project-specific recommendation includes it only for the named project; readers still share the team catalog.
  assert.equal(
    shared.length + scoped.filter((r) => r.projectIds.includes(lottery.project.id)).length,
    2,
  );
  assert.equal(scoped.filter((r) => r.projectIds.includes(gift.project.id)).length, 0);
  assert.equal((await readProductCatalog(directory, admin)).scope.name, 'Example delivery team');
});

test('each team owns its projects; local work never sees team projects', async (t) => {
  const one = await team(t);
  const two = await team(t);
  const localRoot = await root(t);

  await createProductProject(one.directory, projectInput('Team one area'), one.admin);
  await createProductProject(two.directory, projectInput('Team two area'), two.admin);
  await createProductProject(localRoot, projectInput('Local area'));

  const names = async (directory, access) =>
    (await readProductCatalog(directory, access)).projects.map((item) => item.name).sort();

  assert.deepEqual(await names(one.directory, one.admin), ['Team one area']);
  assert.deepEqual(await names(two.directory, two.admin), ['Team two area']);
  assert.deepEqual(await names(localRoot, local), ['Local area']);
  // A team's catalog is stored under its own space, not the shared local path.
  assert.deepEqual(
    await readFile(
      join(one.directory, '.clinx/product-catalog/spaces', one.space, 'index.json'),
      'utf8',
    ).then((text) => JSON.parse(text).projects.length),
    1,
  );
});

const code = (value) => (error) => error.code === value;
const projectInput = (name, extra = {}) => ({
  requestId: randomUUID(),
  project: { name, ...extra },
});
const resourceInput = (name, extra = {}) => ({
  requestId: randomUUID(),
  resource: { type: 'knowledge', name, content: 'Source-backed project notes.', ...extra },
});
async function root(t) {
  const directory = await fixture();
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
async function team(t) {
  const directory = await mkdtemp(join(tmpdir(), 'clinx-product-team-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const workspace = await initTeamStore(directory, { name: 'Example delivery team' });
  const admin = await addTeamMember(directory, {
    id: 'admin',
    name: 'Maintainer',
    role: 'maintainer',
  });
  const viewer = await addTeamMember(directory, { id: 'viewer', name: 'Reviewer', role: 'viewer' });
  return {
    directory,
    space: workspace.id,
    admin: { mode: 'team', credential: admin.credential, space: workspace.id },
    viewer: { mode: 'team', credential: viewer.credential, space: workspace.id },
  };
}

const repository = (extra = {}) => ({
  id: randomUUID(),
  name: 'Application repository',
  url: 'https://code.example.test/group/application.git',
  defaultBranch: 'main',
  description: 'Source maintained by the project.',
  ...extra,
});

test('project working settings retain repository identities, exact receipts and conflicting edits', async (t) => {
  const directory = await root(t);
  const configuration = await readFile(join(directory, 'clinx.config.json'));
  const repositories = [
    repository(),
    repository({ name: 'Service repository', url: 'git@code.example.test:group/service.git' }),
  ];
  const input = projectInput('Configured project', {
    owner: 'Local coordinator',
    repositories,
    workingAgreement: 'Review the proposed changes before release.',
    acceptanceCriteria: [
      '  The customer can complete the main flow.  ',
      'Errors give a recovery action.',
    ],
  });
  const created = await createProductProject(directory, input);
  assert.equal(created.project.ownerMemberId, null);
  assert.deepEqual(created.project.repositories, repositories);
  assert.deepEqual(created.project.acceptanceCriteria, [
    'The customer can complete the main flow.',
    'Errors give a recovery action.',
  ]);
  assert.deepEqual(await readFile(join(directory, 'clinx.config.json')), configuration);
  assert.deepEqual(
    created.project.sourceIds,
    [],
    'repository references do not bind local checkouts',
  );

  const changes = [
    { workingAgreement: 'Keep the existing API compatible.' },
    { workingAgreement: 'Keep the current customer workflow compatible.' },
  ];
  const competing = await Promise.allSettled(
    changes.map((change) =>
      updateProductProject(directory, created.project.id, {
        requestId: randomUUID(),
        expectedRevision: 1,
        changes: change,
      }),
    ),
  );
  const saved = competing.filter((result) => result.status === 'fulfilled');
  const refused = competing.filter((result) => result.status === 'rejected');
  assert.equal(saved.length, 1);
  assert.equal(refused.length, 1);
  assert.ok(['busy', 'conflict'].includes(refused[0].reason.code));
  const current = await readProductProject(directory, created.project.id);
  assert.equal(current.revision, 2);
  assert.equal(current.workingAgreement, saved[0].value.project.workingAgreement);
  assert.deepEqual(current.repositories, repositories);
  assert.equal(current.owner, 'Local coordinator');

  const replayed = await createProductProject(directory, input);
  assert.equal(replayed.replayed, true);
  assert.equal(replayed.project.revision, 1);
  assert.equal(replayed.project.workingAgreement, input.project.workingAgreement);
  const receipt = await inspectProductRequest(directory, input.requestId);
  assert.deepEqual(receipt.result.project, replayed.project);
  const history = await readProductProjectHistory(directory, created.project.id);
  assert.deepEqual(
    history.items.map((record) => record.revision),
    [2, 1],
  );
  assert.deepEqual(history.items[1].repositories, repositories);
});

test('team project owners resolve current members without granting catalog permissions', async (t) => {
  const { directory, admin, viewer, space } = await team(t);
  const member = await addTeamMember(directory, {
    id: 'delivery-owner',
    name: 'Delivery owner',
    role: 'contributor',
  });
  const contributor = { mode: 'team', credential: member.credential, space };
  const input = projectInput('Owned project', {
    ownerMemberId: member.member.id,
    owner: 'An untrusted display name',
    repositories: [repository()],
    workingAgreement: 'Discuss changes with the project owner.',
    acceptanceCriteria: ['The owner can review the result.'],
  });
  const created = await createProductProject(directory, input, admin);
  assert.equal(created.project.ownerMemberId, member.member.id);
  assert.equal(created.project.owner, 'Delivery owner');
  for (const access of [viewer, contributor]) {
    assert.equal((await readProductCatalog(directory, access)).capabilities.canManage, false);
    await assert.rejects(
      createProductProject(directory, { ...input, requestId: randomUUID() }, access),
      code('forbidden'),
    );
    await assert.rejects(
      updateProductProject(
        directory,
        created.project.id,
        { requestId: randomUUID(), expectedRevision: 1, changes: { workingAgreement: 'Changed' } },
        access,
      ),
      code('forbidden'),
    );
  }
  await assert.rejects(
    createProductProject(
      directory,
      projectInput('Missing owner', { ownerMemberId: 'missing' }),
      admin,
    ),
    code('invalid_binding'),
  );
  await revokeTeamMember(directory, member.member.id);
  await assert.rejects(
    createProductProject(directory, { ...input, requestId: randomUUID() }, admin),
    code('invalid_binding'),
  );
  const originalReceipt = await createProductProject(directory, input, admin);
  assert.equal(originalReceipt.replayed, true);
  assert.equal(
    originalReceipt.project.owner,
    'Delivery owner',
    'history is not rewritten after revocation',
  );
  const cleared = await updateProductProject(
    directory,
    created.project.id,
    { requestId: randomUUID(), expectedRevision: 1, changes: { ownerMemberId: null } },
    admin,
  );
  assert.equal(cleared.project.ownerMemberId, null);
  assert.equal(cleared.project.owner, '');
  assert.equal((await readProductCatalog(directory, admin)).projects.length, 1);

  const localRoot = await root(t);
  await assert.rejects(
    createProductProject(
      localRoot,
      projectInput('Foreign member', { ownerMemberId: member.member.id }),
    ),
    code('invalid_binding'),
  );
});

test('project repository references and working settings reject unsafe or excessive input', async (t) => {
  const directory = await root(t);
  for (const address of [
    'https://person:password@code.example.test/repo.git',
    'https://person@code.example.test/repo.git',
    'https://code.example.test/repo.git?token=synthetic',
    'https://code.example.test/repo.git#main',
    'git:password@code.example.test:repo.git',
    'git@code.example.test:repo.git?token=synthetic',
    'file:///local/repo',
    '/local/repo',
    '../repo',
    '~/repo',
  ]) {
    await assert.rejects(
      createProductProject(
        directory,
        projectInput('Invalid repository', {
          repositories: [repository({ url: address })],
        }),
      ),
      code('invalid_request'),
      address,
    );
  }
  const repeated = repository();
  for (const fields of [
    { repositories: [repeated, repeated] },
    {
      repositories: Array.from({ length: 17 }, (_, index) =>
        repository({ name: 'Repository ' + index }),
      ),
    },
    { repositories: [repository({ name: 'x'.repeat(161) })] },
    { repositories: [repository({ description: 'x'.repeat(4097) })] },
    { repositories: [repository({ defaultBranch: 'x'.repeat(257) })] },
    { repositories: [repository({ url: 'https://code.example.test/' + 'x'.repeat(4096) })] },
    { workingAgreement: 'x'.repeat(16385) },
    { acceptanceCriteria: ['   '] },
    { acceptanceCriteria: ['Same outcome', '  Same outcome  '] },
    { acceptanceCriteria: ['x'.repeat(1025)] },
    { acceptanceCriteria: Array.from({ length: 33 }, (_, index) => 'Outcome ' + index) },
  ]) {
    await assert.rejects(
      createProductProject(directory, projectInput('Invalid settings', fields)),
      code('invalid_request'),
    );
  }
  const accepted = await createProductProject(
    directory,
    projectInput('Bounded settings', {
      repositories: Array.from({ length: 16 }, (_, index) =>
        repository({ name: 'Repository ' + index }),
      ),
      workingAgreement: 'x'.repeat(16384),
      acceptanceCriteria: Array.from({ length: 32 }, (_, index) => 'Outcome ' + index),
    }),
  );
  assert.equal(accepted.project.repositories.length, 16);
  assert.equal(accepted.project.acceptanceCriteria.length, 32);
  await assert.rejects(
    updateProductProject(directory, accepted.project.id, {
      requestId: randomUUID(),
      expectedRevision: 1,
      changes: { acceptanceCriteria: ['Duplicate', ' Duplicate '] },
    }),
    code('invalid_request'),
  );
  assert.equal((await readProductProject(directory, accepted.project.id)).revision, 1);
});

test('a revoked project owner remains recorded through editing, archiving and explicit reassignment', async (t) => {
  const { directory, admin, viewer, space } = await team(t);
  const originalOwner = await addTeamMember(directory, {
    id: 'departed-owner',
    name: 'Recorded project owner',
    role: 'contributor',
  });
  const replacement = await addTeamMember(directory, {
    id: 'replacement-owner',
    name: 'Current project owner',
    role: 'contributor',
  });
  const input = projectInput('Project lifecycle', {
    ownerMemberId: originalOwner.member.id,
    repositories: [repository()],
  });
  const created = await createProductProject(directory, input, admin);
  const archivePath = join(
    directory,
    '.clinx/product-catalog/spaces',
    space,
    'transactions',
    input.requestId + '.json',
  );
  const originalBytes = await readFile(archivePath);
  await revokeTeamMember(directory, originalOwner.member.id);
  const edited = await updateProductProject(
    directory,
    created.project.id,
    {
      requestId: randomUUID(),
      expectedRevision: 1,
      // The actual editor resends the effective owner ID with its complete fields.
      changes: {
        name: created.project.name,
        description: 'An ordinary project edit after the owner leaves.',
        ownerMemberId: originalOwner.member.id,
        owner: '',
        sourceIds: [],
        repositories: created.project.repositories,
        workingAgreement: 'Keep the original responsibility record until reassigned.',
        acceptanceCriteria: [],
      },
    },
    admin,
  );
  assert.equal(edited.project.ownerMemberId, originalOwner.member.id);
  assert.equal(edited.project.owner, originalOwner.member.name);
  assert.equal(edited.project.revision, 2);
  const archive = {
    requestId: randomUUID(),
    expectedRevision: 2,
    changes: { status: 'archived' },
  };
  const archived = await updateProductProject(directory, created.project.id, archive, admin);
  assert.equal(archived.project.status, 'archived');
  assert.equal(archived.project.ownerMemberId, originalOwner.member.id);
  assert.equal(archived.project.owner, originalOwner.member.name);
  assert.equal(
    (await updateProductProject(directory, created.project.id, archive, admin)).replayed,
    true,
  );
  const restored = await updateProductProject(
    directory,
    created.project.id,
    { requestId: randomUUID(), expectedRevision: 3, changes: { status: 'active' } },
    admin,
  );
  assert.equal(restored.project.status, 'active');
  assert.equal(restored.project.owner, originalOwner.member.name);
  await assert.rejects(
    updateProductProject(
      directory,
      created.project.id,
      { requestId: randomUUID(), expectedRevision: 4, changes: { status: 'archived' } },
      viewer,
    ),
    code('forbidden'),
  );
  const cleared = await updateProductProject(
    directory,
    created.project.id,
    {
      requestId: randomUUID(),
      expectedRevision: 4,
      changes: { ownerMemberId: null, owner: originalOwner.member.name },
    },
    admin,
  );
  assert.equal(cleared.project.ownerMemberId, null);
  assert.equal(cleared.project.owner, '');
  await assert.rejects(
    updateProductProject(
      directory,
      created.project.id,
      {
        requestId: randomUUID(),
        expectedRevision: 5,
        changes: { ownerMemberId: originalOwner.member.id },
      },
      admin,
    ),
    code('invalid_binding'),
  );
  await assert.rejects(
    createProductProject(
      directory,
      projectInput('Display name only', { owner: 'Unbound person' }),
      admin,
    ),
    code('invalid_binding'),
  );
  await assert.rejects(
    updateProductProject(
      directory,
      created.project.id,
      { requestId: randomUUID(), expectedRevision: 5, changes: { owner: 'Unbound person' } },
      admin,
    ),
    code('invalid_binding'),
  );
  const reassigned = await updateProductProject(
    directory,
    created.project.id,
    {
      requestId: randomUUID(),
      expectedRevision: 5,
      changes: { ownerMemberId: replacement.member.id, owner: 'Not an authoritative name' },
    },
    admin,
  );
  assert.equal(reassigned.project.ownerMemberId, replacement.member.id);
  assert.equal(reassigned.project.owner, replacement.member.name);
  assert.equal(reassigned.project.revision, 6);
  assert.deepEqual(await readFile(archivePath), originalBytes);
  const history = await readProductProjectHistory(directory, created.project.id, admin);
  assert.deepEqual(
    history.items.map((item) => item.revision),
    [6, 5, 4, 3, 2, 1],
  );
  for (const record of history.items.filter((item) => item.revision <= 4)) {
    assert.equal(record.ownerMemberId, originalOwner.member.id);
    assert.equal(record.owner, originalOwner.member.name);
  }
  const receipt = await inspectProductRequest(directory, archive.requestId, admin);
  assert.equal(receipt.state, 'committed');
  assert.equal(receipt.result.project.status, 'archived');
  assert.equal(receipt.result.project.owner, originalOwner.member.name);
});

test('an unpublished update with the same owner binding survives later revocation without a new request', async (t) => {
  const { directory, admin, space } = await team(t);
  const member = await addTeamMember(directory, {
    id: 'original-owner',
    name: 'Original owner',
    role: 'contributor',
  });
  const created = await createProductProject(
    directory,
    projectInput('Interrupted unchanged ownership', { ownerMemberId: member.member.id }),
    admin,
  );
  const indexPath = join(directory, '.clinx/product-catalog/spaces', space, 'index.json');
  const previousIndex = await readFile(indexPath);
  const update = {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: {
      description: 'The same explicit project update.',
      ownerMemberId: member.member.id,
      owner: '',
    },
  };
  await updateProductProject(directory, created.project.id, update, admin);
  const transactionPath = join(
    directory,
    '.clinx/product-catalog/spaces',
    space,
    'transactions',
    update.requestId + '.json',
  );
  const retained = await readFile(transactionPath);
  // Restore only this isolated fixture's previous index to model an unpublished transaction.
  await writeFile(indexPath, previousIndex, { mode: 0o600 });
  await revokeTeamMember(directory, member.member.id);
  assert.equal(
    (await inspectProductRequest(directory, update.requestId, admin)).state,
    'not_committed',
  );
  const recovered = await updateProductProject(directory, created.project.id, update, admin);
  assert.equal(recovered.project.revision, 2);
  assert.equal(recovered.project.ownerMemberId, member.member.id);
  assert.equal(recovered.project.owner, member.member.name);
  assert.equal(recovered.project.description, update.changes.description);
  assert.equal(
    (await inspectProductRequest(directory, update.requestId, admin)).state,
    'committed',
  );
  assert.deepEqual(await readFile(transactionPath), retained);
  assert.equal(
    (await updateProductProject(directory, created.project.id, update, admin)).replayed,
    true,
  );
});
test('unpublished new owner selections recheck revocation before publication', async (t) => {
  const { directory, admin, space } = await team(t);
  const input = projectInput('Pending ownership', { ownerMemberId: 'viewer' });
  await createProductProject(directory, input, admin);
  const transactionPath = join(
    directory,
    '.clinx/product-catalog/spaces',
    space,
    'transactions',
    input.requestId + '.json',
  );
  const transactionBytes = await readFile(transactionPath);
  await unlink(join(directory, '.clinx/product-catalog/spaces', space, 'index.json'));
  await revokeTeamMember(directory, 'viewer');
  await assert.rejects(createProductProject(directory, input, admin), code('invalid_binding'));
  assert.equal(
    (await inspectProductRequest(directory, input.requestId, admin)).state,
    'not_committed',
  );
  assert.deepEqual((await readProductCatalog(directory, admin)).projects, []);
  assert.deepEqual(await readFile(transactionPath), transactionBytes);

  const original = await createProductProject(
    directory,
    projectInput('Existing ownership', { ownerMemberId: 'admin' }),
    admin,
  );
  const nextOwner = await addTeamMember(directory, {
    id: 'unpublished-next-owner',
    name: 'Initially active owner',
    role: 'contributor',
  });
  const indexPath = join(directory, '.clinx/product-catalog/spaces', space, 'index.json');
  const beforeAssignment = await readFile(indexPath);
  const assignment = {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { ownerMemberId: nextOwner.member.id },
  };
  await updateProductProject(directory, original.project.id, assignment, admin);
  await writeFile(indexPath, beforeAssignment, { mode: 0o600 });
  await revokeTeamMember(directory, nextOwner.member.id);
  await assert.rejects(
    updateProductProject(directory, original.project.id, assignment, admin),
    code('invalid_binding'),
  );
  assert.equal(
    (await inspectProductRequest(directory, assignment.requestId, admin)).state,
    'not_committed',
  );
  const unchanged = await readProductProject(directory, original.project.id, admin);
  assert.equal(unchanged.revision, 1);
  assert.equal(unchanged.ownerMemberId, 'admin');
});

test('catalog starts empty without creating records and project revisions survive reopen', async (t) => {
  const directory = await root(t);
  assert.deepEqual((await readProductCatalog(directory)).projects, []);
  await assert.rejects(
    stat(join(directory, '.clinx/product-catalog/index.json')),
    (error) => error.code === 'ENOENT',
  );
  const input = projectInput('Storefront', {
    description: 'Customer experience',
    owner: 'Web team',
    sourceIds: ['main'],
    workIds: ['change'],
  });
  const first = await createProductProject(directory, input);
  assert.equal(first.replayed, false);
  assert.equal(first.project.revision, 1);
  const updated = await updateProductProject(directory, first.project.id, {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { name: 'Storefront web' },
  });
  assert.equal(updated.project.description, 'Customer experience');
  assert.equal(updated.project.owner, 'Web team');
  assert.deepEqual(updated.project.sourceIds, ['main']);
  assert.deepEqual(updated.project.workIds, ['change']);
  const replay = await createProductProject(directory, input);
  assert.equal(replay.project.id, first.project.id);
  assert.equal(replay.project.revision, 1);
  assert.equal(replay.replayed, true);
  assert.equal((await readProductProject(directory, first.project.id)).revision, 2);
  assert.equal((await readProductCatalog(directory)).projects.length, 1);
  assert.deepEqual(
    (await readProductProjectHistory(directory, first.project.id)).items.map(
      (item) => item.revision,
    ),
    [2, 1],
  );
  const receipt = await inspectProductRequest(directory, input.requestId);
  assert.equal(receipt.state, 'committed');
  assert.equal(receipt.result.project.id, first.project.id);
});

test('catalog rejects stale revisions, reused request IDs and unknown source or work identities', async (t) => {
  const directory = await root(t);
  const input = projectInput('Payments');
  const { project } = await createProductProject(directory, input);
  await assert.rejects(
    createProductProject(directory, { ...input, project: { name: 'Different' } }),
    code('request_conflict'),
  );
  await updateProductProject(directory, project.id, {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { description: 'Updated' },
  });
  await assert.rejects(
    updateProductProject(directory, project.id, {
      requestId: randomUUID(),
      expectedRevision: 1,
      changes: { name: 'Old draft' },
    }),
    code('conflict'),
  );
  await assert.rejects(
    createProductProject(directory, projectInput('Wrong source', { sourceIds: ['missing'] })),
    code('invalid_binding'),
  );
  await assert.rejects(
    createProductProject(directory, projectInput('Wrong work', { workIds: ['not-created'] })),
    code('invalid_binding'),
  );
  await assert.rejects(
    createProductProject(directory, projectInput('Local path', { sourceIds: ['/private/code'] })),
    code('invalid_request'),
  );
  assert.equal((await readProductCatalog(directory)).projects.length, 1);
});

test('resource create, edit, archive and restore retain actual content and complete version history', async (t) => {
  const directory = await root(t);
  const { project } = await createProductProject(directory, projectInput('API'));
  const input = resourceInput('Integration guide', {
    description: 'Read before using the API',
    owner: 'API team',
    projectIds: [project.id],
    content: '# Integration\n\nUse the documented endpoint.',
    url: 'https://example.test/api/guide',
  });
  const first = await createProductResource(directory, input);
  const changed = await updateProductResource(directory, first.resource.id, {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { description: 'Updated description' },
  });
  assert.equal(changed.resource.content, input.resource.content);
  assert.equal(changed.resource.url, input.resource.url);
  assert.equal(changed.resource.type, 'knowledge');
  assert.deepEqual(changed.resource.projectIds, [project.id]);
  await updateProductResource(directory, first.resource.id, {
    requestId: randomUUID(),
    expectedRevision: 2,
    changes: { status: 'archived' },
  });
  await updateProductResource(directory, first.resource.id, {
    requestId: randomUUID(),
    expectedRevision: 3,
    changes: { status: 'active', content: '# Integration\n\nUpdated contract.' },
  });
  const reopened = await readProductCatalog(directory);
  assert.equal(reopened.resources[0].revision, 4);
  assert.equal(reopened.resources[0].status, 'active');
  const history = await readProductResourceHistory(directory, first.resource.id);
  assert.deepEqual(
    history.items.map((item) => item.revision),
    [4, 3, 2, 1],
  );
  assert.equal(history.items.at(-1).content, input.resource.content);
  assert.equal((await createProductResource(directory, input)).resource.revision, 1);
  const state = await readFile(join(directory, '.clinx/product-catalog/index.json'), 'utf8');
  assert.equal(
    state.includes('Updated contract'),
    false,
    'The mutable index contains heads, not duplicated history bodies',
  );
});

test('resource validation rejects missing content, unsafe URLs, unknown projects and oversized UTF-8', async (t) => {
  const directory = await root(t);
  for (const extra of [
    { content: '', url: '' },
    { content: '', url: 'javascript:alert(1)' },
    { content: '', url: 'https://name:secret@example.test/' },
    { content: '', url: 'https://example.test/ path' },
    { content: '汉'.repeat(Math.floor(PRODUCT_RESOURCE_CONTENT_BYTES / 3) + 1) },
    { content: 'valid', unexpected: true },
  ])
    await assert.rejects(
      createProductResource(directory, resourceInput('Invalid', extra)),
      code('invalid_request'),
    );
  await assert.rejects(
    createProductResource(
      directory,
      resourceInput('Unknown scope', { projectIds: [randomUUID()] }),
    ),
    code('invalid_binding'),
  );
  const saved = await createProductResource(
    directory,
    resourceInput('Service contract', {
      type: 'service',
      content: '',
      url: 'https://example.test/service',
    }),
  );
  assert.equal(
    saved.resource.content,
    '',
    'URL references are not fetched or represented as retrieved content',
  );
  assert.equal((await readProductCatalog(directory)).resources.length, 1);
});

test('work movement uses both project revisions and publishes both ownership changes atomically', async (t) => {
  const directory = await root(t);
  const a = (await createProductProject(directory, projectInput('Web', { workIds: ['change'] })))
    .project;
  const b = (await createProductProject(directory, projectInput('Service'))).project;
  await assert.rejects(
    updateProductProject(directory, b.id, {
      requestId: randomUUID(),
      expectedRevision: 1,
      changes: { workIds: ['change'] },
    }),
    code('assignment_conflict'),
  );
  await assert.rejects(
    assignProductWork(directory, {
      requestId: randomUUID(),
      projectId: b.id,
      workId: 'change',
      expectedRevision: 1,
    }),
    code('assignment_conflict'),
  );
  const input = {
    requestId: randomUUID(),
    projectId: b.id,
    workId: 'change',
    expectedRevision: 1,
    previousProjectId: a.id,
    expectedPreviousRevision: 1,
  };
  const moved = await assignProductWork(directory, input);
  assert.deepEqual(moved.project.workIds, ['change']);
  assert.deepEqual(moved.previousProject.workIds, []);
  assert.equal(moved.project.revision, 2);
  assert.equal(moved.previousProject.revision, 2);
  assert.equal((await assignProductWork(directory, input)).replayed, true);
  const saved = await readProductCatalog(directory);
  assert.equal(saved.projects.filter((project) => project.workIds.includes('change')).length, 1);
  await updateProductProject(directory, b.id, {
    requestId: randomUUID(),
    expectedRevision: 2,
    changes: { status: 'archived' },
  });
  await assert.rejects(
    assignProductWork(directory, {
      requestId: randomUUID(),
      projectId: b.id,
      workId: 'change',
      expectedRevision: 3,
    }),
    code('conflict'),
  );
});

test('unpublished immutable transaction is not visible and the same request can recover its save', async (t) => {
  const directory = await root(t);
  const input = projectInput('Recoverable');
  const created = await createProductProject(directory, input);
  // The transaction bytes exist but the index was never published in this crash fixture.
  await unlink(join(directory, '.clinx/product-catalog/index.json'));
  assert.equal((await inspectProductRequest(directory, input.requestId)).state, 'not_committed');
  assert.deepEqual((await readProductCatalog(directory)).projects, []);
  const recovered = await createProductProject(directory, input);
  assert.equal(recovered.project.id, created.project.id);
  assert.equal((await inspectProductRequest(directory, input.requestId)).state, 'committed');
  assert.equal((await readProductCatalog(directory)).projects.length, 1);
});

test('pending update fails closed when another saved revision has replaced its base', async (t) => {
  const directory = await root(t);
  const { project } = await createProductProject(directory, projectInput('Conflict recovery'));
  const indexPath = join(directory, '.clinx/product-catalog/index.json');
  const before = await readFile(indexPath);
  const pending = {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { name: 'Unpublished choice' },
  };
  await updateProductProject(directory, project.id, pending);
  await writeFile(indexPath, before, { mode: 0o600 });
  await updateProductProject(directory, project.id, {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { name: 'Other saved choice' },
  });
  assert.equal((await inspectProductRequest(directory, pending.requestId)).state, 'not_committed');
  await assert.rejects(updateProductProject(directory, project.id, pending), code('conflict'));
  assert.equal((await readProductProject(directory, project.id)).name, 'Other saved choice');
});

test('team reads require current membership, resource authors may create, and project writes require a maintainer', async (t) => {
  const { directory, admin, viewer } = await team(t);
  const { project } = await createProductProject(
    directory,
    projectInput('Team project', { sourceIds: ['service'] }),
    admin,
  );
  const observed = await readProductCatalog(directory, viewer);
  assert.equal(observed.projects[0].id, project.id);
  assert.equal(observed.capabilities.canManage, false);
  assert.equal(observed.capabilities.canCreateResources, false);
  await assert.rejects(
    createProductResource(directory, resourceInput('Read-only resource attempt'), viewer),
    code('forbidden'),
  );
  await assert.rejects(
    createProductProject(directory, projectInput('Not a project manager'), viewer),
    code('forbidden'),
  );
  await createTeamRequirement(directory, admin.credential, {
    requestId: randomUUID(),
    requirement: {
      id: 'shared-work',
      title: 'Shared requirement',
      outcome: 'Read a result',
      acceptance: [],
    },
  });
  await assignProductWork(
    directory,
    { requestId: randomUUID(), projectId: project.id, workId: 'shared-work', expectedRevision: 1 },
    admin,
  );
  await revokeTeamMember(directory, 'admin');
  await assert.rejects(readProductCatalog(directory, admin), code('unauthorized'));
  await assert.rejects(
    updateProductProject(
      directory,
      project.id,
      { requestId: randomUUID(), expectedRevision: 2, changes: { name: 'After revocation' } },
      admin,
    ),
    code('unauthorized'),
  );
});

test('catalog route reports read-only capability and retains conflict and error status', async (t) => {
  const directory = await root(t);
  const base = { root: directory, access: local, allowWrites: false };
  const read = await handleProductCatalogRequest({
    ...base,
    method: 'GET',
    pathname: '/api/product/catalog',
  });
  assert.equal(read.body.capabilities.canManage, false);
  assert.equal(read.body.capabilities.canCreateResources, false);
  const denied = await handleProductCatalogRequest({
    ...base,
    method: 'POST',
    pathname: '/api/product/projects',
    body: projectInput('Denied'),
  });
  assert.equal(denied.status, 403);
  const created = await handleProductCatalogRequest({
    ...base,
    allowWrites: true,
    method: 'POST',
    pathname: '/api/product/projects',
    body: projectInput('Allowed'),
  });
  assert.equal(created.status, 201);
  const project = created.body.project;
  const missing = await handleProductCatalogRequest({
    ...base,
    method: 'GET',
    pathname: '/api/product/requests/' + randomUUID(),
  });
  assert.equal(missing.status, 404);
  const work = await handleProductCatalogRequest({
    ...base,
    method: 'GET',
    pathname: '/api/product/projects/' + project.id + '/work',
  });
  assert.deepEqual(work.body.workIds, []);
  assert.equal(
    await handleProductCatalogRequest({ ...base, method: 'GET', pathname: '/api/other' }),
    undefined,
  );
});

test('team HTTP catalog uses normal member credentials and rejects cross-origin or viewer project mutations', async (t) => {
  const { directory, admin, viewer } = await team(t);
  const server = await startTeamServer(directory);
  t.after(() => server.close());
  const headers = {
    Authorization: 'Bearer ' + admin.credential,
    'Content-Type': 'application/json',
  };
  const created = await fetch(server.origin + '/api/product/projects', {
    method: 'POST',
    headers,
    body: JSON.stringify(projectInput('HTTP project')),
  });
  assert.equal(created.status, 201);
  const result = await created.json();
  const read = await fetch(server.origin + '/api/product/catalog', {
    headers: { Authorization: 'Bearer ' + viewer.credential },
  });
  assert.equal(read.status, 200);
  assert.equal((await read.json()).projects[0].id, result.project.id);
  const denied = await fetch(server.origin + '/api/product/projects', {
    method: 'POST',
    headers: { ...headers, Authorization: 'Bearer ' + viewer.credential },
    body: JSON.stringify(projectInput('Denied')),
  });
  assert.equal(denied.status, 403);
  const cross = await fetch(server.origin + '/api/product/catalog', {
    headers: { ...headers, Origin: 'https://other.example.test' },
  });
  assert.equal(cross.status, 403);
});

test('catalog rejects corrupt indices and symlink catalog directories rather than treating them as empty', async (t) => {
  const directory = await root(t);
  await createProductProject(directory, projectInput('Existing'));
  const indexPath = join(directory, '.clinx/product-catalog/index.json');
  await writeFile(indexPath, '{"format":1,"broken":true}', { mode: 0o600 });
  await assert.rejects(readProductCatalog(directory), code('invalid_store'));
  const other = await root(t);
  const outside = await mkdtemp(join(tmpdir(), 'clinx-product-outside-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await mkdir(join(other, '.clinx'), { recursive: true, mode: 0o700 });
  await symlink(outside, join(other, '.clinx/product-catalog'));
  await assert.rejects(createProductProject(other, projectInput('Escaped')));
  await assert.rejects(stat(join(outside, 'index.json')), (error) => error.code === 'ENOENT');
});

test('catalog history pages stay bounded and preserve their place across later edits', async (t) => {
  const directory = await root(t);
  let project = (await createProductProject(directory, projectInput('History'))).project;
  for (let revision = 2; revision <= 4; revision++)
    project = (
      await updateProductProject(directory, project.id, {
        requestId: randomUUID(),
        expectedRevision: project.revision,
        changes: { name: 'Version ' + revision },
      })
    ).project;
  const first = await readProductProjectHistory(directory, project.id, local, { limit: 2 });
  assert.deepEqual(
    first.items.map((item) => item.revision),
    [4, 3],
  );
  assert.equal(first.nextBeforeRevision, 3);
  await updateProductProject(directory, project.id, {
    requestId: randomUUID(),
    expectedRevision: project.revision,
    changes: { name: 'New version' },
  });
  const second = await handleProductCatalogRequest({
    root: directory,
    method: 'GET',
    pathname: '/api/product/projects/' + project.id + '/history',
    searchParams: new URLSearchParams({ limit: '2', beforeRevision: '3' }),
    allowWrites: true,
  });
  assert.equal(second.status, 200);
  assert.deepEqual(
    second.body.items.map((item) => item.revision),
    [2, 1],
  );
  assert.equal(second.body.nextBeforeRevision, null);
  const bad = await handleProductCatalogRequest({
    root: directory,
    method: 'GET',
    pathname: '/api/product/projects/' + project.id + '/history',
    searchParams: new URLSearchParams('limit=2&limit=3'),
    allowWrites: true,
  });
  assert.equal(bad.status, 400);
});

test('renaming or archiving a project remains possible when a previously linked work is unavailable', async (t) => {
  const directory = await root(t);
  const initial = (
    await createProductProject(
      directory,
      projectInput('Recoverable project', { workIds: ['change'] }),
    )
  ).project;
  await unlink(join(directory, 'clinx/tasks/change/contract.json'));
  const updated = await updateProductProject(directory, initial.id, {
    requestId: randomUUID(),
    expectedRevision: initial.revision,
    changes: { name: 'Archived delivery', status: 'archived' },
  });
  assert.equal(updated.project.status, 'archived');
  assert.deepEqual(updated.project.workIds, ['change']);
  const removed = await updateProductProject(directory, initial.id, {
    requestId: randomUUID(),
    expectedRevision: updated.project.revision,
    changes: { workIds: [] },
  });
  assert.deepEqual(removed.project.workIds, []);
  await assert.rejects(
    updateProductProject(directory, initial.id, {
      requestId: randomUUID(),
      expectedRevision: removed.project.revision,
      changes: { workIds: ['change'] },
    }),
    code('invalid_binding'),
  );
});

test('product HTTP uses the official public shell while catalog bodies remain bounded', async (t) => {
  const { directory, admin } = await team(t);
  const server = await startTeamServer(directory, {
    page: { html: '<h1>Advanced</h1>', contentSecurityPolicy: "default-src 'none'" },
  });
  t.after(() => server.close());
  const page = await fetch(server.origin);
  const html = await page.text();
  assert.match(html, /data-mode="team"/);
  assert.match(html, /\/product-assets\/app\.js/);
  assert.doesNotMatch(html, /Advanced/);
  assert.equal(await (await fetch(server.origin + '/legacy')).text(), '<h1>Advanced</h1>');
  assert.equal((await fetch(server.origin + '/api/product/catalog')).status, 401);
  const result = await fetch(server.origin + '/api/product/resources', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + admin.credential, 'Content-Type': 'application/json' },
    body: JSON.stringify(resourceInput('Too much', { content: 'a'.repeat(64 * 1024) })),
  });
  assert.equal(result.status, 413);
  assert.equal((await readProductCatalog(directory, admin)).resources.length, 0);
});
test('contributors can assign their own creation and author resources without gaining project management rights', async (t) => {
  const { directory, admin } = await team(t);
  const member = await addTeamMember(directory, {
    id: 'creator',
    name: 'Creator',
    role: 'contributor',
  });
  const access = { mode: 'team', credential: member.credential, space: admin.space };
  const { project } = await createProductProject(
    directory,
    projectInput('Existing project'),
    admin,
  );
  const creation = await createTeamRequirement(directory, member.credential, {
    requestId: randomUUID(),
    requirement: {
      id: 'own-new-work',
      title: 'Own work',
      outcome: 'Complete a real requirement',
      acceptance: [],
    },
  });
  await updateProductProject(
    directory,
    project.id,
    {
      requestId: randomUUID(),
      expectedRevision: project.revision,
      changes: { description: 'A concurrent project edit must survive initial assignment.' },
    },
    admin,
  );
  const capabilities = (await readProductCatalog(directory, access)).capabilities;
  assert.equal(capabilities.canManage, false);
  assert.equal(capabilities.canAddCreatedWork, true);
  assert.equal(capabilities.canCreateResources, true);
  const input = {
    requestId: randomUUID(),
    projectId: project.id,
    workId: 'own-new-work',
    creationRequestId: creation.receipt.requestId,
  };
  const saved = await assignProductWork(directory, input, access);
  assert.deepEqual(saved.project.workIds, ['own-new-work']);
  assert.equal(
    saved.project.description,
    'A concurrent project edit must survive initial assignment.',
  );
  assert.equal(saved.project.revision, 3);
  assert.equal(saved.project.updatedBy.id, 'creator');
  assert.equal((await assignProductWork(directory, input, access)).replayed, true);
  assert.equal(
    (await inspectProductRequest(directory, input.requestId, access)).state,
    'committed',
  );
  await assert.rejects(
    updateProductProject(
      directory,
      project.id,
      {
        requestId: randomUUID(),
        expectedRevision: 3,
        changes: { name: 'Forbidden project edit' },
      },
      access,
    ),
    code('forbidden'),
  );
  const ownResource = await createProductResource(
    directory,
    resourceInput('Creator-owned guide'),
    access,
  );
  assert.equal(ownResource.resource.createdBy.id, 'creator');
  const otherResource = await createProductResource(
    directory,
    resourceInput('Maintainer-owned guide'),
    admin,
  );
  await assert.rejects(
    updateProductResource(
      directory,
      otherResource.resource.id,
      {
        requestId: randomUUID(),
        expectedRevision: otherResource.resource.revision,
        changes: { name: 'Forbidden edit to another author resource' },
      },
      access,
    ),
    code('forbidden'),
  );
  const readonly = await handleProductCatalogRequest({
    root: directory,
    access,
    allowWrites: false,
    method: 'GET',
    pathname: '/api/product/catalog',
  });
  assert.equal(readonly.body.capabilities.canAddCreatedWork, false);
});

test('initial assignment checks the authoritative creation receipt and refuses foreign or already assigned work', async (t) => {
  const { directory, admin, viewer } = await team(t);
  const member = await addTeamMember(directory, {
    id: 'creator',
    name: 'Creator',
    role: 'contributor',
  });
  const access = { mode: 'team', credential: member.credential, space: admin.space };
  const first = (await createProductProject(directory, projectInput('First'), admin)).project;
  const second = (await createProductProject(directory, projectInput('Second'), admin)).project;
  const foreign = await createTeamRequirement(directory, admin.credential, {
    requestId: randomUUID(),
    requirement: {
      id: 'foreign-work',
      title: 'Other work',
      outcome: 'Preserve ownership',
      acceptance: [],
    },
  });
  const own = await createTeamRequirement(directory, member.credential, {
    requestId: randomUUID(),
    requirement: {
      id: 'own-work',
      title: 'Owned work',
      outcome: 'Keep project meaning',
      acceptance: [],
    },
  });
  const base = {
    requestId: randomUUID(),
    projectId: first.id,
    workId: 'foreign-work',
    creationRequestId: foreign.receipt.requestId,
  };
  await assert.rejects(assignProductWork(directory, base, access), code('forbidden'));
  await assert.rejects(
    assignProductWork(directory, { ...base, workId: 'own-work' }, access),
    code('not_found'),
  );
  await assert.rejects(
    assignProductWork(
      directory,
      { ...base, workId: 'own-work', creationRequestId: own.receipt.requestId },
      viewer,
    ),
    code('forbidden'),
  );
  await assignProductWork(
    directory,
    {
      requestId: randomUUID(),
      projectId: first.id,
      workId: 'own-work',
      creationRequestId: own.receipt.requestId,
    },
    access,
  );
  await assert.rejects(
    assignProductWork(
      directory,
      {
        requestId: randomUUID(),
        projectId: second.id,
        workId: 'own-work',
        creationRequestId: own.receipt.requestId,
      },
      access,
    ),
    code('assignment_conflict'),
  );
  await assert.rejects(
    assignProductWork(
      directory,
      {
        requestId: randomUUID(),
        projectId: second.id,
        workId: 'own-work',
        expectedRevision: 1,
        previousProjectId: first.id,
        expectedPreviousRevision: 2,
      },
      access,
    ),
    code('forbidden'),
  );
  const unchanged = await readProductCatalog(directory, admin);
  assert.deepEqual(unchanged.projects.find((item) => item.id === first.id).workIds, ['own-work']);
  assert.deepEqual(unchanged.projects.find((item) => item.id === second.id).workIds, []);
});

test('initial assignment exact replay reauthorizes and never reverses a later maintainer move', async (t) => {
  const { directory, admin } = await team(t);
  const member = await addTeamMember(directory, {
    id: 'creator',
    name: 'Creator',
    role: 'contributor',
  });
  const access = { mode: 'team', credential: member.credential, space: admin.space };
  const first = (await createProductProject(directory, projectInput('Original project'), admin))
    .project;
  const second = (await createProductProject(directory, projectInput('Current project'), admin))
    .project;
  const creation = await createTeamRequirement(directory, member.credential, {
    requestId: randomUUID(),
    requirement: {
      id: 'moved-work',
      title: 'Moved work',
      outcome: 'Respect later decisions',
      acceptance: [],
    },
  });
  const input = {
    requestId: randomUUID(),
    projectId: first.id,
    workId: 'moved-work',
    creationRequestId: creation.receipt.requestId,
  };
  await assignProductWork(directory, input, access);
  await assignProductWork(
    directory,
    {
      requestId: randomUUID(),
      projectId: second.id,
      workId: 'moved-work',
      expectedRevision: 1,
      previousProjectId: first.id,
      expectedPreviousRevision: 2,
    },
    admin,
  );
  assert.equal((await assignProductWork(directory, input, access)).replayed, true);
  const current = await readProductCatalog(directory, admin);
  assert.deepEqual(current.projects.find((item) => item.id === first.id).workIds, []);
  assert.deepEqual(current.projects.find((item) => item.id === second.id).workIds, ['moved-work']);
  await assert.rejects(
    assignProductWork(directory, { ...input, projectId: second.id }, access),
    code('request_conflict'),
  );
  await revokeTeamMember(directory, 'creator');
  await assert.rejects(assignProductWork(directory, input, access), code('unauthorized'));
});

test('resource author and assigned member permissions stay resource-local and preserve revoked owner history', async (t) => {
  const { directory, admin, viewer, space } = await team(t);
  const author = await addTeamMember(directory, {
    id: 'ordinary-author',
    name: 'Ordinary resource author',
    role: 'reviewer',
  });
  const authorAccess = { mode: 'team', credential: author.credential, space };
  const named = await addTeamMember(directory, {
    id: 'resource-owner',
    name: 'Assigned maintainer',
    role: 'reviewer',
  });
  const outsider = await addTeamMember(directory, {
    id: 'unrelated-author',
    name: 'Other author',
    role: 'contributor',
  });
  const namedAccess = { mode: 'team', credential: named.credential, space };
  const outsiderAccess = { mode: 'team', credential: outsider.credential, space };
  const request = resourceInput('Published by an ordinary member', {
    ownerMemberId: named.member.id,
    tags: ['release'],
    defaultUse: 'method',
  });
  const created = await createProductResource(directory, request, authorAccess);
  assert.equal(created.resource.createdBy.id, author.member.id);
  assert.equal(created.resource.owner, named.member.name);
  assert.equal(
    (await readProductResourceDetail(directory, created.resource.id, namedAccess)).capabilities
      .canEdit,
    true,
  );
  assert.equal(
    (await readProductResourceDetail(directory, created.resource.id, outsiderAccess)).capabilities
      .canEdit,
    false,
  );
  await assert.rejects(
    updateProductResource(
      directory,
      created.resource.id,
      {
        requestId: randomUUID(),
        expectedRevision: 1,
        changes: { description: 'Unauthorized edit' },
      },
      outsiderAccess,
    ),
    code('forbidden'),
  );
  const edit = {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { description: 'Edited by the assigned member' },
  };
  const changed = await updateProductResource(directory, created.resource.id, edit, namedAccess);
  assert.equal(changed.resource.createdBy.id, author.member.id);
  assert.equal(changed.resource.updatedBy.id, named.member.id);
  assert.equal(
    (await updateProductResource(directory, created.resource.id, edit, namedAccess)).replayed,
    true,
  );
  await assert.rejects(
    updateProductResource(
      directory,
      created.resource.id,
      {
        requestId: randomUUID(),
        expectedRevision: 1,
        changes: { content: 'Stale author save' },
      },
      authorAccess,
    ),
    code('conflict'),
  );
  await assert.rejects(
    updateProductResource(
      directory,
      created.resource.id,
      {
        requestId: randomUUID(),
        expectedRevision: 2,
        changes: { createdBy: { id: 'other', name: 'Forged', role: 'maintainer' } },
      },
      authorAccess,
    ),
    code('invalid_request'),
  );
  await revokeTeamMember(directory, named.member.id);
  const preserved = await updateProductResource(
    directory,
    created.resource.id,
    {
      requestId: randomUUID(),
      expectedRevision: 2,
      changes: { ownerMemberId: named.member.id, status: 'archived' },
    },
    authorAccess,
  );
  assert.equal(preserved.resource.ownerMemberId, named.member.id);
  assert.equal(preserved.resource.owner, named.member.name);
  assert.equal(preserved.resource.createdBy.id, author.member.id);
  await assert.rejects(
    readProductResourceDetail(directory, created.resource.id, namedAccess),
    code('unauthorized'),
  );
  await assert.rejects(
    createProductResource(
      directory,
      resourceInput('Cannot assign a revoked member', {
        ownerMemberId: named.member.id,
      }),
      authorAccess,
    ),
    code('invalid_binding'),
  );
  const restored = await updateProductResource(
    directory,
    created.resource.id,
    {
      requestId: randomUUID(),
      expectedRevision: 3,
      changes: { status: 'active', ownerMemberId: null },
    },
    admin,
  );
  assert.equal(restored.resource.owner, '');
  assert.equal(restored.resource.createdBy.id, author.member.id);
  assert.equal(
    (await readProductResourceHistory(directory, created.resource.id, authorAccess)).items.at(-1)
      .owner,
    named.member.name,
  );
  await assert.rejects(
    createProductProject(directory, projectInput('Still not a project manager'), authorAccess),
    code('forbidden'),
  );
  await assert.rejects(
    createProductResource(
      directory,
      resourceInput('Cannot name a read-only maintainer', {
        ownerMemberId: 'viewer',
      }),
      authorAccess,
    ),
    code('invalid_binding'),
  );
  await assert.rejects(
    createProductResource(directory, resourceInput('Viewer remains read-only'), viewer),
    code('forbidden'),
  );
  await administerTeamMember(directory, admin.credential, 'update', author.member.id, {
    expectedCredentialVersion: author.member.credentialVersion,
    expectedUpdatedAt: author.member.updatedAt,
    role: 'viewer',
  });
  assert.equal(
    (await readProductCatalog(directory, authorAccess)).capabilities.canCreateResources,
    false,
  );
  assert.equal(
    (await readProductResourceDetail(directory, created.resource.id, authorAccess)).capabilities
      .canEdit,
    false,
  );
  await assert.rejects(
    updateProductResource(
      directory,
      created.resource.id,
      {
        requestId: randomUUID(),
        expectedRevision: 4,
        changes: { description: 'The historical author is now read-only' },
      },
      authorAccess,
    ),
    code('forbidden'),
  );
});

test('resource summaries search original body without returning it and use exact bounded continuations', async (t) => {
  const directory = await root(t);
  const project = (await createProductProject(directory, projectInput('Selected resource project')))
    .project;
  const saved = [];
  for (let index = 0; index < 55; index++) {
    saved.push(
      (
        await createProductResource(
          directory,
          resourceInput('Entry ' + index, {
            content: index === 37 ? 'needle-in-original-body' : 'Bounded original body ' + index,
            projectIds: index % 2 ? [project.id] : [],
            tags: index % 3 ? ['guide'] : ['release'],
            defaultUse: index % 2 ? 'method' : 'reference',
          }),
        )
      ).resource,
    );
  }
  const catalog = await readProductCatalog(directory);
  assert.equal(catalog.resourceCount, 55);
  assert.equal(catalog.resources.length, 50);
  assert.ok(catalog.resourcesNext);
  assert.ok(catalog.resources.every((item) => !Object.hasOwn(item, 'content') && item.hasContent));
  const ids = new Set();
  let after;
  do {
    const page = await listProductResources(directory, { limit: 10, ...(after ? { after } : {}) });
    assert.ok(page.items.length <= 10);
    assert.ok(page.scanned <= 200);
    for (const item of page.items) {
      assert.equal(ids.has(item.id), false);
      ids.add(item.id);
      assert.equal(Object.hasOwn(item, 'content'), false);
    }
    after = page.next;
  } while (after);
  assert.equal(ids.size, 55);
  const matched = await listProductResources(directory, {
    q: 'needle-in-original-body',
    limit: 20,
  });
  assert.deepEqual(
    matched.items.map((item) => item.id),
    [saved[37].id],
  );
  assert.equal(JSON.stringify(matched).includes('needle-in-original-body'), false);
  const filtered = await listProductResources(directory, {
    tag: 'release',
    use: 'method',
    project: project.id,
    limit: 50,
  });
  assert.ok(filtered.items.length);
  assert.ok(
    filtered.items.every((item) => item.tags.includes('release') && item.defaultUse === 'method'),
  );
  const common = await listProductResources(directory, { project: 'common', limit: 50 });
  assert.ok(common.items.every((item) => item.projectIds.length === 0));
  const first = await listProductResources(directory, { limit: 1 });
  await updateProductResource(directory, saved[0].id, {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { status: 'archived' },
  });
  await assert.rejects(
    listProductResources(directory, { limit: 1, after: first.next }),
    code('resource_query_changed'),
  );
  assert.equal(
    (await listProductResources(directory, { status: 'archived' })).items[0].id,
    saved[0].id,
  );
  assert.equal(
    (await listProductResources(directory, { limit: 50 })).items.some(
      (item) => item.id === saved[0].id,
    ),
    false,
  );
  const projects = await listProductProjectSummaries(directory);
  assert.deepEqual(projects.items, [{ id: project.id, name: project.name, status: 'active' }]);
  assert.equal(Object.hasOwn(projects.items[0], 'workingAgreement'), false);
});

test('resource kinds validate real consumers and reject unsupported owner, tags, and use declarations', async (t) => {
  const directory = await root(t);
  for (const extra of [
    { type: 'service', url: '' },
    { type: 'skill', skillName: null, description: 'Useful for an exact procedure.' },
    { type: 'skill', skillName: 'valid-skill', description: '' },
    { type: 'skill', skillName: 'Invalid Skill', description: 'Choose this method.' },
    { type: 'knowledge', skillName: 'hidden-skill' },
    { type: 'workspace-definition', content: '{"arbitrary":true}' },
    { content: '', url: 'https://example.test/original', defaultUse: 'requirement' },
    { content: '', url: 'https://example.test/method', defaultUse: 'method' },
    { tags: ['Guide', 'guide'] },
    { tags: Array.from({ length: 13 }, (_, index) => 'tag-' + index) },
  ])
    await assert.rejects(
      createProductResource(directory, resourceInput('Invalid consumer', extra)),
      code('invalid_request'),
    );
  await assert.rejects(
    createProductResource(
      directory,
      resourceInput('Foreign local owner', { ownerMemberId: 'someone' }),
    ),
    code('invalid_binding'),
  );
  const created = await createProductResource(
    directory,
    resourceInput('Review procedure', {
      type: 'skill',
      skillName: 'review-procedure',
      description: 'Use when reviewing an isolated change.',
      content: 'Read the agreed scope. Inspect the change. Report evidence and remaining gaps.',
      defaultUse: 'method',
      reviewDueAt: '2030-01-01T00:00:00Z',
    }),
  );
  assert.equal(
    (await readProductResource(directory, created.resource.id)).reviewDueAt,
    '2030-01-01T00:00:00Z',
  );
  const readOnly = await handleProductCatalogRequest({
    root: directory,
    method: 'GET',
    pathname: '/api/product/resources/' + created.resource.id,
    access: local,
    allowWrites: false,
  });
  assert.equal(readOnly.status, 200);
  assert.equal(readOnly.body.capabilities.canEdit, false);
  assert.equal(readOnly.body.capabilities.canExportSkill, true);
});
