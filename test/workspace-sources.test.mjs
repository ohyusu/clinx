import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { createHash } from 'node:crypto';
import { Script, createContext, runInContext } from 'node:vm';
import { fixture, put, json, cli } from './helpers.mjs';
import {
  previewSourceRegistration,
  saveSourceRegistration,
  sourceLocationCatalog,
  previewSourceLocation,
  saveSourceLocation,
} from '../dist/workspace-sources.js';
import { sourcesHtml, sourcesPolicy } from '../dist/review-sources-ui.js';
import { startReview } from '../dist/review.js';
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function setup() {
  const root = await fixture((config) => {
    config.sources[0].inputs = ['src'];
  });
  const taskFile = join(root, 'clinx/tasks/change/contract.json');
  await json(taskFile, { ...JSON.parse(await fs.readFile(taskFile, 'utf8')), sources: ['main'] });
  await put(join(root, 'candidate/src/input.txt'), 'baseline');
  const catalog = await sourceLocationCatalog(root);
  return {
    root,
    input: {
      expectedConfigDigest: catalog.configDigest,
      source: 'main',
      path: 'candidate',
      reason: 'Use the reviewed isolated checkout',
    },
  };
}
async function save(root, input) {
  const preview = await previewSourceLocation(root, input);
  return saveSourceLocation(root, { ...input, expectedPreviewDigest: preview.digest });
}
test('source location preview compares selected bytes; save changes only the locator, preserves mode and raw bytes, and never executes', async () => {
  const { root, input: baseInput } = await setup();
  const path = join(root, 'clinx.config.json');
  const config = JSON.parse(await fs.readFile(path));
  config.$schema = './schemas/config.schema.json';
  config.checks[0].command = [
    process.execPath,
    '-e',
    "require('fs').writeFileSync('must-not-run','bad')",
  ];
  await json(path, config);
  await fs.chmod(path, 0o640);
  const original = await fs.readFile(path),
    originalInfo = await fs.stat(path),
    task = await fs.readFile(join(root, 'clinx/tasks/change/contract.json'));
  const input = { ...baseInput, expectedConfigDigest: sha(original) };
  const preview = await previewSourceLocation(root, input);
  assert.equal(preview.comparison, 'matches');
  assert.deepEqual(preview.differences, { total: 0, listed: [], truncated: false });
  assert.equal(preview.before.files, 1);
  assert.equal(preview.after.files, 1);
  assert.equal(preview.executed, false);
  assert.equal(preview.readiness, 'not-checked');
  assert.equal(preview.after.root, await fs.realpath(join(root, 'candidate')));
  assert.equal(preview.checks[0].cwd, preview.after.root);
  assert.equal((await fs.readdir(root)).includes('.clinx'), false);
  const saved = await saveSourceLocation(root, { ...input, expectedPreviewDigest: preview.digest });
  const updated = JSON.parse(await fs.readFile(path));
  config.sources[0].path = 'candidate';
  assert.deepEqual(updated, config);
  const info = await fs.stat(path);
  assert.equal(info.mode & 0o777, 0o640);
  assert.equal(info.uid, originalInfo.uid);
  assert.equal(info.gid, originalInfo.gid);
  const history = JSON.parse(await fs.readFile(join(root, saved.revision)));
  assert.equal(history.previousText, original.toString());
  assert.equal(history.previousDigest, sha(original));
  assert.equal(history.nextDigest, sha(await fs.readFile(path)));
  assert.equal(history.phase, 'prepared');
  assert.equal(history.source, 'main');
  assert.deepEqual(await fs.readFile(join(root, 'clinx/tasks/change/contract.json')), task);
  assert.equal((await fs.readdir(root)).includes('must-not-run'), false);
  assert.equal((await fs.readdir(join(root, '.clinx'))).includes('runs'), false);
  await assert.rejects(
    saveSourceLocation(root, { ...input, expectedPreviewDigest: preview.digest }),
    /configuration changed/,
  );
  const unchanged = {
    ...input,
    expectedConfigDigest: (await sourceLocationCatalog(root)).configDigest,
  };
  assert.equal((await save(root, unchanged)).unchanged, true);
  assert.equal((await fs.readdir(join(root, '.clinx/config-revisions'))).length, 1);
});
test('relocation preserves historical receipts and only changed selected inputs make them stale', async () => {
  const { root, input } = await setup();
  const run = cli(root, 'verify', 'change', '--run');
  assert.equal(run.status, 0, run.err);
  const receipt = await fs.readFile(join(root, run.out.receipt));
  await save(root, input);
  const same = cli(root, 'delivery', 'change', '--receipt', run.out.receipt);
  assert.equal(same.out.delivery.receipt.verdict.applicability, 'current');
  await put(join(root, 'candidate/src/input.txt'), 'changed');
  const changed = cli(root, 'delivery', 'change', '--receipt', run.out.receipt);
  assert.equal(changed.out.delivery.receipt.verdict.applicability, 'stale');
  assert.notEqual(changed.out.delivery.receipt.verdict.decision, 'supported');
  assert.deepEqual(await fs.readFile(join(root, run.out.receipt)), receipt);
});
test('a missing previous directory and missing peer are explicit gaps; a new location can still be repaired', async () => {
  const { root } = await setup();
  const path = join(root, 'clinx.config.json');
  const config = JSON.parse(await fs.readFile(path));
  config.sources[0].path = 'no-longer-present';
  config.sources.push({ id: 'peer', path: 'also-missing', inputs: ['src'] });
  await json(path, config);
  const input = {
    source: 'main',
    path: 'candidate',
    reason: 'Restore source access',
    expectedConfigDigest: (await sourceLocationCatalog(root)).configDigest,
  };
  const preview = await previewSourceLocation(root, input);
  assert.equal(preview.comparison, 'unavailable');
  assert.equal(preview.differences, null);
  assert.equal(preview.before.digest, null);
  assert.match(preview.before.issue, /ENOENT/);
  assert.match(preview.peers[0].issue, /ENOENT/);
  await saveSourceLocation(root, { ...input, expectedPreviewDigest: preview.digest });
  assert.equal((await sourceLocationCatalog(root)).sources[0].path, 'candidate');
});
test('preview detects changed inputs and absent check directories without inventing readiness', async () => {
  const { root } = await setup();
  await put(join(root, 'candidate/src/second.txt'), 'new input');
  const config = JSON.parse(await fs.readFile(join(root, 'clinx.config.json')));
  config.checks[0].cwd = 'missing';
  await json(join(root, 'clinx.config.json'), config);
  const input = {
    source: 'main',
    path: 'candidate',
    reason: 'Inspect destination',
    expectedConfigDigest: (await sourceLocationCatalog(root)).configDigest,
  };
  const preview = await previewSourceLocation(root, input);
  assert.equal(preview.comparison, 'changed');
  assert.equal(preview.after.files, 2);
  assert.deepEqual(preview.differences.listed, [
    { path: 'src/second.txt', change: 'added', kind: 'file' },
  ]);
  assert.match(preview.checks[0].issue, /ENOENT/);
  assert.equal(preview.readiness, 'not-checked');
});
test('unknown IDs, new input selectors, duplicate locations, empty inputs, escapes and symlinked inputs are rejected before writes', async () => {
  const { root, input } = await setup();
  for (const invalid of [
    { ...input, source: 'unknown' },
    { ...input, inputs: ['elsewhere'] },
    { ...input, path: ' ' },
    { ...input, reason: ' ' },
    { ...input, path: 'missing' },
    { ...input, path: 'src/input.txt' },
  ])
    await assert.rejects(previewSourceLocation(root, invalid));
  await fs.rm(join(root, 'candidate/src/input.txt'));
  await assert.rejects(previewSourceLocation(root, input), /contains no files/);
  await fs.symlink(join(root, 'src/input.txt'), join(root, 'candidate/src/input.txt'));
  await assert.rejects(previewSourceLocation(root, input), /symlink/);
  await fs.unlink(join(root, 'candidate/src/input.txt'));
  await put(join(root, 'candidate/src/input.txt'), 'baseline');
  const config = JSON.parse(await fs.readFile(join(root, 'clinx.config.json')));
  config.sources.push({ id: 'peer', path: 'candidate', inputs: ['src'] });
  await json(join(root, 'clinx.config.json'), config);
  await assert.rejects(
    previewSourceLocation(root, {
      ...input,
      expectedConfigDigest: (await sourceLocationCatalog(root)).configDigest,
    }),
    /alias|symlink/i,
  );
  config.sources.pop();
  config.sources[0].inputs = ['../outside'];
  await json(join(root, 'clinx.config.json'), config);
  await assert.rejects(
    previewSourceLocation(root, {
      ...input,
      expectedConfigDigest: (await sourceLocationCatalog(root)).configDigest,
    }),
  );
  assert.equal((await fs.readdir(root)).includes('.clinx'), false);
});
test('old or new input changes, locator retargeting, and configuration changes reject a stale preview', async () => {
  for (const change of ['old', 'new', 'config', 'symlink']) {
    const { root, input } = await setup();
    if (change === 'symlink') {
      await fs.symlink('candidate', join(root, 'selected'));
      input.path = 'selected';
    }
    const preview = await previewSourceLocation(root, input);
    const bytes = await fs.readFile(join(root, 'clinx.config.json'));
    if (change === 'old') await put(join(root, 'src/input.txt'), 'edited old source');
    if (change === 'new') await put(join(root, 'candidate/src/input.txt'), 'edited candidate');
    if (change === 'config') await fs.appendFile(join(root, 'clinx.config.json'), ' ');
    if (change === 'symlink') {
      await put(join(root, 'another/src/input.txt'), 'baseline');
      await fs.unlink(join(root, 'selected'));
      await fs.symlink('another', join(root, 'selected'));
    }
    await assert.rejects(
      saveSourceLocation(root, { ...input, expectedPreviewDigest: preview.digest }),
      /changed since inspection/,
    );
    if (change !== 'config')
      assert.deepEqual(await fs.readFile(join(root, 'clinx.config.json')), bytes);
    assert.equal((await fs.readdir(root)).includes('.clinx'), false);
  }
});
for (const afterRename of [false, true])
  test(
    'source relocation preserves recoverable history when publication throws ' + afterRename,
    async () => {
      const { root, input } = await setup(),
        preview = await previewSourceLocation(root, input),
        path = join(root, 'clinx.config.json'),
        bytes = await fs.readFile(path),
        rename = fs.rename;
      fs.rename = async (...args) => {
        if (afterRename) await rename(...args);
        throw Error('Injected publication uncertainty');
      };
      syncBuiltinESMExports();
      try {
        await assert.rejects(
          saveSourceLocation(root, { ...input, expectedPreviewDigest: preview.digest }),
          /Injected publication/,
        );
      } finally {
        fs.rename = rename;
        syncBuiltinESMExports();
      }
      const files = await fs.readdir(join(root, '.clinx/config-revisions'));
      assert.equal(files.length, 1);
      const record = JSON.parse(await fs.readFile(join(root, '.clinx/config-revisions', files[0])));
      assert.equal(record.previousText, bytes.toString());
      assert.equal(record.phase, 'prepared');
      assert.equal(
        (await fs.readdir(root)).some((name) => name.startsWith('.clinx-config-')),
        false,
      );
      if (afterRename) {
        assert.equal((await sourceLocationCatalog(root)).sources[0].path, 'candidate');
        await assert.rejects(
          saveSourceLocation(root, { ...input, expectedPreviewDigest: preview.digest }),
          /configuration changed/,
        );
      } else assert.deepEqual(await fs.readFile(path), bytes);
    },
  );
