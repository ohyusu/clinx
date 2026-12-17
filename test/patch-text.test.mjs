import assert from 'node:assert/strict';
import { test } from 'node:test';
import { comparePatchText, patchPaths } from '../dist/patch-text.js';

const bytes = (s) => new TextEncoder().encode(s);
const change = '@@ -1 +1 @@\n-old\n+new\n';
const file = (path, hunk = change) => '--- a/' + path + '\n+++ b/' + path + '\n' + hunk;
const eof = '\\ No newline at end of file\n';
const one = (text, hunk = change) =>
  comparePatchText(
    file('x', hunk),
    new Map([['x', typeof text === 'string' ? bytes(text) : text]]),
  )?.[0];

function reject(diff) {
  assert.equal(patchPaths(diff), null, diff);
  assert.equal(
    comparePatchText(diff, {
      get() {
        assert.fail('partial lookup');
      },
    }),
    null,
  );
}

test('Git quoting, spaces, executable file index, plain labels and missing input', () => {
  const name = 'name \\347\\251\\272\\346\\240\\274.mjs';
  const diff =
    'diff --git "a/' +
    name +
    '" "b/' +
    name +
    '"\nindex 4bd78a1..a011f12 100755\n' +
    '--- "a/' +
    name +
    '"\t\n+++ "b/' +
    name +
    '"\t\n' +
    change +
    '--- 页面/更新 信息\n+++ 页面/更新 信息\n' +
    change +
    file('last');
  assert.deepEqual(patchPaths(diff), ['name 空格.mjs', '页面/更新 信息', 'last']);
  const source = new Map([
    ['name 空格.mjs', bytes('old\n')],
    ['页面/更新 信息', bytes('private\n')],
    ['unrelated', bytes('private\n')],
  ]);
  assert.deepEqual(comparePatchText(diff, source), [
    { path: 'name 空格.mjs', state: 'match', hunks: 1 },
    { path: '页面/更新 信息', state: 'mismatch', line: 1, hunks: 1 },
    { path: 'last', state: 'missing', hunks: 1 },
  ]);
});

test('all original positions count, without widening context or searching for nearby lines', () => {
  const hunk =
    '@@ -1,2 +1,3 @@ title\n context\n-old\n+new\n+extra\n@@ -5 +6 @@\n-final\n+result\n';
  assert.deepEqual(one('context\nold\noutside\ncontext\nfinal\nmore\n', hunk), {
    path: 'x',
    state: 'match',
    hunks: 2,
  });
  for (const [text, line] of [
    ['wrong\nwrong\n', 1],
    ['context\nwrong\nold\nx\nfinal\n', 2],
    ['context\nold\n', 5],
    ['context\nold\na\nfinal\nb\nfinal\n', 5],
  ])
    assert.deepEqual(one(text, hunk), { path: 'x', state: 'mismatch', line, hunks: 2 });
  assert.equal(
    one('first\nold\nthird\n', '@@ -2 +1,0 @@\n-old\n@@ -3 +2 @@\n-third\n+last\n').state,
    'match',
  );
  assert.equal(one('old\n', '@@ -1 +1,2 @@\n old\n+tail\n').state, 'match');
});

test('bytes preserve BOM, LF, CRLF, mixed endings and final newline', () => {
  const crlf = '@@ -1 +1 @@\n-old\r\n+new\n';
  const bom = '@@ -1 +1 @@\n-\uFEFFold\n+new\n';
  assert.equal(one('old\r\n', crlf).state, 'match');
  assert.equal(one('old\n', crlf).state, 'mismatch');
  assert.equal(one('old\r\n').state, 'mismatch');
  assert.equal(one('\uFEFFold\n', bom).state, 'match');
  assert.equal(one('\uFEFFold\n').state, 'mismatch');
  assert.equal(one('old\n', bom).state, 'mismatch');
  assert.equal(one('old').state, 'mismatch');
  const originalEOF = '@@ -1 +1 @@\n-old\n' + eof + '+new\n';
  assert.equal(one('old', originalEOF).state, 'match');
  assert.equal(one('old', originalEOF + eof).state, 'match');
  assert.equal(one('old\n', originalEOF).state, 'mismatch');
  assert.equal(one('older', originalEOF).state, 'mismatch');
  assert.equal(one('old\n', change + eof).state, 'match');
  assert.deepEqual(one('old\nmore\n', change + eof), {
    path: 'x',
    state: 'mismatch',
    line: 2,
    hunks: 1,
  });
  assert.equal(
    one('old\r\nkeep\nend', '@@ -1,3 +1,3 @@\n-old\r\n+new\n keep\n end\n' + eof).state,
    'match',
  );
});

