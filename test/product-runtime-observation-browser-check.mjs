// Manual browser regression against the shipping workbench and the real versioned
// local HTTP fixture. Uses an existing Playwright installation and no native AI.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { setup, register, observationInput } from './candidate-observation-fixture.mjs';
import { buildCandidate } from '../examples/candidate-delivery/build.mjs';
import { repairSource } from '../examples/candidate-delivery/test/flow.mjs';
import { observeCandidate } from '../examples/candidate-delivery/observe.mjs';
import { saveCandidateObservation } from '../dist/candidate-observations.js';
import { startReview } from '../dist/review.js';

import { createRequire } from 'node:module';
const modulePath = process.argv[2];
if (!modulePath) throw new Error('Pass the path of an already installed Playwright module');
const { chromium } = createRequire(import.meta.url)(modulePath);

const cleanups = [];
let browser, review;
const t = { after: (fn) => cleanups.push(fn) };
try {
  const { root, source, a, harness } = await setup(t);
  const ca = await register(root, a, harness.url);
  const oa = (
    await saveCandidateObservation(
      root,
      'change',
      await observationInput(root, ca, await observeCandidate(harness.url, a.manifest)),
    )
  ).observation.reference;
  await repairSource(source);
  const b = await buildCandidate(source, join(root, 'builds'));
  const cb = await register(root, b, harness.url, ca);
  const wrong = (
    await saveCandidateObservation(
      root,
      'change',
      await observationInput(root, cb, await observeCandidate(harness.url, b.manifest)),
    )
  ).observation.reference;
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CLINX_BROWSER_EXECUTABLE
      ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
      : {}),
  });
  const experience = await browser.newPage();
  await experience.goto(harness.url + '/');
  await experience.waitForFunction(() => document.querySelector('#items li'));
  assert.equal(await experience.locator('#items li').count(), 3);
  await harness.select({ webBuild: b, serviceBuild: b });
  await experience.reload();
  await experience.waitForFunction(() => document.querySelector('#items li'));
  assert.equal(await experience.locator('#items li').count(), 2);
  const correct = (
    await saveCandidateObservation(
      root,
      'change',
      await observationInput(root, cb, await observeCandidate(harness.url, b.manifest)),
    )
  ).observation.reference;
  console.log(
    'PASS: real consumer browser observed 3 incorrect items then 2 correct items after actual build switch',
  );
  review = await startReview(root, undefined, {
    allowFeedback: true,
    allowAttachments: true,
    allowTaskWrites: true,
    locale: 'zh-CN',
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const access = new URL(review.url).hash;
  const base =
    review.origin +
    '/app/work/change?view=results&candidate=' +
    cb.id +
    '&candidateDigest=' +
    cb.digest;
  await page.goto(base + access);
  const section = page.locator('section[aria-label="运行观察"]');
  await section.waitFor();
  const mismatch = section.locator('.section-heading').filter({ hasText: '该次捕获与本版不符' });
  const matching = section.locator('.section-heading').filter({ hasText: '该次捕获与本版相符' });
  assert.equal(await mismatch.count(), 1);
  assert.equal(await matching.count(), 1);
  assert.ok(!new URL(page.url()).searchParams.has('observation'));
  await mismatch.getByRole('button', { name: '核对这次观察' }).click();
  await section.getByText(/已选：该次捕获与本版不符/).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('observation'), wrong.id);
  assert.equal(new URL(page.url()).searchParams.get('observationDigest'), wrong.digest);
  await page.getByRole('button', { name: '提出修改', exact: true }).click();
  const editor = page.locator('.result-feedback-editor');
  await editor
    .getByLabel('实际情况', { exact: true })
    .fill('实际打开入口时仍展示旧版本的三项记录。');
  const response = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === '/api/product/work/change/feedback' &&
      r.request().method() === 'POST',
  );
  await editor.getByRole('button', { name: '仅保存反馈', exact: true }).click();
  const saved = await response;
  assert.equal(saved.ok(), true, await saved.text());
  const data = await saved.json();
  assert.deepEqual(data.feedback.report.resultContext.origin.observation, wrong);
  assert.equal(data.feedback.report.resultContext.origin.digest, cb.digest);
  assert.equal(data.feedback.recordedState, 'open');
  console.log(
    'PASS: actual shipped workbench saves the selected candidate, exact mismatching observation and open feedback',
  );
  await page.goto(
    base + '&observation=' + correct.id + '&observationDigest=' + correct.digest + access,
  );
  await section.getByText(/已选：该次捕获与本版相符/).waitFor();
  await page.getByRole('button', { name: '提出修改', exact: true }).click();
  assert.equal(
    await page
      .locator('.result-feedback-editor')
      .getByLabel('实际情况', { exact: true })
      .inputValue(),
    '',
  );
  console.log(
    'PASS: another exact observation is not silently assigned the earlier feedback draft',
  );
  await page.goto(base + '&observation=' + oa.id + '&observationDigest=' + oa.digest + access);
  await section.getByText(/所选观察不可用或已变化/).waitFor();
  await page.getByRole('button', { name: '提出修改', exact: true }).waitFor();
  assert.equal(
    await page.getByRole('button', { name: '提出修改', exact: true }).isDisabled(),
    true,
  );
  await section.getByRole('button', { name: '取消关联观察' }).click();
  await section.getByText(/可选择实际体验对应的运行观察/).waitFor();
  assert.ok(!new URL(page.url()).searchParams.has('observation'));
  assert.deepEqual(errors, []);
  console.log(
    'PASS: wrong-candidate observation is not substituted; only explicit clearing restores unbound feedback',
  );
} finally {
  await browser?.close();
  await review?.stop();
  for (const fn of cleanups.reverse()) await fn();
}
