import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, contract, json, put } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { saveCandidate } from '../dist/experience-candidates.js';
import { createProductProject } from '../dist/product-catalog.js';
import {
  readProductWorkList,
  readProductWork,
  readProductWorkBasis,
  createProductWork,
  readProductCandidate,
  readProductArtifact,
  previewProductContinuation,
} from '../dist/product-workspace.js';
import { checkpoint, readTask } from '../dist/task.js';
import { reviewAgreement, saveReviewAgreement } from '../dist/review-agreement.js';
import { openWorkspace } from '../dist/workspace.js';
import { hostSourceBinding } from '../dist/host-sessions.js';
import { inspectHostTurn } from '../dist/review-host-turns.js';
import { productWorkspaceRoute } from '../dist/product-workspace-routes.js';
import { taskHandoff } from '../dist/task-handoff.js';

async function setup(t) {
  const root = await realpath(await fixture());
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
const call = (root, pathname, { method = 'GET', body, options = {}, owner } = {}) => {
  const url = new URL(pathname, 'http://localhost');
  return productWorkspaceRoute(
    {
      root,
      method,
      pathname: url.pathname,
      searchParams: url.searchParams,
      body,
    },
    { options, ...(owner ? { owner } : {}) },
  );
};
async function result(root, body = '# Delivery\n\nOriginal complete document.\n', suffix = 'md') {
  await put(join(root, '.clinx/inbox/build.json'), '{"build":"synthetic"}');
  await put(join(root, '.clinx/inbox/result.' + suffix), body);
  return saveCandidate(root, 'change', {
    version: 1,
    id: randomUUID(),
    title: 'Original saved delivery',
    producer: {
      kind: 'external',
      identity: 'fixture-builder',
      description: 'Synthetic test build',
    },
    components: [
      {
        id: 'document',
        title: 'Delivery document',
        summary: 'A retained document',
        build: {
          identity: 'fixture-v1',
          inputs: [
            {
              source: 'main',
              scope: 'Synthetic source',
              files: [{ path: 'src/input.txt', sha256: sha256('baseline') }],
            },
          ],
          configuration: [],
          records: ['build'],
        },
        artifacts: ['document'],
        dependsOn: [],
      },
    ],
    artifacts: [{ id: 'document', kind: 'local', original: 'document' }],
    entries: [
      {
        id: 'preview',
        title: 'Declared preview',
        kind: 'web',
        url: 'https://example.test/preview',
        components: ['document'],
      },
    ],
    originals: [
      { id: 'build', path: '.clinx/inbox/build.json', description: 'Build declaration' },
      { id: 'document', path: '.clinx/inbox/result.' + suffix, description: 'Delivery original' },
    ],
    limitations: ['Preview availability and business acceptance have not been checked'],
  });
}

test('product proposal adoption preserves source provenance and rejects stale suggestions before writing', async (t) => {
  const root = await setup(t);
  const options = { allowTaskWrites: true };
  const path = '/api/product/work/change/work-items/proposals';
  const make = async () => {
    const context = await taskHandoff(root, 'change', { purpose: 'work-items' });
    const proposal = {
      version: 1,
      kind: 'clinx-work-items',
      taskId: 'change',
      basisDigest: context.digest,
      summary: 'Explicit checked split',
      questions: ['Confirm the interface behavior.'],
      workItems: [
        {
          id: 'interface',
          title: 'Interface',
          outcome: 'A checked contract',
          sources: ['main'],
          dependsOn: [],
          scenarios: [],
        },
      ],
    };
    return {
      source: { text: JSON.stringify(proposal) },
      workItems: proposal.workItems,
      reason: 'Reviewed the original proposal.',
    };
  };
  const input = await make();
  assert.equal((await call(root, path + '/preview', { method: 'POST', body: input })).status, 403);
  const preview = await call(root, path + '/preview', { method: 'POST', body: input, options });
  assert.equal(preview.status, 200);
  const save = {
    ...input,
    expectedProposalDigest: preview.body.proposalDigest,
    expectedPreviewDigest: preview.body.previewDigest,
  };
  assert.equal((await call(root, path + '/save', { method: 'POST', body: save })).status, 403);
  const saved = await call(root, path + '/save', { method: 'POST', body: save, options });
  assert.equal(saved.status, 200);
  const receipt = await call(
    root,
    '/api/product/work/change/work-items/adoption?revision=' + saved.body.revision,
  );
  assert.equal(receipt.status, 200);
  assert.equal(receipt.body.adoption.proposalDigest, save.expectedProposalDigest);
  assert.equal(receipt.body.adoption.previewDigest, save.expectedPreviewDigest);
  assert.deepEqual(receipt.body.adoption.adoptedWorkItems, input.workItems);
  assert.deepEqual(receipt.body.issues, []);
  assert.equal(receipt.body.declarationMatch, 'matches');
  const next = await make();
  const prior = await call(root, path + '/preview', { method: 'POST', body: next, options });
  const contractPath = join(root, 'clinx/tasks/change/contract.json');
  const current = JSON.parse(await readFile(contractPath, 'utf8'));
  await json(contractPath, { ...current, outcome: 'Changed requirement context' });
  const before = await readFile(contractPath);
  const rejected = await call(root, path + '/save', {
    method: 'POST',
    options,
    body: {
      ...next,
      expectedProposalDigest: prior.body.proposalDigest,
      expectedPreviewDigest: prior.body.previewDigest,
    },
  });
  assert.equal(rejected.status, 409);
  assert.equal(rejected.body.code, 'work_item_proposal_not_recorded');
  assert.equal(rejected.body.notRecorded, true);
  assert.deepEqual(await readFile(contractPath), before);
  assert.equal(
    (await call(root, '/api/product/work/change/work-items/adoption')).body.adoption.previewDigest,
    save.expectedPreviewDigest,
  );
});

test('project work is paged and searched inside its explicit membership', async (t) => {
  const root = await setup(t);
  for (const id of ['aaa', 'z-first', 'z-second'])
    await json(join(root, 'clinx/tasks/' + id + '/contract.json'), {
      ...contract(),
      id,
      title: id === 'z-second' ? 'Checkout accessibility' : id,
    });
  const { project } = await createProductProject(root, {
    requestId: randomUUID(),
    project: { name: 'Storefront', workIds: ['z-first', 'z-second'] },
  });
  const first = await readProductWorkList(root, { project: project.id, limit: 1 });
  assert.deepEqual(
    first.items.map((item) => item.id),
    ['z-first'],
  );
  assert.equal(first.items[0].href, '/app/work/z-first');
  assert.equal(first.items[0].state, 'unknown', 'A saved requirement does not claim execution');
  assert.ok(first.nextAfter);
  const second = await readProductWorkList(root, {
    project: project.id,
    limit: 1,
    after: first.nextAfter,
  });
  assert.deepEqual(
    second.items.map((item) => item.id),
    ['z-second'],
  );
  assert.equal(second.nextAfter, null);
  const search = await readProductWorkList(root, {
    project: project.id,
    q: 'accessibility',
    limit: 1,
  });
  assert.deepEqual(
    search.items.map((item) => item.id),
    ['z-second'],
  );
  await assert.rejects(
    readProductWorkList(root, { project: project.id, q: 'new filter', after: first.nextAfter }),
    /filters changed/,
  );
  const unassigned = await readProductWorkList(root, { project: 'unassigned', limit: 200 });
  assert.deepEqual(
    unassigned.items.map((item) => item.id),
    ['aaa', 'change'],
  );
});

test('creation uses the original intake and config fence, preserves retries, and starts no work', async (t) => {
  const root = await setup(t);
  const basis = await readProductWorkBasis(root, { allowTaskWrites: true });
  const body = {
    expectedConfigDigest: basis.expectedConfigDigest,
    expectedContractDigest: null,
    intake: {
      id: 'delivery-request',
      text: 'Improve checkout\n\nKeep accessibility and current data.',
      sources: ['main'],
      locale: 'zh-CN',
    },
  };
  const denied = await call(root, '/api/product/work', { method: 'POST', body });
  assert.equal(denied.status, 403);
  await assert.rejects(stat(join(root, 'clinx/tasks/delivery-request')), { code: 'ENOENT' });
  const created = await createProductWork(root, body);
  assert.equal(created.executed, false);
  assert.equal(created.alreadyRecorded, false);
  assert.equal(created.href, '/app/work/delivery-request');
  const saved = JSON.parse(
    await readFile(join(root, 'clinx/tasks/delivery-request/contract.json'), 'utf8'),
  );
  assert.equal(saved.intake.text, body.intake.text);
  assert.equal(saved.intake.state, 'needs-review');
  assert.equal(saved.outcome, body.intake.text);
  assert.equal((await createProductWork(root, body)).alreadyRecorded, true);
  await assert.rejects(
    createProductWork(root, { ...body, intake: { ...body.intake, text: 'Different request' } }),
  );
  await assert.rejects(
    createProductWork(root, { ...body, expectedConfigDigest: 'f'.repeat(64) }),
    /changed/,
  );
  await assert.rejects(stat(join(root, '.clinx/browser-host-operations')), { code: 'ENOENT' });
});

test('a product requirement can be split into work items and followed item by item', async (t) => {
  const root = await setup(t);
  const basis = await readProductWorkBasis(root, { allowTaskWrites: true });
  await createProductWork(root, {
    expectedConfigDigest: basis.expectedConfigDigest,
    expectedContractDigest: null,
    intake: {
      id: 'split-request',
      text: 'Ship a reward that spans several surfaces',
      sources: ['main'],
      locale: 'zh-CN',
    },
  });
  // The plan and its work items must be readable from the product origin; when
  // they were review-only the product panel could not show a split at all.
  const plan = await call(root, '/api/product/work/split-request/plan');
  assert.equal(plan.status, 200);
  const listed = await call(root, '/api/product/work/split-request/work-items');
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body.items, []);

  const payload = {
    expectedConfigDigest: plan.body.configDigest,
    expectedContractDigest: plan.body.contractDigest,
    reason: 'Split by surface',
    workItems: [
      {
        id: 'first-surface',
        title: 'Entry surface',
        outcome: 'The entry surface offers the new choice',
        sources: ['main'],
        dependsOn: [],
      },
      {
        id: 'second-surface',
        title: 'Result surface',
        outcome: 'The result surface shows the reward',
        sources: ['main'],
        dependsOn: ['first-surface'],
      },
    ],
  };
  const denied = await call(root, '/api/product/work/split-request/work-items/preview', {
    method: 'POST',
    body: payload,
  });
  assert.equal(denied.status, 403);
  const options = { allowTaskWrites: true };
  const preview = await call(root, '/api/product/work/split-request/work-items/preview', {
    method: 'POST',
    body: payload,
    options,
  });
  assert.equal(preview.status, 200);
  const saved = await call(root, '/api/product/work/split-request/work-items/save', {
    method: 'POST',
    body: { ...payload, expectedPreviewDigest: preview.body.digest },
    options,
  });
  assert.equal(saved.status, 200);

  const after = await call(root, '/api/product/work/split-request/work-items', { options });
  assert.deepEqual(
    after.body.items.map((entry) => entry.item.id),
    ['first-surface', 'second-surface'],
  );
  // Dependency order is computed, not declared by the caller.
  assert.equal(after.body.items[0].readiness.state, 'available');
  assert.equal(after.body.items[1].readiness.state, 'waiting');
  assert.deepEqual(after.body.items[1].readiness.blockedDependencies, ['first-surface']);
  assert.equal(after.body.allowTaskWrites, true);
  // Handing an unknown item to the agent must fail on the item, not surface as
  // an unrelated "connect a host" state.
  await assert.rejects(
    call(root, '/api/product/work/split-request/continue/preview', {
      method: 'POST',
      body: {
        text: 'continue',
        locale: 'zh-CN',
        source: 'main',
        workItem: { id: 'missing-item', declarationDigest: '0'.repeat(64) },
      },
    }).then((reply) => {
      if (reply.status >= 400) throw new Error(reply.body.error);
      return reply;
    }),
    /not declared/,
  );
});

