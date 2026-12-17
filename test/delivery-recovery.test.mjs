import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { repairFixture, until } from './feedback-repair-fixture.mjs';
import { json, put } from './helpers.mjs';
import { deliveryDelegations } from '../dist/delivery-delegation.js';
import { canonical, sha256 } from '../dist/files.js';
import { readDeliveryRounds, appendDeliveryRound } from '../dist/delivery-cycle.js';
import { readDeliveryProgress } from '../dist/delivery-progress.js';
import { readHostTurn } from '../dist/host-turn-records.js';
import { reviewHostTurns } from '../dist/review-host-turns.js';

const parse = async (file) => JSON.parse(await readFile(file, 'utf8'));
const owner = (f, enabled = true) =>
  deliveryDelegations(f.root, {
    turns: () => f.bridge,
    enabled: () => enabled && f.state.enabled,
    taskWrites: () => enabled,
  });
const prepare = (f, manager) =>
  manager.prepare('change', { session: f.state.session, source: 'main', locale: 'en' });
const terminal = (manager, id) =>
  until(async () => {
    const view = await manager.inspect('change', id);
    return !view.ownerPresent &&
      ['awaiting-review', 'failed', 'unknown', 'stopped'].includes(view.state)
      ? view
      : null;
  });
function paths(f, view) {
  return {
    delivery: join(f.root, '.clinx/delivery-delegations/change', view.id),
    child: join(f.root, '.clinx/browser-host-operations/change', view.operation),
  };
}
async function loseTerminal(f, view) {
  const folder = join(paths(f, view).delivery, 'events'),
    names = (await readdir(folder)).sort(),
    file = join(folder, names.at(-1));
  const event = await parse(file);
  assert.ok(['awaiting-review', 'failed', 'unknown', 'stopped'].includes(event.state));
  await rm(file);
}

async function nativeOutcomeFixture(t, status, error = null) {
  return repairFixture(t, {
    afterAcknowledgement: ({ state }) => {
      if (state.starts === 1) return;
      state.hold = true;
      state.current.ws.send(
        JSON.stringify({
          method: 'turn/completed',
          params: {
            threadId: state.session,
            turn: { id: state.current.turn, status, error },
          },
        }),
      );
    },
  });
}

// The fixture speaks the real local socket protocol. These tests measure
// publication/recovery behavior, not model quality or business acceptance.
test('a new owner recovers only the exact completed child without writing or sending work', async (t) => {
  const f = await repairFixture(t),
    manager = owner(f);
  t.after(() => manager.stop());
  const preview = await prepare(f, manager);
  await manager.start('change', preview.delivery.input);
  const completed = await terminal(manager, preview.delivery.input.id);
  await loseTerminal(f, completed);
  const reopened = owner(f, false);
  t.after(() => reopened.stop());
  const before = f.calls.length,
    selected = paths(f, completed),
    events = await readdir(join(selected.delivery, 'events')),
    view = await reopened.inspect('change', completed.id);
  assert.equal(view.state, 'awaiting-review');
  assert.equal(view.nativeState, 'completed');
  assert.equal(view.ownerPresent, false);
  assert.equal(view.advancing, false);
  assert.equal(view.recovery.kind, 'confirmed-child-outcome');
  assert.equal(view.recovery.recordedState, 'running');
  assert.equal(view.recovery.operation, completed.operation);
  assert.equal(
    view.recovery.requestDigest,
    sha256(canonical(await parse(join(selected.child, 'request.json')))),
  );
  assert.equal(
    view.recovery.resultDigest,
    sha256(canonical(await parse(join(selected.child, 'result.json')))),
  );
  assert.match(view.message, /neither resumes work nor accepts delivery/);
  assert.equal((await reopened.start('change', preview.delivery.input)).state, 'awaiting-review');
  assert.equal(
    f.calls.length,
    before,
    'inspection and identical start never reconnect or resubmit',
  );
  assert.deepEqual(
    await readdir(join(selected.delivery, 'events')),
    events,
    'recovery never forges a terminal journal',
  );
});

