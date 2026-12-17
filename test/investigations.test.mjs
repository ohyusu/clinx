import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { canonical, sha256 } from '../dist/files.js';
import {
  hostTurnPreviewInputSchema,
  hostContinuationInputSchema,
  investigationReportSchema,
  investigationDecisionInputSchema,
} from '../dist/schema.js';
import {
  prepareInvestigation,
  readInvestigationInput,
  readInvestigationPreparation,
  readInvestigation,
  parseInvestigation,
} from '../dist/investigations.js';
import { taskHandoff } from '../dist/task-handoff.js';
import { readInvestigationPrevious } from '../dist/investigation-archive.js';
import { prepareHostContinuation } from '../dist/host-continuation.js';
import {
  readWorkItemProposal,
  readWorkItemProposalSource,
  previewWorkItemProposal,
  saveWorkItemProposal,
} from '../dist/work-item-proposals.js';
import { investigationFixture, archiveInvestigation } from './investigation-fixtures.mjs';
import { put, json } from './helpers.mjs';

const session = '12345678-1234-4234-8234-123456789abc';
const reference = { id: session, digest: 'a'.repeat(64) };

test('investigation schemas require their immutable selection, correct focus and task scope without changing old inputs', () => {
  const legacy = { session, locale: 'en' };
  assert.deepEqual(hostTurnPreviewInputSchema.parse(legacy), legacy);
  assert.equal(
    hostTurnPreviewInputSchema.safeParse({
      session,
      purpose: 'investigate',
      investigation: reference,
    }).success,
    true,
  );
  for (const patch of [
    {},
    { focus: 'contract' },
    { scenario: 'scene' },
    { feedback: 'issue' },
    { workItem: { id: 'item', declarationDigest: reference.digest } },
    {
      verification: {
        receipt: '.clinx/runs/' + session + '/receipt.json',
        claim: 'local',
        digest: reference.digest,
      },
    },
  ]) {
    const value = {
      session,
      purpose: 'investigate',
      ...(Object.keys(patch).length ? { investigation: reference } : {}),
      ...patch,
    };
    assert.equal(hostTurnPreviewInputSchema.safeParse(value).success, false);
  }
  assert.equal(
    hostTurnPreviewInputSchema.safeParse({ session, investigation: reference }).success,
    false,
  );
  assert.equal(
    hostTurnPreviewInputSchema.safeParse({
      session,
      purpose: 'work-items',
      investigation: reference,
    }).success,
    false,
  );
  assert.equal(
    hostContinuationInputSchema.safeParse({
      id: randomUUID(),
      host: 'codex',
      session,
      expectedDigest: reference.digest,
      purpose: 'investigate',
      investigation: reference,
    }).success,
    true,
  );
  assert.equal(
    hostTurnPreviewInputSchema.safeParse({
      session,
      purpose: 'investigate',
      investigation: reference,
      investigationPrevious: { operation: session, reportDigest: reference.digest },
    }).success,
    true,
  );
  assert.equal(
    hostTurnPreviewInputSchema.safeParse({
      session,
      investigationPrevious: { operation: session, reportDigest: reference.digest },
    }).success,
    false,
  );
  const decision = {
    expectedReportDigest: reference.digest,
    expectedConfigDigest: reference.digest,
    expectedContractDigest: reference.digest,
    choices: [{ questionIndex: 0, option: 'one' }],
  };
  assert.equal(investigationDecisionInputSchema.safeParse(decision).success, true);
  assert.equal(
    investigationDecisionInputSchema.safeParse({
      ...decision,
      choices: [decision.choices[0], decision.choices[0]],
    }).success,
    false,
  );
});

