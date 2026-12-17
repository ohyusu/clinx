import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonical, sha256 } from '../dist/files.js';
import { hostTurnRequestSchema } from '../dist/schema.js';
import {
  archiveHostApproval,
  assertHostApprovalUnchanged,
  readHostApprovals,
  recordHostApprovalSend,
  summarizeHostApproval,
} from '../dist/host-turn-approvals.js';
const session = '12345678-1234-4234-8234-123456789abc';
const operation = '12345678-1234-4234-8234-123456789abd';
const turn = 'turn-1';
const key = '"request-1"';
const method = 'item/commandExecution/requestApproval';
const request = hostTurnRequestSchema.parse({
  version: 1,
  taskId: 'change',
  input: {
    session,
    id: operation,
    expectedDigest: 'a'.repeat(64),
    nativeDigest: 'b'.repeat(64),
  },
  createdAt: '2026-01-01T00:00:00.000Z',
  cwd: '/fixture',
  continuationDigest: 'c'.repeat(64),
  socket: { path: '/fixture/socket', dev: 1, ino: 1, uid: 1000 },
});
const params = (extra = {}) => ({
  threadId: session,
  turnId: turn,
  itemId: 'command-1',
  command: 'tool --token arbitrary-private-value',
  reason: 'Private reason without a recognizable key: hidden-business-value',
  cwd: '/private/project',
  ...extra,
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'clinx-approval-')),
    directory = 'operation';
  await mkdir(join(root, directory));
  return { root, directory };
}
async function archived() {
  const fixtureValue = await fixture(),
    result = await archiveHostApproval(
      fixtureValue.root,
      fixtureValue.directory,
      request,
      turn,
      key,
      method,
      params(),
    );
  return { ...fixtureValue, ...result };
}
async function reserve(root, directory, approvalDigest, overrides = {}) {
  const record = {
      requestDigest: sha256(canonical(request)),
      request: key,
      turn,
      method,
      decision: 'accept',
      createdAt: '2026-01-01T00:00:01.000Z',
      approvalDigest,
      ...overrides,
    },
    bytes = JSON.stringify(record) + '\n';
  await writeFile(join(root, directory, `reply-${sha256(key)}.json`), bytes);
  return sha256(bytes);
}

