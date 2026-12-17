import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile, symlink, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fixture, cli, json, put, contract } from './helpers.mjs';
import { receiptIndex } from '../dist/review-receipts.js';
import { startReview } from '../dist/review.js';
import { reviewExecutions } from '../dist/review-execution.js';
import { previewBoundChecks } from '../dist/verify.js';
import { openWorkspace } from '../dist/workspace.js';

async function operationFixture(t) {
  const root = await fixture(),
    manager = reviewExecutions(root);
  t.after(() => manager.stop());
  const preview = await previewBoundChecks(await openWorkspace(root), 'change');
  const operation = randomUUID();
  await manager.start('change', {
    id: operation,
    claim: 'local',
    expectedDigest: preview.digest,
    allowExternal: false,
  });
  let result;
  for (let i = 0; i < 200; i++) {
    result = await manager.inspect('change', operation);
    if (result.state === 'finished') break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(result.state, 'finished');
  return {
    root,
    operation,
    path: result.receipt,
    requestPath: join(root, '.clinx/review-operations/change', operation, 'request.json'),
  };
}

test('original operation logs survive changed claims and unavailable references without promoting acceptance', async (t) => {
  const { inspectReceiptArtifacts, receiptArtifact } = await import('../dist/review-receipts.js');
  const { root, operation, path } = await operationFixture(t);
  const archive = await readFile(join(root, path));
  let index = await inspectReceiptArtifacts(root, 'change', path, operation);
  assert.equal(index.basis.currentTask, 'matches');
  await json(join(root, 'clinx/tasks/change/contract.json'), {
    ...contract(),
    claims: ['revised'],
    defaultClaim: 'revised',
    obligations: [
      {
        id: 'next',
        description: 'Revised condition',
        claims: ['revised'],
        external: 'Actual observation required',
      },
    ],
  });
  await assert.rejects(inspectReceiptArtifacts(root, 'change', path), /does not match/);
  index = await inspectReceiptArtifacts(root, 'change', path, operation);
  assert.equal(index.basis.currentTask, 'changed');
  assert.equal(index.applicability, 'not-checked');
  assert.ok(!('verdict' in index));
  const file = await receiptArtifact(
    root,
    'change',
    path,
    0,
    0,
    index.receiptDigest,
    true,
    operation,
    index.basis.operationDigest,
  );
  assert.ok(file.bytes.length > 0);
  await json(join(root, 'clinx/tasks/change/contract.json'), {
    ...contract(),
    context: [{ path: 'missing.md', why: 'Not currently available' }],
  });
  index = await inspectReceiptArtifacts(root, 'change', path, operation);
  assert.equal(index.basis.currentTask, 'unavailable');
  await receiptArtifact(
    root,
    'change',
    path,
    0,
    0,
    index.receiptDigest,
    true,
    operation,
    index.basis.operationDigest,
  );
  assert.deepEqual(await readFile(join(root, path)), archive);
  assert.equal(
    (await readdir(join(root, '.clinx/runs'))).length,
    1,
    'reading never replays execution',
  );
});

test('historical file reads pin request bytes and reject cross-task, mismatched and unsafe operation records', async (t) => {
  const { inspectReceiptArtifacts, receiptArtifact } = await import('../dist/review-receipts.js');
  const { root, operation, path, requestPath } = await operationFixture(t);
  const request = JSON.parse(await readFile(requestPath, 'utf8'));
  const index = await inspectReceiptArtifacts(root, 'change', path, operation);
  const read = () =>
    receiptArtifact(
      root,
      'change',
      path,
      0,
      0,
      index.receiptDigest,
      true,
      operation,
      index.basis.operationDigest,
    );
  await assert.rejects(
    receiptArtifact(root, 'change', path, 0, 0, index.receiptDigest, true, operation),
    /operation binding/,
  );
  await put(requestPath, JSON.stringify(request) + '\n\n');
  await assert.rejects(read(), /Operation changed/);
  for (const mutate of [
    (x) => (x.taskId = 'other'),
    (x) => (x.input.id = randomUUID()),
    (x) => (x.runId = randomUUID()),
    (x) => (x.input.claim = 'other'),
    (x) => (x.taskDigest = '0'.repeat(64)),
    (x) => (x.definition.checks[0].command = ['false']),
  ]) {
    const changed = structuredClone(request);
    mutate(changed);
    await json(requestPath, changed);
    await assert.rejects(inspectReceiptArtifacts(root, 'change', path, operation), /does not bind/);
  }
  await put(requestPath, '{private-invalid-body');
  await assert.rejects(
    inspectReceiptArtifacts(root, 'change', path, operation),
    (error) =>
      /Invalid operation JSON/.test(error.message) &&
      !error.message.includes('private-invalid-body'),
  );
  await put(requestPath, ' '.repeat(256 * 1024 + 1));
  await assert.rejects(inspectReceiptArtifacts(root, 'change', path, operation), /bounded file/);
  await json(requestPath, request);
  const copy = join(root, 'request-copy.json');
  await json(copy, request);
  await rm(requestPath);
  await symlink(copy, requestPath);
  await assert.rejects(inspectReceiptArtifacts(root, 'change', path, operation), /Symlink/);
  await assert.rejects(inspectReceiptArtifacts(root, 'change', path, '../escape'));
  await json(join(root, 'clinx/tasks/other/contract.json'), { ...contract(), id: 'other' });
  await assert.rejects(inspectReceiptArtifacts(root, 'other', path, operation));
});

test('operation-scoped HTTP artifact reads remain authenticated and reject altered suffixes and selector misuse', async (t) => {
  const { root, operation, path } = await operationFixture(t);
  await json(join(root, 'clinx/tasks/change/contract.json'), {
    ...contract(),
    title: 'Changed after execution',
  });
  const server = await startReview(root);
  t.after(() => server.stop());
  const route = '/tasks/change/api/receipt-artifacts';
  const query = new URLSearchParams({ receipt: path, operation });
  assert.equal((await fetch(server.origin + route + '?' + query)).status, 401);
  const response = await get(server, route + '?' + query);
  assert.equal(response.status, 200);
  const data = response.data;
  assert.equal(data.basis.currentTask, 'changed');
  query.set('digest', data.receiptDigest);
  query.set('operationDigest', data.basis.operationDigest);
  query.set('preview', '1');
  const headers = {
    Authorization: 'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
  };
  const url = server.origin + route + '/0/0?' + query;
  assert.equal((await fetch(url, { headers })).status, 200);
  assert.equal((await fetch(url + '&operation=' + operation, { headers })).status, 400);
  const missing = new URL(url);
  missing.searchParams.delete('operationDigest');
  assert.equal((await fetch(missing, { headers })).status, 400);
  missing.searchParams.set('operationDigest', data.basis.operationDigest);
  missing.searchParams.delete('operation');
  assert.equal((await fetch(missing, { headers })).status, 400);
  await put(join(root, path, '..', data.checks[0].artifacts[0].path), 'tampered');
  const bad = await fetch(url, { headers });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /integrity mismatch/);
});
const run = (root) => {
  const r = cli(root, 'verify', 'change', '--run');
  assert.equal(r.status, 0, r.err);
  return r.out;
};
const get = async (server, path) => {
  const response = await fetch(server.origin + path, {
    headers: {
      Authorization:
        'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
    },
  });
  return { status: response.status, data: await response.json() };
};

