import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';
import { fixture, json, config } from './helpers.mjs';
import { reviewAgreement, saveReviewAgreement } from '../dist/review-agreement.js';
import { agreementHtml } from '../dist/review-agreement-ui.js';
import { taskHandoff } from '../dist/task-handoff.js';
import { parseTask } from '../dist/schema.js';
import { startReview } from '../dist/review.js';
const original =
  '  阅读列表增加排序。\n保留已有书签。\n资料：https://example.test/spec\n<script>literal</script>  ';
async function intake(root, overrides = {}) {
  const inspected = await reviewAgreement(root);
  return {
    expectedConfigDigest: inspected.workspace.configDigest,
    expectedContractDigest: null,
    intake: {
      id: 'reading-order',
      text: original,
      sources: ['main'],
      locale: 'zh-CN',
      ...overrides,
    },
  };
}

test('natural intake keeps original wording and selected projects without inventing implementation or verification', async () => {
  const root = await fixture(),
    request = await intake(root);
  const saved = await saveReviewAgreement(root, undefined, request);
  const bytes = await readFile(join(root, saved.path));
  const task = JSON.parse(bytes);
  assert.equal(task.intake.text, original);
  assert.equal(task.title, '阅读列表增加排序。');
  assert.equal(task.outcome, original);
  assert.equal(task.intake.state, 'needs-review');
  assert.equal(task.mode, 'design');
  assert.deepEqual(task.sources, ['main']);
  assert.equal(task.claims, undefined);
  assert.equal(task.scenarios, undefined);
  assert.deepEqual(task.authority, []);
  assert.equal((await saveReviewAgreement(root, undefined, request)).alreadyRecorded, true);
  assert.deepEqual(await readFile(join(root, saved.path)), bytes);
  await assert.rejects(
    saveReviewAgreement(root, undefined, {
      ...request,
      intake: { ...request.intake, text: 'Changed' },
    }),
    /already exists/,
  );
  assert.deepEqual(await readdir(join(root, 'clinx/tasks/reading-order')), ['contract.json']);
  const handoff = await taskHandoff(root, 'reading-order', { focus: 'contract', locale: 'zh-CN' });
  assert.equal(handoff.snapshot.task.intake.text, original);
  assert.match(handoff.markdown, /尚未整理核对/);
  assert.match(handoff.markdown, /不是已约定的实施方案/);
  assert.equal(await readFile(join(root, 'src/input.txt'), 'utf8'), 'baseline');
});

test('reviewing scope preserves raw intake and history; mode changes require an explicit review decision', async () => {
  const root = await fixture();
  await saveReviewAgreement(root, undefined, await intake(root));
  const meta = await reviewAgreement(root, 'reading-order');
  const edit = {
    id: meta.task.id,
    title: 'Sort reading list',
    outcome: 'Books can be sorted',
    scope: ['Reading list order'],
    sources: ['main'],
    mode: 'implementation',
  };
  const request = {
    expectedConfigDigest: meta.workspace.configDigest,
    expectedContractDigest: meta.contractDigest,
    reason: 'Scope reviewed against original request',
    edit,
  };
  await assert.rejects(
    saveReviewAgreement(root, 'reading-order', request),
    /Review the original request/,
  );
  await assert.rejects(
    saveReviewAgreement(root, 'reading-order', {
      ...request,
      edit: { ...edit, intake: { text: 'Replaced', state: 'reviewed' } },
    }),
  );
  await saveReviewAgreement(root, 'reading-order', { ...request, confirmIntake: true });
  const after = await reviewAgreement(root, 'reading-order');
  assert.equal(after.task.intake.text, original);
  assert.equal(after.task.intake.state, 'reviewed');
  assert.equal(after.task.mode, 'implementation');
  const files = await readdir(join(root, 'clinx/tasks/reading-order/revisions'));
  assert.equal(files.length, 1);
  const history = JSON.parse(
    await readFile(join(root, 'clinx/tasks/reading-order/revisions', files[0]), 'utf8'),
  );
  assert.deepEqual(history.previous.intake, meta.task.intake);
  await assert.rejects(
    saveReviewAgreement(root, 'reading-order', { ...request, confirmIntake: true }),
    /changed since inspection/,
  );
  assert.throws(
    () => parseTask({ ...after.task, intake: { text: original, state: 'needs-review' } }),
    /Review the original request/,
  );
});