test('preparation archives original unadopted questions and same-ID recovery never refreshes or overwrites the input', async (t) => {
  const s = await investigationFixture(t),
    originalTask = await fs.readFile(join(s.root, 'clinx/tasks/change/contract.json')),
    input = await readInvestigationInput(s.root, 'change', s.prepared.selection);
  assert.equal(input.rawReply, s.input.source.text);
  assert.deepEqual(input.proposal, s.proposal);
  assert.deepEqual(input.questions, s.questions);
  assert.deepEqual(input.request, s.input);
  assert.equal(input.requestDigest, sha256(canonical(s.input)));
  const originalArchive = await fs.readFile(join(s.root, input.recordPath));
  await put(join(s.root, 'src/input.txt'), 'Changed engineering facts');
  const again = await prepareInvestigation(s.root, 'change', s.input);
  assert.deepEqual(
    again,
    s.prepared,
    'Recovery retains original preparation-time facts rather than rebinding',
  );
  assert.deepEqual(await readInvestigationPreparation(s.root, 'change', s.input.id), s.prepared);
  await assert.rejects(
    prepareInvestigation(s.root, 'change', { ...s.input, expectedProposalDigest: 'b'.repeat(64) }),
    /different request/,
  );
  assert.deepEqual(await fs.readFile(join(s.root, input.recordPath)), originalArchive);
  assert.deepEqual(
    await fs.readFile(join(s.root, 'clinx/tasks/change/contract.json')),
    originalTask,
  );
  const current = await taskHandoff(s.root, 'change', {
    purpose: 'investigate',
    investigation: s.prepared.selection,
  });
  assert.equal(current.focus, 'discover');
  assert.deepEqual(current.snapshot.selectedInvestigation.questions, s.questions);
  assert.match(current.markdown, /do not require adopting the proposal/);
  assert.match(current.markdown, /Do not implement, deploy/);
  assert.match(current.markdown, /do not bundle them into business options/);
  assert.match(current.markdown, /Do not infer a missing business value/);
  assert.match(current.markdown, /do not invent a menu or a recommended value/);
  assert.match(
    current.markdown,
    /When only the business owner can supply a missing number or short value/,
  );
  assert.match(
    current.markdown,
    /Facts the system can still investigate remain follow-up, not human inputs/,
  );
  assert.match(
    current.markdown,
    /input:\{kind:"number",label,unit\?,minimum\?,maximum\?,integer\?\}/,
  );
  assert.match(current.markdown, /input:\{kind:"text",label\}/);
  assert.match(current.markdown, /Never mix input with options or recommendation/);
  assert.match(current.markdown, /do not widen permissions/);
  const localized = await taskHandoff(s.root, 'change', {
    purpose: 'investigate',
    investigation: s.prepared.selection,
    locale: 'zh-CN',
  });
  assert.deepEqual(localized.snapshot.selectedInvestigation.questions, s.questions);
  assert.match(localized.markdown, /不混入业务选项/);
  assert.match(localized.markdown, /不从其他模式、承诺或示例中的数字推定缺失业务数值/);
  assert.match(localized.markdown, /不编造菜单或推荐数值/);
  assert.match(localized.markdown, /确实只有业务负责人能补充一个数值或简短取值时/);
  assert.match(localized.markdown, /系统仍可继续查询的事实保留为 follow-up，不转成人工输入/);
  assert.match(localized.markdown, /input 不与 options 或 recommendation 混用/);
  assert.match(localized.markdown, /不扩大权限/);
  assert.doesNotMatch(current.markdown, /When authorized to implement, complete/);
  await assert.rejects(fs.stat(join(s.root, 'unexpected-execution')), { code: 'ENOENT' });
  await assert.rejects(fs.stat(join(s.root, '.clinx/runs')), { code: 'ENOENT' });
});