test('receipt discovery lists only full current task bindings and never calls verification', async () => {
  const root = await fixture();
  assert.deepEqual((await receiptIndex(root, 'change')).records, []);
  assert.ok(!(await readdir(root)).includes('.clinx'));
  const a = run(root);
  await json(join(root, 'clinx/tasks/other/contract.json'), { ...contract(), id: 'other' });
  assert.equal(cli(root, 'verify', 'other', '--run').status, 0);
  const before = await readdir(join(root, '.clinx/runs'));
  const index = await receiptIndex(root, 'change');
  assert.equal(index.records.length, 1);
  assert.equal(index.records[0].path, a.receipt);
  assert.equal(index.applicability, 'not-checked');
  assert.ok(!('verdict' in index.records[0]));
  assert.deepEqual(await readdir(join(root, '.clinx/runs')), before);
  await put(join(root, 'src/input.txt'), 'changed source');
  assert.equal(
    (await receiptIndex(root, 'change')).records.length,
    1,
    'source drift does not erase historical runs; explicit reconciliation decides applicability',
  );
  await json(join(root, 'clinx/tasks/change/contract.json'), {
    ...contract(),
    title: 'Revised agreement',
  });
  assert.equal(
    (await receiptIndex(root, 'change')).records.length,
    0,
    'older agreement is not attributed to a new digest',
  );
});

