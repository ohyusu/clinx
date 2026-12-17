import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, rm, mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, json, put, cli } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { openWorkspace } from '../dist/workspace.js';
import { readTask } from '../dist/task.js';
import { hostPolicyDigest } from '../dist/review-host-turns.js';
import { previewDeliveryAuthorization } from '../dist/delivery-authorization.js';
import { readDeliveryProgress } from '../dist/delivery-progress.js';
import { reviewExecutions } from '../dist/review-execution.js';
import {
  deliveryRoundPath,
  readDeliveryRounds,
  appendDeliveryRound,
  validateDeliveryProgressVerification,
} from '../dist/delivery-cycle.js';

async function setup(t, options = {}) {
  const root = await realpath(await fixture(options.config));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = await openWorkspace(root),
    task = await readTask(workspace, 'change'),
    contract = JSON.parse(await readFile(join(root, 'clinx/tasks/change/contract.json'), 'utf8')),
    id = randomUUID(),
    session = randomUUID(),
    native = {
      model: 'original-cycle-fixture',
      modelProvider: 'fixture',
      cwd: root,
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      sandbox: { type: 'workspaceWrite' },
    },
    authorization = await previewDeliveryAuthorization(root, 'change', {
      deliveryId: id,
      intent: 'local-delivery',
      locale: 'en',
      expectedConfigDigest: sha256(canonical(workspace.config)),
      expectedContractDigest: sha256(canonical(contract)),
    }),
    input = {
      version: 1,
      kind: 'clinx-delivery-start',
      id,
      expectedPreview: {
        id: randomUUID(),
        session,
        source: 'main',
        focus: 'build',
        locale: 'en',
        expectedDigest: 'a'.repeat(64),
        nativeDigest: 'b'.repeat(64),
      },
      authorization: authorization.saveInput,
      ...(options.legacy ? {} : { policy: { version: 1, maxRounds: options.maxRounds ?? 3 } }),
    },
    createdAt = new Date().toISOString(),
    request = {
      version: 1,
      taskId: 'change',
      input,
      operation: randomUUID(),
      native,
      policyDigest: hostPolicyDigest(native),
      checkout: null,
      cwd: root,
      socket: { path: join(root, 'unused.sock'), dev: 1, ino: 1, uid: 501 },
      createdAt,
      expiresAt: new Date(Date.parse(createdAt) + 20 * 60 * 1000).toISOString(),
    },
    base = `.clinx/delivery-delegations/change/${id}`;
  await json(join(root, base, 'request.json'), request);
  const state = { root, request, base, taskDigest: task.taskDigest };
  state.first = (await readDeliveryRounds(root, request))[0];
  return state;
}
async function archiveWork(state, round, patch = {}) {
  const { root, request: delivery } = state,
    directory = join(root, '.clinx/browser-host-operations/change', round.operation);
  let originalRequest;
  try {
    originalRequest = JSON.parse(await readFile(join(directory, 'request.json'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const request = originalRequest ?? {
      version: 1,
      taskId: 'change',
      input: {
        id: round.operation,
        session: delivery.input.expectedPreview.session,
        source: 'main',
        focus: 'build',
        locale: 'en',
        expectedDigest: 'a'.repeat(64),
        nativeDigest: 'b'.repeat(64),
        ...(round.previous ? { previous: round.previous } : {}),
      },
      createdAt: new Date().toISOString(),
      cwd: root,
      socket: delivery.socket,
      taskDigest: state.taskDigest,
      policyDigest: delivery.policyDigest,
      continuationDigest: sha256('Original bounded local engineering work'),
    },
    report = {
      version: 1,
      kind: 'clinx-delivery-progress',
      taskId: 'change',
      delivery: delivery.input.id,
      operation: round.operation,
      basisDigest: request.input.expectedDigest,
      disposition: 'continue',
      summary: 'Original implementation work remains.',
      remaining: ['Complete the existing local implementation and checks.'],
      blockers: [],
      ...patch,
    },
    requestDigest = sha256(canonical(request)),
    turn = 'turn-' + round.operation,
    output = {
      version: 1,
      id: round.operation,
      taskId: 'change',
      requestDigest,
      threadId: request.input.session,
      turnId: turn,
      recordedAt: new Date().toISOString(),
      messages: [
        {
          id: 'final-' + round.operation,
          phase: 'final_answer',
          text: '```clinx-delivery-progress\n' + JSON.stringify(report) + '\n```',
          truncated: false,
        },
      ],
      fileChanges: [],
      diff: null,
      incomplete: false,
    },
    bytes = JSON.stringify(output) + '\n',
    result = {
      version: 1,
      id: round.operation,
      taskId: 'change',
      requestDigest,
      state: 'completed',
      turn,
      finishedAt: new Date().toISOString(),
      error: null,
      outputDigest: sha256(bytes),
    };
  await json(join(directory, 'request.json'), request);
  await put(join(directory, 'continuation.md'), 'Original bounded local engineering work');
  await put(join(directory, 'output.json'), bytes);
  await json(join(directory, 'result.json'), result);
  return readDeliveryProgress(root, 'change', {
    operation: round.operation,
    delivery: delivery.input.id,
  });
}
async function withVerification(state, round = state.first) {
  const before = await archiveWork(state, round),
    attempt = cli(state.root, 'verify', 'change', '--run', '--work', round.operation);
  assert.ok([0, 1].includes(attempt.status), JSON.stringify(attempt));
  const execution = await reviewExecutions(state.root).inspect('change', attempt.out.execution);
  const report = await archiveWork(state, round, {
    verification: { execution: execution.request.input.id, requestDigest: execution.requestDigest },
  });
  assert.equal(
    report.origin.requestDigest,
    before.origin.requestDigest,
    'adding the observed check does not replace its original work',
  );
  return { report, execution, attempt };
}

test('delivery rounds reserve exact predecessors without starting native or project work', async (t) => {
  const state = await setup(t),
    { root, request, first } = state;
  assert.equal(deliveryRoundPath(state.base, 1), state.base);
  assert.equal(deliveryRoundPath(state.base, 2), state.base + '/rounds/02');
  assert.throws(() => deliveryRoundPath(state.base, 4));
  const firstReport = await archiveWork(state, first),
    second = await appendDeliveryRound(root, request, first, firstReport);
  assert.equal(second.round, 2);
  assert.notEqual(second.operation, first.operation);
  assert.deepEqual(second.previous, {
    id: first.operation,
    digest: sha256(canonical({ request: firstReport.request, result: firstReport.result })),
  });
  const secondReport = await archiveWork(state, second),
    third = await appendDeliveryRound(root, request, second, secondReport);
  assert.equal(third.round, 3);
  assert.deepEqual(await readDeliveryRounds(root, request), [first, second, third]);
  await assert.rejects(appendDeliveryRound(root, request, first, firstReport), /predecessor/);
  const thirdReport = await archiveWork(state, third);
  await assert.rejects(
    appendDeliveryRound(root, request, third, thirdReport),
    /authorized predecessor/,
  );
  assert.deepEqual(
    (await readdir(join(root, state.base))).filter((name) => name.startsWith('round-')).sort(),
    ['round-02.json', 'round-03.json'],
  );
  await assert.rejects(readdir(join(root, state.base, 'rounds')), { code: 'ENOENT' });
  assert.equal(
    (await validateDeliveryProgressVerification(root, 'change', thirdReport)).state,
    'not-referenced',
  );
  await assert.rejects(readdir(join(root, '.clinx/review-operations')), { code: 'ENOENT' });
});

test('concurrent continuation reservation publishes only one exact successor', async (t) => {
  const state = await setup(t),
    report = await archiveWork(state, state.first),
    attempts = await Promise.allSettled([
      appendDeliveryRound(state.root, state.request, state.first, report),
      appendDeliveryRound(state.root, state.request, state.first, report),
    ]);
  assert.equal(attempts.filter((attempt) => attempt.status === 'fulfilled').length, 1);
  assert.equal(attempts.filter((attempt) => attempt.status === 'rejected').length, 1);
  const rounds = await readDeliveryRounds(state.root, state.request);
  assert.equal(rounds.length, 2);
  assert.equal(
    rounds[1].operation,
    attempts.find((attempt) => attempt.status === 'fulfilled').value.operation,
  );
  await assert.rejects(readdir(join(state.root, '.clinx/review-operations')), { code: 'ENOENT' });
});

test('legacy authorization, stopped reports and expired budgets cannot reserve another round', async (t) => {
  for (const kind of ['legacy', 'blocked', 'review', 'expired'])
    await t.test(kind, async (t) => {
      const state = await setup(t, { legacy: kind === 'legacy' });
      const report = await archiveWork(
        state,
        state.first,
        kind === 'blocked'
          ? {
              disposition: 'blocked',
              blockers: [
                {
                  kind: 'decision',
                  description: 'The business owner must choose an allowed retention period.',
                },
              ],
            }
          : kind === 'review'
            ? { disposition: 'review', remaining: [] }
            : {},
      );
      if (kind === 'expired') {
        state.request.expiresAt = new Date(Date.now() - 1).toISOString();
        await json(join(state.root, state.base, 'request.json'), state.request);
        state.first = (await readDeliveryRounds(state.root, state.request))[0];
      }
      await assert.rejects(appendDeliveryRound(state.root, state.request, state.first, report));
      await assert.rejects(readdir(join(state.root, state.base, 'rounds')), { code: 'ENOENT' });
    });
});

test('missing, changed or cross-root predecessor records cannot be silently recreated', async (t) => {
  const state = await setup(t),
    report = await archiveWork(state, state.first),
    second = await appendDeliveryRound(state.root, state.request, state.first, report),
    path = join(state.root, state.base, 'round-02.json'),
    saved = JSON.parse(await readFile(path, 'utf8'));
  for (const patch of [
    { delivery: randomUUID() },
    { operation: state.first.operation },
    { previousRoundDigest: '0'.repeat(64) },
    { previous: { ...saved.previous, digest: '0'.repeat(64) } },
    { progress: { ...saved.progress, progressDigest: '0'.repeat(64) } },
  ]) {
    await json(path, { ...saved, ...patch });
    await assert.rejects(readDeliveryRounds(state.root, state.request));
  }
  await json(path, saved);
  const original = join(
    state.root,
    '.clinx/browser-host-operations/change',
    report.operation,
    'output.json',
  );
  const originalBytes = await readFile(original, 'utf8');
  await put(original, '{}');
  await assert.rejects(readDeliveryRounds(state.root, state.request));
  await put(original, originalBytes);
  const secondReport = await archiveWork(state, second);
  await appendDeliveryRound(state.root, state.request, second, secondReport);
  await rm(path);
  await assert.rejects(readDeliveryRounds(state.root, state.request), /incomplete/);
  await assert.rejects(appendDeliveryRound(state.root, state.request, state.first, report));
  await assert.rejects(readFile(path), { code: 'ENOENT' });
  assert.equal(second.round, 2);
});

test('round identities are atomic files independent of prepared directories', async (t) => {
  const state = await setup(t),
    prepared = join(state.root, deliveryRoundPath(state.base, 2));
  await mkdir(prepared, { recursive: true });
  await json(join(prepared, 'prepared.json'), { reserved: 'preparation is not a round identity' });
  assert.deepEqual(await readDeliveryRounds(state.root, state.request), [state.first]);
  const report = await archiveWork(state, state.first),
    second = await appendDeliveryRound(state.root, state.request, state.first, report);
  assert.deepEqual(await readDeliveryRounds(state.root, state.request), [state.first, second]);
  const path = join(state.root, state.base, 'round-02.json'),
    saved = JSON.parse(await readFile(path, 'utf8'));
  await json(path, { ...saved, round: 4 });
  await assert.rejects(readDeliveryRounds(state.root, state.request));
  await json(path, saved);
  await rm(path);
  assert.deepEqual(
    await readDeliveryRounds(state.root, state.request),
    [state.first],
    'the manager must use durable delegation events to detect a lost final identity',
  );
});

test('exact local passing and failing check references are independently evaluated without executing another check', async (t) => {
  for (const failed of [false, true])
    await t.test(failed ? 'failed' : 'supported', async (t) => {
      const state = await setup(t, {
        config: (config) => {
          if (failed)
            config.checks[0].command = [
              process.execPath,
              '-e',
              'process.stdout.write(\'<testsuite tests="1"><testcase classname="C" name="works"><failure>Original failure</failure></testcase></testsuite>\');process.exit(1)',
            ];
        },
      });
      const { report } = await withVerification(state),
        before = await readdir(join(state.root, '.clinx/review-operations/change')),
        view = await validateDeliveryProgressVerification(state.root, 'change', report);
      assert.equal(view.state, failed ? 'failed' : 'supported');
      assert.equal(view.work.id, state.first.operation);
      const next = await appendDeliveryRound(state.root, state.request, state.first, report);
      assert.equal(next.round, 2);
      assert.deepEqual(
        await readdir(join(state.root, '.clinx/review-operations/change')),
        before,
        'validation did not run any command',
      );
      await put(
        join(state.root, 'src/input.txt'),
        'A later implementation legitimately changes source bytes.',
      );
      await assert.rejects(
        validateDeliveryProgressVerification(state.root, 'change', report),
        /stale|inconclusive/,
      );
      assert.equal(
        (await readDeliveryRounds(state.root, state.request)).length,
        2,
        'historical chain does not require an old check to remain currently applicable',
      );
    });
});

test('unknown, mismatched and malformed verification evidence cannot authorize an automatic repair', async (t) => {
  for (const kind of [
    'wrong-work',
    'wrong-request',
    'unknown',
    'zero',
    'malformed',
    'changed-artifact',
  ])
    await t.test(kind, async (t) => {
      const state = await setup(t, {
        config: (config) => {
          if (kind === 'zero' || kind === 'malformed')
            config.checks[0].command = [
              process.execPath,
              '-e',
              `process.stdout.write(${JSON.stringify(kind === 'zero' ? '<testsuite tests="0"/>' : '<broken')});process.exit(1)`,
            ];
        },
      });
      const { report, execution } = await withVerification(state);
      let selected = report;
      if (kind === 'wrong-work') {
        selected = await archiveWork(
          state,
          { ...state.first, operation: randomUUID() },
          { verification: report.report.verification },
        );
      } else if (kind === 'wrong-request') {
        selected = await archiveWork(state, state.first, {
          verification: { ...report.report.verification, requestDigest: '0'.repeat(64) },
        });
      } else if (kind === 'unknown') {
        const file = join(
          state.root,
          '.clinx/review-operations/change',
          execution.request.input.id,
          'result.json',
        );
        await json(file, { ...execution.result, state: 'unknown' });
      } else if (kind === 'changed-artifact') {
        const receipt = JSON.parse(await readFile(join(state.root, execution.receipt), 'utf8'));
        await put(
          join(state.root, '.clinx/runs', receipt.runId, receipt.checks[0].artifacts[0].path),
          'changed',
        );
      }
      await assert.rejects(validateDeliveryProgressVerification(state.root, 'change', selected));
      await assert.rejects(appendDeliveryRound(state.root, state.request, state.first, selected));
      await assert.rejects(readdir(join(state.root, state.base, 'rounds')), { code: 'ENOENT' });
    });
});
