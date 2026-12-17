import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  addTeamMember,
  createTeamRequirement,
  getTeamCatalogIdentity,
  getTeamIdentity,
  initTeamStore,
  revokeTeamMember,
  rotateTeamMemberCredential,
} from '../dist/team-store.js';
import {
  readProductCatalog,
  createProductProject,
  createProductResource,
  updateProductProject,
  updateProductResource,
} from '../dist/product-catalog.js';
import { startTeamServer } from '../dist/team-server.js';

// The unmarked on-disk protocol used this exact input string, before realpath normalization.
const legacySpace = (directory) =>
  createHash('sha256').update(directory).digest('hex').slice(0, 32);
const catalogDirectory = (root, space) => join(root, '.clinx', 'product-catalog', 'spaces', space);
const stateOf = async (root) => JSON.parse(await fs.readFile(join(root, 'team.json'), 'utf8'));

async function fixture(t, { legacy = false } = {}) {
  const root = await fs.mkdtemp(join(tmpdir(), 'clinx-team-namespace-'));
  const roots = [root];
  const servers = [];
  t.after(async () => {
    await Promise.all(servers.map((server) => server.close()));
    await Promise.all(roots.map((directory) => fs.rm(directory, { recursive: true, force: true })));
  });
  const workspace = await initTeamStore(root, { name: 'Synthetic namespace team' });
  assert.equal((await stateOf(root)).catalogNamespace, 'workspace-uuid-v1');
  if (legacy) {
    const state = await stateOf(root);
    delete state.catalogNamespace;
    await fs.writeFile(join(root, 'team.json'), JSON.stringify(state, null, 2) + '\n', {
      mode: 0o600,
    });
  }
  const admin = await addTeamMember(root, {
    id: 'admin',
    name: 'Fixture maintainer',
    role: 'maintainer',
  });
  const start = async (directory = root) => {
    const server = await startTeamServer(directory);
    servers.push(server);
    return server;
  };
  return { root, roots, workspace, admin, start };
}

