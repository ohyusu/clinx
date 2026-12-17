import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { personal, open, deliver, goal, content } from './helpers.mjs';
import { bytesHash, digest, canonical } from '../dist/identity.js';
import { previewDevice, runDevice } from '../dist/device/index.js';
import { deviceCommand } from '../dist/device/commands.js';
import { readTrace, evaluateDevice } from '../dist/device/protocol.js';

const names = ['offline', 'queued', 'background', 'foreground', 'reconnected', 'settled'];
const trace = {
  run: '83111485-27d1-47ed-a94a-89d90d4f6404',
  check: 'reconnect',
  component: 'app',
  dataset: 'sample',
  route: 'lab',
  events: names.map((name, i) => ({ name, elapsedMs: i, operation: 'one' })),
  loaded: [{ id: 'app', artifact: digest('first') }],
  applied: 1,
  finalState: digest('visible'),
};
const report = (v) =>
  [
    'INSTRUMENTATION_STATUS_CODE: 1',
    'INSTRUMENTATION_STATUS: clinxTrace=' + Buffer.from(JSON.stringify(v)).toString('base64'),
    'INSTRUMENTATION_STATUS_CODE: 0',
    'INSTRUMENTATION_CODE: -1',
  ].join('\n');

async function setup(t, kind = 'emulator') {
  const { dir, api } = await personal(t);
  const requirement = {
    ...goal,
    checks: [
      {
        ...goal.checks[0],
        id: 'reconnect',
        subject: 'device',
        when: 'Reconnect after an offline change',
        expect: 'Applied once',
      },
    ],
    combinations: [
      {
        id: 'phone',
        environment: 'lab',
        consumer: 'android:' + kind,
        data: 'sample',
        checks: ['reconnect'],
      },
    ],
  };
  const initial = await open(api, requirement);
  const delivered = await deliver(api, initial, content());
  const plan = {
    id: 'test-1',
    work: 'w',
    rev: delivered.rev,
    window: delivered.window,
    candidate: delivered.candidate,
    expected: delivered.seq,
    combination: 'phone',
    check: 'reconnect',
    component: 'app',
    serial: 'lab-1',
    kind,
    adb: join(dir, 'fake-adb'),
    app: 'demo.app',
    testApp: 'demo.tests',
    runner: 'demo.Runner',
    testClass: 'demo.Reconnect',
    testApk: digest('tests'),
    dataset: 'sample',
    route: 'lab',
    expectedState: trace.finalState,
  };
  const script = `#!/usr/bin/env node
const fs=require('fs'),path=require('path');
const flags=process.argv.slice(2,8);
if(JSON.stringify(flags)!==JSON.stringify(['-H','127.0.0.1','-P','5037','-s','lab-1']))process.exit(1);
const args=process.argv.slice(8);
const log=path.join(__dirname,'log');
fs.appendFileSync(log,args.join(' ')+'\\n');
const text=args.join(' ');
if(text==='get-state')console.log('device');
else if(text==='get-serialno')console.log('lab-1');
else if(text==='shell getprop ro.build.fingerprint')console.log('test-image');
else if(text==='shell getprop ro.kernel.qemu')console.log('1');
else if(text==='shell cat /proc/sys/kernel/random/boot_id')console.log('8f1ee565-d552-4d55-a091-7b927f83c005');
else if(text.startsWith('shell pm path --user 0 '))console.log('package:/data/app/'+args.at(-1)+'/base.apk');
else if(text.startsWith('shell sha256sum ')) console.log((text.includes('demo.tests')?'${plan.testApk}':'${trace.loaded[0].artifact}')+'  '+args.at(-1));
else if(text==='shell pm list instrumentation demo.app')console.log('instrumentation:demo.tests/demo.Runner (target=demo.app)');
else if(text.startsWith('shell am instrument --user 0 ')){
  const observed=${JSON.stringify(trace)};
  observed.run=args[args.indexOf('clinxRun')+1];
  console.log((${report.toString()})(observed));
}
else process.exit(2);
`;
  writeFileSync(plan.adb, script, { mode: 0o700 });
  return { dir, api, plan, script };
}

