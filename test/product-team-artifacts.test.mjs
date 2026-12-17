import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { initTeamStore, addTeamMember, revokeTeamMember } from '../dist/team-store.js';
import { startTeamServer } from '../dist/team-server.js';
import {
  uploadProductTeamArtifact,
  readProductTeamArtifact,
  getProductTeamArtifactReceipt,
  PRODUCT_TEAM_ARTIFACT_BYTES,
} from '../dist/product-team-artifacts.js';
import { handleProductTeamArtifactRequest } from '../dist/product-team-artifact-routes.js';

const errorCode = (code) => (error) => error.code === code;
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function setup(t) {
  const root = await fs.mkdtemp(join(tmpdir(), 'clinx-product-team-artifacts-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await initTeamStore(root, { name: 'Artifact collaboration fixture' });
  const members = {};
  for (const role of ['maintainer', 'contributor', 'reviewer', 'viewer'])
    members[role] = await addTeamMember(root, { id: role, name: 'Fixture ' + role, role });
  return { root, members, token: members.contributor.credential };
}
const input = (bytes = Buffer.from('# Delivery\n\nReady for review.\n')) => ({
  requestId: randomUUID(),
  name: '交付说明.md',
  mediaType: 'text/markdown',
  bytes,
});

test('a replacement team cannot inherit retained artifacts from the previous team', async (t) => {
  const { root, token } = await setup(t);
  const upload = input();
  await uploadProductTeamArtifact(root, token, upload);
  const original = await initTeamStore(root, { name: 'Artifact collaboration fixture' });
  const state = await fs.readFile(join(root, 'team.json'));
  await fs.unlink(join(root, 'team.json'));
  await fs.rmdir(join(root, 'requirements'));
  await assert.rejects(initTeamStore(root, { name: 'Replacement team' }), errorCode('conflict'));
  await assert.rejects(fs.lstat(join(root, 'team.json')), { code: 'ENOENT' });
  await fs.mkdir(join(root, 'requirements'), { mode: 0o700 });
  await fs.writeFile(join(root, 'team.json'), state, { mode: 0o600 });
  assert.deepEqual(await initTeamStore(root, { name: original.name }), original);
  assert.deepEqual(
    (await readProductTeamArtifact(root, token, upload.requestId)).bytes,
    upload.bytes,
  );
});

test('a committed shared artifact survives the uploader source disappearing and exact retries', async (t) => {
  const { root, token, members } = await setup(t);
  const upload = input();
  const authorDirectory = await fs.mkdtemp(join(tmpdir(), 'clinx-artifact-author-'));
  t.after(() => fs.rm(authorDirectory, { recursive: true, force: true }));
  const source = join(authorDirectory, upload.name);
  await fs.writeFile(source, upload.bytes);
  const result = await uploadProductTeamArtifact(root, token, {
    ...upload,
    bytes: await fs.readFile(source),
  });
  await fs.rm(authorDirectory, { recursive: true, force: true });
  const reader = await readProductTeamArtifact(
    root,
    members.reviewer.credential,
    result.artifact.id,
  );
  assert.deepEqual(reader.bytes, upload.bytes);
  assert.equal(reader.artifact.sha256, sha(upload.bytes));
  assert.equal(reader.artifact.size, upload.bytes.length);
  assert.equal(reader.artifact.preview, 'text');
  assert.equal(result.replayed, false);
  assert.equal(result.artifact.id, upload.requestId);
  const replay = await uploadProductTeamArtifact(root, token, upload);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.artifact, result.artifact);
  assert.equal((await fs.readdir(join(root, '.clinx/team-artifacts/blobs'))).length, 1);
  assert.equal((await fs.readdir(join(root, '.clinx/team-artifacts/manifests'))).length, 1);
  await assert.rejects(
    uploadProductTeamArtifact(root, token, { ...upload, bytes: Buffer.from('Changed') }),
    errorCode('conflict'),
  );
  await assert.rejects(
    uploadProductTeamArtifact(root, members.maintainer.credential, upload),
    errorCode('conflict'),
  );
  await assert.rejects(
    getProductTeamArtifactReceipt(root, members.viewer.credential, upload.requestId),
    errorCode('forbidden'),
  );
  assert.equal(
    (await getProductTeamArtifactReceipt(root, members.maintainer.credential, upload.requestId))
      .state,
    'committed',
  );
});

test('prepared bytes have no visible artifact until immutable manifest commit and resume exact input', async (t) => {
  const { root, token } = await setup(t);
  const upload = input();
  const first = await uploadProductTeamArtifact(root, token, upload);
  // The same on-disk state as interruption after blob publication and before manifest publication.
  await fs.unlink(join(root, '.clinx/team-artifacts/manifests', upload.requestId + '.json'));
  assert.deepEqual(await getProductTeamArtifactReceipt(root, token, upload.requestId), {
    state: 'not_committed',
  });
  await assert.rejects(
    readProductTeamArtifact(root, token, upload.requestId),
    errorCode('not_found'),
  );
  await assert.rejects(
    uploadProductTeamArtifact(root, token, { ...upload, name: 'different.md' }),
    errorCode('conflict'),
  );
  const resumed = await uploadProductTeamArtifact(root, token, upload);
  assert.deepEqual(resumed.artifact, first.artifact);
  assert.equal(
    (await getProductTeamArtifactReceipt(root, token, upload.requestId)).state,
    'committed',
  );
});

test('roles, revocation, byte limit and non-path names apply to shared artifact upload and read', async (t) => {
  const { root, token, members } = await setup(t);
  for (const role of ['reviewer', 'viewer'])
    await assert.rejects(
      uploadProductTeamArtifact(root, members[role].credential, input()),
      errorCode('forbidden'),
    );
  await assert.rejects(
    uploadProductTeamArtifact(root, token, input(Buffer.alloc(PRODUCT_TEAM_ARTIFACT_BYTES + 1))),
    errorCode('too_large'),
  );
  for (const name of ['../secret.md', 'folder\\secret.md', 'line\nname.md'])
    await assert.rejects(
      uploadProductTeamArtifact(root, token, { ...input(), name }),
      errorCode('invalid_request'),
    );
  const saved = await uploadProductTeamArtifact(root, token, input());
  assert.ok(
    (await readProductTeamArtifact(root, members.viewer.credential, saved.artifact.id)).bytes
      .length,
  );
  await revokeTeamMember(root, 'viewer');
  await assert.rejects(
    readProductTeamArtifact(root, members.viewer.credential, saved.artifact.id),
    errorCode('unauthorized'),
  );
});

test('corrupted bytes, symlink blobs and symlink storage directories fail closed', async (t) => {
  const { root, token } = await setup(t);
  const upload = input();
  const saved = await uploadProductTeamArtifact(root, token, upload);
  const blob = join(root, '.clinx/team-artifacts/blobs', saved.artifact.sha256);
  await fs.writeFile(blob, 'corrupted');
  await assert.rejects(
    readProductTeamArtifact(root, token, saved.artifact.id),
    errorCode('invalid_store'),
  );
  await fs.unlink(blob);
  const external = join(root, 'outside-artifact.txt');
  await fs.writeFile(external, upload.bytes, { mode: 0o600 });
  await fs.symlink(external, blob);
  await assert.rejects(
    readProductTeamArtifact(root, token, saved.artifact.id),
    errorCode('invalid_store'),
  );
  await assert.rejects(uploadProductTeamArtifact(root, token, input()), errorCode('invalid_store'));
  const second = await setup(t);
  const externalDirectory = join(second.root, 'alternate');
  await fs.mkdir(externalDirectory, { mode: 0o700 });
  await fs.mkdir(join(second.root, '.clinx'), { mode: 0o700, recursive: true });
  await fs.symlink(externalDirectory, join(second.root, '.clinx/team-artifacts'));
  await assert.rejects(
    uploadProductTeamArtifact(second.root, second.token, input()),
    errorCode('invalid_store'),
  );
  assert.deepEqual(await fs.readdir(externalDirectory), []);
});

test('HTML is downloadable attachment only and server-generated metadata cannot execute supplied text', async (t) => {
  const { root, token } = await setup(t);
  const upload = {
    ...input(Buffer.from('<script>globalThis.untrusted=true</script>')),
    name: 'report.html',
    mediaType: 'text/html',
  };
  const saved = await uploadProductTeamArtifact(root, token, upload);
  assert.equal(saved.artifact.preview, 'download');
  const result = await handleProductTeamArtifactRequest({
    root,
    credential: token,
    method: 'GET',
    pathname: saved.artifact.contentHref,
  });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, upload.bytes);
  assert.equal(result.headers['Content-Type'], 'application/octet-stream');
  assert.match(result.headers['Content-Disposition'], /^attachment;/);
  assert.match(result.headers['Content-Security-Policy'], /sandbox/);
  assert.equal(result.headers['X-Content-Type-Options'], 'nosniff');
  const invalidUtf8 = await uploadProductTeamArtifact(root, token, {
    ...input(Buffer.from([0xff, 0, 0x61])),
    mediaType: 'text/plain',
  });
  assert.equal(invalidUtf8.artifact.preview, 'download');
});

