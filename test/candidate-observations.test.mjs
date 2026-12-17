import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { contract, json, put } from './helpers.mjs';
import { buildCandidate, hash } from '../examples/candidate-delivery/build.mjs';
import { observeCandidate } from '../examples/candidate-delivery/observe.mjs';
import { repairSource } from '../examples/candidate-delivery/test/flow.mjs';
import { consumerOracle } from '../examples/candidate-delivery/test/consumer-oracle.mjs';
import { readCandidate } from '../dist/experience-candidates.js';
import { productWorkspaceRoute } from '../dist/product-workspace-routes.js';
import {
  listCandidateObservations,
  previewCandidateObservation,
  readCandidateObservation,
  saveCandidateObservation,
} from '../dist/candidate-observations.js';

import { header, setup, register, observationInput } from './candidate-observation-fixture.mjs';

const row = (saved, component) =>
  saved.observation.components.find((value) => value.id === component);

test('real source, builds and HTTP consumers distinguish same-entry versions and mixed components', async (t) => {
  const { root, source, a, harness } = await setup(t);
  const candidateA = await register(root, a, harness.url);
  const initial = await observeCandidate(harness.url, a.manifest);
  const aInput = await observationInput(root, candidateA, initial);
  const aSaved = await saveCandidateObservation(root, 'change', aInput);
  assert.equal(aSaved.observation.relation, 'recorded-match');
  assert.equal((await consumerOracle(initial, a)).outcome, 'fail');
  assert.equal(aSaved.observation.manifest.trust, 'local-capture-not-attested');
  assert.equal(row(aSaved, 'web').coverage, 'captured-bytes');
  assert.equal(row(aSaved, 'service').coverage, 'reported-identity');

  await repairSource(source);
  const b = await buildCandidate(source, join(root, 'builds'));
  const candidateB = await register(root, b, harness.url, candidateA);
  const stages = [];
  const save = async () => {
    const raw = await observeCandidate(harness.url, b.manifest);
    const saved = await saveCandidateObservation(
      root,
      'change',
      await observationInput(root, candidateB, raw),
    );
    stages.push(saved.observation);
    return { saved, raw };
  };
  await save(); // Building B does not update the real running entry.
  await harness.select({ webBuild: b, serviceBuild: a });
  const mixed = await save();
  assert.equal(row(mixed.saved, 'web').relation, 'recorded-match');
  assert.equal(row(mixed.saved, 'service').relation, 'mismatch');
  assert.equal((await consumerOracle(mixed.raw, b)).outcome, 'fail');
  await harness.select({
    webBuild: a,
    serviceBuild: b,
    declaredWeb: b.manifest.components.web.artifact,
  });
  const misleadingMetadata = await save();
  assert.equal(row(misleadingMetadata.saved, 'web').relation, 'mismatch');
  assert.equal(row(misleadingMetadata.saved, 'service').relation, 'recorded-match');
  await harness.select({ webBuild: b, serviceBuild: b });
  const aligned = await save();
  assert.equal((await consumerOracle(aligned.raw, b)).outcome, 'pass');
  await harness.select({ webBuild: b, serviceBuild: b, restartService: true });
  const restarted = await save();
  assert.notEqual(initial.components.service.instance, restarted.raw.components.service.instance);
  await harness.select({ webBuild: a, serviceBuild: a });
  await save();
  assert.deepEqual(
    stages.map((value) => value.relation),
    ['mismatch', 'mismatch', 'mismatch', 'recorded-match', 'recorded-match', 'mismatch'],
  );
  // Later source edits and an overwritten shared entry do not rewrite captured history.
  assert.equal(
    (await readCandidateObservation(root, 'change', aInput.id)).historicalRelation,
    'recorded-match',
  );
  assert.equal(
    (await readCandidateObservation(root, 'change', aligned.saved.id)).historicalRelation,
    'recorded-match',
  );
  assert.equal((await listCandidateObservations(root, 'change')).records.length, 7);
  const scoped = await listCandidateObservations(root, 'change', { candidate: candidateB });
  assert.equal(scoped.records.length, 6);
  assert.ok(scoped.records.every((record) => record.manifest.input.candidate.id === candidateB.id));
  const path = '/api/product/work/change/candidates/' + candidateB.id;
  const call = (pathname, body, options = {}) => {
    const url = new URL(pathname, 'http://localhost');
    return productWorkspaceRoute(
      {
        root,
        pathname: url.pathname,
        searchParams: url.searchParams,
        method: body ? 'POST' : 'GET',
        ...(body ? { body } : {}),
      },
      { options },
    );
  };
  const query = '?digest=' + candidateB.digest;
  const observed = aligned.saved.observation.reference;
  const referenceQuery = '&observation=' + observed.id + '&observationDigest=' + observed.digest;
  const detail = await call(path + query);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.observations.records.length, 6);
  assert.equal(detail.body.observations.selected, null, 'do not pick by recency');
  assert.equal(detail.body.runtime, 'not-checked');
  const selected = await call(path + query + referenceQuery);
  assert.equal(selected.status, 200);
  assert.deepEqual(selected.body.observations.selected.reference, observed);
  assert.equal(selected.body.observations.selected.historicalRelation, 'recorded-match');
  assert.equal(selected.body.acceptance, 'not-assessed');
  const wrong = aSaved.observation.reference;
  const wrongSelection = await call(
    path + query + '&observation=' + wrong.id + '&observationDigest=' + wrong.digest,
  );
  assert.equal(wrongSelection.status, 200);
  assert.equal(wrongSelection.body.observations.selected, null);
  assert.ok(wrongSelection.body.observations.selectionIssue);
  assert.equal((await call(path + query + '&observation=' + observed.id)).status, 400);
  const feedbackPath = '/api/product/work/change/feedback';
  const feedback = {
    id: 'runtime-problem',
    reportedAt: new Date().toISOString(),
    candidate: { ...candidateB, component: 'service', observation: observed },
    actual: 'The experienced service needs further verification.',
  };
  assert.equal((await call(feedbackPath, feedback)).status, 403);
  const savedFeedback = await call(feedbackPath, feedback, { allowFeedback: true });
  assert.equal(savedFeedback.status, 200, JSON.stringify(savedFeedback.body));
  assert.deepEqual(savedFeedback.body.feedback.report.resultContext.origin.observation, observed);
  assert.equal(savedFeedback.body.feedback.recordedState, 'open');
  const rejected = await call(
    feedbackPath,
    {
      ...feedback,
      id: 'wrong-observation',
      candidate: { ...feedback.candidate, observation: wrong },
    },
    { allowFeedback: true },
  );
  assert.equal(rejected.status, 409);
  // A later capture change cannot silently rebind the original feedback or
  // promote a damaged observation to a successful selection.
  await put(
    join(root, '.clinx/candidate-observations/change', observed.id, 'capture.json'),
    'damaged',
  );
  const damaged = await call(path + query + referenceQuery);
  assert.equal(damaged.status, 200);
  assert.equal(damaged.body.observations.selected, null);
  assert.ok(damaged.body.observations.selectionIssue);
  const retry = await call(feedbackPath, feedback, { allowFeedback: true });
  assert.equal(retry.status, 200);
  assert.deepEqual(retry.body.feedback.report.resultContext.origin.observation, observed);
});

