import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, realpath, rm, readFile, writeFile, chmod, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hostCheckout, inspectHostCheckout } from '../dist/host-checkout.js';

const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
async function repository(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'clinx-checkout-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  git(root, 'init', '-b', 'feature/original');
  git(
    root,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '--allow-empty',
    '-m',
    'Original fixture',
  );
  return root;
}
test('checkout reads nested sources, packed refs and detached HEAD without changing files', async (t) => {
  const root = await repository(t);
  await mkdir(join(root, 'src'));
  await writeFile(join(root, 'src/uncommitted.txt'), 'original unsaved work');
  git(root, 'pack-refs', '--all');
  const before = git(root, 'status', '--porcelain');
  const observed = await hostCheckout(join(root, 'src'));
  assert.deepEqual(observed, {
    state: 'observed',
    root,
    gitDirectory: join(root, '.git'),
    branch: 'feature/original',
    commit: git(root, 'rev-parse', 'HEAD'),
  });
  assert.equal(git(root, 'status', '--porcelain'), before);
  git(root, 'checkout', '--detach');
  assert.equal((await hostCheckout(root)).branch, null);
});
test('linked worktree identity does not use main worktree branch or environment-selected Git directory', async (t) => {
  const root = await repository(t),
    linked = join(root, 'linked');
  git(root, 'worktree', 'add', '-b', 'feature/linked', linked);
  const original = process.env.GIT_DIR;
  process.env.GIT_DIR = join(root, '.git');
  try {
    const observed = await hostCheckout(linked);
    assert.equal(observed.state, 'observed');
    assert.equal(observed.root, linked);
    assert.equal(observed.branch, 'feature/linked');
    assert.notEqual(observed.gitDirectory, join(root, '.git'));
  } finally {
    if (original === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = original;
  }
});
test('no repository, no commit and invalid HEAD remain unavailable', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'clinx-no-checkout-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.deepEqual(await hostCheckout(root), { state: 'unavailable' });
  git(root, 'init', '-b', 'unborn');
  assert.deepEqual(await hostCheckout(root), { state: 'unavailable' });
  await writeFile(join(root, '.git/HEAD'), 'invalid HEAD\n');
  assert.deepEqual(await hostCheckout(root), { state: 'unavailable' });
});

test('missing HEAD objects never invoke a configured promisor remote', async (t) => {
  const root = await repository(t),
    oid = git(root, 'rev-parse', 'HEAD');
  const marker = join(root, 'unexpected-fetch'),
    driver = join(root, 'fetch-driver.sh');
  await writeFile(driver, '#!/bin/sh\nprintf fetched > "' + marker + '"\n');
  await chmod(driver, 0o700);
  git(root, 'config', 'remote.fixture.url', 'ext::' + driver);
  git(root, 'config', 'remote.fixture.promisor', 'true');
  git(root, 'config', 'protocol.ext.allow', 'always');
  await rm(join(root, '.git/objects', oid.slice(0, 2), oid.slice(2)));
  assert.deepEqual(await hostCheckout(root), { state: 'unavailable' });
  await assert.rejects(access(marker), { code: 'ENOENT' });
});

test('a local non-commit HEAD remains unavailable instead of becoming a baseline', async (t) => {
  const root = await repository(t);
  await writeFile(join(root, 'plain.txt'), 'original bytes');
  const object = git(root, 'hash-object', '-w', 'plain.txt');
  await writeFile(join(root, '.git/HEAD'), object + '\n');
  assert.deepEqual(await hostCheckout(root), { state: 'unavailable' });
});

async function withGitProxy(t, body, run) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'clinx-git-read-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const executable = execFileSync('/bin/sh', ['-c', 'command -v git'], {
    encoding: 'utf8',
  }).trim();
  await writeFile(
    join(directory, 'git'),
    `#!${process.execPath}\nconst fs=require('node:fs');const args=process.argv.slice(2);\n${body}\nconst result=require('node:child_process').spawnSync(${JSON.stringify(executable)},args,{encoding:'buffer'});if(result.stdout)process.stdout.write(result.stdout);if(result.stderr)process.stderr.write(result.stderr);process.exit(result.status??1);\n`,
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

test('current-read diagnostics distinguish unavailable metadata and HEAD without altering checkout identities', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'clinx-read-diagnostic-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.deepEqual(await inspectHostCheckout(root), {
    checkout: { state: 'unavailable' },
    issue: 'repository-unreadable',
  });
  git(root, 'init', '--template=', '-b', 'unborn');
  assert.deepEqual(await inspectHostCheckout(root), {
    checkout: { state: 'unavailable' },
    issue: 'head-unavailable',
  });
  const available = await repository(t);
  const read = await inspectHostCheckout(available);
  assert.equal(read.issue, null);
  assert.deepEqual(read.checkout, await hostCheckout(available));
  assert.equal('issue' in read.checkout, false, 'diagnostics must not enter persisted identities');
});

test('Git startup and output failures expose fixed diagnostics rather than stderr or paths', async (t) => {
  const root = await repository(t);
  const previous = process.env.PATH;
  process.env.PATH = '';
  try {
    assert.equal((await inspectHostCheckout(root)).issue, 'process-unavailable');
  } finally {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
  }
  await withGitProxy(
    t,
    "process.stderr.write('private-diagnostic /hidden/project');process.exit(128);",
    async () => {
      const read = await inspectHostCheckout(root);
      assert.equal(read.issue, 'repository-unreadable');
      assert.doesNotMatch(JSON.stringify(read), /private-diagnostic|hidden/);
    },
  );
  await withGitProxy(
    t,
    "process.stdout.write('x'.repeat(128*1024),()=>process.exit(0));return;",
    async () => {
      const read = await inspectHostCheckout(root);
      assert.equal(read.issue, 'output-limit');
      assert.deepEqual(read.checkout, { state: 'unavailable' });
    },
  );
});

