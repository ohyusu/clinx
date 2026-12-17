import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  symlinkSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { runBounded } from '../dist/runner.js';
import {
  previewExecution,
  execute,
  inspectOriginalTurn,
  executionHistory,
  executionStatus,
  cancelExecution,
  listExecutions,
  releaseExecution,
  answerExecution,
} from '../dist/execution/index.js';
import { previewPlan, executePlan } from '../dist/execution/plan.js';
import { executionCommand } from '../dist/execution/commands.js';

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'execution-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scope = join(root, 'state'),
    cwd = join(root, 'project');
  mkdirSync(cwd);
  const script = (scriptText, name = 'tool') => {
    const file = join(root, name);
    writeFileSync(file, '#!/usr/bin/env node\n' + scriptText, { mode: 0o700 });
    return file;
  };
  const input = {
    host: 'command',
    cwd,
    id: 'job',
    executable: script("console.log('ok')"),
    timeoutMs: 5000,
  };
  const approve = (r) => previewExecution(scope, 'work', r).digest;
  const run = (request = input, options) =>
    execute(scope, 'work', request, approve(request), options);
  return { root, cwd, scope, input, approve, run, script };
}

test('bounded argv preserves ordinary characters, exit and interruption without a shell', async (t) => {
  const { cwd } = fixture(t);
  const start = (source, extra = {}) =>
    runBounded({ cwd, executable: process.execPath, args: ['-e', source], ...extra });
  const failed = await start("console.error('failed');process.exitCode=3");
  assert.equal(failed.state, 'failed');
  assert.equal(failed.exitCode, 3);
  assert.match(failed.stderr, /failed/);
  assert.equal((await start('', { executable: join(cwd, 'absent') })).state, 'failed');
  assert.equal((await start("process.kill(process.pid,'SIGTERM')")).state, 'unknown');
  assert.equal((await start('setInterval(()=>{},500)', { timeoutMs: 120 })).state, 'timed-out');
  const limited = await start("process.stdout.write('abcdef');process.stderr.write('ghijkl')", {
    maxOutputBytes: 7,
  });
  assert.equal(limited.state, 'output-limit');
  assert.equal(limited.stdout.length + limited.stderr.length, 7);
  assert.equal((await start('', { signal: AbortSignal.abort() })).state, 'cancelled');
  const text = ';echo literal *';
  const literal = await start('', { args: ['-e', 'console.log(process.argv[1])', text] });
  assert.equal(literal.stdout.trim(), text);
});

test('pinned preflight rejects drift, path escapes and aliases without executing discovery', async (t) => {
  const { scope, root, cwd, input, approve, script } = fixture(t);
  input.executable = script("require('node:fs').writeFileSync('ran','yes')", 'write');
  input.inputs = ['src.txt'];
  writeFileSync(join(cwd, 'src.txt'), 'one');
  const digest = approve(input);
  assert(!existsSync(scope));
  assert(!existsSync(join(cwd, 'ran')));
  writeFileSync(join(cwd, 'src.txt'), 'user change');
  await assert.rejects(execute(scope, 'work', input, digest), /changed/);
  assert.equal(readFileSync(join(cwd, 'src.txt'), 'utf8'), 'user change');
  assert(!existsSync(join(cwd, 'ran')));
  symlinkSync(root, join(cwd, 'link'));
  for (const path of ['../tool', 'link/write', join(cwd, 'src.txt')])
    assert.throws(() => approve({ ...input, inputs: [path] }));
  const risk = approve(input);
  writeFileSync(input.executable, '#!/bin/sh\nexit 0');
  await assert.rejects(execute(scope, 'work', input, risk), /changed/);
  assert.throws(() => approve({ ...input, resources: ['port:0080'] }));
});

