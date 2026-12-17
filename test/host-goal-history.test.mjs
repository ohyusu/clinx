import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { nativeGoalFixture, nativeTurn, untilGoal } from './host-goal-fixture.mjs';
import { reviewHostGoals } from '../dist/review-host-goals.js';
import {
  hostGoalPath,
  readHostGoal,
  readHostGoalHistoryPage,
  retainGoalObservation,
  retainNativeGoalTurn,
} from '../dist/host-goal-records.js';
import { canonical, sha256 } from '../dist/files.js';
import {
  openGoalHistory,
  goalHistoryEntry,
  goalHistoryEntryEvidence,
} from '../dist/host-goal-history.js';

const task = 'change';
const turns = (count, prefix = 'turn') =>
  Array.from({ length: count }, (_, index) =>
    nativeTurn(prefix + '-' + String(count - index).padStart(4, '0')),
  );
const replay = (f) => {
  assert.equal(f.calls.filter((m) => m.method === 'thread/start').length, 1);
  assert.equal(
    f.calls.filter((m) => m.method === 'thread/goal/set' && m.params.objective !== undefined)
      .length,
    1,
  );
  assert.equal(
    f.calls.filter((m) => ['turn/start', 'thread/resume', 'thread/goal/clear'].includes(m.method))
      .length,
    0,
  );
};
async function setup(t, state = {}) {
  let bridge;
  t.after(() => bridge?.detach());
  const f = await nativeGoalFixture(t, { state });
  bridge = await reviewHostGoals(f.root, f.socket, true);
  const id = randomUUID();
  const prepared = await bridge.prepare(task, {
    id,
    source: 'main',
    locale: 'en',
    objective: 'Finish the entire authorized requirement.',
    handoff: 'Keep the complete original requirement and existing permissions.\n',
    contextDigest: sha256('history-context'),
    taskDigest: sha256('history-task'),
  });
  await bridge.start(task, {
    id,
    requestDigest: prepared.requestDigest,
    policyDigest: prepared.policyDigest,
  });
  return {
    ...f,
    id,
    directory: join(f.root, hostGoalPath(task, id)),
    get bridge() {
      return bridge;
    },
    async reopen() {
      await bridge.detach();
      bridge = await reviewHostGoals(f.root, f.socket, true);
      return bridge;
    },
  };
}
async function settled(f, complete = true) {
  return untilGoal(async () => {
    const view = await f.bridge.inspect(task, f.id);
    return (
      view.observation &&
      view.history &&
      !view.nativeIssue &&
      !view.historyPending &&
      (!complete || view.historyComplete) &&
      view
    );
  }, 20000);
}
async function allPages(f) {
  let cursor,
    count = 0;
  const found = new Map();
  do {
    const page = await readHostGoalHistoryPage(f.root, task, f.id, cursor ? { cursor } : {});
    assert.ok(page.turns.length <= 8);
    for (const ref of page.turns) {
      assert.equal(found.has(ref.turnId), false, 'A snapshot must not repeat a native turn');
      found.set(ref.turnId, ref);
    }
    cursor = page.nextCursor;
    assert.ok(++count < 1000, 'The fixture page cursor must make progress');
  } while (cursor);
  return found;
}
const completeOnSet = async ({ state }) => {
  state.goal.status = 'complete';
  state.active = false;
};

test('a completed goal backfills 121 turns without another native event and preserves stable archive cursors', async (t) => {
  const originals = turns(121);
  const f = await setup(t, { initialTurns: originals, afterSet: completeOnSet });
  const view = await settled(f);
  assert.equal(view.goal.status, 'complete');
  assert.ok(f.calls.filter((m) => m.method === 'thread/turns/list').length > 8);
  const first = await readHostGoalHistoryPage(f.root, task, f.id);
  assert.ok(first.nextCursor);
  const found = await allPages(f);
  assert.equal(found.size, 121);
  const early = await readHostGoalHistoryPage(f.root, task, f.id, { turn: originals.at(-1).id });
  assert.equal(early.turns[0].turnId, originals.at(-1).id);
  await f.bridge.observe(task, f.id);
  const repeated = await readHostGoalHistoryPage(f.root, task, f.id);
  assert.equal(
    repeated.snapshotDigest,
    first.snapshotDigest,
    'observedAt must not change an identical index',
  );
  assert.deepEqual(
    await readHostGoalHistoryPage(f.root, task, f.id, { cursor: first.currentCursor }),
    first,
  );
  replay(f);
});

