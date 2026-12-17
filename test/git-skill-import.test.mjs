import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import {
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fixture, cli, json } from './helpers.mjs';
import {
  newGitFixture,
  skillPath,
  entryText,
  guideText,
  fixtureScript,
  asset,
} from './git-skill-fixture.mjs';
import { readGitSkillSource } from '../dist/git-skill-source.js';
import { parsePortableSkillEntry } from '../dist/skill-entry.js';
import {
  previewProductGitSkill,
  applyProductGitSkill,
  createProductResource,
  updateProductResource,
  inspectProductRequest,
  readProductResourceDetail,
  readProductResourceHistory,
  listProductResources,
} from '../dist/product-catalog.js';
import {
  captureProductResource,
  exportResourceSkill,
  exportMaterialSkill,
  projectCatalogSkill,
} from '../dist/product-resource-adapters.js';
import {
  previewMaterialAdoption,
  decideProductMaterial,
  readResourceSnapshot,
} from '../dist/product-materials.js';
import { handleProductCatalogRequest } from '../dist/product-catalog-routes.js';
import { sha256 } from '../dist/files.js';

function zipFiles(dataBase64) {
  const b = Buffer.from(dataBase64, 'base64'),
    result = new Map();
  let offset = 0;
  while (b.readUInt32LE(offset) === 0x04034b50) {
    assert.equal(b.readUInt16LE(offset + 8), 0);
    const size = b.readUInt32LE(offset + 22),
      len = b.readUInt16LE(offset + 26),
      extra = b.readUInt16LE(offset + 28);
    const name = b.subarray(offset + 30, offset + 30 + len).toString('utf8');
    const start = offset + 30 + len + extra;
    assert.ok(!result.has(name));
    result.set(name, b.subarray(start, start + size));
    offset = start + size;
  }
  assert.equal(b.readUInt32LE(offset), 0x02014b50);
  return result;
}
const selection = (f, commit = f.v1) => ({
  requestId: randomUUID(),
  repository: f.repository,
  commit,
  path: skillPath,
});
const missing = (root, path) => assert.rejects(stat(join(root, path)), { code: 'ENOENT' });
async function setup(t, format = 'sha1') {
  const root = await realpath(await fixture()),
    f = await newGitFixture(dirname(root), format);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(f.repository, { recursive: true, force: true });
    await rm(f.repository + '-removed', { recursive: true, force: true });
  });
  return { root, f };
}
const apply = (root, input, preview) =>
  applyProductGitSkill(root, { ...input, previewDigest: preview.previewDigest });
const targetOf = (detail) => ({
  resourceId: detail.resource.id,
  expectedRevision: detail.resource.revision,
  expectedDigest: detail.digest,
});

