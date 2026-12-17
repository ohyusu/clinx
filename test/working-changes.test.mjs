import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, realpath, rm, symlink, chmod, access, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fixture, put, json } from './helpers.mjs';
import { sha256 } from '../dist/files.js';

import { workingChanges } from '../dist/working-changes.js';
import { startReview } from '../dist/review.js';
function git(root, ...args) {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}
// Establish a real committed fixture independently of the bounded reader under test.
// A transient metadata timeout must not silently become a missing baseline fixture.
function fixtureCheckout(root) {
  return {
    state: 'observed',
    root: git(root, 'rev-parse', '--show-toplevel'),
    gitDirectory: git(root, 'rev-parse', '--absolute-git-dir'),
    branch: git(root, 'symbolic-ref', '--short', 'HEAD'),
    commit: git(root, 'rev-parse', '--verify', 'HEAD'),
  };
}
async function initialRecoveryRead(f, t) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await f.inspect();
    } catch (error) {
      if (error.code !== 'WORKING_CHANGES_RETRY_READ' || attempt >= 2) throw error;
      t.diagnostic('Retrying the same read after bounded Git metadata was temporarily unavailable');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}
async function setup(t) {
  const root = await realpath(await fixture());
  t.after(() => rm(root, { recursive: true, force: true }));
  await put(join(root, 'src/readable.txt'), 'first\nsecond\n');
  await put(join(root, 'src/deleted.txt'), 'removed content\n');
  await put(join(root, '.gitignore'), 'ignored.txt\n');
  git(root, 'init', '--template=', '-b', 'codex/diff-fixture');
  git(root, 'add', '.');
  git(
    root,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgSign=false',
    'commit',
    '-m',
    'Original baseline',
  );
  const operation = randomUUID(),
    directory = join(root, '.clinx/browser-host-operations/change', operation),
    continuation = 'Original task context';
  const request = {
    version: 1,
    taskId: 'change',
    input: {
      id: operation,
      session: randomUUID(),
      locale: 'en',
      expectedDigest: 'a'.repeat(64),
      nativeDigest: 'b'.repeat(64),
    },
    createdAt: '2026-10-17T00:00:00Z',
    cwd: root,
    checkout: fixtureCheckout(root),
    continuationDigest: sha256(continuation),
    socket: { path: '/tmp/fixture.sock', dev: 1, ino: 1, uid: 1 },
  };
  await json(join(directory, 'request.json'), request);
  await put(join(directory, 'continuation.md'), continuation);
  return {
    root,
    operation,
    directory,
    request,
    inspect: (extra = {}) => workingChanges(root, 'change', { operation, ...extra }),
  };
}

test('actual working changes include terminal-written additions, modifications and deletions with a commit-bound diff', async (t) => {
  const f = await setup(t);
  await put(join(f.root, 'src/readable.txt'), 'first\nupdated\n');
  await put(join(f.root, 'src/new <literal>.txt'), 'new content\n');
  await rm(join(f.root, 'src/deleted.txt'));
  await put(join(f.root, 'ignored.txt'), 'not included');
  const before = git(f.root, 'status', '--porcelain');
  const r = await f.inspect();
  assert.deepEqual(
    r.snapshot.entries.map((x) => [x.path, x.kind]),
    [
      ['src/deleted.txt', 'deleted'],
      ['src/new <literal>.txt', 'added'],
      ['src/readable.txt', 'modified'],
    ],
  );
  const patch = await f.inspect({ snapshot: r.snapshot.digest, path: 'src/readable.txt' });
  assert.match(patch.file.patch, /-second\n\+updated/);
  assert.match(patch.file.patch, /--- a\/baseline\n\+\+\+ b\/current/);
  assert.doesNotMatch(patch.file.patch, /clinx-change-/);
  const added = await f.inspect({ snapshot: r.snapshot.digest, path: 'src/new <literal>.txt' });
  assert.match(added.file.patch, /\+new content/);
  const removed = await f.inspect({ snapshot: r.snapshot.digest, path: 'src/deleted.txt' });
  assert.match(removed.file.patch, /-removed content/);
  assert.equal(git(f.root, 'status', '--porcelain'), before);
  assert.ok(r.snapshot.baseline.commit === f.request.checkout.commit);
  assert.ok(!r.snapshot.entries.some((x) => x.path.startsWith('.clinx/')));
});