test('a persisted 80-turn checkpoint resumes after restart and a burst of 110 new turns leaves no head gap', async (t) => {
  let release, blocked;
  const hold = new Promise((resolve) => {
    release = resolve;
  });
  const reached = new Promise((resolve) => {
    blocked = resolve;
  });
  let gate = true;
  const old = turns(121, 'old');
  const f = await setup(t, {
    initialTurns: old,
    beforeCall: async ({ message }) => {
      if (gate && message.method === 'thread/turns/list' && message.params.cursor === 'page-80') {
        gate = false;
        blocked();
        await hold;
      }
      return false;
    },
  });
  await reached;
  const checkpoint = await readHostGoal(f.root, task, f.id);
  assert.equal(checkpoint.history.tail.cursor, 'page-80');
  await f.bridge.detach();
  release();
  const added = turns(110, 'new');
  f.state.turns = [...added, ...old];
  f.state.goal.status = 'complete';
  f.state.active = false;
  await f.reopen();
  const calls = f.calls.length;
  await f.bridge.inspect(task, f.id);
  assert.equal(f.calls.length, calls, 'Cold inspection never calls the native host');
  await f.bridge.observe(task, f.id);
  await settled(f);
  const found = await allPages(f);
  assert.equal(found.size, 231);
  for (const turn of [...added, ...old]) assert.ok(found.has(turn.id), turn.id);
  assert.ok(f.calls.slice(calls).some((m) => m.method === 'thread/turns/list' && m.params.cursor));
  replay(f);
});

test('a live burst larger than the newest page cannot starve old history or disappear between scans', async (t) => {
  let release, blocked;
  const hold = new Promise((resolve) => {
    release = resolve;
  });
  const reached = new Promise((resolve) => {
    blocked = resolve;
  });
  let gate = true;
  const old = turns(161, 'prior');
  const f = await setup(t, {
    initialTurns: old,
    beforeCall: async ({ message }) => {
      if (gate && message.method === 'thread/turns/list' && message.params.cursor === 'page-80') {
        gate = false;
        blocked();
        await hold;
      }
      return false;
    },
  });
  await reached;
  const added = turns(117, 'burst');
  f.state.turns = [...added, ...old];
  f.state.goal.status = 'complete';
  f.state.active = false;
  f.event('turn/started', {
    threadId: f.state.threadId,
    turn: nativeTurn('burst-notification', 'inProgress'),
  });
  release();
  await settled(f);
  const found = await allPages(f);
  assert.equal(found.size, 278);
  for (const turn of [...added, ...old]) assert.ok(found.has(turn.id), turn.id);
  replay(f);
});

test('aggregate pages shrink and an oversized native original records a gap while all later turns remain accessible', async (t) => {
  const oversized = nativeTurn('oversized-first', 'completed', 'x'.repeat(5 * 1024 * 1024));
  const normal = turns(12, 'large').map((turn) => ({
    ...turn,
    items: [{ ...turn.items[0], text: 'y'.repeat(550 * 1024) }],
  }));
  const f = await setup(t, { initialTurns: [oversized, ...normal], afterSet: completeOnSet });
  const view = await settled(f, false);
  assert.equal(view.historyComplete, false);
  assert.match(view.historyIssue, /original-read budget/);
  assert.ok(f.calls.some((m) => m.method === 'thread/turns/list' && m.params.limit === 1));
  const found = await allPages(f);
  assert.equal(found.size, normal.length);
  const missing = await readHostGoalHistoryPage(f.root, task, f.id, { turn: oversized.id });
  assert.equal(missing.turns.length, 0);
  assert.match(missing.historyIssue, /1 MiB/);
  const files = await readdir(join(f.directory, 'turns'));
  assert.equal(
    files.some((file) => file.startsWith(oversized.id + '-')),
    false,
    'Oversized originals are rejected before writing',
  );
  const counts = f.calls.length;
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(
    f.calls.length,
    counts,
    'An explicit oversized gap must not spin an empty automatic read loop',
  );
  replay(f);
});

