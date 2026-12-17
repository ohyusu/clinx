import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile, readdir, rm, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, contract, json, put, xml } from './helpers.mjs';
import { reviewResults } from '../dist/review-results.js';
import { reviewExecutions } from '../dist/review-execution.js';
import { reviewHostTurns, inspectHostInputs } from '../dist/review-host-turns.js';
import { taskHandoff } from '../dist/task-handoff.js';
import { previewBoundChecks } from '../dist/verify.js';
import { canonical, sha256 } from '../dist/files.js';
import { openWorkspace, digestDefinition } from '../dist/workspace.js';
import { receiptSchema } from '../dist/schema.js';
import { addEvidence } from '../dist/evidence.js';
import { addFeedback, updateFeedback } from '../dist/feedback.js';
import { evidenceIndex } from '../dist/evidence-store.js';

const session = '12345678-1234-4234-8234-123456789abc';
const scenario = (id = 'reading') => ({
  id,
  title: `Original ${id} scenario`,
  surfaces: ['web'],
  entry: 'Original reading list',
  preconditions: [],
  steps: ['Read saved items'],
  expected: ['All saved items are visible'],
  recovery: 'Close the isolated view',
  obligations: ['business'],
});
async function setup() {
  const root = await fixture((config) => {
    config.checks[0].command = [
      process.execPath,
      '-e',
      "require('fs').writeFileSync('forbidden-execution.txt','must not run')",
    ];
  });
  const task = {
    ...contract(),
    scenarios: [scenario(), scenario('alternate')],
    obligations: [
      ...contract().obligations,
      {
        id: 'business',
        description: 'The saved list is visible to its intended reader',
        claims: ['local'],
        external: 'Observe the actual consumer view',
      },
    ],
  };
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  return { root, task };
}
// Original, hand-authored historical facts. No project command is executed by
// fixture creation or result review, even when a recorded outcome says pass.
async function savedCheck(
  root,
  { scenario: scenarioId, outcome = 'pass', finishedAt = '2026-01-01T00:01:00Z' } = {},
) {
  const preview = await previewBoundChecks(
      await openWorkspace(root),
      'change',
      'local',
      scenarioId,
    ),
    id = randomUUID(),
    runId = randomUUID(),
    path = `.clinx/runs/${runId}/receipt.json`,
    definition = { sources: preview.plan.sources, checks: preview.plan.checks },
    stdout =
      outcome === 'pass'
        ? xml
        : '<testsuite tests="1" failures="1"><testcase classname="C" name="works"><failure>Original failure</failure></testcase></testsuite>';
  await put(join(root, '.clinx/runs', runId, 'unit.stdout'), stdout);
  await put(join(root, '.clinx/runs', runId, 'unit.stderr'), '');
  const receipt = receiptSchema.parse({
    version: 2,
    protocolVersion: 2,
    clinxVersion: 'test-fixture',
    runId,
    startedAt: '2026-01-01T00:00:00Z',
    finishedAt,
    trust: 'local-execution-not-attested',
    definitionDigest: digestDefinition(definition),
    definition,
    taskDigest: preview.taskDigest,
    claim: 'local',
    runtime: { node: 'fixture', platform: 'fixture', arch: 'fixture' },
    sources: preview.sources.map(({ id, digest, files }) => ({
      id,
      before: digest,
      after: digest,
      files,
    })),
    checks: [
      {
        id: 'unit',
        execution: 'completed',
        exitCode: 0,
        signal: null,
        durationMs: 1,
        observation: outcome,
        reason: 'Original archived test fixture',
        outputTruncated: false,
        summary: {
          total: 1,
          passed: outcome === 'pass' ? 1 : 0,
          failed: outcome === 'fail' ? 1 : 0,
          skipped: 0,
        },
        artifacts: [
          { path: 'unit.stdout', sha256: sha256(stdout) },
          { path: 'unit.stderr', sha256: sha256('') },
        ],
      },
    ],
  });
  await json(join(root, path), receipt);
  const request = {
    version: 1,
    taskId: 'change',
    input: {
      id,
      claim: 'local',
      expectedDigest: preview.digest,
      allowExternal: false,
      ...(scenarioId ? { scenario: scenarioId } : {}),
    },
    runId,
    createdAt: '2026-01-01T00:00:00Z',
    taskDigest: preview.taskDigest,
    definition,
    directories: preview.directories,
    ...(preview.plan.selectedScenario
      ? { scenario: preview.plan.selectedScenario.declaration }
      : {}),
  };
  const directory = join(root, '.clinx/review-operations/change', id);
  await json(join(directory, 'request.json'), request);
  await json(join(directory, 'result.json'), {
    version: 1,
    taskId: 'change',
    id,
    finishedAt,
    state: 'finished',
    error: null,
  });
  return { id, path, receipt, request, directory };
}
async function savedWork(root, scenarioId) {
  const id = randomUUID(),
    directory = join(root, '.clinx/browser-host-operations/change', id),
    continuation = 'Original, explicitly saved AI task context';
  const request = {
    version: 1,
    taskId: 'change',
    input: {
      id,
      session,
      locale: 'en',
      expectedDigest: 'a'.repeat(64),
      nativeDigest: 'b'.repeat(64),
      ...(scenarioId ? { scenario: scenarioId } : {}),
    },
    createdAt: '2026-01-01T00:00:00Z',
    cwd: root,
    continuationDigest: sha256(continuation),
    socket: { path: '/private/original-fixture.sock', dev: 1, ino: 1, uid: 501 },
  };
  await json(join(directory, 'request.json'), request);
  await put(join(directory, 'continuation.md'), continuation);
  await json(join(directory, 'result.json'), {
    version: 1,
    id,
    taskId: 'change',
    requestDigest: sha256(canonical(request)),
    finishedAt: '2026-01-01T00:01:00Z',
    state: 'completed',
    turn: 'turn-1',
    error: null,
  });
  return { id, directory, request };
}