test('new and edited requirements use real contract modification time until a checkpoint takes precedence', async (t) => {
  const root = await setup(t);
  const basis = await readProductWorkBasis(root, { allowTaskWrites: true });
  const id = 'timed-request';
  await createProductWork(root, {
    expectedConfigDigest: basis.expectedConfigDigest,
    expectedContractDigest: null,
    intake: { id, text: 'Create a readable request', sources: ['main'], locale: 'en' },
  });
  const file = join(root, 'clinx/tasks', id, 'contract.json');
  const createdAt = (await stat(file)).mtime.toISOString();
  const updatedAt = async () => ({
    list: (await readProductWorkList(root)).items.find((item) => item.id === id).updatedAt,
    detail: (await readProductWork(root, id)).work.updatedAt,
  });
  assert.deepEqual(await updatedAt(), { list: createdAt, detail: createdAt });

  // A historical filesystem timestamp makes the edit assertion deterministic and
  // also proves the displayed fallback is the real file metadata, not Date.now().
  const beforeEdit = new Date('2020-01-02T03:04:05.000Z');
  await utimes(file, beforeEdit, beforeEdit);
  assert.deepEqual(await updatedAt(), {
    list: beforeEdit.toISOString(),
    detail: beforeEdit.toISOString(),
  });
  const agreement = await reviewAgreement(root, id);
  await saveReviewAgreement(root, id, {
    expectedConfigDigest: agreement.workspace.configDigest,
    expectedContractDigest: agreement.contractDigest,
    edit: {
      id,
      title: 'Refined readable request',
      outcome: 'Preserve the original request and clarify its goal',
      sources: ['main'],
      scope: agreement.task.scope,
      mode: agreement.task.mode,
      invariants: [],
      authority: [],
      nonGoals: [],
    },
    reason: 'Clarify the requested outcome',
  });
  const editedAt = (await stat(file)).mtime.toISOString();
  assert.ok(Date.parse(editedAt) > beforeEdit.getTime());
  // Both surfaces must report the same recorded revision time…
  const afterEdit = await updatedAt();
  assert.equal(afterEdit.list, afterEdit.detail);
  assert.ok(Date.parse(afterEdit.list) > beforeEdit.getTime());
  // …and an unrelated touch of the file must not fabricate a newer update.
  await utimes(file, beforeEdit, beforeEdit);
  const afterTouch = await updatedAt();
  assert.equal(afterTouch.list, afterEdit.list);
  assert.equal(afterTouch.detail, afterEdit.detail);
  assert.equal((await readProductWork(root, id)).work.title, 'Refined readable request');

  const saved = await checkpoint(await openWorkspace(root), id, {
    focus: 'contract',
    state: 'active',
    summary: 'Reviewed the requested goal',
    next: 'Read the resulting proposal',
  });
  const laterMetadata = new Date('2030-01-02T03:04:05.000Z');
  await utimes(file, laterMetadata, laterMetadata);
  assert.deepEqual(await updatedAt(), {
    list: saved.checkpoint.createdAt,
    detail: saved.checkpoint.createdAt,
  });
});