test('a different native goal cannot reuse a retained history checkpoint or its page cursor', async (t) => {
  const f = await setup(t, { initialTurns: turns(3), afterSet: completeOnSet });
  await settled(f);
  const page = await readHostGoalHistoryPage(f.root, task, f.id);
  await f.bridge.detach();
  f.state.goal = { ...f.state.goal, createdAt: f.state.goal.createdAt + 1 };
  await f.reopen();
  const historyReads = f.calls.filter((m) => m.method === 'thread/turns/list').length;
  const view = await f.bridge.observe(task, f.id);
  assert.equal(view.state, 'unknown');
  assert.equal(f.calls.filter((m) => m.method === 'thread/turns/list').length, historyReads);
  await assert.rejects(readHostGoalHistoryPage(f.root, task, f.id, { cursor: page.currentCursor }));
  replay(f);
});

test('in-progress originals may finish while immutable old pages remain readable; terminal body conflicts fail closed', async (t) => {
  const first = nativeTurn('same-turn', 'inProgress', 'Working');
  const f = await setup(t, { initialTurns: [first] });
  await settled(f);
  const old = await readHostGoalHistoryPage(f.root, task, f.id, { turn: first.id });
  const oldBytes = await readFile(join(f.directory, old.turns[0].file));
  f.state.turns = [nativeTurn(first.id, 'completed', 'Complete with evidence')];
  f.state.goal.status = 'complete';
  f.state.active = false;
  await f.bridge.observe(task, f.id);
  await settled(f);
  const done = await readHostGoalHistoryPage(f.root, task, f.id, { turn: first.id });
  assert.equal(done.turns[0].state, 'completed');
  assert.notEqual(done.turns[0].digest, old.turns[0].digest);
  assert.deepEqual(
    await readHostGoalHistoryPage(f.root, task, f.id, { cursor: old.currentCursor }),
    old,
  );
  assert.deepEqual(await readFile(join(f.directory, old.turns[0].file)), oldBytes);
  f.state.turns = [nativeTurn(first.id, 'completed', 'A conflicting terminal body')];
  assert.equal((await f.bridge.observe(task, f.id)).state, 'unknown');
  await assert.rejects(readHostGoalHistoryPage(f.root, task, f.id, { turn: first.id }));
  assert.equal(sha256(await readFile(join(f.directory, done.turns[0].file))), done.turns[0].digest);
  replay(f);
});

test('legacy observation cursors remain readable when a new cumulative index is created', async (t) => {
  const f = await setup(t, { initialTurns: turns(12), afterSet: completeOnSet });
  const saved = await settled(f);
  const legacy = { ...saved.observation, observationId: randomUUID() };
  delete legacy.history;
  await retainGoalObservation(f.root, legacy);
  const first = await readHostGoalHistoryPage(f.root, task, f.id);
  assert.ok(first.currentCursor);
  await f.bridge.observe(task, f.id);
  await settled(f);
  assert.deepEqual(
    await readHostGoalHistoryPage(f.root, task, f.id, { cursor: first.currentCursor }),
    first,
  );
  replay(f);
});
test('a failed final goal identity check never publishes a cursor snapshot for unconfirmed originals', async (t) => {
  const f = await setup(t, { initialTurns: turns(2), afterSet: completeOnSet });
  await settled(f);
  const objects = join(f.directory, 'history', 'objects');
  const snapshots = async () => {
    const names = [];
    for (const name of await readdir(objects)) {
      const value = JSON.parse(await readFile(join(objects, name), 'utf8'));
      if (Object.hasOwn(value, 'index')) names.push(name);
    }
    return names.sort();
  };
  const before = await snapshots();
  f.state.turns = [nativeTurn('unconfirmed-new-turn'), ...f.state.turns];
  let reads = 0;
  f.state.beforeCall = async ({ message, state }) => {
    if (message.method === 'thread/goal/get' && ++reads === 2)
      state.goal = { ...state.goal, createdAt: state.goal.createdAt + 1 };
    return false;
  };
  assert.equal((await f.bridge.observe(task, f.id)).state, 'unknown');
  assert.deepEqual(await snapshots(), before);
  replay(f);
});

