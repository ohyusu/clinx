import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, mkdir, symlink, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Script } from 'node:vm';
import { put, json, fixture } from './helpers.mjs';
import {
  previewWorkspaceSetup,
  createWorkspaceConfiguration,
  workspaceConfiguration,
} from '../dist/workspace.js';
import { reviewWorkspace } from '../dist/review-workspace.js';
import { workspaceHtml, workspacePolicy } from '../dist/review-workspace-ui.js';
import { startReview } from '../dist/review.js';
const bare = async () => {
  const root = await mkdtemp(join(tmpdir(), 'clinx-setup-'));
  await put(join(root, 'src/app.txt'), 'existing source');
  await json(join(root, 'package.json'), { scripts: { test: 'node dangerous.js' } });
  return root;
};
const setup = () => ({
  name: 'existing-work',
  sources: [{ id: 'main', path: '.', inputs: ['src'], exclude: [] }],
});

test('static setup reads actual candidates and previews explicit files without running scripts or writing', async () => {
  const root = await bare();
  const info = await reviewWorkspace(root);
  assert.equal(info.state, 'absent');
  assert.equal(info.discovery.executed, false);
  assert.deepEqual(info.discovery.candidates[0].command, ['npm', 'run', 'test']);
  const before = await readdir(root);
  const preview = await previewWorkspaceSetup(root, setup());
  assert.equal(preview.sources[0].files, 1);
  assert.equal(preview.sources[0].root, await realpath(root));
  assert.deepEqual(preview.config.checks, []);
  assert.deepEqual(await readdir(root), before);
});
test('explicit setup creates only configuration, survives identical retry and preserves existing data', async () => {
  const root = await bare(),
    preview = await previewWorkspaceSetup(root, setup()),
    request = { setup: setup(), expectedDigest: preview.digest };
  const result = await createWorkspaceConfiguration(root, request);
  assert.equal(result.alreadyConfigured, false);
  const bytes = await readFile(join(root, 'clinx.config.json'));
  assert.deepEqual(JSON.parse(bytes), preview.config);
  assert.equal((await createWorkspaceConfiguration(root, request)).alreadyConfigured, true);
  assert.deepEqual(await readFile(join(root, 'clinx.config.json')), bytes);
  assert.deepEqual(await readdir(join(root, '.clinx')), []);
  assert.equal(await readFile(join(root, 'src/app.txt'), 'utf8'), 'existing source');
  await assert.rejects(
    createWorkspaceConfiguration(root, { ...request, setup: { ...setup(), name: 'different' } }),
    /already exists/,
  );
  assert.deepEqual(await readFile(join(root, 'clinx.config.json')), bytes);
  assert.equal((await reviewWorkspace(root)).state, 'valid');
});
test('changed inputs, invalid scopes and injected checks do not publish configuration', async () => {
  const root = await bare(),
    preview = await previewWorkspaceSetup(root, setup());
  await put(join(root, 'src/app.txt'), 'changed');
  await assert.rejects(
    createWorkspaceConfiguration(root, { setup: setup(), expectedDigest: preview.digest }),
    /changed since inspection/,
  );
  for (const input of [
    { ...setup(), sources: [] },
    { ...setup(), checks: [{ command: ['bad'] }] },
    { ...setup(), sources: [{ id: 'main', path: '.', inputs: ['../outside'] }] },
    { ...setup(), sources: [{ id: 'main', path: 'missing', inputs: ['src'] }] },
  ])
    await assert.rejects(previewWorkspaceSetup(root, input));
  await mkdir(join(root, 'empty'));
  await assert.rejects(
    previewWorkspaceSetup(root, {
      ...setup(),
      sources: [{ id: 'main', path: '.', inputs: ['empty'] }],
    }),
    /contains no files/,
  );
  assert.equal((await readdir(root)).includes('clinx.config.json'), false);
  assert.equal((await readdir(root)).includes('.clinx'), false);
});
test('malformed and symlink configurations are retained and never treated as absence', async () => {
  for (const linked of [false, true]) {
    const root = await bare();
    if (linked) {
      await put(join(root, 'original'), 'not configuration');
      await symlink('original', join(root, 'clinx.config.json'));
    } else await put(join(root, 'clinx.config.json'), '{bad');
    const info = await reviewWorkspace(root);
    assert.equal(info.state, 'invalid');
    assert.ok(info.configurationIssue);
    await assert.rejects(
      createWorkspaceConfiguration(root, { setup: setup(), expectedDigest: 'a'.repeat(64) }),
    );
    assert.equal((await readdir(root)).includes('.clinx'), false);
    assert.equal(
      await readFile(join(root, 'clinx.config.json'), 'utf8'),
      linked ? 'not configuration' : '{bad',
    );
  }
});
test('explicit sibling sources are resolved and bound without inspecting unrelated siblings', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'clinx-setup-siblings-')),
    root = join(parent, 'coord'),
    source = join(parent, 'client');
  await mkdir(root);
  await put(join(source, 'src/native.txt'), 'original');
  await mkdir(join(parent, 'unrelated'));
  const input = {
    name: 'two-roots',
    sources: [{ id: 'client', path: '../client', inputs: ['src'] }],
  };
  const preview = await previewWorkspaceSetup(root, input);
  assert.equal(preview.sources[0].root, await realpath(source));
  await createWorkspaceConfiguration(root, { setup: input, expectedDigest: preview.digest });
  assert.equal((await workspaceConfiguration(root)).config.sources[0].path, '../client');
  assert.deepEqual(await readdir(join(parent, 'unrelated')), []);
});
test('explicit discovery in an already connected workspace finds other Git candidates without changing configuration', async () => {
  const root = await bare();
  await put(join(root, 'console/.git/HEAD'), 'ref: refs/heads/main');
  await put(join(root, 'console/src/index.js'), 'export const value=1;');
  await json(join(root, 'console/package.json'), { scripts: { test: 'node --test' } });
  await put(join(root, 'backend/.git/HEAD'), 'ref: refs/heads/main');
  await put(join(root, 'backend/pom.xml'), '<project/>');
  const input = {
    name: 'connected',
    sources: [{ id: 'console', path: 'console', inputs: ['src', 'package.json'] }],
  };
  const preview = await previewWorkspaceSetup(root, input);
  await createWorkspaceConfiguration(root, { setup: input, expectedDigest: preview.digest });
  const before = await readFile(join(root, 'clinx.config.json'), 'utf8');
  assert.deepEqual(
    (await reviewWorkspace(root)).discovery.sources.map((s) => s.id),
    ['console'],
  );
  const discovery = (await reviewWorkspace(root, true)).discovery;
  assert.deepEqual(
    discovery.sources.map((s) => s.origin),
    ['configured', 'discovered'],
  );
  assert.equal(discovery.sources[1].location, 'backend');
  assert.equal(discovery.candidates.filter((c) => c.source === discovery.sources[1].id).length, 3);
  assert.equal(await readFile(join(root, 'clinx.config.json'), 'utf8'), before);
});

