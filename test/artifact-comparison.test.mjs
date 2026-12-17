import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { compareArtifacts } from '../dist/context/artifact-comparison.js';

const csv = 'id,label\nmaple,西街\nbirch,西街\ncedar,南路\n';
const sha = (raw) => createHash('sha256').update(raw).digest('hex');
function scenario(t, baseline = csv, format = 'csv', key = 'id') {
  const area = fs.mkdtempSync(join(tmpdir(), 'clinx-compare-'));
  t.after(() => fs.rmSync(area, { recursive: true, force: true }));
  const root = join(area, 'exports');
  fs.mkdirSync(join(root, 'previous'), { recursive: true });
  const input = {
    root,
    expected: 'previous/base',
    normal: 'control',
    recovered: 'replay',
    format,
    key,
  };
  const write = (role, body) => fs.writeFileSync(join(root, input[role]), body);
  for (const role of ['expected', 'normal', 'recovered']) write(role, baseline);
  return {
    root,
    input,
    write,
    compare: (overrides = {}) => compareArtifacts({ ...input, ...overrides }),
  };
}

test('read-only comparison preserves logical CSV records, BOM, quotes, embedded newlines and duplicate display labels', (t) => {
  const data =
    '\uFEFF"stable,key",message,last\r\n"a""b","🐦青""example"",\r\nline two",\r\n"__proto__","🐦青""example"",\r\nline two",';
  const { compare, root } = scenario(t, data, 'csv', 'stable,key');
  const before = fs.readdirSync(root, { recursive: true });
  const report = compare({ normal: './control' });
  assert.equal(report.status, 'match');
  assert.equal(report.keyDigest, sha('stable,key'));
  assert.deepEqual(report.expected, {
    status: 'reference',
    rows: 2,
    digest: sha(data),
    bytes: Buffer.byteLength(data),
  });
  for (const actual of [report.normal, report.recovered])
    assert.deepEqual(actual, { ...report.expected, status: 'match' });
  assert.match(report.message, /未执行工程命令或记录验收/);
  assert.doesNotMatch(JSON.stringify(report), /stable,key|example|__proto__|clinx-compare-/);
  assert.deepEqual(fs.readdirSync(root, { recursive: true }), before);
  assert.equal(fs.readFileSync(join(root, 'replay'), 'utf8'), data);
});

test('two plausible retry repairs can fail differently, independently of normal path', (t) => {
  const { write, compare } = scenario(t);
  write('recovered', csv.replace('birch,西街\n', 'birch,西街\nbirch,西街\n'));
  const repeated = compare();
  assert.equal(repeated.status, 'different');
  assert.equal(repeated.normal.status, 'match');
  const diff = repeated.recovered.differences;
  assert.equal(diff.duplicate, 1);
  assert.deepEqual(diff.examples, [{ kind: 'duplicate', firstRow: 2, actualRow: 3 }]);
  assert.equal(diff.firstByte, Buffer.byteLength('id,label\nmaple,西街\nbirch,西街\n') + 1);
  write('recovered', csv.replace('birch,西街\n', ''));
  assert.deepEqual(compare().recovered.differences.examples, [{ kind: 'missing', expectedRow: 2 }]);
  write('recovered', csv);
  write('normal', csv.replace('南路', '北路'));
  const regressed = compare();
  assert.equal(regressed.status, 'different');
  assert.equal(regressed.recovered.status, 'match');
  assert.deepEqual(regressed.normal.differences.examples, [
    { kind: 'changed', actualRow: 3, expectedRow: 3 },
  ]);
});

test('one offset and one example per cause, with shared order insulated from insertion, deletion and repetition', (t) => {
  const { compare, write } = scenario(t);
  write('recovered', 'id,label\nbirch,西街\nbirch,变更\nlarch,北路\nlarch,北路\nmaple,西街\n');
  const report = compare();
  const { examples, ...counts } = report.recovered.differences;
  assert.deepEqual(counts, {
    duplicate: 2,
    extra: 1,
    changed: 1,
    missing: 1,
    reordered: 2,
    formatOnly: false,
    firstByte: 10,
  });
  assert.deepEqual(
    examples.find((e) => e.kind === 'reordered'),
    { kind: 'reordered', actualRow: 1, expectedRow: 2 },
  );
  assert.deepEqual(
    examples.find((e) => e.kind === 'duplicate'),
    { kind: 'duplicate', actualRow: 2, firstRow: 1 },
  );
  assert.equal(examples.length, 5);
  assert.doesNotMatch(JSON.stringify(report), /birch|larch|北路|西街|maple/);
  write('recovered', 'id,label\nlarch,北路\nbirch,西街\ncedar,南路\n');
  assert.equal(compare().recovered.differences.reordered, 0);
});