async function savedObservation(root) {
  await put(join(root, 'capture.txt'), 'Original observation bytes');
  return addEvidence(await openWorkspace(root), 'change', {
    scenario: 'reading',
    obligations: ['business'],
    observedAt: '2026-01-01T00:00:00Z',
    observer: 'Fixture observer',
    method: 'manual',
    target: { identity: 'Original fixture view', revision: 'v1' },
    outcome: 'inconclusive',
    summary: 'Original recorded observation',
    artifacts: [{ path: 'capture.txt', description: 'Original fixture attachment' }],
  });
}

const feedbackReport = () => ({
  id: 'reported-problem',
  title: 'Original consumer problem',
  scenario: 'reading',
  reportedAt: '2026-01-01T00:00:00Z',
  reporter: 'Fixture reporter',
  target: { identity: 'Original fixture view', revision: 'v1' },
  expected: 'Expected list',
  actual: 'A missing item',
  steps: ['Open the list'],
  references: [],
});

test('observation discovery identifies exact metadata bytes without inspecting archived artifacts', async () => {
  const { root } = await setup(),
    saved = await savedObservation(root),
    path = join(root, saved.path),
    bytes = await readFile(path);
  const before = await evidenceIndex(root, 'change');
  assert.equal(before.records[0].recordSha256, sha256(bytes));
  await put(path, bytes.toString('utf8') + '\n');
  const after = await evidenceIndex(root, 'change');
  assert.deepEqual(after.records[0].observation, before.records[0].observation);
  assert.notEqual(after.records[0].recordSha256, before.records[0].recordSha256);
  assert.equal(after.integrity, 'not-checked');
  assert.equal(after.localBinding, 'not-checked');
});

