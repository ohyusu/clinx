import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cli, bin, json } from './helpers.mjs';

async function start(t, root) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawn(
    process.execPath,
    [bin, 'team', 'serve', '--root', root, '--locale', 'en', '--json'],
    {
      cwd: tmpdir(),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const closed = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
      await closed;
      clearTimeout(timer);
    }
  });
  let output = '',
    errors = '';
  child.stderr.on('data', (chunk) => {
    errors += chunk;
  });
  const startup = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error('Team service startup timed out: ' + errors)),
      15000,
    );
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', () => {
      clearTimeout(timer);
      reject(Error('Team service startup failed: ' + errors));
    });
    child.stdout.on('data', (chunk) => {
      output += chunk;
      if (output.includes('\n')) {
        clearTimeout(timer);
        resolve(JSON.parse(output.split('\n')[0]));
      }
    });
  });
  return {
    startup,
    child,
    closed,
    output: () => output,
    async call(token, path, value) {
      const response = await fetch(new URL(path, startup.url), {
        method: value === undefined ? 'GET' : 'POST',
        headers: {
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
          Origin: new URL(startup.url).origin,
          'Content-Type': 'application/json',
        },
        ...(value === undefined ? {} : { body: JSON.stringify(value) }),
      });
      return { status: response.status, data: await response.json() };
    },
  };
}

test('team CLI provisions private credentials, serves member actions and preserves receipts across restart', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'clinx-team-cli-')),
    root = join(base, 'team');
  t.after(() => rm(base, { recursive: true, force: true }));
  await json(join(base, 'team.json'), { name: 'Original team fixture' });
  const initialized = cli(root, 'team', 'init', '--file', join(base, 'team.json'));
  assert.equal(initialized.status, 0, initialized.err);
  assert.equal(initialized.out.name, 'Original team fixture');
  await json(join(base, 'member.json'), {
    id: 'author',
    name: 'Fixture member',
    role: 'contributor',
  });
  const credentialFile = join(base, 'credential.json');
  const added = cli(
    root,
    'team',
    'member-add',
    '--file',
    join(base, 'member.json'),
    '--to',
    credentialFile,
  );
  assert.equal(added.status, 0, added.err);
  assert.equal(added.out.credentialSaved, true);
  assert.equal('credential' in added.out, false);
  const credential = JSON.parse(await readFile(credentialFile, 'utf8')).credential;
  assert.match(credential, /^[a-f0-9]{64}$/);
  if (process.platform !== 'win32') assert.equal((await stat(credentialFile)).mode & 0o777, 0o600);
  const server = await start(t, root);
  assert.equal(server.startup.mode, 'team');
  assert.equal(server.startup.loopbackOnly, true);
  assert.equal(server.startup.publicOriginConfigured, false);
  assert.equal(new URL(server.startup.url).hostname, '127.0.0.1');
  assert.equal(new URL(server.startup.url).hash, '');
  assert.equal(server.output().includes(credential), false);
  const shell = await fetch(server.startup.url);
  assert.equal(shell.status, 200);
  const html = await shell.text();
  assert.match(html, /<html[^>]*lang="en"[^>]*data-mode="team"/);
  assert.match(html, /<script type="module" src="\/product-assets\/app\.js"><\/script>/);
  assert.match(html, /href="\/product-assets\/style\.css"/);
  assert.match(shell.headers.get('content-security-policy'), /script-src 'self'/);
  assert.doesNotMatch(shell.headers.get('content-security-policy'), /unsafe-inline/);
  assert.doesNotMatch(html, /<script>/);
  assert.equal(html.includes('Original team fixture'), false);
  assert.equal(html.includes(credential), false);
  for (const path of ['/product-assets/app.js', '/product-assets/style.css']) {
    const asset = await fetch(new URL(path, server.startup.url));
    assert.equal(asset.status, 200, path);
    assert.match(asset.headers.get('content-type'), path.endsWith('.js') ? /javascript/ : /css/);
  }
  const legacy = await fetch(new URL('/legacy', server.startup.url));
  assert.equal(legacy.status, 200);
  const legacyHtml = await legacy.text();
  assert.ok(legacyHtml.includes('sessionStorage'));
  assert.equal(legacyHtml.includes('Original team fixture'), false);
  assert.equal(legacyHtml.includes(credential), false);
  assert.equal((await server.call(undefined, '/api/team/me')).status, 401);
  assert.equal((await server.call(credential, '/api/team/me')).data.member.id, 'author');
  const creation = {
    requestId: randomUUID(),
    requirement: {
      id: 'repeatable',
      title: 'Preserve original intent',
      outcome: 'Recover an acknowledged result.',
      acceptance: [],
    },
  };
  const created = await server.call(credential, '/api/team/requirements', creation);
  assert.equal(created.status, 200);
  assert.equal(created.data.receipt.actorId, 'author');
  const refused = cli(root, 'team', 'member-rotate', 'author', '--to', credentialFile);
  assert.equal(refused.status, 3);
  assert.equal((await server.call(credential, '/api/team/me')).status, 200);
  const replacementFile = join(base, 'replacement.json');
  const rotated = cli(root, 'team', 'member-rotate', 'author', '--to', replacementFile);
  assert.equal(rotated.status, 0, rotated.err);
  const replacement = JSON.parse(await readFile(replacementFile, 'utf8')).credential;
  assert.notEqual(replacement, credential);
  assert.equal((await server.call(credential, '/api/team/me')).status, 401);
  assert.equal((await server.call(replacement, '/api/team/me')).status, 200);
  const listed = cli(root, 'team', 'member-list');
  assert.equal(listed.status, 0, listed.err);
  assert.equal(listed.out.members.length, 1);
  for (const secret of [credential, replacement, 'credentialDigest'])
    assert.equal(JSON.stringify(listed.out).includes(secret), false);
  server.child.kill('SIGTERM');
  assert.deepEqual(await server.closed, [0, null]);
  const restarted = await start(t, root);
  const receipt = await restarted.call(
    replacement,
    '/api/team/requirements/repeatable/requests/' + creation.requestId,
  );
  assert.equal(receipt.status, 200);
  assert.deepEqual(receipt.data, created.data.receipt);
  assert.equal(cli(root, 'team', 'member-revoke', 'author').status, 0);
  assert.equal((await restarted.call(replacement, '/api/team/me')).status, 401);
  restarted.child.kill('SIGTERM');
  assert.deepEqual(await restarted.closed, [0, null]);
});

test('team CLI rejects invalid ports and non-HTTPS public origins without starting a listener', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'clinx-team-cli-input-')),
    root = join(base, 'team');
  t.after(() => rm(base, { recursive: true, force: true }));
  await json(join(base, 'team.json'), { name: 'Bounded fixture' });
  assert.equal(cli(root, 'team', 'init', '--file', join(base, 'team.json')).status, 0);
  for (const port of ['-1', '65536', '1.5'])
    assert.equal(cli(root, 'team', 'serve', '--port', port).status, 3);
  for (const origin of [
    'http://example.test',
    'https://example.test/path',
    'https://example.test?',
  ]) {
    const rejected = cli(root, 'team', 'serve', '--public-origin', origin);
    assert.equal(rejected.status, 3);
    assert.equal(rejected.out, null);
  }
});