test('result navigation does not claim original integrity; exact content remains the saved original', async (t) => {
  const root = await setup(t);
  const saved = await result(root);
  const detail = await readProductWork(root, 'change');
  assert.equal(detail.requirement.task.outcome, contract().outcome);
  assert.equal(detail.capabilities.continueWork, false);
  assert.equal(detail.candidates.records[0].originalIntegrity, 'not-checked');
  const selected = await readProductCandidate(root, 'change', saved.id, saved.digest);
  assert.equal(selected.originalIntegrity, 'matches');
  assert.equal(selected.runtime, 'not-checked');
  assert.equal(selected.acceptance, 'not-assessed');
  assert.equal(selected.entries[0].url, 'https://example.test/preview');
  assert.deepEqual(selected.components[0].feedback.origin, {
    kind: 'candidate',
    id: saved.id,
    digest: saved.digest,
    component: 'document',
  });
  await put(join(root, '.clinx/inbox/result.md'), 'Changed working file');
  const content = await readProductArtifact(root, 'change', saved.id, 'document', saved.digest);
  assert.equal(content.content.text, '# Delivery\n\nOriginal complete document.\n');
  assert.equal(content.content.format, 'markdown');
  await assert.rejects(
    readProductArtifact(root, 'change', saved.id, 'document', 'f'.repeat(64)),
    /changed/,
  );
  await assert.rejects(
    readProductArtifact(root, 'change', saved.id, 'not-registered', saved.digest),
    /not registered/,
  );
  await assert.rejects(readProductArtifact(root, 'change', saved.id, '../document', saved.digest));
  await writeFile(
    join(root, '.clinx/experience-candidates/change', saved.id, 'originals/1.bin'),
    'Tampered',
  );
  assert.equal((await readProductWork(root, 'change')).candidates.records.length, 1);
  const rejected = await call(
    root,
    '/api/product/work/change/candidates/' +
      saved.id +
      '/artifacts/document?digest=' +
      saved.digest,
  );
  assert.equal(rejected.status, 409);
  assert.equal(rejected.binary, undefined);
});

