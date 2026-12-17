import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fsPromises, {
  chmod,
  mkdtemp,
  lstat,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fixture, cli } from './helpers.mjs';
import {
  createProductProject,
  updateProductProject,
  createProductResource,
  updateProductResource,
  readProductCatalog,
  readProductProject,
  readProductProjectHistory,
  readProductResourceHistory,
  inspectProductRequest,
  assignProductWork,
  previewLocalCatalogMigration,
  applyLocalCatalogMigration,
} from '../dist/product-catalog.js';
import {
  catalogAuthority,
  localCatalogSqlite,
  sqliteCatalogIndex,
  sqliteCatalogRequest,
} from '../dist/product-catalog-storage.js';
import { handleProductCatalogRequest } from '../dist/product-catalog-routes.js';
import { initTeamStore, addTeamMember } from '../dist/team-store.js';

const code = (value) => (error) => error.code === value;
const project = (name, extra = {}) => ({ requestId: randomUUID(), project: { name, ...extra } });
const resource = (name, extra = {}) => ({
  requestId: randomUUID(),
  resource: { type: 'knowledge', name, content: 'Original reusable material.', ...extra },
});
async function setup(t, empty = false) {
  const root = await realpath(
    empty ? await mkdtemp(join(tmpdir(), 'clinx-catalog-team-')) : await fixture(),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const catalog = join(root, '.clinx/product-catalog');
  return {
    root,
    catalog,
    index: join(catalog, 'index.json'),
    transactions: join(catalog, 'transactions'),
    marker: join(catalog, 'sqlite-migration.json'),
    database: join(catalog, 'sqlite/catalog.sqlite'),
  };
}
async function fileSnapshot(f) {
  return {
    index: await readFile(f.index),
    requests: Object.fromEntries(
      await Promise.all(
        (await readdir(f.transactions))
          .sort()
          .map(async (name) => [name, await readFile(join(f.transactions, name))]),
      ),
    ),
  };
}
async function migrate(f) {
  const preview = await previewLocalCatalogMigration(f.root);
  assert.equal(preview.state, 'files');
  assert.equal(preview.applied, false);
  const applied = await applyLocalCatalogMigration(f.root, preview.migrationDigest);
  assert.deepEqual(applied, {
    state: 'sqlite',
    migrationDigest: preview.migrationDigest,
    applied: true,
    replayed: false,
  });
  return preview;
}

test('explicit migration preserves exact history, pending requests, CLI and the product route write authority', async (t) => {
  const f = await setup(t);
  const aInput = project('Original project', { workIds: ['change'] });
  const a = (await createProductProject(f.root, aInput)).project;
  const b = (await createProductProject(f.root, project('Destination project'))).project;
  const initial = resource('Original knowledge', { projectIds: [a.id] });
  const r = (await createProductResource(f.root, initial)).resource;
  await updateProductResource(f.root, r.id, {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { content: 'Second revision.' },
  });
  const before = await readFile(f.index);
  const pending = {
    requestId: randomUUID(),
    expectedRevision: 2,
    changes: { content: 'Pending third revision.' },
  };
  await updateProductResource(f.root, r.id, pending);
  await writeFile(f.index, before);
  assert.equal((await inspectProductRequest(f.root, pending.requestId)).state, 'not_committed');
  const original = await fileSnapshot(f);
  const oldCatalog = await readProductCatalog(f.root);
  const oldHistory = await readProductResourceHistory(f.root, r.id);
  const contract = await readFile(join(f.root, 'clinx/tasks/change/contract.json'));
  const preview = cli(f.root, 'resource', 'catalog-migrate');
  assert.equal(preview.status, 0, preview.err);
  assert.equal(preview.out.summary.committed, 4);
  assert.equal(preview.out.summary.reserved, 1);
  assert.deepEqual(await fileSnapshot(f), original);
  await assert.rejects(lstat(f.marker), { code: 'ENOENT' });
  const applied = cli(
    f.root,
    'resource',
    'catalog-migrate',
    '--apply',
    '--digest',
    preview.out.migrationDigest,
  );
  assert.equal(applied.status, 0, applied.err);
  assert.equal(applied.out.state, 'sqlite');
  assert.deepEqual(await readProductCatalog(f.root), oldCatalog);
  assert.deepEqual(await readProductResourceHistory(f.root, r.id), oldHistory);
  const selected = await localCatalogSqlite(f.root, '.clinx/product-catalog');
  assert.ok(selected);
  assert.deepEqual(await sqliteCatalogIndex(selected), original.index);
  for (const [name, bytes] of Object.entries(original.requests))
    assert.deepEqual(await sqliteCatalogRequest(selected, name.slice(0, -5)), bytes);
  assert.equal((await createProductProject(f.root, aInput)).replayed, true);
  assert.equal((await inspectProductRequest(f.root, pending.requestId)).state, 'not_committed');
  const recovered = await updateProductResource(f.root, r.id, pending);
  assert.equal(recovered.resource.revision, 3);
  assert.equal((await updateProductResource(f.root, r.id, pending)).replayed, true);
  const moved = await assignProductWork(f.root, {
    requestId: randomUUID(),
    workId: 'change',
    projectId: b.id,
    expectedRevision: b.revision,
    previousProjectId: a.id,
    expectedPreviousRevision: a.revision,
  });
  assert.deepEqual(moved.project.workIds, ['change']);
  assert.deepEqual(moved.previousProject.workIds, []);
  assert.deepEqual(
    (await readProductProjectHistory(f.root, a.id)).items.map((x) => x.revision),
    [2, 1],
  );
  const request = resource('New post-migration knowledge');
  const route = await handleProductCatalogRequest({
    root: f.root,
    method: 'POST',
    pathname: '/api/product/resources',
    body: request,
    allowWrites: true,
  });
  assert.equal(route.status, 201);
  const receipt = await handleProductCatalogRequest({
    root: f.root,
    method: 'GET',
    pathname: '/api/product/requests/' + request.requestId,
    allowWrites: false,
  });
  assert.equal(receipt.body.state, 'committed');
  assert.equal(receipt.body.result.resource.id, route.body.resource.id);
  assert.equal(
    cli(f.root, 'resource', 'search', 'post-migration').out.resources[0].id,
    route.body.resource.id,
  );
  assert.deepEqual(await fileSnapshot(f), original, 'new writes never modify or add archived JSON');
  assert.deepEqual(await readFile(join(f.root, 'clinx/tasks/change/contract.json')), contract);
  // Explicitly corrupt only an owned fixture's old JSON. The new authority must not read it.
  await writeFile(f.index, 'not a current catalog');
  assert.equal((await readProductCatalog(f.root)).resources.length, 2);
  const retry = await applyLocalCatalogMigration(f.root, preview.out.migrationDigest);
  assert.equal(retry.replayed, true);
  assert.equal((await lstat(f.database)).mode & 0o077, 0);
});

test('preview is read-only and stale/corrupt original history refuses activation', async (t) => {
  const f = await setup(t);
  const empty = await previewLocalCatalogMigration(f.root);
  assert.equal(empty.summary.committed, 0);
  await assert.rejects(lstat(f.catalog), { code: 'ENOENT' });
  const input = project('New after preview');
  await createProductProject(f.root, input);
  await assert.rejects(applyLocalCatalogMigration(f.root, empty.migrationDigest), code('conflict'));
  await assert.rejects(lstat(f.marker), { code: 'ENOENT' });
  await unlink(join(f.transactions, input.requestId + '.json'));
  await assert.rejects(previewLocalCatalogMigration(f.root), code('invalid_store'));
  await assert.rejects(lstat(f.marker), { code: 'ENOENT' });
});

test('interrupted activation is fenced and resumes only the original audited stage', async (t) => {
  const f = await setup(t);
  const a = await createProductProject(f.root, project('Original'));
  const original = await fileSnapshot(f);
  const preview = await previewLocalCatalogMigration(f.root);
  // Interrupt the actual activation after its immutable marker was published.
  const originalRename = fsPromises.rename;
  let interrupted = false;
  fsPromises.rename = async (from, to) => {
    if (
      String(from).startsWith(join(f.catalog, '.sqlite-stage-')) &&
      to === join(f.catalog, 'sqlite')
    ) {
      interrupted = true;
      throw new Error('fixture activation interrupted');
    }
    return originalRename(from, to);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(
      applyLocalCatalogMigration(f.root, preview.migrationDigest),
      /fixture activation interrupted/,
    );
    assert.equal(interrupted, true);
  } finally {
    fsPromises.rename = originalRename;
    syncBuiltinESMExports();
  }
  const marker = JSON.parse(await readFile(f.marker, 'utf8'));
  assert.equal(marker.migrationDigest, preview.migrationDigest);
  await lstat(join(f.catalog, marker.stage, 'catalog.sqlite'));
  await assert.rejects(lstat(f.database), { code: 'ENOENT' });
  assert.equal((await catalogAuthority(f.root)).state, 'pending');
  await assert.rejects(readProductCatalog(f.root), code('migration_pending'));
  await assert.rejects(
    createProductProject(f.root, project('Not allowed')),
    code('migration_pending'),
  );
  await assert.rejects(applyLocalCatalogMigration(f.root, '0'.repeat(64)), code('conflict'));
  await writeFile(f.index, Buffer.concat([original.index, Buffer.from(' ')]));
  await assert.rejects(previewLocalCatalogMigration(f.root), code('conflict'));
  await writeFile(f.index, original.index);
  assert.equal((await previewLocalCatalogMigration(f.root)).state, 'pending');
  assert.equal((await applyLocalCatalogMigration(f.root, preview.migrationDigest)).replayed, false);
  assert.deepEqual(await fileSnapshot(f), original);
  assert.equal((await readProductProject(f.root, a.project.id)).name, 'Original');
});

test('transaction failure rolls back both new request and index; exact retry and contention retain one result', async (t) => {
  const f = await setup(t);
  const a = (await createProductProject(f.root, project('Atomic'))).project;
  await migrate(f);
  const request = {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { name: 'Atomic new value' },
  };
  let db = new DatabaseSync(f.database);
  db.exec(
    "CREATE TRIGGER fixture_reject_index BEFORE UPDATE ON catalog_index BEGIN SELECT RAISE(ABORT, 'fixture refusal'); END;",
  );
  db.close();
  await assert.rejects(updateProductProject(f.root, a.id, request), code('invalid_store'));
  assert.equal((await readProductProject(f.root, a.id)).name, 'Atomic');
  const selected = await localCatalogSqlite(f.root, '.clinx/product-catalog');
  assert.equal(
    await sqliteCatalogRequest(selected, request.requestId),
    null,
    'rolled back receipt insert',
  );
  db = new DatabaseSync(f.database);
  db.exec('DROP TRIGGER fixture_reject_index; BEGIN IMMEDIATE');
  try {
    await assert.rejects(updateProductProject(f.root, a.id, request), code('busy'));
    assert.equal(await sqliteCatalogRequest(selected, request.requestId), null);
  } finally {
    db.exec('ROLLBACK');
    db.close();
  }
  const result = await updateProductProject(f.root, a.id, request);
  assert.equal(result.project.revision, 2);
  assert.equal((await updateProductProject(f.root, a.id, request)).replayed, true);
  await assert.rejects(
    updateProductProject(f.root, a.id, { ...request, changes: { name: 'Different request' } }),
    code('request_conflict'),
  );
  const contenders = ['Winner A', 'Winner B'].map((name) => ({
    requestId: randomUUID(),
    expectedRevision: 2,
    changes: { name },
  }));
  const results = await Promise.allSettled(
    contenders.map((input) => updateProductProject(f.root, a.id, input)),
  );
  assert.equal(results.filter((x) => x.status === 'fulfilled').length, 1);
  const winner = results.findIndex((x) => x.status === 'fulfilled');
  await assert.rejects(
    updateProductProject(f.root, a.id, contenders[1 - winner]),
    code('conflict'),
  );
  assert.equal((await readProductProject(f.root, a.id)).name, contenders[winner].changes.name);
  assert.deepEqual(
    (await readProductProjectHistory(f.root, a.id)).items.map((x) => x.revision),
    [3, 2, 1],
  );
});

test('a killed catalog writer leaves no partially committed receipt and recovers the same SQLite authority', async (t) => {
  const f = await setup(t);
  const created = await createProductResource(
    f.root,
    resource('Original retained material', { content: 'a'.repeat(32000) }),
  );
  const preview = await migrate(f);
  const before = await fileSnapshot(f);
  const request = {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { content: 'b'.repeat(32000) },
  };
  // The owned child executes the real catalog update, then dies immediately
  // before COMMIT. A tiny page cache forces SQLite to spill dirty pages.
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { DatabaseSync } from 'node:sqlite';
    import { writeSync } from 'node:fs';
    const original = DatabaseSync.prototype.exec;
    DatabaseSync.prototype.exec = function(sql) {
      if (sql === 'BEGIN IMMEDIATE') original.call(this, 'PRAGMA cache_size=1; PRAGMA cache_spill=ON;');
      if (sql === 'COMMIT') {
        writeSync(1,'reached-actual-commit');
        process.kill(process.pid,'SIGKILL');
      }
      return original.call(this,sql);
    };
    const { updateProductResource } = await import(process.argv[1]);
    await updateProductResource(process.argv[2], process.argv[3], JSON.parse(process.argv[4]));
  `,
      new URL('../dist/product-catalog.js', import.meta.url).href,
      f.root,
      created.resource.id,
      JSON.stringify(request),
    ],
    { encoding: 'utf8', timeout: 15000 },
  );
  assert.ifError(child.error);
  assert.equal(child.signal, 'SIGKILL', child.stderr);
  assert.equal(child.stdout, 'reached-actual-commit');
  const lock = join(f.root, '.clinx/write.lock');
  const lockRecord = JSON.parse(await readFile(lock, 'utf8'));
  assert.equal(lockRecord.pid, child.pid);
  assert.ok((await lstat(f.database + '-journal')).isFile());
  await assert.rejects(applyLocalCatalogMigration(f.root, preview.migrationDigest), code('busy'));
  // Only this synthetic lock is removed, after the child is reaped by spawnSync.
  await unlink(lock);
  assert.equal((await applyLocalCatalogMigration(f.root, preview.migrationDigest)).replayed, true);
  const selected = await localCatalogSqlite(f.root, '.clinx/product-catalog');
  assert.equal(await sqliteCatalogRequest(selected, request.requestId), null);
  assert.deepEqual((await readProductResourceHistory(f.root, created.resource.id)).items, [
    created.resource,
  ]);
  const repaired = await updateProductResource(f.root, created.resource.id, request);
  assert.equal(repaired.resource.revision, 2);
  assert.equal(repaired.resource.content, request.changes.content);
  assert.deepEqual(await fileSnapshot(f), before);
});

test('missing or damaged SQLite and marker never fall back to stale JSON', async (t) => {
  const f = await setup(t);
  const a = (await createProductProject(f.root, project('Before'))).project;
  const preview = await migrate(f);
  await updateProductProject(f.root, a.id, {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { name: 'Current' },
  });
  const marker = await readFile(f.marker);
  await unlink(f.marker);
  await assert.rejects(readProductCatalog(f.root), code('invalid_store'));
  await writeFile(f.marker, marker, { mode: 0o600 });
  await rename(f.database, f.database + '.saved');
  await assert.rejects(readProductCatalog(f.root), code('invalid_store'));
  await assert.rejects(
    applyLocalCatalogMigration(f.root, preview.migrationDigest),
    code('invalid_store'),
  );
  await assert.rejects(lstat(f.database), { code: 'ENOENT' });
  await symlink(f.database + '.saved', f.database);
  await assert.rejects(readProductCatalog(f.root), code('invalid_store'));
  await unlink(f.database);
  await rename(f.database + '.saved', f.database);
  await chmod(f.database, 0o644);
  await assert.rejects(readProductCatalog(f.root), code('invalid_store'));
  await chmod(f.database, 0o600);
  const db = new DatabaseSync(f.database);
  db.exec("UPDATE catalog_index SET digest='wrong'");
  db.close();
  await assert.rejects(readProductCatalog(f.root), code('invalid_store'));
});

test('local migration leaves the actual team authority and its access checks unchanged', async (t) => {
  const f = await setup(t, true);
  const team = await initTeamStore(f.root, { name: 'Isolated team' });
  const admin = await addTeamMember(f.root, {
    id: 'admin',
    name: 'Maintainer',
    role: 'maintainer',
  });
  const access = { mode: 'team', credential: admin.credential, space: team.id };
  const local = (await createProductProject(f.root, project('Local only'))).project;
  const shared = (await createProductProject(f.root, project('Team only'), access)).project;
  const teamIndex = join(f.catalog, 'spaces', team.id, 'index.json');
  const teamBefore = await readFile(teamIndex);
  await migrate(f);
  assert.deepEqual(await readFile(teamIndex), teamBefore);
  assert.deepEqual(
    (await readProductCatalog(f.root)).projects.map((x) => x.id),
    [local.id],
  );
  assert.deepEqual(
    (await readProductCatalog(f.root, access)).projects.map((x) => x.id),
    [shared.id],
  );
  await updateProductProject(
    f.root,
    shared.id,
    { requestId: randomUUID(), expectedRevision: 1, changes: { name: 'Team update' } },
    access,
  );
  assert.notDeepEqual(await readFile(teamIndex), teamBefore);
  await assert.rejects(
    readProductCatalog(f.root, { ...access, space: randomUUID() }),
    code('forbidden'),
  );
});
