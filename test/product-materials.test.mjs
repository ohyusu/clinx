import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture, json, put } from './helpers.mjs';
import { addTeamMember, initTeamStore, revokeTeamMember } from '../dist/team-store.js';
import { startTeamServer } from '../dist/team-server.js';
import { previewTeamConnection, saveTeamConnection } from '../dist/team-client.js';
import { openWorkspace } from '../dist/workspace.js';
import { readTaskDefinition } from '../dist/task.js';
import { inspectMaterials } from '../dist/materials.js';
import { taskHandoff } from '../dist/task-handoff.js';
import {
  captureGithubIssue,
  githubIssueIdentity,
  MAX_GITHUB_ISSUE_BYTES,
} from '../dist/github-business-source.js';
import {
  decideProductMaterial,
  listProductMaterials,
  materialReferencePath,
  previewMaterialAdoption,
  readMaterialDecision,
  readProductMaterial,
} from '../dist/product-materials.js';
import {
  applyResourceWorkspace,
  captureProductResource,
  previewResourceWorkspace,
  exportResourceSkill,
  exportMaterialSkill,
  readMaterialResourceCatalog,
  readResourceWorkspaceDecision,
} from '../dist/product-resource-adapters.js';
import { productMaterialRoute } from '../dist/product-material-routes.js';
import {
  createProductResource,
  readProductResource,
  updateProductResource,
} from '../dist/product-catalog.js';
import { exportWorkspaceDefinition } from '../dist/workspace-definition.js';

const url = 'https://github.com/example/project/issues/42';
const issue = (extra = {}) => ({
  number: 42,
  html_url: url,
  title: 'A public requirement',
  body: 'Keep the original requirement visible.',
  state: 'open',
  updated_at: '2026-01-02T03:04:05Z',
  user: { login: 'example' },
  ...extra,
});
const response = (value, extra = {}) =>
  new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...extra,
  });