test('one approved operation cannot be relaunched after changing its own inputs', async (t) => {
  const { scope, cwd, input, approve, script } = fixture(t);
  input.executable = script(
    "require('node:fs').appendFileSync('count','x');console.log('local')",
    'append',
  );
  writeFileSync(join(cwd, 'count'), '');
  input.inputs = ['count'];
  const digest = approve(input);
  const result = await execute(scope, 'work', input, digest);
  assert.equal(result.stdout, 'local\n');
  assert.equal(result.state, 'completed');
  const repeated = await execute(scope, 'work', input, digest);
  assert.equal(repeated.stdout, '');
  assert.equal(repeated.state, 'completed');
  assert.equal(readFileSync(join(cwd, 'count'), 'utf8'), 'x');
  await assert.rejects(execute(scope, 'work', { ...input, args: ['other'] }, digest), /different/);
  assert.equal(executionStatus(scope, 'wrong', input.id), null);
  assert.deepEqual(
    executionHistory(scope, 'work', input.id).events.map((e) => e.event),
    ['reserved', 'started', 'process-ended'],
  );
});

test('stop, deadline and authority loss are observable and scoped', async (t) => {
  const { scope, input, run, script, approve } = fixture(t);
  input.executable = script('setInterval(()=>{},200)', 'wait');
  const pending = run();
  assert.equal(executionStatus(scope, 'work', input.id).state, 'running');
  assert.throws(() => cancelExecution(scope, 'work', input.id, 'wrong'));
  const stopping = cancelExecution(scope, 'work', input.id, approve(input));
  assert(stopping.stopRequested);
  assert.equal((await pending).state, 'cancelled');
  const expired = { ...input, id: 'expired', expiresAt: Date.now() - 1 };
  await assert.rejects(run(expired), /expired/);
  let authorized = true;
  const revoked = run({ ...input, id: 'revoked' }, { authorized: () => authorized });
  authorized = false;
  assert.equal((await revoked).state, 'cancelled');
  const page = listExecutions(scope, 'work', { limit: 1 });
  assert(page.nextBefore);
  assert.equal(listExecutions(scope, 'work', { before: page.nextBefore }).items[0].id, 'job');
});

test('an expired holder is quarantined, not automatically replaced', async (t) => {
  const { scope, input, run, script, approve } = fixture(t);
  input.executable = script('setInterval(()=>{},200)', 'wait');
  const pending = run();
  await delay(100);
  const db = new DatabaseSync(join(scope, 'execution', 'operations.sqlite'));
  db.exec('UPDATE runs SET heartbeat=1');
  db.close();
  assert.equal(executionStatus(scope, 'work', 'job').state, 'unknown');
  assert.equal((await run({ ...input, id: 'other' })).state, 'conflict');
  assert.equal(listExecutions(scope, undefined, { unknownOnly: true }).items.length, 1);
  assert.equal((await pending).state, 'unknown');
  assert.equal(
    releaseExecution(
      scope,
      'work',
      'job',
      approve(input),
      'Local companion verified the original process exited.',
    ).state,
    'unknown',
  );
  assert.equal((await run(input)).state, 'unknown');
  assert.equal(
    (await run({ ...input, id: 'new', executable: script('', 'done') })).state,
    'completed',
  );
});

