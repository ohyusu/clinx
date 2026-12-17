import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { activeDeliveries, recoveryView, rootIdentity } from '../dist/delivery/recovery.js';
import { Journal } from '../dist/delivery/journal.js';
import { previewDelivery } from '../dist/delivery/plan.js';
import { runDelivery } from '../dist/delivery/run.js';
import { Lease, answerExecution, executionHistory } from '../dist/execution/ledger.js';
import { requestIdentity } from '../dist/execution/model.js';
import { digest } from '../dist/identity.js';
import { initPersonal, initTeam } from '../dist/storage/access.js';
import { Workspace } from '../dist/task.js';
import { goal, open, personal, request, temp } from './helpers.mjs';

const ledger = (dir) => join(dir, 'delivery', 'requests.sqlite');
function record(work, root, id = 'one', project = 'local') {
  return {
    work,
    project,
    actor: 'self',
    request: id,
    revision: 1,
    root: realpathSync(root),
    rootIdentity: rootIdentity(root),
    input: digest(['input', id]),
    approval: digest(['grant', id]),
    state: 'running',
    reason: '',
    detail: 'PRIVATE_REPORT',
    startedAt: Date.now(),
    expiresAt: Date.now() + 60000,
    updatedAt: Date.now(),
    actions: [],
    rounds: [],
  };
}
function action(job, kind = 'host') {
  const id = 'dl-' + digest([job.project, job.actor, job.request, kind, 0, job.actions.length]);
  const a = { id, kind, round: 0, sequence: 1, evidence: null, approval: digest([id, 'approval']) };
  job.actions.push(a);
  return a;
}
function save(dir, job) {
  const journal = new Journal(dir, job.project, job.actor);
  try {
    journal.reserve(job);
    if (job.state !== 'running') journal.save(job);
  } finally {
    journal.close();
  }
}
function change(dir, fn) {
  const db = new DatabaseSync(ledger(dir));
  try {
    fn(db);
  } finally {
    db.close();
  }
}

test('recovery is lazy, limited to the original personal workspace and independent of team or namesake work', async (t) => {
  const { api, dir, database } = await personal(t);
  await open(api);
  const files = readdirSync(dir);
  assert.deepEqual(await recoveryView(api, dir, [], 'w'), {
    project: 'local',
    work: 'w',
    delivery: null,
  });
  assert.deepEqual(await activeDeliveries(api, dir), { project: 'local', items: [], more: false });
  await assert.rejects(recoveryView(api, dir, [], 'w', 'missing'), { code: 'NOT_FOUND' });
  await assert.rejects(recoveryView(api, dir, [], 'missing'), { code: 'NOT_FOUND' });
  assert.deepEqual(readdirSync(dir), files);
  const other = await personal(t);
  await open(other.api);
  save(other.dir, record('w', temp(t)));
  await assert.rejects(activeDeliveries(api, other.dir), { code: 'STATE_CHANGED' });
  await assert.rejects(recoveryView(api, other.dir, [], 'w'), { code: 'STATE_CHANGED' });
  await initPersonal(database, 'also');
  const also = new Workspace(database, 'also', { mode: 'personal' });
  await open(also);
  save(dir, record('w', temp(t), 'paired', 'also'));
  assert.equal((await activeDeliveries(api, dir)).items.length, 0);
  await assert.rejects(recoveryView(api, dir, [], 'w', 'paired'), { code: 'NOT_FOUND' });
  const token = await initTeam(database, 'another', 'self');
  const team = new Workspace(database, 'another', { mode: 'team', token });
  await assert.rejects(activeDeliveries(team, dir), { code: 'ROLE' });
  await assert.rejects(recoveryView(team, dir, [], 'w'), { code: 'ROLE' });
});

test('active work survives newer pages of closed deliveries and archives, and is bounded', async (t) => {
  const { api, dir } = await personal(t);
  const create = async (i, archive = false, blocked = false) => {
    const work = 'w' + i;
    await api.apply(request('open', { expected: 0, goal }, work));
    const job = record(work, temp(t), 'r' + i);
    if (blocked) job.state = 'blocked';
    save(dir, job);
    if (archive)
      await api.apply(request('archive', { expected: 1, reason: 'Keep this history' }, work));
  };
  await create(1);
  for (let i = 2; i < 14; i++) await create(i, true);
  for (let i = 14; i < 57; i++) await create(i, false, true);
  const page = await activeDeliveries(api, dir);
  assert.deepEqual(
    page.items.map((i) => [i.work.work, i.request]),
    [['w1', 'r1']],
  );
  assert.equal(page.more, false);
  for (let i = 57; i <= 64; i++) await create(i);
  const recent = await activeDeliveries(api, dir);
  assert.equal(recent.items.length, 8);
  assert(recent.more);
  assert(!recent.items.some((i) => i.work.archived));
});

