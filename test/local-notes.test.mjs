import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  readFileSync,
  readdirSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { promisify } from 'node:util';
import { digest } from '../dist/identity.js';
import { localTransaction, LocalNotes } from '../dist/local-notes.js';
import { snapshot } from '../dist/operations/snapshot.js';
import { initPersonal, initTeam } from '../dist/storage/access.js';
import { personal } from './helpers.mjs';

const scope = digest(['one', 'two']);
const notes = (dir, project = 'local', roots = scope) => new LocalNotes(dir, project, roots);
const file = (dir) => join(dir, 'local-notes.sqlite');
const marker = (dir) => join(dir, '.clinx-notes.id');
const stale = { code: 'STALE', status: 409 };

test('local notes are lazy, private, isolated by personal project, root set and workspace', async (t) => {
  const { dir, database } = await personal(t);
  const second = await personal(t);
  await initPersonal(database, 'another');
  await initTeam(database, 'shared', 'lead');
  const before = await snapshot({ state: dir });
  const list = readdirSync(dir);
  const open = notes(dir);
  const blank = open.read();
  assert.equal(blank.draft.text, null);
  assert.equal(blank.pin.work, null);
  assert.equal(blank.pin.seq, null);
  assert.equal(blank.pin.at, null);
  assert.equal(blank.draft.at, null);
  assert.match(blank.pin.version, /^[0-9a-f]{64}$/);
  assert.notEqual(blank.draft.version, blank.pin.version);
  assert.deepEqual(blank, notes(dir).read());
  assert.throws(() => notes(dir, 'shared'), { code: 'UNAVAILABLE' });
  assert.throws(() => notes(dir, 'unregistered'), { code: 'UNAVAILABLE' });
  assert.throws(() => notes(dir, 'local', 'bad-scope'));
  assert.deepEqual(readdirSync(dir), list);
  assert(!existsSync(file(dir)) && !existsSync(marker(dir)));
  assert.equal(
    localTransaction(dir, false, (db, id) => {
      assert.equal(db, null);
      return id;
    }),
    readFileSync(join(dir, '.clinx-root.id'), 'utf8'),
  );
  const text = '  Inspect a non-production route\n  保留缩进\n';
  const saved = open.draft(blank.draft.version, text);
  assert.equal(saved.draft.text, text);
  assert(saved.draft.at > 0);
  assert.deepEqual(saved.pin, blank.pin);
  assert.deepEqual(notes(dir).read(), saved);
  for (const path of [file(dir), marker(dir)]) assert.equal(lstatSync(path).mode & 0o077, 0);
  for (const other of [
    notes(dir, 'another'),
    notes(dir, 'local', digest(['two'])),
    notes(second.dir),
  ]) {
    const initial = other.read();
    assert.notEqual(initial.draft.version, blank.draft.version);
    assert.equal(initial.draft.text, null);
    assert.throws(() => other.draft(blank.draft.version, 'foreign'), stale);
    assert.throws(() => other.pin(blank.pin.version, 'wrong', 1), stale);
    assert.deepEqual(other.read(), initial);
  }
  const after = await snapshot({ state: dir });
  assert.deepEqual(after.tables, before.tables);
  assert.equal(after.omittedEntries.root, before.omittedEntries.root + 2);
  assert.doesNotMatch(JSON.stringify(after), /non-production route/);
  open.close();
  assert.throws(() => open.read(), { code: 'CLOSED' });
  open.close();
});

test('slot changes are independent and old tabs cannot resurrect a cleared draft or pinned work', async (t) => {
  const { dir } = await personal(t);
  const a = notes(dir);
  const b = notes(dir);
  const before = b.read();
  const draft = a.draft(before.draft.version, 'note');
  const pin = b.pin(before.pin.version, 'job', 7);
  assert.deepEqual(pin.draft, draft.draft);
  assert.equal(a.read().pin.work, 'job');
  assert.equal(a.read().pin.seq, 7);
  assert.throws(() => a.draft(before.pin.version, null), stale);
  assert.throws(() => a.draft(before.draft.version, null), stale);
  const cleared = a.draft(draft.draft.version, null);
  assert.equal(cleared.draft.text, null);
  assert.deepEqual(cleared.pin, pin.pin);
  assert.notEqual(cleared.draft.version, before.draft.version);
  assert.throws(() => b.draft(draft.draft.version, 'restore'), stale);
  const again = b.pin(pin.pin.version, null, null);
  assert.equal(again.pin.work, null);
  assert.equal(again.pin.seq, null);
  assert.notEqual(again.pin.version, before.pin.version);
  assert.throws(() => a.pin(pin.pin.version, 'job', 7), stale);
  assert.deepEqual(notes(dir).read(), again);
  const restored = b.draft(cleared.draft.version, 'note');
  assert.notEqual(restored.draft.version, draft.draft.version);
});