test('result aggregation rejects observations and feedback changed after their bounded index read', async () => {
  for (const change of [
    'observation-added',
    'observation-bytes',
    'observation-removed',
    'feedback-added',
    'feedback-updated',
    'feedback-removed',
  ]) {
    const { root } = await setup(),
      observed = await savedObservation(root);
    await addFeedback(root, 'change', feedbackReport());
    const work = await savedWork(root, 'reading'),
      bridge = await reviewHostTurns(root);
    let calls = 0;
    await assert.rejects(
      reviewResults(
        root,
        'change',
        { work: work.id },
        {
          hostTurns: {
            async inspect(taskId, id) {
              if (++calls === 2) {
                if (change === 'observation-added') await savedObservation(root);
                if (change === 'observation-bytes') {
                  const path = join(root, observed.path);
                  await put(path, (await readFile(path, 'utf8')) + '\n');
                }
                if (change === 'observation-removed') await rm(join(root, observed.path));
                if (change === 'feedback-added')
                  await addFeedback(root, 'change', { ...feedbackReport(), id: 'another-problem' });
                if (change === 'feedback-updated')
                  await updateFeedback(root, 'change', 'reported-problem', {
                    expectedSequence: 1,
                    state: 'investigating',
                    actor: 'Fixture reviewer',
                    summary: 'Current investigation',
                    next: 'Reproduce the missing item',
                    references: [],
                  });
                if (change === 'feedback-removed')
                  await rm(join(root, '.clinx/feedback/change/reported-problem/00000001.json'));
              }
              return bridge.inspect(taskId, id);
            },
          },
        },
      ),
      /Observation or feedback records changed during result review/,
      change,
    );
    assert.equal((await readdir(root)).includes('forbidden-execution.txt'), false, change);
  }
});

test('result review lists available receipts but never selects latest or executes commands', async () => {
  const { root } = await setup(),
    older = await savedCheck(root),
    newer = await savedCheck(root, { outcome: 'fail', finishedAt: '2026-01-02T00:01:00Z' });
  const value = await reviewResults(root, 'change');
  assert.equal(value.executed, false);
  assert.equal(value.selection.receipt, null);
  assert.equal(value.selection.claimSource, 'task-default');
  assert.equal(value.delivery.receipt.state, 'not-selected');
  assert.equal(value.delivery.receipt.verdict, null);
  assert.equal(value.receiptDetails, null);
  assert.deepEqual(
    new Set(value.receipts.records.map((record) => record.path)),
    new Set([older.path, newer.path]),
  );
  assert.ok(value.requirements.every((row) => row.disposition === 'not-assessed'));
  assert.equal((await readdir(root)).includes('forbidden-execution.txt'), false);
});

test('AI work remains separate from receipts and its original scenario is not invented', async () => {
  const { root } = await setup();
  await savedCheck(root);
  const work = await savedWork(root, 'reading');
  const value = await reviewResults(root, 'change', { work: work.id });
  assert.equal(value.work.state, 'completed');
  assert.equal(value.selection.receipt, null);
  assert.equal(value.delivery.receipt.verdict, null);
  assert.equal(value.execution, null);
  assert.equal(value.selection.scenario, 'reading');
  assert.equal(value.selection.scenarioSource, 'work');
  assert.deepEqual(value.historicalScenario, {
    source: 'work',
    id: 'reading',
    declaration: null,
    current: 'not-recorded',
  });
  assert.equal(value.receipts.records.length, 1);
});

test('explicit execution binds its original claim and full receipt while scenario focus never promotes business acceptance', async () => {
  const { root } = await setup(),
    execution = await savedCheck(root, { scenario: 'reading' });
  const value = await reviewResults(root, 'change', {
    execution: execution.id,
    scenario: 'alternate',
  });
  assert.equal(value.execution.state, 'finished');
  assert.equal(value.selection.receipt, execution.path);
  assert.equal(value.selection.claimSource, 'execution');
  assert.equal(value.selection.scenario, 'alternate');
  assert.equal(value.selection.scenarioSource, 'explicit');
  assert.equal(value.historicalScenario.current, 'same');
  assert.equal(value.historicalScenario.id, 'reading');
  assert.equal(value.receiptDetails.basis.operation, execution.id);
  assert.equal(value.receiptDetails.checks[0].summary.passed, 1);
  assert.equal(value.delivery.receipt.verdict.applicability, 'current');
  assert.equal(value.requirements.find((row) => row.id === 'behavior').disposition, 'satisfied');
  assert.equal(value.requirements.find((row) => row.id === 'business').disposition, 'unresolved');
  assert.equal(
    value.scenarios.groups.find((group) => group.scenario.id === 'alternate').linked.length,
    0,
  );
});