test('a follow-up investigation carries an exact prior report and citation byte state without guessing the latest operation', async (t) => {
  const s = await investigationFixture(t),
    archived = await archiveInvestigation(s),
    prior = await readInvestigation(s.root, 'change', archived.operation),
    reference = { operation: archived.operation, reportDigest: prior.reportDigest },
    next = await taskHandoff(s.root, 'change', {
      purpose: 'investigate',
      investigation: s.prepared.selection,
      investigationPrevious: reference,
    });
  assert.deepEqual(next.investigationPrevious, reference);
  if (next.snapshot) {
    assert.deepEqual(next.snapshot.investigationPrevious, reference);
    assert.equal(next.snapshot.previousInvestigation?.reportDigest, prior.reportDigest);
    assert.equal(next.snapshot.previousInvestigation?.operation, archived.operation);
    assert.equal(
      next.snapshot.previousInvestigation?.citations.some(
        (citation) => citation.state === 'current',
      ),
      true,
    );
  }
  assert.match(next.markdown, new RegExp(prior.reportDigest));
  const plan = await prepareHostContinuation(s.root, 'change', {
    host: 'codex',
    session,
    purpose: 'investigate',
    investigation: s.prepared.selection,
    investigationPrevious: reference,
  });
  assert.deepEqual(plan.input.investigationPrevious, reference);
  assert.equal(
    plan.argv[plan.argv.indexOf('--investigation-previous') + 1],
    JSON.stringify(reference),
  );
  await assert.rejects(
    taskHandoff(s.root, 'change', {
      purpose: 'investigate',
      investigation: s.prepared.selection,
      investigationPrevious: { ...reference, reportDigest: 'f'.repeat(64) },
    }),
    /digest does not match/,
  );
});

test('new investigation accepts historical proposal questions while re-reading current task facts', async (t) => {
  const s = await investigationFixture(t);
  await put(join(s.root, 'src/input.txt'), 'New actual input after the old proposal');
  const next = await prepareInvestigation(s.root, 'change', { ...s.input, id: randomUUID() });
  assert.equal(next.sourceCurrent, null);
  assert.ok(next.sourceIssue);
  const handoff = await taskHandoff(s.root, 'change', {
    purpose: 'investigate',
    investigation: next.selection,
  });
  assert.notEqual(handoff.digest, s.investigation.digest);
  assert.equal(handoff.snapshot.selectedInvestigation.sourceCurrent, null);
  assert.deepEqual(handoff.snapshot.task.workItems, undefined);
  const corrupted = await readInvestigationInput(s.root, 'change', next.selection);
  corrupted.proposal.questions[0] = 'Tampered stored question';
  await json(join(s.root, corrupted.recordPath), {
    ...corrupted,
    selection: undefined,
    questions: undefined,
    recordPath: undefined,
  });
  await assert.rejects(
    readInvestigationInput(s.root, 'change', next.selection),
    /original text or digest mismatch/,
  );
});

test('an exact adoption archive can seed historical investigation without promoting its questions to a current decision', async (t) => {
  const s = await investigationFixture(t),
    read = await readWorkItemProposal(s.root, 'change', s.input.source),
    draft = {
      source: s.input.source,
      reason: 'Reviewed original fixture proposal',
      workItems: [
        {
          id: 'contract-review',
          title: 'Contract review',
          outcome: 'Inspect the current contract',
          sources: ['main'],
          dependsOn: [],
        },
      ],
    },
    preview = await previewWorkItemProposal(s.root, 'change', draft);
  const saved = await saveWorkItemProposal(s.root, 'change', {
    ...draft,
    expectedProposalDigest: read.proposalDigest,
    expectedPreviewDigest: preview.previewDigest,
  });
  const task = JSON.parse(
    await fs.readFile(join(s.root, 'clinx/tasks/change/contract.json'), 'utf8'),
  );
  assert.ok(saved);
  const sourcePath = await fs.realpath(join(s.root, 'src/input.txt')),
    originalOpen = fs.open;
  let next,
    sourceReads = 0;
  fs.open = async function (path, ...args) {
    if (String(path) === sourcePath) {
      sourceReads++;
      throw new Error('Adoption capture must not scan current source');
    }
    return originalOpen.call(this, path, ...args);
  };
  syncBuiltinESMExports();
  try {
    next = await prepareInvestigation(s.root, 'change', {
      id: randomUUID(),
      adoption: task.workItemAdoption,
    });
    assert.equal(sourceReads, 0);
  } finally {
    fs.open = originalOpen;
    syncBuiltinESMExports();
  }
  const input = await readInvestigationInput(s.root, 'change', next.selection);
  assert.deepEqual(input.questions, s.questions);
  assert.equal(next.sourceCurrent, null);
  assert.deepEqual(task.decisions, []);
  await assert.rejects(
    prepareInvestigation(s.root, 'change', {
      id: randomUUID(),
      adoption: { ...task.workItemAdoption, digest: 'c'.repeat(64) },
    }),
    /does not match/,
  );
});