async function reconciledDeliveryFixture(t, savedResult, nativeState) {
  const f = await repairFixture(t),
    manager = owner(f);
  const preview = await prepare(f, manager);
  await manager.start('change', preview.delivery.input);
  const completed = await terminal(manager, preview.delivery.input.id);
  await manager.stop();
  const selected = paths(f, completed);
  if (savedResult === 'absent') {
    await loseTerminal(f, completed);
    await rm(join(selected.child, 'result.json'));
  } else {
    const result = await parse(join(selected.child, 'result.json'));
    await json(join(selected.child, 'result.json'), {
      ...result,
      state: 'unknown',
      error: 'The original native connection was lost.',
    });
    const events = (await readdir(join(selected.delivery, 'events'))).sort(),
      eventPath = join(selected.delivery, 'events', events.at(-1)),
      event = await parse(eventPath);
    await json(eventPath, { ...event, state: 'unknown' });
  }
  // The native-recovery protocol tests exercise the explicit RPC observation.
  // Here its retained proof enters through the real archive reader and then
  // the delivery owner, preserving the original result separately.
  const original = await readHostTurn(f.root, 'change', completed.operation),
    recovery = {
      version: 1,
      ...original.recoveryBinding,
      state: nativeState,
      errorPresent: nativeState === 'failed',
      observedAt: new Date().toISOString(),
    };
  assert.equal(original.state, 'unknown');
  await json(join(selected.child, 'recovery.json'), recovery);
  const bridge = await reviewHostTurns(f.root, f.socket),
    reopened = owner({ ...f, bridge });
  t.after(async () => {
    await reopened.stop();
    await bridge.stop();
  });
  return { ...f, reopened, reopenedBridge: bridge, preview, completed, selected, recovery };
}

test('native-history terminal proof recovers the exact delivery without adopting its owner or automatic progress', async (t) => {
  for (const savedResult of ['unknown', 'absent'])
    for (const nativeState of ['completed', 'failed', 'interrupted'])
      await t.test(savedResult + ' result / ' + nativeState, async (t) => {
        const f = await reconciledDeliveryFixture(t, savedResult, nativeState),
          before = f.calls.length,
          starts = f.state.starts,
          events = await readdir(join(f.selected.delivery, 'events')),
          view = await f.reopened.inspect('change', f.completed.id),
          expected =
            nativeState === 'completed'
              ? 'awaiting-review'
              : nativeState === 'failed'
                ? 'failed'
                : 'stopped';
        assert.equal(view.state, expected);
        assert.equal(view.nativeState, nativeState);
        assert.equal(view.operation, f.completed.operation);
        assert.equal(view.ownerPresent, false);
        assert.equal(view.advancing, false);
        assert.equal(view.recovery.kind, 'confirmed-native-history');
        assert.equal(view.recovery.nativeRecoveryDigest, sha256(canonical(f.recovery)));
        assert.equal(view.recovery.resultDigest, f.recovery.resultDigest);
        assert.equal(
          view.progress,
          null,
          'terminal execution proof does not create an agent progress report',
        );
        assert.equal(view.selectedResults, null);
        assert.equal((await f.reopened.summary('change')).state, expected);
        assert.equal((await f.reopened.start('change', f.preview.delivery.input)).state, expected);
        assert.deepEqual(await readdir(join(f.selected.delivery, 'events')), events);
        assert.equal(
          f.calls.length,
          before,
          'summary, recovery and identical start remain local reads',
        );
        assert.equal(f.state.starts, starts);
        if (nativeState === 'completed') {
          assert.ok(view.progressIssue);
          const work = await f.reopenedBridge.inspect('change', view.operation);
          assert.deepEqual(view.continuation, {
            delivery: view.id,
            requestDigest: view.requestDigest,
            operation: view.operation,
            digest: work.continuationBasis.digest,
          });
          await assert.rejects(
            readDeliveryProgress(f.root, 'change', {
              delivery: view.id,
              operation: view.operation,
            }),
            /no intact confirmed completed reply/,
          );
          const prepared = await f.reopened.prepare('change', { continuation: view.continuation });
          assert.equal(prepared.input.session, f.state.session);
          assert.equal(prepared.input.source, 'main');
          assert.deepEqual(prepared.input.previous, work.continuationBasis);
          assert.notEqual(prepared.delivery.input.id, view.id);
          assert.notEqual(
            prepared.delivery.input.authorization.submission,
            view.authorization.revision,
          );
          assert.equal(f.state.starts, starts, 'new consent preview is not a native start');
          assert.equal((await f.reopened.inspect('change', view.id)).ownerPresent, false);
          if (savedResult === 'unknown') {
            await f.reopened.start('change', prepared.delivery.input);
            const next = await terminal(f.reopened, prepared.delivery.input.id);
            assert.equal(next.state, 'awaiting-review');
            assert.equal(
              f.state.starts,
              starts + 1,
              'only the new explicit start sends a successor',
            );
          }
        } else
          assert.equal(
            view.continuation,
            null,
            'failed or interrupted work cannot supply a delivery successor',
          );
      });
});