test('receipt discovery retains damaged and oversized diagnostics and rejects symlink reads', async () => {
  const root = await fixture(),
    runResult = run(root),
    receipt = JSON.parse(await readFile(join(root, runResult.receipt), 'utf8'));
  const bad = randomUUID(),
    big = randomUUID(),
    link = randomUUID(),
    mismatch = randomUUID();
  await put(join(root, '.clinx/runs', bad, 'receipt.json'), '{PRIVATE_INVALID_BODY');
  await put(join(root, '.clinx/runs', big, 'receipt.json'), 'x'.repeat(256 * 1024 + 1));
  await symlink(join(root, runResult.receipt, '..'), join(root, '.clinx/runs', link));
  await json(join(root, '.clinx/runs', mismatch, 'receipt.json'), receipt);
  const index = await receiptIndex(root, 'change');
  assert.equal(index.records.length, 1);
  assert.equal(index.issues.length, 4);
  assert.doesNotMatch(JSON.stringify(index), /PRIVATE_INVALID_BODY/);
  assert.match(JSON.stringify(index), /identity mismatch/);
});

test('receipt metadata discovery has a directory bound and explicit truncation', async () => {
  const root = await fixture(),
    saved = run(root),
    receipt = JSON.parse(await readFile(join(root, saved.receipt), 'utf8'));
  for (let i = 0; i < 65; i++) {
    const id = randomUUID();
    await json(join(root, '.clinx/runs', id, 'receipt.json'), { ...receipt, runId: id });
  }
  const index = await receiptIndex(root, 'change');
  assert.equal(index.inspected, 64);
  assert.equal(index.records.length, 64);
  assert.equal(index.truncated, true);
});

test('visual evidence selection is per-request, reconciles drift and can clear startup defaults', async (t) => {
  const root = await fixture(),
    saved = run(root),
    server = await startReview(root, 'change', { receipt: saved.receipt });
  t.after(() => server.stop());
  const before = await readdir(join(root, '.clinx/runs'));
  assert.equal((await get(server, '/api/receipts')).data.records[0].path, saved.receipt);
  const selected = '/api/delivery?receipt=' + encodeURIComponent(saved.receipt) + '&claim=local';
  assert.equal((await get(server, selected)).data.delivery.receipt.verdict.decision, 'supported');
  assert.equal(
    (await get(server, '/api/delivery?receipt=&claim=local')).data.delivery.receipt.state,
    'not-selected',
  );
  assert.equal(
    (await get(server, '/api/delivery')).data.delivery.receipt.path,
    saved.receipt,
    'one request does not mutate launch defaults or another tab',
  );
  await put(join(root, 'src/input.txt'), 'drift');
  const stale = await get(server, selected);
  assert.equal(stale.data.delivery.receipt.verdict.applicability, 'stale');
  assert.notEqual(stale.data.delivery.receipt.verdict.decision, 'supported');
  assert.deepEqual(await readdir(join(root, '.clinx/runs')), before);
});

