import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { repairFixture, until } from './feedback-repair-fixture.mjs';
import { json, put } from './helpers.mjs';
import { startReview } from '../dist/review.js';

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
            version: options.legacy ? 1 : 2,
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
                    ...(options.legacy ? {} : { decision: question }),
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
  review = await startReview(f.root, 'change', {
    allowHostTurns: true,
    codexSocket: f.socket,
    allowTaskWrites: true,
  });
  trace('setup:review-ready');
  const url = new URL(review.url),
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
  return { ...f, operations, raw, call, id, waitState };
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

test(
  'HTTP business answers continue the same delivery and append only the explicit decision',
  { timeout: 20000 },
  async (t) => {
    const f = await setup(t),
      { input } = await pending(f),
      before = await parse(f.contractPath);
    assert.equal(f.state.starts, 2, 'the question does not start another native turn');
    await f.call('/' + f.id + '/decisions');
    await f.call('/' + f.id + '/decisions');
    const empty = await f.call('/' + f.id + '/decisions', { ...input, choices: [] });
    assert.ok(empty.status >= 400, JSON.stringify(empty));
    assert.equal(f.state.starts, 2, 'reads and missing answers never dispatch');
    assert.deepEqual(await parse(f.contractPath), before);
    const denied = await f.call('/' + f.id + '/decisions', input, false);
    assert.equal(denied.status, 403, 'an answer requires the same HTTP origin');
    const saved = await f.call('/' + f.id + '/decisions', input);
    assert.equal(saved.status, 200, JSON.stringify(saved));
    assert.equal(saved.data.saved, true);
    assert.equal(saved.data.continuation.state, 'continued', JSON.stringify(saved.data));
    assert.equal(saved.data.decisionIntent.intent.target.kind, 'delivery');
    assert.equal(saved.data.decisionIntent.intent.target.ownerId, f.id);
    assert.equal(saved.data.decisionIntentStatus.execution, 'not-observed');
    const final = await f.waitState('awaiting-review');
    assert.equal(final.id, f.id);
    assert.equal(final.rounds.length, 2);
    assert.equal(final.rounds[1].intentId, saved.data.decisionIntent.intent.id);
    assert.equal(f.state.starts, 3, 'the explicit answer dispatches exactly one successor');
    assert.equal(f.operations[1].input.previous.id, f.operations[0].input.id);
    const after = await parse(f.contractPath),
      additions = after.decisions.slice(before.decisions.length);
    assert.equal(additions.length, 1);
    assert.equal(additions[0].question, question.question);
    assert.equal(additions[0].choice, question.options[1].label);
    assert.deepEqual(
      after,
      { ...before, decisions: [...before.decisions, ...additions] },
      'PRD, mode, scope, authority and every other task field are preserved',
    );
  },
);

test(
  'a lost answer response is recovered read-only and duplicate submission never replays work',
  { timeout: 20000 },
  async (t) => {
    const trace = phaseDiagnostic(t, 'lost answer response recovery');
    const f = await setup(t, { diagnostic: trace }),
      { input } = await pending(f),
      suffix = '/' + f.id + '/decisions';
    // Deliberately discard the POST response: the client must use its retained ID
    // to recover, without interpreting a missing response as permission to replay.
    trace('answer:send');
    const response = await f.raw(suffix, input);
    await response.body.cancel();
    trace('answer:body-discarded');
    const recovered = await f.call(suffix + '?submission=' + input.id);
    assert.equal(recovered.status, 200, JSON.stringify(recovered));
    assert.equal(recovered.data.state, 'saved', JSON.stringify(recovered.data));
    assert.deepEqual(recovered.data.input, input);
    trace('answer:recovered');
    await f.waitState('awaiting-review');
    trace('successor:reviewable');
    assert.equal(f.state.starts, 3);
    const repeated = await f.call(suffix, input);
    assert.equal(repeated.status, 200, JSON.stringify(repeated));
    assert.equal(repeated.data.saved, true);
    assert.equal(repeated.data.inputDigest, recovered.data.inputDigest);
    assert.deepEqual(repeated.data.reference, recovered.data.reference);
    assert.equal(repeated.data.continuation.state, 'not-active', 'the owner already finished');
    await f.call(suffix + '?submission=' + input.id);
    await f.call('/' + f.id);
    assert.equal(
      f.state.starts,
      3,
      'duplicate POST and submission GET do not dispatch a third round',
    );
    assert.equal(
      (await parse(f.contractPath)).decisions.length,
      2,
      'the same answer is appended once',
    );
    trace('scenario:complete');
  },
);

test(
  'a repeated saved answer reports the stopped owner without replaying its accepted successor',
  { timeout: 20000 },
  async (t) => {
    const f = await setup(t),
      { input } = await pending(f);
    f.state.hold = true;
    const saved = await f.call('/' + f.id + '/decisions', input);
    assert.equal(saved.status, 200, JSON.stringify(saved));
    assert.equal(saved.data.continuation.state, 'continued');
    const running = await f.waitState('running');
    const stopped = await f.call('/' + f.id + '/cancel', { requestDigest: running.requestDigest });
    assert.equal(stopped.status, 200, JSON.stringify(stopped));
    await f.waitState('unknown', 'stopped');
    const repeated = await f.call('/' + f.id + '/decisions', input);
    assert.equal(repeated.status, 200, JSON.stringify(repeated));
    assert.equal(repeated.data.saved, true);
    assert.deepEqual(repeated.data.reference, saved.data.reference);
    assert.equal(repeated.data.continuation.state, 'not-active');
    assert.equal(
      f.state.starts,
      3,
      'a repeated answer cannot revive or replace its stopped successor',
    );
  },
);

