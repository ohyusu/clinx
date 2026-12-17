import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, contract, json, put } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { taskHandoff } from '../dist/task-handoff.js';

const intake = 'Show the retained account summary. Keep existing permission checks.';
export const fenced = (value) =>
  '```clinx-requirement-proposal\n' + JSON.stringify(value) + '\n```';
export async function setup(t, edit = {}) {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = {
    ...contract(),
    mode: 'design',
    intake: { text: intake, state: 'needs-review' },
    ...edit,
  };
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  const handoff = await taskHandoff(root, 'change', { purpose: 'requirement' }),
    proposal = {
      version: 1,
      kind: 'clinx-requirement-proposal',
      taskId: 'change',
      basisDigest: handoff.digest,
      summary: 'Retain the requested behavior and its explicit boundaries.',
      agreement: {
        title: 'Account summary',
        outcome: 'Show the retained account summary.',
        scope: ['Account summary view'],
        invariants: ['Retain existing permission checks'],
        nonGoals: [],
      },
      questions: [],
      citations: [{ kind: 'intake', sha256: sha256(task.intake.text) }],
      decisionReferences: [],
      supports: ['title', 'outcome', 'scope', 'invariants', 'nonGoals'].map((field) => ({
        path: '/agreement/' + field,
        citations: [0],
        decisions: [],
      })),
    };
  return { root, task, handoff, proposal };
}
export async function archive(s, overrides = {}) {
  const operation = randomUUID(),
    session = randomUUID(),
    turn = 'synthetic-requirement-turn',
    directory = join(s.root, '.clinx/browser-host-operations/change', operation),
    request = {
      version: 1,
      taskId: 'change',
      input: {
        id: operation,
        session,
        locale: 'en',
        focus: 'contract',
        purpose: 'requirement',
        expectedDigest: s.handoff.digest,
        nativeDigest: 'b'.repeat(64),
        ...overrides.input,
      },
      createdAt: '2026-01-01T00:00:00Z',
      cwd: s.root,
      continuationDigest: sha256(s.handoff.markdown),
      socket: { path: join(s.root, 'unused.sock'), dev: 1, ino: 1, uid: 501 },
    };
  const requestDigest = sha256(canonical(request)),
    output = {
      version: 1,
      id: operation,
      taskId: 'change',
      requestDigest,
      threadId: session,
      turnId: turn,
      recordedAt: '2026-01-01T00:01:00Z',
      messages: [
        { id: 'final-1', text: fenced(s.proposal), truncated: false, phase: 'final_answer' },
      ],
      fileChanges: [],
      diff: null,
      incomplete: false,
      ...overrides.output,
    },
    outputBytes = JSON.stringify(output) + '\n';
  await json(join(directory, 'request.json'), request);
  await put(join(directory, 'continuation.md'), s.handoff.markdown);
  await put(join(directory, 'output.json'), outputBytes);
  await json(join(directory, 'result.json'), {
    version: 1,
    id: operation,
    taskId: 'change',
    requestDigest,
    state: 'completed',
    finishedAt: '2026-01-01T00:01:00Z',
    turn,
    error: null,
    outputDigest: sha256(outputBytes),
    ...overrides.result,
  });
  return { operation, directory, request, output };
}
