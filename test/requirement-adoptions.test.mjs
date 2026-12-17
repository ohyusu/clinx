import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { fixture, contract, json, put } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { taskHandoff } from '../dist/task-handoff.js';
import { showTask, reviseTask } from '../dist/task.js';
import { openWorkspace } from '../dist/workspace.js';
import {
  previewRequirementAdoption,
  saveRequirementAdoption,
  readRequirementSubmission,
} from '../dist/requirement-adoptions.js';

async function setup(t, edit) {
  const root = await fs.realpath(await fixture());
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const taskDirectory = join(root, 'clinx/tasks/change'),
    contractPath = join(taskDirectory, 'contract.json'),
    initial = {
      ...contract(),
      mode: 'design',
      sources: ['main'],
      authority: ['Inspect declared sources; do not deploy.'],
      intake: {
        text: '  Preserve the original request.\nShow the updated result.  ',
        state: 'needs-review',
      },
      decisions: [{ question: 'Delay?', choice: '0', basis: 'Explicit original user answer.' }],
      context: [],
      workItems: [
        {
          id: 'interface',
          title: 'Interface',
          outcome: 'An inspectable interface',
          sources: ['main'],
          dependsOn: [],
        },
      ],
    };
  await json(contractPath, initial);
  const handoff = await taskHandoff(root, 'change', { purpose: 'requirement' }),
    proposal = {
      version: 1,
      kind: 'clinx-requirement-proposal',
      taskId: 'change',
      basisDigest: handoff.digest,
      summary: 'A requirement with its original authority preserved',
      agreement: {
        title: 'Updated behavior',
        outcome: 'Users can observe the requested result',
        scope: ['Update the declared behavior'],
        invariants: ['Keep existing data'],
        nonGoals: ['No deployment'],
      },
      verification: {
        defaultClaim: 'observed',
        claims: ['observed'],
        obligations: [
          {
            id: 'new-behavior',
            description: 'Observe the requested behavior',
            claims: ['observed'],
            checks: ['unit'],
          },
        ],
      },
      scenarios: [
        {
          id: 'visible-result',
          title: 'Observe the result',
          surfaces: ['web'],
          entry: 'Existing screen',
          preconditions: ['An existing item'],
          steps: ['Open it'],
          expected: ['The expected result is visible'],
          recovery: 'Close the screen',
          obligations: ['new-behavior'],
        },
      ],
      questions: [],
      citations: [{ kind: 'intake', sha256: sha256(initial.intake.text) }],
      decisionReferences: [],
      supports: [],
    };
  for (const [section, values] of [
    ['agreement', proposal.agreement],
    ['verification', proposal.verification],
  ])
    for (const field of Object.keys(values))
      proposal.supports.push({ path: `/${section}/${field}`, citations: [0], decisions: [] });
  proposal.supports.push({ path: '/scenarios', citations: [0], decisions: [] });
  if (edit) edit(proposal);
  const operation = randomUUID(),
    session = randomUUID(),
    directory = join(root, '.clinx/browser-host-operations/change', operation),
    rawReply = '```clinx-requirement-proposal\n' + JSON.stringify(proposal) + '\n```',
    request = {
      version: 1,
      taskId: 'change',
      input: {
        id: operation,
        session,
        locale: 'en',
        purpose: 'requirement',
        focus: 'contract',
        expectedDigest: handoff.digest,
        nativeDigest: 'a'.repeat(64),
      },
      createdAt: '2026-01-01T00:00:00Z',
      cwd: root,
      continuationDigest: sha256(handoff.markdown),
      socket: { path: join(root, 'unused.sock'), dev: 1, ino: 1, uid: 501 },
    },
    requestDigest = sha256(canonical(request)),
    output = {
      version: 1,
      id: operation,
      taskId: 'change',
      requestDigest,
      threadId: session,
      turnId: 'requirement-fixture',
      recordedAt: '2026-01-01T00:01:00Z',
      messages: [
        { id: 'requirement-final', phase: 'final_answer', text: rawReply, truncated: false },
      ],
      fileChanges: [],
      diff: null,
      incomplete: false,
    },
    outputBytes = JSON.stringify(output) + '\n';
  await json(join(directory, 'request.json'), request);
  await put(join(directory, 'continuation.md'), handoff.markdown);
  await put(join(directory, 'output.json'), outputBytes);
  await json(join(directory, 'result.json'), {
    version: 1,
    id: operation,
    taskId: 'change',
    requestDigest,
    state: 'completed',
    finishedAt: '2026-01-01T00:01:00Z',
    turn: output.turnId,
    error: null,
    outputDigest: sha256(outputBytes),
  });
  return {
    root,
    taskDirectory,
    contractPath,
    initial,
    proposal,
    directory,
    operation,
    source: { operation },
  };
}