test('completed native investigation reports bind original questions and output while remaining local suggestions', async (t) => {
  const s = await investigationFixture(t),
    a = await archiveInvestigation(s),
    report = await readInvestigation(s.root, 'change', a.operation);
  assert.equal(report.current, 'current');
  assert.deepEqual(report.report, s.report);
  assert.deepEqual(report.input.questions, s.questions);
  assert.deepEqual(report.input.selection, s.prepared.selection);
  assert.equal(report.citations.length, 3);
  assert.ok(report.citations.every((citation) => citation.state === 'current'));
  assert.equal(typeof report.configDigest, 'string');
  assert.equal(typeof report.contractDigest, 'string');
  const originalDigest = report.reportDigest;
  const task = JSON.parse(
    await fs.readFile(join(s.root, 'clinx/tasks/change/contract.json'), 'utf8'),
  );
  task.decisions = [
    {
      question: 'A separate business question',
      choice: 'A separate human decision',
      basis: 'Explicit fixture review',
    },
  ];
  await json(join(s.root, 'clinx/tasks/change/contract.json'), task);
  const changed = await readInvestigation(s.root, 'change', a.operation);
  assert.equal(changed.current, 'changed');
  assert.equal(
    changed.reportDigest,
    originalDigest,
    'Immutable report identity is independent of current applicability',
  );
  assert.equal(Object.hasOwn(report, 'accepted'), false);
});

test('partial, mixed, truncated, tampered and malformed reports are never promoted into usable investigation results', async (t) => {
  const s = await investigationFixture(t);
  const bad = [
    { report: { ...s.report, findings: s.report.findings.slice(1) } },
    { report: { ...s.report, findings: [...s.report.findings, s.report.findings[0]] } },
    { report: { ...s.report, taskId: 'another' } },
    { report: { ...s.report, basisDigest: 'c'.repeat(64) } },
    { output: { incomplete: true } },
    {
      output: {
        messages: [
          { id: 'partial', text: JSON.stringify(s.report), phase: 'final_answer', truncated: true },
        ],
      },
    },
    {
      output: {
        messages: [
          {
            id: 'commentary',
            text: JSON.stringify(s.report),
            phase: 'commentary',
            truncated: false,
          },
        ],
      },
    },
    {
      output: {
        messages: [
          { id: 'one', text: JSON.stringify(s.report), phase: 'final_answer', truncated: false },
          { id: 'two', text: 'Extra answer', phase: 'final_answer', truncated: false },
        ],
      },
    },
    { result: { state: 'unknown' } },
  ];
  for (const patch of bad) {
    const a = await archiveInvestigation(s, patch);
    await assert.rejects(readInvestigation(s.root, 'change', a.operation));
  }
  const a = await archiveInvestigation(s);
  await put(join(a.directory, 'output.json'), '{}');
  await assert.rejects(readInvestigation(s.root, 'change', a.operation), /intact/);
  assert.throws(() =>
    parseInvestigation(
      '```clinx-investigation\n' + JSON.stringify(s.report) + '\n```\nUnexpected final text',
    ),
  );
  assert.equal(
    investigationReportSchema.safeParse({
      ...s.report,
      findings: [
        {
          questionIndex: 0,
          classification: 'fact',
          answer: 'Unverified fact',
          impact: 'Unknown',
          citations: [],
        },
      ],
    }).success,
    false,
  );
});