test('CLI receipt needs an explicit claim and exposes bound recorded details without an invented operation', async () => {
  const { root } = await setup(),
    saved = await savedCheck(root);
  const value = await reviewResults(root, 'change', { receipt: saved.path, claim: 'local' });
  assert.equal(value.selection.execution, null);
  assert.equal(value.execution, null);
  assert.equal(value.selection.claimSource, 'explicit');
  assert.equal(value.receiptDetails.basis, undefined);
  assert.equal(value.receiptDetails.checks[0].artifacts.length, 2);
  assert.equal(value.delivery.receipt.state, 'evaluated');
  await assert.rejects(reviewResults(root, 'change', { receipt: saved.path }), /claim explicitly/);
  for (const input of [
    { execution: saved.id, claim: 'local' },
    { execution: saved.id, receipt: saved.path },
    { work: '../escape' },
    { execution: 'not-a-uuid' },
    { scenario: '../escape' },
    { receipt: '../../receipt.json', claim: 'local' },
    { unexpected: true },
  ])
    await assert.rejects(reviewResults(root, 'change', input));
});

test('mismatched execution definitions and cross-task requests cannot lend a receipt an acceptance verdict', async () => {
  const { root } = await setup(),
    saved = await savedCheck(root);
  const changed = structuredClone(saved.request);
  changed.definition.checks[0].command = ['unrelated-check'];
  await json(join(saved.directory, 'request.json'), changed);
  let value = await reviewResults(root, 'change', { execution: saved.id });
  assert.equal(value.execution.state, 'finished');
  assert.equal(value.execution.receiptAvailable, false);
  assert.equal(value.execution.checks, null);
  assert.equal(value.receiptDetails, null);
  assert.equal(value.delivery.receipt.verdict, null);
  assert.ok(value.issues.some((entry) => entry.scope === 'receipt'));
  await json(join(saved.directory, 'request.json'), { ...saved.request, taskId: 'other' });
  value = await reviewResults(root, 'change', { execution: saved.id });
  assert.equal(value.execution, null);
  assert.equal(value.selection.receipt, null);
  assert.equal(value.delivery.receipt.verdict, null);
  assert.ok(value.issues.some((entry) => entry.scope === 'execution'));
});

test('source and scenario changes preserve historical declarations without current evidence claims', async () => {
  const { root, task } = await setup(),
    saved = await savedCheck(root, { scenario: 'reading' });
  await put(join(root, 'src/input.txt'), 'Changed current source');
  let value = await reviewResults(root, 'change', { execution: saved.id });
  assert.equal(value.delivery.receipt.verdict.applicability, 'stale');
  assert.equal(value.requirements.find((row) => row.id === 'behavior').disposition, 'unresolved');
  task.scenarios[0].expected = ['A revised behavior'];
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  value = await reviewResults(root, 'change', { execution: saved.id });
  assert.equal(value.historicalScenario.current, 'changed');
  assert.deepEqual(value.historicalScenario.declaration.expected, ['All saved items are visible']);
  assert.deepEqual(value.scenarios.groups[0].scenario.expected, ['A revised behavior']);
  task.scenarios = task.scenarios.slice(1);
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  value = await reviewResults(root, 'change', { execution: saved.id });
  assert.equal(value.historicalScenario.current, 'missing');
  assert.equal(value.selection.scenario, 'reading');
  assert.equal(
    value.scenarios.groups.some((group) => group.scenario.id === 'reading'),
    false,
  );
});

test('removed historical claims keep check facts while the current task remains unassessed', async () => {
  const { root, task } = await setup(),
    saved = await savedCheck(root);
  task.claims = ['revised'];
  task.defaultClaim = 'revised';
  for (const condition of task.obligations) condition.claims = ['revised'];
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  const value = await reviewResults(root, 'change', { execution: saved.id });
  assert.equal(value.selection.claim, 'local');
  assert.equal(value.delivery.claim, 'local');
  assert.equal(value.delivery.receipt.verdict, null);
  assert.equal(value.receiptDetails.claim, 'local');
  assert.equal(value.receiptDetails.basis.currentTask, 'changed');
  assert.ok(value.requirements.every((row) => row.disposition === 'not-assessed'));
  assert.ok(value.issues.some((entry) => entry.scope === 'selection'));
});