test('immutable Git objects preserve the complete original package through catalog, native projection, task snapshot and update', async (t) => {
  const { root, f } = await setup(t);
  // Replace refs and working tree edits do not replace the selected commit.
  f.git('replace', f.v1, f.v2);
  const input = selection(f);
  const p = await previewProductGitSkill(root, input);
  assert.equal(p.applied, false);
  assert.equal(p.installed, false);
  assert.equal(p.executed, false);
  assert.equal(p.resource.gitSkillSource.commit, f.v1);
  assert.equal(p.resource.gitSkillSource.tree, f.tree1);
  assert.equal(p.resource.gitSkillSource.entrySha256, sha256(Buffer.from(entryText())));
  assert.equal(p.resource.gitSkillSource.header + p.resource.content, entryText());
  assert.deepEqual(p.resource.gitSkillSource.executableFiles, ['scripts/check.mjs']);
  assert.equal(p.resource.description, 'Review the fixed fixture boundary before making a change.');
  assert.equal(p.files.length, 5);
  assert.equal((await listProductResources(root)).items.length, 0);
  await missing(root, '.agents/skills/fixture-review');
  await assert.rejects(
    applyProductGitSkill(root, { ...input, previewDigest: '0'.repeat(64) }),
    /preview changed/,
  );
  assert.equal((await listProductResources(root)).items.length, 0);
  const saved = await apply(root, input, p);
  assert.equal(saved.replayed, false);
  const resource = saved.resource;
  assert.equal(resource.revision, 1);
  assert.equal(JSON.stringify(resource).includes(f.repository), false);
  const listed = (await listProductResources(root)).items[0];
  assert.equal(Object.hasOwn(listed, 'gitSkillSource'), false);
  assert.equal(Object.hasOwn(listed, 'skillFiles'), false);
  assert.deepEqual((await apply(root, input, p)).resource, resource);
  const first = await readProductResourceDetail(root, resource.id);
  const exported = await exportResourceSkill(root, null, resource.id, 1, first.digest);
  const files = zipFiles(exported.dataBase64);
  assert.equal(files.size, 5);
  assert.equal(files.get('fixture-review/SKILL.md').toString(), entryText());
  assert.equal(files.get('fixture-review/references/guide.md').toString(), guideText());
  assert.deepEqual(files.get('fixture-review/assets/example.bin'), asset);
  assert.equal(files.get('fixture-review/scripts/check.mjs').toString(), fixtureScript);
  const source = { connectionId: null, resourceId: resource.id, revision: 1, digest: first.digest };
  const projection = await projectCatalogSkill(root, source);
  await missing(root, '.agents/skills/fixture-review');
  assert.equal(
    (await projectCatalogSkill(root, { ...source, previewDigest: projection.previewDigest }, true))
      .outputVerified,
    true,
  );
  assert.equal(
    await readFile(join(root, '.agents/skills/fixture-review/SKILL.md'), 'utf8'),
    entryText(),
  );
  assert.equal(
    (await stat(join(root, '.agents/skills/fixture-review/scripts/check.mjs'))).mode & 0o111,
    0,
  );
  const snapshot = await captureProductResource(root, {
    id: randomUUID(),
    resourceId: resource.id,
    expectedRevision: 1,
    expectedDigest: first.digest,
    taskId: 'change',
  });
  assert.deepEqual(snapshot.origin.gitSkillSource, resource.gitSkillSource);
  const adoption = await previewMaterialAdoption(root, 'change', snapshot.id, { useAs: 'method' });
  assert.equal(
    (
      await decideProductMaterial(root, {
        id: randomUUID(),
        taskId: 'change',
        snapshotId: snapshot.id,
        decision: 'adopt',
        useAs: 'method',
        reason: 'Reuse the exact imported method.',
        expectedPreviewDigest: adoption.previewDigest,
      })
    ).state,
    'adopted',
  );
  await assert.rejects(
    updateProductResource(root, resource.id, {
      requestId: randomUUID(),
      expectedRevision: 1,
      changes: { content: 'Overwrite imported method' },
    }),
    /source-owned/,
  );
  const meta = await updateProductResource(root, resource.id, {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { name: 'Reviewed fixture capability', tags: ['fixture'] },
  });
  assert.deepEqual(meta.resource.gitSkillSource, resource.gitSkillSource);
  const detail = await readProductResourceDetail(root, resource.id);
  const update = { ...selection(f, f.v2), target: targetOf(detail) };
  const next = await previewProductGitSkill(root, update);
  assert.equal(next.previous.commit, f.v1);
  assert.equal(next.proposedRevision, 3);
  const refreshed = await apply(root, update, next);
  assert.equal(refreshed.resource.revision, 3);
  assert.equal(refreshed.resource.gitSkillSource.commit, f.v2);
  assert.equal(refreshed.resource.name, 'Reviewed fixture capability');
  assert.deepEqual(refreshed.resource.tags, ['fixture']);
  assert.equal(refreshed.resource.gitSkillSource.header + refreshed.resource.content, entryText(2));
  assert.equal(
    await readFile(join(root, '.agents/skills/fixture-review/SKILL.md'), 'utf8'),
    entryText(),
  );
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
    guideText(),
  );
  const historical = await exportMaterialSkill(root, snapshot.id);
  assert.equal(historical.sha256, exported.sha256);
  const history = await readProductResourceHistory(root, resource.id);
  assert.deepEqual(
    history.items.map((item) => item.revision),
    [3, 2, 1],
  );
  assert.equal(history.items[2].gitSkillSource.commit, f.v1);
  await assert.rejects(
    previewProductGitSkill(root, { ...update, requestId: randomUUID() }),
    /selected Git Skill resource changed/,
  );
  assert.equal(await f.readWorking(), 'uncommitted working copy is not the selected package');
  // Original idempotency receipt is available without the source checkout.
  await rename(f.repository, f.repository + '-removed');
  const receipt = await apply(root, update, next);
  assert.equal(receipt.replayed, true);
  assert.deepEqual(receipt.resource, refreshed.resource);
  assert.equal((await inspectProductRequest(root, update.requestId)).state, 'committed');
  await assert.rejects(
    applyProductGitSkill(root, { ...update, commit: f.v1, previewDigest: next.previewDigest }),
    /request ID was used for different/,
  );
});

