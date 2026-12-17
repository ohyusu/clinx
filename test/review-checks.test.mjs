import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { Script, createContext, runInContext } from 'node:vm';
import { createHash } from 'node:crypto';
import { fixture, config, contract, json, cli } from './helpers.mjs';
import {
  reviewCheckCatalog,
  reviewCheckReferences,
  previewCheckDefinition,
  saveCheckDefinition,
} from '../dist/workspace-checks.js';
import { checksHtml, checksPolicy } from '../dist/review-checks-ui.js';
import { startReview } from '../dist/review.js';
async function request(root, editId = null) {
  const state = await reviewCheckCatalog(root);
  return {
    expectedConfigDigest: state.configDigest,
    editId,
    reason: 'Reviewed the actual entrypoint and result contract',
    check: { ...state.config.checks[0], id: editId ?? 'second', timeoutMs: 30000 },
  };
}
async function save(root, input) {
  const preview = await previewCheckDefinition(root, input);
  return saveCheckDefinition(root, { ...input, expectedPreviewDigest: preview.digest });
}

test('check references page actual agreements and retain unreadable gaps without writes', async () => {
  const root = await fixture();
  for (let i = 0; i < 51; i++) {
    const id = 'copy-' + String(i).padStart(2, '0');
    await json(join(root, 'clinx/tasks', id, 'contract.json'), { ...contract(), id });
  }
  await fs.writeFile(join(root, 'clinx/tasks/copy-02/contract.json'), '{broken');
  await fs.symlink(join(root, 'clinx/tasks/change'), join(root, 'clinx/tasks/link'));
  const first = await reviewCheckReferences(root, 'unit');
  assert.equal(first.scanned, 50);
  assert.equal(first.references.length, 49);
  assert.equal(first.issues[0].id, 'copy-02');
  assert.ok(first.nextAfter);
  const last = await reviewCheckReferences(root, 'unit', first.nextAfter);
  assert.equal(last.scanned, 3);
  assert.equal(last.references.length, 2);
  assert.equal(last.issues[0].id, 'link');
  assert.equal(last.nextAfter, null);
  assert.equal(last.snapshot, false);
  assert.equal(last.executed, false);
  assert.equal((await reviewCheckReferences(root, 'unregistered')).references.length, 0);
  await assert.rejects(reviewCheckReferences(root, '../escape'), /Invalid check ID/);
  await assert.rejects(reviewCheckReferences(root, 'unit', '../escape'), /cursor/);
  assert.ok(!(await fs.readdir(root)).includes('.clinx'));
});

test('check reference API is authenticated, workspace-only and rejects ambiguous selectors', async (t) => {
  const root = await fixture(),
    server = await startReview(root),
    fixed = await startReview(root, 'change');
  t.after(async () => {
    await server.stop();
    await fixed.stop();
  });
  const headers = {
    Authorization: 'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
    Origin: server.origin,
  };
  assert.equal((await fetch(server.origin + '/api/check-references?check=unit')).status, 401);
  const response = await fetch(server.origin + '/api/check-references?check=unit', { headers });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).references[0].id, 'change');
  assert.equal(
    (
      await fetch(server.origin + '/api/check-references?check=unit', {
        headers: { ...headers, Origin: 'https://invalid.example' },
      })
    ).status,
    403,
  );
  for (const query of [
    'check=unit&check=other',
    'check=unit&after=x&after=y',
    'check=unit&run=true',
    'check=../escape',
  ])
    assert.equal(
      (await fetch(server.origin + '/api/check-references?' + query, { headers })).status,
      400,
    );
  assert.equal(
    (await fetch(server.origin + '/tasks/change/api/check-references?check=unit', { headers }))
      .status,
    404,
  );
  const fixedHeaders = {
    Authorization: 'Bearer ' + new URLSearchParams(new URL(fixed.url).hash.slice(1)).get('token'),
  };
  assert.equal(
    (await fetch(fixed.origin + '/api/check-references?check=unit', { headers: fixedHeaders }))
      .status,
    404,
  );
  assert.ok(!(await fs.readdir(root)).includes('.clinx'));
});

