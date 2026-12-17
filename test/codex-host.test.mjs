import test from 'node:test';
import assert from 'node:assert/strict';
import fs, {
  chmod,
  mkdtemp,
  readFile,
  stat,
  access,
  readdir,
  realpath,
  rm,
  symlink,
  unlink,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { inspectInstalledCodex, startCodexHost } from '../dist/codex-host.js';
import { CodexSocket, socketIdentity } from '../dist/codex-socket.js';
import { startReview } from '../dist/review.js';
import { fixture, put, bin } from './helpers.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';

async function installed(t, mode = 'ready', sharedTarget) {
  const root = await mkdtemp(join(tmpdir(), 'cx-installed-'));
  const journal = join(root, 'started.json');
  const calls = join(root, 'calls.txt');
  const executable = join(root, 'codex');
  await put(
    executable,
    `#!${process.execPath}
import {createServer} from 'node:http';
import {writeFileSync,appendFileSync,chmodSync,mkdtempSync,realpathSync,symlinkSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WebSocketServer} from ${JSON.stringify(import.meta.resolve('ws'))};
const socket=process.argv[4].slice('unix://'.length),mode=${JSON.stringify(mode)};
const relocated=mode.startsWith('relocated')?realpathSync(mkdtempSync(join(tmpdir(),'cx-relocated-'))):null;
const target=relocated?join(relocated,'native.sock'):socket;
writeFileSync(${JSON.stringify(journal)},JSON.stringify({pid:process.pid,args:process.argv.slice(2),cwd:process.cwd(),socket,target,relocated}));
if(mode==='exit'){process.stderr.write('private diagnostic must not leak');process.exit(2);}
if(mode==='timeout'){setInterval(()=>{},1000);}else if(mode==='file'){writeFileSync(socket,'not a socket');setInterval(()=>{},1000);}else if(mode==='shared'){symlinkSync(${JSON.stringify(sharedTarget ?? '/absent')},socket);setInterval(()=>{},1000);}else{
 // Keep the normal listener private from bind time, before the ready callback.
 // Negative fixtures are public from bind time so they cannot briefly pass.
 process.umask(['public','relocated-public'].includes(mode)?0o000:0o077);
 const server=createServer(),wss=new WebSocketServer({server});
 wss.on('connection',ws=>ws.on('message',bytes=>{const m=JSON.parse(bytes);appendFileSync(${JSON.stringify(calls)},m.method+'\\n');if(m.id)ws.send(JSON.stringify({id:m.id,result:{}}));}));
 server.listen(target,()=>{chmodSync(target,['public','relocated-public'].includes(mode)?0o666:0o600);if(relocated){if(mode==='relocated-public-directory')chmodSync(relocated,0o755);symlinkSync(target,socket);}});
 if(relocated)process.on('SIGTERM',()=>{for(const ws of wss.clients)ws.terminate();server.close(()=>{rmSync(relocated,{recursive:true,force:true});process.exit(0);});});
}
`,
  );
  await chmod(executable, 0o700);
  const previous = process.env.PATH;
  process.env.PATH = root;
  t.after(() => {
    process.env.PATH = previous;
  });
  t.after(async () => {
    const record = await readFile(journal, 'utf8')
      .then(JSON.parse)
      .catch(() => null);
    if (record?.relocated) await rm(record.relocated, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  });
  return { root, journal, calls, read: async () => JSON.parse(await readFile(journal, 'utf8')) };
}

async function sharedSocket(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'cx-shared-fixture-')));
  const socket = join(directory, 'shared.sock');
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socket, resolve);
  });
  await chmod(socket, 0o600);
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  return { socket, server };
}

test('owned startup accepts a native relocated listener without relaxing external endpoint checks', async (t) => {
  const native = await installed(t, 'relocated');
  const host = await startCodexHost();
  t.after(() => host.stop());
  const record = await native.read();
  assert.equal(host.socket, record.target);
  assert.notEqual(host.socket, record.socket);
  await assert.rejects(socketIdentity(record.socket), /without symlinks/);
  assert.deepEqual(await socketIdentity(host.socket), await socketIdentity(record.target));
  await assert.rejects(access(native.calls));
  const client = await CodexSocket.connect(await socketIdentity(host.socket));
  client.close();
  await host.stop();
  await assert.rejects(access(record.cwd));
  await assert.rejects(access(record.target));
  assert.ok(
    (await readFile(native.calls, 'utf8'))
      .trim()
      .split('\n')
      .every((method) => ['initialize', 'initialized'].includes(method)),
  );
});

test('a fresh launch link to an existing private listener is rejected without stopping or connecting to it', async (t) => {
  const shared = await sharedSocket(t);
  let connections = 0;
  shared.server.on('connection', () => connections++);
  const native = await installed(t, 'shared', shared.socket);
  await assert.rejects(startCodexHost(), /Cannot verify.*belongs to the process started here/);
  assert.equal(shared.server.listening, true);
  assert.equal(connections, 0);
  await access(shared.socket);
  await assert.rejects(access((await native.read()).cwd));
});

