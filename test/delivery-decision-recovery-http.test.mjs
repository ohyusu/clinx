import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { repairFixture, until } from './feedback-repair-fixture.mjs';
import { json, put } from './helpers.mjs';

async function launchReview(root, socket, now) {
  const child = fork(
    new URL('./fixtures/delivery-decision-recovery-child.mjs', import.meta.url),
    [root, socket],
    {
      execArgv: [],
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: {
        ...process.env,
        ...(now === undefined ? {} : { CLINX_RECOVERY_TEST_NOW: String(now) }),
      },
    },
  );
  let errors = '';
  child.stderr.on('data', (bytes) => {
    errors = (errors + bytes).slice(-16384);
  });
  child.stdout.resume();
  const ready = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error('Review child did not start: ' + errors));
    }, 10000);
    const cleanup = () => {
      clearTimeout(timeout);
      child.off('message', message);
      child.off('error', error);
      child.off('exit', exit);
    };
    const message = (value) => {
      cleanup();
      resolve(value);
    };
    const error = (cause) => {
      cleanup();
      reject(cause);
    };
    const exit = (code, signal) => {
      cleanup();
      reject(new Error(`Review child exited ${code}/${signal}: ${errors}`));
    };
    child.on('message', message);
    child.on('error', error);
    child.on('exit', exit);
  });
  async function end(crash) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    const fallback = setTimeout(() => child.kill('SIGKILL'), 5000);
    try {
      if (crash) child.kill('SIGKILL');
      else child.send({ type: 'stop' });
      const [code, signal] = await exited;
      if (crash) assert.equal(signal, 'SIGKILL', 'the owner was actually terminated');
      else assert.equal(code, 0, `review cleanup failed (${signal}): ${errors}`);
    } finally {
      clearTimeout(fallback);
    }
  }
  try {
    const message = await ready;
    assert.equal(typeof message.url, 'string');
    return { url: message.url, stop: () => end(false), crash: () => end(true) };
  } catch (error) {
    await end(true);
    throw error;
  }
}

const parse = async (file) => JSON.parse(await readFile(file, 'utf8'));

function phaseDiagnostic(t, label) {
  const started = performance.now(),
    events = [];
  let omitted = 0,
    lastView,
    lastBeforeCleanup;
  const trace = (phase, details = {}) => {
    if (phase === 'cleanup:start' && !lastBeforeCleanup) lastBeforeCleanup = events.at(-1);
    if (phase === 'delivery:state') lastView = details;
    events.push({ elapsedMs: Math.round(performance.now() - started), phase, ...details });
    if (events.length > 64) {
      events.splice(16, 1);
      omitted++;
    }
  };
  t.after(() =>
    t.diagnostic(
      'DELIVERY_PHASE ' +
        JSON.stringify({
          label,
          elapsedMs: Math.round(performance.now() - started),
          aborted: t.signal.aborted,
          lastView,
          lastBeforeCleanup,
          omitted,
          events,
        }),
    ),
  );
  return trace;
}
const question = {
  id: 'retention',
  question: 'How long should an original saved selection remain available?',
  impact: 'The answer determines the selection expiry behavior.',
  citations: [],
  options: [
    {
      id: 'session',
      label: 'For this session',
      tradeoff: 'A later visit begins without a saved value.',
    },
    {
      id: 'persistent',
      label: 'Until explicitly removed',
      tradeoff: 'A later visit restores the value.',
    },
  ],
  recommendation: {
    option: 'persistent',
    reason: 'The original requirement asks for restoring a saved selection.',
  },
};

