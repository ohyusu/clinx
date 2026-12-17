import test from 'node:test';
import assert from 'node:assert/strict';
import fsPromises, { readFile, readdir, rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { repairFixture, until } from './feedback-repair-fixture.mjs';
import { cli, put } from './helpers.mjs';
import { deliveryDelegations } from '../dist/delivery-delegation.js';
import { canonical, sha256 } from '../dist/files.js';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { resolveResultFeedback, addResultFeedback } from '../dist/result-feedback.js';
const parse = async (file) => JSON.parse(await readFile(file, 'utf8'));
async function setup(t, onRound, editConfig) {
  const operations = [];
  const f = await repairFixture(t, {
    mode: 'design',
    editConfig,
    afterAcknowledgement: async ({ root, state }) => {
      if (state.starts === 1) return;
      const folder = join(root, '.clinx/browser-host-operations/change');
      let request;
      for (const id of await readdir(folder)) {
        try {
          await readFile(join(folder, id, 'result.json'));
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          request = await parse(join(folder, id, 'request.json'));
        }
      }
      assert.ok(request);
      operations.push(request);
      await until(async () => {
        try {
          return await readFile(join(folder, request.input.id, 'ack.json'));
        } catch {
          return null;
        }
      });
      const contract = await parse(join(root, 'clinx/tasks/change/contract.json')),
        auth = await parse(
          join(
            root,
            'clinx/tasks/change/revisions',
            contract.deliveryAuthorization.revision + '.json',
          ),
        ),
        report = {
          version: 1,
          kind: 'clinx-delivery-progress',
          taskId: 'change',
          delivery: auth.deliveryAuthorization.payload.input.deliveryId,
          operation: request.input.id,
          basisDigest: request.input.expectedDigest,
          disposition: 'continue',
          summary: 'Actual original engineering progress',
          remaining: ['Continue the original unfinished work'],
          blockers: [],
          ...(await onRound({ root, state, request, round: state.starts - 1 })),
        };
      state.current.ws.send(
        JSON.stringify({
          method: 'item/completed',
          params: {
            threadId: state.session,
            turnId: state.current.turn,
            item: {
              type: 'agentMessage',
              id: 'delivery-report-' + state.starts,
              phase: 'final_answer',
              text:
                'Actual engineering results\n\n```clinx-delivery-progress\n' +
                JSON.stringify(report) +
                '\n```',
            },
          },
        }),
      );
    },
  });
  execFileSync('git', ['init', '--quiet', f.root]);
  execFileSync('git', [
    '-C',
    f.root,
    'add',
    'src',
    'clinx.config.json',
    'clinx/tasks/change/contract.json',
  ]);
  execFileSync('git', [
    '-C',
    f.root,
    '-c',
    'user.name=Original Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '-qm',
    'Original delivery fixture',
  ]);
  const manager = deliveryDelegations(f.root, {
    turns: () => f.bridge,
    enabled: () => f.state.enabled,
    taskWrites: () => true,
  });
  t.after(() => manager.stop());
  const preview = await manager.prepare('change', {
    session: f.state.session,
    source: 'main',
    locale: 'zh-CN',
  });
  return { ...f, manager, preview, operations };
}
const final = async (f) => {
  // CodexSocket.call allows 15 seconds before reporting a native timeout.
  // A fixed 300 x 10ms polling count could fail before that failure path or
  // before the next real round was prepared. Allow its timeout and publication
  // to settle, but bound both inactivity and the whole multi-round observation.
  // Top-level deadlines separately reserve time for setup and cleanup.
  const started = performance.now(),
    stallMs = 16000,
    totalMs = 60000,
    nativeMethods = new Set(['thread/read', 'thread/resume', 'turn/start', 'turn/interrupt']),
    nativeEvents = new Set();
  let observed,
    signature,
    operation,
    progressedAt = started,
    nativeCursor = f.calls.length;
  try {
    for (;;) {
      observed = await f.manager.inspect('change', f.preview.delivery.input.id);
      const now = performance.now();
      if (now - started >= totalMs)
        throw new Error(
          `Delivery observation total watchdog exhausted after ${Math.round(now - started)}ms`,
        );
      if (
        !observed.ownerPresent &&
        ['awaiting-review', 'unknown', 'stopped', 'failed'].includes(observed.state)
      )
        return observed;
      const current = canonical({
        state: observed.state,
        rounds: observed.rounds,
        operation: observed.operation,
        nativeState: observed.nativeState,
        operationReady: observed.operationReady,
        pendingRequests: observed.pendingRequests,
      });
      let progressed = current !== signature;
      signature = current;
      if (operation !== observed.operation) {
        operation = observed.operation;
        nativeEvents.clear();
      }
      for (const call of f.calls.slice(nativeCursor)) {
        if (!nativeMethods.has(call.method)) continue;
        // Request IDs and repeated heartbeats are not progress. Count a native
        // method with distinct semantic input once per exact operation.
        const event = canonical({ method: call.method, params: call.params });
        if (!nativeEvents.has(event)) {
          nativeEvents.add(event);
          progressed = true;
        }
      }
      nativeCursor = f.calls.length;
      if (progressed) progressedAt = now;
      if (now - progressedAt >= stallMs)
        throw new Error(
          `Delivery observation watchdog exhausted: ${Math.round(now - started)}ms total, ${Math.round(now - progressedAt)}ms without progress`,
        );
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  } catch (error) {
    const path = join(
      f.root,
      '.clinx/delivery-delegations/change',
      f.preview.delivery.input.id,
      'events',
    );
    let journal;
    try {
      journal = await Promise.all(
        (await readdir(path)).sort().map((name) => parse(join(path, name))),
      );
    } catch (failure) {
      journal = { issue: String(failure) };
    }
    throw new Error(
      'Delivery did not reach an observed terminal state: ' +
        JSON.stringify({
          observed,
          journal,
          starts: f.state.starts,
          elapsedMs: Math.round(performance.now() - started),
          stalledMs: Math.round(performance.now() - progressedAt),
          recentMethods: f.calls.slice(-16).map((call) => call.method),
        }),
      { cause: error },
    );
  }
};

test(
  'one explicit delivery autonomously performs three linked engineering turns under one budget',
  { timeout: 90000 },
  async (t) => {
    const f = await setup(t, async ({ root, round }) => {
      await put(join(root, 'src/input.txt'), 'round-' + round);
      if (round === 1) {
        execFileSync('git', ['-C', root, 'add', 'src/input.txt']);
        execFileSync('git', [
          '-C',
          root,
          '-c',
          'user.name=Original Fixture',
          '-c',
          'user.email=fixture@example.invalid',
          'commit',
          '-qm',
          'First implementation',
        ]);
      }
      return round === 3 ? { disposition: 'review', remaining: [] } : {};
    });
    await f.manager.start('change', f.preview.delivery.input);
    const view = await final(f);
    assert.equal(view.state, 'awaiting-review', JSON.stringify(view));
    assert.equal(f.state.starts, 4);
    assert.equal(view.rounds.length, 3);
    assert.deepEqual(view.budget, { roundsUsed: 3, roundsLimit: 3, expiresAt: view.expiresAt });
    assert.equal(view.firstOperation, f.operations[0].input.id);
    assert.equal(view.operation, f.operations[2].input.id);
    assert.equal(await readFile(join(f.root, 'src/input.txt'), 'utf8'), 'round-3');
    for (let i = 1; i < 3; i++)
      assert.equal(f.operations[i].input.previous.id, f.operations[i - 1].input.id);
    const calls = f.calls.length;
    await f.manager.start('change', f.preview.delivery.input);
    const reopened = deliveryDelegations(f.root, {
      turns: () => f.bridge,
      enabled: () => false,
      taskWrites: () => false,
    });
    assert.equal((await reopened.inspect('change', view.id)).operation, view.operation);
    assert.equal(f.calls.length, calls, 'reading and duplicate starts never replay any round');
    await reopened.stop();
  },
);

test(
  'actual failed work checks lead to an automatic repair and preserve both attempts',
  { timeout: 90000 },
  async (t) => {
    const attempts = [];
    const f = await setup(
      t,
      async ({ root, request, round }) => {
        await put(join(root, 'src/input.txt'), round === 1 ? 'broken' : 'ready');
        const checked = cli(root, 'verify', 'change', '--run', '--work', request.input.id);
        attempts.push(checked);
        assert.equal(checked.status, round === 1 ? 1 : 0, JSON.stringify(checked));
        const execution = await parse(
          join(root, '.clinx/review-operations/change', checked.out.execution, 'request.json'),
        );
        return {
          disposition: round === 1 ? 'continue' : 'review',
          remaining: round === 1 ? ['Repair the known saved-selection failure'] : [],
          verification: {
            execution: checked.out.execution,
            requestDigest: sha256(canonical(execution)),
          },
        };
      },
      (c) => {
        c.checks[0].command = [
          process.execPath,
          '-e',
          `const ok=require('fs').readFileSync('src/input.txt','utf8')==='ready';process.stdout.write(ok?'<testsuite tests="1"><testcase classname="C" name="works"/></testsuite>':'<testsuite tests="1" failures="1"><testcase classname="C" name="works"><failure message="value missing"/></testcase></testsuite>');process.exit(ok?0:1)`,
        ];
      },
    );
    await f.manager.start('change', f.preview.delivery.input);
    const view = await final(f);
    assert.equal(view.state, 'awaiting-review', JSON.stringify(view));
    assert.equal(view.rounds.length, 2);
    assert.equal(f.state.starts, 3);
    assert.equal(attempts[0].out.verdict.decision, 'failed');
    assert.equal(attempts[1].out.verdict.decision, 'supported');
    assert.notEqual(attempts[0].out.execution, attempts[1].out.execution);
  },
);

test('delivery archives an actual preview, selects its exact observation and carries feedback back to the original work', async (t) => {
  // A real local HTTP consumer and real CLI/check/feedback path; the native
  // protocol is an original fixture, not an authenticated model or team trial.
  const server = createServer((_request, response) =>
    response.end('<h1>Original candidate A</h1>'),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const url = `http://127.0.0.1:${server.address().port}/`;
  let attached, reference;
  const f = await setup(
    t,
    async ({ root, request }) => {
      await put(join(root, 'src/input.txt'), 'delivered');
      const checked = cli(root, 'verify', 'change', '--run', '--work', request.input.id);
      assert.equal(checked.status, 0, JSON.stringify(checked));
      const execution = await parse(
        join(root, '.clinx/review-operations/change', checked.out.execution, 'request.json'),
      );
      const verification = {
        execution: checked.out.execution,
        requestDigest: sha256(canonical(execution)),
      };
      const body = await (await fetch(url)).text();
      assert.equal(body, '<h1>Original candidate A</h1>');
      await put(join(root, '.clinx/inbox/result.html'), body);
      await put(
        join(root, '.clinx/inbox/observation.json'),
        JSON.stringify({
          obligations: ['behavior'],
          observedAt: new Date().toISOString(),
          observer: 'Original HTTP fixture',
          method: 'tool',
          operation: {
            kind: 'check',
            id: verification.execution,
            requestDigest: verification.requestDigest,
          },
          target: {
            identity: 'Original HTTP candidate',
            revision: sha256(body),
            environment: 'isolated-loopback-fixture',
          },
          experience: { title: 'Original candidate A', url },
          outcome: 'pass',
          summary: 'The HTTP consumer read candidate A',
          artifacts: [
            {
              path: '.clinx/inbox/result.html',
              description: 'Actual HTTP response',
              expectedSha256: sha256(body),
            },
          ],
          limitations: ['HTTP fixture only, no model access, browser or business acceptance'],
        }),
      );
      attached = cli(
        root,
        'evidence',
        'attach',
        'change',
        '--file',
        join(root, '.clinx/inbox/observation.json'),
      );
      assert.equal(attached.status, 0, JSON.stringify(attached));
      reference = { id: attached.out.record.id, sha256: attached.out.recordSha256 };
      return {
        version: 2,
        disposition: 'review',
        remaining: [],
        verification,
        results: [reference],
      };
    },
    (config) => {
      config.checks[0].command = [
        process.execPath,
        '-e',
        "if(require('fs').readFileSync('src/input.txt','utf8')!=='delivered')process.exit(3);process.stdout.write('<testsuite tests=\"1\"><testcase classname=\"C\" name=\"works\"/></testsuite>')",
      ];
    },
  );
  await f.manager.start('change', f.preview.delivery.input);
  const view = await final(f);
  assert.equal(view.state, 'awaiting-review', JSON.stringify(view));
  assert.equal(view.resultsIssue, null);
  assert.equal(view.selectedResults.records.length, 1);
  assert.equal(view.selectedResults.operation, view.operation);
  assert.equal(view.selectedResults.progressDigest, view.progressDigest);
  assert.deepEqual(view.selectedResults.records[0].reference, reference);
  assert.equal(view.selectedResults.records[0].localBinding, 'matches');
  assert.equal(view.selectedResults.records[0].integrity, 'intact');
  assert.equal(view.selectedResults.records[0].observation.experience.url, url);
  assert.equal(view.selectedResults.businessAcceptance, 'not-evaluated');
  const summary = await f.manager.summary('change');
  assert.equal(
    summary.selectedResults,
    null,
    'overview reads do not repeatedly inspect result artifacts',
  );
  assert.equal(summary.resultsPendingInspection, true);
  const feedback = {
    id: randomUUID(),
    reportedAt: new Date().toISOString(),
    locale: 'en',
    actual: 'Fixture reviewer requests another empty-state check',
    origin: { kind: 'observation', ...reference },
  };
  const prepared = await resolveResultFeedback(f.root, 'change', feedback);
  assert.equal(prepared.original.id, view.operation);
  assert.equal(prepared.originalIssue, null);
  assert.deepEqual(prepared.report.references, [{ kind: 'observation', ...reference }]);
  await addResultFeedback(f.root, 'change', feedback);
  const before = f.state.starts;
  await f.manager.stop();
  const recovered = deliveryDelegations(f.root, {
    turns: () => f.bridge,
    enabled: () => false,
    taskWrites: () => false,
  });
  t.after(() => recovered.stop());
  const restored = await recovered.inspect('change', view.id);
  assert.deepEqual(restored.selectedResults.records[0].reference, reference);
  assert.equal(restored.selectedResults.operation, view.operation);
  assert.equal(f.state.starts, before, 'read-only result restoration cannot start another turn');
  await put(join(f.root, attached.out.path), JSON.stringify(attached.out.record));
  assert.equal(
    (await recovered.inspect('change', view.id)).selectedResults.records[0].observation,
    null,
  );
  await assert.rejects(
    resolveResultFeedback(f.root, 'change', feedback),
    /changed since inspection/,
  );
  assert.equal(f.state.starts, before);
});

test('an older single-turn mandate never gains automatic continuation', async (t) => {
  const f = await setup(t, async () => ({}));
  delete f.preview.delivery.input.policy;
  await f.manager.start('change', f.preview.delivery.input);
  const view = await final(f);
  assert.equal(view.state, 'awaiting-review');
  assert.equal(view.rounds.length, 1);
  assert.equal(f.state.starts, 2);
});

test('stopping after confirmed work retains a known stop only while its terminal receipt is intact', async (t) => {
  for (const reason of ['cancel', 'deadline', 'missing-result'])
    await t.test(reason, async (t) => {
      const f = await setup(t, async () => ({})),
        originalInspect = f.bridge.inspect,
        originalLstat = fsPromises.lstat,
        originalNow = Date.now;
      let armed = false,
        held = false,
        release;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      f.state.hold = true;
      f.bridge.inspect = async (...args) => {
        const work = await originalInspect(...args);
        if (f.operations[0]?.input.id === args[1] && work.state === 'completed') armed = true;
        return work;
      };
      fsPromises.lstat = async (file, ...args) => {
        const value = await originalLstat(file, ...args);
        if (
          armed &&
          !held &&
          file ===
            join(
              f.root,
              '.clinx/browser-host-operations/change',
              f.operations[0].input.id,
              'output.json',
            )
        ) {
          // The worker has observed completion and is reading progress, before
          // reserving or sending any successor. Other readers remain unblocked.
          held = true;
          await gate;
        }
        return value;
      };
      syncBuiltinESMExports();
      try {
        await f.manager.start('change', f.preview.delivery.input);
        const running = await until(async () => {
          const value = await f.manager.inspect('change', f.preview.delivery.input.id);
          return value.state === 'running' ? value : null;
        });
        // The fixture acknowledges the turn before asynchronously publishing its
        // report. Complete only after that report is visible; otherwise this
        // test races the missing-final-answer path instead of stopping between
        // confirmed progress and a successor reservation.
        await until(async () => {
          const work = await f.bridge.inspect('change', running.operation);
          return work.output?.messages.some(
            (message) => message.phase === 'final_answer' && !message.truncated,
          );
        });
        f.complete();
        await until(() => held);
        if (reason === 'deadline') Date.now = () => originalNow() + 21 * 60 * 1000;
        else {
          if (reason === 'missing-result')
            await rm(
              join(
                f.root,
                '.clinx/browser-host-operations/change',
                f.operations[0].input.id,
                'result.json',
              ),
            );
          await f.manager.cancel('change', running.id, { requestDigest: running.requestDigest });
        }
        release();
        const view = await final(f);
        assert.equal(
          view.state,
          reason === 'missing-result' ? 'unknown' : 'stopped',
          JSON.stringify(view),
        );
        assert.equal(view.rounds.length, 1, 'no successor was reserved');
        assert.equal(
          f.state.starts,
          2,
          'only the seed and the completed authorized turn were sent',
        );
        assert.equal(f.calls.filter((call) => call.method === 'turn/interrupt').length, 0);
        const starts = f.state.starts;
        await f.manager.start('change', f.preview.delivery.input);
        assert.equal(
          f.state.starts,
          starts,
          'recovery never replays the completed or uncertain work',
        );
      } finally {
        release();
        fsPromises.lstat = originalLstat;
        Date.now = originalNow;
        syncBuiltinESMExports();
        await f.manager.stop();
      }
    });
});

test('losing a child request never erases a send attempt, including before the running journal is saved', async (t) => {
  for (const stage of ['before-send', 'running', 'lost-running-journal'])
    await t.test(stage, async (t) => {
      const f = await setup(t, async () => ({})),
        originalLink = fsPromises.link,
        base = join(f.root, '.clinx/delivery-delegations/change', f.preview.delivery.input.id),
        heldPath = join(base, stage === 'before-send' ? 'prepared.json' : 'events/003.json');
      let held = false,
        release;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      f.state.hold = true;
      fsPromises.link = async (from, to) => {
        if (stage !== 'running' && to === heldPath && !held) {
          held = true;
          await gate;
          if (stage === 'lost-running-journal')
            throw Object.assign(new Error('Original fixture journal publication failure'), {
              code: 'EIO',
            });
        }
        return originalLink(from, to);
      };
      syncBuiltinESMExports();
      try {
        await f.manager.start('change', f.preview.delivery.input);
        const selected = await until(async () => {
          const value = await f.manager.inspect('change', f.preview.delivery.input.id);
          return (stage === 'running' ? value.state === 'running' : held) ? value : null;
        });
        if (stage !== 'before-send') {
          assert.equal(f.state.starts, 2, 'the native host has received the authorized turn');
          await rm(
            join(
              f.root,
              '.clinx/browser-host-operations/change',
              selected.operation,
              'request.json',
            ),
          );
        } else
          assert.equal(f.state.starts, 1, 'only the seed was sent before the held preparation');
        await f.manager.cancel('change', selected.id, { requestDigest: selected.requestDigest });
        release();
        const view = await final(f);
        assert.equal(
          view.state,
          stage === 'before-send' ? 'stopped' : 'unknown',
          JSON.stringify(view),
        );
        assert.equal(view.rounds.length, 1);
        assert.equal(f.state.starts, stage === 'before-send' ? 1 : 2);
        assert.equal(f.calls.filter((call) => call.method === 'turn/interrupt').length, 0);
        if (stage === 'lost-running-journal') {
          const events = await Promise.all(
            (await readdir(join(base, 'events'))).map((name) => parse(join(base, 'events', name))),
          );
          assert.ok(
            !events.some((event) => event.state === 'running'),
            'the uncertain send is retained without a running journal entry',
          );
        }
        const starts = f.state.starts;
        await f.manager.start('change', f.preview.delivery.input);
        assert.equal(f.state.starts, starts, 'reopening never resubmits missing or refused work');
      } finally {
        release();
        fsPromises.link = originalLink;
        syncBuiltinESMExports();
        await f.manager.stop();
      }
    });
});

test('known business blockers allow independent work while unknown effects stop continuation', async (t) => {
  for (const kind of ['decision', 'unknown'])
    await t.test(kind, async (t) => {
      const f = await setup(t, async ({ round }) =>
        round === 1
          ? {
              disposition: kind === 'unknown' ? 'blocked' : 'continue',
              blockers: [{ kind, description: 'Original unresolved boundary' }],
              ...(kind === 'decision' ? { independent: true } : {}),
            }
          : { disposition: 'review', remaining: [] },
      );
      await f.manager.start('change', f.preview.delivery.input);
      const view = await final(f);
      assert.equal(view.state, 'awaiting-review');
      assert.equal(view.rounds.length, kind === 'decision' ? 2 : 1);
    });
});

test('round limit retains unfinished work and a lost second acknowledgement is never replayed', async (t) => {
  for (const lost of [false, true])
    await t.test(lost ? 'lost acknowledgement' : 'round limit', async (t) => {
      let lastRoundObserved;
      const lastRound = new Promise((resolve) => {
        lastRoundObserved = resolve;
      });
      const f = await setup(t, async ({ state, round }) => {
        if (lost && round === 1) state.lost = true;
        if (round === 3) lastRoundObserved();
        return {};
      });
      await f.manager.start('change', f.preview.delivery.input);
      if (!lost) {
        // Observe the real third native reply before waiting for its terminal
        // journal. A fixed number of full archive reads across all three rounds
        // measures reader/CPU speed, not whether the round limit was enforced.
        // Allow concurrent test processes to finish three real reply/archive cycles;
        // this observation deadline is not a production delivery timeout.
        let deadline;
        try {
          await Promise.race([
            lastRound,
            new Promise((_, reject) => {
              deadline = setTimeout(
                () => reject(new Error('The third native reply was not observed')),
                60000,
              );
            }),
          ]);
        } finally {
          clearTimeout(deadline);
        }
      }
      const view = await final(f);
      assert.equal(view.state, lost ? 'unknown' : 'awaiting-review', JSON.stringify(view));
      assert.equal(f.state.starts, lost ? 3 : 4);
      const calls = f.calls.length;
      await f.manager.start('change', f.preview.delivery.input);
      assert.equal(f.calls.length, calls);
      if (!lost) assert.match(view.message, /limit.*unfinished/);
    });
});

test(
  'a branch switch, unreadable checkout or permission change after the first round prevents another native dispatch',
  { timeout: 180000 },
  async (t) => {
    for (const change of ['branch', 'checkout-unavailable', 'policy'])
      await t.test(change, { timeout: 90000 }, async (t) => {
        const f = await setup(t, async ({ root, state, round }) => {
          if (round === 1) {
            if (change === 'branch')
              execFileSync('git', ['-C', root, 'checkout', '-qb', 'other-work']);
            else if (change === 'checkout-unavailable')
              await fsPromises.rename(join(root, '.git'), join(root, '.git-retained'));
            else state.sandbox = { type: 'readOnly' };
          }
          return {};
        });
        await f.manager.start('change', f.preview.delivery.input);
        const view = await final(f);
        assert.equal(view.state, 'failed', JSON.stringify(view));
        assert.equal(
          f.state.starts,
          2,
          'the initial fixture and one authorized engineering turn only',
        );
        assert.match(view.message, /no delivery turn was sent/);
        assert.match(
          view.message,
          change === 'branch'
            ? /Native checkout identity changed/
            : change === 'checkout-unavailable'
              ? /Current checkout metadata unavailable \(repository-unreadable\)/
              : /Native execution policy changed/,
        );
      });
  },
);
