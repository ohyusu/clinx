import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, contract, json, put, cli } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { saveCandidate, readCandidate } from '../dist/experience-candidates.js';
import { reviewCandidates } from '../dist/review-candidates.js';
import { saveCandidateObservation } from '../dist/candidate-observations.js';
import { reviewResults } from '../dist/review-results.js';
import { resultContinuationState } from '../dist/review-results-state.js';
import { readHostTurn } from '../dist/host-turn-records.js';
import { resolveResultFeedback, addResultFeedback } from '../dist/result-feedback.js';
import { readTask } from '../dist/task.js';
import { openWorkspace } from '../dist/workspace.js';
import { hostSourceBinding } from '../dist/host-sessions.js';
import { startReview } from '../dist/review.js';

async function setup(t) {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = contract();
  delete task.obligations;
  delete task.claims;
  delete task.defaultClaim;
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  await put(join(root, 'artifacts/app.txt'), 'actual built bytes');
  const input = {
    version: 1,
    id: randomUUID(),
    title: 'Saved items result',
    producer: {
      kind: 'external',
      identity: 'fixture-builder',
      description: 'Explicit external build',
    },
    components: [
      {
        id: 'web',
        title: 'Web app',
        build: {
          identity: 'build-a',
          inputs: [
            {
              source: 'main',
              scope: 'Saved items',
              files: [{ path: 'src/input.txt', sha256: sha256('historical source bytes') }],
            },
          ],
          configuration: [],
          records: ['app'],
        },
        artifacts: ['web'],
        dependsOn: [],
      },
    ],
    artifacts: [{ id: 'web', kind: 'local', original: 'app' }],
    entries: [
      {
        id: 'preview',
        title: 'Saved items',
        kind: 'web',
        url: 'http://127.0.0.1:55555/',
        components: ['web'],
      },
    ],
    originals: [{ id: 'app', path: 'artifacts/app.txt', description: 'Original built bytes' }],
    limitations: [],
  };
  return { root, input };
}
async function work(root) {
  const id = randomUUID(),
    session = randomUUID(),
    turn = 'fixture-turn',
    continuation = 'Original bounded work';
  const { taskDigest } = await readTask(await openWorkspace(root), 'change');
  const request = {
    version: 1,
    taskId: 'change',
    input: {
      id,
      session,
      locale: 'zh-CN',
      focus: 'build',
      expectedDigest: 'a'.repeat(64),
      nativeDigest: 'b'.repeat(64),
    },
    createdAt: '2026-01-01T00:00:00Z',
    cwd: root,
    taskDigest,
    sourceBindingDigest: await hostSourceBinding(root, 'change'),
    policyDigest: 'c'.repeat(64),
    continuationDigest: sha256(continuation),
    socket: { path: join(root, 'unused.sock'), dev: 1, ino: 1, uid: 501 },
  };
  const path = join(root, '.clinx/browser-host-operations/change', id);
  await json(join(path, 'request.json'), request);
  await put(join(path, 'continuation.md'), continuation);
  await json(join(path, 'ack.json'), { requestDigest: sha256(canonical(request)), turn });
  return { id, session, turn, request, path };
}
async function finish(root, w, candidate, delivery = randomUUID()) {
  const report = {
    version: 3,
    kind: 'clinx-delivery-progress',
    taskId: 'change',
    delivery,
    operation: w.id,
    basisDigest: w.request.input.expectedDigest,
    disposition: 'review',
    summary: 'The result is ready for inspection.',
    remaining: [],
    blockers: [],
    candidates: [{ id: candidate.id, digest: candidate.digest }],
  };
  const output = {
    version: 1,
    id: w.id,
    taskId: 'change',
    requestDigest: sha256(canonical(w.request)),
    threadId: w.session,
    turnId: w.turn,
    recordedAt: '2026-01-01T00:01:00Z',
    messages: [
      {
        id: 'final',
        phase: 'final_answer',
        text: 'Actual result\n\n```clinx-delivery-progress\n' + JSON.stringify(report) + '\n```',
        truncated: false,
      },
    ],
    fileChanges: [],
    diff: null,
    incomplete: false,
  };
  const bytes = JSON.stringify(output) + '\n';
  await put(join(w.path, 'output.json'), bytes);
  await json(join(w.path, 'result.json'), {
    version: 1,
    id: w.id,
    taskId: 'change',
    requestDigest: sha256(canonical(w.request)),
    state: 'completed',
    turn: w.turn,
    finishedAt: '2026-01-01T00:01:00Z',
    error: null,
    outputDigest: sha256(bytes),
  });
  const request = {
    version: 1,
    taskId: 'change',
    input: {
      version: 1,
      kind: 'clinx-delivery-start',
      id: delivery,
      expectedPreview: w.request.input,
      authorization: {
        deliveryId: delivery,
        expectedConfigDigest: 'a'.repeat(64),
        expectedContractDigest: 'b'.repeat(64),
        intent: 'local-delivery',
        locale: 'zh-CN',
        submission: '2026-01-01T00-00-00-000Z-' + randomUUID(),
        expectedPreviewDigest: 'c'.repeat(64),
      },
    },
    operation: w.id,
    native: {},
    policyDigest: w.request.policyDigest,
    checkout: { state: 'unavailable' },
    cwd: root,
    socket: w.request.socket,
    createdAt: '2026-01-01T00:00:00Z',
    expiresAt: '2026-01-01T00:20:00Z',
  };
  const rootPath = join(root, '.clinx/delivery-delegations/change', delivery, 'request.json');
  await json(rootPath, request);
  return { report, request, rootPath };
}