test('two independent checkouts really run and join, shared ports serialize and a failed dependency blocks only its descendants', async (t) => {
  const { scope, root, input, script } = fixture(t);
  const marker = script(
    `
 const fs=require('node:fs');
 fs.writeFileSync('result', process.env.CLINX_EXECUTION_ID);
 let n=0;
 const timer=setInterval(()=>{
   if(fs.existsSync('../'+process.argv[2]+'/result'))clearInterval(timer);
   else if(++n>70)process.exit(5);
 },25);`,
    'component',
  );
  const step = (id, peer, port) => {
    const cwd = join(root, id);
    mkdirSync(cwd);
    return {
      request: { ...input, id, cwd, executable: marker, args: [peer], resources: ['port:' + port] },
    };
  };
  const a = step('a', 'b', 7201),
    b = step('b', 'a', 7202);
  const check = script(
    "const fs=require('node:fs');for(const id of ['a','b'])if(fs.readFileSync('../'+id+'/result','utf8')!==id)process.exit(1)",
    'join',
  );
  const plan = {
    parallelism: 2,
    steps: [a, b, { request: { ...input, id: 'joint', executable: check }, after: ['a', 'b'] }],
  };
  const apply = () => executePlan(scope, 'work', plan, previewPlan(scope, 'work', plan).digest);
  const first = await apply();
  assert(first.processesCompleted);
  assert.equal(first.results[2].id, 'joint');
  const serial = script(
    "const fs=require('node:fs');fs.writeFileSync('../busy','busy',{flag:'wx'});setTimeout(()=>fs.unlinkSync('../busy'),200)",
    'serial',
  );
  plan.steps = [a, b].map((s, i) => ({
    request: { ...s.request, id: 's' + i, executable: serial, resources: ['port:7203'] },
  }));
  assert((await apply()).processesCompleted);
  plan.steps = [
    { request: { ...input, id: 'failed', executable: script('process.exit(2)', 'fail') } },
    { request: { ...input, id: 'gone' }, after: ['failed'] },
    { request: { ...input, id: 'unrelated' } },
  ];
  const third = await apply();
  assert.equal(third.blocked[0].id, 'gone');
  assert.equal(third.results[1].state, 'completed');
  plan.steps[0].after = ['gone'];
  assert.throws(() => previewPlan(scope, 'work', plan), /Cyclic/);
});

function controlledHost(script, mode) {
  return script(
    `
 const send=x=>console.log(JSON.stringify(x));
 const approval={id:50,method:'item/commandExecution/requestApproval',params:{command:'printf example',cwd:process.cwd(),itemId:'one',threadId:'thread',turnId:'${mode === 'changed' ? 'wrong' : 'turn'}'}};
 require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const p=JSON.parse(line);
  if(p.id===1)send({id:1,result:{}});
  if(p.id===3)send({id:3,result:{thread:{id:'thread',cwd:process.cwd()},cwd:process.cwd(),approvalPolicy:'untrusted',approvalsReviewer:'user',sandbox:{type:'workspaceWrite'}}});
  if(p.id===4){send({id:4,result:{turn:{id:'turn'}}});send(approval)}
  if(p.id===50){
    require('node:fs').appendFileSync('received',p.result.decision);
    ${mode === 'lost' ? 'process.exit(0)' : "send({method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'completed'}}})"}
  }
 });`,
    'host',
  );
}

test('an exact host approval is recorded once, cannot change or cross turns, and survives lost results', async (t) => {
  const { scope, cwd, input, script, run, approve } = fixture(t);
  input.host = 'codex';
  input.prompt = 'Do a small edit.';
  input.executable = controlledHost(script, 'lost');
  const digest = approve(input);
  const pending = run();
  let record;
  for (let i = 0; i < 100; i++) {
    record = executionStatus(scope, 'work', input.id);
    if (record.state === 'waiting') break;
    await delay(20);
  }
  assert(record.question);
  const respond = (q, choice) => answerExecution(scope, 'work', input.id, digest, q, choice);
  assert.throws(() => respond('stale', 'allow'));
  respond(record.question.digest, 'allow');
  respond(record.question.digest, 'allow');
  assert.throws(() => respond(record.question.digest, 'deny'));
  assert.equal((await pending).state, 'unknown');
  assert.equal((await run()).state, 'unknown');
  assert.equal(readFileSync(join(cwd, 'received'), 'utf8'), 'accept');
  assert.deepEqual(
    executionHistory(scope, 'work', input.id)
      .events.map((e) => e.event)
      .slice(-3),
    ['answer-saved', 'answer-claimed', 'process-ended'],
  );
  releaseExecution(
    scope,
    'work',
    input.id,
    digest,
    'Observed sandboxed test child exit and checked its file.',
  );
  const bad = await run({ ...input, id: 'bad', executable: controlledHost(script, 'changed') });
  assert.equal(bad.state, 'unknown');
  assert.equal(bad.question, null);
});

