import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  cpSync,
  rmSync,
  symlinkSync,
  linkSync,
  renameSync,
  realpathSync,
  chmodSync,
  statSync,
  existsSync,
} from 'node:fs';
import { SkillLibrary } from '../dist/skills/service.js';
import { skillsCommand } from '../dist/skills/commands.js';
import { skillRoot } from '../dist/resources.js';
import { libraryRequest } from '../dist/library-view.js';
import {
  installationStatus,
  previewInstallation,
  prepareInstallation,
  recoverInstallation,
  applyInstallation,
} from '../dist/install.js';

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'clinx-skills-')));
  const state = join(root, 'state'),
    host = join(root, 'host');
  mkdirSync(host);
  const lib = new SkillLibrary(state);
  t.after(() => {
    lib.close();
    rmSync(root, { recursive: true, force: true });
  });
  function make(source = 'garden', meta = {}, kind = 'offline', name = 'boards') {
    const path = mkdtempSync(join(root, 'source-'));
    mkdirSync(join(path, 'references'));
    writeFileSync(
      join(path, 'SKILL.md'),
      '---\nname: ' +
        name +
        '\ndescription: Keep the project boards current\n---\nRead the notes.\n',
    );
    writeFileSync(join(path, 'references', 'notes.md'), 'Check the displayed column.');
    writeFileSync(
      join(path, 'clinx.json'),
      JSON.stringify({ owner: 'editor', triggers: ['board', '任务面板'], version: '1', ...meta }),
    );
    return { source, path, kind };
  }
  function lock(task, ...refs) {
    const request = { task, refs };
    return lib.lock(request, lib.preview(request).previewDigest);
  }
  function install(task, name = 'boards') {
    const request = { host, name, ...(task ? { task } : {}) };
    return applyInstallation(lib, request, previewInstallation(lib, request).previewDigest);
  }
  return { root, host, state, lib, make, lock, install };
}

test('both procedures are portable, shared references are byte-identical and drift breaks the build', (t) => {
  const { root } = fixture(t);
  cpSync(skillRoot, join(root, 'skills'), { recursive: true });
  mkdirSync(join(root, 'scripts'));
  const check = join(root, 'scripts/skills.mjs');
  cpSync(new URL('../scripts/skills.mjs', import.meta.url), check);
  const run = (mode) => execFileSync(process.execPath, [check, mode], { cwd: root, stdio: 'pipe' });
  run('check');
  const ref = join(root, 'skills/clinx-delivery/references/navigation.md');
  writeFileSync(ref, 'stale');
  assert.throws(() => run('check'));
  run('sync');
  run('check');
  assert.match(readFileSync(ref, 'utf8'), /request or event/);
  for (const name of ['clinx-delivery', 'clinx-knowledge']) {
    const entry = readFileSync(join(skillRoot, name, 'SKILL.md'), 'utf8');
    assert.ok(entry.includes('name: ' + name));
    assert.match(entry, /No .*CLI/);
  }
});

test('source identity, version ambiguity, sidecar drift and immutable task pins', (t) => {
  const { lib, make, lock } = fixture(t);
  const a = make();
  const v1 = lib.import(a);
  assert.equal(v1.files.length, 3);
  assert.throws(() => lib.import(a, '0'.repeat(64)), /digest/);
  lock('one', v1.ref);
  writeFileSync(join(a.path, 'references/notes.md'), 'New and different');
  assert.throws(() => lib.import(a), /already exists/);
  assert.match(lib.read('one', 'boards', 'references/notes.md').text, /displayed/);
  const b = lib.import(make('garden', { version: '2' }));
  const c = lib.import(make('club', {}, 'team'));
  assert.throws(() => lock('two', 'boards'), /Ambiguous/);
  assert.throws(() => lock('two', 'garden/boards'), /Ambiguous/);
  assert.throws(() => lock('two', b.ref, c.ref), /Conflicting/);
  assert.throws(() => lock('one', c.ref), /already locked/);
  assert.equal(lock('two', b.ref).selected[0].version, '2');
  assert.equal(lib.suggest({ query: '任务面板怎样改' }).outcome, 'abstained');
  assert.equal(lib.suggest({ query: b.ref }).suggestions[0].ref, b.ref);
  assert.throws(() => lib.read('two', 'boards', '../notes.md'), /not part/);
});

