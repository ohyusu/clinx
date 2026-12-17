import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { operationsCommand as ops } from '../dist/operations/commands.js';
import { SkillLibrary } from '../dist/skills/service.js';
import { LocalDatabase } from '../dist/storage/database.js';
import { evaluationCommand } from '../dist/evaluation/commands.js';
import { execute, previewExecution, executionStatus } from '../dist/execution/index.js';
import { bytesHash } from '../dist/identity.js';
import {
  personal,
  temp,
  open,
  deliver,
  content,
  record,
  observe,
  request,
  opinion,
  target,
} from './helpers.mjs';

test('a fresh SQLite destination is sealed after actual receipt and ledger readback, with no command replay', async (t) => {
  const { dir, api } = await personal(t),
    root = temp(t);
  const candidate = content();
  const original = await deliver(api, await open(api), candidate);
  const sample = await record(api, original, [observe(candidate), observe(candidate, 'query')]);
  const result = await api.result('w');
  await api.apply(
    request('review', {
      ...target(sample),
      evidence: result.evidence,
      opinions: [opinion('page'), opinion('query')],
    }),
  );
  const input = {
    host: 'command',
    cwd: root,
    executable: process.execPath,
    id: 'first',
    args: ['-e', "require('node:fs').appendFileSync('trial','one')"],
  };
  const { digest } = previewExecution(dir, 'w', input);
  const run = await execute(dir, 'w', input, digest);
  assert.equal(run.state, 'completed');
  const state = ['--state', dir];
  const health = await ops(['health', ...state]);
  assert.equal(health.coverage.passing, 2);
  assert.equal(health.execution.recorded, 1);
  assert.equal(health.costBasis, 'unmeasured');
  const path = join(root, 'copy'),
    to = join(root, 'sealed');
  const saved = await ops(['backup', ...state, '--to', path]);
  const from = ['--from', path, '--digest', saved.sha256];
  const proof = await ops(['verify', ...from]);
  assert.deepEqual(proof.tables, saved.tables);
  const restored = await ops(['restore', ...from, '--to', to]);
  assert(restored.sealed && restored.verified);
  assert.equal(restored.health.receipts, 4);
  assert.equal((await ops(['health', '--state', to])).coverage.passing, 2);
  assert(existsSync(join(to, 'verified.json')));
  assert.throws(() => new LocalDatabase(to), /recovery/);
  assert.equal(executionStatus(to, 'w', 'first').state, 'completed');
  await assert.rejects(execute(to, 'w', input, digest), /sealed/);
  assert.equal(readFileSync(join(root, 'trial'), 'utf8'), 'one');
  await assert.rejects(ops(['restore', ...from, '--to', to]), /EEXIST/);
  await assert.rejects(ops(['backup', ...state, '--to', path]), /EEXIST/);
});

test('damaged or incomplete backups, existing paths and symbolic links cannot become live destinations', async (t) => {
  const { dir, api } = await personal(t),
    root = temp(t);
  await open(api);
  const source = join(root, 'copy'),
    output = join(root, 'output');
  const saved = await ops(['backup', '--state', dir, '--to', source]);
  const file = join(source, 'snapshot.json'),
    bytes = readFileSync(file);
  const restore = (sha) => ops(['restore', '--from', source, '--digest', sha, '--to', output]);
  writeFileSync(file, bytes.subarray(0, 10));
  await assert.rejects(restore(saved.sha256), /digest/);
  assert(!existsSync(output));
  const image = JSON.parse(bytes);
  image.tables.cx_log = [];
  const missing = JSON.stringify(image);
  writeFileSync(file, missing);
  await assert.rejects(restore(bytesHash(missing)), /inconsistent/);
  assert(!existsSync(output));
  writeFileSync(file, bytes);
  symlinkSync(dir, output);
  await assert.rejects(restore(saved.sha256), /EEXIST/);
  await assert.rejects(ops(['health', '--state', output]), /owner-only/);
  await assert.rejects(ops(['health', '--state', dir, '--state', dir]));
});