test('invalid or stale intake cannot create tasks or widen source scope', async () => {
  const root = await fixture(),
    request = await intake(root);
  for (const override of [
    { text: '  ' },
    { text: 'a\0b' },
    { text: 'x'.repeat(16385) },
    { sources: [] },
    { sources: ['other'] },
    { sources: ['main', 'main'] },
    { id: '../escape' },
    { claims: ['done'] },
  ])
    await assert.rejects(
      saveReviewAgreement(root, undefined, {
        ...request,
        intake: { ...request.intake, ...override },
      }),
    );
  await assert.rejects(saveReviewAgreement(root, 'change', request), /only create/);
  const cfg = config();
  cfg.sources[0].inputs = ['src'];
  await json(join(root, 'clinx.config.json'), cfg);
  await assert.rejects(saveReviewAgreement(root, undefined, request), /configuration changed/);
  assert.deepEqual(await readdir(join(root, 'clinx/tasks')), ['change']);
});

test('intake route keeps task-write, authentication, origin and fixed-task boundaries', async (t) => {
  const root = await fixture(),
    input = await intake(root);
  async function post(server, path, origin = server.origin, authenticated = true) {
    const token = new URLSearchParams(new URL(server.url).hash.slice(1)).get('token');
    return fetch(server.origin + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: origin,
        ...(authenticated ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: JSON.stringify(input),
    });
  }
  const read = await startReview(root, undefined, {});
  t.after(() => read.stop());
  assert.equal((await post(read, '/api/tasks')).status, 403);
  const server = await startReview(root, undefined, { allowTaskWrites: true });
  t.after(() => server.stop());
  assert.equal((await post(server, '/api/tasks', 'https://example.test')).status, 403);
  assert.equal((await post(server, '/api/tasks', server.origin, false)).status, 401);
  assert.equal((await post(server, '/tasks/change/api/tasks')).status, 403);
  assert.equal((await post(server, '/api/tasks')).status, 200);
  assert.equal((await post(server, '/api/tasks')).status, 200);
  const fixed = await startReview(root, 'change', { allowTaskWrites: true });
  t.after(() => fixed.stop());
  assert.notEqual((await post(fixed, '/api/tasks')).status, 200);
});

// The shipped script with a bounded DOM double exercises intent, request identity
// and failure recovery. Layout and native form validation are checked in browser.
function client({ storage = new Map(), storageFailure, hash = '' } = {}) {
  const elements = new Map(),
    requests = [],
    assigned = [];
  function element() {
    return {
      handlers: {},
      querySelectorAll(selector) {
        const walk = (node) => [
          ...(node.children || []).flatMap((child) => [child, ...walk(child)]),
        ];
        return walk(this).filter((node) =>
          selector === '[data-field]' ? !!node.dataset?.field : node.type === 'checkbox',
        );
      },
      children: [],
      value: '',
      textContent: '',
      dataset: {},
      hidden: false,
      checked: false,
      disabled: false,
      required: false,
      append(...children) {
        this.children.push(...children);
      },
      replaceChildren(...children) {
        this.children = children;
      },
      classList: { toggle() {} },
      addEventListener(name, handler) {
        this.handlers[name] = handler;
      },
      focus() {},
      scrollIntoView() {},
    };
  }
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  const context = vm.createContext({
    document: {
      documentElement: { lang: 'zh-CN' },
      getElementById: get,
      createElement: element,
      createTextNode: (text) => ({ textContent: text }),
      querySelectorAll: (selector) =>
        selector === '#sources input:checked' || selector === '#sources input'
          ? get('sources')
              .children.flatMap((n) => n.children)
              .filter((n) => n.type === 'checkbox' && (selector === '#sources input' || n.checked))
          : selector === '.context-row'
            ? get('context-rows').children
            : [],
    },
    window: {},
    URLSearchParams,
    crypto: { randomUUID },
    location: { pathname: '/new', hash, assign: (path) => assigned.push(path) },
    history: { replaceState() {} },
    sessionStorage: {
      getItem: (key) => {
        if (storageFailure === 'read') throw Error('storage denied');
        return storage.get(key) ?? null;
      },
      setItem: (key, value) => {
        if (storageFailure === 'save') throw Error('quota');
        storage.set(key, String(value));
      },
      removeItem: (key) => {
        if (storageFailure === 'clear') throw Error('remove denied');
        storage.delete(key);
      },
    },
    fetch: (path, options = {}) =>
      new Promise((resolve) =>
        requests.push({
          path,
          options,
          respond(data, status = 200) {
            resolve({ ok: status === 200, status, json: async () => data });
          },
        }),
      ),
  });
  vm.runInContext(agreementHtml('zh-CN').match(/<script>([\s\S]*)<\/script>/)[1], context);
  return { get, requests, assigned, storage, run: (code) => vm.runInContext(code, context) };
}
const metadata = (sources) => ({
  workspace: { name: 'fixture', configDigest: 'a'.repeat(64), sources },
  task: null,
  contractDigest: null,
  discovery: { sources: [] },
  allowTaskWrites: true,
});
const source = (id) => ({ id, path: '.', inputs: ['src'] });