test('archive reads never fetch, execute, refresh or require the old source to remain present', async (t) => {
  const { root, source, a, harness } = await setup(t);
  const candidate = await register(root, a, harness.url);
  const input = await observationInput(
    root,
    candidate,
    await observeCandidate(harness.url, a.manifest),
  );
  const preview = await previewCandidateObservation(root, 'change', input);
  const saved = await saveCandidateObservation(root, 'change', input);
  assert.equal(saved.observation.manifest.previewDigest, preview.digest);
  await harness.close();
  await rename(source, `${source}-removed`);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error('Unexpected network read');
  };
  try {
    const read = await readCandidateObservation(root, 'change', input.id);
    assert.equal(read.state, 'available');
    assert.equal(read.relation, 'recorded-match');
    assert.equal(read.digest, saved.reference.digest);
    assert.equal((await listCandidateObservations(root, 'change')).records[0].state, 'available');
    // Exact idempotent recovery needs only the saved request, not the unavailable original source.
    assert.equal((await saveCandidateObservation(root, 'change', input)).alreadyRecorded, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('expiration preserves historical relationship but never asserts a current match', async (t) => {
  const { root, a, harness } = await setup(t);
  const candidate = await register(root, a, harness.url);
  const input = await observationInput(
    root,
    candidate,
    await observeCandidate(harness.url, a.manifest),
    (capture) => {
      for (const record of capture.records) {
        record.startedAt = new Date(Date.parse(record.startedAt) - 301_000).toISOString();
        record.finishedAt = new Date(Date.parse(record.finishedAt) - 301_000).toISOString();
      }
    },
  );
  const saved = await saveCandidateObservation(root, 'change', input);
  assert.equal(saved.observation.state, 'available');
  assert.equal(saved.observation.freshness, 'expired');
  assert.equal(saved.observation.relation, 'unknown');
  assert.equal(saved.observation.historicalRelation, 'recorded-match');
  assert.ok(
    saved.observation.components.every(
      (value) => value.relation === 'unknown' && value.historicalRelation === 'recorded-match',
    ),
  );
  await assert.rejects(
    saveCandidateObservation(root, 'change', { ...input, id: randomUUID(), maxAgeSeconds: 301 }),
  );
});

test('unrelated new responses cannot renew old runtime evidence', async (t) => {
  const { root, a, harness } = await setup(t);
  const candidate = await register(root, a, harness.url);
  const raw = await observeCandidate(harness.url, a.manifest);
  const makeOld = (capture) => {
    for (const record of capture.records) {
      record.startedAt = new Date(Date.parse(record.startedAt) - 100_000).toISOString();
      record.finishedAt = new Date(Date.parse(record.finishedAt) - 100_000).toISOString();
    }
  };
  const old = await observationInput(root, candidate, raw, makeOld);
  old.maxAgeSeconds = 1;
  const baseline = await saveCandidateObservation(root, 'change', old);
  const padded = await observationInput(root, candidate, raw, (capture) => {
    makeOld(capture);
    capture.records.push(structuredClone(raw.records[5]));
  });
  padded.maxAgeSeconds = 1;
  const observed = await saveCandidateObservation(root, 'change', padded);
  assert.equal(baseline.observation.freshness, 'expired');
  assert.equal(observed.observation.freshness, 'expired');
  assert.equal(observed.observation.relation, 'unknown');
  assert.equal(observed.observation.historicalRelation, 'recorded-match');
  assert.equal(observed.observation.expiresAt, baseline.observation.expiresAt);
});

test('artifact bytes must be bracketed by their own component instance observations', async (t) => {
  const { root, a, harness } = await setup(t);
  const candidate = await register(root, a, harness.url);
  const raw = await observeCandidate(harness.url, a.manifest);
  const input = await observationInput(root, candidate, raw);
  // These three headers consistently identify the same entry, but the page and
  // script body captures occurred before this narrower component window.
  input.components[0].instance = {
    before: header(2, 'x-entry-instance'),
    consumer: header(3, 'x-entry-instance'),
    after: header(5, 'x-entry-instance'),
  };
  // Keep before/after endpoint identity equal to isolate the component window.
  const capture = JSON.parse(await readFile(join(root, input.capture.path), 'utf8'));
  capture.records[5].url = capture.records[2].url;
  // Routing uses its own endpoint before/after, independently of the component.
  input.routing.after = header(5, 'x-entry-instance');
  capture.records[0].url = capture.records[5].url;
  const bytes = JSON.stringify(capture);
  await writeFile(join(root, input.capture.path), bytes);
  input.capture.expectedSha256 = hash(bytes);
  const saved = await saveCandidateObservation(root, 'change', input);
  assert.equal(row(saved, 'web').relation, 'unknown');
  assert.match(row(saved, 'web').issues.join(' '), /within the capture window/);
});

test('missing, reordered or inconsistent raw identities and partial captures remain unknown', async (t) => {
  const { root, a, harness } = await setup(t);
  const candidate = await register(root, a, harness.url);
  const raw = await observeCandidate(harness.url, a.manifest);
  const mutateJson = (record, edit) => {
    const value = JSON.parse(Buffer.from(record.body, 'base64').toString());
    edit(value);
    const bytes = Buffer.from(JSON.stringify(value));
    record.body = bytes.toString('base64');
    record.sha256 = hash(bytes);
  };
  for (const [name, edit] of [
    [
      'missing instance',
      (capture) => {
        for (const index of [0, 5])
          mutateJson(capture.records[index], (value) => delete value.service.instance);
      },
    ],
    [
      'changed instance',
      (capture) =>
        mutateJson(capture.records[5], (value) => {
          value.service.instance = randomUUID();
        }),
    ],
    [
      'changed final artifact',
      (capture) =>
        mutateJson(capture.records[5], (value) => {
          value.service.artifact = 'different-build';
        }),
    ],
    [
      'wrong entry path',
      (capture) => {
        capture.records[1].url += 'other';
      },
    ],
    [
      'missing response',
      (capture) => {
        capture.records.length = 4;
      },
    ],
    [
      'empty after connection failure',
      (capture) => {
        capture.records.length = 0;
      },
    ],
    [
      'failed consumer response',
      (capture) => {
        capture.records[4].status = 502;
      },
    ],
  ]) {
    await t.test(name, async () => {
      const input = await observationInput(root, candidate, raw, edit);
      const saved = await saveCandidateObservation(root, 'change', input);
      assert.equal(saved.observation.state, 'available');
      assert.equal(saved.observation.relation, 'unknown');
    });
  }
  const incomplete = await observationInput(root, candidate, raw);
  incomplete.components[0].artifacts.pop();
  assert.equal(
    (await saveCandidateObservation(root, 'change', incomplete)).observation.relation,
    'unknown',
  );
  const unbracketed = await observationInput(root, candidate, raw);
  unbracketed.components[1].instance.after = unbracketed.components[1].instance.before;
  assert.equal(
    (await saveCandidateObservation(root, 'change', unbracketed)).observation.relation,
    'unknown',
  );
  const missingRoute = await observationInput(root, candidate, raw);
  missingRoute.routing.records.pop();
  assert.equal(
    (await saveCandidateObservation(root, 'change', missingRoute)).observation.relation,
    'unknown',
  );
});

test('original corruption, forged booleans, wrong candidate bindings and conflicting IDs are rejected', async (t) => {
  const { root, a, harness } = await setup(t);
  const candidate = await register(root, a, harness.url);
  const raw = await observeCandidate(harness.url, a.manifest);
  const input = await observationInput(root, candidate, raw);
  await assert.rejects(saveCandidateObservation(root, 'change', { ...input, ready: true }));
  await assert.rejects(
    saveCandidateObservation(root, 'change', {
      ...input,
      candidate: { ...candidate, digest: '0'.repeat(64) },
    }),
    /exact candidate/,
  );
  await assert.rejects(
    saveCandidateObservation(root, 'change', {
      ...input,
      candidate: { id: randomUUID(), digest: candidate.digest },
    }),
    /exact candidate/,
  );
  const saved = await saveCandidateObservation(root, 'change', input);
  assert.equal((await saveCandidateObservation(root, 'change', input)).alreadyRecorded, true);
  await assert.rejects(
    saveCandidateObservation(root, 'change', {
      ...input,
      observer: { ...input.observer, version: '2' },
    }),
    /different input/,
  );
  await writeFile(join(root, input.capture.path), '{}');
  assert.equal((await readCandidateObservation(root, 'change', input.id)).state, 'available');
  const archive = join(root, dirname(saved.path), 'capture.json');
  const original = await readFile(archive);
  await writeFile(archive, '{}');
  const corrupt = await readCandidateObservation(root, 'change', input.id);
  assert.equal(corrupt.state, 'unknown');
  assert.equal(corrupt.historicalRelation, 'unknown');
  await assert.rejects(saveCandidateObservation(root, 'change', input), /incomplete or invalid/);
  await writeFile(archive, original);
  const candidateRead = await readCandidate(root, 'change', candidate.id);
  await rm(join(root, dirname(candidateRead.path), candidateRead.manifest.originals[1].path));
  assert.equal((await readCandidateObservation(root, 'change', input.id)).state, 'unknown');
});

test('capture file scope, pinned bytes, body integrity and time bounds are enforced before writing', async (t) => {
  const { root, a, harness } = await setup(t);
  const candidate = await register(root, a, harness.url);
  const raw = await observeCandidate(harness.url, a.manifest);
  const input = await observationInput(root, candidate, raw);
  const changed = await observationInput(root, candidate, raw, (capture) => {
    capture.records[1].body = Buffer.from('wrong body').toString('base64');
  });
  await assert.rejects(saveCandidateObservation(root, 'change', changed), /SHA-256/);
  const base64 = await observationInput(root, candidate, raw, (capture) => {
    capture.records[1].body += '\n';
  });
  await assert.rejects(saveCandidateObservation(root, 'change', base64), /canonical base64/);
  const future = await observationInput(root, candidate, raw, (capture) => {
    capture.records[5].finishedAt = new Date(Date.now() + 60_000).toISOString();
  });
  await assert.rejects(saveCandidateObservation(root, 'change', future), /future/);
  const reordered = await observationInput(root, candidate, raw, (capture) => {
    capture.records[2].startedAt = capture.records[0].startedAt;
  });
  await assert.rejects(saveCandidateObservation(root, 'change', reordered), /sequence/);
  await assert.rejects(
    saveCandidateObservation(root, 'change', {
      ...input,
      capture: { ...input.capture, expectedSha256: '0'.repeat(64) },
    }),
    /expected SHA/,
  );
  await assert.rejects(
    saveCandidateObservation(root, 'change', {
      ...input,
      capture: { ...input.capture, source: 'unselected' },
    }),
    /outside task sources/,
  );
  await assert.rejects(
    saveCandidateObservation(root, 'change', {
      ...input,
      capture: { ...input.capture, path: '../outside.json' },
    }),
    /escapes/,
  );
  const link = join(root, '.clinx/inbox/link.json');
  await symlink(join(root, input.capture.path), link);
  await assert.rejects(
    saveCandidateObservation(root, 'change', {
      ...input,
      capture: { ...input.capture, path: relative(root, link) },
    }),
    /Symlink/,
  );
  const task = JSON.parse(await readFile(join(root, 'clinx/tasks/change/contract.json'), 'utf8'));
  task.context = [{ path: input.capture.path, use: 'exclude', why: 'Do not archive this capture' }];
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  await assert.rejects(saveCandidateObservation(root, 'change', input), /excluded/);
  assert.deepEqual((await listCandidateObservations(root, 'change')).records, []);
});

test('incomplete archive remains unknown and bounded lists retain other readable observations', async (t) => {
  const { root, a, harness } = await setup(t);
  const candidate = await register(root, a, harness.url);
  const raw = await observeCandidate(harness.url, a.manifest);
  const input = await observationInput(root, candidate, raw);
  const partialDirectory = join(root, '.clinx/candidate-observations/change', input.id);
  await mkdir(partialDirectory, { recursive: true });
  await put(join(partialDirectory, 'capture.json'), await readFile(join(root, input.capture.path)));
  assert.equal((await readCandidateObservation(root, 'change', input.id)).state, 'unknown');
  await assert.rejects(saveCandidateObservation(root, 'change', input), /incomplete/);
  const second = await observationInput(root, candidate, raw);
  await saveCandidateObservation(root, 'change', second);
  const listed = await listCandidateObservations(root, 'change');
  assert.equal(listed.records.length, 2);
  assert.deepEqual(
    new Set(listed.records.map((value) => value.state)),
    new Set(['unknown', 'available']),
  );
  assert.equal((await listCandidateObservations(root, 'change', { limit: 1 })).truncated, true);
  await assert.rejects(listCandidateObservations(root, 'change', { limit: 65 }));
  assert.equal((await readCandidateObservation(root, 'change', randomUUID())).state, 'absent');
});
