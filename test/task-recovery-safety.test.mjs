import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, put, json, config } from './helpers.mjs';
import { addEvidence } from '../dist/evidence.js';
import { openWorkspace } from '../dist/workspace.js';
import { canonical, sha256 } from '../dist/files.js';
import { checkpoint, readCheckpoint } from '../dist/task.js';
import {
  reviewTaskRecovery,
  saveTaskRecovery,
  TaskRecoveryNotRecorded,
} from '../dist/task-recovery.js';

async function prepare(t) {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  await addEvidence(await openWorkspace(root), 'change', {
    obligations: ['behavior'],
    observedAt: '2026-01-01T00:00:00.000Z',
    observer: 'fixture',
    method: 'tool',
    target: { identity: 'fixture', revision: 'one' },
    outcome: 'inconclusive',
    summary: 'Historical observation',
    artifacts: [{ path: 'src/input.txt', description: 'Original input' }],
    limitations: [],
  });
  const path = join(root, 'clinx/tasks/change/contract.json');
  await rm(path);
  const view = await reviewTaskRecovery(root, 'change');
  return {
    root,
    path,
    input: {
      submission: randomUUID(),
      expectedHistoryDigest: view.historyDigest,
      expectedConfigDigest: view.workspace.configDigest,
      text: 'Re-establish this requirement from its original request',
      sources: ['main'],
      locale: 'en',
    },
  };
}

test('a saved recovery later edited must not be reported as an unrecorded submission', async (t) => {
  const { root, path, input } = await prepare(t);
  await saveTaskRecovery(root, 'change', input);
  const saved = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(saved.recovery.submission, input.submission);
  await json(path, { ...saved, title: 'A later reviewed title' });
  const current = await readFile(path);
  await assert.rejects(saveTaskRecovery(root, 'change', input), (error) => {
    assert.match(error.message, /was recorded.*since changed/);
    assert.equal(error instanceof TaskRecoveryNotRecorded, false);
    return true;
  });
  assert.deepEqual(await readFile(path), current);
});

test('only a locked pre-publication refusal establishes not-recorded; competing writers remain unknown', async (t) => {
  const { root, path, input } = await prepare(t);
  const lock = join(root, '.clinx/write.lock');
  const owner = JSON.stringify({ pid: process.pid, nonce: 'another-writer' });
  await put(lock, owner);
  await assert.rejects(saveTaskRecovery(root, 'change', input), (error) => {
    assert.match(error.message, /writer holds/);
    assert.equal(error instanceof TaskRecoveryNotRecorded, false);
    return true;
  });
  assert.equal(await readFile(lock, 'utf8'), owner);
  await rm(lock);
  await json(join(root, 'clinx.config.json'), { ...config(), name: 'changed-scope' });
  await assert.rejects(saveTaskRecovery(root, 'change', input), (error) => {
    assert.match(error.message, /configuration changed/);
    assert.equal(error instanceof TaskRecoveryNotRecorded, true);
    assert.equal(error.taskId, 'change');
    assert.deepEqual(error.input, input);
    return true;
  });
  await assert.rejects(readFile(path), { code: 'ENOENT' });
  await assert.rejects(readFile(lock), { code: 'ENOENT' });
});

test('ordinary checkpoint snapshots retain their previous serialized shape and digest', async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const empty = await readCheckpoint(root, 'change');
  assert.deepEqual(empty, { checkpoint: null, sequence: 0, issues: [] });
  const saved = await checkpoint(await openWorkspace(root), 'change', {
    focus: 'discover',
    state: 'active',
    summary: 'Current ordinary requirement',
    next: 'Continue investigating',
    blockers: [],
  });
  const originalShape = { checkpoint: saved.checkpoint, sequence: 1, issues: [] };
  const current = await readCheckpoint(root, 'change');
  assert.deepEqual(current, originalShape);
  // Decision continuation archives hash the complete checkpoint projection.
  // Adding a recovery-only key to ordinary tasks invalidates their old basis.
  assert.equal(sha256(canonical(current)), sha256(canonical(originalShape)));
});

test('partial recovery archives and a subsequently missing contract never replay a submission', async (t) => {
  const { root, path, input } = await prepare(t);
  const request = join(root, '.clinx/task-recoveries/change', input.submission, 'request.json');
  await saveTaskRecovery(root, 'change', input);
  const archived = await readFile(request);
  await rm(path);
  await assert.rejects(saveTaskRecovery(root, 'change', input), (error) => {
    assert.match(error.message, /unconfirmed outcome/);
    assert.equal(error instanceof TaskRecoveryNotRecorded, false);
    return true;
  });
  await assert.rejects(readFile(path), { code: 'ENOENT' });
  assert.deepEqual(await readFile(request), archived);
  await rm(request);
  await assert.rejects(saveTaskRecovery(root, 'change', input), /unconfirmed outcome/);
  await assert.rejects(readFile(path), { code: 'ENOENT' });
});