test('scenario associations preserve all observer outcomes and recorded feedback without verification promotion', async () => {
  const { root, task } = await setup(),
    workspace = await openWorkspace(root);
  await put(join(root, 'capture.txt'), 'Original observation bytes');
  const observation = {
    obligations: ['business'],
    observedAt: '2026-01-01T00:00:00Z',
    observer: 'Fixture observer',
    method: 'manual',
    target: { identity: 'Original fixture view', revision: 'v1' },
    outcome: 'inconclusive',
    summary: 'Original recorded observation',
    artifacts: [{ path: 'capture.txt', description: 'Original fixture attachment' }],
  };
  const pass = await addEvidence(workspace, 'change', {
      ...observation,
      scenario: 'reading',
      outcome: 'pass',
    }),
    fail = await addEvidence(workspace, 'change', {
      ...observation,
      scenario: 'reading',
      outcome: 'fail',
    }),
    candidate = await addEvidence(workspace, 'change', observation);
  await addFeedback(root, 'change', {
    id: 'reported-problem',
    title: 'Original <script>literal</script>',
    scenario: 'reading',
    reportedAt: '2026-01-01T00:00:00Z',
    reporter: 'Fixture reporter',
    target: observation.target,
    expected: 'Expected list',
    actual: 'A missing item',
    steps: ['Open the list'],
    references: [],
  });
  let value = await reviewResults(root, 'change');
  const group = value.scenarios.groups[0];
  assert.deepEqual(new Set(group.linked), new Set([pass.record.id, fail.record.id]));
  assert.deepEqual(group.candidates, [candidate.record.id]);
  assert.equal(value.delivery.evidence.integrity, 'not-checked');
  assert.equal(value.delivery.evidence.localBinding, 'not-checked');
  assert.equal(value.delivery.feedback.integrity, 'not-checked');
  assert.equal(value.delivery.receipt.verdict, null);
  assert.deepEqual(value.scenarioFeedback.groups[0].linked, ['reported-problem']);
  task.scenarios = task.scenarios.slice(1);
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  value = await reviewResults(root, 'change');
  assert.deepEqual(
    new Set(value.scenarios.formerScenarios),
    new Set([pass.record.id, fail.record.id]),
  );
  assert.deepEqual(value.scenarioFeedback.formerScenarios, ['reported-problem']);
});

test('a missing AI archive is isolated from a valid explicitly selected check result', async () => {
  const { root } = await setup(),
    saved = await savedCheck(root);
  const value = await reviewResults(root, 'change', { execution: saved.id, work: randomUUID() });
  assert.equal(value.work, null);
  assert.equal(value.execution.state, 'finished');
  assert.equal(value.delivery.receipt.verdict.applicability, 'current');
  assert.ok(value.issues.some((entry) => entry.scope === 'work'));
});

test('selected receipt and request changes during aggregation clear acceptance instead of mixing revisions', async () => {
  for (const change of ['receipt', 'request', 'source']) {
    const { root } = await setup(),
      saved = await savedCheck(root),
      manager = reviewExecutions(root);
    let calls = 0;
    const value = await reviewResults(
      root,
      'change',
      { execution: saved.id },
      {
        executions: {
          async inspect(task, id) {
            calls++;
            if (calls === 2) {
              if (change === 'receipt')
                await put(
                  join(root, saved.path),
                  (await readFile(join(root, saved.path), 'utf8')) + '\n',
                );
              if (change === 'request')
                await json(join(saved.directory, 'request.json'), {
                  ...saved.request,
                  createdAt: '2026-01-02T00:00:00Z',
                });
              if (change === 'source')
                await put(join(root, 'src/input.txt'), 'Changed during result review');
            }
            return manager.inspect(task, id);
          },
        },
      },
    );
    assert.equal(value.delivery.receipt.verdict, null, change);
    assert.ok(
      value.issues.some((entry) => ['receipt', 'execution'].includes(entry.scope)),
      change,
    );
    assert.ok(
      value.requirements.every((row) => row.disposition === 'not-assessed'),
      change,
    );
  }
});

