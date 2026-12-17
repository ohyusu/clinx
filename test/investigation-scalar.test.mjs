import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { canonical, sha256 } from '../dist/files.js';
import {
  investigationChoiceSchema,
  investigationDecisionInputSchema,
  investigationReportSchema,
  parseTask,
} from '../dist/schema.js';
import { prepareInvestigation, readInvestigation } from '../dist/investigations.js';
import {
  recordedInvestigationChoices,
  reviewInvestigation,
  saveInvestigationDecisions,
} from '../dist/investigation-decisions.js';
import { taskHandoff } from '../dist/task-handoff.js';
import { readWorkItemProposalSource } from '../dist/work-item-proposals.js';
import { startReview } from '../dist/review.js';
import { investigationFixture, archiveInvestigation } from './investigation-fixtures.mjs';
import { put } from './helpers.mjs';

const decisionInput = (report, choices) => ({
  expectedReportDigest: report.reportDigest,
  expectedConfigDigest: report.configDigest,
  expectedContractDigest: report.contractDigest,
  choices,
});
const originalChoices = () => [
  { questionIndex: 0, value: 0 },
  { questionIndex: 1, value: '  Ready to continue  ' },
  { questionIndex: 2, option: 'reset' },
];

async function scalarFixture(t) {
  const s = await investigationFixture(t);
  s.questions = [
    'How many minutes should the optional reminder wait?',
    'Which short confirmation label should the customer see?',
    ...s.questions.slice(2),
  ];
  s.proposal = { ...s.proposal, questions: s.questions };
  const source = { text: '```clinx-work-items\n' + JSON.stringify(s.proposal) + '\n```' };
  const proposal = await readWorkItemProposalSource(s.root, 'change', source);
  s.input = { id: randomUUID(), source, expectedProposalDigest: proposal.proposalDigest };
  s.prepared = await prepareInvestigation(s.root, 'change', s.input);
  s.investigation = await taskHandoff(s.root, 'change', {
    purpose: 'investigate',
    investigation: s.prepared.selection,
  });
  s.report = {
    ...s.report,
    basisDigest: s.investigation.digest,
    summary: 'Two missing business values, one explicit policy choice and one access condition',
    findings: [
      {
        questionIndex: 0,
        classification: 'decision',
        answer:
          'The original rules permit zero to disable the reminder, but do not select a delay.',
        impact: 'The owner must supply the reminder delay before this behavior is implemented.',
        citations: [s.citation],
        input: {
          kind: 'number',
          label: 'Reminder delay',
          unit: 'minutes',
          minimum: 0,
          maximum: 60,
          integer: true,
        },
      },
      {
        questionIndex: 1,
        classification: 'decision',
        answer: 'The original material leaves the customer-facing confirmation label undecided.',
        impact: 'A business owner must provide the label; the system must not invent one.',
        citations: [],
        input: { kind: 'text', label: 'Confirmation label' },
      },
      ...s.report.findings.slice(2),
    ],
  };
  return s;
}

async function noExecution(root) {
  await assert.rejects(readFile(join(root, 'unexpected-execution')), { code: 'ENOENT' });
  await assert.rejects(readdir(join(root, '.clinx/runs')), { code: 'ENOENT' });
}

test('scalar decisions add no defaults or changes to legacy option archives and choice basis', async (t) => {
  const s = await investigationFixture(t),
    before = canonical(s.report);
  assert.deepEqual(investigationReportSchema.parse(s.report), s.report);
  assert.equal(sha256(canonical(investigationReportSchema.parse(s.report))), sha256(before));
  assert.equal('input' in investigationReportSchema.parse(s.report).findings[2], false);
  const archived = await archiveInvestigation(s),
    report = await readInvestigation(s.root, 'change', archived.operation),
    originalOutput = await readFile(join(archived.directory, 'output.json'));
  const choices = [{ questionIndex: 2, option: 'reset' }];
  await saveInvestigationDecisions(
    s.root,
    'change',
    archived.operation,
    decisionInput(report, choices),
  );
  const task = parseTask(
    JSON.parse(await readFile(join(s.root, 'clinx/tasks/change/contract.json'))),
  );
  assert.equal(
    task.decisions[0].basis,
    canonical({
      kind: 'clinx-investigation-decision',
      version: 1,
      operation: archived.operation,
      reportDigest: report.reportDigest,
      questionIndex: 2,
      option: 'reset',
    }),
  );
  assert.deepEqual(recordedInvestigationChoices(report, task), { state: 'recorded', choices });
  assert.deepEqual(await readFile(join(archived.directory, 'output.json')), originalOutput);
  await noExecution(s.root);
});

