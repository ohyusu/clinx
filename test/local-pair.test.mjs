import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { root } from './helpers.mjs';
import { codexArgs, summarizeExecution, verifyCandidate } from '../evals/run-codex-pair.mjs';
import { snapshotFiles } from '../evals/pair-materials.mjs';

const trace = (...events) => events.map((event) => JSON.stringify(event)).join('\n') + '\n';
const thread = { type: 'thread.started', thread_id: 'independent' };
const start = { type: 'turn.started' };
const finish = { type: 'turn.completed', usage: { input_tokens: 42, output_tokens: 9 } };
const execution = { code: 0, signal: null, timedOut: false, traceLimit: false, launchError: null };

test('local pilot distinguishes a completed turn from acceptance and rejects incomplete evidence', () => {
  assert.deepEqual(codexArgs('explicit-model', '/prepared workspace').slice(0, 3), [
    '-a',
    'never',
    'exec',
  ]);
  const valid = trace(
    thread,
    start,
    { type: 'item.completed', item: { type: 'command_execution' } },
    finish,
  );
  const summary = summarizeExecution(valid, execution);
  assert.equal(summary.state, 'turn-completed');
  assert.equal(summary.inputTokens, 42);
  assert.equal(summary.outputTokens, 9);
  assert.equal(summary.cachedInputTokens, null);
  assert.equal(summary.completedCommands, 1);
  for (const field of ['cost', 'hiddenAcceptance', 'originalTests', 'scopeViolations'])
    assert.equal(summary[field], null);
  for (const [events, info, expected] of [
    ['', { ...execution, code: 2 }, 'launch-failed'],
    ['', execution, 'incomplete'],
    [trace(thread, start), execution, 'incomplete'],
    [trace(start, thread, finish), execution, 'incomplete'],
    [trace(thread, start, { type: 'turn.failed' }), { ...execution, code: 1 }, 'turn-failed'],
    [trace(thread, start, finish), { ...execution, code: 1 }, 'incomplete'],
    [valid + 'invalid', execution, 'incomplete'],
    [trace(thread, start, finish, finish), execution, 'incomplete'],
    [valid, { ...execution, timedOut: true }, 'timed-out'],
    [valid, { ...execution, traceLimit: true }, 'trace-limit'],
  ]) {
    const actual = summarizeExecution(events, info);
    assert.equal(actual.state, expected);
    assert.equal(actual.hiddenAcceptance, null);
    assert.equal(actual.inputTokens, null);
  }
});