test('lost observation and changed facts fail the operator integrity check', async (t) => {
  const { dir, api } = await personal(t);
  const candidate = content();
  await record(api, await deliver(api, await open(api), candidate), [observe(candidate)]);
  const read = () => ops(['health', '--state', dir]);
  assert.equal((await read()).coverage.missing, 1);
  const db = new DatabaseSync(join(dir, 'workspace.sqlite'));
  try {
    db.exec('UPDATE cx_members SET epoch=epoch+1');
    const revoked = await read();
    assert.equal(revoked.coverage.ignored, 1);
    assert.equal(revoked.coverage.missing, 2);
    db.exec('UPDATE cx_observations SET epoch=epoch+1');
    await assert.rejects(read(), /inconsistent/);
    db.exec('UPDATE cx_observations SET epoch=epoch-1');
    db.exec("UPDATE cx_observations SET body=json_set(body,'$.outcome','fail')");
    await assert.rejects(read(), /inconsistent/);
    db.exec('DELETE FROM cx_observations');
    await assert.rejects(read(), /inconsistent/);
  } finally {
    db.close();
  }
});

test('missing cost observations remain in the denominator and withhold the total', async (t) => {
  const { dir, database } = await personal(t);
  const ctx = { db: database, access: { mode: 'personal' }, project: 'local' };
  const file = (name) => fileURLToPath(new URL('../evals/' + name + '.json', import.meta.url));
  await evaluationCommand(['freeze', file('study')], ctx);
  await evaluationCommand(['record', file('record-a-original')], ctx);
  const health = await ops(['health', '--state', dir]);
  const study = health.studies[0];
  assert.equal(study.assigned, 4);
  assert.equal(study.missing, 3);
  assert.equal(study.missingCost, 3);
  assert.equal(study.totalMinor, null);
  assert.equal(health.attention, true);
  assert(!JSON.stringify(health).includes('reader-trial'));
});

test('a failed insert leaves a sealed, unverified directory while an untouched source stays available', async (t) => {
  const { dir, api } = await personal(t),
    root = temp(t);
  await open(api);
  const path = join(root, 'backup');
  await ops(['backup', '--state', dir, '--to', path]);
  const file = join(path, 'snapshot.json');
  const image = JSON.parse(readFileSync(file));
  image.tables.cx_members.push(image.tables.cx_members[0]);
  const content = JSON.stringify(image);
  writeFileSync(file, content);
  const to = join(root, 'failed');
  await assert.rejects(
    ops(['restore', '--from', path, '--digest', bytesHash(content), '--to', to]),
    /UNIQUE/,
  );
  assert(existsSync(join(to, '.clinx-recovery')));
  assert(!existsSync(join(to, 'verified.json')));
  assert.equal((await api.result('w')).work.seq, 1);
  const existing = join(root, 'existing');
  mkdirSync(existing);
  await assert.rejects(ops(['backup', '--state', dir, '--to', existing]), /EEXIST/);
});

test('local backup includes the owner library and delivery receipts, reports omissions, and keeps unknown effects unresolved', async (t) => {
  const { SkillStore } = await import('../dist/skills/storage.js');
  const { Journal } = await import('../dist/delivery/journal.js');
  const { dir } = await personal(t),
    root = temp(t);
  const skills = new SkillStore(join(dir, 'skills'));
  const journal = new Journal(dir, 'local', 'self');
  try {
    const state = ['--state', dir],
      path = join(root, 'backup'),
      to = join(root, 'sealed');
    const backup = () => ops(['backup', ...state, '--to', path]);
    skills.put('pending', 'private-host', { id: 'unsettled' });
    await assert.rejects(backup(), /pending/);
    assert(!existsSync(path));
    skills.remove('pending', 'private-host');
    skills.put('owners', 'private-host', { host: 'test', task: 'a' });
    mkdirSync(join(dir, 'skills', 'saved-version'));
    writeFileSync(join(dir, 'other.sqlite'), 'private');
    const record = {
      request: 'r',
      work: 'w',
      project: 'local',
      actor: 'self',
      state: 'running',
      root,
      approval: bytesHash('reviewed'),
      expiresAt: Date.now() + 10000,
      actions: [],
      rounds: [],
    };
    journal.reserve(record);
    await assert.rejects(backup(), /active writers/);
    assert(!existsSync(path));
    journal.save({ ...record, state: 'unknown' });
    const saved = await backup();
    assert.equal(saved.health.omittedEntries.root, 1);
    assert.equal(saved.health.omittedEntries.skills, 1);
    assert(!JSON.stringify(saved).includes('private-host'));
    const restored = await ops(['restore', '--from', path, '--digest', saved.sha256, '--to', to]);
    assert.equal(restored.health.delivery.unresolved, 1);
    assert.equal(restored.health.skills.owners, 1);
    assert.deepEqual(restored.omittedAtSource, saved.health.omittedEntries);
    assert(!existsSync(join(to, 'skills', 'saved-version')));
    assert(!existsSync(join(to, 'other.sqlite')));
    assert.throws(() => new SkillStore(join(to, 'skills')), /offline/);
    assert.throws(() => new Journal(to, 'local', 'self'), /Recovered/);
  } finally {
    skills.close();
    journal.close();
  }
});

