import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import {
  exportProductResourceSkill,
  ProductResourceSkillError,
} from '../dist/product-resource-skill.js';

const digest = (value) => createHash('sha256').update(value).digest('hex');
const resourceDigest = digest('synthetic complete stored resource');
const resource = () => ({
  id: '39ee86cb-8ccd-40b6-b861-7671d859d336',
  revision: 3,
  type: 'skill',
  skillName: 'coupon-refund-review',
  description:
    'Review coupon stacking and partial-refund calculations when asked to audit a change.',
  content:
    '# Refund review\n\nRead the current requirements. Produce a boundary-case matrix and cite the evidence.\n',
});

function invalid(input, expectedDigest = resourceDigest) {
  assert.throws(
    () => exportProductResourceSkill(input, expectedDigest),
    (error) =>
      error instanceof ProductResourceSkillError &&
      error.status === 400 &&
      error.code === 'invalid_skill' &&
      typeof error.message === 'string' &&
      error.message.length > 0,
  );
}

/** Read the archive directory first, then follow its local-file offset. This is
 * deliberately separate from the exporter and validates the actual ZIP bytes. */
function readSingleFileZip(bytes) {
  assert.ok(Buffer.isBuffer(bytes));
  assert.ok(bytes.length >= 98);
  const end = bytes.length - 22;
  assert.equal(bytes.readUInt32LE(end), 0x06054b50);
  assert.equal(bytes.readUInt16LE(end + 4), 0);
  assert.equal(bytes.readUInt16LE(end + 6), 0);
  assert.equal(bytes.readUInt16LE(end + 8), 1);
  assert.equal(bytes.readUInt16LE(end + 10), 1);
  assert.equal(bytes.readUInt16LE(end + 20), 0);
  const directorySize = bytes.readUInt32LE(end + 12);
  const directory = bytes.readUInt32LE(end + 16);
  assert.equal(directory + directorySize, end);
  assert.equal(bytes.readUInt32LE(directory), 0x02014b50);
  assert.equal(bytes.readUInt16LE(directory + 4), 0x0314);
  assert.equal(bytes.readUInt16LE(directory + 6), 20);
  assert.equal(bytes.readUInt16LE(directory + 8), 0x0800);
  assert.equal(bytes.readUInt16LE(directory + 10), 0);
  assert.equal(bytes.readUInt16LE(directory + 12), 0);
  assert.equal(bytes.readUInt16LE(directory + 14), 33);
  const checksum = bytes.readUInt32LE(directory + 16);
  const size = bytes.readUInt32LE(directory + 20);
  assert.equal(bytes.readUInt32LE(directory + 24), size);
  const nameLength = bytes.readUInt16LE(directory + 28);
  assert.equal(bytes.readUInt16LE(directory + 30), 0);
  assert.equal(bytes.readUInt16LE(directory + 32), 0);
  assert.equal(bytes.readUInt16LE(directory + 34), 0);
  assert.equal(bytes.readUInt16LE(directory + 36), 0);
  assert.equal(bytes.readUInt32LE(directory + 38) >>> 16, 0o100644);
  assert.equal(directorySize, 46 + nameLength);
  const path = bytes.subarray(directory + 46, directory + 46 + nameLength).toString('utf8');
  assert.match(path, /^[a-z0-9]+(?:-[a-z0-9]+)*\/SKILL\.md$/);
  assert.equal(path.split('/').length, 2);

  const local = bytes.readUInt32LE(directory + 42);
  assert.equal(local, 0);
  assert.equal(bytes.readUInt32LE(local), 0x04034b50);
  assert.equal(bytes.readUInt16LE(local + 4), 20);
  assert.equal(bytes.readUInt16LE(local + 6), 0x0800);
  assert.equal(bytes.readUInt16LE(local + 8), 0);
  assert.equal(bytes.readUInt16LE(local + 10), 0);
  assert.equal(bytes.readUInt16LE(local + 12), 33);
  assert.equal(bytes.readUInt32LE(local + 14), checksum);
  assert.equal(bytes.readUInt32LE(local + 18), size);
  assert.equal(bytes.readUInt32LE(local + 22), size);
  assert.equal(bytes.readUInt16LE(local + 26), nameLength);
  assert.equal(bytes.readUInt16LE(local + 28), 0);
  assert.equal(bytes.subarray(local + 30, local + 30 + nameLength).toString('utf8'), path);
  const start = local + 30 + nameLength;
  assert.equal(start + size, directory);
  const contents = bytes.subarray(start, directory);
  assert.equal(crc32(contents), checksum);
  assert.equal(Buffer.from(contents.toString('utf8'), 'utf8').equals(contents), true);
  return { path, contents };
}

