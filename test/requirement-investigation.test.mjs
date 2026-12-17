import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmod, readFile, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, contract, json, put } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { taskHandoff } from '../dist/task-handoff.js';
import { prepareHostContinuation, inspectHostContinuation } from '../dist/host-continuation.js';
import {
  prepareInvestigation,
  readInvestigationInput,
  readInvestigationPreparation,
  readInvestigation,
} from '../dist/investigations.js';
import {
  reviewInvestigation,
  saveInvestigationDecisions,
} from '../dist/investigation-decisions.js';
import { readRequirementProposalSource } from '../dist/requirement-proposal-archive.js';
import { readRequirementProposal } from '../dist/requirement-proposals.js';
import { readInvestigationArchive } from '../dist/investigation-archive.js';
import { hostTurnPreviewInputSchema, hostContinuationInputSchema } from '../dist/schema.js';
import { investigationFixture, archiveInvestigation } from './investigation-fixtures.mjs';

const session = '12345678-1234-4234-8234-123456789abc';

async function archiveRequirement(s, proposal = s.proposal, handoff = s.handoff) {
  const operation = randomUUID(),
    directory = join(s.root, '.clinx/browser-host-operations/change', operation),
    request = {
      version: 1,
      taskId: 'change',
      input: {
        id: operation,
        session,
        purpose: 'requirement',
        focus: 'contract',
        expectedDigest: handoff.digest,
        nativeDigest: 'a'.repeat(64),
        locale: 'en',
        ...(handoff.requirementInvestigation
          ? { requirementInvestigation: handoff.requirementInvestigation }
          : {}),
      },
      createdAt: '2026-01-01T00:00:00Z',
      cwd: s.root,
      continuationDigest: sha256(handoff.markdown),
      socket: { path: join(s.root, 'unused.sock'), dev: 1, ino: 1, uid: 501 },
    },
    requestDigest = sha256(canonical(request)),
    rawReply = '```clinx-requirement-proposal\n' + JSON.stringify(proposal) + '\n```',
    output = {
      version: 1,
      id: operation,
      taskId: 'change',
      requestDigest,
      threadId: session,
      turnId: 'requirement-turn',
      recordedAt: '2026-01-01T00:01:00Z',
      messages: [
        { id: 'requirement-final', phase: 'final_answer', text: rawReply, truncated: false },
      ],
      fileChanges: [],
      diff: null,
      incomplete: false,
    },
    bytes = JSON.stringify(output) + '\n';
  await json(join(directory, 'request.json'), request);
  await put(join(directory, 'continuation.md'), handoff.markdown);
  await put(join(directory, 'output.json'), bytes);
  await json(join(directory, 'result.json'), {
    version: 1,
    id: operation,
    taskId: 'change',
    requestDigest,
    state: 'completed',
    finishedAt: '2026-01-01T00:01:00Z',
    turn: 'requirement-turn',
    error: null,
    outputDigest: sha256(bytes),
  });
  return { operation, directory, rawReply };
}