test('representation-only changes remain visible and do not masquerade as payload changes', (t) => {
  const { compare, write } = scenario(t);
  for (const transformed of [
    csv.trimEnd(),
    '\uFEFF' + csv,
    csv.replaceAll('\n', '\r\n'),
    csv.replaceAll('西街', '"西街"'),
    'label,id\n西街,maple\n西街,birch\n南路,cedar\n',
  ]) {
    write('recovered', transformed);
    const report = compare();
    assert.equal(report.status, 'different');
    assert.equal(report.recovered.differences.formatOnly, true);
    assert.deepEqual(report.recovered.differences.examples, []);
    assert.match(report.message, /格式有差异/);
  }
  write('recovered', csv.replace('label', 'title'));
  assert.equal(compare().recovered.differences.changed, 3);
});

test('malformed CSV, blank keys, ambiguous and empty baselines never yield matches', (t) => {
  const { compare, write } = scenario(t);
  for (const [raw, code] of [
    ['', 'empty'],
    ['id,label\n', 'empty'],
    ['id,id\na,b', 'header'],
    ['id,\na,b', 'header'],
    ['ID,label\na,b', 'header'],
    ['id,label\na,"b"tail', 'csv'],
    ['id,label\na,b"', 'csv'],
    ['id,label\n"a,b', 'csv'],
    ['id,label\na,b\n\n', 'csv'],
    ['id,label\na,b,c', 'csv'],
    ['id,label\na,b\ra,c', 'csv'],
    ['id,label\n ,b', 'key'],
    ['\uFEFF\uFEFF' + csv, 'encoding'],
    [csv + '\x00', 'encoding'],
    [Buffer.from([0xc1, 0x80]), 'encoding'],
  ]) {
    write('expected', raw);
    const report = compare();
    assert.equal(report.status, 'inconclusive');
    assert.equal(report.expected.issue.code, code);
    assert.equal(report.normal.issue.code, 'reference');
    assert.equal(report.recovered.issue.code, 'reference');
  }
  write('expected', csv + 'birch,西街\n');
  assert.deepEqual(compare().expected.issue, { code: 'duplicate', row: 4, firstRow: 2 });
  write('expected', csv);
  write('normal', csv.trimEnd());
  write('recovered', csv + 'bad,"open');
  const report = compare();
  assert.equal(report.status, 'inconclusive');
  assert.equal(report.normal.status, 'different');
  assert.equal(report.normal.differences.formatOnly, true);
  assert.deepEqual(report.recovered.issue, { code: 'csv', row: 4 });
});

test('typed keys and canonical nested data distinguish NDJSON changes from representation', (t) => {
  const source = '\uFEFF{"id":1,"info":{"x":false,"y":[2,3]}}\r\n{"id":"1","other":null}\r\n';
  const { compare, write } = scenario(t, source, 'ndjson');
  assert.equal(compare().status, 'match');
  write('normal', '{"info":{"y":[2,3],"x":false},"id":1.0}\n{"id":"1","other":null}');
  write('recovered', source.replace('[2,3]', '[3,2]'));
  const report = compare();
  assert.equal(report.normal.differences.formatOnly, true);
  assert.deepEqual(report.recovered.differences.examples, [
    { kind: 'changed', actualRow: 1, expectedRow: 1 },
  ]);
  write('recovered', source + '{"id":1,"info":{"x":false,"y":[2,3]}}\r\n');
  assert.deepEqual(compare().recovered.differences.examples, [
    { kind: 'duplicate', actualRow: 3, firstRow: 1 },
  ]);
  assert.equal(compare({ key: 'constructor' }).expected.issue.code, 'key');
  const unusual = scenario(t, '{"__proto__":"token","name":"secret"}\n', 'ndjson', '__proto__');
  assert.equal(unusual.compare().status, 'match');
  assert.doesNotMatch(JSON.stringify(unusual.compare()), /__proto__|token|secret/);
});