function readFrontMatter(contents) {
  const text = contents.toString('utf8');
  assert.ok(text.startsWith('---\n'));
  const end = text.indexOf('\n---\n', 4);
  assert.ok(end > 4);
  const fields = {};
  const metadata = {};
  let inMetadata = false;
  for (const line of text.slice(4, end).split('\n')) {
    if (line === 'metadata:') {
      assert.equal(inMetadata, false);
      inMetadata = true;
      continue;
    }
    const match = /^(  )?([a-z-]+): (".*")$/.exec(line);
    assert.ok(match, 'Each value is a complete JSON-compatible YAML quoted scalar.');
    assert.equal(Boolean(match[1]), inMetadata);
    const target = inMetadata ? metadata : fields;
    assert.equal(Object.hasOwn(target, match[2]), false);
    target[match[2]] = JSON.parse(match[3]);
  }
  return { fields, metadata, body: text.slice(end + 5) };
}

test('exports a real regular-file ZIP with a standard skill and exact provenance', () => {
  const input = resource();
  const result = exportProductResourceSkill(input, resourceDigest);
  assert.equal(result.filename, 'coupon-refund-review-v3.zip');
  assert.equal(result.contentType, 'application/zip');
  assert.equal(result.resourceId, input.id);
  assert.equal(result.resourceRevision, 3);
  assert.equal(result.resourceDigest, resourceDigest);
  assert.equal(result.skillName, input.skillName);
  assert.equal(result.sha256, digest(result.bytes));

  const file = readSingleFileZip(result.bytes);
  assert.deepEqual(result.files, [
    { path: file.path, sha256: digest(file.contents), sizeBytes: file.contents.length },
  ]);
  const document = readFrontMatter(file.contents);
  assert.deepEqual(document.fields, { name: input.skillName, description: input.description });
  assert.deepEqual(document.metadata, {
    'clinx-resource-id': input.id,
    'clinx-resource-revision': '3',
    'clinx-resource-digest': resourceDigest,
  });
  assert.equal(document.body, input.content);
  assert.equal(Object.hasOwn(result, 'installed'), false);
  assert.equal(Object.hasOwn(result, 'loaded'), false);
});

test('the same stored version has identical bytes, while provenance changes are visible in the file', () => {
  const input = resource();
  const first = exportProductResourceSkill(input, resourceDigest);
  const repeated = exportProductResourceSkill(structuredClone(input), resourceDigest);
  assert.deepEqual(first, repeated);
  const nextDigest = digest('synthetic next stored resource');
  const next = exportProductResourceSkill({ ...input, revision: 4 }, nextDigest);
  assert.notEqual(first.sha256, next.sha256);
  assert.notEqual(first.files[0].sha256, next.files[0].sha256);
  const document = readFrontMatter(readSingleFileZip(next.bytes).contents);
  assert.equal(document.metadata['clinx-resource-revision'], '4');
  assert.equal(document.metadata['clinx-resource-digest'], nextDigest);
  assert.equal(document.body, input.content);
});

test('quotes YAML metadata safely and preserves Unicode and Markdown instruction bytes', () => {
  const input = {
    ...resource(),
    description: '当出现 "叠券" 时审阅。\n---\nname: injected\u2028next\u2029line\\end',
    content: '# 金额审阅\r\n\r\n保留原文、换行与边界值：￥0.01。',
  };
  const result = exportProductResourceSkill(input, resourceDigest);
  const file = readSingleFileZip(result.bytes);
  const document = readFrontMatter(file.contents);
  assert.deepEqual(document.fields, { name: input.skillName, description: input.description });
  assert.equal(document.body, input.content + '\n');
  assert.equal(file.path, input.skillName + '/SKILL.md');
});

test('accepts bounded instruction-only skills without a script or tool connection', () => {
  const input = {
    ...resource(),
    skillName: 'a'.repeat(64),
    description: 'd'.repeat(1024),
    content: 'x'.repeat(48 * 1024),
  };
  const result = exportProductResourceSkill(input, resourceDigest);
  const document = readFrontMatter(readSingleFileZip(result.bytes).contents);
  assert.equal(document.fields.name.length, 64);
  assert.equal(document.fields.description.length, 1024);
  assert.equal(document.body, input.content + '\n');
  assert.equal(result.files.length, 1);
});

