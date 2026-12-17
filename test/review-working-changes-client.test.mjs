import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { workingChangesHtml, workingChangesScript } from '../dist/review-working-changes-ui.js';

const operation = '11111111-1111-4111-8111-111111111111';
const nextOperation = '22222222-2222-4222-8222-222222222222';
const snapshot = {
  operation,
  digest: 'd'.repeat(64),
  baseline: { commit: 'a'.repeat(40) },
  current: { commit: 'b'.repeat(40) },
  directory: '/original-fixture',
  observedAt: '2026-01-01T00:00:00Z',
  changes: 1,
  issues: 0,
  truncated: false,
  entries: [{ path: 'src/list.mjs', kind: 'modified' }],
};
function client() {
  const nodes = new Map(),
    requests = [];
  class Element {
    children = [];
    dataset = {};
    attributes = new Map();
    value = '';
    hidden = false;
    disabled = false;
    _text = '';
    get textContent() {
      return this._text + this.children.map((child) => child.textContent).join('');
    }
    set textContent(value) {
      this.replaceChildren();
      this._text = String(value);
    }
    set innerHTML(_value) {
      throw new Error('Recovery details must be rendered as text');
    }
    append(...children) {
      this.children.push(...children);
    }
    replaceChildren(...children) {
      this.children = children;
      this._text = '';
    }
    setAttribute(key, value) {
      this.attributes.set(key, String(value));
    }
    addEventListener(key, listener) {
      this[key] = listener;
    }
    focus() {}
    scrollIntoView() {}
  }
  const get = (id) => {
    if (!nodes.has(id)) nodes.set(id, new Element());
    return nodes.get(id);
  };
  const context = vm.createContext({
    $: get,
    t: (en) => en,
    base: '/tasks/fixture',
    token: 'original-access',
    URLSearchParams,
    document: { createElement: () => new Element() },
    renderRecordedPatch: ({ patchText, patchView }) => {
      patchView.textContent = patchText;
    },
    fetch: (path, options) =>
      new Promise((resolve, reject) =>
        requests.push({
          path,
          options,
          reject,
          respond(data, status = 200) {
            resolve({ ok: status === 200, json: async () => data, statusText: 'Read failed' });
          },
          interruptBody(error) {
            resolve({
              ok: true,
              json: async () => {
                throw error;
              },
            });
          },
        }),
      ),
  });
  vm.runInContext(workingChangesScript, context);
  return {
    get,
    requests,
    bind(id = operation, checkout = { state: 'observed' }) {
      context.record = { request: { input: { id }, checkout } };
      vm.runInContext('bindWorkingChanges(record)', context);
    },
  };
}
async function load(ui) {
  ui.bind();
  assert.equal(ui.requests.length, 0);
  const loading = ui.get('current-change-refresh').onclick();
  ui.requests.at(-1).respond({ snapshot, file: null });
  await loading;
}
async function failFile(ui, code = 'WORKING_CHANGES_RETRY_READ') {
  const loading = ui.get('current-change-list').children[0].onclick();
  ui.requests.at(-1).respond({ error: 'A bounded read failed', code }, 400);
  await loading;
}

test('a transient file read offers one explicit retry of the same operation, snapshot and file', async () => {
  const ui = client();
  await load(ui);
  ui.get('current-change-search').value = 'list';
  await failFile(ui);
  const original = ui.requests.at(-1).path;
  assert.equal(ui.requests.length, 2, 'failure must not retry automatically');
  assert.equal(ui.get('current-change-file-retry').hidden, false);
  assert.equal(ui.get('current-change-file-title').textContent, 'src/list.mjs');
  assert.equal(ui.get('current-change-search').value, 'list');
  assert.equal(ui.get('current-change-patch').textContent, '');
  const retrying = ui.get('current-change-file-retry').onclick();
  assert.equal(ui.requests.at(-1).path, original);
  ui.get('current-change-file-retry').onclick();
  assert.equal(ui.requests.length, 3, 'a pending retry cannot be duplicated');
  assert.equal(ui.get('current-change-file-retry').hidden, true);
  ui.requests.at(-1).respond({
    snapshot,
    file: { path: 'src/list.mjs', patch: '@@ -1 +1 @@\n-before\n+after', issue: null },
  });
  await retrying;
  assert.match(ui.get('current-change-patch').textContent, /before.*after/s);
  assert.ok(
    ui.requests.every((request) => !request.options.method || request.options.method === 'GET'),
  );
  assert.ok(ui.requests.every((request) => request.path.includes('/api/working-changes?')));
});

