import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, readdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { buildCandidate, verifyBuild, hash } from '../examples/candidate-delivery/build.mjs';
import { capture, observeCandidate } from '../examples/candidate-delivery/observe.mjs';
import { consumerOracle } from '../examples/candidate-delivery/test/consumer-oracle.mjs';
import {
  prepareSource,
  repairSource,
  runCandidateFlow,
} from '../examples/candidate-delivery/test/flow.mjs';
import { startHarness } from '../examples/candidate-delivery/test/harness.mjs';

async function temporary(t) {
  const directory = await mkdtemp(join(tmpdir(), 'clinx-candidate-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('candidate example builds, experiences, repairs and detects replacement through the same real HTTP entry', async (t) => {
  const directory = await temporary(t);
  const result = await runCandidateFlow(directory);
  const { a, b, history } = result;
  assert.notEqual(a.manifest.id, b.manifest.id);
  assert.notEqual(a.manifest.components.web.artifact, b.manifest.components.web.artifact);
  assert.notEqual(a.manifest.components.service.artifact, b.manifest.components.service.artifact);
  assert.match(await readFile(join(a.directory, 'service/query.mjs'), 'utf8'), /return items;/);
  assert.match(await readFile(join(b.directory, 'service/query.mjs'), 'utf8'), /items.filter/);
  assert.deepEqual(
    history.map(({ observation }) => observation.relationship),
    ['matched', 'mismatched', 'mismatched', 'mismatched', 'matched', 'matched', 'mismatched'],
  );
  assert.deepEqual(
    history.map(({ behavior }) => behavior.outcome),
    ['fail', 'fail', 'fail', 'fail', 'pass', 'pass', 'fail'],
  );
  assert.equal(history[2].observation.components.web.relation, 'matched');
  assert.equal(history[2].observation.components.service.relation, 'mismatched');
  assert.equal(history[3].observation.components.web.relation, 'mismatched');
  assert.equal(history[3].observation.components.service.relation, 'matched');
  assert.match(history[2].behavior.issues.join(' '), /versions do not match/);
  assert.notEqual(
    history[4].observation.components.service.instance,
    history[5].observation.components.service.instance,
  );
  for (const { observation } of history) {
    assert.equal(observation.entry, result.url);
    assert.equal(observation.businessAcceptance, 'not-evaluated');
    assert.equal(observation.records.length, 6);
    for (const raw of observation.records) {
      assert.equal(hash(Buffer.from(raw.body, 'base64')), raw.sha256);
    }
  }
  assert.equal(result.successor.predecessor, a.manifest.id);
  assert.equal(result.successor.candidate, b.manifest.id);
  assert.equal(result.feedback.observation, history[0].observation.id);
  assert.equal(
    result.successor.feedback.sha256,
    hash(await readFile(join(directory, 'feedback.json'))),
  );
  // A new observation after stop is unknown; it does not restart a service or
  // rewrite successful historical B observations into current readiness.
  const afterStop = await observeCandidate(result.url, b.manifest);
  assert.equal(afterStop.relationship, 'unknown');
  const retained = JSON.parse(await readFile(join(directory, 'complete-b.json'), 'utf8'));
  assert.equal(retained.observation.relationship, 'matched');
  assert.equal(retained.behavior.outcome, 'pass');
  assert.equal((await readdir(join(directory, 'artifacts'))).length, 2);
  // An observer shortcut cannot turn wrong bytes into a consumer pass.
  const shortcut = structuredClone(history[3].observation);
  shortcut.relationship = 'matched';
  assert.equal((await consumerOracle(shortcut, b)).outcome, 'fail');
  const corrupted = structuredClone(history[4].observation);
  corrupted.records[4].body = Buffer.from('{"protocol":2,"records":[],"total":0}').toString(
    'base64',
  );
  assert.equal((await consumerOracle(corrupted, b)).outcome, 'fail');
});

test('candidate example keeps immutable builds and rejects damaged artifacts and source symlinks', async (t) => {
  const directory = await temporary(t);
  const source = await prepareSource(directory);
  const output = join(directory, 'artifacts');
  const a = await buildCandidate(source, output);
  const again = await buildCandidate(source, output);
  assert.equal(again.manifest.id, a.manifest.id);
  const original = await readFile(join(a.directory, 'service/query.mjs'));
  await repairSource(source);
  const b = await buildCandidate(source, output);
  assert.deepEqual(await readFile(join(a.directory, 'service/query.mjs')), original);
  await writeFile(join(b.directory, 'service/query.mjs'), 'export const pending = () => [];');
  await assert.rejects(verifyBuild(b), /Artifact bytes changed/);
  await assert.rejects(startHarness({ webBuild: a, serviceBuild: b }), /Artifact bytes changed/);
  const query = join(source, 'app/service/query.mjs');
  await rm(query);
  await symlink(join(a.directory, 'service/query.mjs'), query);
  await assert.rejects(buildCandidate(source, output), /symlinks/);
  assert.equal((await readdir(output)).filter((name) => name.startsWith('.building')).length, 0);
});

test('candidate capture refuses non-local targets, redirects and oversized raw responses', async () => {
  await assert.rejects(capture('https://example.com/'), /loopback/);
  const server = createServer((request, response) => {
    if (request.url === '/redirect') response.writeHead(302, { location: '/large' }).end();
    else response.writeHead(200).end('x'.repeat(65537));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    await assert.rejects(capture(`${url}/redirect`));
    await assert.rejects(capture(`${url}/large`), /bound/);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('candidate capture times out an unresponsive entry without declaring a version match', async () => {
  const server = createServer(() => {});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    const observed = await observeCandidate(url, { id: 'unresponsive-entry' });
    assert.equal(observed.relationship, 'unknown');
    assert.equal(observed.businessAcceptance, 'not-evaluated');
    assert.equal(observed.records.length, 0);
    assert.match(observed.issue, /timeout/i);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('missing or malformed runtime identities cannot compare equal and become a match', async (t) => {
  const directory = await temporary(t);
  const source = await prepareSource(directory);
  await repairSource(source);
  const build = await buildCandidate(source, join(directory, 'artifacts'));
  const harness = await startHarness({ webBuild: build, serviceBuild: build });
  const original = await observeCandidate(harness.url, build.manifest);
  try {
    assert.equal((await fetch(harness.url + '/does-not-exist')).status, 404);
    for (const suffix of ['/does-not-exist', '/?view=other', '/#other']) {
      const wrongEntry = await observeCandidate(harness.url + suffix, build.manifest);
      assert.equal(wrongEntry.relationship, 'unknown');
      assert.equal(wrongEntry.records.length, 0);
      assert.equal(
        (await consumerOracle({ ...original, entry: harness.url + suffix }, build)).outcome,
        'fail',
      );
    }
    const relocated = structuredClone(original);
    relocated.records[1].url += 'another-page';
    assert.equal((await consumerOracle(relocated, build)).outcome, 'fail');
  } finally {
    await harness.close();
  }
  assert.equal((await consumerOracle(original, build)).outcome, 'pass');
  for (const scope of ['entry', 'service']) {
    for (const invalid of [undefined, '', 'not-an-instance', 17]) {
      await t.test(`${scope} identity ${String(invalid)}`, async () => {
        const damaged = structuredClone(original);
        for (const index of [0, 5]) {
          const raw = damaged.records[index];
          const value = JSON.parse(Buffer.from(raw.body, 'base64').toString());
          if (scope === 'entry') value.entryInstance = invalid;
          else value.service.instance = invalid;
          const bytes = Buffer.from(JSON.stringify(value));
          raw.body = bytes.toString('base64');
          raw.sha256 = hash(bytes);
        }
        for (const raw of damaged.records) {
          const name = scope === 'entry' ? 'x-entry-instance' : 'x-candidate-instance';
          delete raw.headers[name];
          if (invalid !== undefined) raw.headers[name] = String(invalid);
        }
        // The consumer must reject the identities independently, even if an
        // observer mistakenly reports a match. Digests are valid in this case.
        assert.equal((await consumerOracle(damaged, build)).outcome, 'fail');
        const server = createServer((request, response) => {
          const raw = damaged.records.find(
            (record) => new URL(record.url).pathname === request.url,
          );
          if (!raw) return response.writeHead(404).end();
          const headers = { ...raw.headers };
          delete headers['content-length'];
          delete headers['transfer-encoding'];
          response.writeHead(raw.status, headers).end(Buffer.from(raw.body, 'base64'));
        });
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        try {
          const observed = await observeCandidate(
            `http://127.0.0.1:${server.address().port}`,
            build.manifest,
          );
          assert.notEqual(observed.relationship, 'matched');
        } finally {
          server.closeAllConnections();
          await new Promise((resolve) => server.close(resolve));
        }
      });
    }
  }
  for (const field of ['artifact', 'loadedFiles']) {
    await t.test(`conflicting final service ${field}`, async () => {
      const damaged = structuredClone(original);
      const raw = damaged.records[5];
      const value = JSON.parse(Buffer.from(raw.body, 'base64').toString());
      value.service[field] = field === 'artifact' ? '0'.repeat(64) : {};
      const bytes = Buffer.from(JSON.stringify(value));
      raw.body = bytes.toString('base64');
      raw.sha256 = hash(bytes);
      assert.equal((await consumerOracle(damaged, build)).outcome, 'fail');
      let runtimeReads = 0;
      const server = createServer((request, response) => {
        const record =
          request.url === '/_runtime'
            ? damaged.records[runtimeReads++ === 0 ? 0 : 5]
            : damaged.records.find((row) => new URL(row.url).pathname === request.url);
        if (!record) return response.writeHead(404).end();
        const headers = { ...record.headers };
        delete headers['content-length'];
        delete headers['transfer-encoding'];
        response.writeHead(record.status, headers).end(Buffer.from(record.body, 'base64'));
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      try {
        const observed = await observeCandidate(
          `http://127.0.0.1:${server.address().port}`,
          build.manifest,
        );
        assert.equal(runtimeReads, 2);
        assert.notEqual(observed.relationship, 'matched');
      } finally {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    });
  }
});