async function patchLocation(server, input) {
  return fetch(server.origin + '/api/source-locations', {
    method: 'PATCH',
    headers: {
      Authorization:
        'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
      'Content-Type': 'application/json',
      Origin: server.origin,
    },
    body: JSON.stringify(input),
  });
}
test('source relocation exposes only an exact pre-publication refusal and accepts a fresh review', async (t) => {
  const { root, input } = await setup();
  const server = await startReview(root, undefined, { allowSourceRelocation: true });
  t.after(() => server.stop());
  const preview = await previewSourceLocation(root, input);
  const submission = { ...input, expectedPreviewDigest: preview.digest };
  await fs.appendFile(join(root, 'clinx.config.json'), '\n');
  const rejected = await patchLocation(server, submission);
  assert.equal(rejected.status, 409);
  const refusal = await rejected.json();
  assert.equal(refusal.relocation.state, 'not-recorded');
  assert.deepEqual(refusal.relocation.input, submission);
  assert.equal((await sourceLocationCatalog(root)).sources[0].path, '.');
  const fresh = {
    ...input,
    expectedConfigDigest: (await sourceLocationCatalog(root)).configDigest,
  };
  const reviewed = await previewSourceLocation(root, fresh);
  const saved = await patchLocation(server, { ...fresh, expectedPreviewDigest: reviewed.digest });
  assert.equal(saved.status, 200);
  assert.equal((await sourceLocationCatalog(root)).sources[0].path, 'candidate');
});
for (const afterRename of [false, true])
  test(
    'source relocation publication uncertainty never claims not-recorded ' + afterRename,
    async (t) => {
      const { root, input } = await setup();
      const preview = await previewSourceLocation(root, input);
      const server = await startReview(root, undefined, { allowSourceRelocation: true });
      t.after(() => server.stop());
      const target = await fs.realpath(join(root, 'clinx.config.json'));
      const before = await fs.readFile(target);
      const rename = fs.rename;
      let publications = 0;
      fs.rename = async (...args) => {
        if (String(args[1]) !== target) return rename(...args);
        publications++;
        if (afterRename) await rename(...args);
        throw Error('Injected source relocation publication uncertainty');
      };
      syncBuiltinESMExports();
      try {
        const response = await patchLocation(server, {
          ...input,
          expectedPreviewDigest: preview.digest,
        });
        assert.equal(response.status, 400);
        const failure = await response.json();
        assert.match(failure.error, /publication uncertainty/);
        assert.equal(failure.relocation, undefined);
      } finally {
        fs.rename = rename;
        syncBuiltinESMExports();
      }
      assert.equal(publications, 1);
      if (afterRename)
        assert.equal((await sourceLocationCatalog(root)).sources[0].path, 'candidate');
      else assert.deepEqual(await fs.readFile(target), before);
    },
  );

