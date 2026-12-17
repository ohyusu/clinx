import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cp,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  createProductResource,
  updateProductResource,
  readProductResourceDetail,
} from '../dist/product-catalog.js';
import { projectCatalogSkill } from '../dist/product-resource-adapters.js';
import { productMaterialRoute } from '../dist/product-material-routes.js';
import { canonical, sha256 } from '../dist/files.js';
import { listResourceSkills, manageResourceSkill } from '../dist/install.js';

const name = 'coupon-review';
const target = '.agents/skills/' + name;
const manifest = '.clinx/install/resources/' + name + '.json';
const entry = target + '/SKILL.md';
const attachment = target + '/references/guide.md';
const data = Buffer.from('Review this documented policy.\n');
const skillFiles = [{ path: 'references/guide.md', dataBase64: data.toString('base64') }];
async function fixture(t, skillName = name) {
  const root = await mkdtemp(join(tmpdir(), 'clinx-catalog-skill-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { resource } = await createProductResource(root, {
    requestId: randomUUID(),
    resource: {
      type: 'skill',
      name: 'Coupon review',
      skillName,
      description: 'Review coupon eligibility.',
      content: '# Review\n\nRead [policy](references/guide.md).',
      skillFiles,
    },
  });
  const select = async () => {
    const detail = await readProductResourceDetail(root, resource.id);
    return {
      connectionId: null,
      resourceId: resource.id,
      revision: detail.resource.revision,
      digest: detail.digest,
    };
  };
  return { root, select, resource };
}
const missing = (root, path) => assert.rejects(readFile(join(root, path)), { code: 'ENOENT' });
const apply = (root, selection, preview) =>
  projectCatalogSkill(root, { ...selection, previewDigest: preview.previewDigest }, true);

test('exact catalog version projects regular files only after a reviewed preview; actual output drift is not success', async (t) => {
  const { root, select } = await fixture(t);
  const selected = await select();
  const preview = await projectCatalogSkill(root, selected);
  assert.equal(preview.applied, false);
  assert.equal(preview.outputVerified, false);
  assert.equal(preview.hostDiscovery, 'not-checked');
  assert.equal(preview.executed, false);
  await missing(root, entry);
  await missing(root, manifest);
  const receipt = await apply(root, selected, preview);
  assert.equal(receipt.applied, true);
  assert.equal(receipt.outputVerified, true);
  assert.equal(receipt.hostDiscovery, 'not-checked');
  assert.equal(receipt.executed, false);
  assert.deepEqual(await readFile(join(root, attachment)), data);
  const owned = JSON.parse(await readFile(join(root, manifest), 'utf8'));
  assert.equal(owned.digest, selected.digest);
  for (const file of owned.files)
    assert.equal(sha256(await readFile(join(root, target, file.path))), file.sha256);
  await assert.rejects(apply(root, selected, preview), /preview changed/);
  await unlink(join(root, attachment));
  const drift = await projectCatalogSkill(root, selected);
  assert.equal(drift.outputVerified, false);
  assert.equal(drift.files.find((f) => f.path === attachment).action, 'create');
  assert.equal((await apply(root, selected, drift)).outputVerified, true);
  await writeFile(join(root, attachment), 'User changes');
  await assert.rejects(projectCatalogSkill(root, selected), /locally modified/);
  assert.equal(await readFile(join(root, attachment), 'utf8'), 'User changes');
});

