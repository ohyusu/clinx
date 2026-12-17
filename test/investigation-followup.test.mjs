import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { buildInvestigationFollowUp } from '../dist/investigation-followup.js';
import { readInvestigationArchive } from '../dist/investigation-archive.js';
import { readInvestigation } from '../dist/investigations.js';
import { taskHandoff } from '../dist/task-handoff.js';
import { canonical, sha256 } from '../dist/files.js';
import { investigationFixture, archiveInvestigation } from './investigation-fixtures.mjs';
import { put, json } from './helpers.mjs';

const input = { id: '12345678-1234-4234-8234-123456789abc', digest: 'a'.repeat(64) };
const citation = { source: 'main', path: 'entry.ts', sha256: 'b'.repeat(64) };
const secondCitation = { source: 'main', path: 'consumer.ts', sha256: 'c'.repeat(64) };
const reference = {
  operation: '22345678-1234-4234-8234-123456789abc',
  reportDigest: 'd'.repeat(64),
};
const digest = 'e'.repeat(64);
const finding = (classification, questionIndex = 0, citations = []) => ({
  questionIndex,
  classification,
  answer: 'An original recorded answer',
  impact: 'A recorded effect to investigate',
  citations,
  ...(classification === 'access' ? { action: 'Inspect an existing read capability' } : {}),
  ...(classification === 'decision' ? { input: { kind: 'text', label: 'Business value' } } : {}),
});
const report = (findings) => ({
  version: 1,
  kind: 'clinx-investigation',
  taskId: 'change',
  basisDigest: 'f'.repeat(64),
  summary: 'An archived investigation',
  findings,
});
const state = (citation, questionIndex, state = 'current') => ({
  questionIndex,
  citation,
  state,
  issue: state === 'current' ? null : 'Recorded bytes could not be matched',
});
const previous = (findings) => ({
  selection: reference,
  ...reference,
  input,
  recordPath: 'input.json',
  requestDigest: '1'.repeat(64),
  outputDigest: '2'.repeat(64),
  continuationDigest: '3'.repeat(64),
  messageId: 'answer',
  report: report(findings),
  citations: [],
});
const model = (findings, options = {}) =>
  buildInvestigationFollowUp({
    report: report(findings),
    reportDigest: digest,
    input,
    citations: [],
    ...options,
  });

test('follow-up view identifies original question indices and derives all next categories without promoting findings', () => {
  const findings = [
      finding('fact', 3, [citation]),
      finding('follow-up', 0),
      finding('access', 4),
      finding('decision', 1),
      finding('conflict', 2, [citation, secondCitation]),
    ],
    before = canonical(findings),
    result = model(findings, {
      citations: [state(citation, 3), state(citation, 2), state(secondCitation, 2)],
    });
  assert.deepEqual(result.previous, { status: 'none' });
  assert.deepEqual(
    result.questions.map(({ identity, next }) => [identity, next]),
    [
      [{ reportDigest: digest, questionIndex: 3 }, 'review-finding'],
      [{ reportDigest: digest, questionIndex: 0 }, 'investigate'],
      [{ reportDigest: digest, questionIndex: 4 }, 'access'],
      [{ reportDigest: digest, questionIndex: 1 }, 'decision'],
      [{ reportDigest: digest, questionIndex: 2 }, 'conflict'],
    ],
  );
  assert.ok(result.questions.every((item) => item.comparison === null));
  assert.equal(canonical(findings), before);
  assert.doesNotMatch(canonical(result), /"accepted"|"resolved"|"progress"|"passed"/);
});