test('manual edits cannot forge Git provenance; existing target identity and permissions remain exact', async (t) => {
  const { root, f } = await setup(t);
  const i = selection(f),
    p = await previewProductGitSkill(root, i);
  await assert.rejects(
    createProductResource(root, { requestId: randomUUID(), resource: p.resource }),
    { code: 'invalid_request' },
  );
  const manual = (
    await createProductResource(root, {
      requestId: randomUUID(),
      resource: {
        type: 'skill',
        name: 'Manual skill',
        description: 'Review manually.',
        skillName: 'fixture-review',
        content: 'Manually authored content.',
      },
    })
  ).resource;
  await assert.rejects(
    previewProductGitSkill(root, {
      ...selection(f),
      target: targetOf(await readProductResourceDetail(root, manual.id)),
    }),
    /Only an active Git-sourced/,
  );
  const request = {
    root,
    method: 'POST',
    pathname: '/api/product/resources/git-import/preview',
    allowWrites: false,
    body: i,
    searchParams: new URLSearchParams(),
  };
  assert.equal((await handleProductCatalogRequest(request)).status, 403);
  assert.equal(
    (
      await handleProductCatalogRequest({
        ...request,
        allowWrites: true,
        access: { mode: 'team', space: 'x', credential: {} },
      })
    ).status,
    403,
  );
  const preview = await handleProductCatalogRequest({ ...request, allowWrites: true });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.applied, false);
  assert.equal(
    (
      await handleProductCatalogRequest({
        ...request,
        allowWrites: true,
        pathname: '/api/product/resources/git-import/apply',
        body: { ...i, previewDigest: '0'.repeat(64) },
      })
    ).status,
    409,
  );
  assert.equal((await listProductResources(root)).items.length, 1);
});

