import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, rm, symlink, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, contract, json } from './helpers.mjs';
import { checkpoint, taskSummaryPages } from '../dist/task.js';
import { openWorkspace } from '../dist/workspace.js';
import { readProductWorkList, readProductWorkOverview } from '../dist/product-workspace.js';
import { productWorkspaceRoute } from '../dist/product-workspace-routes.js';

async function setup(t) {
  const root = await realpath(await fixture());
  t.after(() => rm(root, { recursive: true, force: true }));
  const old = new Date('2020-01-01T00:00:00.000Z');
  await utimes(join(root, 'clinx/tasks/change/contract.json'), old, old);
  return root;
}

async function savedTask(root, id, time = '2020-01-01T00:00:00.000Z') {
  const path = join(root, 'clinx/tasks', id, 'contract.json');
  await json(path, { ...contract(), id, title: id });
  const date = new Date(time);
  await utimes(path, date, date);
}

async function tasks(root, count) {
  for (let offset = 0; offset < count; offset += 10)
    await Promise.all(
      Array.from({ length: Math.min(10, count - offset) }, (_, index) =>
        savedTask(root, 'a-' + String(offset + index).padStart(3, '0')),
      ),
    );
}

function call(root, target, method = 'GET') {
  const url = new URL(target, 'http://localhost');
  return productWorkspaceRoute(
    { root, method, pathname: url.pathname, searchParams: url.searchParams },
    { options: {} },
  );
}

test('home ranks all saved work and finds attention beyond the first lexical page', async (t) => {
  const root = await setup(t);
  await tasks(root, 60);
  await savedTask(root, 'z-recent', '2025-01-01T00:00:00.000Z');
  await savedTask(root, 'z-blocked');
  await checkpoint(await openWorkspace(root), 'z-blocked', {
    focus: 'contract',
    state: 'blocked',
    summary: 'A specific decision is needed',
    next: 'Resolve the delivery scope',
    blockers: ['Choose which behavior to preserve'],
  });
  const page = await readProductWorkList(root, { limit: 50 });
  assert.equal(
    page.items.some((item) => item.id.startsWith('z-')),
    false,
  );
  assert.ok(page.nextAfter);

  const overview = await readProductWorkOverview(root);
  assert.equal(overview.coverage.complete, true);
  assert.equal(overview.coverage.scanned, 63);
  assert.equal(overview.coverage.unreadable, 0);
  assert.deepEqual(overview.coverage.issues, []);
  assert.equal(overview.recent.items.length, 6);
  assert.equal(overview.recent.more, true);
  assert.deepEqual(
    overview.recent.items.slice(0, 2).map((item) => item.id),
    ['z-blocked', 'z-recent'],
  );
  assert.deepEqual(
    overview.attention.items.map((item) => item.id),
    ['z-blocked'],
  );
  assert.equal(overview.attention.more, false);
  assert.equal(overview.attention.items[0].state, 'blocked');
  assert.equal(overview.attention.items[0].href, '/app/work/z-blocked');
});

test('home keeps a bounded preview without treating remaining known work as unreadable', async (t) => {
  const root = await setup(t);
  for (let index = 0; index < 8; index++) {
    const id = 'needs-review-' + index;
    await savedTask(root, id);
    await checkpoint(await openWorkspace(root), id, {
      focus: 'contract',
      state: 'handoff',
      summary: 'Ready for another person',
      next: 'Review the saved result',
    });
  }
  const overview = await readProductWorkOverview(root);
  assert.equal(overview.recent.items.length, 6);
  assert.equal(overview.attention.items.length, 6);
  assert.equal(overview.attention.more, true);
  assert.equal(overview.coverage.scanned, 9);
  assert.equal(overview.coverage.complete, true);
  assert.equal(overview.coverage.unreadable, 0);
});

