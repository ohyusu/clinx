import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';
import { codeReviewScript, codeReviewHtml } from '../dist/review-code-review-ui.js';
const selection = {
  operation: '11111111-1111-4111-8111-111111111111',
  outputDigest: 'a'.repeat(64),
  itemId: 'patch-1',
  changeIndex: 0,
};
const preview = (s = selection, allowFeedback = true) => ({
  origin: {
    selection: s,
    path: 'src/order.mjs',
    movePath: null,
    excerpt: '-old\n+new',
    truncated: false,
  },
  taskDigest: 'b'.repeat(64),
  allowFeedback,
});
const tick = () => new Promise(setImmediate);
function client(storage = new Map()) {
  const elements = new Map(),
    requests = [];
  const element = () => ({
    value: '',
    textContent: '',
    hidden: false,
    disabled: false,
    children: [],
    listeners: {},
    append(...items) {
      this.children.push(...items);
    },
    addEventListener(name, fn) {
      this.listeners[name] = fn;
    },
    scrollIntoView() {},
  });
  for (const match of codeReviewHtml('en').matchAll(/id="([^"]+)"/g))
    elements.set(match[1], element());
  const get = (id) => {
    assert.ok(elements.has(id), id);
    return elements.get(id);
  };
  const context = vm.createContext({
    crypto: { randomUUID },
    Date,
    URLSearchParams,
    location: { origin: 'http://fixture' },
    sessionStorage: {
      getItem: (k) => storage.get(k) || null,
      setItem: (k, v) => storage.set(k, v),
      removeItem: (k) => storage.delete(k),
    },
    document: { getElementById: get, createElement: element },
    fetch: (path, options) =>
      new Promise((resolve, reject) =>
        requests.push({
          path,
          options,
          reject,
          respond: (data, status = 200) =>
            resolve({ ok: status < 400, status, json: async () => data, statusText: 'error' }),
        }),
      ),
  });
  vm.runInContext(
    "const $=id=>document.getElementById(id),base='/tasks/change',token='token',t=(en,zh)=>en;" +
      codeReviewScript,
    context,
  );
  return {
    get,
    requests,
    context,
    storage,
    input(id, text) {
      get(id).value = text;
      get(id).listeners.input();
    },
    async open(s = selection, p = preview(s)) {
      const pending = context.startCodeReview(s);
      requests.at(-1).respond(p);
      await pending;
    },
  };
}

test('file review prepares only a draft, saves once, and continues with the resulting task feedback', async () => {
  const c = client();
  await c.open();
  assert.equal(c.requests.length, 1);
  assert.equal(c.requests[0].options.method, 'GET');
  await c.get('code-review-save').onclick();
  assert.equal(c.requests.length, 1);
  c.input('code-review-actual', '<script>Keep literal reviewer text</script>');
  c.input('code-review-expected', 'Keep order stable for equal timestamps');
  const save = c.get('code-review-save').onclick();
  const request = c.requests[1],
    body = JSON.parse(request.options.body);
  assert.deepEqual(body.selection, selection);
  assert.equal(body.actual, '<script>Keep literal reviewer text</script>');
  assert.equal(body.observedTaskDigest, 'b'.repeat(64));
  request.respond({ id: body.id, taskId: 'change', alreadyRecorded: false });
  await save;
  assert.equal(c.get('code-review-continue').hidden, false);
  assert.match(c.get('code-review-continue').href, new RegExp('feedback=' + body.id));
  assert.equal(c.storage.size, 0);
  assert.equal(c.get('code-review-save').hidden, true);
  assert.ok(c.requests.every((r) => !r.path.includes('host-turns')));
});

test('lost save response restores the same text and ID, with no automatic resubmission', async () => {
  const c = client();
  await c.open();
  c.input('code-review-actual', 'Missing empty-input handling');
  c.input('code-review-expected', 'Return an empty list');
  const saving = c.get('code-review-save').onclick(),
    original = c.requests[1].options.body;
  c.requests[1].reject(new Error('connection lost'));
  await saving;
  assert.equal(c.get('code-review-actual').disabled, true);
  assert.match(c.get('code-review-save').textContent, /original save/);
  const restored = client(c.storage);
  await restored.open();
  assert.equal(restored.requests.length, 1);
  assert.equal(restored.get('code-review-actual').value, 'Missing empty-input handling');
  const retry = restored.get('code-review-save').onclick();
  assert.equal(restored.requests[1].options.body, original);
  restored.requests[1].respond({
    id: JSON.parse(original).id,
    taskId: 'change',
    alreadyRecorded: true,
  });
  await retry;
  assert.equal(restored.storage.size, 0);
});

test('late file reads do not replace another file and readonly sessions do not save', async () => {
  const c = client(),
    other = { ...selection, changeIndex: 1 };
  const first = c.context.startCodeReview(selection),
    second = c.context.startCodeReview(other);
  c.requests[1].respond({
    ...preview(other, false),
    origin: { ...preview(other).origin, path: 'src/other.mjs' },
  });
  await second;
  c.requests[0].respond(preview());
  await first;
  assert.equal(c.get('code-review-file').textContent, 'src/other.mjs');
  assert.equal(c.get('code-review-save').disabled, true);
  c.input('code-review-actual', 'Read only draft');
  c.input('code-review-expected', 'Keep draft');
  await c.get('code-review-save').onclick();
  assert.equal(c.requests.length, 2);
});

