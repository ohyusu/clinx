import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { canonical, sha256 } from '../dist/files.js';
import { hostWorkIndex } from '../dist/host-work.js';
import { investigationSummary } from '../dist/investigation-summary.js';
import { readInvestigation } from '../dist/investigations.js';
import { saveInvestigationDecisions } from '../dist/investigation-decisions.js';
import { startReview } from '../dist/review.js';
import { investigationFixture, archiveInvestigation } from './investigation-fixtures.mjs';
import { json, put } from './helpers.mjs';

async function noExecution(root) {
  await assert.rejects(readFile(join(root, 'unexpected-execution')), { code: 'ENOENT' });
  await assert.rejects(readdir(join(root, '.clinx/runs')), { code: 'ENOENT' });
}
async function newerWork(s, { kind = 'browser', state = 'completed', investigate = false } = {}) {
  const id = randomUUID(),
    folder = kind === 'browser' ? 'browser-host-operations' : 'host-operations',
    directory = join(s.root, '.clinx', folder, 'change', id),
    request = {
      version: 1,
      taskId: 'change',
      createdAt: '2026-01-02T00:00:00Z',
      cwd: s.root,
      input: {
        id,
        session: randomUUID(),
        locale: 'en',
        expectedDigest: s.investigation.digest,
        ...(investigate
          ? { purpose: 'investigate', focus: 'discover', investigation: s.prepared.selection }
          : {}),
        ...(kind === 'browser' ? { nativeDigest: 'b'.repeat(64) } : { host: 'claude' }),
      },
      continuationDigest: 'c'.repeat(64),
      ...(kind === 'browser'
        ? { socket: { path: join(s.root, 'unused.sock'), dev: 1, ino: 1, uid: 501 } }
        : {}),
    };
  await json(join(directory, 'request.json'), request);
  if (state !== 'unknown')
    await json(join(directory, 'result.json'), {
      version: 1,
      taskId: 'change',
      id,
      requestDigest: sha256(canonical(request)),
      finishedAt: '2026-01-02T00:01:00Z',
      state,
      error: null,
      ...(kind === 'browser' ? { turn: 'next-turn' } : { exitCode: 0, signal: null }),
    });
  return { id, directory };
}
async function retime(archived, createdAt = '2026-01-02T00:00:00Z') {
  const file = (name) => join(archived.directory, name),
    request = JSON.parse(await readFile(file('request.json'), 'utf8')),
    result = JSON.parse(await readFile(file('result.json'), 'utf8')),
    output = JSON.parse(await readFile(file('output.json'), 'utf8'));
  request.createdAt = createdAt;
  const requestDigest = sha256(canonical(request));
  output.requestDigest = requestDigest;
  const bytes = JSON.stringify(output) + '\n';
  await json(file('request.json'), request);
  await put(file('output.json'), bytes);
  await json(file('result.json'), { ...result, requestDigest, outputDigest: sha256(bytes) });
}

test('a unique complete latest investigation has a lightweight result link without reading project sources or declaring its findings current', async (t) => {
  const s = await investigationFixture(t),
    archived = await archiveInvestigation(s),
    server = await startReview(s.root);
  t.after(() => server.stop());
  // A full handoff would now fail. Navigation must only need saved local
  // records, not project fingerprints, configuration or cited source bytes.
  await rm(join(s.root, 'clinx.config.json'));
  await rm(join(s.root, 'src'), { recursive: true });
  const summary = await investigationSummary(s.root, 'change');
  assert.equal(summary.state, 'available');
  assert.equal(summary.operation, archived.operation);
  assert.equal(summary.sourceReview, 'not-performed');
  assert.equal(summary.choiceState, 'none');
  assert.equal(summary.questions, 4);
  assert.equal(summary.current, undefined);
  assert.equal(summary.accepted, undefined);
  const url = new URL(server.url),
    endpoint = url.origin + '/tasks/change/api/host-work',
    headers = {
      Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token'),
    };
  assert.equal((await fetch(endpoint)).status, 401);
  assert.equal(
    (await fetch(endpoint, { headers: { ...headers, Origin: 'http://unrelated.invalid' } })).status,
    403,
  );
  const response = await fetch(endpoint, { headers });
  assert.equal(response.status, 200);
  const index = await response.json();
  assert.deepEqual(index.investigationSummary, summary);
  assert.equal(index.records[0].connected, false);
  await noExecution(s.root);
});

test('a report containing only further investigation remains reachable without claiming it is resolved', async (t) => {
  const s = await investigationFixture(t);
  s.report.findings = s.report.findings.map((finding) => ({
    questionIndex: finding.questionIndex,
    classification: 'follow-up',
    answer: 'Continue inspecting the declared integration before choosing a policy.',
    impact: 'The investigation remains incomplete.',
    citations: finding.citations,
  }));
  const archived = await archiveInvestigation(s),
    summary = await investigationSummary(s.root, 'change');
  assert.equal(summary.state, 'available');
  assert.equal(summary.operation, archived.operation);
  assert.equal(summary.choiceState, 'none');
  assert.equal(summary.resolved, undefined);
  await noExecution(s.root);
});