test('stale selections, path escapes, changed branches and damaged original context are refused', async (t) => {
  const f = await setup(t);
  await put(join(f.root, 'src/readable.txt'), 'one version\n');
  const r = await f.inspect();
  await put(join(f.root, 'src/readable.txt'), 'another version\n');
  await assert.rejects(
    f.inspect({ snapshot: r.snapshot.digest, path: 'src/readable.txt' }),
    /changed since/,
  );
  const current = await f.inspect();
  for (const path of [
    '../outside',
    '/etc/passwd',
    'ignored.txt',
    '.clinx/browser-host-operations/change/' + f.operation + '/request.json',
  ])
    await assert.rejects(
      f.inspect({ snapshot: current.snapshot.digest, path }),
      /no longer|relative path/,
    );
  await assert.rejects(f.inspect({ path: 'src/readable.txt' }), /snapshot/);
  git(f.root, 'checkout', '-b', 'codex/other');
  await assert.rejects(f.inspect(), /branch differs/);
  git(f.root, 'checkout', 'codex/diff-fixture');
  await put(join(f.directory, 'continuation.md'), 'changed');
  await assert.rejects(f.inspect(), /context cannot be verified/);
});

test('binary, oversized and symbolic files remain explicit and are never interpreted as text', async (t) => {
  const f = await setup(t);
  await put(join(f.root, 'src/binary.bin'), Buffer.from([0, 255, 1]));
  await put(join(f.root, 'src/large.txt'), 'x'.repeat(300 * 1024));
  await symlink('/etc/passwd', join(f.root, 'src/linked.txt'));
  const r = await f.inspect();
  assert.match(r.snapshot.entries.find((x) => x.path === 'src/linked.txt').issue, /regular/);
  const bin = await f.inspect({ snapshot: r.snapshot.digest, path: 'src/binary.bin' });
  assert.equal(bin.file.patch, null);
  assert.match(bin.file.issue, /Binary/);
  const large = await f.inspect({ snapshot: r.snapshot.digest, path: 'src/large.txt' });
  assert.equal(large.file.patch, null);
  assert.match(large.file.issue, /256 KiB/);
  const link = await f.inspect({ snapshot: r.snapshot.digest, path: 'src/linked.txt' });
  assert.equal(link.file.patch, null);
});

test('clean filters, textconv, diff drivers, filesystem monitors and source remotes never execute', async (t) => {
  const f = await setup(t);
  const marker = join(f.root, 'must-not-execute');
  await put(join(f.root, 'driver.sh'), '#!/bin/sh\nprintf dangerous > "' + marker + '"\n');
  await chmod(join(f.root, 'driver.sh'), 0o700);
  for (const key of [
    'filter.danger.clean',
    'filter.danger.smudge',
    'diff.danger.command',
    'diff.danger.textconv',
    'diff.external',
    'core.fsmonitor',
  ])
    git(f.root, 'config', key, join(f.root, 'driver.sh'));
  git(f.root, 'config', 'filter.danger.required', 'true');
  git(f.root, 'config', 'remote.fixture.url', 'ext::' + join(f.root, 'driver.sh'));
  git(f.root, 'config', 'remote.fixture.promisor', 'true');
  await put(join(f.root, '.gitattributes'), '*.txt filter=danger diff=danger\n');
  await put(join(f.root, 'src/readable.txt'), 'new raw bytes\n');
  const r = await f.inspect();
  const view = await f.inspect({ snapshot: r.snapshot.digest, path: 'src/readable.txt' });
  assert.match(view.file.patch, /new raw bytes/);
  await assert.rejects(access(marker), { code: 'ENOENT' });
});

