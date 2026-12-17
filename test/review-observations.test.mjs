import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, rename, unlink, symlink } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { Script } from 'node:vm';
import { fixture, put, json, contract } from './helpers.mjs';
import { addEvidence } from '../dist/evidence.js';
import { openWorkspace } from '../dist/workspace.js';
import { inspectObservation, observationArtifact } from '../dist/review-observations.js';
import { observationsHtml, observationsPolicy } from '../dist/review-observations-ui.js';
import { startReview } from '../dist/review.js';
import { addFeedback } from '../dist/feedback.js';
const bytes = Buffer.from('<script>globalThis.injected=true</script>\nActual log bytes\n');
async function setup(outcome = 'inconclusive', prepare) {
  const root = await fixture();
  if (prepare) await prepare(root);
  await put(join(root, '.clinx/inbox/observation.txt'), bytes);
  const saved = await addEvidence(await openWorkspace(root), 'change', {
    obligations: ['behavior'],
    observedAt: '2026-01-01T00:00:00.000Z',
    observer: 'Fixture observer',
    method: 'manual',
    target: { identity: 'Isolated fixture target', revision: 'fixture-1' },
    outcome,
    summary: 'Explicit synthetic observation',
    artifacts: [{ path: '.clinx/inbox/observation.txt', description: 'Saved log' }],
    limitations: ['Synthetic fixture, no actual device'],
  });
  const id = saved.record.id,
    path = join(root, dirname(saved.path));
  const entry = (await inspectObservation(root, 'change', id)).records[0];
  return { root, id, path, entry };
}
test('observation shells compile under their CSP without task data or inline handlers', () => {
  for (const locale of ['en', 'zh-CN']) {
    const html = observationsHtml(locale),
      script = html.match(/<script>([\s\S]*)<\/script>/)[1];
    new Script(script);
    assert.ok(
      observationsPolicy.includes(
        "'sha256-" + createHash('sha256').update(script).digest('base64') + "'",
      ),
    );
    assert.doesNotMatch(html.split('<script>')[0], /\son\w+=/);
    assert.doesNotMatch(html, /Fixture observer/);
  }
});
test('inspection separates saved outcome, archive integrity, local applicability and remote state', async () => {
  const f = await setup('fail');
  assert.equal(f.entry.integrity, 'intact');
  assert.equal(f.entry.localBinding, 'matches');
  assert.deepEqual(f.entry.bindingChanges, []);
  assert.equal(f.entry.remoteState, 'not-checked');
  assert.equal(f.entry.record.observation.outcome, 'fail');
  const original = await readFile(join(f.path, 'record.json'));
  await put(join(f.root, 'src/input.txt'), 'changed');
  const current = (await inspectObservation(f.root, 'change', f.id)).records[0];
  assert.equal(current.integrity, 'intact');
  assert.equal(current.localBinding, 'changed');
  assert.deepEqual(current.bindingChanges, [
    {
      kind: 'source',
      source: 'main',
      captured: f.entry.record.capturedInputs.sources[0].digest,
      current: current.bindingChanges[0].current,
    },
  ]);
  assert.notEqual(current.bindingChanges[0].captured, current.bindingChanges[0].current);
  const download = await observationArtifact(f.root, 'change', f.id, 0, f.entry.recordDigest);
  assert.deepEqual(download.bytes, bytes);
  assert.match(download.filename, /\.bin$/);
  assert.deepEqual(await readFile(join(f.path, 'record.json')), original);
  assert.ok(!(await readdir(join(f.root, '.clinx'))).includes('runs'));
});
test('archives remain inspectable without current configuration or project sources', async () => {
  const f = await setup();
  await rename(join(f.root, 'clinx.config.json'), join(f.root, 'old-config.json'));
  await rename(join(f.root, 'src'), join(f.root, 'old-src'));
  const result = (await inspectObservation(f.root, 'change', f.id)).records[0];
  assert.equal(result.integrity, 'intact');
  assert.equal(result.localBinding, 'unknown');
  assert.equal(result.bindingChanges, null);
  assert.equal(result.remoteState, 'not-checked');
  assert.deepEqual(
    (await observationArtifact(f.root, 'change', f.id, 0, result.recordDigest)).bytes,
    bytes,
  );
});

