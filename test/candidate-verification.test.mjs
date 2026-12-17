import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { cli, contract, json, put } from './helpers.mjs';
import { setup, register, observationInput } from './candidate-observation-fixture.mjs';
import { buildCandidate, hash } from '../examples/candidate-delivery/build.mjs';
import { observeCandidate } from '../examples/candidate-delivery/observe.mjs';
import { repairSource } from '../examples/candidate-delivery/test/flow.mjs';
import { saveCandidateObservation } from '../dist/candidate-observations.js';
import { reviewResults } from '../dist/review-results.js';
import { verify, reconcile } from '../dist/verify.js';
import { openWorkspace } from '../dist/workspace.js';

async function prepared(
  t,
  command = [
    process.execPath,
    '-e',
    'process.stdout.write(process.env.CLINX_VERIFICATION_CANDIDATE ?? "unbound")',
  ],
) {
  const f = await setup(t);
  const config = JSON.parse(await readFile(join(f.root, 'clinx.config.json'), 'utf8'));
  config.checks = [
    {
      id: 'unit',
      source: 'app',
      description: 'Read the selected candidate context',
      command,
      reuse: 'run-only',
      result: { format: 'exit-code' },
    },
  ];
  await json(join(f.root, 'clinx.config.json'), config);
  await json(join(f.root, 'clinx/tasks/change/contract.json'), { ...contract(), sources: ['app'] });
  const record = async (build, predecessor) => {
    const candidate = await register(f.root, build, f.harness.url, predecessor);
    const input = await observationInput(
      f.root,
      candidate,
      await observeCandidate(f.harness.url, build.manifest),
    );
    const observation = (await saveCandidateObservation(f.root, 'change', input)).reference;
    return { ...candidate, observation };
  };
  const a = await record(f.a);
  return { ...f, a, record, config };
}

async function receipt(root, result) {
  const bytes = await readFile(join(root, result.receipt));
  return { value: JSON.parse(bytes), digest: hash(bytes) };
}

function selection(target) {
  return {
    candidate: target.id,
    candidateDigest: target.digest,
    observation: target.observation.id,
    observationDigest: target.observation.digest,
  };
}