async function prepared(s) {
  return previewRequirementAdoption(s.root, 'change', { source: s.source });
}

test('one requirement adoption commits agreement, verification and scenarios while preserving original authority and input', async (t) => {
  const s = await setup(t),
    preview = await prepared(s),
    result = await saveRequirementAdoption(s.root, 'change', preview.saveInput),
    current = JSON.parse(await fs.readFile(s.contractPath, 'utf8')),
    revision = JSON.parse(
      await fs.readFile(join(s.taskDirectory, 'revisions', result.submission + '.json'), 'utf8'),
    );
  assert.equal(result.state, 'saved');
  assert.equal(result.saved, true);
  assert.equal(result.requestDigest, preview.requestDigest);
  assert.equal(current.title, s.proposal.agreement.title);
  assert.deepEqual(current.obligations, s.proposal.verification.obligations);
  assert.deepEqual(current.scenarios, s.proposal.scenarios);
  for (const field of ['mode', 'authority', 'sources', 'context', 'decisions', 'workItems'])
    assert.deepEqual(current[field], s.initial[field], field);
  assert.equal(current.intake.text, s.initial.intake.text);
  assert.equal(current.intake.state, 'reviewed');
  assert.equal(revision.version, 3);
  assert.equal(revision.revision, preview.submission);
  assert.equal(revision.nextContractDigest, sha256(canonical(current)));
  assert.deepEqual(revision.requirementAdoption.payload.adopted, preview.adopted);
  assert.deepEqual(await fs.readdir(join(s.taskDirectory, 'revisions')), [
    preview.submission + '.json',
  ]);
  const history = await showTask(s.root, 'change');
  assert.equal(history.revisions[0].content, 'locator-only');
  assert.equal(history.revisions[0].requirementAdoption.requestDigest, preview.requestDigest);
});

test('the same saved submission recovers once and different content under its identity is rejected', async (t) => {
  const s = await setup(t),
    preview = await prepared(s);
  await saveRequirementAdoption(s.root, 'change', preview.saveInput);
  const bytes = await fs.readFile(s.contractPath);
  const repeat = await saveRequirementAdoption(s.root, 'change', preview.saveInput);
  assert.equal(repeat.state, 'saved');
  assert.deepEqual(await fs.readFile(s.contractPath), bytes);
  assert.equal((await fs.readdir(join(s.taskDirectory, 'revisions'))).length, 1);
  await assert.rejects(
    saveRequirementAdoption(s.root, 'change', {
      ...preview.saveInput,
      expectedPreviewDigest: 'f'.repeat(64),
    }),
    /identity already exists with different content/,
  );
});

test('subsequent edits are kept and a prior adoption is not silently reapplied', async (t) => {
  const s = await setup(t),
    preview = await prepared(s);
  await saveRequirementAdoption(s.root, 'change', preview.saveInput);
  const current = JSON.parse(await fs.readFile(s.contractPath, 'utf8'));
  await reviseTask(
    await openWorkspace(s.root),
    'change',
    {
      ...current,
      title: 'Later explicit edit',
    },
    'Change the title after review',
  );
  const recovered = await saveRequirementAdoption(s.root, 'change', preview.saveInput);
  assert.equal(recovered.state, 'changed');
  assert.equal(recovered.saved, false);
  assert.equal(JSON.parse(await fs.readFile(s.contractPath, 'utf8')).title, 'Later explicit edit');
  assert.equal((await fs.readdir(join(s.taskDirectory, 'revisions'))).length, 2);
});

test('unresolved questions and invalid declaration graphs cannot be adopted or answered implicitly', async (t) => {
  const pending = await setup(t, (proposal) =>
    proposal.questions.push('Determine the required business delay.'),
  );
  await assert.rejects(prepared(pending), /unresolved questions/);
  assert.deepEqual(JSON.parse(await fs.readFile(pending.contractPath, 'utf8')), pending.initial);
  const invalid = await setup(t, (proposal) => proposal.scenarios[0].obligations.push('missing'));
  await assert.rejects(prepared(invalid));
  assert.deepEqual(JSON.parse(await fs.readFile(invalid.contractPath, 'utf8')), invalid.initial);
});