function checksClient(hash) {
  const elements = new Map(),
    requests = [],
    events = {};
  let reloads = 0;
  const element = () => ({
    value: '',
    textContent: '',
    hidden: false,
    disabled: false,
    children: [],
    dataset: {},
    classList: { toggle() {} },
    append(...children) {
      this.children.push(...children);
    },
    replaceChildren(...children) {
      this.children = children;
    },
    addEventListener() {},
  });
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  const context = createContext({
    window: {
      addEventListener(name, callback) {
        events[name] = callback;
      },
    },
    document: {
      documentElement: { lang: 'en' },
      getElementById: get,
      createElement: element,
      createTextNode: (text) => ({ textContent: text }),
    },
    URLSearchParams,
    location: {
      hash,
      pathname: '/checks',
      reload() {
        reloads++;
      },
    },
    history: { replaceState() {} },
    sessionStorage: { getItem: () => null },
    fetch: (path) =>
      new Promise((resolve) =>
        requests.push({
          path,
          respond: (data, status = 200) => resolve({ ok: status === 200, json: async () => data }),
        }),
      ),
  });
  runInContext(checksHtml('en').match(/<script>([\s\S]*)<\/script>/)[1], context);
  return {
    get,
    requests,
    events,
    get reloads() {
      return reloads;
    },
    run: (source) => runInContext(source, context),
  };
}

test('check editor keeps return navigation explicit and rejects invalid or superseded task context', async () => {
  const digest = 'a'.repeat(64);
  for (const hash of [
    '#task=../escape&contract=' + digest,
    '#task=one&task=two&contract=' + digest,
    '#task=one',
    '#task=https://invalid.example&contract=' + digest,
  ]) {
    const c = checksClient(hash);
    await c.run('readOrigin()');
    assert.equal(c.requests.length, 0);
    assert.equal(c.get('origin-link').hidden, true);
  }
  const c = checksClient('#task=change&contract=' + digest),
    old = c.run('readOrigin()'),
    current = c.run('readOrigin()');
  c.requests[1].respond({
    task: { id: 'change', title: 'Current task' },
    contractDigest: 'b'.repeat(64),
  });
  await current;
  assert.match(c.get('origin-status').textContent, /agreement changed/);
  assert.equal(c.get('origin-link').href, '/tasks/change/plan');
  c.requests[0].respond({ task: { id: 'change', title: 'Old task' }, contractDigest: digest });
  await old;
  assert.match(c.get('origin-status').textContent, /Current task/);
  const mismatch = c.run('readOrigin()');
  c.requests[2].respond({ task: { id: 'other', title: 'Other task' }, contractDigest: digest });
  await mismatch;
  assert.equal(c.get('origin-link').hidden, true);
  assert.match(c.get('origin-status').textContent, /identity mismatch/);
  const saved = c.run("savedCheck='new-check';readOrigin()");
  c.requests[3].respond({ task: { id: 'change', title: 'Current task' }, contractDigest: digest });
  await saved;
  assert.equal(c.get('origin-link').href, '/tasks/change/plan#check=new-check');
  c.events.hashchange();
  assert.equal(c.reloads, 1);
});

