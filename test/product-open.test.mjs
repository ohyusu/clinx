import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { bin } from './helpers.mjs';

test(
  'clinx open starts the main product in an empty directory with the existing safe editing profile',
  { timeout: 30_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'clinx-product-open-'));
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const child = spawn(
      process.execPath,
      [bin, 'open', '--root', directory, '--locale', 'en', '--no-browser', '--json'],
      {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    const exited = new Promise((resolve) =>
      child.once('exit', (code, signal) => resolve({ code, signal })),
    );
    t.after(async () => {
      if (child.exitCode === null) child.kill('SIGTERM');
      await exited;
      await rm(directory, { recursive: true, force: true });
    });
    const startup = await new Promise((resolve, reject) => {
      let text = '';
      const timeout = setTimeout(
        () => reject(new Error('Product did not announce its local URL')),
        10_000,
      );
      child.stdout.on('data', (data) => {
        text += data.toString('utf8');
        if (!text.includes('\n')) return;
        clearTimeout(timeout);
        try {
          resolve(JSON.parse(text.slice(0, text.indexOf('\n'))));
        } catch (error) {
          reject(error);
        }
      });
      child.once('error', (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      child.once('exit', () => {
        clearTimeout(timeout);
        reject(new Error('Product exited before announcing its URL'));
      });
    });
    assert.equal(startup.localOnly, true);
    assert.equal(startup.allowTeamWrites, true);
    assert.equal(startup.allowTaskWrites, true);
    assert.equal(startup.allowChecks, false);
    assert.equal(startup.ownsCodexHost, false);
    const url = new URL(startup.url);
    assert.equal(url.hostname, '127.0.0.1');
    const token = new URLSearchParams(url.hash.slice(1)).get('token');
    assert.ok(token);
    const shell = await (await fetch(url.origin)).text();
    assert.match(shell, /data-mode="local"/);
    assert.match(shell, /product-assets\/app\.js/);
    const noAuth = await fetch(url.origin + '/api/product/catalog');
    assert.equal(noAuth.status, 401);
    const catalog = await fetch(url.origin + '/api/product/catalog', {
      headers: { Authorization: 'Bearer ' + token },
    });
    assert.equal(catalog.status, 200);
    assert.deepEqual((await catalog.json()).projects, []);
    await assert.rejects(
      stat(join(directory, 'clinx.config.json')),
      (error) => error.code === 'ENOENT',
    );
    child.kill('SIGTERM');
    assert.equal((await exited).code, 0);
  },
);

test('open has discoverable browser controls while workbench keeps its existing options', () => {
  const open = spawnSync(process.execPath, [bin, 'open', '--help'], {
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.equal(open.status, 0);
  assert.match(open.stdout, /--no-browser/);
  assert.match(open.stdout, /interactive terminal/);
  const old = spawnSync(process.execPath, [bin, 'workbench', '--help'], {
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.equal(old.status, 0);
  assert.doesNotMatch(old.stdout, /--no-browser/);
});