test('selected runtime observation carries its exact finite window without renewing it', async (t) => {
  const { root, input } = await setup(t);
  const candidate = await saveCandidate(root, 'change', input);
  const start = Date.now() - 1000;
  const body = Buffer.from('actual built bytes');
  const capture = {
    version: 1,
    records: [0, 1, 2].map((index) => {
      const bytes = index === 1 ? body : Buffer.from('{}');
      return {
        url: index === 1 ? input.entries[0].url : input.entries[0].url + 'instance',
        startedAt: new Date(start + index * 2).toISOString(),
        finishedAt: new Date(start + index * 2 + 1).toISOString(),
        status: 200,
        headers: { 'x-instance': 'instance-a' },
        body: bytes.toString('base64'),
        sha256: sha256(bytes),
      };
    }),
  };
  const path = '.clinx/inbox/candidate-runtime.json',
    bytes = JSON.stringify(capture);
  await put(join(root, path), bytes);
  const header = (record) => ({ record, kind: 'header', name: 'x-instance' });
  const sequence = { before: header(0), consumer: header(1), after: header(2) };
  const saved = await saveCandidateObservation(root, 'change', {
    version: 1,
    id: randomUUID(),
    candidate: { id: candidate.id, digest: candidate.digest },
    observer: { id: 'fixture-observer', version: '1' },
    entry: 'preview',
    capture: { path, expectedSha256: sha256(bytes) },
    maxAgeSeconds: 300,
    components: [
      {
        id: 'web',
        instance: sequence,
        artifacts: [{ artifact: 'web', kind: 'body', record: 1 }],
      },
    ],
    routing: { ...sequence, records: [header(0), header(1), header(2)] },
  });
  const selection = {
    candidate: candidate.id,
    candidateDigest: candidate.digest,
    observation: saved.id,
    observationDigest: saved.reference.digest,
  };
  const projected = await reviewResults(root, 'change', selection);
  const runtime = projected.candidates.records[0].components[0].runtime;
  assert.equal(runtime.relation, 'recorded-match');
  assert.equal(runtime.freshness, 'within-window');
  assert.equal(runtime.observedAt, capture.records[0].startedAt);
  assert.equal(runtime.expiresAt, new Date(start + 300_000).toISOString());
  assert.deepEqual(runtime.reference, saved.reference);
  const again = await reviewCandidates(root, 'change', selection);
  assert.equal(
    again.records[0].components[0].runtime.expiresAt,
    runtime.expiresAt,
    'reading the result never restarts the observation window',
  );
  const withoutObservation = await reviewCandidates(root, 'change', {
    candidate: candidate.id,
    candidateDigest: candidate.digest,
  });
  assert.equal(withoutObservation.records[0].components[0].runtime.expiresAt, undefined);
  assert.equal(withoutObservation.records[0].components[0].runtime.freshness, 'unknown');
});

