import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fixture, put } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { evidenceInputSchema, evidenceSchema } from '../dist/schema.js';
import { reviewAttachment, previewAttachment, saveAttachment } from '../dist/review-attachment.js';
import { inspectObservation } from '../dist/review-observations.js';
import { evidenceIndex } from '../dist/evidence-store.js';
import { addFeedback, listFeedback } from '../dist/feedback.js';
import { delivery } from '../dist/delivery.js';

const experience = () => ({
  title: 'Reading list preview',
  url: 'https://preview.example.test/reading-list?version=fixture-1#saved',
});

async function setup(entry) {
  const root = await fixture((config) => {
    config.checks[0].command = [
      process.execPath,
      '-e',
      'require("node:fs").writeFileSync("must-not-run", "ran")',
    ];
  });
  await put(join(root, 'capture/log.txt'), 'Observed fixture bytes');
  const state = await reviewAttachment(root, 'change');
  return {
    root,
    input: {
      recordId: randomUUID(),
      expectedBindingDigest: state.bindingDigest,
      observation: {
        ...(entry === undefined ? {} : { experience: entry }),
        obligations: ['behavior'],
        observedAt: '2026-01-01T00:00:00.000Z',
        observer: 'Fixture reviewer',
        method: 'manual',
        target: {
          identity: 'Isolated reading list',
          revision: 'fixture-1',
          environment: 'Synthetic preview',
          dataIdentity: 'reading-list-fixture-1',
        },
        outcome: 'inconclusive',
        summary: 'Reading list displayed the recorded fixture',
        limitations: ['Remote availability and deployed version were not checked'],
        artifacts: [{ path: 'capture/log.txt', description: 'Observed fixture log' }],
      },
    },
  };
}

async function save(root, input) {
  const preview = await previewAttachment(root, 'change', input);
  return saveAttachment(root, 'change', { ...input, expectedPreviewDigest: preview.digest });
}

function feedback(entry, id = 'preview-feedback') {
  return {
    id,
    title: 'Review the saved reading list preview',
    reportedAt: '2026-01-01T00:00:00.000Z',
    reporter: 'Fixture reviewer',
    target: entry.record.observation.target,
    observedTaskDigest: entry.record.capturedInputs.taskDigest,
    expected: 'The reading list shows the saved item',
    actual: 'The displayed item needs further review',
    steps: ['Open the recorded preview', 'Inspect the saved item'],
    references: [{ kind: 'observation', id: entry.record.id, sha256: entry.recordSha256 }],
  };
}

test('observations without an experience retain their bytes, preview identity and record identities', async () => {
  const { root, input } = await setup();
  const preview = await previewAttachment(root, 'change', input);
  const { artifacts: _originals, ...observation } = input.observation;
  assert.deepEqual(preview.observation, observation);
  assert.equal(
    preview.digest,
    sha256(
      canonical({
        taskId: 'change',
        capturedInputs: preview.capturedInputs,
        observation,
        artifacts: preview.artifacts,
        totalBytes: preview.totalBytes,
      }),
    ),
  );
  const saved = await saveAttachment(root, 'change', {
    ...input,
    expectedPreviewDigest: preview.digest,
  });
  const path = join(root, saved.path);
  const original = await readFile(path);
  const historical = JSON.parse(original);
  assert.equal(Object.hasOwn(historical.observation, 'experience'), false);
  assert.deepEqual(evidenceSchema.parse(historical), historical);
  const digest = sha256(canonical(historical));
  const rawDigest = sha256(original);

  for (let read = 0; read < 2; read++) {
    const entry = (await inspectObservation(root, 'change', input.recordId)).records[0];
    assert.equal(entry.record.id, input.recordId);
    assert.equal(entry.recordDigest, digest);
    assert.equal(entry.recordSha256, rawDigest);
    assert.equal(Object.hasOwn(entry.record.observation, 'experience'), false);
    const index = await evidenceIndex(root, 'change');
    assert.equal(index.records[0].recordSha256, rawDigest);
    assert.equal(Object.hasOwn(index.records[0].observation, 'experience'), false);
    assert.deepEqual(await readFile(path), original);
  }
});