// Every dispatch is a real local socket message and every user action crosses
// the HTTP authorization and routing boundary. The protocol fixture performs no
// model call or business command; a real temporary Git repository binds rounds.
async function setup(t, options = {}) {
  const trace = options.diagnostic ?? (() => {});
  trace('setup:start');
  const cleanups = [],
    operations = [];
  let review;
  t.after(async () => {
    trace('cleanup:start');
    await review?.stop();
    trace('cleanup:review-stopped');
    for (const cleanup of cleanups.reverse()) await cleanup();
    trace('cleanup:complete');
  });
  const f = await repairFixture(
    { after: (cleanup) => cleanups.push(cleanup) },
    {
      mode: 'design',
      afterAcknowledgement: async ({ root, state }) => {
        trace('native:acknowledged', { starts: state.starts });
        if (state.starts === 1) return;
        const folder = join(root, '.clinx/browser-host-operations/change');
        const pending = [];
        for (const id of await readdir(folder)) {
          try {
            await readFile(join(folder, id, 'result.json'));
          } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            pending.push(await parse(join(folder, id, 'request.json')));
          }
        }
        assert.equal(pending.length, 1, 'one exact native request is outstanding');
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
        const contract = await parse(join(root, 'clinx/tasks/change/contract.json')),
          authorization = await parse(
            join(
              root,
              'clinx/tasks/change/revisions',
              contract.deliveryAuthorization.revision + '.json',
            ),
          ),
          first = state.starts === 2,
          report = {
            version: 2,
            kind: 'clinx-delivery-progress',
            taskId: 'change',
            delivery: authorization.deliveryAuthorization.payload.input.deliveryId,
            operation: request.input.id,
            basisDigest: request.input.expectedDigest,
            disposition: first ? 'blocked' : 'review',
            summary: first
              ? 'The original retention choice needs a business answer.'
              : 'The selected retention behavior is ready for review.',
            remaining: first ? ['Implement the explicitly selected retention behavior.'] : [],
            blockers: first
              ? [
                  {
                    kind: 'decision',
                    description: 'Choose the retention behavior.',
                    decision: question,
                  },
                  ...(options.blocker
                    ? [
                        {
                          kind: options.blocker,
                          description: 'An independent unresolved engineering constraint remains.',
                        },
                      ]
                    : []),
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
                id: 'original-delivery-report-' + state.starts,
                phase: 'final_answer',
                text:
                  'Original engineering progress\n\n```clinx-delivery-progress\n' +
                  JSON.stringify(report) +
                  '\n```',
              },
            },
          }),
        );
      },
    },
  );
  trace('setup:seed-complete', { starts: f.state.starts });
  const contract = await parse(f.contractPath);
  contract.intake = {
    text: 'Original PRD: restore the saved selection when returning.',
    state: 'needs-review',
  };
  contract.authority = ['Do not deploy or change credentials.'];
  contract.nonGoals = ['Do not migrate existing data.'];
  contract.sources = ['main'];
  contract.decisions = [
    { question: 'Preserve existing values?', choice: 'Yes', basis: 'Original user instruction.' },
  ];
  await json(f.contractPath, contract);
  trace('setup:git-init');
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
    'Original delivery decision fixture',
  ]);
  trace('setup:git-committed');
  trace('setup:review-start');
  review = await launchReview(f.root, f.socket);
  trace('setup:review-ready');
  let url = new URL(review.url),
    token = new URLSearchParams(url.hash.slice(1)).get('token'),
    apiBase =
      (url.pathname.startsWith('/tasks/') ? url.origin + '/tasks/change' : url.origin) +
      '/api/deliveries';
  async function raw(suffix, value, origin = true) {
    trace('http:send', { suffix, method: value === undefined ? 'GET' : 'POST' });
    const response = await fetch(apiBase + suffix, {
      method: value === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        ...(value === undefined
          ? {}
          : { 'Content-Type': 'application/json', ...(origin ? { Origin: url.origin } : {}) }),
      },
      ...(value === undefined ? {} : { body: JSON.stringify(value) }),
    });
    trace('http:response', { suffix, status: response.status });
    return response;
  }
  async function call(suffix, value, origin = true) {
    const response = await raw(suffix, value, origin);
    const data = await response.json();
    trace('http:body', { suffix, status: response.status, state: data?.state, issue: data?.issue });
    return { status: response.status, data };
  }
  const prepared = await call('/preview', {
    session: f.state.session,
    source: 'main',
    locale: 'zh-CN',
  });
  assert.equal(prepared.status, 200, JSON.stringify(prepared.data));
  const started = await call('', prepared.data.delivery.input);
  assert.equal(started.status, 202, JSON.stringify(started.data));
  const id = started.data.id;
  async function waitState(...states) {
    return until(async () => {
      const view = await call('/' + id);
      assert.equal(view.status, 200, JSON.stringify(view.data));
      trace('delivery:state', {
        state: view.data.state,
        nativeState: view.data.nativeState,
        ownerPresent: view.data.ownerPresent,
        advancing: view.data.advancing,
        rounds: view.data.rounds?.length,
        issue: view.data.issue,
      });
      return states.includes(view.data.state) ? view.data : null;
    });
  }
  async function restart(now) {
    trace('review:crash-start');
    await review.crash();
    trace('review:crashed');
    review = await launchReview(f.root, f.socket, now);
    trace('review:restarted');
    url = new URL(review.url);
    token = new URLSearchParams(url.hash.slice(1)).get('token');
    apiBase =
      (url.pathname.startsWith('/tasks/') ? url.origin + '/tasks/change' : url.origin) +
      '/api/deliveries';
  }
  return { ...f, operations, raw, call, id, waitState, restart };
}