test('delivery native-history recovery retains exact proof and existing writable-policy boundaries', async (t) => {
  const f = await reconciledDeliveryFixture(t, 'unknown', 'completed'),
    before = f.calls.length,
    file = join(f.selected.child, 'recovery.json'),
    original = await f.reopened.inspect('change', f.completed.id);
  for (const recovery of [
    { ...f.recovery, requestDigest: '0'.repeat(64) },
    { ...f.recovery, turnId: 'another-native-turn' },
  ]) {
    await json(file, recovery);
    const damaged = await f.reopened.inspect('change', f.completed.id);
    assert.equal(damaged.state, 'unknown');
    assert.equal(damaged.continuation, null);
    await assert.rejects(f.reopened.prepare('change', { continuation: original.continuation }));
  }
  assert.equal(
    f.calls.length,
    before,
    'mismatched recovery is rejected before connecting to a host',
  );
  await json(file, f.recovery);
  f.state.sandbox = { type: 'readOnly' };
  await assert.rejects(
    f.reopened.prepare('change', { continuation: original.continuation }),
    /writable/,
  );
  assert.equal(f.state.starts, 2, 'recovery never upgrades native permission');
});

test('an exact persisted native refusal remains not-started after the delivery owner disappears', async (t) => {
  const f = await repairFixture(t),
    acquire = f.bridge.acquirePreparedDelegation;
  f.bridge.acquirePreparedDelegation = (...args) => {
    const adopted = acquire(...args);
    return {
      ...adopted,
      lease: {
        ...adopted.lease,
        prepare: async (...selected) => {
          const result = await adopted.lease.prepare(...selected);
          f.state.sandbox = { type: 'readOnly' };
          return result;
        },
      },
    };
  };
  const manager = owner(f);
  t.after(() => manager.stop());
  const preview = await prepare(f, manager);
  await manager.start('change', preview.delivery.input);
  const failed = await terminal(manager, preview.delivery.input.id);
  assert.equal(failed.state, 'failed');
  assert.equal(failed.nativeState, 'not-started');
  await loseTerminal(f, failed);
  const reopened = owner(f, false);
  t.after(() => reopened.stop());
  const starts = f.state.starts,
    view = await reopened.inspect('change', failed.id);
  assert.equal(view.state, 'failed');
  assert.equal(view.recovery.nativeState, 'not-started');
  assert.equal(view.ownerPresent, false);
  assert.equal(view.advancing, false);
  await reopened.start('change', preview.delivery.input);
  assert.equal(f.state.starts, starts);
});

