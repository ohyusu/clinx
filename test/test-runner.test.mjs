import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runInPrivateTestTemp, testConcurrency } from '../scripts/run-tests.mjs';

test('repository test concurrency is an explicit bounded override, not a deadline change', () => {
  assert.equal(testConcurrency(undefined), 4);
  for (const value of [1, 2, 3, 4]) assert.equal(testConcurrency(String(value)), value);
  for (const value of ['', '0', '5', '1.0', ' 2', '2 ', '2e0', '-1', 'auto', '2\n', null, 2])
    assert.throws(() => testConcurrency(value), /CLINX_TEST_CONCURRENCY/);
});

test('repository test runner removes only its own temporary directory on success and failure', async (t) => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'cx-outer-')));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const sentinel = join(parent, 'existing.txt');
  await writeFile(sentinel, 'keep');
  const receipt = join(parent, 'receipt.json');
  for (const code of [0, 7]) {
    const result = await runInPrivateTestTemp(
      [
        '--input-type=module',
        '-e',
        `import {tmpdir} from 'node:os';import {writeFile} from 'node:fs/promises';import {join} from 'node:path';const root=tmpdir();await writeFile(join(root,'fixture'),'generated');await writeFile(process.argv[1],JSON.stringify({root,vars:[process.env.TMPDIR,process.env.TMP,process.env.TEMP]}));process.exit(Number(process.argv[2]));`,
        receipt,
        String(code),
      ],
      { tempParent: parent },
    );
    assert.equal(result.code, code);
    const observed = JSON.parse(await readFile(receipt, 'utf8'));
    assert.ok(observed.vars.every((value) => value === observed.root));
    assert.notEqual(observed.root, parent);
    await assert.rejects(stat(observed.root), { code: 'ENOENT' });
    assert.equal(await readFile(sentinel, 'utf8'), 'keep');
  }
});

test('repository test runner preserves a nonzero signal result and removes fixture data', async (t) => {
  if (process.platform === 'win32') return;
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'cx-signal-')));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const receipt = join(parent, 'receipt.txt');
  const result = await runInPrivateTestTemp(
    [
      '--input-type=module',
      '-e',
      `import {tmpdir} from 'node:os';import {writeFile} from 'node:fs/promises';await writeFile(process.argv[1],tmpdir());process.kill(process.pid,'SIGTERM');`,
      receipt,
    ],
    { tempParent: parent },
  );
  assert.equal(result.code, 143);
  assert.equal(result.signal, 'SIGTERM');
  await assert.rejects(stat(await readFile(receipt, 'utf8')), { code: 'ENOENT' });
});

test('macOS long temp parents still allow a real short Unix socket without touching the original parent', async (t) => {
  if (process.platform !== 'darwin') return;
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'cx-long-')));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const longParent = join(parent, 'nested-directory-'.repeat(5));
  const { mkdir } = await import('node:fs/promises');
  await mkdir(longParent, { mode: 0o700 });
  const receipt = join(parent, 'socket.txt');
  const result = await runInPrivateTestTemp(
    [
      '--input-type=module',
      '-e',
      `import {tmpdir} from 'node:os';import {mkdtemp,realpath,writeFile} from 'node:fs/promises';import {join} from 'node:path';import {createServer} from 'node:net';const dir=await realpath(await mkdtemp(join(tmpdir(),'cx-host-')));const socket=join(dir,'host.sock');const server=createServer();await new Promise((accept,reject)=>{server.once('error',reject);server.listen(socket,accept)});await writeFile(process.argv[1],socket);await new Promise(accept=>server.close(accept));`,
      receipt,
    ],
    { tempParent: longParent },
  );
  assert.equal(result.code, 0);
  const socket = await readFile(receipt, 'utf8');
  assert.ok(Buffer.byteLength(socket) < 104);
  assert.ok(!socket.startsWith(longParent + '/'));
  assert.ok((await stat(longParent)).isDirectory());
  await assert.rejects(stat(socket), { code: 'ENOENT' });
});

test('a replacement directory is not removed when the original test-owned identity changes', async (t) => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'cx-identity-')));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const receipt = join(parent, 'receipt.txt');
  let moved, replacement;
  try {
    await assert.rejects(
      runInPrivateTestTemp(
        [
          '--input-type=module',
          '-e',
          `import {tmpdir} from 'node:os';import {rename,mkdir,writeFile} from 'node:fs/promises';import {join} from 'node:path';const root=tmpdir();await writeFile(process.argv[1],root);await rename(root,root+'-old');await mkdir(root,{mode:0o700});await writeFile(join(root,'keep.txt'),'replacement');`,
          receipt,
        ],
        { tempParent: parent },
      ),
      /identity changed/,
    );
    replacement = await readFile(receipt, 'utf8');
    moved = replacement + '-old';
    assert.equal(await readFile(join(replacement, 'keep.txt'), 'utf8'), 'replacement');
    assert.ok((await stat(moved)).isDirectory());
  } finally {
    // Both paths in this test were generated by its own synthetic child.
    for (const path of [replacement, moved])
      if (path) await rm(path, { recursive: true, force: true });
  }
});