test('artifact bytes download as a sandboxed attachment; the read route never runs HTML', async (t) => {
  const root = await setup(t);
  const saved = await result(root, '<script>globalThis.untrusted=true</script>', 'html');
  const path =
    '/api/product/work/change/candidates/' +
    saved.id +
    '/artifacts/document?digest=' +
    saved.digest;
  const text = await call(root, path);
  assert.equal(text.body.kind, 'text');
  assert.match(text.body.text, /<script>/);
  assert.equal(text.binary, undefined);
  // Running an archived page is a separate, token-bound preview route. Without
  // a session secret no preview address is issued at all, and the default
  // artifact read stays inert text.
  assert.equal(text.body.previewHref, undefined);
  const download = await call(root, path + '&download=1');
  assert.ok(Buffer.isBuffer(download.binary));
  assert.equal(download.headers['Content-Type'], 'application/octet-stream');
  assert.match(download.headers['Content-Disposition'], /^attachment/);
  assert.match(download.headers['Content-Security-Policy'], /sandbox/);
  assert.equal((await call(root, path + '&digest=' + saved.digest)).status, 400);
  assert.equal((await call(root, path + '&path=/private/file')).status, 400);
});

test('feedback stays bound to the exact candidate and repeated saves retain the same report', async (t) => {
  const root = await setup(t);
  const saved = await result(root);
  const body = {
    id: 'checkout-feedback',
    reportedAt: new Date().toISOString(),
    candidate: { id: saved.id, digest: saved.digest, component: 'document' },
    actual: 'The keyboard focus is invisible.',
    expected: 'The focused button is clearly outlined.',
  };
  assert.equal(
    (await call(root, '/api/product/work/change/feedback', { method: 'POST', body })).status,
    403,
  );
  const first = await call(root, '/api/product/work/change/feedback', {
    method: 'POST',
    body,
    options: { allowFeedback: true },
  });
  assert.equal(first.status, 200);
  assert.equal(first.body.feedback.report.actual, body.actual);
  assert.equal(first.body.feedback.report.resultContext.origin.id, saved.id);
  assert.equal(first.body.feedback.report.resultContext.origin.digest, saved.digest);
  assert.equal(first.body.feedback.recordedState, 'open');
  assert.equal(first.body.executed, false);
  await writeFile(
    join(root, '.clinx/experience-candidates/change', saved.id, 'originals/1.bin'),
    'Changed after report',
  );
  const retry = await call(root, '/api/product/work/change/feedback', {
    method: 'POST',
    body,
    options: { allowFeedback: true },
  });
  assert.equal(
    retry.status,
    200,
    'Identical feedback remains replayable after source/result changes',
  );
  assert.equal(retry.body.feedback.report.reportedAt, body.reportedAt);
  const conflict = await call(root, '/api/product/work/change/feedback', {
    method: 'POST',
    body: { ...body, actual: 'Different report' },
    options: { allowFeedback: true },
  });
  assert.equal(conflict.status, 409);
  assert.equal(
    conflict.body.notRecorded,
    undefined,
    'An existing report is never called not recorded',
  );
  assert.match(conflict.body.inspectUrl, /checkout-feedback$/);
});