test('experience title and exact URL survive preview, archive and bounded metadata reads', async () => {
  const originalExperience = {
    title: 'Reading list <preview> & review',
    url: 'HTTPS://Preview.Example.test:443/reading-list?item=a%20b#saved',
  };
  const { root, input } = await setup(originalExperience);
  const preview = await previewAttachment(root, 'change', input);
  assert.equal(preview.executed, false);
  assert.deepEqual(preview.observation.experience, originalExperience);
  assert.ok(!(await readdir(root)).includes('.clinx'));
  const saved = await saveAttachment(root, 'change', {
    ...input,
    expectedPreviewDigest: preview.digest,
  });
  assert.deepEqual(saved.record.observation.experience, originalExperience);
  assert.equal(saved.record.id, input.recordId);
  const original = await readFile(join(root, saved.path));
  assert.deepEqual(JSON.parse(original).observation.experience, originalExperience);
  const entry = (await inspectObservation(root, 'change', input.recordId)).records[0];
  assert.deepEqual(entry.record.observation.experience, originalExperience);
  assert.equal(entry.recordSha256, sha256(original));
  assert.deepEqual(
    (await evidenceIndex(root, 'change')).records[0].observation.experience,
    originalExperience,
  );
  const snapshot = (await delivery(root, 'change')).delivery;
  assert.deepEqual(snapshot.evidence.records[0].observation.experience, originalExperience);
  assert.equal(snapshot.receipt.verdict, null);
  assert.deepEqual(await readFile(join(root, saved.path)), original);
});

test('experience rejects unsafe URL forms and enforces bounded strict navigation metadata', async () => {
  const { root, input } = await setup(experience());
  const prefix = 'https://preview.example.test/';
  const longest = prefix + 'a'.repeat(4096 - prefix.length);
  for (const url of [
    'http://localhost:3210/preview',
    'https://[::1]:3210/preview',
    experience().url,
    longest,
  ]) {
    const parsed = evidenceInputSchema.parse({
      ...input.observation,
      experience: { title: 'x'.repeat(160), url },
    });
    assert.equal(parsed.experience.url, url);
  }
  for (const url of [
    '',
    ' ',
    null,
    42,
    '//preview.example.test/preview',
    '/preview',
    'javascript:alert(1)',
    'data:text/html,preview',
    'file:///tmp/preview.html',
    'ftp://preview.example.test/preview',
    'https://',
    'https://[invalid]/preview',
    'https://reviewer@preview.example.test/preview',
    'https://reviewer:secret@preview.example.test/preview',
    'https://:secret@preview.example.test/preview',
    'https://%72eviewer@preview.example.test/preview',
    ' https://preview.example.test/preview',
    'https://preview.example.test/preview ',
    'https://preview.example.test/a b',
    'https://preview.example.test/a\tb',
    'https://preview.example.test/a\nb',
    'https://preview.example.test/preview\n',
    'https://preview.example.test/preview\r',
    'https://preview.example.test/preview\r\n',
    'https://preview.example.test/a\rb',
    'https://preview.example.test/a\u0000b',
    'https://preview.example.test/a\u001fb',
    'https://preview.example.test/a\u007fb',
    'https://preview.example.test/a\u00a0b',
    'https://preview.example.test/a\\b',
    'https://preview.example.test\\@other.example.test/preview',
    longest + 'a',
  ]) {
    await assert.rejects(
      previewAttachment(root, 'change', {
        ...input,
        observation: { ...input.observation, experience: { title: 'Preview', url } },
      }),
      { name: 'ZodError' },
      `Rejected URL: ${JSON.stringify(url)}`,
    );
  }
  for (const entry of [
    null,
    {},
    { url: experience().url },
    { title: 'Preview' },
    { ...experience(), title: '' },
    { ...experience(), title: ' ' },
    { ...experience(), title: 'x'.repeat(161) },
    { ...experience(), title: 'invalid\u0000title' },
    { ...experience(), verified: true },
  ]) {
    await assert.rejects(
      previewAttachment(root, 'change', {
        ...input,
        observation: { ...input.observation, experience: entry },
      }),
      { name: 'ZodError' },
    );
  }
  assert.ok(!(await readdir(root)).includes('.clinx'));
});

test('changing, adding or removing an experience after preview refuses the stale save', async () => {
  for (const change of ['title', 'url', 'add', 'remove']) {
    const { root, input } = await setup(change === 'add' ? undefined : experience());
    const preview = await previewAttachment(root, 'change', input);
    if (change === 'title') input.observation.experience.title = 'A different preview';
    if (change === 'url') input.observation.experience.url = 'https://other.example.test/preview';
    if (change === 'add') input.observation.experience = experience();
    if (change === 'remove') delete input.observation.experience;
    const next = await previewAttachment(root, 'change', input);
    assert.notEqual(next.digest, preview.digest);
    await assert.rejects(
      saveAttachment(root, 'change', { ...input, expectedPreviewDigest: preview.digest }),
      /changed since preview/,
    );
    assert.ok(!(await readdir(root)).includes('.clinx'));
  }
});