test('legacy exact reads reject conflicting witnessed terminal originals even when the current head matches', async (t) => {
  const f = await setup(t, {
    initialTurns: [nativeTurn('legacy-terminal')],
    afterSet: completeOnSet,
  });
  const saved = await settled(f);
  const legacy = { ...saved.observation, observationId: randomUUID() };
  delete legacy.history;
  await retainGoalObservation(f.root, legacy);
  const first = await readHostGoalHistoryPage(f.root, task, f.id, { turn: 'legacy-terminal' });
  const orphan = await retainNativeGoalTurn(
    f.root,
    saved.request,
    saved.goal,
    nativeTurn('unwitnessed-original'),
    new Date().toISOString(),
  );
  assert.ok(orphan.file);
  const unwitnessed = await retainNativeGoalTurn(
    f.root,
    saved.request,
    saved.goal,
    nativeTurn('legacy-terminal', 'completed', 'An unwitnessed body for an already archived turn'),
    new Date().toISOString(),
  );
  const forged = JSON.parse(Buffer.from(first.currentCursor, 'base64url').toString('utf8'));
  forged.exact = unwitnessed;
  forged.snapshotDigest = sha256(
    canonical({
      identity: {
        version: 1,
        id: f.id,
        taskId: task,
        requestDigest: saved.requestDigest,
        threadId: saved.threadId,
        goalIdentityDigest: saved.goalIdentityDigest,
      },
      observation: legacy,
      exact: unwitnessed,
    }),
  );
  await assert.rejects(
    readHostGoalHistoryPage(f.root, task, f.id, {
      cursor: Buffer.from(JSON.stringify(forged)).toString('base64url'),
    }),
    /not witnessed by a verified observation/,
  );

  await assert.rejects(
    readHostGoalHistoryPage(f.root, task, f.id, { turn: 'unwitnessed-original' }),
    /no verified archived observation/,
  );
  const alternate = await retainNativeGoalTurn(
    f.root,
    saved.request,
    saved.goal,
    nativeTurn('legacy-terminal', 'completed', 'A conflicting terminal original'),
    new Date().toISOString(),
  );
  await retainGoalObservation(f.root, {
    ...legacy,
    observationId: randomUUID(),
    turns: [alternate],
  });
  await retainGoalObservation(f.root, {
    ...legacy,
    observationId: randomUUID(),
  });
  await assert.rejects(
    readHostGoalHistoryPage(f.root, task, f.id, { turn: 'legacy-terminal' }),
    /conflicting retained originals/,
  );
  await assert.rejects(
    readHostGoalHistoryPage(f.root, task, f.id, { cursor: first.currentCursor }),
    /conflicting retained originals/,
  );
  replay(f);
});

const provisionalTurn = (id, text = null, status = 'interrupted') => ({
  ...nativeTurn(id, status, text ?? ''),
  completedAt: null,
  durationMs: null,
  items: text === null ? [] : nativeTurn(id, status, text).items,
});
const historyIdentity = (f, saved) => ({
  version: 1,
  id: f.id,
  taskId: task,
  requestDigest: saved.requestDigest,
  threadId: saved.threadId,
  goalIdentityDigest: saved.goalIdentityDigest,
});
async function immutableOriginals(directory) {
  const found = new Map();
  async function collect(relative) {
    for (const entry of await readdir(join(directory, relative), { withFileTypes: true })) {
      const path = join(relative, entry.name);
      if (entry.isDirectory()) await collect(path);
      else found.set(path, await readFile(join(directory, path)));
    }
  }
  for (const relative of ['turns', 'observations', join('history', 'objects')])
    await collect(relative);
  return found;
}
async function assertOriginalsUnchanged(directory, originals) {
  for (const [path, bytes] of originals)
    assert.deepEqual(await readFile(join(directory, path)), bytes, path);
}

