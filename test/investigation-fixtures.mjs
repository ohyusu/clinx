import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { readFile, rm } from 'node:fs/promises';
import { contract, fixture, json, put } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { taskHandoff } from '../dist/task-handoff.js';
import { readWorkItemProposal } from '../dist/work-item-proposals.js';
import { prepareInvestigation } from '../dist/investigations.js';

export async function investigationFixture(t) {
  const root = await fixture((config) => {
    config.checks[0].command = [
      process.execPath,
      '-e',
      'require("fs").writeFileSync("unexpected-execution", "bad")',
    ];
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const handoff = await taskHandoff(root, 'change', { purpose: 'work-items' });
  const questions = [
    'Where is the current preference stored?',
    'What does the current confirmation reply contain?',
    'Should the interface preserve a pending choice after reconnect?',
    'Can the supplied fixture be viewed on the target device?',
  ];
  const proposal = {
    version: 1,
    kind: 'clinx-work-items',
    taskId: 'change',
    basisDigest: handoff.digest,
    summary: 'Inspect the original questions before asking the user',
    questions,
    workItems: [],
  };
  const source = { text: '```clinx-work-items\n' + JSON.stringify(proposal) + '\n```' };
  const inspected = await readWorkItemProposal(root, 'change', source);
  const input = { id: randomUUID(), source, expectedProposalDigest: inspected.proposalDigest };
  const prepared = await prepareInvestigation(root, 'change', input);
  const investigation = await taskHandoff(root, 'change', {
    purpose: 'investigate',
    investigation: prepared.selection,
  });
  const citation = {
    source: 'main',
    path: 'src/input.txt',
    sha256: sha256(await readFile(join(root, 'src/input.txt'))),
  };
  const report = {
    version: 1,
    kind: 'clinx-investigation',
    taskId: 'change',
    basisDigest: investigation.digest,
    summary: 'Two code observations, one business choice and one access condition',
    findings: [
      {
        questionIndex: 0,
        classification: 'fact',
        answer: 'The fixture stores an original value in its source file.',
        impact: 'Use the existing fixture as the current baseline.',
        citations: [citation],
      },
      {
        questionIndex: 1,
        classification: 'fact',
        answer: 'The fixture confirmation behavior still needs independent consumer validation.',
        impact: 'A located file does not establish consumer acceptance.',
        citations: [citation],
      },
      {
        questionIndex: 2,
        classification: 'decision',
        answer: 'Both reconnect policies are technically possible.',
        impact: 'This changes what a user sees after reconnecting.',
        citations: [citation],
        options: [
          {
            id: 'preserve',
            label: 'Preserve the pending choice',
            tradeoff: 'Requires a clear pending indicator',
          },
          {
            id: 'reset',
            label: 'Reset to the confirmed value',
            tradeoff: 'A user may have to repeat their choice',
          },
        ],
        recommendation: {
          option: 'preserve',
          reason: 'Avoid losing a user action while clearly labeling it pending.',
        },
      },
      {
        questionIndex: 3,
        classification: 'access',
        answer: 'No real device is connected in this original fixture.',
        impact: 'Actual device validation remains unavailable.',
        citations: [],
        action: 'Connect the declared target device using its existing tool.',
      },
    ],
  };
  return {
    root,
    handoff,
    proposal,
    input,
    prepared,
    investigation,
    citation,
    report,
    questions,
    contract: contract(),
  };
}

export async function archiveInvestigation(s, overrides = {}) {
  const operation = randomUUID(),
    session = randomUUID(),
    turn = 'fixture-investigation-turn';
  const directory = join(s.root, '.clinx/browser-host-operations/change', operation);
  const request = {
    version: 1,
    taskId: 'change',
    input: {
      id: operation,
      session,
      locale: 'en',
      purpose: 'investigate',
      focus: 'discover',
      investigation: s.prepared.selection,
      expectedDigest: s.investigation.digest,
      nativeDigest: 'b'.repeat(64),
      ...overrides.input,
    },
    createdAt: '2026-01-01T00:00:00Z',
    cwd: s.root,
    continuationDigest: sha256(s.investigation.markdown),
    socket: { path: join(s.root, 'unused.sock'), dev: 1, ino: 1, uid: 501 },
  };
  const requestDigest = sha256(canonical(request));
  const output = {
    version: 1,
    id: operation,
    taskId: 'change',
    requestDigest,
    threadId: session,
    turnId: turn,
    recordedAt: '2026-01-01T00:01:00Z',
    messages: [
      {
        id: 'fixture-report',
        text: '```clinx-investigation\n' + JSON.stringify(overrides.report ?? s.report) + '\n```',
        truncated: false,
        phase: 'final_answer',
      },
    ],
    fileChanges: [],
    diff: null,
    incomplete: false,
    ...overrides.output,
  };
  const bytes = JSON.stringify(output) + '\n';
  await json(join(directory, 'request.json'), request);
  await put(join(directory, 'continuation.md'), s.investigation.markdown);
  await put(join(directory, 'output.json'), bytes);
  await json(join(directory, 'result.json'), {
    version: 1,
    id: operation,
    taskId: 'change',
    requestDigest,
    state: 'completed',
    finishedAt: '2026-01-01T00:01:00Z',
    turn,
    error: null,
    outputDigest: sha256(bytes),
    ...overrides.result,
  });
  return { operation, directory };
}