test('results use the retained native recovery basis only for explicit follow-up navigation', async (t) => {
  const { root } = await setup(t);
  for (const state of ['completed', 'failed', 'interrupted']) {
    for (const hadResult of [false, true]) {
      const original = await work(root);
      if (hadResult)
        await json(join(original.path, 'result.json'), {
          version: 1,
          id: original.id,
          taskId: 'change',
          requestDigest: sha256(canonical(original.request)),
          state: 'unknown',
          turn: original.turn,
          finishedAt: '2026-01-01T00:01:00Z',
          error: 'Original observer disconnected',
        });
      const before = await readHostTurn(root, 'change', original.id);
      await json(join(original.path, 'recovery.json'), {
        version: 1,
        ...before.recoveryBinding,
        state,
        errorPresent: state === 'failed',
        observedAt: new Date().toISOString(),
      });
      const result = await reviewResults(root, 'change', { work: original.id });
      assert.equal(result.work.state, state);
      assert.deepEqual(result.work.result, before.result);
      assert.deepEqual(resultContinuationState(result), {
        kind: 'previous',
        previous: result.work.continuationBasis,
      });
      assert.equal(result.work.output, null);
      assert.equal(result.candidates.records.length, 0);
      assert.equal(result.receiptDetails, null);
      assert.equal(result.delivery.receipt.verdict, null);
      assert.equal(result.executed, false);
    }
  }
});

test('candidate experience and one-text feedback work without conditions, never selecting a newer candidate', async (t) => {
  const { root, input } = await setup(t),
    a = await saveCandidate(root, 'change', input);
  const b = await saveCandidate(root, 'change', {
    ...input,
    id: randomUUID(),
    title: 'Other result',
    predecessor: { id: a.id, digest: a.digest },
  });
  const discovery = await reviewCandidates(root, 'change', {});
  assert.equal(discovery.records.length, 0);
  assert.equal(discovery.selection.kind, 'none');
  assert.deepEqual(
    new Set(discovery.history.map((item) => item.reference.id)),
    new Set([a.id, b.id]),
  );
  assert.ok(discovery.history.every((item) => item.originalIntegrity === 'not-checked'));
  const selection = { candidate: a.id, candidateDigest: a.digest },
    result = await reviewResults(root, 'change', selection);
  assert.equal(result.candidates.records.length, 1);
  assert.equal(result.candidates.records[0].reference.id, a.id);
  const component = result.candidates.records[0].components[0];
  assert.equal(component.runtime.relation, 'unknown');
  assert.equal(component.entries[0].url, input.entries[0].url);
  const feedback = {
    id: randomUUID(),
    reportedAt: new Date().toISOString(),
    actual: 'The new item is missing.',
    origin: component.feedback.origin,
  };
  const resolved = await resolveResultFeedback(root, 'change', feedback);
  assert.equal(resolved.original, null);
  const saved = await addResultFeedback(root, 'change', feedback);
  assert.equal(saved.report.resultContext.origin.id, a.id);
  await assert.rejects(
    resolveResultFeedback(root, 'change', {
      ...feedback,
      origin: { ...feedback.origin, component: 'missing' },
    }),
    /component/,
  );
  await assert.rejects(reviewCandidates(root, 'change', { candidate: a.id }), /digest/);
  await put(join(root, 'src/input.txt'), 'new working source');
  assert.equal((await readCandidate(root, 'change', a.id)).state, 'available');
  await put(join(root, a.path.replace(/manifest\.json$/, '') + 'originals/0.bin'), 'tampered');
  const damaged = await reviewCandidates(root, 'change', selection);
  assert.equal(damaged.records.length, 0);
  assert.equal(damaged.selection.candidate.id, a.id);
  assert.ok(damaged.issues.length);
  assert.notEqual(damaged.selection.candidate.id, b.id);
  assert.equal(damaged.history.length, 2, 'history navigation does not promote artifact integrity');
  const changedSelection = await reviewCandidates(root, 'change', {
    candidate: b.id,
    candidateDigest: 'f'.repeat(64),
  });
  assert.equal(changedSelection.records.length, 0);
  assert.equal(changedSelection.selection.candidate.digest, 'f'.repeat(64));
});

