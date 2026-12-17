import test from 'node:test';
import assert from 'node:assert/strict';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { temp } from './helpers.mjs';
import {
  execute,
  executionInputSchema,
  executionStatus,
  inspectRetainedTurn,
  previewExecution,
} from '../dist/execution/index.js';
import { HostProtocol } from '../dist/execution/hosts.js';

const session = '395dd22c-783f-450e-932c-f631fcdb6381';
const turn = 'A1';
const finished = { id: turn, status: 'completed' };

async function lost(t) {
  const home = realpathSync(temp(t));
  const scope = join(home, 'state'),
    cwd = join(home, 'project'),
    executable = join(home, 'tool');
  mkdirSync(cwd);
  const source = join(cwd, 'original.txt'),
    log = join(cwd, 'calls');
  writeFileSync(source, 'before');
  writeFileSync(
    executable,
    `#!/usr/bin/env node
const fs=require('node:fs'),send=data=>console.log(JSON.stringify(data));
const cwd=process.cwd(),thread={id:'${session}',cwd};
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const q=JSON.parse(line);
  fs.appendFileSync('calls',q.method+'\\n');
  if(q.id===1)send({id:1,result:{}});
  if(q.id===3)send({id:3,result:{thread,cwd,approvalPolicy:'untrusted',approvalsReviewer:'user',sandbox:{type:'workspaceWrite'}}});
  if(q.id===4){
    fs.writeFileSync('effect','once',{flag:'wx'});
    send({id:4,result:{turn:{id:'${turn}'}}});
    process.exitCode=7;
    process.stdin.destroy();
  }
  if(q.id===2){
    const mode=fs.readFileSync('mode','utf8');
    const turns=[{id:'${turn}',status:'completed'}];
    if(mode==='advance')turns.push({id:'second',status:'failed'});
    if(mode==='duplicate')turns.push(turns[0]);
    if(mode==='lost')turns.length=0;
    if(mode==='invalid')turns[0].status=['completed'];
    if(mode==='contradiction')turns[0].error={message:'unexpected'};
    if(mode==='another')thread.id='wrong';
    if(mode==='moved')thread.cwd='/other';
    if(mode==='approval')send({id:555,method:'item/commandExecution/requestApproval',params:{threadId:thread.id,turnId:'${turn}'}});
    if(mode==='running')turns[0].status='inProgress';
    if(mode==='oversized')turns[0].items=[{text:'x'.repeat(8192)}];
    const reply={id:2,result:{thread:{...thread,status:{type:'notLoaded'},turns}}};
    if(mode==='ambiguous')reply.error={message:'invalid response'};
    send(reply);
    if(mode==='long')process.stderr.write('x'.repeat(8192));
  }
});`,
    { mode: 0o700 },
  );
  const input = {
    host: 'codex',
    id: 'op',
    targetRevision: '2',
    cwd,
    executable,
    prompt: 'Only used during the original turn',
    inputs: ['original.txt'],
  };
  const workId = 'task';
  const { digest } = previewExecution(scope, workId, input);
  const invoke = () => execute(scope, workId, input, digest);
  const previous = await invoke();
  assert.equal(previous.state, 'unknown', JSON.stringify(previous));
  assert.equal(previous.exitCode, 7);
  assert.equal(previous.holdsResources, true);
  assert.equal(previous.session, session);
  assert.equal(previous.turn, turn);
  rmSync(source);
  const ref = {
    workId,
    id: input.id,
    revision: '2',
    session,
    turn,
    digest,
    cwd,
    executable,
    timeoutMs: 5000,
    maxOutputBytes: 4096,
  };
  const calls = () => readFileSync(log, 'utf8').trim().split('\n');
  const inspect = async (mode, options = {}) => {
    writeFileSync(join(cwd, 'mode'), mode);
    return inspectRetainedTurn(scope, { ...ref, ...options });
  };
  return { scope, cwd, executable, calls, ref, inspect, invoke };
}

test('lost terminal result stays quarantined after a direct read of the retained Codex turn', async (t) => {
  const { scope, cwd, calls, ref, inspect, invoke } = await lost(t);
  const db = join(scope, 'execution', 'operations.sqlite');
  const bytes = readFileSync(db);
  assert(!bytes.includes('Only used during the original turn'));
  const before = executionStatus(scope, ref.workId, ref.id);
  const point = calls().length;
  const first = await inspect('latest');
  assert.equal(first.queryState, 'completed');
  assert.equal(first.hostState, 'completed');
  assert(first.idle && first.latest);
  assert.equal(first.recorded, 'unknown');
  const earlier = await inspect('advance');
  assert(earlier.idle && !earlier.latest);
  const live = await inspect('running');
  assert(!live.idle && live.latest);
  assert.equal(live.hostState, 'inProgress');
  const aborted = await inspectRetainedTurn(scope, ref, AbortSignal.abort());
  assert.equal(aborted.queryState, 'cancelled');
  assert(!aborted.idle && !aborted.latest);
  assert.deepEqual(readFileSync(db), bytes);
  assert.deepEqual(executionStatus(scope, ref.workId, ref.id), before);
  assert.equal((await invoke()).state, 'unknown');
  assert.deepEqual(
    calls().slice(point),
    Array(3).fill(['initialize', 'initialized', 'thread/read']).flat(),
  );
  assert.equal(readFileSync(join(cwd, 'effect'), 'utf8'), 'once');
});