test('scope, permissions, expiry, exclusions, refusal and mandatory group constraints', (t) => {
  const { lib, make, lock } = fixture(t);
  const project = lib.import(
    make(
      'project',
      { projects: ['reader'], permissions: ['display'], excludes: ['archive'] },
      'project',
    ),
  );
  const base = { query: 'board', project: 'reader', permissions: ['display'] };
  for (const ctx of [
    { ...base, query: 'unrelated' },
    { ...base, query: 'board archive' },
    { ...base, project: 'other' },
    { ...base, permissions: [] },
  ]) {
    assert.equal(lib.suggest(ctx).outcome, 'abstained');
  }
  assert.equal(lib.suggest(base).suggestions[0].ref, project.ref);
  const ctx = { ...base, task: 'p', refs: [project.ref] };
  const plan = lib.preview(ctx);
  lib.setPreference(project.ref, 'decline');
  assert.throws(() => lib.lock(ctx, plan.previewDigest), /declined/);
  lib.setPreference(project.ref, 'allow');
  lib.lock(ctx, plan.previewDigest);
  const expired = lib.import(make('past', { expiresAt: '2020-07-01T00:00:00Z' }));
  const delivery = 'builtin/clinx-delivery@1.0.2';
  lib.collection({ name: 'optional', refs: [delivery, expired.ref], required: [delivery] });
  assert.equal(lib.preview({ task: 'o', refs: ['+optional'] }).skipped[0].reason, 'expired');
  lib.collection({ name: 'required', refs: [delivery, expired.ref], required: [expired.ref] });
  assert.throws(() => lock('r', '+required'), /expired/);
  lib.setPreference(project.ref, 'withdraw', 'no longer maintained');
  lib.setPreference(project.ref, 'allow');
  assert.equal(lib.inspect('p').available, false);
  assert.throws(() => lib.read('p', 'boards'), /unavailable/);
});

test('dependencies must be exact, acyclic, present and compatible', (t) => {
  const { lib, make, lock } = fixture(t);
  const add = (name, meta) => lib.import(make('team', meta, 'team', name));
  const a = add('a', { dependencies: ['team/b@1'] });
  assert.throws(() => lock('x', a.ref), /Missing/);
  add('b', { dependencies: ['team/a@1'] });
  assert.throws(() => lock('x', a.ref), /Circular/);
  add('c', { dependencies: ['b'] });
  assert.throws(() => lock('x', 'c'), /Pin/);
  add('d', { dependencies: ['builtin/clinx-delivery@1.0.2'], conflicts: ['clinx-knowledge'] });
  assert.throws(() => lock('x', 'd', 'clinx-knowledge'), /Conflict/);
  const record = lock('x', 'd');
  assert.deepEqual(
    record.selected.map((i) => i.name),
    ['clinx-delivery', 'd'],
  );
  lib.setPreference(record.selected[0].ref, 'withdraw');
  assert.throws(() => lib.read('x', 'd'), /unavailable/);
});

test('Git reads the exact source commit and ignores uncommitted edits', (t) => {
  const { lib, make, lock } = fixture(t);
  const src = make('history', {}, 'git');
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.hooksPath=/dev/null',
        ...args,
      ],
      { cwd: src.path, encoding: 'utf8', stdio: 'pipe' },
    ).trim();
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'fixture');
  const commit = git('rev-parse', 'HEAD');
  writeFileSync(join(src.path, 'references/notes.md'), 'do not read this');
  assert.throws(() => lib.import({ ...src, commit: 'HEAD' }), /full Git/);
  assert.throws(() => lib.import({ ...src, commit, subdir: '../' }), /path/);
  const item = lib.import({ ...src, commit });
  lock('git', item.ref);
  assert.match(lib.read('git', 'boards', 'references/notes.md').text, /displayed/);
});

test('plain file boundaries, missing and oversized entry, no hidden execution', (t) => {
  const { root, lib, make } = fixture(t);
  for (const kind of ['symlink', 'hardlink', 'oversize', 'missing']) {
    const src = make();
    const path = join(src.path, 'SKILL.md');
    if (kind === 'symlink') symlinkSync(root, join(src.path, 'external'), 'dir');
    if (kind === 'hardlink') linkSync(path, join(root, 'external'));
    if (kind === 'oversize') writeFileSync(path, Buffer.alloc(1024 * 1024 + 1));
    if (kind === 'missing') rmSync(path);
    assert.throws(() => lib.import(src));
  }
  const data = make();
  writeFileSync(join(data.path, 'setup.js'), 'throw Error("do not run")');
  assert.equal(lib.import(data).files.length, 4);
});