async function setup(t) {
  const root = await realpath(
    await fixture((config) => {
      config.checks[0].command = [
        process.execPath,
        '-e',
        'require("fs").writeFileSync("unexpected-execution","bad")',
      ];
    }),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const initial = {
    ...contract(),
    mode: 'design',
    authority: ['Read the declared sources only.'],
    intake: {
      text: '  Preserve a pending choice after reconnect.\nKeep existing data.  ',
      state: 'needs-review',
    },
    context: [{ source: 'main', path: 'docs/request.md', why: 'Original request' }],
    decisions: [],
  };
  await put(join(root, 'docs/request.md'), '# Original request\nKeep existing data.\n');
  await json(join(root, 'clinx/tasks/change/contract.json'), initial);
  const handoff = await taskHandoff(root, 'change', { purpose: 'requirement' }),
    proposal = {
      version: 1,
      kind: 'clinx-requirement-proposal',
      taskId: 'change',
      basisDigest: handoff.digest,
      summary: 'Inspect the existing behavior and clarify the missing business rule.',
      agreement: {
        title: 'Reconnect behavior',
        outcome: 'Retain the requested behavior after reconnect.',
        scope: ['The existing reconnect behavior'],
        invariants: ['Keep existing data'],
        nonGoals: [],
      },
      questions: ['Where is the existing pending choice stored?', 'What delay should be used?'],
      citations: [{ kind: 'intake', sha256: sha256(initial.intake.text) }],
      decisionReferences: [],
      supports: ['title', 'outcome', 'scope', 'invariants', 'nonGoals'].map((field) => ({
        path: '/agreement/' + field,
        citations: [0],
        decisions: [],
      })),
    },
    s = { root, initial, handoff, proposal };
  const source = await archiveRequirement(s),
    inspected = await readRequirementProposalSource(root, 'change', {
      operation: source.operation,
    }),
    input = {
      id: randomUUID(),
      requirement: { operation: source.operation },
      expectedProposalDigest: inspected.proposalDigest,
    },
    prepared = await prepareInvestigation(root, 'change', input),
    investigation = await taskHandoff(root, 'change', {
      purpose: 'investigate',
      investigation: prepared.selection,
    }),
    citation = {
      source: 'main',
      path: 'src/input.txt',
      sha256: sha256(await readFile(join(root, 'src/input.txt'))),
    },
    report = {
      version: 1,
      kind: 'clinx-investigation',
      taskId: 'change',
      basisDigest: investigation.digest,
      summary: 'One technical finding and one unresolved business value.',
      findings: [
        {
          questionIndex: 0,
          classification: 'fact',
          answer: 'The fixture stores its initial value in the declared file.',
          impact: 'Use the current source as the baseline, without inferring runtime behavior.',
          citations: [citation],
        },
        {
          questionIndex: 1,
          classification: 'decision',
          answer: 'The source does not establish the business delay.',
          impact: 'The chosen delay changes what a user experiences.',
          citations: [citation],
          input: {
            kind: 'number',
            label: 'Business delay',
            unit: 'seconds',
            minimum: 0,
            integer: true,
          },
        },
      ],
    };
  return { ...s, source, input, prepared, investigation, citation, report };
}

test('requirement handoff carries raw intake, exact decision references and material hashes without granting or executing work', async (t) => {
  const s = await setup(t),
    taskFile = join(s.root, 'clinx/tasks/change/contract.json'),
    decision = {
      question: 'Retain data?',
      choice: 'Yes',
      basis: 'An explicit recorded fixture decision.',
    };
  await json(taskFile, { ...s.initial, decisions: [decision] });
  const before = await readFile(taskFile),
    ordinary = await taskHandoff(s.root, 'change', { focus: 'contract' }),
    result = await taskHandoff(s.root, 'change', { purpose: 'requirement' });
  assert.equal(result.focus, 'contract');
  assert.equal(result.purpose, 'requirement');
  assert.equal(result.snapshot.task.mode, 'design');
  assert.deepEqual(result.snapshot.task.intake, s.initial.intake);
  assert.deepEqual(result.snapshot.task.authority, s.initial.authority);
  assert.deepEqual(result.snapshot.task.decisions, [decision]);
  assert.equal(ordinary.snapshot.materials, undefined, 'Legacy unannotated context is unchanged');
  assert.equal(result.snapshot.materials.governed, false);
  assert.equal(result.snapshot.materials.semanticReview, 'not-performed');
  assert.equal(
    result.snapshot.materials.documents[0].sha256,
    sha256(await readFile(join(s.root, 'docs/request.md'))),
  );
  assert.match(result.markdown, new RegExp(sha256(s.initial.intake.text)));
  assert.match(result.markdown, new RegExp(sha256(canonical(decision))));
  assert.match(result.markdown, /exactly one fenced JSON block labeled clinx-requirement-proposal/);
  assert.match(result.markdown, /Do not turn all questions into a questionnaire/);
  assert.match(result.markdown, /not the content behind a URL/);
  assert.match(result.markdown, /never mode, authority, intake/);
  assert.doesNotMatch(result.markdown, /When authorized to implement, complete/);
  const zh = await taskHandoff(s.root, 'change', { purpose: 'requirement', locale: 'zh-CN' });
  assert.match(zh.markdown, /不要求用户计算或复制这些技术标识/);
  assert.deepEqual(await readFile(taskFile), before);
  await assert.rejects(readFile(join(s.root, 'unexpected-execution')), { code: 'ENOENT' });
  for (const patch of [{ focus: 'build' }, { scenario: 'missing' }, { feedback: 'missing' }])
    await assert.rejects(
      taskHandoff('/unavailable-requirement-fixture', 'change', {
        purpose: 'requirement',
        ...patch,
      }),
      /Requirement proposals require/,
    );
});

test('requirement investigation capture keeps its distinct exact source and same-ID recovery, rejecting relabelled or rebound inputs', async (t) => {
  const s = await setup(t),
    value = await readInvestigationInput(s.root, 'change', s.prepared.selection),
    filename = join(s.root, value.recordPath),
    original = await readFile(filename),
    record = JSON.parse(original);
  assert.equal(value.proposal.kind, 'clinx-requirement-proposal');
  assert.deepEqual(value.request, s.input);
  assert.equal(value.origin.operation, s.source.operation);
  assert.deepEqual(value.questions, s.proposal.questions);
  assert.equal(value.rawReply, s.source.rawReply);
  assert.equal(value.sourceCurrent, null);
  assert.deepEqual(await readInvestigationPreparation(s.root, 'change', s.input.id), s.prepared);
  await put(join(s.root, 'src/input.txt'), 'New technical context');
  assert.deepEqual(await prepareInvestigation(s.root, 'change', s.input), s.prepared);
  await assert.rejects(
    prepareInvestigation(s.root, 'change', {
      ...s.input,
      expectedProposalDigest: 'f'.repeat(64),
    }),
    /different request/,
  );
  const rebound = structuredClone(record);
  rebound.request.requirement.operation = randomUUID();
  rebound.requestDigest = sha256(canonical(rebound.request));
  await json(filename, rebound);
  await assert.rejects(
    readInvestigationPreparation(s.root, 'change', s.input.id),
    /requirement source binding/,
  );
  const relabelled = structuredClone(record);
  relabelled.request = {
    id: s.input.id,
    source: s.input.requirement,
    expectedProposalDigest: s.input.expectedProposalDigest,
  };
  relabelled.requestDigest = sha256(canonical(relabelled.request));
  await json(filename, relabelled);
  await assert.rejects(readInvestigationPreparation(s.root, 'change', s.input.id), /proposal kind/);
  const incompleteOrigin = structuredClone(record);
  delete incompleteOrigin.origin.continuationDigest;
  incompleteOrigin.proposalDigest = sha256(
    canonical({ proposal: incompleteOrigin.proposal, origin: incompleteOrigin.origin }),
  );
  incompleteOrigin.request.expectedProposalDigest = incompleteOrigin.proposalDigest;
  incompleteOrigin.requestDigest = sha256(canonical(incompleteOrigin.request));
  await json(filename, incompleteOrigin);
  await assert.rejects(readInvestigationPreparation(s.root, 'change', s.input.id), /proposal kind/);
  await put(filename, original);
  assert.deepEqual(await readInvestigationInput(s.root, 'change', s.prepared.selection), value);
});

test('requirement refresh carries one explicit fact-only investigation, rejects wrong provenance and preserves current citation state', async (t) => {
  const s = await setup(t);
  s.report.findings[1] = {
    questionIndex: 1,
    classification: 'fact',
    answer: 'The bounded fixture has no separate delay mechanism.',
    impact: 'Preserve this observed source boundary; no business decision was saved.',
    citations: [s.citation],
  };
  const archived = await archiveInvestigation(s),
    read = await readInvestigation(s.root, 'change', archived.operation),
    reference = { operation: archived.operation, reportDigest: read.reportDigest },
    next = await taskHandoff(s.root, 'change', {
      purpose: 'requirement',
      requirementInvestigation: reference,
    });
  assert.equal(read.input.proposal.kind, 'clinx-requirement-proposal');
  assert.deepEqual(next.requirementInvestigation, reference);
  assert.deepEqual(next.snapshot.requirementInvestigation, reference);
  assert.deepEqual(next.snapshot.selectedRequirementInvestigation.questionSource, {
    inputPath: `.clinx/investigations/change/inputs/${s.input.id}.json`,
    proposalDigest: s.input.expectedProposalDigest,
    operation: s.source.operation,
    questions: s.proposal.questions,
  });
  assert.equal(
    next.snapshot.selectedRequirementInvestigation.report.findings[1].classification,
    'fact',
  );
  assert.deepEqual(next.snapshot.task.decisions, []);
  assert.match(next.markdown, /No ancestor reports or most recent operation were selected/);
  assert.match(next.markdown, /AI recommendation is not a saved human answer/);
  const updated = await archiveRequirement(
    s,
    { ...s.proposal, basisDigest: next.digest, questions: [] },
    next,
  );
  assert.equal(
    (await readRequirementProposal(s.root, 'change', { operation: updated.operation })).current,
    'current',
  );
  await assert.rejects(
    taskHandoff(s.root, 'change', {
      purpose: 'requirement',
      requirementInvestigation: { ...reference, reportDigest: 'f'.repeat(64) },
    }),
    /report digest/,
  );
  const legacy = await investigationFixture(t),
    old = await archiveInvestigation(legacy),
    oldRead = await readInvestigation(legacy.root, 'change', old.operation);
  await assert.rejects(
    taskHandoff(legacy.root, 'change', {
      purpose: 'requirement',
      requirementInvestigation: { operation: old.operation, reportDigest: oldRead.reportDigest },
    }),
    /must originate from a requirement proposal/,
  );
  await put(join(s.root, 'src/input.txt'), 'Changed original technical source');
  const changed = await taskHandoff(s.root, 'change', {
    purpose: 'requirement',
    requirementInvestigation: reference,
  });
  assert.equal(changed.snapshot.selectedRequirementInvestigation.citations[0].state, 'changed');
  await assert.rejects(
    taskHandoff(s.root, 'change', {
      purpose: 'requirement',
      requirementInvestigation: reference,
      expectedDigest: next.digest,
    }),
    /changed since inspection/,
  );
});

test('requirement-source business answers stay separate from technical findings and regenerate with their exact saved provenance', async (t) => {
  const s = await setup(t),
    archived = await archiveInvestigation(s),
    before = await reviewInvestigation(s.root, 'change', archived.operation),
    reference = { operation: archived.operation, reportDigest: before.reportDigest };
  assert.equal(before.recordedDecisions.state, 'none');
  const unsaved = await taskHandoff(s.root, 'change', {
    purpose: 'requirement',
    requirementInvestigation: reference,
  });
  assert.deepEqual(unsaved.snapshot.task.decisions, []);
  const input = {
    expectedReportDigest: before.reportDigest,
    expectedConfigDigest: before.configDigest,
    expectedContractDigest: before.contractDigest,
    choices: [{ questionIndex: 1, value: 0 }],
  };
  const saved = await saveInvestigationDecisions(s.root, 'change', archived.operation, input);
  assert.equal(saved.saved, true);
  assert.equal(
    saved.next,
    '/tasks/change/work#purpose=requirement&focus=contract&requirementInvestigation=' +
      encodeURIComponent(JSON.stringify(reference)),
  );
  const next = await taskHandoff(s.root, 'change', {
      purpose: 'requirement',
      requirementInvestigation: reference,
    }),
    decision = next.snapshot.task.decisions[0],
    basis = JSON.parse(decision.basis);
  assert.equal(
    next.snapshot.task.decisions.length,
    1,
    'Technical findings are not saved as business decisions',
  );
  assert.equal(decision.choice, '0 seconds');
  assert.equal(basis.operation, archived.operation);
  assert.equal(basis.reportDigest, before.reportDigest);
  assert.equal(basis.questionIndex, 1);
  assert.equal(basis.value, 0);
  assert.match(next.markdown, new RegExp(sha256(canonical(decision))));
  assert.equal(next.snapshot.task.mode, 'design');
  assert.deepEqual(next.snapshot.task.authority, s.initial.authority);
  assert.equal(
    (await saveInvestigationDecisions(s.root, 'change', archived.operation, input)).alreadyRecorded,
    true,
  );
});

test('requirement refresh reads only its selected investigation and never follows its ancestor pointer', async (t) => {
  const s = await setup(t),
    first = await archiveInvestigation(s),
    original = await readInvestigationArchive(s.root, 'change', first.operation),
    previous = { operation: first.operation, reportDigest: original.reportDigest },
    continuation = await taskHandoff(s.root, 'change', {
      purpose: 'investigate',
      investigation: s.prepared.selection,
      investigationPrevious: previous,
    }),
    second = await archiveInvestigation(
      {
        ...s,
        investigation: continuation,
        report: { ...s.report, basisDigest: continuation.digest },
      },
      { input: { investigationPrevious: previous } },
    ),
    archive = await readInvestigationArchive(s.root, 'change', second.operation),
    reference = { operation: second.operation, reportDigest: archive.reportDigest };
  await rm(first.directory, { recursive: true });
  const handoff = await taskHandoff(s.root, 'change', {
    purpose: 'requirement',
    requirementInvestigation: reference,
  });
  assert.equal(handoff.snapshot.selectedRequirementInvestigation.operation, second.operation);
  assert.equal(handoff.snapshot.previousInvestigation, undefined);
  assert.equal(
    handoff.snapshot.selectedRequirementInvestigation.reportDigest,
    archive.reportDigest,
  );
  await assert.rejects(
    taskHandoff(s.root, 'change', {
      purpose: 'requirement',
      requirementInvestigation: previous,
    }),
    { code: 'ENOENT' },
  );
});

test('requirement investigation selection is opt-in and terminal preparation and launch retain the exact reference', async (t) => {
  const s = await setup(t),
    archived = await archiveInvestigation(s),
    report = await readInvestigation(s.root, 'change', archived.operation),
    reference = { operation: archived.operation, reportDigest: report.reportDigest },
    old = { session, locale: 'en' };
  assert.deepEqual(hostTurnPreviewInputSchema.parse(old), old);
  assert.equal(
    hostTurnPreviewInputSchema.safeParse({ ...old, requirementInvestigation: reference }).success,
    false,
  );
  assert.equal(
    hostTurnPreviewInputSchema.safeParse({
      ...old,
      purpose: 'work-items',
      requirementInvestigation: reference,
    }).success,
    false,
  );
  const plan = await prepareHostContinuation(s.root, 'change', {
    host: 'codex',
    session,
    purpose: 'requirement',
    requirementInvestigation: reference,
  });
  assert.deepEqual(plan.input.requirementInvestigation, reference);
  assert.deepEqual(hostContinuationInputSchema.parse(plan.input), plan.input);
  assert.equal(
    plan.argv[plan.argv.indexOf('--requirement-investigation') + 1],
    JSON.stringify(reference),
  );
  assert.match(plan.native.args.at(-1), /clinx-requirement-proposal/);
  assert.doesNotMatch(plan.native.args.at(-1), /Propose work items|Preserve a pending choice/);
  const executable = join(s.root, 'native-bin/codex'),
    calls = join(s.root, 'native-calls.jsonl');
  await put(
    executable,
    `#!${process.execPath}\nimport('node:fs').then(fs=>fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify(process.argv.slice(2))+'\\n'));\n`,
  );
  await chmod(executable, 0o700);
  const code = `import {continueInHost} from ${JSON.stringify(new URL('../dist/host-continuation.js', import.meta.url).href)};
Object.defineProperty(process.stdin,'isTTY',{value:true});Object.defineProperty(process.stdout,'isTTY',{value:true});
try{console.log(JSON.stringify(await continueInHost(${JSON.stringify(s.root)},'change',${JSON.stringify(plan.input)})))}catch(error){console.error(error.message);process.exitCode=9}`;
  const env = { ...process.env, PATH: join(s.root, 'native-bin') };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8',
    env,
    timeout: 15000,
  });
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(run.stdout);
  assert.equal(result.state, 'exited', result.result?.error);
  assert.deepEqual(result.request.input.requirementInvestigation, reference);
  assert.deepEqual(
    (await inspectHostContinuation(s.root, 'change', plan.input.id)).request.input,
    plan.input,
  );
  assert.equal((await readFile(calls, 'utf8')).trim().split('\n').length, 1);
});
