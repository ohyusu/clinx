import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { bindProject, projectList } from '../dist/projects.js';
import { LocalDatabase } from '../dist/storage/database.js';
import { bindIdentity } from '../dist/storage/identity.js';
import { personal, temp } from './helpers.mjs';

test('simultaneous first project bindings both persist in a previously empty workspace', async (t) => {
  const state = temp(t);
  const gate = new Int32Array(new SharedArrayBuffer(4));
  const source = `
    import { workerData, parentPort } from 'node:worker_threads';
    const { moduleURL, gate, state, project, root } = workerData;
    const { bindProject } = await import(moduleURL);
    if (Atomics.add(gate, 0, 1) === 1) Atomics.notify(gate, 0);
    else if (Atomics.wait(gate, 0, 1, 10000) === 'timed-out') throw Error('Missing second writer');
    parentPort.postMessage(await bindProject(state, project, [root]));
  `;
  const moduleURL = new URL('../dist/projects.js', import.meta.url).href;
  const entries = await Promise.all(
    ['first', 'second'].map(async (project) => {
      const root = temp(t);
      const worker = new Worker(source, {
        eval: true,
        workerData: { moduleURL, gate, state, project, root },
      });
      t.after(() => worker.terminate());
      const [result] = await once(worker, 'message');
      return result;
    }),
  );
  assert.deepEqual(projectList(state).items, entries);
});

test('established identity checks can run alongside a writer and reject a changed marker', async (t) => {
  const { dir } = await personal(t);
  const file = join(dir, 'workspace.sqlite');
  const writer = new DatabaseSync(file);
  const reader = new DatabaseSync(file, { readOnly: true });
  try {
    writer.exec('BEGIN IMMEDIATE');
    reader.exec('PRAGMA busy_timeout=0');
    bindIdentity(reader, dir, 'root');
    writeFileSync(join(dir, '.clinx-root.id'), randomUUID());
    assert.throws(() => bindIdentity(reader, dir, 'root'), { code: 'STATE_CHANGED' });
  } finally {
    reader.close();
    writer.close();
  }
});

test('an interrupted first publication is never repaired or adopted on retry', async (t) => {
  const dir = temp(t);
  const id = randomUUID();
  const marker = join(dir, '.clinx-root.id');
  const file = join(dir, 'workspace.sqlite');
  writeFileSync(marker, id, { mode: 0o600 });
  writeFileSync(file, '', { mode: 0o600 });
  assert.throws(() => new LocalDatabase(dir), { code: 'STATE_CHANGED' });
  assert.equal(readFileSync(marker, 'utf8'), id);
  assert.equal(readFileSync(file).length, 0);
  const source = join(temp(t), 'source');
  mkdirSync(source);
  writeFileSync(join(dir, '.clinx-recovery'), 'pending');
  await assert.rejects(bindProject(dir, 'first', [source]), { code: 'RECOVERY' });
  assert.equal(readFileSync(marker, 'utf8'), id);
  assert.equal(readFileSync(file).length, 0);
});
