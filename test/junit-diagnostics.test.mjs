import test from 'node:test';
import assert from 'node:assert/strict';
import { junitDiagnostics, parseJUnit } from '../dist/junit.js';

const wrap = (body) => '<testsuite name="suite">' + body + '</testsuite>';
test('JUnit navigation retains failure, error and skip reasons without changing parser facts', () => {
  const xml = wrap(
    '<testcase name="failure"><failure type="AssertionError" message="&lt;script&gt;">expected &amp; actual</failure></testcase><testcase name="error"><error message="crash"/></testcase><testcase name="skip"><skipped>not available</skipped></testcase><testcase name="pass"/>',
  );
  const { tests, ...summary } = parseJUnit(xml),
    view = junitDiagnostics(xml);
  assert.deepEqual(view.summary, summary);
  assert.deepEqual(summary, { total: 4, passed: 1, failed: 2, skipped: 1 });
  assert.equal(view.cases[0].id, 'suite#failure');
  assert.match(view.cases[0].detail, /AssertionError\n<script>\nexpected & actual/);
  assert.match(view.cases[1].detail, /error: crash/);
  assert.match(view.cases[2].detail, /skipped: not available/);
  assert.equal(view.cases[0].truncated, false);
  assert.equal(tests.length, 4);
});
test('JUnit navigation bounds failures independently from skips, and marks shortened fields', () => {
  const xml = wrap(
    Array.from({ length: 25 }, (_, i) => `<testcase name="s${i}"><skipped/></testcase>`).join('') +
      Array.from(
        { length: 23 },
        (_, i) =>
          `<testcase name="f${i}${'n'.repeat(1100)}"><failure message="${'m'.repeat(3000)}"/></testcase>`,
      ).join(''),
  );
  const view = junitDiagnostics(xml);
  assert.equal(view.summary.total, 48);
  assert.equal(view.cases.length, 40);
  assert.equal(view.omittedFailed, 3);
  assert.equal(view.omittedSkipped, 5);
  assert.equal(view.cases[20].id.length, 1024);
  assert.equal(view.cases[20].detail.length, 2000);
  assert.equal(view.cases[20].truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(view)) < 140000);
});
test('JUnit navigation validates the whole report beyond the displayed case limit', () => {
  const prefix = Array.from(
    { length: 30 },
    (_, i) => `<testcase name="f${i}"><failure/></testcase>`,
  ).join('');
  for (const xml of [
    wrap(prefix + '<testcase name="f0"/>'),
    wrap(prefix) + 'broken<',
    '<!DOCTYPE x><testsuite/>',
    '<testsuite tests="5"><testcase name="x"/></testsuite>',
    '<testsuite failures="1"><testcase name="x"/></testsuite>',
  ])
    assert.throws(() => junitDiagnostics(xml));
  assert.deepEqual(junitDiagnostics('<testsuite tests="0"></testsuite>').summary, {
    total: 0,
    passed: 0,
    failed: 0,
    skipped: 0,
  });
});