test('known failed and interrupted native outcomes survive missing owner progress without replay', async (t) => {
  for (const nativeState of ['failed', 'interrupted']) {
    for (const nativeError of [null, { message: 'Original native failure detail' }]) {
      await t.test(nativeState + (nativeError ? ' with error' : ' without error'), async (t) => {
        const f = await nativeOutcomeFixture(t, nativeState, nativeError),
          manager = owner(f);
        t.after(() => manager.stop());
        const preview = await prepare(f, manager);
        await manager.start('change', preview.delivery.input);
        const ended = await terminal(manager, preview.delivery.input.id),
          expectedState = nativeState === 'interrupted' ? 'stopped' : 'failed',
          selected = paths(f, ended);
        assert.equal(ended.state, expectedState);
        assert.equal(ended.nativeState, nativeState);
        await loseTerminal(f, ended);
        if (nativeError) await put(join(selected.child, 'output.json'), 'Damaged display output');
        const reopened = owner(f, false);
        t.after(() => reopened.stop());
        const before = f.calls.length,
          events = await readdir(join(selected.delivery, 'events')),
          view = await reopened.inspect('change', ended.id);
        assert.equal(view.state, expectedState);
        assert.equal(view.nativeState, nativeState);
        assert.equal(view.recovery.nativeState, nativeState);
        assert.equal(view.recovery.recordedState, 'running');
        assert.equal(
          view.recovery.resultDigest,
          sha256(canonical(await parse(join(selected.child, 'result.json')))),
        );
        assert.equal(view.ownerPresent, false);
        assert.equal(view.advancing, false);
        assert.equal(
          view.continuation,
          null,
          'failed or interrupted work never supplies a successor',
        );
        assert.match(view.message, /does not resume or replay work/);
        assert.equal((await reopened.start('change', preview.delivery.input)).state, expectedState);
        assert.equal(f.calls.length, before, 'inspection and identical start send no native calls');
        assert.deepEqual(await readdir(join(selected.delivery, 'events')), events);
      });
    }
  }
});

test('failed or interrupted results without an exact native identity remain unknown', async (t) => {
  for (const nativeState of ['failed', 'interrupted']) {
    await t.test(nativeState, async (t) => {
      const f = await nativeOutcomeFixture(t, nativeState),
        manager = owner(f);
      t.after(() => manager.stop());
      const preview = await prepare(f, manager);
      await manager.start('change', preview.delivery.input);
      const ended = await terminal(manager, preview.delivery.input.id),
        selected = paths(f, ended),
        result = await parse(join(selected.child, 'result.json'));
      await loseTerminal(f, ended);
      await rm(join(selected.child, 'ack.json'));
      await json(join(selected.child, 'result.json'), { ...result, turn: null });
      const reopened = owner(f, false);
      t.after(() => reopened.stop());
      const before = f.calls.length,
        view = await reopened.inspect('change', ended.id);
      assert.equal(view.state, 'unknown');
      assert.equal(view.recovery, undefined);
      assert.equal(view.continuation, null);
      await reopened.start('change', preview.delivery.input);
      assert.equal(f.calls.length, before);
    });
  }
});

test('a controller error after a known native failure or interruption preserves that outcome', async (t) => {
  for (const nativeState of ['failed', 'interrupted']) {
    await t.test(nativeState, async (t) => {
      const f = await nativeOutcomeFixture(t, nativeState, { message: 'Original native result' }),
        acquire = f.bridge.acquirePreparedDelegation,
        originalInspect = f.bridge.inspect;
      f.bridge.acquirePreparedDelegation = (...args) => {
        const adopted = acquire(...args);
        return {
          ...adopted,
          lease: {
            ...adopted.lease,
            start: async (...selected) => {
              await adopted.lease.start(...selected);
              await until(async () => {
                const current = await originalInspect(selected[0], selected[1].id);
                return current.result?.state === nativeState && !current.connected;
              });
              throw new Error('Original controller failed after the native result was saved');
            },
          },
        };
      };
      const manager = owner(f);
      t.after(() => manager.stop());
      const preview = await prepare(f, manager);
      await manager.start('change', preview.delivery.input);
      const view = await terminal(manager, preview.delivery.input.id);
      assert.equal(view.state, nativeState === 'interrupted' ? 'stopped' : 'failed');
      assert.equal(view.nativeState, nativeState);
      assert.equal(view.recovery, undefined, 'the actual parent terminal outcome was saved');
      assert.equal(view.continuation, null);
      assert.equal(view.rounds.length, 1);
      assert.equal(f.state.starts, 2, 'only the fixture original and this one delivery were sent');
    });
  }
});

