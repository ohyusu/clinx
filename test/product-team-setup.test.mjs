import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { get as httpGet } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import {
  createProductTeamRuntime,
  closeProductTeamRuntime,
  createProductTeam,
  listProductTeams,
  openProductTeam,
  previewProductTeamConnection,
  saveProductTeamConnection,
  inspectProductTeamRequest,
  cancelProductTeamRequest,
  previewProductTeamCredential,
  saveProductTeamCredential,
  handleProductTeamRequest,
} from '../dist/product-team-routes.js';
import { addTeamMember, revokeTeamMember, rotateTeamMemberCredential } from '../dist/team-store.js';
import { listTeamLocal, readTeamConnection } from '../dist/team-client.js';

const code = (value) => (error) => error.code === value;
const createInput = () => ({
  requestId: randomUUID(),
  name: 'Shared delivery',
  memberName: 'Local maintainer',
});
async function fixture(t) {
  const root = await fs.mkdtemp(join(tmpdir(), 'clinx-product-setup-'));
  const runtime = createProductTeamRuntime(root);
  t.after(async () => {
    await closeProductTeamRuntime(runtime);
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, runtime };
}
const store = (root, id) => join(root, '.clinx/product-teams/stores', id);
async function secret(root, id) {
  return (
    await fs.readFile(join(root, '.clinx/product-teams/credentials', id + '.credential'), 'utf8')
  ).trim();
}
async function cookieFor(href) {
  const result = await fetch(href, { redirect: 'manual' });
  assert.equal(result.status, 303);
  assert.equal(result.headers.get('location'), '/app#session=1');
  assert.equal(result.headers.get('referrer-policy'), 'no-referrer');
  const cookie = result.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  return cookie.split(';')[0];
}

test('teams can be created before a code workspace, retain 0755 metadata parents, and reopen the same identity', async (t) => {
  const { root, runtime } = await fixture(t);
  const metadata = join(root, '.clinx');
  await fs.mkdir(metadata);
  // Set the existing parent's mode independently of the caller's umask.
  await fs.chmod(metadata, 0o755);
  assert.deepEqual((await listProductTeams(runtime)).connections, []);
  const input = createInput();
  const created = await createProductTeam(runtime, input);
  assert.equal(created.created.connection.id, input.requestId);
  assert.equal(created.created.connection.managed, true);
  assert.equal(created.created.connection.running, true);
  assert.equal((await fs.stat(join(root, '.clinx'))).mode & 0o777, 0o755);
  assert.equal((await fs.stat(join(root, '.clinx/product-teams'))).mode & 0o777, 0o700);
  const credential = await secret(root, input.requestId);
  assert.equal(
    (await fs.stat(join(root, '.clinx/product-teams/credentials', input.requestId + '.credential')))
      .mode & 0o777,
    0o600,
  );
  assert.ok(!JSON.stringify(created).includes(credential));
  assert.ok(!JSON.stringify(created).includes('credentialFile'));
  assert.ok(!JSON.stringify(created).includes(root));
  const receipt = await inspectProductTeamRequest(runtime, input.requestId);
  assert.equal(receipt.state, 'committed');
  assert.equal(receipt.result.connection.id, input.requestId);
  const replay = await createProductTeam(runtime, input);
  assert.equal(replay.replayed, true);
  assert.equal(replay.created.workspace.id, created.created.workspace.id);
  assert.equal((await listProductTeams(runtime)).connections.length, 1);
  await assert.rejects(
    createProductTeam(runtime, { ...input, name: 'Changed request' }),
    code('request_conflict'),
  );
  const origin = created.created.connection.origin;
  await closeProductTeamRuntime(runtime);
  const reopened = createProductTeamRuntime(root);
  t.after(() => closeProductTeamRuntime(reopened));
  const opened = await openProductTeam(reopened, input.requestId);
  assert.equal(opened.connection.origin, origin);
  assert.equal(opened.connection.workspace.id, created.created.workspace.id);
  assert.equal((await fetch(origin + '/app/team')).status, 200);
  await assert.rejects(
    fs.stat(join(root, 'clinx.config.json')),
    (error) => error.code === 'ENOENT',
  );
});

test('browser handoff is single use, scoped to a team, and every cookie request rechecks current membership', async (t) => {
  const { root, runtime } = await fixture(t);
  const input = createInput();
  const created = await createProductTeam(runtime, input);
  const origin = created.created.connection.origin;
  const cookie = await cookieFor(created.open.href);
  assert.match(cookie, new RegExp('clinx_team_' + created.created.workspace.id.replace(/-/g, '')));
  assert.equal((await fetch(created.open.href, { redirect: 'manual' })).status, 401);
  const headers = { Cookie: cookie };
  assert.equal((await fetch(origin + '/api/team/me', { headers })).status, 200);
  assert.equal(
    (
      await fetch(origin + '/api/team/me', {
        headers: { ...headers, Origin: 'https://different.example.test' },
      })
    ).status,
    403,
  );
  const body = JSON.stringify({ requestId: randomUUID(), project: { name: 'Browser project' } });
  assert.equal(
    (
      await fetch(origin + '/api/product/projects', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await fetch(origin + '/api/product/projects', {
        method: 'POST',
        headers: { ...headers, Origin: origin, 'Content-Type': 'application/json' },
        body,
      })
    ).status,
    201,
  );
  const viewer = await addTeamMember(store(root, input.requestId), {
    id: 'viewer',
    name: 'Viewer',
    role: 'viewer',
  });
  const server = runtime.services.get(input.requestId);
  const viewerCookie = await cookieFor((await server.createBrowserSession(viewer.credential)).href);
  assert.equal(
    (
      await fetch(origin + '/api/product/projects', {
        method: 'POST',
        headers: { Cookie: viewerCookie, Origin: origin, 'Content-Type': 'application/json' },
        body,
      })
    ).status,
    403,
  );
  await revokeTeamMember(store(root, input.requestId), 'viewer');
  assert.equal(
    (await fetch(origin + '/api/team/me', { headers: { Cookie: viewerCookie } })).status,
    401,
  );
  const logout = await fetch(origin + '/api/team/session/logout', {
    method: 'POST',
    headers: { ...headers, Origin: origin, 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(logout.status, 200);
  assert.equal((await fetch(origin + '/api/team/me', { headers })).status, 401);
});

test('joining a team saves a recoverable private preview, verifies it again, and never returns credential material', async (t) => {
  const source = await fixture(t),
    target = await fixture(t);
  const created = await createProductTeam(source.runtime, createInput());
  const credential = await secret(source.root, created.created.connection.id);
  const input = {
    requestId: randomUUID(),
    name: 'Joined team',
    origin: created.created.connection.origin,
    credential,
    allowLoopback: true,
  };
  const preview = await previewProductTeamConnection(target.runtime, input);
  assert.equal(preview.connection.workspace.id, created.created.workspace.id);
  assert.equal((await listProductTeams(target.runtime)).connections.length, 0);
  const inspected = await inspectProductTeamRequest(target.runtime, input.requestId);
  assert.equal(inspected.state, 'previewed');
  assert.equal(inspected.expectedPreviewDigest, preview.expectedPreviewDigest);
  assert.ok(!JSON.stringify(inspected).includes(credential));
  await assert.rejects(
    saveProductTeamConnection(target.runtime, {
      requestId: input.requestId,
      expectedPreviewDigest: 'a'.repeat(64),
    }),
    code('conflict'),
  );
  const save = { requestId: input.requestId, expectedPreviewDigest: preview.expectedPreviewDigest };
  const joined = await saveProductTeamConnection(target.runtime, save);
  assert.equal(joined.connection.managed, false);
  assert.equal(joined.connection.running, null);
  assert.equal((await saveProductTeamConnection(target.runtime, save)).replayed, true);
  assert.equal(
    (await inspectProductTeamRequest(target.runtime, input.requestId)).state,
    'committed',
  );
  const open = await openProductTeam(target.runtime, input.requestId);
  const cookie = await cookieFor(open.open.href);
  assert.equal(
    (await fetch(input.origin + '/api/team/me', { headers: { Cookie: cookie } })).status,
    200,
  );
  assert.ok(!JSON.stringify(await listProductTeams(target.runtime)).includes(credential));
  await assert.rejects(
    previewProductTeamConnection(target.runtime, { ...input, name: 'Changed input' }),
    code('request_conflict'),
  );
});

test('a connection committed before a lost setup response is inspected and replayed without a second team', async (t) => {
  const { root, runtime } = await fixture(t);
  const input = createInput();
  const path = join(await fs.realpath(root), '.clinx/team-connections', input.requestId + '.json');
  const original = fs.link;
  fs.link = async (from, to) => {
    await original(from, to);
    if (to === path) throw new Error('Synthetic lost setup response');
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(createProductTeam(runtime, input), /Synthetic lost setup response/);
  } finally {
    fs.link = original;
    syncBuiltinESMExports();
  }
  const saved = await inspectProductTeamRequest(runtime, input.requestId);
  assert.equal(saved.state, 'committed');
  const replay = await createProductTeam(runtime, input);
  assert.equal(replay.replayed, true);
  assert.equal(replay.created.workspace.id, saved.result.workspace.id);
  assert.equal((await listProductTeams(runtime)).connections.length, 1);
});

test('team setup rejects arbitrary paths, unsafe parents, invalid credentials and read-only writes', async (t) => {
  const { root, runtime } = await fixture(t);
  const input = createInput();
  await assert.rejects(
    createProductTeam(runtime, { ...input, directory: '/outside' }),
    code('invalid_request'),
  );
  const result = await handleProductTeamRequest({
    runtime,
    method: 'POST',
    pathname: '/api/product/teams',
    body: input,
    allowWrites: false,
  });
  assert.equal(result.status, 403);
  await assert.rejects(
    fs.stat(join(root, '.clinx/product-teams')),
    (error) => error.code === 'ENOENT',
  );
  await assert.rejects(
    previewProductTeamConnection(runtime, {
      requestId: randomUUID(),
      name: 'Unsafe',
      origin: 'http://other.example.test',
      credential: 'a'.repeat(64),
      allowLoopback: true,
    }),
    code('invalid_request'),
  );
  await fs.mkdir(join(root, '.clinx'), { mode: 0o777 });
  await fs.chmod(join(root, '.clinx'), 0o777);
  await assert.rejects(createProductTeam(runtime, input), code('unsafe_directory'));
});

test('local team inventory does not silently truncate continuing metadata at 256 records', async (t) => {
  const { root } = await fixture(t);
  const path = '.clinx/records';
  await fs.mkdir(join(root, path), { recursive: true, mode: 0o700 });
  const expected = [];
  for (let index = 0; index < 258; index++) {
    const id = randomUUID();
    expected.push(id);
    await fs.writeFile(join(root, path, id + '.json'), '{}', { mode: 0o600 });
  }
  const listed = await listTeamLocal(root, path, async (id) => id);
  assert.equal(listed.records.length, 258);
  assert.equal(listed.truncated, false);
  assert.deepEqual(new Set(listed.records), new Set(expected));
});

test('HTTP member administration enforces maintainer authority, one-time credentials, role CAS and the last maintainer', async (t) => {
  const { root, runtime } = await fixture(t);
  const created = await createProductTeam(runtime, createInput());
  const owner = await secret(root, created.created.connection.id);
  const origin = created.created.connection.origin;
  const invoke = async (method, path, payload, token = owner) => {
    const response = await fetch(origin + '/api/team/' + path, {
      method,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    });
    return { status: response.status, value: await response.json() };
  };
  const id = randomUUID();
  const input = { id, name: 'Reviewer', role: 'viewer' };
  const added = await invoke('POST', 'members', input);
  assert.equal(added.status, 201);
  assert.match(added.value.credential, /^[a-f0-9]{64}$/);
  assert.equal((await invoke('POST', 'members', input)).status, 409);
  const listed = await invoke('GET', 'members');
  assert.ok(!JSON.stringify(listed).includes(added.value.credential));
  assert.ok(!JSON.stringify(listed).includes('credentialDigest'));
  assert.equal(
    (
      await invoke(
        'POST',
        'members',
        { id: randomUUID(), name: 'Forbidden', role: 'viewer' },
        added.value.credential,
      )
    ).status,
    403,
  );
  const edit = {
    expectedCredentialVersion: 1,
    expectedUpdatedAt: added.value.member.updatedAt,
    role: 'reviewer',
  };
  const changed = await invoke('PATCH', 'members/' + id, edit);
  assert.equal(changed.status, 200);
  assert.equal(changed.value.member.role, 'reviewer');
  assert.equal(
    (await invoke('PATCH', 'members/' + id, { ...edit, role: 'contributor' })).status,
    409,
  );
  const rotated = await invoke('POST', 'members/' + id + '/rotate', {
    expectedCredentialVersion: 1,
  });
  assert.equal(rotated.status, 200);
  assert.equal(rotated.value.member.credentialVersion, 2);
  assert.equal(
    (await invoke('POST', 'members/' + id + '/rotate', { expectedCredentialVersion: 1 })).status,
    409,
  );
  assert.equal((await invoke('GET', 'me', undefined, added.value.credential)).status, 401);
  assert.equal((await invoke('GET', 'me', undefined, rotated.value.credential)).status, 200);
  const revoked = await invoke('POST', 'members/' + id + '/revoke', {
    expectedCredentialVersion: 2,
  });
  assert.equal(revoked.status, 200);
  assert.equal(revoked.value.member.status, 'revoked');
  assert.equal((await invoke('GET', 'me', undefined, rotated.value.credential)).status, 401);
  assert.equal(
    (await invoke('POST', 'members/' + id + '/rotate', { expectedCredentialVersion: 2 })).status,
    409,
  );
  assert.equal(
    (await invoke('POST', 'members/owner/revoke', { expectedCredentialVersion: 1 })).value.error
      .code,
    'last_maintainer',
  );
  const ownerRecord = listed.value.members.find((member) => member.id === 'owner');
  assert.equal(
    (
      await invoke('PATCH', 'members/owner', {
        expectedCredentialVersion: 1,
        expectedUpdatedAt: ownerRecord.updatedAt,
        role: 'viewer',
      })
    ).value.error.code,
    'last_maintainer',
  );
});

test('a lost add-member response is confirmed by its fixed member ID and recovered only by an explicit rotation', async (t) => {
  const { root, runtime } = await fixture(t);
  const created = await createProductTeam(runtime, createInput());
  const owner = await secret(root, created.created.connection.id);
  const origin = created.created.connection.origin;
  const headers = { Authorization: 'Bearer ' + owner, 'Content-Type': 'application/json' };
  const id = randomUUID();
  const target = join(await fs.realpath(store(root, created.created.connection.id)), 'team.json');
  const original = fs.rename;
  fs.rename = async (from, to) => {
    await original(from, to);
    if (to === target) throw new Error('Synthetic lost member response');
  };
  syncBuiltinESMExports();
  try {
    const result = await fetch(origin + '/api/team/members', {
      method: 'POST',
      headers,
      body: JSON.stringify({ id, name: 'Team member', role: 'contributor' }),
    });
    assert.equal(result.status, 500);
  } finally {
    fs.rename = original;
    syncBuiltinESMExports();
  }
  const directory = await (await fetch(origin + '/api/team/members', { headers })).json();
  assert.equal(directory.members.filter((member) => member.id === id).length, 1);
  assert.equal(directory.members.find((member) => member.id === id).credentialVersion, 1);
  const rotated = await fetch(origin + '/api/team/members/' + id + '/rotate', {
    method: 'POST',
    headers,
    body: JSON.stringify({ expectedCredentialVersion: 1 }),
  });
  assert.equal(rotated.status, 200);
  const result = await rotated.json();
  assert.equal(result.member.credentialVersion, 2);
  assert.match(result.credential, /^[a-f0-9]{64}$/);
});

test('only top-level document navigation can cross sites for the public shell and one-time team handoff', async (t) => {
  const { runtime } = await fixture(t);
  const created = await createProductTeam(runtime, createInput());
  const raw = (url, headers) =>
    new Promise((resolve, reject) => {
      const request = httpGet(url, { headers }, (response) => {
        response.resume();
        response.on('end', () =>
          resolve({ status: response.statusCode, headers: response.headers }),
        );
      });
      request.on('error', reject);
    });
  const navigation = {
    'sec-fetch-site': 'cross-site',
    'sec-fetch-mode': 'navigate',
    'sec-fetch-dest': 'document',
  };
  const origin = created.created.connection.origin;
  assert.equal((await raw(origin + '/app/team', navigation)).status, 200);
  assert.equal((await raw(origin + '/app/team?tab=members', navigation)).status, 200);
  assert.equal(
    (await raw(origin + '/app/team/requirements/example?tab=results', navigation)).status,
    200,
  );
  assert.equal(
    (await raw(created.open.href, { ...navigation, 'sec-fetch-dest': 'iframe' })).status,
    403,
  );
  const opened = await raw(created.open.href, navigation);
  assert.equal(opened.status, 303);
  const cookie = opened.headers['set-cookie'][0].split(';')[0];
  assert.equal((await raw(origin + '/api/team/me', { ...navigation, cookie })).status, 403);
  assert.equal((await raw(origin + '/api/team/me', { cookie })).status, 200);
  assert.equal(
    (await raw(origin + '/api/team/me', { cookie, authorization: 'Bearer ' + 'a'.repeat(64) }))
      .status,
    401,
  );
  const another = await createProductTeam(runtime, { ...createInput(), name: 'Another team' });
  assert.equal(
    (await raw(another.created.connection.origin + '/api/team/me', { cookie })).status,
    401,
  );
});

test('a cancelled join seals even an unarrived request and permits a new explicit credential review', async (t) => {
  const source = await fixture(t),
    target = await fixture(t);
  const created = await createProductTeam(source.runtime, createInput());
  const credential = await secret(source.root, created.created.connection.id);
  const input = {
    requestId: randomUUID(),
    name: 'Recoverable join',
    origin: created.created.connection.origin,
    credential,
    allowLoopback: true,
  };
  const absentId = randomUUID();
  assert.equal(
    (await cancelProductTeamRequest(target.runtime, absentId, { operation: 'connect' })).state,
    'cancelled',
  );
  await assert.rejects(
    previewProductTeamConnection(target.runtime, { ...input, requestId: absentId }),
    code('request_cancelled'),
  );
  const failed = { ...input, credential: 'a'.repeat(64) };
  await assert.rejects(previewProductTeamConnection(target.runtime, failed));
  assert.equal(
    (await inspectProductTeamRequest(target.runtime, failed.requestId)).state,
    'not_committed',
  );
  await assert.rejects(
    previewProductTeamConnection(target.runtime, input),
    code('request_conflict'),
  );
  const cancelled = await cancelProductTeamRequest(target.runtime, input.requestId, {
    operation: 'connect',
  });
  assert.equal(cancelled.state, 'cancelled');
  assert.equal(
    (await inspectProductTeamRequest(target.runtime, input.requestId)).state,
    'cancelled',
  );
  await assert.rejects(
    previewProductTeamConnection(target.runtime, failed),
    code('request_cancelled'),
  );
  await assert.rejects(
    saveProductTeamConnection(target.runtime, {
      requestId: input.requestId,
      expectedPreviewDigest: 'b'.repeat(64),
    }),
    code('request_cancelled'),
  );
  const fresh = { ...input, requestId: randomUUID() };
  const preview = await previewProductTeamConnection(target.runtime, fresh);
  const saved = await saveProductTeamConnection(target.runtime, {
    requestId: fresh.requestId,
    expectedPreviewDigest: preview.expectedPreviewDigest,
  });
  const committed = await cancelProductTeamRequest(target.runtime, fresh.requestId, {
    operation: 'connect',
  });
  assert.equal(committed.state, 'committed');
  assert.equal(committed.result.connection.id, saved.connection.id);
  assert.equal((await listProductTeams(target.runtime)).connections.length, 1);
  await assert.rejects(
    cancelProductTeamRequest(source.runtime, created.created.connection.id, {
      operation: 'connect',
    }),
    code('request_conflict'),
  );
});

async function joinedFixture(t) {
  const source = await fixture(t),
    target = await fixture(t);
  const created = await createProductTeam(source.runtime, createInput());
  const directory = store(source.root, created.created.connection.id);
  const input = {
    requestId: randomUUID(),
    name: 'Original team connection',
    origin: created.created.connection.origin,
    credential: await secret(source.root, created.created.connection.id),
    allowLoopback: true,
  };
  const preview = await previewProductTeamConnection(target.runtime, input);
  const joined = await saveProductTeamConnection(target.runtime, {
    requestId: input.requestId,
    expectedPreviewDigest: preview.expectedPreviewDigest,
  });
  return { source, target, directory, input, joined };
}

test('rotated credentials update only the original member secret and preserve exact connection identity', async (t) => {
  const f = await joinedFixture(t);
  const before = await readTeamConnection(f.target.root, f.input.requestId);
  const bytes = await fs.readFile(
    join(f.target.root, '.clinx/team-connections', before.id + '.json'),
  );
  const rotated = await rotateTeamMemberCredential(f.directory, 'owner');
  await assert.rejects(openProductTeam(f.target.runtime, before.id));
  const requestId = randomUUID();
  const preview = await previewProductTeamCredential(f.target.runtime, before.id, {
    requestId,
    expectedConnectionDigest: before.digest,
    credential: rotated.credential,
  });
  assert.equal(preview.connection.id, before.id);
  assert.equal(preview.connection.member.id, 'owner');
  assert.equal(preview.connection.member.credentialVersion, rotated.member.credentialVersion);
  const confirmation = { requestId, expectedPreviewDigest: preview.expectedPreviewDigest };
  const saved = await saveProductTeamCredential(f.target.runtime, before.id, confirmation);
  assert.equal(saved.connection.id, before.id);
  assert.equal(saved.connection.digest, before.digest);
  assert.deepEqual(
    await fs.readFile(join(f.target.root, '.clinx/team-connections', before.id + '.json')),
    bytes,
  );
  assert.equal(await secret(f.target.root, before.id), rotated.credential);
  const result = await inspectProductTeamRequest(f.target.runtime, requestId);
  assert.equal(result.state, 'committed');
  assert.equal(result.result.connection.id, before.id);
  assert.equal(
    (await saveProductTeamCredential(f.target.runtime, before.id, confirmation)).replayed,
    true,
  );
  assert.equal(
    (
      await cancelProductTeamRequest(f.target.runtime, requestId, {
        operation: 'credentials',
        connectionId: before.id,
      })
    ).state,
    'committed',
  );
  assert.equal((await openProductTeam(f.target.runtime, before.id)).connection.id, before.id);
  assert.equal((await listProductTeams(f.target.runtime)).connections.length, 1);
  assert.ok(!JSON.stringify([preview, saved, result]).includes(rotated.credential));
  assert.ok(!JSON.stringify([preview, saved, result]).includes('credentialFile'));
});

test('wrong-member credential review and a competing local credential change never replace the original binding', async (t) => {
  const f = await joinedFixture(t);
  const record = await readTeamConnection(f.target.root, f.input.requestId);
  const other = await addTeamMember(f.directory, {
    id: 'other',
    name: 'Other member',
    role: 'contributor',
  });
  const wrongId = randomUUID();
  await assert.rejects(
    previewProductTeamCredential(f.target.runtime, record.id, {
      requestId: wrongId,
      expectedConnectionDigest: record.digest,
      credential: other.credential,
    }),
    code('identity_changed'),
  );
  assert.equal(await secret(f.target.root, record.id), f.input.credential);
  assert.equal(
    (
      await cancelProductTeamRequest(f.target.runtime, wrongId, {
        operation: 'credentials',
        connectionId: record.id,
      })
    ).state,
    'cancelled',
  );
  const rotated = await rotateTeamMemberCredential(f.directory, 'owner');
  const requestId = randomUUID();
  const preview = await previewProductTeamCredential(f.target.runtime, record.id, {
    requestId,
    expectedConnectionDigest: record.digest,
    credential: rotated.credential,
  });
  const path = join(f.target.root, '.clinx/product-teams/credentials', record.id + '.credential');
  const independent = 'c'.repeat(64);
  await fs.writeFile(path, independent + '\n');
  await assert.rejects(
    saveProductTeamCredential(f.target.runtime, record.id, {
      requestId,
      expectedPreviewDigest: preview.expectedPreviewDigest,
    }),
    code('credential_changed'),
  );
  assert.equal(await secret(f.target.root, record.id), independent);
  assert.equal((await readTeamConnection(f.target.root, record.id)).digest, record.digest);
  assert.equal((await inspectProductTeamRequest(f.target.runtime, requestId)).state, 'previewed');
});

test('credential publication without a receipt stays recoverable under the same request and cannot be cancelled as unsent', async (t) => {
  const f = await joinedFixture(t);
  const record = await readTeamConnection(f.target.root, f.input.requestId);
  const rotated = await rotateTeamMemberCredential(f.directory, 'owner');
  const requestId = randomUUID();
  const preview = await previewProductTeamCredential(f.target.runtime, record.id, {
    requestId,
    expectedConnectionDigest: record.digest,
    credential: rotated.credential,
  });
  const receiptPath = join(
    await fs.realpath(f.target.root),
    '.clinx/product-teams/requests',
    requestId + '.credentials-saved.json',
  );
  const link = fs.link;
  fs.link = async (from, to) => {
    if (to === receiptPath) throw new Error('Synthetic credential receipt interruption');
    return link(from, to);
  };
  syncBuiltinESMExports();
  const confirmation = { requestId, expectedPreviewDigest: preview.expectedPreviewDigest };
  try {
    await assert.rejects(
      saveProductTeamCredential(f.target.runtime, record.id, confirmation),
      /Synthetic credential receipt interruption/,
    );
  } finally {
    fs.link = link;
    syncBuiltinESMExports();
  }
  assert.equal(await secret(f.target.root, record.id), rotated.credential);
  const published = await fs.stat(
    join(f.target.root, '.clinx/product-teams/credentials', record.id + '.credential'),
  );
  assert.equal((await inspectProductTeamRequest(f.target.runtime, requestId)).state, 'previewed');
  await assert.rejects(
    cancelProductTeamRequest(f.target.runtime, requestId, {
      operation: 'credentials',
      connectionId: record.id,
    }),
    code('credential_unknown'),
  );
  await saveProductTeamCredential(f.target.runtime, record.id, confirmation);
  const retained = await fs.stat(
    join(f.target.root, '.clinx/product-teams/credentials', record.id + '.credential'),
  );
  assert.equal(retained.ino, published.ino);
  assert.equal((await inspectProductTeamRequest(f.target.runtime, requestId)).state, 'committed');
  assert.equal((await readTeamConnection(f.target.root, record.id)).digest, record.digest);
});

test('a later credential update cannot turn an earlier published but unreceipted attempt into a cancellation', async (t) => {
  const f = await joinedFixture(t);
  const record = await readTeamConnection(f.target.root, f.input.requestId);
  const first = await rotateTeamMemberCredential(f.directory, 'owner');
  const requestId = randomUUID();
  const preview = await previewProductTeamCredential(f.target.runtime, record.id, {
    requestId,
    expectedConnectionDigest: record.digest,
    credential: first.credential,
  });
  const receiptPath = join(
    await fs.realpath(f.target.root),
    '.clinx/product-teams/requests',
    requestId + '.credentials-saved.json',
  );
  const link = fs.link;
  fs.link = async (from, to) => {
    if (to === receiptPath) throw new Error('Synthetic first credential receipt interruption');
    return link(from, to);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(
      saveProductTeamCredential(f.target.runtime, record.id, {
        requestId,
        expectedPreviewDigest: preview.expectedPreviewDigest,
      }),
      /Synthetic first credential receipt interruption/,
    );
  } finally {
    fs.link = link;
    syncBuiltinESMExports();
  }
  assert.equal(await secret(f.target.root, record.id), first.credential);
  const later = await rotateTeamMemberCredential(f.directory, 'owner');
  const laterId = randomUUID();
  const laterPreview = await previewProductTeamCredential(f.target.runtime, record.id, {
    requestId: laterId,
    expectedConnectionDigest: record.digest,
    credential: later.credential,
  });
  await saveProductTeamCredential(f.target.runtime, record.id, {
    requestId: laterId,
    expectedPreviewDigest: laterPreview.expectedPreviewDigest,
  });
  assert.equal(await secret(f.target.root, record.id), later.credential);
  await assert.rejects(
    cancelProductTeamRequest(f.target.runtime, requestId, {
      operation: 'credentials',
      connectionId: record.id,
    }),
    code('credential_unknown'),
  );
  assert.equal((await inspectProductTeamRequest(f.target.runtime, requestId)).state, 'previewed');
  assert.equal((await inspectProductTeamRequest(f.target.runtime, laterId)).state, 'committed');
  await assert.rejects(
    fs.stat(join(f.target.root, '.clinx/product-teams/requests', requestId + '.cancelled.json')),
    (error) => error.code === 'ENOENT',
  );
  await assert.rejects(
    saveProductTeamCredential(f.target.runtime, record.id, {
      requestId,
      expectedPreviewDigest: preview.expectedPreviewDigest,
    }),
  );
  assert.equal(await secret(f.target.root, record.id), later.credential);
  assert.equal((await readTeamConnection(f.target.root, record.id)).digest, record.digest);
});