test('ambiguous, truncated, inexact and invalid NDJSON stop at the affected record, never echo data', (t) => {
  const base = '{"id":1}\n';
  const { compare, write } = scenario(t, base, 'ndjson');
  for (const [line, code] of [
    ['{"id":"secret"', 'ndjson'],
    ['{"id":1,"\\u0069d":2}', 'ndjson'],
    ['{"id":2,"x":{"a":1,"a":2}}', 'ndjson'],
    ['{"id":9007199254740993}', 'ndjson'],
    ['{"id":2,"x":1.0000000000000000000000001}', 'ndjson'],
    ['{"id":2,"x":0.' + '1'.repeat(257) + '}', 'ndjson'],
    ['{"id":2,"x":1e1024}', 'ndjson'],
    ['{"id":2}\r', 'ndjson'],
    ['\n', 'ndjson'],
    ['{"id":2,"note":"\\udfff"}', 'ndjson'],
    ['{"id":2,"inner":{"\\udfff":"ok"}}', 'ndjson'],
    ['[]', 'ndjson'],
    ['null', 'ndjson'],
    ['{"id":null}', 'key'],
    ['{"id":2.5}', 'key'],
    ['{"id":false}', 'key'],
    ['{"id":[]}', 'key'],
    ['{"id":""}', 'key'],
    ['{"id":"\\ud800"}', 'key'],
    ['{}', 'key'],
  ]) {
    write('recovered', base + line);
    const report = compare();
    assert.equal(report.status, 'inconclusive');
    assert.deepEqual(report.recovered.issue, { code, row: 2 });
    assert.equal(report.normal.status, 'match');
    assert.doesNotMatch(JSON.stringify(report), /secret/);
  }
  write('recovered', base + '{"id":"' + '1'.repeat(512) + '"}');
  assert.equal(compare().recovered.differences.extra, 1);
});

test('invalid roots, traversal, links, non-regular files and aliasing cannot produce evidence', (t) => {
  const { root, compare } = scenario(t);
  fs.symlinkSync(join(root, 'control'), join(root, 'shortcut'));
  fs.symlinkSync(join(root, 'previous'), join(root, 'alias'), 'dir');
  fs.symlinkSync(root, join(root, '..', 'alt'), 'dir');
  fs.writeFileSync(join(root, '..', 'outside'), csv);
  for (const recovered of [
    'shortcut',
    'alias/base',
    '../outside',
    'previous/../control',
    join(root, 'control'),
    'control\\x',
    'c:/control',
    '\x1b[31m',
  ]) {
    const report = compare({ recovered });
    assert.equal(report.status, 'inconclusive');
    assert.equal(report.recovered.issue.code, 'path');
    assert.equal(report.recovered.digest, undefined);
    assert.doesNotMatch(JSON.stringify(report), /clinx-compare-|shortcut|outside|alias|\x1b/);
  }
  assert.equal(compare({ recovered: './control' }).recovered.issue.code, 'alias');
  for (const candidate of ['missing', 'previous'])
    assert.equal(compare({ recovered: candidate }).recovered.issue.code, 'file');
  for (const dir of [join(root, '..', 'alt'), join(root, 'replay'), '/'])
    assert.equal(compare({ root: dir }).expected.issue.code, 'root');
  fs.linkSync(join(root, 'replay'), join(root, 'second'));
  assert.equal(compare().recovered.issue.code, 'file');
});

test('content change to an earlier file during a later read invalidates the three-way capture', (t) => {
  const { compare, write } = scenario(t);
  const read = fs.readSync;
  let calls = 0;
  const mocked = t.mock.method(fs, 'readSync', (...args) => {
    const count = read(...args);
    if (count > 0 && ++calls === 3) write('expected', csv + 'fir,南路\n');
    return count;
  });
  try {
    syncBuiltinESMExports();
    const report = compare();
    assert.equal(calls, 3);
    assert.equal(report.status, 'inconclusive');
    for (const role of ['expected', 'normal', 'recovered'])
      assert.deepEqual(report[role], { status: 'inconclusive', issue: { code: 'drift' } });
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
});

test('file, record, line and column budgets reject partial comparisons', (t) => {
  const { compare, write } = scenario(t);
  write('recovered', Buffer.alloc(4 * 1024 * 1024 + 1));
  assert.equal(compare().recovered.issue.code, 'size');
  write('recovered', 'id\n' + '1\n'.repeat(50001));
  assert.deepEqual(compare().recovered.issue, { code: 'limit', row: 50001 });
  write('recovered', 'id,' + Array.from({ length: 256 }, (_, i) => i).join(',') + '\n');
  assert.equal(compare().recovered.issue.code, 'header');
  const n = scenario(t, '{"id":1}', 'ndjson');
  n.write('recovered', '{"id":"' + '川'.repeat(90000) + '"}');
  assert.equal(n.compare().recovered.issue.code, 'line');
});

test('mistyped requests fail before any file read', (t) => {
  const { compare } = scenario(t);
  for (const invalid of [
    { key: '  ' },
    { key: '\x1b' },
    { format: 'json' },
    { expected: '' },
    { root: 42 },
  ])
    assert.throws(() => compare(invalid), { code: 'INPUT' });
});