test('ordinary product work prepares continuous delivery and refuses stale or ambiguous predecessors', async (t) => {
  const root = await setup(t);
  let current = null;
  const preparations = [];
  const owner = {
    hostConnection: {
      enabled: true,
      allowCreate: true,
      status: () => ({ enabled: true }),
      turns: {
        activity: () => null,
        prepare() {
          throw new Error('Ordinary delivery must not select a turn');
        },
      },
    },
    deliveries: {
      summary: async () => current,
      inspect: async () => current,
      prepare: async (_task, selection) => {
        preparations.push(selection);
        return { delivery: { input: { version: 2, id: randomUUID(), selection } } };
      },
    },
  };
  const services = { options: { allowTaskWrites: true, allowHostTurns: true }, owner };
  const first = await previewProductContinuation(
    root,
    'change',
    {
      text: 'Implement the complete requirement.',
    },
    services,
  );
  assert.equal(first.driver, 'native-goal');
  assert.equal(first.submitUrl, '/tasks/change/api/deliveries');
  assert.equal(preparations[0].driver, 'native-goal');
  assert.equal(preparations[0].session, undefined);
  const id = randomUUID(),
    requestDigest = 'd'.repeat(64);
  current = { driver: 'native-goal', id, requestDigest, state: 'running', continuationBasis: null };
  const running = await previewProductContinuation(root, 'change', { text: 'Continue.' }, services);
  assert.equal(running.state, 'working');
  assert.equal(running.delivery.id, id);
  current = { ...current, state: 'unknown' };
  const unknown = await previewProductContinuation(root, 'change', { text: 'Continue.' }, services);
  assert.equal(unknown.state, 'needs-reconciliation');
  assert.equal(preparations.length, 1);
  current = { ...current, state: 'awaiting-review', continuationBasis: { id, requestDigest } };
  const continued = await previewProductContinuation(
    root,
    'change',
    {
      text: 'Finish the remaining work.',
      previousDelivery: { id, requestDigest },
    },
    services,
  );
  assert.equal(continued.driver, 'native-goal');
  assert.deepEqual(preparations[1].continuation, { delivery: id, requestDigest });
  await assert.rejects(
    () =>
      previewProductContinuation(
        root,
        'change',
        {
          text: 'Continue.',
          previousDelivery: { id, requestDigest: 'e'.repeat(64) },
        },
        services,
      ),
    /preceding delivery changed/,
  );
  await assert.rejects(
    () =>
      previewProductContinuation(
        root,
        'change',
        {
          text: 'Continue.',
          session: randomUUID(),
        },
        services,
      ),
    /does not select a turn session/,
  );
  await assert.rejects(
    () =>
      previewProductContinuation(
        root,
        'change',
        {
          text: 'Propose only.',
          purpose: 'work-items',
          previousDelivery: { id, requestDigest },
        },
        services,
      ),
    /Planning only proposes/,
  );
});