test('unavailable original output keeps the existing draft and never rebinds it', async () => {
  const c = client();
  await c.open();
  c.input('code-review-actual', 'Existing note');
  c.input('code-review-expected', 'Original expectation');
  const restored = client(c.storage),
    opening = restored.context.startCodeReview(selection);
  restored.requests[0].respond({ error: 'Selected output changed' }, 409);
  await opening;
  assert.equal(restored.get('code-review-actual').value, 'Existing note');
  assert.equal(restored.get('code-review-save').disabled, true);
  assert.match(restored.get('code-review-status').textContent, /changed/);
  assert.equal(restored.requests.length, 1);
  assert.ok(restored.storage.size);
});

test('unavailable draft storage is visible and prevents a save without a recoverable identity', async () => {
  const storage = new Map(),
    c = client(storage);
  await c.open();
  c.input('code-review-actual', 'Preserve this text');
  c.input('code-review-expected', 'Preserve its submission');
  const originalSet = storage.set;
  storage.set = () => {
    throw new Error('quota');
  };
  await c.get('code-review-save').onclick();
  assert.equal(c.requests.length, 1);
  assert.equal(c.get('code-review-storage').hidden, false);
  assert.match(c.get('code-review-status').textContent, /Not submitted/);
  assert.equal(c.get('code-review-actual').value, 'Preserve this text');
  assert.equal(c.get('code-review-actual').disabled, false);
  storage.set = originalSet;
  const save = c.get('code-review-save').onclick();
  const body = JSON.parse(c.requests[1].options.body);
  c.requests[1].respond({ id: body.id, taskId: 'change' });
  await save;
  assert.equal(c.get('code-review-storage').hidden, true);
});

test('failed summary refresh cannot downgrade an acknowledged save or duplicate its submission', async () => {
  const c = client();
  await c.open();
  c.input('code-review-actual', 'Comment');
  c.input('code-review-expected', 'Expected');
  vm.runInContext("codeReviewAfterSave=async()=>{throw Error('read failed');};", c.context);
  const save = c.get('code-review-save').onclick();
  c.requests[1].respond({ id: JSON.parse(c.requests[1].options.body).id, taskId: 'change' });
  await save;
  assert.match(c.get('code-review-status').textContent, /Saved.*summary/);
  assert.equal(c.get('code-review-save').hidden, true);
  assert.equal(c.get('code-review-continue').hidden, false);
  await c.get('code-review-save').onclick();
  assert.equal(c.requests.length, 2);
  assert.equal(c.storage.size, 0);
});

test('continuing a saved code comment reads its exact feedback version without an extra form', async () => {
  const c = client();
  await c.open();
  c.input('code-review-actual', 'Missing retry');
  c.input('code-review-expected', 'Retry preserves draft');
  const saving = c.get('code-review-save').onclick(),
    submitted = JSON.parse(c.requests.at(-1).options.body);
  c.requests.at(-1).respond({ id: submitted.id, taskId: 'change', alreadyRecorded: false });
  await saving;
  assert.equal(c.get('code-review-continue').href, '/tasks/change/#feedback=' + submitted.id);
  const continuing = c.get('code-review-continue').onclick({ preventDefault() {} });
  assert.equal(c.requests.at(-1).path, '/tasks/change/api/feedback/' + submitted.id);
  c.requests.at(-1).respond({
    id: submitted.id,
    taskId: 'change',
    integrity: 'consistent',
    latest: { sequence: 1 },
    latestEventSha256: 'e'.repeat(64),
    report: {
      id: submitted.id,
      actual: submitted.actual,
      expected: submitted.expected,
      reporter: submitted.reporter,
      reportedAt: submitted.reportedAt,
      observedTaskDigest: submitted.observedTaskDigest,
      codeReview: { selection },
    },
  });
  await continuing;
  const route = vm.runInContext('location.href', c.context),
    query = new URLSearchParams(route.split('#')[1]);
  assert.equal(query.get('feedback'), submitted.id);
  assert.deepEqual(JSON.parse(query.get('feedbackSelection')), {
    sequence: 1,
    digest: 'e'.repeat(64),
  });
  assert.equal(c.requests.filter((r) => r.options.method === 'POST').length, 1);
});

test('a saved code comment with no raw digest cannot silently continue by feedback ID alone', async () => {
  const c = client();
  await c.open();
  c.input('code-review-actual', 'Missing retry');
  c.input('code-review-expected', 'Retry preserves draft');
  const saving = c.get('code-review-save').onclick(),
    submitted = JSON.parse(c.requests.at(-1).options.body);
  c.requests.at(-1).respond({ id: submitted.id, taskId: 'change', alreadyRecorded: false });
  await saving;
  const continuing = c.get('code-review-continue').onclick({ preventDefault() {} });
  c.requests.at(-1).respond({
    id: submitted.id,
    taskId: 'change',
    integrity: 'consistent',
    latest: { sequence: 1 },
    report: {
      id: submitted.id,
      actual: submitted.actual,
      expected: submitted.expected,
      reporter: submitted.reporter,
      reportedAt: submitted.reportedAt,
      observedTaskDigest: submitted.observedTaskDigest,
      codeReview: { selection },
    },
  });
  await continuing;
  assert.equal(vm.runInContext('location.href', c.context), undefined);
  assert.match(c.get('code-review-status').textContent, /version cannot be matched/);
  assert.equal(c.get('code-review-save').hidden, true);
});
