import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Journal } from '../dist/delivery/journal.js';
import { recoveryView, rootIdentity } from '../dist/delivery/recovery.js';
import { TurnChecks } from '../dist/delivery/continuation.js';
import { Lease } from '../dist/execution/ledger.js';
import { requestIdentity } from '../dist/execution/model.js';
import { digest } from '../dist/identity.js';
import { open, personal, temp } from './helpers.mjs';

function checkout(t) {
  const home = realpathSync(temp(t));
  function folder(name) {
    const path = join(home, name);
    mkdirSync(path, { recursive: true });
    return path;
  }
  const app = folder('ui/app'),
    api = folder('service/api'),
    shared = folder('common'),
    other = folder('other'),
    unrelated = folder('service/api-next');
  folder('ui/app/src');
  folder('service/api/src');
  return { home, app, api, shared, other, unrelated };
}
function job(id, root, extra = [], project = 'local') {
  return {
    request: id,
    work: id,
    project,
    actor: 'self',
    revision: 1,
    root,
    rootIdentity: rootIdentity(root),
    ...(extra.length
      ? {
          links: extra.map((path, i) => ({
            id: 'dep-' + i,
            root: path,
            rootIdentity: rootIdentity(path),
          })),
        }
      : {}),
    state: 'running',
    input: digest(['plan', id]),
    approval: digest(['approval', id]),
    startedAt: Date.now(),
    updatedAt: Date.now(),
    expiresAt: Date.now() + 60000,
    reason: '',
    detail: '',
    actions: [],
    rounds: [],
  };
}
function ledger(t, dir, project = 'local') {
  const log = new Journal(dir, project, 'self');
  t.after(() => log.close());
  return log;
}
function addAction(job) {
  const id = 'dl-' + digest([job.project, job.actor, job.request, 'host', 0, 0]);
  const action = { id, kind: 'host', round: 0, approval: digest(id), sequence: 1, evidence: null };
  job.actions.push(action);
  return action;
}

test('all linked and single roots stay held across projects and reopen, including unknown outcomes', (t) => {
  const dir = temp(t),
    { home, app, api, shared, other, unrelated } = checkout(t);
  const first = job('first', app, [api, shared]);
  const writer = new Journal(dir, 'local', 'self');
  try {
    assert(writer.reserve(first));
    assert.throws(() => writer.save({ ...first, links: first.links.slice(0, 1) }), {
      code: 'STALE',
    });
    assert.throws(() => writer.reserve(job('cross', other, [api])), { code: 'ACTIVE' });
    first.state = 'unknown';
    writer.save(first);
  } finally {
    writer.close();
  }
  const resumed = ledger(t, dir);
  const second = ledger(t, dir, 'another');
  let authorized = 0;
  const authorize = () => authorized++;
  assert.equal(resumed.reserve(first, authorize), false);
  const alternate = join(home, 'SERVICE', 'API');
  for (const target of [
    ...(existsSync(alternate) ? [realpathSync(alternate)] : []),
    app,
    api,
    shared,
    join(home, 'ui'),
    join(home, 'service'),
    join(app, 'src'),
    join(api, 'src'),
  ]) {
    for (const [primary, linked] of [
      [target, []],
      [other, [target]],
    ]) {
      const next = job('check', primary, linked, 'another');
      assert.throws(() => second.reserve(next, authorize), { code: 'ACTIVE' });
      assert.equal(second.get('check'), null);
    }
  }
  assert.equal(authorized, 0);
  assert(second.reserve(job('sibling', unrelated, [], 'another')));
  resumed.release(first.request, first.approval, 'Original processes and effects checked');
  assert(second.reserve(job('ready', shared, [api, app], 'another')));
  assert.throws(() => resumed.reserve(job('alone', other, [unrelated])), { code: 'ACTIVE' });
});

test('an unresolved moved or replaced checkout cannot be claimed by a new name or enclosing parent', (t) => {
  const { app, api, other, unrelated } = checkout(t);
  const dir = temp(t),
    journal = ledger(t, dir);
  const original = job('one', app, [api]);
  assert(journal.reserve(original));
  journal.save({ ...original, state: 'unknown' });
  const moved = join(other, 'moved');
  renameSync(api, moved);
  assert.throws(() => journal.reserve(job('moved', moved)), { code: 'ACTIVE' });
  mkdirSync(api);
  assert.throws(() => journal.reserve(job('parent', other)), { code: 'ACTIVE' });
  assert.throws(() => journal.reserve(job('changed', unrelated, [moved])), { code: 'ACTIVE' });
  assert.equal(
    journal.reserve(original, () => assert.fail('Duplicate dispatch')),
    false,
  );
  journal.release('one', original.approval, 'Moved checkout and original effects reviewed');
  assert(journal.reserve(job('parent', other)));
});