// Each helper stays in the leader's group but closes the inherited pipes. Its
// own finite timer bounds the fixture even if the runner misses a stop signal.
async function readbackFixture(t, mode) {
  const f = fixture(t);
  const { scope, cwd, input, script, approve, run } = f;
  input.host = 'codex';
  input.prompt = 'Write once.';
  input.timeoutMs = mode === 'deadline' ? 4800 : 9000;
  input.maxOutputBytes = 4096;
  input.executable = script(
    `
    const fs = require('node:fs');
    const mode = ${JSON.stringify(mode)};
    const send = data => console.log(JSON.stringify(data));
    const cwd = process.cwd(), thread = {id:'thread', cwd};
    const turn = {id:'turn', status:'completed'};
    function helper(name, ms) {
      const code = "process.on('SIGTERM', () => {}); setTimeout(() => " +
        "require('node:fs').writeFileSync(process.argv[1], 'done'), " + ms + ")";
      require('node:child_process').spawn(process.execPath, ['-e', code, name], {stdio:'ignore'}).unref();
      fs.writeFileSync(name + '.pid', String(process.pid));
    }
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const p = JSON.parse(line);
      fs.appendFileSync('calls', p.method + '\\n');
      if (p.id === 1) send({id:1, result:{}});
      if (p.id === 3) send({id:3, result:{thread, cwd, approvalPolicy:'untrusted',
        approvalsReviewer:'user', sandbox:{type:'workspaceWrite'}}});
      if (p.id === 4) {
        send({id:4, result:{turn}});
        send({method:'turn/completed', params:{threadId:thread.id, turn}});
        if (mode === 'writer') helper('write', 3000);
      }
      if (p.id === 2) {
        send({id:2, result:{thread:{...thread, turns:[turn]}}});
        if (mode === 'limit') process.stderr.write('x'.repeat(4097));
        else if (mode === 'deadline') setTimeout(() => helper('read', 3200), 1900);
        else helper('read', mode === 'cancel' ? 7000 : 750);
      }
    });
  `,
    'history.cjs',
  );
  const digest = approve(input);
  const original = await run();
  assert.equal(
    original.state,
    mode === 'writer' ? 'unknown' : 'completed',
    original.reason + original.stderr,
  );
  const inspect = (options) => inspectOriginalTurn(scope, 'work', input, digest, options);
  const group = (name) => Number(readFileSync(join(cwd, name + '.pid'), 'utf8'));
  return { ...f, original, digest, inspect, group };
}

function alive(pid) {
  try {
    return process.kill(pid, 0);
  } catch (e) {
    // A group in teardown can briefly deny a probe. Only ESRCH proves absence.
    if (e.code === 'EPERM') return true;
    if (e.code !== 'ESRCH') throw e;
    return false;
  }
}

async function assertStopped(pgid) {
  for (let i = 0; i < 100 && alive(-pgid); i++) await delay(20);
  assert.equal(alive(-pgid), false);
}

for (const [mode, title] of [
  ['slow', 'readback waits for a slow helper without repeating the original turn'],
  ['writer', 'readback leaves a write with a surviving helper unknown and quarantined'],
]) {
  test(title, async (t) => {
    const { cwd, inspect, run, original, group } = await readbackFixture(t, mode);
    if (mode === 'writer') {
      assert.match(original.reason, /outlived/);
      await assertStopped(group('write'));
      assert(!existsSync(join(cwd, 'write')));
    }
    const result = await inspect();
    assert.equal(result.queryState, 'completed', result.reason);
    assert.equal(result.hostState, 'completed');
    assert.equal(alive(-group('read')), false);
    assert.equal(readFileSync(join(cwd, 'read'), 'utf8'), 'done');
    assert.equal(result.recorded, original.state);
    const repeated = await run();
    assert.equal(repeated.state, original.state);
    assert.equal(repeated.holdsResources, mode === 'writer');
    assert.deepEqual(readFileSync(join(cwd, 'calls'), 'utf8').trim().split('\n'), [
      'initialize',
      'initialized',
      'thread/start',
      'turn/start',
      'initialize',
      'initialized',
      'thread/read',
    ]);
  });
}

test('readback group drain shares the original deadline even after a valid reply', async (t) => {
  const { cwd, inspect, group } = await readbackFixture(t, 'deadline');
  const result = await inspect();
  assert.equal(result.queryState, 'timed-out', result.reason);
  assert.equal(result.hostState, 'unknown');
  await assertStopped(group('read'));
  assert(!existsSync(join(cwd, 'read')));
});