test('referenced context changes are distinguished from unchanged source fingerprints', async () => {
  const f = await setup('pass', async (root) => {
    await put(join(root, 'notes/acceptance.md'), 'Original acceptance notes');
    await json(join(root, 'clinx/tasks/change/contract.json'), {
      ...contract(),
      context: [{ path: 'notes/acceptance.md', why: 'Acceptance basis' }],
    });
  });
  const original = await readFile(join(f.path, 'record.json'));
  await put(
    join(f.root, 'notes/acceptance.md'),
    'New context content must not be exposed in a digest comparison',
  );
  const changed = (await inspectObservation(f.root, 'change', f.id)).records[0];
  assert.equal(changed.integrity, 'intact');
  assert.equal(changed.localBinding, 'changed');
  assert.deepEqual(
    changed.bindingChanges.map((c) => c.kind),
    ['task'],
  );
  assert.equal(changed.bindingChanges[0].captured, f.entry.record.capturedInputs.taskDigest);
  assert.match(changed.bindingChanges[0].current, /^[a-f0-9]{64}$/);
  assert.notEqual(changed.bindingChanges[0].captured, changed.bindingChanges[0].current);
  assert.match(changed.reasons.join(' '), /referenced context changed/);
  assert.doesNotMatch(JSON.stringify(changed), /New context content/);
  assert.equal(changed.record.observation.outcome, 'pass');
  assert.equal(changed.remoteState, 'not-checked');
  assert.deepEqual(await readFile(join(f.path, 'record.json')), original);
});

test('cross-source comparisons identify added, removed and changed inputs without running checks', async () => {
  const f = await setup('fail', async (root) => {
    const path = join(root, 'clinx.config.json');
    const config = JSON.parse(await readFile(path, 'utf8'));
    config.sources[0].inputs = ['src'];
    config.sources.push({ id: 'secondary', path: 'other', inputs: ['input.txt'] });
    config.checks[0].command = [
      'node',
      '-e',
      'require("node:fs").writeFileSync("must-not-run", "ran")',
    ];
    await put(join(root, 'other/input.txt'), 'secondary baseline');
    await json(path, config);
  });
  await put(join(f.root, 'other/input.txt'), 'changed secondary');
  let entry = (await inspectObservation(f.root, 'change', f.id)).records[0];
  assert.deepEqual(
    entry.bindingChanges.map((c) => [c.kind, c.source]),
    [['source', 'secondary']],
  );
  const configPath = join(f.root, 'clinx.config.json');
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  config.sources[1] = { id: 'replacement', path: 'other', inputs: ['input.txt'] };
  await json(configPath, config);
  entry = (await inspectObservation(f.root, 'change', f.id)).records[0];
  assert.deepEqual(
    entry.bindingChanges.map((c) => c.kind),
    ['definition', 'source', 'source'],
  );
  const added = entry.bindingChanges.find((c) => c.source === 'replacement');
  const removed = entry.bindingChanges.find((c) => c.source === 'secondary');
  assert.equal(added.captured, null);
  assert.match(added.current, /^[a-f0-9]{64}$/);
  assert.equal(removed.current, null);
  assert.equal(
    removed.captured,
    f.entry.record.capturedInputs.sources.find((s) => s.id === 'secondary').digest,
  );
  assert.equal(entry.integrity, 'intact');
  assert.equal(entry.record.observation.outcome, 'fail');
  assert.ok(!(await readdir(f.root)).includes('must-not-run'));
  assert.ok(!(await readdir(join(f.root, '.clinx'))).includes('runs'));
});

