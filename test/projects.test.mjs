import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { temp, goal, personal, request } from './helpers.mjs';
import { initTeam, serve, setMember, Workspace } from '../dist/index.js';

const cli = resolve('bin/clinx.mjs');
function setup(t, extra = {}) {
  const cwd = realpathSync(temp(t)),
    state = join(cwd, 'state');
  const env = { PATH: process.env.PATH, HOME: cwd, CLINX_HOME: state, ...extra };
  const options = { cwd, env, timeout: 30000 };
  const a = join(cwd, 'first', 'store'),
    b = join(cwd, 'second', 'store');
  for (const [i, path] of [a, b].entries()) {
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'city' + i + '.ts'), 'export const signature = ' + i);
    writeFileSync(
      join(path, 'package.json'),
      JSON.stringify({
        scripts: { prepare: 'touch executed', test: 'touch executed', build: 'touch executed' },
      }),
    );
  }
  const text = async (...args) =>
    (await promisify(execFile)(process.execPath, [cli, ...args], options)).stdout;
  async function run(...args) {
    try {
      return JSON.parse(await text(...args, '--json'));
    } catch (e) {
      if (e.code !== 1 || !e.stdout) throw e;
      const { error } = JSON.parse(e.stdout);
      throw Object.assign(new Error(error.message), error);
    }
  }
  async function start(project, title) {
    writeFileSync(join(cwd, 'goal.json'), JSON.stringify({ ...goal, title }));
    await run('start', 'w', '--file', 'goal.json', '--request', 'open', '--project', project);
  }
  async function browser(...args) {
    const proc = spawn(process.execPath, [cli, 'serve', ...args, '--json'], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const exit = once(proc, 'exit');
    const close = async () => {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGTERM');
      await exit;
    };
    t.after(close);
    const lines = createInterface({ input: proc.stdout });
    const first = await Promise.race([
      once(lines, 'line'),
      exit.then(() => {
        throw Error('Server exited before ready');
      }),
    ]);
    const result = JSON.parse(first[0]);
    assert(!result.error, result.error?.message);
    const url = new URL(result.url);
    const params = new URLSearchParams(url.hash.slice(1));
    const call = async (path, data, status = 200) => {
      const res = await fetch(url.origin + '/api/' + path, {
        method: data ? 'POST' : 'GET',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + params.get('key'),
          Origin: url.origin,
        },
        ...(data ? { body: JSON.stringify(data) } : {}),
      });
      const value = await res.json();
      assert.equal(res.status, status, value.message);
      return value;
    };
    return { call, work: params.get('work'), close };
  }
  return { a, b, cwd, state, run, text, browser, start };
}

test('project links are local, explicit, versioned, path-minimizing and do not run the repository', async (t) => {
  const { a, b, cwd, state, run, text } = setup(t);
  assert.deepEqual(await run('project', 'list'), { items: [] });
  await assert.rejects(run('assess', 'signature', '--project', 'missing'), { code: 'NOT_FOUND' });
  await assert.rejects(run('draft', 'signature', '--project', 'missing'), { code: 'NOT_FOUND' });
  symlinkSync(a, join(cwd, 'alias'));
  await assert.rejects(run('project', 'bind', 'one', '--root', 'alias'));
  assert(!existsSync(state));
  const one = await run('project', 'bind', 'one', '--root', a);
  assert.equal(one.roots[0].name, 'store');
  assert.equal(one.open, 'clinx serve --project one --binding ' + one.version);
  assert.deepEqual(await run('project', 'list'), { items: [one] });
  assert(!(await text('project', 'list')).includes(cwd));
  assert(!JSON.stringify(one).includes(cwd));
  assert.equal((await run('project', 'list', '--paths')).items[0].roots[0].path, a);
  const assessment = await run('assess', '只读调查 signature', '--project', 'one');
  assert.equal(assessment.sources[0].id, one.roots[0].id);
  assert.equal(assessment.project, 'one');
  const note = await run('assess', '只读调查 signature', '--project', 'one', '--session');
  assert.equal(note.project, 'one');
  assert.equal(note.saved, false);
  assert.match(note.text, /city0\.ts/);
  assert(!note.text.includes(cwd));
  await assert.rejects(run('assess', 'signature', '--project', 'one', '--root', b), {
    code: 'PROJECT_MISMATCH',
  });
  await assert.rejects(run('project', 'bind', 'one', '--root', b), { code: 'STALE' });
  await assert.rejects(run('project', 'bind', 'bad', '--root', state), { code: 'SCOPE' });
  const two = await run('project', 'bind', 'one', '--root', b, '--replace', one.version);
  assert.notEqual(two.version, one.version);
  await assert.rejects(run('project', 'forget', 'one', '--expect', one.version), { code: 'STALE' });
  await assert.rejects(run('project', 'bind', 'one', '--root', a, '--replace', one.version), {
    code: 'STALE',
  });
  assert.deepEqual(await run('project', 'forget', 'one', '--expect', two.version), {
    project: 'one',
    forgotten: true,
    workPreserved: true,
  });
  assert.deepEqual(await run('project', 'list'), { items: [] });
  for (const [i, path] of [a, b].entries())
    assert.deepEqual(readdirSync(path).sort(), ['city' + i + '.ts', 'package.json']);
});