test('candidate-bound checks retain exact caller context and never substitute another version, observation or task-level receipt', async (t) => {
  const f = await prepared(t);
  const first = cli(f.root, 'verify', 'change', '--run', '--candidate', JSON.stringify(f.a));
  assert.equal(first.status, 2, first.err);
  assert.equal(first.out.verdict.checks[0].observation, 'pass');
  assert.equal(first.out.verdict.checks[0].candidateTarget.relation, 'unknown');
  const original = await receipt(f.root, first.out);
  assert.deepEqual(original.value.candidate, { selection: f.a, archiveState: 'unchanged' });
  assert.deepEqual(
    JSON.parse(await readFile(join(f.root, dirname(first.out.receipt), 'unit.stdout'), 'utf8')),
    f.a,
  );
  assert.equal(first.out.verdict.runtimeEvidence.state, 'observed-this-run');

  await repairSource(f.source);
  const build = await buildCandidate(f.source, join(f.root, 'builds'));
  await f.harness.select({ webBuild: build, serviceBuild: build });
  const b = await f.record(build, { id: f.a.id, digest: f.a.digest });
  const count = () => readdir(join(f.root, '.clinx/runs')).then((x) => x.length);
  const prior = await count();
  for (const target of [
    { ...b, observation: f.a.observation },
    { ...b, digest: 'f'.repeat(64) },
    { ...b, id: '../escape' },
  ]) {
    const rejected = cli(
      f.root,
      'verify',
      'change',
      '--run',
      '--candidate',
      JSON.stringify(target),
    );
    assert.equal(rejected.status, 3, rejected.err);
    assert.equal(await count(), prior, 'invalid selection must not start a run');
  }
  assert.equal(cli(f.root, 'verify', 'change', '--candidate', JSON.stringify(b)).status, 3);
  assert.equal(
    cli(
      f.root,
      'verify',
      'change',
      '--run',
      '--candidate',
      JSON.stringify(b),
      '--candidate',
      JSON.stringify(b),
    ).status,
    3,
  );
  const second = cli(f.root, 'verify', 'change', '--run', '--candidate', JSON.stringify(b));
  assert.equal(second.status, 2, second.err);
  assert.equal(second.out.verdict.checks[0].candidateTarget.relation, 'unknown');
  const current = await receipt(f.root, second.out);
  const oldEnv = process.env.CLINX_VERIFICATION_CANDIDATE;
  let unbound;
  try {
    process.env.CLINX_VERIFICATION_CANDIDATE = JSON.stringify(f.a);
    unbound = cli(f.root, 'verify', 'change', '--run');
  } finally {
    if (oldEnv === undefined) delete process.env.CLINX_VERIFICATION_CANDIDATE;
    else process.env.CLINX_VERIFICATION_CANDIDATE = oldEnv;
  }
  assert.equal(unbound.status, 0, unbound.err);
  assert.equal(
    await readFile(join(f.root, dirname(unbound.out.receipt), 'unit.stdout'), 'utf8'),
    'unbound',
  );
  assert.equal((await receipt(f.root, unbound.out)).value.candidate, undefined);

  const candidateB = selection(b);
  const browse = await reviewResults(f.root, 'change', candidateB);
  assert.deepEqual(
    browse.receipts.records.map((r) => r.path),
    [second.out.receipt],
  );
  assert.equal(browse.receiptDetails, null);
  assert.equal(browse.delivery.receipt.verdict, null);
  assert.equal(browse.receipts.records[0].receiptDigest, current.digest);
  for (const [run, digest] of [
    [first.out, original.digest],
    [unbound.out, (await receipt(f.root, unbound.out)).digest],
    [second.out, '0'.repeat(64)],
  ]) {
    const wrong = await reviewResults(f.root, 'change', {
      ...candidateB,
      receipt: run.receipt,
      claim: 'local',
      receiptDigest: digest,
    });
    assert.equal(wrong.receiptDetails, null);
    assert.equal(wrong.delivery.receipt.verdict, null);
    assert.ok(wrong.delivery.receipt.issue);
  }
  const exact = await reviewResults(f.root, 'change', {
    ...candidateB,
    receipt: second.out.receipt,
    claim: 'local',
    receiptDigest: current.digest,
  });
  assert.deepEqual(exact.receiptDetails.candidate.selection, b);
  assert.equal(exact.delivery.receipt.verdict.decision, 'unresolved');
  assert.equal(exact.delivery.receipt.verdict.runtimeEvidence.observedDecision, 'unresolved');
  assert.equal(exact.delivery.receipt.verdict.checks[0].observation, 'pass');
  const fresh = await observeCandidate(f.harness.url, build.manifest);
  const other = (
    await saveCandidateObservation(
      f.root,
      'change',
      await observationInput(f.root, { id: b.id, digest: b.digest }, fresh),
    )
  ).reference;
  const different = await reviewResults(f.root, 'change', {
    ...candidateB,
    observation: other.id,
    observationDigest: other.digest,
  });
  assert.equal(different.receipts.records.length, 0);
  const old = await reviewResults(f.root, 'change', {
    ...selection(f.a),
    receipt: first.out.receipt,
    claim: 'local',
    receiptDigest: original.digest,
  });
  assert.deepEqual(old.receiptDetails.candidate.selection, f.a);
  assert.equal(old.delivery.receipt.verdict.applicability, 'stale');
});

