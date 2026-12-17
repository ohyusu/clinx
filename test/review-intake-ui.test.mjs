import test from 'node:test';
import assert from 'node:assert/strict';
import { createContext, runInContext } from 'node:vm';
import { randomUUID } from 'node:crypto';
import { requirementIntakeScript } from '../dist/review-intake-ui.js';

function controller({
  storage = new Map(),
  selectors = [],
  failure,
  token = 'private-session',
} = {}) {
  const requests = [],
    notices = [];
  const context = createContext({
    crypto: { randomUUID },
    sessionStorage: {
      getItem(key) {
        if (failure === 'read') throw Error('denied');
        return storage.get(key) ?? null;
      },
      setItem(key, value) {
        if (failure === 'save') throw Error('quota');
        if (failure !== 'silent') storage.set(key, value);
      },
      removeItem(key) {
        if (failure === 'clear') throw Error('denied');
        storage.delete(key);
      },
    },
  });
  runInContext(requirementIntakeScript, context);
  const create = runInContext('createRequirementIntake', context);
  const api = create({
    token,
    locale: 'zh-CN',
    selectors,
    notice: (text, error) => notices.push({ text, error }),
    request: (path, options) =>
      new Promise((resolve, reject) => requests.push({ path, options, resolve, reject })),
  });
  return { api, requests, notices, storage };
}
const configured = (c, text = '保留这份原始需求，不执行模型。') => {
  const draft = c.api.fresh(text);
  draft.configDigest = 'a'.repeat(64);
  draft.sources = ['main'];
  return draft;
};

test('a cold-start handoff retains the exact draft and restores it without a write', () => {
  const first = controller(),
    draft = first.api.fresh('私人正文 https://example.test/prd');
  const destination = first.api.handoff(draft, '/workspace');
  assert.equal(destination, '/workspace#intake=' + draft.fields['task-id']);
  assert.ok(!destination.includes('私人') && !destination.includes('private-session'));
  assert.equal(first.requests.length, 0);
  const next = controller({ storage: first.storage, selectors: [draft.fields['task-id']] });
  assert.equal(next.api.read().fields['intake-text'], draft.fields['intake-text']);
  assert.equal(next.api.current.configDigest, '');
  assert.equal(next.requests.length, 0);
});

test('one confirmed intake submission uses the original contract and exact destination', async () => {
  const c = controller(),
    draft = configured(c);
  const saving = c.api.submit(draft);
  assert.equal(await c.api.submit(draft), null);
  assert.equal(c.requests.length, 1);
  const request = c.requests[0],
    input = JSON.parse(request.options.body);
  assert.equal(request.path, '/api/tasks');
  assert.equal(input.intake.id, draft.fields['task-id']);
  assert.equal(input.intake.text, draft.fields['intake-text']);
  assert.deepEqual(input.intake.sources, ['main']);
  assert.equal(input.expectedConfigDigest, draft.configDigest);
  assert.equal(input.expectedContractDigest, null);
  assert.equal(c.api.current.pending, true);
  request.resolve({ task: input.intake.id });
  const saved = await saving;
  assert.equal(saved.href, '/tasks/' + input.intake.id + '/work#delivery=prepare&focus=build');
  assert.equal(saved.cleared, true);
  assert.equal(c.storage.size, 0);
});

test('unknown saves cannot use ordinary submit and retry only after an exact read and explicit action', async () => {
  const c = controller(),
    draft = configured(c);
  const saving = c.api.submit(draft);
  c.requests[0].reject(Error('lost response'));
  await assert.rejects(saving, /lost response/);
  const restored = controller({ storage: c.storage, selectors: [draft.fields['task-id']] });
  const retained = restored.api.read();
  assert.equal(retained.pending, true);
  assert.equal(await restored.api.submit(retained), null);
  assert.equal(await restored.api.retryOriginal(), null);
  assert.equal(restored.requests.length, 0);
  const inspecting = restored.api.inspectOriginal();
  assert.equal(restored.requests[0].path, '/tasks/' + draft.fields['task-id'] + '/api/agreement');
  restored.requests[0].reject(
    Object.assign(Error('ENOENT: original task not observed'), { status: 400 }),
  );
  assert.equal((await inspecting).canRetryOriginal, true);
  assert.equal(restored.requests.length, 1);
  const retry = restored.api.retryOriginal();
  assert.equal(restored.requests[1].options.body, c.requests[0].options.body);
  assert.equal(await restored.api.retryOriginal(), null);
  restored.requests[1].resolve({ task: draft.fields['task-id'] });
  assert.equal((await retry).cleared, true);
});

test('wrong confirmation identities never clear a retained original submission', async () => {
  const c = controller(),
    draft = configured(c);
  const saving = c.api.submit(draft);
  c.requests[0].resolve({ task: 'another-task' });
  await assert.rejects(saving, /未确认这项任务/);
  assert.equal(c.api.current.pending, true);
  assert.equal(c.api.current.fields['task-id'], draft.fields['task-id']);
  assert.ok(c.storage.size);
});

test('unavailable storage, including a silent failed write, prevents navigation and submission', async () => {
  for (const failure of ['read', 'save', 'silent']) {
    const c = controller({ failure }),
      draft = configured(c);
    assert.equal(c.api.handoff(draft, '/workspace'), null);
    assert.equal(await c.api.submit(draft), null);
    assert.equal(c.requests.length, 0);
    assert.equal(draft.fields['intake-text'], '保留这份原始需求，不执行模型。');
    assert.ok(c.notices.some((item) => item.error));
  }
});