test('any newer ordinary, failed, unknown or terminal work supersedes a successful old investigation without falling back', async (t) => {
  for (const variant of [
    { state: 'completed' },
    { state: 'failed' },
    { state: 'unknown' },
    { kind: 'terminal', state: 'exited' },
    { state: 'failed', investigate: true },
    { state: 'unknown', investigate: true },
  ]) {
    const s = await investigationFixture(t);
    await archiveInvestigation(s);
    await newerWork(s, variant);
    const summary = await investigationSummary(s.root, 'change');
    assert.equal(summary.state, variant.investigate ? 'unavailable' : 'none');
    assert.equal(summary.operation, undefined);
    await noExecution(s.root);
  }
});

test('same-instant operations, incomplete indexes and unreadable metadata never select an investigation by directory order or UUID', async (t) => {
  const s = await investigationFixture(t),
    first = await archiveInvestigation(s),
    second = await archiveInvestigation(s);
  // Different timestamp strings describe exactly the same instant.
  await retime(second, '2026-01-01T00:00:00.000Z');
  assert.equal((await investigationSummary(s.root, 'change')).state, 'unavailable');
  await rm(second.directory, { recursive: true });
  const index = await hostWorkIndex(s.root, 'change');
  assert.equal(index.records[0].id, first.operation);
  assert.equal(
    (await investigationSummary(s.root, 'change', { ...index, truncated: true })).state,
    'unavailable',
  );
  await put(
    join(s.root, '.clinx/browser-host-operations/change', randomUUID(), 'request.json'),
    '{',
  );
  const broken = await investigationSummary(s.root, 'change');
  assert.equal(broken.state, 'unavailable');
  assert.equal(broken.operation, undefined);
  await noExecution(s.root);
});

test('a newer damaged, partial or multiple-final investigation never substitutes an older complete reply', async (t) => {
  for (const output of [
    { incomplete: true },
    { messages: [{ id: 'partial', phase: 'final_answer', truncated: true, text: '{}' }] },
    {
      messages: ['first', 'second'].map((id) => ({
        id,
        phase: 'final_answer',
        truncated: false,
        text: '{}',
      })),
    },
    { messages: [{ id: 'broken', phase: 'final_answer', truncated: false, text: '{broken' }] },
  ]) {
    const s = await investigationFixture(t);
    await archiveInvestigation(s);
    const latest = await archiveInvestigation(s, { output });
    await retime(latest);
    const summary = await investigationSummary(s.root, 'change');
    assert.equal(summary.state, 'unavailable');
    assert.equal(summary.operation, undefined);
    await noExecution(s.root);
  }
});

test('a new operation during archive reading invalidates the summary instead of restoring a stale next step', async (t) => {
  const s = await investigationFixture(t),
    archived = await archiveInvestigation(s),
    before = await hostWorkIndex(s.root, 'change'),
    open = fs.open;
  let injected = false;
  fs.open = async (...args) => {
    if (!injected && String(args[0]).endsWith('/' + archived.operation + '/request.json')) {
      injected = true;
      await newerWork(s);
    }
    return open(...args);
  };
  syncBuiltinESMExports();
  let summary;
  try {
    summary = await investigationSummary(s.root, 'change', before);
  } finally {
    fs.open = open;
    syncBuiltinESMExports();
  }
  assert.equal(injected, true);
  assert.equal(summary.state, 'unavailable');
  assert.match(summary.issue, /changed during/);
  assert.equal(summary.operation, undefined);
  await noExecution(s.root);
});

test('explicitly recorded choices make the report historical navigation rather than a permanent next-step blocker', async (t) => {
  const s = await investigationFixture(t),
    archived = await archiveInvestigation(s),
    report = await readInvestigation(s.root, 'change', archived.operation);
  await saveInvestigationDecisions(s.root, 'change', archived.operation, {
    expectedReportDigest: report.reportDigest,
    expectedConfigDigest: report.configDigest,
    expectedContractDigest: report.contractDigest,
    choices: [{ questionIndex: 2, option: 'reset' }],
  });
  const before = await readFile(join(s.root, 'clinx/tasks/change/contract.json')),
    summary = await investigationSummary(s.root, 'change');
  assert.equal(summary.state, 'available');
  assert.equal(summary.choiceState, 'recorded');
  assert.equal(summary.sourceReview, 'not-performed');
  assert.deepEqual(await readFile(join(s.root, 'clinx/tasks/change/contract.json')), before);
  await noExecution(s.root);
});
