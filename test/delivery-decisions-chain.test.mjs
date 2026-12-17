import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs, { readFile, readdir } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { repairFixture, until } from './feedback-repair-fixture.mjs';
import { json, put } from './helpers.mjs';
import { startReview } from '../dist/review.js';
import { sha256 } from '../dist/files.js';

const parse = async (path) => JSON.parse(await readFile(path, 'utf8'));
const questions = [
  {
    id: 'retention',
    question: 'How should the original selection survive reopening?',
    impact: 'Determines whether the selected value persists.',
    options: [
      { id: 'retain', label: 'Retain it', tradeoff: 'A later visit restores the selection.' },
      { id: 'clear', label: 'Clear it', tradeoff: 'A later visit begins without a selection.' },
    ],
  },
  {
    id: 'limit',
    question: 'How many original selections should remain available?',
    impact: 'Determines the bounded retention count.',
    input: { kind: 'number', label: 'Retained selections', minimum: 1, maximum: 5, integer: true },
  },
];

// Original protocol fixture: each round edits a declared source before emitting
// its final question. Both answers cross the actual HTTP boundary. This checks
// orchestration and archived facts, not model quality or business acceptance.
async function setup(t) {
  const cleanups = [],
    operations = [];
  let server, callbackError;
  t.after(async () => {
    await server?.stop();
    for (const cleanup of cleanups.reverse()) await cleanup();
  });
  const f = await repairFixture(
    { after: (cleanup) => cleanups.push(cleanup) },
    {
      mode: 'design',
      async afterAcknowledgement({ root, state }) {
        if (state.starts === 1) return;
        try {
          const round = state.starts - 1,
            folder = join(root, '.clinx/browser-host-operations/change'),
            pending = [];
          assert.ok(round <= 3, 'Never exceed the original delivery budget');
          for (const id of await readdir(folder)) {
            try {
              await readFile(join(folder, id, 'result.json'));
            } catch (error) {
              if (error.code !== 'ENOENT') throw error;
              pending.push(await parse(join(folder, id, 'request.json')));
            }
          }
          assert.equal(pending.length, 1);
          const request = pending[0];
          operations.push(request);
          await until(async () => {
            try {
              return await readFile(join(folder, request.input.id, 'ack.json'));
            } catch (error) {
              if (error.code !== 'ENOENT') throw error;
              return null;
            }
          });
          const task = await parse(join(root, 'clinx/tasks/change/contract.json')),
            consent = await parse(
              join(
                root,
                'clinx/tasks/change/revisions',
                task.deliveryAuthorization.revision + '.json',
              ),
            );
          assert.equal(task.decisions.length, round - 1);
          await put(
            join(root, 'src/input.txt'),
            'Original authorized implementation round ' + round,
          );
          const question = questions[round - 1],
            report = {
              version: 2,
              kind: 'clinx-delivery-progress',
              taskId: 'change',
              delivery: consent.deliveryAuthorization.payload.input.deliveryId,
              operation: request.input.id,
              basisDigest: request.input.expectedDigest,
              disposition: question ? 'blocked' : 'review',
              summary: question ? question.question : 'Both explicit business answers are applied.',
              remaining: question
                ? ['Apply the explicit answer and inspect the resulting behavior.']
                : [],
              blockers: question
                ? [
                    {
                      kind: 'decision',
                      description: question.impact,
                      decision: {
                        ...question,
                        citations: [
                          {
                            source: 'main',
                            path: 'src/input.txt',
                            sha256: sha256(await readFile(join(root, 'src/input.txt'))),
                          },
                        ],
                      },
                    },
                  ]
                : [],
            };
          state.current.ws.send(
            JSON.stringify({
              method: 'item/completed',
              params: {
                threadId: state.session,
                turnId: state.current.turn,
                item: {
                  type: 'agentMessage',
                  id: 'original-chain-final-' + round,
                  phase: 'final_answer',
                  text: '```clinx-delivery-progress\n' + JSON.stringify(report) + '\n```',
                },
              },
            }),
          );
        } catch (error) {
          callbackError = error;
        }
      },
    },
  );
  const task = await parse(f.contractPath),
    material = join(f.root, 'clinx/tasks/change/PRD.md');
  await put(material, 'Original requirement: retain the selected value for the chosen duration.');
  Object.assign(task, {
    sources: ['main'],
    decisions: [],
    context: [{ path: 'clinx/tasks/change/PRD.md', why: 'Original business requirement' }],
    authority: ['Local original implementation only; no deployment.'],
    nonGoals: ['No unrelated migrations.'],
  });
  await json(f.contractPath, task);
  const git = (...args) =>
    execFileSync('git', ['-C', f.root, '-c', 'core.hooksPath=/dev/null', ...args]);
  git('init', '--quiet');
  git('add', 'src', 'clinx.config.json', 'clinx/tasks/change');
  git(
    '-c',
    'user.name=Original Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '-qm',
    'Original answer chain fixture',
  );
  server = await startReview(f.root, 'change', {
    allowHostTurns: true,
    allowTaskWrites: true,
    codexSocket: f.socket,
  });
  const url = new URL(server.url),
    apiBase =
      (url.pathname.startsWith('/tasks/') ? url.origin + '/tasks/change' : url.origin) +
      '/api/deliveries';
  async function call(suffix, input) {
    const response = await fetch(apiBase + suffix, {
      method: input === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token'),
        Origin: url.origin,
        'Content-Type': 'application/json',
      },
      ...(input === undefined ? {} : { body: JSON.stringify(input) }),
    });
    return { status: response.status, data: await response.json() };
  }
  const preview = await call('/preview', {
    session: f.state.session,
    source: 'main',
    locale: 'en',
  });
  assert.equal(preview.status, 200, JSON.stringify(preview));
  const start = await call('', preview.data.delivery.input);
  assert.equal(start.status, 202, JSON.stringify(start));
  const id = start.data.id;
  async function waitState(expected, round) {
    return until(async () => {
      assert.ifError(callbackError);
      const view = await call('/' + id);
      assert.equal(view.status, 200, JSON.stringify(view));
      if (['failed', 'stopped', 'unknown'].includes(view.data.state))
        assert.fail(JSON.stringify(view));
      return view.data.state === expected && view.data.rounds.length === round ? view.data : null;
    });
  }
  async function pending(generation) {
    const view = await waitState('awaiting-decision', generation),
      read = await call('/' + id + '/decisions');
    assert.equal(read.status, 200, JSON.stringify(read));
    assert.equal(read.data.state, 'ready', JSON.stringify(read));
    assert.equal(read.data.operation, operations[generation - 1].input.id);
    assert.equal(read.data.questions[0].id, questions[generation - 1].id);
    const input = {
      version: 1,
      id: randomUUID(),
      delivery: id,
      requestDigest: read.data.requestDigest,
      operation: read.data.operation,
      progressDigest: read.data.progressDigest,
      expectedBasisDigest: read.data.basisDigest,
      expectedConfigDigest: read.data.configDigest,
      expectedContractDigest: read.data.contractDigest,
      choices: [
        generation === 1
          ? { questionId: 'retention', option: 'retain' }
          : { questionId: 'limit', value: 3 },
      ],
    };
    return { view, input };
  }
  const answer = (input) => call('/' + id + '/decisions', input);
  return { ...f, operations, material, id, call, waitState, pending, answer };
}

