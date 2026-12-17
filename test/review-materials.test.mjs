import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { startReview } from '../dist/review.js';
import { canonical, sha256 } from '../dist/files.js';
import { fixture, contract, json, put } from './helpers.mjs';

async function setup(t) {
  const temporary = await fixture((config) => {
      config.checks[0].command = [
        process.execPath,
        '-e',
        "require('node:fs').writeFileSync('unexpected-execution', 'executed')",
      ];
    }),
    root = await fs.realpath(temporary);
  const task = {
    ...contract(),
    context: [
      {
        path: 'material/requirement.md',
        why: 'Original supplied requirement',
        role: 'requirement',
      },
    ],
  };
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  await put(
    join(root, 'material/requirement.md'),
    '# Original body not returned\n![Design](design.png)',
  );
  await put(join(root, 'material/design.png'), 'Original fixture design bytes');
  const server = await startReview(root, 'change'),
    url = new URL(server.url),
    origin = url.origin,
    endpoint = origin + '/api/materials',
    headers = { Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token') };
  t.after(async () => {
    await server.stop();
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, task, server, origin, endpoint, headers };
}

async function treeSnapshot(root) {
  const pending = [''],
    entries = [];
  while (pending.length) {
    const path = pending.pop();
    for (const entry of await fs.readdir(join(root, path), { withFileTypes: true })) {
      const relative = path ? path + '/' + entry.name : entry.name;
      if (entry.isDirectory()) {
        entries.push([relative, 'directory']);
        pending.push(relative);
      } else entries.push([relative, sha256(await fs.readFile(join(root, relative)))]);
    }
  }
  return entries.sort((a, b) => a[0].localeCompare(b[0]));
}

test('material endpoint is authenticated, selector-free and read-only without execution permissions', async (t) => {
  const s = await setup(t),
    before = await treeSnapshot(s.root);
  assert.equal((await fetch(s.endpoint)).status, 401);
  assert.equal(
    (await fetch(s.endpoint, { headers: { Authorization: 'Bearer incorrect' } })).status,
    401,
  );
  assert.equal(
    (await fetch(s.endpoint, { headers: { ...s.headers, Origin: 'http://unrelated.invalid' } }))
      .status,
    403,
  );
  for (const query of [
    '?task=other',
    '?source=main',
    '?document=material/requirement.md',
    '?receipt=old',
    '?focus=build',
    '?source=one&source=two',
  ])
    assert.equal((await fetch(s.endpoint + query, { headers: s.headers })).status, 400, query);
  for (const suffix of ['', '?']) {
    const response = await fetch(s.endpoint + suffix, { headers: s.headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const data = await response.json();
    assert.equal(data.taskId, 'change');
    assert.match(data.contractDigest, /^[a-f0-9]{64}$/);
    assert.match(data.configDigest, /^[a-f0-9]{64}$/);
    assert.equal(data.inspection.documents[0].assets[0].state, 'local-bytes');
    assert.equal(data.inspection.semanticReview, 'not-performed');
    assert.equal(data.inspection.coverage.scope, 'direct-static-links-only');
    assert.doesNotMatch(
      JSON.stringify(data),
      /Original body not returned|Original fixture design bytes/,
    );
    const { digest, ...binding } = data.inspection;
    assert.equal(digest, sha256(canonical(binding)));
  }
  assert.equal(s.server.allowChecks, false);
  assert.equal(s.server.allowTaskWrites, false);
  assert.deepEqual(await treeSnapshot(s.root), before);
  await assert.rejects(fs.stat(join(s.root, 'unexpected-execution')), { code: 'ENOENT' });
  await assert.rejects(fs.stat(join(s.root, '.clinx/runs')), { code: 'ENOENT' });
});

for (const changed of ['contract', 'config']) {
  test(
    'material endpoint rejects a concurrent ' +
      changed +
      ' change rather than publishing mixed declarations',
    async (t) => {
      const s = await setup(t),
        document = join(s.root, 'material/requirement.md'),
        originalOpen = fs.open;
      let release,
        entered,
        intercepted = false;
      const gate = new Promise((resolve) => {
          release = resolve;
        }),
        waiting = new Promise((resolve) => {
          entered = resolve;
        });
      fs.open = async function (path, ...args) {
        if (String(path) === document && !intercepted) {
          intercepted = true;
          entered();
          await gate;
        }
        return originalOpen.call(this, path, ...args);
      };
      syncBuiltinESMExports();
      let timeout;
      try {
        const reading = fetch(s.endpoint, {
          headers: s.headers,
          signal: AbortSignal.timeout(10_000),
        });
        await Promise.race([
          waiting,
          new Promise((_, reject) => {
            timeout = setTimeout(
              () => reject(new Error('Material read did not reach the controlled file')),
              5000,
            );
          }),
        ]);
        clearTimeout(timeout);
        const path = join(
            s.root,
            changed === 'contract' ? 'clinx/tasks/change/contract.json' : 'clinx.config.json',
          ),
          value = JSON.parse(await fs.readFile(path, 'utf8'));
        if (changed === 'contract') value.title = 'Concurrently revised fixture requirement';
        else value.name = 'concurrently-revised-fixture';
        await json(path, value);
        const revised = await fs.readFile(path);
        release();
        const response = await reading,
          result = await response.json();
        assert.equal(response.status, 400);
        assert.match(result.error, /Material declarations changed while reading/);
        assert.equal(Object.hasOwn(result, 'inspection'), false);
        assert.deepEqual(await fs.readFile(path), revised);
        await assert.rejects(fs.stat(join(s.root, 'unexpected-execution')), { code: 'ENOENT' });
        await assert.rejects(fs.stat(join(s.root, 'clinx/tasks/change/revisions')), {
          code: 'ENOENT',
        });
      } finally {
        clearTimeout(timeout);
        release();
        fs.open = originalOpen;
        syncBuiltinESMExports();
      }
    },
  );
}

test('material API reports changed linked image identity on each read without replacing saved declarations', async (t) => {
  const s = await setup(t),
    read = async () => {
      const response = await fetch(s.endpoint, { headers: s.headers });
      assert.equal(response.status, 200);
      return response.json();
    },
    before = await read();
  await put(join(s.root, 'material/design.png'), 'A different real fixture image body');
  const after = await read();
  assert.equal(after.contractDigest, before.contractDigest);
  assert.equal(after.configDigest, before.configDigest);
  assert.equal(after.inspection.documents[0].sha256, before.inspection.documents[0].sha256);
  assert.notEqual(
    after.inspection.documents[0].assets[0].sha256,
    before.inspection.documents[0].assets[0].sha256,
  );
  assert.notEqual(after.inspection.digest, before.inspection.digest);
});