test('standalone execution state restores without inventing workspace rows', async (t) => {
  const root = temp(t),
    dir = join(root, 'ops'),
    backup = join(root, 'backup'),
    to = join(root, 'restore');
  const input = {
    host: 'command',
    cwd: root,
    executable: process.execPath,
    id: 'run',
    args: ['-e', 'process.exit(0)'],
  };
  const preview = previewExecution(dir, 'work', input);
  await execute(dir, 'work', input, preview.digest);
  const saved = await ops(['backup', '--state', dir, '--to', backup]);
  const result = await ops(['restore', '--from', backup, '--digest', saved.sha256, '--to', to]);
  assert.equal(result.health.included.root, false);
  assert.equal(result.observationPrivacy.status, 'not-included');
  assert(!existsSync(join(to, 'workspace.sqlite')));
  assert.equal(executionStatus(to, 'work', 'run').state, 'completed');
});

test('offline reconciliation pages pin the archive and list only bounded identities and object references', async (t) => {
  const { dir, api } = await personal(t),
    root = temp(t);
  const candidate = content();
  await record(api, await deliver(api, await open(api), candidate), [observe(candidate)]);
  const backup = join(root, 'copy'),
    saved = await ops(['backup', '--state', dir, '--to', backup]);
  const audit = (section, ...extra) =>
    ops(['audit', '--from', backup, '--digest', saved.sha256, '--section', section, ...extra]);
  const first = await audit('receipts', '--limit', '1');
  assert.equal((await audit('works')).items[0].seq, 3);
  assert.equal(first.total, 3);
  assert.equal(first.nextOffset, 1);
  const last = await audit('receipts', '--offset', String(first.nextOffset));
  assert.equal(last.nextOffset, null);
  assert.equal(last.items.length, 2);
  assert.equal(
    (await audit('artifacts')).items[0].components[0].artifact,
    candidate.components[0].artifact,
  );
  assert.equal((await audit('observations')).items[0].reference, observe(candidate).reference);
  assert(!Object.hasOwn((await audit('members')).items[0], 'token'));
  await assert.rejects(audit('members', '--limit', '101'));
  await assert.rejects(audit('logs'));
  await assert.rejects(
    ops(['audit', '--from', backup, '--digest', 'invalid', '--section', 'receipts']),
    /digest/,
  );
});

function privacyFixture(t) {
  const root = temp(t);
  const dir = temp(t);
  const lib = new SkillLibrary(join(dir, 'skills'));
  t.after(() => lib.close());
  function lock(task, library = lib) {
    const input = { task, refs: ['clinx-delivery'] };
    return library.lock(input, library.preview(input).previewDigest);
  }
  const { name, digest } = lock('private-task').selected[0];
  const fact = (evidence) => ({ name, digest, kind: 'read', host: 'private-host', evidence });
  function erase(task, targets = 'all') {
    const { previewDigest } = lib.forgetObservations(task, targets);
    lib.forgetObservations(task, targets, previewDigest);
  }
  async function backup(id, source = dir) {
    const path = join(root, id);
    const { sha256, health } = await ops(['backup', '--state', source, '--to', path]);
    return { path, sha256, time: health.capturedAt };
  }
  return { root, lib, lock, fact, erase, backup };
}

