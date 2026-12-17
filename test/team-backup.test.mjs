import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { cli } from './helpers.mjs';
import {
  initTeamStore,
  addTeamMember,
  revokeTeamMember,
  getTeamIdentity,
  createTeamRequirement,
  reviseTeamRequirement,
  getTeamRequirement,
  getTeamRequestReceipt,
  updateTeamWorkspace,
  getTeamWorkspaceRequest,
} from '../dist/team-store.js';
import {
  createProductResource,
  readProductResourceDetail,
  readProductResourceHistory,
  inspectProductRequest,
  submitTeamResourceContribution,
  decideTeamResourceContribution,
  readTeamResourceContribution,
} from '../dist/product-catalog.js';
import {
  uploadProductTeamArtifact,
  readProductTeamArtifact,
  getProductTeamArtifactReceipt,
} from '../dist/product-team-artifacts.js';
import { createTeamBackup, verifyTeamBackup, restoreTeamBackup } from '../dist/team-backup.js';
import { startTeamServer } from '../dist/team-server.js';
import { canonical, sha256, withLock } from '../dist/files.js';

async function setup(t) {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'clinx-backup-test-')));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const root = join(parent, 'original');
  await mkdir(root, { mode: 0o700 });
  const team = await initTeamStore(root, { name: 'Original synthetic recovery team' });
  const owner = await addTeamMember(root, { id: 'owner', name: 'Maintainer', role: 'maintainer' });
  const contributor = await addTeamMember(root, {
    id: 'contributor',
    name: 'Contributor',
    role: 'contributor',
  });
  const revoked = await addTeamMember(root, {
    id: 'revoked',
    name: 'Revoked member',
    role: 'viewer',
  });
  await revokeTeamMember(root, 'revoked');
  const access = { mode: 'team', space: team.id, credential: owner.credential };
  const writer = { mode: 'team', space: team.id, credential: contributor.credential };
  return { parent, root, team, owner, contributor, revoked, access, writer };
}
const content = (title) => ({
  title,
  outcome: 'Recover the original synthetic record.',
  acceptance: ['Exact original record and revision remain available.'],
});
async function populate(f) {
  const { root, owner, contributor, access, writer, team } = f;
  const token = owner.credential;
  const settings1 = {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { name: 'Renamed synthetic team' },
  };
  const settings2 = {
    requestId: randomUUID(),
    expectedRevision: 2,
    changes: { description: 'A later reviewed description' },
  };
  await updateTeamWorkspace(root, token, settings1);
  await updateTeamWorkspace(root, token, settings2);
  const create = {
    requestId: randomUUID(),
    requirement: {
      id: 'recover-save',
      ...content('Original requirement'),
      externalRef: {
        workspaceId: 'fixture-workspace',
        taskId: 'change',
        taskDigest: 'a'.repeat(64),
      },
    },
  };
  await createTeamRequirement(root, contributor.credential, create);
  const revise = {
    requestId: randomUUID(),
    expectedRevision: 1,
    content: content('Updated requirement'),
    reason: 'Preserve the original receipt.',
  };
  await reviseTeamRequirement(root, contributor.credential, 'recover-save', revise);
  const resource = (
    await createProductResource(
      root,
      {
        requestId: randomUUID(),
        resource: {
          type: 'skill',
          name: 'Review method',
          skillName: 'review-method',
          description: 'Review exact boundaries.',
          content: 'Read [guide](references/guide.md).',
          skillFiles: [
            {
              path: 'references/guide.md',
              dataBase64: Buffer.from('Original guide.\n').toString('base64'),
            },
          ],
        },
      },
      access,
    )
  ).resource;
  const detail = await readProductResourceDetail(root, resource.id, access);
  const proposal = (summary, body) => ({
    id: randomUUID(),
    resourceId: resource.id,
    expectedRevision: detail.resource.revision,
    expectedDigest: detail.digest,
    summary,
    content: body,
  });
  const accepted = proposal(
    'Accepted suggestion',
    'Review zero and positive stock. Read [guide](references/guide.md).',
  );
  const rejected = proposal(
    'Rejected suggestion',
    'Different method. Read [guide](references/guide.md).',
  );
  const pending = proposal(
    'Still pending',
    'Another candidate. Read [guide](references/guide.md).',
  );
  const a = await submitTeamResourceContribution(root, accepted, writer);
  const b = await submitTeamResourceContribution(root, rejected, writer);
  await submitTeamResourceContribution(root, pending, writer);
  await decideTeamResourceContribution(
    root,
    resource.id,
    accepted.id,
    { decision: 'accept', proposalDigest: a.digest },
    access,
  );
  await decideTeamResourceContribution(
    root,
    resource.id,
    rejected.id,
    { decision: 'reject', proposalDigest: b.digest, reason: 'Reviewed and declined.' },
    access,
  );
  const upload = {
    requestId: randomUUID(),
    name: 'fixture.txt',
    mediaType: 'text/plain',
    bytes: Buffer.from('Exact shared artifact\n'),
  };
  const reservedUpload = {
    ...upload,
    requestId: randomUUID(),
    bytes: Buffer.from('Unconfirmed synthetic artifact\n'),
  };
  await uploadProductTeamArtifact(root, contributor.credential, upload);
  await uploadProductTeamArtifact(root, contributor.credential, reservedUpload);
  // Deliberately emulate process interruption in this isolated store only:
  // original intent/blob exists but the immutable manifest was not published.
  await unlink(join(root, '.clinx/team-artifacts/manifests', reservedUpload.requestId + '.json'));
  const indexPath = join(root, '.clinx/product-catalog/spaces', team.id, 'index.json');
  const oldIndex = await readFile(indexPath);
  const reservedCatalog = {
    requestId: randomUUID(),
    resource: {
      type: 'knowledge',
      name: 'Reserved resource',
      content: 'Unconfirmed fixture resource.',
    },
  };
  await createProductResource(root, reservedCatalog, access);
  await writeFile(indexPath, oldIndex, { mode: 0o600 });
  return {
    settings1,
    settings2,
    create,
    revise,
    resource,
    accepted,
    rejected,
    pending,
    upload,
    reservedUpload,
    reservedCatalog,
  };
}
test('real team backup preserves identity, history, exact receipts, contribution decisions, bytes and reserved outcomes in a new directory', async (t) => {
  const f = await setup(t),
    data = await populate(f);
  const { root, parent, team, owner, contributor, revoked, access } = f;
  // Explicitly exclude unrelated root and local workspace data.
  await writeFile(join(root, 'not-team-secret.txt'), 'SYNTHETIC_UNRELATED_SECRET', { mode: 0o600 });
  await mkdir(join(root, '.clinx', 'private-local'), { mode: 0o700 });
  await writeFile(join(root, '.clinx/private-local/ignored.json'), 'PRIVATE_LOCAL', {
    mode: 0o600,
  });
  const sourceState = await readFile(join(root, 'team.json'));
  const backup = await createTeamBackup(root, join(parent, 'backup'));
  assert.equal(backup.state, 'backed-up');
  assert.equal(backup.teamId, team.id);
  assert.equal(backup.audit.team.requirements, 1);
  assert.equal(backup.audit.team.receipts, 2);
  assert.equal(backup.audit.team.workspaceRequests.committed, 2);
  assert.deepEqual(backup.audit.catalog.contributions, {
    pending: 1,
    reserved: 0,
    accepted: 1,
    rejected: 1,
  });
  assert.equal(backup.audit.catalog.reserved, 1);
  assert.deepEqual(backup.audit.artifacts, { published: 1, reserved: 1, blobs: 2 });
  assert.equal(JSON.stringify(backup).includes(owner.credential), false);
  assert.deepEqual(await readFile(join(root, 'team.json')), sourceState);
  const envelope = JSON.parse(await readFile(join(backup.backup, 'manifest.json'), 'utf8'));
  assert.equal(
    envelope.manifest.files.some(
      (file) =>
        file.path.includes('not-team-secret') ||
        file.path.includes('private-local') ||
        file.path.includes('write.lock'),
    ),
    false,
  );
  const reviewed = await verifyTeamBackup(backup.backup);
  assert.equal(reviewed.digest, backup.digest);
  const restored = await restoreTeamBackup(
    backup.backup,
    join(parent, 'recovered'),
    reviewed.digest,
  );
  const dst = restored.destination;
  assert.equal(restored.teamId, team.id);
  assert.equal(restored.serverStarted, false);
  assert.deepEqual(await readFile(join(dst, 'team.json')), sourceState);
  assert.equal((await stat(dst)).mode & 0o077, 0);
  assert.equal((await stat(join(dst, 'team.json'))).mode & 0o077, 0);
  assert.equal((await getTeamIdentity(dst, owner.credential)).workspace.id, team.id);
  await assert.rejects(getTeamIdentity(dst, revoked.credential));
  assert.deepEqual(
    await getTeamRequirement(dst, owner.credential, 'recover-save'),
    await getTeamRequirement(root, owner.credential, 'recover-save'),
  );
  assert.deepEqual(
    await getTeamRequestReceipt(dst, owner.credential, 'recover-save', data.create.requestId),
    await getTeamRequestReceipt(root, owner.credential, 'recover-save', data.create.requestId),
  );
  assert.deepEqual(
    await getTeamWorkspaceRequest(dst, owner.credential, data.settings1.requestId),
    await getTeamWorkspaceRequest(root, owner.credential, data.settings1.requestId),
  );
  assert.deepEqual(
    (await readProductResourceHistory(dst, data.resource.id, access)).items.map((r) => r.revision),
    [2, 1],
  );
  for (const [proposal, state] of [
    [data.accepted, 'accepted'],
    [data.rejected, 'rejected'],
    [data.pending, 'pending'],
  ]) {
    assert.equal(
      (await readTeamResourceContribution(dst, data.resource.id, proposal.id, access)).state,
      state,
    );
  }
  assert.equal(
    (await inspectProductRequest(dst, data.reservedCatalog.requestId, access)).state,
    'not_committed',
  );
  assert.equal(
    (
      await getProductTeamArtifactReceipt(
        dst,
        contributor.credential,
        data.reservedUpload.requestId,
      )
    ).state,
    'not_committed',
  );
  assert.deepEqual(
    (await readProductTeamArtifact(dst, owner.credential, data.upload.requestId)).bytes,
    data.upload.bytes,
  );
  // A real restored service authenticates with the original credential, without
  // mutating the original source or accepting a revoked credential.
  const server = await startTeamServer(dst);
  try {
    const get = (path, credential) =>
      fetch(server.origin + path, { headers: { Authorization: 'Bearer ' + credential } });
    const response = await get('/api/product/resources/' + data.resource.id, owner.credential);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).resource.revision, 2);
    assert.equal(
      (await get('/api/product/resources/' + data.resource.id, revoked.credential)).status,
      401,
    );
  } finally {
    await server.close();
  }
  // The original reserved operations can be completed exactly once in the
  // recovery candidate, without modifying the original team.
  const replay = await createProductResource(dst, data.reservedCatalog, access);
  assert.equal(replay.resource.revision, 1);
  assert.equal((await createProductResource(dst, data.reservedCatalog, access)).replayed, true);
  const upload = await uploadProductTeamArtifact(dst, contributor.credential, data.reservedUpload);
  assert.equal(upload.artifact.id, data.reservedUpload.requestId);
  assert.equal(
    (
      await getProductTeamArtifactReceipt(
        root,
        contributor.credential,
        data.reservedUpload.requestId,
      )
    ).state,
    'not_committed',
  );
  assert.equal(
    (await inspectProductRequest(root, data.reservedCatalog.requestId, access)).state,
    'not_committed',
  );
});
test('refuses existing destinations, nested directories, symlinks, unsafe permissions and a participating active writer', async (t) => {
  const f = await setup(t),
    { root, parent } = f;
  await assert.rejects(createTeamBackup(root, join(root, 'inside')), /separate/);
  const exists = join(parent, 'existing');
  await mkdir(exists, { mode: 0o700 });
  await writeFile(join(exists, 'keep'), 'retain me');
  await assert.rejects(createTeamBackup(root, exists));
  assert.equal(await readFile(join(exists, 'keep'), 'utf8'), 'retain me');
  await withLock(root, async () => {
    await assert.rejects(createTeamBackup(root, join(parent, 'busy')), /Another clinx writer/);
  });
  await assert.rejects(stat(join(parent, 'busy')), { code: 'ENOENT' });
  const file = join(root, 'requirements', 'evil.json');
  await symlink(join(root, 'team.json'), file);
  await assert.rejects(createTeamBackup(root, join(parent, 'link')), /Links|Symlink/i);
  await unlink(file);
  await chmod(join(root, 'team.json'), 0o644);
  await assert.rejects(createTeamBackup(root, join(parent, 'unsafe')), /private/i);
  await chmod(join(root, 'team.json'), 0o600);
  const backup = await createTeamBackup(root, join(parent, 'backup'));
  await assert.rejects(restoreTeamBackup(backup.backup, exists, backup.digest));
  assert.equal(await readFile(join(exists, 'keep'), 'utf8'), 'retain me');
  await assert.rejects(
    restoreTeamBackup(backup.backup, join(parent, 'wrong'), '0'.repeat(64)),
    /manifest digest/,
  );
  await assert.rejects(stat(join(parent, 'wrong')), { code: 'ENOENT' });
});
test('byte corruption, missing files, incomplete publication, unexpected payload and rehashed semantically broken catalog are refused', async (t) => {
  const f = await setup(t),
    { root, parent, access, team } = f;
  const made = await createProductResource(
    root,
    {
      requestId: randomUUID(),
      resource: { type: 'knowledge', name: 'Original', content: 'Original fixture' },
    },
    access,
  );
  const backup = await createTeamBackup(root, join(parent, 'backup'));
  const file = join(backup.backup, 'data/team.json'),
    original = await readFile(file);
  await writeFile(file, Buffer.concat([original, Buffer.from(' ')]), { mode: 0o600 });
  await assert.rejects(verifyTeamBackup(backup.backup), /inventory/);
  await writeFile(file, original, { mode: 0o600 });
  await writeFile(join(backup.backup, 'data/extra'), 'unreviewed', { mode: 0o600 });
  await assert.rejects(verifyTeamBackup(backup.backup), /Unexpected file/);
  await unlink(join(backup.backup, 'data/extra'));
  const m = join(backup.backup, 'manifest.json'),
    envelope = JSON.parse(await readFile(m, 'utf8'));
  const indexPath = '.clinx/product-catalog/spaces/' + team.id + '/index.json';
  const path = join(backup.backup, 'data', indexPath);
  const index = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(index.resources[0].id, made.resource.id);
  index.resources[0].requestId = randomUUID();
  const bytes = Buffer.from(JSON.stringify(index));
  await writeFile(path, bytes, { mode: 0o600 });
  // Even if the inventory is recomputed, a missing committed history link is
  // still detected by the owning catalog's audit.
  const entry = envelope.manifest.files.find((x) => x.path === indexPath);
  envelope.manifest.totalBytes += bytes.length - entry.size;
  entry.size = bytes.length;
  entry.sha256 = sha256(bytes);
  envelope.digest = sha256(canonical(envelope.manifest));
  await writeFile(m, JSON.stringify(envelope), { mode: 0o600 });
  await assert.rejects(verifyTeamBackup(backup.backup), /missing revision/);
  const incomplete = join(parent, 'incomplete');
  await mkdir(incomplete, { mode: 0o700 });
  await mkdir(join(incomplete, 'data'), { mode: 0o700 });
  await assert.rejects(verifyTeamBackup(incomplete), /incomplete/);
});
test('backup rejects a legacy path-derived team identity rather than silently changing namespace', async (t) => {
  const f = await setup(t),
    file = join(f.root, 'team.json'),
    state = JSON.parse(await readFile(file, 'utf8'));
  delete state.catalogNamespace;
  await writeFile(file, JSON.stringify(state), { mode: 0o600 });
  await assert.rejects(createTeamBackup(f.root, join(f.parent, 'legacy')), /legacy path-derived/);
  await assert.rejects(stat(join(f.parent, 'legacy')), { code: 'ENOENT' });
});
test('CLI command surfaces require exact reviewed restore consent and do not print credential data', async (t) => {
  const f = await setup(t),
    backup = join(f.parent, 'backup'),
    dst = join(f.parent, 'recovery');
  const made = cli(f.root, 'team', 'backup', '--to', backup);
  assert.equal(made.status, 0, made.err);
  assert.equal(made.out.teamId, f.team.id);
  const reviewed = cli(backup, 'team', 'backup-verify');
  assert.equal(reviewed.status, 0, reviewed.err);
  assert.equal(reviewed.out.digest, made.out.digest);
  assert.equal(cli(backup, 'team', 'backup-restore', '--to', dst).status, 3);
  const restored = cli(
    backup,
    'team',
    'backup-restore',
    '--to',
    dst,
    '--apply',
    '--digest',
    reviewed.out.digest,
  );
  assert.equal(restored.status, 0, restored.err);
  assert.equal(restored.out.state, 'restored');
  assert.equal(JSON.stringify(restored.out).includes(f.owner.credential), false);
  assert.equal((await getTeamIdentity(dst, f.owner.credential)).workspace.id, f.team.id);
});