test('scalar report and choice schemas reject mixed protocols and preserve finite zero and exact text', async (t) => {
  const s = await scalarFixture(t),
    numeric = s.report.findings[0],
    text = s.report.findings[1],
    option = s.report.findings[2];
  assert.deepEqual(investigationReportSchema.parse(s.report), s.report);
  assert.deepEqual(investigationChoiceSchema.parse({ questionIndex: 0, value: 0 }), {
    questionIndex: 0,
    value: 0,
  });
  const minimal = { ...numeric, input: { kind: 'number', label: 'Explicit amount' } };
  const parsed = investigationReportSchema.parse({ ...s.report, findings: [minimal] });
  assert.deepEqual(parsed.findings[0].input, { kind: 'number', label: 'Explicit amount' });
  for (const invalid of [
    { ...numeric, options: option.options },
    { ...numeric, recommendation: option.recommendation },
    { ...option, input: numeric.input },
    { ...text, input: { ...text.input, unit: 'words' } },
    { ...text, input: { ...text.input, minimum: 1 } },
    { ...text, input: { ...text.input, maximum: 1 } },
    { ...text, input: { ...text.input, integer: true } },
    { ...numeric, input: { kind: 'number', label: 'Delay', minimum: 2, maximum: 1 } },
    { ...numeric, input: { ...numeric.input, minimum: NaN } },
    { ...numeric, input: { ...numeric.input, maximum: Infinity } },
  ])
    assert.equal(
      investigationReportSchema.safeParse({ ...s.report, findings: [invalid] }).success,
      false,
      JSON.stringify(invalid),
    );
  for (const invalid of [
    { questionIndex: 0, option: 'reset', value: 0 },
    { questionIndex: 0, value: NaN },
    { questionIndex: 0, value: Infinity },
    { questionIndex: 0, value: '' },
    { questionIndex: 0, value: '  \n ' },
    { questionIndex: 0, value: 'x'.repeat(1025) },
    { questionIndex: 0, value: false },
    { questionIndex: 0 },
  ])
    assert.equal(investigationChoiceSchema.safeParse(invalid).success, false);
  assert.deepEqual(
    investigationChoiceSchema.parse({ questionIndex: 1, value: '  Keep these spaces  ' }),
    { questionIndex: 1, value: '  Keep these spaces  ' },
  );
  assert.equal(
    investigationDecisionInputSchema.safeParse({
      expectedReportDigest: 'a'.repeat(64),
      expectedConfigDigest: 'b'.repeat(64),
      expectedContractDigest: 'c'.repeat(64),
      choices: [
        { questionIndex: 0, value: 0 },
        { questionIndex: 0, option: 'reset' },
      ],
    }).success,
    false,
  );
  await noExecution(s.root);
});