test('a late check reference response cannot replace another selected check', async () => {
  const c = checksClient('');
  const first = c.run("editId='first';readReferences()");
  const next = c.run("editId='next';clearReferences();readReferences()");
  c.requests[1].respond({ check: 'next', scanned: 1, references: [], issues: [], nextAfter: null });
  await next;
  const message = c.get('reference-status').textContent;
  c.requests[0].respond({
    check: 'first',
    scanned: 1,
    references: [{ id: 'change', title: 'Old reference', conditions: 1 }],
    issues: [],
    nextAfter: 'more',
  });
  await first;
  assert.equal(c.get('reference-status').textContent, message);
  assert.equal(c.get('reference-list').children.length, 0);
  assert.equal(c.get('references-next').disabled, true);
});
test('check editor shells compile with CSP and no embedded project text', () => {
  for (const locale of ['en', 'zh-CN']) {
    const html = checksHtml(locale),
      script = html.match(/<script>([\s\S]*)<\/script>/)[1];
    new Script(script);
    assert.ok(
      checksPolicy.includes(
        "'sha256-" + createHash('sha256').update(script).digest('base64') + "'",
      ),
    );
    assert.doesNotMatch(html.split('<script>')[0], /\son\w+=/);
    assert.doesNotMatch(html, /Fixture change/);
  }
});
test('preview never executes candidates; registration preserves other raw configuration and mode and archives exact bytes', async () => {
  const root = await fixture(),
    original = config();
  original.$schema = './schemas/config.schema.json';
  original.context = [
    { path: 'src/input.txt', description: 'Actual existing source', when: ['always'] },
  ];
  await json(join(root, 'clinx.config.json'), original);
  await fs.chmod(join(root, 'clinx.config.json'), 0o640);
  const priorIdentity = await fs.stat(join(root, 'clinx.config.json'));
  const before = await fs.readFile(join(root, 'clinx.config.json')),
    taskBefore = await fs.readFile(join(root, 'clinx/tasks/change/contract.json'));
  const input = await request(root);
  input.check.command = [
    process.execPath,
    '-e',
    "require('fs').writeFileSync('must-not-run','bad')",
  ];
  input.check.result = { format: 'exit-code' };
  const preview = await previewCheckDefinition(root, input);
  assert.equal(preview.executed, false);
  assert.equal(preview.readiness, 'not-checked');
  assert.equal(preview.sourceRoot, await fs.realpath(root));
  assert.deepEqual(await fs.readFile(join(root, 'clinx.config.json')), before);
  assert.ok(!(await fs.readdir(root)).includes('.clinx'));
  const result = await saveCheckDefinition(root, {
    ...input,
    expectedPreviewDigest: preview.digest,
  });
  const after = JSON.parse(await fs.readFile(join(root, 'clinx.config.json')));
  assert.deepEqual(after, { ...original, checks: [...original.checks, preview.check] });
  assert.equal((await fs.stat(join(root, 'clinx.config.json'))).mode & 0o777, 0o640);
  assert.equal((await fs.stat(join(root, 'clinx.config.json'))).uid, priorIdentity.uid);
  assert.equal((await fs.stat(join(root, 'clinx.config.json'))).gid, priorIdentity.gid);
  assert.deepEqual(await fs.readFile(join(root, 'clinx/tasks/change/contract.json')), taskBefore);
  const record = JSON.parse(await fs.readFile(join(root, result.revision)));
  assert.equal(record.previousText, before.toString('utf8'));
  assert.equal(record.phase, 'prepared');
  assert.equal(record.reason, input.reason);
  assert.equal(
    record.nextDigest,
    createHash('sha256')
      .update(await fs.readFile(join(root, 'clinx.config.json')))
      .digest('hex'),
  );
  assert.ok(!(await fs.readdir(root)).includes('must-not-run'));
  assert.ok(!(await fs.readdir(join(root, '.clinx'))).includes('runs'));
});
test('revisions keep stable IDs, no-op edits create no history, changed checks stale prior receipts', async () => {
  const root = await fixture(),
    run = cli(root, 'verify', 'change', '--run');
  assert.equal(run.status, 0, run.err);
  const input = await request(root, 'unit');
  await save(root, input);
  const result = cli(root, 'delivery', 'change', '--receipt', run.out.receipt);
  assert.equal(result.out.delivery.receipt.verdict.applicability, 'stale');
  assert.notEqual(result.out.delivery.receipt.verdict.decision, 'supported');
  const next = await request(root, 'unit');
  const noChange = await save(root, next);
  assert.equal(noChange.unchanged, true);
  assert.equal((await fs.readdir(join(root, '.clinx/config-revisions'))).length, 1);
  await assert.rejects(
    save(root, { ...next, check: { ...next.check, id: 'renamed' } }),
    /unchanged check ID/,
  );
});
test('invalid checks, absent sources, escapes and symlinked directories are rejected before writes', async () => {
  const root = await fixture(),
    input = await request(root),
    before = await fs.readFile(join(root, 'clinx.config.json'));
  await fs.symlink('src', join(root, 'linked'));
  const variants = [
    { ...input, reason: ' ' },
    { ...input, sources: [] },
    ...[
      { id: 'UNIT' },
      { source: 'absent' },
      { command: [' '] },
      { cwd: '../' },
      { cwd: 'linked' },
      { cwd: 'src/input.txt' },
      { cwd: 'absent' },
      { result: { format: 'junit', from: 'stdout', minTests: 0 } },
      { result: { format: 'junit', from: 'files', paths: ['../outside.xml'] } },
      { result: { format: 'junit', from: 'files', paths: [] } },
      { result: { format: 'junit', from: 'stdout', paths: ['report.xml'] } },
      { result: { format: 'junit', from: 'stdout', expectedTests: ['C#one', 'C#one'] } },
    ].map((change) => ({ ...input, check: { ...input.check, ...change } })),
  ];
  for (const candidate of variants) await assert.rejects(previewCheckDefinition(root, candidate));
  assert.deepEqual(await fs.readFile(join(root, 'clinx.config.json')), before);
  assert.ok(!(await fs.readdir(root)).includes('.clinx'));
  const junit = await previewCheckDefinition(root, {
    ...input,
    check: {
      ...input.check,
      result: { format: 'junit', from: 'files', paths: ['future/report.xml'], minTests: 2 },
    },
  });
  assert.deepEqual(junit.check.result.paths, ['future/report.xml']);
  assert.ok(!(await fs.readdir(root)).includes('future'));
});
test('draft changes, whitespace/config edits, malformed and symlinked configuration cannot replace user files', async () => {
  const root = await fixture(),
    input = await request(root),
    preview = await previewCheckDefinition(root, input);
  await assert.rejects(
    saveCheckDefinition(root, {
      ...input,
      reason: 'Different draft',
      expectedPreviewDigest: preview.digest,
    }),
    /changed since inspection/,
  );
  const path = join(root, 'clinx.config.json'),
    before = await fs.readFile(path);
  await fs.writeFile(path, Buffer.concat([before, Buffer.from('\n')]));
  await assert.rejects(
    saveCheckDefinition(root, { ...input, expectedPreviewDigest: preview.digest }),
    /configuration changed since inspection/,
  );
  assert.deepEqual(await fs.readFile(path), Buffer.concat([before, Buffer.from('\n')]));
  await fs.writeFile(path, '{bad');
  await assert.rejects(save(root, input), /Invalid JSON/);
  assert.equal(await fs.readFile(path, 'utf8'), '{bad');
  await fs.rename(path, join(root, 'original.json'));
  await fs.symlink('original.json', path);
  await assert.rejects(save(root, input), /Symlink/);
  assert.ok((await fs.lstat(path)).isSymbolicLink());
});
for (const afterRename of [false, true])
  test(`publication failure ${afterRename ? 'after' : 'before'} rename keeps recovery bytes and never replays an old save`, async () => {
    const root = await fixture(),
      input = await request(root),
      preview = await previewCheckDefinition(root, input);
    const path = join(root, 'clinx.config.json'),
      before = await fs.readFile(path),
      originalRename = fs.rename;
    fs.rename = async (from, to) => {
      if (to === (await fs.realpath(path))) {
        if (afterRename) await originalRename(from, to);
        throw Object.assign(new Error('Injected storage uncertainty'), { code: 'EIO' });
      }
      return originalRename(from, to);
    };
    syncBuiltinESMExports();
    try {
      await assert.rejects(
        saveCheckDefinition(root, { ...input, expectedPreviewDigest: preview.digest }),
        /Injected storage uncertainty/,
      );
    } finally {
      fs.rename = originalRename;
      syncBuiltinESMExports();
    }
    const records = await fs.readdir(join(root, '.clinx/config-revisions'));
    assert.equal(records.length, 1);
    const record = JSON.parse(await fs.readFile(join(root, '.clinx/config-revisions', records[0])));
    assert.equal(record.phase, 'prepared');
    assert.equal(record.previousText, before.toString('utf8'));
    assert.ok(!(await fs.readdir(root)).some((name) => name.startsWith('.clinx-config-')));
    if (afterRename) {
      assert.equal((await reviewCheckCatalog(root)).config.checks.length, 2);
      await assert.rejects(
        saveCheckDefinition(root, { ...input, expectedPreviewDigest: preview.digest }),
        /configuration changed since inspection/,
      );
      assert.equal((await fs.readdir(join(root, '.clinx/config-revisions'))).length, 1);
    } else assert.deepEqual(await fs.readFile(path), before);
  });