test(
  'two HTTP answer generations survive intervening authorized source edits and preserve their original history',
  { timeout: 30000 },
  async (t) => {
    const f = await setup(t),
      first = await f.pending(1),
      firstOutputPath = join(
        f.root,
        '.clinx/browser-host-operations/change',
        first.input.operation,
        'output.json',
      ),
      firstOutput = await readFile(firstOutputPath),
      firstAnswer = await f.answer(first.input);
    assert.equal(firstAnswer.status, 200, JSON.stringify(firstAnswer));
    assert.equal(firstAnswer.data.continuation.state, 'continued', JSON.stringify(firstAnswer));
    const second = await f.pending(2);
    assert.equal(
      await readFile(join(f.root, 'src/input.txt'), 'utf8'),
      'Original authorized implementation round 2',
    );
    const historicFirst = await f.call('/' + f.id + '/decisions?submission=' + first.input.id);
    assert.equal(historicFirst.data.state, 'saved', JSON.stringify(historicFirst));
    assert.deepEqual(historicFirst.data.input, first.input);
    const secondAnswer = await f.answer(second.input);
    assert.equal(secondAnswer.status, 200, JSON.stringify(secondAnswer));
    assert.equal(secondAnswer.data.saved, true);
    assert.equal(secondAnswer.data.continuation.state, 'continued', JSON.stringify(secondAnswer));
    const completed = await f.waitState('awaiting-review', 3);
    assert.equal(completed.requestDigest, first.view.requestDigest);
    assert.equal(completed.expiresAt, first.view.expiresAt);
    assert.equal(completed.budget.roundsUsed, 3);
    assert.equal(f.state.starts, 4);
    assert.equal(
      await readFile(join(f.root, 'src/input.txt'), 'utf8'),
      'Original authorized implementation round 3',
    );
    assert.deepEqual(await readFile(firstOutputPath), firstOutput);
    assert.equal((await parse(f.contractPath)).decisions.length, 2);
    for (const [index, input] of [first.input, second.input].entries()) {
      const saved = await f.call('/' + f.id + '/decisions?submission=' + input.id);
      assert.equal(saved.data.state, 'saved', JSON.stringify(saved));
      assert.deepEqual(saved.data.input, input);
      assert.equal(f.operations[index + 1].input.previous.id, f.operations[index].input.id);
    }
  },
);