test('readback preserves pre-dispatch cancellation and the combined output limit', async (t) => {
  const { inspect } = await readbackFixture(t, 'limit');
  assert.equal((await inspect({ signal: AbortSignal.abort() })).queryState, 'cancelled');
  const result = await inspect();
  assert.equal(result.queryState, 'output-limit', result.reason);
  assert.equal(result.hostState, 'unknown');
});

test('CLI cancellation stops the readback group after its leader exits', async (t) => {
  const { root, scope, cwd, input, digest, group } = await readbackFixture(t, 'cancel');
  const file = join(root, 'request.json');
  writeFileSync(file, JSON.stringify(input));
  const cli = fileURLToPath(new URL('../bin/clinx.mjs', import.meta.url));
  const child = spawn(
    process.execPath,
    [
      cli,
      'execution',
      'inspect-host',
      '--state',
      scope,
      '--work',
      'work',
      '--file',
      file,
      '--approve',
      digest,
      '--json',
    ],
    { cwd, timeout: 15000, killSignal: 'SIGKILL', env: { ...process.env, CLINX_HOME: scope } },
  );
  const exit = once(child, 'close');
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  for (let i = 0; i < 300; i++) {
    if (existsSync(join(cwd, 'read.pid')) && !alive(group('read'))) break;
    await delay(20);
  }
  const pgid = group('read');
  assert(!alive(pgid) && alive(-pgid));
  assert(child.kill('SIGTERM'));
  assert.deepEqual(await exit, [1, null], output);
  const result = JSON.parse(output);
  assert.equal(result.queryState, 'cancelled');
  assert.equal(result.hostState, 'unknown');
  await assertStopped(pgid);
  assert(!existsSync(join(cwd, 'read')));
  assert.equal(executionStatus(scope, 'work', input.id).state, 'completed');
});

test('CLI validates options and refuses linked files or state', async (t) => {
  const { cwd, scope, root, input } = fixture(t);
  const file = join(root, 'work.json');
  writeFileSync(file, JSON.stringify(input));
  const flags = ['--work', 'work', '--file', file, '--state', scope];
  const preview = await executionCommand(['preview', ...flags]);
  assert.equal(
    (await executionCommand(['run', ...flags, '--approve', preview.digest])).state,
    'completed',
  );
  assert.equal((await executionCommand(['list', '--state', scope])).items[0].id, input.id);
  assert.equal((await executionCommand(['hosts'])).length, 3);
  await assert.rejects(executionCommand(['preview', ...flags, '--work', 'again']));
  symlinkSync(file, join(cwd, 'alias'));
  await assert.rejects(
    executionCommand(['preview', '--work', 'work', '--file', join(cwd, 'alias')]),
  );
  symlinkSync(scope, join(cwd, 'state'));
  assert.throws(() => executionStatus(join(cwd, 'state'), 'work', input.id));
});

test('bounded children keep the selected host settings but receive no Clinx team configuration', async (t) => {
  const { cwd } = fixture(t);
  const env = {
    ...process.env,
    CLINX_TOKEN: 'example',
    CLINX_TEST_POSTGRES: 'fixture',
    CLINX_DATABASE_URL: 'private',
    CLINX_HOME: 'private-state',
    CLINX_EXECUTION_ID: 'approved',
    HOST_SETTING: 'existing',
  };
  const result = await runBounded({
    executable: process.execPath,
    cwd,
    env,
    args: [
      '-e',
      `console.log(JSON.stringify([process.env.HOST_SETTING,process.env.CLINX_EXECUTION_ID,
      ...['TOKEN','TEST_POSTGRES','DATABASE_URL','HOME'].map(k=>process.env['CLINX_'+k])]))`,
    ],
  });
  assert.equal(result.state, 'completed');
  assert.deepEqual(JSON.parse(result.stdout), ['existing', 'approved', null, null, null, null]);
  assert.equal(env.CLINX_TOKEN, 'example');
});