test('terminal reports, exact adapter observations, visibility and effectiveness are distinct', (t) => {
  const { lib, lock } = fixture(t);
  const entry = lock('task', 'clinx-knowledge').selected[0];
  assert.equal(lib.read('task', entry.name).use, 'unknown');
  const obs = {
    name: entry.name,
    digest: entry.digest,
    host: 'host',
    kind: 'read',
    evidence: 'r1',
  };
  const saved = lib.observe('task', obs);
  assert.deepEqual(saved, lib.observe('task', obs));
  assert.throws(() => lib.observe('task', { ...obs, kind: 'reported-used' }), /Conflicting/);
  assert.throws(() => lib.observe('task', { ...obs, digest: '0'.repeat(64) }), /different version/);
  assert.equal(lib.inspect('task').selected[0].hostObservation, 'unknown');
  lib.observe('task', { ...obs, kind: 'visible', evidence: 'r2' }, 'adapter');
  const inspected = lib.inspect('task').selected[0];
  assert.equal(inspected.hostObservation.length, 1);
  assert.equal(inspected.effect, 'unassessed');
  assert.equal(inspected.observations.length, 2);
});

test('CLI previews and confirms a complete install from an external cwd with no automatic host discovery', async (t) => {
  const { state, host } = fixture(t);
  const run = (...args) => skillsCommand([...args, '--state', state]);
  await assert.rejects(run('install', 't', 'clinx-delivery', host, '--force'));
  const ref = 'builtin/clinx-delivery';
  const p = await run('preview', 't', ref);
  await assert.rejects(run('lock', 't', ref, '--confirm', 'bad'));
  await run('lock', 't', ref, '--confirm', p.previewDigest);
  const args = ['install', 't', 'clinx-delivery', host];
  const plan = await run(...args);
  assert.equal(existsSync(join(host, 'clinx-delivery')), false);
  await run(...args, '--confirm', plan.previewDigest);
  const status = await run('status', 'clinx-delivery', host);
  assert.equal(status.state, 'intact');
  assert.equal(status.hostObservation, 'unknown');
  assert.equal(status.files.length, plan.files.length);
  assert.equal((await run(...args)).action, 'unchanged');
  const old = await run('remove', 'clinx-delivery', host);
  await run('remove', 'clinx-delivery', host, '--confirm', old.previewDigest);
  assert.equal((await run('status', 'clinx-delivery', host)).state, 'absent');
});
test('missing output is observed even when input bytes are unchanged, repairs need review', (t) => {
  const { host, lib, make, lock, install } = fixture(t);
  lock('task', lib.import(make()).ref);
  install('task');
  const request = { host, name: 'boards', task: 'task' };
  const before = previewInstallation(lib, request);
  rmSync(join(host, 'boards/references/notes.md'));
  assert.equal(installationStatus(lib, host, 'boards').state, 'incomplete');
  assert.equal(previewInstallation(lib, request).action, 'repair');
  assert.throws(() => applyInstallation(lib, request, before.previewDigest), /changed/);
  install('task');
  assert.equal(installationStatus(lib, host, 'boards').state, 'intact');
  rmSync(join(host, 'boards'), { recursive: true });
  assert.equal(installationStatus(lib, host, 'boards').state, 'missing');
  install('task');
  assert.equal(installationStatus(lib, host, 'boards').state, 'intact');
});
test('protects user additions, edits, file mode changes and links during switches and removal', (t) => {
  const { host, lib, make, lock, install } = fixture(t);
  lock('first', lib.import(make()).ref);
  lock('second', lib.import(make('garden', { version: '2' })).ref);
  const target = join(host, 'boards');
  mkdirSync(target);
  assert.throws(() => install('first'), /Unmanaged/);
  rmSync(target, { recursive: true });
  install('first');
  const local = join(target, 'local.md');
  writeFileSync(local, 'keep');
  for (const task of ['second', null]) assert.throws(() => install(task), /modified/);
  assert.equal(readFileSync(local, 'utf8'), 'keep');
  rmSync(local);
  symlinkSync(host, local, 'dir');
  assert.equal(installationStatus(lib, host, 'boards').state, 'unreadable');
  assert.throws(() => install('second'), /link/);
  rmSync(local);
  const file = join(target, 'SKILL.md');
  chmodSync(file, 0o640);
  assert.throws(() => install('second'), /modified/);
  chmodSync(file, 0o600);
  writeFileSync(file, 'personal change');
  assert.throws(() => install('second'), /modified/);
  assert.equal(readFileSync(file, 'utf8'), 'personal change');
});
for (const phase of ['prepared', 'moved-old', 'activated', 'cancel']) {
  test('independent client resumes a stopped directory switch at ' + phase, (t) => {
    const { host, state, lib, make, lock, install } = fixture(t);
    lock('old', lib.import(make()).ref);
    lock('new', lib.import(make('garden', { version: '2' })).ref);
    install('old');
    const request = { host, name: 'boards', task: 'new' };
    const id = prepareInstallation(lib, request, previewInstallation(lib, request).previewDigest);
    const target = join(host, 'boards');
    if (phase !== 'prepared') renameSync(target, join(state, 'saved-' + id));
    if (phase === 'activated' || phase === 'cancel') renameSync(join(state, 'stage-' + id), target);
    assert.throws(() => install('old'), /Recover/);
    const other = new SkillLibrary(state);
    try {
      const status = installationStatus(other, host, 'boards');
      assert.equal(status.pending, id);
      assert.throws(() => recoverInstallation(other, host, 'boards', 'bad'), /matching/);
      recoverInstallation(other, host, 'boards', id, phase === 'cancel');
      const res = installationStatus(other, host, 'boards');
      assert.equal(res.state, 'intact');
      assert.equal(res.owner.task, phase === 'cancel' ? 'old' : 'new');
      assert.equal(res.pending, null);
      assert.equal(lib.inspect('old').selected[0].version, '1');
    } finally {
      other.close();
    }
  });
}
test('revocation after staging blocks activation, later user files are never discarded', (t) => {
  const { host, lib, make, lock } = fixture(t);
  const item = lib.import(make());
  lock('task', item.ref);
  const request = { host, name: 'boards', task: 'task' };
  const id = prepareInstallation(lib, request, previewInstallation(lib, request).previewDigest);
  lib.setPreference(item.ref, 'withdraw');
  assert.throws(() => recoverInstallation(lib, host, 'boards', id), /unavailable/);
  assert.equal(existsSync(join(host, 'boards')), false);
  recoverInstallation(lib, host, 'boards', id, true);
  lock('new', lib.import(make('club')).ref);
  request.task = 'new';
  const pending = prepareInstallation(
    lib,
    request,
    previewInstallation(lib, request).previewDigest,
  );
  mkdirSync(join(host, 'boards'));
  const local = join(host, 'boards/local.md');
  writeFileSync(local, 'mine');
  assert.throws(() => recoverInstallation(lib, host, 'boards', pending), /paused/);
  assert.equal(readFileSync(local, 'utf8'), 'mine');
});
test('private skill state and sealed recovery markers on the parent and library', (t) => {
  const { root, state } = fixture(t);
  if (process.platform !== 'win32')
    assert.equal(statSync(join(state, 'library.sqlite')).mode & 0o777, 0o600);
  writeFileSync(join(state, '.clinx-recovery'), 'inspect offline');
  assert.throws(() => new SkillLibrary(state), /restored skills/);
  writeFileSync(join(root, '.clinx-recovery'), 'inspect offline');
  const next = join(root, 'new');
  assert.throws(() => new SkillLibrary(next), /restored skills/);
  assert.equal(existsSync(next), false);
});
test('selective deletion is exact, transactional and resistant to replay across processes', async (t) => {
  const { state, lib, lock } = fixture(t);
  const item = lock('private-task', 'clinx-delivery').selected[0];
  lock('other', 'clinx-delivery');
  const obs = {
    name: item.name,
    digest: item.digest,
    kind: 'read',
    host: 'private-host',
    evidence: 'private-evidence',
  };
  const run = (...args) => skillsCommand([...args, '--state', state]);
  lib.observe('private-task', obs, 'adapter');
  lib.observe('other', obs);
  const exported = await run('export-observations', 'private-task');
  assert.equal(exported.items.length, 1);
  const id = exported.items[0].id;
  const args = ['forget-observations', 'private-task', id];
  const preview = await run(...args);
  await assert.rejects(run('forget-observations', 'other', id), /distinct/);
  await assert.rejects(run(...args, id), /distinct/);
  const second = { ...obs, host: 'other-host', evidence: 'next' };
  const saved = lib.observe('private-task', second);
  await assert.rejects(run(...args, '--confirm', preview.previewDigest), /exact/);
  const current = await run(...args);
  await assert.rejects(
    run('forget-observations', 'private-task', 'all', '--confirm', current.previewDigest),
    /exact/,
  );
  const receipt = await run(...args, '--confirm', current.previewDigest);
  assert.deepEqual(Object.keys(receipt).sort(), ['proof', 'removed']);
  assert.equal(receipt.removed, 1);
  assert(!JSON.stringify(lib.store.all('observation-removed')).includes('private-'));
  await assert.rejects(run(...args, '--confirm', current.previewDigest), /distinct/);
  await assert.rejects(
    run('observe', 'private-task', obs.name, obs.digest, obs.host, 'visible', obs.evidence),
    /removed/,
  );
  assert.throws(() => lib.observe('private-task', obs, 'adapter'), /removed/);
  assert.deepEqual(lib.observe('private-task', second), saved);
  const report = lib.exportObservations('private-task');
  assert.equal(report.counts.retained, 1);
  assert.equal(report.counts.removed, 1);
  assert.equal(report.items[0].evidence, 'next');
  assert.equal(lib.exportObservations('other').counts.retained, 1);
  assert.equal(lib.inspect('private-task').selected[0].hostObservation, 'unknown');
});
test('stop and erase never unlock dependencies or touch user files, even after withdrawal', async (t) => {
  const { lib, state, host, make, lock, install } = fixture(t);
  const entry = lib.import(make());
  const pin = lock('task', entry.ref, 'clinx-delivery');
  install('task');
  const marker = join(host, 'boards', 'local.md');
  writeFileSync(marker, 'kept');
  const obs = {
    name: entry.name,
    digest: entry.digest,
    kind: 'visible',
    host: 'cli',
    evidence: 'read1',
  };
  lib.observe('task', obs);
  const first = lib.forgetObservations('task', 'all');
  await skillsCommand(['stop-observing', 'task', '--state', state]);
  assert.equal(lib.inspect('task').collecting, false);
  assert.throws(() => lib.observe('task', { ...obs, evidence: 'again' }, 'adapter'), /stopped/);
  assert.throws(() => lib.forgetObservations('task', 'all', first.previewDigest), /exact/);
  lib.setPreference(entry.ref, 'withdraw');
  const next = lib.forgetObservations('task', 'all');
  lib.forgetObservations('task', 'all', next.previewDigest);
  assert.equal(lib.exportObservations('task').counts.withoutRecords, 2);
  assert.equal(lib.inspect('task').previewDigest, pin.previewDigest);
  assert.equal(lib.inspect('task').available, false);
  assert.equal(readFileSync(marker, 'utf8'), 'kept');
});
test('reject a non-private library file', (t) => {
  if (process.platform === 'win32') return;
  const { state } = fixture(t);
  chmodSync(join(state, 'library.sqlite'), 0o644);
  assert.throws(() => new SkillLibrary(state), /Unexpected skills state/);
});

