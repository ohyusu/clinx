import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  addTeamMember,
  administerTeamMember,
  getTeamCatalogIdentity,
  getTeamIdentity,
  getTeamWorkspace,
  getTeamWorkspaceRequest,
  initTeamStore,
  revokeTeamMember,
  updateTeamWorkspace,
} from '../dist/team-store.js';
import { teamWorkspaceSchema } from '../dist/schema.js';
import { canonical, sha256 } from '../dist/files.js';
import { startTeamServer } from '../dist/team-server.js';

const errorCode = (code) => (error) => error.code === code;
const change = (expectedRevision = 1, changes = { name: 'Updated team' }) => ({
  requestId: randomUUID(),
  expectedRevision,
  changes,
});
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'clinx-team-workspace-'));
  const fixture = { root, server: null };
  t.after(async () => {
    await fixture.server?.close();
    await rm(root, { recursive: true, force: true });
  });
  fixture.workspace = await initTeamStore(root, { name: 'Original team' });
  fixture.owner = await addTeamMember(root, {
    id: 'owner',
    name: 'Fixture maintainer',
    role: 'maintainer',
  });
  return fixture;
}
const state = (fixture) => readFile(join(fixture.root, 'team.json'));

test('workspace defaults are a read view and preserve legacy identity bytes and catalog ownership', async (t) => {
  const f = await fixture(t);
  const before = await state(f);
  const identity = await getTeamIdentity(f.root, f.owner.credential);
  const identityDigest = sha256(canonical(identity.workspace));
  assert.deepEqual(Object.keys(identity.workspace).sort(), ['createdAt', 'id', 'name']);
  const parsed = teamWorkspaceSchema.parse(identity.workspace);
  assert.equal(sha256(canonical(parsed)), identityDigest);
  const settings = await getTeamWorkspace(f.root, f.owner.credential);
  assert.deepEqual(settings.workspace, {
    ...identity.workspace,
    description: '',
    workingAgreement: '',
    revision: 1,
    updatedAt: identity.workspace.createdAt,
  });
  assert.equal(settings.canManage, true);
  assert.equal(settings.member.id, 'owner');
  assert.deepEqual(await state(f), before);
  assert.equal(
    (await getTeamCatalogIdentity(f.root, f.owner.credential)).catalogSpace,
    f.workspace.id,
  );
  assert.deepEqual((await readdir(f.root)).sort(), ['.clinx', 'requirements', 'team.json']);
});

test('a workspace save persists meaningful fields without changing members, team identity or namespace', async (t) => {
  const f = await fixture(t);
  const before = JSON.parse((await state(f)).toString());
  const input = change(1, {
    name: 'Renamed team',
    description: 'Shared product delivery group.',
    workingAgreement: 'Review the selected version before accepting delivery.',
  });
  const saved = await updateTeamWorkspace(f.root, f.owner.credential, input);
  assert.equal(saved.requestId, input.requestId);
  assert.equal(saved.replayed, false);
  assert.equal(saved.workspace.revision, 2);
  assert.equal(saved.workspace.id, f.workspace.id);
  assert.equal(saved.workspace.createdAt, f.workspace.createdAt);
  for (const [key, value] of Object.entries(input.changes))
    assert.equal(saved.workspace[key], value);
  const after = JSON.parse((await state(f)).toString());
  assert.deepEqual(after.members, before.members);
  assert.equal(after.catalogNamespace, before.catalogNamespace);
  assert.equal(after.workspaceHead.requestId, input.requestId);
  assert.deepEqual((await getTeamWorkspace(f.root, f.owner.credential)).workspace, saved.workspace);
  assert.equal((await getTeamIdentity(f.root, f.owner.credential)).workspace.name, 'Renamed team');
  assert.equal(
    (await getTeamCatalogIdentity(f.root, f.owner.credential)).catalogSpace,
    f.workspace.id,
  );
  const bytes = await state(f);
  assert.deepEqual(await getTeamWorkspaceRequest(f.root, f.owner.credential, input.requestId), {
    state: 'saved',
    requestId: input.requestId,
    workspace: saved.workspace,
  });
  assert.deepEqual(await state(f), bytes, 'receipt observation must not rewrite the store');
});