test('a run06-shaped startup snapshot can gain output, run and finish without rewriting originals or old cursors', async (t) => {
  const first = provisionalTurn('startup-interrupted');
  const f = await setup(t, { initialTurns: [first] });
  await settled(f);
  const firstPage = await readHostGoalHistoryPage(f.root, task, f.id, { turn: first.id });
  const originals = await immutableOriginals(f.directory);
  const pages = [firstPage];
  const updates = [
    provisionalTurn(first.id, 'First observed output'),
    provisionalTurn(first.id, 'Working', 'inProgress'),
    nativeTurn(first.id, 'completed', 'Complete with verified evidence'),
  ];
  for (const turn of updates) {
    f.state.turns = [turn];
    if (turn.completedAt !== null) {
      f.state.goal.status = 'complete';
      f.state.active = false;
    }
    const view = await f.bridge.observe(task, f.id);
    assert.equal(view.nativeIssue, null);
    await settled(f);
    const current = await readHostGoalHistoryPage(f.root, task, f.id, { turn: first.id });
    assert.notEqual(current.turns[0].digest, pages.at(-1).turns[0].digest);
    const raw = JSON.parse(await readFile(join(f.directory, current.turns[0].file), 'utf8'));
    assert.deepEqual(raw.turn, turn);
    pages.push(current);
  }
  for (const page of pages)
    assert.deepEqual(
      await readHostGoalHistoryPage(f.root, task, f.id, { cursor: page.currentCursor }),
      page,
    );
  await assertOriginalsUnchanged(f.directory, originals);
  const done = pages.at(-1);
  const doneBytes = await readFile(join(f.directory, done.turns[0].file));
  f.state.turns = [nativeTurn(first.id, 'completed', 'A changed completed body')];
  assert.equal((await f.bridge.observe(task, f.id)).state, 'unknown');
  assert.deepEqual(await readFile(join(f.directory, done.turns[0].file)), doneBytes);
  await assertOriginalsUnchanged(f.directory, originals);
  replay(f);
});

test('a completion field missing from a retained terminal status never authorizes replacement', async (t) => {
  for (const status of ['interrupted', 'completed', 'failed'])
    await t.test(status, async (t) => {
      const original = nativeTurn('legacy-no-completion', status);
      delete original.completedAt;
      const f = await setup(t, { initialTurns: [original] });
      await settled(f);
      const page = await readHostGoalHistoryPage(f.root, task, f.id, { turn: original.id });
      const bytes = await readFile(join(f.directory, page.turns[0].file));
      f.state.turns = [
        nativeTurn(original.id, 'completed', 'A later body without a provisional proof'),
      ];
      assert.equal((await f.bridge.observe(task, f.id)).state, 'unknown');
      assert.deepEqual(await readFile(join(f.directory, page.turns[0].file)), bytes);
      replay(f);
    });
});

test('an explicit in-progress original keeps its legacy missing-field contract without accepting a contradictory completion', async (t) => {
  await t.test('missing completion can advance', async (t) => {
    const original = nativeTurn('legacy-running', 'inProgress', 'Still running');
    delete original.completedAt;
    const f = await setup(t, { initialTurns: [original] });
    await settled(f);
    const old = await readHostGoalHistoryPage(f.root, task, f.id, { turn: original.id });
    const bytes = await readFile(join(f.directory, old.turns[0].file));
    f.state.turns = [nativeTurn(original.id, 'completed', 'Finished with evidence')];
    f.state.goal.status = 'complete';
    f.state.active = false;
    assert.equal((await f.bridge.observe(task, f.id)).nativeIssue, null);
    await settled(f);
    const done = await readHostGoalHistoryPage(f.root, task, f.id, { turn: original.id });
    assert.equal(done.turns[0].state, 'completed');
    assert.notEqual(done.turns[0].digest, old.turns[0].digest);
    assert.deepEqual(
      await readHostGoalHistoryPage(f.root, task, f.id, { cursor: old.currentCursor }),
      old,
    );
    assert.deepEqual(await readFile(join(f.directory, old.turns[0].file)), bytes);
    replay(f);
  });
  await t.test('a contradictory non-null completion stays locked', async (t) => {
    const original = { ...nativeTurn('inconsistent-running', 'inProgress'), completedAt: 2 };
    const f = await setup(t, { initialTurns: [original] });
    await settled(f);
    const old = await readHostGoalHistoryPage(f.root, task, f.id, { turn: original.id });
    const bytes = await readFile(join(f.directory, old.turns[0].file));
    f.state.turns = [nativeTurn(original.id, 'completed', 'A contradictory replacement')];
    assert.equal((await f.bridge.observe(task, f.id)).state, 'unknown');
    assert.deepEqual(await readFile(join(f.directory, old.turns[0].file)), bytes);
    replay(f);
  });
});