test('Git read rejects unsafe source identities, links, LFS pointers, missing references and oversized files', async (t) => {
  const { root, f } = await setup(t);
  const read = (commit = f.v1, path = skillPath) => readGitSkillSource(f.repository, commit, path);
  for (const value of ['HEAD', 'main', f.v1.slice(0, 12), '0'.repeat(40), f.tree1])
    await assert.rejects(read(value));
  for (const value of ['../outside', '/absolute', 'skills/../fixture-review', 'skills/.git'])
    await assert.rejects(read(f.v1, value));
  await assert.rejects(read(f.v1, 'skills/not-present'), /absent/);
  await f.save(3);
  await symlink('references/guide.md', join(f.repository, skillPath, 'link'));
  f.git('add', '.');
  f.git('commit', '-qm', 'Fixture with a link');
  await assert.rejects(read(f.git('rev-parse', 'HEAD')), /links, submodules/);
  await unlink(join(f.repository, skillPath, 'link'));
  await f.put(
    skillPath + '/assets/lfs.bin',
    'version https://git-lfs.github.com/spec/v1\noid sha256:' + 'a'.repeat(64) + '\nsize 100000\n',
  );
  f.git('add', '-A');
  f.git('commit', '-qm', 'Fixture LFS pointer');
  await assert.rejects(read(f.git('rev-parse', 'HEAD')), /Git LFS pointer/);
  await unlink(join(f.repository, skillPath, 'assets/lfs.bin'));
  await f.put(skillPath + '/assets/big.bin', Buffer.alloc(65537));
  f.git('add', '-A');
  f.git('commit', '-qm', 'Fixture oversized file');
  await assert.rejects(read(f.git('rev-parse', 'HEAD')), /oversized or unreadable/);
  await unlink(join(f.repository, skillPath, 'assets/big.bin'));
  await f.put(
    skillPath + '/SKILL.md',
    entryText().replace('references/guide.md', 'references/missing.md'),
  );
  f.git('add', '-A');
  f.git('commit', '-qm', 'Fixture unresolved reference');
  await assert.rejects(previewProductGitSkill(root, selection(f, f.git('rev-parse', 'HEAD'))), {
    code: 'invalid_skill',
  });
  const alternate = join(f.repository, '.git/objects/info/alternates');
  await writeFile(alternate, '/nonexistent/alternate\n');
  await assert.rejects(read(), /alternate object databases/);
  await unlink(alternate);
  assert.equal((await read()).gitSkillSource.commit, f.v1);
  await assert.rejects(readGitSkillSource(root, f.v1, skillPath));
});

test('standard metadata is preserved; aliases, tags, duplicate or permission-bearing YAML are refused', () => {
  assert.equal(
    parsePortableSkillEntry(entryText()).header + parsePortableSkillEntry(entryText()).body,
    entryText(),
  );
  for (const yaml of [
    'name: fixture-review\ndescription: one\nallowed-tools: Bash',
    'name: fixture-review\ndescription: one\ndescription: two',
    'name: fixture-review\ndescription: &x one\nmetadata:\n  ref: *x',
    'name: fixture-review\ndescription: !custom one',
    'name: fixture-review\ndescription: one\nmetadata:\n  numeric: 1',
    'name: fixture-review\ndescription: one\nunknown: value',
    'name: fixture-review\ndescription: one\ncompatibility: ""',
  ])
    assert.throws(
      () => parsePortableSkillEntry('---\n' + yaml + '\n---\n# Body\n'),
      /Unsupported Skill entry/,
    );
});

test('native CLI imports and reads original receipt without server or working-tree mutations', async (t) => {
  const { root, f } = await setup(t);
  const input = selection(f),
    file = join(root, 'git-import-selection.json');
  await json(file, input);
  const p = cli(root, 'resource', 'import-git', '--file', file);
  assert.equal(p.status, 0, p.err);
  assert.equal(p.out.applied, false);
  const refused = cli(root, 'resource', 'import-git', '--file', file, '--apply');
  assert.equal(refused.status, 3);
  const actual = cli(
    root,
    'resource',
    'import-git',
    '--file',
    file,
    '--apply',
    '--digest',
    p.out.previewDigest,
  );
  assert.equal(actual.status, 0, actual.err);
  assert.equal(actual.out.resource.gitSkillSource.commit, f.v1);
  const receipt = cli(root, 'resource', 'request', input.requestId);
  assert.equal(receipt.status, 0, receipt.err);
  assert.equal(receipt.out.state, 'committed');
  assert.equal(receipt.out.result.resource.id, actual.out.resource.id);
  assert.equal(await f.readWorking(), 'uncommitted working copy is not the selected package');
  await missing(root, '.agents/skills/fixture-review');
});

test('SHA-256 Git object format uses its full 64-character commit and tree IDs', async (t) => {
  const { f } = await setup(t, 'sha256');
  const read = await readGitSkillSource(f.repository, f.v1, skillPath);
  assert.equal(read.gitSkillSource.commit.length, 64);
  assert.equal(read.gitSkillSource.tree, f.tree1);
  assert.equal(read.gitSkillSource.header + read.content, entryText());
});
