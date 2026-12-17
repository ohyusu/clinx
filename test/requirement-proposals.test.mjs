import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { json, put } from './helpers.mjs';
import { setup, archive, fenced } from './requirement-proposal-fixture.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { taskHandoff } from '../dist/task-handoff.js';
import {
  hostTurnPreviewInputSchema,
  hostContinuationInputSchema,
  requirementProposalSchema,
} from '../dist/schema.js';
import {
  parseRequirementProposal,
  readRequirementProposalSource,
} from '../dist/requirement-proposal-archive.js';
import {
  readRequirementProposal,
  requirementProposalCandidates,
} from '../dist/requirement-proposals.js';

test('requirement purpose and its optional investigation pointer preserve legacy input identities', () => {
  const session = randomUUID(),
    prior = { operation: randomUUID(), reportDigest: 'a'.repeat(64) },
    legacy = { session, locale: 'en' };
  assert.deepEqual(hostTurnPreviewInputSchema.parse(legacy), legacy);
  const next = hostTurnPreviewInputSchema.parse({
    session,
    purpose: 'requirement',
    requirementInvestigation: prior,
  });
  assert.deepEqual(next.requirementInvestigation, prior);
  for (const patch of [
    { focus: 'build' },
    { investigation: { id: randomUUID(), digest: 'a'.repeat(64) } },
    { investigationPrevious: prior },
    { scenario: 'existing' },
    { purpose: 'work-items', requirementInvestigation: prior },
    { purpose: undefined, requirementInvestigation: prior },
  ])
    assert.equal(
      hostTurnPreviewInputSchema.safeParse({ session, purpose: 'requirement', ...patch }).success,
      false,
    );
  assert.equal(
    hostContinuationInputSchema.safeParse({
      id: randomUUID(),
      host: 'codex',
      session,
      purpose: 'requirement',
      requirementInvestigation: prior,
      expectedDigest: 'a'.repeat(64),
    }).success,
    true,
  );
});

test('requirement JSON is strict, bounded and covers each proposed semantic field with exact indexed support', async (t) => {
  const s = await setup(t);
  assert.deepEqual(parseRequirementProposal(fenced(s.proposal)), s.proposal);
  assert.deepEqual(parseRequirementProposal(JSON.stringify(s.proposal)), s.proposal);
  for (const raw of [
    'Preamble\n' + fenced(s.proposal),
    fenced(s.proposal) + '\n' + fenced(s.proposal),
    JSON.stringify(s.proposal).slice(0, -2),
    'x'.repeat(256 * 1024 + 1),
  ])
    assert.throws(() => parseRequirementProposal(raw));
  for (const patch of [
    { mode: 'implementation' },
    { authority: ['Deploy'] },
    { agreement: { ...s.proposal.agreement, mode: 'implementation' } },
    { supports: s.proposal.supports.slice(1) },
    { supports: [...s.proposal.supports, s.proposal.supports[0]] },
    { supports: s.proposal.supports.map((item) => ({ ...item, citations: [99] })) },
    { supports: s.proposal.supports.map((item) => ({ ...item, citations: [], decisions: [] })) },
    { supports: [...s.proposal.supports, { path: '/mode', citations: [0], decisions: [] }] },
    {
      supports: [
        ...s.proposal.supports,
        { path: '/agreement/scope/9', citations: [0], decisions: [] },
      ],
    },
    { citations: [s.proposal.citations[0], s.proposal.citations[0]] },
    { questions: Array.from({ length: 33 }, () => 'Unresolved system investigation') },
  ])
    assert.equal(requirementProposalSchema.safeParse({ ...s.proposal, ...patch }).success, false);
  const itemSupport = structuredClone(s.proposal);
  itemSupport.supports.find((item) => item.path === '/agreement/scope').path += '/0';
  assert.equal(requirementProposalSchema.safeParse(itemSupport).success, true);
});