test('a gap with no complete original is not unlocked even when its old status was in progress', async (t) => {
  const large = nativeTurn('unarchived-gap', 'inProgress', 'x'.repeat(1100 * 1024));
  const f = await setup(t, { initialTurns: [large] });
  const saved = await settled(f, false);
  assert.equal(saved.historyComplete, false);
  const work = await openGoalHistory(f.root, historyIdentity(f, saved), saved.history.snapshot);
  const entry = await goalHistoryEntry(work, large.id);
  assert.equal(entry.kind, 'gap');
  assert.equal(await goalHistoryEntryEvidence(work, entry), 'unverified');
  f.state.turns = [nativeTurn(large.id, 'completed', 'Smaller replacement')];
  assert.equal((await f.bridge.observe(task, f.id)).state, 'unknown');
  replay(f);
});

test('provisional qualification verifies the saved original hash, bindings and reference fields', async (t) => {
  const first = provisionalTurn('bound-startup');
  const f = await setup(t, { initialTurns: [first] });
  const saved = await settled(f);
  await f.bridge.detach();
  const work = await openGoalHistory(f.root, historyIdentity(f, saved), saved.history.snapshot);
  const entry = await goalHistoryEntry(work, first.id);
  assert.equal(await goalHistoryEntryEvidence(work, entry), 'provisional');
  const originalBytes = await readFile(join(f.directory, entry.reference.file));
  const original = JSON.parse(originalBytes);
  const cases = [
    [
      'delivery',
      (record) => {
        record.id = randomUUID();
      },
    ],
    [
      'task',
      (record) => {
        record.taskId = 'other-task';
      },
    ],
    [
      'request',
      (record) => {
        record.requestDigest = 'b'.repeat(64);
      },
    ],
    [
      'thread',
      (record) => {
        record.threadId = randomUUID();
      },
    ],
    [
      'goal',
      (record) => {
        record.goalIdentityDigest = 'c'.repeat(64);
      },
    ],
    [
      'turn',
      (record) => {
        record.turn.id = 'another-turn';
      },
    ],
    [
      'state',
      (record) => {
        record.turn.status = 'completed';
      },
    ],
    [
      'items-view',
      (record) => {
        record.turn.itemsView = 'summary';
      },
    ],
    [
      'invalid-completion',
      (record) => {
        record.turn.completedAt = 'not-a-time';
      },
    ],
  ];
  for (const [label, mutate] of cases) {
    const record = structuredClone(original);
    mutate(record);
    const bytes = JSON.stringify(record) + '\n';
    const file = 'turns/probe-' + label + '-' + sha256(bytes) + '.json';
    await writeFile(join(f.directory, file), bytes, { flag: 'wx' });
    const forged = {
      ...entry,
      rawDigest: sha256(canonical(record.turn)),
      reference: { ...entry.reference, file, digest: sha256(bytes) },
    };
    await assert.rejects(goalHistoryEntryEvidence(work, forged), undefined, label);
  }
  await assert.rejects(goalHistoryEntryEvidence(work, { ...entry, rawDigest: 'd'.repeat(64) }));
  await assert.rejects(
    goalHistoryEntryEvidence(work, {
      ...entry,
      reference: { ...entry.reference, digest: 'e'.repeat(64) },
    }),
  );
  await assert.rejects(
    goalHistoryEntryEvidence(work, {
      ...entry,
      reference: { ...entry.reference, file: 'turns/missing-' + 'f'.repeat(64) + '.json' },
    }),
  );
  assert.deepEqual(await readFile(join(f.directory, entry.reference.file)), originalBytes);
  replay(f);
});