test('approval summaries omit all free text and unknown values while retaining exact identities and digests', () => {
  const original = params({
      grantRoot: '/private/write-root',
      networkApprovalContext: { host: 'private.example', protocol: 'https' },
      proposedExecpolicyAmendment: ['secret-future-rule'],
      commandActions: [{ arbitrary: 'private-action' }],
      additionalPermissions: {
        network: { enabled: true },
        fileSystem: { read: ['/secret/a'], write: ['/secret/b', '/secret/c'] },
      },
      'unknown-private-key': 'unknown-private-value',
    }),
    record = summarizeHostApproval(request, turn, key, method, original),
    bytes = JSON.stringify(record);
  for (const secret of [
    original.command,
    original.reason,
    original.cwd,
    original.grantRoot,
    'private.example',
    'secret-future-rule',
    'private-action',
    '/secret/',
    'unknown-private',
  ])
    assert.equal(bytes.includes(secret), false, secret);
  assert.equal(record.requestKey, key);
  assert.equal(record.paramsDigest, sha256(canonical(original)));
  assert.equal(record.command.digest, sha256(canonical(original.command)));
  assert.equal(record.command.state, 'omitted');
  assert.equal(record.reason.reason, 'free-text-not-retained');
  assert.equal(record.networkDestinationPresent, true);
  assert.equal(record.futureRulesPresent, true);
  assert.equal(record.extraParameters, true);
  assert.deepEqual(record.permissions, {
    status: 'interpreted',
    networkEnabled: true,
    readPathCount: 1,
    writePathCount: 2,
  });
});
test('unknown permission formats are not converted to enabled or broader access', () => {
  const record = summarizeHostApproval(
    request,
    turn,
    key,
    method,
    params({
      additionalPermissions: {
        network: { enabled: 'true' },
        fileSystem: { read: 'all', write: ['/one'], entries: [{ rule: 'private' }] },
      },
    }),
  );
  assert.deepEqual(record.permissions, {
    status: 'uninterpreted',
    networkEnabled: null,
    readPathCount: null,
    writePathCount: 1,
  });
  assert.equal(JSON.stringify(record).includes('private'), false);
});
test('approval summaries reject mismatched session, turn, method, and noncanonical request keys', () => {
  for (const extra of [{ threadId: operation }, { turnId: 'another' }, { itemId: '' }])
    assert.throws(() => summarizeHostApproval(request, turn, key, method, params(extra)));
  for (const invalid of ['{}', 'null', ' 1 ', '"x'.repeat(128)])
    assert.throws(() => summarizeHostApproval(request, turn, invalid, method, params()));
  assert.throws(() => summarizeHostApproval(request, turn, key, 'other', params()));
});
test('atomic approval writes cannot overwrite an earlier request and unchanged checks reject mutation', async () => {
  const { root, directory, digest } = await archived();
  await assertHostApprovalUnchanged(root, directory, key, digest);
  await assert.rejects(
    archiveHostApproval(root, directory, request, turn, key, method, params()),
    /EEXIST/,
  );
  const path = join(root, directory, `approval-${sha256(key)}.json`),
    original = JSON.parse(await readFile(path, 'utf8'));
  await writeFile(path, JSON.stringify({ ...original, reason: { state: 'absent' } }));
  await assert.rejects(assertHostApprovalUnchanged(root, directory, key, digest), /changed/);
});
test('legacy replies do not fabricate request summaries or imply no approval occurred', async () => {
  const { root, directory } = await fixture();
  await reserve(root, directory, 'a'.repeat(64));
  const history = await readHostApprovals(root, directory, request, turn);
  assert.equal(history.status, 'missing');
  assert.deepEqual(history.entries, []);
  assert.match(history.issue, /does not establish/);
});
test('archived requests and reserved replies remain distinct from send attempts and host application', async () => {
  const { root, directory, digest } = await archived();
  let history = await readHostApprovals(root, directory, request, turn);
  assert.equal(history.status, 'available');
  assert.equal(history.entries[0].reply.state, 'not-recorded');
  const replyDigest = await reserve(root, directory, digest);
  history = await readHostApprovals(root, directory, request, turn);
  assert.equal(history.entries[0].reply.state, 'reserved');
  assert.equal(history.entries[0].hostApplied, 'unknown');
  await recordHostApprovalSend(root, directory, {
    version: 1,
    requestDigest: sha256(canonical(request)),
    request: key,
    turn,
    approvalDigest: digest,
    replyDigest,
    attemptedAt: '2026-01-01T00:00:02.000Z',
  });
  history = await readHostApprovals(root, directory, request, turn);
  assert.equal(history.entries[0].reply.state, 'send-attempted');
  assert.equal(history.entries[0].reply.decision, 'accept');
  assert.equal(history.entries[0].hostApplied, 'unknown');
});
test('wrong task, session, turn, request identity or archive filename cannot be borrowed', async () => {
  const { root, directory } = await archived();
  for (const other of [
    { ...request, taskId: 'another' },
    { ...request, input: { ...request.input, session: operation } },
    { ...request, input: { ...request.input, id: session } },
  ])
    assert.equal((await readHostApprovals(root, directory, other, turn)).status, 'unavailable');
  assert.equal((await readHostApprovals(root, directory, request, 'other')).status, 'unavailable');
  assert.equal((await readHostApprovals(root, directory, request, null)).status, 'unavailable');
  const bytes = await readFile(join(root, directory, `approval-${sha256(key)}.json`));
  await writeFile(join(root, directory, `approval-${'a'.repeat(64)}.json`), bytes);
  assert.equal((await readHostApprovals(root, directory, request, turn)).status, 'unavailable');
});
test('damaged and differently bound replies are unavailable without promoting a prior decision', async () => {
  const { root, directory, digest } = await archived();
  for (const overrides of [
    { approvalDigest: 'f'.repeat(64) },
    { turn: 'other' },
    { request: '"other"' },
    { decision: 'acceptForSession' },
  ]) {
    await reserve(root, directory, digest, overrides);
    const history = await readHostApprovals(root, directory, request, turn);
    assert.equal(history.status, 'available');
    assert.equal(history.entries[0].reply.state, 'unavailable');
    assert.equal(history.entries[0].reply.decision, null);
    assert.equal(history.entries[0].hostApplied, 'unknown');
  }
});
test('orphan, malformed, oversized and symlinked approval records are explicit unavailable observations', async () => {
  for (const kind of ['orphan', 'malformed', 'oversized', 'symlink']) {
    const { root, directory } = await fixture(),
      file = join(root, directory, `approval-${sha256(key)}.json`);
    if (kind === 'orphan')
      await writeFile(join(root, directory, `approval-send-${sha256(key)}.json`), '{}');
    if (kind === 'malformed') await writeFile(file, '{"private":');
    if (kind === 'oversized') await writeFile(file, 'x'.repeat(16 * 1024 + 1));
    if (kind === 'symlink') {
      const outside = join(root, 'outside');
      await writeFile(outside, '{}');
      await symlink(outside, file);
    }
    const history = await readHostApprovals(root, directory, request, turn);
    assert.equal(history.status, 'unavailable', kind);
    assert.equal(JSON.stringify(history).includes('private'), false);
  }
});
test('approval history stops at bounded file counts and does not inspect unrelated records', async () => {
  const { root, directory } = await archived();
  for (let i = 0; i < 65; i++)
    await writeFile(join(root, directory, `approval-${sha256(`other-${i}`)}.json`), '{}');
  assert.equal((await readHostApprovals(root, directory, request, turn)).status, 'unavailable');
});