test('source relocation has independent same-origin workspace-only permission', async (t) => {
  const { root, input } = await setup();
  const readonly = await startReview(root, undefined, {
      allowTaskWrites: true,
      allowCheckWrites: true,
      allowWorkspaceSetup: true,
      allowFeedback: true,
      allowChecks: true,
    }),
    writer = await startReview(root, undefined, { allowSourceRelocation: true });
  t.after(() => readonly.stop());
  t.after(() => writer.stop());
  const call = async (server, path, method = 'GET', value, extra = {}) => {
    const result = await fetch(server.origin + path, {
      method,
      headers: {
        Authorization:
          'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
        Origin: server.origin,
        'Content-Type': 'application/json',
        ...extra,
      },
      ...(value ? { body: JSON.stringify(value) } : {}),
    });
    return { status: result.status, data: await result.json() };
  };
  assert.equal((await fetch(writer.origin + '/api/source-locations')).status, 401);
  assert.equal(
    (await fetch(writer.origin + '/sources')).headers.get('content-security-policy'),
    sourcesPolicy,
  );
  assert.equal((await call(readonly, '/api/source-locations')).data.allowSourceRelocation, false);
  assert.equal((await call(readonly, '/api/source-locations/preview', 'POST', input)).status, 403);
  assert.equal(
    (
      await call(writer, '/api/source-locations/preview', 'POST', input, {
        Origin: 'https://invalid.example',
      })
    ).status,
    403,
  );
  const preview = await call(writer, '/api/source-locations/preview', 'POST', input);
  assert.equal(preview.status, 200);
  assert.equal(
    (
      await call(writer, '/api/source-locations', 'PATCH', {
        ...input,
        expectedPreviewDigest: preview.data.digest,
      })
    ).status,
    200,
  );
  assert.equal((await call(writer, '/tasks/change/api/source-locations')).status, 404);
  assert.equal((await call(writer, '/api/check-catalog', 'PATCH', {})).status, 403);
  assert.equal((await call(writer, '/tasks/change/api/executions', 'POST', {})).status, 403);
  await assert.rejects(
    startReview(root, 'change', { allowSourceRelocation: true }),
    /without a task ID/,
  );
});
test('source location shells compile under CSP and include comparison limitations', () => {
  for (const locale of ['en', 'zh-CN']) {
    const html = sourcesHtml(locale),
      script = html.match(/<script>([\s\S]*)<\/script>/)[1];
    new Script(script);
    assert.ok(
      sourcesPolicy.includes(
        "'sha256-" + createHash('sha256').update(script).digest('base64') + "'",
      ),
    );
    assert.doesNotMatch(html.split('<script>')[0], /\son\w+=/);
    assert.doesNotMatch(html, /Fixture change/);
  }
});
function client() {
  const elements = new Map(),
    requests = [];
  const node = () => ({
    children: [],
    value: '',
    textContent: '',
    checked: false,
    disabled: false,
    classList: { toggle() {} },
    append(...children) {
      this.children.push(...children);
    },
    replaceChildren(...children) {
      this.children = children;
    },
  });
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, node());
    return elements.get(id);
  };
  const context = createContext({
    document: {
      documentElement: { lang: 'en' },
      getElementById: get,
      createElement: node,
      createTextNode: (text) => ({ textContent: text }),
    },
    location: { hash: '', pathname: '/sources' },
    history: { replaceState() {} },
    sessionStorage: { getItem: () => null, setItem() {} },
    URLSearchParams,
    fetch: (path, options) =>
      new Promise((resolve) =>
        requests.push({
          path,
          options,
          respond: (data, status = 200) =>
            resolve({ ok: status === 200, statusText: 'Failure', json: async () => data }),
        }),
      ),
  });
  runInContext(sourcesHtml('en').match(/<script>([\s\S]*)<\/script>/)[1], context);
  return { get, requests, run: (source) => runInContext(source, context) };
}
const catalog = () => ({
  sources: [{ id: 'main', path: 'old', inputs: ['src'], exclude: [] }],
  configDigest: 'a'.repeat(64),
  allowSourceRelocation: true,
});
const preview = () => ({
  digest: 'b'.repeat(64),
  comparison: 'changed',
  before: { root: 'old', files: 1, digest: 'c'.repeat(64), issue: null },
  after: { root: '<script>fixture</script>', files: 2, digest: 'd'.repeat(64), issue: null },
  checks: [],
  peers: [],
});
const content = (node) =>
  String(node.textContent || '') + (node.children || []).map(content).join('');