test('actual HTTP checks remain historical on review and mixed evidence cannot bypass concurrent source drift', async (t) => {
  let healthy = true;
  let requests = 0;
  const server = createServer((_request, response) => {
    requests++;
    response.writeHead(healthy ? 200 : 503);
    response.end(healthy ? 'ready' : 'unavailable');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const url = 'http://127.0.0.1:' + server.address().port;
  const root = await fixture((config) => {
    config.checks[0].command = [
      process.execPath,
      '-e',
      'if(require("fs").readFileSync("src/input.txt","utf8")!=="baseline")process.exit(1)',
    ];
    config.checks[0].result = { format: 'exit-code' };
    config.checks.push({
      id: 'runtime',
      source: 'main',
      description: 'Actual HTTP readiness observation',
      command: [
        process.execPath,
        '--input-type=module',
        '-e',
        'const r=await fetch(process.argv[1]);if(!r.ok||await r.text()!=="ready")process.exitCode=1',
        url,
      ],
      result: { format: 'exit-code' },
      reuse: 'run-only',
    });
  });
  const task = contract();
  task.obligations.push({
    id: 'service',
    description: 'Current service is ready',
    claims: ['local'],
    checks: ['runtime'],
  });
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  const manager = reviewExecutions(root);
  t.after(() => manager.stop());
  async function run() {
    const preview = await previewBoundChecks(await openWorkspace(root), 'change');
    const input = {
      id: randomUUID(),
      claim: 'local',
      expectedDigest: preview.digest,
      allowExternal: false,
    };
    await manager.start('change', input);
    const result = await manager.wait('change', input.id);
    assert.equal(result.state, 'finished');
    assert.equal(result.receiptAvailable, true);
    return input.id;
  }
  const first = await run();
  const original = await reviewResults(root, 'change', { execution: first });
  assert.equal(requests, 1);
  assert.equal(original.delivery.receipt.verdict.applicability, 'unknown');
  assert.equal(original.requirements[0].disposition, 'satisfied');
  assert.equal(original.requirements[0].historicalRuntime, undefined);
  assert.equal(original.requirements[1].disposition, 'unresolved');
  assert.equal(original.requirements[1].historicalRuntime, true);
  assert.equal(
    original.delivery.receipt.verdict.checks.find((check) => check.id === 'runtime').observation,
    'pass',
  );
  healthy = false;
  const historical = await reviewResults(root, 'change', { execution: first });
  assert.equal(requests, 1, 'read-only review must not repeat the HTTP request');
  assert.equal(historical.requirements[1].historicalRuntime, true);
  const second = await run();
  const failed = await reviewResults(root, 'change', { execution: second });
  assert.equal(requests, 2);
  assert.equal(
    failed.delivery.receipt.verdict.checks.find((check) => check.id === 'runtime').observation,
    'fail',
  );
  let calls = 0;
  const drifted = await reviewResults(
    root,
    'change',
    { execution: first },
    {
      executions: {
        async inspect(taskId, id) {
          if (++calls === 2)
            await put(join(root, 'src/input.txt'), 'Changed during mixed result review');
          return manager.inspect(taskId, id);
        },
      },
    },
  );
  assert.equal(drifted.delivery.receipt.verdict, null);
  assert.ok(drifted.requirements.every((row) => row.disposition === 'not-assessed'));
  assert.ok(drifted.issues.some((entry) => entry.scope === 'receipt'));
  assert.equal(requests, 2);
});

test('concurrent task or referenced-context revisions reject the aggregate and work-only corruption stays isolated', async () => {
  for (const change of ['task', 'context']) {
    const { root, task } = await setup();
    if (change === 'context') {
      task.context = [{ path: 'requirement.md', why: 'Original requirement reference' }];
      await put(join(root, 'requirement.md'), 'Original requirement');
      await json(join(root, 'clinx/tasks/change/contract.json'), task);
    }
    const work = await savedWork(root),
      bridge = await reviewHostTurns(root);
    let calls = 0;
    await assert.rejects(
      reviewResults(
        root,
        'change',
        { work: work.id },
        {
          hostTurns: {
            async inspect(taskId, id) {
              calls++;
              if (calls === 2) {
                if (change === 'task')
                  await json(join(root, 'clinx/tasks/change/contract.json'), {
                    ...task,
                    title: 'Changed requirement',
                  });
                else await put(join(root, 'requirement.md'), 'Changed reference');
              }
              return bridge.inspect(taskId, id);
            },
          },
        },
      ),
      /changed during result review/,
    );
  }
  const { root } = await setup(),
    work = await savedWork(root),
    bridge = await reviewHostTurns(root);
  let calls = 0;
  const value = await reviewResults(
    root,
    'change',
    { work: work.id },
    {
      hostTurns: {
        async inspect(taskId, id) {
          if (++calls === 2) await rm(join(work.directory, 'request.json'));
          return bridge.inspect(taskId, id);
        },
      },
    },
  );
  assert.equal(value.work, null);
  assert.equal(value.scenarios.groups.length, 2);
  assert.ok(value.issues.some((entry) => entry.scope === 'work'));
});

async function inputComparisonFixture(t) {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const initial = await taskHandoff(root, 'change', { locale: 'en' }),
    work = await savedWork(root);
  work.request.input.expectedDigest = initial.digest;
  await json(join(work.directory, 'request.json'), work.request);
  const result = JSON.parse(await readFile(join(work.directory, 'result.json'), 'utf8'));
  result.requestDigest = sha256(canonical(work.request));
  await json(join(work.directory, 'result.json'), result);
  return { root, work, result };
}

test('explicit host input comparison distinguishes submission context from code acceptance without writes', async (t) => {
  const { root, work } = await inputComparisonFixture(t);
  const files = await readdir(work.directory);
  const same = await inspectHostInputs(root, 'change', work.id);
  assert.equal(same.state, 'same');
  assert.equal(same.baseline, 'before-submission');
  assert.equal(same.directory, 'same');
  assert.equal(same.executed, false);
  assert.deepEqual(same.request, work.request);
  await put(join(root, 'src/input.txt'), 'Original changed input');
  const changed = await inspectHostInputs(root, 'change', work.id);
  assert.equal(changed.state, 'changed');
  assert.equal(changed.directory, 'same');
  assert.notEqual(changed.currentDigest, same.currentDigest);
  assert.deepEqual(await readdir(work.directory), files);
  assert.equal(changed.accepted, undefined);
});

test('missing inputs and changed continuation never appear as a successful comparison', async (t) => {
  const { root, work } = await inputComparisonFixture(t);
  await rm(join(root, 'src'), { recursive: true });
  const missing = await inspectHostInputs(root, 'change', work.id);
  assert.equal(missing.state, 'unavailable');
  assert.ok(missing.issue);
  assert.equal(missing.currentDirectory, null);
  await put(join(root, 'src/input.txt'), 'baseline');
  await put(join(work.directory, 'continuation.md'), 'Changed original context');
  const changed = await inspectHostInputs(root, 'change', work.id);
  assert.equal(changed.state, 'unavailable');
  assert.match(changed.issue, /Continuation content changed/);
  assert.equal(
    JSON.parse(await readFile(join(work.directory, 'result.json'), 'utf8')).state,
    'completed',
  );
});

test('source relocation is visible separately from the submitted context digest', async (t) => {
  const root = await fixture((config) => {
    config.sources = [{ id: 'main', path: 'project-a', inputs: ['input.txt'] }];
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  await put(join(root, 'project-a/input.txt'), 'same bytes');
  const initial = await taskHandoff(root, 'change', { locale: 'en' }),
    work = await savedWork(root);
  work.request.input.source = 'main';
  work.request.input.expectedDigest = initial.digest;
  work.request.cwd = join(root, 'project-a');
  await json(join(work.directory, 'request.json'), work.request);
  const result = JSON.parse(await readFile(join(work.directory, 'result.json'), 'utf8'));
  result.requestDigest = sha256(canonical(work.request));
  await json(join(work.directory, 'result.json'), result);
  assert.equal((await inspectHostInputs(root, 'change', work.id)).directory, 'same');
  const config = JSON.parse(await readFile(join(root, 'clinx.config.json'), 'utf8'));
  config.sources[0].path = 'project-b';
  await json(join(root, 'clinx.config.json'), config);
  await put(join(root, 'project-b/input.txt'), 'same bytes');
  const relocated = await inspectHostInputs(root, 'change', work.id);
  assert.equal(relocated.directory, 'changed');
  assert.equal(relocated.currentDirectory, await realpath(join(root, 'project-b')));
  assert.equal(relocated.state, 'changed');
});