test('sealed restore applies only later observation stops, deletions and counters, before inserting any data', async (t) => {
  const { root, lib, lock, fact, erase, backup } = privacyFixture(t);
  lib.observe('private-task', fact('earlier'));
  erase('private-task');
  lib.observe('private-task', fact('private-forgotten-evidence-01'));
  const keep = lib.observe('private-task', fact('keep'));
  for (const task of ['halt', 'other']) {
    lock(task);
    lib.observe(task, fact('same-id'));
  }
  const old = await backup('old');
  const first = lib.exportObservations('private-task').items[0];
  erase('private-task', [first.id]);
  lib.stopObserving('halt');
  erase('halt');
  lib.observe('private-task', fact('new-private-observation'));
  lock('later');
  lib.observe('later', fact('later-removed'));
  erase('later');
  lock('stopped-later');
  lib.stopObserving('stopped-later');
  const recent = await backup('recent');
  const source = ['--from', old.path, '--digest', old.sha256];
  const control = ['--privacy-from', recent.path, '--privacy-digest', recent.sha256];
  const to = join(root, 'sealed');
  const result = await ops(['restore', ...source, '--to', to, ...control]);
  assert(result.sealed && result.verified);
  assert.deepEqual(result.observationPrivacy, {
    status: 'applied',
    sha256: recent.sha256,
    capturedAt: recent.time,
    filtered: 2,
    stopsAdded: 2,
    deletionMarkersAdded: 3,
  });
  assert(!JSON.stringify(result).includes('private-'));
  const proof = JSON.parse(readFileSync(join(to, 'verified.json')));
  assert.equal(proof.sha256, old.sha256);
  assert.deepEqual(proof.observationPrivacy, result.observationPrivacy);
  const again = await ops(['restore', ...source, ...control, '--to', join(root, 'again')]);
  assert.deepEqual(again.observationPrivacy, result.observationPrivacy);
  for (const copy of [old, recent]) {
    assert.equal(bytesHash(readFileSync(join(copy.path, 'snapshot.json'))), copy.sha256);
  }
  const state = join(to, 'skills');
  assert.throws(() => new SkillLibrary(state), /offline/);
  const bytes = readFileSync(join(state, 'library.sqlite'));
  assert(!bytes.includes('private-forgotten-evidence-01'));
  assert(!bytes.includes('new-private-observation'));
  // Simulate approved activation of this isolated test copy only.
  renameSync(join(to, '.clinx-recovery'), join(root, 'audit'));
  const current = new SkillLibrary(state);
  t.after(() => current.close());
  const exported = current.exportObservations('private-task');
  assert.equal(exported.counts.removed, 2);
  assert.deepEqual(
    exported.items.map((i) => i.evidence),
    ['keep'],
  );
  assert.deepEqual(current.observe('private-task', fact('keep')), keep);
  for (const evidence of ['earlier', 'private-forgotten-evidence-01'])
    assert.throws(() => current.observe('private-task', fact(evidence)), /removed/);
  assert.equal(current.exportObservations('halt').items.length, 0);
  assert.throws(() => current.observe('halt', fact('attempt')), /stopped/);
  assert.deepEqual(current.exportObservations('other'), lib.exportObservations('other'));
  assert.throws(() => current.inspect('later'), /Unknown/);
  lock('later', current);
  assert.throws(() => current.observe('later', fact('later-removed')), /removed/);
  lock('stopped-later', current);
  assert.throws(() => current.observe('stopped-later', fact('attempt')), /stopped/);
});

