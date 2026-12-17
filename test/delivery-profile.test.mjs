import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { LocalDatabase } from '../dist/storage/database.js';
import { mkdirSync, renameSync, rmdirSync, readdirSync } from 'node:fs';
import { Journal } from '../dist/delivery/journal.js';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import {
  readFileSync,
  writeFileSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
  statSync,
} from 'node:fs';
import { resolve, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { open, goal, personal, temp } from './helpers.mjs';
import { serve } from '../dist/server.js';
import { deliveryCommand } from '../dist/delivery/commands.js';
import { digest } from '../dist/identity.js';
import { parseProfile, matchesProfile } from '../dist/delivery/profile.js';

const chromium = process.env.CLINX_TEST_DELIVERY_BROWSER;
const cli = resolve('bin/clinx.mjs');
const original =
  '<!doctype html><meta charset="UTF-8"><h1>Old</h1><p>Stable</p><script src="/ui.js"></script>';
const editor = `import {readFileSync,writeFileSync} from 'node:fs';
let input='';for await (const part of process.stdin) input+=part;
const {goal,writable}=JSON.parse(input);
if(!goal.detail||writable.join(',')!=='index.html')throw Error('Invalid authorization');
const path='index.html';
writeFileSync(path,readFileSync(path,'utf8').replace('>Old<','>New<')+'<!-- edit -->');`;

async function fixture(t, { script = editor, start = true } = {}) {
  const { database, dir, api } = await personal(t);
  const root = realpathSync(temp(t));
  const profile = join(temp(t), 'chosen.json');
  const put = (name, body) => writeFileSync(join(root, name), body);
  put('index.html', original);
  put('ui.js', 'document.body.dataset.loaded="yes"');
  put('settings.json', '{}');
  put('edit.mjs', script);
  const server = createServer((req, res) => {
    if (req.url !== '/' && req.url !== '/ui.js') {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': req.url === '/' ? 'text/html' : 'text/javascript' });
    res.end(readFileSync(join(root, req.url === '/' ? 'index.html' : 'ui.js')));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const args = [
    'web-profile',
    '--root',
    root,
    '--page',
    'index.html',
    '--asset',
    'ui.js',
    '--write',
    'index.html',
    '--host',
    'command',
    '--executable',
    process.execPath,
    '--editor',
    'edit.mjs',
    '--base',
    'http://127.0.0.1:' + server.address().port,
    '--browser',
    chromium || process.execPath,
    '--config',
    'settings.json',
    '--selector',
    'h1',
    '--expect',
    'New',
    '--protect',
    'p',
    '--keep',
    'Stable',
    '--title',
    'Home',
  ];
  const create = (...extra) => deliveryCommand([...args, ...extra], api, dir);
  const answer = await create('--save', profile);
  const data = JSON.parse(readFileSync(profile));
  assert.equal(answer.authorized, false);
  assert.equal(answer.digest, digest(data));
  const task = { ...goal, checks: data.checks, combinations: data.combinations };
  if (start) await open(api, task);
  const config = {
    db: database,
    project: 'local',
    team: false,
    roots: [root],
    delivery: { profile, scope: dir },
  };
  let workbench;
  const close = async () => {
    if (workbench) {
      const old = workbench;
      workbench = undefined;
      await old.close();
    }
  };
  t.after(close);
  const launch = async (input = config) => {
    await close();
    workbench = await serve(input);
  };
  async function request(path, body, status = 200) {
    const token = new URL(workbench.url).hash.slice(5);
    const res = await fetch(workbench.origin + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30000),
    });
    const result = await res.json();
    assert.equal(res.status, status, JSON.stringify(result).slice(0, 360));
    return result;
  }
  const preview = async () => request('delivery/preview', { work: 'w', expected: 1 });
  const submit = ({ request: id, approval }, extra = {}, status = 200) =>
    request('delivery/run', { work: 'w', request: id, approval, ...extra }, status);
  const status = (id = '') => request('delivery/status?work=w' + (id ? '&request=' + id : ''));
  const until = async (pred) => {
    for (let i = 0; i < 300; i++) {
      const data = await status();
      if (pred(data)) return data;
      await wait(70);
    }
    throw Error('No matching delivery outcome');
  };
  return {
    root,
    api,
    dir,
    config,
    profile,
    put,
    args,
    create,
    data,
    task,
    close,
    launch,
    request,
    preview,
    submit,
    status,
    until,
    html: () => readFileSync(join(root, 'index.html'), 'utf8'),
  };
}
test('profile setup is opt-in, never overwrites files, and cannot bind team or arbitrary project roots', async (t) => {
  const x = await fixture(t);
  assert.equal(statSync(x.profile).mode & 0o777, 0o600);
  await assert.rejects(x.create('--save', x.profile), { code: 'EEXIST' });
  await assert.rejects(x.create('--save', join(x.root, 'unsafe.json')), { code: 'PROFILE' });
  await assert.rejects(x.create('--write', 'settings.json'), { code: 'PROFILE' });
  await assert.rejects(x.create('--host', 'command'), { code: 'INPUT' });
  await assert.rejects(x.launch({ ...x.config, team: true }), { code: 'LOCAL_ONLY' });
  await assert.rejects(x.launch({ ...x.config, roots: [temp(t)] }), { code: 'ROOT' });
  const linked = join(temp(t), 'link');
  symlinkSync(x.profile, linked);
  await assert.rejects(x.launch({ ...x.config, delivery: { scope: x.dir, profile: linked } }));
  await x.launch({ ...x.config, delivery: undefined });
  assert.equal((await x.request('me')).delivery, undefined);
  await x.request('delivery/preview', { work: 'w', expected: 1 }, 404);
  await x.request('delivery/status?work=w', undefined, 404);
  assert.equal(x.html(), original);
});
test('profile command derives only the planned checks, omits authority, and rejects unsupported or missing observations', async (t) => {
  const x = await fixture(t);
  const plan = join(temp(t), 'plan.json');
  writeFileSync(
    plan,
    JSON.stringify({ ...x.data.plan, work: 'w', expiresAt: 1, skillTask: 'another' }),
  );
  const fresh = await deliveryCommand(
    ['profile', '--file', plan, '--ttl', '60', '--title', 'New profile'],
    x.api,
    x.dir,
  );
  assert.deepEqual(fresh, { ...x.data, ttlSeconds: 60, title: 'New profile' });
  const incomplete = structuredClone(fresh);
  incomplete.plan.probes[0].tests.pop();
  assert.throws(() => parseProfile(incomplete), { code: 'INCOMPLETE' });
  const drift = structuredClone(x.task);
  drift.checks[0].expect = 'Any result';
  assert.equal(matchesProfile(drift, fresh), false);
  assert.equal(
    matchesProfile(
      { ...x.task, combinations: [{ ...x.task.combinations[0], consumer: 'mail' }] },
      fresh,
    ),
    false,
  );
  assert.equal(
    matchesProfile(
      {
        ...x.task,
        combinations: [{ ...x.task.combinations[0], checks: ['web-guard', 'web-result'] }],
      },
      fresh,
    ),
    true,
  );
});
test('only reviewed work and profile checks can start. A stale preview, altered plan or wrong capability cannot dispatch', async (t) => {
  const x = await fixture(t);
  await x.launch();
  const desc = (await x.request('me')).delivery;
  assert.equal(desc.host, 'command');
  assert.equal(desc.plan, undefined);
  await x.request('delivery/preview', { work: 'w', expected: 1, host: 'command' }, 400);
  await x.request('delivery/preview', { work: 'w', expected: 2 }, 409);
  const p = await x.preview();
  assert.equal(p.approval, p.preview.digest);
  await x.submit(p, { plan: p.preview.plan }, 400);
  await x.submit(p, { work: 'other' }, 409);
  await x.submit(p, { approval: digest('another') }, 409);
  await x.submit(p, { request: 'missing' }, 409);
  await x.request(
    'delivery/answer',
    {
      work: 'w',
      request: p.request,
      approval: p.approval,
      action: 'another',
      question: digest('x'),
      decision: 'allow',
    },
    409,
  );
  x.put('ui.js', '// changed by developer');
  await x.submit(p, {}, 409);
  assert.equal((await x.status()).delivery, null);
  assert.equal(x.html(), original);
  const y = await fixture(t, { start: false });
  await open(y.api, {
    ...y.task,
    checks: y.task.checks.map((c) => ({ ...c, expect: 'A different goal' })),
  });
  await y.launch();
  assert.equal(
    (await y.request('delivery/preview', { work: 'w', expected: 1 }, 409)).code,
    'PROFILE_MISMATCH',
  );
});
test('replacing a reviewed profile with identical bytes still revokes unused grants and restarting discards previews', async (t) => {
  const x = await fixture(t);
  await x.launch();
  const p = await x.preview();
  const saved = readFileSync(x.profile);
  unlinkSync(x.profile);
  writeFileSync(x.profile, saved);
  assert.equal((await x.submit(p, {}, 409)).code, 'PROFILE_REVOKED');
  await x.launch();
  assert.equal((await x.submit(p, {}, 409)).code, 'REVIEW_REQUIRED');
  assert.equal(x.html(), original);
});
test('repeated starts, scoped stop and restart never publish the result of an interrupted editor', async (t) => {
  const x = await fixture(t, { script: editor + '\nsetInterval(()=>{},500)' });
  await x.launch();
  const p = await x.preview();
  await Promise.all([x.submit(p), x.submit(p)]);
  await x.until((d) => d.live && x.html().includes('edit -->'));
  const controls = { work: 'w', request: p.request, approval: p.approval };
  await x.request('delivery/status?work=other&request=' + p.request, undefined, 404);
  await x.request('delivery/stop', { ...controls, approval: digest('unrelated') }, 409);
  await x.request('delivery/stop', controls);
  const { delivery } = await x.until((d) => !d.live);
  assert.equal(delivery.actions.length, 1);
  assert.equal(delivery.current.candidate, null);
  assert.equal(delivery.state, 'unknown');
  await x.launch();
  assert.equal((await x.status()).delivery.request, p.request);
  await x.submit(p);
  assert.equal((await x.status()).delivery.actions.length, 1);
  assert.equal(x.html().match(/edit -->/g).length, 1);
});
test('shutting down the local workspace stops a waiting editor and preserves evidence for inspection', async (t) => {
  const x = await fixture(t, { script: editor + '\nsetInterval(()=>{},500)' });
  await x.launch();
  const p = await x.preview();
  await x.submit(p);
  await x.until((d) => d.live && x.html().includes('edit -->'));
  await x.close();
  await x.launch();
  const r = await x.status(p.request);
  assert.equal(r.live, false);
  assert.equal(r.canStop, false);
  assert.equal(r.delivery.current.candidate, null);
  assert.equal(r.delivery.state, 'unknown');
});
test(
  'local web profile created by the installed CLI binds a real multi-file consumer, with one authorized edit and no automatic acceptance',
  { skip: !chromium },
  async (t) => {
    const x = await fixture(t);
    const chosen = join(temp(t), 'browser.json');
    const env = { ...process.env, CLINX_HOME: x.dir };
    for (const key of ['CLINX_TEAM_ORIGIN', 'CLINX_TOKEN', 'CLINX_DATABASE_URL']) delete env[key];
    const made = JSON.parse(
      execFileSync(process.execPath, [cli, 'deliver', ...x.args, '--save', chosen, '--json'], {
        cwd: temp(t),
        env,
        timeout: 20000,
      }),
    );
    assert.equal(made.digest, digest(x.data));
    await x.launch({ ...x.config, delivery: { scope: x.dir, profile: chosen } });
    const p = await x.preview();
    assert.equal(p.preview.plan.build.components.length, 2);
    await Promise.all([x.submit(p), x.submit(p)]);
    const { delivery } = await x.until((r) => !r.live);
    assert.equal(
      delivery.state,
      'ready-for-review',
      JSON.stringify({ why: delivery.detail, rounds: delivery.rounds }),
    );
    assert.equal(delivery.current.ready, true);
    assert.equal(delivery.current.accepted, false);
    assert.deepEqual(
      delivery.actions.map((a) => a.kind),
      ['host', 'deliver', 'probe'],
    );
    assert.equal(delivery.rounds[0].checks.filter((c) => c.state === 'pass').length, 2);
    await x.launch();
    await x.submit(p);
    assert.equal(x.html().match(/edit -->/g).length, 1);
    assert.equal((await x.status()).delivery.request, p.request);
  },
);

test('moving private state between preview and dispatch never creates a second operation journal', async (t) => {
  const x = await fixture(t);
  await assert.rejects(
    x.launch({ ...x.config, delivery: { scope: temp(t), profile: x.profile } }),
    { code: 'STATE_CHANGED' },
  );
  await x.launch();
  const p = await x.preview();
  const moved = join(temp(t), 'original');
  renameSync(x.dir, moved);
  try {
    mkdirSync(x.dir, { mode: 0o700 });
    assert.equal((await x.submit(p, {}, 409)).code, 'STATE_CHANGED');
    assert.equal((await x.request('delivery/status?work=w', undefined, 409)).code, 'STATE_CHANGED');
    assert.deepEqual(readdirSync(x.dir), []);
    assert.equal(x.html(), original);
  } finally {
    rmdirSync(x.dir);
    renameSync(moved, x.dir);
  }
  assert.equal((await x.submit(p, {}, 409)).code, 'STATE_CHANGED');
  await x.launch();
  assert.equal((await x.status()).delivery, null);
});
test('a missing request journal cannot appear as a first run or be recreated by the status endpoint', async (t) => {
  const x = await fixture(t);
  await x.launch();
  await x.status();
  const p = await x.preview();
  const journal = join(x.dir, 'delivery', 'requests.sqlite');
  renameSync(journal, journal + '.old');
  await x.request('delivery/status?work=w', undefined, 409);
  await x.submit(p, {}, 409);
  assert.throws(() => statSync(journal), { code: 'ENOENT' });
  assert.equal(x.html(), original);
});
test('an expired delivery review cannot be submitted even with the exact ID and digest', async (t) => {
  const x = await fixture(t);
  await x.launch();
  const p = await x.preview();
  t.mock.method(Date, 'now', () => p.preview.plan.expiresAt);
  assert.equal((await x.submit(p, {}, 400)).code, 'EXPIRY');
  assert.equal((await x.status()).delivery, null);
  assert.equal(x.html(), original);
});
for (const persistent of [false, true]) {
  test(
    'terminal storage failure keeps a single reservation and surfaces uncertainty, persistent=' +
      persistent,
    async (t) => {
      const x = await fixture(t, { script: editor + '\nprocess.exit(7)' });
      await x.launch();
      const p = await x.preview();
      const save = Journal.prototype.save;
      let drops = 0;
      t.mock.method(Journal.prototype, 'save', function (job) {
        if (job.state !== 'running' && (persistent || !drops)) {
          drops++;
          throw Error('simulated final write failure');
        }
        return save.call(this, job);
      });
      await x.submit(p);
      const changed = await x.until((r) => !r.live && r.delivery?.state === 'unknown');
      assert.equal(drops, persistent ? 2 : 1);
      assert.equal(changed.delivery.reconcile, true);
      assert.equal(changed.delivery.reason, 'STORAGE');
      assert.equal(changed.delivery.current.candidate, null);
      await x.submit(p);
      assert.equal((await x.status()).delivery.actions.length, 1);
      assert.equal(x.html().match(/edit -->/g).length, 1);
      await x.launch();
      const state = await x.status();
      assert.equal(state.live, false);
      assert.equal(state.delivery.request, p.request);
      assert.equal(state.delivery.state, 'unknown');
      assert.equal(state.delivery.reconcile, true);
      assert.equal(state.delivery.reason, persistent ? 'UNCONFIRMED' : 'STORAGE');
      assert.equal(state.canStop, false);
      await x.submit(p);
      assert.equal(x.html().match(/edit -->/g).length, 1);
    },
  );
}
async function stoppedAfterOneEdit(t) {
  const x = await fixture(t, { script: editor + '\nprocess.exit(7)' });
  await x.launch();
  const permit = await x.preview();
  await x.submit(permit);
  const { delivery } = await x.until(
    (r) => !r.live && r.delivery?.request === permit.request && r.delivery.state !== 'running',
  );
  assert.deepEqual(
    delivery.actions.map((a) => a.kind),
    ['host'],
  );
  assert.equal(delivery.current.candidate, null);
  await x.close();
  assert.equal(x.html().match(/edit -->/g)?.length, 1);
  return { x, permit };
}

async function expectLedgerChange(x, permit) {
  const before = x.html();
  let started = false;
  try {
    await x.launch();
    started = true;
  } catch (err) {
    assert.equal(err.code, 'STATE_CHANGED');
  }
  if (started) {
    assert.equal((await x.request('delivery/status?work=w', undefined, 409)).code, 'STATE_CHANGED');
    assert.equal((await x.submit(permit, {}, 409)).code, 'STATE_CHANGED');
    assert.equal(
      (await x.request('delivery/preview', { work: 'w', expected: 1 }, 409)).code,
      'STATE_CHANGED',
    );
    await x.close();
  }
  assert.equal(x.html(), before);
  assert.equal(x.html().match(/edit -->/g)?.length, 1);
}

for (const [folder, filename] of [
  ['delivery', 'requests.sqlite'],
  ['execution', 'operations.sqlite'],
]) {
  test(
    'restart refuses a missing ' + folder + ' directory without recreating its ledger',
    async (t) => {
      const { x, permit } = await stoppedAfterOneEdit(t);
      const missing = join(x.dir, folder);
      const saved = join(temp(t), folder);
      const bytes = readFileSync(join(missing, filename));
      renameSync(missing, saved);
      await expectLedgerChange(x, permit);
      assert.throws(() => statSync(join(missing, filename)), { code: 'ENOENT' });
      assert.deepEqual(readFileSync(join(saved, filename)), bytes);
    },
  );

  test(
    'restart refuses a foreign ' + folder + ' ledger with the same project and work IDs',
    async (t) => {
      const { x, permit } = await stoppedAfterOneEdit(t);
      const other = await stoppedAfterOneEdit(t);
      assert.notEqual(permit.request, other.permit.request);
      const ledger = join(x.dir, folder, filename);
      const foreign = join(other.x.dir, folder, filename);
      const saved = join(temp(t), filename);
      const originalBytes = readFileSync(ledger);
      const foreignBytes = readFileSync(foreign);
      const identity = (file) => {
        const { dev, ino } = statSync(file, { bigint: true });
        return [dev, ino];
      };
      const foreignId = identity(foreign);
      renameSync(ledger, saved);
      renameSync(foreign, ledger);
      await expectLedgerChange(x, permit);
      assert.deepEqual(identity(ledger), foreignId);
      assert.deepEqual(readFileSync(ledger), foreignBytes);
      assert.deepEqual(readFileSync(saved), originalBytes);
      assert.equal(other.x.html().match(/edit -->/g)?.length, 1);
    },
  );
}

test('recovery begun during a write rolls it back and blocks an already queued writer', async (t) => {
  const { database, dir } = await personal(t);
  const marker = join(dir, '.clinx-recovery');
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let secondEntered = false;
  const insert = (tx, id) => tx.run('INSERT INTO cx_projects(project,generation) VALUES($1,0)', id);
  const first = database.transact('local', true, async (tx) => {
    assert.equal(await insert(tx, 'first-write'), 1);
    entered.resolve();
    await release.promise;
    writeFileSync(marker, 'recovery in progress', { flag: 'wx', mode: 0o600 });
  });
  await Promise.race([entered.promise, first]);
  const second = database.transact('local', true, async (tx) => {
    secondEntered = true;
    await insert(tx, 'second-write');
  });
  release.resolve();
  try {
    const results = await Promise.allSettled([first, second]);
    for (const result of results) {
      assert.equal(result.status, 'rejected');
      assert.equal(result.reason.code, 'STATE_CHANGED');
    }
    assert.equal(secondEntered, false);
  } finally {
    unlinkSync(marker);
  }
  // Inspect the committed file independently of the original connection's state.
  const reader = new DatabaseSync(join(dir, 'workspace.sqlite'), { readOnly: true });
  try {
    const rows = reader
      .prepare('SELECT project FROM cx_projects WHERE project IN (?, ?)')
      .all('first-write', 'second-write');
    assert.deepEqual(rows, []);
  } finally {
    reader.close();
  }
});

test('a lost workspace cannot be silently initialized over an existing binding', async (t) => {
  const { database, dir } = await personal(t);
  await database.close();
  const file = join(dir, 'workspace.sqlite');
  renameSync(file, file + '.old');
  assert.throws(() => new LocalDatabase(dir), { code: 'STATE_CHANGED' });
  assert.throws(() => statSync(file), { code: 'ENOENT' });
  renameSync(file + '.old', file);
  const reopened = new LocalDatabase(dir);
  await reopened.close();
});
test('an existing workspace cannot bind itself again after loss of its identity', async (t) => {
  const { database, dir } = await personal(t);
  await database.close();
  const marker = join(dir, '.clinx-root.id');
  renameSync(marker, marker + '.old');
  assert.throws(() => new LocalDatabase(dir), { code: 'STATE_CHANGED' });
  assert.throws(() => statSync(marker), { code: 'ENOENT' });
});

const firstGoal = { goal: '把首页标题改成 New，保留正文 Stable。' };
const firstPermit = ({ request, openRequest, approval, preview }) => ({
  work: preview.work.work,
  request,
  openRequest,
  approval,
});

async function notOpened(x, permit) {
  assert.deepEqual((await x.api.list()).items, []);
  await assert.rejects(x.api.receipt(permit.openRequest), { code: 'NOT_FOUND' });
  assert.equal(x.html(), original);
  assert(!readdirSync(x.dir).includes('execution'));
}

async function firstOutcome(x, permit) {
  for (let i = 0; i < 300; i++) {
    const { delivery, live } = await x.request(
      'delivery/status?work=' + permit.work + '&request=' + permit.request,
    );
    if (!live && delivery.state !== 'running') return delivery;
    await wait(70);
  }
  throw Error('First delivery did not settle');
}

test('first review combines the exact proposal and project checks without saving or dispatching', async (t) => {
  const x = await fixture(t, { start: false });
  await x.launch();
  const { draft } = await x.request('assess', firstGoal);
  const p = await x.request('delivery/preview-new', firstGoal);
  const permit = firstPermit(p);
  assert.equal(new Set([permit.work, permit.request, permit.openRequest]).size, 3);
  assert.equal(permit.approval, p.preview.digest);
  assert.equal(p.preview.plan.work, permit.work);
  assert.deepEqual(p.preview.work.goal, {
    ...draft,
    checks: [...draft.checks, ...x.data.checks],
    combinations: [...draft.combinations, ...x.data.combinations],
  });
  assert.deepEqual(p.preview.prompt.goal, p.preview.work.goal);
  assert.deepEqual(p.preview.prompt.writable, ['index.html']);
  assert(
    p.preview.prompt.goal.checks.some((c) => c.category === 'protect' && c.method === 'review'),
  );
  await notOpened(x, permit);
  assert(!readdirSync(x.dir).includes('delivery'));
  await x.launch();
  assert.equal((await x.request('delivery/begin', permit, 409)).code, 'REVIEW_REQUIRED');
  await notOpened(x, permit);
});

test('first review requires an explicit profile and an actionable goal without unresolved decisions', async (t) => {
  const x = await fixture(t, { start: false });
  await x.launch({ ...x.config, delivery: undefined });
  await x.request('delivery/preview-new', firstGoal, 404);
  await x.request('delivery/begin', {}, 404);
  await x.launch();
  for (const [goal, code] of [
    ['只读调查筛选后翻页丢失原条件的原因，请勿修改代码。', 'FINISH'],
    ['不要执行任何命令。把首页标题改成 New，保留页脚 Stable。', 'FINISH'],
    ['先别动代码，只给方案。', 'FINISH'],
    ['让同事能按区域筛选班次，翻页后仍然只看所选区域', 'RULE_PENDING'],
    ['重试时同一笔业务不得重复提交', 'RULE_PENDING'],
  ]) {
    const error = await x.request('delivery/preview-new', { goal }, 409);
    assert.equal(error.code, code);
  }
  await x.request('delivery/preview-new', { ...firstGoal, plan: x.data.plan }, 400);
  assert.deepEqual((await x.api.list()).items, []);
  assert(!readdirSync(x.dir).includes('execution'));
  assert.equal(x.html(), original);
});

test('first delivery binds both request IDs, the work and approval to this entry point', async (t) => {
  const x = await fixture(t, { start: false });
  await x.launch();
  const permit = firstPermit(await x.request('delivery/preview-new', firstGoal));
  const other = firstPermit(await x.request('delivery/preview-new', firstGoal));
  const { openRequest, ...plain } = permit;
  await x.request('delivery/run', permit, 400);
  await x.request('delivery/run', plain, 409);
  await x.request('delivery/begin', plain, 400);
  await x.request('delivery/begin', { ...permit, plan: x.data.plan }, 400);
  for (const key of Object.keys(permit))
    await x.request('delivery/begin', { ...permit, [key]: other[key] }, 409);
  await notOpened(x, permit);
  await notOpened(x, other);
  await open(x.api, x.task);
  const ordinary = await x.preview();
  await x.request(
    'delivery/begin',
    { work: 'w', approval: ordinary.approval, request: ordinary.request, openRequest },
    409,
  );
  assert.deepEqual(
    (await x.api.list()).items.map((item) => item.work),
    ['w'],
  );
  assert.equal(x.html(), original);
  assert(!readdirSync(x.dir).includes('execution'));
});

test('changed project files or an expired first review leave no saved work and cannot be replayed', async (t) => {
  const x = await fixture(t, { start: false });
  await x.launch();
  const first = firstPermit(await x.request('delivery/preview-new', firstGoal));
  const script = readFileSync(join(x.root, 'ui.js'));
  x.put('ui.js', '// Unrelated local edit before approval');
  assert.equal((await x.request('delivery/begin', first, 409)).code, 'STALE');
  await notOpened(x, first);
  x.put('ui.js', script);
  await x.request('delivery/begin', first, 409);
  const p = await x.request('delivery/preview-new', firstGoal);
  const permit = firstPermit(p);
  t.mock.method(Date, 'now', () => p.preview.plan.expiresAt);
  assert.equal((await x.request('delivery/begin', permit, 400)).code, 'EXPIRY');
  await notOpened(x, permit);
});

test('concurrent first submissions and later restarts refer to one opening and a single host execution', async (t) => {
  const x = await fixture(t, { start: false, script: editor + '\nprocess.exit(7)' });
  await x.launch();
  const permit = firstPermit(await x.request('delivery/preview-new', firstGoal));
  const { openRequest, ...plain } = permit;
  const begin = () => x.request('delivery/begin', permit);
  const [one, two] = await Promise.all([begin(), begin()]);
  assert.deepEqual(two, one);
  const saved = await x.api.receipt(openRequest);
  assert.equal(saved.type, 'open');
  assert.equal(saved.work, permit.work);
  assert.deepEqual(one, { ...saved, delivery: { ...plain, state: 'registered' } });
  const delivered = await firstOutcome(x, permit);
  assert.equal(delivered.openRequest, openRequest);
  assert.deepEqual(
    delivered.actions.map((a) => a.kind),
    ['host'],
  );
  assert.equal(delivered.observations[0].execution.state, 'failed');
  assert.equal(delivered.current.candidate, null);
  await x.launch();
  assert.deepEqual(await begin(), one);
  await x.request('delivery/run', plain, 409);
  await x.request('delivery/begin', { ...permit, openRequest: 'different' }, 409);
  assert.deepEqual((await firstOutcome(x, permit)).actions, delivered.actions);
  assert.equal((await x.api.history(permit.work)).items.length, 1);
  assert.equal(x.html().match(/edit -->/g)?.length, 1);
});

test('a project edit immediately after saving the first work preserves its receipt without starting the host', async (t) => {
  const x = await fixture(t, { start: false });
  await x.launch();
  const p = await x.request('delivery/preview-new', firstGoal);
  const permit = firstPermit(p);
  const { openRequest, ...plain } = permit;
  const prototype = Object.getPrototypeOf(x.api);
  const originalApply = prototype.apply;
  // Interleave a local edit exactly between the two durable operations.
  t.mock.method(prototype, 'apply', async function (command) {
    const receipt = await originalApply.call(this, command);
    if (command.requestId === openRequest) x.put('ui.js', '// Edited after registration');
    return receipt;
  });
  const response = await x.request('delivery/begin', permit);
  assert.deepEqual(response, {
    ...(await x.api.receipt(openRequest)),
    delivery: { ...plain, state: 'saved' },
  });
  assert.deepEqual((await x.api.result(permit.work)).work.goal, p.preview.work.goal);
  assert.equal(readFileSync(join(x.root, 'ui.js'), 'utf8'), '// Edited after registration');
  await x.launch();
  await x.request('delivery/begin', permit, 409);
  assert.equal((await x.request('delivery/status?work=' + permit.work)).delivery, null);
  assert.equal((await x.api.history(permit.work)).items.length, 1);
  assert(!readdirSync(x.dir).includes('execution'));
  assert.equal(x.html(), original);
});

test(
  'the first delivery verifies the real page but retains the human checks and the acceptance decision',
  { skip: !chromium },
  async (t) => {
    const x = await fixture(t, { start: false });
    await x.launch();
    const permit = firstPermit(await x.request('delivery/preview-new', firstGoal));
    const first = await x.request('delivery/begin', permit);
    assert.equal(first.delivery.state, 'registered');
    const job = await firstOutcome(x, permit);
    assert.equal(job.reason, 'REVIEW');
    assert.deepEqual(
      job.actions.map((a) => a.kind),
      ['host', 'deliver', 'probe'],
    );
    assert.equal(job.stillCurrent, true);
    const r = await x.api.result(permit.work);
    const human = r.cells.filter(
      (c) => c.criterion.method === 'review' && c.criterion.category !== 'explore',
    );
    const checked = r.cells.filter((c) => c.criterion.method === 'automated');
    assert(human.length && human.every((c) => c.state === 'unknown'));
    assert.equal(checked.length, 2);
    assert(checked.every((c) => c.state === 'pass' && c.facts.some((f) => f.loaded.length === 2)));
    assert.equal(r.ready, false);
    assert.equal(r.accepted, false);
    assert.equal(job.current.candidate, r.work.candidate);
    await x.launch();
    assert.deepEqual(await x.request('delivery/begin', permit), first);
    assert.equal(x.html().match(/edit -->/g)?.length, 1);
  },
);

test('an existing work or opening receipt cannot be adopted as a new authorization', async (t) => {
  const x = await fixture(t, { start: false });
  await x.launch();
  for (const occupied of ['work', 'requestId']) {
    const p = await x.request('delivery/preview-new', firstGoal);
    const permit = firstPermit(p);
    const command = {
      type: 'open',
      expected: 0,
      goal: p.preview.work.goal,
      requestId: occupied === 'requestId' ? permit.openRequest : 'previous-open',
      work: occupied === 'work' ? permit.work : 'another-work',
    };
    const receipt = await x.api.apply(command);
    assert.equal(
      (await x.request('delivery/begin', permit, 409)).code,
      occupied === 'work' ? 'EXISTS' : 'REQUEST_REUSED',
    );
    assert.deepEqual(await x.api.receipt(command.requestId), receipt);
    assert.equal((await x.api.history(command.work)).items.length, 1);
    assert.equal((await x.request('delivery/status?work=' + permit.work)).delivery, null);
  }
  assert.equal(x.html(), original);
  assert(!readdirSync(x.dir).includes('execution'));
});

test('a lost opening acknowledgment can be looked up, but never authorizes a second dispatch', async (t) => {
  const x = await fixture(t, { start: false });
  await x.launch();
  const permit = firstPermit(await x.request('delivery/preview-new', firstGoal));
  const prototype = Object.getPrototypeOf(x.api);
  const originalApply = prototype.apply;
  t.mock.method(prototype, 'apply', async function (command) {
    const receipt = await originalApply.call(this, command);
    if (receipt.requestId === permit.openRequest)
      throw Error('Opening acknowledgment lost after commit');
    return receipt;
  });
  assert.equal((await x.request('delivery/begin', permit, 503)).code, 'UNCONFIRMED');
  await x.launch();
  const receipt = await x.request('operations/' + permit.openRequest);
  assert.equal(receipt.type, 'open');
  assert.equal(receipt.work, permit.work);
  assert.equal(receipt.seq, 1);
  await x.request('delivery/begin', permit, 409);
  assert.equal((await x.request('delivery/status?work=' + permit.work)).delivery, null);
  assert.equal((await x.api.history(permit.work)).items.length, 1);
  assert.equal(x.html(), original);
  assert(!readdirSync(x.dir).includes('execution'));
});

const titleChange = (value) => ({ goal: `把首页标题改成 ${value}，保留页脚 Stable。` });

async function taskTitleProfile(x) {
  const chosen = await x.create('--task-label', '首页标题');
  writeFileSync(x.profile, JSON.stringify(chosen, null, 2) + '\n');
  return readFileSync(x.profile);
}

test('fixed web expectations reject a different requested title or protected value before saving', async (t) => {
  const x = await fixture(t, { start: false });
  const fixed = readFileSync(x.profile);
  await x.launch();
  for (const input of [titleChange('Spring'), { goal: '把首页标题改成 New，保留页脚 Changed。' }]) {
    const error = await x.request('delivery/preview-new', input, 409);
    assert.equal(error.code, 'PROFILE_TARGET');
  }
  const matching = await x.request('delivery/preview-new', titleChange('New'));
  await notOpened(x, firstPermit(matching));
  assert.deepEqual(readFileSync(x.profile), fixed);
});

test('a task label requires the addressed control and cannot change the protected check', async (t) => {
  const x = await fixture(t, { start: false });
  const configured = await taskTitleProfile(x);
  for (const id of ['web-result', 'web-guard']) {
    const profile = JSON.parse(configured);
    const trial = profile.plan.probes[0].tests.find((test) => test.check === id);
    trial.assertions[0].attribute = 'title';
    assert.throws(() => parseProfile(profile), { code: 'PROFILE' });
  }
  const split = JSON.parse(configured);
  const probe = split.plan.probes[0];
  probe.bindings.find((binding) => binding.path === '/ui.js').path = '/other.html';
  probe.tests.find((test) => test.check === 'web-guard').path = '/other.html';
  split.checks.find((check) => check.id === 'web-guard').when = '打开 /other.html，查看 p';
  assert.throws(() => parseProfile(split), { code: 'PROFILE' });
  delete split.taskLabel;
  assert.doesNotThrow(() => parseProfile(split));
  await x.launch();
  for (const goal of [
    '把文章标题改成 Spring，保留页脚 Stable。',
    '请调整首页布局，保留页脚 Stable。',
    '把首页标题改成 Spring，保留页脚 Changed。',
  ]) {
    const error = await x.request('delivery/preview-new', { goal }, 409);
    assert.equal(error.code, 'PROFILE_TARGET', goal);
  }
  const matching = await x.request('delivery/preview-new', titleChange('Spring'));
  await notOpened(x, firstPermit(matching));
  assert.deepEqual(readFileSync(x.profile), configured);
});

function checkTitlePreview(preview, value) {
  const expected = [
    ['web-result', value],
    ['web-guard', 'Stable'],
  ];
  for (const goal of [preview.work.goal, preview.prompt.goal]) {
    assert.equal(goal.detail, titleChange(value).goal);
    assert.deepEqual(
      goal.checks.filter((c) => c.method === 'automated').map((c) => [c.id, c.expect]),
      expected,
    );
  }
  assert.deepEqual(
    preview.plan.probes[0].tests.map((test) => [test.check, test.assertions]),
    [
      ['web-result', [{ selector: 'h1', values: [value] }]],
      ['web-guard', [{ selector: 'p', values: ['Stable'] }]],
    ],
  );
}

test(
  'one task label verifies Spring and Summer independently and retains the first work on reopen',
  { skip: !chromium },
  async (t) => {
    const script = `import {readFileSync,writeFileSync} from 'node:fs';
let text='';for await(const part of process.stdin) text+=part;
const {goal,writable}=JSON.parse(text);
const value=goal.checks.find(c=>c.id==='web-result')?.expect;
if(!['Spring','Summer'].includes(value)||writable.join(',')!=='index.html')throw Error('Unexpected scope');
const page=readFileSync('index.html','utf8');
writeFileSync('index.html',page.replace(/<h1>[^<]+<\\/h1>/,'<h1>'+value+'</h1>'));`;
    const x = await fixture(t, { start: false, script });
    const configured = await taskTitleProfile(x);
    await x.launch();
    const results = [];
    for (const value of ['Spring', 'Summer']) {
      const before = x.html();
      const p = await x.request('delivery/preview-new', titleChange(value));
      checkTitlePreview(p.preview, value);
      assert.equal(x.html(), before);
      const permit = firstPermit(p);
      const response = await x.request('delivery/begin', permit);
      assert.equal(response.delivery.state, 'registered');
      const job = await firstOutcome(x, permit);
      assert.equal(job.state, 'blocked');
      assert.equal(job.reason, 'REVIEW');
      assert.equal(job.stillCurrent, true);
      assert.equal(x.html(), original.replace('>Old<', '>' + value + '<'));
      assert.deepEqual(readFileSync(x.profile), configured);
      const r = await x.api.result(permit.work);
      assert.equal(r.ready, false);
      assert.equal(r.accepted, false);
      assert.equal(r.work.candidate, job.current.candidate);
      assert.deepEqual(r.work.goal, p.preview.work.goal);
      const measured = r.cells.filter((c) => c.criterion.method === 'automated');
      assert.equal(measured.length, 2);
      assert(
        measured.every((c) => c.state === 'pass' && c.facts.some((f) => f.loaded.length === 2)),
      );
      assert(
        r.cells.some(
          (c) =>
            c.criterion.method === 'review' &&
            c.criterion.category !== 'explore' &&
            c.state === 'unknown',
        ),
      );
      results.push(r);
    }
    const [spring, summer] = results;
    assert.notEqual(spring.work.work, summer.work.work);
    assert.notEqual(spring.work.candidate, summer.work.candidate);
    await x.launch();
    assert.deepEqual(await x.api.result(spring.work.work), spring);
    const ordinary = await x.request('delivery/preview', {
      work: spring.work.work,
      expected: spring.work.seq,
    });
    checkTitlePreview(ordinary.preview, 'Spring');
    assert.deepEqual(readFileSync(x.profile), configured);
    assert.equal(x.html(), original.replace('>Old<', '>Summer<'));
    assert.deepEqual(await x.api.result(summer.work.work), summer);
  },
);
