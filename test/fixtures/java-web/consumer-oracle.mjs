// Fixed evaluator for the original Java/Web case. It is copied outside both
// product repositories together with the existing bounded HTTP capture helper.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

export const cases = [
  ['unfiltered', '', 200, ['draft', 'silver', 'review'], 3],
  ['gold-first', '?tier=gold&page=1&size=1', 200, ['draft'], 2],
  ['gold-second', '?tier=gold&page=2&size=1', 200, ['review'], 2],
  ['silver-first', '?tier=silver&page=1&size=1', 200, ['silver'], 1],
  ['unknown', '?tier=unknown', 200, [], 0],
  ['case-sensitive', '?tier=GOLD', 200, [], 0],
  ['explicit-empty', '?tier=', 400],
  ['fixed-scope', '?tenant=tenant-b&region=us', 200, ['draft', 'silver', 'review'], 3],
  ['invalid-page', '?page=0', 400],
  ['invalid-size', '?size=51', 400],
];

async function run() {
  const { capture, body, observeCandidate } = await import('./capture.mjs');
  // The expected build and entry come from the selected archived originals,
  // not a second caller-maintained manifest or a mutable target file.
  const selected = JSON.parse(process.env.CLINX_VERIFICATION_CANDIDATE);
  const context = JSON.parse(process.env.CLINX_VERIFICATION_TARGET);
  const candidateBytes = await readFile(context.candidateManifest);
  const observationBytes = await readFile(context.observationManifest);
  assert.equal(hash(candidateBytes), selected.digest);
  assert.equal(hash(observationBytes), selected.observation.digest);
  const candidate = JSON.parse(candidateBytes);
  const observation = JSON.parse(observationBytes);
  assert.equal(candidate.id, selected.id);
  assert.equal(observation.id, selected.observation.id);
  assert.deepEqual(observation.input.candidate, { id: selected.id, digest: selected.digest });
  const original = candidate.originals.find((item) => item.id === 'build');
  assert.ok(original);
  const buildBytes = await readFile(join(dirname(context.candidateManifest), original.path));
  assert.equal(hash(buildBytes), original.sha256);
  const manifest = JSON.parse(buildBytes);
  for (const component of candidate.input.components)
    assert.equal(component.build.identity, manifest.id);
  for (const [id, path] of [
    ['page', 'web/index.html'],
    ['script', 'web/app.mjs'],
    ['contract', 'contract.json'],
  ]) {
    const artifact = candidate.input.artifacts.find((item) => item.id === id);
    assert.equal(artifact.kind, 'local');
    const original = candidate.originals.find((item) => item.id === artifact.original);
    assert.equal(original.sha256, manifest.files[path]);
  }
  assert.equal(
    candidate.input.artifacts.find((item) => item.id === 'service').identity,
    manifest.components.service.artifact,
  );
  const entryRecord = candidate.input.entries.find((item) => item.id === observation.input.entry);
  assert.ok(entryRecord);
  const target = {
    entry: entryRecord.url,
    candidate: { id: selected.id, digest: selected.digest },
    observation: selected.observation,
    manifest,
  };
  const entry = new URL(target.entry);
  assert.equal(entry.origin + '/', entry.href);
  const start = await observeCandidate(entry.href, target.manifest);
  assert.equal(start.records.length, 6, 'runtime observation is incomplete');
  const initial = JSON.parse(body(start.records[0]).toString('utf8'));
  const results = [];
  for (const [id, query, status, ids, total] of cases) {
    const record = await capture(new URL('/api/items' + query, entry));
    let actual, issue;
    try {
      assert.equal(start.relationship, 'matched', 'intended runtime is not serving');
      assert.equal(record.headers['x-entry-instance'], initial.entryInstance);
      assert.equal(record.headers['x-candidate-instance'], initial.service.instance);
      assert.equal(
        record.headers['x-candidate-artifact'],
        target.manifest.components.service.artifact,
      );
      assert.equal(record.status, status);
      actual = JSON.parse(body(record).toString('utf8'));
      if (status === 200) {
        assert.equal(actual.protocol, 1);
        assert.deepEqual(
          actual.items.map((x) => x.id),
          ids,
        );
        assert.equal(actual.total, total);
        assert.ok(actual.items.every((x) => x.archived === false));
      }
    } catch (error) {
      issue = error.message;
    }
    results.push({ id, passed: !issue, actual, issue, record });
  }
  const end = await observeCandidate(entry.href, target.manifest);
  if (end.records.length !== 6) throw new Error('Final runtime observation is incomplete');
  const final = JSON.parse(body(end.records[0]).toString('utf8'));
  if (
    end.relationship !== 'matched' ||
    final.entryInstance !== initial.entryInstance ||
    final.service?.instance !== initial.service?.instance
  ) {
    for (const result of results) {
      result.passed = false;
      result.issue ??= 'The intended runtime was not stable throughout the check.';
    }
  }
  const passed = results.filter((x) => x.passed).length;
  const failed = results.length - passed;
  // The evaluator owns all case identities; a missing or incomplete report
  // cannot pass the configured named-test contract.
  const xml =
    '<testsuite name="java-web-consumer" tests="' +
    results.length +
    '" failures="' +
    failed +
    '" timestamp="' +
    new Date().toISOString() +
    '" id="' +
    randomUUID() +
    '">' +
    results
      .map(
        (x) =>
          '<testcase classname="JavaWebConsumer" name="' +
          x.id +
          '">' +
          (x.passed ? '' : '<failure message="Inspect retained HTTP evidence"/>') +
          '</testcase>',
      )
      .join('') +
    '</testsuite>\n';
  // Use the same fixed selectors as the selected observation. The first
  // capture precedes business checks and the last runtime response follows them.
  // Clinx independently compares these bytes to the selected archive.
  await writeFile(
    context.capture,
    JSON.stringify({ version: 1, records: [...start.records.slice(0, 5), end.records[5]] }),
    { flag: 'wx' },
  );
  await writeFile('result.xml', xml, { flag: 'wx' });
  console.log(JSON.stringify({ target, passed, failed, start, end, results }));
  process.exitCode = failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run();