test('source changes at lock acquisition are rejected before declaration staging', async (t) => {
  const s = await setup(t),
    preview = await prepared(s),
    original = fs.open;
  let injected = false;
  fs.open = async (path, ...args) => {
    if (
      !injected &&
      String(path).startsWith(join(s.root, '.clinx/.clinx-write-')) &&
      args[0] === 'wx'
    ) {
      injected = true;
      await put(join(s.root, 'src/input.txt'), 'Changed after preview, before lock guard');
    }
    return original(path, ...args);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(
      saveRequirementAdoption(s.root, 'change', preview.saveInput),
      /changed|not current/,
    );
  } finally {
    fs.open = original;
    syncBuiltinESMExports();
  }
  assert.equal(injected, true);
  assert.deepEqual(JSON.parse(await fs.readFile(s.contractPath, 'utf8')), s.initial);
  assert.deepEqual(await fs.readdir(s.taskDirectory), ['contract.json']);
});

test('a published revision without a confirmed replacement remains unknown and is never replayed', async (t) => {
  const s = await setup(t),
    preview = await prepared(s),
    original = fs.rename;
  let attempts = 0;
  fs.rename = async (from, to) => {
    if (String(to) === s.contractPath) {
      attempts++;
      throw Object.assign(new Error('Injected uncertain replacement'), { code: 'EIO' });
    }
    return original(from, to);
  };
  syncBuiltinESMExports();
  let first;
  try {
    first = await saveRequirementAdoption(s.root, 'change', preview.saveInput);
  } finally {
    fs.rename = original;
    syncBuiltinESMExports();
  }
  assert.equal(first.state, 'unknown');
  assert.equal(attempts, 1);
  const second = await saveRequirementAdoption(s.root, 'change', preview.saveInput);
  assert.equal(second.state, 'unknown');
  assert.equal(second.requestDigest, preview.requestDigest);
  assert.deepEqual(JSON.parse(await fs.readFile(s.contractPath, 'utf8')), s.initial);
  assert.equal((await fs.readdir(join(s.taskDirectory, 'revisions'))).length, 1);
});

test('lost acknowledgement after actual contract replacement is recovered without a second revision', async (t) => {
  const s = await setup(t),
    preview = await prepared(s),
    original = fs.rename;
  let injected = false;
  fs.rename = async (from, to) => {
    const result = await original(from, to);
    if (!injected && String(to) === s.contractPath) {
      injected = true;
      throw Object.assign(new Error('Injected lost acknowledgement after commit'), { code: 'EIO' });
    }
    return result;
  };
  syncBuiltinESMExports();
  try {
    assert.equal(
      (await saveRequirementAdoption(s.root, 'change', preview.saveInput)).state,
      'saved',
    );
  } finally {
    fs.rename = original;
    syncBuiltinESMExports();
  }
  assert.equal(injected, true);
  assert.equal((await saveRequirementAdoption(s.root, 'change', preview.saveInput)).state, 'saved');
  assert.equal((await fs.readdir(join(s.taskDirectory, 'revisions'))).length, 1);
});

test('a staged submission and damaged or missing source remain inspectable as unconfirmed without write recovery', async (t) => {
  const s = await setup(t),
    preview = await prepared(s),
    stage = join(s.taskDirectory, 'revisions', '.' + preview.submission + '.tmp');
  await put(stage, 'Interrupted original attempt');
  const staged = await saveRequirementAdoption(s.root, 'change', preview.saveInput);
  assert.equal(staged.state, 'unknown');
  assert.equal(await fs.readFile(stage, 'utf8'), 'Interrupted original attempt');
  assert.deepEqual(JSON.parse(await fs.readFile(s.contractPath, 'utf8')), s.initial);
  const fresh = await prepared(s);
  await saveRequirementAdoption(s.root, 'change', fresh.saveInput);
  await fs.rm(join(s.directory, 'output.json'));
  const recovered = await readRequirementSubmission(s.root, 'change', fresh.submission);
  assert.equal(recovered.state, 'unavailable');
  assert.equal(recovered.saved, false);
  assert.equal(
    (await saveRequirementAdoption(s.root, 'change', fresh.saveInput)).state,
    'unavailable',
  );
});

test('concurrent identical submissions create at most one revision and the retained identity recovers afterward', async (t) => {
  const s = await setup(t),
    preview = await prepared(s);
  const results = await Promise.allSettled([
    saveRequirementAdoption(s.root, 'change', preview.saveInput),
    saveRequirementAdoption(s.root, 'change', preview.saveInput),
  ]);
  assert.ok(
    results.some((result) => result.status === 'fulfilled' && result.value.state === 'saved'),
  );
  assert.equal((await fs.readdir(join(s.taskDirectory, 'revisions'))).length, 1);
  assert.equal(
    (await readRequirementSubmission(s.root, 'change', preview.submission)).state,
    'saved',
  );
});