test('citation gaps stay per-question while current request context remains independently checked', async (t) => {
  const s = await investigationFixture(t);
  await put(join(s.root, 'citation-only.txt'), 'Original evidence outside declared source inputs');
  const fact = {
      ...s.report.findings[0],
      citations: [
        {
          path: 'citation-only.txt',
          sha256: sha256('Original evidence outside declared source inputs'),
        },
      ],
    },
    report = { ...s.report, findings: [fact, ...s.report.findings.slice(1)] },
    a = await archiveInvestigation(s, { report });
  assert.equal(
    (await readInvestigation(s.root, 'change', a.operation)).citations[0].state,
    'current',
  );
  await put(join(s.root, 'citation-only.txt'), 'Changed only this individual evidence');
  const changed = await readInvestigation(s.root, 'change', a.operation);
  assert.equal(changed.current, 'current');
  assert.equal(changed.citations[0].state, 'changed');
  await fs.unlink(join(s.root, 'citation-only.txt'));
  const missing = await readInvestigation(s.root, 'change', a.operation);
  assert.equal(missing.current, 'current');
  assert.equal(missing.citations[0].state, 'unavailable');
  for (const citation of [
    { path: '../outside.txt', sha256: 'a'.repeat(64) },
    { source: 'unselected', path: 'src/input.txt', sha256: 'a'.repeat(64) },
  ]) {
    const archived = await archiveInvestigation(s, {
      report: {
        ...s.report,
        findings: [{ ...fact, citations: [citation] }, ...s.report.findings.slice(1)],
      },
    });
    assert.equal(
      (await readInvestigation(s.root, 'change', archived.operation)).citations[0].state,
      'unavailable',
    );
  }
  await put(join(s.root, 'clinx.config.json'), '{broken');
  const unavailable = await readInvestigation(s.root, 'change', a.operation);
  assert.equal(unavailable.current, 'unavailable');
  assert.deepEqual(unavailable.report, report);
  assert.equal(unavailable.configDigest, null);
});

test('excluded citations are never opened and terminal previews carry exact investigation selection without launch', async (t) => {
  const s = await investigationFixture(t),
    configPath = join(s.root, 'clinx.config.json'),
    config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  config.context = [
    {
      path: 'excluded.txt',
      description: 'Explicitly excluded fixture data',
      when: ['always'],
      use: 'exclude',
    },
  ];
  await json(configPath, config);
  await put(join(s.root, 'excluded.txt'), 'Do not read this fixture body');
  // The changed configuration needs a fresh request context, but the original
  // historical questions remain immutable and usable for investigation.
  s.investigation = await taskHandoff(s.root, 'change', {
    purpose: 'investigate',
    investigation: s.prepared.selection,
  });
  const report = {
      ...s.report,
      basisDigest: s.investigation.digest,
      findings: [
        { ...s.report.findings[0], citations: [{ path: 'excluded.txt', sha256: 'a'.repeat(64) }] },
        ...s.report.findings.slice(1),
      ],
    },
    a = await archiveInvestigation(s, { report }),
    excludedPath = await fs.realpath(join(s.root, 'excluded.txt')),
    originalOpen = fs.open;
  let reads = 0;
  fs.open = async function (path, ...args) {
    if (String(path) === excludedPath) {
      reads++;
      throw new Error('Excluded citation was opened');
    }
    return originalOpen.call(this, path, ...args);
  };
  syncBuiltinESMExports();
  try {
    const inspected = await readInvestigation(s.root, 'change', a.operation);
    assert.equal(inspected.current, 'current');
    assert.equal(inspected.citations[0].state, 'unavailable');
    assert.match(inspected.citations[0].issue, /excluded/);
    assert.equal(reads, 0);
  } finally {
    fs.open = originalOpen;
    syncBuiltinESMExports();
  }
  for (const host of ['codex', 'claude']) {
    const preview = await prepareHostContinuation(s.root, 'change', {
      host,
      session,
      purpose: 'investigate',
      investigation: s.prepared.selection,
    });
    assert.equal(preview.input.focus, 'discover');
    assert.deepEqual(preview.input.investigation, s.prepared.selection);
    assert.equal(
      preview.argv[preview.argv.indexOf('--investigation') + 1],
      JSON.stringify(s.prepared.selection),
    );
    assert.match(preview.native.args.at(-1), /Do not implement, deploy/);
  }
  await assert.rejects(fs.stat(join(s.root, 'unexpected-execution')), { code: 'ENOENT' });
});