test('locked bytes and delivery do not load optional history or mix snapshots across members', (t) => {
  const { lib, make, lock } = fixture(t);
  const item = lib.import(make());
  const pin = lock('journey', item.ref, 'clinx-delivery', 'clinx-knowledge');
  const scope = { project: 'local', query: 'boards', permissions: [] };
  const expected = pin.selected.map((i) => lib.read('journey', i.name));
  lib.observe('journey', {
    name: item.name,
    digest: item.digest,
    kind: 'read',
    host: 'host1',
    evidence: 'case1',
  });
  const get = lib.store.get.bind(lib.store);
  const kinds = [];
  const spy = t.mock.method(lib.store, 'get', (kind, id) => {
    kinds.push(kind);
    return get(kind, id);
  });
  const actual = lib.readForDelivery('journey', scope);
  assert.deepEqual(actual, {
    task: 'journey',
    selection: pin.previewDigest,
    entries: expected,
    adoption: 'unknown',
  });
  assert.equal(kinds.filter((k) => k === 'locks').length, 1);
  assert.equal(kinds.filter((k) => k === 'bytes').length, 3);
  assert.deepEqual(lib.read('journey', item.name), expected[0]);
  assert(!kinds.includes('observations'));
  spy.mock.restore();
  const payload = lib.store.get('bytes', item.digest);
  lib.store.put('bytes', item.digest, { ...payload, 'references/notes.md': 'AQ==' });
  assert.throws(() => lib.readForDelivery('journey', scope), /Invalid stored skill bytes/);
  lib.store.put('bytes', item.digest, payload);
  lib.setPreference(item.ref, 'withdraw');
  assert.equal(lib.readForDelivery('journey', scope), null);
  assert.equal(lib.exportObservations('journey').counts.retained, 1);
});
test('workbench scopes suggestions, lock and delivery to the full title and detail', async (t) => {
  const { state, lib, make } = fixture(t);
  const entry = lib.import(make('garden', { triggers: ['lookup'], excludes: ['banned'] }));
  const goal = { title: 'lookup', detail: 'x'.repeat(3993) + ' banned' };
  const api = {
    personal: true,
    project: 'local',
    result: async () => ({ work: { work: 'train', rev: 1, goal } }),
  };
  const call = (action, extra = {}) =>
    libraryRequest(api, state, action, { work: 'train', rev: 1, ...extra });
  const refs = [entry.ref];
  for (const [title, detail] of [
    ['lookup', goal.detail],
    ['banned', 'lookup'],
    ['lookup ' + 'x'.repeat(233), goal.detail],
  ]) {
    Object.assign(goal, { title, detail });
    const view = await call('current');
    assert.equal(view.items.find((i) => i.ref === entry.ref).restriction, 'excluded-context');
    assert(!view.suggestions.some((i) => i.ref === entry.ref));
    await assert.rejects(call('preview', { refs }), /excluded-context/);
  }
  Object.assign(goal, { title: 'lookup', detail: 'available' });
  const view = await call('current');
  assert(view.suggestions.some((i) => i.ref === entry.ref));
  const plan = await call('preview', { refs });
  await call('lock', { refs, approval: plan.previewDigest });
  assert.deepEqual((await call('scope')).status, {
    available: true,
    selected: [{ name: entry.name, restriction: null }],
  });
  const task = view.task;
  const obs = {
    name: entry.name,
    digest: entry.digest,
    host: 'hidden-host',
    evidence: 'hidden-1',
    kind: 'read',
  };
  lib.observe(task, obs);
  lib.observe(task, { ...obs, kind: 'visible', evidence: 'hidden-2' }, 'adapter');
  lib.observe(task, { ...obs, kind: 'reported-unused', evidence: 'hidden-3' });
  lib.stopObserving(task);
  const inspected = await call('current');
  assert.equal(inspected.status.collecting, false);
  assert.deepEqual(inspected.status.selected[0].activity, {
    adapterVisible: 1,
    adapterRead: 0,
    reportedRead: 1,
    reportedVisible: 0,
    used: 0,
    unused: 1,
    aligned: 0,
    comparisons: 0,
  });
  assert(!JSON.stringify(inspected).includes('hidden-'));
  lib.setPreference(entry.ref, 'withdraw');
  assert.equal((await call('scope')).status.available, false);
  assert.equal((await call('current')).status.available, false);
  await assert.rejects(call('scope', { rev: 2 }), { code: 'STALE' });
  await assert.rejects(libraryRequest({ ...api, personal: false }, state, 'scope', {}), {
    code: 'UNAVAILABLE',
  });
});
test('stopped collection and a denied context do not prevent a fresh authorized read in another scope', (t) => {
  const { lib, make } = fixture(t);
  const item = lib.import(
    make(
      'guide',
      { projects: ['shelf'], permissions: ['notes'], excludes: ['private'] },
      'project',
    ),
  );
  const ctx = { project: 'shelf', permissions: ['notes'], query: 'public' };
  const input = { ...ctx, task: 'team', refs: [item.ref] };
  lib.lock(input, lib.preview(input).previewDigest);
  lib.stopObserving('team');
  for (const change of [{ query: 'private' }, { project: 'other' }, { permissions: [] }])
    assert.equal(lib.readForDelivery('team', { ...ctx, ...change }), null);
  for (const missing of [
    undefined,
    null,
    { project: 'shelf', permissions: ['notes'] },
    { ...ctx, query: '' },
    { ...ctx, permissions: undefined },
  ]) {
    assert.throws(() => lib.readForDelivery('team', missing));
  }
  assert.equal(lib.readForDelivery('team', ctx).entries[0].digest, item.digest);
  assert.equal(lib.exportObservations('team').counts.retained, 0);
});
