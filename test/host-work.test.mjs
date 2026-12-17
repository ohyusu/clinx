import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { readFile, readdir, rm, symlink } from 'node:fs/promises';
import { fixture, put, json } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { hostWorkIndex, withHostActivity } from '../dist/host-work.js';
import { startReview } from '../dist/review.js';
const session = '12345678-1234-4234-8234-123456789abc';
async function saved(root, kind = 'browser', state, task = 'change', feedback, instruction) {
  const id = randomUUID(),
    path = join(
      root,
      `.clinx/${kind === 'browser' ? 'browser-host-operations' : 'host-operations'}/${task}/${id}`,
    );
  const input = {
    id,
    session,
    locale: 'en',
    expectedDigest: 'a'.repeat(64),
    ...(feedback === undefined ? {} : { feedback }),
    ...(instruction === undefined ? {} : { instruction }),
    ...(kind === 'browser' ? { nativeDigest: 'b'.repeat(64) } : { host: 'claude' }),
  };
  const request = {
    version: 1,
    taskId: task,
    input,
    createdAt: '2026-01-01T00:00:00.000Z',
    cwd: root,
    continuationDigest: 'c'.repeat(64),
    ...(kind === 'browser'
      ? { socket: { path: '/private/fixture.sock', dev: 1, ino: 2, uid: 501 } }
      : {}),
  };
  await json(join(path, 'request.json'), request);
  const digest = sha256(canonical(request));
  if (state)
    await json(join(path, 'result.json'), {
      version: 1,
      taskId: task,
      id,
      requestDigest: digest,
      finishedAt: '2026-01-01T00:01:00.000Z',
      state,
      error: null,
      ...(kind === 'browser' ? { turn: 'turn-1' } : { exitCode: 0, signal: null }),
    });
  return { id, path, digest, request };
}
test('host work discovery reads browser and terminal metadata without configuration, archives or acceptance', async () => {
  const root = await fixture(),
    browser = await saved(root, 'browser', 'completed'),
    terminal = await saved(root, 'terminal', 'exited');
  await saved(root, 'browser', 'completed', 'other');
  await rm(join(root, 'clinx.config.json'));
  const data = await hostWorkIndex(root, 'change');
  assert.equal(data.records.length, 2);
  assert.equal(data.records.find((x) => x.id === browser.id).state, 'completed');
  assert.equal(data.records.find((x) => x.id === terminal.id).exitCode, 0);
  assert.ok(
    data.records.every(
      (x) => !x.connected && x.observation === 'recorded' && x.pendingRequests === 0,
    ),
  );
  assert.equal(data.archiveIntegrity, 'not-checked');
  assert.equal(data.nativeHistory, 'not-checked');
  assert.equal(data.decision, undefined);
  assert.equal(data.issues.length, 0);
});
test('missing result preserves unknown even when an acknowledgement exists', async () => {
  const root = await fixture(),
    item = await saved(root);
  await json(join(item.path, 'ack.json'), { requestDigest: item.digest, turn: 'turn-1' });
  const data = await hostWorkIndex(root, 'change');
  assert.equal(data.records[0].state, 'unknown');
  assert.equal(data.records[0].turn, 'turn-1');
});

test('work summaries preserve bounded Unicode request text without reading output or changing unknown outcomes', async () => {
  const root = await fixture();
  const instruction = '🧭'.repeat(160) + ' original request beyond the excerpt';
  const item = await saved(root, 'browser', undefined, 'change', undefined, instruction);
  await put(join(item.path, 'output.json'), 'not read for navigation');
  const legacy = await saved(root, 'terminal', 'exited');
  const index = await hostWorkIndex(root, 'change');
  assert.equal(
    index.records.find((r) => r.id === item.id).instructionPreview,
    '🧭'.repeat(160) + '…',
  );
  assert.equal(index.records.find((r) => r.id === item.id).state, 'unknown');
  assert.equal(index.records.find((r) => r.id === legacy.id).instructionPreview, null);
  assert.equal(
    JSON.parse(await readFile(join(item.path, 'request.json'), 'utf8')).input.instruction,
    instruction,
  );
  assert.deepEqual(index.issues, []);
});

