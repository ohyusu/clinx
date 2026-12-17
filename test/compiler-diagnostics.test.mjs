import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import vm from 'node:vm';
import { fixture, cli, put, json, contract } from './helpers.mjs';
import {
  parseTypeScriptDiagnostics as parse,
  compareCompilerDiagnostics as compare,
} from '../dist/compiler-diagnostics.js';
import { compareReceiptDiagnostics, inspectReceiptArtifacts } from '../dist/review-receipts.js';
import { startReview } from '../dist/review.js';
import { reviewExecutions } from '../dist/review-execution.js';
import { previewBoundChecks } from '../dist/verify.js';
import { openWorkspace } from '../dist/workspace.js';
import { comparisonHtml, comparisonPolicy } from '../dist/review-comparison-ui.js';
import { sha256 } from '../dist/files.js';
const line = (file = 'src/main.ts', position = '1,2', message = 'Expected a string') =>
  `${file}(${position}): error TS2322: ${message}\n`;

test('plain compiler parser retains locations, global errors and indented details without normalizing identity', () => {
  const entries = parse(
    line('C:\\space (x)\\main.ts', '12,3') +
      '  Detail one\r\n    Detail two\r\n\nerror TS5058: Project unavailable\n',
  );
  assert.equal(entries.length, 2);
  assert.equal(entries[0].file, 'C:\\space (x)\\main.ts');
  assert.equal(entries[0].line, 12);
  assert.equal(entries[0].message, 'Expected a string\n  Detail one\n    Detail two');
  assert.equal(entries[1].file, null);
  assert.equal(entries[1].line, null);
  assert.deepEqual(parse('\n \n'), []);
});
test('parser rejects controls, unknown wrappers, malformed positions and bounded input excess', () => {
  for (const text of [
    'Build failed\n' + line(),
    line() + 'Found 1 error.\n',
    '\x1b[31m' + line(),
    line('x', '0,1'),
    line('x', '9007199254740992,1'),
    ' lone continuation\n',
    '\r',
    line() + '\u0000',
  ])
    assert.throws(() => parse(text));
  assert.throws(() => parse(line().repeat(5001)), /5000/);
  assert.throws(() => parse('x'.repeat(8 * 1024 * 1024 + 1)), /8 MiB/);
});
test('diagnostic comparison preserves duplicates and full identities, ignoring only locations', () => {
  const left = parse(
    line('a.ts') + line('a.ts', '3,4') + line('gone.ts') + line('case.ts', '1,1', 'Case'),
  );
  const right = parse(line('a.ts', '99,1') + line('new.ts') + line('case.ts', '1,1', 'case'));
  const result = compare(left, right);
  assert.deepEqual(result.counts, { added: 2, removed: 3, unchanged: 1 });
  const row = result.rows.find((r) => r.file === 'a.ts');
  assert.equal(row.transition, 'decreased');
  assert.equal(row.before, 2);
  assert.equal(row.after, 1);
  assert.deepEqual(row.locations.right, [{ line: 99, column: 1 }]);
  const long = 'm'.repeat(4200);
  const longResult = compare(
    parse(line('long.ts', '1,1', long + 'a')),
    parse(line('long.ts', '1,1', long + 'b')),
  );
  assert.deepEqual(longResult.counts, { added: 1, removed: 1, unchanged: 0 });
  assert.equal(longResult.rows[0].message, longResult.rows[1].message);
  assert.notEqual(longResult.rows[0].identityDigest, longResult.rows[1].identityDigest);
  assert.ok(longResult.rows.every((r) => r.shortened));
});
test('all diagnostics count before display bounds and extra duplicate positions stay explicit', () => {
  const left = parse(
    Array.from({ length: 230 }, (_, i) => line(`src/${i}.ts`)).join('') +
      line('repeat.ts').repeat(12),
  );
  const r = compare(left, left);
  assert.equal(r.counts.unchanged, 242);
  assert.equal(r.rows.length, 200);
  assert.equal(r.omitted, 31);
  const repeats = compare(parse(line().repeat(12)), parse(line().repeat(14))).rows[0];
  assert.equal(repeats.transition, 'increased');
  assert.equal(repeats.locations.left.length, 10);
  assert.equal(repeats.locations.omittedLeft, 2);
  assert.equal(repeats.locations.omittedRight, 4);
});
async function setup(t) {
  const root = await fixture((c) => {
    c.checks[0].result = { format: 'exit-code' };
    c.checks[0].command = [
      process.execPath,
      '-e',
      'const f=require("fs");process.stdout.write(f.readFileSync("src/output.txt"));process.exitCode=Number(f.readFileSync("src/exit.txt","utf8"));',
    ];
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
async function select(root, receipt, operation) {
  const r = await inspectReceiptArtifacts(root, 'change', receipt, operation);
  return {
    receipt,
    digest: r.receiptDigest,
    check: 0,
    artifact: 0,
    ...(operation ? { operation, operationDigest: r.basis.operationDigest } : {}),
  };
}
async function save(root, text, exit = 2) {
  await put(join(root, 'src/output.txt'), text);
  await put(join(root, 'src/exit.txt'), String(exit));
  const r = cli(root, 'verify', 'change', '--run');
  assert.ok(r.out.receipt, r.err);
  return select(root, r.out.receipt);
}

test('archived comparison is read only, retains failed checks and rejects missing or corrupted output', async (t) => {
  const root = await setup(t),
    left = await save(root, line() + line('gone.ts')),
    right = await save(root, line('src/main.ts', '20,1'));
  const before = await readFile(join(root, left.receipt)),
    runs = await readdir(join(root, '.clinx/runs'));
  const value = await compareReceiptDiagnostics(root, 'change', left, right);
  assert.deepEqual(value.counts, { added: 0, removed: 1, unchanged: 1 });
  assert.equal(value.right.observation, 'fail');
  assert.equal(value.right.exitCode, 2);
  assert.equal(value.applicability, 'not-checked');
  assert.equal(value.differences.sources, true);
  assert.deepEqual(await readFile(join(root, left.receipt)), before);
  assert.deepEqual(await readdir(join(root, '.clinx/runs')), runs);
  const emptyFail = await save(root, '');
  await assert.rejects(
    compareReceiptDiagnostics(root, 'change', right, emptyFail),
    /Empty compiler/,
  );
  const emptyPass = await save(root, '', 0);
  assert.equal(
    (await compareReceiptDiagnostics(root, 'change', right, emptyPass)).counts.removed,
    1,
  );
  await assert.rejects(
    compareReceiptDiagnostics(root, 'change', emptyPass, emptyPass),
    /At least one/,
  );
  for (const content of ['Unsupported wrapper\n' + line(), Buffer.from([0xff])]) {
    const bad = await save(root, content);
    await assert.rejects(compareReceiptDiagnostics(root, 'change', left, bad));
  }
  const r = JSON.parse(await readFile(join(root, right.receipt), 'utf8'));
  for (const edit of [
    (r) => (r.checks[0].outputTruncated = true),
    (r) => (r.checks[0].execution = 'interrupted'),
    (r) => (r.checks[0].artifacts[0].path = '../escape'),
    (r) => (r.definitionDigest = '0'.repeat(64)),
  ]) {
    const copy = structuredClone(r);
    edit(copy);
    await json(join(root, right.receipt), copy);
    const fresh = await select(root, right.receipt);
    await assert.rejects(compareReceiptDiagnostics(root, 'change', left, fresh));
  }
  await json(join(root, right.receipt), r);
  await assert.rejects(
    compareReceiptDiagnostics(root, 'change', left, { ...right, digest: '0'.repeat(64) }),
    /changed/,
  );
  const intact = await select(root, right.receipt);
  await put(join(root, dirname(right.receipt), r.checks[0].artifacts[0].path), 'tampered');
  await assert.rejects(compareReceiptDiagnostics(root, 'change', left, intact), /integrity/);
});

test('compiler comparison retains historical ownership and changed task context without promoting applicability', async (t) => {
  const root = await setup(t);
  await put(join(root, 'src/output.txt'), line());
  await put(join(root, 'src/exit.txt'), '2');
  const manager = reviewExecutions(root);
  t.after(() => manager.stop());
  const id = randomUUID(),
    preview = await previewBoundChecks(await openWorkspace(root), 'change');
  await manager.start('change', {
    id,
    claim: 'local',
    expectedDigest: preview.digest,
    allowExternal: false,
  });
  let r;
  for (let i = 0; i < 200; i++) {
    r = await manager.inspect('change', id);
    if (r.state === 'finished') break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(r.state, 'finished');
  const old = await select(root, r.receipt, id);
  await json(join(root, 'clinx/tasks/change/contract.json'), {
    ...contract(),
    outcome: 'Revised consumer outcome',
  });
  const current = await save(root, line());
  const result = await compareReceiptDiagnostics(root, 'change', old, current);
  assert.equal(result.differences.task, true);
  assert.equal(result.applicability, 'not-checked');
  await assert.rejects(
    compareReceiptDiagnostics(
      root,
      'change',
      { ...old, operation: undefined, operationDigest: undefined },
      current,
    ),
    /does not match/,
  );
  const file = join(root, '.clinx/review-operations/change', id, 'request.json');
  await put(file, (await readFile(file, 'utf8')) + '\n');
  await assert.rejects(compareReceiptDiagnostics(root, 'change', old, current), /changed/);
});

test('diagnostic endpoint is authenticated, same-origin, bounded and exposes a CSP-bound opt-in page', async (t) => {
  const root = await setup(t),
    left = await save(root, line()),
    right = await save(root, line('other.ts')),
    server = await startReview(root);
  t.after(() => server.stop());
  const endpoint =
    server.origin +
    '/tasks/change/api/diagnostic-comparison?' +
    new URLSearchParams({ left: JSON.stringify(left), right: JSON.stringify(right) });
  const headers = {
    Authorization: 'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
  };
  assert.equal((await fetch(endpoint)).status, 401);
  const response = await fetch(endpoint, { headers });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).counts, { added: 1, removed: 1, unchanged: 0 });
  assert.equal((await fetch(endpoint + '&left={}', { headers })).status, 400);
  assert.equal(
    (await fetch(endpoint, { headers: { ...headers, Origin: 'https://invalid.example' } })).status,
    403,
  );
  const page = await fetch(server.origin + '/tasks/change/diagnostic-comparison');
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('content-security-policy'), comparisonPolicy);
  for (const locale of ['en', 'zh-CN']) {
    const html = comparisonHtml(locale, true),
      script = html.match(/<script>([\s\S]*)<\/script>/)[1];
    new vm.Script(script);
    assert.ok(comparisonPolicy.includes(Buffer.from(sha256(script), 'hex').toString('base64')));
    assert.match(html, /data-comparison="diagnostics"/);
  }
});