test('a complete native requirement is traceable but source integrity alone does not assert currentness', async (t) => {
  const s = await setup(t),
    saved = await archive(s);
  const original = await readRequirementProposalSource(s.root, 'change', {
    operation: saved.operation,
  });
  assert.equal(original.origin.requestDigest, sha256(canonical(saved.request)));
  assert.equal(original.origin.messageId, 'final-1');
  assert.equal(original.origin.continuationDigest, sha256(s.handoff.markdown));
  assert.equal(Object.hasOwn(original, 'current'), false);
  const inspected = await readRequirementProposal(s.root, 'change', { operation: saved.operation });
  assert.equal(inspected.current, 'current');
  assert.equal(inspected.citations[0].state, 'current');
  assert.equal(inspected.contractDigest, sha256(canonical(s.task)));
  assert.equal(inspected.originalIntake.linkedContent, 'not-established-by-intake-hash');
  assert.equal(inspected.executed, false);
  const index = await requirementProposalCandidates(s.root, 'change');
  assert.deepEqual(
    index.candidates.map((entry) => entry.operation),
    [saved.operation],
  );
  assert.equal(Object.hasOwn(index, 'selected'), false);
  assert.equal(
    await readFile(join(s.root, 'clinx/tasks/change/contract.json'), 'utf8'),
    JSON.stringify(s.task, null, 2),
  );
});

test('cross-task or basis mismatches, wrong purpose, unknown results, extra finals and partial archives are rejected', async (t) => {
  const s = await setup(t);
  const cases = [
    { input: { purpose: 'work-items' } },
    { result: { state: 'unknown' } },
    { output: { incomplete: true } },
    {
      output: {
        messages: [{ id: 'one', phase: 'final_answer', text: fenced(s.proposal), truncated: true }],
      },
    },
    {
      output: {
        messages: [
          { id: 'one', phase: 'final_answer', text: fenced(s.proposal), truncated: false },
          { id: 'two', phase: 'final_answer', text: 'Additional final', truncated: false },
        ],
      },
    },
    {
      output: {
        messages: [
          {
            id: 'one',
            phase: 'final_answer',
            text: fenced({ ...s.proposal, taskId: 'other' }),
            truncated: false,
          },
        ],
      },
    },
    {
      output: {
        messages: [
          {
            id: 'one',
            phase: 'final_answer',
            text: fenced({ ...s.proposal, basisDigest: 'c'.repeat(64) }),
            truncated: false,
          },
        ],
      },
    },
    { output: { threadId: randomUUID() } },
  ];
  for (const overrides of cases) {
    const saved = await archive(s, overrides);
    await assert.rejects(
      readRequirementProposalSource(s.root, 'change', { operation: saved.operation }),
    );
  }
  const saved = await archive(s);
  await put(join(saved.directory, 'continuation.md'), 'changed original context');
  await assert.rejects(
    readRequirementProposalSource(s.root, 'change', { operation: saved.operation }),
    /intact/,
  );
  await assert.rejects(
    readRequirementProposalSource(s.root, 'change', { text: fenced(s.proposal) }),
  );
});

test('changing raw intake, engineering input or declarations preserves the historical proposal and prevents current adoption', async (t) => {
  for (const change of ['intake', 'source', 'title']) {
    const s = await setup(t),
      saved = await archive(s);
    if (change === 'source') await put(join(s.root, 'src/input.txt'), 'new input');
    else
      await json(join(s.root, 'clinx/tasks/change/contract.json'), {
        ...s.task,
        ...(change === 'intake'
          ? { intake: { ...s.task.intake, text: 'A different PRD' } }
          : { title: 'Edited title' }),
      });
    const result = await readRequirementProposal(s.root, 'change', { operation: saved.operation });
    assert.notEqual(result.current, 'current');
    assert.deepEqual(result.proposal, s.proposal);
    assert.equal(result.origin.operation, saved.operation);
  }
});

