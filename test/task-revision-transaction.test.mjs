import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { lstat, readFile, readdir, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, cli, contract } from './helpers.mjs';
import { openWorkspace } from '../dist/workspace.js';
import { reviseTask } from '../dist/task.js';
import { sha256 } from '../dist/files.js';

async function setup(t) {
  const root = await realpath(await fixture());
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'clinx/tasks/change');
  const path = join(directory, 'contract.json');
  const journal = join(root, '.clinx/task-revisions/change');
  return {
    root,
    directory,
    path,
    journal,
    active: join(journal, 'active.json'),
    lock: join(root, '.clinx/write.lock'),
  };
}
const read = (f) => cli(f.root, 'task', 'revision-recover', 'change');
const close = (f, digest) =>
  cli(f.root, 'task', 'revision-recover', 'change', '--apply', '--digest', digest);
const receipt = (f, revision) =>
  cli(f.root, 'task', 'revision-receipt', 'change', '--record', revision);
const revise = async (f, outcome) =>
  reviseTask(
    await openWorkspace(f.root),
    'change',
    { ...contract(), outcome },
    'Exact local revision',
  );

test('normal revision uses the original contract authority and records an exact durable observation', async (t) => {
  const f = await setup(t);
  const before = await readFile(f.path);
  assert.equal(read(f).out.state, 'none');
  await assert.rejects(lstat(f.journal), { code: 'ENOENT' });
  const result = await revise(f, 'Reviewed new agreement');
  const after = await readFile(f.path);
  const archive = await readFile(join(f.directory, 'revisions', result.revision + '.json'));
  const observed = receipt(f, result.revision);
  assert.equal(observed.status, 0, observed.err);
  assert.equal(observed.out.receipt.intent.before, sha256(before));
  assert.equal(observed.out.receipt.intent.after, sha256(after));
  assert.equal(observed.out.receipt.intent.history, sha256(archive));
  assert.equal(observed.out.receipt.observation.state, 'replacement-observed');
  assert.equal(observed.out.receipt.observation.stagedContract, null);
  assert.equal(observed.out.receipt.observation.stagedHistory, null);
  assert.equal(read(f).out.state, 'none');
  assert.deepEqual(await readdir(f.journal), [result.revision + '.json']);
  assert.deepEqual(await readdir(join(f.directory, 'revisions')), [result.revision + '.json']);
  await revise(f, 'Later agreement');
  assert.deepEqual(
    receipt(f, result.revision).out,
    observed.out,
    'historical receipt cannot follow the latest task',
  );
});