test('privacy restore requires two pinned consistent snapshots of the same library and never silently falls back', async (t) => {
  const { root, lib, fact, backup, erase } = privacyFixture(t);
  lib.observe('private-task', fact('kept'));
  lib.stopObserving('private-task');
  const old = await backup('old');
  erase('private-task');
  const recent = await backup('recent');
  const source = ['--from', old.path, '--digest', old.sha256];
  const to = join(root, 'invalid');
  const restore = (...args) => ops(['restore', ...source, '--to', to, ...args]);
  const apply = (copy) => restore('--privacy-from', copy.path, '--privacy-digest', copy.sha256);
  await assert.rejects(restore('--privacy-from', recent.path), /Missing --privacy-digest/);
  await assert.rejects(restore('--privacy-digest', recent.sha256), /Missing --privacy-from/);
  await assert.rejects(apply({ path: recent.path, sha256: old.sha256 }), /digest/);
  await assert.rejects(apply(old), /newer/);
  await assert.rejects(
    restore('--pg-bin', root, '--privacy-from', recent.path, '--privacy-digest', recent.sha256),
    /PostgreSQL/,
  );
  const other = temp(t);
  new SkillLibrary(join(other, 'skills')).close();
  await assert.rejects(apply(await backup('foreign', other)), /same Skill library/);
  const original = JSON.parse(readFileSync(join(old.path, 'snapshot.json')));
  const later = JSON.parse(readFileSync(join(recent.path, 'snapshot.json')));
  const originalRecord = original.tables.skills.find((row) => row.kind === 'observations');
  const mutations = [
    (rows) => rows.filter((row) => row.kind !== 'observation-stop'),
    (rows) => rows.filter((row) => row.kind !== 'observation-count'),
    (rows) => rows.filter((row) => row.kind !== 'locks'),
    (rows) => rows.filter((row) => row.kind !== 'privacy'),
    (rows) =>
      rows.filter((row) => row.kind === 'observation-stop' || !row.kind.startsWith('observation-')),
    (rows) => [...rows, originalRecord],
    (rows) => [...rows, rows.find((row) => row.kind === 'observation-removed')],
    (rows) =>
      rows.map((row) => (row.kind === 'observation-stop' ? { ...row, value: 'false' } : row)),
  ];
  for (const [i, mutate] of mutations.entries()) {
    const path = join(root, 'altered-' + i);
    mkdirSync(path, { mode: 0o700 });
    const contents = JSON.stringify({
      ...later,
      tables: { ...later.tables, skills: mutate(later.tables.skills) },
    });
    writeFileSync(join(path, 'snapshot.json'), contents, { mode: 0o600 });
    await assert.rejects(apply({ path, sha256: bytesHash(contents) }), /inconsistent Skill/);
  }
  assert(!existsSync(to));
  const standard = await restore();
  assert(standard.sealed && standard.verified);
  assert.equal(standard.observationPrivacy.status, 'unchecked');
  assert.match(standard.next, /unchecked/);
  assert.throws(() => new SkillLibrary(join(to, 'skills')), /offline/);
});

test('a closure must still point to the original feedback and exact passing observation in an offline inspection', async (t) => {
  const { dir, api } = await personal(t);
  const candidate = content();
  const first = await deliver(api, await open(api), candidate);
  const report = await api.apply(
    request('feedback', {
      ...target(first),
      issue: {
        check: 'page',
        combination: 'local',
        description: 'Retry loses the filter',
        reproduction: {
          before: 'Filter applied',
          steps: ['Go offline', 'Retry'],
          after: 'Other cities appear',
        },
      },
    }),
  );
  const [item] = (await api.result('w')).issues;
  if (Date.now() <= item.openedAt) await new Promise((resolve) => setTimeout(resolve, 3));
  const observed = await record(api, report, [observe(candidate), observe(candidate, 'query')]);
  const { event, finding } = (await api.result('w')).issues[0].retest;
  const closed = await api.apply(
    request('close', {
      ...target(observed),
      issueId: item.id,
      confirmed: { event, finding },
      evidence: (await api.result('w')).evidence,
      reason: 'Retry verified',
    }),
  );
  const read = () => ops(['health', '--state', dir]);
  await read();
  const db = new DatabaseSync(join(dir, 'workspace.sqlite'));
  try {
    db.prepare("UPDATE cx_log SET receipt=json_set(receipt,'$.retest.finding',?) WHERE seq=?").run(
      '0'.repeat(64),
      closed.seq,
    );
    await assert.rejects(read(), /inconsistent/);
    db.prepare('UPDATE cx_log SET receipt=? WHERE seq=?').run(JSON.stringify(closed), closed.seq);
    await read();
    assert.deepEqual((await api.feedback('w', item.id)).closure, closed);
    for (const at of [item.openedAt, closed.at + 3600_000]) {
      db.prepare('UPDATE cx_log SET receipt=? WHERE seq=?').run(
        JSON.stringify({ ...closed, at }),
        closed.seq,
      );
      await assert.rejects(api.feedback('w', item.id), { code: 'NOT_FOUND' });
      await assert.rejects(read(), /inconsistent/);
    }
    db.prepare('UPDATE cx_log SET receipt=? WHERE seq=?').run(JSON.stringify(closed), closed.seq);
    db.exec("UPDATE cx_issues SET body=json_set(body,'$.reproduction.steps[1]','Wrong action')");
    await assert.rejects(api.feedback('w', item.id), { code: 'NOT_FOUND' });
    await assert.rejects(read(), /inconsistent/);
    db.exec("UPDATE cx_issues SET body=json_set(body,'$.reproduction.steps[1]','Retry')");
    await read();
    db.exec("UPDATE cx_issues SET body=json_set(body,'$.description','Changed after closure')");
    await assert.rejects(read(), /inconsistent/);
  } finally {
    db.close();
  }
});