test('a fixed identity snapshot finishes without following tasks added between summary pages', async (t) => {
  const root = await setup(t);
  await tasks(root, 205);
  const pages = taskSummaryPages(root);
  const first = await pages.next();
  assert.equal(first.done, false);
  assert.equal(first.value.tasks.length, 200);
  await savedTask(root, 'zz-created-during-read', '2025-01-01T00:00:00.000Z');
  const ids = first.value.tasks.map((item) => item.id);
  for await (const page of pages) {
    assert.ok(page.tasks.length <= 200);
    ids.push(...page.tasks.map((item) => item.id));
  }
  assert.equal(ids.length, 206);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.includes('zz-created-during-read'), false);
  const refreshed = await readProductWorkOverview(root);
  assert.equal(refreshed.recent.items[0].id, 'zz-created-during-read');
  assert.equal(refreshed.coverage.scanned, 207);
});

test('unreadable saved work remains attention and does not erase healthy recent work', async (t) => {
  const root = await setup(t);
  await savedTask(root, 'z-good', '2025-01-01T00:00:00.000Z');
  await json(join(root, 'clinx/tasks/z-broken/contract.json'), { version: 1, id: 'z-broken' });
  const overview = await readProductWorkOverview(root);
  assert.equal(overview.coverage.complete, true);
  assert.equal(overview.coverage.scanned, 3);
  assert.equal(overview.coverage.unreadable, 1);
  assert.equal(overview.recent.items[0].id, 'z-good');
  assert.deepEqual(
    overview.attention.items.map((item) => item.id),
    ['z-broken'],
  );
  assert.equal(overview.attention.items[0].state, 'attention');
  assert.equal(overview.attention.items[0].updatedAt, null);
});

test('a rejected history directory marks coverage incomplete without following its contents', async (t) => {
  const root = await setup(t);
  const outside = await setup(t);
  await savedTask(outside, 'outside-only');
  await mkdir(join(root, '.clinx'), { recursive: true });
  await symlink(join(outside, 'clinx/tasks'), join(root, '.clinx/evidence'), 'dir');
  const overview = await readProductWorkOverview(root);
  assert.equal(overview.coverage.complete, false);
  assert.equal(overview.coverage.scanned, 1);
  assert.equal(overview.coverage.issues.length, 1);
  assert.equal(overview.coverage.issues[0].path, '.clinx/evidence');
  assert.equal(
    overview.recent.items.some((item) => item.id === 'outside-only'),
    false,
  );
});

test('home is a read-only projection and rejects list filters or unknown views', async (t) => {
  const root = await setup(t);
  const home = await call(root, '/api/product/work?view=home');
  assert.equal(home.status, 200);
  assert.equal(home.body.recent.items[0].id, 'change');
  assert.equal(home.body.coverage.complete, true);
  for (const target of [
    '/api/product/work?view=home&after=change',
    '/api/product/work?view=home&limit=50',
    '/api/product/work?view=home&state=blocked',
    '/api/product/work?view=unknown',
    '/api/product/work?view=home&view=home',
  ]) {
    const result = await call(root, target);
    assert.equal(result.status, 400, target);
  }
  const unsupported = await call(root, '/api/product/work?view=home', 'PATCH');
  assert.equal(unsupported.status, 405);
  const ordinary = await call(root, '/api/product/work?limit=1');
  assert.equal(ordinary.status, 200);
  assert.ok(Array.isArray(ordinary.body.items));
  assert.equal(ordinary.body.recent, undefined);
});
function nativeSummary(task, overrides = {}) {
  const goal = {
    connected: true,
    observedAt: '2025-02-01T00:00:00.000Z',
    historyComplete: true,
    historyIssue: null,
    historyPending: false,
    nativeIssue: null,
    goalDispatched: true,
    turns: [{ output: { text: 'Original turn content must not enter the home payload.' } }],
  };
  return {
    version: 2,
    kind: 'delivery-delegation',
    driver: 'native-goal',
    taskId: task,
    id: '10000000-0000-4000-8000-000000000001',
    requestDigest: 'a'.repeat(64),
    state: 'running',
    nativeState: 'active',
    advancing: true,
    observationConnected: true,
    pendingRequests: 0,
    nativeWaiting: null,
    continuationBasis: null,
    ...overrides,
    nativeGoal: overrides.nativeGoal === null ? null : { ...goal, ...overrides.nativeGoal },
  };
}

function deliveryServices(summary) {
  return {
    options: {},
    owner: {
      deliveries: {
        summary,
        observe() {
          assert.fail('Home must never observe a native goal');
        },
        start() {
          assert.fail('Home must never start delivery');
        },
      },
    },
  };
}

