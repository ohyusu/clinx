import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, symlink, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { put, json, fixture } from './helpers.mjs';
import { workspaceInputs } from '../dist/workspace-inputs.js';
import { startReview } from '../dist/review.js';

async function bare() {
  const root = await mkdtemp(join(tmpdir(), 'clinx-choose-inputs-'));
  await put(join(root, 'src/original.txt'), 'original');
  return root;
}
test('input browsing lists only the explicitly selected directory without reading or executing project files', async () => {
  const parent = await bare(),
    root = join(parent, 'workspace'),
    source = join(parent, 'project');
  await mkdir(root);
  await mkdir(source);
  await put(join(source, 'src/original.txt'), 'original');
  await put(join(source, 'package.json'), '{not parsed');
  await put(join(source, '.env'), 'private fixture');
  await put(join(source, 'node_modules/ignored.txt'), 'generated');
  await symlink(join(parent, 'src'), join(source, 'linked'));
  const before = await readdir(root),
    list = await workspaceInputs(root, { path: '../project' });
  assert.equal(list.executed, false);
  assert.equal(list.recursive, false);
  assert.deepEqual(list.entries, [
    { name: 'src', kind: 'directory' },
    { name: 'package.json', kind: 'file' },
  ]);
  assert.equal(list.omitted, 3);
  assert.deepEqual(await readdir(root), before);
  assert.equal(await readFile(join(source, 'package.json'), 'utf8'), '{not parsed');
});
test('input browsing is bounded, exposes truncation and does not traverse child folders', async () => {
  const root = await bare();
  for (let i = 0; i < 140; i++) await mkdir(join(root, 'folder-' + i));
  const list = await workspaceInputs(root, { path: '.' });
  assert.equal(list.entries.length, 128);
  assert.equal(list.truncated, true);
  assert.ok(list.entries.every((x) => !x.name.includes('/')));
});
test('existing or invalid configuration and invalid requests cannot use initial setup browsing', async () => {
  const root = await bare();
  await assert.rejects(workspaceInputs(root, { path: '.', extra: true }));
  await assert.rejects(workspaceInputs(root, { path: 'missing' }));
  await assert.rejects(workspaceInputs(root, { path: 'src/original.txt' }));
  await put(join(root, 'clinx.config.json'), '{bad');
  await assert.rejects(workspaceInputs(root, { path: '.' }));
  const configured = await fixture();
  await assert.rejects(workspaceInputs(configured, { path: '.' }), /already exists/);
});
const call = async (server, body, origin = server.origin, path = '/api/workspace/inputs') => {
  const response = await fetch(server.origin + path, {
    method: 'POST',
    headers: {
      Authorization:
        'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
      Origin: origin,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
};
test('directory listing requires setup opt-in, token and same origin and never creates configuration', async (t) => {
  const root = await bare(),
    read = await startReview(root, undefined, {}),
    write = await startReview(root, undefined, { allowWorkspaceSetup: true });
  t.after(async () => {
    await read.stop();
    await write.stop();
  });
  assert.equal((await call(read, { path: '.' })).status, 403);
  assert.equal((await call(write, { path: '.' }, 'https://other.invalid')).status, 403);
  assert.equal(
    (await fetch(write.origin + '/api/workspace/inputs', { method: 'POST', body: '{}' })).status,
    401,
  );
  assert.equal(
    (await call(write, { path: '.' }, write.origin, '/tasks/other/api/workspace/inputs')).status,
    403,
  );
  const result = await call(write, { path: '.' });
  assert.equal(result.status, 200);
  assert.equal(result.data.executed, false);
  assert.equal((await readdir(root)).includes('clinx.config.json'), false);
  assert.equal((await readdir(root)).includes('.clinx'), false);
});
test('adding another project can browse its inputs with separate registration permission', async (t) => {
  const root = await fixture();
  await put(join(root, 'service/src/App.java'), 'class App {}');
  await put(join(root, 'service/.env'), 'not listed');
  const setup = await startReview(root, undefined, { allowWorkspaceSetup: true });
  const register = await startReview(root, undefined, { allowSourceRegistration: true });
  t.after(async () => {
    await setup.stop();
    await register.stop();
  });
  const route = '/api/source-registrations/inputs';
  const before = await readFile(join(root, 'clinx.config.json'), 'utf8');
  assert.equal((await call(setup, { path: 'service' }, setup.origin, route)).status, 403);
  assert.equal(
    (await call(register, { path: 'service' }, 'https://other.invalid', route)).status,
    403,
  );
  const result = await call(register, { path: 'service' }, register.origin, route);
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.entries, [{ name: 'src', kind: 'directory' }]);
  assert.equal(result.data.executed, false);
  assert.equal(await readFile(join(root, 'clinx.config.json'), 'utf8'), before);
});