async function request(server, credential, path, { method = 'GET', value } = {}) {
  const response = await fetch(server.origin + path, {
    method,
    signal: AbortSignal.timeout(10000),
    headers: {
      Connection: 'close',
      ...(credential ? { Authorization: 'Bearer ' + credential } : {}),
      ...(value === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(value === undefined ? {} : { body: JSON.stringify(value) }),
  });
  return { status: response.status, data: await response.json() };
}

async function read(server, credential, path) {
  const response = await request(server, credential, path);
  assert.equal(response.status, 200, JSON.stringify(response.data));
  return response.data;
}

async function snapshot(directory) {
  const files = {};
  const walk = async (relative = '') => {
    const entries = await fs.readdir(join(directory, relative), { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(relative, entry.name);
      if (entry.isDirectory()) await walk(path);
      else {
        assert.equal(entry.isFile(), true);
        files[path] = await fs.readFile(join(directory, path));
      }
    }
  };
  await walk();
  return files;
}

for (const legacy of [false, true]) {
  test(
    (legacy ? 'unmarked' : 'UUID-marked') +
      ' team state preserves its catalog protocol across reopen and member writes',
    async (t) => {
      const { root, workspace, admin, start } = await fixture(t, { legacy });
      const assertMode = async () => {
        const state = await stateOf(root);
        assert.equal(Object.hasOwn(state, 'catalogNamespace'), !legacy);
        if (!legacy) assert.equal(state.catalogNamespace, 'workspace-uuid-v1');
        for (const directory of [root, root + '/.']) {
          const access = await getTeamCatalogIdentity(directory, admin.credential);
          assert.equal(access.catalogSpace, legacy ? legacySpace(directory) : workspace.id);
          assert.deepEqual(access.identity, await getTeamIdentity(directory, admin.credential));
          assert.deepEqual(Object.keys(access.identity).sort(), ['member', 'workspace']);
        }
      };
      await assertMode();
      const before = await fs.readFile(join(root, 'team.json'));
      assert.deepEqual(await initTeamStore(root, { name: workspace.name }), workspace);
      assert.deepEqual(await fs.readFile(join(root, 'team.json')), before);
      await assertMode();
      await addTeamMember(root, { id: 'reader', name: 'Fixture reader', role: 'viewer' });
      await assertMode();
      await rotateTeamMemberCredential(root, 'reader');
      await assertMode();
      await revokeTeamMember(root, 'reader');
      await assertMode();
      const server = await start();
      const updated = await request(server, admin.credential, '/api/team/members/admin', {
        method: 'PATCH',
        value: {
          expectedCredentialVersion: admin.member.credentialVersion,
          expectedUpdatedAt: admin.member.updatedAt,
          name: 'Maintainer updated through HTTP',
        },
      });
      assert.equal(updated.status, 200, JSON.stringify(updated.data));
      assert.equal(updated.data.member.name, 'Maintainer updated through HTTP');
      await assertMode();
      await assert.rejects(getTeamCatalogIdentity(root, '0'.repeat(64)), { code: 'unauthorized' });
    },
  );
}

test('unknown catalog namespace markers fail closed without changing the store', async (t) => {
  const { root, workspace, admin } = await fixture(t);
  const state = await stateOf(root);
  for (const marker of ['workspace-uuid-v2', null, 0, { mode: 'workspace-uuid-v1' }]) {
    const bytes = Buffer.from(JSON.stringify({ ...state, catalogNamespace: marker }) + '\n');
    await fs.writeFile(join(root, 'team.json'), bytes, { mode: 0o600 });
    await assert.rejects(getTeamCatalogIdentity(root, admin.credential), { code: 'invalid_store' });
    await assert.rejects(initTeamStore(root, { name: workspace.name }), { code: 'invalid_store' });
    await assert.rejects(startTeamServer(root), { code: 'invalid_store' });
    assert.deepEqual(await fs.readFile(join(root, 'team.json')), bytes);
  }
  await assert.rejects(fs.access(join(root, '.clinx', 'product-catalog')), { code: 'ENOENT' });
});

test('an unmarked team keeps its existing HTTP catalog, history, assignments and receipts at the original path', async (t) => {
  const { root, roots, workspace, admin, start } = await fixture(t, { legacy: true });
  const access = { mode: 'team', credential: admin.credential, space: legacySpace(root) };
  for (const id of ['assigned', 'unassigned']) {
    await createTeamRequirement(root, admin.credential, {
      requestId: randomUUID(),
      requirement: {
        id,
        title: 'Requirement ' + id,
        outcome: 'Preserve membership',
        acceptance: [],
      },
    });
  }
  const projectInput = {
    requestId: randomUUID(),
    project: { name: 'Legacy project', workIds: ['assigned'] },
  };
  const project = (await createProductProject(root, projectInput, access)).project;
  const revised = (
    await updateProductProject(
      root,
      project.id,
      {
        requestId: randomUUID(),
        expectedRevision: 1,
        changes: { description: 'Existing second revision' },
      },
      access,
    )
  ).project;
  const resources = [];
  for (const type of ['knowledge', 'skill']) {
    const resource = (
      await createProductResource(
        root,
        {
          requestId: randomUUID(),
          resource: {
            type,
            name: 'Legacy ' + type,
            ...(type === 'skill'
              ? {
                  skillName: 'verify-catalog-namespace',
                  description:
                    'Use when checking whether a team restart preserves its catalog namespace.',
                }
              : {}),
            content:
              type === 'skill'
                ? 'Compare project assignments and resource history before and after restarting the team service.'
                : 'First version',
            projectIds: [project.id],
          },
        },
        access,
      )
    ).resource;
    await updateProductResource(
      root,
      resource.id,
      {
        requestId: randomUUID(),
        expectedRevision: 1,
        changes: { content: 'Existing ' + type + ' revision' },
      },
      access,
    );
    resources.push(resource.id);
  }
  // Seed a valid alternate catalog in this disposable fixture, then restore the
  // original unmarked team bytes. Production APIs must reject a foreign scope.
  const originalTeamBytes = await fs.readFile(join(root, 'team.json'));
  await fs.writeFile(
    join(root, 'team.json'),
    JSON.stringify({
      ...JSON.parse(originalTeamBytes.toString('utf8')),
      catalogNamespace: 'workspace-uuid-v1',
    }),
    { mode: 0o600 },
  );
  try {
    await createProductProject(
      root,
      { requestId: randomUUID(), project: { name: 'Unselected namespace' } },
      { ...access, space: workspace.id },
    );
  } finally {
    await fs.writeFile(join(root, 'team.json'), originalTeamBytes, { mode: 0o600 });
  }
  const selectedDirectory = catalogDirectory(root, access.space);
  const otherDirectory = catalogDirectory(root, workspace.id);
  const original = await snapshot(selectedDirectory);
  const other = await snapshot(otherDirectory);
  const stateBytes = await fs.readFile(join(root, 'team.json'));
  const server = await start();
  const catalog = await read(server, admin.credential, '/api/product/catalog');
  assert.deepEqual(catalog.projects, [revised]);
  assert.equal(catalog.resources.length, 2);
  assert.deepEqual(
    (await read(server, admin.credential, '/api/product/projects/' + project.id)).project,
    revised,
  );
  assert.deepEqual(
    (
      await read(server, admin.credential, '/api/product/projects/' + project.id + '/history')
    ).items.map((item) => item.revision),
    [2, 1],
  );
  for (const id of resources) {
    const { resource: current } = await read(
      server,
      admin.credential,
      '/api/product/resources/' + id,
    );
    assert.equal(current.revision, 2);
    assert.match(current.content, /^Existing (knowledge|skill) revision$/);
    const history = await read(
      server,
      admin.credential,
      '/api/product/resources/' + id + '/history',
    );
    assert.deepEqual(
      history.items.map((item) => item.revision),
      [2, 1],
    );
  }
  assert.deepEqual(
    (await read(server, admin.credential, '/api/team/work?project=' + project.id)).items.map(
      (item) => item.requirement.id,
    ),
    ['assigned'],
  );
  assert.deepEqual(
    (await read(server, admin.credential, '/api/team/work?project=unassigned')).items.map(
      (item) => item.requirement.id,
    ),
    ['unassigned'],
  );
  assert.deepEqual(
    await read(server, admin.credential, '/api/product/projects/' + project.id + '/work'),
    { projectId: project.id, revision: 2, workIds: ['assigned'] },
  );
  const receipt = await read(
    server,
    admin.credential,
    '/api/product/requests/' + projectInput.requestId,
  );
  assert.equal(receipt.state, 'committed');
  assert.equal(receipt.result.project.id, project.id);
  const replay = await request(server, admin.credential, '/api/product/projects', {
    method: 'POST',
    value: projectInput,
  });
  assert.equal(replay.status, 201);
  assert.equal(replay.data.replayed, true);
  assert.equal(replay.data.project.id, project.id);
  assert.deepEqual(Object.keys(await read(server, admin.credential, '/api/team/me')).sort(), [
    'member',
    'workspace',
  ]);
  assert.deepEqual(await initTeamStore(root, { name: workspace.name }), workspace);
  assert.deepEqual(await fs.readFile(join(root, 'team.json')), stateBytes);
  assert.deepEqual(await snapshot(selectedDirectory), original);
  assert.deepEqual(await snapshot(otherDirectory), other);

  const changed = await request(server, admin.credential, '/api/product/projects/' + project.id, {
    method: 'PATCH',
    value: {
      requestId: randomUUID(),
      expectedRevision: 2,
      changes: { description: 'Saved after upgrading the service' },
    },
  });
  assert.equal(changed.status, 200, JSON.stringify(changed.data));
  assert.equal(changed.data.project.revision, 3);
  assert.equal(Object.hasOwn(await stateOf(root), 'catalogNamespace'), false);
  for (const [path, bytes] of Object.entries(original)) {
    if (path !== 'index.json')
      assert.deepEqual(await fs.readFile(join(selectedDirectory, path)), bytes);
  }
  assert.deepEqual(await snapshot(otherDirectory), other);
  await server.close();
  const reopened = await start();
  assert.equal(
    (await read(reopened, admin.credential, '/api/product/projects/' + project.id)).project
      .revision,
    3,
  );
  await reopened.close();

  const restoredRoot = await fs.mkdtemp(join(tmpdir(), 'clinx-legacy-team-copy-'));
  roots.push(restoredRoot);
  await fs.cp(root, restoredRoot, { recursive: true });
  const copiedCatalog = await snapshot(join(restoredRoot, '.clinx', 'product-catalog'));
  const moved = await start(restoredRoot);
  const movedCatalog = await read(moved, admin.credential, '/api/product/catalog');
  assert.deepEqual(movedCatalog.projects, []);
  assert.deepEqual(movedCatalog.resources, []);
  assert.equal(
    (await request(moved, admin.credential, '/api/product/projects/' + project.id)).status,
    404,
  );
  assert.equal(Object.hasOwn(await stateOf(restoredRoot), 'catalogNamespace'), false);
  assert.deepEqual(await snapshot(join(restoredRoot, '.clinx', 'product-catalog')), copiedCatalog);
});

test('initializing a new team in the same directory does not adopt leftover catalog namespaces', async (t) => {
  const { root, workspace, admin, start } = await fixture(t, { legacy: true });
  const space = legacySpace(root);
  await createProductProject(
    root,
    { requestId: randomUUID(), project: { name: 'Previous team project' } },
    { mode: 'team', credential: admin.credential, space },
  );
  const previous = await snapshot(catalogDirectory(root, space));
  const staleServer = await start();
  assert.equal(
    (await read(staleServer, admin.credential, '/api/product/catalog')).projects.length,
    1,
  );
  // Only this disposable fixture is reset; retain the old catalog to test ownership.
  await fs.unlink(join(root, 'team.json'));
  await fs.rm(join(root, 'requirements'), { recursive: true });
  const replacement = await initTeamStore(root, { name: workspace.name });
  assert.notEqual(replacement.id, workspace.id);
  assert.equal((await stateOf(root)).catalogNamespace, 'workspace-uuid-v1');
  const current = await addTeamMember(root, {
    id: 'admin',
    name: 'Replacement team maintainer',
    role: 'maintainer',
  });
  const staleAccess = { mode: 'team', credential: current.credential, space };
  for (const access of [staleAccess, { ...staleAccess, space: undefined }]) {
    await assert.rejects(readProductCatalog(root, access), { code: 'forbidden' });
    await assert.rejects(
      createProductProject(
        root,
        { requestId: randomUUID(), project: { name: 'Must not write' } },
        access,
      ),
      { code: 'forbidden' },
    );
  }
  // Even an already-running HTTP server resolves the current team on each request.
  assert.deepEqual(
    (await read(staleServer, current.credential, '/api/product/catalog')).projects,
    [],
  );
  const server = await start();
  assert.equal((await request(server, admin.credential, '/api/team/me')).status, 401);
  assert.deepEqual((await read(server, current.credential, '/api/product/catalog')).projects, []);
  const saved = await request(server, current.credential, '/api/product/projects', {
    method: 'POST',
    value: { requestId: randomUUID(), project: { name: 'Replacement project' } },
  });
  assert.equal(saved.status, 201, JSON.stringify(saved.data));
  await fs.access(join(catalogDirectory(root, replacement.id), 'index.json'));
  assert.deepEqual(await snapshot(catalogDirectory(root, space)), previous);
});