test('home includes saved native delivery progress without a CLI checkpoint and reads each summary once', async (t) => {
  const root = await setup(t);
  for (const id of ['goal-running', 'goal-blocked', 'goal-review']) await savedTask(root, id);
  const values = {
    'goal-running': nativeSummary('goal-running'),
    'goal-blocked': nativeSummary('goal-blocked', {
      state: 'blocked',
      nativeState: 'usageLimited',
      advancing: false,
    }),
    'goal-review': nativeSummary('goal-review', {
      state: 'awaiting-review',
      nativeState: 'complete',
      advancing: false,
    }),
  };
  const calls = [];
  let active = 0;
  let maximumActive = 0;
  const services = deliveryServices(async (id) => {
    calls.push(id);
    active++;
    maximumActive = Math.max(maximumActive, active);
    await Promise.resolve();
    active--;
    return values[id] || null;
  });
  const overview = await readProductWorkOverview(root, services);
  assert.equal(overview.coverage.scanned, 4);
  assert.equal(overview.coverage.complete, true);
  assert.equal(overview.coverage.unreadable, 0);
  assert.equal(calls.length, 4);
  assert.equal(new Set(calls).size, 4);
  assert.equal(maximumActive, 1);
  const rows = new Map(overview.recent.items.map((row) => [row.id, row]));
  for (const id of Object.keys(values)) {
    assert.equal(rows.get(id).checkpoint, null);
    assert.equal(rows.get(id).updatedAt, '2025-02-01T00:00:00.000Z');
    assert.equal(rows.get(id).delivery.source, 'saved-observation');
    assert.equal(rows.get(id).delivery.taskId, id);
    assert.equal(rows.get(id).delivery.requestDigest, 'a'.repeat(64));
    assert.equal(rows.get(id).delivery.nativeGoal, undefined);
  }
  assert.equal(rows.get('goal-running').state, 'active');
  assert.equal(rows.get('goal-running').delivery.advancing, true);
  assert.equal(rows.get('goal-blocked').state, 'blocked');
  assert.equal(rows.get('goal-blocked').delivery.nativeState, 'usageLimited');
  assert.equal(rows.get('goal-review').state, 'handoff');
  assert.equal(rows.get('goal-review').delivery.state, 'awaiting-review');
  assert.deepEqual(overview.attention.items.map((row) => row.id).sort(), [
    'goal-blocked',
    'goal-review',
  ]);
  assert.equal(JSON.stringify(overview).includes('Original turn content'), false);
});

test('disconnected or incomplete native observations become attention without claiming current execution', async (t) => {
  const root = await setup(t);
  for (const id of ['goal-disconnected', 'goal-incomplete', 'goal-not-advancing'])
    await savedTask(root, id);
  const values = {
    'goal-disconnected': nativeSummary('goal-disconnected', {
      observationConnected: false,
      nativeGoal: { connected: false },
    }),
    'goal-incomplete': nativeSummary('goal-incomplete', {
      state: 'awaiting-review',
      nativeState: 'complete',
      nativeGoal: { historyComplete: false },
    }),
    'goal-not-advancing': nativeSummary('goal-not-advancing', { advancing: false }),
  };
  const overview = await readProductWorkOverview(
    root,
    deliveryServices(async (id) => values[id] || null),
  );
  const attention = new Map(overview.attention.items.map((row) => [row.id, row]));
  assert.equal(attention.size, 3);
  for (const id of ['goal-disconnected', 'goal-incomplete']) {
    assert.equal(attention.get(id).state, 'attention');
    assert.equal(attention.get(id).delivery.state, 'unknown');
    assert.equal(attention.get(id).delivery.incomplete, true);
    assert.equal(attention.get(id).delivery.advancing, false);
    assert.equal(attention.get(id).delivery.pendingRequests, 0);
    assert.equal(attention.get(id).delivery.nativeWaiting, null);
  }
  assert.equal(attention.get('goal-incomplete').delivery.recordedState, 'awaiting-review');
  assert.equal(attention.get('goal-not-advancing').delivery.state, 'running');
  assert.equal(attention.get('goal-not-advancing').delivery.advancing, false);
});