test('visual evidence selection rejects invalid queries and never reads outside the workspace', async (t) => {
  const root = await fixture(),
    saved = run(root),
    server = await startReview(root);
  t.after(() => server.stop());
  for (const query of [
    'run=true',
    'claim=local&claim=other',
    'receipt=%20',
    'claim=unknown',
    'receipt=' + 'x'.repeat(8300),
  ]) {
    const result = await get(server, '/tasks/change/api/delivery?' + query);
    assert.equal(result.status, 400, query.slice(0, 60));
  }
  const escaped = await get(server, '/tasks/change/api/delivery?receipt=../outside.json');
  assert.equal(escaped.data.delivery.receipt.state, 'unreadable');
  assert.match(escaped.data.delivery.receipt.issue, /escapes/);
  const linked = '.clinx/linked-receipt.json';
  await symlink(join(root, saved.receipt), join(root, linked));
  assert.equal(
    (await get(server, '/tasks/change/api/delivery?receipt=' + encodeURIComponent(linked))).data
      .delivery.receipt.state,
    'unreadable',
  );
  await rm(join(root, saved.receipt));
  assert.equal(
    (await get(server, '/tasks/change/api/delivery?receipt=' + encodeURIComponent(saved.receipt)))
      .data.delivery.receipt.state,
    'unreadable',
  );
  assert.equal((await fetch(server.origin + '/tasks/change/api/receipts')).status, 401);
});

test('receipt discovery stops before its byte budget is exhausted', async () => {
  const root = await fixture(),
    saved = run(root),
    receipt = JSON.parse(await readFile(join(root, saved.receipt), 'utf8'));
  receipt.checks[0].reason = 'x'.repeat(200000);
  for (let i = 0; i < 25; i++) {
    const id = randomUUID();
    await json(join(root, '.clinx/runs', id, 'receipt.json'), { ...receipt, runId: id });
  }
  const index = await receiptIndex(root, 'change');
  assert.equal(index.truncated, true);
  assert.ok(index.inspected < 26);
  assert.ok(index.records.length > 1);
  assert.ok(
    Buffer.byteLength(JSON.stringify(index)) < 65536,
    'large saved prose is not copied into discovery metadata',
  );
});

test('receipt file inspection preserves actual failed output and remains separate from source applicability', async () => {
  const { inspectReceiptArtifacts, receiptArtifact } = await import('../dist/review-receipts.js');
  const root = await fixture((c) => {
    c.checks[0].command = [
      process.execPath,
      '-e',
      "console.error('ORIGINAL failure <script>alert(1)</script>');process.exit(7)",
    ];
  });
  const failed = cli(root, 'verify', 'change', '--run');
  assert.equal(failed.out.verdict.decision, 'failed');
  const path = failed.out.receipt;
  const index = await inspectReceiptArtifacts(root, 'change', path);
  assert.equal(index.applicability, 'not-checked');
  assert.equal(index.integrity, 'not-checked');
  assert.equal(index.checks[0].exitCode, 7);
  assert.equal(index.checks[0].observation, 'fail');
  assert.match(index.checks[0].reason, /7/);
  assert.match(index.taskDigest, /^[a-f0-9]{64}$/);
  assert.equal(index.decision, undefined);
  const stderr = index.checks[0].artifacts.findIndex((a) => a.path.endsWith('.stderr'));
  const before = await readFile(join(root, path));
  await put(join(root, 'src/input.txt'), 'source changed');
  const read = await receiptArtifact(root, 'change', path, 0, stderr, index.receiptDigest, true);
  assert.equal(read.bytes.toString(), 'ORIGINAL failure <script>alert(1)</script>\n');
  assert.match(read.filename, /\.bin$/);
  assert.deepEqual(await readFile(join(root, path)), before);
  const empty = await receiptArtifact(root, 'change', path, 0, 0, index.receiptDigest, true);
  assert.equal(empty.bytes.length, 0);
});