async function pending(f, state = 'awaiting-decision') {
  const delivery = await f.waitState(state);
  const read = await f.call('/' + f.id + '/decisions');
  assert.equal(read.status, 200, JSON.stringify(read.data));
  assert.equal(read.data.state, 'ready', JSON.stringify(read.data));
  assert.deepEqual(read.data.questions, [question]);
  assert.equal(read.data.delivery, f.id);
  assert.equal(read.data.operation, f.operations[0].input.id);
  const input = {
    version: 1,
    id: randomUUID(),
    delivery: f.id,
    requestDigest: read.data.requestDigest,
    operation: read.data.operation,
    progressDigest: read.data.progressDigest,
    expectedBasisDigest: read.data.basisDigest,
    expectedConfigDigest: read.data.configDigest,
    expectedContractDigest: read.data.contractDigest,
    choices: [{ questionId: question.id, option: 'persistent' }],
  };
  return { delivery, read, input };
}

const deliveryPath = (f, name = 'request.json') =>
  join(f.root, '.clinx/delivery-delegations/change', f.id, name);
const operationPath = (f, operation, name) =>
  join(f.root, '.clinx/browser-host-operations/change', operation, name);
const answerPath = (f, input, name) =>
  join(f.root, '.clinx/delivery-delegations/change', f.id, 'decisions/answers', input.id, name);

async function exactSelection(f, delivery) {
  const operation = await f.bridge.inspect('change', delivery.operation);
  assert.equal(operation.state, 'completed');
  assert.ok(operation.continuationBasis);
  return {
    delivery: f.id,
    requestDigest: delivery.requestDigest,
    operation: delivery.operation,
    digest: operation.continuationBasis.digest,
  };
}

function savedResolution(input, saved) {
  return {
    state: 'saved',
    operation: input.operation,
    progressDigest: input.progressDigest,
    basisDigest: input.expectedBasisDigest,
    reference: saved.reference,
    current: true,
    issue: null,
  };
}

async function saveAnswer(f, input) {
  const saved = await f.call('/' + f.id + '/decisions', input);
  assert.equal(saved.status, 200, JSON.stringify(saved));
  assert.equal(saved.data.saved, true);
  return saved.data;
}

async function savedView(f, input, saved, selection) {
  const response = await f.call('/' + f.id);
  assert.equal(response.status, 200, JSON.stringify(response));
  const view = response.data;
  assert.equal(view.ownerPresent, false);
  assert.equal(view.advancing, false);
  assert.deepEqual(view.decisionResolution, savedResolution(input, saved));
  assert.deepEqual(view.continuation, selection);
  return view;
}