test('invalid links, overlapping selections and changes during authorization leave no reservation', (t) => {
  const { app, api, other } = checkout(t),
    journal = ledger(t, temp(t));
  const valid = job('one', app, [api, other]);
  const [link, next] = valid.links;
  for (const links of [
    [],
    [link, { ...next, id: link.id }],
    [{ ...link, id: '../other' }],
    [{ ...link, rootIdentity: undefined }],
    [{ ...link, root: api + '/.' }],
    job('one', app, [app]).links,
    job('one', app, [join(app, 'src')]).links,
  ]) {
    assert.throws(() => journal.reserve({ ...valid, links }), { code: 'SOURCE_CHANGED' });
  }
  assert.throws(
    () =>
      journal.reserve(valid, () => {
        renameSync(api, api + '-previous');
        mkdirSync(api);
      }),
    { code: 'SOURCE_CHANGED' },
  );
  assert.equal(journal.get('one'), null);
});

test('recovery checks every selected directory without returning the private roots or changing receipts', async (t) => {
  const { api, dir } = await personal(t);
  await open(api);
  const { app, api: service, shared, other } = checkout(t);
  const journal = ledger(t, dir),
    previous = job('w', app, [service, shared]);
  assert(journal.reserve(previous));
  journal.save({ ...previous, state: 'blocked' });
  const file = join(dir, 'delivery', 'requests.sqlite'),
    before = readFileSync(file);
  const view = async (roots) => (await recoveryView(api, dir, roots, 'w', 'w')).delivery;
  assert.equal((await view([])).sameRoot, null);
  for (const selected of [
    [app],
    [app, other, shared],
    [app, service, service],
    [service, shared],
  ]) {
    const report = await view(selected);
    assert.equal(report.sameRoot, false);
    assert.equal(report.next, 'refresh-work');
  }
  const roots = [other, shared, app, service];
  const report = await view(roots);
  assert.equal(report.sameRoot, true);
  for (const value of [service, shared, app, previous.links[0].rootIdentity, previous.links[1].id])
    assert(!JSON.stringify(report).includes(value));
  renameSync(shared, shared + '-old');
  symlinkSync(shared + '-old', shared);
  assert.equal((await view(roots)).sameRoot, false);
  renameSync(shared, shared + '-link');
  mkdirSync(shared);
  assert.equal((await view(roots)).sameRoot, false);
  assert.deepEqual(readFileSync(file), before);
  assert(!existsSync(join(dir, 'execution')));
  const db = new DatabaseSync(file);
  try {
    db.prepare("UPDATE requests SET body=json_remove(body,'$.links[1].rootIdentity')").run();
  } finally {
    db.close();
  }
  await assert.rejects(view(roots), { code: 'STATE_CHANGED' });
});

test('an original-turn continuation cannot remove, rename or redirect a linked project', (t) => {
  const { app, api, shared } = checkout(t),
    journal = ledger(t, temp(t));
  const first = job('one', app, [api]);
  const action = addAction(first);
  assert(journal.reserve(first));
  first.state = 'blocked';
  journal.save(first);
  const resume = {
    ...job('new', app, [api]),
    work: first.work,
    resumes: { request: first.request, action: action.id, sourceDigest: digest(first) },
  };
  const updated = { ...resume.links[0], id: 'changed' };
  for (const links of [undefined, [updated], job('new', app, [shared]).links]) {
    assert.throws(() => journal.reserve({ ...resume, links }), { code: 'STALE' });
  }
  assert(journal.reserve(resume));
});

test('Codex read offers bind the exact linked roots and expire before any host read on replacement', async (t) => {
  const { api, dir } = await personal(t);
  await open(api);
  const { app, api: service } = checkout(t),
    previous = job('w', app, [service]);
  const action = addAction(previous);
  const { request, requestDigest } = requestIdentity('w', {
    id: action.id,
    cwd: app,
    host: 'codex',
    prompt: 'Only the original request',
    executable: process.execPath,
    targetRevision: '1',
    expiresAt: previous.expiresAt,
  });
  const lease = new Lease(dir, 'w', request, requestDigest, action.approval);
  t.after(() => lease.close());
  lease.reserve(app, digest('binding'));
  lease.progress('turn-started', 'session', 'turn');
  const check = (links) => {
    const plan = {
      root: app,
      links,
      host: { host: 'codex', executable: process.execPath, timeoutMs: 3000, maxOutputBytes: 4096 },
    };
    const checks = new TurnChecks(
      dir,
      { plan },
      () => {},
      () => previous,
    );
    t.after(() => checks.close());
    return checks;
  };
  assert.equal(check(undefined).offer(previous), undefined);
  assert.equal(check([{ id: 'redirected', root: service }]).offer(previous), undefined);
  const checks = check([{ id: previous.links[0].id, root: service }]);
  const ticket = checks.offer(previous);
  assert(ticket);
  assert(!JSON.stringify(ticket).includes(service));
  renameSync(service, service + '-old');
  mkdirSync(service);
  assert.equal(checks.offer(previous), undefined);
  await assert.rejects(checks.inspect(api, ticket), { code: 'STALE' });
});
test('authorization cannot move a held dependency underneath a newly requested parent', (t) => {
  const { app, api, other } = checkout(t),
    journal = ledger(t, temp(t));
  assert(journal.reserve(job('one', app, [api])));
  assert.throws(
    () =>
      journal.reserve(job('two', other), () => {
        renameSync(api, join(other, 'relocated'));
        mkdirSync(api);
      }),
    { code: 'ACTIVE' },
  );
  assert.equal(journal.get('two'), null);
});