test('receipt file reads reject wrong task, changed agreement, metadata changes and run identity mismatch', async () => {
  const { inspectReceiptArtifacts, receiptArtifact } = await import('../dist/review-receipts.js');
  const root = await fixture(),
    saved = run(root),
    index = await inspectReceiptArtifacts(root, 'change', saved.receipt);
  await json(join(root, 'clinx/tasks/other/contract.json'), { ...contract(), id: 'other' });
  await assert.rejects(inspectReceiptArtifacts(root, 'other', saved.receipt), /does not match/);
  const original = await readFile(join(root, saved.receipt), 'utf8');
  await put(join(root, saved.receipt), original + '\n');
  await assert.rejects(
    receiptArtifact(root, 'change', saved.receipt, 0, 0, index.receiptDigest),
    /changed since/,
  );
  await json(join(root, saved.receipt), { ...JSON.parse(original), runId: randomUUID() });
  await assert.rejects(inspectReceiptArtifacts(root, 'change', saved.receipt), /identity mismatch/);
  await put(join(root, saved.receipt), original);
  await json(join(root, 'clinx/tasks/change/contract.json'), {
    ...contract(),
    title: 'New agreement',
  });
  await assert.rejects(
    receiptArtifact(root, 'change', saved.receipt, 0, 0, index.receiptDigest),
    /does not match/,
  );
});

test('receipt artifacts refuse changed, missing, escaping and symlinked files without source fallback', async () => {
  const { inspectReceiptArtifacts, receiptArtifact } = await import('../dist/review-receipts.js');
  const root = await fixture(),
    saved = run(root),
    index = await inspectReceiptArtifacts(root, 'change', saved.receipt);
  const path = join(root, saved.receipt, '..', index.checks[0].artifacts[0].path);
  await put(path, 'tampered');
  await assert.rejects(
    receiptArtifact(root, 'change', saved.receipt, 0, 0, index.receiptDigest),
    /integrity mismatch/,
  );
  await rm(path);
  await assert.rejects(
    receiptArtifact(root, 'change', saved.receipt, 0, 0, index.receiptDigest),
    /ENOENT/,
  );
  await symlink(join(root, 'src/input.txt'), path);
  await assert.rejects(
    receiptArtifact(root, 'change', saved.receipt, 0, 0, index.receiptDigest),
    /Symlink/,
  );
  const receipt = JSON.parse(await readFile(join(root, saved.receipt), 'utf8'));
  receipt.checks[0].artifacts[0].path = '../../../src/input.txt';
  await json(join(root, saved.receipt), receipt);
  const changed = await inspectReceiptArtifacts(root, 'change', saved.receipt);
  await assert.rejects(
    receiptArtifact(root, 'change', saved.receipt, 0, 0, changed.receiptDigest),
    /escape/i,
  );
  await assert.rejects(
    inspectReceiptArtifacts(root, 'change', 'src/input.txt'),
    /Select a receipt/,
  );
});

test('receipt artifact indices, duplicate bindings and size limits are enforced', async () => {
  const { inspectReceiptArtifacts, receiptArtifact } = await import('../dist/review-receipts.js');
  const { sha256 } = await import('../dist/files.js');
  const root = await fixture(),
    saved = run(root);
  const receipt = JSON.parse(await readFile(join(root, saved.receipt), 'utf8'));
  const path = join(root, saved.receipt, '..', receipt.checks[0].artifacts[0].path);
  for (const size of [65537, 8 * 1024 * 1024 + 1]) {
    const bytes = Buffer.alloc(size, 65);
    await put(path, bytes);
    receipt.checks[0].artifacts[0].sha256 = sha256(bytes);
    await json(join(root, saved.receipt), receipt);
    const index = await inspectReceiptArtifacts(root, 'change', saved.receipt);
    if (size === 65537) {
      const preview = await receiptArtifact(
        root,
        'change',
        saved.receipt,
        0,
        0,
        index.receiptDigest,
        true,
      );
      assert.equal(preview.bytes.length, 65536);
      assert.equal(preview.totalBytes, size);
      assert.equal(preview.previewTruncated, true);
    } else {
      await assert.rejects(
        receiptArtifact(root, 'change', saved.receipt, 0, 0, index.receiptDigest, true),
        /Not a regular bounded file/,
      );
    }
    if (size === 65537)
      assert.equal(
        (await receiptArtifact(root, 'change', saved.receipt, 0, 0, index.receiptDigest)).bytes
          .length,
        size,
      );
    else
      await assert.rejects(
        receiptArtifact(root, 'change', saved.receipt, 0, 0, index.receiptDigest),
        /Not a regular bounded file/,
      );
    await assert.rejects(
      receiptArtifact(root, 'change', saved.receipt, -1, 0, index.receiptDigest),
      /index/,
    );
    await assert.rejects(
      receiptArtifact(root, 'change', saved.receipt, 0, 999, index.receiptDigest),
      /not declared/,
    );
  }
  receipt.checks[0].artifacts.push(receipt.checks[0].artifacts[0]);
  await json(join(root, saved.receipt), receipt);
  await assert.rejects(inspectReceiptArtifacts(root, 'change', saved.receipt), /Duplicate/);
});