test('explicit scalar answers retain exact types, original archives and idempotent recovery alongside legacy options', async (t) => {
  const s = await scalarFixture(t),
    archived = await archiveInvestigation(s),
    report = await readInvestigation(s.root, 'change', archived.operation),
    contractPath = join(s.root, 'clinx/tasks/change/contract.json'),
    before = JSON.parse(await readFile(contractPath)),
    originalOutput = await readFile(join(archived.directory, 'output.json')),
    choices = originalChoices(),
    input = decisionInput(report, choices);
  const receipt = await saveInvestigationDecisions(s.root, 'change', archived.operation, input);
  assert.deepEqual(receipt.decisions, choices);
  assert.equal(receipt.alreadyRecorded, false);
  assert.equal(receipt.acceptance, 'not-performed');
  const after = JSON.parse(await readFile(contractPath));
  assert.deepEqual(
    after.decisions.map((entry) => entry.choice),
    ['0 minutes', '  Ready to continue  ', 'Reset to the confirmed value'],
  );
  assert.deepEqual(
    after.decisions.map((entry) => JSON.parse(entry.basis)),
    [
      {
        kind: 'clinx-investigation-decision',
        version: 1,
        operation: archived.operation,
        reportDigest: report.reportDigest,
        questionIndex: 0,
        value: 0,
      },
      {
        kind: 'clinx-investigation-decision',
        version: 1,
        operation: archived.operation,
        reportDigest: report.reportDigest,
        questionIndex: 1,
        value: '  Ready to continue  ',
      },
      {
        kind: 'clinx-investigation-decision',
        version: 1,
        operation: archived.operation,
        reportDigest: report.reportDigest,
        questionIndex: 2,
        option: 'reset',
      },
    ],
  );
  for (const key of Object.keys(before).filter((key) => key !== 'decisions'))
    assert.deepEqual(after[key], before[key], key);
  assert.deepEqual(await readFile(join(archived.directory, 'output.json')), originalOutput);
  const checked = await reviewInvestigation(s.root, 'change', archived.operation);
  assert.equal(checked.current, 'changed', 'A saved declaration does not rebind the old report');
  assert.equal(checked.reportDigest, report.reportDigest);
  assert.deepEqual(checked.recordedDecisions, { state: 'recorded', choices });
  const revisions = await readdir(join(s.root, 'clinx/tasks/change/revisions'));
  const retried = await saveInvestigationDecisions(s.root, 'change', archived.operation, input);
  assert.equal(retried.alreadyRecorded, true);
  assert.deepEqual(retried.decisions, choices);
  assert.deepEqual(await readdir(join(s.root, 'clinx/tasks/change/revisions')), revisions);
  await assert.rejects(
    saveInvestigationDecisions(
      s.root,
      'change',
      archived.operation,
      decisionInput(report, [{ questionIndex: 0, value: 1 }, ...choices.slice(1)]),
    ),
    /differ|incomplete/,
  );
  await assert.rejects(
    saveInvestigationDecisions(
      s.root,
      'change',
      archived.operation,
      decisionInput(report, [
        choices[0],
        { questionIndex: 1, value: 'Ready to continue' },
        choices[2],
      ]),
    ),
    /differ|incomplete/,
  );
  await noExecution(s.root);
});

test('scalar saving enforces the report type and real declared bounds without coercion or partial writes', async (t) => {
  const s = await scalarFixture(t),
    archived = await archiveInvestigation(s),
    report = await readInvestigation(s.root, 'change', archived.operation),
    contractPath = join(s.root, 'clinx/tasks/change/contract.json'),
    before = await readFile(contractPath),
    choices = originalChoices();
  for (const first of [
    { questionIndex: 0, value: '0' },
    { questionIndex: 0, value: 0.5 },
    { questionIndex: 0, value: -1 },
    { questionIndex: 0, value: 61 },
    { questionIndex: 0, option: 'reset' },
  ]) {
    await assert.rejects(
      saveInvestigationDecisions(
        s.root,
        'change',
        archived.operation,
        decisionInput(report, [first, ...choices.slice(1)]),
      ),
      /number|integer|minimum|maximum|value/,
    );
    assert.deepEqual(await readFile(contractPath), before);
  }
  for (const second of [
    { questionIndex: 1, value: 1 },
    { questionIndex: 1, value: '  ' },
    { questionIndex: 1, value: 'x'.repeat(1025) },
    { questionIndex: 1, option: 'reset' },
  ]) {
    await assert.rejects(
      saveInvestigationDecisions(
        s.root,
        'change',
        archived.operation,
        decisionInput(report, [choices[0], second, choices[2]]),
      ),
    );
    assert.deepEqual(await readFile(contractPath), before);
  }
  await assert.rejects(
    saveInvestigationDecisions(
      s.root,
      'change',
      archived.operation,
      decisionInput(report, [choices[0], choices[1], { questionIndex: 2, value: 'reset' }]),
    ),
    /declared options/,
  );
  await assert.rejects(
    saveInvestigationDecisions(
      s.root,
      'change',
      archived.operation,
      decisionInput(report, choices.slice(0, 2)),
    ),
    /every business decision/,
  );
  assert.deepEqual(await readFile(contractPath), before);
  await noExecution(s.root);
});

