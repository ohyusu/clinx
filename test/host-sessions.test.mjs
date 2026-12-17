import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fixture, config, json, put, bin } from './helpers.mjs';
import { prepareHostContinuation } from '../dist/host-continuation.js';
import { hostSessionScopes } from '../dist/host-sessions.js';
import { startReview } from '../dist/review.js';
const session = '12345678-1234-4234-8234-123456789abc';
async function fake(root, behavior = 'normal') {
  const executable = join(root, 'native-bin/codex');
  await put(
    executable,
    `#!${process.execPath}
import readline from 'node:readline';import {appendFileSync,readFileSync,writeFileSync} from 'node:fs';
const send=x=>process.stdout.write(JSON.stringify(x)+'\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);appendFileSync(${JSON.stringify(join(root, 'requests.jsonl'))},JSON.stringify(m)+'\\n');
if(m.method==='initialize'){send({id:1,result:{}});return}if(m.method!=='thread/list')return;
const behavior=${JSON.stringify(behavior)};
if(behavior==='timeout')return;
if(behavior==='drift'){const file=${JSON.stringify(join(root, 'clinx/tasks/change/contract.json'))};const task=JSON.parse(readFileSync(file));task.outcome+=' changed while reading';writeFileSync(file,JSON.stringify(task));}
if(behavior==='malformed'){process.stdout.write('not json\\n');return}
if(behavior==='oversized'){process.stdout.write('x'.repeat(1024*1024+1));return}
if(behavior==='exit'){process.exit(2)}
if(behavior==='error'){send({id:2,error:{code:-32602,message:'unsupported'}});return}
const item={id:${JSON.stringify(session)},name:'会话 <script>literal</script>',cwd:behavior==='outside'?'/outside':m.params.cwd,updatedAt:1790000000,status:{type:behavior==='active'?'active':'notLoaded'},canAcceptDirectInput:null};
const value={id:behavior==='identity'?90:2,result:{data:behavior==='empty'?[]:behavior==='duplicate'?[item,item]:[item],nextCursor:m.params.cursor?null:'page-2'}};
const bytes=Buffer.from(JSON.stringify(value)+'\\n');const position=bytes.indexOf(Buffer.from('会'))+1;process.stdout.write(bytes.subarray(0,position));setTimeout(()=>process.stdout.write(bytes.subarray(position)),5);
});
`,
  );
  await chmod(executable, 0o700);
}
function query(root, ...args) {
  const run = spawnSync(
    process.execPath,
    [bin, '--root', root, 'task', 'sessions', 'change', '--host', 'codex', '--json', ...args],
    { encoding: 'utf8', timeout: 20000, env: { ...process.env, PATH: join(root, 'native-bin') } },
  );
  assert.ifError(run.error);
  return run;
}
test('native session lookup handshakes, scopes, paginates and preserves Unicode without turns', async () => {
  const root = await fixture();
  await fake(root);
  let run = query(root);
  assert.equal(run.status, 0, run.stderr);
  const page = JSON.parse(run.stdout);
  assert.equal(page.sessions[0].title, '会话 <script>literal</script>');
  assert.equal(page.directory, await realpath(root));
  assert.equal(page.sessions[0].selectable, true);
  assert.equal(page.nextCursor, 'page-2');
  run = query(root, '--after', 'page-2');
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout).nextCursor, null);
  const calls = (await readFile(join(root, 'requests.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map(JSON.parse);
  assert.deepEqual(
    calls.map((x) => x.method),
    ['initialize', 'initialized', 'thread/list', 'initialize', 'initialized', 'thread/list'],
  );
  assert.equal(calls[2].params.useStateDbOnly, true);
  assert.equal(calls[2].params.limit, 25);
  assert.deepEqual(calls[2].params.sourceKinds, ['cli', 'vscode', 'appServer']);
  assert.equal(calls[5].params.cursor, 'page-2');
  assert.ok(!(await readdir(root)).includes('.clinx'));
});
test('directory selection stays inside declared task sources and continuation preserves it', async () => {
  const root = await fixture(),
    cfg = config();
  cfg.sources.push({ id: 'service', path: 'service', inputs: ['src'] });
  await put(join(root, 'service/src/input'), 'source');
  await json(join(root, 'clinx.config.json'), cfg);
  await fake(root);
  const scopes = await hostSessionScopes(root, 'change');
  assert.deepEqual(scopes.task, { id: 'change', title: 'Fixture change' });
  assert.equal(scopes.scopes.length, 3);
  const run = query(root, '--source', 'service');
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout).directory, join(await realpath(root), 'service'));
  const plan = await prepareHostContinuation(root, 'change', {
    host: 'codex',
    session,
    source: 'service',
  });
  assert.equal(plan.cwd, join(await realpath(root), 'service'));
  assert.ok(plan.argv.includes('--source'));
  assert.equal(plan.input.source, 'service');
  await assert.rejects(
    prepareHostContinuation(root, 'change', { host: 'codex', session, source: 'missing' }),
    /declared/,
  );
});
test('native metadata rejects wrong directories, duplicate IDs, protocol corruption and bounds', async () => {
  for (const behavior of [
    'outside',
    'duplicate',
    'malformed',
    'oversized',
    'identity',
    'exit',
    'error',
    'drift',
  ]) {
    const root = await fixture();
    await fake(root, behavior);
    const run = query(root);
    assert.equal(run.status, 3, behavior + ' ' + run.stderr);
    assert.ok(!(await readdir(root)).includes('.clinx'));
  }
});
test('active and empty pages do not establish a resumable or complete host inventory', async () => {
  for (const behavior of ['active', 'empty']) {
    const root = await fixture();
    await fake(root, behavior);
    const run = query(root);
    assert.equal(run.status, 0, run.stderr);
    const page = JSON.parse(run.stdout);
    if (behavior === 'active') assert.equal(page.sessions[0].selectable, false);
    else assert.equal(page.sessions.length, 0);
    assert.match(page.note, /not proof/);
  }
});
test('native metadata response deadline closes its owned process', async () => {
  const root = await fixture();
  await fake(root, 'timeout');
  const start = Date.now(),
    run = query(root);
  assert.equal(run.status, 3);
  assert.match(run.stderr, /timed out/);
  assert.ok(Date.now() - start < 19000);
});
test('browser native session reads require independent enablement, bearer and origin', async () => {
  const root = await fixture(),
    server = await startReview(root, 'change', { allowFeedback: true });
  try {
    const headers = {
      Authorization:
        'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
    };
    const options = await fetch(server.origin + '/api/host-sessions', { headers });
    assert.equal(options.status, 200);
    assert.equal((await options.json()).allowHostRead, false);
    assert.equal(
      (
        await fetch(server.origin + '/api/host-sessions', {
          method: 'POST',
          headers: { ...headers, Origin: server.origin, 'Content-Type': 'application/json' },
          body: '{"host":"codex"}',
        })
      ).status,
      403,
    );
    assert.ok(!(await readdir(root)).includes('.clinx'));
  } finally {
    await server.stop();
  }
});