test('acknowledgement-only and damaged child archives remain unknown after owner loss', async (t) => {
  for (const damage of ['ack-only', 'prepared', 'continuation', 'missing-child', 'lost-ack']) {
    await t.test(damage, async (t) => {
      const f = await repairFixture(t),
        manager = owner(f);
      t.after(() => manager.stop());
      const preview = await prepare(f, manager);
      if (damage === 'lost-ack') f.state.lost = true;
      await manager.start('change', preview.delivery.input);
      const ended = await terminal(manager, preview.delivery.input.id),
        selected = paths(f, ended);
      await loseTerminal(f, ended);
      if (damage === 'ack-only') await rm(join(selected.child, 'result.json'));
      if (damage === 'prepared')
        await json(join(selected.delivery, 'prepared.json'), { unrelated: true });
      if (damage === 'continuation')
        await put(join(selected.child, 'continuation.md'), 'Changed original');
      if (damage === 'missing-child') await rm(selected.child, { recursive: true });
      const reopened = owner(f, false);
      t.after(() => reopened.stop());
      const before = f.calls.length,
        view = await reopened.inspect('change', ended.id);
      assert.equal(view.state, 'unknown');
      assert.equal(view.recovery, undefined);
      assert.equal(view.ownerPresent, false);
      assert.equal(view.advancing, false);
      await reopened.start('change', preview.delivery.input);
      assert.equal(f.calls.length, before);
    });
  }
});

async function reportProgress({ root, state }, overrides = {}) {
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
  const contract = await parse(join(root, 'clinx/tasks/change/contract.json')),
    authorization = await parse(
      join(root, 'clinx/tasks/change/revisions', contract.deliveryAuthorization.revision + '.json'),
    ),
    progress = {
      version: 1,
      kind: 'clinx-delivery-progress',
      taskId: 'change',
      delivery: authorization.deliveryAuthorization.payload.input.deliveryId,
      operation: request.input.id,
      basisDigest: request.input.expectedDigest,
      disposition: 'continue',
      summary: 'The recorded native work completed; more work remains.',
      remaining: ['Verify the original requirement'],
      blockers: [],
      ...overrides,
    };
  state.current.ws.send(
    JSON.stringify({
      method: 'item/completed',
      params: {
        threadId: state.session,
        turnId: state.current.turn,
        item: {
          type: 'agentMessage',
          id: 'recovery-progress-' + state.starts,
          phase: 'final_answer',
          text:
            'Original progress\n\n```clinx-delivery-progress\n' +
            JSON.stringify(progress) +
            '\n```',
        },
      },
    }),
  );
}

test('a continuation evidence failure does not turn confirmed execution into unknown execution', async (t) => {
  const f = await repairFixture(t, {
      afterAcknowledgement: (value) =>
        reportProgress(value, {
          verification: { execution: randomUUID(), requestDigest: '0'.repeat(64) },
        }),
    }),
    manager = owner(f);
  t.after(() => manager.stop());
  const preview = await prepare(f, manager);
  await manager.start('change', preview.delivery.input);
  const view = await terminal(manager, preview.delivery.input.id);
  assert.equal(view.state, 'failed', JSON.stringify(view));
  assert.equal(view.nativeState, 'completed');
  assert.equal(view.recovery, undefined, 'the actual terminal failure was recorded');
  assert.equal(view.rounds.length, 1);
  assert.equal(f.state.starts, 2, 'no successor was sent after invalid evidence');
});