test('source editor discards late catalogs/previews and treats untrusted paths as text', async () => {
  const c = client();
  const old = c.run('load()'),
    newer = c.run('load()');
  c.requests[1].respond(catalog());
  await newer;
  c.requests[0].respond({ ...catalog(), configDigest: 'e'.repeat(64) });
  await old;
  assert.equal(c.run('catalog.configDigest'), 'a'.repeat(64));
  c.get('source').value = 'main';
  c.get('path').value = 'candidate';
  c.get('reason').value = 'Move';
  const pending = c.run('inspect()');
  c.run('invalidate()');
  c.requests[2].respond(preview());
  await pending;
  assert.equal(c.run('preview'), undefined);
  assert.equal(content(c.get('preview-result')), '');
  assert.equal(c.get('save').disabled, true);
  const next = c.run('inspect()');
  c.requests[3].respond(preview());
  await next;
  assert.match(content(c.get('preview-result')), /<script>fixture<\/script>/);
  assert.equal(c.get('save').disabled, true);
  c.get('confirm').checked = true;
  c.run('controls()');
  assert.equal(c.get('save').disabled, false);
  c.get('path').value = 'another';
  c.get('path').oninput();
  assert.equal(c.get('confirm').checked, false);
  assert.equal(c.get('save').disabled, true);
});
test('uncertain saves retain the draft but require a fresh preview; read-only reload clears authorization', async () => {
  const c = client();
  const load = c.run('load()');
  c.requests[0].respond(catalog());
  await load;
  c.get('source').value = 'main';
  c.get('path').value = 'candidate';
  c.get('reason').value = 'Move';
  const read = c.run('inspect()');
  c.requests[1].respond(preview());
  await read;
  c.get('confirm').checked = true;
  const save = c.run('save()');
  c.requests[2].respond({ error: 'Unknown write result' }, 500);
  await save;
  assert.equal(c.get('path').value, 'candidate');
  assert.equal(c.get('save').disabled, true);
  assert.match(c.get('message').textContent, /Inspect current configuration/);
  const reload = c.run('load()');
  c.requests[3].respond({ ...catalog(), allowSourceRelocation: false });
  await reload;
  assert.equal(c.get('preview').disabled, true);
  assert.equal(c.get('save').disabled, true);
});