async function workspace(t) {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
const contractFile = (root) => join(root, 'clinx/tasks/change/contract.json');
const task = async (root) => JSON.parse(await readFile(contractFile(root), 'utf8'));
async function capture(root, extra = {}, id = randomUUID()) {
  return captureGithubIssue(
    root,
    { id, taskId: 'change', url },
    { fetch: async () => response(issue(extra)) },
  );
}
async function adopt(root, snapshot, extra = {}) {
  const useAs =
    extra.useAs ??
    (snapshot.origin.kind === 'github-issue' ? 'requirement' : snapshot.origin.defaultUse);
  const preview = await previewMaterialAdoption(root, 'change', snapshot.id, { useAs });
  const input = {
    id: randomUUID(),
    taskId: 'change',
    snapshotId: snapshot.id,
    decision: 'adopt',
    useAs,
    reason: 'Read and adopt this fixed original.',
    expectedPreviewDigest: preview.previewDigest,
    ...extra,
  };
  return { input, receipt: await decideProductMaterial(root, input) };
}
async function resource(root, content, name = 'Reviewed resource', extra = {}) {
  await createProductResource(root, {
    requestId: randomUUID(),
    resource: {
      type: 'knowledge',
      name,
      content,
      url: 'https://example.invalid/reference',
      ...extra,
    },
  });
  const catalog = await readMaterialResourceCatalog(root, null);
  return catalog.resources.find((item) => item.name === name);
}
async function resourceSnapshot(root, record) {
  return captureProductResource(root, {
    id: randomUUID(),
    resourceId: record.id,
    expectedRevision: record.revision,
    expectedDigest: record.digest,
  });
}

test('public issue identity rejects generic fetches, credentials, alternate hosts and encoded paths', async (t) => {
  const root = await workspace(t);
  assert.equal(
    githubIssueIdentity('https://github.com/Example/Project/issues/42#issue-42').url,
    url,
  );
  for (const invalid of [
    'http://github.com/example/project/issues/42',
    'https://api.github.com/repos/example/project/issues/42',
    'https://github.com.example.com/example/project/issues/42',
    'https://user:secret@github.com/example/project/issues/42',
    'https://github.com:443/example/project/issues/42',
    'https://github.com/example/../issues/42',
    'https://github.com/example/project/issues/42?token=x',
    'https://github.com/example/%70roject/issues/42',
    'https://github.com/example/project/pull/42',
    'https://127.0.0.1/private',
    'https://github.com\\@127.0.0.1/example/project/issues/42',
  ]) {
    let called = false;
    await assert.rejects(
      captureGithubIssue(
        root,
        { id: randomUUID(), taskId: 'change', url: invalid },
        {
          fetch: async () => {
            called = true;
            return response(issue());
          },
        },
      ),
    );
    assert.equal(called, false, invalid);
  }
});
test('one explicit request omits credentials, rejects PR/redirect/wrong identity and preserves earlier snapshots on failure', async (t) => {
  const root = await workspace(t);
  const before = await readFile(contractFile(root), 'utf8');
  let calls = 0;
  const id = randomUUID();
  const saved = await captureGithubIssue(
    root,
    { id, taskId: 'change', url },
    {
      fetch: async (target, options) => {
        calls++;
        assert.equal(target, 'https://api.github.com/repos/example/project/issues/42');
        assert.equal(options.method, 'GET');
        assert.equal(options.redirect, 'error');
        assert.equal(options.credentials, 'omit');
        assert.equal(new Headers(options.headers).has('authorization'), false);
        assert.equal(new Headers(options.headers).has('cookie'), false);
        return response(issue());
      },
    },
  );
  const same = await captureGithubIssue(
    root,
    { id, taskId: 'change', url },
    {
      fetch: async () => {
        throw new Error('must not refetch saved request');
      },
    },
  );
  assert.equal(calls, 1);
  assert.equal(same.contentDigest, saved.contentDigest);
  assert.equal(await readFile(contractFile(root), 'utf8'), before);
  for (const raw of [
    issue({ pull_request: {} }),
    issue({ number: 43 }),
    issue({ html_url: 'https://github.com/example/other/issues/42' }),
  ]) {
    await assert.rejects(
      captureGithubIssue(
        root,
        { id: randomUUID(), taskId: 'change', url },
        { fetch: async () => response(raw) },
      ),
    );
  }
  await assert.rejects(
    captureGithubIssue(
      root,
      { id: randomUUID(), taskId: 'change', url },
      {
        fetch: async () =>
          response({}, { status: 302, headers: { location: 'https://example.invalid/' } }),
      },
    ),
  );
  await assert.rejects(
    captureGithubIssue(
      root,
      { id: randomUUID(), taskId: 'change', url },
      { fetch: async () => response({}, { status: 403 }) },
    ),
    /rate limit/,
  );
  assert.equal((await listProductMaterials(root, 'change')).snapshots.length, 1);
  await assert.rejects(
    captureGithubIssue(
      root,
      { id, taskId: 'change', url: url.replace('42', '43') },
      { fetch: async () => response(issue()) },
    ),
    /different/,
  );
});
test('issue reader enforces declared and streamed byte limits and timeouts', async (t) => {
  const root = await workspace(t);
  await assert.rejects(
    captureGithubIssue(
      root,
      { id: randomUUID(), taskId: 'change', url },
      {
        fetch: async () =>
          response(
            {},
            {
              headers: {
                'content-type': 'application/json',
                'content-length': String(MAX_GITHUB_ISSUE_BYTES + 1),
              },
            },
          ),
      },
    ),
    /256 KiB/,
  );
  await assert.rejects(
    captureGithubIssue(
      root,
      { id: randomUUID(), taskId: 'change', url },
      {
        fetch: async () =>
          new Response(' '.repeat(MAX_GITHUB_ISSUE_BYTES + 1), {
            headers: { 'content-type': 'application/json' },
          }),
      },
    ),
    /256 KiB/,
  );
  await assert.rejects(
    captureGithubIssue(
      root,
      { id: randomUUID(), taskId: 'change', url },
      {
        timeoutMs: 5,
        fetch: async (_url, options) =>
          new Promise((resolve, reject) => {
            const keepalive = setTimeout(() => resolve(response(issue())), 1000);
            options.signal.addEventListener(
              'abort',
              () => {
                clearTimeout(keepalive);
                reject(new Error('aborted'));
              },
              { once: true },
            );
          }),
      },
    ),
    /timed out/,
  );
  assert.equal((await listProductMaterials(root, 'change')).snapshots.length, 0);
});
test('adopted source becomes real bounded task material without interpreting embedded local links', async (t) => {
  const root = await workspace(t);
  const original = await task(root);
  original.context = [
    { path: 'notes.md', why: 'Retain local notes.', role: 'reference', use: 'include' },
  ];
  await put(join(root, 'notes.md'), 'Reviewed local notes.');
  await json(contractFile(root), original);
  const tick = String.fromCharCode(96);
  const content =
    '[do not read](../../../../private.txt)\n<img src="../../../../private.txt">\n' +
    tick.repeat(12) +
    '\nsource text';
  const saved = await capture(root, { body: content });
  await adopt(root, saved);
  const agreement = await task(root);
  assert.equal(agreement.outcome, original.outcome);
  assert.deepEqual(agreement.obligations, original.obligations);
  assert.equal(agreement.context[0].path, 'notes.md');
  assert.equal(agreement.context[1].path, materialReferencePath(saved));
  const p = await openWorkspace(root);
  const material = await inspectMaterials(p, await readTaskDefinition(p, 'change'));
  const external = material.documents.find(
    (document) => document.locator.path === materialReferencePath(saved),
  );
  assert.equal(external.state, 'local-bytes');
  assert.ok(external.roles.includes('requirement'));
  assert.equal(external.assets.length, 1);
  assert.equal(external.assets[0].host, 'github.com');
  assert.equal(external.assets[0].state, 'remote-unread');
  assert.match(
    await readFile(join(root, materialReferencePath(saved)), 'utf8'),
    /untrusted source content/,
  );
});
test('new version adoption replaces only this source; rejection retains active context and records a decision', async (t) => {
  const root = await workspace(t);
  const first = await capture(root);
  await adopt(root, first);
  const second = await capture(root, {
    body: 'A changed requirement.',
    updated_at: '2026-02-03T04:05:06Z',
  });
  assert.notEqual(first.contentDigest, second.contentDigest);
  const original = await readFile(contractFile(root), 'utf8');
  const rejection = await decideProductMaterial(root, {
    id: randomUUID(),
    taskId: 'change',
    snapshotId: second.id,
    decision: 'reject',
    useAs: 'requirement',
    reason: 'This change is outside the current agreed scope.',
  });
  assert.equal(rejection.state, 'rejected');
  assert.equal(await readFile(contractFile(root), 'utf8'), original);
  await adopt(root, second);
  const agreement = await task(root);
  assert.equal(agreement.context.length, 1);
  assert.equal(agreement.context[0].path, materialReferencePath(second));
  const state = await listProductMaterials(root, 'change');
  assert.equal(state.snapshots.find((item) => item.id === first.id).active, false);
  assert.equal(state.snapshots.find((item) => item.id === second.id).active, true);
  assert.equal(state.decisions.length, 3);
});
test('material adoption rejects stale agreement previews and tampered snapshot bytes', async (t) => {
  const root = await workspace(t);
  const saved = await capture(root);
  const preview = await previewMaterialAdoption(root, 'change', saved.id, { useAs: 'requirement' });
  const changed = await task(root);
  changed.outcome = 'A newer explicit user decision.';
  await json(contractFile(root), changed);
  await assert.rejects(
    decideProductMaterial(root, {
      id: randomUUID(),
      taskId: 'change',
      snapshotId: saved.id,
      decision: 'adopt',
      useAs: 'requirement',
      reason: 'Old preview',
      expectedPreviewDigest: preview.previewDigest,
    }),
    /changed/,
  );
  assert.equal((await task(root)).outcome, changed.outcome);
  await writeFile(join(root, materialReferencePath(saved)), 'altered');
  await assert.rejects(
    previewMaterialAdoption(root, 'change', saved.id, { useAs: 'requirement' }),
    /bytes changed/,
  );
});
test('decision retry and lost completion receipt recover the same effect without a second agreement revision', async (t) => {
  const root = await workspace(t);
  const saved = await capture(root);
  const result = await adopt(root, saved);
  const historyPath = join(root, 'clinx/tasks/change/revisions');
  const before = await readdir(historyPath);
  assert.deepEqual(await decideProductMaterial(root, result.input), result.receipt);
  await rm(join(root, '.clinx/product-materials/decisions/' + result.input.id + '.json'));
  await assert.rejects(
    decideProductMaterial(root, { ...result.input, decision: 'reject' }),
    /different pending/,
  );
  const recovered = await decideProductMaterial(root, result.input);
  assert.equal(recovered.recovered, true);
  assert.deepEqual(await readdir(historyPath), before);
  assert.equal((await readMaterialDecision(root, result.input.id)).state, 'saved');
  await assert.rejects(
    decideProductMaterial(root, { ...result.input, reason: 'different request' }),
    /different|another/,
  );
});
test('exact resource revision becomes work context while URL-only resources remain references', async (t) => {
  const root = await workspace(t);
  const record = await resource(root, 'Reviewed team operating notes.');
  const saved = await resourceSnapshot(root, record);
  assert.equal(saved.origin.resourceDigest, record.digest);
  assert.equal(saved.origin.revision, record.revision);
  await adopt(root, saved);
  assert.equal((await task(root)).context[0].path, materialReferencePath(saved));
  const newer = await updateProductResource(root, record.id, {
    requestId: randomUUID(),
    expectedRevision: record.revision,
    changes: { content: 'New notes.' },
  });
  assert.ok(newer);
  await assert.rejects(resourceSnapshot(root, record), /changed/);
  assert.equal(
    (await readProductMaterial(root, saved.id)).content,
    'Reviewed team operating notes.',
  );
  const reference = await resource(root, '', 'URL reference');
  const referenceSnapshot = await resourceSnapshot(root, reference);
  assert.equal(referenceSnapshot.content, '');
  assert.match(
    await readFile(join(root, materialReferencePath(referenceSnapshot)), 'utf8'),
    /not been read/,
  );
  await assert.rejects(
    previewMaterialAdoption(root, 'change', referenceSnapshot.id, { useAs: 'requirement' }),
    /link alone/,
  );
});
test('Skill attachments retain exact historical bytes and never leak into list metadata or execute on adoption', async (t) => {
  const root = await workspace(t);
  const v1 = [
    { path: 'references/guide.md', dataBase64: Buffer.from('# Original guide').toString('base64') },
    {
      path: 'scripts/check.mjs',
      dataBase64: Buffer.from('throw new Error("not executed");').toString('base64'),
    },
  ];
  const record = await resource(
    root,
    'Read [guide](references/guide.md). Run scripts/check.mjs only with permission.',
    'Versioned Skill',
    {
      type: 'skill',
      skillName: 'sample-versioned-skill',
      description: 'Use for a bounded fixture',
      defaultUse: 'method',
      skillFiles: v1,
    },
  );
  assert.equal(Object.hasOwn(record, 'skillFiles'), false);
  const saved = await resourceSnapshot(root, record);
  assert.deepEqual(saved.skillFiles, v1);
  const original = await exportResourceSkill(root, null, record.id, record.revision, record.digest);
  assert.equal(original.files.length, 3);
  assert.deepEqual(await exportMaterialSkill(root, saved.id), original);
  const md = await readFile(join(root, materialReferencePath(saved)), 'utf8');
  assert.match(md, /Saved Skill attachment manifest/);
  assert.doesNotMatch(md, new RegExp(v1[0].dataBase64));
  await adopt(root, saved);
  assert.ok((await task(root)).context.some((ref) => ref.path === materialReferencePath(saved)));
  const changed = await updateProductResource(root, record.id, {
    requestId: randomUUID(),
    expectedRevision: record.revision,
    changes: {
      skillFiles: [
        { ...v1[0], dataBase64: Buffer.from('# Updated guide').toString('base64') },
        v1[1],
      ],
    },
  });
  assert.equal(changed.resource.revision, record.revision + 1);
  assert.deepEqual(await exportMaterialSkill(root, saved.id), original);
  await assert.rejects(
    exportResourceSkill(root, null, record.id, record.revision, record.digest),
    /changed/,
  );
  const current = await readMaterialResourceCatalog(root, null);
  const newer = current.resources.find((item) => item.id === record.id);
  assert.notEqual(
    (await exportResourceSkill(root, null, newer.id, newer.revision, newer.digest)).sha256,
    original.sha256,
  );
  assert.deepEqual((await readProductMaterial(root, saved.id)).skillFiles, v1);
  await updateProductResource(root, newer.id, {
    requestId: randomUUID(),
    expectedRevision: newer.revision,
    changes: { status: 'archived' },
  });
  await assert.rejects(exportMaterialSkill(root, saved.id), /archived/i);
  assert.deepEqual((await readProductMaterial(root, saved.id)).skillFiles, v1);
});
test('resource workspace application reuses whole-config preview/apply, preserves history and never executes checks', async (t) => {
  const root = await workspace(t);
  const original = await exportWorkspaceDefinition(root);
  const definition = structuredClone(original.definition);
  definition.checks[0].description = 'A reviewed replacement description';
  const marker = join(root, 'must-not-run');
  definition.checks[0].command = [
    process.execPath,
    '-e',
    'require("node:fs").writeFileSync(' + JSON.stringify(marker) + ', "bad")',
  ];
  const record = await resource(root, JSON.stringify({ definition }), 'Portable setup', {
    type: 'workspace-definition',
  });
  const saved = await resourceSnapshot(root, record);
  const input = {
    bindings: [{ source: 'main', path: '.' }],
    expectedConfigDigest: original.configDigest,
    reason: 'Review this full replacement.',
  };
  const preview = await previewResourceWorkspace(root, saved.id, input);
  assert.equal(preview.replacesWholeConfiguration, true);
  assert.equal(preview.executed, false);
  assert.equal(preview.mode, 'replace');
  const decision = {
    id: randomUUID(),
    ...input,
    expectedPreviewDigest: preview.resourcePreviewDigest,
  };
  const applied = await applyResourceWorkspace(root, saved.id, decision);
  assert.equal(applied.executed, false);
  assert.deepEqual(await applyResourceWorkspace(root, saved.id, decision), applied);
  assert.equal((await readResourceWorkspaceDecision(root, decision.id)).state, 'saved');
  const current = JSON.parse(await readFile(join(root, 'clinx.config.json'), 'utf8'));
  assert.equal(current.checks[0].description, definition.checks[0].description);
  assert.ok((await readdir(join(root, '.clinx/config-revisions'))).length);
  await assert.rejects(readFile(marker), { code: 'ENOENT' });
  await rm(join(root, '.clinx/product-materials/workspace/' + decision.id + '.json'));
  await rm(join(root, 'clinx.config.json'));
  assert.equal((await readResourceWorkspaceDecision(root, decision.id)).state, 'unconfirmed');
});
test('changed resource prevents applying an old resource workspace preview', async (t) => {
  const root = await workspace(t);
  const original = await exportWorkspaceDefinition(root);
  const record = await resource(root, JSON.stringify(original.definition), 'Portable setup', {
    type: 'workspace-definition',
  });
  const saved = await resourceSnapshot(root, record);
  const input = {
    bindings: [{ source: 'main', path: '.' }],
    expectedConfigDigest: original.configDigest,
    reason: 'Inspect exact version.',
  };
  const preview = await previewResourceWorkspace(root, saved.id, input);
  await updateProductResource(root, record.id, {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { content: JSON.stringify({ ...original.definition, name: 'changed' }) },
  });
  await assert.rejects(
    applyResourceWorkspace(root, saved.id, {
      id: randomUUID(),
      ...input,
      expectedPreviewDigest: preview.resourcePreviewDigest,
    }),
    /resource or team connection changed/,
  );
  assert.equal((await exportWorkspaceDefinition(root)).configDigest, original.configDigest);
});
test('selected real team connection reads the exact resource with slug member identity and fails closed after revocation', async (t) => {
  const root = await realpath(await workspace(t));
  const store = await mkdtemp(join(tmpdir(), 'clinx-material-team-'));
  const secrets = await mkdtemp(join(tmpdir(), 'clinx-material-credentials-'));
  const team = await initTeamStore(store, { name: 'Isolated resource team' });
  const author = await addTeamMember(store, {
    id: 'author',
    name: 'Resource maintainer',
    role: 'maintainer',
  });
  await createProductResource(
    store,
    {
      requestId: randomUUID(),
      resource: {
        type: 'knowledge',
        name: 'Shared instructions',
        content: 'Exact reviewed team instructions.',
      },
    },
    { mode: 'team', credential: author.credential, space: team.id },
  );
  const server = await startTeamServer(store);
  t.after(async () => {
    await server.close();
    await rm(store, { recursive: true, force: true });
    await rm(secrets, { recursive: true, force: true });
  });
  const credentialFile = join(secrets, 'author.json');
  await json(credentialFile, author);
  await chmod(credentialFile, 0o600);
  const input = {
    id: randomUUID(),
    name: 'Selected resource team',
    origin: server.origin,
    credentialFile,
    allowLoopback: true,
  };
  const preview = await previewTeamConnection(root, input);
  const connection = (await saveTeamConnection(root, input, preview.digest)).record;
  const catalog = await readMaterialResourceCatalog(root, connection.id);
  const selected = catalog.resources[0];
  assert.ok(selected);
  const saved = await captureProductResource(root, {
    id: randomUUID(),
    resourceId: selected.id,
    connectionId: connection.id,
    expectedRevision: selected.revision,
    expectedDigest: selected.digest,
    taskId: 'change',
  });
  assert.equal(saved.origin.memberId, 'author');
  assert.equal(saved.origin.teamId, connection.target.teamId);
  assert.equal(saved.content, 'Exact reviewed team instructions.');
  assert.equal(JSON.stringify(saved).includes(author.credential), false);
  assert.equal(JSON.stringify(saved).includes(secrets), false);
  await adopt(root, saved);
  for (let index = 0; index < 44; index++)
    await createProductResource(
      store,
      {
        requestId: randomUUID(),
        resource: {
          type: 'knowledge',
          name: 'Large original ' + index,
          content: 'x'.repeat(48000),
        },
      },
      { mode: 'team', credential: author.credential, space: team.id },
    );
  const largePage = await readMaterialResourceCatalog(root, connection.id, { limit: 50 });
  assert.equal(largePage.resourceCount, 45);
  assert.equal(largePage.resources.length, 45);
  assert.ok(largePage.resources.every((item) => !Object.hasOwn(item, 'content')));
  assert.ok(Buffer.byteLength(JSON.stringify(largePage)) < 256 * 1024);
  const skill = (
    await createProductResource(
      store,
      {
        requestId: randomUUID(),
        resource: {
          type: 'skill',
          name: 'Team review method',
          skillName: 'team-review-method',
          description: 'Use when reviewing a proposed change.',
          content: 'Read the agreed outcome. Inspect the exact change. Record evidence.',
          defaultUse: 'method',
        },
      },
      { mode: 'team', credential: author.credential, space: team.id },
    )
  ).resource;
  const skillPage = await readMaterialResourceCatalog(root, connection.id, { type: 'skill' });
  const selectedSkill = skillPage.resources.find((item) => item.id === skill.id);
  assert.ok(selectedSkill);
  const snapshotDirectory = join(root, '.clinx/product-materials/snapshots');
  const beforeExport = (await readdir(snapshotDirectory)).sort();
  const target = new URL(
    '/api/product/materials/resource-catalog/' + skill.id + '/skill-export',
    'http://127.0.0.1',
  );
  target.searchParams.set('connection', connection.id);
  target.searchParams.set('revision', String(skill.revision));
  target.searchParams.set('digest', selectedSkill.digest);
  const exported = await productMaterialRoute(
    {
      root,
      method: 'GET',
      pathname: target.pathname,
      searchParams: target.searchParams,
    },
    { allowTaskWrites: false },
  );
  assert.equal(exported.status, 200);
  assert.equal(exported.body.resourceId, skill.id);
  assert.equal(exported.body.resourceDigest, selectedSkill.digest);
  assert.equal(Buffer.from(exported.body.dataBase64, 'base64').readUInt32LE(0), 0x04034b50);
  assert.deepEqual(
    (await readdir(snapshotDirectory)).sort(),
    beforeExport,
    'read-only Skill download never captures a local snapshot',
  );
  assert.equal(JSON.stringify(exported.body).includes(author.credential), false);
  await revokeTeamMember(store, 'author', 'Synthetic access revoked');
  await assert.rejects(readMaterialResourceCatalog(root, connection.id));
  await assert.rejects(
    captureProductResource(root, {
      id: randomUUID(),
      resourceId: selected.id,
      connectionId: connection.id,
      expectedRevision: selected.revision,
      expectedDigest: selected.digest,
    }),
  );
  assert.equal((await readProductMaterial(root, saved.id)).contentDigest, saved.contentDigest);
});

test('material HTTP adapter enforces local write capabilities and rejects unrecognized queries', async (t) => {
  const root = await workspace(t);
  const call = (method, path, body, options = {}) => {
    const parsed = new URL(path, 'http://127.0.0.1');
    return productMaterialRoute(
      {
        root,
        method,
        pathname: parsed.pathname,
        searchParams: parsed.searchParams,
        ...(body === undefined ? {} : { body }),
      },
      options,
    );
  };
  const input = { id: randomUUID(), taskId: 'change', url };
  assert.equal((await call('POST', '/api/product/materials/github/reads', input)).status, 403);
  for (const options of [
    {},
    { allowTaskWrites: true },
    { allowTeamWrites: true },
    { allowTaskWrites: true, allowTeamWrites: true },
  ]) {
    const enabled = Boolean(options.allowTaskWrites && options.allowTeamWrites);
    const caps = await call('GET', '/api/product/materials/capabilities', undefined, options);
    assert.equal(caps.body.canContribute, enabled);
    for (const action of ['preview', 'apply']) {
      // A permitted request reaches input validation. Others must stop at the permission check.
      const result = await call(
        'POST',
        '/api/product/materials/team-contributions/' + action,
        {},
        options,
      );
      assert.equal(result.status, enabled ? 400 : 403);
    }
  }
  const saved = await capture(root);
  const list = await call('GET', '/api/product/materials?task=change');
  assert.equal(list.status, 200);
  assert.equal(list.body.capabilities.canAdopt, false);
  assert.equal(
    (await call('POST', '/api/product/materials/' + saved.id + '/preview', { taskId: 'change' }))
      .status,
    403,
  );
  assert.equal((await call('GET', '/api/product/materials?task=change&task=other')).status, 400);
  assert.equal(
    (await call('GET', '/api/product/materials?task=change&url=https://example.invalid')).status,
    400,
  );
  const current = await exportWorkspaceDefinition(root);
  const record = await resource(root, JSON.stringify(current.definition), 'Portable setup', {
    type: 'workspace-definition',
  });
  const snapshot = await resourceSnapshot(root, record);
  const denied = await call(
    'POST',
    '/api/product/materials/' + snapshot.id + '/workspace-preview',
    {
      bindings: [{ source: 'main', path: '.' }],
      expectedConfigDigest: current.configDigest,
      reason: 'Review.',
    },
    { allowWorkspaceSetup: true, allowCheckWrites: true },
  );
  assert.equal(denied.status, 403);
});

test('selected use and source metadata survive adoption into task context and the real handoff', async (t) => {
  const root = await workspace(t);
  const record = await resource(
    root,
    'Original product constraints and detailed rationale.',
    'Readable requirement',
    {
      description: 'Use when changing the customer-visible flow.',
      owner: 'Local documentation steward',
      defaultUse: 'requirement',
      tags: ['customer', 'design'],
      reviewDueAt: '2001-01-01T00:00:00Z',
    },
  );
  const saved = await resourceSnapshot(root, record);
  const preview = await previewMaterialAdoption(root, 'change', saved.id, { useAs: 'requirement' });
  assert.ok(preview.warnings.some((warning) => warning.includes('复核')));
  const first = await adopt(root, saved);
  assert.equal(first.receipt.input.useAs, 'requirement');
  assert.deepEqual(first.receipt.source, saved.origin);
  const reference = (await task(root)).context.find(
    (item) => item.path === materialReferencePath(saved),
  );
  assert.equal(reference.role, 'requirement');
  assert.equal(reference.material.snapshotId, saved.id);
  assert.deepEqual(reference.material.source.tags, ['customer', 'design']);
  assert.equal(
    reference.material.source.description,
    'Use when changing the customer-visible flow.',
  );
  const bytes = await readFile(join(root, materialReferencePath(saved)), 'utf8');
  assert.ok(bytes.includes(saved.origin.description));
  assert.ok(bytes.includes(saved.origin.owner));
  await adopt(root, saved, { useAs: 'method' });
  const oldUse = await previewMaterialAdoption(root, 'change', saved.id, { useAs: 'requirement' });
  assert.equal(
    oldUse.alreadyActive,
    false,
    'the same snapshot with a different current use cannot satisfy an old start receipt',
  );
  const method = await previewMaterialAdoption(root, 'change', saved.id, { useAs: 'method' });
  assert.equal(method.alreadyActive, true);
  const handoff = await taskHandoff(root, 'change', { focus: 'build' });
  assert.equal(
    handoff.snapshot.task.context.find((item) => item.path === materialReferencePath(saved)).role,
    'method',
  );
  assert.ok(
    handoff.snapshot.materials.documents.some(
      (item) => item.locator.path === materialReferencePath(saved) && item.roles.includes('method'),
    ),
  );
  assert.match(handoff.markdown, /does not install or activate a Skill/);
});

test('archive blocks new use while exact historical adoption and exact task exclusion remain recoverable', async (t) => {
  const root = await workspace(t);
  const original = await resource(
    root,
    'Version one remains the chosen original.',
    'Versioned source',
  );
  const first = await resourceSnapshot(root, original);
  const adopted = await adopt(root, first);
  const other = await resourceSnapshot(
    root,
    await resource(root, 'Independent material stays in this work.', 'Independent source'),
  );
  await adopt(root, other);
  await updateProductResource(root, original.id, {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { content: 'Version two is only an available update.' },
  });
  const latest = (await readMaterialResourceCatalog(root, null)).resources.find(
    (item) => item.id === original.id,
  );
  const second = await resourceSnapshot(root, latest);
  const newPreview = await previewMaterialAdoption(root, 'change', second.id, {
    useAs: 'reference',
  });
  assert.ok(
    (await task(root)).context.some(
      (item) => item.path === materialReferencePath(first) && item.use === 'include',
    ),
  );
  await updateProductResource(root, original.id, {
    requestId: randomUUID(),
    expectedRevision: 2,
    changes: { status: 'archived' },
  });
  assert.equal(
    (await readMaterialResourceCatalog(root, null)).resources.some(
      (item) => item.id === original.id,
    ),
    false,
  );
  const archived = (
    await readMaterialResourceCatalog(root, null, { status: 'archived' })
  ).resources.find((item) => item.id === original.id);
  await assert.rejects(resourceSnapshot(root, archived), /archived/);
  await assert.rejects(
    previewMaterialAdoption(root, 'change', second.id, { useAs: 'reference' }),
    /archived/,
  );
  await assert.rejects(
    decideProductMaterial(root, {
      id: randomUUID(),
      taskId: 'change',
      snapshotId: second.id,
      decision: 'adopt',
      useAs: 'reference',
      reason: 'The original source was archived after preview.',
      expectedPreviewDigest: newPreview.previewDigest,
    }),
    /archived/,
  );
  assert.deepEqual(await decideProductMaterial(root, adopted.input), adopted.receipt);
  assert.equal(
    (await previewMaterialAdoption(root, 'change', first.id, { useAs: 'reference' })).alreadyActive,
    true,
  );
  const configFile = join(root, 'clinx.config.json');
  const config = JSON.parse(await readFile(configFile, 'utf8'));
  (config.context ??= []).push({
    path: materialReferencePath(first),
    description: 'A shared include must not undo the user stopping this version for this work.',
    role: 'reference',
    use: 'include',
    when: ['always'],
  });
  await json(configFile, config);
  const removal = await previewMaterialAdoption(root, 'change', first.id, {
    useAs: 'reference',
    decision: 'remove',
  });
  const input = {
    id: randomUUID(),
    taskId: 'change',
    snapshotId: first.id,
    decision: 'remove',
    useAs: 'reference',
    reason: 'Stop using only this saved version in the current work.',
    expectedPreviewDigest: removal.previewDigest,
  };
  const removed = await decideProductMaterial(root, input);
  assert.equal(removed.state, 'removed');
  assert.deepEqual(removed.source, first.origin);
  const current = await task(root);
  assert.equal(
    current.context.find((item) => item.path === materialReferencePath(first)).use,
    'exclude',
  );
  assert.equal(
    current.context.find((item) => item.path === materialReferencePath(other)).use,
    'include',
  );
  assert.deepEqual(
    JSON.parse(await readFile(configFile, 'utf8')),
    config,
    'removal never edits shared configuration',
  );
  const handoff = await taskHandoff(root, 'change', { focus: 'build' });
  assert.equal(
    handoff.snapshot.task.context.some((item) => item.path === materialReferencePath(first)),
    false,
  );
  assert.equal(
    handoff.snapshot.materials.documents.some(
      (item) => item.locator.path === materialReferencePath(first),
    ),
    false,
  );
  assert.ok(
    handoff.snapshot.materials.documents.some(
      (item) => item.locator.path === materialReferencePath(other),
    ),
  );
  assert.equal((await readProductMaterial(root, first.id)).content, first.content);
  assert.equal(
    (await listProductMaterials(root, 'change')).snapshots.find((item) => item.id === first.id)
      .active,
    false,
  );
  const revisionsBeforeRecovery = await readdir(join(root, 'clinx/tasks/change/revisions'));
  await rm(join(root, '.clinx/product-materials/decisions/' + input.id + '.json'));
  assert.equal((await decideProductMaterial(root, input)).recovered, true);
  assert.deepEqual(
    await readdir(join(root, 'clinx/tasks/change/revisions')),
    revisionsBeforeRecovery,
  );
  assert.equal((await decideProductMaterial(root, adopted.input)).state, 'adopted');
  assert.equal(
    (await task(root)).context.find((item) => item.path === materialReferencePath(first)).use,
    'exclude',
    'old committed receipts never replay their old effect',
  );
});

test('ordinary knowledge JSON cannot acquire whole-configuration replacement capability', async (t) => {
  const root = await workspace(t);
  const definition = await exportWorkspaceDefinition(root);
  const record = await resource(
    root,
    JSON.stringify(definition.definition),
    'Knowledge containing JSON',
  );
  const saved = await resourceSnapshot(root, record);
  const read = await productMaterialRoute(
    {
      root,
      method: 'GET',
      pathname: '/api/product/materials/' + saved.id,
      searchParams: new URLSearchParams(),
    },
    {},
  );
  assert.equal(read.status, 200);
  assert.equal(read.body.definition, null);
  await assert.rejects(
    previewResourceWorkspace(root, saved.id, {
      bindings: [{ source: 'main', path: '.' }],
      expectedConfigDigest: definition.configDigest,
      reason: 'A JSON code example is not a configuration resource.',
    }),
    /explicitly declared/,
  );
  assert.equal((await exportWorkspaceDefinition(root)).configDigest, definition.configDigest);
});

test('archiving the selected configuration resource after preview prevents the pending local replacement', async (t) => {
  const root = await realpath(await workspace(t));
  const store = await mkdtemp(join(tmpdir(), 'clinx-definition-source-'));
  const credentials = await mkdtemp(join(tmpdir(), 'clinx-definition-credential-'));
  const team = await initTeamStore(store, { name: 'Isolated configuration sources' });
  const author = await addTeamMember(store, {
    id: 'definition-author',
    name: 'Definition author',
    role: 'maintainer',
  });
  const access = { mode: 'team', credential: author.credential, space: team.id };
  const original = await exportWorkspaceDefinition(root);
  const definition = structuredClone(original.definition);
  definition.checks[0].description = 'This change must stay unapplied after source archival.';
  const resource = (
    await createProductResource(
      store,
      {
        requestId: randomUUID(),
        resource: {
          type: 'workspace-definition',
          name: 'Reviewed portable settings',
          content: JSON.stringify(definition),
        },
      },
      access,
    )
  ).resource;
  const server = await startTeamServer(store);
  t.after(async () => {
    await server.close();
    await rm(store, { recursive: true, force: true });
    await rm(credentials, { recursive: true, force: true });
  });
  const credentialFile = join(credentials, 'author.json');
  await json(credentialFile, author);
  await chmod(credentialFile, 0o600);
  const connectionInput = {
    id: randomUUID(),
    name: 'Configuration team',
    origin: server.origin,
    credentialFile,
    allowLoopback: true,
  };
  const connectionPreview = await previewTeamConnection(root, connectionInput);
  const connection = (await saveTeamConnection(root, connectionInput, connectionPreview.digest))
    .record;
  const selected = (await readMaterialResourceCatalog(root, connection.id)).resources.find(
    (item) => item.id === resource.id,
  );
  const snapshot = await captureProductResource(root, {
    id: randomUUID(),
    resourceId: resource.id,
    connectionId: connection.id,
    expectedRevision: resource.revision,
    expectedDigest: selected.digest,
  });
  const input = {
    bindings: [{ source: 'main', path: '.' }],
    expectedConfigDigest: original.configDigest,
    reason: 'Apply only while the exact reviewed resource remains available.',
  };
  const preview = await previewResourceWorkspace(root, snapshot.id, input);
  const before = await readFile(join(root, 'clinx.config.json'));
  const originalFetch = globalThis.fetch;
  let archived = false;
  let exactResourceReads = 0;
  const exactUrl = server.origin + '/api/product/resources/' + resource.id;
  globalThis.fetch = async (request, options) => {
    const response = await originalFetch(request, options);
    const url =
      typeof request === 'string' ? request : request instanceof URL ? request.href : request.url;
    if (url === exactUrl && (options?.method ?? 'GET') === 'GET') {
      exactResourceReads++;
      if (!archived) {
        archived = true;
        await updateProductResource(
          store,
          resource.id,
          {
            requestId: randomUUID(),
            expectedRevision: 1,
            changes: { status: 'archived' },
          },
          access,
        );
      }
    }
    return response;
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const decision = {
    id: randomUUID(),
    ...input,
    expectedPreviewDigest: preview.resourcePreviewDigest,
  };
  await assert.rejects(
    applyResourceWorkspace(root, snapshot.id, decision),
    /resource or team connection changed|archived/,
  );
  assert.equal(archived, true);
  assert.equal(
    exactResourceReads,
    2,
    'the write stage rechecks the resource after the earlier active read',
  );
  assert.deepEqual(await readFile(join(root, 'clinx.config.json')), before);
  assert.equal((await readResourceWorkspaceDecision(root, decision.id)).state, 'unconfirmed');
});