test('a lost execution receipt stays unresolved, root identity detects physical replacement, and reads do not initialize execution', async (t) => {
  const { api, dir } = await personal(t);
  await open(api);
  const root = join(temp(t), 'app');
  mkdirSync(root);
  const job = record('w', root);
  action(job);
  save(dir, job);
  const before = readFileSync(ledger(dir));
  const result = await recoveryView(api, dir, [root], 'w');
  assert.equal(result.work, 'w');
  assert.equal(result.delivery.state, 'unconfirmed');
  assert.equal(result.delivery.sameRevision, true);
  assert.equal(result.delivery.sameRoot, true);
  assert.equal(result.delivery.next, 'inspect-execution');
  assert.equal(result.delivery.steps[0].state, 'unconfirmed');
  assert.equal(result.delivery.steps[0].holdsResources, null);
  assert(!JSON.stringify(result).includes(root));
  assert(!JSON.stringify(result).includes('PRIVATE_REPORT'));
  assert.equal((await recoveryView(api, dir, [], 'w')).delivery.sameRoot, null);
  renameSync(root, root + '-old');
  mkdirSync(root);
  assert.equal((await recoveryView(api, dir, [root], 'w', 'one')).delivery.sameRoot, false);
  assert.deepEqual(readFileSync(ledger(dir)), before);
  assert(!existsSync(join(dir, 'execution')));
  assert(!existsSync(join(dir, '.clinx-execution.id')));
});

test('approval saved and claimed are separate observations with no private host data, even after a lost turn', async (t) => {
  const { api, dir } = await personal(t);
  await open(api);
  const job = record('w', temp(t));
  const op = action(job);
  save(dir, job);
  const { request: input, requestDigest } = requestIdentity('w', {
    id: op.id,
    host: 'codex',
    cwd: job.root,
    executable: process.execPath,
    prompt: 'PRIVATE_PROMPT',
    targetRevision: '1',
    expiresAt: job.expiresAt,
  });
  const lease = new Lease(dir, 'w', input, requestDigest, op.approval);
  t.after(() => lease.close());
  lease.reserve(job.root, digest('lease'));
  lease.progress('turn-started', 'PRIVATE_THREAD', 'PRIVATE_TURN');
  const q = lease.ask('item/commandExecution/requestApproval', 'PRIVATE_DETAILS', {
    item: 'private',
  }).question;
  const inspect = async (answer, state) => {
    const before = executionHistory(dir, 'w', op.id);
    const result = await recoveryView(api, dir, [job.root], 'w', 'one');
    assert.deepEqual(executionHistory(dir, 'w', op.id), before);
    const step = result.delivery.steps[0];
    assert.equal(step.host, 'codex');
    assert.equal(step.answer, answer);
    assert.equal(step.state, state);
    assert.equal(step.hasTurn, true);
    assert.equal(step.holdsResources, true);
    assert.equal(result.delivery.next, 'inspect-execution');
    const text = JSON.stringify(result);
    for (const secret of ['PRIVATE', job.root, job.approval, op.approval, q.digest])
      assert(!text.includes(secret));
  };
  await inspect('waiting', 'waiting');
  answerExecution(dir, 'w', op.id, op.approval, q.digest, 'allow');
  await inspect('saved', 'waiting');
  lease.pulse();
  await inspect('claimed', 'running');
  lease.finish({
    exitCode: null,
    signal: null,
    state: 'unknown',
    bytes: 0,
    stdout: 'PRIVATE_TEXT',
    stderr: 'PRIVATE_ERROR',
    reason: 'PRIVATE_REASON',
  });
  await inspect('claimed', 'unknown');
  change(dir, (db) =>
    db
      .prepare("UPDATE requests SET body=json_set(body,'$.actions[0].approval',?)")
      .run(digest('other')),
  );
  await assert.rejects(recoveryView(api, dir, [], 'w'), { code: 'STATE_CHANGED' });
});