test('explicit work-item planning prepares a scoped native turn without engineering authorization', async (t) => {
  const root = await setup(t);
  const none = await previewProductContinuation(
    root,
    'change',
    { text: 'Continue checkout improvements', purpose: 'work-items' },
    { options: {} },
  );
  assert.equal(none.state, 'needs-host');
  let prepared = null;
  let dispatched = false;
  const owner = {
    hostConnection: {
      enabled: true,
      allowCreate: true,
      status: () => ({ enabled: true }),
      turns: {
        activity: () => null,
        prepare: async (_task, input) => {
          prepared = input;
          return {
            input: {
              ...input,
              id: randomUUID(),
              expectedDigest: 'a'.repeat(64),
              nativeDigest: 'b'.repeat(64),
            },
          };
        },
        start: async () => {
          dispatched = true;
        },
      },
    },
  };
  const choices = await previewProductContinuation(
    root,
    'change',
    { text: 'Continue checkout improvements', purpose: 'work-items' },
    { options: { allowHostTurns: true }, owner },
  );
  assert.equal(choices.state, 'needs-session');
  assert.equal(choices.allowCreate, true);
  assert.equal(prepared, null);
  const session = randomUUID();
  const ready = await previewProductContinuation(
    root,
    'change',
    {
      text: 'Continue checkout improvements',
      purpose: 'work-items',
      session,
      source: 'main',
    },
    { options: { allowHostTurns: true }, owner },
  );
  assert.equal(ready.state, 'ready');
  assert.equal(prepared.session, session);
  assert.equal(prepared.source, 'main');
  assert.equal(prepared.instruction, 'Continue checkout improvements');
  assert.equal(prepared.purpose, 'work-items');
  assert.equal(prepared.focus, 'contract');
  assert.deepEqual(ready.submission, ready.preview.input);
  assert.equal(ready.submitUrl, '/tasks/change/api/host-turns');
  assert.equal(dispatched, false);
  const disabled = await call(root, '/api/product/work/change/continue/preview', {
    method: 'POST',
    body: { text: 'Continue' },
    owner,
  });
  assert.equal(disabled.status, 403);
});