test('file citations retain exclusion, selected-source, symlink, escape and byte-budget boundaries', async (t) => {
  for (const invalid of [
    'excluded',
    'outside-source',
    'symlink',
    'escape',
    'too-large',
    'digest',
  ]) {
    const s = await setup(t);
    let citation = { kind: 'file', path: 'src/input.txt', sha256: sha256('baseline') };
    if (invalid === 'excluded') {
      s.task.context = [
        { path: 'notes/private.md', why: 'Excluded material', role: 'reference', use: 'exclude' },
      ];
      await json(join(s.root, 'clinx/tasks/change/contract.json'), s.task);
      await put(join(s.root, 'notes/private.md'), 'baseline');
      citation.path = 'notes/private.md';
    } else if (invalid === 'outside-source') citation.source = 'not-selected';
    else if (invalid === 'symlink') {
      await symlink(join(s.root, 'src/input.txt'), join(s.root, 'alias.txt'));
      citation.path = 'alias.txt';
    } else if (invalid === 'escape') citation.path = '../outside.txt';
    else if (invalid === 'too-large') {
      await put(join(s.root, 'oversize.txt'), Buffer.alloc(8 * 1024 * 1024 + 1, 120));
      citation.path = 'oversize.txt';
    } else citation.sha256 = 'e'.repeat(64);
    s.proposal.citations.push(citation);
    const saved = await archive(s);
    const result = await readRequirementProposal(s.root, 'change', { operation: saved.operation });
    assert.notEqual(result.current, 'current', invalid);
    assert.equal(result.citations[1].state, invalid === 'digest' ? 'changed' : 'unavailable');
  }
});

test('URL text and code hashes cannot stand in for captured requirement material', async (t) => {
  const s = await setup(t, {
    intake: { text: 'https://example.invalid/prd', state: 'needs-review' },
  });
  s.proposal.citations.push({ kind: 'file', path: 'src/input.txt', sha256: sha256('baseline') });
  const original = await archive(s),
    first = await readRequirementProposal(s.root, 'change', { operation: original.operation });
  assert.equal(first.current, 'unavailable');
  assert.match(first.issue, /only a URL/);
  await put(join(s.root, 'prd.md'), 'Captured original requirement text');
  s.task.context = [
    { path: 'prd.md', role: 'requirement', use: 'include', why: 'Captured original PRD' },
  ];
  await json(join(s.root, 'clinx/tasks/change/contract.json'), s.task);
  s.handoff = await taskHandoff(s.root, 'change', { purpose: 'requirement' });
  s.proposal.basisDigest = s.handoff.digest;
  s.proposal.citations.push({
    kind: 'file',
    path: 'prd.md',
    sha256: sha256('Captured original requirement text'),
  });
  const captured = await archive(s);
  assert.equal(
    (await readRequirementProposal(s.root, 'change', { operation: captured.operation })).current,
    'current',
  );
});

test('saved decisions require exact basis and content digest, preserving zero and original text without answering anything', async (t) => {
  for (const choice of ['0', '  original text  ']) {
    const decision = {
      question: 'Exact source question',
      choice,
      basis: canonical({
        kind: 'clinx-investigation-decision',
        version: 1,
        operation: randomUUID(),
        reportDigest: 'e'.repeat(64),
        questionIndex: 0,
        value: choice === '0' ? 0 : choice,
      }),
    };
    const s = await setup(t, { decisions: [decision] });
    s.proposal.decisionReferences = [
      { basis: decision.basis, decisionDigest: sha256(canonical(decision)) },
    ];
    s.proposal.supports[1] = { path: '/agreement/outcome', citations: [], decisions: [0] };
    const saved = await archive(s);
    const first = await readRequirementProposal(s.root, 'change', { operation: saved.operation });
    assert.equal(first.current, 'current');
    assert.equal(first.decisionReferences[0].state, 'current');
    await json(join(s.root, 'clinx/tasks/change/contract.json'), {
      ...s.task,
      decisions: [{ ...decision, choice: 'changed' }],
    });
    const changed = await readRequirementProposal(s.root, 'change', { operation: saved.operation });
    assert.equal(changed.decisionReferences[0].state, 'changed');
    assert.notEqual(changed.current, 'current');
    await json(join(s.root, 'clinx/tasks/change/contract.json'), {
      ...s.task,
      decisions: [{ ...decision, basis: 'same question, unrelated source' }],
    });
    const unrelated = await readRequirementProposal(s.root, 'change', {
      operation: saved.operation,
    });
    assert.equal(unrelated.decisionReferences[0].state, 'unavailable');
  }
});