function http(server, token, path, options = {}) {
  return new Promise((resolve, reject) => {
    const bytes = options.body;
    const req = request(
      {
        host: '127.0.0.1',
        port: server.port,
        method: options.method || 'GET',
        path,
        headers: {
          Host: '127.0.0.1:' + server.port,
          Origin: server.origin,
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
          ...(bytes
            ? { 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length }
            : {}),
          ...options.headers,
        },
      },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () =>
          resolve({
            status: response.statusCode,
            headers: response.headers,
            bytes: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on('error', reject);
    req.setTimeout(10000, () => req.destroy(new Error('Artifact fixture request timed out')));
    req.end(bytes);
  });
}
test('HTTP upload exceeds the normal JSON limit, supports authenticated independent readers, and limits 8 MiB', async (t) => {
  const { root, token, members } = await setup(t);
  const server = await startTeamServer(root, { port: 0 });
  t.after(() => server.close());
  const upload = input(Buffer.alloc(2 * 1024 * 1024, 65));
  const path = '/api/product/artifacts/' + upload.requestId;
  const headers = {
    'X-Clinx-File-Name': encodeURIComponent(upload.name),
    'X-Clinx-Media-Type': upload.mediaType,
  };
  const posted = await http(server, token, path, { method: 'POST', body: upload.bytes, headers });
  assert.equal(posted.status, 201, posted.bytes.toString());
  const result = JSON.parse(posted.bytes);
  assert.equal((await http(server, '', result.artifact.contentHref)).status, 401);
  const read = await http(server, members.reviewer.credential, result.artifact.contentHref);
  assert.equal(read.status, 200);
  assert.deepEqual(read.bytes, upload.bytes);
  assert.match(read.headers['content-disposition'], /^attachment;/);
  assert.equal(
    (await http(server, token, path, { method: 'POST', body: upload.bytes, headers })).status,
    200,
  );
  assert.equal(
    (
      await http(server, token, '/api/product/artifacts/' + randomUUID(), {
        method: 'POST',
        body: Buffer.from('x'),
        headers: { ...headers, 'Content-Length': PRODUCT_TEAM_ARTIFACT_BYTES + 1 },
      })
    ).status,
    413,
  );
});