test('a retry rejected for a stale snapshot requires refreshing and never opens a newer file automatically', async () => {
  const ui = client();
  await load(ui);
  await failFile(ui);
  const retrying = ui.get('current-change-file-retry').onclick();
  ui.requests
    .at(-1)
    .respond(
      { error: 'Files changed since the list was read', code: 'WORKING_CHANGES_REFRESH' },
      409,
    );
  await retrying;
  assert.equal(ui.get('current-change-file-retry').hidden, true);
  assert.match(ui.get('current-change-file-status').textContent, /Refresh current changes/);
  assert.equal(ui.get('current-change-list').children[0].disabled, true);
  ui.get('current-change-file-retry').onclick();
  ui.get('current-change-list').children[0].onclick();
  assert.equal(ui.requests.length, 3);
  const refreshing = ui.get('current-change-refresh').onclick();
  assert.doesNotMatch(ui.requests.at(-1).path, /snapshot=|path=/);
  ui.requests.at(-1).respond({ snapshot: { ...snapshot, digest: 'e'.repeat(64) }, file: null });
  await refreshing;
  assert.equal(ui.requests.length, 4);
  assert.equal(ui.get('current-change-patch').textContent, '');
  assert.equal(ui.get('current-change-list').children[0].disabled, false);
});

test('network failure is retriable but confirmed binding or branch changes do not suggest retrying the old snapshot', async () => {
  const ui = client();
  await load(ui);
  const opening = ui.get('current-change-list').children[0].onclick();
  ui.requests.at(-1).reject(new TypeError('network failure'));
  await opening;
  assert.equal(ui.get('current-change-file-retry').hidden, false);
  for (const code of [
    'WORKING_CHANGES_BINDING_CHANGED',
    'WORKING_CHANGES_BRANCH_CHANGED',
    'WORKING_CHANGES_CONTEXT_INVALID',
  ]) {
    await failFile(ui, code);
    assert.equal(ui.get('current-change-file-retry').hidden, true);
    assert.doesNotMatch(
      ui.get('current-change-file-status').textContent,
      /reopen|Refresh current changes/,
    );
  }
});

test('list recovery stays read-only and changing work discards a pending file retry', async () => {
  const ui = client();
  ui.bind();
  const loading = ui.get('current-change-refresh').onclick();
  ui.requests.at(-1).respond({ error: 'Timed out', code: 'WORKING_CHANGES_RETRY_READ' }, 400);
  await loading;
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.get('current-change-refresh').textContent, 'Retry read');
  assert.equal(ui.get('current-change-refresh').disabled, false);
  const retry = ui.get('current-change-refresh').onclick();
  ui.requests.at(-1).respond({ snapshot, file: null });
  await retry;
  await failFile(ui);
  const fileRetry = ui.get('current-change-file-retry').onclick();
  ui.bind(nextOperation);
  ui.requests.at(-1).respond({
    snapshot,
    file: { path: 'src/list.mjs', patch: 'OLD WORK', issue: null },
  });
  await fileRetry;
  assert.equal(ui.get('current-change-patch').textContent, '');
  assert.equal(ui.get('current-change-file-retry').hidden, true);
  assert.equal(ui.get('current-change-list').children.length, 0);
});

test('work without a pre-work baseline cannot fabricate one through read recovery', async () => {
  const ui = client();
  ui.bind(operation, { state: 'unavailable' });
  assert.equal(ui.get('current-change-refresh').disabled, true);
  await ui.get('current-change-refresh').onclick();
  ui.get('current-change-file-retry').onclick();
  assert.equal(ui.requests.length, 0);
  assert.match(ui.get('current-change-status').textContent, /no recorded Git baseline/);
  assert.match(
    workingChangesHtml('en'),
    /id="current-change-file-retry" type="button" hidden>Retry this file read/,
  );
  assert.match(workingChangesHtml('zh-CN'), /重试读取该文件/);
});

test('an interrupted response body retries the selected file while malformed JSON requires refresh', async () => {
  for (const error of [
    new TypeError('body stream disconnected'),
    Object.assign(new Error('body read aborted'), { name: 'AbortError' }),
  ]) {
    const ui = client();
    await load(ui);
    const opening = ui.get('current-change-list').children[0].onclick();
    const request = ui.requests.at(-1);
    request.interruptBody(error);
    await opening;
    assert.equal(ui.requests.length, 2);
    assert.equal(ui.get('current-change-file-title').textContent, 'src/list.mjs');
    assert.equal(ui.get('current-change-file-retry').hidden, false);
    const retrying = ui.get('current-change-file-retry').onclick();
    assert.equal(ui.requests.at(-1).path, request.path);
    ui.requests.at(-1).respond({
      snapshot,
      file: { path: 'src/list.mjs', patch: 'retried bytes', issue: null },
    });
    await retrying;
    assert.match(ui.get('current-change-patch').textContent, /retried bytes/);
  }
  const ui = client();
  await load(ui);
  const opening = ui.get('current-change-list').children[0].onclick();
  ui.requests.at(-1).interruptBody(new SyntaxError('private invalid JSON payload'));
  await opening;
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.get('current-change-file-retry').hidden, true);
  assert.equal(ui.get('current-change-list').children[0].disabled, true);
  assert.match(ui.get('current-change-file-status').textContent, /Refresh current changes/);
  assert.doesNotMatch(ui.get('current-change-file-status').textContent, /private invalid/);
});