test('experience reads keep changed local binding separate from unchecked remote state without fetching or execution', async (t) => {
  const remote = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Experience reads must not fetch the recorded URL');
  });
  const { root, input } = await setup(experience());
  const saved = await save(root, input);
  const original = await readFile(join(root, saved.path));
  const before = (await inspectObservation(root, 'change', input.recordId)).records[0];
  assert.equal(before.localBinding, 'matches');
  assert.equal(before.remoteState, 'not-checked');
  await addFeedback(root, 'change', feedback(before));
  await put(join(root, 'src/input.txt'), 'Changed local fixture');

  const current = (await inspectObservation(root, 'change', input.recordId)).records[0];
  assert.equal(current.integrity, 'intact');
  assert.equal(current.localBinding, 'changed');
  assert.deepEqual(
    current.bindingChanges.map((item) => [item.kind, item.source]),
    [['source', 'main']],
  );
  assert.equal(current.remoteState, 'not-checked');
  assert.equal(current.record.observation.outcome, 'inconclusive');
  assert.deepEqual(current.record.observation.experience, experience());
  assert.equal(current.recordSha256, before.recordSha256);
  const history = await listFeedback(root, 'change', 'preview-feedback');
  assert.equal(history.references[0].integrity, 'matches');
  assert.equal(history.references[0].supportsResolution, false);
  assert.match(history.references[0].reason, /local binding: changed/);
  const snapshot = (await delivery(root, 'change')).delivery;
  assert.equal(snapshot.evidence.remoteState, 'not-checked');
  assert.equal(snapshot.receipt.verdict, null);
  assert.equal(remote.mock.callCount(), 0);
  assert.ok(!(await readdir(root)).includes('must-not-run'));
  assert.ok(!(await readdir(join(root, '.clinx'))).includes('runs'));
  assert.deepEqual(await readFile(join(root, saved.path)), original);
});

test('feedback pins exact observation bytes and retains experience through the existing reference', async () => {
  const { root, input } = await setup(experience());
  const saved = await save(root, input);
  const path = join(root, saved.path);
  const original = await readFile(path);
  const entry = (await inspectObservation(root, 'change', input.recordId)).records[0];
  const report = feedback(entry);
  const added = await addFeedback(root, 'change', report);
  assert.deepEqual(added.record.event.report.references, report.references);
  assert.deepEqual(added.record.links, [
    { reference: report.references[0], sha256: sha256(original) },
  ]);
  assert.equal(Object.hasOwn(added.record.event.report, 'experience'), false);
  const first = await listFeedback(root, 'change', report.id);
  assert.equal(first.references[0].integrity, 'matches');
  const referenced = (await inspectObservation(root, 'change', first.references[0].reference.id))
    .records[0];
  assert.deepEqual(referenced.record.observation.experience, experience());
  assert.equal(referenced.recordSha256, first.references[0].reference.sha256);
  const eventBytes = await readFile(join(root, added.path));

  // Even a formatting-only change invalidates a feedback link to earlier bytes.
  await put(path, Buffer.concat([original, Buffer.from('\n')]));
  const changed = (await inspectObservation(root, 'change', input.recordId)).records[0];
  assert.equal(changed.recordDigest, entry.recordDigest);
  assert.notEqual(changed.recordSha256, entry.recordSha256);
  await assert.rejects(
    addFeedback(root, 'change', { ...report, id: 'stale-preview-feedback' }),
    /changed since inspection/,
  );
  assert.equal((await listFeedback(root, 'change', report.id)).references[0].integrity, 'invalid');
  assert.deepEqual(await readFile(join(root, added.path)), eventBytes);
  const fresh = await addFeedback(root, 'change', feedback(changed, 'refreshed-preview-feedback'));
  assert.equal(fresh.record.links[0].sha256, changed.recordSha256);
  assert.deepEqual(changed.record.observation.experience, experience());
});

test('generated experience URL patterns preserve scheme casing and reject final line breaks', async () => {
  const schema = JSON.parse(
    await readFile(new URL('../schemas/evidence-input.schema.json', import.meta.url), 'utf8'),
  );
  const patterns = schema.properties.experience.properties.url.allOf.map(
    (rule) => new RegExp(rule.pattern),
  );
  for (const value of [
    'http://example.test/preview',
    'HTTPS://example.test/preview',
    'HtTpS://example.test/preview',
  ]) {
    assert.ok(
      patterns.every((pattern) => pattern.test(value)),
      value,
    );
  }
  for (const value of [
    'https://example.test/preview\n',
    'https://example.test/preview\r',
    'https://example.test/preview\r\n',
    'https://example.test/a b',
    'file:///tmp/preview',
  ]) {
    assert.ok(!patterns.every((pattern) => pattern.test(value)), JSON.stringify(value));
  }
});