test(
  'second-generation answers cannot absorb scope, configuration or original material changes',
  { timeout: 60000 },
  async (t) => {
    for (const changed of ['scope', 'config', 'material'])
      await t.test(changed, async (t) => {
        const f = await setup(t),
          first = await f.pending(1);
        assert.equal((await f.answer(first.input)).data.continuation.state, 'continued');
        const second = await f.pending(2);
        if (changed === 'scope') {
          const task = await parse(f.contractPath);
          task.scope.push('An unrelated new feature');
          await json(f.contractPath, task);
        } else if (changed === 'config') {
          const config = await parse(join(f.root, 'clinx.config.json'));
          config.name = 'Different workspace configuration';
          await json(join(f.root, 'clinx.config.json'), config);
        } else await put(f.material, 'Changed original business requirement');
        const before = await readFile(f.contractPath),
          rejected = await f.answer(second.input);
        assert.ok(rejected.status >= 400, JSON.stringify(rejected));
        assert.deepEqual(await readFile(f.contractPath), before);
        assert.equal((await parse(f.contractPath)).decisions.length, 1);
        assert.equal(f.state.starts, 3, 'No third engineering round may be sent');
        const savedFirst = await f.call('/' + f.id + '/decisions?submission=' + first.input.id);
        assert.equal(savedFirst.data.state, 'saved', JSON.stringify(savedFirst));
      });
  },
);

test(
  'a committed second answer remains saved when a concurrent source edit blocks its first successor',
  { timeout: 30000 },
  async (t) => {
    const f = await setup(t),
      first = await f.pending(1);
    assert.equal((await f.answer(first.input)).data.continuation.state, 'continued');
    const second = await f.pending(2),
      originalRename = fs.rename;
    let changed = false;
    fs.rename = async (from, to) => {
      const result = await originalRename(from, to);
      if (to === f.contractPath && !changed) {
        changed = true;
        await put(
          join(f.root, 'src/input.txt'),
          'Concurrent source change after the explicit answer commit',
        );
      }
      return result;
    };
    syncBuiltinESMExports();
    let saved;
    try {
      saved = await f.answer(second.input);
    } finally {
      fs.rename = originalRename;
      syncBuiltinESMExports();
    }
    assert.equal(changed, true);
    assert.equal(saved.status, 200, JSON.stringify(saved));
    assert.equal(saved.data.saved, true, JSON.stringify(saved));
    assert.equal(saved.data.continuation.state, 'blocked', JSON.stringify(saved));
    assert.equal((await parse(f.contractPath)).decisions.length, 2);
    const recovered = await f.call('/' + f.id + '/decisions?submission=' + second.input.id);
    assert.equal(recovered.data.state, 'saved', JSON.stringify(recovered));
    assert.deepEqual(recovered.data.input, second.input);
    assert.equal(
      f.state.starts,
      3,
      'Saved answers do not bypass the changed first-successor basis',
    );
  },
);
