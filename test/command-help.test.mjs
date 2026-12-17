import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { commandHelp, help } from '../dist/commands.js';
import { temp } from './helpers.mjs';

test('every command has its own usage, including aliases and nested actions', () => {
  const names =
    'project patch attention assess brief context skills serve draft evaluate start list show history receipt prepare apply manual ' +
    'capture share artifact probe deliver execution device outcomes qualify ops team';
  for (const name of names.split(' ')) {
    const usage = commandHelp(['help', name]);
    assert.match(usage, new RegExp('\\bclinx ' + name + '\\b'));
    assert.notEqual(usage, help);
    for (const flag of ['-h', '--help']) assert.equal(commandHelp([name, flag]), usage);
  }
  for (const [name, action, flag] of [
    ['project', 'bind', '--help'],
    ['patch', 'bind', '--help'],
    ['patch', 'check', '--help'],
    ['deliver', 'run', '--help'],
    ['team', 'init', '-h'],
    ['skills', 'install', '--help'],
  ]) {
    const usage = commandHelp([name, action, flag]);
    assert.match(usage, new RegExp('\\bclinx ' + name + '\\b'));
    assert.match(usage, new RegExp('\\b' + action + '\\b'));
    assert.notEqual(usage, help);
  }
  for (const name of ['show', 'receipt']) assert.equal(commandHelp([name, 'help']), undefined);
  assert.throws(() => commandHelp(['unknown-command', '--help']), { code: 'INPUT' });
});

test('CLI help needs no plan, workspace or reachable team and JSON stays a string', async (t) => {
  const cwd = temp(t);
  let connections = 0;
  const team = createServer((socket) => {
    connections++;
    socket.destroy();
  });
  team.listen(0, '127.0.0.1');
  await once(team, 'listening');
  t.after(() => team.close());
  const env = {
    PATH: process.env.PATH,
    HOME: cwd,
    CLINX_HOME: join(cwd, 'state'),
    CLINX_TEAM_ORIGIN: 'http://127.0.0.1:' + team.address().port,
    CLINX_TOKEN: 'x'.repeat(48),
  };
  for (const argv of [
    ['project', 'list', '--help'],
    ['attention', '--help', '--project', 'shelf'],
    ['assess', '--help'],
    ['artifact', 'help', '--project', 'shelf'],
    ['artifact', '--project', 'shelf', 'help', '--json'],
    ['capture', 'help', '--json'],
    ['probe', 'help', '--json'],
    ['manual', '--help', '--project', 'shelf'],
    ['apply', '--project', 'shelf', '--help', '--json'],
    ['prepare', '--help', '--project', 'shelf'],
  ]) {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [resolve('bin/clinx.mjs'), ...argv],
      { cwd, env, timeout: 30000 },
    );
    const usage = argv.includes('--json') ? JSON.parse(stdout) : stdout.trimEnd();
    assert.equal(typeof usage, 'string');
    assert.equal(usage, commandHelp(['help', argv[0]]).trimEnd());
    assert.deepEqual(readdirSync(cwd), []);
    assert.equal(connections, 0);
  }
});

test('team help accepts one selector without swallowing identifiers or execution flags', () => {
  const usage = commandHelp(['help', 'artifact']);
  for (const argv of [
    ['artifact', 'help', '--project', 'shelf'],
    ['--project', 'shelf', 'artifact', 'help'],
    ['artifact', '--project', 'shelf', 'help'],
    ['--project', 'shelf', 'help', 'artifact'],
    ['help', 'artifact', 'send', '--project', 'shelf'],
    ['artifact', 'save', '--help', '--project', 'shelf'],
  ]) {
    const original = argv.slice();
    assert.equal(commandHelp(argv), usage);
    assert.deepEqual(argv, original);
  }
  for (const argv of [
    ['show', 'help'],
    ['history', 'help'],
    ['receipt', 'help'],
    ['assess', 'help'],
    ['draft', 'help'],
    ['start', 'help', '--file', 'goal.json', '--request', 'begin'],
    ['artifact', 'save', 'help', '--event', '1', '--file', 'new.bin'],
  ])
    assert.equal(commandHelp([...argv, '--project', 'shelf']), undefined);
  for (const argv of [
    ['artifact', 'help', '--project', 'shelf', '--request', 'send'],
    ['artifact', 'help', '--project', 'shelf', '--project', 'other'],
    ['artifact', 'help', '--project', 'invalid/'],
    ['artifact', 'help', '--project'],
    ['artifact', 'send', '--help', '--file', 'build', '--project', 'shelf'],
    ['apply', 'help', '--file', 'command.json', '--project', 'shelf'],
  ])
    assert.throws(() => commandHelp(argv), { code: 'INPUT' });
});
