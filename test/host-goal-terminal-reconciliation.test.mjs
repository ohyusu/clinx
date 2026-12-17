import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  chmod,
  link,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fixture } from './helpers.mjs';
import { nativeGoalFixture, nativeTurn, untilGoal } from './host-goal-fixture.mjs';
import { reviewHostGoals } from '../dist/review-host-goals.js';
import {
  hostGoalPath,
  readHostGoal,
  retainGoalObservation,
  nativeGoalIdentityDigest,
} from '../dist/host-goal-records.js';
import { canonical, sha256 } from '../dist/files.js';

const task = 'change';
const allowedReadMethods = new Set([
  'initialize',
  'initialized',
  'thread/read',
  'thread/goal/get',
  'thread/turns/list',
]);
const calls = (host, method) => host.calls.filter((message) => message.method === method);

async function bytesBelow(directory) {
  const files = {};
  async function visit(relative = '') {
    for (const entry of await readdir(join(directory, relative), { withFileTypes: true })) {
      const path = join(relative, entry.name);
      if (entry.isDirectory()) await visit(path);
      else {
        assert.equal(entry.isFile(), true, 'the retained archive contains only files');
        files[path] = (await readFile(join(directory, path))).toString('base64');
      }
    }
  }
  await visit();
  return files;
}

