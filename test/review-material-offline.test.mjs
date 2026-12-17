import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { readFile, realpath, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { fixture, put, json, contract } from './helpers.mjs';
import { reviewMaterials } from '../dist/review-materials.js';
import { startReview } from '../dist/review.js';
import { taskHandoff } from '../dist/task-handoff.js';

async function setup(t, excluded = false) {
  const root = await realpath(
    await fixture((config) => {
      config.sources.push({ id: 'offline', path: 'unavailable-project', inputs: ['src'] });
      config.checks[0].command = [
        process.execPath,
        '-e',
        "require('fs').writeFileSync('unexpected-check.txt','executed')",
      ];
    }),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  await put(join(root, 'requirement.md'), '# Original requirement\n\n![Visual](visual.png)\n');
  await put(join(root, 'visual.png'), Buffer.from('Original fixture image bytes'));
  const context = [
    { path: 'requirement.md', why: 'Original request material', role: 'requirement' },
  ];
  if (excluded)
    context.push({
      source: 'offline',
      path: 'old-plan.md',
      why: 'Explicitly excluded prior suggestion',
      role: 'derived',
      use: 'exclude',
    });
  await json(join(root, 'clinx/tasks/change/contract.json'), { ...contract(), context });
  return root;
}

test('material-only diagnosis can read local annotated PRD bytes with an unrelated offline project while ordinary handoff keeps its gap', async (t) => {
  const root = await setup(t),
    configPath = join(root, 'clinx.config.json'),
    contractPath = join(root, 'clinx/tasks/change/contract.json'),
    before = [await readFile(configPath, 'utf8'), await readFile(contractPath, 'utf8')];
  const result = await reviewMaterials(root, 'change');
  assert.equal(result.inspection.governed, true);
  assert.equal(result.inspection.semanticReview, 'not-performed');
  assert.equal(result.inspection.documents.length, 1);
  const document = result.inspection.documents[0];
  assert.deepEqual(document.roles, ['requirement']);
  assert.equal(document.state, 'local-bytes');
  assert.equal(document.assets.length, 1);
  assert.equal(document.assets[0].kind, 'image');
  assert.equal(document.assets[0].state, 'local-bytes');

  const server = await startReview(root, 'change');
  t.after(() => server.stop());
  const url = new URL(server.url),
    token = new URLSearchParams(url.hash.slice(1)).get('token'),
    response = await fetch(url.origin + '/api/materials', {
      headers: { Authorization: 'Bearer ' + token },
    });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).inspection.digest, result.inspection.digest);

  let rejected = false,
    handoff;
  try {
    handoff = await taskHandoff(root, 'change');
  } catch (error) {
    rejected = /scope|source|directory|ENOENT/i.test(error.message);
    if (!rejected) throw error;
  }
  if (!rejected) {
    assert.ok(handoff.snapshot);
    assert.ok(
      handoff.snapshot.inputs === null ||
        handoff.snapshot.sources.some((source) => source.id === 'offline' && source.issue) ||
        handoff.snapshot.changes.some((change) => /scope|source|context|inputs/i.test(change)),
      'Ordinary handoff must retain the unavailable project or policy gap',
    );
  }
  assert.ok(!(await readdir(root)).includes('unexpected-check.txt'));
  assert.deepEqual(
    [await readFile(configPath, 'utf8'), await readFile(contractPath, 'utf8')],
    before,
  );
});

test('an unavailable source of an exclusion prevents material diagnosis before opening otherwise readable document or image bodies', async (t) => {
  const root = await setup(t, true),
    guarded = new Set([join(root, 'requirement.md'), join(root, 'visual.png')]);
  const original = fs.open;
  let bodyOpens = 0;
  fs.open = async (...args) => {
    if (guarded.has(String(args[0]))) {
      bodyOpens++;
      throw new Error('An unresolved exclusion must prevent body inspection');
    }
    return original(...args);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(reviewMaterials(root, 'change'), /scope|source|directory|ENOENT/i);
  } finally {
    fs.open = original;
    syncBuiltinESMExports();
  }
  assert.equal(bodyOpens, 0);
  assert.ok(!(await readdir(root)).includes('unexpected-check.txt'));
});