test('running work registers a candidate; only its intact completed delivery final selects it and pins repair context', async (t) => {
  const { root, input } = await setup(t),
    w = await work(root);
  const produced = cli(root, 'candidate', 'producer', 'change', '--record', w.id);
  assert.equal(produced.status, 0, produced.err);
  assert.equal(produced.out.producer.requestDigest, sha256(canonical(w.request)));
  input.producer = produced.out.producer;
  const saved = await saveCandidate(root, 'change', input);
  const running = await reviewCandidates(root, 'change', { work: w.id });
  assert.equal(running.records.length, 0);
  assert.equal(running.history, undefined, 'unfinished work does not borrow other saved results');
  const finished = await finish(root, w, saved),
    view = await reviewCandidates(root, 'change', { work: w.id });
  assert.equal(view.selection.kind, 'delivery', JSON.stringify(view));
  assert.equal(view.records.length, 1);
  const context = view.records[0].components[0].feedback;
  assert.notEqual(
    context.work.digest,
    input.producer.requestDigest,
    'continuation digest is not request digest',
  );
  const feedback = {
    id: randomUUID(),
    reportedAt: new Date().toISOString(),
    actual: 'The filter has no effect.',
    origin: context.origin,
    work: context.work,
  };
  assert.deepEqual((await resolveResultFeedback(root, 'change', feedback)).original, context.work);
  await assert.rejects(
    resolveResultFeedback(root, 'change', {
      ...feedback,
      work: { ...context.work, digest: input.producer.requestDigest },
    }),
    /changed/,
  );
  await json(finished.rootPath, { ...finished.request, operation: randomUUID() });
  const changedWork = await reviewCandidates(root, 'change', { work: w.id });
  assert.equal(changedWork.records.length, 0);
  assert.equal(
    changedWork.history,
    undefined,
    'invalid delivery selection is not replaced by history',
  );
  // Explicit historical material survives a missing host archive; no repair work is fabricated.
  await rm(w.path, { recursive: true, force: true });
  const history = await reviewCandidates(root, 'change', {
    candidate: saved.id,
    candidateDigest: saved.digest,
  });
  assert.equal(history.records.length, 1);
  assert.equal(history.records[0].components[0].feedback.work, undefined);
});