async function prepareSuccessor(f, selection, input) {
  const response = await f.call('/preview', { continuation: selection });
  assert.equal(response.status, 200, JSON.stringify(response));
  const prepared = response.data;
  assert.notEqual(prepared.delivery.input.id, f.id);
  assert.deepEqual(prepared.input.previous, {
    id: selection.operation,
    digest: selection.digest,
  });
  assert.deepEqual(prepared.delivery.input.continuation, selection);
  assert.equal(prepared.input.session, f.state.session);
  assert.equal(prepared.input.source, 'main');
  assert.equal(prepared.input.locale, 'zh-CN');
  assert.equal(prepared.input.allowLoad, undefined, 'new attachment permission is not inferred');
  assert.equal(prepared.delivery.durationMs, 20 * 60 * 1000);
  assert.equal(prepared.delivery.input.policy.maxRounds, 3);
  assert.equal(prepared.delivery.candidate.decisions.at(-1).choice, 'Until explicitly removed');
  assert.ok(prepared.delivery.candidate.decisions.at(-1).basis.includes(input.id));
  return prepared;
}

// The owner really dies while waiting; restarting reads its existing journals.
// Neither a rewritten event nor a second live manager simulates this boundary.
test(
  "HTTP recovery carries an offline owner's saved answer into one explicitly authorized new delivery",
  { timeout: 30000 },
  async (t) => {
    const f = await setup(t),
      { input, delivery } = await pending(f),
      oldRequest = await readFile(deliveryPath(f)),
      oldContract = await parse(f.contractPath),
      oldAuthorization = oldContract.deliveryAuthorization,
      starts = f.state.starts,
      selection = await exactSelection(f, delivery);
    await f.restart();

    await t.test('an unanswered question is not a continuation', async () => {
      const view = await f.call('/' + f.id);
      assert.equal(view.status, 200, JSON.stringify(view));
      assert.equal(view.data.state, 'awaiting-decision');
      assert.equal(view.data.ownerPresent, false);
      assert.equal(view.data.continuation, null);
      assert.notEqual(view.data.decisionResolution?.state, 'saved');
      const preview = await f.call('/preview', { continuation: selection });
      assert.ok(preview.status >= 400, JSON.stringify(preview));
      assert.equal(f.state.starts, starts);
    });

    const saved = await saveAnswer(f, input);
    assert.equal(saved.continuation.state, 'not-active');
    const view = await savedView(f, input, saved, selection);
    assert.equal(view.state, 'awaiting-decision', 'reading does not rewrite the original event');
    assert.equal(view.expiresAt, delivery.expiresAt);
    assert.deepEqual(view.budget, delivery.budget);
    const afterSave = await parse(f.contractPath);
    assert.deepEqual(afterSave.deliveryAuthorization, oldAuthorization);
    assert.deepEqual(afterSave.decisions.slice(0, -1), oldContract.decisions);
    assert.equal(afterSave.decisions.length, oldContract.decisions.length + 1);
    assert.deepEqual({ ...afterSave, decisions: oldContract.decisions }, oldContract);

    const repeated = await saveAnswer(f, input);
    assert.equal(repeated.alreadyRecorded, true);
    assert.deepEqual(repeated.reference, saved.reference);
    assert.deepEqual(await parse(f.contractPath), afterSave);
    const recovered = await f.call('/' + f.id + '/decisions?submission=' + input.id);
    assert.equal(recovered.status, 200);
    assert.equal(recovered.data.state, 'saved');
    assert.deepEqual(recovered.data.reference, saved.reference);
    assert.equal(
      f.state.starts,
      starts,
      'saving, recovery reads and repeated answers do not dispatch',
    );

    // A second real restart proves the projection does not depend on a saved
    // answer response or on the new review process holding a recovery lease.
    await f.restart();
    await savedView(f, input, saved, selection);
    const prepared = await prepareSuccessor(f, selection, input);
    assert.equal(f.state.starts, starts, 'preparation sends no work');
    assert.ok((await readFile(deliveryPath(f))).equals(oldRequest));
    assert.deepEqual(await parse(f.contractPath), afterSave, 'preview does not save new consent');

    const started = await f.call('', prepared.delivery.input);
    assert.equal(started.status, 202, JSON.stringify(started));
    assert.equal(started.data.id, prepared.delivery.input.id);
    const next = await until(async () => {
      const current = await f.call('/' + started.data.id);
      assert.equal(current.status, 200, JSON.stringify(current));
      if (['failed', 'unknown', 'stopped'].includes(current.data.state))
        assert.fail('The new delivery failed before completion: ' + JSON.stringify(current.data));
      return current.data.state === 'awaiting-review' && !current.data.ownerPresent
        ? current.data
        : null;
    });
    const nextRequest = await parse(
      join(f.root, '.clinx/delivery-delegations/change', next.id, 'request.json'),
    );
    const nextWork = await f.bridge.inspect('change', next.operation);
    assert.deepEqual(nextWork.request.input.previous, prepared.input.previous);
    assert.notEqual(nextRequest.input.authorization.submission, oldAuthorization.revision);
    assert.equal(
      Date.parse(nextRequest.expiresAt) - Date.parse(nextRequest.createdAt),
      20 * 60 * 1000,
    );
    assert.equal(f.state.starts, starts + 1, 'only explicit new start adds one native turn');
    assert.ok((await readFile(deliveryPath(f))).equals(oldRequest));
    const repeatedStart = await f.call('', prepared.delivery.input);
    assert.ok(repeatedStart.status < 300, JSON.stringify(repeatedStart));
    assert.equal(f.state.starts, starts + 1);
  },
);