test('changed, missing and unavailable citation checks are separate from declarations and need evidence recheck', () => {
  const findings = [
      finding('fact', 0, [citation, secondCitation]),
      finding('decision', 1, [citation]),
      finding('follow-up', 2, [citation]),
      finding('conflict', 3, [citation, secondCitation]),
    ],
    result = model(findings, {
      citations: [
        state(citation, 0),
        state(secondCitation, 0, 'changed'),
        state(citation, 1, 'unavailable'),
        // Checking another question cannot fill the missing question 2 state.
        state(citation, 42),
        state(citation, 3),
      ],
    });
  assert.deepEqual(
    result.questions.map((item) => item.citations),
    [
      { current: 1, changed: 1, unavailable: 0 },
      { current: 0, changed: 0, unavailable: 1 },
      { current: 0, changed: 0, unavailable: 1 },
      { current: 1, changed: 0, unavailable: 1 },
    ],
  );
  assert.ok(result.questions.every((item) => item.next === 'recheck-evidence'));
  assert.deepEqual(
    result.questions.map((item) => item.classification),
    ['fact', 'decision', 'follow-up', 'conflict'],
  );
});

test('comparison tracks exact one-hop declarations and wording, never semantic progress or applicability', () => {
  const changedBytes = { ...citation, sha256: '0'.repeat(64) },
    before = finding('follow-up', 0, [citation, secondCitation]),
    after = {
      ...finding('fact', 0, [changedBytes, secondCitation]),
      answer: 'A differently worded assertion, still only a report',
    },
    result = model([after], {
      previousReference: reference,
      previous: previous([before]),
      citations: [state(changedBytes, 0), state(secondCitation, 0)],
    });
  assert.deepEqual(result.previous, { status: 'available', reference });
  assert.deepEqual(result.questions[0].comparison, {
    previousClassification: 'follow-up',
    classificationChanged: true,
    wordingChanged: true,
    citations: {
      added: [changedBytes],
      removed: [citation],
      retained: [secondCitation],
    },
  });
  assert.equal(result.questions[0].next, 'review-finding');
  assert.doesNotMatch(canonical(result), /"accepted"|"resolved"|"progress"|"passed"/);
  const unchanged = model([before], {
    previousReference: reference,
    previous: previous([before]),
    citations: [state(citation, 0, 'changed'), state(secondCitation, 0)],
  });
  assert.deepEqual(unchanged.questions[0].comparison.citations.retained, [
    citation,
    secondCitation,
  ]);
  assert.equal(unchanged.questions[0].comparison.wordingChanged, false);
  assert.equal(unchanged.questions[0].next, 'recheck-evidence');
});

test('comparison requires an explicit exact reference, same immutable input and task, and preserves failures', () => {
  const findings = [finding('follow-up')],
    record = previous(findings);
  assert.deepEqual(model(findings, { previous: record }).previous, { status: 'none' });
  for (const altered of [
    { ...record, operation: randomUUID() },
    { ...record, reportDigest: '4'.repeat(64) },
    { ...record, selection: { ...reference, reportDigest: '4'.repeat(64) } },
    { ...record, input: { ...input, digest: '4'.repeat(64) } },
    { ...record, report: { ...record.report, taskId: 'another' } },
  ]) {
    const result = model(findings, { previousReference: reference, previous: altered });
    assert.equal(result.previous.status, 'unavailable');
    assert.deepEqual(result.previous.reference, reference);
    assert.match(result.previous.issue, /exact selected report and input/);
    assert.equal(result.questions[0].comparison, null);
  }
  for (const options of [
    {},
    { previous: record, previousIssue: 'Task declarations changed during inspection' },
  ]) {
    const result = model(findings, { previousReference: reference, ...options });
    assert.equal(result.previous.status, 'unavailable');
    assert.deepEqual(result.previous.reference, reference);
    assert.ok(result.previous.issue);
    if (options.previousIssue) assert.equal(result.previous.issue, options.previousIssue);
    assert.equal(result.questions[0].comparison, null);
  }
});