test('workspace exact replay survives later revisions and never restores old settings', async (t) => {
  const f = await fixture(t);
  const firstInput = change(1, { description: 'First reviewed description' });
  const first = await updateTeamWorkspace(f.root, f.owner.credential, firstInput);
  const second = await updateTeamWorkspace(
    f.root,
    f.owner.credential,
    change(2, {
      description: 'Later reviewed description',
      workingAgreement: 'Review before merge.',
    }),
  );
  const beforeReplay = await state(f);
  const replay = await updateTeamWorkspace(f.root, f.owner.credential, firstInput);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.workspace, first.workspace);
  assert.deepEqual(await state(f), beforeReplay);
  assert.deepEqual(
    (await getTeamWorkspace(f.root, f.owner.credential)).workspace,
    second.workspace,
  );
  assert.deepEqual(
    (await getTeamWorkspaceRequest(f.root, f.owner.credential, firstInput.requestId)).workspace,
    first.workspace,
  );
  await assert.rejects(
    updateTeamWorkspace(f.root, f.owner.credential, {
      ...firstInput,
      changes: { description: 'Different payload' },
    }),
    errorCode('request_conflict'),
  );
  const other = await addTeamMember(f.root, {
    id: 'other',
    name: 'Other maintainer',
    role: 'maintainer',
  });
  await assert.rejects(
    updateTeamWorkspace(f.root, other.credential, firstInput),
    errorCode('request_conflict'),
  );
});

test('workspace stale saves, invalid fields and request identities do not overwrite current settings', async (t) => {
  const f = await fixture(t);
  await updateTeamWorkspace(f.root, f.owner.credential, change());
  const before = await state(f);
  await assert.rejects(
    updateTeamWorkspace(f.root, f.owner.credential, change(1, { name: 'Stale tab' })),
    errorCode('conflict'),
  );
  for (const input of [
    change(2, {}),
    change(2, { name: '' }),
    change(2, { description: 'x'.repeat(8193) }),
    change(2, { workingAgreement: 'x'.repeat(16385) }),
    change(2, { role: 'maintainer' }),
    change(2, { members: [] }),
    { ...change(2), requestId: 'not-a-uuid' },
  ]) {
    await assert.rejects(
      updateTeamWorkspace(f.root, f.owner.credential, input),
      errorCode('invalid_request'),
    );
  }
  assert.deepEqual(await state(f), before);
  await assert.rejects(
    getTeamWorkspaceRequest(f.root, f.owner.credential, randomUUID()),
    errorCode('not_found'),
  );
  const cleared = await updateTeamWorkspace(
    f.root,
    f.owner.credential,
    change(2, { description: '', workingAgreement: '' }),
  );
  assert.equal(cleared.workspace.description, '');
  assert.equal(cleared.workspace.workingAgreement, '');
});

test('prepared workspace request remains pending until explicit exact retry commits the atomic head', async (t) => {
  const f = await fixture(t);
  const before = await state(f);
  const input = change();
  const prepared = await updateTeamWorkspace(f.root, f.owner.credential, input);
  // Fixture-only crash boundary: the immutable prepare survived, but publication
  // of team.json did not. No earlier committed marker exists for this request.
  await writeFile(join(f.root, 'team.json'), before);
  const afterCrash = await state(f);
  const entries = await readdir(join(f.root, 'workspace-requests'));
  assert.deepEqual(entries, [input.requestId + '.json']);
  assert.deepEqual(await getTeamWorkspaceRequest(f.root, f.owner.credential, input.requestId), {
    state: 'pending',
    requestId: input.requestId,
  });
  assert.deepEqual(await state(f), afterCrash);
  assert.deepEqual(await readdir(join(f.root, 'workspace-requests')), entries);
  const resumed = await updateTeamWorkspace(f.root, f.owner.credential, input);
  assert.equal(resumed.replayed, false);
  assert.deepEqual(
    resumed.workspace,
    prepared.workspace,
    'retry retains the prepared result identity',
  );
  assert.equal(
    (await getTeamWorkspaceRequest(f.root, f.owner.credential, input.requestId)).state,
    'saved',
  );
  assert.equal((await updateTeamWorkspace(f.root, f.owner.credential, input)).replayed, true);
});

test('a prepared workspace request cannot displace a different save committed after its base', async (t) => {
  const f = await fixture(t);
  const before = await state(f);
  const pending = change(1, { name: 'Original pending name' });
  await updateTeamWorkspace(f.root, f.owner.credential, pending);
  await writeFile(join(f.root, 'team.json'), before);
  const latest = await updateTeamWorkspace(
    f.root,
    f.owner.credential,
    change(1, { name: 'A different confirmed name' }),
  );
  const committed = await state(f);
  assert.equal(
    (await getTeamWorkspaceRequest(f.root, f.owner.credential, pending.requestId)).state,
    'pending',
  );
  await assert.rejects(
    updateTeamWorkspace(f.root, f.owner.credential, pending),
    errorCode('conflict'),
  );
  assert.deepEqual(await state(f), committed);
  assert.deepEqual(
    (await getTeamWorkspace(f.root, f.owner.credential)).workspace,
    latest.workspace,
  );
});