test('unowned trees, case aliases and symlinks are conflicts, not a takeover', async (t) => {
  const { root, select } = await fixture(t);
  const selected = await select();
  const preview = await projectCatalogSkill(root, selected);
  await mkdir(join(root, target), { recursive: true });
  await writeFile(join(root, entry), 'User content');
  await assert.rejects(apply(root, selected, preview), /unowned Skill directory/);
  assert.equal(await readFile(join(root, entry), 'utf8'), 'User content');
  await missing(root, manifest);
  await rm(join(root, target), { recursive: true });
  await mkdir(join(root, '.agents/skills/Coupon-Review'));
  await assert.rejects(projectCatalogSkill(root, selected), /case-folded/);
  await rm(join(root, '.agents/skills/Coupon-Review'), { recursive: true });
  const outside = await mkdtemp(join(tmpdir(), 'clinx-skill-outside-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await symlink(outside, join(root, target));
  await assert.rejects(projectCatalogSkill(root, selected), /Symlink/);
  await missing(outside, 'SKILL.md');
});

test('only an exact current revision may be written; update keeps before-image and verifies removed attachments', async (t) => {
  const { root, select, resource } = await fixture(t);
  const first = await select();
  await apply(root, first, await projectCatalogSkill(root, first));
  const original = await readFile(join(root, entry));
  await updateProductResource(root, resource.id, {
    requestId: randomUUID(),
    expectedRevision: first.revision,
    changes: { content: '# Review\n\nCheck the changed policy.', skillFiles: [] },
  });
  await assert.rejects(projectCatalogSkill(root, first), /version changed/);
  const second = await select();
  const preview = await projectCatalogSkill(root, second);
  assert.equal(preview.outputVerified, false);
  assert.ok(preview.files.some((f) => f.path === attachment && f.action === 'remove'));
  const receipt = await apply(root, second, preview);
  assert.equal(receipt.outputVerified, true);
  await missing(root, attachment);
  assert.deepEqual(await readFile(join(root, receipt.backup, entry)), original);
  assert.deepEqual(await readFile(join(root, receipt.backup, attachment)), data);
  assert.equal((await projectCatalogSkill(root, second)).outputVerified, true);
});

test('local writable workspace authorization is required and reserved names cannot replace packaged Skills', async (t) => {
  const { root, select } = await fixture(t, 'clinx-delivery');
  const body = await select();
  const route = {
    root,
    method: 'POST',
    pathname: '/api/product/materials/skill-projection/preview',
    searchParams: new URLSearchParams(),
    body,
  };
  assert.equal((await productMaterialRoute(route, {})).status, 403);
  const allowed = await productMaterialRoute(route, { allowWorkspaceSetup: true });
  assert.equal(allowed.status, 409);
  assert.match(allowed.body.error, /reserved/);
  await missing(root, '.agents/skills/clinx-delivery/SKILL.md');
});

test('a preview cannot be replayed in a byte-identical copy of another workspace', async (t) => {
  const { root, select } = await fixture(t);
  const selected = await select();
  const preview = await projectCatalogSkill(root, selected);
  const other = await mkdtemp(join(tmpdir(), 'clinx-skill-other-workspace-'));
  t.after(() => rm(other, { recursive: true, force: true }));
  await cp(root, other, { recursive: true });
  const otherPreview = await projectCatalogSkill(other, selected);
  assert.notEqual(preview.workspaceRoot, otherPreview.workspaceRoot);
  assert.notEqual(preview.previewDigest, otherPreview.previewDigest);
  await assert.rejects(apply(other, selected, preview), /preview changed/);
  await missing(other, entry);
});

const pendingPath = '.clinx/install/resource-pending/' + name + '.json';
const historyDir = '.clinx/install/resource-history';
const inspect = async (root) =>
  (await listResourceSkills(root)).items.find((item) => item.name === name);
const manage = (root, action, preview) =>
  manageResourceSkill(
    root,
    {
      name,
      action,
      ...(preview ? { previewDigest: preview.previewDigest } : {}),
    },
    Boolean(preview),
  );
const pending = async (root) => JSON.parse(await readFile(join(root, pendingPath), 'utf8'));

// This is a real process exit after filesystem writes, before the source
// recheck / durable outcome. The stale lock is released only after observing
// that the exact test child has exited; production never steals a writer lock.
async function interruptAfterWrites(root, selection) {
  const preview = await projectCatalogSkill(root, selection);
  const source = new URL('../dist/install.js', import.meta.url).href;
  const catalog = new URL('../dist/product-catalog.js', import.meta.url).href;
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { projectResourceSkill } from ${JSON.stringify(source)};
    import { readProductResourceDetail } from ${JSON.stringify(catalog)};
    const [root,id,digest]=process.argv.slice(1);
    const selected=await readProductResourceDetail(root,id);
    let reads=0;
    await projectResourceSkill(root, async()=>{
      if(++reads===3) process.exit(97);
      return {resource:selected.resource,digest:selected.digest,connectionDigest:null};
    },digest);
    process.exit(98);
  `,
      root,
      selection.resourceId,
      preview.previewDigest,
    ],
    { encoding: 'utf8', timeout: 20000 },
  );
  assert.equal(child.status, 97, child.stderr || child.stdout);
  const lock = join(root, '.clinx/write.lock');
  assert.equal(JSON.parse(await readFile(lock, 'utf8')).pid, child.pid);
  await unlink(lock);
  return pending(root);
}

test('managed Skill removal is explicit, available after archival, and preserves original task and user directories', async (t) => {
  const { root, select, resource } = await fixture(t);
  const selected = await select();
  await apply(root, selected, await projectCatalogSkill(root, selected));
  assert.equal((await inspect(root)).state, 'verified');
  const userDir = target + '/notes';
  await mkdir(join(root, userDir));
  await updateProductResource(root, resource.id, {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { status: 'archived' },
  });
  await assert.rejects(projectCatalogSkill(root, selected), /version changed/);
  const preview = await manage(root, 'remove');
  assert.equal(preview.applied, false);
  assert.equal(preview.files.length, 2);
  assert.equal(
    preview.directories.some((d) => d.path === userDir),
    false,
  );
  assert.deepEqual(await readFile(join(root, attachment)), data);
  const result = await manage(root, 'remove', preview);
  assert.equal(result.outputVerified, true);
  assert.equal(result.retainedDirectory, true);
  await missing(root, manifest);
  await missing(root, entry);
  assert.deepEqual(await readdir(join(root, target)), ['notes']);
  assert.equal((await listResourceSkills(root)).items.length, 0);
  assert.equal((await readdir(join(root, historyDir))).length, 2);
});

test('removing an intact Skill releases the target name, but never removes foreign or locally changed files', async (t) => {
  const { root, select } = await fixture(t);
  const selected = await select();
  await apply(root, selected, await projectCatalogSkill(root, selected));
  const preview = await manage(root, 'remove');
  await writeFile(join(root, target, 'personal.txt'), 'Keep this');
  assert.equal((await inspect(root)).state, 'conflict');
  await assert.rejects(manage(root, 'remove', preview), /unowned/);
  assert.equal(await readFile(join(root, target, 'personal.txt'), 'utf8'), 'Keep this');
  await unlink(join(root, target, 'personal.txt'));
  const current = await manage(root, 'remove');
  assert.ok(current.directories.some((dir) => dir.path === target && dir.action === 'remove'));
  assert.equal((await manage(root, 'remove', current)).retainedDirectory, false);
  await assert.rejects(stat(join(root, target)), { code: 'ENOENT' });
  await missing(root, manifest);
  // The original active resource can be deliberately reconnected.
  assert.equal(
    (await apply(root, selected, await projectCatalogSkill(root, selected))).outputVerified,
    true,
  );
});

test('real interrupted process is discoverable and exact output may be finalized without the resource provider', async (t) => {
  const { root, select, resource } = await fixture(t);
  const selected = await select();
  const journal = await interruptAfterWrites(root, selected);
  const item = await inspect(root);
  assert.equal(item.state, 'pending');
  assert.equal(item.observed, 'after');
  assert.equal(item.canFinalize, true);
  assert.equal(item.operationId, journal.journal.id);
  await assert.rejects(projectCatalogSkill(root, selected), /needs recovery/);
  await updateProductResource(root, resource.id, {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { status: 'archived' },
  });
  const preview = await manage(root, 'finalize');
  const result = await manage(root, 'finalize', preview);
  assert.equal(result.outputVerified, true);
  assert.equal(result.executed, false);
  await missing(root, pendingPath);
  const history = JSON.parse(
    await readFile(join(root, historyDir, journal.journal.id + '.json'), 'utf8'),
  );
  assert.equal(history.outcome, 'committed');
  assert.equal((await inspect(root)).state, 'verified');
  // Simulate loss of the final pending-pointer cleanup after receipt publication.
  await writeFile(join(root, pendingPath), JSON.stringify(journal) + '\n');
  assert.equal((await inspect(root)).canRollback, false);
  await assert.rejects(manage(root, 'rollback'), /different recorded outcome/);
  assert.equal(
    (await manage(root, 'finalize', await manage(root, 'finalize'))).outputVerified,
    true,
  );
  await missing(root, pendingPath);
  assert.deepEqual(await readFile(join(root, attachment)), data);
});

test('interrupted mixed output rolls back to exact original bytes; an unexpected edit blocks recovery', async (t) => {
  const { root, select, resource } = await fixture(t);
  const first = await select();
  await apply(root, first, await projectCatalogSkill(root, first));
  const oldEntry = await readFile(join(root, entry));
  const oldRecord = await readFile(join(root, manifest));
  const nextBytes = Buffer.from('Updated fixture policy.\n');
  await updateProductResource(root, resource.id, {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: {
      content: 'Read [the new guide](references/guide.md).',
      skillFiles: [{ path: 'references/guide.md', dataBase64: nextBytes.toString('base64') }],
    },
  });
  const second = await select();
  const journal = await interruptAfterWrites(root, second);
  // Reconstruct a valid intermediate file boundary from the original journal
  // after a real interrupted writer. This is not a claim of a timed kill at
  // this particular file instruction.
  await writeFile(join(root, attachment), data);
  assert.equal((await inspect(root)).observed, 'partial');
  await assert.rejects(manage(root, 'finalize'), /exact completed output/);
  const preview = await manage(root, 'rollback');
  await writeFile(join(root, attachment), 'User edit');
  assert.equal((await inspect(root)).state, 'conflict');
  await assert.rejects(manage(root, 'rollback', preview), /changed outside/);
  assert.equal(await readFile(join(root, attachment), 'utf8'), 'User edit');
  await writeFile(join(root, attachment), data);
  const result = await manage(root, 'rollback', await manage(root, 'rollback'));
  assert.equal(result.outputVerified, true);
  assert.deepEqual(await readFile(join(root, entry)), oldEntry);
  assert.deepEqual(await readFile(join(root, manifest)), oldRecord);
  assert.deepEqual(await readFile(join(root, attachment)), data);
  const receipt = JSON.parse(
    await readFile(join(root, historyDir, journal.journal.id + '.json'), 'utf8'),
  );
  assert.equal(receipt.outcome, 'rolled-back');
  await missing(root, pendingPath);
  assert.equal((await inspect(root)).revision, 1);
  assert.equal(
    (await apply(root, second, await projectCatalogSkill(root, second))).outputVerified,
    true,
  );
});

test('recovery recognizes only the exact operation-owned staging hard link and cleans the fresh tree', async (t) => {
  const { root, select } = await fixture(t);
  const selected = await select();
  const journal = await interruptAfterWrites(root, selected);
  const stage = join(
    root,
    '.clinx/install/resource-staging',
    journal.journal.id,
    sha256(entry) + '.bin',
  );
  await link(join(root, entry), stage);
  assert.equal((await stat(join(root, entry))).nlink, 2);
  assert.equal((await inspect(root)).observed, 'after');
  const preview = await manage(root, 'rollback');
  assert.equal((await manage(root, 'rollback', preview)).outputVerified, true);
  await missing(root, stage);
  await missing(root, manifest);
  await assert.rejects(stat(join(root, target)), { code: 'ENOENT' });
  assert.equal((await listResourceSkills(root)).items.length, 0);
});

test('corrupted or copied operation journals never become authority for local writes', async (t) => {
  const { root, select } = await fixture(t);
  const journal = await interruptAfterWrites(root, await select());
  const original = await readFile(join(root, entry));
  const invalid = structuredClone(journal);
  invalid.journal.after.files[0].path = '../outside';
  invalid.digest = sha256(canonical(invalid.journal));
  await writeFile(join(root, pendingPath), JSON.stringify(invalid));
  assert.equal((await inspect(root)).state, 'conflict');
  await assert.rejects(manage(root, 'rollback'));
  assert.deepEqual(await readFile(join(root, entry)), original);
  await writeFile(join(root, pendingPath), JSON.stringify(journal) + '\n');
  const other = await mkdtemp(join(tmpdir(), 'clinx-projection-other-'));
  t.after(() => rm(other, { recursive: true, force: true }));
  await cp(root, other, { recursive: true });
  assert.equal((await inspect(other)).state, 'conflict');
  await assert.rejects(manage(other, 'rollback'), /workspace or its digest/);
  const request = {
    root,
    method: 'GET',
    pathname: '/api/product/materials/skill-projection/managed',
    searchParams: new URLSearchParams(),
  };
  const inventory = await productMaterialRoute(request, {});
  assert.equal(inventory.status, 200);
  assert.equal(inventory.body.canManage, false);
  assert.equal(inventory.body.items[0].state, 'pending');
  const denied = await productMaterialRoute(
    {
      ...request,
      method: 'POST',
      pathname: '/api/product/materials/skill-projection/manage-preview',
      body: { name, action: 'rollback' },
    },
    {},
  );
  assert.equal(denied.status, 403);
});