test('decision value and recommendation differences are record wording differences without adopting answers', () => {
  const earlier = finding('decision'),
    latest = { ...earlier, input: { kind: 'text', label: 'An updated business value label' } },
    result = model([latest], {
      previousReference: reference,
      previous: previous([earlier]),
    });
  assert.equal(result.questions[0].comparison.classificationChanged, false);
  assert.equal(result.questions[0].comparison.wordingChanged, true);
  assert.equal(result.questions[0].next, 'decision');
  assert.equal('choice' in result.questions[0], false);
});

async function files(root, relative = '') {
  const captured = {};
  for (const entry of await fs.readdir(join(root, relative), { withFileTypes: true })) {
    const path = join(relative, entry.name);
    if (entry.isDirectory()) Object.assign(captured, await files(root, path));
    else captured[path] = sha256(await fs.readFile(join(root, path)));
  }
  return captured;
}

test('real read derives a first-report follow-up without running declared commands or writing task and archive files', async (t) => {
  const s = await investigationFixture(t),
    archived = await archiveInvestigation(s),
    before = await files(s.root),
    result = await readInvestigation(s.root, 'change', archived.operation);
  assert.equal(result.current, 'current', result.issue);
  assert.deepEqual(result.followUp.previous, { status: 'none' });
  assert.deepEqual(
    result.followUp.questions.map((item) => item.next),
    ['review-finding', 'review-finding', 'decision', 'access'],
  );
  assert.ok(
    result.followUp.questions.every((item) => item.identity.reportDigest === result.reportDigest),
  );
  assert.deepEqual(await files(s.root), before);
  await assert.rejects(fs.stat(join(s.root, 'unexpected-execution')), { code: 'ENOENT' });
  await assert.rejects(fs.stat(join(s.root, '.clinx/runs')), { code: 'ENOENT' });
});

test('real continuation compares only the exact previous report despite a missing ancestor and newer unselected report', async (t) => {
  const s = await investigationFixture(t),
    firstReport = {
      ...s.report,
      findings: [
        { ...s.report.findings[0], classification: 'follow-up' },
        ...s.report.findings.slice(1),
      ],
    },
    first = await archiveInvestigation(s, {
      report: firstReport,
      input: { investigationPrevious: { operation: randomUUID(), reportDigest: '9'.repeat(64) } },
    }),
    archive = await readInvestigationArchive(s.root, 'change', first.operation),
    selected = { operation: archive.operation, reportDigest: archive.reportDigest };
  // A newer record with the same original questions must never be selected implicitly.
  await archiveInvestigation(s, {
    report: {
      ...s.report,
      findings: [
        { ...s.report.findings[0], answer: 'Newer but unrelated unselected answer' },
        ...s.report.findings.slice(1),
      ],
    },
  });
  s.investigation = await taskHandoff(s.root, 'change', {
    purpose: 'investigate',
    investigation: s.prepared.selection,
    investigationPrevious: selected,
  });
  const second = await archiveInvestigation(s, {
      input: { investigationPrevious: selected },
      report: { ...s.report, basisDigest: s.investigation.digest },
    }),
    before = await files(s.root),
    result = await readInvestigation(s.root, 'change', second.operation);
  assert.equal(result.current, 'current', result.issue);
  assert.deepEqual(result.followUp.previous, { status: 'available', reference: selected });
  assert.equal(result.followUp.questions[0].classification, 'fact');
  assert.deepEqual(result.followUp.questions[0].comparison, {
    previousClassification: 'follow-up',
    classificationChanged: true,
    wordingChanged: false,
    citations: { added: [], removed: [], retained: [s.citation] },
  });
  assert.equal(result.followUp.questions[0].next, 'review-finding');
  assert.deepEqual(await files(s.root), before);
});