test('reject unsupported text independently of mismatches, including outside a hunk', () => {
  assert.equal(one(new Uint8Array([0xc3, 0x28])).state, 'unsupported');
  for (const text of ['old\nbinary\0', 'old\nlone\rreturn', 'old\n\x7f'])
    assert.equal(one(text).state, 'unsupported');
  assert.equal(one('').state, 'mismatch');
  assert.equal(one(bytes('>old\n<').subarray(1, 5)).state, 'match');
});

test('reject the entire proposal for ambiguous target identities', () => {
  for (const path of [
    '',
    '/x',
    '../x',
    'd/./x',
    'd//x',
    'd\\x',
    'd/.Git/config',
    'C:/x',
    'nul.txt',
    'd/x.',
    'x ',
    'd/\u202ex',
    'd/．．/x',
    'a／b',
    'p%2fx',
  ])
    reject(file(path));
  for (const [a, b] of [
    ['x', 'x'],
    ['x', 'X'],
    ['é', 'e\u0301'],
    ['dir', 'DIR/file'],
    ['a/b', 'a'],
  ])
    reject(file(a) + file(b));
  reject('--- "a/\\377"\n+++ "b/\\377"\n' + change);
  reject('--- /dev/null\n+++ b/x\n' + change);
  reject('--- a/x\n+++ /dev/null\n' + change);
  reject('--- a/x\n+++ b/y\n' + change);
  reject('diff --git a/y b/y\n' + file('x'));
});

test('file creation, deletion, mode, rename, binary and malformed metadata fail closed', () => {
  for (const metadata of [
    'new file mode 100644',
    'deleted file mode 100644',
    'old mode 100644\nnew mode 100755',
    'rename from x\nrename to y',
    'GIT binary patch',
    'index aa..bb 120000',
    'index aa..0000000',
    'index 00..ab',
    'index aa..bb\nindex cc..dd',
  ])
    reject('diff --git a/x b/x\n' + metadata + '\n' + file('x'));
});

test('require anchored, ordered, consistent coordinates and possible EOF markers', () => {
  for (const hunk of [
    '@@ -0,0 +1 @@\n+new\n',
    '@@ -1,0 +2 @@\n+new\n',
    '@@ -0 +0 @@\n-x\n+y\n',
    '@@ -2 +1 @@\n-x\n+y\n',
    '@@ -1 +1,0 @@\n-old\n',
    '@@ -9007199254740992 +9007199254740992 @@\n-x\n+y\n',
    change + change,
    change + '@@ -3 +2 @@\n-x\n+y\n',
    change + '@@ -2 +3 @@\n-x\n+y\n',
    change + eof + eof,
    change + eof + '@@ -2 +2 @@\n-x\n+y\n',
    '@@ -1,2 +1 @@\n-old\n' + eof + ' next\n',
    '@@ -1 +1 @@\n-\n' + eof + '+next\n',
    '@@ -1 +1 @@\n-old\n',
    '@@ -1 +1 @@\n keep\n',
  ])
    reject(file('x', hunk));
});

test('size limits cover targeted files only and do not permit partial comparison over budget', () => {
  const paths = Array.from({ length: 32 }, (_, i) => 'file' + i);
  const diff = paths.map((path) => file(path)).join('');
  assert.deepEqual(patchPaths(diff), paths);
  reject(diff + file('extra'));
  const limit = 2 * 1024 * 1024;
  const large = new Uint8Array(limit).fill(32);
  large.set(bytes('old\n'));
  assert.equal(one(new Uint8Array(limit + 1)).state, 'unsupported');
  const originals = new Map(paths.slice(0, 4).map((path) => [path, large]));
  originals.set('unrelated', large);
  const atLimit = comparePatchText(diff, originals);
  assert.equal(atLimit.filter((v) => v.state === 'match').length, 4);
  originals.set(paths[4], new Uint8Array([10]));
  const over = comparePatchText(diff, originals);
  assert.equal(over.filter((v) => v.state === 'unsupported').length, 5);
  assert.equal(over.filter((v) => v.state === 'missing').length, 27);
});