test('citation reads deduplicate canonical paths and enforce an aggregate byte budget without hiding independent decisions', async (t) => {
  const s = await investigationFixture(t),
    bigBytes = 8 * 1024 * 1024,
    zerosHash = sha256(Buffer.alloc(bigBytes));
  const large = [];
  for (let i = 0; i < 5; i++) {
    const path = 'large-citation-' + i + '.bin',
      handle = await fs.open(join(s.root, path), 'wx');
    try {
      await handle.truncate(bigBytes);
    } finally {
      await handle.close();
    }
    large.push({ path, sha256: zerosHash });
  }
  const repeated = s.citation,
    report = {
      ...s.report,
      findings: [
        { ...s.report.findings[0], citations: [repeated, ...large] },
        { ...s.report.findings[1], citations: [{ path: repeated.path, sha256: repeated.sha256 }] },
        ...s.report.findings.slice(2),
      ],
    },
    a = await archiveInvestigation(s, { report }),
    originalOpen = fs.open;
  let sharedReads = 0;
  fs.open = async function (path, ...args) {
    if (String(path).endsWith('/src/input.txt')) sharedReads++;
    return originalOpen.call(this, path, ...args);
  };
  syncBuiltinESMExports();
  try {
    const read = await readInvestigation(s.root, 'change', a.operation);
    assert.equal(read.current, 'current');
    const largeStates = read.citations.filter((citation) =>
      citation.citation.path.startsWith('large-'),
    );
    assert.deepEqual(
      largeStates.map((citation) => citation.state),
      ['current', 'current', 'current', 'unavailable', 'unavailable'],
    );
    assert.match(largeStates[4].issue, /32 MiB/);
    assert.equal(read.citations.find((citation) => citation.questionIndex === 2).state, 'current');
    const duplicateReads = sharedReads;
    sharedReads = 0;
    const baselineReport = {
        ...report,
        findings: report.findings.map((finding) =>
          finding.questionIndex === 1
            ? { ...finding, citations: [large[0]] }
            : finding.questionIndex === 2
              ? { ...finding, citations: [] }
              : finding,
        ),
      },
      baseline = await archiveInvestigation(s, { report: baselineReport });
    await readInvestigation(s.root, 'change', baseline.operation);
    assert.ok(sharedReads > 0);
    assert.equal(
      sharedReads,
      duplicateReads,
      'Three equivalent citation usages do not add file reads over one usage',
    );
  } finally {
    fs.open = originalOpen;
    syncBuiltinESMExports();
  }
});

test('the unique citation-file budget is shared across every question in one report', async (t) => {
  const s = await investigationFixture(t),
    proposal = {
      ...s.proposal,
      questions: Array.from({ length: 9 }, (_, index) => 'Original independent question ' + index),
    },
    source = { text: '```clinx-work-items\n' + JSON.stringify(proposal) + '\n```' },
    inspected = await readWorkItemProposal(s.root, 'change', source);
  s.prepared = await prepareInvestigation(s.root, 'change', {
    id: randomUUID(),
    source,
    expectedProposalDigest: inspected.proposalDigest,
  });
  s.investigation = await taskHandoff(s.root, 'change', {
    purpose: 'investigate',
    investigation: s.prepared.selection,
  });
  const findings = [];
  for (let questionIndex = 0; questionIndex < 9; questionIndex++) {
    const citations = [];
    for (let i = 0; i < 16; i++) {
      const path = 'citation-' + (questionIndex * 16 + i) + '.txt';
      await put(join(s.root, path), 'Original cited evidence');
      citations.push({ path, sha256: sha256('Original cited evidence') });
    }
    findings.push({
      questionIndex,
      classification: 'fact',
      answer: 'Located the declared source bytes',
      impact: 'Still requires semantic review',
      citations,
    });
  }
  const a = await archiveInvestigation(s, {
      report: { ...s.report, basisDigest: s.investigation.digest, findings },
    }),
    result = await readInvestigation(s.root, 'change', a.operation);
  assert.equal(result.current, 'current');
  assert.equal(result.citations.filter((citation) => citation.state === 'current').length, 128);
  assert.equal(result.citations.filter((citation) => citation.state === 'unavailable').length, 16);
  assert.ok(
    result.citations.slice(128).every((citation) => /128 unique files/.test(citation.issue)),
  );
  const previous = await readInvestigationPrevious(s.root, 'change', s.prepared.selection, {
    operation: a.operation,
    reportDigest: result.reportDigest,
  });
  assert.deepEqual(previous.citations, result.citations);
});

