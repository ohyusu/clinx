import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { cp, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { sha256 } from '../dist/files.js';
import { readInvestigation } from '../dist/investigations.js';
import {
  reviewInvestigation,
  saveInvestigationDecisions,
} from '../dist/investigation-decisions.js';
import { startReview } from '../dist/review.js';
import { investigationFixture, archiveInvestigation } from './investigation-fixtures.mjs';
import { json, put } from './helpers.mjs';

const choices = (report) => ({
  expectedReportDigest: report.reportDigest,
  expectedConfigDigest: report.configDigest,
  expectedContractDigest: report.contractDigest,
  choices: [{ questionIndex: 2, option: 'reset' }],
});
const contractPath = (root, task = 'change') => join(root, 'clinx/tasks', task, 'contract.json');
const noChecks = async (root) => {
  await assert.rejects(readFile(join(root, 'unexpected-execution')), { code: 'ENOENT' });
  await assert.rejects(readdir(join(root, '.clinx/runs')), { code: 'ENOENT' });
};
async function serve(t, root) {
  const server = await startReview(root, undefined, { allowTaskWrites: true });
  t.after(() => server.stop());
  const url = new URL(server.url);
  return {
    base: url.origin + '/tasks/change/api/investigations/',
    headers: {
      Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token'),
    },
  };
}

test('a valid current configuration incompatible with the old task retains the original investigation as unavailable instead of losing its history', async (t) => {
  const s = await investigationFixture(t),
    archived = await archiveInvestigation(s),
    original = await readInvestigation(s.root, 'change', archived.operation),
    before = await readFile(contractPath(s.root)),
    configPath = join(s.root, 'clinx.config.json'),
    config = JSON.parse(await readFile(configPath, 'utf8'));
  config.checks = [];
  await json(configPath, config);
  const report = await reviewInvestigation(s.root, 'change', archived.operation);
  assert.equal(report.current, 'unavailable');
  assert.equal(report.report.summary, s.report.summary);
  assert.deepEqual(report.input.questions, s.questions);
  assert.ok(report.issue);
  assert.equal(report.recordedDecisions.state, 'unavailable');
  const view = await serve(t, s.root),
    response = await fetch(view.base + archived.operation, { headers: view.headers });
  assert.equal(response.status, 200);
  const history = await response.json();
  assert.equal(history.current, 'unavailable');
  assert.equal(history.report.summary, s.report.summary);
  await assert.rejects(
    saveInvestigationDecisions(s.root, 'change', archived.operation, choices(original)),
  );
  assert.deepEqual(await readFile(contractPath(s.root)), before);
  await noChecks(s.root);
});

test('a saved historical choice remains readable and idempotently confirmable under an incompatible valid configuration without writing another revision', async (t) => {
  const s = await investigationFixture(t),
    archived = await archiveInvestigation(s),
    original = await readInvestigation(s.root, 'change', archived.operation),
    input = choices(original);
  assert.equal(
    (await saveInvestigationDecisions(s.root, 'change', archived.operation, input)).alreadyRecorded,
    false,
  );
  const before = await readFile(contractPath(s.root)),
    revisions = await readdir(join(s.root, 'clinx/tasks/change/revisions')),
    configPath = join(s.root, 'clinx.config.json'),
    config = JSON.parse(await readFile(configPath, 'utf8'));
  config.checks = [];
  await json(configPath, config);
  const view = await serve(t, s.root),
    response = await fetch(view.base + archived.operation, { headers: view.headers });
  assert.equal(response.status, 200);
  const history = await response.json();
  assert.equal(history.current, 'unavailable');
  assert.equal(history.recordedDecisions.state, 'recorded');
  assert.deepEqual(history.recordedDecisions.choices, input.choices);
  const retry = await saveInvestigationDecisions(s.root, 'change', archived.operation, input);
  assert.equal(retry.alreadyRecorded, true);
  assert.equal(retry.acceptance, 'not-performed');
  await assert.rejects(
    saveInvestigationDecisions(s.root, 'change', archived.operation, {
      ...input,
      choices: [{ questionIndex: 2, option: 'preserve' }],
    }),
    /Recorded decisions differ/,
  );
  assert.deepEqual(await readFile(contractPath(s.root)), before);
  assert.deepEqual(await readdir(join(s.root, 'clinx/tasks/change/revisions')), revisions);
  await noChecks(s.root);
});

test('a changed citation outside declared code inputs blocks its business decision even when the task basis itself still matches', async (t) => {
  const s = await investigationFixture(t),
    document = join(s.root, 'decision-notes.txt');
  await put(document, 'Original fixture decision rationale');
  s.report.findings[2].citations = [
    { path: 'decision-notes.txt', sha256: sha256(await readFile(document)) },
  ];
  const archived = await archiveInvestigation(s),
    before = await readFile(contractPath(s.root)),
    original = await readInvestigation(s.root, 'change', archived.operation);
  assert.equal(original.current, 'current');
  await put(document, 'Changed fixture rationale');
  const changed = await reviewInvestigation(s.root, 'change', archived.operation);
  assert.equal(changed.current, 'current');
  assert.equal(changed.citations.find((citation) => citation.questionIndex === 2).state, 'changed');
  await assert.rejects(
    saveInvestigationDecisions(s.root, 'change', archived.operation, choices(original)),
    /source.*changed|unavailable or changed/i,
  );
  assert.deepEqual(await readFile(contractPath(s.root)), before);
  await noChecks(s.root);
});

test('an engineering edit at write-lock acquisition is rejected before decision revision staging and never starts checks', async (t) => {
  const s = await investigationFixture(t),
    archived = await archiveInvestigation(s),
    original = await readInvestigation(s.root, 'change', archived.operation),
    before = await readFile(contractPath(s.root)),
    root = await fs.realpath(s.root),
    open = fs.open;
  let changed = false;
  fs.open = async (...args) => {
    if (
      !changed &&
      String(args[0]).startsWith(join(root, '.clinx/.clinx-write-')) &&
      args[1] === 'wx'
    ) {
      changed = true;
      await put(
        join(s.root, 'src/input.txt'),
        'Changed before the decision write acquired its lock',
      );
    }
    return open(...args);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(
      saveInvestigationDecisions(s.root, 'change', archived.operation, choices(original)),
      /changed before saving|changed/i,
    );
  } finally {
    fs.open = open;
    syncBuiltinESMExports();
  }
  assert.equal(changed, true);
  assert.deepEqual(await readFile(contractPath(s.root)), before);
  await assert.rejects(readdir(join(s.root, 'clinx/tasks/change/revisions')), { code: 'ENOENT' });
  assert.ok(
    !(await readdir(join(s.root, 'clinx/tasks/change'))).some((name) =>
      name.startsWith('.contract-'),
    ),
  );
  await noChecks(s.root);
});

test('a copied operation cannot lend an investigation report or choices to another task even with workspace write access', async (t) => {
  const s = await investigationFixture(t),
    archived = await archiveInvestigation(s),
    report = await readInvestigation(s.root, 'change', archived.operation);
  await json(contractPath(s.root, 'other'), { ...s.contract, id: 'other' });
  await cp(
    archived.directory,
    join(s.root, '.clinx/browser-host-operations/other', archived.operation),
    { recursive: true },
  );
  const before = await readFile(contractPath(s.root, 'other')),
    server = await startReview(s.root, undefined, { allowTaskWrites: true });
  t.after(() => server.stop());
  const url = new URL(server.url),
    token = new URLSearchParams(url.hash.slice(1)).get('token'),
    base = url.origin + '/tasks/other/api/investigations/' + archived.operation,
    headers = { Authorization: 'Bearer ' + token };
  assert.notEqual((await fetch(base, { headers })).status, 200);
  const response = await fetch(base + '/decisions', {
    method: 'POST',
    headers: { ...headers, Origin: url.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(choices(report)),
  });
  assert.notEqual(response.status, 200);
  assert.deepEqual(await readFile(contractPath(s.root, 'other')), before);
  await assert.rejects(readdir(join(s.root, 'clinx/tasks/other/revisions')), { code: 'ENOENT' });
  await noChecks(s.root);
});
