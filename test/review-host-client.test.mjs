import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createHash, webcrypto } from 'node:crypto';
import { hostTurnHtml } from '../dist/review-host-ui.js';
import { parseRecordedPatch } from '../dist/review-host-output-ui.js';
import { productOverviewScript } from '../dist/review-home-ui.js';
import { reviewDraftDom } from './review-draft-fixture.mjs';

// Controlled script tests cover request ordering and retained user input.
// They do not substitute for a browser layout check or a real native-host run.
const base = '/tasks/change';
const session = '11111111-1111-4111-8111-111111111111';
const operation = '22222222-2222-4222-8222-222222222222';
const laterOperation = '33333333-3333-4333-8333-333333333333';

function client({
  hash = '',
  storage = new Map(),
  workHistory = {
    records: [],
    issues: [],
    truncated: false,
    deliveryDelegation: null,
    deliveryDelegationIssue: null,
  },
  locale = 'en',
  controlledFeedback = false,
  controlledHistory = false,
  draftTracking = false,
} = {}) {
  const elements = new Map(),
    requests = [],
    timers = new Map(),
    scrollCalls = [],
    historyUrls = [],
    reloadCalls = [];
  const workHistoryRequests = [],
    feedbackRequests = [];
  let nextTimer = 0,
    creationIds = 0;
  class Element {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.dataset = {};
      this.attributes = new Map();
      this.listeners = new Map();
      this.parentElement = null;
      this.value = '';
      this.disabled = false;
      this.checked = false;
      this.hidden = false;
      this.open = false;
      this.scrollTop = 0;
      this._text = '';
      const classes = new Set();
      this.classList = {
        add: (name) => classes.add(name),
        remove: (name) => classes.delete(name),
        contains: (name) => classes.has(name),
        toggle(name, force) {
          if (force ?? !classes.has(name)) classes.add(name);
          else classes.delete(name);
        },
      };
    }
    get options() {
      return this.children;
    }
    get textContent() {
      return this._text + this.children.map((child) => child.textContent ?? '').join('');
    }
    set textContent(value) {
      this.replaceChildren();
      this._text = String(value);
    }
    set innerHTML(_value) {
      throw new Error('Native output must be rendered as literal text, not HTML');
    }
    append(...children) {
      for (const value of children) {
        const child =
          typeof value === 'string'
            ? Object.assign(new Element('#text'), { textContent: value })
            : value;
        child.remove?.();
        child.parentElement = this;
        this.children.push(child);
      }
    }
    appendChild(child) {
      this.append(child);
      return child;
    }
    replaceChildren(...children) {
      for (const child of this.children) child.parentElement = null;
      this.children = [];
      this._text = '';
      this.append(...children);
    }
    remove() {
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
        this.parentElement = null;
      }
    }
    contains(child) {
      return this === child || this.children.some((node) => node.contains?.(child));
    }
    querySelectorAll(selector) {
      const tags = selector.split(',').map((tag) => tag.trim().toUpperCase());
      return this.children.flatMap((child) => [
        ...(tags.includes(child.tagName) ? [child] : []),
        ...child.querySelectorAll(selector),
      ]);
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
    closest(selector) {
      for (let node = this; node; node = node.parentElement)
        if (node.tagName.toLowerCase() === selector) return node;
      return null;
    }
    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }
    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    }
    hasAttribute(name) {
      return this.attributes.has(name);
    }
    removeAttribute(name) {
      this.attributes.delete(name);
      if (name === 'href') this.href = '';
    }
    addEventListener(name, listener) {
      this.listeners.set(name, listener);
    }
    focus() {}
    select() {}
    scrollIntoView() {
      scrollCalls.push(this);
    }
  }
  const get = (id) => {
    if (id === 'confirm') throw new Error('Removed send checkbox must not be queried');
    if (!elements.has(id)) {
      const tag = ['source', 'focus'].includes(id)
        ? 'select'
        : ['context', 'instruction'].includes(id)
          ? 'textarea'
          : 'div';
      const node = new Element(tag);
      node.id = id;
      elements.set(id, node);
    }
    return elements.get(id);
  };
  get('send').disabled = true; // Mirrors the initial disabled button in the shipped HTML.
  get('work-entry').hidden = true; // The empty-scene action is hidden until current facts are read.
  const context = vm.createContext({
    window: { addEventListener() {}, scrollTo: (...args) => scrollCalls.push(args) },
    document: {
      documentElement: { lang: locale },
      getElementById: get,
      createElement: (tag) => new Element(tag),
      createDocumentFragment: () => new Element('#fragment'),
      createTextNode: (value) => Object.assign(new Element('#text'), { textContent: value }),
      querySelectorAll: () => [],
    },
    URL,
    URLSearchParams,
    TextEncoder,
    crypto: {
      subtle: webcrypto.subtle,
      randomUUID: () =>
        ++creationIds === 1
          ? '44444444-4444-4444-8444-444444444444'
          : '55555555-5555-4555-8555-555555555555',
    },
    location: {
      pathname: base + '/agent',
      hash: '#token=fixture&' + hash.replace(/^#/, ''),
      reload: () => reloadCalls.push(true),
    },
    history: {
      replaceState(_state, _title, url) {
        historyUrls.push(url);
      },
    },
    sessionStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
    setTimeout(callback) {
      timers.set(++nextTimer, callback);
      return nextTimer;
    },
    clearTimeout: (id) => timers.delete(id),
    fetch: (path, options = {}) =>
      path.includes('/api/feedback/') && !controlledFeedback
        ? (feedbackRequests.push({ path, options }),
          Promise.resolve({
            ok: true,
            json: async () => {
              const id = decodeURIComponent(path.split('/').at(-1));
              return {
                id,
                taskId: 'change',
                report: { id },
                integrity: 'consistent',
                latest: { sequence: 1 },
                latestEventSha256: 'a'.repeat(64),
              };
            },
          }))
        : path.endsWith('/api/host-work')
          ? (() => {
              if (controlledHistory) {
                return new Promise((resolve, reject) =>
                  workHistoryRequests.push({
                    path,
                    method: options.method ?? 'GET',
                    reject,
                    respond(data, status = 200) {
                      resolve({
                        ok: status >= 200 && status < 300,
                        status,
                        statusText: String(status),
                        json: async () => data,
                      });
                    },
                  }),
                );
              }
              workHistoryRequests.push({ path, method: options.method ?? 'GET' });
              return Promise.resolve({ ok: true, json: async () => workHistory });
            })()
          : new Promise((resolve, reject) =>
              requests.push({
                path,
                method: options.method ?? 'GET',
                body: options.body ? JSON.parse(options.body) : undefined,
                reject,
                respond(data, status = 200) {
                  resolve({
                    ok: status >= 200 && status < 300,
                    status,
                    statusText: String(status),
                    json: async () => data,
                  });
                },
              }),
            ),
  });
  const html = hostTurnHtml(locale),
    drafts = draftTracking ? reviewDraftDom(context, html, elements, Element, storage) : null;
  vm.runInContext(html.match(/<script>([\s\S]*)<\/script>/)[1], context);
  return {
    get,
    requests,
    storage,
    timers,
    scrollCalls,
    historyUrls,
    reloadCalls,
    workHistoryRequests,
    feedbackRequests,
    drafts,
    run: (source) => vm.runInContext(source, context),
  };
}

const tick = () => new Promise(setImmediate);

// Native submission awaits real Web Crypto work. A fixed number of event-loop
// turns is not a time budget, especially when the test workers share CPU.
async function waitForNextRequest(client, previous) {
  const deadline = performance.now() + 5000;
  while (client.requests.at(-1) === previous && performance.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 1));
  const next = client.requests.at(-1);
  assert.notEqual(next, previous, 'Expected the next explicit request after preparation');
  return next;
}

const capabilities = {
  enabled: true,
  task: { id: 'change', title: 'Reading list sharing' },
  endpoint: '/fixture/native.sock',
  scopes: [
    { source: null, directory: '/fixture' },
    { source: 'web', directory: '/fixture/web' },
  ],
};
const delegationId = '66666666-6666-4666-8666-666666666666';
const delegationDigest = 'a'.repeat(64);
function investigationDelegationSummary({
  state = 'investigating',
  request = 'available',
  id = operation,
} = {}) {
  const predecessor = { operation, reportDigest: delegationDigest },
    currentOperation = {
      id,
      stage: 'analysis',
      predecessor,
      requestDigest: request === 'available' ? delegationDigest : null,
      readiness: {
        claim: 'retained',
        prepared: request === 'missing' ? 'missing' : 'available',
        request,
        acknowledgement: request === 'available' ? 'available' : 'missing',
        result: 'missing',
      },
      state: 'submitted',
      turn: 'turn-1',
    };
  return {
    kind: 'investigation-delegation-summary',
    taskId: 'change',
    state,
    scope: state === 'unknown' ? 'single-archive' : 'current-owner',
    advancing: ['planning', 'reading', 'investigating', 'waiting'].includes(state),
    operations: state === 'none' ? [] : [currentOperation],
    delegation: delegationId,
    requestDigest: delegationDigest,
    origin: predecessor,
    latestReport: null,
    currentOperation: state === 'none' ? null : currentOperation,
    lastOperation: state === 'none' ? null : currentOperation,
    ownerPresent: state !== 'unknown',
    observedAt: '2026-10-21T00:00:00.000Z',
    issue: state === 'unknown' ? 'The saved delegation is not owned by this process' : null,
  };
}
async function boot(c) {
  assert.equal(c.requests[0].path, base + '/api/host-turns');
  assert.equal(c.requests[0].method, 'GET');
  c.requests[0].respond(capabilities);
  await tick();
  const discovery = c.requests.at(-1);
  if (discovery.path === base + '/api/host-turns/sessions') {
    discovery.respond({ sessions: [], nextCursor: null });
    await tick();
  }
}

test('an active investigation owns the work page without reopening sessions or restoring old selections', async () => {
  const savedKey = 'clinx-browser-host-selection:' + base,
    storage = new Map([
      [
        savedKey,
        JSON.stringify({
          version: 1,
          host: 'codex',
          endpoint: capabilities.endpoint,
          source: 'web',
          directory: '/fixture/web',
          session,
          title: 'Old session',
        }),
      ],
      ['clinx-browser-host:' + base, JSON.stringify({ id: laterOperation })],
    ]),
    c = client({ storage });
  c.requests[0].respond({
    ...capabilities,
    investigationDelegation: investigationDelegationSummary(),
  });
  await tick();
  assert.equal(
    c.requests.length,
    2,
    'active investigation reads its exact operation without discovering sessions',
  );
  assert.equal(c.requests[1].path, base + '/api/host-turns/' + operation);
  c.requests[1].respond(record());
  await tick();
  assert.equal(c.get('session-picker').hidden, true);
  assert.equal(c.get('remembered-session').hidden, true);
  assert.equal(c.get('instruction-options').hidden, true);
  assert.equal(c.get('context-options').hidden, true);
  assert.equal(c.get('prepare').disabled, true);
  assert.equal(c.get('session-load').disabled, true);
  assert.equal(c.get('source').value, '');
  assert.equal(c.get('session').value, '');
  assert.equal(c.get('operation').value, operation);
  assert.equal(c.get('investigation-delegation-operation').hidden, false);
  assert.equal(
    c.get('investigation-delegation-operation').href,
    base + '/agent#operation=' + operation,
  );
});

test('an investigation without a persisted request never fabricates an operation link', async () => {
  const c = client();
  c.requests[0].respond({
    ...capabilities,
    investigationDelegation: investigationDelegationSummary({ request: 'missing' }),
  });
  await tick();
  assert.equal(c.requests.length, 1);
  assert.equal(c.get('investigation-delegation-operation').hidden, true);
  assert.equal(c.get('session-picker').hidden, true);
  assert.equal(c.get('prepare').disabled, true);
});

test('an explicit operation link still wins while an investigation is active', async () => {
  const c = client({ hash: 'operation=' + operation });
  c.requests[0].respond({
    ...capabilities,
    investigationDelegation: investigationDelegationSummary(),
  });
  await tick();
  assert.equal(c.requests.length, 2);
  assert.equal(c.requests[1].path, base + '/api/host-turns/' + operation);
});

test('investigation polling follows persisted steps, preserves a pending response and sends no work', async () => {
  const c = client();
  c.requests[0].respond({
    ...capabilities,
    investigationDelegation: investigationDelegationSummary(),
  });
  await tick();
  c.requests[1].respond(record({ pending: [question('business')] }));
  await tick();
  assert.equal(c.get('host-work-state').textContent, 'Needs your response');
  const following = c.run('refreshInvestigationDelegation()');
  c.requests.at(-1).respond({
    ...capabilities,
    investigationDelegation: investigationDelegationSummary({ id: laterOperation }),
  });
  await following;
  assert.equal(c.get('operation').value, operation, 'an unanswered request is not replaced');
  assert.equal(
    c.requests.filter((request) => request.path.endsWith('/' + laterOperation)).length,
    0,
  );
  render(c, record({ state: 'completed', connected: false }));
  const next = c.run('refreshInvestigationDelegation()');
  c.requests.at(-1).respond({
    ...capabilities,
    investigationDelegation: investigationDelegationSummary({ id: laterOperation }),
  });
  await tick();
  assert.equal(c.requests.at(-1).path, base + '/api/host-turns/' + laterOperation);
  c.requests.at(-1).respond(record({ request: { input: { id: laterOperation, session } } }));
  await next;
  assert.equal(c.get('operation').value, laterOperation);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('investigation status read failures retain identity, block resend and recover to its exact report', async () => {
  const c = client();
  c.requests[0].respond({
    ...capabilities,
    investigationDelegation: investigationDelegationSummary({ request: 'missing' }),
  });
  await tick();
  const failing = c.run('refreshInvestigationDelegation()');
  c.requests.at(-1).reject(new Error('temporary read failure'));
  await failing;
  assert.equal(c.get('host-work-state').textContent, 'Investigation status needs review');
  assert.equal(c.get('prepare').disabled, true);
  assert.equal(c.get('investigation-delegation-operation').hidden, true);
  assert.equal(c.run('investigationDelegation.delegation'), delegationId);
  const finalSummary = investigationDelegationSummary({ state: 'completed', request: 'missing' });
  finalSummary.latestReport = { operation: laterOperation, reportDigest: delegationDigest };
  const recovery = c.run('refreshInvestigationDelegation()');
  c.requests.at(-1).respond({ ...capabilities, investigationDelegation: finalSummary });
  await recovery;
  assert.equal(c.get('host-work-state').textContent, 'Investigation ready for review');
  assert.equal(
    c.get('investigation-delegation-operation').href,
    base + '/investigation#operation=' + laterOperation,
  );
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('investigation summary changes refresh history once without timestamp-driven rereads', async () => {
  const c = client(),
    initial = investigationDelegationSummary({ request: 'missing' });
  c.requests[0].respond({ ...capabilities, investigationDelegation: initial });
  await tick();
  await c.run('loadWorkHistory()');
  const before = c.workHistoryRequests.length;
  const unchanged = c.run('refreshInvestigationDelegation()');
  c.requests.at(-1).respond({
    ...capabilities,
    investigationDelegation: { ...initial, observedAt: '2026-10-21T00:01:00.000Z' },
  });
  await unchanged;
  assert.equal(c.workHistoryRequests.length, before);
  const changed = c.run('refreshInvestigationDelegation()');
  c.requests.at(-1).respond({
    ...capabilities,
    investigationDelegation: investigationDelegationSummary({
      state: 'unknown',
      request: 'missing',
    }),
  });
  await changed;
  assert.equal(c.workHistoryRequests.length, before + 1);
  assert.equal(c.get('prepare').disabled, true);
});

test('malformed delegation operation provenance fails closed without guessing membership', async () => {
  for (const mutate of [
    (summary) => {
      summary.operations[0].requestDigest = 'bad';
    },
    (summary) => {
      delete summary.operations;
    },
  ]) {
    const c = client(),
      summary = investigationDelegationSummary();
    mutate(summary);
    c.requests[0].respond({ ...capabilities, investigationDelegation: summary });
    await tick();
    assert.equal(c.get('prepare').disabled, true);
    assert.equal(c.get('investigation-delegation-operation').hidden, true);
    assert.equal(c.requests.length, 1);
  }
});

test('an archived active-stage label does not claim a running or stopped investigation', async () => {
  const c = client(),
    summary = investigationDelegationSummary({ request: 'missing' });
  Object.assign(summary, { scope: 'single-archive', advancing: false, ownerPresent: false });
  c.requests[0].respond({ ...capabilities, investigationDelegation: summary });
  await tick();
  assert.equal(c.get('host-work-state').textContent, 'Investigation status needs review');
  assert.equal(c.get('prepare').disabled, true);
  assert.equal(c.requests.length, 1);
});

test('a typed business wait leads to its exact report without inspecting or dispatching a native request', async () => {
  const c = client(),
    summary = investigationDelegationSummary({ state: 'waiting' });
  summary.latestReport = { operation: laterOperation, reportDigest: delegationDigest };
  summary.decisionWait = { ...summary.latestReport, questionIndices: [0, 2] };
  c.requests[0].respond({ ...capabilities, investigationDelegation: summary });
  await tick();
  assert.equal(
    c.get('host-work-state').textContent,
    'Your confirmation is needed for 2 business questions',
  );
  assert.equal(
    c.get('investigation-delegation-operation').href,
    base + '/investigation#operation=' + laterOperation + '&follow=1',
  );
  assert.equal(
    c.get('investigation-delegation-operation').textContent,
    'Answer business questions',
  );
  assert.equal(c.get('operation').value, '');
  assert.equal(c.get('prepare').disabled, true);
  assert.equal(c.requests.length, 1, 'business waiting does not auto-inspect the native operation');
  const malformed = {
    ...summary,
    decisionWait: { ...summary.decisionWait, reportDigest: 'b'.repeat(64) },
  };
  const refresh = c.run('refreshInvestigationDelegation()');
  c.requests.at(-1).respond({ ...capabilities, investigationDelegation: malformed });
  await refresh;
  assert.equal(c.get('host-work-state').textContent, 'Investigation status needs review');
  assert.equal(c.get('investigation-delegation-operation').hidden, true);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('a failed summary poll marks history uncertain while preserving the current pending response', async () => {
  const summary = investigationDelegationSummary(),
    c = client({
      workHistory: { records: [], issues: [], truncated: false, investigationDelegation: summary },
    });
  c.requests[0].respond({ ...capabilities, investigationDelegation: summary });
  await tick();
  c.requests[1].respond(record({ pending: [question('preserved')] }));
  await tick();
  assert.match(c.get('work-history-delegation').textContent, /system is continuing/);
  const trusted = c.run('JSON.stringify(workHistoryData)'),
    pending = c.run('JSON.stringify(workRecord.pending)'),
    row = c.run("pendingRows.get('preserved')");
  assert.ok(row, 'the pending response is rendered before the summary read fails');
  const failure = c.run('refreshInvestigationDelegation()');
  c.requests.at(-1).reject(new Error('temporary summary read failure'));
  await failure;
  assert.match(
    c.get('work-history-delegation').textContent,
    /latest investigation status could not be read/,
  );
  assert.doesNotMatch(c.get('work-history-delegation').textContent, /system is continuing/);
  assert.equal(c.run('JSON.stringify(workHistoryData)'), trusted);
  assert.equal(c.run('JSON.stringify(workRecord.pending)'), pending);
  assert.equal(c.run("pendingRows.get('preserved')"), row);
  const recovery = c.run('refreshInvestigationDelegation()');
  c.requests.at(-1).respond({ ...capabilities, investigationDelegation: summary });
  await recovery;
  assert.match(c.get('work-history-delegation').textContent, /system is continuing/);
  assert.equal(c.run("pendingRows.get('preserved')"), row);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});
function preview(input) {
  return {
    input: {
      ...input,
      id: operation,
      expectedDigest: 'task-digest',
      nativeDigest: 'native-digest',
    },
    native: {
      model: 'fixture',
      modelProvider: 'fixture',
      cwd: '/fixture',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      sandbox: 'workspace-write',
    },
    markdown: '# Current task context',
    expiresAt: '2099-01-01T00:00:00Z',
  };
}

test('starting prepared work needs one click and retains readable review guidance without a checkbox', async () => {
  for (const locale of ['en', 'zh-CN']) {
    const html = hostTurnHtml(locale);
    assert.doesNotMatch(html, /id="confirm"|\$\('confirm'\)/);
    assert.match(
      html,
      locale === 'en'
        ? /id="send-notice">Review the task and permissions, and stop simultaneous input in other clients/
        : /id="send-notice">请核对任务与权限，并停止其他客户端同时输入/,
    );
    assert.match(
      html,
      new RegExp(
        '<button id="send" type="button" aria-describedby="send-notice" disabled>' +
          (locale === 'en' ? 'Start work' : '开始工作') +
          '</button>',
      ),
    );
  }
  const c = client();
  await boot(c);
  const before = c.requests.length;
  await c.get('send').onclick();
  assert.equal(c.requests.length, before, 'an unprepared click never sends');
  c.get('session').value = session;
  const preparing = c.get('prepare').onclick();
  assert.equal(c.get('send').disabled, true);
  const preparation = c.requests.at(-1),
    prepared = preview(preparation.body);
  preparation.respond(prepared);
  await preparing;
  assert.equal(c.get('send').disabled, false);
  const starts = () =>
    c.requests.filter(
      (request) => request.path === base + '/api/host-turns' && request.method === 'POST',
    );
  assert.equal(starts().length, 0, 'preparation never starts work');
  const sending = c.get('send').onclick();
  const submitted = c.requests.at(-1);
  assert.equal(starts().length, 1);
  assert.deepEqual(submitted.body, prepared.input);
  assert.equal(c.get('send').disabled, true);
  await c.get('send').onclick();
  assert.equal(starts().length, 1, 'a second click cannot repeat the reserved submission');
  submitted.respond(record({ request: { input: prepared.input } }));
  await sending;
  await c.get('send').onclick();
  assert.equal(starts().length, 1, 'a connected operation cannot reuse the old preview');
});

test('a start click cannot bypass edited or expired previews or an unconfirmed submission', async () => {
  for (const field of ['instruction', 'session', 'focus', 'feedback', 'scenario', 'allow-load']) {
    const c = client();
    await boot(c);
    c.get('session').value = session;
    const preparing = c.get('prepare').onclick(),
      preparation = c.requests.at(-1);
    preparation.respond(preview(preparation.body));
    await preparing;
    assert.equal(c.get('send').disabled, false, field);
    c.get(field).value = field === 'focus' ? 'discover' : 'Edited selection';
    c.get(field).checked = true;
    (c.get(field).oninput || c.get(field).onchange)();
    assert.equal(c.get('send').disabled, true, field);
    const before = c.requests.length;
    await c.get('send').onclick();
    assert.equal(c.requests.length, before, field);
  }
  for (const expiresAt of ['2000-01-01T00:00:00Z', 'invalid']) {
    const c = client();
    await boot(c);
    c.get('session').value = session;
    const preparing = c.get('prepare').onclick(),
      preparation = c.requests.at(-1);
    preparation.respond({ ...preview(preparation.body), expiresAt });
    await preparing;
    assert.equal(c.get('send').disabled, true);
    const before = c.requests.length;
    await c.get('send').onclick();
    assert.equal(c.requests.length, before);
    assert.match(c.get('message').textContent, /preview expired/);
  }
  const occupied = client();
  await boot(occupied);
  occupied.get('session').value = session;
  const preparingOccupied = occupied.get('prepare').onclick(),
    occupiedPreview = occupied.requests.at(-1);
  occupiedPreview.respond(preview(occupiedPreview.body));
  await preparingOccupied;
  render(
    occupied,
    record({
      request: { input: { id: laterOperation, session, locale: 'en' } },
      pending: [question('current-question')],
    }),
  );
  assert.equal(occupied.get('send').disabled, true);
  const occupiedCount = occupied.requests.length;
  await occupied.get('send').onclick();
  assert.equal(occupied.requests.length, occupiedCount);
  const c = client();
  await boot(c);
  c.get('session').value = session;
  const preparing = c.get('prepare').onclick(),
    preparation = c.requests.at(-1);
  preparation.respond(preview(preparation.body));
  await preparing;
  const sending = c.get('send').onclick();
  c.requests.at(-1).reject(Error('Response lost'));
  await sending;
  assert.equal(c.get('send').disabled, true);
  const count = c.requests.length;
  await c.get('send').onclick();
  await c.get('prepare').onclick();
  assert.equal(c.requests.length, count);
  assert.equal(c.get('initial-pending-work').href, base + '/agent#operation=' + operation);
  assert.match(c.get('text-draft-status').textContent, /Inspect the preceding submission/);
});

function record(overrides = {}) {
  const input = overrides.request?.input;
  return {
    continuationBasis: { id: input?.id || operation, digest: 'a'.repeat(64) },
    previousOperation: input?.previous
      ? { id: input.previous.id, state: 'completed', issue: null }
      : null,
    request: { input: { id: operation, session, locale: 'en' } },
    state: 'submitted',
    connected: true,
    turn: 'turn-1',
    events: [],
    pending: [],
    interruptSent: false,
    result: null,
    ...overrides,
  };
}
function question(key, id = 'question-' + key) {
  return {
    key,
    method: 'item/tool/requestUserInput',
    params: { questions: [{ id, question: 'Which behavior should apply to ' + key + '?' }] },
    answering: false,
  };
}
function output(overrides = {}) {
  return {
    version: 1,
    id: operation,
    taskId: 'change',
    requestDigest: 'a'.repeat(64),
    turn: 'turn-1',
    messages: [
      {
        id: 'answer-1',
        text: 'The empty-state behavior now includes a retry action.',
        phase: 'final_answer',
        truncated: false,
      },
    ],
    fileChanges: [
      {
        id: 'change-1',
        status: 'completed',
        changes: [
          {
            path: 'src/empty-state.ts',
            kind: 'update',
            movePath: null,
            diff: '-showEmpty();\n+showRetry();',
            truncated: false,
          },
        ],
      },
    ],
    diff: { text: '--- a/src/empty-state.ts\n+++ b/src/empty-state.ts', truncated: false },
    incomplete: false,
    ...overrides,
  };
}
const outputIds = [
  'output-summary',
  'output-messages',
  'output-files',
  'output-diff',
  'output-issue',
  'output-empty',
];
const outputText = (c) => outputIds.map((id) => c.get(id).textContent).join('\n');
const outputDisclosure = (c, text) =>
  ['output-files', 'output-diff']
    .flatMap((id) => {
      const root = c.get(id);
      return [...(root.tagName === 'DETAILS' ? [root] : []), ...root.querySelectorAll('details')];
    })
    .find((node) => node.textContent.includes(text));
const render = (c, data) => c.run('render(' + JSON.stringify(data) + ')');

const completedWork = (input = {}) =>
  record({
    state: 'completed',
    connected: false,
    request: {
      input: { id: operation, session, locale: 'en', source: 'web', focus: 'verify', ...input },
    },
  });

const previousSelection = { id: operation, digest: 'a'.repeat(64) };
const selectedVerification = {
  receipt: '.clinx/runs/44444444-4444-4444-8444-444444444444/receipt.json',
  claim: 'consumer',
  digest: 'b'.repeat(64),
};
const continuationHash = (
  context = { focus: 'build', feedback: 'selected-issue' },
  previous = previousSelection,
) => new URLSearchParams({ previous: JSON.stringify(previous), ...context }).toString();
async function openContinuation(c, original = completedWork()) {
  await boot(c);
  assert.equal(c.requests.at(-1).path, base + '/api/host-turns/' + operation);
  c.requests.at(-1).respond(original);
  await tick();
}

async function prepareFollowup(c, original) {
  const preparing = c.get('followup-prepare').onclick();
  assert.equal(c.requests.at(-1).path, base + '/api/host-turns/' + operation);
  assert.equal(c.requests.at(-1).method, 'GET');
  c.requests.at(-1).respond(original);
  await tick();
  assert.equal(c.requests.at(-1).path, base + '/api/host-turns');
  assert.equal(c.requests.at(-1).method, 'GET');
  c.requests.at(-1).respond(capabilities);
  await tick();
  assert.equal(c.requests.at(-1).path, base + '/api/host-turns/preview');
  const request = c.requests.at(-1),
    prepared = preview(request.body);
  prepared.input.id = laterOperation;
  request.respond(prepared);
  await preparing;
  return prepared;
}

test('a follow-up rereads the original operation and capabilities, reuses its binding, and waits for reviewed sending', async () => {
  const c = client();
  await boot(c);
  const original = completedWork({ scenario: 'checkout', feedback: 'reported', allowLoad: true });
  render(c, original);
  assert.equal(c.get('followup-section').hidden, false);
  c.get('followup-instruction').value = 'Keep the fix and explain the remaining verification gaps.';
  // Unrelated values in the manual connection form must not change the established binding.
  c.get('session').value = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  c.get('source').value = '';
  c.get('focus').value = 'build';
  c.get('scenario').value = 'different';
  const before = c.storage.get('clinx-browser-host:' + base);
  const prepared = await prepareFollowup(c, original);
  assert.deepEqual(c.requests.at(-1).body, {
    session,
    locale: 'en',
    instruction: 'Keep the fix and explain the remaining verification gaps.',
    previous: original.continuationBasis,
    source: 'web',
    focus: 'verify',
    feedback: 'reported',
    feedbackSelection: { sequence: 1, digest: 'a'.repeat(64) },
    scenario: 'checkout',
  });
  assert.equal(c.get('preview-section').parentElement, c.get('followup-preview'));
  assert.equal(c.get('send').disabled, false);
  assert.equal(c.get('operation').value, operation);
  assert.equal(c.storage.get('clinx-browser-host:' + base), before);
  assert.equal(
    c.requests.filter((r) => r.path === base + '/api/host-turns' && r.method === 'POST').length,
    0,
  );
  const sending = c.get('send').onclick();
  assert.deepEqual(c.requests.at(-1).body, prepared.input);
  assert.equal(c.get('previous-operation').hidden, false);
  assert.equal(c.get('previous-operation').href, base + '/agent#operation=' + operation);
  c.requests.at(-1).respond(record({ request: { input: prepared.input } }));
  await sending;
  assert.equal(c.get('operation').value, laterOperation);
  assert.equal(c.get('followup-section').hidden, true);
  assert.equal(c.get('followup-instruction').value, '');
  assert.equal(JSON.parse(c.storage.get('clinx-browser-host:' + base)).previous, operation);
  assert.equal(
    c.requests.filter((r) => r.path === base + '/api/host-turns' && r.method === 'POST').length,
    1,
  );
});

test('ordinary terminal work continues without repeated instructions while preserving its original selections and explicit sending', async () => {
  for (const state of ['completed', 'failed', 'interrupted']) {
    const c = client();
    await boot(c);
    const original = {
      ...completedWork({
        instruction: 'Keep the existing data contract; inspect only the selected path.',
        scenario: 'checkout',
        feedback: 'reported',
        verification: selectedVerification,
        allowLoad: true,
      }),
      state,
    };
    render(c, original);
    assert.equal(c.get('followup-instruction').value, '');
    assert.equal(
      c.get('followup-instruction-summary').textContent,
      'Additional instructions (optional)',
    );
    assert.equal(c.get('followup-label').textContent, 'Additional instructions (optional)');
    assert.match(
      c.get('followup-note').textContent,
      /current requirement and original work constraints/,
    );
    assert.equal(c.get('followup-instruction-options').open, true);
    c.get('followup-instruction').value = ' \n ';
    // Manual selectors must not replace the original binding in a continuation.
    c.get('session').value = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    c.get('source').value = '';
    c.get('focus').value = 'build';
    const before = c.requests.length;
    const prepared = await prepareFollowup(c, original);
    assert.deepEqual(c.requests.at(-1).body, {
      session,
      locale: 'en',
      previous: original.continuationBasis,
      source: 'web',
      focus: 'verify',
      feedback: 'reported',
      feedbackSelection: { sequence: 1, digest: 'a'.repeat(64) },
      scenario: 'checkout',
      verification: selectedVerification,
    });
    assert.equal(Object.hasOwn(prepared.input, 'instruction'), false);
    assert.equal(Object.hasOwn(prepared.input, 'allowLoad'), false);
    assert.equal(prepared.input.id, laterOperation);
    assert.notEqual(prepared.input.id, original.request.input.id);
    assert.match(
      c.get('preview-instruction').textContent,
      /current requirement and original work constraints.*No additional instruction/,
    );
    assert.equal(c.get('work-request').textContent, original.request.input.instruction);
    assert.equal(c.get('send').disabled, false);
    assert.deepEqual(
      c.requests.slice(before).map(({ path, method }) => ({ path, method })),
      [
        { path: base + '/api/host-turns/' + operation, method: 'GET' },
        { path: base + '/api/host-turns', method: 'GET' },
        { path: base + '/api/host-turns/preview', method: 'POST' },
      ],
    );
    const sending = c.get('send').onclick();
    assert.deepEqual(c.requests.at(-1).body, prepared.input);
    c.requests.at(-1).respond(record({ request: { input: prepared.input } }));
    await sending;
    assert.equal(c.get('operation').value, laterOperation);
    assert.equal(
      c.requests.filter(
        (request) => request.path === base + '/api/host-turns' && request.method === 'POST',
      ).length,
      1,
    );
  }
});

test('optional ordinary instructions do not bypass unknown, connected, damaged or pending work', async () => {
  for (const override of [
    { state: 'unknown' },
    { connected: true },
    { continuationIssue: 'Request changed' },
    { outputIssue: 'Output unavailable' },
    { previousOperation: { id: laterOperation, issue: 'Previous work changed' } },
    { pending: [question('unresolved')] },
    { continuationBasis: null },
  ]) {
    const c = client();
    await boot(c);
    render(c, { ...completedWork(), ...override });
    assert.equal(c.get('followup-instruction').value, '');
    assert.equal(c.get('followup-prepare').disabled, true);
    const before = c.requests.length;
    await c.get('followup-prepare').onclick();
    assert.equal(c.requests.length, before);
    assert.equal(c.get('send').disabled, true);
  }
});

test('ordinary optional continuation does not make unselected investigation or work-item proposals repeat without a request', async () => {
  for (const purpose of ['investigate', 'work-items']) {
    const c = client();
    await boot(c);
    const original = completedWork({
      purpose,
      focus: purpose === 'investigate' ? 'discover' : 'contract',
      ...(purpose === 'investigate'
        ? { investigation: { id: operation, digest: 'd'.repeat(64) } }
        : {}),
    });
    render(c, original);
    assert.equal(c.get('followup-instruction').value, '');
    assert.equal(c.get('followup-instruction-summary').textContent, 'Describe the next step');
    const before = c.requests.length;
    await c.get('followup-prepare').onclick();
    assert.equal(c.requests.length, before);
    assert.match(c.get('message').textContent, /Describe the next step before preparing/);
    assert.equal(c.get('followup-instruction-options').open, true);
    assert.equal(c.get('send').disabled, true);
  }
});

test('an explicitly selected continuation only reads its original work until preparing new bound context and reviewed sending', async () => {
  const context = {
    focus: 'build',
    scenario: 'new-scene',
    feedback: 'new-issue',
    verification: JSON.stringify(selectedVerification),
  };
  const c = client({ hash: continuationHash(context) });
  const original = completedWork({
    scenario: 'old-scene',
    feedback: 'old-issue',
    verification: { ...selectedVerification, claim: 'old' },
    allowLoad: true,
  });
  await openContinuation(c, original);
  assert.equal(c.get('host-step-request').classList.contains('is-current'), true);
  assert.equal(c.get('compose-section').hidden, true);
  assert.match(c.get('host-introduction').textContent, /original work.*same session/);
  assert.equal(c.get('followup-section').hidden, false);
  assert.match(
    c.get('entry-context').textContent,
    /original session.*new-scene.*new-issue.*consumer/,
  );
  assert.equal(c.get('entry-previous-work').href, base + '/agent#operation=' + operation);
  assert.ok(c.requests.every((r) => r.method === 'GET'));
  assert.equal(
    c.workHistoryRequests.length,
    0,
    'The selected continuation only reads its original record and capability state',
  );
  const portable = new URLSearchParams(c.get('back').href.split('#')[1]);
  assert.equal(portable.toString(), continuationHash(context));
  assert.equal(
    c.get('back').hidden,
    true,
    'A native continuation must not offer an unusable portable detour',
  );
  const resultContext = {
    work: operation,
    scenario: 'new-scene',
    receipt: selectedVerification.receipt,
    claim: selectedVerification.claim,
  };
  assert.deepEqual(
    Object.fromEntries(new URLSearchParams(c.get('entry-results').href.split('#')[1])),
    resultContext,
  );
  assert.deepEqual(
    Object.fromEntries(
      new URLSearchParams(c.get('verification-context-return').href.split('#')[1]),
    ),
    resultContext,
  );
  // Manual connection controls and the old request cannot replace the selected continuation.
  c.get('session').value = laterOperation;
  c.get('source').value = '';
  c.get('feedback').value = 'unselected-issue';
  const prepared = await prepareFollowup(c, original);
  assert.deepEqual(c.requests.at(-1).body, {
    session,
    locale: 'en',
    source: 'web',
    previous: previousSelection,
    focus: 'build',
    scenario: 'new-scene',
    feedback: 'new-issue',
    feedbackSelection: { sequence: 1, digest: 'a'.repeat(64) },
    verification: selectedVerification,
  });
  assert.equal(c.get('send').disabled, false);
  assert.equal(c.get('host-step-review').classList.contains('is-current'), true);
  assert.deepEqual(
    Object.fromEntries(
      new URLSearchParams(c.get('verification-context-return').href.split('#')[1]),
    ),
    resultContext,
    'Preview rendering must preserve the original work and selected scenario on return',
  );
  assert.equal(
    c.requests.filter((r) => r.path === base + '/api/host-turns' && r.method === 'POST').length,
    0,
  );
  const sending = c.get('send').onclick();
  assert.deepEqual(c.requests.at(-1).body, prepared.input);
  c.requests.at(-1).respond(record({ request: { input: prepared.input } }));
  await sending;
  assert.equal(c.get('operation').value, laterOperation);
  assert.equal(
    [...c.storage.keys()].some((key) => key.startsWith('clinx-text-draft:host-followup-pending:')),
    false,
  );
});

test('selected continuation return links retain work and scenario before capability or record reads finish', async () => {
  const context = {
    scenario: 'checkout',
    feedback: 'retry',
    verification: JSON.stringify(selectedVerification),
  };
  const c = client({ hash: continuationHash(context) });
  const expected = {
    work: operation,
    scenario: 'checkout',
    receipt: selectedVerification.receipt,
    claim: selectedVerification.claim,
  };
  const inspectLinks = () => {
    assert.equal(c.get('entry-results').hidden, false);
    for (const id of ['entry-results', 'verification-context-return']) {
      assert.deepEqual(
        Object.fromEntries(new URLSearchParams(c.get(id).href.split('#')[1])),
        expected,
      );
    }
  };
  inspectLinks();
  await boot(c);
  assert.equal(c.requests.at(-1).path, base + '/api/host-turns/' + operation);
  inspectLinks();
  c.requests.at(-1).respond({ error: 'Temporarily unavailable' }, 503);
  await tick();
  inspectLinks();
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('the selected parent continuation form and preview precede its old output and return to the ordinary position for other records', async () => {
  const c = client({ hash: continuationHash() });
  const original = completedWork();
  await openContinuation(c, original);
  const section = c.get('followup-section'),
    form = c.get('host-followup-form'),
    prepareHandler = c.get('followup-prepare').onclick;
  assert.equal(section.parentElement, c.get('followup-top'));
  assert.equal(c.get('followup-heading').hidden, false);
  assert.equal(c.get('work-record-heading').textContent, 'Original work record');
  assert.equal(c.get('host-step-request').getAttribute('aria-current'), 'step');
  c.get('followup-instruction').value = 'Keep this repair draft';
  c.get('followup-instruction').oninput();
  await prepareFollowup(c, original);
  assert.equal(section.parentElement, c.get('followup-top'));
  assert.equal(c.get('preview-section').parentElement, c.get('followup-preview'));
  assert.equal(c.get('host-step-review').getAttribute('aria-current'), 'step');
  render(c, original);
  assert.equal(c.get('host-step-review').getAttribute('aria-current'), 'step');
  render(c, completedWork({ id: laterOperation }));
  assert.equal(c.get('host-step-result').getAttribute('aria-current'), 'step');
  assert.equal(section.parentElement, c.get('followup-home'));
  assert.equal(c.get('followup-heading').hidden, true);
  assert.equal(c.get('work-record-heading').textContent, 'Work progress');
  assert.equal(c.get('followup-instruction').value, '');
  render(c, original);
  assert.equal(section.parentElement, c.get('followup-top'));
  assert.equal(c.get('host-followup-form'), form);
  assert.equal(c.get('followup-prepare').onclick, prepareHandler);
  assert.equal(c.get('followup-instruction').value, 'Keep this repair draft');
  assert.equal(c.get('host-step-request').getAttribute('aria-current'), 'step');
  render(c, { ...original, state: 'unknown' });
  assert.equal(c.get('host-step-result').getAttribute('aria-current'), 'step');
  const html = hostTurnHtml('en');
  assert.ok(html.indexOf('id="followup-top"') < html.indexOf('id="work-record-heading"'));
  assert.ok(html.indexOf('id="followup-home"') > html.indexOf('id="work-next"'));
});

test('new continuation context omits unselected old feedback, scenario and verification instead of inheriting them', async () => {
  const original = completedWork({
    scenario: 'old-scene',
    feedback: 'old-issue',
    verification: { ...selectedVerification, claim: 'old' },
  });
  for (const context of [
    { scenario: 'new-scene' },
    { feedback: 'new-issue' },
    { verification: JSON.stringify(selectedVerification) },
  ]) {
    const c = client({ hash: continuationHash(context) });
    await openContinuation(c, original);
    await prepareFollowup(c, original);
    const input = c.requests.at(-1).body;
    assert.equal(
      input.focus,
      'verify',
      'The original work stage remains the default when none was selected',
    );
    for (const field of ['scenario', 'feedback', 'verification']) {
      if (!(field in context)) assert.equal(Object.hasOwn(input, field), false, field);
    }
    assert.equal(Object.hasOwn(input, 'instruction'), false);
    assert.deepEqual(input.previous, previousSelection);
    assert.equal(c.get('send').disabled, false);
    assert.ok(!c.requests.some((r) => r.path === base + '/api/host-turns' && r.method === 'POST'));
  }
});

test('an unloaded original session offers explicit attachment for the same parent and context without inheriting old consent', async () => {
  const c = client({
    hash: continuationHash({ focus: 'build', feedback: 'new-issue', scenario: 'checkout' }),
  });
  const original = completedWork({ allowLoad: true });
  await openContinuation(c, original);
  assert.equal(c.get('followup-attach').hidden, true);
  const preparing = c.get('followup-prepare').onclick();
  c.requests.at(-1).respond(original);
  await tick();
  c.requests.at(-1).respond(capabilities);
  await tick();
  const first = c.requests.at(-1);
  assert.equal(first.path, base + '/api/host-turns/preview');
  assert.equal(first.body.allowLoad, undefined);
  first.respond(
    {
      error:
        'Native session must already be loaded and idle, or explicitly selected for attachment when notLoaded (observed: notLoaded). No work was submitted.',
    },
    409,
  );
  await preparing;
  assert.equal(c.get('followup-attach').hidden, false);
  assert.equal(c.get('followup-prepare').hidden, true);
  assert.equal(c.get('followup-attach-prepare').disabled, false);
  assert.match(c.get('message').textContent, /explicit connection/);
  const attaching = c.get('followup-attach-prepare').onclick();
  assert.equal(c.requests.at(-1).path, base + '/api/host-turns/' + operation);
  c.requests.at(-1).respond(original);
  await tick();
  c.requests.at(-1).respond(capabilities);
  await tick();
  const attached = c.requests.at(-1);
  assert.deepEqual(attached.body, {
    session,
    locale: 'en',
    source: 'web',
    previous: previousSelection,
    focus: 'build',
    scenario: 'checkout',
    feedback: 'new-issue',
    feedbackSelection: { sequence: 1, digest: 'a'.repeat(64) },
    allowLoad: true,
  });
  attached.respond(preview(attached.body));
  await attaching;
  assert.equal(c.get('send').disabled, false);
  assert.equal(c.get('followup-attach').hidden, true);
  assert.equal(c.get('followup-prepare').hidden, false);
  assert.equal(
    c.requests.filter((r) => r.path === base + '/api/host-turns' && r.method === 'POST').length,
    0,
  );
  const reopened = client({
    hash: continuationHash({ focus: 'build', feedback: 'new-issue', scenario: 'checkout' }),
    storage: c.storage,
  });
  await openContinuation(reopened, original);
  assert.equal(
    reopened.get('followup-attach').hidden,
    true,
    'Attachment permission is not retained on reload',
  );
  assert.ok(reopened.requests.every((r) => r.method === 'GET'));
});

test('invalid or mixed continuation selections never inspect, attach, prepare or send', async () => {
  const valid = encodeURIComponent(JSON.stringify(previousSelection));
  for (const hash of [
    'previous=invalid',
    'previous=' + encodeURIComponent('null'),
    'previous=' + encodeURIComponent(JSON.stringify({ ...previousSelection, id: 'invalid' })),
    'previous=' + encodeURIComponent(JSON.stringify({ ...previousSelection, digest: 'wrong' })),
    'previous=' + encodeURIComponent(JSON.stringify({ ...previousSelection, session })),
    'previous=' + valid + '&previous=' + valid,
    'previous=' + valid + '&operation=' + operation,
  ]) {
    const c = client({ hash });
    await tick();
    assert.equal(c.requests.length, 0, hash);
    assert.equal(c.workHistoryRequests.length, 0);
    assert.match(c.get('message').textContent, /invalid|mixes/);
    await c.get('prepare').onclick();
    assert.equal(c.requests.length, 0);
    assert.equal(c.get('send').disabled, true);
  }
  const duplicate = client({ hash: 'previous=' + valid + '&previous=' + valid });
  const retainedHash = duplicate.historyUrls.at(-1).split('#')[1];
  assert.equal(new URLSearchParams(retainedHash).getAll('previous').length, 2);
  const reloaded = client({ hash: retainedHash, storage: duplicate.storage });
  await tick();
  assert.equal(
    reloaded.requests.length,
    0,
    'Reload must not turn an ambiguous continuation into a valid selection',
  );
  assert.match(reloaded.get('message').textContent, /invalid/);
});

test('a changed, unknown, active or incomplete selected parent remains inspectable without a continuation preview', async () => {
  for (const override of [
    { continuationBasis: { ...previousSelection, digest: 'c'.repeat(64) } },
    { state: 'unknown' },
    { state: 'submitted', connected: true },
    { state: 'completed', connected: true },
    { outputIssue: 'Archived output changed' },
    { continuationIssue: 'Record unavailable' },
    { pending: [question('unresolved')] },
  ]) {
    const c = client({ hash: continuationHash() });
    await openContinuation(c, { ...completedWork(), ...override });
    assert.equal(c.get('operation').value, operation);
    assert.equal(c.get('entry-results').href, base + '/results#work=' + operation);
    assert.equal(c.get('followup-prepare').disabled, true);
    assert.equal(c.get('retry-read').hidden, false);
    const count = c.requests.length;
    await c.get('followup-prepare').onclick();
    assert.equal(c.requests.length, count);
    assert.ok(c.requests.every((r) => r.method === 'GET'));
  }
  const wrong = client({ hash: continuationHash() });
  await openContinuation(wrong, completedWork({ id: laterOperation }));
  assert.match(wrong.get('message').textContent, /does not match/);
  assert.equal(wrong.get('operation').value, operation);
  assert.equal(wrong.get('retry-read').hidden, false);
  assert.equal(wrong.get('send').disabled, true);
});

test('disabled native continuation keeps the original work and its connection route', async () => {
  const c = client({ hash: continuationHash({ focus: 'build', feedback: 'new-issue' }) });
  c.requests[0].respond({ ...capabilities, enabled: false });
  await tick();
  c.requests.at(-1).respond(completedWork());
  await tick();
  assert.equal(c.get('followup-prepare').disabled, true);
  assert.match(c.get('entry-context').textContent, /unavailable.*connection settings.*same work/);
  assert.equal(
    c.get('back').href,
    base + '/continuation#' + continuationHash({ focus: 'build', feedback: 'new-issue' }),
  );
  assert.equal(c.get('back').hidden, true);
  assert.equal(c.get('entry-previous-work').href, base + '/agent#operation=' + operation);
  assert.ok(c.requests.every((r) => r.method === 'GET'));
});

test('continuation drafts are isolated by original basis and normalized context without replacing an older operation draft', async () => {
  const old = client();
  await boot(old);
  render(old, completedWork());
  old.get('followup-instruction').value = 'Earlier manual draft';
  old.get('followup-instruction').oninput();
  const a = client({ hash: continuationHash(), storage: old.storage });
  await openContinuation(a);
  assert.equal(a.get('followup-instruction').value, '');
  a.get('followup-instruction').value = 'Selected issue draft';
  a.get('followup-instruction').oninput();
  const b = client({
    hash: continuationHash({ feedback: 'different-issue', focus: 'build' }),
    storage: a.storage,
  });
  await openContinuation(b);
  assert.equal(b.get('followup-instruction').value, '');
  const reordered = client({
    hash: new URLSearchParams({
      feedback: 'selected-issue',
      previous: JSON.stringify({ digest: previousSelection.digest, id: operation }),
      focus: 'build',
    }).toString(),
    storage: a.storage,
  });
  await openContinuation(reordered);
  assert.equal(reordered.get('followup-instruction').value, 'Selected issue draft');
  const changed = client({
    hash: continuationHash(undefined, { ...previousSelection, digest: 'c'.repeat(64) }),
    storage: a.storage,
  });
  await openContinuation(changed);
  assert.equal(changed.get('followup-instruction').value, '');
  const manual = client({ hash: 'operation=' + operation, storage: a.storage });
  await boot(manual);
  manual.requests.at(-1).respond(completedWork());
  await tick();
  assert.equal(manual.get('followup-instruction').value, 'Earlier manual draft');
});

test('a lost scoped continuation blocks every context for its parent until the exact child is inspected', async () => {
  const a = client({ hash: continuationHash() });
  const original = completedWork();
  await openContinuation(a, original);
  a.get('followup-instruction').value = 'Selected issue request';
  a.get('followup-instruction').oninput();
  const prepared = await prepareFollowup(a, original);
  const sending = a.get('send').onclick();
  a.requests.at(-1).respond({ error: 'Response lost' }, 503);
  await sending;
  const guardKey = [...a.storage.keys()].find((key) =>
    key.startsWith('clinx-text-draft:host-followup-pending:'),
  );
  assert.equal(JSON.parse(a.storage.get(guardKey)).pending, laterOperation);
  for (const hash of [
    continuationHash({ feedback: 'different-issue' }),
    'operation=' + operation,
  ]) {
    const reopened = client({ hash, storage: a.storage });
    await boot(reopened);
    reopened.requests.at(-1).respond(original);
    await tick();
    assert.equal(reopened.get('followup-prepare').disabled, true);
    assert.equal(
      reopened.get('draft-pending-work').href,
      base + '/agent#operation=' + laterOperation,
    );
    const count = reopened.requests.length;
    await reopened.get('followup-prepare').onclick();
    assert.equal(reopened.requests.length, count);
  }
  const resumed = client({ hash: continuationHash(), storage: a.storage });
  await openContinuation(resumed, original);
  resumed.get('followup-instruction').value = 'Later unsent correction';
  resumed.get('followup-instruction').oninput();
  const inspectUnknown = resumed.get('draft-pending-work').onclick({ preventDefault() {} });
  resumed.requests
    .at(-1)
    .respond(record({ request: { input: prepared.input }, state: 'unknown', connected: false }));
  await inspectUnknown;
  assert.equal(JSON.parse(resumed.storage.get(guardKey)).pending, laterOperation);
  const inspectKnown = resumed.get('inspect').onclick();
  resumed.requests.at(-1).respond(
    record({
      request: { input: prepared.input },
      state: 'completed',
      connected: false,
      result: { id: laterOperation, state: 'completed' },
    }),
  );
  await inspectKnown;
  assert.equal(resumed.storage.has(guardKey), false);
  const recovered = client({ hash: continuationHash(), storage: resumed.storage });
  await openContinuation(recovered, original);
  assert.equal(recovered.get('followup-instruction').value, 'Later unsent correction');
  assert.equal(recovered.get('followup-prepare').disabled, false);
});

test('an existing manual pending submission also blocks a new scoped continuation and recovery storage failure prevents sending', async () => {
  const storage = new Map();
  storage.set(
    'clinx-text-draft:host:fixture:' + base + ':' + operation,
    JSON.stringify({ version: 1, text: 'Older unconfirmed request', pending: laterOperation }),
  );
  const blocked = client({ hash: continuationHash(), storage });
  await openContinuation(blocked);
  assert.equal(blocked.get('followup-prepare').disabled, true);
  assert.equal(blocked.get('followup-instruction').value, '');
  assert.equal(blocked.get('draft-pending-work').href, base + '/agent#operation=' + laterOperation);

  class FailingGuardStorage extends Map {
    set(key, value) {
      if (key.startsWith('clinx-text-draft:host-followup-pending:')) throw Error('full');
      return super.set(key, value);
    }
  }
  const c = client({ hash: continuationHash(), storage: new FailingGuardStorage() });
  await openContinuation(c);
  c.get('followup-instruction').value = 'Keep this text';
  await prepareFollowup(c, completedWork());
  const count = c.requests.length;
  await c.get('send').onclick();
  assert.equal(c.requests.length, count);
  assert.equal(c.get('followup-instruction').value, 'Keep this text');
  assert.match(c.get('text-draft-status').textContent, /recovery record/);
});

test('unreadable continuation recovery blocks both manual and selected-context paths without clearing drafts', async () => {
  const guardKey = 'clinx-text-draft:host-followup-pending:fixture:' + base + ':' + operation;
  const draftKey = 'clinx-text-draft:host:fixture:' + base + ':' + operation;
  for (const hash of ['operation=' + operation, continuationHash()]) {
    const storage = new Map([
      [guardKey, '{invalid'],
      [draftKey, JSON.stringify({ version: 1, text: 'Retained original text', pending: null })],
    ]);
    const c = client({ hash, storage });
    await boot(c);
    c.requests.at(-1).respond(completedWork());
    await tick();
    assert.equal(c.get('followup-prepare').disabled, true);
    assert.equal(c.get('followup-recovery-review').hidden, false);
    const count = c.requests.length;
    await c.get('followup-prepare').onclick();
    assert.equal(c.requests.length, count);
    c.get('text-draft-reset').onclick();
    assert.equal(c.storage.get(guardKey), '{invalid');
    assert.equal(JSON.parse(c.storage.get(draftKey)).text, 'Retained original text');
    const historyCount = c.workHistoryRequests.length;
    await c.get('followup-recovery-review').onclick();
    assert.equal(c.workHistoryRequests.length, historyCount + 1);
    assert.ok(c.workHistoryRequests.every((r) => r.method === 'GET'));
  }
  // A recovery read can become unavailable after a valid preview; sending must reread it.
  const c = client();
  await boot(c);
  render(c, completedWork());
  c.get('followup-instruction').value = 'Preserve before send';
  await prepareFollowup(c, completedWork());
  c.storage.set(guardKey, '{invalid');
  const count = c.requests.length;
  await c.get('send').onclick();
  assert.equal(c.requests.length, count);
  assert.equal(c.get('send').disabled, true);
  assert.equal(c.get('followup-instruction').value, 'Preserve before send');
});

test('follow-up recovery retains both the new uncertain identity and its preceding operation across reload', async () => {
  const c = client();
  await boot(c);
  const original = completedWork();
  render(c, original);
  c.get('followup-instruction').value = 'Inspect the failed check without replaying deployment.';
  const prepared = await prepareFollowup(c, original);
  const sending = c.get('send').onclick();
  c.requests.at(-1).respond({ error: 'Submission response lost' }, 503);
  await sending;
  assert.equal(c.get('previous-operation').hidden, false);
  assert.equal(c.get('operation').value, laterOperation);
  assert.equal(c.get('retry-read').hidden, false);
  const reopened = client({ storage: c.storage });
  await boot(reopened);
  assert.equal(reopened.requests.at(-1).path, base + '/api/host-turns/' + laterOperation);
  reopened.requests
    .at(-1)
    .respond(record({ request: { input: prepared.input }, state: 'unknown', connected: false }));
  await tick();
  assert.equal(reopened.get('followup-section').hidden, true);
  assert.equal(reopened.get('previous-operation').href, base + '/agent#operation=' + operation);
  assert.equal(reopened.get('previous-operation').hidden, false);
  assert.ok(reopened.requests.every((r) => r.method === 'GET'));
});

test('endpoint-mismatch recovery keeps the draft and prepares an independent reviewed request', async () => {
  const c = client();
  await boot(c);
  const child = record({
    state: 'completed',
    connected: false,
    request: {
      input: {
        id: laterOperation,
        session,
        locale: 'en',
        source: 'web',
        focus: 'verify',
        instruction: 'Old follow-up',
        previous: { id: operation, digest: 'a'.repeat(64) },
      },
    },
    continuationBasis: { id: laterOperation, digest: 'b'.repeat(64) },
    previousOperation: {
      id: operation,
      state: 'completed',
      issue: 'Preceding operation belongs to a different session, project or host endpoint',
    },
  });
  render(c, child);
  assert.equal(c.get('followup-section').hidden, false);
  assert.equal(c.get('host-followup-form').hidden, true);
  assert.equal(c.get('followup-recovery').hidden, false);
  c.get('followup-instruction').value = 'Continue from the retained work on this connection.';
  c.get('followup-instruction').oninput();
  const preparing = c.get('followup-recovery-prepare').onclick();
  assert.equal(c.requests.at(-1).path, base + '/api/host-turns/' + laterOperation);
  c.requests.at(-1).respond(child);
  await tick();
  assert.equal(c.requests.at(-1).path, base + '/api/host-turns');
  c.requests.at(-1).respond(capabilities);
  await tick();
  assert.equal(c.requests.at(-1).path, base + '/api/host-turns/preview');
  const request = c.requests.at(-1);
  assert.equal(request.body.previous, undefined);
  assert.equal(request.body.instruction, 'Continue from the retained work on this connection.');
  request.respond(preview({ ...request.body }));
  await preparing;
  assert.equal(c.get('preview-section').hidden, false);
  assert.equal(
    c.get('followup-instruction').value,
    'Continue from the retained work on this connection.',
  );
});

test('quick follow-ups are unavailable for unknown, active, stale, or incomplete original operations', async () => {
  const c = client();
  await boot(c);
  for (const overrides of [
    { state: 'unknown' },
    { state: 'submitted' },
    { connected: true },
    { continuationIssue: 'Original context digest changed' },
    { outputIssue: 'Archived output identity could not be verified' },
    { pending: [question('still-pending')] },
  ]) {
    render(c, { ...completedWork(), ...overrides });
    c.get('followup-instruction').value = 'Continue';
    assert.equal(c.get('followup-section').hidden, true);
    const count = c.requests.length;
    await c.get('followup-prepare').onclick();
    assert.equal(c.requests.length, count);
  }
  for (const state of ['completed', 'failed', 'interrupted', 'not-started']) {
    render(c, { ...completedWork(), state });
    assert.equal(c.get('followup-section').hidden, false);
  }
  const reading = c.get('inspect').onclick();
  c.requests.at(-1).respond({ error: 'Original operation unavailable' }, 503);
  await reading;
  assert.equal(c.get('followup-section').hidden, true);
  assert.equal(c.get('retry-read').hidden, false);
  assert.ok(
    c.requests.every((r) => r.method === 'GET' || r.path === base + '/api/host-turns/sessions'),
  );
});

test('an operation that changes state or binding during follow-up preparation never creates a preview', async () => {
  for (const change of [
    { state: 'unknown' },
    { state: 'submitted', connected: true },
    { outputIssue: 'Output digest changed during the read' },
    { request: { input: { id: operation, session, locale: 'en', source: 'other' } } },
    { request: { input: { id: operation, session: laterOperation, locale: 'en', source: 'web' } } },
  ]) {
    const c = client();
    await boot(c);
    const original = completedWork();
    render(c, original);
    c.get('followup-instruction').value = 'Continue after inspecting the original work';
    const preparing = c.get('followup-prepare').onclick();
    c.requests.at(-1).respond({ ...original, ...change });
    await preparing;
    assert.equal(c.get('operation').value, operation);
    assert.equal(
      c.get('followup-instruction').value,
      'Continue after inspecting the original work',
    );
    assert.ok(
      c.requests.every((r) => r.method === 'GET' || r.path === base + '/api/host-turns/sessions'),
    );
    assert.equal(c.get('send').disabled, true);
  }
});

test('disabled capabilities or a missing original source preserve the follow-up draft without preparing native work', async () => {
  for (const changed of [
    { ...capabilities, enabled: false },
    { ...capabilities, scopes: [] },
  ]) {
    const c = client();
    await boot(c);
    const original = completedWork();
    render(c, original);
    c.get('followup-instruction').value = 'Retain this request';
    const preparing = c.get('followup-prepare').onclick();
    c.requests.at(-1).respond(original);
    await tick();
    c.requests.at(-1).respond(changed);
    await preparing;
    assert.equal(c.get('followup-instruction').value, 'Retain this request');
    assert.equal(c.get('operation').value, operation);
    assert.equal(c.get('send').disabled, true);
    assert.ok(
      c.requests.every((r) => r.method === 'GET' || r.path === base + '/api/host-turns/sessions'),
    );
    assert.match(c.get('message').textContent, /unavailable/i);
  }
});

test('follow-up edits invalidate late reads and previews, and duplicate preparation does not issue another request', async () => {
  const c = client();
  await boot(c);
  const original = completedWork();
  render(c, original);
  c.get('followup-instruction').value = 'First draft';
  let preparing = c.get('followup-prepare').onclick();
  const count = c.requests.length;
  await c.get('followup-prepare').onclick();
  assert.equal(c.requests.length, count);
  c.get('followup-instruction').value = 'Revised draft';
  c.get('followup-instruction').oninput();
  c.requests.at(-1).respond(original);
  await preparing;
  assert.equal(
    c.requests.length,
    count,
    'An edited draft does not proceed to capability or preview requests',
  );
  preparing = c.get('followup-prepare').onclick();
  c.requests.at(-1).respond(original);
  await tick();
  c.requests.at(-1).respond(capabilities);
  await tick();
  const pending = c.requests.at(-1);
  c.get('followup-instruction').value = 'Latest draft';
  c.get('followup-instruction').oninput();
  pending.respond(preview(pending.body));
  await preparing;
  assert.equal(c.get('preview-section').hidden, true);
  assert.equal(c.get('send').disabled, true);
  assert.equal(c.get('followup-instruction').value, 'Latest draft');
  assert.equal(c.get('operation').value, operation);
});

test('switching original operations invalidates follow-up preparation and keeps drafts attached to their operation', async () => {
  const c = client();
  await boot(c);
  const original = completedWork();
  render(c, original);
  c.get('followup-instruction').value = 'Draft for the first operation';
  const preparing = c.get('followup-prepare').onclick();
  c.requests.at(-1).respond(original);
  await tick();
  const capabilityRead = c.requests.at(-1);
  c.get('operation').value = laterOperation;
  c.get('operation').oninput();
  render(c, completedWork({ id: laterOperation }));
  assert.equal(c.get('followup-instruction').value, '');
  capabilityRead.respond(capabilities);
  await preparing;
  assert.ok(
    c.requests.every((r) => r.method === 'GET' || r.path === base + '/api/host-turns/sessions'),
  );
  render(c, original);
  assert.equal(c.get('followup-instruction').value, 'Draft for the first operation');
});

test('native preview retains each valid linked focus without submitting work', async () => {
  for (const focus of ['discover', 'contract', 'build', 'verify', 'learn']) {
    const c = client({ hash: 'focus=' + focus });
    await boot(c);
    assert.equal(c.get('focus').value, focus);
    c.get('session').value = session;
    const preparing = c.get('prepare').onclick();
    const request = c.requests.at(-1);
    assert.equal(request.path, base + '/api/host-turns/preview');
    assert.equal(request.body.focus, focus);
    assert.equal(Object.hasOwn(request.body, 'instruction'), false);
    request.respond(preview(request.body));
    await preparing;
    assert.equal(
      c.requests.some((item) => item.method === 'POST' && item.path === base + '/api/host-turns'),
      false,
    );
  }
});

test('invalid or repeated focus blocks preparation until the user chooses a valid stage', async () => {
  for (const hash of [
    'focus=unexpected',
    'focus=verify&focus=build',
    'focus=verify&focus=verify',
  ]) {
    const c = client({ hash });
    await boot(c);
    assert.equal(c.get('prepare').disabled, true, hash);
    assert.match(c.get('message').textContent, /invalid|repeated|stage|focus/i);
    assert.equal(
      c.requests.filter(
        (item) => item.method === 'POST' && item.path !== base + '/api/host-turns/sessions',
      ).length,
      0,
    );
    c.get('focus').value = 'verify';
    await c.get('focus').onchange();
    assert.equal(c.get('prepare').disabled, false);
    c.get('session').value = session;
    const preparing = c.get('prepare').onclick();
    const request = c.requests.at(-1);
    assert.equal(request.body.focus, 'verify');
    request.respond(preview(request.body));
    await preparing;
  }
});

test('a nonempty instruction enters the preview and editing it invalidates the reviewed submission', async () => {
  const c = client({ hash: 'focus=verify' });
  await boot(c);
  c.get('session').value = session;
  c.get('instruction').value = '  Check the existing checkout failure.  ';
  c.get('instruction').oninput();
  const preparing = c.get('prepare').onclick();
  const request = c.requests.at(-1);
  assert.equal(request.body.instruction.trim(), 'Check the existing checkout failure.');
  request.respond(preview(request.body));
  await preparing;
  assert.equal(c.get('send').disabled, false);
  c.get('instruction').value = 'Investigate only; leave source unchanged.';
  c.get('instruction').oninput();
  assert.equal(c.get('send').disabled, true);
  assert.equal(c.get('context').value, '');
  assert.equal(c.get('instruction').value, 'Investigate only; leave source unchanged.');
});

test('an instruction edit during preparation prevents the old preview becoming actionable', async () => {
  const c = client();
  await boot(c);
  c.get('session').value = session;
  c.get('instruction').value = 'Original instruction';
  const preparing = c.get('prepare').onclick();
  const request = c.requests.at(-1);
  c.get('instruction').value = 'Changed instruction';
  c.get('instruction').oninput();
  request.respond(preview(request.body));
  await preparing;
  assert.equal(c.get('context').value, '');
  assert.equal(c.get('send').disabled, true);
});

test('session cards explicitly prepare the chosen session without a UUID entry or a work submission', async () => {
  for (const status of ['idle', 'notLoaded']) {
    const c = client({ hash: 'focus=build' });
    await boot(c);
    const reading = c.get('session-load').onclick();
    c.requests.at(-1).respond({
      nextCursor: null,
      sessions: [
        {
          id: session,
          title: 'Existing delivery task',
          status,
          selectable: true,
          updatedAt: 100,
        },
      ],
    });
    await reading;
    const buttons = c.get('session-list').querySelectorAll('button');
    assert.equal(buttons.length, 1);
    const preparing = buttons[0].onclick();
    await tick();
    const request = c.requests.at(-1);
    assert.equal(request.path, base + '/api/host-turns/preview');
    assert.equal(request.body.session, session);
    assert.equal(request.body.focus, 'build');
    assert.equal(request.body.allowLoad === true, status === 'notLoaded');
    request.respond(preview(request.body));
    await preparing;
    assert.equal(
      c.requests.some((item) => item.method === 'POST' && item.path === base + '/api/host-turns'),
      false,
    );
  }
});

test('a prepared session is remembered across visits with its project and endpoint, without attachment consent or context carryover', async () => {
  const c = client({ hash: 'focus=build&scenario=consumer' });
  await boot(c);
  assert.equal(c.get('host-task-title').textContent, capabilities.task.title);
  c.get('source').value = 'web';
  const reading = c.get('source').onchange();
  c.requests.at(-1).respond({
    nextCursor: null,
    sessions: [
      {
        id: session,
        title: '<img onerror=bad> Existing work',
        status: 'notLoaded',
        selectable: true,
        updatedAt: 100,
      },
    ],
  });
  await reading;
  const preparing = c.get('session-list').querySelector('button').onclick();
  const request = c.requests.at(-1);
  assert.equal(request.body.allowLoad, true);
  const data = preview(request.body);
  data.native.cwd = '/fixture/web';
  request.respond(data);
  await preparing;
  const savedKey = 'clinx-browser-host-selection:' + base;
  const saved = JSON.parse(c.storage.get(savedKey));
  assert.deepEqual(saved, {
    version: 1,
    host: 'codex',
    endpoint: capabilities.endpoint,
    source: 'web',
    directory: '/fixture/web',
    session,
    title: '<img onerror=bad> Existing work',
  });
  const reopened = client({ storage: c.storage });
  await boot(reopened);
  assert.equal(reopened.requests.length, 1, 'Returning only reads local capabilities and scope');
  assert.equal(reopened.get('remembered-session').hidden, false);
  assert.equal(reopened.get('remembered-title').textContent, saved.title);
  assert.equal(reopened.get('source').value, 'web');
  assert.equal(reopened.get('session').value, session);
  assert.equal(reopened.get('allow-load').checked, false);
  assert.equal(reopened.get('session-picker').open, false);
  assert.equal(reopened.get('focus').value, '');
  assert.equal(reopened.get('scenario').value, '');
  reopened.get('remembered-change').onclick();
  assert.equal(reopened.get('session-picker').open, true);
  const next = reopened.get('remembered-prepare').onclick();
  const nextRequest = reopened.requests.at(-1);
  assert.deepEqual(nextRequest.body, { session, locale: 'en', source: 'web' });
  const fresh = preview(nextRequest.body);
  fresh.native.cwd = '/fixture/web';
  nextRequest.respond(fresh);
  await next;
  assert.equal(reopened.get('preview-section').hidden, false);
  assert.equal(reopened.get('send').disabled, false);
  assert.ok(
    !reopened.requests.some((r) => r.method === 'POST' && r.path === base + '/api/host-turns'),
  );
});

test('remembered sessions fail closed for changed scopes, endpoints, malformed memory and disabled capabilities', async () => {
  const saved = {
    version: 1,
    host: 'codex',
    endpoint: capabilities.endpoint,
    source: 'web',
    directory: '/fixture/web',
    session,
    title: 'Known work',
  };
  const savedKey = 'clinx-browser-host-selection:' + base;
  for (const [memory, info] of [
    [saved, { ...capabilities, endpoint: '/fixture/other.sock' }],
    [saved, { ...capabilities, scopes: [{ source: 'web', directory: '/fixture/other' }] }],
    [saved, { ...capabilities, scopes: [{ source: 'web', directory: null }] }],
    [{ ...saved, session: 'invalid' }, capabilities],
    [{ ...saved, allowLoad: true }, capabilities],
    [{ host: 'codex', source: 'web', session }, capabilities],
  ]) {
    const raw = JSON.stringify(memory),
      storage = new Map([[savedKey, raw]]),
      c = client({ storage });
    c.requests[0].respond(info);
    await tick();
    assert.equal(c.get('session').value, '');
    assert.equal(c.get('remembered-session').hidden, true);
    assert.equal(c.get('session-picker').open, true);
    assert.equal(
      c.requests.length,
      info.scopes.some((scope) => !scope.source && scope.directory) ? 2 : 1,
      'Invalid memory can only fall back to metadata for an available project',
    );
    assert.ok(c.requests.every((request) => !request.path.endsWith('/preview')));
    assert.equal(storage.get(savedKey), raw, 'Unavailable memory is not silently overwritten');
  }
  const c = client({ storage: new Map([[savedKey, JSON.stringify(saved)]]) });
  c.requests[0].respond({ ...capabilities, enabled: false });
  await tick();
  assert.equal(c.get('remembered-prepare').disabled, true);
  c.get('remembered-prepare').onclick();
  assert.equal(c.requests.length, 1);
});

test('source edits and late or failed previews cannot overwrite the remembered choice', async () => {
  const saved = {
    version: 1,
    host: 'codex',
    endpoint: capabilities.endpoint,
    source: '',
    directory: '/fixture',
    session,
    title: 'Original choice',
  };
  const savedKey = 'clinx-browser-host-selection:' + base,
    raw = JSON.stringify(saved);
  const c = client({ storage: new Map([[savedKey, raw]]) });
  await boot(c);
  const preparing = c.get('remembered-prepare').onclick();
  const request = c.requests.at(-1);
  c.get('source').value = 'web';
  c.get('source').onchange();
  request.respond(preview(request.body));
  await preparing;
  assert.equal(c.get('remembered-session').hidden, true);
  assert.equal(c.get('preview-section').hidden, true);
  assert.equal(c.storage.get(savedKey), raw);
  c.get('session').value = laterOperation;
  c.get('session').oninput();
  const failed = c.get('prepare').onclick();
  c.requests.at(-1).respond({ error: 'Session not available' }, 409);
  await failed;
  assert.equal(c.storage.get(savedKey), raw);
  assert.equal(c.get('send').disabled, true);
});

test('optional session memory failures do not turn a prepared request into a submission or discard it', async () => {
  const savedKey = 'clinx-browser-host-selection:' + base;
  const storage = new Map();
  storage.set = function (key, value) {
    if (key === savedKey) throw new Error('Storage full');
    return Map.prototype.set.call(this, key, value);
  };
  const c = client({ storage });
  await boot(c);
  c.get('session').value = session;
  const preparing = c.get('prepare').onclick();
  c.requests.at(-1).respond(preview(c.requests.at(-1).body));
  await preparing;
  assert.equal(c.get('preview-section').hidden, false);
  assert.match(c.get('session-memory-note').textContent, /could not be remembered/);
  assert.equal(c.get('send').disabled, false);
  assert.ok(!c.requests.some((r) => r.path === base + '/api/host-turns' && r.method === 'POST'));
  assert.equal(c.get('context').value, '# Current task context');
});

test('repeated preparation clicks cannot attach twice and editing during preparation still invalidates its response', async () => {
  const c = client();
  await boot(c);
  c.get('session').value = session;
  const preparing = c.get('prepare').onclick();
  const request = c.requests.at(-1);
  assert.equal(c.get('prepare').disabled, true);
  assert.equal(c.get('session-load').disabled, true);
  await c.get('prepare').onclick();
  assert.equal(c.requests.length, 3);
  c.get('instruction').value = 'Updated request';
  c.get('instruction').oninput();
  request.respond(preview(request.body));
  await preparing;
  assert.equal(c.get('preview-section').hidden, true);
  assert.equal(c.get('prepare').disabled, false);
  assert.equal(c.get('instruction').value, 'Updated request');
  assert.equal(c.storage.has('clinx-browser-host-selection:' + base), false);
});

test('returning with a remembered operation reads its state without preparing or resubmitting', async () => {
  const storage = new Map([
    [
      'clinx-browser-host:' + base,
      JSON.stringify({ id: operation, input: { id: operation, session } }),
    ],
  ]);
  const c = client({ storage });
  await boot(c);
  const request = c.requests.at(-1);
  assert.equal(request.path, base + '/api/host-turns/' + operation);
  assert.equal(request.method, 'GET');
  request.respond(record({ state: 'completed', connected: false }));
  await tick();
  assert.equal(c.get('operation').value, operation);
  assert.match(c.get('status').textContent, /completed/i);
  assert.equal(
    c.requests.every((item) => item.method === 'GET'),
    true,
  );
  assert.equal(c.timers.size, 0);
});

test('an explicitly linked operation takes precedence over a remembered operation without replay', async () => {
  const storage = new Map([
    [
      'clinx-browser-host:' + base,
      JSON.stringify({ id: operation, input: { id: operation, session } }),
    ],
  ]);
  const c = client({ hash: 'operation=' + laterOperation, storage });
  await boot(c);
  assert.equal(c.requests.at(-1).path, base + '/api/host-turns/' + laterOperation);
  c.requests.at(-1).respond(
    record({
      request: { input: { id: laterOperation, session } },
      connected: false,
      state: 'unknown',
    }),
  );
  await tick();
  assert.equal(c.get('operation').value, laterOperation);
  assert.equal(
    c.requests.some((item) => item.path.endsWith('/' + operation)),
    false,
  );
  assert.equal(
    c.requests.every((item) => item.method === 'GET'),
    true,
  );
});

test('new pending requests preserve the existing question node and its unsent answer', async () => {
  const c = client();
  await boot(c);
  const first = question('first'),
    second = question('second');
  render(c, record({ pending: [first] }));
  const answer = c.get('pending').querySelector('textarea');
  assert.ok(answer);
  answer.value = 'Keep this answer while the next request arrives';
  render(c, record({ pending: [first, second] }));
  assert.equal(c.get('pending').contains(answer), true);
  assert.equal(answer.value, 'Keep this answer while the next request arrives');
  assert.equal(c.get('pending').querySelectorAll('textarea').length, 2);
  render(c, record({ pending: [second] }));
  assert.equal(
    c.get('pending').contains(answer),
    false,
    'A resolved request must leave the actionable form',
  );
});

test('pending answers do not carry across operations that reuse a native request key', async () => {
  const c = client();
  await boot(c);
  const pending = [question('same-key')];
  render(c, record({ pending }));
  c.get('pending').querySelector('textarea').value = 'Answer belongs to the first operation';
  render(
    c,
    record({ request: { input: { id: laterOperation, session } }, turn: 'turn-2', pending }),
  );
  assert.equal(c.get('pending').querySelector('textarea').value, '');
});

test('an answered question replies to its exact operation, turn and request before showing returned progress', async () => {
  const c = client();
  await boot(c);
  const pending = question('answer-request', 'behavior');
  render(c, record({ pending: [pending] }));
  const answer = c.get('pending').querySelector('textarea');
  const button = c.get('pending').querySelector('button');
  answer.value = 'Keep the existing behavior';
  const replying = button.onclick();
  const request = c.requests.at(-1);
  assert.equal(request.path, base + '/api/host-turns/' + operation + '/reply');
  assert.deepEqual(request.body, {
    request: 'answer-request',
    turn: 'turn-1',
    answers: { behavior: 'Keep the existing behavior' },
  });
  assert.equal(answer.disabled, true);
  assert.equal(button.disabled, true);
  request.respond(
    record({
      state: 'completed',
      connected: false,
      events: [{ method: 'item/agentMessage/delta', text: 'Existing behavior was retained.' }],
    }),
  );
  await replying;
  await tick();
  assert.equal(c.get('pending').querySelectorAll('textarea').length, 0);
  assert.match(c.get('status').textContent, /completed/i);
  assert.equal(c.get('operation-evidence').href, base + '/#view=evidence');
  assert.equal(c.get('operation-checks').href, base + '/execution');
  assert.equal(
    c.requests.filter(
      (item) => item.method === 'POST' && item.path !== base + '/api/host-turns/sessions',
    ).length,
    1,
  );
});

test('choice-based native questions show selectable choices without an initial free-text field', async () => {
  const c = client();
  await boot(c);
  const pending = question('behavior');
  pending.params.questions[0].options = [
    { label: 'Preserve the current behavior', description: 'Keep the existing contract.' },
    { label: 'Adopt the new behavior', description: 'Use the requested change.' },
  ];
  render(c, record({ pending: [pending] }));
  assert.equal(c.get('pending').querySelectorAll('textarea').length, 0);
  const choices = c.get('pending').querySelectorAll('input');
  assert.equal(choices.length, 3);
  assert.equal(
    choices.every((choice) => choice.type === 'radio'),
    true,
  );
  assert.equal(new Set(choices.map((choice) => choice.name)).size, 1);
  assert.equal(
    choices.some((choice) => choice.checked),
    false,
  );
  assert.equal(c.get('pending').querySelector('button').disabled, true);
  choices[0].checked = true;
  choices[0].onchange();
  const buttons = c.get('pending').querySelectorAll('button');
  buttons.at(-1).onclick();
  const request = c.requests.at(-1);
  assert.equal(request.path, base + '/api/host-turns/' + operation + '/reply');
  assert.deepEqual(request.body, {
    request: 'behavior',
    turn: 'turn-1',
    answers: { 'question-behavior': 'Preserve the current behavior' },
  });
});

test('choice-based native questions create one free-text field only for an explicit other answer', async () => {
  const c = client();
  await boot(c);
  const pending = question('behavior');
  pending.params.questions[0].options = [
    { label: 'Keep it', description: 'Preserve the contract.' },
  ];
  render(c, record({ pending: [pending] }));
  const other = c.get('pending').querySelectorAll('input').at(-1);
  assert.equal(c.get('pending').querySelectorAll('textarea').length, 0);
  other.checked = true;
  other.onchange();
  const input = c.get('pending').querySelector('textarea');
  assert.ok(input);
  assert.equal(input.parentElement.hidden, false);
  assert.equal(input.disabled, false);
  assert.equal(input.closest('details'), null, 'The revealed answer must not remain collapsed');
  assert.equal(c.get('pending').querySelector('button').disabled, true);
  input.value = 'Use a custom behavior';
  input.oninput();
  c.get('pending').querySelectorAll('button').at(-1).onclick();
  const request = c.requests.at(-1);
  assert.deepEqual(request.body.answers, { 'question-behavior': 'Use a custom behavior' });
});

test('native choice and custom answer switching retains the draft and submits only the active answer', async () => {
  const c = client();
  await boot(c);
  const pending = question('switch');
  pending.params.questions[0].options = [{ label: 'Keep it' }, { label: 'Change it' }];
  render(c, record({ pending: [pending] }));
  const [keep, change, other] = c.get('pending').querySelectorAll('input');
  const send = c.get('pending').querySelector('button');
  keep.checked = true;
  keep.onchange();
  assert.equal(send.disabled, false);
  other.checked = true;
  other.onchange();
  assert.equal(keep.checked, false);
  assert.equal(send.disabled, true, 'An empty custom answer replaces the earlier selected answer');
  const input = c.get('pending').querySelector('textarea');
  input.value = 'Retain this alternative';
  input.oninput();
  assert.equal(send.disabled, false);
  change.checked = true;
  change.onchange();
  assert.equal(other.checked, false);
  assert.equal(keep.checked, false);
  assert.equal(input.parentElement.hidden, true);
  assert.equal(input.disabled, true);
  assert.equal(input.value, 'Retain this alternative');
  other.checked = true;
  other.onchange();
  assert.equal(change.checked, false);
  assert.equal(input.parentElement.hidden, false);
  assert.equal(input.disabled, false);
  assert.equal(input.value, 'Retain this alternative');
  assert.equal(c.get('pending').querySelectorAll('textarea').length, 1);
  keep.checked = true;
  keep.onchange();
  assert.equal(
    c.requests.some((request) => request.path.endsWith('/reply')),
    false,
  );
  send.onclick();
  assert.deepEqual(c.requests.at(-1).body.answers, { 'question-switch': 'Keep it' });
});

test('native answers wait for every question and preserve custom selection across polling', async () => {
  const c = client();
  await boot(c);
  const pending = question('multi');
  pending.params.questions[0].options = [{ label: 'Keep it' }];
  pending.params.questions.push({ id: 'reason', question: 'What is the reason?' });
  render(c, record({ pending: [pending] }));
  const [choice, other] = c.get('pending').querySelectorAll('input');
  const send = c.get('pending').querySelector('button');
  const reason = c.get('pending').querySelector('textarea');
  choice.checked = true;
  choice.onchange();
  assert.equal(send.disabled, true);
  reason.value = 'A supplied reason';
  reason.oninput();
  assert.equal(send.disabled, false);
  other.checked = true;
  other.onchange();
  const input = c.get('pending').querySelector('textarea');
  input.value = '   ';
  input.oninput();
  render(c, record({ pending: [pending] }));
  assert.equal(send.disabled, true, 'Polling must not re-enable an incomplete answer');
  input.value = '0';
  input.oninput();
  render(c, record({ pending: [pending] }));
  assert.equal(c.get('pending').contains(input), true);
  assert.equal(input.value, '0');
  assert.equal(other.checked, true);
  assert.equal(choice.checked, false);
  assert.equal(input.parentElement.hidden, false);
  assert.equal(send.disabled, false);
  send.onclick();
  assert.deepEqual(c.requests.at(-1).body.answers, {
    'question-multi': '0',
    reason: 'A supplied reason',
  });
});

test('polling preserves inactive custom input and blocks all choice controls during an uncertain reply', async () => {
  const c = client();
  await boot(c);
  const pending = question('retained');
  pending.params.questions[0].options = [{ label: 'Keep it' }];
  render(c, record({ pending: [pending] }));
  const [choice, other] = c.get('pending').querySelectorAll('input');
  const send = c.get('pending').querySelector('button');
  other.checked = true;
  other.onchange();
  const input = c.get('pending').querySelector('textarea');
  input.value = 'Custom draft';
  input.oninput();
  choice.checked = true;
  choice.onchange();
  render(c, record({ pending: [pending] }));
  assert.equal(input.disabled, true, 'An inactive custom answer stays disabled after polling');
  assert.equal(input.parentElement.hidden, true);
  assert.equal(send.disabled, false);
  render(c, record({ pending: [{ ...pending, answering: true }] }));
  assert.equal(choice.disabled, true);
  assert.equal(other.disabled, true);
  assert.equal(send.disabled, true);
  await send.onclick();
  assert.equal(
    c.requests.filter((request) => request.path.endsWith('/reply')).length,
    0,
    'A retained handler must not send while another reply is being handled',
  );
  render(c, record({ pending: [pending] }));
  assert.equal(choice.disabled, false);
  assert.equal(send.disabled, false);
  const replying = send.onclick();
  c.requests.at(-1).respond({ error: 'Reply response lost' }, 503);
  await replying;
  render(c, record({ pending: [pending] }));
  for (const control of [choice, other, input, send]) assert.equal(control.disabled, true);
  await send.onclick();
  assert.equal(c.requests.filter((request) => request.path.endsWith('/reply')).length, 1);
});

test('an unknown reply result stays disabled and is never automatically sent again', async () => {
  const c = client();
  await boot(c);
  render(c, record({ pending: [question('uncertain')] }));
  const answer = c.get('pending').querySelector('textarea');
  const button = c.get('pending').querySelector('button');
  answer.value = 'Single response';
  const replying = button.onclick();
  c.requests.at(-1).respond({ error: 'Reply connection interrupted' }, 503);
  await replying;
  await tick();
  assert.equal(button.disabled, true);
  assert.match(c.get('message').textContent, /unknown|not submit.*again/i);
  assert.equal(
    c.requests.filter(
      (item) => item.method === 'POST' && item.path !== base + '/api/host-turns/sessions',
    ).length,
    1,
  );
});

test('a temporary operation read failure preserves answers but requires a fresh read before responding', async () => {
  const c = client();
  await boot(c);
  const pending = [question('waiting')];
  render(c, record({ pending }));
  const answer = c.get('pending').querySelector('textarea');
  const button = c.get('pending').querySelector('button');
  answer.value = 'Retain my answer through the connection failure';
  const failed = c.get('inspect').onclick();
  c.requests.at(-1).respond({ error: 'Temporary read failure' }, 503);
  await failed;
  assert.equal(c.get('pending').contains(answer), true);
  assert.equal(answer.value, 'Retain my answer through the connection failure');
  assert.equal(answer.disabled, true);
  assert.equal(button.disabled, true);
  assert.equal(c.get('retry-read').hidden, false);
  const before = c.requests.length;
  await button.onclick();
  assert.equal(
    c.requests.length,
    before,
    'A stale request cannot reply even through its old handler',
  );
  const retried = c.get('retry-read').onclick();
  assert.equal(c.requests.at(-1).method, 'GET');
  c.requests.at(-1).respond(record({ pending }));
  await retried;
  assert.equal(c.get('pending').contains(answer), true);
  assert.equal(answer.value, 'Retain my answer through the connection failure');
  assert.equal(answer.disabled, false);
  assert.equal(button.disabled, false);
  assert.equal(c.get('retry-read').hidden, true);
  assert.equal(
    c.requests.filter(
      (item) => item.method === 'POST' && item.path !== base + '/api/host-turns/sessions',
    ).length,
    0,
  );
});

test('an uncertain reply stays reserved through a failed read and a later successful read of the same request', async () => {
  const c = client();
  await boot(c);
  const pending = [question('reply-once')];
  render(c, record({ pending }));
  const answer = c.get('pending').querySelector('textarea');
  const button = c.get('pending').querySelector('button');
  answer.value = 'One response only';
  const replying = button.onclick();
  c.requests.at(-1).respond({ error: 'Reply response lost' }, 503);
  await replying;
  const failed = c.get('inspect').onclick();
  c.requests.at(-1).respond({ error: 'Temporary read failure' }, 503);
  await failed;
  const retried = c.get('retry-read').onclick();
  c.requests.at(-1).respond(record({ pending }));
  await retried;
  assert.equal(c.get('pending').contains(answer), true);
  assert.equal(answer.value, 'One response only');
  assert.equal(answer.disabled, true);
  assert.equal(button.disabled, true);
  await button.onclick();
  assert.equal(
    c.requests.filter(
      (item) => item.method === 'POST' && item.path !== base + '/api/host-turns/sessions',
    ).length,
    1,
  );
});

test('recovery remains reachable after the first failed read and never mixes a different operation with old progress', async () => {
  const html = hostTurnHtml('en');
  const workStart = html.indexOf('<section id="work-section"');
  const workEnd = html.indexOf('</section>', workStart);
  const recovery = html.indexOf('id="recovery-controls"');
  assert.ok(workStart >= 0 && workEnd > workStart && recovery > workEnd);
  assert.doesNotMatch(html.slice(workStart, workEnd), /id="(?:operation|inspect)"/);
  assert.match(html.slice(recovery), /id="operation"[\s\S]*id="inspect"/);
  const storage = new Map([
    [
      'clinx-browser-host:' + base,
      JSON.stringify({ id: operation, input: { id: operation, session } }),
    ],
  ]);
  const c = client({ storage });
  c.get('work-section').hidden = true; // The HTML's initial state; this DOM double does not parse markup.
  await boot(c);
  c.requests.at(-1).respond({ error: 'Initial restoration unavailable' }, 503);
  await tick();
  assert.equal(c.get('work-section').hidden, false);
  assert.equal(c.get('retry-read').hidden, false);
  const first = c.get('retry-read').onclick();
  c.requests.at(-1).respond(
    record({
      state: 'completed',
      connected: false,
      request: { input: { id: operation, session, instruction: 'First operation request' } },
      events: [{ method: 'item/agentMessage/delta', text: 'First operation result' }],
    }),
  );
  await first;
  assert.match(c.get('work-progress').textContent, /First operation result/);
  c.get('operation').value = laterOperation;
  c.get('operation').oninput();
  assert.equal(c.get('work-next').hidden, true);
  assert.equal(c.get('work-progress').textContent, '');
  assert.equal(c.get('work-request').textContent, '');
  const changed = c.get('inspect').onclick();
  assert.equal(c.requests.at(-1).path, base + '/api/host-turns/' + laterOperation);
  c.requests.at(-1).respond({ error: 'Second operation unavailable' }, 503);
  await changed;
  assert.equal(c.get('work-progress').textContent, '');
  assert.equal(c.get('work-request').textContent, '');
  assert.equal(c.get('work-next').hidden, true);
  assert.equal(c.get('retry-read').hidden, false);
  assert.equal(
    c.requests.every((item) => item.method === 'GET'),
    true,
  );
});

test('an uncertain new submission clears the prior operation result and offers a read of the retained new operation', async () => {
  const c = client();
  await boot(c);
  render(
    c,
    record({
      state: 'completed',
      connected: false,
      request: { input: { id: operation, session, instruction: 'Old operation request' } },
      events: [{ method: 'item/agentMessage/delta', text: 'Old operation completed result' }],
    }),
  );
  c.get('session').value = session;
  c.get('instruction').value = 'New request that must remain available';
  const preparing = c.get('prepare').onclick();
  const preparation = c.requests.at(-1);
  const prepared = preview(preparation.body);
  prepared.input.id = laterOperation;
  preparation.respond(prepared);
  await preparing;
  const sending = c.get('send').onclick();
  assert.equal(c.get('work-section').hidden, false);
  assert.equal(c.get('work-progress').textContent, '');
  assert.equal(c.get('work-request').textContent, '');
  assert.equal(c.get('work-next').hidden, true);
  c.requests.at(-1).respond({ error: 'Submission response lost' }, 503);
  await sending;
  assert.equal(c.get('operation').value, laterOperation);
  assert.equal(c.get('instruction').value, 'New request that must remain available');
  assert.match(c.get('status').textContent, /unconfirmed/i);
  assert.equal(c.get('work-progress').textContent, '');
  assert.equal(c.get('work-request').textContent, '');
  assert.equal(c.get('work-next').hidden, true);
  assert.equal(c.get('retry-read').hidden, false);
  const recovering = c.get('retry-read').onclick();
  assert.equal(c.requests.at(-1).path, base + '/api/host-turns/' + laterOperation);
  assert.equal(c.requests.at(-1).method, 'GET');
  c.requests.at(-1).respond(
    record({
      request: { input: prepared.input },
      connected: false,
      state: 'unknown',
    }),
  );
  await recovering;
  assert.equal(
    c.requests.filter((item) => item.method === 'POST' && item.path === base + '/api/host-turns')
      .length,
    1,
  );
});

test('reopening a completed operation restores archived messages and patches without resubmitting or duplicating live messages', async () => {
  const storage = new Map([
    [
      'clinx-browser-host:' + base,
      JSON.stringify({ id: operation, input: { id: operation, session } }),
    ],
  ]);
  const c = client({ storage });
  await boot(c);
  const retained = output();
  c.requests.at(-1).respond(
    record({
      state: 'completed',
      connected: false,
      output: retained,
      outputSource: 'archive',
      outputIssue: null,
      events: [{ method: 'item/agentMessage/delta', text: retained.messages[0].text }],
    }),
  );
  await tick();
  assert.equal(c.get('work-output').hidden, false);
  assert.match(c.get('output-summary').textContent, /archiv|saved/i);
  assert.match(c.get('output-messages').textContent, /empty-state behavior.*retry action/);
  assert.match(c.get('output-files').textContent, /src\/empty-state\.ts/);
  assert.ok(c.get('output-files').textContent.includes('-showEmpty();\n+showRetry();'));
  assert.ok(c.get('output-diff').textContent.includes(retained.diff.text));
  assert.equal(c.get('work-progress').hidden, true);
  assert.equal(
    c.requests.every((request) => request.method === 'GET'),
    true,
  );
});

test('a completed native turn retains failed and declined file-change statuses rather than presenting successful changes', async () => {
  const c = client();
  await boot(c);
  const changes = ['failed', 'declined'].map((status) => ({
    id: status + '-item',
    status,
    changes: [
      {
        path: 'src/' + status + '.ts',
        kind: 'update',
        movePath: null,
        diff: '-before\n+after',
        truncated: false,
      },
    ],
  }));
  render(
    c,
    record({
      state: 'completed',
      connected: false,
      output: output({ messages: [], fileChanges: changes, diff: null }),
      outputSource: 'archive',
      outputIssue: null,
    }),
  );
  const text = c.get('output-files').textContent;
  assert.match(text, /src\/failed\.ts/);
  assert.match(text, /src\/declined\.ts/);
  // Match status separately from the file path so path names alone cannot satisfy the assertion.
  const labels = text.replaceAll('src/failed.ts', '').replaceAll('src/declined.ts', '');
  assert.match(labels, /failed|unsuccessful/i);
  assert.match(labels, /declined|rejected|not applied/i);
  assert.doesNotMatch(
    outputText(c),
    /successfully (?:applied|changed)|all changes (?:completed|applied)|2 (?:files|changes) (?:applied|completed)/i,
  );
});

test('missing and empty retained output cannot be presented as proof that no files changed', async () => {
  const c = client();
  await boot(c);
  for (const retained of [null, output({ messages: [], fileChanges: [], diff: null })]) {
    render(
      c,
      record({
        state: 'completed',
        connected: false,
        output: retained,
        outputSource: retained ? 'archive' : 'unavailable',
        outputIssue: null,
      }),
    );
    assert.equal(c.get('output-empty').hidden, false);
    assert.match(
      c.get('output-empty').textContent,
      /not retained|no (?:retained|completed|reviewable)|unavailable|unknown/i,
    );
    assert.match(
      c.get('output-empty').textContent,
      /not.*(?:mean|evidence|establish|prove)|unknown|unavailable/i,
    );
    assert.doesNotMatch(
      outputText(c),
      /no files (?:were )?changed|no changes (?:were )?(?:made|needed)|unchanged workspace/i,
    );
    assert.equal(c.get('output-messages').textContent, '');
    assert.equal(c.get('output-files').textContent, '');
  }
});

test('native messages, file names and patches remain literal text without active markup or links', async () => {
  const c = client();
  await boot(c);
  const payload =
    '<img src=x onerror="alert(1)"><a href="javascript:alert(1)">open</a> https://example.invalid/';
  render(
    c,
    record({
      state: 'completed',
      connected: false,
      output: output({
        messages: [
          { id: 'literal-message', text: payload, phase: 'final_answer', truncated: false },
        ],
        fileChanges: [
          {
            id: 'literal-file',
            status: 'completed',
            changes: [
              {
                path: payload,
                kind: 'update',
                movePath: payload,
                diff: payload,
                truncated: false,
              },
            ],
          },
        ],
        diff: { text: payload, truncated: false },
      }),
      outputSource: 'archive',
      outputIssue: null,
    }),
  );
  for (const id of ['output-messages', 'output-files', 'output-diff']) {
    assert.ok(c.get(id).textContent.includes(payload), id);
    assert.equal(c.get(id).querySelectorAll('a,img,script,iframe').length, 0, id);
  }
});

test('unreadable output and a failed operation read remove prior output instead of leaving it as the current result', async () => {
  const c = client();
  await boot(c);
  const archived = record({
    state: 'completed',
    connected: false,
    output: output(),
    outputSource: 'archive',
    outputIssue: null,
  });
  render(c, archived);
  assert.match(outputText(c), /showRetry/);
  render(
    c,
    record({
      state: 'completed',
      connected: false,
      output: output(),
      outputSource: 'unavailable',
      outputIssue: 'Archived output identity could not be verified.',
    }),
  );
  assert.doesNotMatch(outputText(c), /showRetry|empty-state behavior/);
  assert.equal(c.get('output-issue').hidden, false);
  assert.match(c.get('output-issue').textContent, /identity could not be verified/);
  render(c, archived);
  const failed = c.get('inspect').onclick();
  c.requests.at(-1).respond({ error: 'Operation read unavailable' }, 503);
  await failed;
  assert.doesNotMatch(outputText(c), /showRetry|empty-state behavior/);
  assert.match(
    outputText(c) + c.get('status').textContent + c.get('message').textContent,
    /unavailable|unable to read|read.*fail|unconfirmed/i,
  );
  assert.equal(
    c.requests.filter(
      (request) => request.method === 'POST' && request.path !== base + '/api/host-turns/sessions',
    ).length,
    0,
  );
});

test('choosing another operation clears the previous output before reading the next operation', async () => {
  const c = client();
  await boot(c);
  render(
    c,
    record({
      state: 'completed',
      connected: false,
      output: output(),
      outputSource: 'archive',
      outputIssue: null,
    }),
  );
  c.get('operation').value = laterOperation;
  c.get('operation').oninput();
  assert.doesNotMatch(outputText(c), /showRetry|empty-state behavior/);
  const reading = c.get('inspect').onclick();
  assert.equal(c.requests.at(-1).path, base + '/api/host-turns/' + laterOperation);
  assert.doesNotMatch(outputText(c), /showRetry|empty-state behavior/);
  c.requests.at(-1).respond(
    record({
      request: { input: { id: laterOperation, session } },
      state: 'completed',
      connected: false,
      output: output({
        id: laterOperation,
        messages: [
          {
            id: 'second-answer',
            text: 'Second operation retained result.',
            phase: 'final_answer',
            truncated: false,
          },
        ],
        fileChanges: [],
        diff: null,
      }),
      outputSource: 'archive',
      outputIssue: null,
    }),
  );
  await reading;
  assert.match(outputText(c), /Second operation retained result/);
  assert.doesNotMatch(outputText(c), /showRetry|empty-state behavior/);
});

test('polling keeps an expanded patch and its scroll position while preserving expansion when other output grows', async () => {
  const c = client();
  await boot(c);
  const retained = output();
  const current = record({ output: retained, outputSource: 'live', outputIssue: null });
  render(c, current);
  const patch = outputDisclosure(c, 'showRetry');
  assert.ok(patch, 'A file patch must be available through a disclosure');
  patch.open = true;
  patch.scrollTop = 73;
  c.get('output-files').scrollTop = 120;
  c.scrollCalls.length = 0;
  render(c, JSON.parse(JSON.stringify(current)));
  const samePatch = outputDisclosure(c, 'showRetry');
  assert.equal(samePatch, patch, 'Unchanged output must not replace the inspected patch node');
  assert.equal(samePatch.open, true);
  assert.equal(samePatch.scrollTop, 73);
  assert.equal(c.get('output-files').scrollTop, 120);
  assert.equal(c.scrollCalls.length, 0, 'A status poll must not force the user to scroll');
  const extended = output({
    messages: [
      ...retained.messages,
      { id: 'answer-2', text: 'Additional result context.', phase: 'commentary', truncated: false },
    ],
  });
  render(c, record({ output: extended, outputSource: 'live', outputIssue: null }));
  assert.equal(outputDisclosure(c, 'showRetry').open, true);
  assert.match(c.get('work-latest-text').textContent, /Additional result context/);
  assert.equal(c.scrollCalls.length, 0);
});

test('preceding-work link reads the selected record in place and can return without losing a followup draft', async () => {
  const c = client();
  await boot(c);
  render(
    c,
    record({
      request: { input: { id: laterOperation, session } },
      state: 'completed',
      connected: false,
    }),
  );
  c.run('previousOperation=' + JSON.stringify(operation) + ';followupControls()');
  c.get('followup-instruction').value = 'Keep this unsent followup on the later operation';
  let prevented = false;
  const reading = c.get('previous-operation').onclick({
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.equal(c.requests.at(-1).method, 'GET');
  assert.equal(c.requests.at(-1).path, base + '/api/host-turns/' + operation);
  c.requests.at(-1).respond(record({ state: 'completed', connected: false }));
  await reading;
  assert.equal(c.run('operation'), operation);
  assert.equal(c.get('previous-operation').hidden, true);
  assert.equal(c.get('return-operation').hidden, false);
  const returning = c.get('return-operation').onclick({ preventDefault() {} });
  c.requests.at(-1).respond(
    record({
      request: { input: { id: laterOperation, session } },
      state: 'completed',
      connected: false,
    }),
  );
  await returning;
  assert.equal(c.run('operation'), laterOperation);
  assert.equal(
    c.get('followup-instruction').value,
    'Keep this unsent followup on the later operation',
  );
  assert.equal(c.get('previous-operation').hidden, false);
  assert.equal(
    c.requests.filter(
      (request) => request.method === 'POST' && request.path !== base + '/api/host-turns/sessions',
    ).length,
    0,
  );
});

test('a clean browser restores the explicit predecessor from the operation archive', async () => {
  const c = client();
  await boot(c);
  const original = completedWork({
    id: laterOperation,
    previous: { id: operation, digest: 'a'.repeat(64) },
  });
  render(c, original);
  assert.equal(c.get('previous-operation').hidden, false);
  assert.equal(c.get('previous-operation').href, base + '/agent#operation=' + operation);
  assert.equal(
    c.requests.filter((r) => r.method === 'POST' && r.path !== base + '/api/host-turns/sessions')
      .length,
    0,
  );
  render(c, {
    ...original,
    previousOperation: { id: operation, state: null, issue: 'Preceding archive unavailable' },
  });
  assert.equal(c.get('previous-operation').hidden, true);
  assert.equal(c.get('followup-section').hidden, true);
  assert.match(c.get('error').textContent, /archive unavailable/);
  assert.equal(c.get('status').textContent.includes('completed'), true);
  assert.equal(JSON.parse(c.storage.get('clinx-browser-host:' + base)).previous, undefined);
});

test('a changed predecessor digest during reread invalidates continuing without discarding the draft', async () => {
  const c = client();
  await boot(c);
  const original = completedWork();
  render(c, original);
  c.get('followup-instruction').value = 'Please explain the remaining failure';
  const preparing = c.get('followup-prepare').onclick();
  c.requests
    .at(-1)
    .respond({ ...original, continuationBasis: { id: operation, digest: 'b'.repeat(64) } });
  await preparing;
  assert.equal(c.get('followup-instruction').value, 'Please explain the remaining failure');
  assert.equal(c.get('send').disabled, true);
  assert.match(c.get('message').textContent, /changed/);
  assert.ok(
    c.requests.every((r) => r.method === 'GET' || r.path === base + '/api/host-turns/sessions'),
  );
});

test('followup draft survives a page reload for the exact operation without preparing work', async () => {
  const c = client();
  await boot(c);
  const original = completedWork();
  render(c, original);
  c.get('followup-instruction').value = '<script>literal</script> Explain this failure';
  c.get('followup-instruction').oninput();
  const restored = client({ storage: c.storage });
  await boot(restored);
  restored.requests.at(-1).respond(original);
  await tick();
  assert.equal(
    restored.get('followup-instruction').value,
    '<script>literal</script> Explain this failure',
  );
  assert.equal(restored.get('send').disabled, true);
  assert.ok(restored.requests.every((r) => r.method === 'GET'));
  render(restored, completedWork({ id: laterOperation }));
  assert.equal(restored.get('followup-instruction').value, '');
  render(restored, original);
  assert.equal(
    restored.get('followup-instruction').value,
    '<script>literal</script> Explain this failure',
  );
  assert.match(restored.get('text-draft-status').textContent, /Draft restored/);
});

test('a lost followup submission keeps its child identity across reload and cannot be prepared again from the origin', async () => {
  const c = client();
  await boot(c);
  const original = completedWork();
  render(c, original);
  c.get('followup-instruction').value = 'Continue once';
  c.get('followup-instruction').oninput();
  const prepared = await prepareFollowup(c, original);
  const sent = c.get('send').onclick();
  c.requests.at(-1).respond({ error: 'Lost response' }, 503);
  await sent;
  const reopened = client({ storage: c.storage, hash: 'operation=' + operation });
  await boot(reopened);
  reopened.requests.at(-1).respond(original);
  await tick();
  assert.equal(reopened.get('followup-instruction').value, 'Continue once');
  assert.equal(reopened.get('followup-prepare').disabled, true);
  assert.equal(
    reopened.get('draft-pending-work').href,
    base + '/agent#operation=' + prepared.input.id,
  );
  const count = reopened.requests.length;
  await reopened.get('followup-prepare').onclick();
  assert.equal(reopened.requests.length, count);
  reopened.get('followup-instruction').value =
    'Additional text must not remove the pending identity';
  reopened.get('followup-instruction').oninput();
  const raw = [...reopened.storage.entries()].find(
    ([key]) => key.includes('clinx-text-draft:host:') && key.endsWith(operation),
  )[1];
  assert.equal(JSON.parse(raw).pending, laterOperation);
});

test('initial text restores without selected permissions or a prepared request; a successful send removes it', async () => {
  const c = client();
  await boot(c);
  c.get('instruction').value = 'Describe the affected interfaces';
  c.get('instruction').oninput();
  const restored = client({ storage: c.storage });
  await boot(restored);
  assert.equal(restored.get('instruction').value, 'Describe the affected interfaces');
  assert.equal(restored.get('send').disabled, true);
  assert.equal(restored.get('session').value, '');
  assert.equal(restored.get('allow-load').checked, false);
  restored.get('session').value = session;
  const preparing = restored.get('prepare').onclick();
  const request = restored.requests.at(-1);
  const prepared = preview(request.body);
  request.respond(prepared);
  await preparing;
  const sent = restored.get('send').onclick();
  restored.requests.at(-1).respond(record({ request: { input: prepared.input } }));
  await sent;
  assert.equal(restored.get('instruction').value, '');
  assert.equal(
    [...restored.storage.keys()].some(
      (key) => key.startsWith('clinx-text-draft:host:') && key.endsWith(':initial'),
    ),
    false,
  );
});

test('acknowledged initial sends fold the cleared composer once and later polling preserves manual expansion', async () => {
  for (const instruction of ['', 'Inspect the selected source records']) {
    const c = client();
    await boot(c);
    c.get('instruction').value = instruction;
    c.get('instruction').oninput();
    c.get('session').value = session;
    const preparing = c.get('prepare').onclick(),
      previewRequest = c.requests.at(-1);
    previewRequest.respond(preview(previewRequest.body));
    await preparing;
    const sending = c.get('send').onclick(),
      submitted = c.requests.at(-1),
      acknowledged = record({ request: { input: submitted.body } });
    assert.equal(c.get('compose-section').open, true, 'Pending submissions stay inspectable');
    submitted.respond(acknowledged);
    await sending;
    assert.equal(c.get('instruction').value, '');
    assert.equal(c.run('initialPending'), undefined);
    assert.equal(c.get('compose-section').open, false);
    assert.equal(c.get('work-section').hidden, false);
    c.get('compose-section').open = true;
    render(c, acknowledged);
    render(c, {
      ...acknowledged,
      connected: false,
      state: 'completed',
      result: { id: operation, state: 'completed' },
    });
    assert.equal(c.get('compose-section').open, true, 'Polls do not seize manual expansion');
    assert.equal(
      c.requests.filter(
        (request) => request.path === base + '/api/host-turns' && request.method === 'POST',
      ).length,
      1,
    );
  }
});

test('acknowledgement and later completion preserve new initial text even when its draft recovery write failed', async () => {
  for (const retained of [true, false]) {
    const c = client();
    await boot(c);
    c.get('instruction').value = 'The submitted request';
    c.get('instruction').oninput();
    c.get('session').value = session;
    const preparing = c.get('prepare').onclick(),
      previewRequest = c.requests.at(-1);
    previewRequest.respond(preview(previewRequest.body));
    await preparing;
    const sending = c.get('send').onclick(),
      submitted = c.requests.at(-1),
      acknowledged = record({ request: { input: submitted.body } }),
      originalSet = c.storage.set;
    if (!retained)
      c.storage.set = function (key, value) {
        if (key.startsWith('clinx-text-draft:host:')) throw Error('Draft storage unavailable');
        return originalSet.call(this, key, value);
      };
    c.get('instruction').value = 'A later unsent correction';
    c.get('instruction').oninput();
    c.storage.set = originalSet;
    submitted.respond(acknowledged);
    await sending;
    assert.equal(c.get('instruction').value, 'A later unsent correction');
    assert.equal(c.get('compose-section').open, true);
    render(c, {
      ...acknowledged,
      connected: false,
      state: 'completed',
      result: { id: operation, state: 'completed' },
    });
    assert.equal(c.get('instruction').value, 'A later unsent correction');
    assert.equal(c.get('compose-section').open, true);
    assert.equal(c.run('initialPending'), undefined);
    assert.equal(c.get('send').disabled, true);
    assert.equal(
      c.requests.filter(
        (request) => request.path === base + '/api/host-turns' && request.method === 'POST',
      ).length,
      1,
    );
  }
});

for (const recovered of [false, true])
  test(`an unconfirmed initial submission retains its composer until exact ${recovered ? 'native history' : 'original terminal'} recovery clears the submitted draft once`, async () => {
    const c = client();
    await boot(c);
    c.get('instruction').value = 'Inspect once and retain its evidence';
    c.get('instruction').oninput();
    c.get('session').value = session;
    const preparing = c.get('prepare').onclick(),
      previewRequest = c.requests.at(-1);
    previewRequest.respond(preview(previewRequest.body));
    await preparing;
    const sending = c.get('send').onclick(),
      submitted = c.requests.at(-1);
    submitted.reject(Error('Response lost'));
    await sending;
    assert.equal(c.get('compose-section').open, true);
    assert.equal(c.run('initialPending'), operation);
    c.get('operation').value = operation;
    const inspecting = c.run('inspect()');
    c.requests
      .at(-1)
      .respond(record({ request: { input: submitted.body }, state: 'unknown', connected: false }));
    await inspecting;
    assert.equal(c.get('compose-section').open, true);
    assert.equal(c.get('instruction').value, submitted.body.instruction);
    assert.equal(c.run('initialPending'), operation);
    const terminal = record({
        request: { taskId: 'change', cwd: '/fixture', input: submitted.body },
        requestDigest: 'a'.repeat(64),
        state: 'completed',
        connected: false,
        result: { id: operation, state: recovered ? 'unknown' : 'completed' },
        ...(recovered
          ? {
              nativeRecovery: {
                id: operation,
                taskId: 'change',
                requestDigest: 'a'.repeat(64),
                ackDigest: 'b'.repeat(64),
                cwd: '/fixture',
                threadId: session,
                turnId: 'turn-1',
                state: 'completed',
                errorPresent: false,
                observedAt: '2026-10-30T06:00:00.000Z',
              },
            }
          : {}),
      }),
      recovering = c.run('inspect()');
    c.requests.at(-1).respond(terminal);
    await recovering;
    assert.equal(c.get('compose-section').open, false);
    assert.equal(c.get('instruction').value, '');
    assert.equal(c.run('initialPending'), undefined);
    c.get('compose-section').open = true;
    render(c, terminal);
    assert.equal(c.get('compose-section').open, true);
    assert.equal(
      c.requests.filter(
        (request) => request.path === base + '/api/host-turns' && request.method === 'POST',
      ).length,
      1,
    );
  });

test('an HTTP success with unknown operation state preserves the submission draft and cannot prepare or resend it', async () => {
  const c = client();
  await boot(c);
  c.get('instruction').value = 'Inspect these sources once';
  c.get('instruction').oninput();
  c.get('session').value = session;
  const preparing = c.get('prepare').onclick(),
    previewRequest = c.requests.at(-1);
  previewRequest.respond(preview(previewRequest.body));
  await preparing;
  const sending = c.get('send').onclick(),
    submitted = c.requests.at(-1);
  submitted.respond(
    record({ request: { input: submitted.body }, state: 'unknown', connected: false }),
  );
  await sending;
  assert.equal(c.get('compose-section').open, true);
  assert.equal(c.get('instruction').value, submitted.body.instruction);
  assert.equal(c.run('initialPending'), operation);
  assert.equal(c.get('prepare').disabled, true);
  assert.equal(c.get('initial-pending-work').hidden, false);
  assert.match(c.get('message').textContent, /Submission remains unconfirmed/);
  const retained = JSON.parse(c.storage.get('clinx-text-draft:host:fixture:' + base + ':initial'));
  assert.equal(retained.text, submitted.body.instruction);
  assert.equal(retained.pending, operation);
  const before = c.requests.length;
  await c.get('prepare').onclick();
  await c.get('send').onclick();
  assert.equal(c.requests.length, before);
});

test('invalid stored followup text is not applied or overwritten and explicit recovery clearing preserves current text', async () => {
  const c = client();
  await boot(c);
  const original = completedWork();
  render(c, original);
  c.get('followup-instruction').value = 'Original';
  c.get('followup-instruction').oninput();
  const key = [...c.storage.keys()].find((key) => key.startsWith('clinx-text-draft:host:'));
  c.storage.set(key, '{bad');
  const restored = client({ storage: c.storage });
  await boot(restored);
  restored.requests.at(-1).respond(original);
  await tick();
  assert.equal(restored.get('followup-instruction').value, '');
  assert.match(restored.get('text-draft-status').textContent, /invalid/);
  restored.get('followup-instruction').value = 'Keep this replacement';
  restored.get('followup-instruction').oninput();
  assert.equal(restored.storage.get(key), '{bad');
  restored.get('text-draft-reset').onclick();
  assert.equal(restored.storage.has(key), false);
  assert.equal(restored.get('followup-instruction').value, 'Keep this replacement');
  restored.get('followup-instruction').oninput();
  assert.equal(JSON.parse(restored.storage.get(key)).text, 'Keep this replacement');
});

test('inspecting a known submitted child clears its pending marker and preserves later draft edits', async () => {
  for (const edited of [false, true]) {
    const c = client();
    await boot(c);
    const original = completedWork();
    render(c, original);
    c.get('followup-instruction').value = 'Sent request';
    c.get('followup-instruction').oninput();
    const prepared = await prepareFollowup(c, original);
    const sent = c.get('send').onclick();
    c.requests.at(-1).respond({ error: 'Lost response' }, 503);
    await sent;
    render(c, original);
    if (edited) {
      c.get('followup-instruction').value = 'Later unsent edit';
      c.get('followup-instruction').oninput();
    }
    const child = record({
      request: { input: prepared.input },
      state: 'completed',
      connected: false,
      result: { id: laterOperation, state: 'completed' },
    });
    render(c, child);
    render(c, original);
    assert.equal(c.get('followup-prepare').disabled, false);
    assert.equal(c.get('draft-pending-work').hidden, true);
    assert.equal(c.get('followup-instruction').value, edited ? 'Later unsent edit' : '');
    const raw = [...c.storage.entries()].find(
      ([key]) => key.startsWith('clinx-text-draft:host:') && key.endsWith(operation),
    )?.[1];
    assert.equal(raw ? JSON.parse(raw).pending : null, null);
  }
});

test('version preview and restored operation distinguish current preview from recorded checkout', async () => {
  const c = client();
  await boot(c);
  const checkout = { state: 'observed', branch: 'feature/<literal>', commit: 'a'.repeat(40) };
  c.run('showPolicy(' + JSON.stringify(preview({}).native) + ',' + JSON.stringify(checkout) + ')');
  assert.match(c.get('policy-summary').textContent, /feature\/<literal>/);
  assert.match(c.get('policy-summary').textContent, /Uncommitted files/);
  assert.match(c.get('policy-summary').textContent, /Write in the workspace/);
  assert.doesNotMatch(c.get('policy-summary').textContent, /workspace-write/);
  assert.match(c.get('policy').textContent, /workspace-write/);
  render(c, record({ request: { input: { id: operation, session, locale: 'en' }, checkout } }));
  assert.match(c.get('work-checkout').textContent, /recorded before sending: feature/);
  render(c, record());
  assert.match(c.get('work-checkout').textContent, /no recorded code version/);
  c.run('showPolicy(' + JSON.stringify(preview({}).native) + ',{state:"unavailable"})');
  assert.match(c.get('policy-summary').textContent, /Code version unavailable/);
  assert.doesNotMatch(c.get('policy-summary').textContent, /feature/);
});

test('a durable not-started followup retains original text and releases its pending marker', async () => {
  const c = client();
  await boot(c);
  const original = completedWork();
  render(c, original);
  c.get('followup-instruction').value = 'Keep my request';
  c.get('followup-instruction').oninput();
  const prepared = await prepareFollowup(c, original);
  const sending = c.get('send').onclick();
  c.requests.at(-1).respond(
    record({
      request: { input: prepared.input },
      state: 'not-started',
      connected: false,
      result: { id: laterOperation, state: 'not-started', error: 'Checkout changed' },
    }),
  );
  await sending;
  assert.match(c.get('message').textContent, /No work was sent/);
  render(c, original);
  assert.equal(c.get('followup-instruction').value, 'Keep my request');
  assert.equal(c.get('followup-prepare').disabled, false);
  assert.equal(c.get('draft-pending-work').hidden, true);
});

test('a verified refusal restores its request in one recovery form and prepares current context without sending', async () => {
  const c = client();
  await boot(c);
  const input = {
    id: operation,
    session,
    locale: 'en',
    instruction: 'Preserve this exact request',
    source: 'web',
    scenario: 'checkout',
    focus: 'verify',
    feedback: 'reported',
  };
  const stopped = record({
    request: { input },
    state: 'not-started',
    connected: false,
    result: { id: operation, state: 'not-started', turn: null, error: 'Context changed' },
  });
  render(c, stopped);
  assert.equal(c.get('followup-instruction').value, input.instruction);
  assert.equal(c.get('followup-label').textContent, 'Review your request and prepare again');
  assert.equal(c.get('followup-prepare').textContent, 'Prepare this request again');
  assert.equal(c.get('compose-section').open, false);
  assert.equal(c.get('work-output').hidden, true);
  const prepared = await prepareFollowup(c, stopped);
  for (const key of ['instruction', 'source', 'scenario', 'focus', 'feedback'])
    assert.equal(prepared.input[key], input[key]);
  assert.deepEqual(prepared.input.previous, stopped.continuationBasis);
  assert.equal(c.get('send').disabled, false);
  assert.ok(c.requests.every((r) => r.path !== base + '/api/host-turns' || r.method === 'GET'));
  c.get('followup-instruction').value = 'Later correction';
  c.get('followup-instruction').oninput();
  render(c, stopped);
  assert.equal(c.get('followup-instruction').value, 'Later correction');
});
test('a refused request without additional text can prepare again without inventing an instruction', async () => {
  const c = client();
  await boot(c);
  const stopped = record({
    state: 'not-started',
    connected: false,
    result: { id: operation, state: 'not-started', turn: null },
  });
  render(c, stopped);
  assert.equal(c.get('followup-instruction').value, '');
  const prepared = await prepareFollowup(c, stopped);
  assert.equal(Object.hasOwn(prepared.input, 'instruction'), false);
  assert.equal(c.get('send').disabled, false);
  assert.ok(!c.requests.some((r) => r.path === base + '/api/host-turns' && r.method === 'POST'));
});
test('an unknown or corrupt record does not acquire an unsent-request recovery shortcut', async () => {
  const c = client();
  await boot(c);
  for (const overrides of [
    { state: 'unknown' },
    { continuationIssue: 'changed archive' },
    { outputIssue: 'unreadable archive' },
    { previousOperation: { id: laterOperation, issue: 'changed parent' } },
  ]) {
    const stopped = record({
      request: { input: { id: operation, session, locale: 'en', instruction: 'Do not replay' } },
      state: 'not-started',
      connected: false,
      result: { id: operation, state: 'not-started', turn: null },
      ...overrides,
    });
    render(c, stopped);
    assert.equal(c.get('followup-section').hidden, true);
    const before = c.requests.length;
    await c.get('followup-prepare').onclick();
    assert.equal(c.requests.length, before);
  }
});

test('an expired browser preview never creates a pending submission or sends a request', async () => {
  const c = client();
  await boot(c);
  const original = completedWork();
  render(c, original);
  c.get('followup-instruction').value = 'Keep expired draft';
  c.get('followup-instruction').oninput();
  await prepareFollowup(c, original);
  c.run('preview.expiresAt="2000-01-01T00:00:00Z"');
  const before = c.requests.length;
  await c.get('send').onclick();
  assert.equal(c.requests.length, before);
  assert.equal(c.get('send').disabled, true);
  assert.match(c.get('message').textContent, /expired/);
  assert.equal(c.get('followup-instruction').value, 'Keep expired draft');
  const raw = [...c.storage.entries()].find(
    ([key]) => key.startsWith('clinx-text-draft:host:') && key.endsWith(operation),
  )[1];
  assert.equal(JSON.parse(raw).pending, null);
});

test('verified refusals explain their stage and keep raw errors in a disclosure', async () => {
  const c = client();
  await boot(c);
  const stopped = record({
    state: 'not-started',
    connected: false,
    error: 'Original <error> details',
    result: { id: operation, state: 'not-started', turn: null, refusal: 'context' },
  });
  render(c, stopped);
  assert.match(c.get('refusal-reason').textContent, /requirement or its context changed/);
  assert.equal(c.get('refusal-reason').hidden, false);
  assert.equal(c.get('error-details').hidden, false);
  assert.equal(c.get('error-details').open, false);
  assert.equal(c.get('error').textContent, 'Original <error> details');
  render(
    c,
    record({
      state: 'unknown',
      error: 'Inspect native history',
      result: { id: operation, state: 'unknown', turn: null },
    }),
  );
  assert.equal(c.get('refusal-reason').hidden, true);
  assert.equal(c.get('error-details').open, true);
  assert.equal(c.get('followup-section').hidden, true);
});

test('recorded diff line numbers distinguish context, additions, deletions and separate hunks', () => {
  const patch =
    '--- a/app.ts\n+++ b/app.ts\n@@ -2,2 +2,3 @@ function\n unchanged\n-before\n+after\n+extra\n@@ -9 +10 @@\n-old\n+new\n\\ No newline at end of file\n';
  const result = parseRecordedPatch(patch);
  assert.equal(result.hunks, 2);
  assert.equal(result.incompleteHunks, 0);
  assert.deepEqual(
    result.rows
      .filter((row) => row.kind !== 'meta')
      .map((row) => [row.kind, row.before, row.after]),
    [
      ['context', 2, 2],
      ['remove', 3, null],
      ['add', null, 3],
      ['add', null, 4],
      ['remove', 9, null],
      ['add', null, 10],
    ],
  );
  assert.equal(parseRecordedPatch('@@ -0,0 +1,2 @@\n+first\n+second').rows[1].after, 1);
  assert.equal(parseRecordedPatch('@@ -1,2 +0,0 @@\n-first\n-second').rows[2].before, 2);
});

test('malformed or incomplete hunks do not fabricate line numbers or read external content', () => {
  for (const patch of [
    '@@ -2,2 +2,2 @@\n-before\n+after',
    '@@ -1 +1 @@\n-before\n+after\n+unexpected',
    '@@ -9007199254740992 +1 @@\n-before\n+after',
    '@@ -0 +1 @@\n-before\n+after',
  ]) {
    const parsed = parseRecordedPatch(patch);
    assert.equal(parsed.incompleteHunks, 1);
    assert.ok(parsed.rows.every((row) => row.before === null && row.after === null));
  }
  const raw = parseRecordedPatch('diff --git a/../../secret b/../../secret\nBinary files differ\n');
  assert.equal(raw.hunks, 0);
  assert.equal(raw.rows[0].text, 'diff --git a/../../secret b/../../secret');
  const unnumbered = parseRecordedPatch('-before\n+after');
  assert.equal(unnumbered.hunks, 0);
  assert.ok(unnumbered.rows.every((row) => row.before === null && row.after === null));
});

test('large diff rendering is bounded and incomplete displayed hunks lose inferred numbering', () => {
  const patch =
    '@@ -0,0 +1,1000 @@\n' + Array.from({ length: 1000 }, (_, i) => '+line ' + i).join('\n');
  const parsed = parseRecordedPatch(patch);
  assert.equal(parsed.rows.length, 800);
  assert.equal(parsed.omittedLines, 201);
  assert.equal(parsed.incompleteHunks, 1);
  assert.ok(parsed.rows.every((row) => row.before === null && row.after === null));
});

test('patch tables are built on demand, keep literal text, and retain raw patch access', async () => {
  const c = client();
  await boot(c);
  const retained = output();
  retained.fileChanges[0].changes[0].diff = '@@ -1 +1 @@\n-before\n+<img src=x onerror=bad>';
  retained.diff = null;
  render(c, record({ output: retained, outputSource: 'archive', outputIssue: null }));
  assert.equal(c.get('output-files').querySelectorAll('table').length, 0);
  const box = c.get('output-files').children[0];
  box.open = true;
  box.listeners.get('toggle')();
  assert.equal(box.querySelectorAll('table').length, 1);
  assert.equal(box.querySelectorAll('img,a,script').length, 0);
  assert.ok(box.textContent.includes('+<img src=x onerror=bad>'));
  assert.ok(
    box
      .querySelectorAll('pre')
      .some((node) => node.textContent === retained.fileChanges[0].changes[0].diff),
  );
  const before = box.querySelectorAll('table')[0];
  render(c, record({ output: retained, outputSource: 'archive', outputIssue: null }));
  assert.equal(box.querySelectorAll('table')[0], before);
  retained.fileChanges[0].changes[0].diff = '@@ -1,2 +1,2 @@\n-before\n+changed';
  render(c, record({ output: retained, outputSource: 'archive', outputIssue: null }));
  assert.notEqual(box.querySelectorAll('table')[0], before);
  assert.match(box.textContent, /incomplete hunks have no line numbers/);
  assert.ok(!box.textContent.includes('onerror=bad'));
});

test('file search includes rename destinations and filters statuses without merging repeated paths', async () => {
  const c = client();
  await boot(c);
  const item = {
    path: 'src/old.ts',
    kind: 'update',
    movePath: 'src/new.ts',
    diff: '-old\n+new',
    truncated: false,
  };
  const retained = output({
    fileChanges: [
      { id: 'one', status: 'failed', changes: [item] },
      { id: 'two', status: 'completed', changes: [item] },
    ],
    diff: null,
  });
  render(c, record({ output: retained, outputSource: 'live', outputIssue: null }));
  assert.equal(c.get('output-files').children.length, 2);
  c.get('output-file-search').value = 'NEW.TS';
  c.get('output-file-search').listeners.get('input')();
  assert.match(c.get('output-file-count').textContent, /2 of 2/);
  c.get('output-file-status').value = 'failed';
  c.get('output-file-status').listeners.get('change')();
  assert.equal(c.get('output-files').children.filter((node) => !node.hidden).length, 1);
  assert.equal(
    c.get('output-files').children.find((node) => !node.hidden).dataset.status,
    'failed',
  );
  retained.messages.push({
    id: 'extra',
    text: 'A later message',
    phase: 'commentary',
    truncated: false,
  });
  render(c, record({ output: retained, outputSource: 'live', outputIssue: null }));
  assert.equal(c.get('output-file-status').value, 'failed');
  assert.equal(c.get('output-files').children.filter((node) => !node.hidden).length, 1);
  render(
    c,
    record({ output: retained, outputSource: 'archive', outputIssue: 'Invalid output identity' }),
  );
  assert.equal(c.get('output-file-tools').hidden, true);
  assert.equal(c.get('output-files').children.length, 0);
});

test('work output exposes submitted context version and compares current inputs without treating a match as acceptance', async () => {
  const c = client();
  await boot(c);
  const work = completedWork({ source: 'web', focus: 'verify' });
  work.request.createdAt = '2026-10-14T00:00:00Z';
  work.request.cwd = '/fixture/web';
  work.request.checkout = {
    state: 'observed',
    root: '/fixture/web',
    gitDirectory: '/fixture/.git',
    branch: 'feature/demo',
    commit: 'a'.repeat(40),
  };
  render(c, work);
  assert.match(c.get('output-context-recorded').textContent, /Before submission/);
  assert.match(c.get('output-context-version').textContent, /feature\/demo/);
  const reading = c.get('output-context-check').listeners.get('click')();
  assert.equal(c.requests.at(-1).path, base + '/api/host-turns/' + operation + '/inputs');
  c.requests.at(-1).respond({
    request: work.request,
    baseline: 'before-submission',
    state: 'same',
    directory: 'same',
    currentDirectory: '/fixture/web',
    currentDigest: 'digest',
    issue: null,
    executed: false,
  });
  await reading;
  assert.match(c.get('output-context-status').textContent, /matches/);
  assert.match(c.get('output-context-details').textContent, /fixture\/web/);
  assert.doesNotMatch(c.get('output-context-status').textContent, /accept|pass/i);
  const changed = { ...work.request, input: { ...work.request.input } };
  const rerender = JSON.parse(JSON.stringify(work));
  rerender.request = changed;
  changed.input.expectedDigest = 'changed';
  render(c, rerender);
  assert.match(c.get('output-context-status').textContent, /Not compared|not compared/i);
});

test('context comparison errors clear prior details and late responses from another operation are ignored', async () => {
  const c = client();
  await boot(c);
  const first = completedWork();
  render(c, first);
  const firstRead = c.get('output-context-check').listeners.get('click')();
  const firstRequest = c.requests.at(-1);
  const second = completedWork();
  second.request.input.id = laterOperation;
  second.request.id = laterOperation;
  render(c, second);
  assert.equal(c.get('output-context-details').children.length, 0);
  firstRequest.respond({
    request: first.request,
    baseline: 'before-submission',
    state: 'same',
    directory: 'same',
    currentDirectory: '/old',
    currentDigest: 'old',
    issue: null,
    executed: false,
  });
  await firstRead;
  assert.equal(c.get('output-context-details').children.length, 0);
  const secondRead = c.get('output-context-check').listeners.get('click')();
  c.requests.at(-1).respond({ error: 'comparison unavailable' }, 503);
  await secondRead;
  assert.match(c.get('output-context-status').textContent, /comparison unavailable/);
  assert.equal(c.get('output-context-details').children.length, 0);
});

test('first visit reads existing session metadata without attaching, selecting or starting work', async () => {
  const c = client();
  c.requests[0].respond(capabilities);
  await tick();
  const request = c.requests.at(-1);
  assert.equal(request.path, base + '/api/host-turns/sessions');
  assert.deepEqual(request.body, { host: 'codex' });
  assert.equal(c.get('session-load').disabled, true);
  assert.equal(c.get('session-next').hidden, true);
  request.respond({
    sessions: [
      { id: session, title: 'Existing work', status: 'idle', selectable: true, updatedAt: 100 },
    ],
    nextCursor: null,
  });
  await tick();
  assert.equal(c.get('session-list').querySelectorAll('button').length, 1);
  assert.equal(c.get('session').value, '');
  assert.equal(c.get('source-directory').textContent, '/fixture');
  assert.equal(c.get('source').children[0].textContent, 'Task workspace');
  assert.equal(c.get('source').children[0].title, '/fixture');
  assert.equal(c.get('session-load').disabled, false);
  assert.equal(c.get('session-next').hidden, true);
  assert.equal(c.requests.length, 2);
});

test('session discovery explains status and highlights the latest selectable session', async () => {
  const c = client();
  c.requests[0].respond(capabilities);
  await tick();
  const request = c.requests.at(-1);
  request.respond({
    sessions: [
      { id: session, title: 'Older work', status: 'idle', selectable: true, updatedAt: 100 },
      {
        id: laterOperation,
        title: 'Latest work',
        status: 'notLoaded',
        selectable: true,
        updatedAt: 200,
      },
      {
        id: '44444444-4444-4444-8444-444444444444',
        title: 'Busy work',
        status: 'active',
        selectable: false,
        updatedAt: 300,
      },
    ],
    nextCursor: null,
  });
  await tick();
  const cards = c.get('session-list').children,
    latest = cards[1],
    latestButton = latest.querySelector('button');
  assert.match(latest.textContent, /Recommended/);
  assert.match(latest.textContent, /Needs connection/);
  assert.match(latest.textContent, /Last activity/);
  assert.equal(latestButton.textContent, 'Connect and continue');
  assert.doesNotMatch(cards[0].textContent, /Recommended/);
  assert.match(c.get('session-message').textContent, /marked session was updated most recently/);
});

test('changing projects automatically reads new metadata and ignores late data from the previous project', async () => {
  const c = client();
  c.requests[0].respond(capabilities);
  await tick();
  const old = c.requests.at(-1);
  c.get('source').value = 'web';
  const reading = c.get('source').onchange();
  const current = c.requests.at(-1);
  assert.deepEqual(current.body, { host: 'codex', source: 'web' });
  current.respond({ sessions: [], nextCursor: null });
  await reading;
  old.respond({
    sessions: [
      { id: session, title: 'Wrong project', status: 'idle', selectable: true, updatedAt: 100 },
    ],
    nextCursor: 'old-page',
  });
  await tick();
  assert.equal(c.get('session-list').children.length, 0);
  assert.equal(c.get('session-next').hidden, true);
  assert.equal(c.get('source-directory').textContent, '/fixture/web');
  assert.equal(c.get('session').value, '');
  assert.equal(c.get('session-load').disabled, false);
  assert.ok(c.requests.every((r) => !r.path.endsWith('/preview')));
});

test('a failed automatic session read keeps the request draft and allows a bounded manual retry', async () => {
  const c = client();
  c.get('instruction').value = 'Preserve this instruction';
  c.requests[0].respond(capabilities);
  await tick();
  c.requests.at(-1).respond({ error: 'Connection unavailable' }, 503);
  await tick();
  assert.match(c.get('session-message').textContent, /Refresh to retry/);
  assert.match(c.get('session-message').textContent, /Connection unavailable/);
  assert.equal(c.get('session-load').disabled, false);
  assert.equal(c.get('instruction').value, 'Preserve this instruction');
  const retry = c.get('session-load').onclick();
  const count = c.requests.length;
  await c.get('session-load').onclick();
  assert.equal(c.requests.length, count);
  c.requests.at(-1).respond({ sessions: [], nextCursor: 'next-page' });
  await retry;
  assert.equal(c.get('session-next').hidden, false);
  assert.ok(c.requests.every((r) => !r.path.endsWith('/preview')));
});

test('prepared review shows the exact request and destination; editing invalidates the preview without losing text', async () => {
  const c = client({ hash: 'focus=build&scenario=list-refresh' });
  await boot(c);
  c.get('instruction').value =
    '<script>literal request</script>\nKeep empty states understandable.';
  const reading = c.get('session-load').onclick();
  c.requests.at(-1).respond({
    sessions: [
      {
        id: session,
        title: '<b>Delivery session</b>',
        status: 'idle',
        selectable: true,
        updatedAt: 100,
      },
    ],
    nextCursor: null,
  });
  await reading;
  const preparing = c.get('session-list').querySelector('button').onclick();
  const request = c.requests.at(-1);
  request.respond(preview(request.body));
  await preparing;
  assert.equal(c.get('preview-instruction').textContent, c.get('instruction').value);
  assert.equal(c.get('preview-session').textContent, '<b>Delivery session</b>');
  assert.equal(c.get('preview-session-id').textContent, session);
  assert.equal(c.get('preview-project').textContent, 'Task workspace');
  assert.match(c.get('policy-summary').textContent, /\/fixture/);
  assert.equal(c.get('preview-scope').textContent, 'Implement · Scenario: list-refresh');
  assert.equal(c.get('compose-section').open, false);
  assert.equal(c.get('session-picker').open, false);
  assert.equal(c.get('host-step-review').getAttribute('aria-current'), 'step');
  const count = c.requests.length;
  c.get('preview-edit').onclick();
  assert.equal(c.get('send').disabled, true);
  assert.equal(c.get('preview-section').hidden, true);
  assert.equal(c.get('compose-section').open, true);
  assert.equal(c.get('host-step-request').getAttribute('aria-current'), 'step');
  assert.match(c.get('instruction').value, /Keep empty states/);
  assert.equal(c.requests.length, count);
});

test('editing a follow-up review returns to the same follow-up draft rather than an unrelated new request', async () => {
  const c = client();
  await boot(c);
  const original = record({ state: 'completed', connected: false });
  c.run('render(' + JSON.stringify(original) + ')');
  c.get('instruction').value = 'Unrelated initial draft';
  c.get('followup-instruction').value = 'Review only the latest changes';
  await prepareFollowup(c, original);
  assert.equal(c.get('preview-instruction').textContent, 'Review only the latest changes');
  c.get('preview-edit').onclick();
  assert.equal(c.get('followup-section').hidden, false);
  assert.equal(c.get('followup-instruction').value, 'Review only the latest changes');
  assert.equal(c.get('instruction').value, 'Unrelated initial draft');
  assert.equal(c.get('preview-section').hidden, true);
  assert.equal(c.get('send').disabled, true);
});

test('disabled native work and unavailable scopes never initiate automatic session discovery', async () => {
  for (const [hash, info] of [
    ['', { ...capabilities, enabled: false }],
    [
      '',
      { ...capabilities, scopes: [{ source: null, directory: null, issue: 'Missing directory' }] },
    ],
  ]) {
    const c = client({ hash });
    c.requests[0].respond(info);
    await tick();
    assert.equal(c.requests.length, 1);
    assert.equal(c.get('session').value, '');
  }
});

test('invalid operation links retain their identity and cannot prepare replacement work', async () => {
  for (const hash of [
    'operation=',
    'operation=bad',
    'operation=AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA',
    'operation=' + operation + '&operation=' + operation,
  ]) {
    const c = client({ hash });
    await tick();
    assert.match(c.get('entry-context').textContent, /invalid selection/);
    assert.equal(c.get('prepare').disabled, true);
    assert.equal(c.requests.length, 0);
    c.get('session').value = session;
    await c.run('prepare()');
    assert.equal(c.requests.length, 0, 'An invalid operation must not become a fresh request');
    for (const url of [
      c.historyUrls.at(-1),
      c.get('back').href,
      c.get('connection-settings').href,
    ]) {
      assert.equal(new URLSearchParams(url.split('#')[1]).toString(), hash);
    }
  }
});

test('unconnected AI work keeps the selected delivery and offers the available connection action', async () => {
  for (const allowSetup of [false, true]) {
    const c = client({ hash: 'delivery=prepare&focus=build' });
    c.requests[0].respond({
      ...capabilities,
      enabled: false,
      connection: {
        allowSetup,
        allowLocalStart: false,
        authentication: { state: 'unknown', checkedAt: null },
      },
    });
    await tick();
    assert.equal(c.get('host-view').dataset.connection, 'required');
    assert.equal(c.get('host-connection-needed').hidden, false);
    assert.equal(
      c.get('host-connect').textContent,
      allowSetup ? 'Connect AI' : 'View connection options',
    );
    assert.equal(c.get('host-connect').href, base + '/connections#delivery=prepare&focus=build');
    assert.equal(c.get('prepare').disabled, true);
    assert.equal(
      c.requests.length,
      1,
      'Opening a disconnected requirement must not prepare or send work',
    );
  }
});

test('the current request distinguishes Codex discovery from permission and prioritizes its original connection', async () => {
  for (const [installation, retained, expected] of [
    [
      { state: 'not-found', source: 'path', executable: null },
      false,
      /Set up Codex for this request/,
    ],
    [
      { state: 'found', source: 'path', executable: '/fixture/codex' },
      false,
      /Connect Codex and continue/,
    ],
    [
      { state: 'not-found', source: 'path', executable: null },
      true,
      /Check the original connection/,
    ],
    [
      { state: 'found', source: 'path', executable: '/fixture/codex' },
      true,
      /Check the original connection/,
    ],
  ]) {
    const storage = new Map();
    if (retained)
      storage.set(
        'clinx-host-connection:fixture',
        JSON.stringify({ kind: 'local', id: operation }),
      );
    const c = client({ hash: 'delivery=prepare&focus=build', storage });
    c.requests[0].respond({
      ...capabilities,
      enabled: false,
      task: { ...capabilities.task, objective: 'Keep the selected order filters after refresh' },
      connection: {
        allowSetup: true,
        allowLocalStart: true,
        localInstallation: installation,
        authentication: { state: 'unknown', checkedAt: null },
      },
    });
    await tick();
    assert.match(c.get('host-connect').textContent, expected);
    assert.match(c.get('host-connection-context').textContent, /Keep the selected order filters/);
    assert.equal(c.get('host-connect').href, base + '/connections#delivery=prepare&focus=build');
    assert.equal(c.get('prepare').disabled, true);
    assert.equal(c.requests.length, 1);
    assert.ok(c.requests.every((request) => request.method === 'GET'));
    if (retained)
      assert.equal(JSON.parse(storage.get('clinx-host-connection:fixture')).id, operation);
  }
  assert.match(hostTurnHtml('en'), /<details id="host-alternatives" class="host-alternative">/);
  assert.doesNotMatch(hostTurnHtml('en'), /<details id="host-alternatives"[^>]*\sopen(?:\s|>)/);
});

test('a host without a reported account prompts a check while retaining explicit preparation', async () => {
  const c = client();
  c.requests[0].respond({
    ...capabilities,
    connection: {
      allowSetup: false,
      allowLocalStart: false,
      authentication: { state: 'required', checkedAt: '2026-10-30T00:00:00.000Z' },
    },
  });
  await tick();
  assert.equal(c.get('host-view').dataset.connection, 'enabled');
  assert.equal(c.get('host-connection-needed').hidden, false);
  assert.match(c.get('host-connection-note').textContent, /did not report a usable account/);
  assert.equal(c.get('host-connect').textContent, 'Check AI connection');
  assert.ok(
    c.requests.every(
      (request) => !request.path.includes('/account') && !request.path.includes('/login'),
    ),
  );
  c.get('session').value = session;
  const preparing = c.run('prepare()');
  const request = c.requests.at(-1);
  assert.equal(request.path, base + '/api/host-turns/preview');
  request.respond(preview(request.body));
  await preparing;
  assert.equal(
    c.get('send').disabled,
    false,
    'Authentication observation is not a new authority gate',
  );
});

async function bootCreation(c) {
  c.requests[0].respond({ ...capabilities, allowCreate: true, digest: 'd'.repeat(64) });
  await tick();
  c.requests.at(-1).respond({ sessions: [], nextCursor: null });
  await tick();
}
function creationRecord(request, state = 'created') {
  return {
    state,
    request: { input: request.body, cwd: '/fixture', endpoint: capabilities.endpoint },
    result: { id: request.body.id, state, session },
  };
}
test('new session is explicit and prepares the created session without starting a turn', async () => {
  const c = client();
  await bootCreation(c);
  assert.equal(
    c.requests.some((x) => x.path.endsWith('/host-session-creations')),
    false,
  );
  assert.equal(c.get('session-create').disabled, false);
  const pending = c.get('session-create').onclick();
  await tick();
  const request = c.requests.at(-1);
  assert.equal(request.path, base + '/api/host-session-creations');
  assert.equal(c.get('source').disabled, true);
  assert.equal(c.get('prepare').disabled, true);
  request.respond(creationRecord(request));
  await tick();
  const prepare = c.requests.at(-1);
  assert.equal(prepare.path, base + '/api/host-turns/preview');
  assert.equal(prepare.body.session, session);
  assert.equal(prepare.body.allowLoad, true);
  prepare.respond(preview(prepare.body));
  await pending;
  assert.equal(c.get('send').disabled, false);
  assert.equal(
    c.requests.some((x) => x.method === 'POST' && x.path === base + '/api/host-turns'),
    false,
  );
});
test('lost creation response survives reload and inspection never recreates or starts work', async () => {
  const storage = new Map(),
    c = client({ storage });
  await bootCreation(c);
  const pending = c.get('session-create').onclick();
  await tick();
  const request = c.requests.at(-1);
  request.reject(Error('connection lost'));
  await pending;
  assert.equal(c.get('session-create').hidden, true);
  assert.match(c.get('session-create-status').textContent, /could not be confirmed/);
  const next = client({ storage });
  await bootCreation(next);
  assert.equal(next.get('session-create-inspect').hidden, false);
  const inspection = next.get('session-create-inspect').onclick();
  await tick();
  assert.equal(next.requests.at(-1).method, 'GET');
  next.requests.at(-1).respond(creationRecord(request));
  await inspection;
  assert.equal(next.get('session').value, session);
  assert.equal(next.get('allow-load').checked, false);
  assert.equal(
    next.requests.some(
      (x) => x.path.endsWith('/host-turns/preview') || x.path.endsWith('/host-session-creations'),
    ),
    false,
  );
  assert.equal(next.get('session-create-inspect').hidden, true);
});
test('creation capability is hidden by default and storage failure prevents native mutation', async () => {
  const c = client();
  await boot(c);
  assert.equal(c.get('session-create-area').hidden, true);
  const next = client();
  await bootCreation(next);
  next.run('sessionStorage.setItem=()=>{throw Error("storage unavailable")};');
  const count = next.requests.length;
  await next.get('session-create').onclick();
  assert.equal(next.requests.length, count);
  assert.match(next.get('session-create-status').textContent, /storage is unavailable/);
  assert.equal(next.get('session-create').disabled, true);
  await next.get('session-create').onclick();
  assert.equal(next.requests.length, count);
});

test('late creation for another selected project cannot prepare or overwrite the current selection', async () => {
  const c = client();
  await bootCreation(c);
  const pending = c.get('session-create').onclick();
  await tick();
  const request = c.requests.at(-1);
  c.get('source').value = 'web';
  request.respond(creationRecord(request));
  await pending;
  assert.equal(c.get('session').value, '');
  assert.match(c.get('session-create-status').textContent, /earlier project/);
  assert.equal(
    c.requests.some((x) => x.path.endsWith('/host-turns/preview')),
    false,
  );
});

function notCreated(request) {
  return {
    ...creationRecord(request, 'not-created'),
    result: {
      id: request.body.id,
      state: 'not-created',
      dispatch: 'not-sent',
      session: null,
      error: 'Native initialization disconnected',
    },
  };
}
async function refuseCreation(c) {
  const pending = c.get('session-create').onclick();
  await tick();
  const request = c.requests.at(-1);
  request.respond(notCreated(request));
  await pending;
  return request;
}
test('a confirmed pre-dispatch failure offers one explicit retry with fresh inputs and keeps the work request', async () => {
  const c = client();
  await bootCreation(c);
  c.get('instruction').value = 'Keep the retry and timeout behavior';
  c.get('instruction').oninput();
  const original = await refuseCreation(c);
  assert.equal(c.get('session-create-retry').hidden, false);
  assert.match(c.get('session-create-status').textContent, /No session was created/);
  assert.equal(c.get('session-create-error').textContent, 'Native initialization disconnected');
  assert.equal(c.get('session-create-details').hidden, false);
  const retry = c.get('session-create-retry').onclick();
  await tick();
  const info = c.requests.at(-1);
  assert.equal(info.path, base + '/api/host-turns');
  assert.equal(info.method, 'GET');
  await c.get('session-create-retry').onclick();
  assert.equal(c.requests.at(-1), info);
  info.respond({ ...capabilities, allowCreate: true, digest: 'e'.repeat(64) });
  await tick();
  const next = c.requests.at(-1);
  assert.equal(next.path, original.path);
  assert.notEqual(next.body.id, original.body.id);
  assert.equal(next.body.expectedDigest, 'e'.repeat(64));
  next.respond(creationRecord(next));
  await tick();
  const prepared = c.requests.at(-1);
  assert.equal(prepared.path, base + '/api/host-turns/preview');
  assert.equal(prepared.body.instruction, 'Keep the retry and timeout behavior');
  prepared.respond(preview(prepared.body));
  await retry;
  assert.equal(c.get('send').disabled, false);
});
test('reload requires rereading a failed creation before offering retry and never retries on its own', async () => {
  const storage = new Map(),
    c = client({ storage });
  await bootCreation(c);
  const request = await refuseCreation(c);
  const restored = client({ storage });
  await bootCreation(restored);
  assert.equal(restored.get('session-create-retry').hidden, true);
  const inspecting = restored.get('session-create-inspect').onclick();
  await tick();
  assert.equal(restored.requests.at(-1).method, 'GET');
  restored.requests.at(-1).respond(notCreated(request));
  await inspecting;
  assert.equal(restored.get('session-create-retry').hidden, false);
  assert.equal(
    restored.requests.some((x) => x.path.endsWith('/host-session-creations')),
    false,
  );
});
test('unknown or malformed creation cannot offer retry, but finding existing sessions stays read-only', async () => {
  for (const kind of ['unknown', 'malformed']) {
    const c = client();
    await bootCreation(c);
    const pending = c.get('session-create').onclick();
    await tick();
    const request = c.requests.at(-1),
      record = kind === 'unknown' ? creationRecord(request, 'unknown') : notCreated(request);
    if (kind === 'malformed') record.result.dispatch = 'attempted';
    request.respond(record);
    await pending;
    assert.equal(c.get('session-create-retry').hidden, true);
    assert.equal(c.get('session-create-find').hidden, false);
    assert.match(c.get('session-create-status').textContent, /may already have created/);
    const find = c.get('session-create-find').onclick();
    await tick();
    assert.equal(c.requests.at(-1).path, base + '/api/host-turns/sessions');
    c.requests.at(-1).respond({ sessions: [], nextCursor: null });
    await find;
    assert.equal(c.requests.filter((x) => x.path.endsWith('/host-session-creations')).length, 1);
  }
});
test('retry refuses changed endpoint, project directory or disabled creation before a new request', async () => {
  for (const fresh of [
    { ...capabilities, endpoint: '/other/socket', allowCreate: true, digest: 'e'.repeat(64) },
    {
      ...capabilities,
      scopes: [{ source: null, directory: '/changed' }],
      allowCreate: true,
      digest: 'e'.repeat(64),
    },
    { ...capabilities, allowCreate: false, digest: 'e'.repeat(64) },
  ]) {
    const c = client();
    await bootCreation(c);
    await refuseCreation(c);
    const retry = c.get('session-create-retry').onclick();
    await tick();
    c.requests.at(-1).respond(fresh);
    await retry;
    assert.equal(c.requests.filter((x) => x.path.endsWith('/host-session-creations')).length, 1);
    assert.match(c.get('session-create-status').textContent, /Nothing was created/);
    assert.equal(c.get('session-create-retry').hidden, false);
  }
});
test('failed retry lookup or recovery-store clearing cannot create a second session', async () => {
  for (const failure of ['read', 'clear']) {
    const c = client();
    await bootCreation(c);
    await refuseCreation(c);
    if (failure === 'clear') c.run('sessionStorage.removeItem=()=>{throw Error("unavailable")};');
    const retry = c.get('session-create-retry').onclick();
    await tick();
    if (failure === 'read') c.requests.at(-1).reject(Error('disconnected'));
    else c.requests.at(-1).respond({ ...capabilities, allowCreate: true, digest: 'e'.repeat(64) });
    await retry;
    assert.equal(c.requests.filter((x) => x.path.endsWith('/host-session-creations')).length, 1);
    assert.equal(c.get('session-create').hidden, true);
  }
});

test('native work preparation carries the selected failed run through the reviewed input', async () => {
  const verification = {
    receipt: '.clinx/runs/33333333-3333-4333-8333-333333333333/receipt.json',
    claim: 'local',
    digest: 'a'.repeat(64),
  };
  const c = client({
    hash: 'focus=build&verification=' + encodeURIComponent(JSON.stringify(verification)),
  });
  await boot(c);
  c.get('session').value = session;
  const preparing = c.get('prepare').onclick(),
    request = c.requests.at(-1);
  assert.deepEqual(request.body.verification, verification);
  request.respond(preview(request.body));
  await preparing;
  assert.equal(c.get('verification-context').hidden, false);
  assert.match(c.get('verification-context-label').textContent, /local/);
  assert.equal(
    c.requests.some((r) => r.path === base + '/api/host-turns' && r.method === 'POST'),
    false,
  );
});
test('malformed verification cannot prepare or create a native session', async () => {
  const c = client({ hash: 'verification=invalid' });
  await boot(c);
  c.get('session').value = session;
  const before = c.requests.length;
  await c.get('prepare').onclick();
  assert.equal(c.requests.length, before);
  assert.equal(c.get('session-create').disabled, true);
  assert.match(c.get('message').textContent, /result link is incomplete or invalid/);
});

test('selected feedback starts its own request instead of restoring unrelated work or text', async () => {
  const old = client();
  await boot(old);
  old.get('instruction').value = 'Earlier unrelated request';
  old.get('instruction').oninput();
  old.storage.set(
    'clinx-browser-host:' + base,
    JSON.stringify({ id: operation, input: { id: operation, session } }),
  );
  const c = client({
    hash: 'feedback=new-issue&focus=build&scenario=sorting',
    storage: old.storage,
  });
  await boot(c);
  assert.equal(c.get('operation').value, '');
  assert.equal(c.get('instruction').value, '');
  assert.equal(c.get('entry-previous-work').hidden, false);
  assert.equal(c.get('entry-previous-work').href, base + '/agent#operation=' + operation);
  assert.ok(
    c.requests.every((r) => r.method === 'GET' || r.path === base + '/api/host-turns/sessions'),
  );
  assert.ok(!c.requests.some((r) => r.path.endsWith('/' + operation)));
  assert.equal(
    c.historyUrls.at(-1),
    base + '/agent#feedback=new-issue&focus=build&scenario=sorting',
  );
  assert.equal(
    c.get('back').href,
    base + '/continuation#feedback=new-issue&focus=build&scenario=sorting',
  );
  c.get('session').value = session;
  c.get('instruction').value = 'Address the selected issue';
  const preparing = c.get('prepare').onclick();
  await tick();
  const request = c.requests.at(-1);
  assert.equal(request.path, base + '/api/host-turns/preview');
  assert.equal(request.body.feedback, 'new-issue');
  assert.equal(request.body.scenario, 'sorting');
  assert.equal(request.body.focus, 'build');
  assert.equal(request.body.previous, undefined);
  request.respond(preview(request.body));
  await preparing;
  assert.match(c.get('preview-scope').textContent, /new-issue/);
  assert.equal(c.get('send').disabled, false);
  assert.ok(!c.requests.some((r) => r.path === base + '/api/host-turns' && r.method === 'POST'));
});

test('entry text survives reload and reordered selectors without leaking into a different feedback', async () => {
  const c = client({ hash: 'focus=build&feedback=issue-a' });
  await boot(c);
  c.get('instruction').value = 'Explain the equal timestamp behavior';
  c.get('instruction').oninput();
  const reopened = client({ hash: 'feedback=issue-a&focus=build', storage: c.storage });
  await boot(reopened);
  assert.equal(reopened.get('instruction').value, c.get('instruction').value);
  const other = client({ hash: 'feedback=issue-b&focus=build', storage: c.storage });
  await boot(other);
  assert.equal(other.get('instruction').value, '');
  const original = client({ hash: 'feedback=issue-a&focus=build', storage: c.storage });
  await boot(original);
  assert.equal(original.get('instruction').value, c.get('instruction').value);
  assert.ok(
    original.requests.every(
      (r) => r.method === 'GET' || r.path === base + '/api/host-turns/sessions',
    ),
  );
});

test('the selected entry pending submission takes precedence over an unrelated remembered operation', async () => {
  const c = client({ hash: 'feedback=issue-a' });
  await boot(c);
  c.get('instruction').value = 'Keep until the submission is known';
  c.get('instruction').oninput();
  const draftKey = [...c.storage.keys()].find((key) => key.startsWith('clinx-text-draft:host:'));
  const draft = JSON.parse(c.storage.get(draftKey));
  c.storage.set(draftKey, JSON.stringify({ ...draft, pending: laterOperation }));
  c.storage.set(
    'clinx-browser-host:' + base,
    JSON.stringify({ id: operation, input: { id: operation, session } }),
  );
  const reopened = client({ hash: 'feedback=issue-a', storage: c.storage });
  await boot(reopened);
  assert.equal(reopened.requests.at(-1).path, base + '/api/host-turns/' + laterOperation);
  reopened.requests.at(-1).respond(
    record({
      request: { input: { id: laterOperation, session } },
      state: 'unknown',
      connected: false,
    }),
  );
  await tick();
  assert.equal(reopened.get('instruction').value, c.get('instruction').value);
  const count = reopened.requests.length;
  await reopened.get('prepare').onclick();
  assert.equal(reopened.requests.length, count);
  assert.equal(JSON.parse(reopened.storage.get(draftKey)).pending, laterOperation);
  assert.ok(reopened.requests.every((r) => r.method === 'GET'));
});

test('ambiguous feedback and operation links never inspect, attach, or send automatically', async () => {
  for (const hash of [
    'feedback=one&feedback=two',
    'scenario=one&scenario=two',
    'feedback=../other',
    'operation=' + operation + '&feedback=one',
    'operation=' + operation + '&operation=' + laterOperation,
  ]) {
    const c = client({ hash });
    await tick();
    assert.equal(c.requests.length, 0, hash);
    assert.match(c.get('message').textContent, /invalid selection/);
    await c.get('prepare').onclick();
    assert.equal(c.requests.length, 0, hash);
    assert.equal(c.get('send').disabled, true);
  }
});

test('request review shows bound context titles literally and rejects labels for another selection', async () => {
  const c = client();
  await boot(c);
  const data = {
    ...preview({ session, feedback: 'issue-a', scenario: 'sorting' }),
    contextSummary: {
      focus: 'build',
      feedback: { id: 'issue-a', title: '<script>Empty list</script>' },
      scenario: { id: 'sorting', title: 'Stable sorting' },
    },
  };
  c.run('showRequest(' + JSON.stringify(data) + ')');
  assert.equal(
    c.get('preview-scope').textContent,
    'Implement · Scenario: Stable sorting · Feedback: <script>Empty list</script>',
  );
  data.contextSummary.feedback.id = 'different-issue';
  c.run('showRequest(' + JSON.stringify(data) + ')');
  assert.match(c.get('preview-scope').textContent, /Feedback: issue-a/);
  assert.doesNotMatch(c.get('preview-scope').textContent, /Empty list/);
});

test('native AI entry lists saved work across tab memory and keeps it separate from the selected new context', async () => {
  const c = client({
    hash: '#focus=verify&feedback=new-report',
    workHistory: {
      records: [
        {
          id: operation,
          kind: 'browser',
          host: 'codex',
          source: 'web',
          state: 'unknown',
          connected: false,
          pendingRequests: 0,
          createdAt: '2026-01-01T10:00:00Z',
          instructionPreview: 'Investigate a lost response',
        },
      ],
      issues: [],
      truncated: false,
    },
  });
  await boot(c);
  assert.equal(c.get('work-history').hidden, false);
  assert.match(c.get('work-history-list').textContent, /Investigate a lost response/);
  assert.match(c.get('work-history-list').textContent, /Outcome unknown/);
  assert.ok(
    c
      .get('work-history-list')
      .querySelectorAll('a')
      .some((a) => a.href === base + '/agent#operation=' + operation),
  );
  assert.equal(c.get('feedback').value, 'new-report');
  assert.equal(c.get('work-history').open, false);
  assert.equal(c.get('operation').value, '');
  assert.deepEqual(c.workHistoryRequests, [{ path: base + '/api/host-work', method: 'GET' }]);
  assert.ok(!c.requests.some((r) => r.path === base + '/api/host-turns/' + operation));
  assert.ok(!c.requests.some((r) => r.path.endsWith('/preview') || r.path.endsWith('/submit')));
  c.run('render(' + JSON.stringify(record({ state: 'completed' })) + ')');
  assert.equal(
    c.get('work-history').open,
    false,
    'selected work retains focus while earlier work stays expandable',
  );
  assert.equal(c.get('work-history').hidden, false);
});

test('native request review includes the saved next step separately from the explicit instruction', async () => {
  const c = client();
  await boot(c);
  const data = {
    ...preview({ session, instruction: 'Review only the selected fix' }),
    contextSummary: { focus: 'verify', next: '<b>Check the empty state</b>', changes: true },
  };
  c.run('showRequest(' + JSON.stringify(data) + ')');
  assert.equal(c.get('preview-instruction').textContent, 'Review only the selected fix');
  assert.equal(c.get('preview-scope').textContent, 'Verify');
  assert.equal(c.get('preview-next-text').textContent, '<b>Check the empty state</b>');
  assert.equal(c.get('preview-next').hidden, false);
  assert.equal(c.get('preview-next-changed').hidden, false);
  data.contextSummary = null;
  c.run('showRequest(' + JSON.stringify(data) + ')');
  assert.equal(c.get('preview-next').hidden, true);
  assert.equal(c.get('preview-next-text').textContent, '');
  assert.equal(c.get('send').disabled, true);
});

test('native preparation shows recorded task guidance before session selection without another initial request', async () => {
  const c = client();
  const next = '<b>Literal task guidance</b> ' + '确认🙂'.repeat(80);
  c.requests[0].respond({
    ...capabilities,
    recordedIntent: { focus: 'verify', outcome: 'Original outcome', next, issue: null },
  });
  await tick();
  assert.equal(c.requests.length, 2);
  assert.equal(c.requests[1].path, base + '/api/host-turns/sessions');
  assert.equal(c.get('work-intent').hidden, false);
  assert.equal(c.get('work-intent-stage').textContent, 'Working stage: Verify');
  assert.equal(c.get('work-intent-label').textContent, 'Recorded next step');
  assert.equal(c.get('work-intent-full').textContent, next);
  assert.equal(Array.from(c.get('work-intent-next').textContent).length, 161);
  assert.equal(c.get('work-intent-more').hidden, false);
  assert.equal(c.get('instruction').value, '');
  assert.equal(c.get('send').disabled, true);
  assert.equal(c.get('intent-refresh').disabled, true);
  c.requests[1].respond({ sessions: [], nextCursor: null });
  await tick();
  assert.equal(c.get('intent-refresh').disabled, false);
  c.get('focus').value = 'build';
  c.get('focus').onchange();
  assert.equal(c.get('work-intent-stage').textContent, 'Working stage: Implement');
  assert.equal(c.requests.length, 2);
  c.get('focus').value = 'invalid';
  c.get('focus').onchange();
  assert.equal(c.get('work-intent').hidden, true);
});

test('refreshing recorded intent preserves user text and session, clears failed guidance and never attaches or sends', async () => {
  const c = client();
  await boot(c);
  c.get('instruction').value = 'My separate request';
  c.get('session').value = session;
  const read = c.get('intent-refresh').onclick();
  const request = c.requests.at(-1);
  assert.equal(request.path, base + '/api/host-turns');
  assert.equal(request.method, 'GET');
  request.respond({
    ...capabilities,
    recordedIntent: {
      focus: 'contract',
      outcome: 'Current outcome',
      next: null,
      issue: 'Latest checkpoint unreadable',
    },
  });
  await read;
  assert.equal(c.get('work-intent-next').textContent, 'Current outcome');
  assert.equal(c.get('work-intent-label').textContent, 'Expected outcome');
  assert.equal(c.get('intent-issue').hidden, false);
  assert.match(c.get('intent-note').textContent, /no older next step/);
  assert.equal(c.get('instruction').value, 'My separate request');
  assert.equal(c.get('session').value, session);
  const failed = c.get('intent-refresh').onclick();
  assert.equal(c.get('work-intent').hidden, true);
  c.requests.at(-1).reject(new Error('Temporary read failure'));
  await failed;
  c.get('focus').value = 'verify';
  c.get('focus').onchange();
  assert.equal(c.get('work-intent').hidden, true);
  assert.equal(c.get('work-intent-next').textContent, '');
  assert.equal(c.get('instruction').value, 'My separate request');
  assert.equal(c.get('session').value, session);
  assert.equal(c.get('send').disabled, true);
  assert.match(c.get('intent-status').textContent, /Temporary read failure/);
  assert.ok(c.requests.every((r) => r.method === 'GET' || r.path.endsWith('/sessions')));
});

test('changed recorded guidance withdraws a prepared request without erasing instructions or selecting another session', async () => {
  const c = client();
  await boot(c);
  c.get('instruction').value = 'Keep this explicit request';
  c.get('session').value = session;
  const preparing = c.get('prepare').onclick();
  const request = c.requests.at(-1);
  request.respond(preview(request.body));
  await preparing;
  assert.equal(c.get('preview-section').hidden, false);
  assert.equal(c.get('send').disabled, false);
  const refreshing = c.get('intent-refresh').onclick();
  c.requests.at(-1).respond({
    ...capabilities,
    recordedIntent: {
      focus: 'verify',
      next: 'Check the revised task',
      outcome: 'Expected result',
      issue: null,
    },
  });
  await refreshing;
  assert.equal(c.get('preview-section').hidden, true);
  assert.equal(c.get('send').disabled, true);
  assert.equal(c.get('instruction').value, 'Keep this explicit request');
  assert.equal(c.get('session').value, session);
  assert.match(c.get('message').textContent, /guidance changed/);
  assert.equal(c.requests.filter((r) => r.path.endsWith('/preview')).length, 1);
  assert.ok(!c.requests.some((r) => r.path.endsWith('/start')));
});

test('latest live commentary is visible once and is cleared for terminal, invalid or different work', async () => {
  const c = client();
  await boot(c);
  const first = {
    id: 'progress-1',
    phase: 'commentary',
    text: 'Reading task sources',
    truncated: false,
  };
  const second = {
    id: 'progress-2',
    phase: 'commentary',
    text: 'Implementing <script>literal</script> behavior',
    truncated: true,
  };
  const live = record({ output: output({ messages: [first, second] }), outputSource: 'live' });
  render(c, live);
  assert.equal(c.get('work-latest-update').hidden, false);
  assert.equal(c.get('work-latest-text').textContent, second.text);
  assert.equal(c.get('work-latest-note').hidden, false);
  assert.match(c.get('work-latest-note').textContent, /truncated/);
  assert.match(c.get('output-messages').textContent, /Reading task sources/);
  assert.doesNotMatch(c.get('output-messages').textContent, /Implementing/);
  const requests = c.requests.length;
  render(c, live);
  assert.equal(c.requests.length, requests);
  render(c, { ...live, connected: false, state: 'completed', outputSource: 'archive' });
  assert.equal(c.get('work-latest-update').hidden, true);
  assert.match(c.get('output-messages').textContent, /Implementing/);
  render(c, { ...live, outputIssue: 'Invalid archived identity' });
  assert.equal(c.get('work-latest-text').textContent, '');
  render(c, record({ request: { input: { id: laterOperation, session } } }));
  assert.equal(c.get('work-latest-text').textContent, '');
  assert.equal(c.get('work-latest-update').hidden, true);
});

test('pending requests become the primary work status and a completed record clears that attention', async () => {
  const c = client();
  await boot(c);
  render(c, record({ pending: [question('waiting')] }));
  assert.match(c.get('status').textContent, /Waiting for your response.*1/);
  assert.equal(c.get('status').dataset.attention, 'true');
  render(c, record({ state: 'completed', connected: false, pending: [] }));
  assert.equal(c.get('status').dataset.attention, 'false');
  assert.match(c.get('status').textContent, /results need review/);
});

test('work heading follows live requests and retained outcomes, and restores preparation only for a new preview', async () => {
  const c = client();
  await boot(c);
  const initialCount = c.requests.length;
  render(c, record({ pending: [question('heading')] }));
  assert.equal(c.get('host-steps').hidden, true);
  assert.equal(c.get('host-work-state').textContent, 'Needs your response');
  assert.match(c.get('host-introduction').textContent, /same work/);
  assert.equal(c.get('host-task-title').textContent, capabilities.task.title);
  const completed = record({ state: 'completed', connected: false });
  render(c, completed);
  assert.equal(c.get('host-steps').hidden, true);
  assert.equal(c.get('host-work-state').textContent, 'Results need review');
  assert.match(c.get('host-introduction').textContent, /actual verification/);
  assert.equal(
    c.requests.length,
    initialCount,
    'reading work never prepares or sends another turn',
  );
  c.get('followup-instruction').value = 'Review the remaining checks';
  await prepareFollowup(c, completed);
  assert.equal(c.get('host-steps').hidden, false);
  assert.equal(c.get('host-work-state').textContent, 'Nothing is sent without your review');
  assert.equal(c.get('host-step-review').getAttribute('aria-current'), 'step');
  assert.equal(
    c.requests.filter(
      (request) => request.path === base + '/api/host-turns' && request.method === 'POST',
    ).length,
    0,
  );
});

test('disconnected and unreadable work never keeps a live heading or a new-send prompt', async () => {
  const c = client();
  await boot(c);
  for (const state of ['unknown', 'submitted']) {
    render(c, record({ state, connected: false, pending: [question('old')] }));
    assert.equal(c.get('host-work-state').textContent, 'Outcome unconfirmed');
    assert.equal(c.get('host-steps').hidden, true);
    assert.match(c.get('host-introduction').textContent, /native history and actual effects/);
  }
  render(c, record({ pending: [question('live')] }));
  const reading = c.get('inspect').onclick();
  c.requests.at(-1).respond({ error: 'Temporary read failure' }, 503);
  await reading;
  assert.equal(c.get('host-work-state').textContent, 'Checking status');
  assert.equal(c.get('host-steps').hidden, true);
  assert.match(c.get('status').textContent, /Status could not be read/);
});

test('actual change review is explicit, reads the selected snapshot, and clears old diffs after failure or operation changes', async () => {
  const c = client();
  await boot(c);
  render(
    c,
    record({
      request: {
        input: { id: operation, session },
        checkout: { state: 'observed', commit: 'a'.repeat(40) },
      },
    }),
  );
  const before = c.requests.length;
  assert.equal(c.get('current-changes').hidden, false);
  assert.equal(c.requests.length, before, 'Page render must not execute Git reads');
  const loading = c.get('current-change-refresh').onclick();
  assert.match(c.requests.at(-1).path, /working-changes\?operation=/);
  const snapshot = {
    operation,
    digest: 'd'.repeat(64),
    observedAt: '2026-10-17T00:00:00Z',
    directory: '/project',
    baseline: { commit: 'a'.repeat(40) },
    current: { commit: 'a'.repeat(40) },
    changes: 1,
    inspected: 3,
    issues: 0,
    truncated: false,
    entries: [{ path: 'src/<literal>.ts', kind: 'modified' }],
  };
  c.requests.at(-1).respond({ snapshot, file: null });
  await loading;
  assert.match(c.get('current-change-list').textContent, /src\/<literal>.ts/);
  const opening = c.get('current-change-list').children[0].onclick();
  assert.ok(c.requests.at(-1).path.includes('snapshot=' + snapshot.digest));
  c.requests.at(-1).respond({
    snapshot,
    file: { path: 'src/<literal>.ts', patch: '@@ -1 +1 @@\n-old\n+new\n', issue: null },
  });
  await opening;
  assert.match(c.get('current-change-patch').textContent, /old.*new/s);
  assert.match(c.get('current-change-patch').textContent, /Current diff/);
  assert.doesNotMatch(c.get('current-change-patch').textContent, /Recorded diff/);
  const retry = c.get('current-change-list').children[0].onclick();
  assert.equal(c.get('current-change-patch').textContent, '');
  c.requests.at(-1).respond({ error: 'Files changed since this list was read' }, 409);
  await retry;
  assert.match(c.get('current-change-file-status').textContent, /Refresh current changes/);
  const pending = c.get('current-change-refresh').onclick();
  render(c, record({ request: { input: { id: laterOperation, session } } }));
  c.requests.at(-1).respond({ snapshot, file: null });
  await pending;
  assert.equal(c.get('current-change-list').textContent, '');
  assert.equal(c.get('current-change-refresh').disabled, true);
});

test('work-item entry restricts projects and preserves its identity from preview to submit', async () => {
  const selection = { id: 'interface', declarationDigest: '8'.repeat(64) };
  const c = client({
    hash: new URLSearchParams({
      workItem: selection.id,
      workItemDigest: selection.declarationDigest,
    }).toString(),
  });
  c.requests[0].respond(capabilities);
  await tick();
  assert.equal(c.requests.at(-1).path, base + '/api/work-items');
  c.requests.at(-1).respond({
    task: { id: 'change' },
    items: [
      {
        item: {
          id: 'interface',
          title: 'Fixture interface',
          outcome: 'A reviewed contract',
          sources: ['web'],
          dependsOn: [],
        },
        selection,
      },
    ],
  });
  await tick();
  assert.deepEqual(
    c.get('source').children.map((option) => option.value),
    ['web'],
  );
  if (c.requests.at(-1).path === base + '/api/host-turns/sessions') {
    c.requests.at(-1).respond({ sessions: [], nextCursor: null });
    await tick();
  }
  c.get('source').value = 'web';
  c.get('session').value = session;
  const preparing = c.run('prepare()'),
    request = c.requests.at(-1);
  assert.deepEqual(request.body.workItem, selection);
  const ready = preview(request.body);
  request.respond(ready);
  await preparing;
  const sending = c.get('send').onclick();
  assert.deepEqual(c.requests.at(-1).body.workItem, selection);
  c.requests.at(-1).respond(record({ request: { input: ready.input } }));
  await sending;
  assert.ok(
    c.historyUrls.some(
      (url) => url.includes('workItem=interface') && url.includes('workItemDigest='),
    ),
  );
});

test('unreadable linked work item never falls back to full-task preparation', async () => {
  const c = client({ hash: 'workItem=interface&workItemDigest=' + '8'.repeat(64) });
  c.requests[0].respond(capabilities);
  await tick();
  c.requests.at(-1).respond({ error: 'Unavailable item' }, 404);
  await tick();
  const count = c.requests.length;
  await c.run('prepare()');
  assert.equal(c.requests.length, count);
  assert.equal(c.get('prepare').disabled, true);
  assert.match(c.get('message').textContent, /Unavailable item/);
});

test('work-item identity on original operation is retained in same-session followup', async () => {
  const selection = { id: 'interface', declarationDigest: '8'.repeat(64) },
    c = client();
  await boot(c);
  const original = completedWork({ workItem: selection });
  c.get('operation').value = operation;
  const inspecting = c.run('inspect()');
  c.requests.at(-1).respond(original);
  await inspecting;
  c.get('followup-instruction').value = 'Inspect the fixture contract';
  const prepared = await prepareFollowup(c, original);
  assert.deepEqual(prepared.input.workItem, selection);
});

function completeProposalWork(input = {}) {
  const bound = {
    id: operation,
    session,
    locale: 'en',
    purpose: 'work-items',
    focus: 'contract',
    expectedDigest: 'a'.repeat(64),
    ...input,
  };
  const proposal = {
    version: 1,
    kind: 'clinx-work-items',
    taskId: 'change',
    basisDigest: bound.expectedDigest,
    summary: 'Original fixture split for review',
    questions: [],
    workItems: [],
  };
  const retained = output({
    fileChanges: [],
    diff: null,
    messages: [
      {
        id: 'proposal-answer',
        text: '```clinx-work-items\n' + JSON.stringify(proposal) + '\n```',
        phase: 'final_answer',
        truncated: false,
      },
    ],
  });
  return record({
    state: 'completed',
    connected: false,
    request: { input: bound },
    output: retained,
    outputIssue: null,
    continuationIssue: null,
    result: { id: operation, state: 'completed', outputDigest: 'b'.repeat(64) },
  });
}

test('initial optional instructions stay folded and the continuation composer, restored text and unconfirmed submissions stay visible', async () => {
  const fresh = client();
  await boot(fresh);
  assert.equal(fresh.get('instruction-options').open, false);
  render(fresh, completedWork());
  assert.equal(fresh.get('followup-instruction-options').open, true);
  // A new proposal request still needs an explicit next step; ordinary work
  // can now prepare with no additional instruction (covered separately).
  render(fresh, completedWork({ purpose: 'work-items', focus: 'contract' }));
  const before = fresh.requests.length;
  await fresh.get('followup-prepare').onclick();
  assert.equal(fresh.get('followup-instruction-options').open, true);
  assert.equal(fresh.requests.length, before);
  for (const [text, pending] of [
    ['Retained supplemental request', null],
    ['', operation],
  ]) {
    const storage = new Map([
      [
        'clinx-text-draft:host:fixture:' + base + ':initial',
        JSON.stringify({ version: 1, text, pending }),
      ],
    ]);
    const restored = client({ storage });
    assert.equal(restored.get('instruction-options').open, true);
    assert.equal(restored.get('instruction').value, text);
    assert.match(restored.get('text-draft-status').textContent, /restored/i);
    assert.equal(
      restored.requests.filter(
        (request) => request.method === 'POST' && !request.path.endsWith('/sessions'),
      ).length,
      0,
    );
  }
  for (const [text, pending] of [
    ['Retained follow-up request', null],
    ['', laterOperation],
  ]) {
    const storage = new Map([
      [
        'clinx-text-draft:host:fixture:' + base + ':' + operation,
        JSON.stringify({ version: 1, text, pending }),
      ],
    ]);
    const restored = client({ storage });
    await boot(restored);
    render(restored, completedWork());
    assert.equal(restored.get('followup-instruction-options').open, true);
    assert.equal(restored.get('followup-instruction').value, text);
    if (pending) assert.equal(restored.get('followup-prepare').disabled, true);
    assert.equal(
      restored.requests.filter(
        (request) => request.method === 'POST' && !request.path.endsWith('/sessions'),
      ).length,
      0,
    );
  }
  for (const locale of ['en', 'zh-CN']) {
    const html = hostTurnHtml(locale);
    assert.match(html, /<details id="instruction-options" class="host-instruction-options">/);
    assert.match(
      html,
      /<details id="followup-instruction-options" class="host-instruction-options" open>/,
    );
  }
});

test('a restored initial draft stays visible after the remembered operation is rendered', async () => {
  const text = 'Keep this unsent requirement adjustment';
  const storage = new Map([
    [
      'clinx-text-draft:host:fixture:' + base + ':initial',
      JSON.stringify({ version: 1, text, pending: null }),
    ],
    ['clinx-browser-host:' + base, JSON.stringify({ id: operation })],
  ]);
  const c = client({ storage });
  await boot(c);
  assert.equal(c.requests.at(-1).path, base + '/api/host-turns/' + operation);
  c.requests.at(-1).respond(completedWork());
  await tick();
  assert.equal(c.get('compose-section').open, true);
  assert.equal(c.get('instruction-options').open, true);
  assert.equal(c.get('instruction').value, text);
  assert.match(c.get('text-draft-status').textContent, /restored/i);
  assert.equal(c.requests.filter((request) => request.method === 'POST').length, 0);
});

test('long native session titles are bounded in normal views and retained literally with session identity in details', async () => {
  const c = client();
  c.requests[0].respond(capabilities);
  await tick();
  const title = 'General project planning details. '.repeat(25) + '<literal> end';
  c.requests.at(-1).respond({
    directory: '/fixture',
    sessions: [
      { id: session, title, status: 'idle', selectable: true, updatedAt: 100 },
      {
        id: laterOperation,
        title: 'More recent work',
        status: 'idle',
        selectable: true,
        updatedAt: 200,
      },
    ],
    nextCursor: null,
  });
  await tick();
  const card = c.get('session-list').children[0],
    original = card.querySelector('details');
  assert.equal(Array.from(card.children[0].textContent).length, 64);
  assert.match(card.children[0].textContent, /…$/);
  assert.equal(original.open, false);
  assert.equal(original.children[1].textContent, title);
  assert.match(original.textContent, new RegExp(session));
  assert.match(original.textContent, /Directory: \/fixture/);
  assert.match(card.children[1].textContent, /Last activity/);
  assert.equal(
    card.dataset.recommended,
    undefined,
    'the title does not determine the suggested session',
  );
  assert.equal(c.get('session').value, '', 'displaying a title never selects the session');
  const preparing = card.querySelector('button').onclick();
  const request = c.requests.at(-1);
  assert.equal(request.body.session, session);
  request.respond(preview(request.body));
  await preparing;
  assert.ok(Array.from(c.get('selected-session').textContent).length < 100);
  assert.equal(Array.from(c.get('preview-session').textContent).length, 64);
  assert.equal(Array.from(c.get('remembered-title').textContent).length, 64);
  assert.equal(c.get('preview-session-id').textContent, session);
  assert.equal(original.children[1].textContent, title);
});

test('proposal review is offered only for a confirmed completed turn with one complete final suggestion', async () => {
  const c = client();
  await boot(c);
  const complete = completeProposalWork();
  render(c, complete);
  assert.equal(c.get('work-verify').hidden, false);
  assert.equal(c.get('work-inspect-output').hidden, true);
  assert.match(c.get('work-next-description').textContent, /complete suggestion/);
  const incomplete = [
    ...['interrupted', 'failed', 'unknown'].map((state) => ({
      ...complete,
      state,
      result: { ...complete.result, state },
    })),
    { ...complete, result: null },
    { ...complete, output: null },
    { ...complete, outputIssue: 'Archive unreadable' },
    { ...complete, continuationIssue: 'Context unreadable' },
    { ...complete, output: { ...complete.output, incomplete: true } },
    {
      ...complete,
      output: {
        ...complete.output,
        messages: [{ ...complete.output.messages[0], truncated: true }],
      },
    },
    {
      ...complete,
      output: {
        ...complete.output,
        messages: [
          ...complete.output.messages,
          { ...complete.output.messages[0], id: 'ambiguous' },
        ],
      },
    },
    {
      ...complete,
      output: {
        ...complete.output,
        messages: [{ ...complete.output.messages[0], text: '```clinx-work-items\n{}' }],
      },
    },
    { ...complete, output: output() },
  ];
  const before = c.requests.length;
  for (const saved of incomplete) {
    render(c, saved);
    assert.equal(c.get('work-verify').hidden, true, saved.state);
    assert.match(
      c.get('work-next-description').textContent,
      /retained output and operation status/,
    );
    assert.doesNotMatch(c.get('work-next-description').textContent, /Read the complete suggestion/);
    assert.equal(c.get('work-inspect-output').hidden, !saved.output);
  }
  assert.equal(
    c.requests.length,
    before,
    'reviewing ended states never prepares or resends a turn',
  );
  render(c, completedWork());
  assert.equal(
    c.get('work-verify').hidden,
    false,
    'ordinary business result navigation retains its existing behavior',
  );
});

test('proposal purpose preserves user text, preview binding, submission and exact return link', async () => {
  const c = client({ hash: 'purpose=work-items' });
  await boot(c);
  assert.equal(c.get('focus').value, 'contract');
  assert.equal(c.get('focus').disabled, true);
  assert.match(c.get('work-intent-stage').textContent, /propose a division/);
  c.get('instruction').value = 'Keep the existing API output and reduce integration waiting';
  c.get('instruction').oninput();
  c.get('session').value = session;
  const preparing = c.run('prepare()');
  const request = c.requests.at(-1);
  assert.equal(request.body.purpose, 'work-items');
  assert.equal(request.body.focus, 'contract');
  assert.equal(request.body.instruction, c.get('instruction').value);
  const ready = preview(request.body);
  request.respond(ready);
  await preparing;
  assert.match(c.get('preview-scope').textContent, /Work-item proposal/);
  const sending = c.get('send').onclick();
  assert.equal(c.requests.at(-1).body.purpose, 'work-items');
  c.requests.at(-1).respond(completeProposalWork({ ...ready.input }));
  await sending;
  assert.equal(
    c.get('work-verify').href,
    base + '/#work-item-proposal&proposalOperation=' + operation,
  );
  assert.match(c.get('work-verify').textContent, /work-item suggestion/);
  assert.match(c.get('connection-settings').href, /purpose=work-items/);
});

test('proposal preview cannot silently drop its purpose and mixed links never prepare', async () => {
  const c = client({ hash: 'purpose=work-items' });
  await boot(c);
  c.get('session').value = session;
  const preparing = c.run('prepare()');
  const request = c.requests.at(-1),
    ready = preview(request.body);
  delete ready.input.purpose;
  request.respond(ready);
  await preparing;
  assert.equal(c.get('send').disabled, true);
  assert.match(c.get('message').textContent, /does not preserve the proposal purpose/);
  const mixed = client({ hash: 'purpose=work-items&scenario=existing' });
  if (mixed.requests.length) mixed.requests[0].respond(capabilities);
  await tick();
  const before = mixed.requests.length;
  await mixed.run('prepare()');
  assert.equal(mixed.requests.length, before);
  assert.equal(mixed.get('prepare').disabled, true);
});

test('requirement understanding needs no repeated instruction and returns to its exact source without adopting it', async () => {
  const c = client({ hash: 'purpose=requirement&focus=contract' });
  await boot(c);
  assert.equal(c.get('focus').value, 'contract');
  assert.equal(c.get('focus').disabled, true);
  assert.match(c.get('work-intent-stage').textContent, /original requirement/);
  assert.match(c.get('entry-context').textContent, /understand the original requirement/);
  assert.doesNotMatch(c.get('entry-context').textContent, /division of work/);
  c.get('session').value = session;
  const preparing = c.run('prepare()');
  const request = c.requests.at(-1);
  assert.equal(request.body.purpose, 'requirement');
  assert.equal(request.body.instruction, undefined);
  const ready = preview(request.body);
  request.respond(ready);
  await preparing;
  assert.match(c.get('preview-scope').textContent, /Requirement understanding/);
  const sending = c.get('send').onclick();
  assert.equal(c.requests.at(-1).body.purpose, 'requirement');
  c.requests.at(-1).respond(completedWork({ ...ready.input }));
  await sending;
  assert.equal(c.get('work-verify').href, base + '/agreement#proposalOperation=' + operation);
  assert.equal(c.get('work-verify').textContent, 'Review requirement understanding');
  assert.ok(!c.requests.some((entry) => /agreement\/proposals\/save/.test(entry.path)));
});

test('requirement purpose cannot be dropped by a preview or mixed with a scenario', async () => {
  const c = client({ hash: 'purpose=requirement' });
  await boot(c);
  c.get('session').value = session;
  const preparing = c.run('prepare()');
  const request = c.requests.at(-1);
  const ready = preview(request.body);
  delete ready.input.purpose;
  request.respond(ready);
  await preparing;
  assert.equal(c.get('send').disabled, true);
  assert.match(c.get('message').textContent, /does not preserve the proposal purpose/);
  const mixed = client({ hash: 'purpose=requirement&scenario=existing' });
  if (mixed.requests.length) mixed.requests[0].respond(capabilities);
  await tick();
  const before = mixed.requests.length;
  await mixed.run('prepare()');
  assert.equal(mixed.requests.length, before);
  assert.equal(mixed.get('prepare').disabled, true);
});

test('requirement updates retain the exact investigation through preparation and reject changed evidence', async () => {
  const reference = { operation: laterOperation, reportDigest: 'b'.repeat(64) };
  const hash = new URLSearchParams({
    purpose: 'requirement',
    focus: 'contract',
    requirementInvestigation: JSON.stringify(reference),
  }).toString();
  for (const changed of [false, true]) {
    const c = client({ hash });
    await boot(c);
    c.get('session').value = session;
    const preparing = c.run('prepare()');
    const request = c.requests.at(-1);
    assert.deepEqual(request.body.requirementInvestigation, reference);
    const ready = preview(request.body);
    if (changed) ready.input.requirementInvestigation.reportDigest = 'c'.repeat(64);
    request.respond(ready);
    await preparing;
    if (changed) {
      assert.equal(c.get('send').disabled, true);
      assert.match(c.get('message').textContent, /does not preserve the proposal purpose/);
    } else {
      const sending = c.get('send').onclick();
      assert.deepEqual(c.requests.at(-1).body.requirementInvestigation, reference);
      c.requests.at(-1).respond(completedWork(ready.input));
      await sending;
    }
  }
});

test('requirement continuation cannot switch the investigation selected by its entry link', async () => {
  const reference = { operation: laterOperation, reportDigest: 'b'.repeat(64) };
  const original = completedWork({
    purpose: 'requirement',
    focus: 'contract',
    requirementInvestigation: reference,
  });
  const c = client({
    hash: continuationHash({
      purpose: 'requirement',
      focus: 'contract',
      requirementInvestigation: JSON.stringify({ ...reference, reportDigest: 'c'.repeat(64) }),
    }),
  });
  await openContinuation(c, original);
  c.get('followup-instruction').value = 'Update the understanding from this investigation.';
  const before = c.requests.length;
  const preparing = c.get('followup-prepare').onclick();
  c.requests.at(-1).respond(original);
  await tick();
  c.requests.at(-1).respond(capabilities);
  await tick();
  assert.ok(c.requests.slice(before).every((request) => request.method === 'GET'));
  await preparing;
  assert.match(c.get('message').textContent, /different investigation result/);
  assert.ok(c.requests.slice(before).every((request) => request.method === 'GET'));
});

test('same-session proposal followup keeps purpose from the original operation', async () => {
  const c = client();
  await boot(c);
  const original = completedWork({ purpose: 'work-items', focus: 'contract' });
  c.get('operation').value = operation;
  const inspecting = c.run('inspect()');
  c.requests.at(-1).respond(original);
  await inspecting;
  c.get('followup-instruction').value = 'Keep the interface work separate';
  const prepared = await prepareFollowup(c, original);
  assert.equal(prepared.input.purpose, 'work-items');
  assert.equal(prepared.input.focus, 'contract');
  assert.equal(prepared.input.instruction, 'Keep the interface work separate');
});

const investigationSelection = {
  id: '66666666-6666-4666-8666-666666666666',
  digest: '6'.repeat(64),
};
const investigationHash = (extra = {}) =>
  new URLSearchParams({
    purpose: 'investigate',
    focus: 'discover',
    investigation: JSON.stringify(investigationSelection),
    ...extra,
  }).toString();

test('the completed-work action follows status and optional native confirmation before original output without duplicating navigation', () => {
  for (const locale of ['en', 'zh-CN']) {
    const html = hostTurnHtml(locale),
      status = html.indexOf('id="status"'),
      next = html.indexOf('id="work-next"'),
      output = html.indexOf('id="work-output"');
    assert.ok(status < next && next < output);
    assert.match(
      html,
      /id="interrupt"[^>]*>[\s\S]*?<\/button><\/div><aside id="native-recovery"[^>]*hidden[\s\S]*?<\/aside><div id="work-next" hidden>/,
    );
    for (const id of ['work-next', 'work-verify']) {
      assert.equal([...html.matchAll(new RegExp('id="' + id + '"', 'g'))].length, 1);
    }
    const actions = html.slice(next, html.indexOf('id="previous-operation"', next));
    assert.match(
      actions,
      /<div class="host-actions"><a id="work-verify" class="host-primary-action">/,
    );
    assert.ok(actions.indexOf('id="work-verify"') < actions.indexOf('id="work-inspect-output"'));
    assert.ok(actions.indexOf('id="work-verify"') < actions.indexOf('id="work-task"'));
    assert.equal([...actions.matchAll(/class="host-primary-action"/g)].length, 1);
    assert.match(
      html,
      /#work-next \.host-primary-action(?:,[^{]+)?\{[^}]*background:#6955c4[^}]*text-decoration:none/,
    );
    assert.match(
      html,
      /\[hidden\]\{display:none!important\}/,
      'The primary style does not override hidden state',
    );
    assert.ok(html.indexOf('id="followup-home"') > output);
  }
});

test('the first completion action stays hidden for unsent investigation and unconfirmed proposal turns without preparing or sending', async () => {
  const c = client();
  await boot(c);
  const before = c.requests.length,
    investigation = completedWork({
      purpose: 'investigate',
      investigation: investigationSelection,
    });
  render(c, { ...investigation, state: 'not-started' });
  assert.equal(c.get('work-next').hidden, false);
  assert.equal(c.get('work-verify').hidden, true);
  const proposal = completeProposalWork();
  render(c, { ...proposal, output: { ...proposal.output, incomplete: true } });
  assert.equal(c.get('work-verify').hidden, true);
  assert.equal(c.get('work-inspect-output').hidden, false);
  assert.equal(c.get('work-task').href, base + '/');
  render(c, { ...investigation, connected: true, state: 'submitted' });
  assert.equal(c.get('work-next').hidden, true, 'Progress does not expose a completion action');
  render(c, investigation);
  assert.equal(c.get('work-next').hidden, false);
  assert.equal(c.get('work-verify').hidden, false);
  assert.equal(c.get('work-verify').href, base + '/investigation#operation=' + operation);
  assert.equal(c.get('work-verify').onclick, undefined);
  assert.equal(c.requests.length, before, 'Action visibility changes never prepare or send work');
});

test('a long investigation final answer is retained literally in closed original output while its result entry stays available without sending', async () => {
  const c = client(),
    text =
      '```clinx-investigation\n' +
      JSON.stringify({
        summary: 'Original investigation detail <literal> & complete. '.repeat(400),
        findings: [],
      }) +
      '\n```',
    investigation = {
      ...completedWork({
        purpose: 'investigate',
        focus: 'discover',
        investigation: investigationSelection,
      }),
      output: output({
        messages: [{ id: 'investigation-final', phase: 'final_answer', text, truncated: false }],
        fileChanges: [],
        diff: null,
      }),
      outputSource: 'archive',
      outputIssue: null,
    };
  assert.ok(text.length > 16_000);
  await boot(c);
  const before = c.requests.length;
  render(c, investigation);
  const card = c.get('output-messages').querySelector('details'),
    original = originalMessageText(card);
  assert.equal(card.open, false);
  assert.equal(card.querySelector('summary').textContent, 'Original AI output');
  assert.equal(original.textContent, text);
  assert.equal(original.querySelectorAll('a,img,script,iframe').length, 0);
  assert.equal(c.get('work-next').hidden, false);
  assert.equal(c.get('work-verify').hidden, false);
  assert.equal(c.get('work-verify').href, base + '/investigation#operation=' + operation);
  assert.equal(c.get('work-verify').textContent, 'View investigation results');
  assert.match(c.get('work-next-description').textContent, /report checks its completeness/);
  assert.equal(c.get('work-verify').onclick, undefined);
  assert.equal(
    c.requests.length,
    before,
    'Rendering or opening output does not prepare or send work',
  );
  card.open = true;
  assert.equal(original.textContent, text, 'The original text is fully available on demand');
  assert.equal(c.requests.length, before);

  render(c, {
    ...investigation,
    request: {
      input: { ...investigation.request.input, purpose: undefined, investigation: undefined },
    },
    output: output({
      messages: [
        {
          id: 'ordinary-final',
          phase: 'final_answer',
          text: 'An ordinary work summary.',
          truncated: false,
        },
      ],
      fileChanges: [],
      diff: null,
    }),
  });
  const ordinary = c.get('output-messages').querySelector('details');
  assert.equal(
    ordinary.open,
    true,
    'Ordinary final answers keep their existing default disclosure',
  );
  assert.equal(ordinary.querySelector('summary').textContent, 'AI work summary');
  assert.equal(c.requests.length, before);
});

test('investigation output keeps user expansion and scroll across polling and later messages, including truncation notices', async () => {
  const c = client(),
    text = 'Original investigation material. '.repeat(600),
    original = {
      ...completedWork({ purpose: 'investigate', investigation: investigationSelection }),
      output: output({
        messages: [{ id: 'retained-final', phase: 'final_answer', text, truncated: true }],
        fileChanges: [],
        diff: null,
        incomplete: true,
      }),
      outputSource: 'archive',
      outputIssue: null,
    };
  await boot(c);
  render(c, original);
  const card = c.get('output-messages').querySelector('details'),
    body = card.querySelector('pre');
  assert.equal(card.open, false);
  assert.match(card.querySelector('summary').textContent, /Original AI output.*truncated/);
  assert.match(c.get('output-issue').textContent, /Only part of the output is retained/);
  card.open = true;
  card.scrollTop = 51;
  body.scrollTop = 137;
  c.get('output-messages').scrollTop = 88;
  c.scrollCalls.length = 0;
  const before = c.requests.length;
  render(c, JSON.parse(JSON.stringify(original)));
  render(c, {
    ...original,
    output: {
      ...original.output,
      messages: [
        ...original.output.messages,
        {
          id: 'retained-follow-up',
          phase: 'commentary',
          text: 'Further source read retained.',
          truncated: false,
        },
      ],
    },
  });
  const retained = c.get('output-messages').querySelector('details');
  assert.equal(retained, card);
  assert.equal(retained.open, true);
  assert.equal(retained.scrollTop, 51);
  assert.equal(retained.querySelector('pre'), body);
  assert.equal(body.scrollTop, 137);
  assert.equal(body.textContent, text);
  assert.equal(c.get('output-messages').scrollTop, 88);
  assert.equal(c.requests.length, before);
  assert.equal(
    c.scrollCalls.length,
    0,
    'Polls do not move the reader away from the inspected text',
  );
});

test('reopening an archived investigation starts with collapsed original output and never resends the completed turn', async () => {
  const storage = new Map([['clinx-browser-host:' + base, JSON.stringify({ id: operation })]]),
    c = client({ storage }),
    text = 'Full original archived investigation. '.repeat(500);
  await boot(c);
  assert.equal(c.requests.at(-1).path, base + '/api/host-turns/' + operation);
  c.requests.at(-1).respond({
    ...completedWork({ purpose: 'investigate', investigation: investigationSelection }),
    output: output({
      messages: [{ id: 'archived-final', phase: 'final_answer', text, truncated: false }],
      fileChanges: [],
      diff: null,
    }),
    outputSource: 'archive',
    outputIssue: null,
  });
  await tick();
  const card = c.get('output-messages').querySelector('details');
  assert.equal(card.open, false);
  assert.equal(card.querySelector('summary').textContent, 'Original AI output');
  assert.equal(card.querySelector('pre').textContent, text);
  assert.equal(c.get('work-verify').href, base + '/investigation#operation=' + operation);
  assert.equal(c.get('work-next').hidden, false);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('investigation entry keeps its exact questions through native preparation, sending and report navigation without requiring typed instructions', async () => {
  const c = client({ hash: investigationHash() });
  await boot(c);
  assert.equal(c.get('focus').value, 'discover');
  assert.equal(c.get('focus').disabled, true);
  assert.equal(c.get('scenario').disabled, true);
  assert.match(c.get('work-intent-stage').textContent, /investigate available facts first/);
  for (const id of ['back', 'connection-settings']) {
    const query = new URLSearchParams(c.get(id).href.split('#')[1]);
    assert.equal(query.get('purpose'), 'investigate');
    assert.deepEqual(JSON.parse(query.get('investigation')), investigationSelection);
  }
  assert.ok(c.requests.every((request) => request.path !== base + '/api/host-turns/preview'));
  c.get('session').value = session;
  const preparing = c.run('prepare()'),
    request = c.requests.at(-1);
  assert.equal(request.body.purpose, 'investigate');
  assert.equal(request.body.focus, 'discover');
  assert.deepEqual(request.body.investigation, investigationSelection);
  assert.equal(request.body.instruction, undefined);
  request.respond(preview(request.body));
  await preparing;
  assert.match(c.get('preview-scope').textContent, /Question investigation/);
  assert.match(c.get('preview-instruction').textContent, /selected questions/);
  const sending = c.get('send').onclick(),
    submitted = c.requests.at(-1);
  assert.deepEqual(submitted.body.investigation, investigationSelection);
  submitted.respond(
    completedWork({
      ...submitted.body,
      purpose: 'investigate',
      investigation: investigationSelection,
    }),
  );
  await sending;
  assert.equal(c.get('work-verify').href, base + '/investigation#operation=' + operation);
  assert.equal(c.get('work-verify').textContent, 'View investigation results');
  assert.match(c.get('work-next-description').textContent, /report checks its completeness/);
  assert.equal(c.get('work-verify').hidden, false);
  assert.equal(
    c.requests.filter(
      (request) => request.method === 'POST' && request.path === base + '/api/host-turns',
    ).length,
    1,
  );
});

test('investigation previews cannot replace or drop the selected input and malformed mixed links never prepare', async () => {
  for (const mutate of [
    (input) => delete input.investigation,
    (input) => (input.investigation = { ...investigationSelection, digest: '7'.repeat(64) }),
    (input) => (input.focus = 'contract'),
  ]) {
    const c = client({ hash: investigationHash() });
    await boot(c);
    c.get('session').value = session;
    const preparing = c.run('prepare()'),
      request = c.requests.at(-1),
      ready = preview(request.body);
    mutate(ready.input);
    request.respond(ready);
    await preparing;
    assert.equal(c.get('send').disabled, true);
    assert.match(c.get('message').textContent, /does not preserve the investigation/);
  }
  for (const hash of [
    'purpose=investigate',
    investigationHash({ focus: 'build' }),
    investigationHash({ scenario: 'consumer' }),
    investigationHash({ feedback: 'issue' }),
    investigationHash({ workItem: 'consumer', workItemDigest: 'a'.repeat(64) }),
    investigationHash({
      investigation: JSON.stringify({ ...investigationSelection, execute: true }),
    }),
    investigationHash() +
      '&investigation=' +
      encodeURIComponent(JSON.stringify(investigationSelection)),
    new URLSearchParams({ investigation: JSON.stringify(investigationSelection) }).toString(),
  ]) {
    const c = client({ hash });
    await tick();
    assert.equal(c.requests.length, 0, hash);
    await c.run('prepare()');
    assert.equal(c.requests.length, 0, hash);
    assert.equal(c.get('send').disabled, true);
  }
});

test('same-session investigation followup preserves its immutable question selection', async () => {
  const c = client();
  await boot(c);
  const original = completedWork({
    purpose: 'investigate',
    focus: 'discover',
    investigation: investigationSelection,
  });
  c.get('operation').value = operation;
  const reading = c.run('inspect()');
  c.requests.at(-1).respond(original);
  await reading;
  c.get('followup-instruction').value =
    'Inspect the unavailable original document with the existing reader.';
  const prepared = await prepareFollowup(c, original);
  assert.equal(prepared.input.purpose, 'investigate');
  assert.equal(prepared.input.focus, 'discover');
  assert.deepEqual(prepared.input.investigation, investigationSelection);
  assert.equal(prepared.input.previous.id, operation);
});

test('unconfirmed investigation submissions restore their own text and selection without leaking into another investigation or replaying work', async () => {
  const c = client({ hash: investigationHash() });
  await boot(c);
  c.get('instruction').value =
    'Use the existing source reader for the retained original questions.';
  c.get('instruction').oninput();
  c.get('session').value = session;
  const preparing = c.run('prepare()'),
    previewRequest = c.requests.at(-1);
  previewRequest.respond(preview(previewRequest.body));
  await preparing;
  const sending = c.get('send').onclick(),
    submitted = c.requests.at(-1).body;
  c.requests.at(-1).reject(new Error('Response lost'));
  await sending;

  const restored = client({ hash: investigationHash(), storage: c.storage });
  await boot(restored);
  assert.equal(restored.get('instruction').value, c.get('instruction').value);
  assert.equal(restored.requests.at(-1).path, base + '/api/host-turns/' + operation);
  restored.requests
    .at(-1)
    .respond(record({ request: { input: submitted }, state: 'unknown', connected: false }));
  await tick();
  assert.ok(restored.requests.every((request) => request.method !== 'POST'));
  assert.equal(restored.get('prepare').disabled, true);

  const other = client({
    hash: investigationHash({
      investigation: JSON.stringify({ ...investigationSelection, digest: '7'.repeat(64) }),
    }),
    storage: c.storage,
  });
  await boot(other);
  assert.equal(other.get('instruction').value, '');
  assert.equal(other.run('initialPending'), undefined);
  assert.equal(other.get('entry-previous-work').href, base + '/agent#operation=' + operation);
  assert.ok(
    !other.requests.some((request) => request.path === base + '/api/host-turns/' + operation),
  );
});

test('previous investigation evidence stays exact through native entry, preparation, sending and unconfirmed recovery', async () => {
  const previous = { operation: laterOperation, reportDigest: 'b'.repeat(64) };
  const hash = investigationHash({ investigationPrevious: JSON.stringify(previous) });
  const c = client({ hash });
  await boot(c);
  for (const url of [c.historyUrls.at(-1), c.get('back').href, c.get('connection-settings').href]) {
    const query = new URLSearchParams(url.split('#')[1]);
    assert.deepEqual(JSON.parse(query.get('investigationPrevious')), previous);
    assert.deepEqual(JSON.parse(query.get('investigation')), investigationSelection);
    assert.equal(query.has('token'), false);
  }
  c.get('instruction').value = 'Continue the unresolved source checks from the previous report.';
  c.get('instruction').oninput();
  c.get('session').value = session;
  const preparing = c.run('prepare()');
  const request = c.requests.at(-1);
  assert.deepEqual(request.body.investigationPrevious, previous);
  request.respond(preview(request.body));
  await preparing;
  const sending = c.get('send').onclick();
  const submitted = c.requests.at(-1);
  assert.deepEqual(submitted.body.investigationPrevious, previous);
  submitted.reject(Error('Unconfirmed response'));
  await sending;
  const restored = client({ hash, storage: c.storage });
  await boot(restored);
  assert.equal(restored.get('instruction').value, c.get('instruction').value);
  assert.equal(restored.requests.at(-1).path, base + '/api/host-turns/' + operation);
  restored.requests
    .at(-1)
    .respond(record({ request: { input: submitted.body }, state: 'unknown', connected: false }));
  await tick();
  assert.ok(restored.requests.every((request) => request.method === 'GET'));
  assert.equal(restored.get('prepare').disabled, true);
  const other = client({
    hash: investigationHash({
      investigationPrevious: JSON.stringify({ ...previous, reportDigest: 'c'.repeat(64) }),
    }),
    storage: c.storage,
  });
  await boot(other);
  assert.equal(other.get('instruction').value, '');
  assert.equal(other.run('initialPending'), undefined);
  assert.ok(
    !other.requests.some((request) => request.path === base + '/api/host-turns/' + operation),
  );
});

test('native investigation entry rejects malformed previous references and preview evidence cannot be removed or replaced', async () => {
  const previous = { operation: laterOperation, reportDigest: 'b'.repeat(64) };
  for (const value of [
    'null',
    'false',
    '0',
    '""',
    '{}',
    '[]',
    '{broken',
    JSON.stringify({ ...previous, extra: true }),
  ]) {
    const c = client({ hash: investigationHash({ investigationPrevious: value }) });
    await tick();
    assert.equal(c.requests.length, 0, value);
    assert.equal(c.get('prepare').disabled, true);
    await c.run('prepare()');
    assert.equal(c.requests.length, 0, value);
  }
  for (const value of [
    undefined,
    null,
    false,
    0,
    { operation },
    { ...previous, reportDigest: 'c'.repeat(64) },
    { ...previous, operation },
    { ...previous, extra: true },
  ]) {
    const c = client({
      hash: investigationHash({ investigationPrevious: JSON.stringify(previous) }),
    });
    await boot(c);
    c.get('session').value = session;
    const preparing = c.run('prepare()');
    const request = c.requests.at(-1);
    const prepared = preview(request.body);
    if (value === undefined) delete prepared.input.investigationPrevious;
    else prepared.input.investigationPrevious = value;
    request.respond(prepared);
    await preparing;
    assert.equal(c.get('send').disabled, true);
    assert.match(c.get('message').textContent, /does not preserve the investigation/);
    assert.ok(
      !c.requests.some(
        (request) => request.path === base + '/api/host-turns' && request.method === 'POST',
      ),
    );
  }
});

test('same-session continuation retains previous investigation evidence without replacing it with native previous', async () => {
  const previous = { operation: laterOperation, reportDigest: 'b'.repeat(64) };
  const original = completedWork({
    purpose: 'investigate',
    focus: 'discover',
    investigation: investigationSelection,
    investigationPrevious: previous,
  });
  const c = client();
  await boot(c);
  render(c, original);
  c.get('followup-instruction').value = 'Check the remaining source using the retained evidence.';
  const prepared = await prepareFollowup(c, original);
  assert.deepEqual(prepared.input.investigationPrevious, previous);
  assert.deepEqual(prepared.input.investigation, investigationSelection);
  assert.deepEqual(prepared.input.previous, previousSelection);
  assert.ok(
    !c.requests.some(
      (request) => request.path === base + '/api/host-turns' && request.method === 'POST',
    ),
  );
});

test('malformed previous evidence in a restored investigation cannot be silently dropped by followup', async () => {
  for (const value of [
    null,
    false,
    0,
    {},
    { operation, reportDigest: 'b'.repeat(64), extra: true },
  ]) {
    const c = client();
    await boot(c);
    const original = completedWork({
      purpose: 'investigate',
      focus: 'discover',
      investigation: investigationSelection,
      investigationPrevious: value,
    });
    render(c, original);
    c.get('followup-instruction').value = 'Continue the original investigation.';
    const beforeFollowup = c.requests.length;
    const preparing = c.get('followup-prepare').onclick();
    c.requests.at(-1).respond(original);
    await tick();
    c.requests.at(-1).respond(capabilities);
    await preparing;
    assert.match(c.get('message').textContent, /does not preserve the investigation/);
    assert.deepEqual(
      c.requests.slice(beforeFollowup).map(({ path, method }) => ({ path, method })),
      [
        { path: base + '/api/host-turns/' + operation, method: 'GET' },
        { path: base + '/api/host-turns', method: 'GET' },
      ],
    );
  }
});

test('native scenario preparation shows the selected work instead of an unrelated whole-task next step without dispatching', async () => {
  const c = client({ hash: 'scenario=consumer-path&focus=discover' });
  c.requests[0].respond({
    ...capabilities,
    recordedIntent: {
      focus: 'build',
      outcome: 'Whole task outcome',
      next: 'Deploy an unrelated component',
      issue: null,
    },
  });
  await tick();
  assert.equal(c.get('work-intent-stage').textContent, 'Selected scenario');
  assert.match(c.get('work-intent-next').textContent, /real entry, version, environment and data/);
  assert.doesNotMatch(c.get('work-intent-next').textContent, /Deploy|consumer-path/);
  assert.match(c.get('work-intent-full').textContent, /Deploy an unrelated component/);
  assert.equal(c.get('work-intent-more').open, false);
  assert.match(c.get('intent-note').textContent, /selected scenario/);
  c.get('focus').value = 'verify';
  c.get('focus').onchange();
  assert.match(
    c.get('work-intent-next').textContent,
    /actual behavior against its expected results/,
  );
  assert.equal(c.get('send').disabled, true);
  assert.ok(
    c.requests.every((request) => request.method === 'GET' || request.path.endsWith('/sessions')),
  );
  assert.ok(!c.requests.some((request) => request.path.endsWith('/preview')));
  const count = c.requests.length;
  c.get('scenario').value = '';
  c.get('scenario').oninput();
  assert.equal(c.get('work-intent-label').textContent, 'Recorded next step');
  assert.equal(c.get('work-intent-next').textContent, 'Deploy an unrelated component');
  assert.equal(c.requests.length, count);
});

test('native selected-scenario intent without a saved checkpoint preserves connection capabilities and session preparation', async () => {
  const c = client({ hash: 'scenario=consumer-path&focus=discover' });
  await boot(c);
  assert.equal(c.get('work-intent-stage').textContent, 'Selected scenario');
  assert.match(c.get('work-intent-next').textContent, /real entry, version, environment and data/);
  assert.equal(c.get('work-intent-more').hidden, true);
  assert.equal(c.get('intent-issue-text').textContent, '');
  assert.equal(c.get('host-task-title').textContent, capabilities.task.title);
  assert.equal(c.get('prepare').disabled, false);
  assert.equal(c.run('allowed'), true);
  assert.ok(
    c.requests.every((request) => request.method === 'GET' || request.path.endsWith('/sessions')),
  );
  c.get('session').value = session;
  const preparing = c.run('prepare()');
  const request = c.requests.at(-1);
  assert.equal(request.path, base + '/api/host-turns/preview');
  assert.equal(request.body.scenario, 'consumer-path');
  assert.equal(request.body.focus, 'discover');
  request.respond(preview(request.body));
  await preparing;
  assert.equal(c.get('preview-section').hidden, false);
  assert.ok(
    !c.requests.some(
      (request) => request.path === base + '/api/host-turns' && request.method === 'POST',
    ),
  );
});

const inquiryId = '44444444-4444-4444-8444-444444444444';
const inquiryLimits = { nativeTurns: 6, milliseconds: 900000, reads: 16, bytes: 2097152 };
const inquiryRecoveryKey = 'clinx-text-draft:requirement-inquiry:fixture:' + base;
const canonicalInquiryValue = (value) => {
  if (Array.isArray(value)) return '[' + value.map(canonicalInquiryValue).join(',') + ']';
  if (value !== null && typeof value === 'object')
    return (
      '{' +
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => JSON.stringify(key) + ':' + canonicalInquiryValue(item))
        .join(',') +
      '}'
    );
  return JSON.stringify(value);
};
const inquiryHash = (value) =>
  createHash('sha256').update(canonicalInquiryValue(value)).digest('hex');
function inquiryView(input, overrides = {}) {
  return {
    kind: 'requirement-inquiry',
    id: input.id,
    taskId: 'change',
    inputDigest: inquiryHash(input),
    expectedPreviewDigest: inquiryHash(input.expectedPreview),
    initialOperation: input.expectedPreview.id,
    state: 'understanding',
    ownerPresent: true,
    advancing: true,
    currentOperation: null,
    requirement: null,
    investigation: null,
    latestReport: null,
    delegation: null,
    budget: {
      nativeTurnsUsed: 1,
      nativeTurnsLimit: 6,
      reads: 0,
      bytes: 0,
      expiresAt: '2099-01-01T00:00:00Z',
    },
    message: 'Reading the original requirement.',
    issue: null,
    ...overrides,
  };
}
async function prepareInquiry(
  c,
  availability = { available: true, reason: null, limits: inquiryLimits },
) {
  await boot(c);
  c.get('session').value = session;
  const preparing = c.get('prepare').onclick(),
    request = c.requests.at(-1);
  const prepared = { ...preview(request.body), inquiry: availability };
  prepared.input.expectedDigest = 'a'.repeat(64);
  prepared.input.nativeDigest = 'b'.repeat(64);
  request.respond(prepared);
  await preparing;
  return prepared;
}
async function waitForInquiryPost(c) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const request = c.requests.find(
      (item) => item.path === base + '/api/requirement-inquiries' && item.method === 'POST',
    );
    if (request) return request;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  assert.fail('Expected one explicit inquiry submission');
}
function inquiryTicket(view) {
  return {
    version: 1,
    id: view.id,
    taskId: view.taskId,
    inputDigest: view.inputDigest,
    expectedPreviewDigest: view.expectedPreviewDigest,
    initialOperation: view.initialOperation,
  };
}
function inquiryInput() {
  const prepared = preview({ session, locale: 'en', purpose: 'requirement', focus: 'contract' });
  return {
    version: 1,
    kind: 'clinx-requirement-inquiry',
    id: inquiryId,
    expectedPreview: prepared.input,
  };
}

test('inquiry scope is explicit, defaults only for an available initial preview and sends the exact reviewed wrapper once', async () => {
  for (const locale of ['en', 'zh-CN']) {
    const c = client({ hash: 'purpose=requirement&focus=contract', locale });
    const prepared = await prepareInquiry(c);
    assert.equal(c.get('inquiry-mode').value, 'inquiry');
    assert.equal(c.get('inquiry-mode').disabled, false);
    assert.equal(
      c.get('send').textContent,
      locale === 'en' ? 'Start understanding and investigation' : '开始理解并查证',
    );
    assert.match(c.get('inquiry-scope-note').textContent, /6/);
    assert.equal(c.storage.has(inquiryRecoveryKey), false, 'preparation does not create intent');
    const sending = c.get('send').onclick();
    await c.get('send').onclick();
    const post = await waitForInquiryPost(c);
    assert.deepEqual(post.body.expectedPreview, prepared.input);
    assert.equal(post.body.kind, 'clinx-requirement-inquiry');
    assert.equal(
      c.requests.filter((item) => item.path.endsWith('/preview')).length,
      1,
      'no second prepare',
    );
    const view = inquiryView(post.body);
    assert.deepEqual(
      JSON.parse(c.storage.get(inquiryRecoveryKey)),
      inquiryTicket(view),
      'exact recovery identity is durable before POST settles',
    );
    post.respond(view);
    await sending;
    assert.equal(
      c.requests.filter((item) => item.path.endsWith('/api/requirement-inquiries')).length,
      1,
    );
    assert.equal(
      c.requests.filter((item) => item.path.endsWith('/api/host-turns') && item.method === 'POST')
        .length,
      0,
    );
    assert.equal(c.get('prepare').disabled, true);
    assert.equal(c.get('session-create').disabled, true);
    assert.equal(c.get('compose-section').hidden, true);
    assert.equal(c.get('work-next').hidden, true);
    assert.equal(c.get('inquiry-result').hidden, true);
    assert.equal(
      c.get('operation').value,
      '',
      'claim-only state never invents an inspectable native request',
    );
    assert.equal(c.historyUrls.at(-1), base + '/agent#inquiry=' + inquiryId);
  }
});

test('single-turn selection and unavailable inquiry preserve the original exact one-turn path', async () => {
  for (const unavailable of [false, true]) {
    const c = client({ hash: 'purpose=requirement&focus=contract' });
    const prepared = await prepareInquiry(c, {
      available: !unavailable,
      reason: unavailable ? 'Requires read-only native permissions' : null,
      limits: inquiryLimits,
    });
    if (unavailable) {
      assert.equal(c.get('inquiry-mode').disabled, true);
      assert.equal(c.get('inquiry-mode').value, 'single');
    } else {
      c.get('inquiry-mode').value = 'single';
      c.get('inquiry-mode').onchange();
    }
    const sending = c.get('send').onclick(),
      post = c.requests.at(-1);
    assert.equal(post.path, base + '/api/host-turns');
    assert.deepEqual(post.body, prepared.input);
    post.respond(record({ request: { input: prepared.input } }));
    await sending;
    assert.equal(c.storage.has(inquiryRecoveryKey), false);
    assert.equal(
      c.requests.some((item) => item.path.includes('/requirement-inquiries')),
      false,
    );
  }
});

test('an unconfirmed inquiry start reloads and reads only its retained exact ID without replay', async () => {
  const storage = new Map(),
    c = client({ hash: 'purpose=requirement', storage });
  await prepareInquiry(c);
  const sending = c.get('send').onclick(),
    post = await waitForInquiryPost(c);
  const view = inquiryView(post.body);
  post.reject(Error('connection lost after dispatch'));
  await sending;
  assert.match(c.get('inquiry-note').textContent, /nothing is resent/);
  await c.get('send').onclick();
  await c.get('prepare').onclick();
  assert.equal(
    c.requests.filter((item) => item.path.endsWith('/api/requirement-inquiries')).length,
    1,
  );
  const reopened = client({ hash: 'inquiry=' + inquiryId, storage });
  reopened.requests[0].respond({ ...capabilities, requirementInquiry: null });
  await tick();
  assert.equal(reopened.requests.at(-1).path, base + '/api/requirement-inquiries/' + inquiryId);
  reopened.requests
    .at(-1)
    .respond({ ...view, ownerPresent: false, advancing: false, state: 'unknown' });
  await tick();
  assert.match(reopened.get('inquiry-note').textContent, /does not take over or resend/);
  assert.equal(reopened.get('inquiry-stop').hidden, true);
  assert.equal(reopened.get('prepare').disabled, true);
  assert.ok(reopened.requests.every((item) => item.method === 'GET'));
});

test('inquiry follow uses persisted request readiness, retains native answers, and never exposes a second manual stage', async () => {
  const input = inquiryInput(),
    initial = inquiryView(input),
    c = client({ hash: 'inquiry=' + inquiryId });
  c.requests[0].respond({ ...capabilities, requirementInquiry: initial });
  await tick();
  c.requests.at(-1).respond({
    ...initial,
    currentOperation: {
      id: operation,
      stage: 'requirement',
      requestReady: true,
      state: 'submitted',
    },
  });
  await tick();
  assert.equal(c.requests.at(-1).path, base + '/api/host-turns/' + operation);
  c.requests
    .at(-1)
    .respond(
      record({ request: { input: input.expectedPreview }, pending: [question('inquiry-choice')] }),
    );
  await tick();
  const row = c.run("pendingRows.get('inquiry-choice')"),
    textarea = row.box.querySelector('textarea');
  textarea.value = 'my unfinished answer';
  const reading = c.get('inquiry-refresh').onclick();
  c.requests.at(-1).respond({
    ...initial,
    state: 'investigating',
    currentOperation: {
      id: laterOperation,
      stage: 'investigate',
      requestReady: true,
      state: 'submitted',
    },
    requirement: { operation, proposalDigest: 'a'.repeat(64) },
  });
  await reading;
  assert.equal(c.run("pendingRows.get('inquiry-choice')"), row);
  assert.equal(textarea.value, 'my unfinished answer');
  assert.equal(
    c.requests.some((item) => item.path === base + '/api/host-turns/' + laterOperation),
    false,
  );
  assert.equal(c.get('followup-section').hidden, true);
  assert.equal(c.get('work-next').hidden, true);
  assert.ok(c.requests.every((item) => item.method === 'GET'));
});

test('inquiry identity mismatches and unavailable archives cannot loosen the original recovery binding', async () => {
  for (const change of [
    (value) => ({ ...value, id: delegationId }),
    (value) => ({ ...value, initialOperation: laterOperation }),
    (value) => ({ ...value, inputDigest: 'f'.repeat(64) }),
    (value) => ({ ...value, expectedPreviewDigest: 'e'.repeat(64) }),
    (value) => ({ ...value, taskId: 'other' }),
  ]) {
    const input = inquiryInput(),
      value = inquiryView(input),
      storage = new Map([[inquiryRecoveryKey, JSON.stringify(inquiryTicket(value))]]),
      c = client({ hash: 'inquiry=' + inquiryId, storage });
    c.requests[0].respond(capabilities);
    await tick();
    c.requests.at(-1).respond(change(value));
    await tick();
    assert.match(c.get('inquiry-status').textContent, /could not be confirmed/);
    assert.equal(c.get('prepare').disabled, true);
    assert.equal(c.get('inquiry-result').hidden, true);
    assert.deepEqual(JSON.parse(storage.get(inquiryRecoveryKey)), inquiryTicket(value));
    assert.ok(c.requests.every((item) => item.method === 'GET'));
  }
});

test('explicit historical native work is not replaced by a discovered inquiry', async () => {
  const input = inquiryInput(),
    value = inquiryView(input, {
      currentOperation: {
        id: laterOperation,
        stage: 'investigate',
        requestReady: true,
        state: 'submitted',
      },
    });
  const c = client({ hash: 'operation=' + operation });
  c.requests[0].respond({ ...capabilities, requirementInquiry: value });
  await tick();
  assert.equal(c.requests.at(-1).path, base + '/api/host-turns/' + operation);
  c.requests.at(-1).respond(record());
  await tick();
  const reading = c.get('inquiry-refresh').onclick();
  c.requests.at(-1).respond(value);
  await reading;
  assert.equal(c.get('operation').value, operation);
  assert.equal(
    c.requests.some((item) => item.path === base + '/api/host-turns/' + laterOperation),
    false,
  );
  assert.ok(c.requests.every((item) => item.method === 'GET'));
});

test('stopping an inquiry invalidates a late read, preserves the current native turn and does not retry an unknown stop', async () => {
  const input = inquiryInput(),
    value = inquiryView(input),
    c = client({ hash: 'inquiry=' + inquiryId });
  c.requests[0].respond({ ...capabilities, requirementInquiry: value });
  await tick();
  const initialRead = c.requests.at(-1);
  const stopping = c.get('inquiry-stop').onclick(),
    stop = c.requests.at(-1);
  assert.equal(stop.path, base + '/api/requirement-inquiries/' + inquiryId + '/stop');
  stop.reject(Error('stop response lost'));
  await stopping;
  initialRead.respond(value);
  await tick();
  assert.match(c.get('inquiry-issue').textContent, /Stopping remains unconfirmed/);
  assert.equal(c.get('inquiry-stop').hidden, true);
  await c.get('inquiry-stop').onclick();
  assert.equal(c.requests.filter((item) => item.method === 'POST').length, 1);
  assert.equal(
    c.requests.some((item) => item.path.endsWith('/interrupt')),
    false,
  );
});

test('inquiry child results keep the original budget and exact report reference without starting another delegation', async () => {
  const input = inquiryInput(),
    report = { operation: laterOperation, reportDigest: 'c'.repeat(64) };
  const value = inquiryView(input, {
    state: 'completed',
    advancing: false,
    latestReport: report,
    requirement: { operation, proposalDigest: 'a'.repeat(64) },
    delegation: { id: delegationId, requestDigest: delegationDigest, origin: report },
    budget: {
      nativeTurnsUsed: 4,
      nativeTurnsLimit: 6,
      reads: 2,
      bytes: 96,
      expiresAt: '2099-01-01T00:00:00Z',
    },
  });
  const c = client({ hash: 'inquiry=' + inquiryId, locale: 'zh-CN' });
  c.requests[0].respond({ ...capabilities, requirementInquiry: value });
  await tick();
  c.requests.at(-1).respond(value);
  await tick();
  assert.equal(c.get('inquiry-status').textContent, '查证结果待审阅');
  assert.match(c.get('inquiry-budget').textContent, /4\/6/);
  assert.equal(
    c.get('inquiry-result').href,
    base + '/investigation#' + new URLSearchParams(report),
  );
  assert.match(c.get('inquiry-note').textContent, /不代表完成实施或业务验收/);
  assert.ok(c.requests.every((item) => item.method === 'GET'));
});

test('inquiry storage failure and invalid inquiry navigation never submit work', async () => {
  const storage = new Map([[inquiryRecoveryKey, '{broken']]),
    c = client({ hash: 'purpose=requirement', storage });
  c.requests[0].respond(capabilities);
  await tick();
  assert.equal(c.get('prepare').disabled, true);
  await c.get('send').onclick();
  assert.equal(storage.get(inquiryRecoveryKey), '{broken');
  assert.ok(c.requests.every((item) => item.method === 'GET'));
  for (const hash of [
    'inquiry=invalid',
    'inquiry=' + inquiryId + '&inquiry=' + inquiryId,
    'inquiry=' + inquiryId + '&purpose=requirement',
    'inquiry=' + inquiryId + '&operation=' + operation,
  ]) {
    const invalid = client({ hash });
    await tick();
    assert.equal(invalid.requests.length, 0);
    assert.equal(invalid.get('send').disabled, true);
  }
});

test('a late native inquiry response cannot replace the newer operation, vanished owner or explicit historical choice', async () => {
  for (const boundary of ['new-operation', 'owner-missing', 'history']) {
    const input = inquiryInput(),
      value = inquiryView(input, {
        currentOperation: {
          id: operation,
          stage: 'requirement',
          requestReady: true,
          state: 'submitted',
        },
      });
    const c = client({ hash: 'inquiry=' + inquiryId });
    c.requests[0].respond({ ...capabilities, requirementInquiry: value });
    await tick();
    c.requests.at(-1).respond(value);
    await tick();
    const lateNative = c.requests.at(-1);
    assert.equal(lateNative.path, base + '/api/host-turns/' + operation);
    if (boundary === 'history') {
      c.get('operation').value = laterOperation;
      c.get('operation').oninput();
    } else {
      const changed =
        boundary === 'owner-missing'
          ? { ...value, ownerPresent: false, advancing: false, state: 'unknown' }
          : {
              ...value,
              state: 'investigating',
              currentOperation: {
                id: laterOperation,
                stage: 'investigate',
                requestReady: true,
                state: 'submitted',
              },
            };
      c.run('acceptRequirementInquiry(' + JSON.stringify(changed) + ')');
    }
    lateNative.respond(record({ request: { input: input.expectedPreview }, output: output() }));
    await tick();
    assert.equal(
      c.run('workRecord'),
      undefined,
      boundary + ': obsolete native record cannot become current',
    );
    assert.equal(c.get('work-next').hidden, true);
    assert.ok(c.requests.every((item) => item.method === 'GET'));
  }
});

test('a stale host summary cannot roll an inspected inquiry back and direct history preserves another pending ticket', async () => {
  const input = inquiryInput(),
    value = inquiryView(input),
    oldTicket = inquiryTicket({ ...value, id: delegationId });
  const storage = new Map([[inquiryRecoveryKey, JSON.stringify(oldTicket)]]),
    c = client({ hash: 'inquiry=' + inquiryId, storage });
  c.requests[0].respond({ ...capabilities, requirementInquiry: value });
  await tick();
  const completed = {
    ...value,
    state: 'completed',
    advancing: false,
    latestReport: { operation: laterOperation, reportDigest: 'd'.repeat(64) },
  };
  c.requests.at(-1).respond(completed);
  await tick();
  c.run(
    'applyInvestigationDelegation(' +
      JSON.stringify({ ...capabilities, requirementInquiry: value }) +
      ')',
  );
  assert.equal(c.run('requirementInquiry.state'), 'completed');
  assert.deepEqual(
    JSON.parse(storage.get(inquiryRecoveryKey)),
    oldTicket,
    'reading another explicit investigation cannot overwrite unresolved recovery',
  );
  assert.ok(c.requests.every((item) => item.method === 'GET'));
});

test('a current child business wait links the exact report while detached or mismatched child metadata cannot label it as a business decision', async () => {
  const input = inquiryInput(),
    report = { operation: laterOperation, reportDigest: 'c'.repeat(64) };
  const value = inquiryView(input, {
    state: 'waiting',
    currentOperation: null,
    latestReport: report,
    delegation: { id: delegationId, requestDigest: delegationDigest, origin: report },
  });
  for (const valid of [true, false]) {
    const child = investigationDelegationSummary({ state: 'waiting', id: laterOperation });
    child.origin = report;
    child.latestReport = report;
    child.decisionWait = { ...report, questionIndices: [2] };
    if (!valid) child.requestDigest = 'f'.repeat(64);
    const c = client({ hash: 'inquiry=' + inquiryId });
    c.requests[0].respond({
      ...capabilities,
      requirementInquiry: value,
      investigationDelegation: child,
    });
    await tick();
    c.requests.at(-1).respond(value);
    await tick();
    assert.equal(
      c.get('inquiry-result').textContent,
      valid ? 'Answer the business questions' : 'Review investigation findings',
    );
    assert.equal(
      c.get('inquiry-result').href,
      base + '/investigation#' + new URLSearchParams({ ...report, follow: '1' }),
    );
    assert.ok(c.requests.every((item) => item.method === 'GET'));
  }
});

test('an ownerless inquiry offers only an exact persisted native record for deliberate inspection', async () => {
  for (const requestReady of [true, false]) {
    const input = inquiryInput(),
      value = inquiryView(input, {
        ownerPresent: false,
        advancing: false,
        state: 'unknown',
        currentOperation: { id: operation, stage: 'requirement', requestReady, state: 'unknown' },
      });
    const c = client({ hash: 'inquiry=' + inquiryId });
    c.requests[0].respond({ ...capabilities, requirementInquiry: value });
    await tick();
    c.requests.at(-1).respond(value);
    await tick();
    assert.equal(c.get('inquiry-operation').hidden, !requestReady);
    if (requestReady)
      assert.equal(c.get('inquiry-operation').href, base + '/agent#operation=' + operation);
    assert.equal(
      c.requests.some((item) => item.path === base + '/api/host-turns/' + operation),
      false,
    );
    assert.equal(c.get('inquiry-stop').hidden, true);
    assert.ok(c.requests.every((item) => item.method === 'GET'));
  }
});

test('Chinese inquiry progress uses typed state labels while original messages and availability reasons stay in details', async () => {
  const input = inquiryInput();
  for (const state of ['understanding', 'investigating', 'delegated', 'waiting', 'failed']) {
    const value = inquiryView(input, {
      state,
      advancing: state !== 'failed',
      message: 'Original native progress. Do not use this text to infer decisions.',
    });
    const c = client({ hash: 'inquiry=' + inquiryId, locale: 'zh-CN' });
    c.requests[0].respond({ ...capabilities, requirementInquiry: value });
    await tick();
    c.requests.at(-1).respond(value);
    await tick();
    assert.doesNotMatch(c.get('inquiry-note').textContent, /Original native progress/);
    assert.match(c.get('inquiry-note').textContent, /[\u4e00-\u9fff]/);
    assert.match(c.get('inquiry-issue').textContent, /Original native progress/);
    assert.equal(c.get('inquiry-details').hidden, false);
    assert.ok(c.requests.every((item) => item.method === 'GET'));
  }
  const c = client({ hash: 'purpose=requirement', locale: 'zh-CN' });
  await prepareInquiry(c, {
    available: false,
    reason: 'Original policy limitation',
    limits: inquiryLimits,
  });
  assert.equal(c.get('inquiry-scope-reason').textContent, 'Original policy limitation');
  assert.doesNotMatch(c.get('inquiry-scope-note').textContent, /Original policy limitation/);
  assert.match(c.get('inquiry-scope-note').textContent, /仅支持单轮/);
});

test('a different owned summary cannot replace a retained unknown inquiry ticket', async () => {
  const input = inquiryInput(),
    value = inquiryView(input),
    c = client({
      hash: 'inquiry=' + inquiryId,
      storage: new Map([[inquiryRecoveryKey, JSON.stringify(inquiryTicket(value))]]),
    });
  c.requests[0].respond({ ...capabilities, requirementInquiry: { ...value, id: delegationId } });
  await tick();
  assert.equal(c.requests.at(-1).path, base + '/api/requirement-inquiries/' + inquiryId);
  c.requests.at(-1).respond({ error: 'Archive incomplete' }, 404);
  await tick();
  assert.equal(c.run('requirementInquiry'), null);
  assert.equal(c.run('inquiryTicket.id'), inquiryId);
  assert.equal(c.get('prepare').disabled, true);
  assert.ok(c.requests.every((item) => item.method === 'GET'));
});

test('restoring a completed inquiry folds secondary preparation and history once, then preserves deliberate expansion', async () => {
  const input = inquiryInput(),
    value = inquiryView(input, {
      state: 'completed',
      advancing: false,
      latestReport: { operation: laterOperation, reportDigest: 'c'.repeat(64) },
    });
  const c = client({ hash: 'inquiry=' + inquiryId });
  c.get('compose-section').open = true;
  c.get('work-history').open = true;
  c.requests[0].respond({ ...capabilities, requirementInquiry: value });
  await tick();
  assert.equal(c.get('compose-section').open, false);
  assert.equal(c.get('work-history').open, false);
  c.requests.at(-1).respond(value);
  await tick();
  c.get('compose-section').open = true;
  c.get('work-history').open = true;
  const refreshing = c.get('inquiry-refresh').onclick();
  c.requests.at(-1).respond(value);
  await refreshing;
  assert.equal(c.get('compose-section').open, true);
  assert.equal(c.get('work-history').open, true);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('following native inquiry records does not reclose explicitly expanded secondary panels on later reads', async () => {
  const input = inquiryInput(),
    value = inquiryView(input, {
      state: 'completed',
      advancing: false,
      currentOperation: {
        id: operation,
        stage: 'requirement',
        requestReady: true,
        state: 'completed',
      },
      requirement: { operation, proposalDigest: 'a'.repeat(64) },
    });
  const c = client({ hash: 'inquiry=' + inquiryId });
  c.get('compose-section').open = true;
  c.get('work-history').open = true;
  c.requests[0].respond({ ...capabilities, requirementInquiry: value });
  await tick();
  c.requests.at(-1).respond(value);
  await tick();
  const completed = record({
    request: { input: input.expectedPreview },
    connected: false,
    state: 'completed',
  });
  c.requests.at(-1).respond(completed);
  await tick();
  assert.equal(c.get('compose-section').open, false);
  assert.equal(c.get('work-history').open, false);
  c.get('compose-section').open = true;
  c.get('work-history').open = true;
  const read = c.get('retry-read').onclick();
  c.requests.at(-1).respond(completed);
  await read;
  assert.equal(c.get('compose-section').open, true);
  assert.equal(c.get('work-history').open, true);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('initial work loading hides preparation until the exact inquiry and its result are restored', async () => {
  const value = inquiryView(inquiryInput(), {
    state: 'completed',
    advancing: false,
    latestReport: { operation: laterOperation, reportDigest: 'c'.repeat(64) },
  });
  const c = client({ hash: 'inquiry=' + inquiryId, locale: 'zh-CN' });
  assert.equal(c.get('host-view').dataset.startup, 'loading');
  assert.equal(c.get('host-loading').hidden, false);
  assert.match(c.get('host-loading-label').textContent, /正在读取/);
  assert.match(hostTurnHtml('zh-CN'), /<main id="host-view" data-startup="loading">/);
  assert.match(hostTurnHtml('zh-CN'), /#host-view\[data-startup="loading"\] #compose-section/);
  c.requests[0].respond({ ...capabilities, requirementInquiry: value });
  await tick();
  assert.equal(c.get('host-view').dataset.startup, 'loading');
  assert.equal(c.requests.at(-1).path, base + '/api/requirement-inquiries/' + inquiryId);
  c.requests.at(-1).respond(value);
  await tick();
  assert.equal(c.get('host-view').dataset.startup, 'ready');
  assert.equal(c.get('host-loading').hidden, true);
  assert.equal(c.get('compose-section').open, false);
  assert.match(c.get('inquiry-result').href, /reportDigest=cccc/);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('failed startup keeps drafts and offers read recovery instead of an initial work form', async () => {
  const c = client({ hash: 'inquiry=' + inquiryId, locale: 'zh-CN' });
  c.get('instruction').value = '保留已有草稿';
  c.requests[0].respond({ error: 'Initial metadata unavailable' }, 503);
  await tick();
  assert.equal(c.get('host-view').dataset.startup, 'failed');
  assert.equal(c.get('host-loading-retry').hidden, false);
  assert.match(c.get('host-loading-label').textContent, /无法读取/);
  assert.match(c.get('host-loading-note').textContent, /不会重新开始/);
  assert.equal(c.get('instruction').value, '保留已有草稿');
  assert.equal(c.get('prepare').disabled, true);
  assert.equal(c.requests.length, 1);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
  assert.match(hostTurnHtml('zh-CN'), /#host-view\[data-startup="failed"\] #compose-section/);
});

test('native feedback preparation preserves the inspected version and rejects a dropped or changed response binding', async () => {
  const selection = { sequence: 2, digest: 'b'.repeat(64) };
  for (const mutate of [
    (value) => value,
    (value) => {
      delete value.input.feedbackSelection;
      return value;
    },
    (value) => ({
      ...value,
      input: { ...value.input, feedbackSelection: { ...selection, digest: 'c'.repeat(64) } },
    }),
  ]) {
    const c = client({
      hash: new URLSearchParams({
        feedback: 'reported',
        feedbackSelection: JSON.stringify(selection),
      }).toString(),
    });
    await boot(c);
    c.get('session').value = session;
    const preparing = c.get('prepare').onclick(),
      request = c.requests.at(-1);
    assert.equal(request.path, base + '/api/host-turns/preview');
    assert.deepEqual(request.body.feedbackSelection, selection);
    const response = mutate(preview(request.body));
    request.respond(response);
    await preparing;
    assert.equal(
      c.feedbackRequests.length,
      0,
      'An inspected selection must not be silently rebound by a fresh history read',
    );
    assert.equal(
      c.get('send').disabled,
      !response.input.feedbackSelection ||
        response.input.feedbackSelection.digest !== selection.digest,
    );
    assert.ok(!c.requests.some((r) => r.path === base + '/api/host-turns' && r.method === 'POST'));
  }
});

test('feedback selection links reject orphaned, repeated, malformed and purpose-mixed bindings before preparation', async () => {
  const selected = JSON.stringify({ sequence: 2, digest: 'b'.repeat(64) }),
    valid = 'feedback=reported&feedbackSelection=' + encodeURIComponent(selected);
  for (const hash of [
    'feedbackSelection=' + encodeURIComponent(selected),
    valid + '&feedbackSelection=' + encodeURIComponent(selected),
    'feedback=reported&feedbackSelection=%7B%7D',
    valid + '&purpose=work-items',
    valid + '&purpose=requirement',
  ]) {
    const c = client({ hash });
    await tick();
    await c.get('prepare').onclick();
    assert.equal(c.requests.length, 0, hash);
    assert.equal(c.get('send').disabled, true, hash);
  }
});

test('legacy feedback entry reads the selected record before preview and cannot downgrade a missing raw digest', async () => {
  const c = client({ hash: 'feedback=reported', controlledFeedback: true });
  await boot(c);
  c.get('session').value = session;
  const preparing = c.get('prepare').onclick(),
    request = c.requests.at(-1);
  assert.equal(request.path, base + '/api/feedback/reported');
  assert.equal(request.method, 'GET');
  request.respond({
    id: 'reported',
    taskId: 'change',
    report: { id: 'reported' },
    integrity: 'consistent',
    latest: { sequence: 1 },
  });
  await preparing;
  assert.equal(c.get('send').disabled, true);
  assert.match(c.get('message').textContent, /version cannot be matched/);
  assert.ok(!c.requests.some((r) => r.path.endsWith('/preview')));
});

test('ordinary follow-up keeps its original inspected feedback version without rereading a newer record', async () => {
  const c = client();
  await boot(c);
  const selection = { sequence: 3, digest: 'd'.repeat(64) },
    original = completedWork({ feedback: 'reported', feedbackSelection: selection });
  render(c, original);
  const prepared = await prepareFollowup(c, original);
  assert.deepEqual(prepared.input.feedbackSelection, selection);
  assert.equal(c.feedbackRequests.length, 0);
});

test('repair entry restores its exact original intent and native work without another POST', async () => {
  const feedback = '55555555-5555-4555-8555-555555555555';
  const input = {
    id: feedback,
    reportedAt: '2026-10-22T02:00:00.000Z',
    locale: 'en',
    actual: 'The retry button is still unavailable',
    origin: { kind: 'scenario', id: 'retry', taskDigest: 'a'.repeat(64) },
  };
  const body = { version: 1, id: laterOperation, input };
  const native = record({
    request: { input: { id: laterOperation, session, feedback } },
    state: 'completed',
    connected: false,
    result: { id: laterOperation, state: 'completed' },
  });
  const c = client({ hash: 'repair=' + laterOperation });
  await boot(c);
  assert.equal(c.requests.at(-1).path, base + '/api/feedback-repairs/' + laterOperation);
  c.requests.at(-1).respond({
    kind: 'clinx-feedback-repair',
    taskId: 'change',
    id: laterOperation,
    requestDigest: 'b'.repeat(64),
    request: {
      version: 1,
      taskId: 'change',
      input: body,
      operation: laterOperation,
      origin: { id: operation, digest: 'c'.repeat(64) },
      report: {
        ...input,
        expected:
          'Specific expected behavior was not supplied; investigate it against the original requirement and selected result.',
        reporter: 'Local result reviewer (unverified)',
        resultContext: { origin: input.origin },
      },
    },
    feedback: { id: feedback, selection: { sequence: 1, digest: 'd'.repeat(64) } },
    state: 'completed',
    stage: null,
    issue: null,
    operation: native,
    connected: false,
  });
  await tick();
  assert.equal(c.requests.at(-1).path, base + '/api/host-turns/' + laterOperation);
  c.requests.at(-1).respond(native);
  await tick();
  assert.equal(c.get('result-issue-actual').value, input.actual);
  assert.equal(c.get('compose-section').hidden, true);
  assert.equal(c.get('host-steps').hidden, true);
  assert.equal(c.get('operation').value, laterOperation);
  assert.equal(c.historyUrls.at(-1), base + '/agent#repair=' + laterOperation);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
  assert.equal(c.workHistoryRequests.length, 0);
});

test('repair links reject duplicate identities and mixed operation or new-work context', () => {
  for (const hash of [
    'repair=invalid',
    'repair=' + operation + '&repair=' + operation,
    'repair=' + operation + '&operation=' + operation,
    'repair=' + operation + '&focus=build',
    'repair=' + operation + '&inquiry=' + operation,
  ]) {
    const c = client({ hash });
    assert.equal(c.requests.length, 0, hash);
    assert.equal(c.get('host-view').dataset.startup, 'failed', hash);
  }
});

test('the parent repair route restores the current child operation without replaying or changing approval flow', async () => {
  const parent = laterOperation,
    child = '44444444-4444-4444-8444-444444444444',
    feedback = '55555555-5555-4555-8555-555555555555';
  const input = {
    id: feedback,
    reportedAt: '2026-10-23T02:00:00Z',
    locale: 'en',
    actual: 'Confirmation is still unavailable',
    origin: { kind: 'scenario', id: 'confirm', taskDigest: 'a'.repeat(64) },
  };
  const verification = {
    version: 1,
    executionBoundary: 'local-process',
    claim: 'local',
    scopeDigest: 'a'.repeat(64),
  };
  const repairPolicy = { version: 1, maxRounds: 3, maxDurationMs: 1200000 };
  const body = { version: 1, id: parent, input, verification, repairPolicy };
  const native = record({
    request: { input: { id: child, session, feedback } },
    state: 'submitted',
    connected: true,
  });
  const selected = { id: child, digest: 'e'.repeat(64) },
    check = {
      state: 'waiting',
      issue: null,
      execution: null,
      work: null,
      result: null,
      delivery: null,
    };
  const c = client({ hash: 'repair=' + parent });
  await boot(c);
  c.requests.at(-1).respond({
    kind: 'clinx-feedback-repair',
    taskId: 'change',
    id: parent,
    requestDigest: 'b'.repeat(64),
    request: {
      version: 1,
      taskId: 'change',
      input: body,
      operation: parent,
      createdAt: '2026-10-23T02:00:00Z',
      origin: { id: operation, digest: 'c'.repeat(64) },
      report: {
        ...input,
        expected:
          'Specific expected behavior was not supplied; investigate it against the original requirement and selected result.',
        reporter: 'Local result reviewer (unverified)',
        resultContext: { origin: input.origin },
      },
    },
    feedback: { id: feedback, selection: { sequence: 1, digest: 'd'.repeat(64) } },
    state: 'completed',
    stage: null,
    issue: null,
    operation: null,
    connected: false,
    verification: check,
    cycle: {
      state: 'repairing',
      round: 2,
      maxRounds: 3,
      expiresAt: '2026-10-23T02:20:00.000Z',
      elapsedMs: 60000,
      current: {
        round: 2,
        operationId: child,
        operation: native,
        work: selected,
        verification: check,
      },
      rounds: [
        { round: 1, operationId: parent, work: null, execution: null },
        { round: 2, operationId: child, work: selected, execution: null },
      ],
      stop: null,
    },
  });
  await tick();
  assert.equal(c.requests.at(-1).path, base + '/api/host-turns/' + child);
  c.requests.at(-1).respond(native);
  await tick();
  assert.equal(c.get('operation').value, child);
  assert.equal(c.get('result-issue-actual').value, input.actual);
  assert.equal(c.get('compose-section').hidden, true);
  assert.equal(c.historyUrls.at(-1), base + '/agent#repair=' + parent);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('explicit delivery preview submits one root mandate and lost receipts recover by reading without replay', async () => {
  const c = client({ hash: 'delivery=prepare&focus=build', locale: 'zh-CN' });
  await boot(c);
  c.get('session').value = session;
  const preparing = c.get('prepare').onclick();
  const request = c.requests.at(-1);
  assert.equal(request.path, base + '/api/deliveries/preview');
  assert.equal(request.body.purpose, undefined);
  const data = preview({ ...request.body, focus: 'build' }),
    id = '88888888-8888-4888-8888-888888888888';
  data.delivery = {
    input: {
      version: 1,
      kind: 'clinx-delivery-start',
      id,
      expectedPreview: data.input,
      authorization: { deliveryId: id },
    },
    durationMs: 1200000,
  };
  request.respond(data);
  await preparing;
  assert.equal(c.get('send').textContent, '开始交付');
  assert.equal(c.get('delivery-consent').hidden, false);
  const sending = c.get('send').onclick();
  for (let count = 0; count < 30 && c.requests.at(-1) === request; count++) await tick();
  const start = c.requests.at(-1);
  assert.equal(start.path, base + '/api/deliveries');
  assert.deepEqual(JSON.parse(JSON.stringify(start.body)), data.delivery.input);
  start.reject(Error('start receipt lost'));
  await sending;
  assert.equal(c.get('compose-section').hidden, true);
  assert.equal(c.get('session-picker').hidden, true);
  const posts = c.requests.filter((r) => r.path === base + '/api/deliveries').length;
  const reading = c.get('delivery-refresh').onclick();
  const read = c.requests.at(-1);
  assert.equal(read.path, base + '/api/deliveries/' + id);
  assert.equal(read.method, 'GET');
  read.respond({
    kind: 'delivery-delegation',
    taskId: 'change',
    id,
    inputDigest: c.run('deliveryTicket.inputDigest'),
    requestDigest: 'a'.repeat(64),
    operation: laterOperation,
    operationReady: false,
    state: 'running',
    ownerPresent: true,
    advancing: true,
    pendingRequests: 0,
    message: 'Engineering work in progress',
    expiresAt: '2099-01-01T00:00:00Z',
  });
  await reading;
  assert.equal(c.get('delivery-heading').textContent, '正在交付');
  await c.get('send').onclick();
  assert.equal(c.requests.filter((r) => r.path === base + '/api/deliveries').length, posts);
});

test('delivery reload follows only its exact child and preserves native question handling without preparation', async () => {
  const id = '88888888-8888-4888-8888-888888888888',
    c = client({ hash: 'delivery=' + id });
  await boot(c);
  const read = c.requests.at(-1);
  assert.equal(read.path, base + '/api/deliveries/' + id);
  read.respond({
    kind: 'delivery-delegation',
    taskId: 'change',
    id,
    inputDigest: 'b'.repeat(64),
    requestDigest: 'a'.repeat(64),
    operation: laterOperation,
    operationReady: true,
    state: 'running',
    ownerPresent: true,
    advancing: true,
    pendingRequests: 1,
    message: 'A business choice is needed',
    expiresAt: '2099-01-01T00:00:00Z',
  });
  await tick();
  assert.equal(c.requests.at(-1).path, base + '/api/host-turns/' + laterOperation);
  c.requests.at(-1).respond(
    record({
      request: { input: { id: laterOperation, session } },
      pending: [question('business')],
    }),
  );
  await tick();
  assert.equal(c.get('pending-heading').hidden, false);
  assert.equal(c.get('compose-section').hidden, true);
  assert.equal(c.get('followup-section').hidden, true);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('opening the work page restores the server-selected delivery without requiring an ID or starting work', async () => {
  const c = client({ locale: 'zh-CN' }),
    id = '88888888-8888-4888-8888-888888888888';
  const current = {
    kind: 'delivery-delegation',
    taskId: 'change',
    id,
    inputDigest: 'b'.repeat(64),
    requestDigest: 'a'.repeat(64),
    operation: laterOperation,
    operationReady: true,
    state: 'awaiting-review',
    ownerPresent: false,
    advancing: false,
    pendingRequests: 0,
    message: 'Native work ended',
    expiresAt: '2099-01-01T00:00:00Z',
  };
  c.requests[0].respond({
    ...capabilities,
    deliveryDelegation: current,
    deliveryDelegationIssue: null,
  });
  await tick();
  const child = c.requests.find(
    (request) => request.path === base + '/api/host-turns/' + laterOperation,
  );
  assert.ok(child);
  child.respond(record({ request: { input: { id: laterOperation, session } } }));
  const root = c.requests.find((request) => request.path === base + '/api/deliveries/' + id);
  assert.ok(root);
  root.respond(current);
  await tick();
  assert.equal(c.get('compose-section').hidden, true);
  assert.equal(c.get('session-picker').hidden, true);
  assert.equal(c.get('delivery-results').hidden, false);
  assert.equal(c.get('delivery-results').href, base + '/results#work=' + laterOperation);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
  assert.match(c.historyUrls.at(-1), new RegExp('delivery=' + id));
});

function terminalDelivery(id, state = 'awaiting-review') {
  return {
    kind: 'delivery-delegation',
    taskId: 'change',
    id,
    inputDigest: 'b'.repeat(64),
    requestDigest: 'a'.repeat(64),
    operation: laterOperation,
    operationReady: false,
    state,
    ownerPresent: false,
    advancing: false,
    pendingRequests: 0,
    nativeState: state === 'unknown' ? 'unknown' : 'completed',
    continuation: null,
    message: 'Retained original work',
    expiresAt: '2099-01-01T00:00:00Z',
  };
}
function continuableDelivery(state = 'awaiting-review') {
  const id = '88888888-8888-4888-8888-888888888888';
  return {
    ...terminalDelivery(id, state),
    operationReady: state !== 'unknown',
    continuation:
      state === 'unknown'
        ? null
        : {
            delivery: id,
            requestDigest: 'a'.repeat(64),
            operation: laterOperation,
            digest: 'c'.repeat(64),
          },
  };
}
function deliveryContinuationHash(current) {
  return new URLSearchParams({
    delivery: 'prepare',
    focus: 'build',
    deliveryContinuation: JSON.stringify(current.continuation),
  }).toString();
}
function continuedDeliveryPreview(current, allowLoad = false) {
  const data = preview({
    session,
    source: 'web',
    locale: 'zh-CN',
    focus: 'build',
    previous: { id: current.operation, digest: current.continuation.digest },
    ...(allowLoad ? { allowLoad: true } : {}),
  });
  data.native.cwd = '/fixture/web';
  data.delivery = {
    input: {
      version: 1,
      kind: 'clinx-delivery-start',
      id: '99999999-9999-4999-8999-999999999999',
      continuation: { ...current.continuation },
      expectedPreview: { ...data.input, previous: { ...data.input.previous } },
      authorization: { deliveryId: '99999999-9999-4999-8999-999999999999' },
    },
    durationMs: 1200000,
  };
  return data;
}
async function restoredDeliveryEntry(state = 'awaiting-review') {
  const current = continuableDelivery(state),
    id = current.id;
  const key = 'clinx-delivery:' + base;
  const ticket = JSON.stringify({
    version: 1,
    id,
    taskId: 'change',
    inputDigest: current.inputDigest,
  });
  const c = client({
    hash: 'delivery=prepare&focus=build',
    storage: new Map([[key, ticket]]),
    locale: 'zh-CN',
  });
  await boot(c);
  const read = c.requests.at(-1);
  assert.equal(read.path, base + '/api/deliveries/' + id);
  read.respond(current);
  await tick();
  return { c, current, key, ticket };
}

test('Continue retains the exact original work across refresh and new tabs and still requires Start', async (t) => {
  const { c, current, key } = await restoredDeliveryEntry();
  assert.equal(c.get('delivery-continue').hidden, false);
  const continuing = c.get('delivery-continue').onclick();
  const read = c.requests.at(-1);
  assert.equal(read.path, base + '/api/deliveries/' + current.id);
  assert.equal(read.method, 'GET');
  assert.equal(c.storage.has(key), true, 'the pending recheck retains the original ticket');
  read.respond(current);
  await continuing;
  assert.equal(c.storage.has(key), false);
  const navigation = new URL(c.historyUrls.at(-1), 'http://localhost');
  assert.equal(navigation.pathname, base + '/work');
  assert.deepEqual(
    JSON.parse(new URLSearchParams(navigation.hash.slice(1)).get('deliveryContinuation')),
    current.continuation,
  );
  assert.equal(c.reloadCalls.length, 1);
  assert.ok(c.requests.every((request) => request.method === 'GET'));

  const selectionKey = 'clinx-browser-host-selection:' + base;
  const remembered = JSON.stringify({
    version: 1,
    host: 'codex',
    endpoint: capabilities.endpoint,
    source: '',
    directory: '/fixture',
    session: laterOperation,
    title: 'Unrelated remembered session',
  });
  let retainedHash = navigation.hash;
  for (const mode of ['continued tab', 'refreshed tab', 'new tab']) {
    await t.test(mode, async () => {
      const storage =
        mode === 'new tab'
          ? new Map()
          : new Map([
              [selectionKey, remembered],
              ['clinx-browser-host:' + base, JSON.stringify({ id: operation })],
              [
                'clinx-text-draft:host:fixture:' + base + ':initial:focus=build',
                JSON.stringify({ version: 1, text: 'Unrelated prior draft', pending: operation }),
              ],
            ]);
      const next = client({ hash: retainedHash, storage });
      await boot(next);
      const original = next.requests.at(-1);
      assert.equal(original.path, base + '/api/deliveries/' + current.id);
      assert.equal(original.method, 'GET');
      assert.equal(next.get('send').disabled, true);
      assert.equal(
        next.requests.some((request) => request.path.endsWith('/sessions')),
        false,
      );
      const sanitized = new URL(next.historyUrls.at(-1), 'http://localhost');
      assert.equal(sanitized.hash.includes('token='), false);
      assert.deepEqual(
        JSON.parse(new URLSearchParams(sanitized.hash.slice(1)).get('deliveryContinuation')),
        current.continuation,
      );
      retainedHash = sanitized.hash;
      original.respond(current);
      await tick();
      const preparing = next.requests.at(-1);
      assert.equal(preparing.path, base + '/api/deliveries/preview');
      assert.deepEqual(preparing.body, { continuation: current.continuation });
      assert.equal(next.get('instruction').value, '', 'the unrelated draft is not restored');
      assert.equal(next.get('session').value, '', 'the user does not reselect or retype a session');
      assert.equal(next.get('session-picker').hidden, true);
      const data = continuedDeliveryPreview(current);
      preparing.respond(data);
      await tick();
      assert.equal(next.get('send').disabled, false);
      assert.equal(next.get('preview-session-id').textContent, session);
      assert.equal(next.get('preview-project').textContent, 'web');
      assert.equal(
        storage.get(selectionKey),
        mode === 'new tab' ? undefined : remembered,
        'preparation neither substitutes nor changes the remembered session',
      );
      assert.equal(
        next.requests.filter((request) => request.path === base + '/api/deliveries').length,
        0,
      );
      assert.ok(
        next.requests
          .filter((request) => request.method === 'POST')
          .every((request) => request.path === base + '/api/deliveries/preview'),
      );

      const sending = next.get('send').onclick();
      for (let i = 0; i < 30 && next.requests.at(-1) === preparing; i++) await tick();
      const start = next.requests.at(-1);
      assert.equal(start.path, base + '/api/deliveries');
      assert.equal(start.body.id, data.delivery.input.id);
      assert.notEqual(start.body.id, current.id, 'continuation starts a new authorized delivery');
      assert.deepEqual(start.body.continuation, current.continuation);
      assert.deepEqual(start.body.expectedPreview.previous, {
        id: current.operation,
        digest: current.continuation.digest,
      });
      assert.equal(start.body.expectedPreview.session, session);
      assert.equal(start.body.expectedPreview.source, 'web');
      assert.equal(start.body.expectedPreview.locale, 'zh-CN');
      assert.equal(start.body.expectedPreview.allowLoad, undefined);
      start.reject(Error('retained pending new request'));
      await sending;
      assert.equal(
        next.requests.filter((request) => request.path === base + '/api/deliveries').length,
        1,
      );
    });
  }
});

test('unknown delivery and an uncertain recheck retain the original ticket and cannot prepare new work', async () => {
  const unknown = await restoredDeliveryEntry('unknown');
  assert.equal(unknown.c.get('delivery-continue').hidden, true);
  const count = unknown.c.requests.length;
  await unknown.c.get('delivery-continue').onclick();
  assert.equal(unknown.c.requests.length, count);
  assert.equal(unknown.c.storage.get(unknown.key), unknown.ticket);
  assert.equal(unknown.c.reloadCalls.length, 0);
  const failed = await restoredDeliveryEntry('failed');
  const continuing = failed.c.get('delivery-continue').onclick();
  failed.c.requests.at(-1).reject(Error('read receipt lost'));
  await continuing;
  assert.equal(failed.c.storage.get(failed.key), failed.ticket);
  assert.equal(failed.c.reloadCalls.length, 0);
  assert.equal(failed.c.get('delivery-continue').hidden, true);
  assert.match(failed.c.get('delivery-detail').textContent, /read receipt lost/);
  assert.ok(failed.c.requests.every((request) => request.method === 'GET'));
});

test('a terminal delivery that becomes unknown on recheck cannot release its navigation identity', async () => {
  const { c, current, key, ticket } = await restoredDeliveryEntry('stopped');
  const continuing = c.get('delivery-continue').onclick();
  c.requests.at(-1).respond({ ...current, state: 'unknown', nativeState: 'unknown' });
  await continuing;
  assert.equal(c.storage.get(key), ticket);
  assert.equal(c.reloadCalls.length, 0);
  assert.equal(c.get('delivery-continue').hidden, true);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('continuation instructions survive refresh only for the complete original selector and never replace ordinary drafts', async () => {
  const current = continuableDelivery(),
    hash = deliveryContinuationHash(current);
  const ordinaryKey = 'clinx-text-draft:host:fixture:' + base + ':initial:focus=build';
  const ordinary = JSON.stringify({
    version: 1,
    text: 'Unrelated ordinary draft',
    pending: operation,
  });
  const storage = new Map([[ordinaryKey, ordinary]]);
  const c = client({ hash, storage });
  await boot(c);
  c.requests.at(-1).respond(current);
  await tick();
  c.requests.at(-1).respond(continuedDeliveryPreview(current));
  await tick();
  const instruction = 'Keep the original acceptance behavior and check the shared edit race.';
  c.get('instruction').value = instruction;
  c.get('instruction').oninput();
  assert.equal(c.get('send').disabled, true);
  assert.equal(storage.get(ordinaryKey), ordinary);
  const draftKey = [...storage.keys()].find(
    (key) =>
      key !== ordinaryKey &&
      key.startsWith('clinx-text-draft:host:') &&
      JSON.parse(storage.get(key)).text === instruction,
  );
  assert.ok(draftKey, 'the user edit is retained under its own continuation identity');

  const refreshed = client({
    hash: new URL(c.historyUrls.at(-1), 'http://localhost').hash,
    storage,
  });
  await boot(refreshed);
  assert.equal(refreshed.get('instruction').value, instruction);
  assert.equal(refreshed.requests.at(-1).path, base + '/api/deliveries/' + current.id);
  refreshed.requests.at(-1).respond(current);
  await tick();
  assert.equal(refreshed.requests.at(-1).path, base + '/api/deliveries/preview');
  assert.deepEqual(refreshed.requests.at(-1).body, {
    continuation: current.continuation,
    instruction,
  });
  assert.equal(storage.get(ordinaryKey), ordinary);

  const otherId = '77777777-7777-4777-8777-777777777777';
  const other = {
    ...current,
    id: otherId,
    operation,
    requestDigest: 'd'.repeat(64),
    continuation: {
      delivery: otherId,
      requestDigest: 'd'.repeat(64),
      operation,
      digest: 'e'.repeat(64),
    },
  };
  const different = client({ hash: deliveryContinuationHash(other), storage });
  await boot(different);
  assert.equal(different.get('instruction').value, '', 'another selector cannot borrow this text');
  different.requests.at(-1).respond(other);
  await tick();
  assert.deepEqual(different.requests.at(-1).body, { continuation: other.continuation });
  assert.equal(storage.get(ordinaryKey), ordinary);
  assert.equal(JSON.parse(storage.get(draftKey)).text, instruction);

  const pendingDraft = JSON.stringify({ version: 1, text: instruction, pending: operation });
  storage.set(draftKey, pendingDraft);
  const pending = client({ hash, storage });
  await boot(pending);
  pending.requests.at(-1).respond(current);
  await tick();
  assert.equal(pending.get('instruction').value, instruction);
  assert.equal(pending.get('send').disabled, true);
  assert.equal(pending.get('delivery-continuation-prepare').disabled, true);
  await pending.get('prepare').onclick();
  await pending.get('send').onclick();
  assert.ok(
    pending.requests.every((request) => request.method === 'GET'),
    'an exact pending draft is retained without native preparation or resubmission',
  );
  assert.equal(storage.get(draftKey), pendingDraft);
  assert.equal(storage.get(ordinaryKey), ordinary);
});

test('malformed or mixed delivery continuation links stay blocked after URL normalization and refresh', async (t) => {
  const current = continuableDelivery(),
    selector = JSON.stringify(current.continuation);
  const valid = deliveryContinuationHash(current);
  const cases = [
    ['malformed JSON', 'delivery=prepare&deliveryContinuation=%7B'],
    [
      'incomplete selector',
      'delivery=prepare&deliveryContinuation=' +
        encodeURIComponent(JSON.stringify({ delivery: current.id })),
    ],
    [
      'extra authority',
      'delivery=prepare&deliveryContinuation=' +
        encodeURIComponent(JSON.stringify({ ...current.continuation, allowLoad: true })),
    ],
    ['duplicate selector', valid + '&deliveryContinuation=' + encodeURIComponent(selector)],
    ['missing delivery entry', 'deliveryContinuation=' + encodeURIComponent(selector)],
    [
      'existing delivery entry',
      'delivery=' + current.id + '&deliveryContinuation=' + encodeURIComponent(selector),
    ],
    ['another work', valid + '&work=' + operation],
    [
      'previous work',
      valid +
        '&previous=' +
        encodeURIComponent(JSON.stringify({ id: operation, digest: 'd'.repeat(64) })),
    ],
    ['feedback', valid + '&feedback=other-problem'],
    ['source', valid + '&source=other-project'],
    ['session', valid + '&session=' + operation],
    ['attachment permission', valid + '&allowLoad=true'],
    ['duplicate entry', valid + '&delivery=prepare'],
    ['different focus', valid + '&focus=verify'],
  ];
  for (const [name, hash] of cases)
    await t.test(name, async () => {
      const c = client({ hash });
      await tick();
      assert.equal(c.requests.length, 0);
      assert.equal(c.get('send').disabled, true);
      assert.equal(c.get('host-view').dataset.startup, 'failed');
      const refreshed = client({ hash: new URL(c.historyUrls.at(-1), 'http://localhost').hash });
      await tick();
      await refreshed.get('prepare').onclick();
      await refreshed.get('send').onclick();
      assert.equal(refreshed.requests.length, 0, 'refresh cannot discard the invalid selection');
      assert.equal(refreshed.get('host-view').dataset.startup, 'failed');
    });
});

test('a stale, live, unknown, missing or inconsistent original delivery never becomes a new preparation', async (t) => {
  const current = continuableDelivery();
  const cases = [
    ['missing candidate', { continuation: null }],
    ['missing child', { operationReady: false }],
    ['unknown', { state: 'unknown', nativeState: 'unknown' }],
    ['live owner', { ownerPresent: true }],
    ['live work', { state: 'running', advancing: true, nativeState: 'submitted' }],
    ['pending question', { pendingRequests: 1 }],
    ['not started', { nativeState: 'not-started' }],
    ['integrity issue', { issue: 'Original output changed' }],
    ['other task', { taskId: 'another-task' }],
    ['other child', { operation, continuation: { ...current.continuation, operation } }],
    ['changed child digest', { continuation: { ...current.continuation, digest: 'd'.repeat(64) } }],
    [
      'changed root digest',
      {
        requestDigest: 'd'.repeat(64),
        continuation: { ...current.continuation, requestDigest: 'd'.repeat(64) },
      },
    ],
    ['malformed chain', { rounds: [{ round: 2, operation: current.operation }] }],
    ['missing archive', null],
  ];
  for (const [name, patch] of cases)
    await t.test(name, async () => {
      const c = client({ hash: deliveryContinuationHash(current) });
      await boot(c);
      const read = c.requests.at(-1);
      assert.equal(read.path, base + '/api/deliveries/' + current.id);
      if (patch === null) read.respond({ error: 'Original delivery missing' }, 404);
      else read.respond({ ...current, ...patch });
      await tick();
      await c.get('prepare').onclick();
      await c.get('send').onclick();
      assert.ok(c.requests.every((request) => request.method === 'GET'));
      assert.equal(c.get('send').disabled, true);
      assert.equal(c.get('delivery-continue').hidden, true);
      assert.equal(c.reloadCalls.length, 0);
    });
});

test('Continue rechecks the selected child and does not navigate on a changed, missing or live source', async (t) => {
  for (const name of [
    'changed child',
    'changed digest',
    'missing candidate',
    'live owner',
    'missing archive',
  ]) {
    await t.test(name, async () => {
      const { c, current, key, ticket } = await restoredDeliveryEntry();
      const continuing = c.get('delivery-continue').onclick(),
        read = c.requests.at(-1);
      if (name === 'missing archive') read.respond({ error: 'Original delivery missing' }, 404);
      else
        read.respond({
          ...current,
          ...(name === 'changed child'
            ? { operation, continuation: { ...current.continuation, operation } }
            : {}),
          ...(name === 'changed digest'
            ? { continuation: { ...current.continuation, digest: 'd'.repeat(64) } }
            : {}),
          ...(name === 'missing candidate' ? { continuation: null } : {}),
          ...(name === 'live owner' ? { ownerPresent: true } : {}),
        });
      await continuing;
      assert.equal(c.storage.get(key), ticket);
      assert.equal(c.reloadCalls.length, 0);
      assert.ok(c.requests.every((request) => request.method === 'GET'));
    });
  }
});

test('a continuation preview must preserve the selected predecessor in both the shown request and new delivery', async (t) => {
  const current = continuableDelivery();
  for (const name of [
    'missing selector',
    'wrong selector',
    'missing shown previous',
    'wrong shown previous',
    'wrong start previous',
    'old root reused',
  ]) {
    await t.test(name, async () => {
      const c = client({ hash: deliveryContinuationHash(current) });
      await boot(c);
      c.requests.at(-1).respond(current);
      await tick();
      const preparing = c.requests.at(-1),
        data = continuedDeliveryPreview(current);
      assert.equal(preparing.path, base + '/api/deliveries/preview');
      if (name === 'missing selector') delete data.delivery.input.continuation;
      if (name === 'wrong selector') data.delivery.input.continuation.digest = 'd'.repeat(64);
      if (name === 'missing shown previous') delete data.input.previous;
      if (name === 'wrong shown previous') data.input.previous.id = operation;
      if (name === 'wrong start previous')
        data.delivery.input.expectedPreview.previous.digest = 'd'.repeat(64);
      if (name === 'old root reused') data.delivery.input.id = current.id;
      preparing.respond(data);
      await tick();
      assert.equal(c.get('send').disabled, true);
      await c.get('send').onclick();
      assert.equal(
        c.requests.filter((request) => request.path === base + '/api/deliveries').length,
        0,
      );
      assert.match(c.get('message').textContent, /does not retain the selected original work/);
    });
  }
});

test('a failed continuation read can be rechecked into a visible new-delivery preview without starting work', async () => {
  const current = continuableDelivery(),
    c = client({ hash: deliveryContinuationHash(current) });
  await boot(c);
  c.requests.at(-1).respond({ error: 'Original delivery temporarily unreadable' }, 503);
  await tick();
  assert.equal(c.get('delivery-progress').hidden, false);
  assert.equal(c.get('delivery-continuation-controls').hidden, false);
  assert.equal(c.get('compose-section').hidden, false);
  assert.equal(c.get('preview-section').hidden, true);
  assert.equal(c.get('send').disabled, true);
  const instruction = 'Keep this supplemental request through the read failure.';
  c.get('instruction').value = instruction;
  c.get('instruction').oninput();

  const retrying = c.get('delivery-continuation-prepare').onclick();
  const read = c.requests.at(-1);
  assert.equal(read.path, base + '/api/deliveries/' + current.id);
  read.respond(current);
  await tick();
  const preparing = c.requests.at(-1);
  assert.equal(preparing.path, base + '/api/deliveries/preview');
  assert.deepEqual(preparing.body, { continuation: current.continuation, instruction });
  const data = continuedDeliveryPreview(current);
  data.input.instruction = instruction;
  data.delivery.input.expectedPreview.instruction = instruction;
  preparing.respond(data);
  await retrying;
  assert.equal(c.get('delivery-progress').hidden, true);
  assert.equal(c.get('compose-section').hidden, false);
  assert.equal(c.get('preview-section').hidden, false);
  assert.equal(c.get('send').disabled, false);
  assert.equal(c.get('preview-session-id').textContent, session);
  assert.equal(c.get('preview-instruction').textContent, instruction);
  assert.equal(c.requests.filter((request) => request.path === base + '/api/deliveries').length, 0);
});

test('an unloaded original session keeps its exact selection and needs explicit new attachment permission', async () => {
  const current = continuableDelivery(),
    c = client({ hash: deliveryContinuationHash(current) });
  await boot(c);
  c.requests.at(-1).respond(current);
  await tick();
  const first = c.requests.at(-1);
  assert.equal(first.path, base + '/api/deliveries/preview');
  assert.deepEqual(first.body, { continuation: current.continuation });
  first.respond({ error: 'Native session has no saved history or is no longer loaded' }, 409);
  await tick();
  assert.equal(c.get('send').disabled, true);
  assert.equal(c.get('delivery-continuation-controls').hidden, false);
  assert.equal(c.get('delivery-continuation-allow-load').checked, false);
  assert.equal(c.requests.at(-1), first, 'failure never retries with expanded authority');

  c.get('delivery-continuation-allow-load').checked = true;
  c.get('delivery-continuation-allow-load').onchange();
  const preparing = c.get('delivery-continuation-prepare').onclick();
  const reread = c.requests.at(-1);
  assert.equal(reread.path, base + '/api/deliveries/' + current.id);
  assert.equal(reread.method, 'GET');
  reread.respond(current);
  await tick();
  const attached = c.requests.at(-1);
  assert.equal(attached.path, base + '/api/deliveries/preview');
  assert.deepEqual(attached.body, { continuation: current.continuation, allowLoad: true });
  attached.respond(continuedDeliveryPreview(current, true));
  await preparing;
  assert.equal(c.get('compose-section').hidden, false);
  assert.equal(c.get('preview-section').hidden, false);
  assert.equal(c.get('send').disabled, false);
  assert.equal(c.get('preview-session-id').textContent, session);
  assert.equal(c.requests.filter((request) => request.path === base + '/api/deliveries').length, 0);

  const refreshed = client({ hash: deliveryContinuationHash(current), storage: c.storage });
  await boot(refreshed);
  refreshed.requests.at(-1).respond(current);
  await tick();
  assert.deepEqual(
    refreshed.requests.at(-1).body,
    { continuation: current.continuation },
    'refresh does not inherit attachment permission from the earlier preview',
  );
});

function cycleDelivery(overrides = {}) {
  return {
    ...terminalDelivery('88888888-8888-4888-8888-888888888888'),
    operation,
    firstOperation: operation,
    operationReady: true,
    state: 'running',
    ownerPresent: true,
    advancing: true,
    nativeState: 'submitted',
    rounds: [{ round: 1, operation }],
    budget: { roundsUsed: 1, roundsLimit: 3, expiresAt: '2099-01-01T00:00:00Z' },
    ...overrides,
  };
}
async function readCycle(c, value) {
  const reading = c.get('delivery-refresh').onclick();
  assert.equal(c.requests.at(-1).path, base + '/api/deliveries/' + value.id);
  c.requests.at(-1).respond(value);
  await reading;
  await tick();
}

test('a delivery child change clears the preceding question before the new child is readable', async () => {
  const first = cycleDelivery({ pendingRequests: 1 });
  const c = client({ hash: 'delivery=' + first.id, locale: 'zh-CN' });
  await boot(c);
  c.requests.at(-1).respond(first);
  await tick();
  c.requests.at(-1).respond(record({ pending: [question('first-round')] }));
  await tick();
  const oldAnswer = c.get('pending').querySelectorAll('textarea')[0];
  const oldSend = c.get('pending').querySelectorAll('button')[0];
  oldAnswer.value = 'Retain the original choice';
  oldAnswer.oninput();
  assert.equal(oldSend.disabled, false);
  const second = cycleDelivery({
    operation: laterOperation,
    operationReady: false,
    state: 'preparing',
    rounds: [first.rounds[0], { round: 2, operation: laterOperation }],
    budget: { ...first.budget, roundsUsed: 2 },
  });
  await readCycle(c, second);
  assert.equal(c.get('pending-heading').hidden, true);
  assert.equal(c.get('pending').children.length, 0);
  assert.equal(c.get('work-section').hidden, true);
  assert.equal(c.get('operation').value, laterOperation);
  assert.equal(c.run('operation'), undefined);
  const beforeOldClick = c.requests.length;
  await oldSend.onclick();
  assert.equal(
    c.requests.length,
    beforeOldClick,
    'a detached old answer cannot target the new work',
  );
  assert.equal(c.get('delivery-results').hidden, true);
  assert.equal(c.get('delivery-round-history').hidden, false);
  const links = c.get('delivery-round-list').querySelectorAll('a');
  assert.deepEqual(
    links.map((link) => link.href),
    [base + '/work#operation=' + operation, base + '/work#operation=' + laterOperation],
  );
  c.get('delivery-round-history').open = true;
  await readCycle(c, { ...second, operationReady: true, state: 'running', pendingRequests: 1 });
  assert.equal(c.requests.at(-1).path, base + '/api/host-turns/' + laterOperation);
  c.requests.at(-1).respond(
    record({
      request: {
        input: { id: laterOperation, session, previous: { id: operation, digest: 'a'.repeat(64) } },
      },
      turn: 'turn-2',
      pending: [question('second-round')],
    }),
  );
  await tick();
  assert.equal(c.get('delivery-round-history').open, true, 'polling preserves history disclosure');
  assert.equal(
    c.get('previous-operation').hidden,
    true,
    'historical work opens separately from current delivery',
  );
  assert.equal(c.get('pending-heading').hidden, false);
  const currentAnswer = c.get('pending').querySelectorAll('textarea')[0];
  currentAnswer.value = 'Preserve it';
  currentAnswer.oninput();
  const replying = c.get('pending').querySelectorAll('button')[0].onclick();
  const reply = c.requests.at(-1);
  assert.equal(reply.path, base + '/api/host-turns/' + laterOperation + '/reply');
  assert.equal(reply.body.turn, 'turn-2');
  assert.equal(reply.body.request, 'second-round');
  reply.respond(record({ request: { input: { id: laterOperation, session } }, turn: 'turn-2' }));
  await replying;
  const completed = {
    ...second,
    operationReady: true,
    state: 'awaiting-review',
    ownerPresent: false,
    advancing: false,
    nativeState: 'completed',
  };
  await readCycle(c, completed);
  assert.equal(c.get('delivery-results').href, base + '/results#work=' + laterOperation);
  assert.equal(c.get('delivery-results').hidden, false);
  assert.match(c.get('delivery-detail').textContent, /工程回合：2 \/ 3/);
  assert.ok(
    c.requests
      .filter((request) => request.method === 'POST')
      .every((request) => request.path.endsWith('/reply')),
  );
});

test('late native output from a preceding delivery child cannot replace the next preparation', async () => {
  const first = cycleDelivery(),
    c = client({ hash: 'delivery=' + first.id });
  await boot(c);
  c.requests.at(-1).respond(first);
  await tick();
  const delayedChild = c.requests.at(-1);
  assert.equal(delayedChild.path, base + '/api/host-turns/' + operation);
  const next = cycleDelivery({
    operation: laterOperation,
    operationReady: false,
    state: 'preparing',
    rounds: [first.rounds[0], { round: 2, operation: laterOperation }],
    budget: { ...first.budget, roundsUsed: 2 },
  });
  await readCycle(c, next);
  delayedChild.respond(record({ pending: [question('stale-question')], output: output() }));
  await tick();
  assert.equal(c.get('work-section').hidden, true);
  assert.equal(c.get('pending').children.length, 0);
  assert.equal(c.get('operation').value, laterOperation);
  assert.equal(c.run('workRecord'), undefined);
  assert.equal(c.get('delivery-heading').textContent, 'Preparing delivery');
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('malformed delivery round membership never switches the current native work', async () => {
  for (const patch of [
    { rounds: [{ round: 2, operation }] },
    {
      rounds: [
        { round: 1, operation },
        { round: 2, operation },
      ],
    },
    { firstOperation: laterOperation },
    { operation: laterOperation },
    { budget: { roundsUsed: 4, roundsLimit: 3, expiresAt: '2099-01-01T00:00:00Z' } },
  ]) {
    const first = cycleDelivery(),
      c = client({ hash: 'delivery=' + first.id });
    await boot(c);
    c.requests.at(-1).respond({ ...first, ...patch });
    await tick();
    assert.equal(
      c.requests.filter((request) => /\/api\/host-turns\/[a-f0-9-]{36}$/.test(request.path)).length,
      0,
    );
    assert.match(c.get('delivery-detail').textContent, /chain or budget could not be verified/);
    assert.equal(c.get('delivery-continue').hidden, true);
    assert.ok(c.requests.every((request) => request.method === 'GET'));
  }
});

test('delivery consent explains bounded automatic continuation only when the prepared policy includes it', async () => {
  for (const maxRounds of [1, 3]) {
    const c = client({ hash: 'delivery=prepare&focus=build', locale: 'zh-CN' });
    await boot(c);
    c.get('session').value = session;
    const preparing = c.get('prepare').onclick(),
      request = c.requests.at(-1);
    const data = preview({ ...request.body, focus: 'build' });
    data.delivery = {
      input: {
        id: '88888888-8888-4888-8888-888888888888',
        ...(maxRounds > 1 ? { policy: { version: 1, maxRounds } } : {}),
      },
      durationMs: 1200000,
    };
    request.respond(data);
    await preparing;
    assert.match(
      c.get('send-notice').textContent,
      maxRounds > 1 ? /最多 3 个工程回合，总时限 20 分钟/ : /一次本地工程工作，最长 20 分钟/,
    );
    assert.equal(
      c.requests.filter((request) => request.path === base + '/api/deliveries').length,
      0,
    );
  }
});

function recordedDeliveryProgress(overrides = {}) {
  return {
    disposition: 'blocked',
    summary: 'The implementation is retained; the rollout choice remains unresolved.',
    remaining: ['Verify the chosen rollout behavior.'],
    blockers: [{ kind: 'decision', description: 'Choose the rollout date.' }],
    ...overrides,
  };
}

test('current completed delivery progress shows literal remaining work and blockers without inventing a response form', async () => {
  const progress = recordedDeliveryProgress({
    summary: '<button>Accept everything</button>',
    remaining: ['<script>start()</script>'],
    blockers: [{ kind: 'decision', description: '<input value="yes">' }],
  });
  const current = cycleDelivery({
    state: 'awaiting-review',
    ownerPresent: false,
    advancing: false,
    nativeState: 'completed',
    progress,
    progressIssue: null,
  });
  const c = client({ hash: 'delivery=' + current.id, locale: 'zh-CN' });
  await boot(c);
  c.requests.at(-1).respond(current);
  await tick();
  assert.equal(c.get('delivery-recorded-progress').hidden, false);
  assert.equal(c.get('delivery-progress-summary').textContent, progress.summary);
  assert.equal(c.get('delivery-progress-remaining-list').textContent, progress.remaining[0]);
  assert.equal(
    c.get('delivery-progress-blocker-list').textContent,
    '业务决定：' + progress.blockers[0].description,
  );
  assert.equal(c.get('delivery-progress-summary').children.length, 0);
  assert.equal(c.get('delivery-progress-blocker-list').querySelectorAll('input').length, 0);
  assert.ok(
    !c.requests.some((request) => request.path.includes('/decisions')),
    'plain-text blockers cannot create decision forms',
  );
  assert.equal(c.get('delivery-progress-boundary').hidden, false);
  assert.match(c.get('delivery-progress-status').textContent, /交付尚未完成/);
  assert.equal(c.get('pending').children.length, 0);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
  const html = hostTurnHtml('zh-CN');
  assert.match(html, /这是 AI 记录的进展，不代表检查通过或验收完成。/);
  assert.match(html, /<h4>剩余工作<\/h4>/);
  assert.match(html, /<h4>需要处理<\/h4>/);
});

function selectedDeliveryResults(current, overrides = {}) {
  return {
    operation: current.operation,
    progressDigest: 'c'.repeat(64),
    meaning: 'agent-selected-observations',
    businessAcceptance: 'not-evaluated',
    records: [
      {
        reference: { id: '77777777-7777-4777-8777-777777777777', sha256: 'd'.repeat(64) },
        observation: {
          experience: { title: '<button>Review me</button>', url: 'http://127.0.0.1:49152/' },
          summary: 'Actual recorded local observation',
          target: { identity: 'Original preview', revision: 'candidate-a' },
          outcome: 'pass',
        },
        integrity: 'intact',
        localBinding: 'matches',
        remoteState: 'not-checked',
        issues: [],
        ...overrides,
      },
    ],
  };
}

test('ordinary work-page restoration reads deferred result selection from the same delivery once', async () => {
  const current = cycleDelivery({
    state: 'awaiting-review',
    ownerPresent: false,
    advancing: false,
    nativeState: 'completed',
    progressDigest: 'c'.repeat(64),
    resultsPendingInspection: true,
    progress: recordedDeliveryProgress({ disposition: 'review', remaining: [], blockers: [] }),
  });
  const c = client();
  c.requests[0].respond({ ...capabilities, deliveryDelegation: current });
  await tick();
  const reads = c.requests.filter(
    (request) => request.path === base + '/api/deliveries/' + current.id,
  );
  assert.equal(reads.length, 1);
  assert.equal(reads[0].method, 'GET');
  reads[0].respond({
    ...current,
    resultsPendingInspection: false,
    selectedResults: selectedDeliveryResults(current),
  });
  await tick();
  assert.ok(
    c
      .get('delivery-result-list')
      .querySelectorAll('a')
      .some((link) => link.href === 'http://127.0.0.1:49152/'),
  );
  assert.ok(c.requests.every((request) => request.method === 'GET'));
  assert.equal(c.requests.filter((request) => request.path === reads[0].path).length, 1);
});

test('delivery selected results connect exact recorded experience and pinned feedback without executing work', async () => {
  const current = cycleDelivery({
    state: 'awaiting-review',
    ownerPresent: false,
    advancing: false,
    nativeState: 'completed',
    progressDigest: 'c'.repeat(64),
    progress: recordedDeliveryProgress({ disposition: 'review', remaining: [], blockers: [] }),
  });
  current.selectedResults = selectedDeliveryResults(current);
  const c = client({ hash: 'delivery=' + current.id, locale: 'zh-CN' });
  await boot(c);
  c.requests.at(-1).respond(current);
  await tick();
  const list = c.get('delivery-result-list');
  assert.equal(c.get('delivery-selected-results').hidden, false);
  assert.match(list.textContent, /<button>Review me<\/button>/);
  assert.equal(list.querySelectorAll('button').length, 0);
  const links = list.querySelectorAll('a');
  const open = links.find((link) => link.href === 'http://127.0.0.1:49152/');
  assert.ok(open);
  assert.equal(open.target, '_blank');
  assert.equal(open.rel, 'noopener noreferrer');
  assert.ok(
    links.some(
      (link) =>
        link.href ===
        base +
          '/#observation=77777777-7777-4777-8777-777777777777&observation-digest=' +
          'd'.repeat(64),
    ),
  );
  assert.match(c.get('delivery-result-boundary').textContent, /未核对.*验收/);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
  await readCycle(c, {
    ...current,
    selectedResults: selectedDeliveryResults(current, { localBinding: 'changed' }),
  });
  assert.ok(!list.querySelectorAll('a').some((link) => link.href === open.href));
  assert.match(list.textContent, /本地输入已变化/);
  const event = {
    preventDefault() {
      this.prevented = true;
    },
  };
  open.onclick(event);
  assert.equal(event.prevented, true, 'a retained stale action cannot open the old experience');
  const refresh = c.get('delivery-refresh').onclick();
  c.requests.at(-1).reject(new Error('Unavailable'));
  await refresh;
  assert.equal(
    list.querySelectorAll('a').length,
    0,
    'failed refresh withdraws previous result actions',
  );
});

test('delivery results keep missing, damaged and unknown observations inspectable without promoting previews', async () => {
  for (const changed of [
    { integrity: 'invalid' },
    { localBinding: 'unknown' },
    { observation: null, integrity: 'not-checked', issues: ['Exact original missing'] },
  ]) {
    const current = cycleDelivery({
      state: 'awaiting-review',
      ownerPresent: false,
      advancing: false,
      nativeState: 'completed',
      progressDigest: 'c'.repeat(64),
      progress: recordedDeliveryProgress({ disposition: 'review', remaining: [], blockers: [] }),
    });
    current.selectedResults = selectedDeliveryResults(current, changed);
    const c = client({ hash: 'delivery=' + current.id });
    await boot(c);
    c.requests.at(-1).respond(current);
    await tick();
    const links = c.get('delivery-result-list').querySelectorAll('a');
    assert.ok(
      links.some(
        (link) =>
          link.href === base + '/observations#observation=77777777-7777-4777-8777-777777777777',
      ),
    );
    assert.ok(!links.some((link) => link.href.startsWith('http:')));
    assert.ok(c.requests.every((request) => request.method === 'GET'));
  }
});

test('delivery result projection rejects cross-work, wrong-report and unsafe experience data', async () => {
  const current = cycleDelivery({
    state: 'awaiting-review',
    ownerPresent: false,
    advancing: false,
    nativeState: 'completed',
    progressDigest: 'c'.repeat(64),
    progress: recordedDeliveryProgress({ disposition: 'review', remaining: [], blockers: [] }),
  });
  for (const change of [
    (data) => {
      data.operation = laterOperation;
    },
    (data) => {
      data.progressDigest = 'e'.repeat(64);
    },
    (data) => {
      data.businessAcceptance = 'accepted';
    },
    (data) => {
      data.records.push(data.records[0]);
    },
    (data) => {
      data.records[0].observation.experience.url = 'javascript:alert(1)';
    },
    (data) => {
      data.records[0].observation.experience.url = 'http://user:password@127.0.0.1/';
    },
    (data) => {
      data.records[0].reference.id = '../another-task';
    },
  ]) {
    const selectedResults = selectedDeliveryResults(current);
    change(selectedResults);
    const c = client({ hash: 'delivery=' + current.id });
    await boot(c);
    c.requests.at(-1).respond({ ...current, selectedResults });
    await tick();
    assert.equal(c.get('delivery-result-list').querySelectorAll('a').length, 0);
    assert.match(c.get('delivery-result-status').textContent, /could not be verified/);
  }
});

test('delivery progress explains exhausted work limits without presenting unfinished work as acceptance', async () => {
  const current = cycleDelivery({
    operation: '99999999-9999-4999-8999-999999999999',
    rounds: [
      { round: 1, operation },
      { round: 2, operation: laterOperation },
      { round: 3, operation: '99999999-9999-4999-8999-999999999999' },
    ],
    state: 'awaiting-review',
    ownerPresent: false,
    advancing: false,
    nativeState: 'completed',
    progress: recordedDeliveryProgress({ disposition: 'continue', blockers: [] }),
    budget: { roundsUsed: 3, roundsLimit: 3, expiresAt: '2099-01-01T00:00:00Z' },
  });
  const c = client({ hash: 'delivery=' + current.id, locale: 'zh-CN' });
  await boot(c);
  c.requests.at(-1).respond(current);
  await tick();
  assert.match(c.get('delivery-progress-status').textContent, /次数已用完.*仍未完成/);
  assert.equal(c.get('delivery-progress-remaining').hidden, false);
  assert.equal(c.get('delivery-progress-blockers').hidden, true);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('delivery progress clears the previous completed report as soon as the next child is preparing', async () => {
  const current = cycleDelivery({
    nativeState: 'completed',
    progress: recordedDeliveryProgress({ disposition: 'continue', blockers: [] }),
  });
  const c = client({ hash: 'delivery=' + current.id, locale: 'zh-CN' });
  await boot(c);
  c.requests.at(-1).respond(current);
  await tick();
  assert.equal(c.get('delivery-recorded-progress').hidden, false);
  const preparing = cycleDelivery({
    state: 'preparing',
    operation: laterOperation,
    operationReady: false,
    nativeState: null,
    rounds: [current.rounds[0], { round: 2, operation: laterOperation }],
    budget: { ...current.budget, roundsUsed: 2 },
    progress: null,
    progressIssue: null,
  });
  await readCycle(c, preparing);
  assert.equal(c.get('delivery-recorded-progress').hidden, true);
  assert.equal(c.get('delivery-progress-summary').textContent, '');
  assert.equal(c.get('delivery-progress-remaining-list').children.length, 0);
  assert.equal(c.get('delivery-progress-blocker-list').children.length, 0);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('independent progress retains unresolved facts while current native requests stay authoritative', async () => {
  const current = cycleDelivery({
    nativeState: 'completed',
    progress: recordedDeliveryProgress({ disposition: 'continue', independent: true }),
  });
  const c = client({ hash: 'delivery=' + current.id, locale: 'zh-CN' });
  await boot(c);
  c.requests.at(-1).respond(current);
  await tick();
  assert.match(c.get('delivery-progress-status').textContent, /可独立推进.*仍未解决/);
  assert.equal(c.get('delivery-progress-blockers').hidden, false);
  const next = cycleDelivery({
    operation: laterOperation,
    pendingRequests: 1,
    rounds: [current.rounds[0], { round: 2, operation: laterOperation }],
    budget: { ...current.budget, roundsUsed: 2 },
    progress: null,
    progressIssue: null,
  });
  await readCycle(c, next);
  c.requests.at(-1).respond(
    record({
      request: { input: { id: laterOperation, session } },
      pending: [question('exact-current')],
    }),
  );
  await tick();
  assert.equal(c.get('delivery-heading').textContent, '需要你处理');
  assert.equal(c.get('delivery-recorded-progress').hidden, true);
  assert.equal(c.get('pending-heading').hidden, false);
  assert.equal(c.get('pending').querySelectorAll('textarea').length, 1);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('unverified or malformed delivery progress is omitted without promoting claims or replacing native question handling', async () => {
  for (const patch of [
    { progress: recordedDeliveryProgress({ disposition: 'accepted' }) },
    { progress: recordedDeliveryProgress({ remaining: 'done' }) },
    {
      progress: recordedDeliveryProgress({
        blockers: [{ kind: 'approval', description: 'Granted' }],
      }),
    },
    { progress: recordedDeliveryProgress({ independent: false }) },
    { progress: recordedDeliveryProgress({ disposition: 'review' }) },
    { progress: recordedDeliveryProgress({ disposition: 'continue' }) },
    { progress: recordedDeliveryProgress({ authorize: true }) },
    { progress: recordedDeliveryProgress(), nativeState: 'submitted' },
    { progress: recordedDeliveryProgress(), state: 'unknown' },
    { progress: recordedDeliveryProgress(), progressIssue: 'The current report is missing.' },
    { progressIssue: { invalid: true } },
  ]) {
    const current = cycleDelivery({ nativeState: 'completed', ...patch });
    const c = client({ hash: 'delivery=' + current.id, locale: 'zh-CN' });
    await boot(c);
    c.requests.at(-1).respond(current);
    await tick();
    assert.equal(c.get('delivery-recorded-progress').hidden, false);
    assert.match(c.get('delivery-progress-status').textContent, /进展无法核对/);
    assert.equal(c.get('delivery-progress-summary').textContent, '');
    assert.equal(c.get('delivery-progress-remaining-list').children.length, 0);
    assert.equal(c.get('delivery-progress-blocker-list').children.length, 0);
    assert.equal(c.get('delivery-progress-boundary').hidden, true);
    assert.equal(c.get('delivery-results').hidden, true);
    assert.equal(c.get('delivery-continue').hidden, true);
    assert.equal(c.requests.at(-1).path, base + '/api/host-turns/' + operation);
    assert.ok(c.requests.every((request) => request.method === 'GET'));
  }
});

test('a current delivery review report stays an attributed suggestion and a failed root read removes its current projection', async () => {
  const current = cycleDelivery({
    state: 'awaiting-review',
    ownerPresent: false,
    advancing: false,
    nativeState: 'completed',
    progress: recordedDeliveryProgress({ disposition: 'review', remaining: [], blockers: [] }),
  });
  const c = client({ hash: 'delivery=' + current.id, locale: 'zh-CN' });
  await boot(c);
  c.requests.at(-1).respond(current);
  await tick();
  assert.match(c.get('delivery-progress-status').textContent, /报告建议审阅/);
  assert.equal(c.get('delivery-progress-remaining').hidden, true);
  assert.equal(c.get('delivery-progress-blockers').hidden, true);
  assert.equal(c.get('delivery-progress-boundary').hidden, false);
  const reading = c.get('delivery-refresh').onclick();
  c.requests.at(-1).reject(Error('read unavailable'));
  await reading;
  assert.match(c.get('delivery-progress-status').textContent, /进展无法核对/);
  assert.equal(c.get('delivery-progress-summary').textContent, '');
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

function originalMessageText(card) {
  const original = card.children.find((node) => node.className === 'message-original');
  assert.ok(original, 'The exact original output remains available separately');
  const source = original.querySelector('pre');
  assert.ok(source);
  return source;
}
function messageBody(card) {
  const body = card.children.find((node) =>
    node.className
      ?.split(/\s+/)
      .some((name) => ['output-message', 'host-output-message'].includes(name)),
  );
  assert.ok(body, 'The AI reply has a visible readable body');
  assert.equal(body.tagName, 'DIV');
  assert.equal(body.hidden, false);
  assert.equal(body.classList.contains('clinx-message-body'), true);
  return body;
}
function deliveryOutputFixture(id = operation) {
  const progress = recordedDeliveryProgress({ disposition: 'review', remaining: [], blockers: [] });
  const current = cycleDelivery({
    operation: id,
    state: 'awaiting-review',
    ownerPresent: false,
    advancing: false,
    nativeState: 'completed',
    progress,
    progressIssue: null,
    ...(id !== operation
      ? {
          rounds: [
            { round: 1, operation },
            { round: 2, operation: id },
          ],
          budget: { roundsUsed: 2, roundsLimit: 3, expiresAt: '2099-01-01T00:00:00Z' },
        }
      : {}),
  });
  const report = {
    version: 1,
    kind: 'clinx-delivery-progress',
    taskId: 'change',
    delivery: current.id,
    operation: id,
    basisDigest: 'b'.repeat(64),
    ...progress,
  };
  const prose = '已实现重试入口，相关本地检查通过。<a href="external">原文</a>',
    ending = '尚未验证真实设备。',
    text =
      prose + '\n\n```clinx-delivery-progress\n' + JSON.stringify(report) + '\n```\n\n' + ending;
  const work = record({
    request: { input: { id, session, focus: 'build', expectedDigest: report.basisDigest } },
    state: 'completed',
    connected: false,
    result: { id, state: 'completed', turn: 'turn-1', error: null, outputDigest: 'c'.repeat(64) },
    output: output({
      id,
      messages: [{ id: 'delivery-final', phase: 'final_answer', text, truncated: false }],
      fileChanges: [],
      diff: null,
    }),
    outputSource: 'archive',
    outputIssue: null,
  });
  return { current, report, prose, ending, text, work };
}

async function openDeliveryOutput(c, current, work) {
  await boot(c);
  c.requests.at(-1).respond(current);
  await tick();
  c.requests.at(-1).respond(work);
  await tick();
}

test('a verified current delivery final leads with literal prose and keeps the complete protocol text on demand', async () => {
  const fixture = deliveryOutputFixture(),
    c = client({ hash: 'delivery=' + fixture.current.id, locale: 'zh-CN' });
  await openDeliveryOutput(c, fixture.current, fixture.work);
  const card = c.get('output-messages').querySelector('details'),
    prose = c
      .get('output-messages')
      .children.find((node) => node.className === 'output-delivery-prose');
  assert.equal(card.open, false);
  assert.equal(card.querySelector('summary').textContent, 'AI 原始输出（含进展记录）');
  assert.equal(originalMessageText(card).textContent, fixture.text);
  assert.equal(prose.hidden, false);
  assert.deepEqual(
    messageBody(prose).children.map((node) => node.textContent),
    [fixture.prose, fixture.ending],
  );
  assert.equal(prose.querySelectorAll('a,script').length, 0);
  assert.equal(c.get('delivery-progress-summary').textContent, fixture.current.progress.summary);
  card.open = true;
  assert.equal(originalMessageText(card).textContent, fixture.text);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('late delivery progress folds untouched raw output once while later polling preserves deliberate expansion and scroll', async () => {
  const fixture = deliveryOutputFixture(),
    c = client({ hash: 'delivery=' + fixture.current.id, locale: 'zh-CN' });
  await openDeliveryOutput(c, { ...fixture.current, progress: null }, fixture.work);
  const card = c.get('output-messages').querySelector('details'),
    raw = originalMessageText(card);
  assert.equal(card.open, true, 'output without verified progress keeps ordinary presentation');
  await readCycle(c, fixture.current);
  assert.equal(card.open, false, 'a later exact root projection can update the same native output');
  card.querySelector('summary').listeners.get('click')();
  card.open = true;
  raw.scrollTop = 91;
  await readCycle(c, fixture.current);
  render(c, { ...fixture.work, events: [{ method: 'inspection', text: 'A later read' }] });
  assert.equal(c.get('output-messages').querySelector('details'), card);
  assert.equal(card.open, true);
  assert.equal(raw.scrollTop, 91);
  card.open = false;
  const reading = c.get('delivery-refresh').onclick();
  c.requests.at(-1).reject(Error('root unavailable'));
  await reading;
  assert.equal(card.open, true);
  assert.equal(card.querySelector('summary').textContent, 'AI 工作说明');
  assert.equal(raw.textContent, fixture.text);
  const prose = c
    .get('output-messages')
    .children.find((node) => node.className === 'output-delivery-prose');
  assert.equal(prose.hidden, true);
  assert.equal(prose.textContent, 'AI 工作说明');
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('a later invalid root progress projection restores the full current final instead of keeping its protocol hidden', async () => {
  const fixture = deliveryOutputFixture(),
    c = client({ hash: 'delivery=' + fixture.current.id });
  await openDeliveryOutput(c, fixture.current, fixture.work);
  const card = c.get('output-messages').querySelector('details');
  assert.equal(card.open, false);
  await readCycle(c, {
    ...fixture.current,
    progress: { ...fixture.current.progress, disposition: 'accepted' },
  });
  assert.equal(card.open, true);
  assert.equal(originalMessageText(card).textContent, fixture.text);
  assert.equal(card.querySelector('summary').textContent, 'AI work summary');
  const prose = c
    .get('output-messages')
    .children.find((node) => node.className === 'output-delivery-prose');
  assert.equal(prose.hidden, true);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('a user disclosure choice before a late progress projection is not overridden', async () => {
  for (const event of ['click', 'keydown']) {
    const fixture = deliveryOutputFixture(),
      c = client({ hash: 'delivery=' + fixture.current.id });
    await openDeliveryOutput(c, { ...fixture.current, progress: null }, fixture.work);
    const card = c.get('output-messages').querySelector('details');
    card.querySelector('summary').listeners.get(event)({ key: 'Enter' });
    card.open = true;
    await readCycle(c, fixture.current);
    assert.equal(card.open, true);
    assert.equal(originalMessageText(card).textContent, fixture.text);
    assert.ok(c.requests.every((request) => request.method === 'GET'));
  }
});

test('ordinary JSON and unverified delivery finals remain fully visible rather than being stripped or folded', async () => {
  const initial = deliveryOutputFixture();
  const rawReport = (patch) =>
    'Natural work detail.\n```clinx-delivery-progress\n' +
    JSON.stringify({ ...initial.report, ...patch }) +
    '\n```';
  for (const patch of [
    { text: '{"status":"done"}' },
    { text: rawReport({ operation: laterOperation }) },
    { text: rawReport({ basisDigest: 'd'.repeat(64) }) },
    { text: rawReport({ summary: 'A different report from the same operation' }) },
    { text: rawReport({ authorize: true }) },
    { text: rawReport({ remaining: ['Unfinished work contradicts review'] }) },
    { text: initial.text + '\n```clinx-delivery-progress\n{}\n```' },
    { text: initial.text, truncated: true },
    { text: initial.text, incomplete: true },
    { text: initial.text, extraFinal: true },
    { text: initial.text, rootProgress: { ...initial.current.progress, disposition: 'accepted' } },
    { text: initial.text, rootIssue: 'The latest report cannot be read' },
  ]) {
    const fixture = deliveryOutputFixture(),
      current = {
        ...fixture.current,
        ...(patch.rootProgress ? { progress: patch.rootProgress } : {}),
        ...(patch.rootIssue ? { progressIssue: patch.rootIssue } : {}),
      },
      c = client({ hash: 'delivery=' + current.id });
    const work = {
      ...fixture.work,
      output: {
        ...fixture.work.output,
        incomplete: Boolean(patch.incomplete),
        messages: [
          {
            ...fixture.work.output.messages[0],
            text: patch.text,
            truncated: Boolean(patch.truncated),
          },
          ...(patch.extraFinal
            ? [{ id: 'other-final', phase: 'final_answer', text: 'Other final', truncated: false }]
            : []),
        ],
      },
    };
    await openDeliveryOutput(c, current, work);
    const card = c.get('output-messages').querySelector('details');
    assert.equal(card.open, true);
    assert.equal(originalMessageText(card).textContent, patch.text);
    assert.equal(
      c.get('output-messages').children.some((node) => node.className === 'output-delivery-prose'),
      false,
    );
    assert.ok(messageBody(card).textContent.includes(patch.text.split('\n')[0]));
    assert.equal(messageBody(card).querySelectorAll('script,iframe').length, 0);
    assert.ok(c.requests.every((request) => request.method === 'GET'));
  }
  const c = client({ hash: 'operation=' + operation });
  await boot(c);
  c.requests.at(-1).respond(initial.work);
  await tick();
  const historical = c.get('output-messages').querySelector('details');
  assert.equal(historical.open, true, 'explicit historical work has no matching current root');
  assert.equal(originalMessageText(historical).textContent, initial.text);
});

test('delivery child changes clear disclosure state and no previous final is presented as current progress', async () => {
  const first = deliveryOutputFixture(),
    next = deliveryOutputFixture(laterOperation),
    c = client({ hash: 'delivery=' + first.current.id });
  await openDeliveryOutput(c, first.current, first.work);
  const old = c.get('output-messages').querySelector('details');
  old.querySelector('summary').listeners.get('click')();
  old.open = true;
  await readCycle(c, {
    ...next.current,
    state: 'preparing',
    ownerPresent: true,
    advancing: true,
    operationReady: false,
    nativeState: null,
    progress: null,
  });
  assert.equal(c.get('output-messages').children.length, 0);
  await readCycle(c, next.current);
  c.requests.at(-1).respond(next.work);
  await tick();
  const current = c.get('output-messages').querySelector('details');
  assert.notEqual(current, old);
  assert.equal(current.open, false);
  assert.equal(originalMessageText(current).textContent, next.text);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('a verified delivery report without surrounding prose keeps its complete raw JSON available alongside recorded progress', async () => {
  const fixture = deliveryOutputFixture(),
    text = JSON.stringify(fixture.report),
    c = client({ hash: 'delivery=' + fixture.current.id });
  const work = {
    ...fixture.work,
    output: { ...fixture.work.output, messages: [{ ...fixture.work.output.messages[0], text }] },
  };
  await openDeliveryOutput(c, fixture.current, work);
  const card = c.get('output-messages').querySelector('details'),
    prose = c
      .get('output-messages')
      .children.find((node) => node.className === 'output-delivery-prose');
  assert.equal(card.open, false);
  assert.equal(originalMessageText(card).textContent, text);
  assert.equal(prose.hidden, true);
  assert.equal(c.get('delivery-recorded-progress').hidden, false);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

const deliveryDecisionSelection = {
  operation,
  progressDigest: 'c'.repeat(64),
  basisDigest: 'd'.repeat(64),
};
const deliveryDecisionQuestions = [
  {
    id: 'audience',
    question: 'Who can use the shared list?',
    impact: 'Controls access to shared items.',
    citations: [{ source: 'web', path: 'requirements/list.md', sha256: 'e'.repeat(64) }],
    options: [
      { id: 'members', label: 'Members only', tradeoff: 'Requires membership.' },
      { id: 'public', label: 'Anyone with the link', tradeoff: 'Makes shared items public.' },
    ],
    recommendation: { option: 'members', reason: 'The requirement describes a private team.' },
  },
  {
    id: 'limit',
    question: 'What is the maximum number of guests?',
    impact: 'Changes guest admission.',
    citations: [],
    input: {
      kind: 'number',
      label: 'Guest limit',
      unit: 'people',
      minimum: 0,
      maximum: 10,
      integer: true,
    },
  },
  {
    id: 'name',
    question: 'What label should guests see?',
    impact: 'Changes the visible sharing label.',
    citations: [],
    input: { kind: 'text', label: 'Sharing label' },
  },
];

function typedDeliveryOutputFixture(mutateQuestion = () => {}) {
  const fixture = deliveryOutputFixture(),
    decision = structuredClone(deliveryDecisionQuestions[0]);
  mutateQuestion(decision);
  const blocker = { kind: 'decision', description: 'The sharing audience needs a decision.' };
  fixture.current.progress = recordedDeliveryProgress({
    disposition: 'blocked',
    summary: 'Sharing is implemented; its audience still needs confirmation.',
    remaining: ['Apply the chosen audience and verify access.'],
    blockers: [blocker],
  });
  fixture.report = {
    ...fixture.report,
    ...fixture.current.progress,
    version: 2,
    blockers: [{ ...blocker, decision }],
  };
  fixture.text =
    fixture.prose +
    '\n\n```clinx-delivery-progress\n' +
    JSON.stringify(fixture.report) +
    '\n```\n\n' +
    fixture.ending;
  fixture.work.output.messages[0].text = fixture.text;
  return fixture;
}

test('a verified version 2 business-question final leads with prose and retains its complete typed report', async () => {
  const fixture = typedDeliveryOutputFixture(),
    c = client({ hash: 'delivery=' + fixture.current.id, locale: 'zh-CN' });
  await openDeliveryOutput(c, fixture.current, fixture.work);
  const card = c.get('output-messages').querySelector('details'),
    prose = c
      .get('output-messages')
      .children.find((node) => node.className === 'output-delivery-prose');
  assert.equal(card.open, false);
  assert.equal(card.querySelector('summary').textContent, 'AI 原始输出（含进展记录）');
  assert.equal(prose.hidden, false);
  assert.deepEqual(
    messageBody(prose).children.map((node) => node.textContent),
    [fixture.prose, fixture.ending],
  );
  assert.equal(prose.querySelectorAll('a,script').length, 0);
  assert.equal(c.get('delivery-progress-summary').textContent, fixture.current.progress.summary);
  card.querySelector('summary').listeners.get('click')();
  card.open = true;
  await readCycle(c, fixture.current);
  assert.equal(card.open, true, 'refresh keeps the user’s choice to inspect the typed report');
  assert.equal(originalMessageText(card).textContent, fixture.text);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('malformed version 2 business questions keep the full final visible even when the plain progress projection matches', async () => {
  for (const mutate of [
    (question) => delete question.impact,
    (question) => (question.recommendation.option = 'unoffered-choice'),
  ]) {
    const fixture = typedDeliveryOutputFixture(mutate),
      c = client({ hash: 'delivery=' + fixture.current.id, locale: 'zh-CN' });
    await openDeliveryOutput(c, fixture.current, fixture.work);
    const card = c.get('output-messages').querySelector('details');
    assert.equal(card.open, true);
    assert.equal(card.querySelector('summary').textContent, 'AI 工作说明');
    assert.equal(originalMessageText(card).textContent, fixture.text);
    assert.equal(
      c.get('output-messages').children.some((node) => node.className === 'output-delivery-prose'),
      false,
    );
    assert.ok(messageBody(card).textContent.includes(JSON.stringify(fixture.report)));
    assert.equal(messageBody(card).querySelectorAll('script,iframe').length, 0);
    assert.ok(c.requests.every((request) => request.method === 'GET'));
  }
});

function typedDelivery(overrides = {}) {
  return cycleDelivery({
    state: 'awaiting-decision',
    nativeState: 'completed',
    advancing: false,
    decisionRequest: deliveryDecisionSelection,
    ...overrides,
  });
}
function deliveryQuestionsView(current, overrides = {}) {
  return {
    kind: 'delivery-decisions',
    taskId: 'change',
    delivery: current.id,
    requestDigest: current.requestDigest,
    ...current.decisionRequest,
    configDigest: 'f'.repeat(64),
    contractDigest: 'a'.repeat(64),
    writable: true,
    questions: structuredClone(deliveryDecisionQuestions),
    state: 'ready',
    issue: null,
    ...overrides,
  };
}
async function deliveryDecisionClient({
  current = typedDelivery(),
  view,
  storage,
  nativeEnabled = true,
  deferQuestions = false,
} = {}) {
  const c = client({ hash: 'delivery=' + current.id, locale: 'zh-CN', storage });
  c.requests[0].respond({ ...capabilities, enabled: nativeEnabled });
  await tick();
  const root = c.requests.find(
    (request) => request.path === base + '/api/deliveries/' + current.id,
  );
  assert.ok(root, 'read exact delivery');
  root.respond(current);
  await tick();
  const reading = c.requests.find(
    (request) => request.path === base + '/api/deliveries/' + current.id + '/decisions',
  );
  const child = c.requests.find(
    (request) => request.path === base + '/api/host-turns/' + current.operation,
  );
  child?.respond(completedWork({ id: current.operation }));
  if (reading && !deferQuestions) reading.respond(view ?? deliveryQuestionsView(current));
  await tick();
  return { c, current, reading };
}
function chooseDeliveryAnswers(c, { option = 'members', number = '0', text = 'Guest list' } = {}) {
  const controls = c.get('delivery-decision-questions').querySelectorAll('input');
  const radio = controls.find((control) => control.type === 'radio' && control.value === option);
  if (radio) {
    radio.checked = true;
    radio.onchange();
  }
  for (const [kind, value] of [
    ['number', number],
    ['text', text],
  ]) {
    const control = controls.find((control) => control.type === kind);
    if (control) {
      control.value = value;
      control.oninput();
    }
  }
  return controls;
}
async function pendingDecisionSave(c) {
  const previous = c.requests.length,
    saving = c.get('delivery-decisions-save').onclick();
  for (let i = 0; i < 100 && c.requests.length === previous; i++) await tick();
  const request = c.requests.slice(previous).find((request) => request.method === 'POST');
  assert.ok(request, 'explicit save creates a POST');
  return { saving, request };
}
function savedDecisionReceipt(request, continuation = { state: 'continued' }) {
  return {
    saved: true,
    id: request.body.id,
    input: request.body,
    inputDigest: inquiryHash(request.body),
    reference: { id: request.body.id, digest: '9'.repeat(64) },
    alreadyRecorded: false,
    continuation,
  };
}

test('typed delivery decisions load in place, display sources as text and never select recommendations or send automatically', async () => {
  const { c } = await deliveryDecisionClient();
  assert.equal(c.get('delivery-decisions').hidden, false);
  assert.equal(c.get('delivery-decision-questions').hidden, false);
  assert.equal(c.get('delivery-decision-questions').children.length, 3);
  assert.equal(
    c
      .get('delivery-decision-questions')
      .querySelectorAll('input')
      .filter((input) => input.checked).length,
    0,
  );
  assert.equal(c.get('delivery-decisions-save').disabled, true);
  assert.match(c.get('delivery-decision-questions').textContent, /AI 建议 Members only/);
  assert.match(c.get('delivery-decision-questions').textContent, /requirements\/list.md/);
  assert.equal(c.get('delivery-decision-questions').querySelectorAll('a').length, 0);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('one explicit delivery decision action sends every exact binding and preserves zero before continuing', async () => {
  const { c, current } = await deliveryDecisionClient();
  chooseDeliveryAnswers(c);
  assert.equal(c.get('delivery-decisions-save').disabled, false);
  assert.equal(c.get('delivery-decisions-save').textContent, '保存决定并继续');
  const { saving, request } = await pendingDecisionSave(c);
  assert.equal(request.path, base + '/api/deliveries/' + current.id + '/decisions');
  assert.deepEqual(request.body, {
    version: 1,
    id: request.body.id,
    delivery: current.id,
    requestDigest: current.requestDigest,
    operation,
    progressDigest: current.decisionRequest.progressDigest,
    expectedBasisDigest: current.decisionRequest.basisDigest,
    expectedConfigDigest: 'f'.repeat(64),
    expectedContractDigest: 'a'.repeat(64),
    choices: [
      { questionId: 'audience', option: 'members' },
      { questionId: 'limit', value: 0 },
      { questionId: 'name', value: 'Guest list' },
    ],
  });
  const ticketKey = 'clinx-delivery-decision-pending:' + base + ':' + current.id;
  assert.deepEqual(
    JSON.parse(c.storage.get(ticketKey)).input,
    request.body,
    'identity retained before POST',
  );
  request.respond(savedDecisionReceipt(request));
  await saving;
  assert.equal(c.storage.has(ticketKey), false);
  assert.equal(c.get('delivery-decisions-save').hidden, true);
  assert.match(c.get('delivery-decisions-status').textContent, /决定已保存，系统已接续交付/);
  assert.equal(c.requests.filter((request) => request.method === 'POST').length, 1);
});

test('saved delivery decisions remain readable and scalar limits are enforced without default answers', async () => {
  const { c } = await deliveryDecisionClient();
  for (const number of ['', 'NaN', 'Infinity', '-1', '11', '1.5']) {
    chooseDeliveryAnswers(c, { number });
    assert.equal(c.get('delivery-decisions-save').disabled, true, number);
  }
  chooseDeliveryAnswers(c, { text: 'x'.repeat(1025) });
  assert.equal(c.get('delivery-decisions-save').disabled, true);
  const input = c
    .get('delivery-decision-questions')
    .querySelectorAll('input')
    .find((input) => input.type === 'text');
  assert.equal(input.maxLength, 1024);
  chooseDeliveryAnswers(c, { text: 'x'.repeat(1024) });
  assert.equal(c.get('delivery-decisions-save').disabled, false);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('local task write capability is independent from the native execution capability', async () => {
  const current = typedDelivery();
  const readOnly = await deliveryDecisionClient({
    current,
    view: deliveryQuestionsView(current, { writable: false }),
  });
  chooseDeliveryAnswers(readOnly.c);
  assert.equal(readOnly.c.get('delivery-decisions-save').disabled, true);
  assert.match(readOnly.c.get('delivery-decisions-status').textContent, /尚未开放本地任务写入/);
  const writable = await deliveryDecisionClient({ nativeEnabled: false });
  chooseDeliveryAnswers(writable.c);
  assert.equal(writable.c.get('delivery-decisions-save').disabled, false);
  assert.ok(readOnly.c.requests.every((request) => request.method === 'GET'));
});

test('stopped, ownerless and expired deliveries can save answers without promising automatic continuation', async () => {
  for (const [patch, state] of [
    [{ state: 'stopped', ownerPresent: false }, 'not-active'],
    [{ ownerPresent: false }, 'not-active'],
    [
      {
        expiresAt: '2000-01-01T00:00:00Z',
        budget: { roundsUsed: 1, roundsLimit: 3, expiresAt: '2000-01-01T00:00:00Z' },
      },
      'expired',
    ],
    [{ budget: { roundsUsed: 1, roundsLimit: 1, expiresAt: '2099-01-01T00:00:00Z' } }, 'blocked'],
  ]) {
    const { c } = await deliveryDecisionClient({ current: typedDelivery(patch) });
    chooseDeliveryAnswers(c);
    assert.equal(c.get('delivery-decisions-save').disabled, false);
    assert.equal(c.get('delivery-decisions-save').textContent, '保存决定');
    assert.match(c.get('delivery-decisions-status').textContent, /本次只保存决定/);
    const { saving, request } = await pendingDecisionSave(c);
    request.respond(
      savedDecisionReceipt(request, {
        state,
        issue: state === 'blocked' ? 'Original work limit reached.' : undefined,
      }),
    );
    await saving;
    assert.match(c.get('delivery-decisions-status').textContent, /决定已保存/);
    assert.doesNotMatch(c.get('delivery-decisions-status').textContent, /保存失败/);
  }
});

test('delivery polling retains the same question nodes, inputs and expanded citations', async () => {
  const { c, current } = await deliveryDecisionClient();
  const controls = chooseDeliveryAnswers(c),
    card = c.get('delivery-decision-questions').children[0],
    details = card.querySelector('details');
  details.open = true;
  await readCycle(c, current);
  assert.equal(c.get('delivery-decision-questions').children[0], card);
  assert.equal(c.get('delivery-decision-questions').querySelectorAll('input')[2], controls[2]);
  assert.equal(controls[2].value, '0');
  assert.equal(details.open, true);
  assert.equal(c.requests.filter((request) => request.path.endsWith('/decisions')).length, 1);
  const restored = await deliveryDecisionClient({ storage: c.storage });
  const restoredInputs = restored.c.get('delivery-decision-questions').querySelectorAll('input');
  assert.equal(restoredInputs[0].checked, true);
  assert.equal(restoredInputs[2].value, '0');
  assert.equal(restoredInputs[3].value, 'Guest list');
  assert.ok(restored.c.requests.every((request) => request.method === 'GET'));
});

test('a failed delivery root read disables old decision controls without erasing the retained draft', async () => {
  const { c, current } = await deliveryDecisionClient();
  const controls = chooseDeliveryAnswers(c);
  const reading = c.get('delivery-refresh').onclick();
  c.requests.at(-1).reject(Error('root unavailable'));
  await reading;
  assert.equal(c.get('delivery-decisions-save').disabled, true);
  assert.ok(controls.every((control) => control.disabled));
  await c.get('delivery-decisions-save').onclick();
  assert.equal(c.requests.filter((request) => request.method === 'POST').length, 0);
  assert.equal(controls[3].value, 'Guest list');
  await readCycle(c, current);
  assert.equal(c.get('delivery-decisions-save').disabled, false);
});

test('a new delivery child cannot submit an old choice closure and rejects a late old questions response', async () => {
  const { c, current, reading } = await deliveryDecisionClient({ deferQuestions: true });
  const next = typedDelivery({
    operation: laterOperation,
    decisionRequest: {
      ...deliveryDecisionSelection,
      operation: laterOperation,
      progressDigest: '8'.repeat(64),
      basisDigest: '7'.repeat(64),
    },
    rounds: [...current.rounds, { round: 2, operation: laterOperation }],
    budget: { ...current.budget, roundsUsed: 2 },
  });
  await readCycle(c, next);
  const nextRead = c.requests.findLast((request) => request.path.endsWith('/decisions'));
  assert.notEqual(nextRead, reading);
  nextRead.respond(
    deliveryQuestionsView(next, {
      questions: [{ ...deliveryDecisionQuestions[2], question: 'Current question' }],
    }),
  );
  await tick();
  reading.respond(deliveryQuestionsView(current));
  await tick();
  assert.match(c.get('delivery-decision-questions').textContent, /Current question/);
  assert.doesNotMatch(c.get('delivery-decision-questions').textContent, /Who can use/);
  const oldInput = c.get('delivery-decision-questions').querySelector('input');
  await readCycle(c, {
    ...next,
    operationReady: false,
    state: 'preparing',
    nativeState: null,
    decisionRequest: null,
  });
  oldInput.value = 'Old answer';
  oldInput.oninput();
  await c.get('delivery-decisions-save').onclick();
  assert.equal(c.requests.filter((request) => request.method === 'POST').length, 0);
});

test('saved questions show the recorded answers rather than a conflicting retained draft', async () => {
  const first = await deliveryDecisionClient();
  chooseDeliveryAnswers(first.c);
  const current = typedDelivery(),
    choices = [
      { questionId: 'audience', option: 'public' },
      { questionId: 'limit', value: 2 },
      { questionId: 'name', value: 'Public view' },
    ];
  const { c } = await deliveryDecisionClient({
    storage: first.c.storage,
    current,
    view: deliveryQuestionsView(current, {
      state: 'saved',
      choices,
      reference: { id: operation, digest: '4'.repeat(64) },
    }),
  });
  const controls = c.get('delivery-decision-questions').querySelectorAll('input');
  assert.equal(controls[0].checked, false);
  assert.equal(controls[1].checked, true);
  assert.equal(controls[2].value, '2');
  assert.equal(controls[3].value, 'Public view');
  assert.ok(controls.every((control) => control.disabled));
  assert.equal(c.get('delivery-decisions-save').hidden, true);
  assert.match(c.get('delivery-decisions-status').textContent, /业务决定已保存/);
});

test('malformed typed questions, saved answer sets and incorrect identities never become an editable decision', async () => {
  const current = typedDelivery();
  const complete = [
    { questionId: 'audience', option: 'members' },
    { questionId: 'limit', value: 0 },
    { questionId: 'name', value: 'Guest list' },
  ];
  for (const patch of [
    { taskId: 'another-task' },
    { operation: laterOperation },
    { basisDigest: '1'.repeat(64) },
    { writable: undefined },
    { questions: [{ ...deliveryDecisionQuestions[0], options: [null, null] }] },
    {
      questions: [
        {
          ...deliveryDecisionQuestions[0],
          recommendation: { option: 'other', reason: 'Unsupported option' },
        },
      ],
    },
    ...[
      complete.slice(1),
      [...complete.slice(0, 2), complete[0]],
      [{ ...complete[0], option: 'other' }, ...complete.slice(1)],
      [complete[0], { questionId: 'limit', value: 11 }, complete[2]],
      [complete[0], { questionId: 'limit', value: '0' }, complete[2]],
    ].map((choices) => ({
      state: 'saved',
      choices,
      reference: { id: operation, digest: '4'.repeat(64) },
    })),
  ]) {
    const { c } = await deliveryDecisionClient({
      current,
      view: deliveryQuestionsView(current, patch),
    });
    assert.equal(c.get('delivery-decisions-save').disabled, true);
    assert.equal(c.get('delivery-decision-questions').children.length, 0);
    assert.ok(c.requests.every((request) => request.method === 'GET'));
  }
});

test('an unavailable decision view reports the readable issue without requiring nonexistent binding digests', async () => {
  const current = typedDelivery(),
    view = deliveryQuestionsView(current, {
      state: 'unavailable',
      questions: [],
      issue: 'The requirement changed.',
      configDigest: undefined,
      contractDigest: undefined,
    });
  const { c } = await deliveryDecisionClient({ current, view });
  assert.equal(c.get('delivery-decisions-save').disabled, true);
  assert.match(c.get('delivery-decisions-issue').textContent, /The requirement changed/);
});

test('an unconfirmed delivery decision save restores only its exact submission lookup and never resends', async () => {
  const { c, current } = await deliveryDecisionClient();
  chooseDeliveryAnswers(c);
  const { saving, request } = await pendingDecisionSave(c);
  request.reject(Error('response lost'));
  await saving;
  const key = 'clinx-delivery-decision-pending:' + base + ':' + current.id;
  const retained = c.storage.get(key);
  assert.ok(retained);
  assert.match(c.get('delivery-decisions-status').textContent, /保存结果尚未确认/);
  const restored = await deliveryDecisionClient({ storage: c.storage });
  const recovery = restored.c.requests.find((request) =>
    request.path.includes('/decisions?submission='),
  );
  assert.equal(
    recovery.path,
    base + '/api/deliveries/' + current.id + '/decisions?submission=' + request.body.id,
  );
  assert.equal(
    restored.reading,
    undefined,
    'pending recovery does not read a different question set',
  );
  recovery.respond({
    kind: 'delivery-decision-submission',
    taskId: 'change',
    delivery: current.id,
    writable: true,
    state: 'saved',
    ...savedDecisionReceipt(request),
  });
  for (let i = 0; i < 100 && restored.c.storage.has(key); i++) await tick();
  assert.equal(restored.c.storage.has(key), false);
  assert.match(restored.c.get('delivery-decisions-status').textContent, /决定已保存/);
  assert.ok(restored.c.requests.every((request) => request.method === 'GET'));
});

test('unknown, absent, pending and mismatched decision receipts retain the same submission identity', async () => {
  for (const receiptKind of ['absent', 'pending', 'invalid', 'mismatch', 'bad-reference']) {
    const { c, current } = await deliveryDecisionClient();
    chooseDeliveryAnswers(c);
    const { saving, request } = await pendingDecisionSave(c);
    request.respond(
      receiptKind === 'mismatch'
        ? { ...savedDecisionReceipt(request), inputDigest: '0'.repeat(64) }
        : receiptKind === 'bad-reference'
          ? {
              ...savedDecisionReceipt(request),
              reference: { id: laterOperation, digest: '0'.repeat(64) },
            }
          : { saved: false },
    );
    await saving;
    const key = 'clinx-delivery-decision-pending:' + base + ':' + current.id,
      retained = c.storage.get(key);
    assert.ok(retained);
    const checking = c.get('delivery-decisions-refresh').onclick();
    c.requests.at(-1).respond({
      kind: 'delivery-decision-submission',
      taskId: 'change',
      delivery: current.id,
      id: request.body.id,
      writable: true,
      state: ['absent', 'pending', 'invalid'].includes(receiptKind) ? receiptKind : 'saved',
      ...(receiptKind === 'mismatch'
        ? { ...savedDecisionReceipt(request), inputDigest: '0'.repeat(64) }
        : receiptKind === 'bad-reference'
          ? {
              ...savedDecisionReceipt(request),
              reference: { id: laterOperation, digest: '0'.repeat(64) },
            }
          : {}),
    });
    await checking;
    assert.equal(c.storage.get(key), retained);
    assert.equal(c.get('delivery-decisions-save').disabled, true);
    await c.get('delivery-decisions-save').onclick();
    assert.equal(c.requests.filter((request) => request.method === 'POST').length, 1);
  }
});

test('unavailable local recovery storage stops a delivery decision before any POST', async () => {
  const { c } = await deliveryDecisionClient();
  chooseDeliveryAnswers(c);
  c.run("sessionStorage.setItem=()=>{throw Error('storage unavailable')}");
  await c.get('delivery-decisions-save').onclick();
  assert.equal(c.requests.filter((request) => request.method === 'POST').length, 0);
  assert.match(c.get('delivery-decisions-status').textContent, /尚未发送/);
  assert.equal(
    c.get('delivery-decision-questions').querySelectorAll('input')[3].value,
    'Guest list',
  );
});

test('a pending decision submission remains recoverable when the same delivery has moved to another child', async () => {
  const { c, current } = await deliveryDecisionClient();
  chooseDeliveryAnswers(c);
  const { saving, request } = await pendingDecisionSave(c);
  request.reject(Error('response lost'));
  await saving;
  const key = 'clinx-delivery-decision-pending:' + base + ':' + current.id;
  const next = typedDelivery({
    operation: laterOperation,
    decisionRequest: null,
    state: 'running',
    nativeState: 'submitted',
    rounds: [...current.rounds, { round: 2, operation: laterOperation }],
    budget: { ...current.budget, roundsUsed: 2 },
  });
  const restored = await deliveryDecisionClient({ current: next, storage: c.storage });
  const recovery = restored.c.requests.find((request) =>
    request.path.includes('/decisions?submission='),
  );
  assert.ok(recovery);
  assert.equal(restored.c.get('delivery-decision-questions').hidden, true);
  recovery.respond({
    kind: 'delivery-decision-submission',
    taskId: 'change',
    delivery: current.id,
    writable: true,
    state: 'saved',
    ...savedDecisionReceipt(request),
  });
  for (let i = 0; i < 100 && restored.c.storage.has(key); i++) await tick();
  assert.equal(restored.c.storage.has(key), false);
  assert.equal(restored.c.get('delivery-decisions-heading').textContent, '已保存的业务决定');
  assert.equal(restored.c.get('delivery-decisions-save').hidden, true);
  assert.ok(restored.c.requests.every((request) => request.method === 'GET'));
});

test('an old decision recovery response cannot alter the form or storage of a different delivery', async () => {
  const { c, current } = await deliveryDecisionClient();
  chooseDeliveryAnswers(c);
  const { saving, request } = await pendingDecisionSave(c);
  request.reject(Error('response lost'));
  await saving;
  const key = 'clinx-delivery-decision-pending:' + base + ':' + current.id,
    retained = c.storage.get(key);
  const checking = c.get('delivery-decisions-refresh').onclick(),
    recovery = c.requests.at(-1);
  const next = typedDelivery({ id: '77777777-7777-4777-8777-777777777777' });
  c.run(
    'deliveryTicket=' +
      JSON.stringify({ version: 1, taskId: 'change', id: next.id, inputDigest: next.inputDigest }) +
      ';deliveryView=null;acceptDelivery(' +
      JSON.stringify(next) +
      ')',
  );
  const reading = c.requests.findLast(
    (request) => request.path === base + '/api/deliveries/' + next.id + '/decisions',
  );
  reading.respond(deliveryQuestionsView(next));
  await tick();
  chooseDeliveryAnswers(c, { text: 'Second delivery' });
  recovery.respond({
    kind: 'delivery-decision-submission',
    taskId: 'change',
    delivery: current.id,
    writable: true,
    state: 'saved',
    ...savedDecisionReceipt(request),
  });
  await checking;
  assert.equal(c.storage.get(key), retained);
  assert.equal(c.run('deliveryDecisionRoot'), next.id);
  assert.equal(
    c.get('delivery-decision-questions').querySelectorAll('input')[3].value,
    'Second delivery',
  );
  assert.equal(c.get('delivery-decisions-save').disabled, false);
  assert.doesNotMatch(c.get('delivery-decisions-status').textContent, /决定已保存/);
});

function resolvedTypedDelivery(overrides = {}) {
  const current = typedDelivery({
    ownerPresent: false,
    progressDigest: deliveryDecisionSelection.progressDigest,
    progress: recordedDeliveryProgress({
      disposition: 'blocked',
      summary: 'An audience decision was needed in this completed work.',
      remaining: ['Apply the chosen audience and check access.'],
      blockers: [{ kind: 'decision', description: 'Choose the sharing audience.' }],
    }),
    decisionResolution: {
      state: 'saved',
      ...deliveryDecisionSelection,
      reference: { id: session, digest: '9'.repeat(64) },
      current: true,
      issue: null,
    },
    ...overrides,
  });
  current.continuation = {
    delivery: current.id,
    requestDigest: current.requestDigest,
    operation: current.operation,
    digest: '7'.repeat(64),
  };
  return current;
}
function resolvedQuestionsView(current) {
  return deliveryQuestionsView(current, {
    state: 'saved',
    reference: { id: session, digest: '9'.repeat(64) },
    choices: [
      { questionId: 'audience', option: 'members' },
      { questionId: 'limit', value: 0 },
      { questionId: 'name', value: 'Guest list' },
    ],
  });
}

test('an ownerless saved business decision offers a fresh explicit delivery without reentering its requirement or answers', async () => {
  const current = resolvedTypedDelivery(),
    { c } = await deliveryDecisionClient({ current, view: resolvedQuestionsView(current) });
  assert.equal(c.get('delivery-heading').textContent, '决定已保存 · 可以继续交付');
  assert.match(c.get('delivery-note').textContent, /原需求、决定与已有工作均已保留/);
  assert.match(c.get('delivery-note').textContent, /明确开始新的交付/);
  assert.equal(
    c.get('delivery-progress-blockers').hidden,
    true,
    'the answered question is not a new todo',
  );
  assert.equal(c.get('delivery-decisions-heading').textContent, '已保存的业务决定');
  assert.equal(c.get('delivery-decisions-save').hidden, true);
  assert.equal(c.get('delivery-continue').hidden, false);
  assert.ok(
    c
      .get('delivery-decision-questions')
      .querySelectorAll('input')
      .every((input) => input.disabled),
  );
  assert.equal(c.get('delivery-decision-questions').querySelectorAll('input')[2].value, '0');
  assert.match(c.get('delivery-decisions-status').textContent, /核对后明确开始/);
  const continuing = c.get('delivery-continue').onclick();
  c.requests.at(-1).respond(current);
  await continuing;
  assert.equal(c.reloadCalls.length, 1);
  assert.ok(
    c.requests.every((request) => request.method === 'GET'),
    'neither read nor Continue replays the old mandate',
  );
  const navigation = new URL(c.historyUrls.at(-1), 'http://localhost'),
    next = client({ hash: navigation.hash, locale: 'zh-CN' });
  await boot(next);
  next.requests.at(-1).respond(current);
  await tick();
  const preparing = next.requests.at(-1);
  assert.equal(preparing.path, base + '/api/deliveries/preview');
  assert.deepEqual(preparing.body, { continuation: current.continuation });
  assert.equal(next.get('session-picker').hidden, true);
  assert.equal(next.get('instruction').value, '');
  const prepared = continuedDeliveryPreview(current);
  prepared.input.id = laterOperation;
  prepared.delivery.input.expectedPreview.id = laterOperation;
  preparing.respond(prepared);
  await tick();
  assert.equal(next.get('send').textContent, '开始交付');
  assert.equal(
    next.requests.filter((request) => request.path === base + '/api/deliveries').length,
    0,
  );
});

test('saved decisions with a changed task remain saved but cannot continue the unresolved original basis', async () => {
  const current = resolvedTypedDelivery();
  current.decisionResolution.current = false;
  current.decisionResolution.issue = 'Current task no longer equals the saved decision revision.';
  const { c } = await deliveryDecisionClient({ current, view: resolvedQuestionsView(current) });
  assert.equal(c.get('delivery-heading').textContent, '决定已保存 · 交付待核对');
  assert.match(c.get('delivery-note').textContent, /无需重新回答/);
  assert.match(c.get('delivery-detail').textContent, /no longer equals/);
  assert.equal(c.get('delivery-decisions-save').hidden, true);
  assert.equal(c.get('delivery-continue').hidden, true);
  await c.get('delivery-continue').onclick();
  assert.ok(c.requests.every((request) => request.method === 'GET'));
  assert.equal(c.reloadCalls.length, 0);
});

test('a saved decision cannot white-list unanswered, malformed, mixed, or unknown delivery states', async (t) => {
  const cases = [
    ['unanswered', (value) => delete value.decisionResolution],
    ['unconfirmed save', (value) => (value.decisionResolution.state = 'pending')],
    ['wrong operation', (value) => (value.decisionResolution.operation = laterOperation)],
    ['wrong progress', (value) => (value.decisionResolution.progressDigest = '0'.repeat(64))],
    ['wrong basis', (value) => (value.decisionResolution.basisDigest = '0'.repeat(64))],
    ['missing current', (value) => delete value.decisionResolution.current],
    ['bad reference', (value) => (value.decisionResolution.reference.id = 'not-a-uuid')],
    ['extra authority', (value) => (value.decisionResolution.authorized = true)],
    ['unknown outcome', (value) => (value.state = 'unknown')],
    [
      'unknown blocker',
      (value) =>
        value.progress.blockers.push({
          kind: 'unknown',
          description: 'The effects remain unknown.',
        }),
    ],
    ['pending native request', (value) => (value.pendingRequests = 1)],
    ['owner still active', (value) => (value.ownerPresent = true)],
    ['native incomplete', (value) => (value.nativeState = 'submitted')],
    ['missing continuation', (value) => (value.continuation = null)],
  ];
  for (const [name, mutate] of cases)
    await t.test(name, async () => {
      const current = resolvedTypedDelivery();
      mutate(current);
      const { c } = await deliveryDecisionClient({ current, view: resolvedQuestionsView(current) });
      assert.equal(c.get('delivery-continue').hidden, true);
      await c.get('delivery-continue').onclick();
      assert.equal(c.reloadCalls.length, 0);
      assert.ok(c.requests.every((request) => request.method === 'GET'));
      if (name === 'unanswered')
        assert.equal(c.get('delivery-heading').textContent, '需要你确认业务行为');
      if (name === 'unconfirmed save')
        assert.equal(c.get('delivery-heading').textContent, '交付状态待核对');
    });
});

test('a failed refresh hides saved-decision continuation while keeping the exact recorded answers', async () => {
  const current = resolvedTypedDelivery(),
    { c } = await deliveryDecisionClient({ current, view: resolvedQuestionsView(current) }),
    answers = c.get('delivery-decision-questions').querySelectorAll('input'),
    reading = c.get('delivery-refresh').onclick();
  c.requests.at(-1).reject(Error('Original delivery could not be read'));
  await reading;
  assert.equal(c.get('delivery-continue').hidden, true);
  assert.equal(c.get('delivery-heading').textContent, '交付状态待核对');
  assert.equal(answers[2].value, '0');
  assert.equal(answers[3].value, 'Guest list');
  assert.ok(answers.every((input) => input.disabled));
  assert.doesNotMatch(c.get('delivery-decisions-status').textContent, /请点击下方继续交付/);
  await c.get('delivery-continue').onclick();
  assert.equal(c.reloadCalls.length, 0);
  await readCycle(c, current);
  assert.equal(c.get('delivery-continue').hidden, false);
  assert.equal(c.get('delivery-decision-questions').querySelectorAll('input')[3], answers[3]);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('an older saved-questions response cannot restore a continuation action after the current child changes', async () => {
  const current = resolvedTypedDelivery(),
    { c, reading } = await deliveryDecisionClient({ current, deferQuestions: true }),
    next = typedDelivery({
      operation: laterOperation,
      ownerPresent: false,
      decisionRequest: {
        operation: laterOperation,
        progressDigest: '6'.repeat(64),
        basisDigest: '5'.repeat(64),
      },
      rounds: [...current.rounds, { round: 2, operation: laterOperation }],
      budget: { ...current.budget, roundsUsed: 2 },
    });
  await readCycle(c, next);
  c.requests
    .findLast((request) => request.path.endsWith('/decisions'))
    .respond(deliveryQuestionsView(next));
  await tick();
  reading.respond(resolvedQuestionsView(current));
  await tick();
  assert.equal(c.get('delivery-heading').textContent, '需要你确认业务行为');
  assert.equal(c.get('delivery-continue').hidden, true);
  assert.equal(c.get('delivery-decisions-save').hidden, false);
  assert.equal(
    c
      .get('delivery-decision-questions')
      .querySelectorAll('input')
      .filter((input) => input.checked).length,
    0,
  );
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('the requirement overview agrees with saved decisions and never asks users to answer them again', () => {
  const current = resolvedTypedDelivery(),
    context = vm.createContext({
      apiBase: base,
      say: (_en, zh) => zh,
      homeActivityState: 'ready',
      homeActivity: { deliveryDelegation: current },
    }),
    declarations = productOverviewScript.slice(
      productOverviewScript.indexOf('const homeDeliveryDelegation='),
      productOverviewScript.indexOf('const feedbackRepairCycle='),
    ),
    copy = productOverviewScript.slice(
      productOverviewScript.indexOf('function homeDeliveryCopy(){'),
      productOverviewScript.indexOf('function homeRepairCopy(){'),
    );
  vm.runInContext(declarations + copy, context);
  let shown = vm.runInContext('homeDeliveryCopy()', context);
  assert.equal(shown.title, '决定已保存 · 可以继续交付');
  assert.equal(shown.action, '继续交付');
  assert.equal(shown.href, base + '/work#delivery=' + current.id);
  assert.match(shown.note, /原需求、决定与已有工作均已保留/);
  current.decisionResolution.current = false;
  current.decisionResolution.issue = 'Task changed after the answer was saved.';
  shown = vm.runInContext('homeDeliveryCopy()', context);
  assert.equal(shown.title, '决定已保存 · 交付待核对');
  assert.equal(shown.action, '核对本次交付');
  assert.match(shown.note, /无需重新回答/);
  context.homeActivityState = 'unavailable';
  shown = vm.runInContext('homeDeliveryCopy()', context);
  assert.equal(shown.title, '交付状态待核对');
  assert.notEqual(shown.action, '继续交付');
  context.homeActivityState = 'ready';
  current.decisionResolution.current = true;
  current.decisionResolution.issue = null;
  current.state = 'unknown';
  shown = vm.runInContext('homeDeliveryCopy()', context);
  assert.notEqual(shown.action, '继续交付');
  current.state = 'awaiting-decision';
  current.decisionResolution.operation = laterOperation;
  shown = vm.runInContext('homeDeliveryCopy()', context);
  assert.equal(shown.title, '交付状态待核对');
  assert.notEqual(shown.action, '继续交付');
  delete current.decisionResolution;
  shown = vm.runInContext('homeDeliveryCopy()', context);
  assert.equal(shown.action, '回答业务问题');
});

test('a decision saved in another tab replaces only the question display and never relabels the local draft as saved', async () => {
  const before = typedDelivery({ ownerPresent: false }),
    { c } = await deliveryDecisionClient({ current: before });
  chooseDeliveryAnswers(c, { option: 'public', number: '3', text: 'Unsaved local draft' });
  const current = resolvedTypedDelivery(),
    readsBefore = c.requests.filter((request) => request.path.endsWith('/decisions')).length;
  await readCycle(c, current);
  assert.equal(c.get('delivery-heading').textContent, '决定已保存 · 可以继续交付');
  assert.equal(c.get('delivery-decisions-save').hidden, true);
  assert.doesNotMatch(c.get('delivery-decision-questions').textContent, /Unsaved local draft/);
  assert.equal(c.get('delivery-decision-questions').querySelectorAll('input').length, 0);
  const fresh = c.requests.findLast((request) => request.path.endsWith('/decisions'));
  assert.equal(
    c.requests.filter((request) => request.path.endsWith('/decisions')).length,
    readsBefore + 1,
  );
  fresh.respond(resolvedQuestionsView(current));
  await tick();
  const saved = c.get('delivery-decision-questions').querySelectorAll('input');
  assert.equal(saved.find((input) => input.value === 'members').checked, true);
  assert.equal(saved.find((input) => input.type === 'number').value, '0');
  assert.equal(saved.find((input) => input.type === 'text').value, 'Guest list');
  assert.ok(
    [...c.storage.values()].some((value) => value.includes('Unsaved local draft')),
    'the original local draft remains retained separately',
  );
  await readCycle(c, current);
  assert.equal(c.get('delivery-decision-questions').querySelectorAll('input')[3], saved[3]);
  assert.equal(
    c.requests.filter((request) => request.path.endsWith('/decisions')).length,
    readsBefore + 1,
  );
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

const nativeDeliveryId = '99999999-9999-4999-8999-999999999999';
function nativeDeliveryRecord(overrides = {}) {
  const pending = overrides.nativeGoal?.pending ?? [];
  return {
    version: 2,
    kind: 'delivery-delegation',
    driver: 'native-goal',
    taskId: 'change',
    id: nativeDeliveryId,
    requestDigest: 'a'.repeat(64),
    inputDigest: 'b'.repeat(64),
    state: pending.length ? 'awaiting-decision' : 'running',
    ownerPresent: true,
    observationConnected: true,
    advancing: pending.length === 0,
    operation: null,
    operationReady: false,
    nativeGoalReady: true,
    rounds: [],
    budget: null,
    continuation: null,
    nativeState: 'active',
    pendingRequests: pending.length,
    message: 'The original native host is continuing this goal.',
    ...overrides,
    nativeGoal: {
      request: { id: nativeDeliveryId, taskId: 'change' },
      requestDigest: 'c'.repeat(64),
      inputDigest: 'd'.repeat(64),
      threadId: session,
      goalIdentityDigest: 'e'.repeat(64),
      state: 'active',
      connected: true,
      pending: [],
      turns: [],
      observedAt: '2026-10-30T01:00:00.000Z',
      goal: { status: 'active', threadId: session },
      nativeIssue: null,
      historyComplete: true,
      historyIssue: null,
      ...overrides.nativeGoal,
    },
  };
}
function nativeDeliveryResults(value, turns = []) {
  return {
    nativeGoal: {
      delivery: value.id,
      threadId: value.nativeGoal.threadId,
      goalIdentityDigest: value.nativeGoal.goalIdentityDigest,
      turns,
      historyComplete: true,
      historyIssue: null,
      nativeIssue: null,
    },
  };
}
async function openNativeDelivery(value = nativeDeliveryRecord(), storage = new Map()) {
  const c = client({ hash: 'delivery=' + value.id, storage });
  await boot(c);
  const read = c.requests.at(-1);
  assert.equal(read.path, base + '/api/deliveries/' + value.id);
  read.respond(value);
  await tick();
  return c;
}

test('continuous delivery prepares without choosing a session and adds no default duration, rounds or usage budget', async () => {
  const c = client({ hash: 'delivery=prepare&focus=build', locale: 'zh-CN' });
  await boot(c);
  assert.equal(c.get('session-picker').hidden, true);
  assert.equal(c.get('native-delivery-prepare').hidden, false);
  const preparing = c.get('native-delivery-prepare-button').onclick();
  const request = c.requests.at(-1);
  assert.equal(request.path, base + '/api/deliveries/preview');
  assert.deepEqual(JSON.parse(JSON.stringify(request.body)), {
    driver: 'native-goal',
    locale: 'zh-CN',
  });
  const input = {
    version: 2,
    kind: 'clinx-delivery-start',
    id: nativeDeliveryId,
    selection: request.body,
    authorization: { deliveryId: nativeDeliveryId },
  };
  request.respond({
    driver: 'native-goal',
    input: request.body,
    native: null,
    cwd: '/fixture',
    markdown: 'Original complete requirement',
    checkout: { state: 'unavailable' },
    delivery: { input, continuous: true, nativePolicyPending: true },
  });
  await preparing;
  assert.equal(c.get('send').disabled, false);
  assert.match(c.get('send-notice').textContent, /不设时长或轮数上限/);
  assert.doesNotMatch(c.get('send-notice').textContent, /20 分钟|最多 3/);
  assert.equal(c.get('context').value, 'Original complete requirement');
  const sending = c.get('send').onclick();
  const start = await waitForNextRequest(c, request);
  assert.equal(start.path, base + '/api/deliveries');
  assert.deepEqual(JSON.parse(JSON.stringify(start.body)), input);
  start.reject(Error('start response lost'));
  await sending;
  assert.equal(c.get('compose-section').hidden, true);
  const reading = c.get('delivery-refresh').onclick(),
    original = c.requests.at(-1);
  assert.equal(original.method, 'GET');
  assert.equal(original.path, base + '/api/deliveries/' + nativeDeliveryId);
  const current = nativeDeliveryRecord({ inputDigest: c.run('deliveryTicket.inputDigest') });
  original.respond(current);
  await reading;
  assert.equal(c.get('delivery-heading').textContent, '正在交付');
  assert.equal(c.requests.filter((item) => item.path === base + '/api/deliveries').length, 1);
  assert.equal(c.requests.filter((item) => item.path.includes('/host-turns/preview')).length, 0);
});

test('native preparation preserves real tracked form membership before and after an empty confirmed start', async () => {
  const c = client({ hash: 'delivery=prepare&focus=build', draftTracking: true });
  assert.equal(c.drafts.beforeunload().prevented, false);
  await boot(c);
  assert.equal(c.get('host-instruction-form').parentElement, c.get('native-delivery-instructions'));
  assert.equal(c.get('instruction').closest('form[data-track-draft]').id, 'host-instruction-form');
  assert.equal(c.run('window.clinxDraft.hasChanges()'), false);
  assert.equal(c.drafts.beforeunload().prevented, false);
  const { sending, request } = await startDraftDelivery(c);
  request.respond(nativeDeliveryRecord({ inputDigest: c.run('deliveryTicket.inputDigest') }));
  await sending;
  assert.equal(c.drafts.beforeunload().prevented, false);
});

async function startDraftDelivery(c) {
  const preparing = c.get('native-delivery-prepare-button').onclick(),
    preview = c.requests.at(-1);
  assert.equal(preview.path, base + '/api/deliveries/preview');
  const input = {
    version: 2,
    kind: 'clinx-delivery-start',
    id: nativeDeliveryId,
    selection: preview.body,
    authorization: { deliveryId: nativeDeliveryId },
  };
  preview.respond({
    driver: 'native-goal',
    input: preview.body,
    native: null,
    cwd: '/fixture',
    markdown: 'Original complete requirement',
    checkout: { state: 'unavailable' },
    delivery: { input, continuous: true, nativePolicyPending: true },
  });
  await preparing;
  const sending = c.get('send').onclick();
  const request = await waitForNextRequest(c, preview);
  assert.equal(request.path, base + '/api/deliveries');
  return { sending, request };
}

test('only a matching confirmed native start clears the submitted instruction and shared leave guard', async () => {
  for (const outcome of ['confirmed', 'lost', 'wrong receipt', 'newer text']) {
    const c = client({ hash: 'delivery=prepare&focus=build', draftTracking: true });
    await boot(c);
    const original = 'Keep the existing permissions and check the empty-search result.';
    c.drafts.input(c.get('instruction'), original);
    assert.equal(c.drafts.beforeunload().prevented, true, outcome);
    assert.equal(c.run('textDraftStore(initialDraftId).read().text'), original);
    const { sending, request } = await startDraftDelivery(c);
    assert.equal(request.body.selection.instruction, original);
    assert.equal(c.drafts.beforeunload().prevented, true, 'pending start keeps its draft');
    if (outcome === 'newer text')
      c.drafts.input(c.get('instruction'), 'A later unsent requirement');
    if (outcome === 'lost') request.reject(Error('start response lost'));
    else
      request.respond(
        nativeDeliveryRecord({
          inputDigest:
            outcome === 'wrong receipt' ? '0'.repeat(64) : c.run('deliveryTicket.inputDigest'),
        }),
      );
    await sending;
    if (outcome === 'confirmed') {
      assert.equal(c.get('instruction').value, '');
      assert.equal(c.run('textDraftStore(initialDraftId).read()'), null);
      assert.equal(c.run('window.clinxDraft.hasChanges()'), false);
      assert.equal(c.drafts.beforeunload().prevented, false);
    } else {
      const expected = outcome === 'newer text' ? 'A later unsent requirement' : original;
      assert.equal(c.get('instruction').value, expected, outcome);
      assert.equal(c.run('textDraftStore(initialDraftId).read().text'), expected, outcome);
      assert.equal(c.drafts.beforeunload().prevented, true, outcome);
    }
    assert.equal(
      c.requests.filter((item) => item.method === 'POST' && item.path.endsWith('/deliveries'))
        .length,
      1,
    );
  }
});

test('native delivery reload keeps all observed work in one goal and reads its exact results without legacy turn records', async () => {
  const turns = Array.from({ length: 7 }, (_, i) => ({
    turnId: 'native-' + i,
    file: 'turns/native-' + i + '.json',
    digest: String(i + 1).repeat(64),
    state: 'completed',
    itemsView: 'full',
  }));
  const current = nativeDeliveryRecord({ nativeGoal: { turns } }),
    c = await openNativeDelivery(current);
  const output = c.requests.at(-1);
  assert.equal(output.path, base + '/api/results?delivery=' + nativeDeliveryId);
  output.respond(
    nativeDeliveryResults(
      current,
      turns.map((turn) => ({
        ...turn,
        observedAt: '2026-10-30T01:00:00.000Z',
        issue: null,
        output: {
          incomplete: false,
          messages: [
            {
              id: turn.turnId,
              phase: 'final_answer',
              text: 'Retained ' + turn.turnId + ' <script>neverExecute()</script>',
              truncated: false,
            },
          ],
        },
      })),
    ),
  );
  await tick();
  assert.equal(c.get('native-delivery-output-list').querySelectorAll('pre').length, 7);
  assert.match(c.get('native-delivery-output-list').textContent, /native-6 <script>/);
  assert.equal(c.get('delivery-results').href, base + '/results#delivery=' + nativeDeliveryId);
  assert.equal(c.get('delivery-continue').hidden, true);
  assert.equal(c.get('work-section').hidden, true);
  assert.ok(c.requests.every((item) => item.method === 'GET'));
  assert.equal(c.requests.filter((item) => /\/api\/host-turns\/[^?]/.test(item.path)).length, 0);
  assert.doesNotMatch(c.get('delivery-detail').textContent, /20 minutes|roundsLimit|deadline/);
});

test('native delivery questions retain drafts across observation and reply once to the exact native request', async () => {
  const request = {
    request: '"question-7"',
    basisDigest: '7'.repeat(64),
    turn: 'native-7',
    method: 'item/tool/requestUserInput',
    params: {
      threadId: session,
      turnId: 'native-7',
      questions: [
        {
          id: 'audience',
          question: 'Who may view this?',
          options: [{ label: 'Members' }, { label: 'Everyone' }],
        },
      ],
    },
    replyState: 'unanswered',
    canReply: true,
  };
  const current = nativeDeliveryRecord({ nativeGoal: { pending: [request] } }),
    c = await openNativeDelivery(current);
  c.requests.at(-1).respond(nativeDeliveryResults(current));
  await tick();
  const input = c.get('native-delivery-request-list').querySelector('textarea');
  input.value = 'Only the invited members';
  input.oninput();
  c.run('acceptDelivery(' + JSON.stringify(structuredClone(current)) + ')');
  assert.equal(c.get('native-delivery-request-list').querySelector('textarea'), input);
  assert.equal(input.value, 'Only the invited members');
  const button = c
    .get('native-delivery-request-list')
    .querySelectorAll('button')
    .find((item) => item.textContent === 'Send answers');
  assert.equal(button.disabled, false);
  button.onclick();
  await tick();
  const reply = c.requests.at(-1);
  assert.equal(reply.path, base + '/api/deliveries/' + nativeDeliveryId + '/reply');
  assert.deepEqual(JSON.parse(JSON.stringify(reply.body)), {
    requestDigest: current.requestDigest,
    request: request.request,
    turn: request.turn,
    answers: { audience: 'Only the invited members' },
    basisDigest: request.basisDigest,
  });
  const continued = nativeDeliveryRecord();
  reply.respond(continued);
  await tick();
  button.onclick();
  await tick();
  assert.equal(c.requests.filter((item) => item.path.endsWith('/reply')).length, 1);
  assert.equal(c.get('native-delivery-requests').hidden, true);
  assert.equal(
    c.requests.filter((item) => item.path.includes('/api/host-turns/') && item.method === 'POST')
      .length,
    0,
  );
});

test('an unconfirmed native reply remains one-shot after a page reload', async () => {
  const request = {
    request: '"question-8"',
    basisDigest: '8'.repeat(64),
    turn: 'native-8',
    method: 'item/tool/requestUserInput',
    params: {
      threadId: session,
      turnId: 'native-8',
      questions: [{ id: 'name', question: 'What name?' }],
    },
    replyState: 'unanswered',
    canReply: true,
  };
  const current = nativeDeliveryRecord({ nativeGoal: { pending: [request] } }),
    storage = new Map();
  const c = await openNativeDelivery(current, storage);
  c.requests.at(-1).respond(nativeDeliveryResults(current));
  await tick();
  const input = c.get('native-delivery-request-list').querySelector('textarea');
  input.value = 'Saved name';
  input.oninput();
  c.get('native-delivery-request-list').querySelector('button').onclick();
  await tick();
  c.requests.at(-1).reject(Error('reply response lost'));
  await tick();
  const reopened = await openNativeDelivery(current, storage);
  reopened.requests.at(-1).respond(nativeDeliveryResults(current));
  await tick();
  const button = reopened.get('native-delivery-request-list').querySelector('button');
  assert.equal(button.disabled, true);
  button.onclick();
  await tick();
  assert.equal(reopened.requests.filter((item) => item.path.endsWith('/reply')).length, 0);
  assert.match(reopened.get('native-delivery-request-list').textContent, /will not be sent again/);
});

test('native progress refresh observes the same goal and a stop request does not falsely confirm an active turn stopped', async () => {
  const current = nativeDeliveryRecord(),
    c = await openNativeDelivery(current);
  c.requests.at(-1).respond(nativeDeliveryResults(current));
  await tick();
  const refreshing = c.get('delivery-refresh').onclick(),
    refresh = c.requests.at(-1);
  assert.equal(refresh.path, base + '/api/deliveries/' + nativeDeliveryId + '/observe');
  assert.deepEqual(JSON.parse(JSON.stringify(refresh.body)), {});
  refresh.respond(current);
  await refreshing;
  const output = c.requests.at(-1);
  if (output.path.includes('/api/results?')) output.respond(nativeDeliveryResults(current));
  await tick();
  const stopping = c.get('delivery-stop').onclick(),
    stop = c.requests.at(-1);
  assert.equal(stop.path, base + '/api/deliveries/' + nativeDeliveryId + '/cancel');
  stop.respond(
    nativeDeliveryRecord({
      state: 'unknown',
      nativeState: 'paused',
      message: 'Future goal work is paused, but stopping the current native turn is not confirmed.',
      nativeGoal: { goal: { status: 'paused', threadId: session } },
    }),
  );
  await stopping;
  assert.equal(c.get('delivery-heading').textContent, 'Delivery progress needs checking');
  assert.match(c.get('delivery-note').textContent, /not confirmed/);
  assert.equal(c.requests.filter((item) => item.path === base + '/api/deliveries').length, 0);
});

test('native output arriving after a newer observation never replaces the displayed goal output', async () => {
  const before = nativeDeliveryRecord({
    nativeGoal: { turns: [{ turnId: 'before', digest: '1'.repeat(64) }] },
  });
  const c = await openNativeDelivery(before),
    earlier = c.requests.at(-1);
  const after = nativeDeliveryRecord({
    nativeGoal: { turns: [{ turnId: 'after', digest: '2'.repeat(64) }] },
  });
  c.run('acceptDelivery(' + JSON.stringify(after) + ')');
  earlier.respond(
    nativeDeliveryResults(before, [
      {
        turnId: 'before',
        state: 'completed',
        output: {
          incomplete: false,
          messages: [
            { id: 'old', phase: 'final_answer', text: 'Late old output', truncated: false },
          ],
        },
      },
    ]),
  );
  await tick();
  assert.doesNotMatch(c.get('native-delivery-output-list').textContent, /Late old output/);
  const later = c.requests.at(-1);
  assert.notEqual(later, earlier);
  later.respond(
    nativeDeliveryResults(after, [
      {
        turnId: 'after',
        state: 'completed',
        output: {
          incomplete: false,
          messages: [
            { id: 'new', phase: 'final_answer', text: 'Current output', truncated: false },
          ],
        },
      },
    ]),
  );
  await tick();
  assert.match(c.get('native-delivery-output-list').textContent, /Current output/);
});

test('a native delivery preparing its first thread keeps observing the same saved start without a second user action', async () => {
  for (const state of ['authorizing', 'preparing']) {
    const preparing = nativeDeliveryRecord({
      state,
      ownerPresent: false,
      observationConnected: false,
      advancing: false,
      nativeGoalReady: false,
    });
    preparing.nativeGoal = null;
    const c = await openNativeDelivery(preparing);
    const timer = c.timers.get(c.run('deliveryPoll'));
    assert.equal(typeof timer, 'function');
    const reading = timer(),
      request = c.requests.at(-1);
    assert.equal(request.method, 'GET');
    assert.equal(request.path, base + '/api/deliveries/' + nativeDeliveryId);
    request.respond(nativeDeliveryRecord());
    await reading;
    assert.equal(c.get('delivery-results').hidden, false);
    assert.equal(c.requests.filter((item) => item.method === 'POST').length, 0);
  }
});

function nativeFeedbackSelection() {
  return {
    delivery: '88888888-8888-4888-8888-888888888888',
    requestDigest: '1'.repeat(64),
    nativeRequestDigest: '2'.repeat(64),
    goalIdentityDigest: '3'.repeat(64),
    originalTurn: { turnId: 'earlier-native-result', turnDigest: '6'.repeat(64) },
    feedback: 'result-problem',
    selection: { sequence: 1, digest: '4'.repeat(64) },
  };
}
function nativeFeedbackHash(selection = nativeFeedbackSelection()) {
  return (
    'delivery=prepare&focus=build&feedbackContinuation=' +
    encodeURIComponent(JSON.stringify(selection))
  );
}
test('saved native result feedback stays pinned through preparation, connection navigation and one explicit improvement start', async () => {
  const selection = nativeFeedbackSelection();
  const c = client({ hash: nativeFeedbackHash(selection), locale: 'zh-CN' });
  await boot(c);
  assert.equal(c.get('native-delivery-prepare-heading').textContent, '改进这份成果');
  assert.match(c.get('native-delivery-feedback-context').textContent, /无需重新描述需求/);
  assert.equal(
    c.get('native-delivery-feedback-original').href,
    base + '/results#delivery=' + selection.delivery + '&goalTurn=' + selection.originalTurn.turnId,
  );
  const retained = new URL('http://localhost' + c.get('connection-settings').href);
  assert.deepEqual(
    JSON.parse(new URLSearchParams(retained.hash.slice(1)).get('feedbackContinuation')),
    selection,
  );
  assert.equal(c.requests.filter((item) => item.path === base + '/api/deliveries').length, 0);
  const preparing = c.get('native-delivery-prepare-button').onclick();
  const request = c.requests.at(-1);
  assert.deepEqual(JSON.parse(JSON.stringify(request.body.feedbackContinuation)), selection);
  assert.equal(request.body.driver, 'native-goal');
  assert.equal('tokenBudget' in request.body, false);
  const input = {
    version: 2,
    kind: 'clinx-delivery-start',
    id: nativeDeliveryId,
    selection: request.body,
    feedbackContextDigest: '5'.repeat(64),
    authorization: { deliveryId: nativeDeliveryId },
  };
  request.respond({
    driver: 'native-goal',
    input: request.body,
    native: null,
    cwd: '/fixture',
    markdown: 'Original result and exact saved feedback',
    checkout: { state: 'unavailable' },
    delivery: { input, continuous: true, nativePolicyPending: true },
  });
  await preparing;
  assert.equal(c.get('send').disabled, false);
  assert.equal(c.get('context').value, 'Original result and exact saved feedback');
  const sending = c.get('send').onclick();
  const start = await waitForNextRequest(c, request);
  assert.equal(start.path, base + '/api/deliveries');
  assert.deepEqual(JSON.parse(JSON.stringify(start.body)), input);
  start.reject(Error('response lost'));
  await sending;
  assert.equal(c.requests.filter((item) => item.path === base + '/api/deliveries').length, 1);
  assert.equal(c.requests.filter((item) => /\/(reply|cancel)$/.test(item.path)).length, 0);
});

test('previous native feedback links without an original-turn field remain readable', async () => {
  const selection = nativeFeedbackSelection();
  delete selection.originalTurn;
  const c = client({ hash: nativeFeedbackHash(selection) });
  await boot(c);
  assert.equal(c.run('entryContextError'), '');
  assert.equal(
    c.get('native-delivery-feedback-original').href,
    base + '/results#delivery=' + selection.delivery,
  );
  const preparing = c.get('native-delivery-prepare-button').onclick();
  const request = c.requests.at(-1);
  assert.deepEqual(JSON.parse(JSON.stringify(request.body.feedbackContinuation)), selection);
  request.reject(Error('fixture ends before preparation'));
  await preparing;
});

test('native improvement rejects dropped or substituted feedback in either prepared selection', async () => {
  for (const mutation of [
    'drop-input',
    'drop-selection',
    'change-feedback',
    'change-digest',
    'drop-turn',
    'change-turn',
    'change-turn-digest',
  ]) {
    const selection = nativeFeedbackSelection(),
      c = client({ hash: nativeFeedbackHash(selection) });
    await boot(c);
    const preparing = c.get('native-delivery-prepare-button').onclick(),
      request = c.requests.at(-1);
    const input = structuredClone(request.body),
      selected = structuredClone(request.body);
    if (mutation === 'drop-input') delete input.feedbackContinuation;
    if (mutation === 'drop-selection') delete selected.feedbackContinuation;
    if (mutation === 'change-feedback') selected.feedbackContinuation.feedback = 'another-result';
    if (mutation === 'change-digest') input.feedbackContinuation.selection.digest = '9'.repeat(64);
    if (mutation === 'drop-turn') delete selected.feedbackContinuation.originalTurn;
    if (mutation === 'change-turn') input.feedbackContinuation.originalTurn.turnId = 'another-turn';
    if (mutation === 'change-turn-digest')
      selected.feedbackContinuation.originalTurn.turnDigest = '7'.repeat(64);
    request.respond({
      driver: 'native-goal',
      input,
      native: null,
      cwd: '/fixture',
      markdown: 'Mismatched basis',
      checkout: { state: 'unavailable' },
      delivery: {
        input: {
          version: 2,
          kind: 'clinx-delivery-start',
          id: nativeDeliveryId,
          selection: selected,
        },
      },
    });
    await preparing;
    assert.equal(c.get('send').disabled, true, mutation);
    assert.match(
      c.get('message').textContent,
      /does not match the selected result and saved feedback/,
      mutation,
    );
    assert.equal(c.requests.filter((item) => item.path === base + '/api/deliveries').length, 0);
  }
});
test('malformed, repeated and mixed native feedback links show an actionable error and cannot prepare replacement work', async () => {
  const selection = nativeFeedbackSelection(),
    valid = nativeFeedbackHash(selection);
  for (const hash of [
    valid + '&feedbackContinuation=' + encodeURIComponent(JSON.stringify(selection)),
    valid + '&operation=' + operation,
    valid + '&deliveryContinuation=' + encodeURIComponent('{}'),
    nativeFeedbackHash({ ...selection, authority: 'extra' }),
    nativeFeedbackHash({
      ...selection,
      originalTurn: { turnId: '../unsafe', turnDigest: '6'.repeat(64) },
    }),
    nativeFeedbackHash({
      ...selection,
      originalTurn: { turnId: 'earlier-native-result', turnDigest: 'invalid' },
    }),
    nativeFeedbackHash({
      ...selection,
      originalTurn: { turnId: 'earlier-native-result', turnDigest: '6'.repeat(64), latest: true },
    }),
    nativeFeedbackHash({ ...selection, selection: { sequence: 0, digest: '4'.repeat(64) } }),
    'feedbackContinuation=' + encodeURIComponent(JSON.stringify(selection)),
  ]) {
    const c = client({ hash });
    if (c.requests.length) await boot(c);
    else await tick();
    assert.ok(c.run('entryContextError'), hash);
    if (hash.includes('delivery=prepare'))
      assert.equal(c.get('native-delivery-prepare-button').disabled, true, hash);
    else assert.equal(c.get('native-delivery-prepare').hidden, true, hash);
    assert.equal(
      c.requests.filter((item) => item.path === base + '/api/deliveries/preview').length,
      0,
    );
    if (hash.includes('delivery=prepare')) {
      assert.equal(c.get('entry-context').hidden, false);
      assert.match(c.get('entry-context').textContent, /Return to|Return/);
    }
  }
});

test('a verified completed native goal hides stale live questions without changing their archived reply state', async () => {
  const question = {
    request: '"question-retained"',
    basisDigest: '9'.repeat(64),
    turn: 'native-retained',
    method: 'item/tool/requestUserInput',
    params: {
      threadId: session,
      turnId: 'native-retained',
      questions: [{ id: 'audience', question: 'Who may view this?' }],
    },
    replyState: 'unanswered',
    canReply: true,
  };
  const attempted = {
    ...question,
    request: '"question-attempted"',
    basisDigest: 'a'.repeat(64),
    replyState: 'attempted',
    canReply: false,
  };
  const pending = [question, attempted];
  const current = nativeDeliveryRecord({ nativeGoal: { pending } });
  const c = await openNativeDelivery(current);
  c.requests.at(-1).respond(nativeDeliveryResults(current));
  await tick();
  const input = c.get('native-delivery-request-list').querySelector('textarea');
  input.value = 'Only invited members';
  input.oninput();
  const staleReply = c.get('native-delivery-request-list').querySelector('button');
  assert.equal(staleReply.disabled, false);
  const unconfirmed = nativeDeliveryRecord({
    state: 'unknown',
    nativeState: 'complete',
    advancing: false,
    nativeGoal: {
      state: 'complete',
      goal: { status: 'complete', threadId: session },
      thread: { id: session, status: { type: 'active' } },
      pending,
    },
  });
  c.run('acceptDelivery(' + JSON.stringify(unconfirmed) + ')');
  assert.equal(c.get('native-delivery-requests').hidden, false);
  assert.equal(c.get('native-delivery-request-list').querySelector('textarea'), input);
  assert.equal(input.value, 'Only invited members');
  const completed = nativeDeliveryRecord({
    ...unconfirmed,
    state: 'awaiting-review',
    pendingRequests: 0,
    nativeGoal: {
      ...unconfirmed.nativeGoal,
      thread: { id: session, status: { type: 'idle' } },
    },
  });
  c.run('acceptDelivery(' + JSON.stringify(completed) + ')');
  assert.equal(c.get('native-delivery-requests').hidden, true);
  assert.equal(c.get('native-delivery-request-list').querySelectorAll('button').length, 0);
  assert.equal(c.run('nativeDeliveryRows.size'), 0);
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(deliveryView.nativeGoal.pending)')), pending);
  assert.match(c.get('delivery-heading').textContent, /Results are ready for review/);
  await staleReply.onclick();
  await tick();
  assert.equal(c.requests.filter((item) => item.method === 'POST').length, 0);
});

async function prepareNativeFeedbackDelivery(c, id = nativeDeliveryId) {
  const preparing = c.get('native-delivery-prepare-button').onclick();
  const request = c.requests.at(-1);
  assert.equal(request.path, base + '/api/deliveries/preview');
  const input = {
    version: 2,
    kind: 'clinx-delivery-start',
    id,
    selection: request.body,
    authorization: { deliveryId: id },
  };
  request.respond({
    driver: 'native-goal',
    input: request.body,
    native: null,
    cwd: '/fixture',
    markdown: 'Original requirement, selected result and saved feedback',
    checkout: { state: 'unavailable' },
    delivery: { input, continuous: true, nativePolicyPending: true },
  });
  await preparing;
  return request;
}

async function retainPendingNativeFeedback(
  selection = nativeFeedbackSelection(),
  storage = new Map(),
  id = nativeDeliveryId,
) {
  const c = client({ hash: nativeFeedbackHash(selection), storage });
  await boot(c);
  const preview = await prepareNativeFeedbackDelivery(c, id);
  const sending = c.get('send').onclick();
  const start = await waitForNextRequest(c, preview);
  assert.equal(start.path, base + '/api/deliveries');
  assert.equal(start.body.id, id);
  start.reject(Error('start response lost'));
  await sending;
  const retained = [...storage].filter(([key, raw]) => {
    if (!key.startsWith('clinx-delivery:')) return false;
    const value = JSON.parse(raw);
    return value.version === 2 && value.id === id;
  });
  assert.equal(retained.length, 1, 'one start has exactly one recovery record');
  return { c, storage, key: retained[0][0], ticket: JSON.parse(retained[0][1]) };
}

test('same-tab native feedback starts its own improvement and preserves both exact recovery paths', async () => {
  const selection = nativeFeedbackSelection();
  const originalKey = 'clinx-delivery:' + base;
  const originalTicket = JSON.stringify({
    version: 1,
    id: selection.delivery,
    taskId: 'change',
    inputDigest: '7'.repeat(64),
  });
  const storage = new Map([[originalKey, originalTicket]]);
  const { c, key, ticket } = await retainPendingNativeFeedback(selection, storage);
  assert.notEqual(key, originalKey);
  assert.equal(storage.get(originalKey), originalTicket);
  assert.deepEqual(ticket.feedbackContinuation, selection);
  assert.equal(c.requests.filter((request) => request.path === base + '/api/deliveries').length, 1);
  assert.equal(
    c.requests.some((request) => request.path === base + '/api/deliveries/' + selection.delivery),
    false,
    'the original task ticket must not replace the selected improvement',
  );

  const reordered = {
    selection: { digest: selection.selection.digest, sequence: selection.selection.sequence },
    feedback: selection.feedback,
    originalTurn: {
      turnDigest: selection.originalTurn.turnDigest,
      turnId: selection.originalTurn.turnId,
    },
    goalIdentityDigest: selection.goalIdentityDigest,
    nativeRequestDigest: selection.nativeRequestDigest,
    requestDigest: selection.requestDigest,
    delivery: selection.delivery,
  };
  const exact = new URL(c.historyUrls.at(-1), 'http://localhost');
  assert.equal(new URLSearchParams(exact.hash.slice(1)).get('delivery'), nativeDeliveryId);
  for (const hash of [nativeFeedbackHash(reordered), exact.hash.slice(1)]) {
    const reopened = client({ hash, storage });
    await boot(reopened);
    const read = reopened.requests.at(-1);
    assert.equal(read.path, base + '/api/deliveries/' + nativeDeliveryId);
    assert.equal(read.method, 'GET');
    read.respond(nativeDeliveryRecord({ inputDigest: ticket.inputDigest }));
    await tick();
    await reopened.run('startDeliveryDelegation()');
    assert.equal(reopened.requests.filter((request) => request.method === 'POST').length, 0);
    assert.equal(storage.get(originalKey), originalTicket);
  }

  const ordinary = client({ hash: 'delivery=prepare&focus=build', storage });
  await boot(ordinary);
  assert.equal(ordinary.requests.at(-1).path, base + '/api/deliveries/' + selection.delivery);
  assert.equal(ordinary.requests.filter((request) => request.method === 'POST').length, 0);
});

test('native feedback recovery distinguishes every original-source and saved-feedback identity', async (t) => {
  const selection = nativeFeedbackSelection();
  const pending = await retainPendingNativeFeedback(selection);
  const mutations = {
    delivery: (value) => {
      value.delivery = operation;
    },
    request: (value) => {
      value.requestDigest = '9'.repeat(64);
    },
    nativeRequest: (value) => {
      value.nativeRequestDigest = '9'.repeat(64);
    },
    goal: (value) => {
      value.goalIdentityDigest = '9'.repeat(64);
    },
    turn: (value) => {
      value.originalTurn.turnId = 'another-result';
    },
    turnDigest: (value) => {
      value.originalTurn.turnDigest = '9'.repeat(64);
    },
    legacyWithoutTurn: (value) => {
      delete value.originalTurn;
    },
    feedback: (value) => {
      value.feedback = 'another-problem';
    },
    sequence: (value) => {
      value.selection.sequence = 2;
    },
    feedbackDigest: (value) => {
      value.selection.digest = '9'.repeat(64);
    },
  };
  for (const [name, mutate] of Object.entries(mutations)) {
    await t.test(name, async () => {
      const other = structuredClone(selection);
      mutate(other);
      const storage = new Map(pending.storage);
      const c = client({ hash: nativeFeedbackHash(other), storage });
      await boot(c);
      assert.equal(c.run('deliveryTicket'), null);
      assert.equal(c.get('native-delivery-prepare').hidden, false);
      assert.equal(
        c.requests.some((request) => request.path.includes('/api/deliveries/')),
        false,
      );
      assert.equal(storage.get(pending.key), pending.storage.get(pending.key));
      assert.equal(c.requests.filter((request) => request.method === 'POST').length, 0);
    });
  }
});

test('two explicitly selected feedback improvements retain separate unknown starts', async () => {
  const selection = nativeFeedbackSelection();
  const first = await retainPendingNativeFeedback(selection);
  const next = structuredClone(selection);
  next.selection = { sequence: 2, digest: '5'.repeat(64) };
  const second = await retainPendingNativeFeedback(next, first.storage, laterOperation);
  assert.notEqual(first.key, second.key);
  assert.equal(first.storage.has(first.key), true);
  assert.equal(first.storage.has(second.key), true);
  for (const [reference, id] of [
    [selection, nativeDeliveryId],
    [next, laterOperation],
  ]) {
    const c = client({ hash: nativeFeedbackHash(reference), storage: first.storage });
    await boot(c);
    assert.equal(c.requests.at(-1).path, base + '/api/deliveries/' + id);
    assert.equal(c.run('deliveryTicket.id'), id);
    assert.equal(c.requests.filter((request) => request.method === 'POST').length, 0);
  }
});

test('malformed or substituted native feedback recovery remains blocked and is never overwritten', async (t) => {
  const pending = await retainPendingNativeFeedback();
  const malformed = {
    invalidJson: '{',
    empty: '',
    nullValue: 'null',
    array: '[]',
    oldVersion: JSON.stringify({ ...pending.ticket, version: 1 }),
    missingSource: JSON.stringify({ ...pending.ticket, feedbackContinuation: undefined }),
    anotherTask: JSON.stringify({ ...pending.ticket, taskId: 'another-task' }),
    invalidId: JSON.stringify({ ...pending.ticket, id: 'not-an-operation' }),
    invalidDigest: JSON.stringify({ ...pending.ticket, inputDigest: 'not-a-digest' }),
    unknownField: JSON.stringify({ ...pending.ticket, anotherEntry: true }),
    substitutedFeedback: JSON.stringify({
      ...pending.ticket,
      feedbackContinuation: { ...pending.ticket.feedbackContinuation, feedback: 'another-problem' },
    }),
  };
  for (const [name, raw] of Object.entries(malformed)) {
    await t.test(name, async () => {
      const storage = new Map(pending.storage).set(pending.key, raw);
      const c = client({ hash: nativeFeedbackHash(), storage });
      await boot(c);
      assert.match(c.run('deliveryIssue'), /recovery could not be read/i);
      assert.equal(c.get('native-delivery-prepare-button').disabled, true);
      await c.get('native-delivery-prepare-button').onclick();
      await c.run('startDeliveryDelegation()');
      assert.equal(c.requests.filter((request) => request.method === 'POST').length, 0);
      assert.equal(storage.get(pending.key), raw);
    });
  }
});

test('native feedback recovery verifies the stored input digest against the exact returned delivery', async () => {
  const pending = await retainPendingNativeFeedback();
  const storage = new Map(pending.storage).set(
    pending.key,
    JSON.stringify({ ...pending.ticket, inputDigest: '0'.repeat(64) }),
  );
  const c = client({ hash: nativeFeedbackHash(), storage });
  await boot(c);
  const read = c.requests.at(-1);
  assert.equal(read.path, base + '/api/deliveries/' + nativeDeliveryId);
  read.respond(nativeDeliveryRecord({ inputDigest: pending.ticket.inputDigest }));
  await tick();
  assert.match(c.run('deliveryIssue'), /does not match this saved start/);
  await c.run('startDeliveryDelegation()');
  assert.equal(c.requests.filter((request) => request.method === 'POST').length, 0);
});

test('native feedback start requires confirmed single-record storage before sending', async (t) => {
  for (const failure of ['write throws', 'write omitted', 'confirmation read throws']) {
    await t.test(failure, async () => {
      const c = client({ hash: nativeFeedbackHash() });
      await boot(c);
      await prepareNativeFeedbackDelivery(c);
      c.run(
        'const failedRecoveryKey=deliveryRecoveryKey(),originalRecoverySet=sessionStorage.setItem,originalRecoveryGet=sessionStorage.getItem;',
      );
      if (failure === 'write throws') {
        c.run(
          "sessionStorage.setItem=(key,value)=>{if(key===failedRecoveryKey)throw Error('storage unavailable');return originalRecoverySet(key,value);};",
        );
      } else if (failure === 'write omitted') {
        c.run(
          'sessionStorage.setItem=(key,value)=>{if(key!==failedRecoveryKey)return originalRecoverySet(key,value);};',
        );
      } else {
        c.run(
          "sessionStorage.getItem=key=>{if(key===failedRecoveryKey)throw Error('confirmation unavailable');return originalRecoveryGet(key);};",
        );
      }
      await c.get('send').onclick();
      assert.match(c.run('deliveryIssue'), /Recovery storage is unavailable/);
      assert.equal(
        c.requests.filter((request) => request.path === base + '/api/deliveries').length,
        0,
      );
      await c.get('send').onclick();
      assert.equal(
        c.requests.filter((request) => request.path === base + '/api/deliveries').length,
        0,
      );
      if (failure === 'confirmation read throws') {
        const reopened = client({ hash: nativeFeedbackHash(), storage: c.storage });
        await boot(reopened);
        assert.equal(reopened.requests.at(-1).path, base + '/api/deliveries/' + nativeDeliveryId);
        assert.equal(reopened.requests.filter((request) => request.method === 'POST').length, 0);
      }
    });
  }
});

test('unreadable native feedback recovery cannot silently become a fresh start', async () => {
  class UnreadableRecovery extends Map {
    get(key) {
      if (key.startsWith('clinx-delivery:') && key.includes(':feedback:')) {
        throw Error('recovery read unavailable');
      }
      return super.get(key);
    }
  }
  const c = client({ hash: nativeFeedbackHash(), storage: new UnreadableRecovery() });
  await boot(c);
  assert.match(c.run('deliveryIssue'), /recovery could not be read/i);
  assert.equal(c.get('native-delivery-prepare-button').disabled, true);
  await c.get('native-delivery-prepare-button').onclick();
  assert.equal(c.requests.filter((request) => request.method === 'POST').length, 0);
});

test('completed native delivery keeps reading automatic history until the latest snapshot is complete', async () => {
  const current = nativeDeliveryRecord({
    state: 'awaiting-review',
    nativeState: 'complete',
    advancing: false,
    nativeGoal: {
      state: 'complete',
      goal: { status: 'complete', threadId: session },
      thread: { id: session, status: { type: 'idle' } },
      historyPending: true,
      historyComplete: false,
      history: { automatic: true, snapshot: '1'.repeat(64) },
    },
  });
  const c = await openNativeDelivery(current);
  const firstOutput = nativeDeliveryResults(current);
  firstOutput.nativeGoal.historyComplete = false;
  c.requests.at(-1).respond(firstOutput);
  await tick();
  assert.match(c.get('native-delivery-output-status').textContent, /part of the native history/);
  const poll = c.timers.get(c.run('deliveryPoll'));
  assert.equal(typeof poll, 'function');
  const reading = poll();
  const read = c.requests.at(-1);
  assert.equal(read.path, base + '/api/deliveries/' + nativeDeliveryId);
  const complete = nativeDeliveryRecord({
    ...current,
    nativeGoal: {
      ...current.nativeGoal,
      historyPending: false,
      historyComplete: true,
      history: { automatic: true, snapshot: '2'.repeat(64) },
    },
  });
  read.respond(complete);
  await reading;
  const output = c.requests.at(-1);
  assert.notEqual(output, read, 'a history-only change requires a fresh output read');
  assert.equal(output.path, base + '/api/results?delivery=' + nativeDeliveryId);
  output.respond(nativeDeliveryResults(complete));
  await tick();
  assert.equal(c.get('native-delivery-output-status').textContent, '');
  assert.equal(c.timers.has(c.run('deliveryPoll')), false);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('native history observation preserves expanded output and reading position across polls', async () => {
  const turn = (id) => ({
    turnId: id,
    state: 'completed',
    output: {
      incomplete: false,
      messages: [
        {
          id,
          phase: 'final_answer',
          text: 'Retained output ' + id + ' <script>literal only</script>',
          truncated: false,
        },
      ],
    },
  });
  const turns = [turn('first-turn'), turn('second-turn')];
  const current = nativeDeliveryRecord({ nativeGoal: { turns } });
  const c = await openNativeDelivery(current);
  c.requests.at(-1).respond(nativeDeliveryResults(current, turns));
  await tick();
  const list = c.get('native-delivery-output-list');
  const original = list.children.filter((node) => node.className === 'native-goal-output-turn');
  assert.equal(original.length, 2);
  for (const [index, row] of original.entries()) {
    const title = row.querySelector('summary');
    assert.equal(title.textContent, 'AI reply · Turn completed');
    assert.doesNotMatch(title.textContent, /first-turn|second-turn/);
    assert.equal(title.title, 'Original turn ID: ' + turns[index].turnId);
    assert.equal(originalMessageText(row).textContent, turns[index].output.messages[0].text);
    assert.equal(messageBody(row).textContent, turns[index].output.messages[0].text);
  }
  original[0].open = false;
  original[1].open = true;
  list.scrollTop = 87;
  const reading = c.timers.get(c.run('deliveryPoll'))();
  assert.equal(
    list.children.filter((node) => node.className === 'native-goal-output-turn')[0].open,
    false,
  );
  assert.equal(
    list.children.filter((node) => node.className === 'native-goal-output-turn')[1].open,
    true,
  );
  c.requests.at(-1).respond(current);
  await reading;
  assert.equal(
    list.children.filter((node) => node.className === 'native-goal-output-turn')[0],
    original[0],
  );
  assert.equal(
    list.children.filter((node) => node.className === 'native-goal-output-turn')[1],
    original[1],
  );
  assert.equal(list.scrollTop, 87);

  const updatedTurns = [turn('new-turn'), ...turns];
  const updated = nativeDeliveryRecord({ nativeGoal: { turns: updatedTurns } });
  const nextRead = c.timers.get(c.run('deliveryPoll'))();
  c.requests.at(-1).respond(updated);
  await nextRead;
  assert.equal(c.requests.at(-1).path, base + '/api/results?delivery=' + nativeDeliveryId);
  c.requests.at(-1).respond(nativeDeliveryResults(updated, updatedTurns));
  await tick();
  const details = list.children.filter((node) => node.className === 'native-goal-output-turn');
  assert.equal(details.length, 3);
  assert.equal(details.find((item) => item.textContent.includes('first-turn')).open, false);
  assert.equal(details.find((item) => item.textContent.includes('second-turn')).open, true);
  assert.equal(list.scrollTop, 87);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('a confirmed completed goal settles its still-active host thread through reads only', async () => {
  const current = nativeDeliveryRecord({
    state: 'unknown',
    nativeState: 'complete',
    advancing: false,
    nativeGoal: {
      state: 'complete',
      goal: { status: 'complete', threadId: session },
      thread: { id: session, status: { type: 'active' } },
      historyComplete: true,
      historyIssue: null,
      history: { automatic: true, snapshot: '1'.repeat(64) },
    },
  });
  const c = await openNativeDelivery(current);
  c.requests.at(-1).respond(nativeDeliveryResults(current));
  await tick();
  const poll = c.timers.get(c.run('deliveryPoll'));
  assert.equal(typeof poll, 'function');
  const reading = poll();
  const read = c.requests.at(-1);
  assert.equal(read.path, base + '/api/deliveries/' + nativeDeliveryId);
  read.respond(
    nativeDeliveryRecord({
      ...current,
      state: 'awaiting-review',
      nativeGoal: { ...current.nativeGoal, thread: { id: session, status: { type: 'idle' } } },
    }),
  );
  await reading;
  assert.match(c.get('delivery-heading').textContent, /Results are ready for review/);
  assert.equal(c.timers.has(c.run('deliveryPoll')), false);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('a transient completed-goal output read retries the same retained results without a new work request', async () => {
  const current = nativeDeliveryRecord({
    state: 'awaiting-review',
    nativeState: 'complete',
    advancing: false,
    nativeGoal: { state: 'complete', goal: { status: 'complete', threadId: session } },
  });
  const c = await openNativeDelivery(current),
    first = c.requests.at(-1);
  first.reject(Error('Delivery changed during result inspection'));
  await tick();
  assert.match(
    c.get('native-delivery-output-status').textContent,
    /changed during result inspection/,
  );
  const retry = c.timers.get(c.run('nativeDeliveryOutputRetry'));
  assert.equal(typeof retry, 'function');
  retry();
  const second = c.requests.at(-1);
  assert.notEqual(second, first);
  assert.equal(second.path, base + '/api/results?delivery=' + nativeDeliveryId);
  second.respond(
    nativeDeliveryResults(current, [
      {
        turnId: 'completed-turn',
        state: 'completed',
        output: {
          incomplete: false,
          messages: [
            {
              id: 'final',
              phase: 'final_answer',
              text: 'Recovered final output',
              truncated: false,
            },
          ],
        },
      },
    ]),
  );
  await tick();
  assert.match(c.get('native-delivery-output-list').textContent, /Recovered final output/);
  assert.equal(c.requests.filter((item) => item.method === 'POST').length, 0);
  assert.equal(c.run('nativeDeliveryOutputRetry'), undefined);
});
function freshDeliveryCapabilities({ connection = {}, ...overrides } = {}) {
  return {
    ...capabilities,
    deliveryDelegation: null,
    deliveryDelegationIssue: null,
    ...overrides,
    connection: {
      allowSetup: true,
      allowLocalStart: true,
      endpoint: capabilities.endpoint,
      authentication: { state: 'configured', checkedAt: '2026-10-31T01:00:00.000Z' },
      attempt: null,
      localAttempt: null,
      localAttempts: [],
      localProcess: null,
      ...connection,
    },
  };
}

function respondNativeDeliveryPreview(request) {
  assert.equal(request.path, base + '/api/deliveries/preview');
  assert.equal(request.method, 'POST');
  const input = {
    version: 2,
    kind: 'clinx-delivery-start',
    id: nativeDeliveryId,
    selection: request.body,
    ...(request.body.feedbackContinuation ? { feedbackContextDigest: '5'.repeat(64) } : {}),
    authorization: { deliveryId: nativeDeliveryId },
  };
  request.respond({
    driver: 'native-goal',
    input: request.body,
    native: null,
    cwd: '/fixture',
    markdown: 'Original complete requirement',
    checkout: { state: 'unavailable' },
    delivery: { input, continuous: true, nativePolicyPending: true },
  });
  return input;
}

function inlineConnectionStatus(extra = {}) {
  return {
    allowSetup: true,
    allowLocalStart: true,
    enabled: false,
    allowCreate: false,
    endpoint: null,
    authentication: { state: 'configured', checkedAt: '2026-10-31T01:00:00.000Z' },
    localInstallation: { state: 'found', source: 'path', executable: '/fixture/codex' },
    attempt: null,
    localAttempt: null,
    localAttempts: [],
    localProcess: null,
    ...extra,
  };
}

function feedbackHistoryWork(overrides = {}) {
  return {
    id: operation,
    kind: 'browser',
    host: 'codex',
    state: 'completed',
    connected: false,
    pendingRequests: 0,
    createdAt: '2026-10-31T01:00:00.000Z',
    source: null,
    instructionPreview: null,
    ...overrides,
  };
}
function disconnectedWorkCapabilities(connection = inlineConnectionStatus()) {
  return freshDeliveryCapabilities({ enabled: false, endpoint: null, connection });
}
function connectedInlineStatus(id) {
  const attempt = { id, state: 'connected' };
  return inlineConnectionStatus({
    enabled: true,
    endpoint: capabilities.endpoint,
    localAttempt: attempt,
    localAttempts: [attempt],
    localProcess: { state: 'running', issue: null },
  });
}
async function requestInlineConnection(c) {
  const connecting = c.get('host-connect').onclick({ preventDefault() {} });
  const check = c.requests.at(-1);
  assert.equal(check.path, base + '/api/host-connection');
  assert.equal(check.method, 'GET');
  check.respond(inlineConnectionStatus());
  await tick();
  const start = c.requests.at(-1);
  assert.equal(start.path, base + '/api/host-connection/local');
  assert.equal(start.method, 'POST');
  return { connecting, start };
}

test('the current work connects once in place, preserves its draft and scope, and only prepares a delivery', async () => {
  const c = client({ hash: 'delivery=prepare&focus=build', locale: 'zh-CN' });
  c.get('instruction').value = 'Keep my filter and error-state requirements';
  c.get('instruction').oninput();
  c.requests[0].respond(disconnectedWorkCapabilities());
  await tick();
  c.get('native-delivery-source').value = 'web';
  c.get('native-delivery-source').onchange();
  c.get('native-delivery-budget').value = '1200';
  c.get('native-delivery-budget').oninput();
  const originalUrl = c.historyUrls.at(-1);
  assert.equal(c.get('host-connect').dataset.inlineConnection, 'true');
  assert.equal(c.requests.length, 1, 'Opening this request does not connect automatically');
  const { connecting, start } = await requestInlineConnection(c);
  assert.deepEqual(Object.keys(start.body), ['id']);
  assert.deepEqual(JSON.parse(c.storage.get('clinx-host-connection:fixture')), {
    kind: 'local',
    id: start.body.id,
  });
  await c.get('host-connect').onclick({ preventDefault() {} });
  assert.equal(c.requests.length, 3, 'A second click cannot start another connection');
  const connection = connectedInlineStatus(start.body.id);
  start.respond(connection);
  await tick();
  const reread = c.requests.at(-1);
  assert.equal(reread.path, base + '/api/host-turns');
  assert.equal(reread.method, 'GET');
  reread.respond(freshDeliveryCapabilities({ connection, localProcess: connection.localProcess }));
  await tick();
  const preview = c.requests.at(-1);
  assert.equal(preview.path, base + '/api/deliveries/preview');
  assert.equal(preview.body.instruction, 'Keep my filter and error-state requirements');
  assert.equal(preview.body.source, 'web');
  assert.equal(preview.body.tokenBudget, 1200);
  respondNativeDeliveryPreview(preview);
  await connecting;
  assert.equal(c.storage.has('clinx-host-connection:fixture'), false);
  assert.equal(c.get('instruction').value, 'Keep my filter and error-state requirements');
  assert.equal(c.get('source').value, 'web');
  assert.equal(c.get('send').disabled, false);
  assert.equal(c.get('host-connection-needed').hidden, true);
  assert.equal(c.historyUrls.at(-1), originalUrl);
  assert.deepEqual(c.reloadCalls, []);
  assert.equal(c.requests.filter(({ path }) => path === base + '/api/deliveries').length, 0);
  assert.equal(
    c.requests.filter(({ path }) => path === base + '/api/host-connection/local').length,
    1,
  );
});

test('a connected work reread failure retries only the same work read without replacing the connection', async () => {
  const c = client({ hash: 'delivery=prepare&focus=build' });
  c.get('instruction').value = 'Retain this draft while reconnecting';
  c.get('instruction').oninput();
  c.requests[0].respond(disconnectedWorkCapabilities());
  await tick();
  const { connecting, start } = await requestInlineConnection(c);
  const connection = connectedInlineStatus(start.body.id);
  start.respond(connection);
  await tick();
  c.requests.at(-1).respond(freshDeliveryCapabilities({ connection, task: { id: 'other' } }));
  await connecting;
  assert.equal(c.get('host-connect').textContent, 'Read this work again');
  assert.equal(c.get('send').disabled, true);
  assert.equal(c.get('instruction').value, 'Retain this draft while reconnecting');
  const restoring = c.get('host-connect').onclick({ preventDefault() {} });
  const reread = c.requests.at(-1);
  assert.equal(reread.path, base + '/api/host-turns');
  assert.equal(reread.method, 'GET');
  reread.respond(freshDeliveryCapabilities({ connection }));
  await tick();
  respondNativeDeliveryPreview(c.requests.at(-1));
  await restoring;
  assert.equal(
    c.requests.filter(({ path }) => path === base + '/api/host-connection/local').length,
    1,
  );
  assert.equal(c.requests.filter(({ path }) => path === base + '/api/deliveries').length, 0);
  assert.equal(c.get('instruction').value, 'Retain this draft while reconnecting');
  assert.deepEqual(c.reloadCalls, []);
});

test('inline connection keeps the exact selected parent, verification context and continuation draft', async () => {
  const context = {
    focus: 'build',
    scenario: 'new-scene',
    feedback: 'new-issue',
    verification: JSON.stringify(selectedVerification),
  };
  const hash = continuationHash(context);
  const c = client({ hash });
  c.requests[0].respond(disconnectedWorkCapabilities());
  await tick();
  c.requests.at(-1).respond(completedWork({ scenario: 'old-scene', feedback: 'old-issue' }));
  await tick();
  c.get('followup-instruction').value = 'Preserve the current scenario and exact acceptance check';
  c.get('followup-instruction').oninput();
  const before = c.run('JSON.stringify(linkedPrevious)');
  const returnUrl = c.get('connection-settings').href;
  const historyReads = c.workHistoryRequests.length;
  const { connecting, start } = await requestInlineConnection(c);
  const connection = connectedInlineStatus(start.body.id);
  start.respond(connection);
  await tick();
  c.requests.at(-1).respond(freshDeliveryCapabilities({ connection }));
  await connecting;
  assert.equal(c.get('operation').value, operation);
  assert.equal(
    c.get('followup-instruction').value,
    'Preserve the current scenario and exact acceptance check',
  );
  assert.equal(c.run('JSON.stringify(linkedPrevious)'), before);
  assert.equal(c.get('connection-settings').href, returnUrl);
  assert.match(c.get('entry-context').textContent, /new-scene.*new-issue.*consumer/);
  assert.equal(
    c.workHistoryRequests.length,
    historyReads,
    'A selected parent continues reading only its own record',
  );
  assert.equal(c.get('followup-prepare').disabled, false);
  assert.deepEqual(c.reloadCalls, []);
  assert.equal(c.requests.filter(({ method }) => method === 'POST').length, 1);
});

test('an unknown inline connection retains its exact attempt and original purpose without replay', async () => {
  const hash = 'purpose=work-items&focus=contract';
  const c = client({ hash });
  c.get('instruction').value = 'Keep the proposed work breakdown';
  c.get('instruction').oninput();
  c.requests[0].respond(disconnectedWorkCapabilities());
  await tick();
  const { connecting, start } = await requestInlineConnection(c);
  start.reject(Error('Local connection response lost'));
  await connecting;
  const retained = c.storage.get('clinx-host-connection:fixture');
  assert.deepEqual(JSON.parse(retained), { kind: 'local', id: start.body.id });
  assert.equal(c.get('host-connect').dataset.inlineConnection, 'false');
  assert.equal(c.get('host-connect').href, base + '/connections#' + hash);
  assert.match(c.get('message').textContent, /response lost/);
  assert.equal(c.get('instruction').value, 'Keep the proposed work breakdown');
  assert.equal(c.run('linkedPurpose'), 'work-items');
  await c.get('host-connect').onclick({ preventDefault() {} });
  assert.equal(c.requests.length, 3);
  const restored = client({ hash, storage: c.storage });
  restored.requests[0].respond(disconnectedWorkCapabilities());
  await tick();
  await restored.get('host-connect').onclick({ preventDefault() {} });
  assert.ok(restored.requests.every(({ method }) => method === 'GET'));
  assert.equal(restored.storage.get('clinx-host-connection:fixture'), retained);
  assert.equal(restored.get('instruction').value, 'Keep the proposed work breakdown');
});

test('retained or unreadable connections and unretained request identities cannot start inline connections', async () => {
  for (const retained of [
    '',
    'broken recovery',
    JSON.stringify({ kind: 'local', id: operation }),
    JSON.stringify({ id: operation, socket: '/fixture/original.sock', allowCreate: false }),
  ]) {
    const storage = new Map([['clinx-host-connection:fixture', retained]]);
    const c = client({ hash: 'delivery=prepare&focus=build', storage });
    c.requests[0].respond(disconnectedWorkCapabilities());
    await tick();
    assert.equal(c.get('host-connect').dataset.inlineConnection, 'false');
    await c.get('host-connect').onclick({ preventDefault() {} });
    assert.equal(c.requests.length, 1);
    assert.equal(c.storage.get('clinx-host-connection:fixture'), retained);
  }
  class DiscardedConnectionStorage extends Map {
    set(key, value) {
      return key === 'clinx-host-connection:fixture' ? this : super.set(key, value);
    }
  }
  const c = client({
    hash: 'delivery=prepare&focus=build',
    storage: new DiscardedConnectionStorage(),
  });
  c.requests[0].respond(disconnectedWorkCapabilities());
  await tick();
  const connecting = c.get('host-connect').onclick({ preventDefault() {} });
  c.requests.at(-1).respond(inlineConnectionStatus());
  await connecting;
  assert.ok(c.requests.every(({ method }) => method === 'GET'));
  assert.match(c.get('message').textContent, /recovery could not be retained/);
});

test('an exact saved-feedback link prepares its settled result once and waits for one explicit improvement start', async () => {
  const selection = nativeFeedbackSelection();
  const prior = nativeDeliveryRecord({
    id: selection.delivery,
    state: 'awaiting-review',
    advancing: false,
    nativeState: 'complete',
    pendingRequests: 0,
    nativeGoal: { state: 'complete', goal: { status: 'complete' } },
  });
  const c = client({
    hash: nativeFeedbackHash(selection),
    locale: 'zh-CN',
    workHistory: {
      records: [feedbackHistoryWork({ connected: true })],
      issues: [],
      truncated: false,
      deliveryDelegation: prior,
      deliveryDelegationIssue: null,
    },
  });
  c.requests[0].respond(freshDeliveryCapabilities({ deliveryDelegation: prior }));
  await tick();
  const request = c.requests.at(-1);
  assert.equal(request.path, base + '/api/deliveries/preview');
  assert.deepEqual(JSON.parse(JSON.stringify(request.body.feedbackContinuation)), selection);
  const input = respondNativeDeliveryPreview(request);
  await tick();
  assert.equal(c.get('send').disabled, false);
  assert.equal(c.get('native-delivery-prepare-button').hidden, true);
  assert.equal(c.requests.filter(({ path }) => path === base + '/api/deliveries').length, 0);
  c.run('autoPrepareFreshDelivery();');
  assert.equal(c.requests.length, 2);
  const sending = c.get('send').onclick();
  const start = await waitForNextRequest(c, request);
  assert.equal(start.path, base + '/api/deliveries');
  assert.deepEqual(JSON.parse(JSON.stringify(start.body)), input);
  start.reject(Error('Start response lost'));
  await sending;
  assert.equal(c.requests.filter(({ path }) => path === base + '/api/deliveries').length, 1);
});

test('delivery initialization waits for its latest history read when the initial capability refresh supersedes it', async () => {
  for (const feedback of [false, true]) {
    for (const order of ['before capabilities', 'before latest history', 'after latest history']) {
      const label = (feedback ? 'feedback' : 'fresh') + ': ' + order;
      const selection = nativeFeedbackSelection();
      const prior = feedback
        ? nativeDeliveryRecord({
            id: selection.delivery,
            state: 'awaiting-review',
            advancing: false,
            nativeState: 'complete',
            pendingRequests: 0,
            nativeGoal: { state: 'complete', goal: { status: 'complete' } },
          })
        : null;
      // Real host responses include an explicit "none" summary. Applying it on
      // first load refreshes history even though no investigation is active.
      const investigation = {
        ...investigationDelegationSummary({ state: 'none' }),
        scope: 'none',
        ownerPresent: false,
        delegation: null,
        requestDigest: null,
        origin: null,
      };
      const currentHistory = {
        records: [],
        issues: [],
        truncated: false,
        investigationDelegation: investigation,
        deliveryDelegation: prior,
        deliveryDelegationIssue: null,
      };
      const c = client({
        hash: feedback ? nativeFeedbackHash(selection) : 'delivery=prepare&focus=build',
        controlledHistory: true,
      });
      assert.equal(c.workHistoryRequests.length, 1, label);
      const initial = c.workHistoryRequests[0];
      const respondInitial = () =>
        initial.respond({ ...currentHistory, issues: ['Superseded history snapshot'] });
      if (order === 'before capabilities') {
        respondInitial();
        await tick();
      }
      c.requests[0].respond(
        freshDeliveryCapabilities({
          investigationDelegation: investigation,
          deliveryDelegation: prior,
        }),
      );
      await tick();
      assert.equal(c.get('host-view').dataset.startup, 'ready', label);
      assert.equal(c.workHistoryRequests.length, 2, label);
      assert.equal(c.requests.length, 1, 'No preview before current history is known: ' + label);
      if (order === 'before latest history') {
        respondInitial();
        await tick();
        assert.equal(
          c.requests.length,
          1,
          'Superseded response cannot authorize preview: ' + label,
        );
      }
      c.workHistoryRequests[1].respond(currentHistory);
      await tick();
      const request = c.requests.at(-1);
      assert.equal(request.path, base + '/api/deliveries/preview', label);
      assert.equal(
        c.requests.filter(({ path }) => path === base + '/api/deliveries/preview').length,
        1,
        label,
      );
      if (feedback) {
        assert.deepEqual(JSON.parse(JSON.stringify(request.body.feedbackContinuation)), selection);
      }
      if (order === 'after latest history') {
        respondInitial();
        await tick();
        assert.equal(
          c.requests.length,
          2,
          'A late superseded response cannot start another preview',
        );
        assert.equal(c.run('workHistoryData.issues.length'), 0);
      }
      respondNativeDeliveryPreview(request);
      await tick();
      assert.equal(c.get('send').disabled, false, label);
      assert.equal(c.get('native-delivery-prepare-button').hidden, true, label);
      assert.equal(
        c.requests.filter(({ path }) => path === base + '/api/deliveries').length,
        0,
        'Initialization never starts model work: ' + label,
      );
    }
  }
});

test('delivery initialization cannot use superseded history when the latest read fails, is incomplete, or the user edits', async () => {
  for (const state of ['failed', 'incomplete', 'edited']) {
    const investigation = investigationDelegationSummary({ state: 'none' });
    const history = {
      records: [],
      issues: [],
      truncated: false,
      investigationDelegation: investigation,
      deliveryDelegation: null,
      deliveryDelegationIssue: null,
    };
    const c = client({ hash: nativeFeedbackHash(), controlledHistory: true });
    c.workHistoryRequests[0].respond(history);
    await tick();
    c.requests[0].respond(freshDeliveryCapabilities({ investigationDelegation: investigation }));
    await tick();
    assert.equal(c.workHistoryRequests.length, 2, state);
    if (state === 'edited') {
      c.get('instruction').value = 'Keep this changed scope for manual review';
      c.get('instruction').oninput();
    }
    if (state === 'failed') c.workHistoryRequests[1].reject(Error('Current history unavailable'));
    else c.workHistoryRequests[1].respond({ ...history, truncated: state === 'incomplete' });
    await tick();
    assert.ok(
      c.requests.every(({ method }) => method === 'GET'),
      state,
    );
    assert.equal(c.get('send').disabled, true, state);
    assert.equal(c.get('native-delivery-prepare-button').hidden, false, state);
    if (state === 'edited') {
      assert.equal(c.get('instruction').value, 'Keep this changed scope for manual review');
    }
  }
});

test('feedback auto-preview blocks unknown, active or pending work and never replaces stale saved feedback', async () => {
  const cases = [
    ['unknown delivery', { deliveryDelegation: nativeDeliveryRecord({ state: 'unknown' }) }],
    ['active delivery', { deliveryDelegation: nativeDeliveryRecord() }],
    [
      'pending decision',
      {
        deliveryDelegation: nativeDeliveryRecord({
          state: 'awaiting-decision',
          pendingRequests: 1,
        }),
      },
    ],
    [
      'advancing result',
      { deliveryDelegation: nativeDeliveryRecord({ state: 'awaiting-review' }) },
    ],
    ['missing delivery state', { deliveryDelegation: undefined }],
    ['active work', { records: [feedbackHistoryWork({ state: 'running' })] }],
    ['unknown work', { records: [feedbackHistoryWork({ state: 'unknown' })] }],
    ['pending original request', { records: [feedbackHistoryWork({ pendingRequests: 1 })] }],
    ['incomplete history', { truncated: true }],
    ['unreadable history', { issues: ['Unreadable original work'] }],
  ];
  for (const [label, change] of cases) {
    const c = client({
      hash: nativeFeedbackHash(),
      workHistory: {
        records: [],
        issues: [],
        truncated: false,
        deliveryDelegation: null,
        deliveryDelegationIssue: null,
        ...change,
      },
    });
    c.requests[0].respond(freshDeliveryCapabilities());
    await tick();
    assert.ok(
      c.requests.every(({ method }) => method === 'GET'),
      label,
    );
    assert.equal(c.get('send').disabled, true, label);
  }
  const selected = nativeFeedbackSelection();
  const stale = client({ hash: nativeFeedbackHash(selected) });
  stale.requests[0].respond(freshDeliveryCapabilities());
  await tick();
  const original = stale.requests.at(-1);
  assert.equal(original.path, base + '/api/deliveries/preview');
  original.respond({ error: 'The selected saved feedback changed' }, 409);
  await tick();
  assert.equal(stale.get('send').disabled, true);
  assert.match(stale.get('message').textContent, /selected saved feedback changed/);
  assert.deepEqual(
    JSON.parse(JSON.stringify(stale.run('linkedNativeFeedbackContinuation'))),
    selected,
  );
  stale.run('autoPrepareFreshDelivery();');
  assert.equal(
    stale.requests.length,
    2,
    'A stale feedback response does not select or submit another revision',
  );
});

test('a fresh explicit delivery prepares once without starting and only the separate Start sends the exact preview', async () => {
  const storage = new Map(),
    c = client({ hash: 'delivery=prepare&focus=build', locale: 'zh-CN', storage });
  c.requests[0].respond(freshDeliveryCapabilities());
  await tick();
  assert.equal(c.get('host-view').dataset.startup, 'ready');
  assert.deepEqual(
    c.requests.map(({ method, path }) => [method, path]),
    [
      ['GET', base + '/api/host-turns'],
      ['POST', base + '/api/deliveries/preview'],
    ],
  );
  const request = c.requests.at(-1);
  assert.deepEqual(JSON.parse(JSON.stringify(request.body)), {
    driver: 'native-goal',
    locale: 'zh-CN',
  });
  const input = respondNativeDeliveryPreview(request);
  await tick();
  assert.equal(c.get('send').disabled, false);
  assert.equal(c.get('native-delivery-prepare-button').hidden, true);
  assert.equal(c.get('context').value, 'Original complete requirement');
  c.run('renderDeliveryDelegation(); autoPrepareFreshDelivery();');
  assert.equal(c.requests.length, 2, 'Rendering the same review does not prepare or start again');
  assert.equal(c.requests.filter(({ path }) => path === base + '/api/deliveries').length, 0);

  const sending = c.get('send').onclick();
  const start = await waitForNextRequest(c, request);
  assert.equal(start.path, base + '/api/deliveries');
  assert.equal(start.method, 'POST');
  assert.deepEqual(JSON.parse(JSON.stringify(start.body)), input);
  start.reject(Error('start response lost'));
  await sending;
  assert.equal(c.requests.filter(({ method }) => method === 'POST').length, 2);

  const restored = client({ hash: 'delivery=' + nativeDeliveryId, storage });
  restored.requests[0].respond(freshDeliveryCapabilities());
  await tick();
  assert.equal(restored.requests.at(-1).path, base + '/api/deliveries/' + nativeDeliveryId);
  assert.ok(restored.requests.every(({ method }) => method === 'GET'));
  const current = nativeDeliveryRecord({
    inputDigest: c.run('deliveryTicket.inputDigest'),
    state: 'unknown',
    ownerPresent: false,
    observationConnected: false,
    nativeGoal: { connected: false, state: 'unknown' },
  });
  restored.requests.at(-1).respond(current);
  await tick();
  assert.equal(restored.get('delivery-progress').hidden, false);
  assert.ok(restored.requests.every(({ method }) => method === 'GET'));
});

test('automatic delivery preparation requires explicit empty history and a checked usable connection', async () => {
  const cases = [
    ['missing history', (info) => delete info.deliveryDelegation],
    ['missing history issue', (info) => delete info.deliveryDelegationIssue],
    ['retained delivery', (info) => (info.deliveryDelegation = nativeDeliveryRecord())],
    [
      'unreadable delivery',
      (info) => (info.deliveryDelegationIssue = 'Original record unreadable'),
    ],
    ['unknown authentication', (info) => (info.connection.authentication.state = 'unknown')],
    ['authentication required', (info) => (info.connection.authentication.state = 'required')],
    ['unchecked authentication', (info) => (info.connection.authentication.checkedAt = null)],
    ['connection checking', (info) => (info.connection.attempt = { state: 'checking' })],
    ['failed bound connection', (info) => (info.connection.attempt = { state: 'failed' })],
    ['local connection starting', (info) => (info.connection.localAttempt = { state: 'starting' })],
    [
      'another connection starting',
      (info) => (info.connection.localAttempts = [{ state: 'starting' }]),
    ],
    [
      'stopped local host',
      (info) => (info.connection.localProcess = { state: 'stopped', issue: null }),
    ],
    [
      'unconfirmed local host',
      (info) =>
        (info.connection.localProcess = { state: 'running', issue: 'Check original process' }),
    ],
    ['missing project', (info) => (info.scopes = [{ source: null, directory: null }])],
  ];
  for (const [label, change] of cases) {
    const c = client({ hash: 'delivery=prepare&focus=build' }),
      info = freshDeliveryCapabilities();
    change(info);
    c.requests[0].respond(info);
    await tick();
    assert.ok(
      c.requests.every(({ method }) => method === 'GET'),
      label,
    );
    assert.equal(c.get('send').disabled, true, label);
    assert.equal(c.get('native-delivery-prepare-button').hidden, false, label);
    assert.doesNotMatch(c.get('message').textContent, /Preparing the requirement/, label);
    if (label.includes('connection') || label === 'stopped local host') {
      assert.equal(c.get('host-connection-needed').hidden, false, label);
    }
  }
  for (const receipt of [
    '',
    'unreadable original receipt',
    JSON.stringify({ kind: 'local', id: operation }),
  ]) {
    const storage = new Map([['clinx-host-connection:fixture', receipt]]),
      c = client({ hash: 'delivery=prepare&focus=build', storage });
    c.requests[0].respond(freshDeliveryCapabilities());
    await tick();
    assert.ok(c.requests.every(({ method }) => method === 'GET'));
    assert.equal(storage.get('clinx-host-connection:fixture'), receipt);
    if (receipt) assert.match(c.get('host-connect').textContent, /Check the original connection/);
  }
  class UnreadableConnectionStorage extends Map {
    get(key) {
      if (key === 'clinx-host-connection:fixture') throw Error('Connection recovery is unreadable');
      return super.get(key);
    }
  }
  const blocked = client({
    hash: 'delivery=prepare&focus=build',
    storage: new UnreadableConnectionStorage(),
  });
  blocked.requests[0].respond(freshDeliveryCapabilities());
  await tick();
  assert.ok(blocked.requests.every(({ method }) => method === 'GET'));
  assert.match(blocked.get('host-connect').textContent, /Check the original connection/);
});

test('failed automatic delivery preview stays manual and editing a completed preview restores the review action', async () => {
  const c = client({ hash: 'delivery=prepare&focus=build' });
  c.get('instruction').value = 'Keep the selected filters';
  c.get('instruction').oninput();
  c.requests[0].respond(freshDeliveryCapabilities());
  await tick();
  const first = c.requests.at(-1);
  assert.equal(first.path, base + '/api/deliveries/preview');
  first.reject(Error('Scope read interrupted'));
  await tick();
  assert.equal(c.get('send').disabled, true);
  assert.equal(c.get('native-delivery-prepare-button').hidden, false);
  assert.match(c.get('message').textContent, /Scope read interrupted/);
  assert.equal(c.get('instruction').value, 'Keep the selected filters');
  c.run('renderDeliveryDelegation(); autoPrepareFreshDelivery();');
  assert.equal(c.requests.length, 2);
  const manual = c.get('native-delivery-prepare-button').onclick(),
    second = c.requests.at(-1);
  assert.equal(second.body.instruction, 'Keep the selected filters');
  respondNativeDeliveryPreview(second);
  await manual;
  assert.equal(c.get('native-delivery-prepare-button').hidden, true);
  c.get('preview-edit').onclick();
  assert.equal(c.get('native-delivery-prepare-button').hidden, false);
  assert.equal(c.get('preview-section').hidden, true);
  assert.equal(c.get('send').disabled, true);
  assert.equal(c.get('instruction').value, 'Keep the selected filters');
  c.run('autoPrepareFreshDelivery()');
  assert.equal(c.requests.length, 3, 'Editing requires a new deliberate scope review');
  assert.ok(c.requests.every(({ path }) => path !== base + '/api/deliveries'));
});

test('editing while automatic delivery preview is pending invalidates its response and keeps exact manual scope', async () => {
  const c = client({ hash: 'delivery=prepare&focus=build' });
  c.requests[0].respond(freshDeliveryCapabilities());
  await tick();
  const original = c.requests.at(-1);
  c.get('native-delivery-budget').value = '1200';
  c.get('native-delivery-budget').oninput();
  c.get('native-delivery-source').value = 'web';
  c.get('native-delivery-source').onchange();
  respondNativeDeliveryPreview(original);
  await tick();
  assert.equal(c.get('preview-section').hidden, true);
  assert.equal(c.get('send').disabled, true);
  assert.equal(c.get('native-delivery-prepare-button').hidden, false);
  c.run('autoPrepareFreshDelivery()');
  assert.equal(c.requests.length, 2);
  const preparing = c.get('native-delivery-prepare-button').onclick(),
    request = c.requests.at(-1);
  assert.deepEqual(JSON.parse(JSON.stringify(request.body)), {
    driver: 'native-goal',
    locale: 'en',
    source: 'web',
    tokenBudget: 1200,
  });
  respondNativeDeliveryPreview(request);
  await preparing;
  assert.equal(c.get('send').disabled, false);
  assert.equal(c.get('native-delivery-prepare-button').hidden, true);
  assert.ok(c.requests.every(({ path }) => path !== base + '/api/deliveries'));
});

test('a fresh disconnected request has one connection action while retained delivery status remains visible', async () => {
  for (const locale of ['en', 'zh-CN']) {
    const storage = new Map(),
      c = client({ hash: 'delivery=prepare&focus=build', locale, storage });
    c.get('instruction').value = 'Preserve this additional request';
    c.get('instruction').oninput();
    c.requests[0].respond(
      freshDeliveryCapabilities({
        enabled: false,
        connection: { localInstallation: { state: 'not-found', source: 'path', executable: null } },
      }),
    );
    await tick();
    assert.equal(c.get('host-connection-needed').hidden, false);
    assert.equal(c.get('native-delivery-prepare').hidden, true);
    assert.equal(c.get('instruction').value, 'Preserve this additional request');
    assert.equal(c.get('host-connect').href, base + '/connections#delivery=prepare&focus=build');
    assert.doesNotMatch(c.get('message').textContent, /saved|已保存/i);
    assert.ok(c.requests.every(({ method }) => method === 'GET'));
    const returning = client({ hash: 'delivery=prepare&focus=build', locale, storage });
    returning.requests[0].respond(freshDeliveryCapabilities());
    await tick();
    assert.equal(returning.get('native-delivery-prepare').hidden, false);
    assert.equal(returning.get('instruction').value, 'Preserve this additional request');
    assert.equal(returning.requests.at(-1).body.instruction, 'Preserve this additional request');
    respondNativeDeliveryPreview(returning.requests.at(-1));
    await tick();
    assert.equal(returning.get('send').disabled, false);
  }

  const retained = client({ hash: 'delivery=' + nativeDeliveryId });
  retained.requests[0].respond(freshDeliveryCapabilities({ enabled: false }));
  await tick();
  const read = retained.requests.at(-1);
  assert.equal(read.path, base + '/api/deliveries/' + nativeDeliveryId);
  read.respond(
    nativeDeliveryRecord({
      state: 'unknown',
      ownerPresent: false,
      observationConnected: false,
      nativeGoal: { connected: false, state: 'unknown' },
    }),
  );
  await tick();
  assert.equal(retained.get('delivery-progress').hidden, false);
  assert.equal(retained.get('native-delivery-state').hidden, false);
  assert.ok(retained.requests.every(({ method }) => method === 'GET'));
});

test('ordinary work and retained legacy operations do not become automatic fresh delivery previews', async () => {
  const ordinary = client();
  ordinary.requests[0].respond(freshDeliveryCapabilities());
  await tick();
  assert.equal(ordinary.requests.at(-1).path, base + '/api/host-turns/sessions');
  ordinary.requests.at(-1).respond({ sessions: [], nextCursor: null });
  await tick();
  assert.deepEqual(
    ordinary.requests.map(({ method, path }) => [method, path]),
    [
      ['GET', base + '/api/host-turns'],
      ['POST', base + '/api/host-turns/sessions'],
    ],
  );

  const retained = client({ hash: 'delivery=prepare&focus=build' });
  retained.get('operation').value = operation;
  retained.requests[0].respond(freshDeliveryCapabilities());
  await tick();
  const read = retained.requests.at(-1);
  assert.equal(read.path, base + '/api/host-turns/' + operation);
  read.respond(record({ state: 'completed', connected: false }));
  await tick();
  assert.equal(retained.get('operation').value, operation);
  assert.ok(retained.requests.every(({ method }) => method === 'GET'));
});
test('automatic delivery preview waits for confirmed empty history without blocking the page or replaying after edits', async () => {
  const previous = {
    id: operation,
    kind: 'browser',
    host: 'codex',
    state: 'completed',
    connected: false,
    pendingRequests: 0,
    createdAt: '2026-10-30T01:00:00.000Z',
    source: null,
  };
  for (const state of [
    'empty',
    'previous work',
    'incomplete',
    'issues',
    'unreadable',
    'edited',
    'late delivery',
    'late delivery issue',
    'missing delivery',
    'missing delivery issue',
  ]) {
    let finishHistory, failHistory;
    const workHistory = new Promise((resolve, reject) => {
        finishHistory = resolve;
        failHistory = reject;
      }),
      c = client({ hash: 'delivery=prepare&focus=build', workHistory });
    c.requests[0].respond(freshDeliveryCapabilities());
    await tick();
    assert.equal(c.get('host-view').dataset.startup, 'ready', state);
    assert.equal(c.requests.length, 1, 'History still pending: ' + state);
    assert.equal(c.workHistoryRequests.length, 1, state);
    assert.equal(c.get('send').disabled, true, state);
    if (state === 'edited') {
      c.get('instruction').value = 'A deliberate change while the earlier work is being read';
      c.get('instruction').oninput();
    }
    if (state === 'unreadable') failHistory(Error('Previous work could not be read'));
    else {
      const history = {
        records: state === 'previous work' ? [previous] : [],
        issues: state === 'issues' ? [{ message: 'An earlier work record is unreadable' }] : [],
        truncated: state === 'incomplete',
        deliveryDelegation: state === 'late delivery' ? nativeDeliveryRecord() : null,
        deliveryDelegationIssue:
          state === 'late delivery issue' ? 'The original delivery could not be read' : null,
      };
      if (state === 'missing delivery') delete history.deliveryDelegation;
      if (state === 'missing delivery issue') delete history.deliveryDelegationIssue;
      finishHistory(history);
    }
    await tick();
    if (state === 'empty') {
      assert.equal(c.requests.length, 2);
      respondNativeDeliveryPreview(c.requests.at(-1));
      await tick();
      assert.equal(c.get('send').disabled, false);
    } else {
      assert.equal(c.requests.length, 1, state);
      assert.equal(c.get('send').disabled, true, state);
      assert.equal(c.get('native-delivery-prepare-button').hidden, false, state);
    }
    assert.ok(
      c.requests.every(({ path }) => path !== base + '/api/deliveries'),
      state,
    );
    assert.equal(c.workHistoryRequests.length, 1, 'The existing history read was reused: ' + state);
  }
});

async function openOrdinaryWorkScene(options = {}, capabilityOverrides = {}) {
  const c = client(options);
  c.requests[0].respond(freshDeliveryCapabilities({ allowCreate: true, ...capabilityOverrides }));
  await tick();
  const discovery = c.requests.find((item) => item.path === base + '/api/host-turns/sessions');
  if (discovery) {
    discovery.respond({ sessions: [], nextCursor: null });
    await tick();
  }
  return c;
}

test('the work scene puts current output and responses ahead of manual setup and secondary records', () => {
  for (const locale of ['en', 'zh-CN']) {
    const html = hostTurnHtml(locale).split('<script>')[0];
    const position = (id) => {
      const index = html.indexOf('id="' + id + '"');
      assert.notEqual(index, -1, id);
      assert.equal(
        html.indexOf('id="' + id + '"', index + 1),
        -1,
        'Unique existing control: ' + id,
      );
      return index;
    };
    assert.ok(position('delivery-progress') < position('compose-section'));
    assert.ok(position('work-section') < position('compose-section'));
    assert.ok(position('work-section') < position('work-history'));
    assert.ok(position('work-section') < position('host-alternatives'));
    assert.ok(position('pending') < position('work-output'));
    assert.ok(position('work-output') < position('work-trace'));
    assert.ok(position('followup-home') < position('recovery-controls'));
    assert.match(html, /<details id="work-history"[^>]* hidden>/);
    assert.doesNotMatch(html, /<details[^>]+id="work-history"[^>]*\bopen\b/);
    assert.match(html, /<details id="existing-sessions" class="host-existing-sessions">/);
    assert.match(
      html,
      /<details id="followup-instruction-options" class="host-instruction-options" open>/,
    );
    assert.match(html, locale === 'zh-CN' ? /先讨论或探索/ : /Discuss or explore first/);
  }
});

test('an empty ordinary work scene offers the exact delivery preparation entry without sending any work', async () => {
  const c = await openOrdinaryWorkScene();
  assert.equal(c.get('work-entry').hidden, false);
  assert.equal(c.get('work-entry-start').href, base + '/work#delivery=prepare');
  assert.equal(c.get('compose-section').open, false);
  assert.equal(c.get('existing-sessions').open, false);
  assert.equal(c.get('send').disabled, true);
  assert.ok(c.requests.every((item) => !item.path.includes('/api/deliveries')));
  assert.equal(
    c.requests.filter((item) => item.method === 'POST' && item.path === base + '/api/host-turns')
      .length,
    0,
  );
  const next = client({ hash: c.get('work-entry-start').href.split('#')[1] });
  next.requests[0].respond(freshDeliveryCapabilities());
  await tick();
  assert.equal(next.requests.at(-1).path, base + '/api/deliveries/preview');
  respondNativeDeliveryPreview(next.requests.at(-1));
  await tick();
  assert.equal(next.get('send').disabled, false);
  assert.equal(next.requests.filter((item) => item.path === base + '/api/deliveries').length, 0);
});

test('manual exploration keeps the visible input and does not start work or recollapse after late history reads', async () => {
  let finishHistory;
  const workHistory = new Promise((resolve) => {
    finishHistory = resolve;
  });
  const c = await openOrdinaryWorkScene({ workHistory });
  assert.equal(c.get('work-entry').hidden, true);
  const before = c.requests.length;
  c.get('work-entry-manual').onclick();
  assert.equal(c.get('compose-section').open, true);
  assert.equal(c.get('instruction-options').open, true);
  c.get('instruction').value = 'Discuss the existing behavior before making changes';
  c.get('instruction').oninput();
  finishHistory({
    records: [],
    issues: [],
    truncated: false,
    deliveryDelegation: null,
    deliveryDelegationIssue: null,
  });
  await tick();
  c.run('renderWorkSceneEntry()');
  assert.equal(c.get('work-entry').hidden, true);
  assert.equal(c.get('compose-section').open, true);
  assert.equal(c.get('instruction').value, 'Discuss the existing behavior before making changes');
  assert.equal(c.requests.length, before);
  assert.match(
    c.storage.get('clinx-text-draft:host:fixture:' + base + ':initial'),
    /Discuss the existing behavior/,
  );
});

test('incomplete history, selected work and retained drafts never become an empty-scene start suggestion', async () => {
  const empty = {
    records: [],
    issues: [],
    truncated: false,
    deliveryDelegation: null,
    deliveryDelegationIssue: null,
  };
  for (const [label, options, info] of [
    ['partial index', { workHistory: { ...empty, truncated: true } }, {}],
    ['read issue', { workHistory: { ...empty, issues: ['A saved record could not be read'] } }, {}],
    ['unavailable delivery history', {}, { deliveryDelegationIssue: 'Original work needs review' }],
    ['missing delivery history', {}, { deliveryDelegation: undefined }],
    ['selected scenario', { hash: 'scenario=checkout' }, {}],
    ['selected operation', { hash: 'operation=' + operation }, {}],
    [
      'retained draft',
      {
        storage: new Map([
          [
            'clinx-text-draft:host:fixture:' + base + ':initial',
            JSON.stringify({ version: 1, text: 'Keep this exact request', pending: null }),
          ],
        ]),
      },
      {},
    ],
  ]) {
    const c = await openOrdinaryWorkScene(options, info);
    assert.equal(c.get('work-entry').hidden, true, label);
    assert.equal(
      c.requests.filter((item) => item.path === base + '/api/deliveries').length,
      0,
      label,
    );
    assert.equal(
      c.requests.filter((item) => item.path === base + '/api/host-turns' && item.method === 'POST')
        .length,
      0,
      label,
    );
    if (label === 'retained draft') {
      assert.equal(c.get('instruction').value, 'Keep this exact request');
      assert.equal(c.get('instruction-options').open, true);
      assert.equal(c.get('compose-section').open, true);
    }
  }
});

test('the scene moves native observation metadata into details without moving or replacing response controls', async () => {
  const c = await openOrdinaryWorkScene();
  const context = c
    .get('native-delivery-state')
    .children.find((node) => node.id === 'native-work-context');
  assert.equal(context.tagName, 'DETAILS');
  assert.equal(context.open, false);
  assert.equal(context.children[0].textContent, 'Project, usage and observation details');
  for (const id of [
    'native-delivery-scope',
    'native-delivery-usage',
    'native-delivery-observed',
    'native-delivery-boundary',
  ])
    assert.equal(c.get(id).parentElement, context, id);
  for (const id of [
    'native-delivery-connection',
    'native-delivery-requests',
    'native-delivery-request-list',
    'native-delivery-output',
  ])
    assert.equal(
      context.contains(c.get(id)),
      false,
      'Keep the work and response surface outside metadata: ' + id,
    );
  c.get('native-delivery-observed').textContent = 'Read from the same retained goal';
  assert.match(context.textContent, /same retained goal/);
  assert.equal(c.requests.filter((item) => item.path === base + '/api/deliveries').length, 0);
});

test('a visible continuation composer preserves the user disclosure choice and draft across current-work polls', async () => {
  const c = client();
  await boot(c);
  const current = completedWork();
  render(c, current);
  assert.equal(c.get('followup-section').hidden, false);
  assert.equal(c.get('followup-instruction-options').open, true);
  c.get('followup-instruction').value = 'Keep this follow-up before preparing';
  c.get('followup-instruction').oninput();
  c.get('followup-instruction-options').open = false;
  const before = c.requests.length;
  render(c, current);
  assert.equal(c.get('followup-instruction-options').open, false);
  assert.equal(c.get('followup-instruction').value, 'Keep this follow-up before preparing');
  assert.equal(c.requests.length, before);
  render(c, { ...current, state: 'unknown', connected: false });
  assert.equal(c.get('followup-section').hidden, true);
  assert.equal(c.get('followup-instruction').value, 'Keep this follow-up before preparing');
});

test('historical work startup retries only explicitly busy reads, retaining the exact operation and draft', async () => {
  const c = client({ hash: 'operation=' + operation, locale: 'zh-CN' });
  c.get('instruction').value = '保留草稿';
  const busy = { error: 'Review is busy; retry after the current request' };
  const fire = async () => {
    const [id, callback] = [...c.timers.entries()].at(-1);
    c.timers.delete(id);
    callback();
    await tick();
  };
  c.requests[0].respond(busy, 503);
  await tick();
  assert.equal(c.get('host-view').dataset.startup, 'loading');
  assert.equal(c.requests.length, 1);
  await fire();
  assert.equal(c.requests[1].path, c.requests[0].path);
  c.requests[1].respond({ ...capabilities, enabled: false });
  await tick();
  const original = c.requests.at(-1);
  assert.equal(original.path, base + '/api/host-turns/' + operation);
  original.respond(busy, 503);
  await tick();
  await fire();
  assert.equal(c.requests.at(-1).path, original.path);
  const saved = completedWork();
  c.requests.at(-1).respond(saved);
  await tick();
  assert.equal(c.get('host-view').dataset.startup, 'ready');
  assert.equal(c.get('operation').value, operation);
  assert.equal(c.get('instruction').value, '保留草稿');
  assert.ok(c.requests.every((r) => r.method === 'GET' && r.body === undefined));
  assert.equal(c.get('followup-prepare').disabled, true);
});

test('exact busy response never retries a native write', async () => {
  const c = client();
  await boot(c);
  const input = { id: operation, session };
  const write = c.run('api("/api/host-turns", ' + JSON.stringify(input) + ')');
  const request = c.requests.at(-1);
  const count = c.requests.length;
  const before = c.timers.size;
  request.respond({ error: 'Review is busy; retry after the current request' }, 503);
  await assert.rejects(write);
  assert.equal(request.method, 'POST');
  assert.equal(c.requests.length, count);
  assert.equal(c.timers.size, before);
});

test('a busy read of a previous operation cannot retry after selection changes', async () => {
  const c = client({ hash: 'operation=' + operation });
  c.requests[0].respond({ ...capabilities, enabled: false });
  await tick();
  const original = c.requests.at(-1);
  original.respond({ error: 'Review is busy; retry after the current request' }, 503);
  await tick();
  const [timer, callback] = [...c.timers.entries()].at(-1);
  c.get('operation').value = laterOperation;
  const newer = c.run('inspect()');
  const newerRequest = c.requests.at(-1);
  assert.equal(newerRequest.path, base + '/api/host-turns/' + laterOperation);
  newerRequest.respond(completedWork({ id: laterOperation }));
  await newer;
  const count = c.requests.length;
  c.timers.delete(timer);
  callback();
  await tick();
  assert.equal(c.requests.length, count);
  assert.equal(c.get('operation').value, laterOperation);
  assert.ok(c.requests.every((r) => r.method === 'GET'));
});