test('source differences bound displayed paths while retaining omitted entries in the save binding', async () => {
  const { root, input } = await setup();
  await fs.rm(join(root, 'candidate/src/input.txt'));
  for (let i = 0; i < 60; i++)
    await put(join(root, 'candidate/src/add-' + String(i).padStart(2, '0') + '.txt'), 'new');
  await fs.mkdir(join(root, 'candidate/src/empty'));
  const preview = await previewSourceLocation(root, input);
  assert.equal(preview.differences.total, 62);
  assert.equal(preview.differences.listed.length, 50);
  assert.equal(preview.differences.truncated, true);
  assert.equal('entries' in preview.after, false);
  await put(join(root, 'candidate/src/add-59.txt'), 'changed beyond display');
  await assert.rejects(
    saveSourceLocation(root, { ...input, expectedPreviewDigest: preview.digest }),
    /changed since inspection/,
  );
});
test('source difference distinguishes executable-mode edits, removed files and directory entries', async () => {
  const { root, input } = await setup();
  await fs.chmod(join(root, 'candidate/src/input.txt'), 0o755);
  await put(join(root, 'src/removed.txt'), 'old');
  await fs.mkdir(join(root, 'candidate/src/empty'));
  const preview = await previewSourceLocation(root, input);
  assert.deepEqual(preview.differences.listed, [
    { path: 'src/empty/', change: 'added', kind: 'directory' },
    { path: 'src/input.txt', change: 'modified', kind: 'file' },
    { path: 'src/removed.txt', change: 'removed', kind: 'file' },
  ]);
});