test('invalid optional output metadata preserves the bound result and reports a sanitized index issue', async () => {
  for (const metadata of [
    { outputDigest: 'private-invalid-digest' },
    { outputIssue: { privateValue: 'must not appear' } },
    { outputDigest: null },
    { outputIssue: 'x'.repeat(8193) },
  ]) {
    const root = await fixture(),
      item = await saved(root, 'browser', 'completed'),
      resultPath = join(item.path, 'result.json'),
      result = JSON.parse(await readFile(resultPath, 'utf8'));
    await json(resultPath, { ...result, ...metadata });
    const index = await hostWorkIndex(root, 'change');
    assert.equal(index.records.length, 1);
    assert.equal(index.records[0].state, 'completed');
    assert.equal(index.records[0].turn, 'turn-1');
    assert.equal(index.records[0].requestDigest, item.digest);
    assert.equal(index.issues.length, 1);
    assert.ok(index.issues[0].path.endsWith('/result.json'));
    assert.equal(
      index.issues[0].error,
      'Host output unavailable: invalid output metadata in terminal result',
    );
    assert.doesNotMatch(JSON.stringify(index), /private-invalid-digest|must not appear/);
  }
});

test('output metadata isolation does not weaken strict core parsing or inspect output archives during indexing', async () => {
  const root = await fixture(),
    item = await saved(root, 'browser', 'completed'),
    resultPath = join(item.path, 'result.json'),
    result = JSON.parse(await readFile(resultPath, 'utf8'));
  await json(resultPath, {
    ...result,
    outputDigest: 'd'.repeat(64),
    outputIssue: 'Host output was incomplete',
  });
  await put(join(item.path, 'output.json'), 'unread malformed output archive');
  const valid = await hostWorkIndex(root, 'change');
  assert.equal(valid.records.length, 1);
  assert.equal(valid.issues.length, 0);
  assert.equal(valid.archiveIntegrity, 'not-checked');
  for (const changed of [
    { unknownCoreField: true },
    { state: 'invented-state' },
    { requestDigest: 'bad-core-digest' },
    { taskId: 'another-task' },
  ]) {
    await json(resultPath, { ...result, ...changed, outputDigest: 'bad-output-digest' });
    const invalid = await hostWorkIndex(root, 'change');
    assert.equal(invalid.records.length, 0);
    assert.equal(invalid.issues.length, 1);
  }
});