test(
  'expired and cancelled deliveries retain their answers without renewing the original budget',
  { timeout: 30000 },
  async (t) => {
    const trace = phaseDiagnostic(t, 'expired and cancelled delivery recovery');
    for (const situation of ['expired-owner', 'cancelled'])
      await t.test(situation, async (t) => {
        trace('scenario:start', { name: situation });
        const f = await setup(t, { diagnostic: trace }),
          { input, delivery } = await pending(f),
          oldRequest = await readFile(deliveryPath(f)),
          starts = f.state.starts,
          selection = await exactSelection(f, delivery);
        if (situation === 'cancelled') {
          const cancelled = await f.call('/' + f.id + '/cancel', {
            requestDigest: delivery.requestDigest,
          });
          assert.ok(cancelled.status < 300, JSON.stringify(cancelled));
          await f.waitState('stopped');
        } else await f.restart(Date.parse(delivery.expiresAt) + 1000);
        const saved = await saveAnswer(f, input);
        assert.equal(
          saved.continuation.state,
          situation === 'cancelled' ? 'not-active' : 'expired',
        );
        const view = await savedView(f, input, saved, selection);
        assert.equal(view.state, situation === 'cancelled' ? 'stopped' : 'awaiting-decision');
        assert.equal(view.expiresAt, delivery.expiresAt);
        assert.deepEqual(view.budget, delivery.budget);
        await prepareSuccessor(f, selection, input);
        assert.equal(f.state.starts, starts, 'new authorization is only prepared, never inferred');
        assert.ok((await readFile(deliveryPath(f))).equals(oldRequest));
        trace('scenario:complete', { name: situation });
      });
  },
);