async function registration(root, source = { id: 'added', path: 'candidate', inputs: ['src'] }) {
  return {
    expectedConfigDigest: (await sourceLocationCatalog(root)).configDigest,
    source,
    reason: 'Add a reviewed existing project',
  };
}
test('registration refuses legacy implicit task scope and identifies the contract to review', async () => {
  const { root } = await setup();
  const taskPath = join(root, 'clinx/tasks/change/contract.json');
  const task = JSON.parse(await fs.readFile(taskPath, 'utf8'));
  delete task.sources;
  await json(taskPath, task);
  const taskBytes = await fs.readFile(taskPath);
  const configBytes = await fs.readFile(join(root, 'clinx.config.json'));
  await assert.rejects(
    previewSourceRegistration(root, await registration(root)),
    /implicit sources.*clinx\/tasks\/change\/contract\.json.*task revise/,
  );
  assert.deepEqual(await fs.readFile(taskPath), taskBytes);
  assert.deepEqual(await fs.readFile(join(root, 'clinx.config.json')), configBytes);
  assert.equal((await fs.readdir(root)).includes('.clinx'), false);
});

test('registration fences task revisions and rejects newly implicit or damaged current contracts', async () => {
  const { root } = await setup();
  const taskPath = join(root, 'clinx/tasks/change/contract.json');
  const input = await registration(root);
  const preview = await previewSourceRegistration(root, input);
  const task = JSON.parse(await fs.readFile(taskPath, 'utf8'));
  task.title = 'A reviewed task revision';
  await json(taskPath, task);
  const configBytes = await fs.readFile(join(root, 'clinx.config.json'));
  await assert.rejects(
    saveSourceRegistration(root, { ...input, expectedPreviewDigest: preview.digest }),
    /changed since inspection/,
  );
  const fresh = await previewSourceRegistration(root, input);
  delete task.sources;
  await json(taskPath, task);
  await assert.rejects(
    saveSourceRegistration(root, { ...input, expectedPreviewDigest: fresh.digest }),
    /implicit sources/,
  );
  await put(taskPath, '{broken');
  await assert.rejects(previewSourceRegistration(root, input), /cannot preserve task change/);
  assert.deepEqual(await fs.readFile(join(root, 'clinx.config.json')), configBytes);
  assert.equal((await fs.readdir(root)).includes('.clinx'), false);
});