test('denied and ambiguous history reads never supply an actionable position, even after a reply', async (t) => {
  const { inspect, calls } = await lost(t);
  const point = calls().length;
  for (const mode of [
    'duplicate',
    'lost',
    'another',
    'moved',
    'invalid',
    'contradiction',
    'approval',
    'ambiguous',
    'oversized',
    'long',
  ]) {
    const result = await inspect(mode);
    assert.equal(
      result.queryState,
      mode === 'long' || mode === 'oversized' ? 'output-limit' : 'unknown',
      mode,
    );
    assert.equal(result.hostState, 'unknown');
    assert(!result.latest && !result.idle);
  }
  assert.deepEqual(
    calls().slice(point),
    Array(10).fill(['initialize', 'initialized', 'thread/read']).flat(),
  );
});

test('a missing ledger, changed references, directory or binary fail before launching the host', async (t) => {
  const { scope, ref, cwd, executable, calls } = await lost(t);
  const empty = join(scope, 'different');
  await assert.rejects(inspectRetainedTurn(empty, ref));
  assert(!existsSync(empty));
  const initial = calls();
  for (const edit of [
    { workId: 'other' },
    { id: 'typo' },
    { digest: 'a'.repeat(64) },
    { session: 'other' },
    { turn: 'later' },
    { revision: '3' },
    { args: [] },
    { prompt: 'new prompt' },
    { timeoutMs: 0 },
    { maxOutputBytes: 1e10 },
  ]) {
    await assert.rejects(inspectRetainedTurn(scope, { ...ref, ...edit }));
  }
  renameSync(executable, executable + '.old');
  copyFileSync(executable + '.old', executable);
  await assert.rejects(inspectRetainedTurn(scope, ref), /changed/);
  renameSync(executable + '.old', executable);
  renameSync(cwd, cwd + '.old');
  mkdirSync(cwd);
  await assert.rejects(inspectRetainedTurn(scope, ref), /changed/);
  assert(!existsSync(join(cwd, 'calls')));
  rmSync(cwd, { recursive: true });
  renameSync(cwd + '.old', cwd);
  writeFileSync(join(scope, '.clinx-recovery'), 'pending');
  await assert.rejects(inspectRetainedTurn(scope, ref), /sealed/);
  assert.deepEqual(calls(), initial);
});

const request = {
  host: 'codex',
  cwd: '/workspace',
  executable: '/example',
  id: 'resume',
  session,
  priorTurn: turn,
  prompt: 'continue',
};
function frames(input) {
  const protocol = new HostProtocol(executionInputSchema.parse(input), { progress() {}, ask() {} });
  const actions = [];
  const channel = { send: (line) => actions.push(JSON.parse(line).method), end() {} };
  const wire = protocol.transport();
  wire.onStart(channel);
  const reply = (id, result) =>
    wire.onData(Buffer.from(JSON.stringify({ id, result }) + '\n'), channel);
  reply(1, {});
  return { reply, actions };
}
const status = (type, turns) => ({ id: session, cwd: request.cwd, status: { type }, turns });
const resume = (thread) => ({
  thread,
  cwd: request.cwd,
  approvalPolicy: 'untrusted',
  approvalsReviewer: 'user',
  sandbox: { type: 'workspaceWrite' },
});
test('resume requires an explicit Codex session and rechecks the terminal position on both replies', () => {
  const extra = { id: 'A2', status: 'completed' };
  for (const input of [
    { session: undefined },
    { session: undefined, host: 'command', prompt: undefined },
    { session: undefined, host: 'claude' },
    { priorTurn: 'bad/turn' },
  ])
    assert.throws(() => executionInputSchema.parse({ ...request, ...input }));
  for (const read of [
    status('idle', [finished, extra]),
    status('idle', []),
    status('active', [finished]),
    status('idle', [finished, finished]),
    status('idle', [{ id: turn, status: 'unrecognized' }]),
  ]) {
    const { reply, actions } = frames(request);
    assert.throws(() => reply(2, { thread: read }));
    assert(!actions.includes('thread/resume') && !actions.includes('turn/start'));
  }
  for (const thread of [
    status('active', [finished]),
    status('idle', [finished, extra]),
    status('idle', [{ ...finished, status: 'inProgress' }]),
    status('idle', [{ ...finished, status: 'failed' }]),
    status('idle', [extra, finished]),
    status('idle', []),
    { id: session, cwd: request.cwd },
  ]) {
    const { reply, actions } = frames(request);
    reply(2, { thread: status('notLoaded', [finished]) });
    assert.throws(() => reply(3, resume(thread)));
    assert(actions.includes('thread/resume') && !actions.includes('turn/start'));
  }
  const { reply, actions } = frames(request);
  reply(2, { thread: status('notLoaded', [finished]) });
  reply(3, resume(status('idle', [finished])));
  assert.deepEqual(actions, [
    'initialize',
    'initialized',
    'thread/read',
    'thread/resume',
    'turn/start',
  ]);
  assert.throws(() => reply(4, { turn: finished }), /Reused/);
});

test('nonzero exit before a Claude terminal result leaves the submitted host operation unknown', () => {
  const input = executionInputSchema.parse({
    ...request,
    session: undefined,
    priorTurn: undefined,
    host: 'claude',
  });
  const host = new HostProtocol(input, { progress() {}, ask() {} });
  host.transport().onStart({ send() {}, end() {} });
  assert.equal(host.result({ state: 'failed', exitCode: 9 }).state, 'unknown');
});