test('a detected external edit during preparation is retained, with only a prepared history record', async () => {
  const root = await fixture(),
    input = await request(root),
    originalChmod = fs.chmod;
  const changed = JSON.stringify({ ...config(), name: 'external-writer' });
  fs.chmod = async (path, mode) => {
    const value = await originalChmod(path, mode);
    if (String(path).includes('.clinx-config-'))
      await fs.writeFile(join(root, 'clinx.config.json'), changed);
    return value;
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(save(root, input), /external changes were preserved/);
  } finally {
    fs.chmod = originalChmod;
    syncBuiltinESMExports();
  }
  assert.equal(await fs.readFile(join(root, 'clinx.config.json'), 'utf8'), changed);
  assert.equal((await fs.readdir(join(root, '.clinx/config-revisions'))).length, 1);
});
test('check registration has independent workspace-only authorization and authenticated same-origin writes', async (t) => {
  const root = await fixture(),
    input = await request(root);
  const readonly = await startReview(root, undefined, {
    allowWorkspaceSetup: true,
    allowTaskWrites: true,
    allowChecks: true,
    allowFeedback: true,
  });
  t.after(() => readonly.stop());
  const call = async (server, path, method = 'GET', value, extra = {}) => {
    const r = await fetch(server.origin + path, {
      method,
      headers: {
        Authorization:
          'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
        Origin: server.origin,
        'Content-Type': 'application/json',
        ...extra,
      },
      ...(value ? { body: JSON.stringify(value) } : {}),
    });
    return { status: r.status, data: await r.json() };
  };
  assert.equal((await call(readonly, '/api/check-catalog')).data.allowCheckWrites, false);
  assert.equal((await call(readonly, '/api/check-catalog/preview', 'POST', input)).status, 403);
  const writer = await startReview(root, undefined, { allowCheckWrites: true });
  t.after(() => writer.stop());
  assert.equal(
    (await fetch(writer.origin + '/checks')).headers.get('content-security-policy'),
    checksPolicy,
  );
  assert.equal((await fetch(writer.origin + '/api/check-catalog')).status, 401);
  assert.equal(
    (
      await call(writer, '/api/check-catalog/preview', 'POST', input, {
        Origin: 'https://invalid.example',
      })
    ).status,
    403,
  );
  const preview = await call(writer, '/api/check-catalog/preview', 'POST', input);
  assert.equal(preview.status, 200);
  assert.equal(
    (
      await call(writer, '/api/check-catalog', 'PATCH', {
        ...input,
        expectedPreviewDigest: preview.data.digest,
      })
    ).status,
    200,
  );
  assert.equal((await call(writer, '/api/tasks', 'POST', {})).status, 403);
  assert.equal((await call(writer, '/tasks/change/api/executions', 'POST', {})).status, 403);
  assert.equal((await call(writer, '/tasks/change/api/check-catalog')).status, 404);
  await assert.rejects(
    startReview(root, 'change', { allowCheckWrites: true }),
    /without a task ID/,
  );
});
