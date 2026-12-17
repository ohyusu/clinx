import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { readFile, readdir } from 'node:fs/promises';
import { startReview } from '../dist/review.js';
import { readInvestigation } from '../dist/investigations.js';
import {
  reviewInvestigation,
  saveInvestigationDecisions,
} from '../dist/investigation-decisions.js';
import { taskHandoff } from '../dist/task-handoff.js';
import { json, put } from './helpers.mjs';
import { investigationFixture, archiveInvestigation } from './investigation-fixtures.mjs';

const decisionInput = (report, choices = [{ questionIndex: 2, option: 'reset' }]) => ({
  expectedReportDigest: report.reportDigest,
  expectedConfigDigest: report.configDigest,
  expectedContractDigest: report.contractDigest,
  choices,
});
async function serve(t, s, writes = false) {
  const server = await startReview(s.root, undefined, { allowTaskWrites: writes });
  t.after(() => server.stop());
  const url = new URL(server.url),
    headers = { Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token') };
  const base = url.origin + '/tasks/change/api/investigations';
  return {
    server,
    origin: url.origin,
    base,
    headers,
    post: (path, body) =>
      fetch(base + path, {
        method: 'POST',
        headers: { ...headers, Origin: url.origin, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
  };
}
async function noExecution(root) {
  await assert.rejects(readFile(join(root, 'unexpected-execution')), { code: 'ENOENT' });
  await assert.rejects(readdir(join(root, '.clinx/runs')), { code: 'ENOENT' });
}

test('investigation endpoints authenticate reads and require task-write scope for immutable input creation and choices', async (t) => {
  const s = await investigationFixture(t),
    archived = await archiveInvestigation(s),
    reader = await serve(t, s),
    writer = await serve(t, s, true);
  const before = await readFile(join(s.root, 'clinx/tasks/change/contract.json'));
  assert.equal((await fetch(reader.base + '/' + archived.operation)).status, 401);
  assert.equal(
    (
      await fetch(reader.base + '/' + archived.operation, {
        headers: { ...reader.headers, Origin: 'http://unrelated.invalid' },
      })
    ).status,
    403,
  );
  const response = await fetch(reader.base + '/' + archived.operation, { headers: reader.headers });
  assert.equal(response.status, 200);
  const report = await response.json();
  assert.equal(report.allowTaskWrites, false);
  assert.equal(report.current, 'current');
  assert.equal(report.recordedDecisions.state, 'none');
  assert.equal(report.inheritedDecisions.state, 'none');
  assert.equal((await reader.post('/inputs', { ...s.input, id: randomUUID() })).status, 403);
  assert.equal(
    (await reader.post('/' + archived.operation + '/decisions', decisionInput(report))).status,
    403,
  );
  assert.equal(
    (
      await fetch(reader.base + '/' + archived.operation + '?receipt=old', {
        headers: reader.headers,
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await fetch(reader.base + '/inputs/' + s.input.id + '?task=other', {
        headers: reader.headers,
      })
    ).status,
    400,
  );
  const shell = await (await fetch(writer.origin + '/tasks/change/investigation')).text();
  assert.ok(!shell.includes(writer.headers.Authorization.slice(7)));
  assert.match(shell, /调查结果|Investigation result/);
  assert.deepEqual(await readFile(join(s.root, 'clinx/tasks/change/contract.json')), before);
  await noExecution(s.root);
});

test('input recovery returns the same immutable request without adopting a work plan, overwriting or executing', async (t) => {
  const s = await investigationFixture(t),
    view = await serve(t, s, true),
    input = { ...s.input, id: randomUUID() };
  const before = await readFile(join(s.root, 'clinx/tasks/change/contract.json'));
  const created = await view.post('/inputs', input);
  assert.equal(created.status, 200, created.status === 200 ? '' : await created.text());
  const original = await created.json();
  const recovered = await (
    await fetch(view.base + '/inputs/' + input.id, { headers: view.headers })
  ).json();
  assert.deepEqual(recovered.selection, original.selection);
  assert.deepEqual(recovered.request, input);
  assert.equal(recovered.requestDigest, original.requestDigest);
  const repeated = await view.post('/inputs', input);
  assert.equal(repeated.status, 200);
  assert.deepEqual((await repeated.json()).selection, original.selection);
  const replaced = await view.post('/inputs', { ...input, expectedProposalDigest: 'e'.repeat(64) });
  assert.notEqual(replaced.status, 200);
  assert.deepEqual(await readFile(join(s.root, 'clinx/tasks/change/contract.json')), before);
  const contract = JSON.parse(before);
  assert.equal(contract.workItems, undefined);
  assert.equal(contract.workItemAdoption, undefined);
  await noExecution(s.root);
});

test('only explicit business choices enter task continuity; recommendations, facts and access gaps are not adopted', async (t) => {
  const s = await investigationFixture(t),
    archived = await archiveInvestigation(s),
    view = await serve(t, s, true);
  const before = JSON.parse(await readFile(join(s.root, 'clinx/tasks/change/contract.json'))),
    report = await readInvestigation(s.root, 'change', archived.operation);
  for (const choices of [
    [],
    [{ questionIndex: 0, option: 'preserve' }],
    [{ questionIndex: 2, option: 'unknown' }],
    [
      { questionIndex: 2, option: 'reset' },
      { questionIndex: 2, option: 'preserve' },
    ],
  ])
    assert.notEqual(
      (await view.post('/' + archived.operation + '/decisions', decisionInput(report, choices)))
        .status,
      200,
    );
  const response = await view.post('/' + archived.operation + '/decisions', decisionInput(report));
  assert.equal(response.status, 200, response.status === 200 ? '' : await response.text());
  const saved = await response.json();
  assert.equal(saved.alreadyRecorded, false);
  assert.equal(saved.acceptance, 'not-performed');
  assert.equal(saved.decisionContinuation.state, 'not-owned');
  assert.equal(saved.decisionIntent.intent.target.kind, 'manual');
  assert.equal(saved.decisionIntent.intent.source.operation, archived.operation);
  assert.equal(saved.decisionIntent.intent.source.reportDigest, report.reportDigest);
  assert.equal(saved.decisionIntent.intent.id, saved.decisionIntent.reference.id);
  assert.equal(saved.decisionIntentIssue, null);
  const after = JSON.parse(await readFile(join(s.root, 'clinx/tasks/change/contract.json')));
  assert.equal(after.decisions.length, 1);
  assert.equal(after.decisions[0].question, s.questions[2]);
  assert.equal(after.decisions[0].choice, 'Reset to the confirmed value');
  assert.match(after.decisions[0].basis, new RegExp(report.reportDigest));
  const { decisions: _decisions, ...rest } = after;
  const { decisions: _beforeDecisions, ...previous } = before;
  // Existing schema defaults may become explicit on a normal task revision.
  for (const key of Object.keys(previous)) assert.deepEqual(rest[key], previous[key], key);
  assert.equal(after.mode, before.mode);
  assert.deepEqual(after.obligations, before.obligations);
  const reread = await reviewInvestigation(s.root, 'change', archived.operation);
  assert.equal(reread.recordedDecisions.state, 'recorded');
  assert.equal(reread.current, 'changed');
  assert.deepEqual(reread.decisionIntent, saved.decisionIntent);
  const observed = await (
    await fetch(view.base + '/' + archived.operation, { headers: view.headers })
  ).json();
  assert.equal(observed.decisionIntentStatus.decision, 'saved');
  assert.equal(observed.decisionIntentStatus.notification, 'manual');
  assert.equal(observed.decisionIntentStatus.claim, 'none');
  assert.equal(observed.decisionIntentStatus.execution, 'not-observed');
  const revisions = await readdir(join(s.root, 'clinx/tasks/change/revisions'));
  const retry = await view.post('/' + archived.operation + '/decisions', decisionInput(report));
  assert.equal(retry.status, 200);
  const retried = await retry.json();
  assert.equal(retried.alreadyRecorded, true);
  assert.deepEqual(retried.decisionIntent, saved.decisionIntent);
  assert.deepEqual(await readdir(join(s.root, 'clinx/tasks/change/revisions')), revisions);
  const continuation = await taskHandoff(s.root, 'change');
  assert.match(continuation.markdown, /Reset to the confirmed value/);
  assert.doesNotMatch(
    JSON.stringify(after.decisions),
    /Two code observations|Connect the declared target device/,
  );
  await noExecution(s.root);
});

test('changed engineering basis and modified result archives cannot save decisions or manufacture an empty success', async (t) => {
  const s = await investigationFixture(t),
    archived = await archiveInvestigation(s),
    report = await readInvestigation(s.root, 'change', archived.operation);
  const before = await readFile(join(s.root, 'clinx/tasks/change/contract.json'));
  await put(join(s.root, 'src/input.txt'), 'Changed implementation after investigation');
  const changed = await reviewInvestigation(s.root, 'change', archived.operation);
  assert.equal(changed.current, 'changed');
  assert.equal(
    changed.citations.some((citation) => citation.state === 'changed'),
    true,
  );
  await assert.rejects(
    saveInvestigationDecisions(s.root, 'change', archived.operation, decisionInput(report)),
    /current|changed/,
  );
  await put(join(archived.directory, 'output.json'), '{broken original report');
  await assert.rejects(reviewInvestigation(s.root, 'change', archived.operation));
  assert.deepEqual(await readFile(join(s.root, 'clinx/tasks/change/contract.json')), before);
  await noExecution(s.root);
});

test('an unrelated fact citation gap stays visible without blocking an independent business choice', async (t) => {
  const s = await investigationFixture(t);
  s.report.findings[0].citations[0] = { ...s.citation, path: 'src/missing.txt' };
  const archived = await archiveInvestigation(s),
    report = await readInvestigation(s.root, 'change', archived.operation);
  assert.equal(report.current, 'current');
  assert.equal(
    report.citations.find((citation) => citation.questionIndex === 0).state,
    'unavailable',
  );
  assert.equal(report.citations.find((citation) => citation.questionIndex === 2).state, 'current');
  assert.equal(
    (await saveInvestigationDecisions(s.root, 'change', archived.operation, decisionInput(report)))
      .saved,
    true,
  );
  await noExecution(s.root);
});

test('broken current configuration leaves the original investigation readable with no writable current claim', async (t) => {
  const s = await investigationFixture(t),
    archived = await archiveInvestigation(s);
  await put(join(s.root, 'clinx.config.json'), '{broken');
  const report = await reviewInvestigation(s.root, 'change', archived.operation);
  assert.equal(report.current, 'unavailable');
  assert.equal(report.report.summary, s.report.summary);
  assert.deepEqual(report.input.questions, s.questions);
  assert.equal(report.recordedDecisions.state, 'unavailable');
  await assert.rejects(
    saveInvestigationDecisions(s.root, 'change', archived.operation, {
      ...decisionInput(report),
      expectedConfigDigest: 'a'.repeat(64),
      expectedContractDigest: 'b'.repeat(64),
    }),
  );
  await noExecution(s.root);
});