test('selected nested sources cannot expose sibling files, even when Git has a wider root', async (t) => {
  const f = await setup(t);
  const cfg = JSON.parse(await readFile(join(f.root, 'clinx.config.json'), 'utf8'));
  cfg.sources.push({ id: 'nested', path: 'src', inputs: ['.'] });
  await json(join(f.root, 'clinx.config.json'), cfg);
  const contract = JSON.parse(
    await readFile(join(f.root, 'clinx/tasks/change/contract.json'), 'utf8'),
  );
  contract.sources = ['main', 'nested'];
  await json(join(f.root, 'clinx/tasks/change/contract.json'), contract);
  f.request.input.source = 'nested';
  f.request.cwd = join(f.root, 'src');
  f.request.checkout = fixtureCheckout(f.request.cwd);
  await json(join(f.directory, 'request.json'), f.request);
  await put(join(f.root, 'outside.txt'), 'sibling');
  await put(join(f.root, 'src/readable.txt'), 'scoped change');
  const r = await f.inspect();
  assert.deepEqual(
    r.snapshot.entries.map((x) => x.path),
    ['readable.txt'],
  );
  await assert.rejects(
    f.inspect({ snapshot: r.snapshot.digest, path: '../outside.txt' }),
    /no longer/,
  );
  cfg.sources.find((x) => x.id === 'nested').path = '.';
  await json(join(f.root, 'clinx.config.json'), cfg);
  await assert.rejects(f.inspect(), /binding/);
});

test('missing baselines and source movement do not become an empty successful diff', async (t) => {
  const f = await setup(t);
  delete f.request.checkout;
  await json(join(f.directory, 'request.json'), f.request);
  await assert.rejects(f.inspect(), /no recorded Git baseline/);
});

test('read-only HTTP diff requests are authenticated and reject ambiguous selections without changing source files', async (t) => {
  const f = await setup(t);
  await put(join(f.root, 'src/readable.txt'), 'changed\n');
  const server = await startReview(f.root, 'change', { locale: 'en' });
  t.after(() => server.stop());
  const url = new URL(server.url);
  const token = new URLSearchParams(url.hash.slice(1)).get('token');
  url.hash = '';
  const base = url.origin;
  const path = '/api/working-changes?operation=' + f.operation;
  assert.equal((await fetch(base + path)).status, 401);
  const headers = { Authorization: 'Bearer ' + token };
  const response = await fetch(base + path, { headers });
  assert.equal(response.status, 200);
  const r = await response.json();
  assert.equal(r.snapshot.changes, 1);
  assert.notEqual(
    (await fetch(base + path + '&operation=' + f.operation, { headers })).status,
    200,
  );
  assert.equal(await readFile(join(f.root, 'src/readable.txt'), 'utf8'), 'changed\n');
});

test('missing baseline objects fail locally without invoking a configured promisor remote', async (t) => {
  const f = await setup(t),
    marker = join(f.root, 'must-not-fetch');
  const oid = git(f.root, 'rev-parse', 'HEAD:src/readable.txt');
  await put(join(f.root, 'fetch-driver.sh'), '#!/bin/sh\nprintf fetched > "' + marker + '"\n');
  await chmod(join(f.root, 'fetch-driver.sh'), 0o700);
  git(f.root, 'config', 'remote.fixture.url', 'ext::' + join(f.root, 'fetch-driver.sh'));
  git(f.root, 'config', 'remote.fixture.promisor', 'true');
  git(f.root, 'config', 'protocol.ext.allow', 'always');
  await rm(join(f.root, '.git/objects', oid.slice(0, 2), oid.slice(2)));
  await put(join(f.root, 'src/readable.txt'), 'changed after baseline\n');
  let list;
  try {
    list = await f.inspect();
  } catch (error) {
    assert.match(String(error), /baseline|Git|Command failed/);
  }
  if (list)
    await assert.rejects(f.inspect({ snapshot: list.snapshot.digest, path: 'src/readable.txt' }));
  await assert.rejects(access(marker), { code: 'ENOENT' });
});