test('real source changes retain declared citation differences while exposing the need to recheck bytes', async (t) => {
  const s = await investigationFixture(t),
    first = await archiveInvestigation(s),
    archive = await readInvestigationArchive(s.root, 'change', first.operation),
    selected = { operation: archive.operation, reportDigest: archive.reportDigest };
  s.investigation = await taskHandoff(s.root, 'change', {
    purpose: 'investigate',
    investigation: s.prepared.selection,
    investigationPrevious: selected,
  });
  const second = await archiveInvestigation(s, {
    input: { investigationPrevious: selected },
    report: { ...s.report, basisDigest: s.investigation.digest },
  });
  await put(join(s.root, s.citation.path), 'Changed actual source bytes');
  const result = await readInvestigation(s.root, 'change', second.operation);
  assert.equal(result.current, 'changed');
  assert.equal(result.followUp.previous.status, 'available');
  assert.equal(result.followUp.questions[0].next, 'recheck-evidence');
  assert.deepEqual(result.followUp.questions[0].citations, {
    current: 0,
    changed: 1,
    unavailable: 0,
  });
  assert.deepEqual(result.followUp.questions[0].comparison.citations, {
    added: [],
    removed: [],
    retained: [s.citation],
  });
  await fs.rm(join(s.root, s.citation.path));
  const missing = await readInvestigation(s.root, 'change', second.operation);
  assert.equal(missing.followUp.questions[0].next, 'recheck-evidence');
  assert.deepEqual(missing.followUp.questions[0].citations, {
    current: 0,
    changed: 0,
    unavailable: 1,
  });
});

test('locator-only handoff retains the checked previous report in the read-only comparison', async (t) => {
  const s = await investigationFixture(t),
    first = await archiveInvestigation(s),
    archive = await readInvestigationArchive(s.root, 'change', first.operation),
    selected = { operation: archive.operation, reportDigest: archive.reportDigest };
  await json(join(s.root, 'clinx/tasks/change/contract.json'), {
    ...s.contract,
    scope: Array.from({ length: 12 }, () => 'x'.repeat(16384)),
  });
  s.investigation = await taskHandoff(s.root, 'change', {
    purpose: 'investigate',
    investigation: s.prepared.selection,
    investigationPrevious: selected,
  });
  assert.equal(s.investigation.content, 'locator-only');
  assert.equal(s.investigation.snapshot, null);
  const second = await archiveInvestigation(s, {
      input: { investigationPrevious: selected },
      report: { ...s.report, basisDigest: s.investigation.digest },
    }),
    before = await files(s.root),
    result = await readInvestigation(s.root, 'change', second.operation);
  assert.equal(result.current, 'current', result.issue);
  assert.deepEqual(result.followUp.previous, { status: 'available', reference: selected });
  assert.ok(result.followUp.questions.every((item) => item.comparison));
  assert.deepEqual(result.followUp.questions[0].comparison.citations, {
    added: [],
    removed: [],
    retained: [s.citation],
  });
  assert.deepEqual(await files(s.root), before);
});

test('real missing or mismatched previous archive stays unavailable with requested identity and original issue', async (t) => {
  const s = await investigationFixture(t),
    first = await archiveInvestigation(s),
    archive = await readInvestigationArchive(s.root, 'change', first.operation),
    selected = { operation: archive.operation, reportDigest: archive.reportDigest };
  s.investigation = await taskHandoff(s.root, 'change', {
    purpose: 'investigate',
    investigation: s.prepared.selection,
    investigationPrevious: selected,
  });
  for (const requested of [
    { ...selected, reportDigest: '7'.repeat(64) },
    { ...selected, operation: randomUUID() },
  ]) {
    const second = await archiveInvestigation(s, {
        input: { investigationPrevious: requested },
        report: { ...s.report, basisDigest: s.investigation.digest },
      }),
      result = await readInvestigation(s.root, 'change', second.operation);
    assert.equal(result.current, 'unavailable');
    assert.equal(result.followUp.previous.status, 'unavailable');
    assert.deepEqual(result.followUp.previous.reference, requested);
    assert.equal(result.followUp.previous.issue, result.issue);
    assert.ok(result.followUp.questions.every((item) => item.comparison === null));
  }
});