test('a bounded Git timeout can be retried read-only without changing the original identity', async (t) => {
  const root = await repository(t),
    baseline = await hostCheckout(root);
  await withGitProxy(
    t,
    "const marker=__dirname+'/timeout-once';if(args.includes('--absolute-git-dir')&&!fs.existsSync(marker)){fs.writeFileSync(marker,'attempted');setTimeout(()=>{},30000);return;}",
    async () => {
      const first = await inspectHostCheckout(root);
      assert.deepEqual(first, { checkout: { state: 'unavailable' }, issue: 'timeout' });
      const second = await inspectHostCheckout(root);
      assert.equal(second.issue, null);
      assert.deepEqual(second.checkout, baseline);
    },
  );
});

test('checkout batches adjacent metadata but retains both complete snapshots', async (t) => {
  const root = await repository(t),
    baseline = await hostCheckout(root);
  await withGitProxy(
    t,
    "fs.appendFileSync(__dirname+'/calls',JSON.stringify(args)+'\\n');",
    async (directory) => {
      const observed = await inspectHostCheckout(root),
        calls = (await readFile(join(directory, 'calls'), 'utf8'))
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line));
      assert.deepEqual(observed, { checkout: baseline, issue: null });
      assert.equal(calls.length, 11, 'only the two adjacent metadata reads are combined');
      const metadata = calls.filter((args) => args.includes('--show-toplevel'));
      assert.equal(metadata.length, 2, 'each snapshot reads fresh repository metadata');
      assert.ok(metadata.every((args) => args.includes('--absolute-git-dir')));
      for (const command of ['--verify', '--git-path', 'cat-file', 'symbolic-ref'])
        assert.equal(
          calls.filter((args) => args.includes(command)).length,
          2,
          'both snapshots retain ' + command,
        );
      assert.equal(calls.filter((args) => args.includes('init')).length, 1);
    },
  );
});

test('a branch change between complete snapshots remains unknown and a fresh read sees it', async (t) => {
  const root = await repository(t),
    baseline = await hostCheckout(root),
    head = join(root, '.git/HEAD');
  git(root, 'branch', 'feature/changed');
  await withGitProxy(
    t,
    [
      "if(args.includes('--show-toplevel')){",
      "const marker=__dirname+'/metadata-count';const count=fs.existsSync(marker)?Number(fs.readFileSync(marker,'utf8'))+1:1;",
      'fs.writeFileSync(marker,String(count));',
      'if(count===2)fs.writeFileSync(' +
        JSON.stringify(head) +
        ",'ref: refs/heads/feature/changed\\n');",
      '}',
    ].join('\n'),
    async (directory) => {
      assert.deepEqual(await inspectHostCheckout(root), {
        checkout: { state: 'unavailable' },
        issue: 'metadata-changed',
      });
      assert.equal(await readFile(join(directory, 'metadata-count'), 'utf8'), '2');
    },
  );
  const refreshed = await inspectHostCheckout(root);
  assert.deepEqual(refreshed, {
    checkout: { ...baseline, branch: 'feature/changed' },
    issue: null,
  });
  assert.equal(baseline.branch, 'feature/original');
});

test('batched repository metadata preserves CRLF separators without changing the checkout', async (t) => {
  const root = await repository(t),
    baseline = await hostCheckout(root),
    executable = execFileSync('/bin/sh', ['-c', 'command -v git'], {
      encoding: 'utf8',
    }).trim();
  await withGitProxy(
    t,
    [
      "if(args.includes('--show-toplevel')){",
      "fs.appendFileSync(__dirname+'/crlf-reads','1');",
      "const result=require('node:child_process').spawnSync(" +
        JSON.stringify(executable) +
        ",args,{encoding:'utf8'});",
      "if(result.stdout)process.stdout.write(result.stdout.replace(/\\n/g,'\\r\\n'));",
      'if(result.stderr)process.stderr.write(result.stderr);',
      'process.exit(result.status??1);',
      '}',
    ].join('\n'),
    async (directory) => {
      assert.deepEqual(await inspectHostCheckout(root), { checkout: baseline, issue: null });
      assert.equal(await readFile(join(directory, 'crlf-reads'), 'utf8'), '11');
    },
  );
});

test('batched metadata rejects incomplete, extra and control-character fields before reading HEAD', async (t) => {
  const root = await repository(t);
  for (const [name, output] of [
    ['missing line', '/fixture-root\n'],
    ['extra line', '/fixture-root\n/fixture-root/.git\nunexpected\n'],
    ['empty root', '\n/fixture-root/.git\n'],
    ['empty Git directory', '/fixture-root\n\n'],
    ['control character', '/fixture\troot\n/fixture-root/.git\n'],
    ['isolated carriage return', '/fixture\rroot\n/fixture-root/.git\n'],
  ]) {
    await t.test(name, async (t) => {
      await withGitProxy(
        t,
        [
          "fs.appendFileSync(__dirname+'/calls',JSON.stringify(args)+'\\n');",
          "if(args.includes('--show-toplevel')){process.stdout.write(" +
            JSON.stringify(output) +
            ');return;}',
        ].join('\n'),
        async (directory) => {
          assert.deepEqual(await inspectHostCheckout(root), {
            checkout: { state: 'unavailable' },
            issue: 'repository-unreadable',
          });
          const calls = (await readFile(join(directory, 'calls'), 'utf8'))
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line));
          assert.equal(calls.length, 1, 'invalid metadata cannot reach HEAD or object validation');
        },
      );
    });
  }
});