test('source registration preserves existing configuration bytes in history, task scope and modes without running commands', async () => {
  const { root } = await setup(),
    configPath = join(root, 'clinx.config.json');
  await fs.chmod(configPath, 0o640);
  const before = await fs.readFile(configPath),
    task = await fs.readFile(join(root, 'clinx/tasks/change/contract.json'));
  const input = await registration(root),
    p = await previewSourceRegistration(root, input);
  assert.equal(p.after.files, 1);
  assert.equal(p.executed, false);
  assert.equal(p.readiness, 'not-checked');
  assert.equal((await fs.readdir(root)).includes('.clinx'), false);
  const result = await saveSourceRegistration(root, { ...input, expectedPreviewDigest: p.digest });
  const after = JSON.parse(await fs.readFile(configPath));
  const expected = JSON.parse(before);
  expected.sources.push({ ...input.source, exclude: [] });
  assert.deepEqual(after, expected);
  assert.equal((await fs.stat(configPath)).mode & 0o777, 0o640);
  assert.equal(
    JSON.parse(await fs.readFile(join(root, result.revision))).previousText,
    before.toString(),
  );
  assert.deepEqual(await fs.readFile(join(root, 'clinx/tasks/change/contract.json')), task);
  assert.equal((await fs.readdir(join(root, '.clinx'))).includes('runs'), false);
  await assert.rejects(
    saveSourceRegistration(root, { ...input, expectedPreviewDigest: p.digest }),
    /configuration changed/,
  );
});
test('registration rejects duplicate IDs, aliases, escapes, empty selections and symlinked inputs without publishing', async () => {
  const { root } = await setup(),
    input = await registration(root),
    before = await fs.readFile(join(root, 'clinx.config.json'));
  for (const source of [
    { ...input.source, id: 'main' },
    { ...input.source, path: '.' },
    { ...input.source, inputs: [] },
    { ...input.source, inputs: ['../src'] },
    { ...input.source, exclude: ['src'] },
    { ...input.source, path: 'missing' },
  ])
    await assert.rejects(previewSourceRegistration(root, { ...input, source }));
  await fs.symlink(join(root, 'candidate'), join(root, 'alias'));
  await fs.symlink(join(root, 'src/input.txt'), join(root, 'candidate/linked.txt'));
  await assert.rejects(
    previewSourceRegistration(root, {
      ...input,
      source: { ...input.source, inputs: ['linked.txt'] },
    }),
    /symlink/i,
  );
  await fs.symlink(root, join(root, 'root-alias'));
  await assert.rejects(
    previewSourceRegistration(root, { ...input, source: { ...input.source, path: 'root-alias' } }),
    /alias|symlink/i,
  );
  assert.deepEqual(await fs.readFile(join(root, 'clinx.config.json')), before);
});
test('registration rejects changed inputs and competing registrations instead of silently replacing either source', async () => {
  const { root } = await setup(),
    input = await registration(root),
    p = await previewSourceRegistration(root, input);
  await put(join(root, 'candidate/src/input.txt'), 'changed');
  await assert.rejects(
    saveSourceRegistration(root, { ...input, expectedPreviewDigest: p.digest }),
    /inputs changed/,
  );
  const fresh = await previewSourceRegistration(root, input);
  const results = await Promise.allSettled([
    saveSourceRegistration(root, { ...input, expectedPreviewDigest: fresh.digest }),
    saveSourceRegistration(root, { ...input, expectedPreviewDigest: fresh.digest }),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(
    (await sourceLocationCatalog(root)).sources.filter((s) => s.id === 'added').length,
    1,
  );
});
async function postRegistration(server, input) {
  return fetch(server.origin + '/api/source-registrations', {
    method: 'POST',
    headers: {
      Authorization:
        'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
      'Content-Type': 'application/json',
      Origin: server.origin,
    },
    body: JSON.stringify(input),
  });
}
test('source registration exposes an exact pre-publication refusal and accepts a fresh preview', async (t) => {
  const { root } = await setup();
  const server = await startReview(root, undefined, { allowSourceRegistration: true });
  t.after(() => server.stop());
  const input = await registration(root);
  const preview = await previewSourceRegistration(root, input);
  const submission = { ...input, expectedPreviewDigest: preview.digest };
  await fs.appendFile(join(root, 'clinx.config.json'), '\n');
  const rejected = await postRegistration(server, submission);
  assert.equal(rejected.status, 409);
  const refusal = await rejected.json();
  assert.equal(refusal.registration.state, 'not-recorded');
  assert.equal(refusal.registration.input.source.id, submission.source.id);
  assert.equal(refusal.registration.input.expectedConfigDigest, submission.expectedConfigDigest);
  assert.equal(refusal.registration.input.expectedPreviewDigest, submission.expectedPreviewDigest);
  assert.equal(
    (await sourceLocationCatalog(root)).sources.some((source) => source.id === 'added'),
    false,
  );

  const refreshed = await registration(root);
  const current = await previewSourceRegistration(root, refreshed);
  const saved = await postRegistration(server, {
    ...refreshed,
    expectedPreviewDigest: current.digest,
  });
  assert.equal(saved.status, 200);
  assert.equal(
    (await sourceLocationCatalog(root)).sources.filter((source) => source.id === 'added').length,
    1,
  );

  const alreadyPresent = await postRegistration(server, submission);
  assert.equal(alreadyPresent.status, 409);
  assert.equal((await alreadyPresent.json()).registration, undefined);
});
for (const afterRename of [false, true])
  test(
    'source registration publication uncertainty never claims not-recorded ' + afterRename,
    async (t) => {
      const { root } = await setup();
      const input = await registration(root);
      const preview = await previewSourceRegistration(root, input);
      const server = await startReview(root, undefined, { allowSourceRegistration: true });
      t.after(() => server.stop());
      const target = await fs.realpath(join(root, 'clinx.config.json'));
      const before = await fs.readFile(target);
      const rename = fs.rename;
      let publications = 0;
      fs.rename = async (...args) => {
        if (String(args[1]) !== target) return rename(...args);
        publications++;
        if (afterRename) await rename(...args);
        throw Error('Injected source registration publication uncertainty');
      };
      syncBuiltinESMExports();
      try {
        const response = await postRegistration(server, {
          ...input,
          expectedPreviewDigest: preview.digest,
        });
        assert.equal(response.status, 400);
        const failure = await response.json();
        assert.match(failure.error, /publication uncertainty/);
        assert.equal(failure.registration, undefined);
      } finally {
        fs.rename = rename;
        syncBuiltinESMExports();
      }
      assert.equal(publications, 1);
      if (afterRename)
        assert.equal(
          (await sourceLocationCatalog(root)).sources.some((source) => source.id === 'added'),
          true,
        );
      else assert.deepEqual(await fs.readFile(target), before);
    },
  );
test('source registration requires its own same-origin workspace capability and grants no execution or relocation', async (t) => {
  const { root } = await setup(),
    input = await registration(root);
  const readonly = await startReview(root, undefined, {
      allowSourceRelocation: true,
      allowWorkspaceSetup: true,
      allowCheckWrites: true,
      allowTaskWrites: true,
      allowFeedback: true,
      allowChecks: true,
    }),
    writer = await startReview(root, undefined, { allowSourceRegistration: true });
  t.after(() => readonly.stop());
  t.after(() => writer.stop());
  const call = (server, url, value, origin = server.origin) =>
    fetch(server.origin + url, {
      method: 'POST',
      headers: {
        Authorization:
          'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
        'Content-Type': 'application/json',
        ...(origin ? { Origin: origin } : {}),
      },
      body: JSON.stringify(value),
    });
  const endpoint = '/api/source-registrations';
  assert.equal((await call(readonly, endpoint + '/preview', input)).status, 403);
  assert.equal((await call(writer, endpoint + '/preview', input, null)).status, 403);
  assert.equal(
    (await call(writer, endpoint + '/preview', input, 'https://example.invalid')).status,
    403,
  );
  const p = await call(writer, endpoint + '/preview', input);
  assert.equal(p.status, 200);
  const preview = await p.json();
  assert.equal(
    (await call(writer, endpoint, { ...input, expectedPreviewDigest: preview.digest })).status,
    200,
  );
  assert.equal((await call(writer, '/api/source-locations/preview', {})).status, 403);
  assert.equal((await call(writer, '/tasks/change/api/executions', {})).status, 403);
  await assert.rejects(
    startReview(root, 'change', { allowSourceRegistration: true }),
    /without a task ID/,
  );
});
test('registration UI uses literal paths, separate capability and invalidates late previews when changing modes', async () => {
  const c = client();
  c.get('mode').value = 'add';
  const loading = c.run('load()');
  c.requests[0].respond({
    ...catalog(),
    allowSourceRelocation: false,
    allowSourceRegistration: true,
  });
  await loading;
  c.get('new-id').value = 'extra';
  c.get('new-inputs').value = 'src\npackage.json';
  c.get('new-exclude').value = 'src/generated';
  c.get('path').value = 'candidate';
  c.get('reason').value = 'Inspect';
  const pending = c.run('inspect()');
  assert.equal(c.requests[1].path, '/api/source-registrations/preview');
  const body = JSON.parse(c.requests[1].options.body);
  assert.deepEqual(body.source.inputs, ['src', 'package.json']);
  c.get('mode').value = 'move';
  c.run('selected()');
  c.requests[1].respond({
    digest: 'b'.repeat(64),
    source: body.source,
    after: { root: '<script>inert</script>', files: 2, digest: 'c'.repeat(64) },
    peers: [],
  });
  await pending;
  assert.equal(c.run('preview'), undefined);
  assert.equal(c.get('preview').disabled, true);
  c.get('mode').value = 'add';
  c.run('selected()');
  c.get('path').value = 'candidate';
  c.get('reason').value = 'Inspect';
  const current = c.run('inspect()');
  c.requests[2].respond({
    digest: 'd'.repeat(64),
    source: body.source,
    after: { root: '<script>inert</script>', files: 2, digest: 'c'.repeat(64) },
    peers: [],
  });
  await current;
  assert.match(content(c.get('preview-result')), /<script>inert/);
  c.get('confirm').checked = true;
  const saving = c.run('save()');
  assert.equal(c.requests[3].path, '/api/source-registrations');
  assert.equal(c.requests[3].options.method, 'POST');
  c.requests[3].respond({ error: 'Uncertain' }, 503);
  await saving;
  assert.equal(c.get('path').value, 'candidate');
  assert.equal(c.run('preview'), undefined);
  assert.equal(c.get('save').disabled, true);
});