test('rejects traversal, ambiguous slugs and platform-reserved directory names', () => {
  for (const name of [
    '',
    'a'.repeat(65),
    'UPPER',
    'has_underscore',
    '-leading',
    'trailing-',
    'double--hyphen',
    'two words',
    '.',
    '..',
    '../escape',
    '/absolute',
    'a/b',
    'a\\b',
    '%2e%2e',
    'Ｃｏｕｐｏｎ',
    'con',
    'nul',
    'com1',
    'lpt9',
    null,
  ])
    invalid({ ...resource(), skillName: name });
});

test('rejects invalid type, identity, size, text and duplicate front-matter prefixes', () => {
  for (const changes of [
    { type: 'knowledge' },
    { type: 'service' },
    { id: '../resource' },
    { id: resource().id.toUpperCase() },
    { revision: 0 },
    { revision: 1.5 },
    { revision: Number.MAX_SAFE_INTEGER + 1 },
    { description: '' },
    { description: ' \n\t' },
    { description: 'd'.repeat(1025) },
    { description: 'broken\u0000description' },
    { description: '\ud800' },
    { content: '' },
    { content: '\t \n' },
    { content: 'x'.repeat(48 * 1024 + 1) },
    { content: '中'.repeat(16 * 1024 + 1) },
    { content: 'hidden\u001bcontrol' },
    { content: '\udc00' },
    { content: '---\nname: another\n---\nDo work.' },
    { content: '\ufeff \n---\r\nname: another\r\n---\r\nDo work.' },
  ])
    invalid({ ...resource(), ...changes });
  for (const value of ['', 'a'.repeat(63), 'A'.repeat(64), '../digest', null])
    invalid(resource(), value);
  invalid(null);
});

test('rejects references to files that the single-file package does not contain', () => {
  for (const content of [
    '[Guide](guide.md)',
    '[Guide](../guide.md)',
    '![Diagram](images/diagram.png)',
    '[Guide][rules]\n\n[rules]: instructions.md',
    '<img src="images/diagram.png">',
    '<a href="&#114;eferences/rules.md">Rules</a>',
    '<div style="background:url(images/diagram.png)">Diagram</div>',
    '<img srcset="image.png 1x, image-2.png 2x">',
    '<script src="https://example.com/script.js"></script>',
    'Read references/rules.md first.',
    'Run ' + String.fromCharCode(96) + 'scripts/check.py' + String.fromCharCode(96) + '.',
    'Load ./assets/example.json.',
    'Read $SKILL_DIR/helper.md.',
    'Read \${SKILL_ROOT}/helper.md.',
    '[Local](file:///tmp/instructions.md)',
    '[Executable](javascript:alert%281%29)',
  ])
    invalid({ ...resource(), content });
});

test('allows self anchors, external references and target-repository paths without fetching them', () => {
  const content = [
    '# Review',
    '',
    '[This skill](SKILL.md#review) and [section](#review).',
    '[External guide](https://example.com/references/rules.md).',
    '<a href="https://example.com/docs">External documentation</a>',
    'Inspect ' +
      String.fromCharCode(96) +
      'src/orders.ts' +
      String.fromCharCode(96) +
      ' in the target repository.',
    'Use https://example.com/assets/example.json only if the current task permits external access.',
    'Press <kbd>Enter</kbd> to submit the draft.',
    '',
  ].join('\n');
  const result = exportProductResourceSkill({ ...resource(), content }, resourceDigest);
  assert.equal(readFrontMatter(readSingleFileZip(result.bytes).contents).body, content);
  assert.equal(result.files.length, 1);
});

test('does not mutate the source and supports lossless JSON base64 transport with independent buffers', () => {
  const input = Object.freeze(resource());
  const before = JSON.stringify(input);
  const first = exportProductResourceSkill(input, resourceDigest);
  const transport = JSON.parse(
    JSON.stringify({
      filename: first.filename,
      sha256: first.sha256,
      files: first.files,
      dataBase64: first.bytes.toString('base64'),
    }),
  );
  const downloaded = Buffer.from(transport.dataBase64, 'base64');
  assert.deepEqual(downloaded, first.bytes);
  assert.equal(digest(downloaded), transport.sha256);
  assert.equal(digest(readSingleFileZip(downloaded).contents), transport.files[0].sha256);
  first.bytes.fill(0);
  const next = exportProductResourceSkill(input, resourceDigest);
  assert.equal(next.sha256, transport.sha256);
  assert.deepEqual(next.bytes, downloaded);
  assert.equal(JSON.stringify(input), before);
});