test('candidate HTTP writes use attachment capability, read-only recovery and exact query identities', async (t) => {
  const { root, input } = await setup(t);
  const s = await startReview(root, 'change', { allowAttachments: true });
  t.after(() => s.stop());
  const token = new URLSearchParams(new URL(s.url).hash.slice(1)).get('token');
  const request = async (path, method = 'GET', body) => {
    const response = await fetch(s.origin + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        Origin: s.origin,
        'Content-Type': 'application/json',
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, data: await response.json() };
  };
  const saved = await request('/api/candidates', 'POST', input);
  assert.equal(saved.status, 200);
  const again = await request('/api/candidates', 'POST', input);
  assert.equal(again.data.alreadySaved, true);
  const discovered = await request('/api/results');
  assert.equal(discovered.status, 200);
  assert.equal(discovered.data.candidates.records.length, 0);
  assert.deepEqual(discovered.data.candidates.history[0].reference, {
    id: input.id,
    digest: saved.data.digest,
  });
  const read = await request('/api/candidates/' + input.id);
  assert.equal(read.data.digest, saved.data.digest);
  const stamp = new Date(Date.now() - 1000).toISOString();
  const body = Buffer.from('actual built bytes');
  const capture = {
    version: 1,
    records: [0, 1, 2].map(() => ({
      url: input.entries[0].url,
      startedAt: stamp,
      finishedAt: stamp,
      status: 200,
      headers: { 'x-instance': 'fixture-instance' },
      body: body.toString('base64'),
      sha256: sha256(body),
    })),
  };
  const captureBytes = JSON.stringify(capture);
  await put(join(root, 'artifacts/capture.json'), captureBytes);
  const selector = (record) => ({ kind: 'header', record, name: 'x-instance' });
  const sequence = { before: selector(0), consumer: selector(1), after: selector(2) };
  const observationInput = {
    version: 1,
    id: randomUUID(),
    candidate: { id: input.id, digest: saved.data.digest },
    observer: { id: 'fixture-capture', version: '1' },
    entry: 'preview',
    capture: { path: 'artifacts/capture.json', expectedSha256: sha256(captureBytes) },
    components: [
      { id: 'web', instance: sequence, artifacts: [{ artifact: 'web', kind: 'body', record: 1 }] },
    ],
    routing: { ...sequence, records: [selector(0), selector(1), selector(2)] },
  };
  const observation = await request('/api/candidate-observations', 'POST', observationInput);
  assert.equal(observation.status, 200, JSON.stringify(observation.data));
  assert.equal(observation.data.observation.relation, 'recorded-match');
  const recovered = await request('/api/candidate-observations/' + observationInput.id);
  assert.equal(recovered.data.digest, observation.data.reference.digest);
  const pinnedQuery = new URLSearchParams({
    candidate: input.id,
    candidateDigest: saved.data.digest,
    observation: observationInput.id,
    observationDigest: observation.data.reference.digest,
  });
  const withRuntime = await request('/api/results?' + pinnedQuery);
  assert.equal(
    withRuntime.data.candidates.records[0].components[0].runtime.relation,
    'recorded-match',
  );
  assert.deepEqual(
    withRuntime.data.candidates.records[0].components[0].feedback.origin.observation,
    observation.data.reference,
  );
  await json(join(root, 'observation.json'), observationInput);
  const imported = cli(
    root,
    'candidate',
    'observe',
    'change',
    '--file',
    join(root, 'observation.json'),
  );
  assert.equal(imported.status, 0, imported.err);
  assert.equal(imported.out.alreadyRecorded, true);
  const observed = cli(
    root,
    'candidate',
    'observations',
    'change',
    '--record',
    observationInput.id,
  );
  assert.equal(observed.status, 0, observed.err);
  assert.equal(observed.out.digest, observation.data.reference.digest);
  const query = new URLSearchParams({ candidate: input.id, candidateDigest: saved.data.digest });
  const result = await request('/api/results?' + query);
  assert.equal(result.status, 200);
  assert.equal(result.data.candidates.records[0].reference.id, input.id);
  assert.notEqual((await request('/api/results?' + query + '&candidate=' + input.id)).status, 200);
  const ro = await startReview(root, 'change', { allowFeedback: true });
  t.after(() => ro.stop());
  const response = await fetch(ro.origin + '/api/candidates', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + new URLSearchParams(new URL(ro.url).hash.slice(1)).get('token'),
      Origin: ro.origin,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ...input, id: randomUUID() }),
  });
  assert.equal(response.status, 403);
  await json(join(root, 'candidate.json'), { ...input, id: randomUUID() });
  const added = cli(root, 'candidate', 'add', 'change', '--file', join(root, 'candidate.json'));
  assert.equal(added.status, 0, added.err);
  const listed = cli(root, 'candidate', 'list', 'change', '--record', added.out.id);
  assert.equal(listed.status, 0, listed.err);
  assert.equal(listed.out.digest, added.out.digest);
  assert.equal(await readFile(join(root, 'src/input.txt'), 'utf8'), 'baseline');
});