test('simple entry needs original text only for one project and continues the same saved task', async () => {
  const c = client(),
    load = c.run('loadAgreement()');
  c.requests[0].respond(metadata([source('main')]));
  await load;
  assert.equal(c.get('intake-start').hidden, false);
  assert.equal(c.get('edit-scope').required, false);
  c.get('intake-text').value = original;
  const save = c.run('saveAgreement({preventDefault(){}})');
  const input = JSON.parse(c.requests[1].options.body);
  assert.equal(input.intake.text, original);
  assert.deepEqual(input.intake.sources, ['main']);
  assert.equal(input.edit, undefined);
  c.requests[1].respond({ task: input.intake.id });
  await save;
  assert.deepEqual(c.assigned, [
    '/tasks/' + input.intake.id + '/work#delivery=prepare&focus=build',
  ]);
});

test('natural-language intake includes connected projects and keeps scope adjustment optional', async () => {
  const c = client(),
    load = c.run('loadAgreement()');
  c.requests[0].respond(metadata([source('web'), source('service')]));
  await load;
  c.get('intake-text').value = original;
  assert.equal(c.get('sources-details').open, false);
  assert.equal(c.get('sources-auto-summary').hidden, false);
  assert.equal(c.get('sources').children[0].children[0].checked, true);
  assert.equal(c.get('sources').children[1].children[0].checked, true);
  c.get('sources-details').open = true;
  c.get('sources').children[1].children[0].checked = false;
  const save = c.run('saveAgreement({preventDefault(){}})');
  const input = JSON.parse(c.requests[1].options.body);
  assert.deepEqual(input.intake.sources, ['web']);
  c.requests[1].respond({ task: input.intake.id });
  await save;
  c.run('setFormMode(false)');
  assert.equal(c.get('edit-scope').required, true);
  c.run('setFormMode(true)');
  assert.equal(c.get('intake-text').value, original);
  assert.equal(c.get('edit-scope').required, false);
  assert.equal(c.get('sources-details').open, false);
});

test('failed intake retains the original request and offers retry only after an explicit exact inspection', async () => {
  const c = client(),
    load = c.run('loadAgreement()');
  c.requests[0].respond(metadata([source('main')]));
  await load;
  c.get('intake-text').value = original;
  const first = c.run('saveAgreement({preventDefault(){}})');
  await c.run('saveAgreement({preventDefault(){}})');
  assert.equal(c.requests.length, 2);
  const sent = c.requests[1].options.body;
  c.requests[1].respond({ error: 'Uncertain save' }, 500);
  await first;
  assert.equal(c.get('intake-text').value, original);
  assert.equal(c.get('save').disabled, true);
  assert.deepEqual(c.assigned, []);
  const inspect = c.run('inspectIntakeOriginal()');
  assert.equal(c.requests[2].path, '/tasks/' + JSON.parse(sent).intake.id + '/api/agreement');
  c.requests[2].respond({ error: 'ENOENT: original task not observed' }, 400);
  await inspect;
  assert.equal(c.get('intake-retry').hidden, false);
  assert.equal(c.get('intake-frozen').textContent, original);
  const retry = c.run('retryIntakeOriginal()');
  assert.equal(c.requests[3].options.body, sent);
  c.requests[3].respond({ task: JSON.parse(sent).intake.id });
  await retry;
  assert.equal(c.assigned.length, 1);
});
test('switching to a structured scope keeps the original text in the created task', async () => {
  const root = await fixture(),
    c = client(),
    meta = await reviewAgreement(root);
  const load = c.run('loadAgreement()');
  c.requests[0].respond({ ...meta, allowTaskWrites: true });
  await load;
  c.get('intake-text').value = original;
  c.run('setFormMode(false)');
  assert.equal(c.get('intake-original').textContent, original);
  assert.equal(c.get('intake-record').hidden, false);
  c.get('edit-title').value = 'Reading order';
  c.get('edit-outcome').value = 'Show sorted books';
  c.get('edit-scope').value = 'Reading list';
  const saving = c.run('saveAgreement({preventDefault(){}})');
  const request = JSON.parse(c.requests[1].options.body);
  assert.equal(request.originalRequest, original);
  const result = await saveReviewAgreement(root, undefined, request);
  c.requests[1].respond(result);
  await saving;
  const reread = await reviewAgreement(root, result.task);
  assert.equal(reread.task.intake.text, original);
  assert.equal(reread.task.intake.state, 'reviewed');
  assert.equal(reread.task.outcome, 'Show sorted books');
  assert.equal(reread.task.mode, 'implementation');
  await assert.rejects(
    saveReviewAgreement(root, result.task, {
      ...request,
      expectedContractDigest: reread.contractDigest,
      reason: 'Attempt to change raw text',
    }),
    /preserves the original intake/,
  );
});