test('an unknown newest planning turn is reconciled and never skipped for an older success', async (t) => {
  const root = await setup(t);
  const session = randomUUID();
  const taskDigest = (await readTask(await openWorkspace(root), 'change')).taskDigest;
  const sourceBindingDigest = await hostSourceBinding(root, 'change');
  async function archive(createdAt, state) {
    const id = randomUUID();
    const continuation = 'Original task-bound continuation ' + id;
    const request = {
      version: 1,
      taskId: 'change',
      input: {
        id,
        session,
        expectedDigest: 'b'.repeat(64),
        nativeDigest: 'c'.repeat(64),
        locale: 'zh-CN',
        focus: 'contract',
        purpose: 'work-items',
        instruction: 'Keep the preceding request',
      },
      createdAt,
      cwd: root,
      taskDigest,
      sourceBindingDigest,
      continuationDigest: sha256(continuation),
      socket: { path: join(root, 'unused.sock'), dev: 1, ino: 1, uid: 501 },
    };
    const directory = join(root, '.clinx/browser-host-operations/change', id);
    await json(join(directory, 'request.json'), request);
    await put(join(directory, 'continuation.md'), continuation);
    const requestDigest = sha256(canonical(request));
    const turn = 'turn-' + id;
    await json(join(directory, 'ack.json'), { requestDigest, turn });
    if (state)
      await json(join(directory, 'result.json'), {
        version: 1,
        id,
        taskId: 'change',
        requestDigest,
        finishedAt: createdAt,
        state,
        turn,
        error: null,
      });
    return { id, directory, requestDigest, turn };
  }
  await archive('2026-01-01T00:00:00.000Z', 'completed');
  const latest = await archive('2026-01-02T00:00:00.000Z');
  const preparations = [];
  const owner = {
    hostConnection: {
      enabled: true,
      allowCreate: true,
      status: () => ({ enabled: true }),
      turns: {
        activity: () => null,
        prepare: async (_task, input) => {
          preparations.push(input);
          return {
            input: {
              ...input,
              id: randomUUID(),
              expectedDigest: 'a'.repeat(64),
              nativeDigest: 'b'.repeat(64),
            },
          };
        },
      },
    },
  };
  const unresolved = await previewProductContinuation(
    root,
    'change',
    {
      text: 'Apply the requested improvements',
      purpose: 'work-items',
    },
    { options: { allowHostTurns: true }, owner },
  );
  assert.equal(unresolved.state, 'needs-reconciliation');
  assert.equal(unresolved.operation.id, latest.id);
  assert.equal(preparations.length, 0);
  await json(join(latest.directory, 'result.json'), {
    version: 1,
    id: latest.id,
    taskId: 'change',
    requestDigest: latest.requestDigest,
    finishedAt: '2026-01-02T00:01:00.000Z',
    state: 'completed',
    turn: latest.turn,
    error: null,
  });
  const exact = await inspectHostTurn(root, 'change', latest.id);
  const ready = await previewProductContinuation(
    root,
    'change',
    {
      text: 'Apply the requested improvements',
      purpose: 'work-items',
    },
    { options: { allowHostTurns: true }, owner },
  );
  assert.equal(ready.state, 'ready');
  assert.deepEqual(preparations[0].previous, exact.continuationBasis);
  assert.notEqual(preparations[0].previous.digest, latest.requestDigest);
  assert.equal(preparations[0].session, session);
  assert.equal(preparations[0].focus, 'contract');
  assert.equal(preparations[0].purpose, 'work-items');
});

test('a nonexistent task route returns 404 without inventing a saved work item', async (t) => {
  const root = await setup(t);
  const response = await call(root, '/api/product/work/missing');
  assert.equal(response.status, 404);
  assert.equal(response.body.work, undefined);
});