test('enabled native metadata route still requires matching origin and never accepts another host implicitly', async () => {
  const root = await fixture(),
    server = await startReview(root, 'change', { allowHostRead: true });
  try {
    const headers = {
      Authorization:
        'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
      'Content-Type': 'application/json',
    };
    assert.equal(
      (await (await fetch(server.origin + '/api/host-sessions', { headers })).json()).allowHostRead,
      true,
    );
    for (const origin of [undefined, 'http://unrelated.test']) {
      const response = await fetch(server.origin + '/api/host-sessions', {
        method: 'POST',
        headers: { ...headers, ...(origin ? { Origin: origin } : {}) },
        body: '{"host":"codex"}',
      });
      assert.equal(response.status, 403);
    }
    assert.equal(
      (
        await fetch(server.origin + '/api/host-sessions', {
          method: 'POST',
          headers: { ...headers, Origin: server.origin },
          body: '{"host":"claude"}',
        })
      ).status,
      400,
    );
    assert.ok(!(await readdir(root)).includes('.clinx'));
  } finally {
    await server.stop();
  }
});

test('optional session-screen intent reads the latest recorded next step without changing scope binding or falling back', async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const { checkpoint } = await import('../dist/task.js');
  const { openWorkspace } = await import('../dist/workspace.js');
  const workspace = await openWorkspace(root);
  const plain = await hostSessionScopes(root, 'change');
  assert.equal(plain.recordedIntent, undefined);
  const fresh = await hostSessionScopes(root, 'change', { includeIntent: true });
  assert.equal(fresh.recordedIntent.next, null);
  assert.equal(fresh.recordedIntent.focus, 'build');
  const note = {
    focus: 'verify',
    state: 'handoff',
    summary: 'Prepared for review',
    next: 'Review literal <b>recorded</b> guidance',
    blockers: [],
  };
  await checkpoint(workspace, 'change', note);
  const saved = await hostSessionScopes(root, 'change', { includeIntent: true });
  assert.equal(saved.recordedIntent.next, note.next);
  assert.equal(saved.recordedIntent.focus, 'verify');
  assert.equal(saved.digest, plain.digest);
  await put(join(root, 'clinx/tasks/change/checkpoints/00000002.json'), '{broken');
  const broken = await hostSessionScopes(root, 'change', { includeIntent: true });
  assert.equal(broken.recordedIntent.next, null);
  assert.equal(broken.recordedIntent.focus, 'build');
  assert.ok(broken.recordedIntent.issue);
  assert.equal(broken.digest, plain.digest);
});