test('invalid input never writes and failed project mutations roll back without losing notes', async (t) => {
  const { dir } = await personal(t);
  const a = notes(dir);
  const { draft, pin } = a.read();
  for (const text of ['', '  \r\n ', 2, {}, 'x'.repeat(4001)])
    assert.throws(() => a.draft(draft.version, text));
  for (const [key, seq] of [
    [null, 2],
    ['w', null],
    ['a/b', 1],
    ['w', 0],
    ['w', 0.5],
  ])
    assert.throws(() => a.pin(pin.version, key, seq));
  assert.throws(() => a.draft('', 'missing version'));
  assert(!existsSync(file(dir)));
  const text = 'a'.repeat(4000);
  const saved = a.draft(draft.version, text);
  assert.equal(saved.draft.text, text);
  assert.throws(
    () =>
      localTransaction(dir, true, (db) => {
        db.prepare('INSERT INTO project_bindings VALUES(?,?)').run('example', 'metadata');
        throw Error('reverted');
      }),
    /reverted/,
  );
  assert.equal(
    localTransaction(
      dir,
      false,
      (db) => db.prepare('SELECT count(*) AS n FROM project_bindings').get().n,
    ),
    0,
  );
  assert.throws(() => localTransaction(dir, false, (db) => db.exec('DELETE FROM notes')));
  assert.deepEqual(a.read(), saved);
});

test('competing processes serialize saves from an empty store and from a saved revision', async (t) => {
  const { dir } = await personal(t);
  const a = notes(dir);
  const url = new URL('../dist/local-notes.js', import.meta.url).href;
  const save = async (version, text) => {
    const source = `import { LocalNotes } from ${JSON.stringify(url)};
   const [dir,scope,version,text]=process.argv.slice(1);
   const store=new LocalNotes(dir,'local',scope);
   try {store.draft(version,text);console.log('saved');}
   catch(error){console.log(error.code);}
   finally{store.close()}`;
    const result = await promisify(execFile)(
      process.execPath,
      ['--input-type=module', '-e', source, dir, scope, version, text],
      { timeout: 15000 },
    );
    return result.stdout.trim();
  };
  for (const values of [
    ['first', 'other'],
    ['second', 'last'],
  ]) {
    const { version } = a.read().draft;
    const results = await Promise.all(values.map((text) => save(version, text)));
    assert.deepEqual([...results].sort(), ['STALE', 'saved']);
    assert.equal(a.read().draft.text, values[results.indexOf('saved')]);
  }
});

test('refuse a recovery marker, links, swapped or orphaned files and unsafe modes without repair', async (t) => {
  const { dir } = await personal(t);
  const a = notes(dir);
  const other = join(dir, 'elsewhere');
  writeFileSync(other, 'untouched', { mode: 0o600 });
  for (const path of [
    file(dir),
    file(dir) + '-journal',
    file(dir) + '-wal',
    file(dir) + '-shm',
    marker(dir),
  ]) {
    symlinkSync(other, path);
    assert.throws(() => a.read());
    assert.equal(readFileSync(other, 'utf8'), 'untouched');
    unlinkSync(path);
  }
  const saved = a.draft(a.read().draft.version, 'before');
  const recovery = join(dir, '.clinx-recovery');
  writeFileSync(recovery, 'pending');
  assert.throws(() => a.read());
  assert.throws(() => a.draft(saved.draft.version, 'lost'));
  unlinkSync(recovery);
  for (const path of [file(dir), marker(dir)]) {
    chmodSync(path, 0o644);
    assert.throws(() => a.read());
    chmodSync(path, 0o600);
    linkSync(path, path + '.link');
    assert.throws(() => a.read());
    unlinkSync(path + '.link');
    renameSync(path, path + '.old');
    assert.throws(() => a.read());
    assert.throws(() => a.draft(saved.draft.version, 'lost'));
    assert(!existsSync(path));
    writeFileSync(path, 'untouched', { mode: 0o600 });
    assert.throws(() => a.read());
    assert.equal(readFileSync(path, 'utf8'), 'untouched');
    unlinkSync(path);
    renameSync(path + '.old', path);
  }
  assert.deepEqual(notes(dir).read(), saved);
});

test('a damaged or relabelled record cannot silently become a blank slot', async (t) => {
  const { dir } = await personal(t);
  const a = notes(dir);
  const original = a.draft(a.read().draft.version, 'private example');
  const db = new DatabaseSync(file(dir));
  try {
    const newScope = digest(['changed']);
    db.prepare('UPDATE notes SET scope=?').run(newScope);
    assert.throws(() => notes(dir, 'local', newScope).read(), { code: 'STATE_CHANGED' });
    db.prepare('UPDATE notes SET scope=?, body=?').run(scope, 'private example invalid JSON');
    for (const run of [() => a.read(), () => a.draft(original.draft.version, 'other')])
      assert.throws(
        run,
        (e) => e.code === 'STATE_CHANGED' && !e.message.includes('private example'),
      );
  } finally {
    db.close();
  }
});
