import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cli, json, put } from './helpers.mjs';
import { startReview } from '../dist/review.js';
import { exportWorkspaceDefinition } from '../dist/workspace-definition.js';

async function project(configured = false) {
  const root = await mkdtemp(join(tmpdir(), 'clinx-reuse-entry-'));
  await put(join(root, 'src/app.txt'), 'original');
  await put(join(root, 'src/rules.md'), 'Original project rule.');
  if (configured)
    await json(join(root, 'clinx.config.json'), {
      version: 1,
      name: 'shared-work',
      sources: [{ id: 'main', path: '.', inputs: ['src'], exclude: [] }],
      context: [
        { source: 'main', path: 'src/rules.md', description: 'Project rule', when: ['always'] },
      ],
      checks: [
        {
          id: 'unit',
          source: 'main',
          description: 'Explicitly run when needed',
          command: [
            process.execPath,
            '-e',
            "require('node:fs').writeFileSync('must-not-run', 'ran')",
          ],
          result: { format: 'exit-code' },
        },
      ],
    });
  return root;
}
function headers(server, origin = server.origin) {
  return {
    Authorization: 'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
    Origin: origin,
    'Content-Type': 'application/json',
  };
}
async function call(server, route, value, origin) {
  const response = await fetch(server.origin + route, {
    method: value === undefined ? 'GET' : 'POST',
    headers: headers(server, origin),
    ...(value === undefined ? {} : { body: JSON.stringify(value) }),
  });
  return { status: response.status, data: await response.json() };
}
test('installed CLI entry exports and reuses methods on a second workspace without executing them', async () => {
  const first = await project(true),
    second = await project();
  const exported = cli(first, 'workspace', 'export');
  assert.equal(exported.status, 0, exported.err);
  assert.equal('path' in exported.out.definition.sources[0], false);
  assert.equal(exported.out.definition.checks.length, 1);
  const input = {
    definition: exported.out.definition,
    bindings: [{ source: 'main', path: '.' }],
    expectedConfigDigest: null,
    reason: 'Reuse the reviewed team setup on this machine',
  };
  const file = join(second, 'binding.json');
  await json(file, input);
  const preview = cli(second, 'workspace', 'preview', '--file', file);
  assert.equal(preview.status, 0, preview.err);
  assert.equal(preview.out.executed, false);
  assert.equal((await readdir(second)).includes('clinx.config.json'), false);
  await json(file, { ...input, expectedPreviewDigest: preview.out.digest });
  const applied = cli(second, 'workspace', 'apply', '--file', file);
  assert.equal(applied.status, 0, applied.err);
  const saved = JSON.parse(await readFile(join(second, 'clinx.config.json'), 'utf8'));
  assert.equal(saved.sources[0].path, '.');
  assert.deepEqual(saved.checks, exported.out.definition.checks);
  assert.deepEqual(saved.context, exported.out.definition.context);
  assert.equal((await readdir(second)).includes('must-not-run'), false);
  assert.equal(cli(second, 'workspace', 'preview').status, 3);
});
test('reusable setup pages remain public shells while local definition reads require authentication', async (t) => {
  const root = await project(true);
  const server = await startReview(root);
  t.after(() => server.stop());
  const page = await fetch(server.origin + '/workspace-definition');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /sha256-/);
  const text = await page.text();
  assert.doesNotMatch(text, /Original project rule/);
  assert.equal((await fetch(server.origin + '/api/workspace-definition')).status, 401);
  const current = await call(server, '/api/workspace-definition');
  assert.equal(current.status, 200);
  assert.equal(current.data.state, 'valid');
  assert.equal(current.data.allowApply, false);
  assert.equal(current.data.definition.name, 'shared-work');
  assert.equal((await call(server, '/tasks/change/api/workspace-definition')).status, 404);
  const workspacePage = await fetch(server.origin + '/workspace');
  assert.match(await workspacePage.text(), /href="\/workspace-definition"/);
});
test('creation and replacement use the existing distinct metadata capabilities and preserve origin checks', async (t) => {
  const source = await project(true),
    root = await project();
  const definition = (await exportWorkspaceDefinition(source)).definition;
  const disabled = await startReview(root, undefined, { allowWorkspaceSetup: true });
  const createOnly = await startReview(root, undefined, {
    allowWorkspaceSetup: true,
    allowCheckWrites: true,
  });
  t.after(() => disabled.stop());
  t.after(() => createOnly.stop());
  const input = {
    definition,
    bindings: [{ source: 'main', path: '.' }],
    expectedConfigDigest: null,
    reason: 'Initial reuse',
  };
  assert.equal((await call(disabled, '/api/workspace-definition')).data.allowApply, false);
  assert.equal((await call(disabled, '/api/workspace-definition/preview', input)).status, 403);
  assert.equal(
    (
      await call(
        createOnly,
        '/api/workspace-definition/preview',
        input,
        'https://unrelated.invalid',
      )
    ).status,
    403,
  );
  assert.equal((await call(createOnly, '/api/workspace-definition')).data.allowApply, true);
  const preview = await call(createOnly, '/api/workspace-definition/preview', input);
  assert.equal(preview.status, 200, JSON.stringify(preview.data));
  assert.equal(
    (
      await call(createOnly, '/api/workspace-definition', {
        ...input,
        expectedPreviewDigest: preview.data.digest,
      })
    ).status,
    200,
  );
  const current = await call(createOnly, '/api/workspace-definition');
  assert.equal(current.data.allowApply, false);
  const replacement = {
    ...input,
    expectedConfigDigest: current.data.configDigest,
    reason: 'Reviewed update',
  };
  assert.equal(
    (await call(createOnly, '/api/workspace-definition/preview', replacement)).status,
    403,
  );
  assert.equal((await readdir(root)).includes('must-not-run'), false);
  const full = await startReview(root, undefined, {
    allowWorkspaceSetup: true,
    allowCheckWrites: true,
    allowSourceRegistration: true,
    allowSourceRelocation: true,
  });
  t.after(() => full.stop());
  assert.equal((await call(full, '/api/workspace-definition')).data.allowApply, true);
  assert.equal((await call(full, '/api/workspace-definition/preview', replacement)).status, 200);
});