test('scalar recorded-choice inspection rejects altered display, typed basis and conflicting values without source reads', async (t) => {
  const s = await scalarFixture(t),
    archived = await archiveInvestigation(s),
    report = await readInvestigation(s.root, 'change', archived.operation),
    choices = originalChoices();
  await saveInvestigationDecisions(
    s.root,
    'change',
    archived.operation,
    decisionInput(report, choices),
  );
  const task = parseTask(
    JSON.parse(await readFile(join(s.root, 'clinx/tasks/change/contract.json'))),
  );
  const minimal = {
    operation: report.operation,
    reportDigest: report.reportDigest,
    report: report.report,
    input: { questions: report.input.questions },
  };
  await put(join(s.root, 'clinx.config.json'), '{unreadable configuration');
  assert.equal(recordedInvestigationChoices(minimal, task).state, 'recorded');
  const display = structuredClone(task);
  display.decisions[1].choice = 'Ready to continue';
  assert.equal(recordedInvestigationChoices(minimal, display).state, 'conflict');
  const wrongType = structuredClone(task);
  const basis = JSON.parse(wrongType.decisions[0].basis);
  wrongType.decisions[0].basis = canonical({ ...basis, value: '0' });
  assert.equal(recordedInvestigationChoices(minimal, wrongType).state, 'conflict');
  const extraKey = structuredClone(task);
  extraKey.decisions[0].basis = canonical({ ...basis, option: 'invented' });
  assert.equal(recordedInvestigationChoices(minimal, extraKey).state, 'conflict');
  const conflict = structuredClone(task);
  conflict.decisions.push({
    ...conflict.decisions[0],
    choice: '1 minutes',
    basis: canonical({ ...basis, value: 1 }),
  });
  assert.equal(recordedInvestigationChoices(minimal, conflict).state, 'conflict');
  assert.equal(
    recordedInvestigationChoices(minimal, { ...task, decisions: [task.decisions[0]] }).state,
    'partial',
  );
  await noExecution(s.root);
});

test('scalar answers retain source and task CAS checks without promoting unavailable sources', async (t) => {
  const s = await scalarFixture(t),
    archived = await archiveInvestigation(s),
    report = await readInvestigation(s.root, 'change', archived.operation),
    contractPath = join(s.root, 'clinx/tasks/change/contract.json'),
    before = await readFile(contractPath),
    choices = originalChoices();
  await assert.rejects(
    saveInvestigationDecisions(s.root, 'change', archived.operation, {
      ...decisionInput(report, choices),
      expectedContractDigest: 'f'.repeat(64),
    }),
    /since this result/,
  );
  await assert.rejects(
    saveInvestigationDecisions(s.root, 'change', archived.operation, {
      ...decisionInput(report, choices),
      expectedConfigDigest: 'f'.repeat(64),
    }),
    /since this result/,
  );
  s.report.findings[0].citations = [{ ...s.citation, path: 'src/missing.txt' }];
  const gap = await archiveInvestigation(s),
    gapReport = await readInvestigation(s.root, 'change', gap.operation);
  assert.equal(gapReport.current, 'current');
  await assert.rejects(
    saveInvestigationDecisions(s.root, 'change', gap.operation, decisionInput(gapReport, choices)),
    /source.*unavailable|changed/,
  );
  await put(join(s.root, 'src/input.txt'), 'New implementation after the recorded investigation');
  await assert.rejects(
    saveInvestigationDecisions(
      s.root,
      'change',
      archived.operation,
      decisionInput(report, choices),
    ),
    /current|changed/,
  );
  assert.deepEqual(await readFile(contractPath), before);
  await noExecution(s.root);
});

test('token-authorized investigation routes preserve numeric and text answers without accepting mixed choice shapes', async (t) => {
  const s = await scalarFixture(t),
    archived = await archiveInvestigation(s),
    report = await readInvestigation(s.root, 'change', archived.operation),
    choices = originalChoices(),
    server = await startReview(s.root, undefined, { allowTaskWrites: true });
  t.after(() => server.stop());
  const url = new URL(server.url),
    endpoint = url.origin + '/tasks/change/api/investigations/' + archived.operation,
    headers = {
      Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token'),
      Origin: url.origin,
      'Content-Type': 'application/json',
    };
  const mixed = await fetch(endpoint + '/decisions', {
    method: 'POST',
    headers,
    body: JSON.stringify(
      decisionInput(report, [{ questionIndex: 0, value: 0, option: 'reset' }, ...choices.slice(1)]),
    ),
  });
  assert.equal(mixed.status, 400);
  const saved = await fetch(endpoint + '/decisions', {
    method: 'POST',
    headers,
    body: JSON.stringify(decisionInput(report, choices)),
  });
  assert.equal(saved.status, 200, saved.status === 200 ? '' : await saved.text());
  assert.deepEqual((await saved.json()).decisions, choices);
  const checked = await (await fetch(endpoint, { headers })).json();
  assert.deepEqual(checked.recordedDecisions.choices, choices);
  assert.equal(checked.recordedDecisions.state, 'recorded');
  assert.equal(checked.current, 'changed');
  await noExecution(s.root);
});