async function witnessFiles(f) {
  const directory = join(f.root, '.clinx', 'delivery-reconciliations', task, f.id);
  try {
    return (await readdir(directory)).sort();
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function setup(
  t,
  { baseline = 'paused', closeOriginal = true, retainStaleSocket = false } = {},
) {
  const root = await fixture();
  const bridges = [];
  const hosts = [];
  t.after(async () => {
    for (const bridge of bridges) await bridge.detach();
    for (const host of [...hosts].reverse()) await host.close();
    await rm(root, { recursive: true, force: true });
  });
  async function createHost(options = {}) {
    const cleanup = [];
    const host = await nativeGoalFixture(
      { after: (action) => cleanup.push(action) },
      { ...options, root },
    );
    let closing;
    host.close = () =>
      (closing ??= (async () => {
        for (const action of [...cleanup].reverse()) await action();
      })());
    hosts.push(host);
    return host;
  }
  const oldHost = await createHost({
    state: { initialTurns: [nativeTurn('original-turn', 'inProgress')] },
  });
  const original = await reviewHostGoals(root, oldHost.socket, true);
  bridges.push(original);
  const id = randomUUID();
  const prepared = await original.prepare(task, {
    id,
    source: 'main',
    locale: 'en',
    objective: 'Deliver the original authorized change.',
    handoff: 'Preserve the original scope and verify the actual result. Do not publish.\n',
    contextDigest: sha256('terminal-reconciliation-context'),
    taskDigest: sha256('terminal-reconciliation-task'),
  });
  assert.equal(prepared.state, 'prepared', prepared.nativeIssue);
  await original.start(task, {
    id,
    requestDigest: prepared.requestDigest,
    policyDigest: prepared.policyDigest,
  });
  const active = await original.observe(task, id);
  assert.equal(active.state, 'active', active.nativeIssue);
  if (baseline === 'paused') {
    const stopped = await original.pause(task, {
      id,
      requestDigest: active.requestDigest,
      goalIdentityDigest: active.goalIdentityDigest,
    });
    assert.equal(stopped.stopCheck.state, 'confirmed', stopped.nativeIssue);
    assert.equal(stopped.goal.status, 'paused');
  } else if (baseline === 'complete') {
    oldHost.complete([nativeTurn('original-turn')]);
    const complete = await original.observe(task, id);
    assert.equal(complete.goal.status, 'complete', complete.nativeIssue);
    assert.equal(complete.thread.status.type, 'idle');
  } else if (baseline === 'unconfirmed-paused') {
    oldHost.state.active = false;
    oldHost.state.goal = { ...oldHost.state.goal, status: 'paused' };
    oldHost.state.turns[0].status = 'interrupted';
    await original.observe(task, id);
  } else {
    assert.equal(baseline, 'active');
  }
  // Close the server, not just the observer; optional cases keep a genuine live or stale endpoint.
  await original.detach();
  const stale = join(root, 'retained-stale-socket');
  if (retainStaleSocket) await link(oldHost.socket, stale);
  if (closeOriginal) {
    await oldHost.close();
    if (retainStaleSocket) {
      await mkdir(dirname(oldHost.socket), { recursive: true, mode: 0o700 });
      await rename(stale, oldHost.socket);
      t.after(() => rm(dirname(oldHost.socket), { recursive: true, force: true }));
    } else await assert.rejects(stat(oldHost.socket), { code: 'ENOENT' });
  }
  const retained = await readHostGoal(root, task, id);
  const directory = join(root, hostGoalPath(task, id));
  const archive = await bytesBelow(directory);
  const originalCalls = structuredClone(oldHost.calls);
  const replacement = await createHost({
    state: {
      threadId: oldHost.state.threadId,
      cwd: oldHost.state.cwd,
      goal: structuredClone(oldHost.state.goal),
      turns: structuredClone(oldHost.state.turns),
      active: false,
    },
  });
  // Reconciliation itself needs no authority to create a thread or send work.
  const bridge = await reviewHostGoals(root, replacement.socket, false);
  bridges.push(bridge);
  const input = {
    id,
    requestDigest: retained.requestDigest,
    goalIdentityDigest: retained.goalIdentityDigest,
    nextDeliveryId: randomUUID(),
  };
  return {
    root,
    id,
    oldHost,
    replacement,
    bridge,
    input,
    retained,
    directory,
    archive,
    originalCalls,
    createHost,
  };
}

async function assertReadOnly(f) {
  for (const message of f.replacement.calls) {
    assert.ok(
      typeof message.method === 'string' && allowedReadMethods.has(message.method),
      'reconciliation must send only native reads/initialization, never control or approval replies: ' +
        JSON.stringify(message),
    );
  }
  assert.deepEqual(f.oldHost.calls, f.originalCalls, 'the exited host receives no new work');
  assert.deepEqual(
    await bytesBelow(f.directory),
    f.archive,
    'all original archive bytes stay intact',
  );
  assert.deepEqual(f.bridge.activity(task), [], 'a witness creates no retained live operation');
  const inspected = await f.bridge.inspect(task, f.id);
  assert.equal(inspected.connected, false);
  assert.deepEqual(inspected.pending, []);
  await untilGoal(() => f.replacement.clients.size === 0);
}

async function rejectReconciliation(f, expected) {
  const before = await witnessFiles(f);
  await assert.rejects(f.bridge.reconcileTerminal(task, f.input), expected);
  assert.deepEqual(await witnessFiles(f), before, 'a rejected read leaves no terminal witness');
  await assertReadOnly(f);
}

function unloadedThread({ message, state, send }) {
  if (message.method !== 'thread/read') return false;
  send({
    thread: {
      id: state.threadId,
      cwd: state.cwd,
      status: { type: 'notLoaded' },
      canAcceptDirectInput: null,
    },
  });
  return true;
}

test('an exited host can be reconciled through a different read-only host without transferring control', async (t) => {
  for (const baseline of ['paused', 'complete']) {
    await t.test(baseline, async (t) => {
      const f = await setup(t, { baseline });
      f.replacement.state.beforeCall = unloadedThread;
      const reference = await f.bridge.reconcileTerminal(task, f.input);
      const record = JSON.parse(await readFile(join(f.root, reference.file), 'utf8'));
      assert.equal(reference.digest, sha256(canonical(record)));
      assert.equal(record.kind, 'native-goal-terminal-witness');
      assert.equal(record.taskId, task);
      assert.equal(record.id, f.id);
      assert.equal(record.nextDeliveryId, f.input.nextDeliveryId);
      assert.equal(record.requestDigest, f.input.requestDigest);
      assert.equal(record.goalIdentityDigest, f.input.goalIdentityDigest);
      assert.equal(record.threadId, f.retained.threadId);
      assert.equal(record.baselineStopped, baseline === 'paused');
      assert.equal(record.originalObservationDigest, sha256(canonical(f.retained.observation)));
      assert.deepEqual(record.originalSocket, f.retained.request.socket);
      assert.deepEqual(record.checkedSocket, f.bridge.endpoint);
      assert.notDeepEqual(record.checkedSocket, record.originalSocket);
      assert.ok(Date.parse(record.observedAt) >= Date.parse(record.startedAt));
      for (const sample of [record.first, record.last]) {
        assert.equal(sample.thread.id, f.retained.threadId);
        assert.equal(sample.thread.cwd, f.retained.request.cwd);
        assert.equal(sample.thread.status.type, 'notLoaded');
        assert.equal(sample.goal.status, baseline);
        assert.deepEqual(sample.latestTurns, [
          { id: 'original-turn', status: baseline === 'paused' ? 'interrupted' : 'completed' },
        ]);
      }
      const callCount = f.replacement.calls.length;
      await assert.rejects(f.bridge.observe(task, f.id), /original native endpoint changed/);
      const { nextDeliveryId, ...control } = f.input;
      await assert.rejects(f.bridge.pause(task, control), /original native endpoint changed/);
      await assert.rejects(
        f.bridge.reply(task, f.id, {
          requestDigest: f.input.requestDigest,
          request: JSON.stringify('old-approval'),
          basisDigest: '0'.repeat(64),
          turn: 'original-turn',
          decision: 'accept',
        }),
        /No matching connected native goal request/,
      );
      assert.equal(
        f.replacement.calls.length,
        callCount,
        'the witness confers no reply/stop/observer authority',
      );
      await assertReadOnly(f);
    });
  }
});

test('a witness always comes from a fresh connection and fresh terminal reads, never an earlier witness', async (t) => {
  const f = await setup(t);
  const first = await f.bridge.reconcileTerminal(task, f.input);
  await assertReadOnly(f);
  const second = await f.bridge.reconcileTerminal(task, f.input);
  assert.notEqual(second.file, first.file, 'even the same continuation attempt is freshly checked');
  assert.equal((await witnessFiles(f)).length, 2);
  assert.equal(calls(f.replacement, 'initialize').length, 2);
  assert.equal(calls(f.replacement, 'thread/read').length, 4);
  assert.equal(calls(f.replacement, 'thread/goal/get').length, 4);
  assert.equal(calls(f.replacement, 'thread/turns/list').length, 4);
  f.replacement.state.goal.status = 'active';
  await rejectReconciliation(f, /active, changed, or not verifiably terminated/);
  assert.equal(calls(f.replacement, 'initialize').length, 3);
});

test('long native history checks only the bounded newest page and records its partial coverage', async (t) => {
  const f = await setup(t);
  const newest = [nativeTurn('original-turn', 'interrupted'), nativeTurn('previous-completed')];
  f.replacement.state.pages = (params) => {
    assert.equal(params.threadId, f.retained.threadId);
    assert.equal(params.sortDirection, 'desc');
    assert.equal(params.itemsView, 'notLoaded');
    assert.equal(params.limit, 2);
    assert.equal(
      params.cursor,
      undefined,
      'terminal reconciliation must not replay a full history scan',
    );
    return {
      data: newest.map(({ id, status }) => ({ id, status })),
      nextCursor: 'thousands-of-earlier-turns',
      backwardsCursor: null,
    };
  };
  const result = await f.bridge.reconcileTerminal(task, f.input);
  const witness = JSON.parse(await readFile(join(f.root, result.file), 'utf8'));
  for (const sample of [witness.first, witness.last]) {
    assert.deepEqual(sample.historyCoverage, {
      kind: 'latest-turns',
      requestedLimit: 2,
      hasEarlierTurns: true,
    });
    assert.deepEqual(
      sample.latestTurns,
      newest.map(({ id, status }) => ({ id, status })),
    );
  }
  assert.equal(calls(f.replacement, 'thread/turns/list').length, 2);
  for (const message of calls(f.replacement, 'thread/read'))
    assert.deepEqual(message.params, { threadId: f.retained.threadId, includeTurns: false });
  await assertReadOnly(f);
});

test('a replacement cannot substitute a thread, directory or goal with the same public thread ID', async (t) => {
  const variants = [
    [
      'different thread ID',
      (state) => {
        state.threadId = randomUUID();
      },
    ],
    [
      'different cwd',
      (state) => {
        state.cwd = join(state.cwd, 'another-source');
      },
    ],
    [
      'different objective',
      (state) => {
        state.goal.objective = 'A different user request.';
      },
    ],
    [
      'different createdAt',
      (state) => {
        state.goal.createdAt += 1;
      },
    ],
    [
      'different goal thread',
      (state) => {
        state.goal.threadId = randomUUID();
      },
    ],
  ];
  for (const [name, mutate] of variants)
    await t.test(name, async (t) => {
      const f = await setup(t);
      mutate(f.replacement.state);
      await rejectReconciliation(f, /active, changed, or not verifiably terminated/);
    });
});

test('active, contradictory or missing latest native execution facts cannot settle a reservation', async (t) => {
  const variants = [
    [
      'active goal',
      (state) => {
        state.goal.status = 'active';
      },
    ],
    [
      'active thread',
      (state) => {
        state.active = true;
      },
    ],
    [
      'latest turn in progress',
      (state) => {
        state.turns[0].status = 'inProgress';
      },
    ],
    [
      'second latest turn in progress',
      (state) => {
        state.turns.push(nativeTurn('other-active', 'inProgress'));
      },
    ],
    [
      'known history omitted',
      (state) => {
        state.turns = [];
      },
    ],
    [
      'idle with waiting flags',
      (state) => {
        state.beforeCall = ({ message, send }) => {
          if (message.method !== 'thread/read') return false;
          send({
            thread: {
              id: state.threadId,
              cwd: state.cwd,
              status: { type: 'idle', activeFlags: ['waitingOnApproval'] },
            },
          });
          return true;
        };
      },
    ],
  ];
  for (const [name, mutate] of variants)
    await t.test(name, async (t) => {
      const f = await setup(t);
      mutate(f.replacement.state);
      await rejectReconciliation(f, /active, changed, or not verifiably terminated/);
    });
});

test('read refusal never falls back to resuming, starting, changing policy or accepting stale evidence', async (t) => {
  for (const method of ['thread/read', 'thread/goal/get', 'thread/turns/list'])
    await t.test(method, async (t) => {
      const f = await setup(t);
      f.replacement.state.beforeCall = ({ message, error }) => {
        if (message.method !== method) return false;
        error();
        return true;
      };
      await rejectReconciliation(f, /Native host rejected request/);
    });
});

test('a last-sample identity or execution change invalidates an earlier terminal sample', async (t) => {
  for (const change of ['goal-identity', 'active-thread', 'active-turn'])
    await t.test(change, async (t) => {
      const f = await setup(t);
      let reads = 0;
      f.replacement.state.beforeCall = ({ message, state }) => {
        if (message.method === 'thread/read' && ++reads === 2) {
          if (change === 'goal-identity') state.goal.createdAt += 1;
          if (change === 'active-thread') state.active = true;
          if (change === 'active-turn') state.turns[0].status = 'inProgress';
        }
        return false;
      };
      await rejectReconciliation(f, /active, changed, or not verifiably terminated/);
      assert.equal(
        reads,
        2,
        'the negative fact is introduced only after the first complete sample',
      );
    });
});

test('a different socket at the same pathname invalidates otherwise matching last-read evidence', async (t) => {
  const f = await setup(t);
  const impostor = await f.createHost();
  let pages = 0;
  f.replacement.state.beforeCall = async ({ message }) => {
    if (message.method === 'thread/turns/list' && ++pages === 2)
      await rename(impostor.socket, f.replacement.socket);
    return false;
  };
  await rejectReconciliation(f, /replacement endpoint changed during reconciliation/);
  assert.equal(pages, 2);
  assert.equal(
    impostor.calls.length,
    0,
    'the replacement pathname never receives a control or recovery attempt',
  );
});

test('missing terminal baseline or mismatched request bindings are rejected before connecting to another host', async (t) => {
  for (const baseline of ['active', 'unconfirmed-paused'])
    await t.test(baseline, async (t) => {
      const f = await setup(t, { baseline });
      await rejectReconciliation(f, /no verified terminal baseline/);
      assert.equal(f.replacement.calls.length, 0);
    });
  for (const field of ['requestDigest', 'goalIdentityDigest'])
    await t.test(field, async (t) => {
      const f = await setup(t);
      f.input[field] = sha256('a different original binding');
      await rejectReconciliation(f, /no verified terminal baseline/);
      assert.equal(f.replacement.calls.length, 0);
    });
});

test('an unsolicited original-thread approval request cannot acquire a reply channel or terminal witness', async (t) => {
  for (const phase of ['initialize', 'thread/read'])
    await t.test(phase, async (t) => {
      const f = await setup(t);
      let sent = false;
      f.replacement.state.beforeCall = ({ message, state, ws }) => {
        if (!sent && message.method === phase) {
          sent = true;
          ws.send(
            JSON.stringify({
              id: 'replacement-approval',
              method: 'item/commandExecution/requestApproval',
              params: {
                threadId: state.threadId,
                turnId: 'original-turn',
                itemId: 'unexpected-command',
              },
            }),
          );
        }
        return false;
      };
      await rejectReconciliation(f);
      assert.equal(sent, true);
      assert.equal(
        f.replacement.calls.some((message) => message.id === 'replacement-approval'),
        false,
      );
    });
});

async function acknowledgedUnknown(t, { terminal = 'paused', ...options } = {}) {
  const f = await setup(t, { baseline: 'active', ...options });
  const acknowledgement = f.retained.goalAck;
  assert.ok(acknowledgement, 'the fixture has a durable native Goal acknowledgement');
  await retainGoalObservation(f.root, {
    ...f.retained.observation,
    observationId: randomUUID(),
    observedAt: new Date().toISOString(),
    goal: null,
    turns: [],
    historyComplete: false,
    historyIssue: null,
    issue:
      'The original native goal or terminal turn could not be verified through the connected host. No work was replayed.',
  });
  f.retained = await readHostGoal(f.root, task, f.id);
  assert.equal(f.retained.state, 'unknown');
  assert.equal(f.retained.goal, null);
  assert.equal(f.retained.goalIdentityDigest, null);
  assert.equal(f.retained.stopCheck, null);
  f.input = {
    ...f.input,
    goalIdentityDigest: nativeGoalIdentityDigest(acknowledgement.goal),
    identitySource: 'acknowledged-goal',
  };
  f.replacement.state.goal.status = terminal;
  f.replacement.state.active = false;
  f.replacement.state.turns = [
    nativeTurn('original-turn', terminal === 'complete' ? 'completed' : 'interrupted'),
  ];
  f.replacement.state.beforeCall = unloadedThread;
  f.archive = await bytesBelow(f.directory);
  return f;
}

test('explicit acknowledged-goal recovery reads a fresh terminal Goal without rewriting the unknown archive', async (t) => {
  for (const terminal of ['paused', 'complete'])
    await t.test(terminal, async (t) => {
      const f = await acknowledgedUnknown(t, { terminal });
      const reference = await f.bridge.reconcileTerminal(task, f.input);
      const witness = JSON.parse(await readFile(join(f.root, reference.file), 'utf8'));
      assert.equal(reference.digest, sha256(canonical(witness)));
      assert.equal(witness.identitySource, 'acknowledged-goal');
      assert.equal(witness.nextDeliveryId, f.input.nextDeliveryId);
      assert.equal(witness.goalIdentityDigest, f.input.goalIdentityDigest);
      assert.equal(witness.baselineStopped, false);
      assert.equal(witness.baselineIssue, f.retained.nativeIssue);
      assert.equal(
        witness.originalGoalAckDigest,
        sha256(await readFile(join(f.directory, 'goal-ack.json'))),
      );
      assert.equal(
        witness.originalRecordDigests['goal-dispatch.json'],
        sha256(await readFile(join(f.directory, 'goal-dispatch.json'))),
      );
      for (const original of [witness.originalEndpointFirst, witness.originalEndpointLast]) {
        assert.equal(original.state, 'absent');
        assert.equal(original.transport, 'ENOENT');
        assert.equal(original.payloadBytes, 0);
      }
      for (const sample of [witness.first, witness.last]) {
        assert.equal(sample.goal.status, terminal);
        assert.equal(nativeGoalIdentityDigest(sample.goal), f.input.goalIdentityDigest);
        assert.equal(sample.thread.status.type, 'notLoaded');
        assert.equal(sample.thread.status.activeFlags?.length ?? 0, 0);
        assert.ok(sample.latestTurns.every((turn) => turn.status !== 'inProgress'));
      }
      const after = await f.bridge.inspect(task, f.id);
      assert.equal(after.state, 'unknown');
      assert.equal(after.goal, null);
      assert.equal(after.stopCheck, null);
      assert.equal(after.nativeIssue, f.retained.nativeIssue);
      const count = f.replacement.calls.length;
      await assert.rejects(f.bridge.observe(task, f.id), /original native endpoint changed/);
      await assert.rejects(
        f.bridge.reply(task, f.id, {
          requestDigest: f.input.requestDigest,
          request: JSON.stringify('old-request'),
          basisDigest: '0'.repeat(64),
          turn: 'original-turn',
          decision: 'accept',
        }),
        /No matching connected native goal request/,
      );
      assert.equal(f.replacement.calls.length, count);
      await assertReadOnly(f);
    });
});

test('ACK recovery stays explicit and never treats an active current Goal as terminal', async (t) => {
  await t.test('omitted identitySource keeps the original terminal-baseline rule', async (t) => {
    const f = await acknowledgedUnknown(t);
    delete f.input.identitySource;
    await rejectReconciliation(f, /no verified terminal baseline/);
    assert.equal(f.replacement.calls.length, 0);
  });
  for (const [name, mutate] of [
    [
      'still active after its host exited',
      (state) => {
        state.goal.status = 'active';
      },
    ],
    [
      'loaded active thread',
      (state) => {
        state.beforeCall = undefined;
        state.active = true;
      },
    ],
    [
      'newest inProgress turn',
      (state) => {
        state.turns[0].status = 'inProgress';
      },
    ],
    [
      'second inProgress turn',
      (state) => {
        state.turns.push(nativeTurn('other-active', 'inProgress'));
      },
    ],
    [
      'known archived history omitted',
      (state) => {
        state.turns = [];
      },
    ],
    [
      'different Goal creation identity',
      (state) => {
        state.goal.createdAt += 1;
      },
    ],
    [
      'different objective',
      (state) => {
        state.goal.objective = 'A different authorized task.';
      },
    ],
    [
      'different cwd',
      (state) => {
        state.cwd = join(state.cwd, 'another-directory');
      },
    ],
    [
      'waiting native flags',
      (state) => {
        state.beforeCall = ({ message, send }) => {
          if (message.method !== 'thread/read') return false;
          send({
            thread: {
              id: state.threadId,
              cwd: state.cwd,
              status: { type: 'notLoaded', activeFlags: ['waitingOnApproval'] },
            },
          });
          return true;
        };
      },
    ],
  ])
    await t.test(name, async (t) => {
      const f = await acknowledgedUnknown(t);
      mutate(f.replacement.state);
      await rejectReconciliation(f, /active, changed, or not verifiably terminated/);
    });
});

test('ACK recovery requires the original endpoint to be unambiguously unavailable', async (t) => {
  await t.test('the original server is still live', async (t) => {
    const f = await acknowledgedUnknown(t, { closeOriginal: false });
    await rejectReconciliation(
      f,
      /original native endpoint is live, changed, or not verifiably unavailable/,
    );
    assert.equal(f.replacement.calls.length, 0);
  });
  await t.test('an unchanged stale socket refuses an empty transport connection', async (t) => {
    const f = await acknowledgedUnknown(t, { retainStaleSocket: true });
    const reference = await f.bridge.reconcileTerminal(task, f.input);
    const witness = JSON.parse(await readFile(join(f.root, reference.file), 'utf8'));
    for (const check of [witness.originalEndpointFirst, witness.originalEndpointLast]) {
      assert.equal(check.state, 'connection-refused');
      assert.equal(check.transport, 'ECONNREFUSED');
      assert.equal(check.payloadBytes, 0);
    }
    await assertReadOnly(f);
  });
  await t.test('another socket replaced the original pathname', async (t) => {
    const f = await acknowledgedUnknown(t);
    const other = await f.createHost();
    await mkdir(dirname(f.oldHost.socket), { recursive: true, mode: 0o700 });
    t.after(() => rm(dirname(f.oldHost.socket), { recursive: true, force: true }));
    await rename(other.socket, f.oldHost.socket);
    await rejectReconciliation(f, /original native endpoint was replaced/);
    assert.equal(f.replacement.calls.length, 0);
    assert.equal(other.calls.length, 0);
  });
  await t.test('original socket permissions no longer establish its identity', async (t) => {
    const f = await acknowledgedUnknown(t, { retainStaleSocket: true });
    await chmod(f.oldHost.socket, 0o666);
    await rejectReconciliation(f, /Codex socket must be owned by this user and inaccessible/);
    assert.equal(f.replacement.calls.length, 0);
  });
});

test('ACK recovery rechecks both original availability and fresh terminal evidence before retaining a witness', async (t) => {
  await t.test('a new endpoint appeared at the old pathname during the read', async (t) => {
    const f = await acknowledgedUnknown(t);
    const other = await f.createHost();
    await mkdir(dirname(f.oldHost.socket), { recursive: true, mode: 0o700 });
    t.after(() => rm(dirname(f.oldHost.socket), { recursive: true, force: true }));
    let pages = 0;
    f.replacement.state.beforeCall = async (context) => {
      if (context.message.method === 'thread/turns/list' && ++pages === 2)
        await rename(other.socket, f.oldHost.socket);
      return unloadedThread(context);
    };
    await rejectReconciliation(f, /original native endpoint was replaced/);
    assert.equal(pages, 2);
    assert.equal(other.calls.length, 0);
  });
  await t.test('the later fresh sample is active', async (t) => {
    const f = await acknowledgedUnknown(t);
    let reads = 0;
    f.replacement.state.beforeCall = (context) => {
      if (context.message.method === 'thread/read' && ++reads === 2)
        context.state.goal.status = 'active';
      return unloadedThread(context);
    };
    await rejectReconciliation(f, /active, changed, or not verifiably terminated/);
    assert.equal(reads, 2);
  });
  await t.test('an older successful witness cannot satisfy another read', async (t) => {
    const f = await acknowledgedUnknown(t);
    const first = await f.bridge.reconcileTerminal(task, f.input);
    const second = await f.bridge.reconcileTerminal(task, f.input);
    assert.notEqual(first.file, second.file);
    assert.equal(calls(f.replacement, 'initialize').length, 2);
    f.replacement.state.goal.status = 'active';
    await rejectReconciliation(f, /active, changed, or not verifiably terminated/);
    assert.equal(calls(f.replacement, 'initialize').length, 3);
  });
});

test('ACK recovery refuses missing or contradictory durable acknowledgement records before native reads', async (t) => {
  const variants = [
    ['missing acknowledgement', async (f) => rm(join(f.directory, 'goal-ack.json'))],
    [
      'mismatched native digest',
      async (f) => {
        const path = join(f.directory, 'goal-ack.json');
        const value = JSON.parse(await readFile(path, 'utf8'));
        value.requestDigest = sha256('other-request');
        await writeFile(path, JSON.stringify(value) + '\n');
      },
    ],
    [
      'different acknowledged createdAt',
      async (f) => {
        const path = join(f.directory, 'goal-ack.json');
        const value = JSON.parse(await readFile(path, 'utf8'));
        value.goal.createdAt += 1;
        await writeFile(path, JSON.stringify(value) + '\n');
      },
    ],
    [
      'contradictory observation anchor',
      async (f) => {
        const value = structuredClone(f.retained.goalAck);
        value.goal.createdAt += 1;
        await writeFile(join(f.directory, 'goal-observed.json'), JSON.stringify(value) + '\n');
      },
    ],
  ];
  for (const [name, mutate] of variants)
    await t.test(name, async (t) => {
      const f = await acknowledgedUnknown(t);
      await mutate(f);
      f.archive = await bytesBelow(f.directory);
      await rejectReconciliation(f, /no intact acknowledged goal identity/);
      assert.equal(f.replacement.calls.length, 0);
    });
});

test('ACK recovery fingerprints original ACK and dispatch bytes across its fresh reads', async (t) => {
  for (const file of [
    'goal-ack.json',
    'goal-dispatch.json',
    'thread-ack.json',
    'goal-observed.json',
  ])
    await t.test(file, async (t) => {
      const f = await acknowledgedUnknown(t);
      let changed = false;
      f.replacement.state.beforeCall = async (context) => {
        if (context.message.method === 'thread/turns/list' && !changed) {
          changed = true;
          const path = join(f.directory, file);
          const value =
            file === 'goal-observed.json'
              ? structuredClone(f.retained.goalAck)
              : JSON.parse(await readFile(path, 'utf8'));
          const field = file === 'goal-dispatch.json' ? 'attemptedAt' : 'observedAt';
          value[field] = new Date(Date.parse(value[field]) + 1).toISOString();
          await writeFile(path, JSON.stringify(value) + '\n');
        }
        return unloadedThread(context);
      };
      const witnesses = await witnessFiles(f);
      await assert.rejects(
        f.bridge.reconcileTerminal(task, f.input),
        /Original records or replacement endpoint changed/,
      );
      assert.equal(changed, true);
      assert.deepEqual(await witnessFiles(f), witnesses);
      const after = await bytesBelow(f.directory);
      const delta = [...new Set([...Object.keys(f.archive), ...Object.keys(after)])].filter(
        (name) => f.archive[name] !== after[name],
      );
      assert.deepEqual(
        delta,
        [file],
        'only the test-injected record change exists; recovery writes no archive',
      );
      f.archive = after;
      await assertReadOnly(f);
    });
});

test('ACK recovery never answers an unsolicited request, including during initialize', async (t) => {
  for (const phase of ['initialize', 'thread/read'])
    await t.test(phase, async (t) => {
      const f = await acknowledgedUnknown(t);
      let sent = false;
      f.replacement.state.beforeCall = (context) => {
        if (!sent && context.message.method === phase) {
          sent = true;
          context.ws.send(
            JSON.stringify({
              id: 'ack-recovery-approval',
              method: 'item/commandExecution/requestApproval',
              params: {
                threadId: context.state.threadId,
                turnId: 'original-turn',
                itemId: 'unexpected-command',
              },
            }),
          );
        }
        return unloadedThread(context);
      };
      await rejectReconciliation(f);
      assert.equal(sent, true);
      assert.equal(
        f.replacement.calls.some((message) => message.id === 'ack-recovery-approval'),
        false,
      );
    });
});