test('workspace authority follows current team membership and preserves last-maintainer protection', async (t) => {
  const f = await fixture(t);
  for (const role of ['contributor', 'reviewer', 'viewer']) {
    const member = await addTeamMember(f.root, { id: role, name: role, role });
    const before = await state(f);
    assert.equal((await getTeamWorkspace(f.root, member.credential)).canManage, false);
    await assert.rejects(
      updateTeamWorkspace(f.root, member.credential, change()),
      errorCode('forbidden'),
    );
    assert.deepEqual(await state(f), before);
    await revokeTeamMember(f.root, role);
    await assert.rejects(getTeamWorkspace(f.root, member.credential), errorCode('unauthorized'));
  }
  await assert.rejects(
    administerTeamMember(f.root, f.owner.credential, 'revoke', 'owner', {
      expectedCredentialVersion: 1,
    }),
    errorCode('last_maintainer'),
  );
  await assert.rejects(
    administerTeamMember(f.root, f.owner.credential, 'update', 'owner', {
      expectedCredentialVersion: 1,
      expectedUpdatedAt: f.owner.member.updatedAt,
      role: 'viewer',
    }),
    errorCode('last_maintainer'),
  );
  const second = await addTeamMember(f.root, { id: 'second', name: 'Second', role: 'maintainer' });
  const savedInput = change();
  await updateTeamWorkspace(f.root, f.owner.credential, savedInput);
  await administerTeamMember(f.root, second.credential, 'update', 'owner', {
    expectedCredentialVersion: 1,
    expectedUpdatedAt: f.owner.member.updatedAt,
    role: 'viewer',
  });
  await assert.rejects(
    updateTeamWorkspace(f.root, f.owner.credential, savedInput),
    errorCode('forbidden'),
  );
  assert.equal(
    (await getTeamWorkspaceRequest(f.root, f.owner.credential, savedInput.requestId)).state,
    'saved',
  );
});

test('workspace HTTP routes authenticate, retain exact receipts and reject cross-origin mutations', async (t) => {
  const f = await fixture(t);
  const viewer = await addTeamMember(f.root, { id: 'reader', name: 'Reader', role: 'viewer' });
  f.server = await startTeamServer(f.root);
  const call = async (
    method,
    path,
    input,
    credential = f.owner.credential,
    origin = f.server.origin,
  ) => {
    const response = await fetch(f.server.origin + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + credential,
        Origin: origin,
        ...(input === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(input === undefined ? {} : { body: JSON.stringify(input) }),
      signal: AbortSignal.timeout(5000),
    });
    return { status: response.status, body: await response.json() };
  };
  assert.equal((await call('GET', '/api/team/workspace', undefined, '')).status, 401);
  const read = await call('GET', '/api/team/workspace');
  assert.equal(read.status, 200);
  assert.equal(read.body.workspace.revision, 1);
  assert.equal(read.body.canManage, true);
  const input = change(1, { name: 'HTTP team', workingAgreement: 'Review exact versions.' });
  assert.equal((await call('PATCH', '/api/team/workspace', input, viewer.credential)).status, 403);
  assert.equal(
    (
      await call(
        'PATCH',
        '/api/team/workspace',
        input,
        f.owner.credential,
        'https://unrelated.invalid',
      )
    ).status,
    403,
  );
  const saved = await call('PATCH', '/api/team/workspace', input);
  assert.equal(saved.status, 200);
  assert.equal(saved.body.requestId, input.requestId);
  assert.equal(saved.body.replayed, false);
  const receipt = await call(
    'GET',
    '/api/team/workspace/requests/' + input.requestId,
    undefined,
    viewer.credential,
  );
  assert.equal(receipt.status, 200);
  assert.equal(receipt.body.state, 'saved');
  assert.equal(receipt.body.requestId, input.requestId);
  assert.deepEqual(receipt.body.workspace, saved.body.workspace);
  assert.equal((await call('PATCH', '/api/team/workspace', input)).body.replayed, true);
  assert.equal((await call('GET', '/api/team/workspace/requests/' + randomUUID())).status, 404);
  assert.equal((await call('GET', '/api/team/workspace?ignore=1')).status, 400);
  assert.equal((await call('GET', '/api/team/me')).body.workspace.name, 'HTTP team');
  assert.equal(
    JSON.stringify(receipt.body).includes('credential'),
    false,
    'workspace receipts expose no member authentication material',
  );
});