test('a relocated link changed during ownership inspection cannot select a different endpoint', async (t) => {
  const shared = await sharedSocket(t);
  const native = await installed(t, 'relocated');
  const original = fs.realpath;
  let changed = false;
  fs.realpath = async (...args) => {
    const result = await original(...args);
    if (!changed && String(args[0]).endsWith('/host.sock') && result !== args[0]) {
      changed = true;
      await unlink(args[0]);
      await symlink(shared.socket, args[0]);
    }
    return result;
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(startCodexHost(), /connection changed while preparing/);
  } finally {
    fs.realpath = original;
    syncBuiltinESMExports();
  }
  assert.equal(changed, true);
  assert.equal(shared.server.listening, true);
  await access(shared.socket);
  await assert.rejects(access((await native.read()).cwd));
});

for (const mode of ['relocated-public', 'relocated-public-directory']) {
  test(`owned startup rejects ${mode} without changing native permissions`, async (t) => {
    const native = await installed(t, mode);
    await assert.rejects(startCodexHost(), /inaccessible|Cannot verify/);
    const record = await native.read();
    await assert.rejects(access(record.cwd));
    await assert.rejects(access(record.target));
  });
}

test('explicit installed Codex adapter prepares a private connection without sessions or turns and owns cleanup', async (t) => {
  const native = await installed(t);
  const host = await startCodexHost();
  t.after(() => host.stop());
  const record = await native.read();
  assert.deepEqual(record.args, ['app-server', '--listen', 'unix://' + host.socket]);
  assert.equal(record.cwd, dirname(host.socket));
  assert.equal((await stat(record.cwd)).mode & 0o077, 0);
  assert.equal((await stat(host.socket)).mode & 0o077, 0);
  await assert.rejects(access(native.calls));
  const client = await CodexSocket.connect(await socketIdentity(host.socket));
  client.close();
  assert.equal(host.status().state, 'running');
  await host.stop();
  await host.stop();
  assert.equal(host.status().state, 'stopped');
  await assert.rejects(access(record.cwd));
  assert.ok(
    (await readFile(native.calls, 'utf8'))
      .trim()
      .split('\n')
      .every((x) => ['initialize', 'initialized'].includes(x)),
  );
});

test('installed Codex discovery inspects PATH files without launching or authenticating a host', async (t) => {
  const native = await installed(t);
  const executable = await realpath(join(native.root, 'codex'));
  assert.deepEqual(inspectInstalledCodex(), { state: 'found', source: 'path', executable });
  await assert.rejects(access(native.journal));
  await assert.rejects(access(native.calls));
  await chmod(executable, 0o600);
  assert.deepEqual(inspectInstalledCodex(), {
    state: 'not-found',
    source: 'path',
    executable: null,
  });
  await chmod(executable, 0o700);
  assert.equal(inspectInstalledCodex().executable, executable);
  process.env.PATH = '.::' + join(native.root, 'absent');
  assert.equal(inspectInstalledCodex().state, 'not-found');
  await assert.rejects(startCodexHost(), /Codex is not available on PATH/);
  await assert.rejects(access(native.journal));
});

test('missing Codex and relative PATH entries cannot execute workspace candidates', async (t) => {
  const native = await installed(t);
  process.env.PATH = '.::' + join(native.root, 'absent');
  await assert.rejects(startCodexHost(), /Codex is not available on PATH/);
  await assert.rejects(access(native.journal));
});

for (const mode of ['exit', 'file', 'public', 'timeout']) {
  test(`native ${mode} startup fails without fallback, leaking native diagnostics or leaving its temporary directory`, async (t) => {
    const native = await installed(t, mode);
    await assert.rejects(startCodexHost(), (error) => {
      assert.doesNotMatch(error.message, /private diagnostic/);
      assert.match(error.message, /stopped|canonical Unix socket|inaccessible|15 seconds/);
      return true;
    });
    await assert.rejects(access((await native.read()).cwd));
  });
}