test('actual HTTP capture gates candidate support independently of a zero-exit native command', async (t) => {
  const captureModule = new URL('../examples/candidate-delivery/observe.mjs', import.meta.url).href;
  const command = [
    process.execPath,
    '--input-type=module',
    '-e',
    `
    import {readFile,writeFile} from 'node:fs/promises';
    import {dirname,join} from 'node:path';
    import {capture} from ${JSON.stringify(captureModule)};
    const ctx=JSON.parse(process.env.CLINX_VERIFICATION_TARGET);
    const mode=(await readFile('../capture-mode.txt','utf8')).trim();
    if(mode==='old'){
      const observation=JSON.parse(await readFile(ctx.observationManifest,'utf8'));
      await writeFile(ctx.capture,await readFile(join(dirname(ctx.observationManifest),observation.capture.path)),{flag:'wx'});
    }else if(mode==='malformed')await writeFile(ctx.capture,'{"version":1,"records":[{}]}',{flag:'wx'});
    else if(mode==='capture'){
      const archive=JSON.parse(await readFile(ctx.candidateManifest,'utf8'));
      const entry=archive.input.entries[0].url;
      const records=[];
      for(const route of ['/_runtime','/','/app.mjs','/contract.json','/api/items','/_runtime'])records.push(await capture(new URL(route,entry)));
      await writeFile(ctx.capture,JSON.stringify({version:1,records}),{flag:'wx'});
    }
    // This native command intentionally returns success even for the wrong
    // loaded artifact. The independent core must not promote that result.
    process.stdout.write('native command completed');
  `,
  ];
  const f = await prepared(t, command);
  const run = async (target, mode = 'capture') => {
    await put(join(f.root, 'capture-mode.txt'), mode);
    const result = await verify(await openWorkspace(f.root), 'change', 'local', false, {
      candidate: target,
    });
    assert.equal(result.verdict.checks[0].observation, 'pass');
    return result;
  };
  const matchedA = await run(f.a);
  assert.equal(matchedA.verdict.decision, 'supported');
  assert.equal(matchedA.verdict.checks[0].candidateTarget.relation, 'recorded-match');
  await repairSource(f.source);
  const build = await buildCandidate(f.source, join(f.root, 'builds'));
  await f.harness.select({ webBuild: build, serviceBuild: build });
  const b = await f.record(build, { id: f.a.id, digest: f.a.digest });
  const matchedB = await run(b);
  assert.equal(matchedB.verdict.decision, 'supported');
  assert.equal(matchedB.verdict.checks[0].candidateTarget.relation, 'recorded-match');
  const wrong = await run(f.a);
  assert.equal(wrong.verdict.decision, 'unresolved');
  assert.equal(wrong.verdict.checks[0].candidateTarget.relation, 'mismatch');
  assert.equal(wrong.verdict.runtimeEvidence.observedDecision, 'unresolved');
  const wrongSaved = await receipt(f.root, wrong);
  assert.equal(wrongSaved.value.checks[0].exitCode, 0);
  assert.equal(wrongSaved.value.checks[0].observation, 'pass');
  assert.ok(
    wrongSaved.value.checks[0].artifacts.some((a) => a.path === 'unit.candidate-http.json'),
  );
  const historical = await reconcile(await openWorkspace(f.root), 'change', wrong.receipt, 'local');
  assert.equal(historical.decision, 'unresolved');
  assert.equal(historical.runtimeEvidence.observedDecision, 'unresolved');
  assert.equal(historical.checks[0].candidateTarget.relation, 'mismatch');

  for (const mode of ['old', 'malformed', 'missing']) {
    const result = await run(b, mode);
    assert.equal(result.verdict.decision, 'unresolved', mode);
    assert.equal(result.verdict.checks[0].candidateTarget.relation, 'unknown', mode);
  }
  await f.harness.select({ webBuild: build, serviceBuild: build, restartService: true });
  const restarted = await run(b);
  assert.equal(restarted.verdict.decision, 'unresolved');
  assert.equal(restarted.verdict.checks[0].candidateTarget.relation, 'mismatch');
  assert.match(restarted.verdict.checks[0].candidateTarget.reason, /another runtime instance/);
  const fresh = (
    await saveCandidateObservation(
      f.root,
      'change',
      await observationInput(
        f.root,
        { id: b.id, digest: b.digest },
        await observeCandidate(f.harness.url, build.manifest),
      ),
    )
  ).reference;
  const freshRun = await run({ ...b, observation: fresh });
  assert.equal(freshRun.verdict.decision, 'supported');
  await put(join(f.root, dirname(freshRun.receipt), 'unit.candidate-http.json'), 'damaged');
  const damaged = await reconcile(await openWorkspace(f.root), 'change', freshRun.receipt, 'local');
  assert.equal(damaged.decision, 'unresolved');
  assert.equal(damaged.checks[0].candidateTarget.relation, 'unknown');
});

test('archive damage during a real check preserves execution and refuses current support', async (t) => {
  const command = [
    process.execPath,
    '-e',
    'const fs=require("node:fs"),path=require("node:path");const selected=JSON.parse(process.env.CLINX_VERIFICATION_CANDIDATE);fs.writeFileSync(path.join("..",".clinx","candidate-observations","change",selected.observation.id,"capture.json"),"damaged");process.stdout.write("ran")',
  ];
  const f = await prepared(t, command);
  const run = await verify(await openWorkspace(f.root), 'change', 'local', false, {
    candidate: f.a,
  });
  assert.equal(run.verdict.decision, 'unresolved');
  assert.equal(run.verdict.checks[0].observation, 'pass');
  const saved = await receipt(f.root, run);
  assert.deepEqual(saved.value.candidate, { selection: f.a, archiveState: 'unconfirmed' });
  assert.equal(await readFile(join(f.root, dirname(run.receipt), 'unit.stdout'), 'utf8'), 'ran');
  const old = await reconcile(await openWorkspace(f.root), 'change', run.receipt, 'local');
  assert.equal(old.decision, 'unresolved');
  assert.ok(old.reasons.some((x) => x.includes('archive could not be confirmed')));
  const count = (await readdir(join(f.root, '.clinx/runs'))).length;
  await assert.rejects(
    verify(await openWorkspace(f.root), 'change', 'local', false, { candidate: f.a }),
    /unavailable, changed or belongs/,
  );
  assert.equal((await readdir(join(f.root, '.clinx/runs'))).length, count);
});