async function killedRevision(f, phase) {
  // Instrument only this isolated child; exercise the actual production reviseTask
  // and stop it at a real filesystem operation, not a synthetic journal fixture.
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import fs from 'node:fs/promises';
    import { writeSync } from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    import { join } from 'node:path';
    const [moduleUrl,workspaceUrl,root,phase,next]=process.argv.slice(1);
    const rename=fs.rename, unlink=fs.unlink;
    const path=join(root,'clinx/tasks/change/contract.json');
    const active=join(root,'.clinx/task-revisions/change/active.json');
    function crash(){ writeSync(1,'reached-'+phase);process.kill(process.pid,'SIGKILL'); }
    fs.rename=async(from,to)=>{
      if(to===path && phase==='before-replace') crash();
      const result=await rename(from,to);
      if(to===path && phase==='after-replace') crash();
      return result;
    };
    fs.unlink=async(path)=>{
      if(path===active && phase==='after-receipt') crash();
      return unlink(path);
    };
    syncBuiltinESMExports();
    const { reviseTask }=await import(moduleUrl);
    const { openWorkspace }=await import(workspaceUrl);
    await reviseTask(await openWorkspace(root),'change',JSON.parse(next),'Crash fixture');
  `,
      new URL('../dist/task.js', import.meta.url).href,
      new URL('../dist/workspace.js', import.meta.url).href,
      f.root,
      phase,
      JSON.stringify({ ...contract(), outcome: 'Crash revision' }),
    ],
    { encoding: 'utf8', timeout: 30000 },
  );
  assert.ifError(child.error);
  assert.equal(child.signal, 'SIGKILL', child.stderr);
  assert.equal(child.stdout, 'reached-' + phase);
  const lock = JSON.parse(await readFile(f.lock, 'utf8'));
  assert.equal(lock.pid, child.pid);
  const inspected = read(f);
  assert.equal(inspected.status, 0, inspected.err);
  assert.equal(inspected.out.state, 'pending');
  assert.ok(inspected.out.canResolve);
  assert.equal(
    close(f, inspected.out.reviewDigest).status,
    3,
    'live or stale lock is never stolen',
  );
  // The child is reaped by spawnSync; remove only the exact fixture's lock.
  await unlink(f.lock);
  return inspected.out;
}

for (const phase of ['before-replace', 'after-replace', 'after-receipt'])
  test(
    'actual killed writer: ' + phase + ' is recovered without reapplying the agreement',
    async (t) => {
      const f = await setup(t);
      const before = await readFile(f.path);
      const pending = await killedRevision(f, phase);
      const current = await readFile(f.path);
      const marker = await readFile(f.active);
      const archivePath = join(f.directory, 'revisions', pending.revision + '.json');
      const archive = await readFile(archivePath);
      assert.equal(
        pending.observation.state,
        phase === 'before-replace' ? 'original-observed' : 'replacement-observed',
      );
      assert.equal(pending.receipt !== null, phase === 'after-receipt');
      if (phase === 'before-replace') assert.deepEqual(current, before);
      else assert.equal(JSON.parse(current).outcome, 'Crash revision');
      assert.equal(pending.observation.archive, sha256(archive));
      const shown = cli(f.root, 'task', 'show', 'change');
      assert.equal(shown.out.revisionTransaction.reviewDigest, pending.reviewDigest);
      await assert.rejects(revise(f, 'Must not proceed'), /transaction is unresolved/);
      assert.equal(close(f, '0'.repeat(64)).status, 3);
      assert.deepEqual(await readFile(f.active), marker);
      assert.deepEqual(await readFile(f.path), current);
      assert.deepEqual(await readFile(archivePath), archive);
      if (phase !== 'after-receipt') {
        await writeFile(archivePath, 'damaged archive');
        const damaged = read(f).out;
        assert.equal(damaged.canResolve, false);
        assert.equal(damaged.observation.state, 'inconsistent');
        assert.equal(close(f, damaged.reviewDigest).status, 3);
        await writeFile(archivePath, archive);
      }
      const recovered = close(f, read(f).out.reviewDigest);
      assert.equal(recovered.status, 0, recovered.err);
      assert.equal(recovered.out.receipt.observation.state, pending.observation.state);
      assert.deepEqual(await readFile(f.path), current);
      assert.deepEqual(await readFile(archivePath), archive);
      await assert.rejects(lstat(f.active), { code: 'ENOENT' });
      assert.deepEqual(receipt(f, pending.revision).out, recovered.out);
      assert.equal(read(f).out.state, 'none');
      const next = await revise(f, 'Explicit fresh revision');
      assert.notEqual(next.revision, pending.revision);
      assert.equal(JSON.parse(await readFile(f.path, 'utf8')).outcome, 'Explicit fresh revision');
      assert.deepEqual(receipt(f, pending.revision).out, recovered.out);
    },
  );

test('missing task directory can be explicitly closed without recreating the agreement or archive', async (t) => {
  const f = await setup(t);
  const pending = await killedRevision(f, 'before-replace');
  const moved = join(f.root, 'retained-task-original');
  await import('node:fs/promises').then((fs) => fs.rename(f.directory, moved));
  assert.equal(close(f, pending.reviewDigest).status, 3);
  const next = read(f).out;
  assert.equal(next.observation.state, 'missing');
  assert.equal(next.canResolve, true);
  const result = close(f, next.reviewDigest);
  assert.equal(result.status, 0, result.err);
  assert.equal(result.out.receipt.observation.state, 'missing');
  await assert.rejects(lstat(f.directory), { code: 'ENOENT' });
  assert.ok(await lstat(join(moved, 'contract.json')));
});

test('a changed external agreement invalidates the preview and is never overwritten during explicit closure', async (t) => {
  const f = await setup(t);
  const pending = await killedRevision(f, 'before-replace');
  const changed = Buffer.from(
    JSON.stringify({ ...contract(), outcome: 'Independent external edit' }) + '\n',
  );
  await writeFile(f.path, changed);
  assert.equal(close(f, pending.reviewDigest).status, 3);
  const next = read(f).out;
  assert.equal(next.observation.state, 'changed');
  assert.equal(next.canResolve, true);
  const recorded = close(f, next.reviewDigest);
  assert.equal(recorded.status, 0, recorded.err);
  assert.equal(recorded.out.receipt.observation.state, 'changed');
  assert.deepEqual(await readFile(f.path), changed);
});