test('source ordering differences are reported without inventing content changes', async () => {
  const f = await setup('inconclusive', async (root) => {
    const path = join(root, 'clinx.config.json');
    const config = JSON.parse(await readFile(path, 'utf8'));
    config.sources.push({ id: 'secondary', path: 'other', inputs: ['input.txt'] });
    await put(join(root, 'other/input.txt'), 'other baseline');
    await json(path, config);
  });
  const record = structuredClone(f.entry.record);
  record.capturedInputs.sources.reverse();
  await json(join(f.path, 'record.json'), record);
  const entry = (await inspectObservation(f.root, 'change', f.id)).records[0];
  assert.equal(entry.localBinding, 'changed');
  assert.deepEqual(entry.bindingChanges, [
    {
      kind: 'source-order',
      captured: ['secondary', 'main'],
      current: ['main', 'secondary'],
    },
  ]);
});

test('observation inspection pins raw feedback bytes separately from its normalized artifact digest', async () => {
  const f = await setup('fail');
  const path = join(f.path, 'record.json');
  const original = await readFile(path);
  assert.equal(f.entry.recordSha256, createHash('sha256').update(original).digest('hex'));
  const input = {
    id: 'observed-failure',
    title: 'Review original observation',
    reportedAt: new Date().toISOString(),
    reporter: 'Fixture reviewer',
    target: f.entry.record.observation.target,
    observedTaskDigest: f.entry.record.capturedInputs.taskDigest,
    expected: 'Observed behavior matches the requirement',
    actual: 'Failure recorded',
    steps: ['Inspect the original target'],
    references: [{ kind: 'observation', id: f.id, sha256: f.entry.recordSha256 }],
  };
  await put(path, original.toString() + '\n');
  const changed = (await inspectObservation(f.root, 'change', f.id)).records[0];
  assert.equal(changed.recordDigest, f.entry.recordDigest);
  assert.notEqual(changed.recordSha256, f.entry.recordSha256);
  await assert.rejects(addFeedback(f.root, 'change', input), /changed since inspection/);
  input.references[0].sha256 = changed.recordSha256;
  const saved = await addFeedback(f.root, 'change', input);
  assert.deepEqual(saved.record.event.report.references, input.references);
  assert.equal(saved.record.event.kind, 'report');
  assert.ok(!(await readdir(join(f.root, '.clinx'))).includes('runs'));
});
test('changed or missing archives cannot be replaced by intact project originals', async () => {
  const f = await setup();
  const file = join(f.path, 'artifacts/0.txt');
  await put(file, Buffer.alloc(bytes.length, 65));
  assert.equal((await inspectObservation(f.root, 'change', f.id)).records[0].integrity, 'invalid');
  await assert.rejects(
    observationArtifact(f.root, 'change', f.id, 0, f.entry.recordDigest),
    /integrity mismatch/,
  );
  await unlink(file);
  await assert.rejects(
    observationArtifact(f.root, 'change', f.id, 0, f.entry.recordDigest),
    /ENOENT/,
  );
  assert.deepEqual(await readFile(join(f.root, '.clinx/inbox/observation.txt')), bytes);
  await symlink(join(f.root, '.clinx/inbox/observation.txt'), file);
  await assert.rejects(
    observationArtifact(f.root, 'change', f.id, 0, f.entry.recordDigest),
    /symlink|symbolic/i,
  );
});
test('downloads reject changed metadata, invalid identities, undeclared indices and malformed records', async () => {
  const f = await setup();
  const record = {
    ...f.entry.record,
    observation: { ...f.entry.record.observation, summary: 'Changed since inspection' },
  };
  await json(join(f.path, 'record.json'), record);
  await assert.rejects(
    observationArtifact(f.root, 'change', f.id, 0, f.entry.recordDigest),
    /changed since inspection/,
  );
  const digest = (await inspectObservation(f.root, 'change', f.id)).records[0].recordDigest;
  await assert.rejects(observationArtifact(f.root, 'change', f.id, 1, digest), /not declared/);
  for (const i of [-1, 8, 0.5])
    await assert.rejects(observationArtifact(f.root, 'change', f.id, i, digest), /index/);
  await assert.rejects(observationArtifact(f.root, 'change', f.id, 0, 'bad'), /Inspect/);
  await assert.rejects(observationArtifact(f.root, 'change', '../escape', 0, digest));
  await json(join(f.path, 'record.json'), { ...record, taskId: 'other' });
  await assert.rejects(observationArtifact(f.root, 'change', f.id, 0, digest), /identity/);
  await put(join(f.path, 'record.json'), '{"private":"do-not-leak"');
  await assert.rejects(
    observationArtifact(f.root, 'change', f.id, 0, digest),
    (e) => /Invalid evidence JSON/.test(e.message) && !/do-not-leak/.test(e.message),
  );
});
test('review observation endpoints require authentication, preserve fixed task scope and serve verified bytes as attachments', async (t) => {
  const f = await setup('pass'),
    server = await startReview(f.root, 'change');
  t.after(() => server.stop());
  const u = new URL(server.url),
    headers = { Authorization: 'Bearer ' + u.hash.slice('#token='.length) };
  assert.equal((await fetch(u.origin + '/api/observations')).status, 401);
  assert.equal(
    (
      await fetch(u.origin + '/api/observations', {
        headers: { ...headers, Origin: 'http://elsewhere' },
      })
    ).status,
    403,
  );
  const index = await (await fetch(u.origin + '/api/observations', { headers })).json();
  assert.equal(index.records[0].id, f.id);
  assert.equal(index.integrity, 'not-checked');
  const inspection = await (
    await fetch(u.origin + '/api/observations/' + f.id, { headers })
  ).json();
  assert.equal(inspection.records[0].integrity, 'intact');
  const url =
    u.origin +
    '/api/observations/' +
    f.id +
    '/artifacts/0?digest=' +
    inspection.records[0].recordDigest;
  const response = await fetch(url, { headers });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /octet-stream/);
  assert.match(
    response.headers.get('content-disposition'),
    /^attachment; filename="[a-f0-9-]+-0\.bin"$/,
  );
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.match(response.headers.get('content-security-policy'), /sandbox/);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  assert.equal((await fetch(u.origin + '/tasks/other/api/observations', { headers })).status, 404);
  assert.equal((await fetch(url + '&digest=' + f.entry.recordDigest, { headers })).status, 404);
  assert.equal(
    (
      await fetch(u.origin + '/api/observations', {
        method: 'POST',
        headers: { ...headers, Origin: u.origin },
      })
    ).status,
    403,
  );
  const shell = await (await fetch(u.origin + '/observations')).text();
  assert.doesNotMatch(shell, new RegExp(f.id));
});
test('workspace observation inspection remains task-scoped and reports missing selected records', async (t) => {
  const f = await setup(),
    server = await startReview(f.root);
  t.after(() => server.stop());
  const u = new URL(server.url),
    headers = { Authorization: 'Bearer ' + u.hash.slice('#token='.length) };
  await json(join(f.root, 'clinx/tasks/other/contract.json'), { ...contract(), id: 'other' });
  const wrong = await (
    await fetch(u.origin + '/tasks/other/api/observations/' + f.id, { headers })
  ).json();
  assert.equal(wrong.records[0].integrity, 'invalid');
  assert.equal(wrong.records[0].record, null);
  const missing = await (
    await fetch(u.origin + '/tasks/change/api/observations/' + randomUUID(), { headers })
  ).json();
  assert.equal(missing.records[0].integrity, 'invalid');
  assert.equal((await fetch(u.origin + '/api/observations', { headers })).status, 404);
  assert.equal((await fetch(u.origin + '/tasks/change/observations')).status, 200);
});

test('known observations beyond the index metadata budget still support inspection and download', async () => {
  const f = await setup();
  const record = {
    ...f.entry.record,
    observation: {
      ...f.entry.record.observation,
      limitations: Array.from({ length: 8 }, (_, i) => String(i) + 'x'.repeat(10000)),
    },
  };
  await json(join(f.path, 'record.json'), record);
  const inspected = (await inspectObservation(f.root, 'change', f.id)).records[0];
  assert.equal(inspected.integrity, 'intact');
  assert.deepEqual(
    (await observationArtifact(f.root, 'change', f.id, 0, inspected.recordDigest)).bytes,
    bytes,
  );
});