test(
  'offline answer recovery rejects partial, changed and unknown original records',
  { timeout: 30000 },
  async (t) => {
    const trace = phaseDiagnostic(t, 'offline answer recovery rejects invalid records');
    const f = await setup(t, { diagnostic: trace }),
      { input, delivery } = await pending(f),
      selection = await exactSelection(f, delivery);
    await f.restart();
    const saved = await saveAnswer(f, input),
      starts = f.state.starts;
    await savedView(f, input, saved, selection);

    for (const additionalState of ['pending', 'result-only', 'malformed-request'])
      await t.test(
        'a saved answer with another ' + additionalState + ' submission cannot continue',
        async () => {
          trace('scenario:start', { name: additionalState });
          const additional = { ...input, id: randomUUID() },
            extraDirectory = join(
              f.root,
              '.clinx/delivery-delegations/change',
              f.id,
              'decisions/answers',
              additional.id,
            );
          try {
            if (additionalState === 'pending')
              await json(join(extraDirectory, 'request.json'), additional);
            else if (additionalState === 'result-only')
              await put(
                join(extraDirectory, 'result.json'),
                await readFile(answerPath(f, input, 'result.json')),
              );
            else await put(join(extraDirectory, 'request.json'), '{');
            const questions = await f.call('/' + f.id + '/decisions');
            assert.equal(questions.status, 200, JSON.stringify(questions));
            assert.equal(questions.data.state, 'unavailable');
            const view = await f.call('/' + f.id);
            assert.equal(view.status, 200, JSON.stringify(view));
            assert.equal(view.data.continuation, null);
            assert.equal(view.data.decisionResolution, undefined);
            const rejected = await f.call('/preview', { continuation: selection });
            assert.ok(rejected.status >= 400, JSON.stringify(rejected));
            assert.equal(f.state.starts, starts);
          } finally {
            await rm(extraDirectory, { recursive: true, force: true });
          }
          await savedView(f, input, saved, selection);
          trace('scenario:complete', { name: additionalState });
        },
      );

    const cases = [
      ['partial answer without result', answerPath(f, input, 'result.json'), () => null],
      ['answer result without request', answerPath(f, input, 'request.json'), () => null],
      ['malformed answer result', answerPath(f, input, 'result.json'), () => '{'],
      [
        'changed current business decision',
        f.contractPath,
        (bytes) => {
          const contract = JSON.parse(bytes);
          contract.decisions.at(-1).choice = 'For this session';
          return JSON.stringify(contract);
        },
      ],
      [
        'changed original delivery request',
        deliveryPath(f),
        (bytes) => {
          const request = JSON.parse(bytes);
          request.input.expectedPreview.expectedDigest = '0'.repeat(64);
          return JSON.stringify(request);
        },
      ],
      [
        'changed original work request',
        operationPath(f, input.operation, 'request.json'),
        (bytes) => {
          const request = JSON.parse(bytes);
          request.input.expectedDigest = '0'.repeat(64);
          return JSON.stringify(request);
        },
      ],
      [
        'unknown native result',
        operationPath(f, input.operation, 'result.json'),
        (bytes) => {
          const result = JSON.parse(bytes);
          result.state = 'unknown';
          return JSON.stringify(result);
        },
      ],
    ];
    for (const [name, file, change] of cases)
      await t.test(name, async () => {
        trace('scenario:start', { name });
        const original = await readFile(file);
        try {
          const changed = change(original);
          if (changed === null) await rm(file);
          else await put(file, changed);
          const view = await f.call('/' + f.id);
          if (view.status === 200) {
            assert.equal(view.data.continuation, null, JSON.stringify(view));
            if (name === 'changed current business decision') {
              assert.deepEqual(view.data.decisionResolution.reference, saved.reference);
              assert.equal(view.data.decisionResolution.state, 'saved');
              assert.equal(view.data.decisionResolution.current, false);
              assert.ok(view.data.decisionResolution.issue);
            }
          } else assert.ok(view.status >= 400, JSON.stringify(view));
          const rejected = await f.call('/preview', { continuation: selection });
          assert.ok(rejected.status >= 400, JSON.stringify(rejected));
          assert.equal(
            f.state.starts,
            starts,
            'rejected recovery never dispatches or silently starts fresh',
          );
        } finally {
          await writeFile(file, original);
        }
        await savedView(f, input, saved, selection);
        trace('scenario:complete', { name });
      });
  },
);
