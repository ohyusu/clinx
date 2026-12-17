import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { fixture, put } from './helpers.mjs';
import { evidenceInputSchema } from '../dist/schema.js';
import { reviewAttachment, previewAttachment, saveAttachment } from '../dist/review-attachment.js';
import { listEvidence } from '../dist/evidence.js';
import { delivery } from '../dist/delivery.js';
import { renderDeliveryHtml } from '../dist/delivery-view.js';
import {
  observationAssessmentRows,
  observationAssessmentScript,
} from '../dist/observation-assessment.js';

const assessment = () => ({
  scope: 'source-method',
  intents: ['characterization', 'defensive'],
  substitutes: ['Router <stub>'],
  unobserved: ['Actual device and receiver'],
});
async function setup() {
  const root = await fixture();
  await put(join(root, 'capture.txt'), 'Synthetic trace');
  const state = await reviewAttachment(root, 'change');
  return {
    root,
    input: {
      recordId: randomUUID(),
      expectedBindingDigest: state.bindingDigest,
      observation: {
        obligations: ['behavior'],
        observedAt: '2026-01-01T00:00:00.000Z',
        observer: 'Fixture',
        method: 'tool',
        target: { identity: 'Local method', revision: 'r1' },
        outcome: 'pass',
        summary: 'Characterization matched current behavior',
        artifacts: [{ path: 'capture.txt', description: 'Trace' }],
        limitations: [],
      },
    },
  };
}
test('assessment is optional and legacy observations remain byte-compatible without inferred scope', async () => {
  const { root, input } = await setup();
  assert.equal(Object.hasOwn(evidenceInputSchema.parse(input.observation), 'assessment'), false);
  const preview = await previewAttachment(root, 'change', input);
  const saved = await saveAttachment(root, 'change', {
    ...input,
    expectedPreviewDigest: preview.digest,
  });
  assert.equal(Object.hasOwn(saved.record.observation, 'assessment'), false);
  const html = renderDeliveryHtml((await delivery(root, 'change')).delivery, 'en');
  assert.match(html, /Not recorded; cannot infer/);
});
test('all declared scopes round-trip while acceptance intent never creates an acceptance verdict', async () => {
  const { root, input } = await setup(),
    before = await readFile(join(root, 'clinx/tasks/change/contract.json'));
  for (const scope of [
    'source-method',
    'component',
    'integration',
    'browser',
    'native-host',
    'other',
    'unknown',
  ]) {
    input.recordId = randomUUID();
    input.observation.assessment = { ...assessment(), scope, intents: ['acceptance'] };
    const preview = await previewAttachment(root, 'change', input);
    const saved = await saveAttachment(root, 'change', {
      ...input,
      expectedPreviewDigest: preview.digest,
    });
    assert.deepEqual(saved.record.observation.assessment, input.observation.assessment);
    const entry = (await listEvidence(root, 'change', input.recordId)).records[0];
    assert.equal(entry.integrity, 'intact');
    assert.equal(entry.remoteState, 'not-checked');
  }
  const snapshot = (await delivery(root, 'change')).delivery;
  assert.equal(snapshot.receipt.verdict, null);
  assert.deepEqual(await readFile(join(root, 'clinx/tasks/change/contract.json')), before);
  for (const locale of ['en', 'zh-CN']) {
    const html = renderDeliveryHtml(snapshot, locale);
    assert.match(html, /Router &lt;stub&gt;/);
    assert.doesNotMatch(html, /<stub>/);
  }
});
test('partial, invalid, duplicate, ambiguous and oversized declarations reject before archiving', async () => {
  const { root, input } = await setup();
  const invalid = [
    null,
    {},
    { scope: 'source-method' },
    { ...assessment(), scope: 'production-certified' },
    { ...assessment(), intents: [] },
    { ...assessment(), intents: ['unknown', 'acceptance'] },
    { ...assessment(), intents: ['defensive', 'defensive'] },
    { ...assessment(), intents: ['made-up'] },
    { ...assessment(), substitutes: [' '] },
    { ...assessment(), unobserved: Array(33).fill('x') },
    { ...assessment(), substitutes: Array(33).fill('x') },
    { ...assessment(), certified: true },
  ];
  for (const value of invalid)
    await assert.rejects(
      previewAttachment(root, 'change', {
        ...input,
        observation: { ...input.observation, assessment: value },
      }),
    );
  assert.deepEqual((await listEvidence(root, 'change')).records, []);
});
test('assessment changes invalidate a reviewed attachment preview', async () => {
  const { root, input } = await setup();
  input.observation.assessment = assessment();
  const preview = await previewAttachment(root, 'change', input);
  for (const delta of [
    { scope: 'native-host' },
    { intents: ['acceptance'] },
    { substitutes: [] },
    { unobserved: [] },
  ]) {
    await assert.rejects(
      saveAttachment(root, 'change', {
        ...input,
        observation: { ...input.observation, assessment: { ...assessment(), ...delta } },
        expectedPreviewDigest: preview.digest,
      }),
      /changed since/,
    );
  }
  assert.deepEqual((await listEvidence(root, 'change')).records, []);
});
test('browser and offline presentation preserve mixed intent and empty-list uncertainty', () => {
  for (const locale of ['en', 'zh-CN'])
    for (const value of [
      undefined,
      assessment(),
      { ...assessment(), substitutes: [], unobserved: [], intents: ['unknown'] },
    ]) {
      const rows = runInNewContext(
        observationAssessmentScript + 'observationAssessmentRows(value,locale)',
        { value, locale },
      );
      assert.deepEqual(JSON.parse(JSON.stringify(rows)), observationAssessmentRows(value, locale));
    }
  assert.match(JSON.stringify(observationAssessmentRows(assessment(), 'en')), /Characterization/);
  assert.match(
    JSON.stringify(
      observationAssessmentRows({ ...assessment(), substitutes: [], unobserved: [] }, 'en'),
    ),
    /completeness is not established/,
  );
});