test('missing older workspace commit evidence and corrupted artifact content cannot become a valid backup', async (t) => {
  const f = await setup(t),
    data = await populate(f);
  const marker = join(f.root, 'workspace-requests', data.settings1.requestId + '.committed.json'),
    bytes = await readFile(marker);
  await unlink(marker);
  await assert.rejects(createTeamBackup(f.root, join(f.parent, 'missing-marker')));
  await assert.rejects(stat(join(f.parent, 'missing-marker')), { code: 'ENOENT' });
  await writeFile(marker, bytes, { mode: 0o600 });
  const blob = join(f.root, '.clinx/team-artifacts/blobs', sha256(data.upload.bytes));
  await writeFile(blob, Buffer.from('Changed shared bytes'), { mode: 0o600 });
  await assert.rejects(createTeamBackup(f.root, join(f.parent, 'corrupt-artifact')));
  await assert.rejects(stat(join(f.parent, 'corrupt-artifact')), { code: 'ENOENT' });
});

test('segmented requirement history and every original receipt survive portable recovery', async (t) => {
  const f = await setup(t);
  const credential = f.contributor.credential;
  const input = {
    requestId: randomUUID(),
    requirement: {
      id: 'long-history',
      ...content('First requirement'),
      externalRef: {
        workspaceId: 'fixture-workspace',
        taskId: 'change',
        taskDigest: 'a'.repeat(64),
      },
    },
  };
  await createTeamRequirement(f.root, credential, input);
  // Repeated real revisions with large, valid outcome text force the actual
  // owner to transition to its segmented history format.
  let revision = 1,
    last;
  for (let i = 0; i < 100; i++) {
    last = {
      requestId: randomUUID(),
      expectedRevision: revision,
      content: {
        ...content('Revision ' + i),
        outcome: 'Actual synthetic requirement ' + i + ' ' + 'Boundary detail '.repeat(230),
      },
      reason: 'Reviewed change ' + i,
    };
    await reviseTeamRequirement(f.root, credential, 'long-history', last);
    revision++;
  }
  const head = JSON.parse(await readFile(join(f.root, 'requirements/long-history.json'), 'utf8'));
  assert.equal(head.format, 2);
  const backup = await createTeamBackup(f.root, join(f.parent, 'segmented-backup'));
  assert.equal(backup.audit.team.receipts, revision);
  const recovered = await restoreTeamBackup(
    backup.backup,
    join(f.parent, 'segmented-restored'),
    backup.digest,
  );
  assert.deepEqual(
    await getTeamRequestReceipt(recovered.destination, credential, 'long-history', input.requestId),
    await getTeamRequestReceipt(f.root, credential, 'long-history', input.requestId),
  );
  assert.deepEqual(
    await getTeamRequestReceipt(recovered.destination, credential, 'long-history', last.requestId),
    await getTeamRequestReceipt(f.root, credential, 'long-history', last.requestId),
  );
  assert.equal(
    (await getTeamRequirement(recovered.destination, credential, 'long-history')).requirement
      .revision,
    revision,
  );
});