test('native summary failures and identity mismatches stay visible alongside healthy saved work', async (t) => {
  const root = await setup(t);
  for (const id of ['goal-good', 'goal-unreadable', 'goal-wrong-task']) await savedTask(root, id);
  const overview = await readProductWorkOverview(
    root,
    deliveryServices(async (id) => {
      if (id === 'goal-unreadable') throw new Error('Synthetic unreadable delivery');
      if (id === 'goal-wrong-task') return nativeSummary('different-task');
      return id === 'goal-good' ? nativeSummary(id) : null;
    }),
  );
  assert.equal(overview.coverage.complete, false);
  assert.equal(overview.coverage.scanned, 4);
  assert.equal(overview.coverage.unreadable, 2);
  assert.equal(overview.coverage.issues.length, 2);
  assert.equal(overview.recent.items[0].id, 'goal-good');
  const attention = new Map(overview.attention.items.map((row) => [row.id, row]));
  for (const id of ['goal-unreadable', 'goal-wrong-task']) {
    assert.equal(attention.get(id).state, 'attention');
    assert.match(attention.get(id).next, /交付记录暂时无法读取/);
    assert.equal(attention.get(id).delivery, undefined);
    assert.equal(attention.get(id).issues.length, 1);
  }
  assert.equal(JSON.stringify(overview).includes('Synthetic unreadable delivery'), false);
});

test('home distinguishes no delivery, explicit not-started work, and saved preparation', async (t) => {
  const root = await setup(t);
  for (const id of ['goal-not-started', 'goal-preparing']) await savedTask(root, id);
  const baseline = await readProductWorkOverview(root);
  assert.ok(baseline.recent.items.every((row) => row.state === 'unknown'));
  const notStarted = nativeSummary('goal-not-started', {
    state: 'failed',
    nativeState: null,
    nativeGoal: null,
    observationConnected: false,
    advancing: false,
    continuationBasis: {
      id: '10000000-0000-4000-8000-000000000001',
      requestDigest: 'a'.repeat(64),
    },
  });
  const preparing = nativeSummary('goal-preparing', {
    state: 'preparing',
    nativeState: null,
    nativeGoal: null,
    observationConnected: false,
    advancing: false,
  });
  const overview = await readProductWorkOverview(
    root,
    deliveryServices(async (id) =>
      id === 'goal-not-started' ? notStarted : id === 'goal-preparing' ? preparing : null,
    ),
  );
  const rows = new Map(overview.recent.items.map((row) => [row.id, row]));
  assert.equal(rows.get('change').state, 'unknown');
  assert.equal(rows.get('change').delivery, null);
  assert.equal(rows.get('change').updatedAt, '2020-01-01T00:00:00.000Z');
  assert.equal(rows.get('goal-not-started').delivery.notStarted, true);
  assert.equal(rows.get('goal-not-started').delivery.incomplete, false);
  assert.equal(rows.get('goal-not-started').delivery.state, 'failed');
  assert.equal(rows.get('goal-preparing').delivery.state, 'preparing');
  assert.equal(rows.get('goal-preparing').delivery.advancing, false);
  assert.equal(rows.get('goal-preparing').delivery.observedAt, null);
});

test('home route supplies read-only delivery services and keeps ordinary list behavior separate', async (t) => {
  const root = await setup(t);
  let summaries = 0;
  const services = deliveryServices(async (id) => {
    summaries++;
    return nativeSummary(id, { state: 'blocked', nativeState: 'budgetLimited', advancing: false });
  });
  const homeUrl = new URL('http://localhost/api/product/work?view=home');
  const home = await productWorkspaceRoute(
    { root, method: 'GET', pathname: homeUrl.pathname, searchParams: homeUrl.searchParams },
    services,
  );
  assert.equal(home.status, 200);
  assert.equal(summaries, 1);
  assert.equal(home.body.attention.items[0].delivery.nativeState, 'budgetLimited');
  const listUrl = new URL('http://localhost/api/product/work?limit=1');
  const list = await productWorkspaceRoute(
    { root, method: 'GET', pathname: listUrl.pathname, searchParams: listUrl.searchParams },
    services,
  );
  assert.equal(list.status, 200);
  assert.equal(summaries, 1);
  assert.equal(list.body.items[0].state, 'unknown');
});
