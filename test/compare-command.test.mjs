import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { writeFileSync, readdirSync } from 'node:fs';
import { temp } from './helpers.mjs';
const bin = fileURLToPath(new URL('../bin/clinx.mjs', import.meta.url));

test('context compare is a local, read-only command with a nonzero exit on a difference or uncertainty', (t) => {
  const root = temp(t);
  const rows = 'id,title\n7,not-for-output\n9,not-for-output\n';
  for (const file of ['truth', 'normal', 'retry']) writeFileSync(join(root, file), rows);
  const args = [
    'context',
    'compare',
    '--root',
    root,
    '--expected',
    'truth',
    '--normal',
    'normal',
    '--recovered',
    'retry',
    '--format',
    'csv',
    '--key',
    'id',
  ];
  const invoke = (options = args) =>
    spawnSync(process.execPath, [bin, ...options], {
      cwd: root,
      env: { CLINX_HOME: join(root, 'state') },
      encoding: 'utf8',
      timeout: 12000,
    });
  const run = (status, ...extra) => {
    const r = invoke([...args, ...extra, '--json']);
    assert.equal(r.status, status, r.stderr || r.stdout);
    assert.doesNotMatch(r.stdout, /not-for-output|clinx-test-/);
    return JSON.parse(r.stdout);
  };
  assert.equal(run(0).status, 'match');
  writeFileSync(join(root, 'retry'), rows + '7,not-for-output\n');
  const changed = run(1);
  assert.equal(changed.normal.status, 'match');
  assert.equal(changed.recovered.differences.duplicate, 1);
  const text = invoke();
  assert.equal(text.status, 1);
  assert.match(text.stdout, /重复/);
  assert.doesNotMatch(text.stdout, /not-for-output/);
  assert.ok(run(1, '--expected', 'normal').error);
  writeFileSync(join(root, 'truth'), '');
  assert.equal(run(1).status, 'inconclusive');
  assert.deepEqual(readdirSync(root).sort(), ['normal', 'retry', 'truth']);
});

test('tab-separated exports retain commas, quoted tabs, and two legitimate records with one label', async (t) => {
  const { compareArtifacts } = await import('../dist/index.js');
  const root = temp(t);
  const text = '号\t名称\n1,2\t"白\t色"\n3\t"白\t色"\n';
  for (const p of ['base', 'daily', 'retry']) writeFileSync(join(root, p), text);
  const run = () =>
    compareArtifacts({
      root,
      format: 'tsv',
      expected: 'base',
      normal: 'daily',
      recovered: 'retry',
      key: '号',
    });
  assert.equal(run().status, 'match');
  writeFileSync(join(root, 'retry'), text + '3\t"白\t色"\n');
  assert.equal(run().recovered.differences.duplicate, 1);
  writeFileSync(join(root, 'retry'), '号\t名称\n3,白\n');
  assert.equal(run().status, 'inconclusive');
});