test(
  'a waiting business decision observes withdrawn authority without changing its confirmed native result',
  { timeout: 20000 },
  async (t) => {
    const f = await setup(t),
      { delivery } = await pending(f),
      contract = await parse(f.contractPath);
    contract.authority = ['Local engineering permission has been withdrawn'];
    await json(f.contractPath, contract);
    const stopped = await f.waitState('stopped');
    assert.equal(stopped.id, delivery.id);
    assert.equal(stopped.operation, delivery.operation);
    assert.equal(
      stopped.nativeState,
      'completed',
      'the earlier question-producing turn remains confirmed complete',
    );
    assert.equal(stopped.ownerPresent, false);
    assert.equal(stopped.advancing, false);
    assert.equal(f.state.starts, 2);
    assert.equal(
      f.calls.filter((call) => call.method === 'turn/interrupt').length,
      0,
      'completed native work is never interrupted again',
    );
  },
);

test(
  'cancelling a delivery preserves later explicit answers without continuing it',
  { timeout: 20000 },
  async (t) => {
    const f = await setup(t),
      { input, delivery } = await pending(f);
    const cancelled = await f.call('/' + f.id + '/cancel', {
      requestDigest: delivery.requestDigest,
    });
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled));
    await f.waitState('stopped');
    const saved = await f.call('/' + f.id + '/decisions', input);
    assert.equal(saved.status, 200, JSON.stringify(saved));
    assert.equal(saved.data.saved, true);
    assert.equal(saved.data.continuation.state, 'not-active', JSON.stringify(saved.data));
    const recovered = await f.call('/' + f.id + '/decisions?submission=' + input.id);
    assert.equal(recovered.status, 200, JSON.stringify(recovered));
    assert.equal(recovered.data.state, 'saved');
    assert.deepEqual(recovered.data.input, input);
    assert.equal((await f.call('/' + f.id)).data.state, 'stopped');
    assert.equal(f.state.starts, 2);
    assert.equal((await parse(f.contractPath)).decisions.length, 2);
  },
);

test(
  'legacy untyped delivery blockers remain review information without a business-answer form',
  { timeout: 20000 },
  async (t) => {
    const f = await setup(t, { legacy: true });
    const delivery = await f.waitState('awaiting-review');
    assert.equal(delivery.decisionRequest ?? null, null);
    const read = await f.call('/' + f.id + '/decisions');
    assert.equal(read.status, 200, JSON.stringify(read));
    assert.notEqual(read.data.state, 'ready');
    assert.deepEqual(read.data.questions, []);
    assert.equal(f.state.starts, 2);
    assert.equal((await parse(f.contractPath)).decisions.length, 1);
  },
);

test('answers cannot absorb a wrong basis or changed original source', async (t) => {
  for (const change of ['basis', 'source'])
    await t.test(change, { timeout: 20000 }, async (t) => {
      const f = await setup(t),
        { input } = await pending(f),
        before = await parse(f.contractPath);
      if (change === 'basis') input.expectedBasisDigest = '0'.repeat(64);
      else await put(join(f.root, 'src/input.txt'), 'An independently changed original source');
      const result = await f.call('/' + f.id + '/decisions', input);
      assert.ok(result.status >= 400, JSON.stringify(result));
      await f.call('/' + f.id);
      assert.deepEqual(await parse(f.contractPath), before);
      assert.equal(f.state.starts, 2, 'an inapplicable answer must never dispatch a successor');
    });
});

test(
  'a business answer cannot override an unresolved unknown engineering blocker',
  { timeout: 20000 },
  async (t) => {
    const f = await setup(t, { blocker: 'unknown' }),
      { input } = await pending(f, 'awaiting-review');
    assert.equal(f.state.starts, 2);
    const saved = await f.call('/' + f.id + '/decisions', input);
    assert.equal(saved.status, 200, JSON.stringify(saved));
    assert.equal(saved.data.saved, true);
    assert.equal(saved.data.continuation.state, 'blocked', JSON.stringify(saved.data));
    const recovered = await f.call('/' + f.id + '/decisions?submission=' + input.id);
    assert.equal(recovered.status, 200, JSON.stringify(recovered));
    assert.equal(recovered.data.state, 'saved');
    assert.deepEqual(recovered.data.input, input);
    const final = (await f.call('/' + f.id)).data;
    assert.equal(final.state, 'awaiting-review');
    assert.equal(final.rounds.length, 1);
    assert.equal(f.state.starts, 2, 'an unknown blocker cannot be answered away');
  },
);

test(
  'an expired delivery can retain its business answer without renewing its execution budget',
  { timeout: 20000 },
  async (t) => {
    const f = await setup(t),
      { input, delivery } = await pending(f),
      originalNow = Date.now;
    let saved;
    Date.now = () => Date.parse(delivery.expiresAt) + 1;
    try {
      saved = await f.call('/' + f.id + '/decisions', input);
      assert.equal(saved.status, 200, JSON.stringify(saved));
      assert.equal(saved.data.saved, true);
      assert.equal(saved.data.continuation.state, 'expired', JSON.stringify(saved.data));
    } finally {
      Date.now = originalNow;
    }
    const recovered = await f.call('/' + f.id + '/decisions?submission=' + input.id);
    assert.equal(recovered.status, 200, JSON.stringify(recovered));
    assert.equal(recovered.data.state, 'saved');
    assert.deepEqual(recovered.data.input, input);
    assert.equal(f.state.starts, 2);
    const final = (await f.call('/' + f.id)).data;
    assert.equal(final.expiresAt, delivery.expiresAt);
    assert.equal(final.rounds.length, 1);
  },
);