test('only the complete set of directories can reopen a project and a remembered link never enables delivery', async (t) => {
  const { run, a, b, browser } = setup(t);
  const pair = await run('project', 'bind', 'both', '--root', a, '--root', b);
  assert.notEqual(pair.roots[0].id, pair.roots[1].id);
  assert.deepEqual(await run('project', 'bind', 'both', '--root', b, '--root', a), pair);
  await assert.rejects(run('serve', '--root', a), { code: 'PROJECT_AMBIGUOUS' });
  await assert.rejects(run('serve', '--project', 'both', '--delivery-profile', 'unknown.json'), {
    code: 'SCOPE',
  });
  const p = await browser('--root', b, '--root', a);
  const me = await p.call('me');
  assert.equal(me.project, 'both');
  assert.equal(me.reopen, pair.open);
  assert.deepEqual(me.localContext, { bound: true, roots: pair.roots });
  assert.equal(me.delivery, undefined);
  await p.close();
  await run('project', 'bind', 'other', '--root', a, '--root', b);
  await assert.rejects(run('serve', '--root', a, '--root', b), { code: 'PROJECT_AMBIGUOUS' });
  const choose = await browser('--project', 'other', '--root', b, '--root', a);
  assert.equal((await choose.call('me')).project, 'other');
  await choose.close();
  const empty = await browser();
  assert.deepEqual((await empty.call('me')).localContext, { bound: false, roots: [] });
  await empty.close();
});

test('restart from another directory, resume only the selected work, reject changed links and stale tabs', async (t) => {
  const { a, b, run, browser, start } = setup(t);
  const one = await run('project', 'bind', 'one', '--root', a);
  await run('project', 'bind', 'two', '--root', b);
  await start('one', 'Find a city');
  await start('two', 'Find a store');
  const original = await run('show', 'w', '--project', 'one');
  await assert.rejects(run('serve', '--project', 'one', '--work', 'missing'), {
    code: 'NOT_FOUND',
  });
  const p = await browser('--project', 'one', '--work', 'w');
  assert.equal(p.work, 'w');
  const initial = await p.call('notes');
  const draft = { expected: initial.draft.version, text: '保留原文。' };
  const saved = await p.call('notes/draft', draft);
  await p.call('notes/draft', draft, 409);
  await p.call('notes/pin', { work: 'w', expected: initial.pin.version, seq: 9 }, 409);
  const pinned = await p.call('notes/pin', { work: 'w', expected: initial.pin.version, seq: 1 });
  assert.deepEqual(pinned.draft, saved.draft);
  assert.equal(pinned.pinned.goal.title, 'Find a city');
  assert.deepEqual(await p.call('attention'), await run('attention', '--project', 'one'));
  await p.close();
  const other = await browser('--root', b, '--work', 'w');
  assert.equal((await other.call('works/w/result')).work.goal.title, 'Find a store');
  assert.equal((await other.call('notes')).draft.text, null);
  await other.close();
  const resumed = await browser('--root', a);
  assert.deepEqual(await resumed.call('notes'), pinned);
  const rebound = await run('project', 'bind', 'one', '--root', b, '--replace', one.version);
  for (const [path, data] of [
    ['notes'],
    ['assess', { goal: 'read' }],
    ['notes/draft', { expected: saved.draft.version, text: null }],
    ['commands', request('open', { goal, expected: 0 }, 'new')],
  ]) {
    assert.equal((await resumed.call(path, data, 409)).code, 'PROJECT_CHANGED');
  }
  await resumed.close();
  const changed = await browser('--project', 'one');
  assert.equal((await changed.call('notes')).draft.text, null);
  await changed.close();
  const again = await run('project', 'bind', 'one', '--root', a, '--replace', rebound.version);
  const restored = await browser('--project', 'one');
  const afterRebind = await restored.call('notes');
  assert.deepEqual(afterRebind.pinned, pinned.pinned);
  assert.equal(afterRebind.draft.text, pinned.draft.text);
  assert.notEqual(afterRebind.draft.version, pinned.draft.version);
  await restored.call('notes/draft', { expected: pinned.draft.version, text: 'stale' }, 409);
  renameSync(a, a + '-old');
  mkdirSync(a);
  assert.equal((await restored.call('notes', undefined, 409)).code, 'SOURCE_CHANGED');
  await assert.rejects(run('assess', 'signature', '--project', 'one'), { code: 'SOURCE_CHANGED' });
  await restored.close();
  await run('project', 'forget', 'one', '--expect', again.version);
  assert.deepEqual(await run('show', 'w', '--project', 'one'), original);
  await assert.rejects(run('show', 'new', '--project', 'one'), { code: 'NOT_FOUND' });
});