test(
  'paired pilot preserves both independent raw inputs and records host refusal without grading',
  { timeout: 60000 },
  async (t) => {
    if (process.platform === 'win32') return t.skip('The fixture executable uses a POSIX shebang');
    const dir = await mkdtemp(join(tmpdir(), 'clinx-local-pair-test-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const bin = join(dir, 'bin');
    await mkdir(bin);
    const codex = join(bin, 'codex');
    // This is a native event protocol fixture, not a model or agent result.
    await writeFile(
      codex,
      `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('fixture-host 1'); process.exit(0); }
if (args.slice(0, 3).join(' ') !== '-a never exec' || !args.includes('explicit-model')) process.exit(2);
const prompt = fs.readFileSync(0, 'utf8');
const arm = path.basename(path.dirname(process.cwd()));
const log = (event) => console.log(JSON.stringify(event));
log({type:'thread.started',thread_id:arm});
log({type:'turn.started'});
if (arm === 'skill-cli') {
  if (!prompt.includes('../clinx-delivery/SKILL.md') || !prompt.includes('../tools/clinx/bin/clinx.mjs')) process.exit(2);
  log({type:'turn.failed',error:{message:'fixture host unavailable'}});
  process.exitCode = 1;
} else {
  if (prompt.includes('clinx-delivery')) process.exit(2);
  if (process.env.FIXTURE_DRIFT === '1') fs.appendFileSync(path.resolve(process.cwd(), '../../skill-cli/request.md'), '\\nchanged by other arm');
  log({type:'turn.completed',usage:{input_tokens:30,output_tokens:5}});
}
`,
    );
    await chmod(codex, 0o700);
    const output = join(dir, 'pilot with spaces');
    const run = spawnSync(
      process.execPath,
      ['evals/run-codex-pair.mjs', output, 'cold-start', 'explicit-model', '5000'],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 55000,
        env: { ...process.env, PATH: bin + delimiter + process.env.PATH },
      },
    );
    assert.equal(run.status, 1, run.stdout + run.stderr);
    const record = JSON.parse(await readFile(join(output, 'executions.json'), 'utf8'));
    assert.equal(record.acceptance, 'not-evaluated');
    assert.deepEqual(
      record.results.map((r) => [r.arm, r.state]),
      [
        ['baseline', 'turn-completed'],
        ['skill-cli', 'turn-failed'],
      ],
    );
    const protocol = JSON.parse(await readFile(join(output, 'protocol.json'), 'utf8'));
    assert.equal(protocol.requestedModel, 'explicit-model');
    assert.equal(protocol.host, 'fixture-host 1');
    for (const arm of ['baseline', 'skill-cli']) {
      const bytes = await readFile(join(output, arm, 'initial-inputs.json'));
      assert.equal(
        createHash('sha256').update(bytes).digest('hex'),
        protocol.inputManifestSha256[arm],
      );
      assert.deepEqual((await readdir(join(output, arm, 'project'))).sort(), [
        'PRD.md',
        'service',
        'viewer',
      ]);
      const result = JSON.parse(await readFile(join(output, arm, 'execution.json'), 'utf8'));
      assert.equal(result.hiddenAcceptance, null);
      assert.equal(result.scopeViolations, null);
    }
    assert.equal(record.results[0].candidate.state, 'captured');
    assert.equal(record.results[0].candidate.changedFiles, 0);
    assert.equal((await verifyCandidate(join(output, 'baseline'))).state, 'matched');
    await assert.rejects(verifyCandidate(join(output, 'skill-cli')), /No completed turn/);
    const source = join(output, 'baseline', 'project', 'PRD.md');
    const original = await readFile(source);
    await writeFile(source, 'modified after turn');
    await assert.rejects(verifyCandidate(join(output, 'baseline')), /material changed/);
    await writeFile(source, original);
    assert.equal((await verifyCandidate(join(output, 'baseline'))).state, 'matched');
    await symlink(source, join(output, 'baseline', 'project', 'extra-link'));
    await assert.rejects(verifyCandidate(join(output, 'baseline')), /unbound symbolic link/);
    await rm(join(output, 'baseline', 'project', 'extra-link'));
    const driftOutput = join(dir, 'drift');
    const drift = spawnSync(
      process.execPath,
      ['evals/run-codex-pair.mjs', driftOutput, 'cold-start', 'explicit-model', '5000'],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 55000,
        env: { ...process.env, PATH: bin + delimiter + process.env.PATH, FIXTURE_DRIFT: '1' },
      },
    );
    assert.equal(drift.status, 1, drift.stdout + drift.stderr);
    const driftRecord = JSON.parse(await readFile(join(driftOutput, 'executions.json'), 'utf8'));
    assert.deepEqual(
      driftRecord.results.map((r) => r.state),
      ['turn-completed', 'input-drift'],
    );
    assert.equal(driftRecord.results[1].candidate.state, 'not-captured');
    assert.equal(driftRecord.results[1].inputTokens, null);
    assert.ok(!(await readdir(join(driftOutput, 'skill-cli'))).includes('agent.jsonl'));
    const retry = spawnSync(
      process.execPath,
      ['evals/run-codex-pair.mjs', output, 'cold-start', 'explicit-model'],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 10000,
        env: { ...process.env, PATH: bin + delimiter + process.env.PATH },
      },
    );
    assert.equal(retry.status, 3);
    assert.deepEqual(JSON.parse(await readFile(join(output, 'executions.json'), 'utf8')), record);
  },
);
test('candidate capture refuses linked roots, special files and oversized material', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'clinx-material-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const project = join(dir, 'project');
  await mkdir(project);
  await writeFile(join(project, 'ok.txt'), 'original');
  const hashes = await snapshotFiles(project);
  assert.equal(typeof hashes['ok.txt'], 'string');
  if (process.platform !== 'win32') {
    await symlink(project, join(dir, 'linked'));
    await assert.rejects(snapshotFiles(join(dir, 'linked')), /real material directory/);
    const fifo = join(project, 'pipe');
    assert.equal(spawnSync('mkfifo', [fifo]).status, 0);
    await assert.rejects(snapshotFiles(project), /Unsupported material entry/);
    await rm(fifo);
  }
  await writeFile(join(project, 'too-big'), Buffer.alloc(32 * 1024 * 1024 + 1));
  await assert.rejects(snapshotFiles(project), /oversized material/);
});
