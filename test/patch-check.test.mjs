import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Answer, checkPatch, patchPaths } from '../dist/index.js';

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const hunk = (path) => '--- a/' + path + '\n+++ b/' + path + '\n@@ -2 +2 @@\n-keep\n+resume\n';
const diff = hunk('src/a') + hunk('ui/a');
const input = {
  kind: 'patch',
  summary: 'Retry a paused job',
  baseline: 'previous queue',
  protected: 'completed jobs',
  unverified: 'no runs',
  diff,
};
const original = () =>
  new Map([
    ['src/a', Buffer.from('api\nkeep\n')],
    ['ui/a', Buffer.from('screen\nkeep\n')],
  ]);
const bases = [
  { path: 'src/a', sha256: sha256('api\nkeep\n') },
  { path: 'ui/a', sha256: sha256('screen\nkeep\n') },
];

test('bind every supported path once and in order, never silently discard invalid bases', async () => {
  assert.deepEqual(
    patchPaths(diff),
    bases.map((b) => b.path),
  );
  assert.deepEqual(Answer.parse({ ...input, bases }), { ...input, bases });
  for (const bad of [
    [],
    [bases[0]],
    bases.toReversed(),
    [bases[0], bases[0]],
    [...bases, bases[1]],
    [{ ...bases[0], sha256: 'X'.repeat(64) }, bases[1]],
  ]) {
    assert.equal(Answer.safeParse({ ...input, bases: bad }).success, false);
    assert.deepEqual(await checkPatch({ diff, bases: bad }, original()), {
      state: 'unsupported',
      items: [],
    });
  }
  assert(
    !Answer.safeParse({ ...input, bases: [{ ...bases[0], data: 'local' }, bases[1]] }).success,
  );
  assert(
    !Answer.safeParse({ ...input, diff: hunk('../a'), bases: [{ ...bases[0], path: '../a' }] })
      .success,
  );
});

test('matching lines without hashes stay unbound, and matching hashes cannot excuse mismatching lines', async () => {
  const files = original();
  const body = await checkPatch(input, files);
  assert.equal(body.state, 'unbound');
  assert.deepEqual(body.bases, bases);
  const answer = { ...input, bases };
  assert.equal((await checkPatch(answer, files)).state, 'match');
  files.set('ui/a', Buffer.from('screen with edits\nkeep\n'));
  const drift = await checkPatch(answer, files);
  assert.equal(drift.state, 'different');
  assert.deepEqual(
    drift.items.map((i) => i.state),
    ['match', 'different'],
  );
  assert(!JSON.stringify(drift).includes(sha256(files.get('ui/a'))));
  assert(!('bases' in drift));
  files.set('src/a', Buffer.from('api\nwrong\n'));
  const deceptive = {
    ...answer,
    bases: [{ path: 'src/a', sha256: sha256(files.get('src/a')) }, bases[1]],
  };
  const mismatch = await checkPatch(deceptive, files);
  assert.deepEqual(mismatch.items[0], { path: 'src/a', hunks: 1, line: 2, state: 'mismatch' });
  assert.equal(mismatch.state, 'different');
  files.delete('ui/a');
  assert.equal((await checkPatch(answer, files)).state, 'incomplete');
  files.set('ui/a', Buffer.from([255]));
  assert.equal((await checkPatch(answer, files)).state, 'unsupported');
  files.set('ui/a', new Uint8Array(new SharedArrayBuffer(64)));
  assert.equal((await checkPatch(answer, files)).state, 'unsupported');
  files.set('other', Buffer.alloc(0));
  assert.equal((await checkPatch(input, files)).state, 'unsupported');
});

test('the hash and old lines use the same owned bytes across awaits', async () => {
  const files = original();
  const answer = structuredClone({ ...input, bases });
  const checking = checkPatch(answer, files);
  files.get('ui/a').fill(0);
  answer.bases[1].sha256 = '0'.repeat(64);
  const checked = await checking;
  assert.deepEqual(checked.bases, bases);
  assert.equal(checked.state, 'match');
});