test('a completed command and real HTTP probe are read back without replay and become historical on revision', async (t) => {
  const { api, dir } = await personal(t);
  const root = temp(t);
  const output = join(root, 'current.json');
  writeFileSync(join(root, 'config.json'), '{}');
  writeFileSync(
    join(root, 'change.mjs'),
    "import {writeFileSync} from 'node:fs';process.stdin.resume();writeFileSync('current.json',JSON.stringify({total:3}),{flag:'wx'})",
  );
  let calls = 0;
  const server = createServer((req, res) => {
    calls++;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(readFileSync(output));
  });
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const g = {
    ...goal,
    checks: [goal.checks[1]],
    combinations: [{ ...goal.combinations[0], checks: ['query'] }],
  };
  await open(api, g);
  const plan = {
    work: 'w',
    root,
    writable: ['current.json'],
    host: {
      host: 'command',
      executable: process.execPath,
      args: ['change.mjs'],
      inputs: ['change.mjs'],
    },
    build: {
      label: 'Search',
      summary: 'Show the count',
      configuration: 'config.json',
      components: [
        { id: 'web', source: ['current.json'], artifact: 'current.json', recipe: 'change.mjs' },
      ],
    },
    probes: [
      {
        combination: 'local',
        base: 'http://127.0.0.1:' + server.address().port,
        bindings: [{ id: 'web', kind: 'asset', path: '/total' }],
        tests: [
          {
            kind: 'http',
            check: 'query',
            path: '/total',
            status: 200,
            assertions: [{ field: ['total'], is: 3 }],
          },
        ],
      },
    ],
    expiresAt: Date.now() + 120000,
  };
  const approval = (await previewDelivery(api, dir, plan)).digest;
  const run = await runDelivery(api, dir, plan, 'original', approval);
  assert.equal(run.state, 'ready-for-review');
  const initialCalls = calls,
    original = await api.result('w');
  const { delivery } = await recoveryView(api, dir, [root], 'w');
  assert.deepEqual(
    delivery.steps.map((s) => s.state),
    ['completed', 'recorded', 'recorded'],
  );
  assert.equal(delivery.stillCurrent, true);
  assert.equal(delivery.next, 'review');
  assert.equal(delivery.sameRoot, true);
  assert.equal((await activeDeliveries(api, dir)).items.length, 0);
  assert.deepEqual(await api.result('w'), original);
  const receipt = api.receipt.bind(api);
  api.receipt = async (id) => receipt(id === run.actions[1].id ? 'no-such-receipt' : id);
  const incomplete = (await recoveryView(api, dir, [root], 'w')).delivery;
  assert.equal(incomplete.state, 'unconfirmed');
  assert.equal(incomplete.stillCurrent, false);
  assert.equal(incomplete.next, 'inspect-operation');
  api.receipt = receipt;
  await api.apply(
    request('revise', {
      goal: { ...g, title: 'Choose a larger range' },
      expected: original.work.seq,
      reason: 'New goal',
    }),
  );
  const revised = (await recoveryView(api, dir, [root], 'w', 'original')).delivery;
  assert.equal(revised.stillCurrent, false);
  assert.equal(revised.sameRevision, false);
  assert.equal(revised.next, 'refresh-work');
  assert.equal(calls, initialCalls);
  assert(!JSON.stringify(revised).includes('current.json'));
});

test('foreign, damaged, sealed and moved journal records are not presented as a new start', async (t) => {
  const { api, dir } = await personal(t);
  await open(api);
  const job = record('w', temp(t));
  action(job, 'deliver');
  save(dir, job);
  const read = () => recoveryView(api, dir, [], 'w');
  const original = await read();
  assert.equal(original.delivery.steps[0].state, 'unconfirmed');
  assert.equal(original.delivery.next, 'inspect-operation');
  change(dir, (db) =>
    db.prepare("UPDATE requests SET body=json_set(body,'$.actions[0].id','another')").run(),
  );
  await assert.rejects(read(), { code: 'STATE_CHANGED' });
  change(dir, (db) =>
    db.prepare("UPDATE requests SET body=json_set(body,'$.project','elsewhere')").run(),
  );
  await assert.rejects(activeDeliveries(api, dir), { code: 'STATE_CHANGED' });
  change(dir, (db) =>
    db.prepare("UPDATE requests SET body=json_set(body,'$.state','private-not-json')").run(),
  );
  await assert.rejects(
    read(),
    (e) => e.code === 'STATE_CHANGED' && !e.message.includes('private-not-json'),
  );
  const file = ledger(dir);
  renameSync(file, file + '.bak');
  await assert.rejects(read(), { code: 'STATE_CHANGED' });
  assert(!existsSync(file));
  symlinkSync(file + '.bak', file);
  await assert.rejects(read(), { code: 'STATE_CHANGED' });
  writeFileSync(join(dir, 'delivery', '.clinx-recovery'), 'review');
  await assert.rejects(read(), { code: 'RECOVERY' });
});

test('older links have no directory proof, and an advancing delivery cannot return a mixed view', async (t) => {
  const { api, dir } = await personal(t);
  await open(api);
  const root = temp(t);
  const job = record('w', root);
  delete job.rootIdentity;
  save(dir, job);
  assert.equal((await recoveryView(api, dir, [root], 'w')).delivery.sameRoot, false);
  const result = api.result.bind(api);
  api.result = async (id) => {
    const current = await result(id);
    const journal = new Journal(dir, api.project, 'self');
    try {
      job.state = 'blocked';
      journal.save(job);
    } finally {
      journal.close();
    }
    return current;
  };
  await assert.rejects(recoveryView(api, dir, [root], 'w', 'one'), { code: 'STALE' });
  api.result = result;
  assert.equal((await recoveryView(api, dir, [root], 'w')).delivery.state, 'blocked');
  assert.equal((await activeDeliveries(api, dir)).items.length, 0);
});