async function loadDraftClient(c, meta = metadata([source('main')])) {
  const loading = c.run('loadAgreement()');
  c.requests.at(-1).respond(meta);
  await loading;
}

test('requirement draft restores original text, structured fields, source choices and identity without a write', async () => {
  const first = client();
  await loadDraftClient(first, metadata([source('main'), source('service')]));
  first.get('intake-text').value = original;
  first.get('edit-title').value = 'Review sorting';
  first.get('edit-outcome').value = 'Sort without losing saved books';
  first.get('edit-scope').value = 'List\nFavorites';
  first.run(
    "setFormMode(false);contextRow({source:'service',path:'api.md',why:'Existing contract'})",
  );
  const checkbox = first.get('sources').children[1].children[0];
  first.get('sources').children[0].children[0].checked = false;
  checkbox.checked = true;
  first.run('persistRequirementDraft()');
  const restored = client({ storage: first.storage });
  await loadDraftClient(restored, metadata([source('main'), source('service')]));
  assert.equal(restored.get('intake-text').value, original);
  assert.equal(restored.get('edit-outcome').value, first.get('edit-outcome').value);
  assert.equal(restored.get('task-id').value, first.get('task-id').value);
  assert.equal(restored.get('intake-start').hidden, true);
  assert.equal(restored.get('sources').children[0].children[0].checked, false);
  assert.equal(restored.get('sources').children[1].children[0].checked, true);
  assert.equal(restored.run('contextDraft()[0].path'), 'api.md');
  assert.equal(restored.requests.length, 1);
  assert.equal(restored.requests[0].options.method, undefined);
  assert.match(restored.get('requirement-draft-status').textContent, /草稿已恢复/);
});

test('uncertain task creation keeps the same ID across refresh and never resubmits until exact inspection and retry', async () => {
  const first = client();
  await loadDraftClient(first);
  first.get('intake-text').value = original;
  const saving = first.run('saveAgreement({preventDefault(){}})');
  const sent = first.requests.at(-1).options.body;
  first.requests.at(-1).respond({ error: 'Lost response' }, 503);
  await saving;
  const restored = client({ storage: first.storage });
  await loadDraftClient(restored);
  assert.equal(restored.requests.length, 1);
  assert.equal(restored.get('task-id').readOnly, true);
  assert.equal(restored.get('creation-recovery').hidden, false);
  assert.equal(restored.get('task-id').value, JSON.parse(sent).intake.id);
  restored.get('reload').handlers.click();
  assert.equal(restored.requests.length, 1);
  const inspect = restored.run('inspectIntakeOriginal()');
  restored.requests[1].respond({ error: 'ENOENT: original task not observed' }, 400);
  await inspect;
  const retry = restored.run('retryIntakeOriginal()');
  assert.equal(restored.requests[2].options.body, sent);
  restored.requests[2].respond({ task: JSON.parse(sent).intake.id });
  await retry;
  assert.equal(
    [...restored.storage.keys()].some((key) => key.startsWith('clinx-text-draft:requirement:')),
    false,
  );
  assert.equal(restored.assigned.length, 1);
});
test('changed configuration preserves removed source choices and requires review rather than silently picking a replacement', async () => {
  const first = client();
  await loadDraftClient(first);
  first.get('intake-text').value = original;
  first.run('persistRequirementDraft()');
  const restored = client({ storage: first.storage });
  const changed = metadata([source('other')]);
  changed.workspace.configDigest = 'b'.repeat(64);
  await loadDraftClient(restored, changed);
  assert.match(restored.get('requirement-draft-status').textContent, /配置已变化/);
  assert.equal(restored.get('sources').children[0].children[0].checked, false);
  assert.equal(restored.get('sources').children[1].children[0].value, 'main');
  assert.equal(restored.get('sources').children[1].children[0].checked, true);
  assert.equal(restored.requests.length, 1);
});