test('authenticated task-scoped receipt downloads return unchanged inert bytes and enforce query boundaries', async (t) => {
  const root = await fixture(),
    saved = run(root),
    server = await startReview(root);
  t.after(() => server.stop());
  const route = '/tasks/change/api/receipt-artifacts',
    query = '?receipt=' + encodeURIComponent(saved.receipt);
  const auth = {
    Authorization: 'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
  };
  assert.equal((await fetch(server.origin + route + query)).status, 401);
  const index = (await get(server, route + query)).data;
  const url = server.origin + route + '/0/0' + query + '&digest=' + index.receiptDigest;
  const response = await fetch(url, { headers: auth });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/octet-stream');
  assert.match(response.headers.get('content-disposition'), /^attachment; filename=".*\.bin"$/);
  assert.match(response.headers.get('content-security-policy'), /sandbox/);
  assert.deepEqual(
    Buffer.from(await response.arrayBuffer()),
    await readFile(join(root, saved.receipt, '..', 'unit.stdout')),
  );
  assert.equal((await fetch(url + '&preview=1&preview=1', { headers: auth })).status, 400);
  assert.equal((await fetch(url + '&preview=0', { headers: auth })).status, 400);
  assert.equal((await fetch(url + '&unknown=1', { headers: auth })).status, 400);
  assert.equal((await get(server, route + query + '&receipt=x')).status, 400);
  assert.notEqual((await get(server, '/tasks/other/api/receipt-artifacts' + query)).status, 200);
});

test('large preview verifies the unseen suffix and reports its bounds over HTTP', async (t) => {
  const { sha256 } = await import('../dist/files.js');
  const root = await fixture(),
    saved = run(root),
    server = await startReview(root);
  t.after(() => server.stop());
  const receipt = JSON.parse(await readFile(join(root, saved.receipt), 'utf8'));
  const artifact = receipt.checks[0].artifacts[0];
  const file = join(root, saved.receipt, '..', artifact.path);
  const bytes = Buffer.from('source.ts(1,2): error TS1005: expected token\n'.repeat(2000));
  artifact.sha256 = sha256(bytes);
  await put(file, bytes);
  await json(join(root, saved.receipt), receipt);
  const route = '/tasks/change/api/receipt-artifacts';
  const query = '?receipt=' + encodeURIComponent(saved.receipt);
  const index = (await get(server, route + query)).data;
  const url =
    server.origin + route + '/0/0' + query + '&digest=' + index.receiptDigest + '&preview=1';
  const headers = {
    Authorization: 'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
  };
  const result = await fetch(url, { headers });
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('x-clinx-artifact-bytes'), String(bytes.length));
  assert.equal(result.headers.get('x-clinx-preview-truncated'), 'true');
  assert.deepEqual(Buffer.from(await result.arrayBuffer()), bytes.subarray(0, 65536));
  bytes[bytes.length - 1] = 0;
  await put(file, bytes);
  const tampered = await fetch(url, { headers });
  assert.equal(tampered.status, 400);
  assert.match((await tampered.json()).error, /integrity mismatch/);
});