test('mode-only changes are visible, while staged-only content is not represented as working file content', async (t) => {
  const f = await setup(t);
  await chmod(join(f.root, 'src/readable.txt'), 0o755);
  const r = await f.inspect();
  assert.equal(r.snapshot.entries[0].kind, 'modified');
  assert.equal(r.snapshot.entries[0].currentMode, '100755');
  const view = await f.inspect({ snapshot: r.snapshot.digest, path: 'src/readable.txt' });
  assert.match(view.file.patch, /old mode 100644/);
  assert.match(view.file.patch, /new mode 100755/);
  await chmod(join(f.root, 'src/readable.txt'), 0o644);
  await put(join(f.root, 'src/readable.txt'), 'staged only\n');
  git(f.root, 'add', 'src/readable.txt');
  await put(join(f.root, 'src/readable.txt'), 'first\nsecond\n');
  assert.equal((await f.inspect()).snapshot.changes, 0);
});

async function withGitProxy(t, body, run) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'clinx-diff-read-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const executable = execFileSync('/bin/sh', ['-c', 'command -v git'], {
    encoding: 'utf8',
  }).trim();
  // Keep the fault injector cheaper than the actual Git read: an extra Node
  // startup for every command can time out before the intended fault is reached.
  // Forward unaffected commands directly and require a marker in the caller.
  const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
  await put(
    join(directory, 'git'),
    [
      '#!/bin/sh',
      'marker=' + quote(join(directory, 'injected')),
      'for arg do',
      body,
      'done',
      'exec ' + quote(executable) + ' "$@"',
      '',
    ].join('\n'),
  );
  await chmod(join(directory, 'git'), 0o700);
  const previous = process.env.PATH;
  process.env.PATH = directory + ':' + (previous ?? '');
  try {
    return await run(directory);
  } finally {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
  }
}

test('an inconsistent current Git read returns a retry code and preserves the recorded baseline through HTTP recovery', async (t) => {
  const f = await setup(t);
  await put(join(f.root, 'src/readable.txt'), 'explicit local change\n');
  const original = await readFile(join(f.directory, 'request.json'));
  const server = await startReview(f.root, 'change', { locale: 'en' });
  t.after(() => server.stop());
  const url = new URL(server.url);
  const token = new URLSearchParams(url.hash.slice(1)).get('token');
  const path = url.origin + '/api/working-changes?operation=' + f.operation;
  const headers = { Authorization: 'Bearer ' + token };
  await withGitProxy(
    t,
    [
      'if [ "$arg" = symbolic-ref ] && [ ! -e "$marker" ]; then',
      '  printf "%s" attempted > "$marker"',
      '  printf "%s\\n" refs/heads/codex/inconsistent-read',
      '  exit 0',
      'fi',
    ].join('\n'),
    async (directory) => {
      const failed = await fetch(path, { headers });
      assert.equal(await readFile(join(directory, 'injected'), 'utf8'), 'attempted');
      assert.equal(failed.status, 400);
      const detail = await failed.json();
      assert.equal(detail.code, 'WORKING_CHANGES_RETRY_READ');
      assert.match(detail.hint, /original work and baseline are retained/);
      assert.doesNotMatch(detail.error + detail.hint, /reopen|inconsistent-read/);
      const retried = await fetch(path, { headers });
      assert.equal(retried.status, 200);
      const result = await retried.json();
      assert.deepEqual(result.snapshot.baseline, f.request.checkout);
      assert.equal(result.snapshot.changes, 1);
      assert.deepEqual(await readFile(join(f.directory, 'request.json')), original);
      assert.equal(
        await readFile(join(f.root, 'src/readable.txt'), 'utf8'),
        'explicit local change\n',
      );
    },
  );
});