test('invalid draft is preserved until explicitly cleared and a storage failure cannot claim recovery or send a creation', async () => {
  const first = client();
  await loadDraftClient(first);
  first.get('intake-text').value = original;
  first.run('persistRequirementDraft()');
  const key = [...first.storage.keys()].find((key) => key.startsWith('clinx-text-draft:'));
  first.storage.set(key, '{invalid');
  const damaged = client({ storage: first.storage });
  await loadDraftClient(damaged);
  assert.equal(damaged.get('intake-text').value, '');
  assert.match(damaged.get('requirement-draft-status').textContent, /未应用或覆盖/);
  damaged.get('intake-text').value = 'Keep current text';
  damaged.run('persistRequirementDraft()');
  assert.equal(damaged.storage.get(key), '{invalid');
  const denied = client({ storageFailure: 'save' });
  await loadDraftClient(denied);
  denied.get('intake-text').value = original;
  await denied.run('saveAgreement({preventDefault(){}})');
  assert.equal(denied.requests.length, 1);
  assert.match(denied.get('requirement-draft-status').textContent, /无法保留/);
  assert.equal(denied.get('intake-text').value, original);
});

test('the exact draft returned from project setup keeps its ID and binds the newly reviewed projects', async () => {
  const first = client();
  await loadDraftClient(first);
  first.get('intake-text').value = original;
  first.run('persistRequirementDraft()');
  const key = [...first.storage.keys()].find((key) =>
    key.startsWith('clinx-text-draft:requirement:'),
  );
  const draft = JSON.parse(first.storage.get(key));
  draft.configDigest = '';
  draft.sources = [];
  first.storage.set(key, JSON.stringify(draft));
  const restored = client({ storage: first.storage, hash: '#intake=' + draft.fields['task-id'] });
  await loadDraftClient(restored, metadata([source('main'), source('service')]));
  assert.equal(restored.get('task-id').value, draft.fields['task-id']);
  assert.equal(restored.get('intake-text').value, original);
  const saving = restored.run('saveAgreement({preventDefault(){}})');
  const request = restored.requests.at(-1);
  const input = JSON.parse(request.options.body);
  assert.equal(input.intake.id, draft.fields['task-id']);
  assert.deepEqual(input.intake.sources, ['main', 'service']);
  request.respond({ task: input.intake.id });
  await saving;
  assert.deepEqual(restored.assigned, [
    '/tasks/' + input.intake.id + '/work#delivery=prepare&focus=build',
  ]);
});

test('a missing or duplicated exact intake selector never adopts another stored draft', async () => {
  const first = client();
  await loadDraftClient(first);
  first.get('intake-text').value = original;
  first.run('persistRequirementDraft()');
  const key = [...first.storage.keys()].find((key) =>
    key.startsWith('clinx-text-draft:requirement:'),
  );
  const before = first.storage.get(key);
  for (const hash of ['#intake=missing', '#intake=x&intake=y', '#intake=']) {
    const c = client({ storage: first.storage, hash });
    await loadDraftClient(c);
    assert.equal(c.get('intake-text').value, '');
    c.get('intake-text').value = 'Must not replace the original';
    await c.run('saveAgreement({preventDefault(){}})');
    assert.equal(c.requests.length, 1);
    assert.equal(c.storage.get(key), before);
    assert.deepEqual(c.assigned, []);
  }
});

test('new-requirement cold start retains entered text before leaving to choose a project', async () => {
  const c = client();
  const loading = c.run('loadAgreement()');
  c.requests[0].respond({ error: 'No workspace configuration' }, 400);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(c.requests[1].path, '/api/workspace/entry');
  c.requests[1].respond({
    workspace: { state: 'absent' },
    allowWorkspaceSetup: true,
    allowTaskWrites: true,
  });
  await loading;
  assert.equal(c.get('agreement-form').hidden, false);
  c.get('intake-text').value = original;
  await c.run('saveAgreement({preventDefault(){}})');
  const key = [...c.storage.keys()].find((key) => key.startsWith('clinx-text-draft:requirement:'));
  const draft = JSON.parse(c.storage.get(key));
  assert.equal(draft.fields['intake-text'], original);
  assert.equal(draft.configDigest, '');
  assert.deepEqual(c.assigned, ['/workspace#intake=' + draft.fields['task-id']]);
  assert.ok(c.requests.every((request) => !request.options.method));
});