test('JUnit file navigation uses full verified archives and preserves nonzero command outcome', async (t) => {
  const body =
    '<testsuite tests="2"><testcase name="works"/><system-out>' +
    'x'.repeat(70000) +
    '</system-out><testcase name="last"><error message="&lt;script&gt;broken&lt;/script&gt;"/></testcase></testsuite>';
  const root = await fixture((c) => {
    c.checks[0].command = [process.execPath, 'src/emit.cjs'];
  });
  await put(
    join(root, 'src/emit.cjs'),
    `process.stdout.write(${JSON.stringify(body)});process.exitCode=2`,
  );
  const result = cli(root, 'verify', 'change', '--run');
  const server = await startReview(root);
  t.after(() => server.stop());
  const route = '/tasks/change/api/receipt-artifacts',
    query = new URLSearchParams({ receipt: result.out.receipt });
  const index = (await get(server, route + '?' + query)).data;
  query.set('digest', index.receiptDigest);
  query.set('junit', '1');
  const url = route + '/0/0?' + query;
  assert.equal((await fetch(server.origin + url)).status, 401);
  const before = await readFile(join(root, result.out.receipt));
  const report = await get(server, url);
  assert.equal(report.status, 200);
  assert.deepEqual(report.data.summary, { total: 2, passed: 1, failed: 1, skipped: 0 });
  assert.match(report.data.cases[0].detail, /<script>broken<\/script>/);
  assert.deepEqual(await readFile(join(root, result.out.receipt)), before);
  assert.equal(index.checks[0].exitCode, 2);
  for (const suffix of ['&preview=1', '&junit=1'])
    assert.equal((await get(server, url + suffix)).status, 400);
  query.set('junit', '0');
  assert.equal((await get(server, route + '/0/0?' + query)).status, 400);
  query.set('junit', '1');
  const archive = join(root, result.out.receipt, '..', index.checks[0].artifacts[0].path);
  await put(archive, body.slice(0, -1) + 'X');
  assert.match((await get(server, url)).data.error, /integrity mismatch/);
});

test('JUnit navigation refuses malformed, truncated, interrupted and invalid UTF-8 reports without partial cases', async (t) => {
  const { sha256 } = await import('../dist/files.js');
  const root = await fixture(),
    saved = run(root),
    server = await startReview(root);
  t.after(() => server.stop());
  const original = JSON.parse(await readFile(join(root, saved.receipt), 'utf8'));
  const route = '/tasks/change/api/receipt-artifacts',
    query = new URLSearchParams({ receipt: saved.receipt });
  for (const [bytes, edit] of [
    [Buffer.from('<testsuite><testcase name="bad"><failure/></testcase>'), () => {}],
    [Buffer.from([255]), () => {}],
    [
      Buffer.from('<testsuite><testcase name="valid"/></testsuite>'),
      (c) => (c.outputTruncated = true),
    ],
    [
      Buffer.from('<testsuite><testcase name="valid"/></testsuite>'),
      (c) => (c.execution = 'interrupted'),
    ],
  ]) {
    const receipt = structuredClone(original),
      check = receipt.checks[0];
    edit(check);
    check.artifacts[0].sha256 = sha256(bytes);
    await put(join(root, saved.receipt, '..', check.artifacts[0].path), bytes);
    await json(join(root, saved.receipt), receipt);
    const index = (await get(server, route + '?' + query)).data;
    const reply = await get(
      server,
      route + '/0/0?' + query + '&digest=' + index.receiptDigest + '&junit=1',
    );
    assert.equal(reply.status, 400);
    assert.equal(reply.data.cases, undefined);
  }
});

test('historical JUnit navigation survives task changes but rechecks original operation identity', async (t) => {
  const { root, operation, path } = await operationFixture(t),
    server = await startReview(root);
  t.after(() => server.stop());
  await json(join(root, 'clinx/tasks/change/contract.json'), { ...contract(), title: 'Revised' });
  const route = '/tasks/change/api/receipt-artifacts',
    query = new URLSearchParams({ receipt: path, operation });
  const index = (await get(server, route + '?' + query)).data;
  assert.equal(index.basis.currentTask, 'changed');
  query.set('operationDigest', index.basis.operationDigest);
  query.set('digest', index.receiptDigest);
  query.set('junit', '1');
  const report = await get(server, route + '/0/0?' + query);
  assert.equal(report.status, 200);
  assert.equal(report.data.summary.passed, 1);
  assert.equal(report.data.verdict, undefined);
  query.set('operationDigest', '0'.repeat(64));
  assert.equal((await get(server, route + '/0/0?' + query)).status, 409);
});