test('native exit is visible and is never automatically restarted', async (t) => {
  const native = await installed(t);
  const host = await startCodexHost();
  t.after(() => host.stop());
  const record = await native.read();
  process.kill(record.pid, 'SIGTERM');
  for (let i = 0; i < 100 && host.status().state === 'running'; i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.equal(host.status().state, 'stopped');
  assert.match(host.status().issue, /restart explicitly/);
  assert.equal((await native.read()).pid, record.pid);
});

test('review validates before native launch, cleans up on occupied port and preserves project files', async (t) => {
  const native = await installed(t);
  const root = await fixture();
  const before = await readdir(root);
  await assert.rejects(
    startReview(root, undefined, { withCodex: true, allowHostTurns: true, port: 70000 }),
    /Port/,
  );
  await assert.rejects(
    startReview(root, undefined, {
      withCodex: true,
      allowHostTurns: true,
      codexSocket: '/invalid/socket',
    }),
    /not both/,
  );
  await assert.rejects(access(native.journal));
  const original = await startReview(root);
  t.after(() => original.stop());
  await assert.rejects(
    startReview(root, undefined, {
      withCodex: true,
      allowHostTurns: true,
      port: Number(new URL(original.origin).port),
    }),
    /EADDRINUSE/,
  );
  await assert.rejects(access((await native.read()).cwd));
  const server = await startReview(root, undefined, {
    withCodex: true,
    allowHostTurns: true,
    allowHostCreate: true,
  });
  t.after(() => server.stop());
  assert.equal(server.ownsCodexHost, true);
  const token = new URL(server.url).hash.slice('#token='.length);
  const response = await fetch(server.origin + '/api/host-connection', {
    headers: { Authorization: 'Bearer ' + token },
  });
  const status = await response.json();
  assert.equal(status.enabled, true);
  assert.equal(status.localProcess.state, 'running');
  assert.match(status.localLaunchCommand, /--with-codex/);
  assert.deepEqual(await readdir(root), before);
  await server.stop();
  await assert.rejects(access((await native.read()).cwd));
});

test('HTTP replacement keeps its existing owned native process until explicit owner shutdown', async (t) => {
  const native = await installed(t),
    root = await fixture(),
    options = { withCodex: true, allowHostTurns: true, allowHostCreate: true },
    first = await startReview(root, 'change', options);
  t.after(() => first.stop());
  const original = await native.read();
  await first.closeInterface();
  assert.equal(first.owner.state, 'running');
  assert.doesNotThrow(() => process.kill(original.pid, 0));
  const second = await startReview(root, 'change', options, first.owner);
  assert.equal(second.owner, first.owner);
  assert.equal(second.ownsCodexHost, true);
  assert.equal((await native.read()).pid, original.pid);
  const response = await fetch(second.origin + '/api/host-connection', {
    headers: { Authorization: 'Bearer ' + new URL(second.url).hash.slice('#token='.length) },
  });
  assert.equal((await response.json()).localProcess.state, 'running');
  await second.stop();
  await first.owner.closed;
  await second.closed;
  assert.throws(() => process.kill(original.pid, 0), { code: 'ESRCH' });
  await assert.rejects(access(original.cwd));
  assert.equal(first.owner.state, 'stopped');
});

test('workbench command owns the opted-in native process and reports its lifetime', async (t) => {
  const native = await installed(t);
  const root = await fixture();
  const child = spawn(
    process.execPath,
    [bin, 'workbench', '--root', root, '--with-codex', '--json'],
    { cwd: tmpdir(), stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const closed = once(child, 'exit');
  t.after(() => {
    if (child.exitCode === null) child.kill('SIGKILL');
  });
  const startup = await new Promise((resolve, reject) => {
    let output = '',
      errors = '';
    const timer = setTimeout(() => reject(new Error('startup timeout: ' + errors)), 20000);
    child.stderr.on('data', (chunk) => {
      errors += chunk;
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', () => {
      clearTimeout(timer);
      reject(new Error(errors));
    });
    child.stdout.on('data', (chunk) => {
      output += chunk;
      if (output.includes('\n')) {
        clearTimeout(timer);
        resolve(JSON.parse(output.split('\n')[0]));
      }
    });
  });
  assert.equal(startup.ownsCodexHost, true);
  assert.equal(startup.allowHostTurns, true);
  assert.equal(startup.allowHostCreate, true);
  assert.equal(startup.allowHostRead, false);
  assert.equal(startup.allowChecks, false);
  const record = await native.read();
  child.kill('SIGTERM');
  assert.deepEqual(await closed, [0, null]);
  await assert.rejects(access(record.cwd));
  await assert.rejects(access(native.calls));
});

test('cancelling command startup releases the native process before the UI is ready', async (t) => {
  const native = await installed(t, 'timeout');
  const root = await fixture();
  const child = spawn(
    process.execPath,
    [bin, 'workbench', '--root', root, '--with-codex', '--json'],
    { cwd: tmpdir(), stdio: 'ignore' },
  );
  const closed = once(child, 'exit');
  t.after(() => {
    if (child.exitCode === null) child.kill('SIGKILL');
  });
  let record;
  for (let i = 0; i < 300; i++) {
    record = await native.read().catch(() => null);
    if (record) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.ok(record);
  child.kill('SIGTERM');
  const [code] = await closed;
  assert.notEqual(code, 0);
  await assert.rejects(access(record.cwd));
});