test('an explicit missing, duplicate or invalid draft selector never picks another saved draft', () => {
  const first = controller(),
    draft = configured(first);
  assert.equal(first.api.save(draft), true);
  const original = [...first.storage.values()][0];
  for (const selectors of [
    ['missing'],
    ['', draft.fields['task-id']],
    ['../bad'],
    [draft.fields['task-id'], draft.fields['task-id']],
  ]) {
    const next = controller({ storage: first.storage, selectors });
    assert.equal(next.api.read(), null);
    assert.equal(next.api.blocked, true);
    assert.equal(next.api.handoff(configured(next), '/new'), null);
    assert.equal([...first.storage.values()][0], original);
  }
});

test('confirmed saves with failed cleanup expose the same destination without permitting another creation', async () => {
  const c = controller({ failure: 'clear' }),
    draft = configured(c);
  const saving = c.api.submit(draft);
  c.requests[0].resolve({ task: draft.fields['task-id'] });
  const saved = await saving;
  assert.equal(saved.cleared, false);
  assert.equal(
    saved.href,
    '/tasks/' + draft.fields['task-id'] + '/work#delivery=prepare&focus=build',
  );
  assert.equal(await c.api.submit(draft), null);
  assert.equal(c.requests.length, 1);
});

test('existing structured drafts keep their fields and are never silently submitted as natural intake', async () => {
  const c = controller(),
    draft = configured(c);
  draft.simple = false;
  draft.fields['edit-title'] = 'Reviewed scope';
  draft.context = [{ path: 'design.md', why: 'Reviewed design', role: 'visual', use: 'include' }];
  const href = c.api.handoff(draft, '/new');
  const next = controller({ storage: c.storage, selectors: [draft.fields['task-id']] });
  const restored = next.api.read();
  assert.equal(href, '/new#intake=' + draft.fields['task-id']);
  assert.equal(restored.fields['edit-title'], 'Reviewed scope');
  assert.equal(restored.context[0].role, 'visual');
  await assert.rejects(next.api.submit(restored), /核对需求/);
  assert.equal(next.requests.length, 0);
});

test('only an initial exact write-before-configuration rejection unlocks the same retained draft', async () => {
  const conflict = 'Workspace configuration changed since inspection; reload before saving';
  const c = controller(),
    draft = configured(c);
  const saving = c.api.submit(draft);
  c.requests[0].reject(Object.assign(Error(conflict), { status: 409 }));
  await assert.rejects(saving, (error) => error.intakeRejected === true);
  assert.equal(c.api.current.pending, false);
  assert.equal(c.api.current.fields['task-id'], draft.fields['task-id']);
  assert.equal(c.api.current.fields['intake-text'], draft.fields['intake-text']);
  assert.deepEqual([...c.api.current.sources], ['main']);
  assert.equal(c.api.current.configDigest, draft.configDigest);
  const reviewed = JSON.parse(JSON.stringify(c.api.current));
  reviewed.configDigest = 'b'.repeat(64);
  const second = c.api.submit(reviewed);
  assert.equal(JSON.parse(c.requests[1].options.body).intake.id, draft.fields['task-id']);
  c.requests[1].resolve({ task: draft.fields['task-id'] });
  assert.equal((await second).cleared, true);
  const other = controller(),
    different = configured(other);
  const rejected = other.api.submit(different);
  other.requests[0].reject(
    Object.assign(Error('Task ID already exists with different content'), { status: 409 }),
  );
  await assert.rejects(rejected, /different content/);
  assert.equal(other.api.current.pending, true);
  assert.equal(await other.api.submit(different), null);
});

test('a configuration rejection during an explicit old retry cannot erase an earlier unknown save', async () => {
  const c = controller(),
    draft = configured(c);
  const saving = c.api.submit(draft);
  c.requests[0].reject(Error('lost response'));
  await assert.rejects(saving);
  const inspecting = c.api.inspectOriginal();
  c.requests[1].reject(Object.assign(Error('ENOENT'), { status: 400 }));
  await inspecting;
  const retry = c.api.retryOriginal();
  c.requests[2].reject(
    Object.assign(Error('Workspace configuration changed since inspection; reload before saving'), {
      status: 409,
    }),
  );
  await assert.rejects(retry, (error) => error.intakeRejected !== true);
  assert.equal(c.api.current.pending, true);
  assert.equal(c.api.current.configDigest, draft.configDigest);
  assert.equal(await c.api.retryOriginal(), null, 'another retry requires another inspection');
});

test('reading the same task ID with revised content cannot confirm or clear the original request', async () => {
  const c = controller(),
    draft = configured(c);
  const saving = c.api.submit(draft);
  c.requests[0].reject(Error('lost response'));
  await assert.rejects(saving);
  const inspecting = c.api.inspectOriginal();
  c.requests[1].resolve({
    contractDigest: 'b'.repeat(64),
    task: {
      id: draft.fields['task-id'],
      intake: { text: draft.fields['intake-text'], state: 'needs-review' },
      sources: ['main'],
      mode: 'implementation',
    },
  });
  const result = await inspecting;
  assert.equal(result.state, 'different');
  assert.equal(result.canRetryOriginal, false);
  assert.equal(c.api.current.pending, true);
  assert.equal(await c.api.retryOriginal(), null);
});