test('device adapter runs a pinned ADB double, persists one scoped observation and never repeats instrumentation', async (t) => {
  const { dir, api, plan } = await setup(t);
  const file = join(dir, 'device.json');
  writeFileSync(file, JSON.stringify(plan));
  const preview = await deviceCommand(['preview', '--state', dir, '--file', file], api);
  assert(!existsSync(join(dir, 'log')));
  const result = await deviceCommand(
    ['run', '--state', dir, '--file', file, '--approve', preview.digest],
    api,
  );
  assert.equal(result.execution.state, 'completed', JSON.stringify(result));
  assert.equal(result.observation.outcome, 'pass');
  assert.equal(result.applicable, true);
  const status = await api.result('w');
  assert(status.ready);
  assert(!status.accepted);
  const repeat = await runDevice(dir, api, plan, preview.digest);
  assert.equal(repeat.receipt.seq, result.receipt.seq);
  assert.equal(readFileSync(join(dir, 'log'), 'utf8').split('am instrument').length, 2);
  const attempt = await deviceCommand(
    ['status', '--work', 'w', '--id', plan.id, '--state', dir],
    api,
  );
  assert.equal(attempt.state, 'completed');
});
test('a simulator indicator defeats even a signed lab entry, before starting the device test', async (t) => {
  const { dir, api, plan } = await setup(t, 'hardware');
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  writeFileSync(
    join(dir, 'android-inventory.pub'),
    publicKey.export({ type: 'spki', format: 'pem' }),
    { mode: 0o600 },
  );
  await assert.rejects(previewDevice(dir, api, plan), /independently enrolled/);
  const identity = {
    kind: 'hardware',
    platform: 'android',
    serialHash: bytesHash(plan.serial),
    fingerprintHash: bytesHash('test-image'),
    expiresAt: Date.now() + 60000,
  };
  plan.enrolled = {
    identity,
    signature: sign(null, Buffer.from(canonical(identity)), privateKey).toString('base64'),
  };
  const preview = await previewDevice(dir, api, plan);
  const result = await runDevice(dir, api, plan, preview.digest);
  assert(result.observation, JSON.stringify(result));
  assert.equal(result.observation.outcome, 'unknown');
  assert.match(result.observation.actual, /Emulator/);
  assert(!readFileSync(join(dir, 'log'), 'utf8').includes('am instrument'));
  assert(!(await api.result('w')).ready);
});

test('target changes, wrong build and command edits stop dispatch', async (t) => {
  const { dir, api, plan, script } = await setup(t);
  await assert.rejects(previewDevice(dir, api, { ...plan, kind: 'hardware' }), /exact Android/);
  await assert.rejects(previewDevice(dir, api, { ...plan, dataset: 'other' }), /exact Android/);
  await assert.rejects(previewDevice(dir, api, { ...plan, app: 'a;bad' }));
  const initial = await previewDevice(dir, api, plan);
  writeFileSync(plan.adb, script.replace(trace.loaded[0].artifact, digest('different')));
  await assert.rejects(runDevice(dir, api, plan, initial.digest), /Review/);
  const preview = await previewDevice(dir, api, plan);
  const result = await runDevice(dir, api, plan, preview.digest);
  assert(result.observation, JSON.stringify(result));
  assert.equal(result.observation.outcome, 'unknown');
  assert.match(result.observation.actual, /APK differs/);
  assert(!readFileSync(join(dir, 'log'), 'utf8').includes('am instrument'));
});

test('zero tests, ambiguous traces, reused responses and missing lifecycle transitions are inconclusive', () => {
  const good = report(trace);
  assert.deepEqual(readTrace(good), trace);
  for (const raw of [
    'INSTRUMENTATION_CODE: -1',
    good + '\n' + good,
    good.replace('CODE: 0', 'CODE: -2'),
    good.replace('clinxTrace=', 'clinxTrace=?'),
  ])
    assert.throws(() => readTrace(raw));
  const plan = {
    kind: 'emulator',
    serial: 'demo',
    testApk: digest('test'),
    dataset: trace.dataset,
    route: trace.route,
    component: trace.component,
    expectedState: trace.finalState,
    check: trace.check,
    combination: 'trial',
    timeoutMs: 60000,
  };
  const capture = {
    kind: 'emulator',
    fingerprintHash: digest('image'),
    apk: trace.loaded[0].artifact,
    testApk: plan.testApk,
    deviceHash: bytesHash(plan.serial),
    reportedAt: 50,
    instance: digest('boot'),
    run: trace.run,
    trace,
    reportHash: bytesHash(good),
  };
  const assess = (data) =>
    evaluateDevice({ plan, apk: capture.apk }, { ...capture, trace: data }, 1, 100);
  assert.equal(assess(trace).outcome, 'pass');
  assert.equal(assess({ ...trace, applied: 2 }).outcome, 'fail');
  assert.equal(assess({ ...trace, finalState: digest('missing') }).outcome, 'fail');
  for (const change of [
    { events: trace.events.toReversed() },
    { route: 'other' },
    { dataset: 'wrong' },
    { run: '3f44361d-199e-4ef6-a1c0-b7d08a131354' },
    { loaded: [] },
    { events: trace.events.map((e, i) => (i === 1 ? { ...e, operation: 'two' } : e)) },
  ])
    assert.throws(() => assess({ ...trace, ...change }));
});

test('a dropped remote instrumentation result holds both the original work window and device resources', async (t) => {
  const { dir, api, plan, script } = await setup(t);
  const { operationsCommand } = await import('../dist/operations/commands.js');
  const { executionStatus } = await import('../dist/execution/index.js');
  writeFileSync(plan.adb, script.replace('const observed=', 'process.exit(2);const observed='));
  const preview = await previewDevice(dir, api, plan);
  const result = await runDevice(dir, api, plan, preview.digest);
  assert.equal(result.execution.state, 'unknown');
  assert.equal(result.receipt, null);
  assert.equal((await api.result('w')).work.pending.id, plan.id);
  assert(executionStatus(dir, 'w', plan.id).holdsResources);
  const health = await operationsCommand(['health', '--state', dir]);
  assert.equal(health.coverage.pendingChecks, 1);
  assert.equal(health.execution.unknown, 1);
  const repeated = await runDevice(dir, api, plan, preview.digest);
  assert.equal(repeated.execution.state, 'unknown');
  assert.equal(readFileSync(join(dir, 'log'), 'utf8').split('am instrument').length, 2);
});