test('an unchanged provisional turn is not a stable pagination anchor that hides later output', async (t) => {
  const originals = Array.from({ length: 16 }, (_, index) =>
    provisionalTurn('pending-' + String(16 - index).padStart(4, '0')),
  );
  const target = originals.at(-2);
  const f = await setup(t, { initialTurns: originals });
  await settled(f);
  const before = await readHostGoalHistoryPage(f.root, task, f.id, { turn: target.id });
  const oldBytes = await readFile(join(f.directory, before.turns[0].file));
  const calls = f.calls.length;
  f.state.turns = [
    nativeTurn('newest-turn'),
    ...originals.map((turn) =>
      turn.id === target.id ? provisionalTurn(turn.id, 'Output beyond the first page') : turn,
    ),
  ];
  await f.bridge.observe(task, f.id);
  await settled(f);
  assert.ok(
    f.calls
      .slice(calls)
      .some(
        (message) => message.method === 'thread/turns/list' && message.params.cursor === 'page-10',
      ),
  );
  const after = await readHostGoalHistoryPage(f.root, task, f.id, { turn: target.id });
  assert.notEqual(after.turns[0].digest, before.turns[0].digest);
  const raw = JSON.parse(await readFile(join(f.directory, after.turns[0].file), 'utf8'));
  assert.equal(raw.turn.items[0].text, 'Output beyond the first page');
  assert.deepEqual(
    await readHostGoalHistoryPage(f.root, task, f.id, { cursor: before.currentCursor }),
    before,
  );
  assert.deepEqual(await readFile(join(f.directory, before.turns[0].file)), oldBytes);
  replay(f);
});

test('legacy exact reads select later provisional observations and preserve their pinned old cursors', async (t) => {
  const first = provisionalTurn('legacy-startup');
  const f = await setup(t, { initialTurns: [first] });
  const saved = await settled(f);
  await f.bridge.detach();
  const legacy = { ...saved.observation, observationId: randomUUID() };
  delete legacy.history;
  await retainGoalObservation(f.root, legacy);
  const old = await readHostGoalHistoryPage(f.root, task, f.id, { turn: first.id });
  const oldBytes = await readFile(join(f.directory, old.turns[0].file));
  const time = Date.now() + 1000;
  const sequence = [
    provisionalTurn(first.id, 'First legacy output'),
    provisionalTurn(first.id, 'Legacy work advancing', 'inProgress'),
    nativeTurn(first.id, 'completed', 'Legacy completion'),
  ];
  for (const [index, turn] of sequence.entries()) {
    const observedAt = new Date(time + index * 1000).toISOString();
    const reference = await retainNativeGoalTurn(
      f.root,
      saved.request,
      saved.goal,
      turn,
      observedAt,
    );
    await retainGoalObservation(f.root, {
      ...legacy,
      observationId: randomUUID(),
      observedAt,
      turns: [reference],
    });
    const page = await readHostGoalHistoryPage(f.root, task, f.id, { turn: first.id });
    assert.deepEqual(page.turns, [reference]);
    assert.deepEqual(
      await readHostGoalHistoryPage(f.root, task, f.id, { cursor: old.currentCursor }),
      old,
    );
    assert.deepEqual(await readFile(join(f.directory, old.turns[0].file)), oldBytes);
  }
  replay(f);
});

test('legacy exact reads do not discard a conflicting original with missing completion evidence', async (t) => {
  const first = nativeTurn('legacy-unverified', 'interrupted');
  delete first.completedAt;
  const f = await setup(t, { initialTurns: [first] });
  const saved = await settled(f);
  await f.bridge.detach();
  const legacy = { ...saved.observation, observationId: randomUUID() };
  delete legacy.history;
  await retainGoalObservation(f.root, legacy);
  const old = await readHostGoalHistoryPage(f.root, task, f.id, { turn: first.id });
  const reference = await retainNativeGoalTurn(
    f.root,
    saved.request,
    saved.goal,
    nativeTurn(first.id, 'completed', 'A conflicting body'),
    new Date().toISOString(),
  );
  await retainGoalObservation(f.root, {
    ...legacy,
    observationId: randomUUID(),
    turns: [reference],
  });
  await assert.rejects(
    readHostGoalHistoryPage(f.root, task, f.id, { turn: first.id }),
    /conflicting retained originals/,
  );
  await assert.rejects(
    readHostGoalHistoryPage(f.root, task, f.id, { cursor: old.currentCursor }),
    /conflicting retained originals/,
  );
  replay(f);
});