test('recovery rejects a successor reserved while the old completed child is being inspected', async (t) => {
  const f = await repairFixture(t, { afterAcknowledgement: (value) => reportProgress(value) }),
    originalInspect = f.bridge.inspect,
    acquire = f.bridge.acquirePreparedDelegation;
  // Hold the first start return until native completion, then withdraw the
  // controller before it can reserve a successor. No scheduler timing is assumed.
  f.bridge.acquirePreparedDelegation = (...args) => {
    const adopted = acquire(...args);
    return {
      ...adopted,
      lease: {
        ...adopted.lease,
        start: async (...selected) => {
          await adopted.lease.start(...selected);
          const value = await until(async () => {
            const current = await originalInspect(selected[0], selected[1].id);
            return current.state === 'completed' ? current : null;
          });
          f.state.enabled = false;
          return value;
        },
      },
    };
  };
  const manager = owner(f);
  t.after(() => manager.stop());
  const preview = await prepare(f, manager);
  await manager.start('change', preview.delivery.input);
  const ended = await terminal(manager, preview.delivery.input.id);
  assert.equal(ended.nativeState, 'completed');
  assert.equal(ended.rounds.length, 1);
  f.bridge.inspect = originalInspect;
  await loseTerminal(f, ended);
  const request = await parse(join(paths(f, ended).delivery, 'request.json')),
    rounds = await readDeliveryRounds(f.root, request),
    progress = await readDeliveryProgress(f.root, 'change', {
      delivery: ended.id,
      operation: ended.operation,
    });
  let appended;
  f.bridge.inspect = async (...args) => {
    const value = await originalInspect(...args);
    if (!appended && args[1] === ended.operation)
      appended = await appendDeliveryRound(f.root, request, rounds[0], progress);
    return value;
  };
  const reopened = owner(f, false);
  t.after(() => reopened.stop());
  const before = f.calls.length,
    stale = await reopened.inspect('change', ended.id);
  assert.ok(appended, 'the successor is durably reserved during the child read');
  assert.equal(stale.state, 'unknown');
  assert.equal(stale.recovery, undefined);
  assert.equal(stale.continuation, null);
  assert.match(stale.issue, /changed during recovery/);
  f.bridge.inspect = originalInspect;
  const current = await reopened.inspect('change', ended.id);
  assert.equal(current.operation, appended.operation);
  assert.equal(current.state, 'unknown');
  assert.equal(current.recovery, undefined);
  assert.equal(current.continuation, null);
  assert.equal(f.calls.length, before, 'neither observation sends or replays any operation');
});

test('an earlier completed child cannot hide an unconfirmed reserved successor', async (t) => {
  const f = await repairFixture(t, { afterAcknowledgement: (value) => reportProgress(value) }),
    acquire = f.bridge.acquirePreparedDelegation;
  f.bridge.acquirePreparedDelegation = (...args) => {
    const adopted = acquire(...args);
    let preparations = 0;
    return {
      ...adopted,
      lease: {
        ...adopted.lease,
        prepare: (...selected) => {
          if (++preparations > 1) throw new Error('Original fixture stops successor preparation');
          return adopted.lease.prepare(...selected);
        },
      },
    };
  };
  const manager = owner(f);
  t.after(() => manager.stop());
  const preview = await prepare(f, manager);
  await manager.start('change', preview.delivery.input);
  const ended = await terminal(manager, preview.delivery.input.id);
  assert.equal(ended.rounds.length, 2);
  assert.notEqual(ended.operation, ended.firstOperation);
  assert.equal((await f.bridge.inspect('change', ended.firstOperation)).state, 'completed');
  await loseTerminal(f, ended);
  const reopened = owner(f, false);
  t.after(() => reopened.stop());
  const before = f.calls.length,
    view = await reopened.inspect('change', ended.id);
  assert.equal(view.operation, ended.operation);
  assert.equal(view.state, 'unknown');
  assert.equal(view.recovery, undefined);
  await reopened.start('change', preview.delivery.input);
  assert.equal(f.calls.length, before);
});