test('operation feedback navigation comes only from validated request metadata and does not require a readable report', async () => {
  const root = await fixture();
  const browser = await saved(root, 'browser', 'completed', 'change', 'original-browser-report');
  const terminal = await saved(root, 'terminal', 'exited', 'change', 'original-terminal-report');
  const legacy = await saved(root, 'terminal', undefined);
  await rm(join(root, 'clinx.config.json'));
  const data = await hostWorkIndex(root, 'change');
  assert.equal(data.records.find((r) => r.id === browser.id).feedback, 'original-browser-report');
  assert.equal(data.records.find((r) => r.id === terminal.id).feedback, 'original-terminal-report');
  assert.equal(data.records.find((r) => r.id === legacy.id).feedback, null);
  assert.equal(data.issues.length, 0);
  await json(join(browser.path, 'request.json'), {
    ...browser.request,
    input: { ...browser.request.input, feedback: '../escape' },
  });
  const invalid = await hostWorkIndex(root, 'change');
  assert.equal(
    invalid.records.some((r) => r.id === browser.id),
    false,
  );
  assert.equal(invalid.issues.length, 1);
});
test('malformed and cross-bound metadata is surfaced rather than becoming process success', async () => {
  for (const kind of ['bad-result', 'null-result', 'wrong-task', 'wrong-ack', 'oversized']) {
    const root = await fixture(),
      item = await saved(root, 'browser', 'completed');
    if (kind === 'bad-result') await put(join(item.path, 'result.json'), '{broken');
    if (kind === 'null-result') await json(join(item.path, 'result.json'), null);
    if (kind === 'wrong-task')
      await json(join(item.path, 'request.json'), { ...item.request, taskId: 'other' });
    if (kind === 'wrong-ack')
      await json(join(item.path, 'ack.json'), { requestDigest: '0'.repeat(64), turn: 'turn-2' });
    if (kind === 'oversized') await put(join(item.path, 'request.json'), 'x'.repeat(65537));
    const data = await hostWorkIndex(root, 'change');
    assert.equal(data.records.length, 0, kind);
    assert.equal(data.issues.length, 1, kind);
  }
});
test('operation directories and metadata symlinks are not traversed', async () => {
  const root = await fixture(),
    item = await saved(root);
  await rm(join(item.path, 'request.json'));
  await symlink(join(root, 'clinx.config.json'), join(item.path, 'request.json'));
  let data = await hostWorkIndex(root, 'change');
  assert.equal(data.records.length, 0);
  assert.match(data.issues[0].error, /Symlink/);
  await symlink(item.path, join(root, '.clinx/browser-host-operations/change', randomUUID()));
  data = await hostWorkIndex(root, 'change');
  assert.equal(data.issues.length, 2);
  await assert.rejects(hostWorkIndex(root, '../escape'));
});
test('discovery has an explicit bounded inventory and does not create empty directories', async () => {
  const root = await fixture();
  let data = await hostWorkIndex(root, 'change');
  assert.deepEqual(data.records, []);
  assert.ok(!(await readdir(root)).includes('.clinx'));
  for (let i = 0; i < 65; i++) await saved(root);
  data = await hostWorkIndex(root, 'change');
  assert.equal(data.inspected, 64);
  assert.equal(data.records.length, 64);
  assert.equal(data.truncated, true);
});
test('live activity only annotates a matching request and does not survive a different review instance', async () => {
  const root = await fixture(),
    item = await saved(root),
    base = await hostWorkIndex(root, 'change');
  const activity = {
    id: item.id,
    requestDigest: item.digest,
    state: 'submitted',
    turn: 'turn-1',
    connected: true,
    pendingRequests: 2,
  };
  const live = withHostActivity(base, activity);
  assert.equal(live.records[0].pendingRequests, 2);
  assert.equal(live.records[0].observation, 'live');
  assert.equal((await hostWorkIndex(root, 'change')).records[0].state, 'unknown');
  const mismatch = withHostActivity(await hostWorkIndex(root, 'change'), {
    ...activity,
    requestDigest: '0'.repeat(64),
  });
  assert.equal(mismatch.records[0].connected, false);
  assert.equal(mismatch.issues.length, 1);
});
test('authenticated operation discovery is read-only and follows the task URL', async (t) => {
  const root = await fixture(),
    item = await saved(root);
  const before = await readFile(join(item.path, 'request.json'));
  const server = await startReview(root);
  t.after(() => server.stop());
  const headers = {
    Authorization: 'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
  };
  assert.equal((await fetch(server.origin + '/tasks/change/api/host-work')).status, 401);
  let r = await fetch(server.origin + '/tasks/change/api/host-work', { headers });
  assert.equal(r.status, 200);
  const data = await r.json();
  assert.equal(data.records[0].id, item.id);
  assert.equal(data.allowHostTurns, false);
  r = await fetch(server.origin + '/tasks/other/api/host-work', { headers });
  assert.deepEqual((await r.json()).records, []);
  await rm(join(root, 'clinx.config.json'));
  r = await fetch(server.origin + '/tasks/change/api/host-work', { headers });
  assert.equal((await r.json()).records.length, 1);
  assert.deepEqual(await readFile(join(item.path, 'request.json')), before);
});

test('aggregate metadata reads stop with an explicit partial-index flag', async () => {
  const root = await fixture();
  for (let i = 0; i < 50; i++) {
    const item = await saved(root, 'browser', 'completed');
    await json(join(item.path, 'ack.json'), { requestDigest: item.digest, turn: 'turn-1' });
    for (const file of ['request.json', 'result.json', 'ack.json']) {
      const bytes = await readFile(join(item.path, file), 'utf8');
      await put(join(item.path, file), bytes.padEnd(65000, ' '));
    }
  }
  const index = await hostWorkIndex(root, 'change');
  assert.equal(index.truncated, true);
  assert.ok(index.records.length > 0 && index.records.length < 50);
  assert.equal(index.issues.length, 0);
});