test('a terminal result changed during citation inspection cannot remain a completed investigation', async (t) => {
  const s = await investigationFixture(t),
    cited = await fs.realpath(join(s.root, 'src/input.txt'));
  for (const patch of [{ state: 'unknown' }, { finishedAt: '2026-01-01T00:02:00Z' }]) {
    const a = await archiveInvestigation(s),
      resultPath = join(a.directory, 'result.json'),
      originalOpen = fs.open;
    let changed = false;
    fs.open = async function (path, ...args) {
      if (!changed && String(path) === cited) {
        changed = true;
        const result = JSON.parse(await fs.readFile(resultPath, 'utf8'));
        await json(resultPath, { ...result, ...patch });
      }
      return originalOpen.call(this, path, ...args);
    };
    syncBuiltinESMExports();
    try {
      await assert.rejects(
        readInvestigation(s.root, 'change', a.operation),
        /archive changed during inspection/,
      );
      assert.equal(changed, true);
    } finally {
      fs.open = originalOpen;
      syncBuiltinESMExports();
    }
  }
});

test('capturing exact original questions avoids current-source scans, including offline projects, while AI handoff still inspects current inputs', async (t) => {
  const s = await investigationFixture(t),
    configPath = join(s.root, 'clinx.config.json'),
    config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  config.sources.push({ id: 'offline', path: 'unavailable-project', inputs: ['src'] });
  await json(configPath, config);
  const sourcePath = await fs.realpath(join(s.root, 'src/input.txt')),
    originalOpen = fs.open;
  let sourceReads = 0;
  fs.open = async function (path, ...args) {
    if (String(path) === sourcePath) {
      sourceReads++;
      throw new Error('Current source must not be scanned while capturing historical questions');
    }
    return originalOpen.call(this, path, ...args);
  };
  syncBuiltinESMExports();
  let next;
  try {
    const artifact = await readWorkItemProposalSource(s.root, 'change', s.input.source);
    assert.equal(artifact.proposalDigest, s.input.expectedProposalDigest);
    assert.equal(artifact.taskId, 'change');
    next = await prepareInvestigation(s.root, 'change', { ...s.input, id: randomUUID() });
    assert.equal(next.sourceCurrent, null);
    assert.match(next.sourceIssue, /Current engineering context will be checked when preparing/);
    assert.deepEqual(
      (await readInvestigationInput(s.root, 'change', next.selection)).questions,
      s.questions,
    );
    assert.equal(sourceReads, 0);
    await assert.rejects(
      prepareInvestigation(s.root, 'change', {
        ...s.input,
        id: randomUUID(),
        expectedProposalDigest: 'f'.repeat(64),
      }),
      /source changed since inspection/,
    );
    assert.equal(sourceReads, 0);
  } finally {
    fs.open = originalOpen;
    syncBuiltinESMExports();
  }
  const handoff = await taskHandoff(s.root, 'change', {
    purpose: 'investigate',
    investigation: next.selection,
  });
  assert.equal(handoff.snapshot.inputs, null);
  assert.ok(handoff.snapshot.sources.find((source) => source.id === 'offline').issue);
  assert.ok(handoff.snapshot.changes.some((change) => /source|inputs/i.test(change)));
  await assert.rejects(fs.stat(join(s.root, 'unexpected-execution')), { code: 'ENOENT' });
});