test('read recovery never substitutes a baseline, branch or stale file snapshot', async (t) => {
  const f = await setup(t);
  await put(join(f.root, 'src/readable.txt'), 'first local change\n');
  const list = await initialRecoveryRead(f, t);
  await put(join(f.root, 'src/readable.txt'), 'later local change\n');
  await assert.rejects(f.inspect({ snapshot: list.snapshot.digest, path: 'src/readable.txt' }), {
    code: 'WORKING_CHANGES_REFRESH',
  });
  git(f.root, 'checkout', '-b', 'codex/other-read');
  await assert.rejects(f.inspect(), { code: 'WORKING_CHANGES_BRANCH_CHANGED' });
  git(f.root, 'checkout', 'codex/diff-fixture');
  delete f.request.checkout;
  await json(join(f.directory, 'request.json'), f.request);
  await assert.rejects(f.inspect(), { code: 'WORKING_CHANGES_BASELINE_MISSING' });
  assert.equal(JSON.parse(await readFile(join(f.directory, 'request.json'))).checkout, undefined);
});

test('unavailable local Git data and confirmed source movement have different recovery diagnoses', async (t) => {
  const f = await setup(t);
  const head = await readFile(join(f.root, '.git/HEAD'));
  await put(join(f.root, '.git/HEAD'), 'invalid HEAD\n');
  await assert.rejects(f.inspect(), (error) => {
    assert.equal(error.code, 'WORKING_CHANGES_GIT_UNAVAILABLE');
    assert.doesNotMatch(error.message + error.hint, /reopen|binding.*changed/);
    return true;
  });
  assert.equal(await readFile(join(f.root, '.git/HEAD'), 'utf8'), 'invalid HEAD\n');
  await put(join(f.root, '.git/HEAD'), head);
  assert.equal((await f.inspect()).snapshot.changes, 0);
  f.request.cwd = join(f.root, 'src');
  await json(join(f.directory, 'request.json'), f.request);
  await assert.rejects(f.inspect(), { code: 'WORKING_CHANGES_BINDING_CHANGED' });
});

test('working file reads do not return raw Git stderr as recovery guidance', async (t) => {
  const f = await setup(t);
  await withGitProxy(
    t,
    [
      'if [ "$arg" = ls-files ]; then',
      '  printf "%s" attempted > "$marker"',
      '  printf "%s" "private-git-detail /hidden/project" >&2',
      '  exit 128',
      'fi',
    ].join('\n'),
    async (directory) => {
      await assert.rejects(f.inspect(), (error) => {
        assert.equal(error.code, 'WORKING_CHANGES_GIT_UNAVAILABLE');
        assert.doesNotMatch(error.message + error.hint, /private-git-detail|hidden/);
        return true;
      });
      assert.equal(await readFile(join(directory, 'injected'), 'utf8'), 'attempted');
    },
  );
});

test('an actual file listing timeout remains retryable and never returns private Git diagnostics', async (t) => {
  const f = await setup(t);
  const original = await readFile(join(f.directory, 'request.json'));
  await withGitProxy(
    t,
    [
      'if [ "$arg" = ls-files ]; then',
      '  printf "%s" attempted > "$marker"',
      '  printf "%s" "private-timeout-detail /hidden/project" >&2',
      '  exec /bin/sleep 30',
      'fi',
    ].join('\n'),
    async (directory) => {
      await assert.rejects(f.inspect(), (error) => {
        assert.equal(error.code, 'WORKING_CHANGES_RETRY_READ');
        assert.match(error.message, /exceeded its time limit/);
        assert.doesNotMatch(error.message + error.hint, /private-timeout-detail|hidden/);
        return true;
      });
      assert.equal(await readFile(join(directory, 'injected'), 'utf8'), 'attempted');
      assert.deepEqual(await readFile(join(f.directory, 'request.json')), original);
    },
  );
});