test('team attention is an authorized remote read, with no local notes on either side', async (t) => {
  const { database: db } = await personal(t);
  const project = 'room';
  const admin = { mode: 'team', token: await initTeam(db, project, 'owner') };
  const { token } = await setMember(db, project, admin, 'person', ['contributor'], 0);
  const service = await serve({ db, project, team: true });
  t.after(() => service.close());
  const { run, a, state } = setup(t, { CLINX_TEAM_ORIGIN: service.origin, CLINX_TOKEN: token });
  const api = new Workspace(db, project, { mode: 'team', token });
  const input = await run(
    'draft',
    '保留筛选条件，翻页后仍能看到',
    '--project',
    project,
    '--root',
    a,
  );
  await api.apply(request('open', { goal: input, expected: 0 }));
  const page = await run('attention', '--project', project);
  assert.deepEqual(page, await api.attention({}));
  assert.deepEqual(page.items[0].reasons, ['rule']);
  await assert.rejects(run('project', 'bind', 'room', '--root', a), { code: 'LOCAL_ONLY' });
  await assert.rejects(run('assess', 'goal', '--project', 'room'), { code: 'LOCAL_ONLY' });
  const headers = { Authorization: 'Bearer ' + token };
  const me = await (await fetch(service.origin + '/api/me', { headers })).json();
  assert(!me.localContext && me.team);
  assert.equal((await fetch(service.origin + '/api/notes', { headers })).status, 404);
  assert(!existsSync(state));
});

test('changing an inferred selection invalidates old windows, custom state cannot open a namesake', async (t) => {
  const { a, b, cwd, state, run, browser } = setup(t);
  const alt = join(cwd, 'alt');
  await assert.rejects(run('serve', '--root', a, '--state', join(a, 'store', 'nested')), {
    code: 'SCOPE',
  });
  await assert.rejects(run('project', 'bind', 'wrong', '--root', a, '--state', join(a, 'store')), {
    code: 'SCOPE',
  });
  assert(!existsSync(join(a, 'store')));
  await assert.rejects(run('serve', '--work', 'missing'), { code: 'NOT_FOUND' });
  await assert.rejects(run('serve', '--project', 'typo', '--bogus'), { code: 'INPUT' });
  await assert.rejects(run('project', 'bind', 'typo', '--replace', 'a'.repeat(64), '--root', a), {
    code: 'STALE',
  });
  assert(!existsSync(state));
  const original = await browser('--root', a);
  const { draft } = await original.call('notes');
  assert.equal((await original.call('me')).project, 'local');
  const bound = await run('project', 'bind', 'alpha', '--root', a);
  assert.equal(
    (await original.call('notes/draft', { expected: draft.version, text: 'changed' }, 409)).code,
    'PROJECT_CHANGED',
  );
  await original.close();
  const other = await run('project', 'bind', 'alpha', '--root', b, '--state', alt);
  await assert.rejects(run(...other.open.split(' ').slice(1)), { code: 'PROJECT_CHANGED' });
  const selected = await browser(...other.open.split(' ').slice(2), '--state', alt);
  assert.equal((await selected.call('me')).localContext.roots[0].id, other.roots[0].id);
  await selected.close();
  const explicit = await browser('--project', 'alpha', '--binding', bound.version);
  const implicit = await browser('--root', a);
  await run('project', 'bind', 'also', '--root', a);
  await implicit.call('notes', undefined, 409);
  assert.equal((await explicit.call('notes')).draft.text, null);
  await explicit.close();
  await implicit.close();
  mkdirSync(join(state, 'skills'), { recursive: true });
  writeFileSync(join(state, 'skills', 'invoices.md'), 'invoiceAdjustment');
  await assert.rejects(run('serve', '--project', 'outside', '--root', join(state, 'skills')), {
    code: 'SCOPE',
  });
  const staticRead = await run('assess', 'invoiceAdjustment', '--root', cwd);
  assert.equal(staticRead.sources[0].omissions.workspace, 2);
  assert(!JSON.stringify(staticRead.suggestions).includes('invoices.md'));
});