test('older boolean input captures retain their exact bytes, selection and preparation-time flag', async (t) => {
  const s = await investigationFixture(t),
    input = await readInvestigationInput(s.root, 'change', s.prepared.selection),
    path = join(s.root, input.recordPath),
    record = JSON.parse(await fs.readFile(path, 'utf8'));
  for (const sourceCurrent of [true, false]) {
    const older = {
      ...record,
      sourceCurrent,
      sourceIssue: sourceCurrent ? null : 'Original historical comparison changed',
    };
    await json(path, older);
    const before = await fs.readFile(path),
      selection = { id: older.id, digest: sha256(canonical(older)) };
    assert.equal(
      (await readInvestigationInput(s.root, 'change', selection)).sourceCurrent,
      sourceCurrent,
    );
    assert.equal(
      (await prepareInvestigation(s.root, 'change', s.input)).sourceCurrent,
      sourceCurrent,
    );
    assert.deepEqual(await fs.readFile(path), before);
  }
});

test('absolute original citation paths are accepted only within their explicit source boundary without rewriting the report', async (t) => {
  const s = await investigationFixture(t),
    outside = await investigationFixture(t),
    insidePath = await fs.realpath(join(s.root, 'src/input.txt')),
    outsidePath = await fs.realpath(join(outside.root, 'src/input.txt'));
  await put(join(s.root, 'unselected-only.txt'), 'Unselected citation fixture body');
  const unselectedPath = await fs.realpath(join(s.root, 'unselected-only.txt'));
  await fs.symlink('src/input.txt', join(s.root, 'linked-citation.txt'));
  const linkPath = join(await fs.realpath(s.root), 'linked-citation.txt');
  const citations = [
      { source: 'main', path: insidePath, sha256: s.citation.sha256 },
      { source: 'main', path: outsidePath, sha256: s.citation.sha256 },
      {
        source: 'unselected',
        path: unselectedPath,
        sha256: sha256('Unselected citation fixture body'),
      },
      { source: 'main', path: linkPath, sha256: s.citation.sha256 },
    ],
    report = {
      ...s.report,
      findings: [{ ...s.report.findings[0], citations }, ...s.report.findings.slice(1)],
    },
    archived = await archiveInvestigation(s, { report }),
    originalOutput = await fs.readFile(join(archived.directory, 'output.json')),
    originalOpen = fs.open;
  let forbiddenReads = 0;
  fs.open = async function (path, ...args) {
    if ([outsidePath, unselectedPath, linkPath].includes(String(path))) {
      forbiddenReads++;
      throw new Error('An outside, unselected or symlink citation was opened');
    }
    return originalOpen.call(this, path, ...args);
  };
  syncBuiltinESMExports();
  try {
    const result = await readInvestigation(s.root, 'change', archived.operation),
      first = result.citations.filter((item) => item.questionIndex === 0);
    assert.equal(result.current, 'current');
    assert.deepEqual(
      first.map((item) => item.state),
      ['current', 'unavailable', 'unavailable', 'unavailable'],
    );
    assert.match(first[1].issue, /escapes source root/);
    assert.match(first[2].issue, /outside the current task/);
    assert.match(first[3].issue, /Symlink paths/);
    assert.deepEqual(result.report, report);
    assert.deepEqual(result.report.findings[0].citations, citations);
    assert.deepEqual(await fs.readFile(join(archived.directory, 'output.json')), originalOutput);
    assert.equal(forbiddenReads, 0);
    assert.equal(
      investigationReportSchema.safeParse({
        ...report,
        findings: [
          { ...report.findings[0], citations: [{ ...citations[0], path: 'x'.repeat(4097) }] },
        ],
      }).success,
      false,
    );
  } finally {
    fs.open = originalOpen;
    syncBuiltinESMExports();
  }
});