test('another writer cannot be overwritten after preview', async () => {
  const root = await bare(),
    preview = await previewWorkspaceSetup(root, setup());
  await put(join(root, 'clinx.config.json'), 'user changed this file');
  await assert.rejects(
    createWorkspaceConfiguration(root, { setup: setup(), expectedDigest: preview.digest }),
  );
  assert.equal(await readFile(join(root, 'clinx.config.json'), 'utf8'), 'user changed this file');
});
const call = async (s, path, method = 'GET', body, origin = s.origin) => {
  const response = await fetch(s.origin + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + new URLSearchParams(new URL(s.url).hash.slice(1)).get('token'),
      Origin: origin,
      'Content-Type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, data: await response.json() };
};
test('setup is independent opt-in with authenticated root-only routes and no task/execution authority', async () => {
  const root = await bare(),
    read = await startReview(root, undefined, { allowTaskWrites: true, allowChecks: true }),
    write = await startReview(root, undefined, { allowWorkspaceSetup: true });
  try {
    assert.equal((await call(read, '/api/workspace')).data.allowWorkspaceSetup, false);
    assert.equal((await call(read, '/api/workspace/preview', 'POST', setup())).status, 403);
    assert.equal((await fetch(write.origin + '/api/workspace')).status, 401);
    assert.equal(
      (await call(write, '/api/workspace/preview', 'POST', setup(), 'https://unrelated.invalid'))
        .status,
      403,
    );
    assert.equal((await call(write, '/tasks/other/api/workspace')).status, 404);
    const preview = await call(write, '/api/workspace/preview', 'POST', setup());
    assert.equal(preview.status, 200);
    assert.equal(
      (
        await call(write, '/api/workspace', 'POST', {
          setup: setup(),
          expectedDigest: preview.data.digest,
        })
      ).status,
      200,
    );
    assert.equal((await call(write, '/api/tasks', 'POST', {})).status, 403);
    assert.equal((await call(write, '/tasks/any/api/executions', 'POST', {})).status, 403);
  } finally {
    await read.stop();
    await write.stop();
  }
  const configured = await fixture();
  await assert.rejects(
    startReview(configured, 'change', { allowWorkspaceSetup: true }),
    /without a task ID/,
  );
});
test('workspace shell compiles under the correct CSP without inline event handlers', () => {
  for (const locale of ['en', 'zh-CN']) {
    const html = workspaceHtml(locale),
      script = html.match(/<script>([\s\S]*)<\/script>/)[1];
    new Script(script);
    assert.ok(
      workspacePolicy.includes(
        "'sha256-" + createHash('sha256').update(script).digest('base64') + "'",
      ),
    );
    assert.doesNotMatch(html.split('<script>')[0], /onsubmit=/);
  }
});