test('an exact read of a real saved intake confirms a lost response without a second POST', async () => {
  const root = await fixture(),
    c = client();
  const meta = await reviewAgreement(root);
  await loadDraftClient(c, { ...meta, allowTaskWrites: true });
  c.get('intake-text').value = original;
  const saving = c.run('saveAgreement({preventDefault(){}})');
  const input = JSON.parse(c.requests[1].options.body);
  await saveReviewAgreement(root, undefined, input);
  c.requests[1].respond({ error: 'Lost response after saving' }, 500);
  await saving;
  const inspection = c.run('inspectIntakeOriginal()');
  c.requests[2].respond(await reviewAgreement(root, input.intake.id));
  await inspection;
  assert.deepEqual(c.assigned, [
    '/tasks/' + input.intake.id + '/work#delivery=prepare&focus=build',
  ]);
  assert.equal(c.requests.filter((request) => request.options.method === 'POST').length, 1);
  assert.ok(![...c.storage.keys()].some((key) => key.startsWith('clinx-text-draft:requirement:')));
});

test('an initial precise configuration conflict keeps the same draft and resumes after explicit scope review', async () => {
  const c = client();
  await loadDraftClient(c);
  c.get('intake-text').value = original;
  const saving = c.run('saveAgreement({preventDefault(){}})');
  const input = JSON.parse(c.requests[1].options.body);
  c.requests[1].respond(
    { error: 'Workspace configuration changed since inspection; reload before saving' },
    409,
  );
  await saving;
  assert.equal(c.run('creationPending'), false);
  assert.equal(c.get('intake-refresh').hidden, false);
  assert.equal(c.get('intake-text').value, original);
  const loading = c.get('intake-refresh').onclick();
  const updated = metadata([source('main')]);
  updated.workspace.configDigest = 'b'.repeat(64);
  c.requests[2].respond(updated);
  await loading;
  assert.equal(c.get('task-id').value, input.intake.id);
  assert.equal(c.get('sources-details').open, true);
  const retry = c.run('saveAgreement({preventDefault(){}})');
  const revised = JSON.parse(c.requests[3].options.body);
  assert.equal(revised.intake.id, input.intake.id);
  assert.equal(revised.intake.text, original);
  assert.equal(revised.expectedConfigDigest, 'b'.repeat(64));
  c.requests[3].respond({ task: revised.intake.id });
  await retry;
  assert.equal(c.assigned.length, 1);
});

test('cold-start setup permission does not display an active requirement-save action without task-write permission', async () => {
  const c = client(),
    loading = c.run('loadAgreement()');
  c.requests[0].respond({ error: 'No configuration' }, 400);
  await new Promise((resolve) => setImmediate(resolve));
  c.requests[1].respond({
    workspace: { state: 'absent' },
    allowWorkspaceSetup: true,
    allowTaskWrites: false,
  });
  await loading;
  assert.equal(c.get('save').disabled, true);
  assert.equal(c.get('fields').disabled, true);
  assert.equal(c.requests.length, 2);
});

test('a retained pending intake stays locked when project configuration disappears before recovery', async () => {
  const first = client();
  await loadDraftClient(first);
  first.get('intake-text').value = original;
  const saving = first.run('saveAgreement({preventDefault(){}})');
  const sent = first.requests.at(-1).options.body;
  first.requests.at(-1).respond({ error: 'Lost response' }, 500);
  await saving;
  const id = JSON.parse(sent).intake.id;
  const restored = client({ storage: first.storage, hash: '#intake=' + id });
  const loading = restored.run('loadAgreement()');
  restored.requests[0].respond({ error: 'Configuration was removed' }, 400);
  await new Promise((resolve) => setImmediate(resolve));
  restored.requests[1].respond({
    workspace: { state: 'absent' },
    allowWorkspaceSetup: true,
    allowTaskWrites: true,
  });
  await loading;
  assert.equal(restored.get('fields').disabled, true);
  assert.equal(restored.get('save').disabled, true);
  assert.equal(restored.get('intake-inspect').hidden, false);
  assert.equal(restored.get('intake-text').value, original);
  assert.equal(restored.get('task-id').value, id);
  assert.equal(restored.get('task-id').readOnly, true);
  assert.equal(restored.run('creationPending'), true);
  assert.ok(restored.requests.every((request) => !request.options.method));
  assert.deepEqual(restored.assigned, []);
});