// Inspect central directory offsets and each local record independently.
function readMultiZip(bytes) {
  const end = bytes.length - 22;
  assert.equal(bytes.readUInt32LE(end), 0x06054b50);
  const count = bytes.readUInt16LE(end + 10);
  const central = bytes.readUInt32LE(end + 16);
  assert.equal(central + bytes.readUInt32LE(end + 12), end);
  const entries = new Map();
  let pos = central,
    localEnd = 0;
  for (let i = 0; i < count; i++) {
    assert.equal(bytes.readUInt32LE(pos), 0x02014b50);
    const length = bytes.readUInt16LE(pos + 28);
    const size = bytes.readUInt32LE(pos + 24);
    const local = bytes.readUInt32LE(pos + 42);
    const name = bytes.subarray(pos + 46, pos + 46 + length).toString('utf8');
    assert.equal(local, localEnd);
    assert.equal(bytes.readUInt32LE(local), 0x04034b50);
    assert.equal(bytes.readUInt16LE(local + 8), 0);
    assert.equal(bytes.readUInt32LE(local + 22), size);
    assert.equal(bytes.readUInt16LE(local + 26), length);
    assert.equal(bytes.readUInt16LE(local + 28), 0);
    assert.equal(bytes.readUInt32LE(pos + 38) >>> 16, 0o100644);
    assert.equal(bytes.subarray(local + 30, local + 30 + length).toString('utf8'), name);
    const contents = bytes.subarray(local + 30 + length, local + 30 + length + size);
    assert.equal(crc32(contents), bytes.readUInt32LE(pos + 16));
    assert.equal(crc32(contents), bytes.readUInt32LE(local + 14));
    assert.ok(!entries.has(name));
    entries.set(name, contents);
    localEnd = local + 30 + length + size;
    pos += 46 + length;
  }
  assert.equal(localEnd, central);
  assert.equal(pos, end);
  return entries;
}

const attachment = (path, bytes = Buffer.from('fixture bytes')) => ({
  path,
  dataBase64: bytes.toString('base64'),
});

test('exports a deterministic multi-file native Skill with binary assets and exact per-file hashes', () => {
  const input = {
    ...resource(),
    content:
      'Read [the guide](references/guide.md). Run scripts/check.mjs. Load ./assets/example.bin.',
    skillFiles: [
      attachment('scripts/check.mjs', Buffer.from('console.log("fixture");')),
      attachment('assets/example.bin', Buffer.from([0, 255, 128, 10])),
      attachment('references/guide.md', Buffer.from('# Guide\n')),
    ],
  };
  const output = exportProductResourceSkill(input, resourceDigest);
  const actual = readMultiZip(output.bytes);
  assert.equal(actual.size, 4);
  for (const file of input.skillFiles) {
    const path = input.skillName + '/' + file.path;
    assert.deepEqual(actual.get(path), Buffer.from(file.dataBase64, 'base64'));
  }
  assert.deepEqual(
    output.files,
    [...actual].map(([path, bytes]) => ({ path, sha256: digest(bytes), sizeBytes: bytes.length })),
  );
  assert.deepEqual(
    exportProductResourceSkill(
      { ...input, skillFiles: [...input.skillFiles].reverse() },
      resourceDigest,
    ).bytes,
    output.bytes,
  );
  assert.match(actual.get(input.skillName + '/SKILL.md').toString(), /references\/guide\.md/);
  invalid({ ...input, content: 'Read [missing](references/missing.md).' });
  invalid({ ...input, content: 'Run scripts/missing.mjs.' });
});

test('rejects unsafe, duplicate, ambiguous, oversized and noncanonical Skill attachments', () => {
  for (const path of [
    '../escape',
    '/absolute',
    'C:/absolute',
    'references/../x',
    'references\\x',
    'SKILL.md',
    'skill.md/file',
    'references/CON.txt',
    'references/.hidden',
    'references/x.',
    'assets//x',
    'node_modules/a',
    'references/中.md',
  ])
    invalid({ ...resource(), skillFiles: [attachment(path)] });
  for (const files of [
    [attachment('references/a'), attachment('references/a')],
    [attachment('references/a'), attachment('References/b')],
    [attachment('assets/Foo'), attachment('assets/foo')],
    [attachment('assets/one'), attachment('assets/one/two')],
    [attachment('assets/one/two'), attachment('assets/one')],
    [attachment('assets/a', Buffer.alloc(65537))],
    [attachment('assets/a', Buffer.alloc(65536)), attachment('assets/b', Buffer.alloc(32769))],
    Array.from({ length: 65 }, (_, i) => attachment('assets/f' + i)),
    [{ path: 'references/one', dataBase64: 'YQ' }],
    [{ path: 'references/one', dataBase64: 'YR==' }],
    [{ path: 'references/one', dataBase64: 'YQ==\n' }],
  ])
    invalid({ ...resource(), skillFiles: files });
});
