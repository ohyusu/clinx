import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Script, createContext, runInContext } from 'node:vm';
import { taskRecoveryHtml, taskRecoveryPolicy } from '../dist/review-task-recovery-ui.js';
import { workspaceHtml } from '../dist/review-workspace-ui.js';

const tick = () => new Promise(setImmediate);
const submission = '11111111-1111-4111-8111-111111111111';
const base = '/tasks/change';
const snapshot = () => ({
  taskId: 'change',
  state: 'missing',
  history: {
    state: 'missing-contract',
    records: [
      {
        kind: 'observation',
        path: '.clinx/evidence/change/original/record.json',
        sha256: 'a'.repeat(64),
      },
    ],
    issues: [],
    truncated: false,
  },
  historyDigest: 'b'.repeat(64),
  checkpointSequence: 4,
  workspace: {
    state: 'ready',
    configDigest: 'c'.repeat(64),
    sources: [
      { id: 'web', path: '../web' },
      { id: 'service', path: '../service' },
    ],
  },
  summaries: [
    {
      kind: 'observation',
      path: '.clinx/evidence/change/original/record.json',
      text: 'Earlier test result; not current acceptance.',
    },
  ],
  allowTaskWrites: true,
});

function client({
  html = taskRecoveryHtml('en'),
  path = base + '/recovery',
  hash = '#token=fixture',
  storage = new Map(),
} = {}) {
  const elements = new Map(),
    requests = [],
    replacements = [];
  class Element {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.dataset = {};
      this.attributes = new Map();
      this.value = '';
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.open = false;
      this.readOnly = false;
      this._text = '';
      this.classList = { toggle() {} };
    }
    set innerHTML(_) {
      throw new Error('Saved material must remain literal text');
    }
    set textContent(value) {
      this.children = [];
      this._text = String(value);
    }
    get textContent() {
      return this._text + this.children.map((child) => child.textContent ?? '').join('');
    }
    append(...values) {
      for (const value of values) {
        const child =
          typeof value === 'string'
            ? Object.assign(new Element('#text'), { textContent: value })
            : value;
        child.parentElement = this;
        this.children.push(child);
      }
    }
    replaceChildren(...children) {
      this.children = [];
      this._text = '';
      this.append(...children);
    }
    querySelectorAll(selector) {
      const tags = selector.split(',').map((tag) => tag.trim().toUpperCase());
      return this.children.flatMap((child) => [
        ...(tags.includes(child.tagName) ||
        (selector === '[data-field]' && child.dataset.field) ||
        (selector === '.source-row' && child.className === 'source-row')
          ? [child]
          : []),
        ...child.querySelectorAll(selector),
      ]);
    }
    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }
    hasAttribute(name) {
      return this.attributes.has(name);
    }
    focus() {
      this.focused = true;
    }
    remove() {
      if (this.parentElement)
        this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
    }
  }
  for (const [, tag, before, id, after] of html.matchAll(
    /<([a-z][a-z0-9-]*)\b([^>]*?)\bid="([^"]+)"([^>]*)>/g,
  )) {
    const element = new Element(tag),
      attrs = before + ' ' + after;
    element.id = id;
    element.hidden = /\bhidden\b/.test(attrs);
    element.disabled = /\bdisabled\b/.test(attrs);
    element.href = /\bhref="([^"]*)"/.exec(attrs)?.[1];
    elements.set(id, element);
  }
  const get = (id) => elements.get(id) ?? null;
  const context = createContext({
    window: {},
    document: {
      documentElement: { lang: 'en' },
      getElementById: get,
      createElement: (tag) => new Element(tag),
      createTextNode: (text) => Object.assign(new Element('#text'), { textContent: text }),
      querySelectorAll: (selector) =>
        selector === '#source-list input'
          ? get('source-list').querySelectorAll('input')
          : selector === '.source-row'
            ? get('sources').querySelectorAll('.source-row')
            : [],
    },
    crypto: { randomUUID: () => submission },
    URLSearchParams,
    location: { pathname: path, hash },
    history: { replaceState: (...args) => replacements.push(args.at(-1)) },
    sessionStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
    fetch: (url, options = {}) =>
      new Promise((resolve, reject) =>
        requests.push({
          path: url,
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
  runInContext(html.match(/<script>([\s\S]*)<\/script>/)[1], context);
  return { get, requests, storage, replacements, run: (source) => runInContext(source, context) };
}

async function boot(c, data = snapshot()) {
  assert.equal(c.requests[0].path, base + '/api/recovery');
  c.requests[0].respond(data);
  await tick();
}
function type(c, text = 'Use the original PRD: https://example.test/requirements/change') {
  c.get('request-text').value = text;
  c.get('request-text').oninput();
}
const submit = (c) => c.get('recovery-form').onsubmit({ preventDefault() {} });
const postCount = (c) => c.requests.filter((request) => request.method === 'POST').length;
const sourceBoxes = (c) => c.get('source-list').querySelectorAll('input');

test('recovery shells retain a matching CSP in both languages without task data', () => {
  for (const locale of ['en', 'zh-CN']) {
    const html = taskRecoveryHtml(locale),
      script = html.match(/<script>([\s\S]*)<\/script>/)[1];
    new Script(script);
    assert.ok(
      taskRecoveryPolicy.includes(
        "'sha256-" + createHash('sha256').update(script).digest('base64') + "'",
      ),
    );
    assert.doesNotMatch(html, /Earlier test result|\.clinx\/evidence\/change/);
  }
});

test('missing requirements expose historical summaries as text and save only explicit current input', async () => {
  const c = client(),
    data = snapshot();
  data.summaries[0].text = '<img src=x onerror=alert(1)> Earlier observation';
  await boot(c, data);
  assert.equal(c.get('request-text').value, '');
  assert.match(c.get('history-content').textContent, /<img src=x onerror=alert\(1\)>/);
  assert.equal(c.get('save').disabled, true);
  assert.ok(sourceBoxes(c).every((box) => box.checked));
  assert.equal(postCount(c), 0);
  type(c);
  sourceBoxes(c)[1].checked = false;
  sourceBoxes(c)[1].onchange();
  const saving = submit(c),
    request = c.requests.at(-1);
  assert.equal(request.path, base + '/api/recovery');
  assert.deepEqual(request.body, {
    submission,
    expectedHistoryDigest: data.historyDigest,
    expectedConfigDigest: data.workspace.configDigest,
    text: c.get('request-text').value,
    sources: ['web'],
    locale: 'en',
  });
  assert.equal(c.get('save').disabled, true);
  request.respond({ task: 'change', id: 'change', path: 'clinx/tasks/change/contract.json' });
  await saving;
  assert.equal(c.get('open-current').href, base + '/');
  assert.equal(c.get('editor').hidden, true);
  assert.match(c.get('message').textContent, /AI work has not started/);
  assert.equal(
    [...c.storage.keys()].filter((key) => key.startsWith('clinx-text-draft:')).length,
    0,
  );
  assert.equal(postCount(c), 1);
});

test('a missing configuration keeps the draft and selects current projects only after connection', async () => {
  const c = client(),
    data = snapshot();
  data.workspace = { state: 'unavailable', issue: 'Configuration missing' };
  await boot(c, data);
  type(c, 'Keep this original request');
  assert.equal(c.get('setup-link').href, '/workspace#recoveryTask=change');
  assert.equal(c.get('save').disabled, true);
  const returned = client({ storage: c.storage });
  await boot(returned);
  assert.equal(returned.get('request-text').value, 'Keep this original request');
  assert.equal(sourceBoxes(returned).length, 2);
  assert.ok(sourceBoxes(returned).every((box) => box.checked));
  assert.equal(returned.get('save').disabled, false);
  assert.equal(postCount(returned), 0);
});

test('removed projects remain removable and block saving until the user selects current scope', async () => {
  const original = client(),
    old = snapshot();
  old.workspace.sources = [{ id: 'old-service', path: '../old-service' }];
  await boot(original, old);
  type(original, 'Keep this original requirement');
  const returned = client({ storage: original.storage }),
    current = snapshot();
  current.workspace.sources = [{ id: 'new-service', path: '../new-service' }];
  await boot(returned, current);
  assert.equal(returned.get('request-text').value, 'Keep this original requirement');
  assert.match(returned.get('source-list').textContent, /old-service.*Not currently connected/);
  assert.equal(returned.get('recovery-source-details').open, true);
  const boxes = sourceBoxes(returned);
  assert.equal(boxes.find((box) => box.value === 'old-service').checked, true);
  assert.equal(boxes.find((box) => box.value === 'new-service').checked, false);
  assert.equal(returned.get('save').disabled, true);
  await submit(returned);
  assert.equal(postCount(returned), 0);
  const missing = boxes.find((box) => box.value === 'old-service');
  missing.checked = false;
  missing.onchange();
  assert.equal(
    returned.get('save').disabled,
    true,
    'Removing a missing project does not select a replacement',
  );
  assert.equal(
    sourceBoxes(returned).some((box) => box.value === 'old-service'),
    false,
  );
  const replacement = sourceBoxes(returned).find((box) => box.value === 'new-service');
  replacement.checked = true;
  replacement.onchange();
  assert.equal(returned.get('save').disabled, false);
  const saving = submit(returned),
    request = returned.requests.at(-1);
  assert.deepEqual(request.body.sources, ['new-service']);
  request.respond({ task: 'change', id: 'change', path: 'clinx/tasks/change/contract.json' });
  await saving;
  assert.equal(postCount(returned), 1);
});

test('an uncertain save stays on the same submission and is never replayed by reload or a missing read', async () => {
  const c = client();
  await boot(c);
  type(c);
  const saving = submit(c);
  c.requests.at(-1).reject(new Error('response lost'));
  await saving;
  assert.equal(c.get('request-text').readOnly, true);
  await submit(c);
  assert.equal(postCount(c), 1);
  const reading = c.get('reload').onclick();
  c.requests.at(-1).respond(snapshot());
  await reading;
  assert.equal(c.get('save').disabled, true);
  assert.equal(c.get('request-text').readOnly, true);
  const restored = client({ storage: c.storage });
  await boot(restored);
  assert.equal(restored.get('save').disabled, true);
  assert.match(restored.get('message').textContent, /still unconfirmed/);
  assert.equal(postCount(restored), 0);
  assert.equal(
    JSON.parse([...c.storage].find(([key]) => key.startsWith('clinx-text-draft:'))[1]).submission,
    submission,
  );
});

test('an existing current requirement after a lost save is not attributed to this page', async () => {
  const c = client();
  await boot(c);
  type(c);
  const saving = submit(c);
  c.requests.at(-1).respond({ error: 'Unknown save state' }, 400);
  await saving;
  const reading = c.get('reload').onclick();
  c.requests
    .at(-1)
    .respond({ ...snapshot(), state: 'present', current: { title: '<b>Current requirement</b>' } });
  await reading;
  assert.equal(c.get('task-name').textContent, '<b>Current requirement</b>');
  assert.match(c.get('message').textContent, /does not confirm who saved it/);
  assert.equal(c.get('open-current').hidden, false);
  assert.equal(c.get('open-current').href, base + '/');
  assert.equal(c.get('editor').hidden, true);
  assert.equal(postCount(c), 1);
});

test('a matching before-recording refusal allows editing but requires fresh state before another explicit save', async () => {
  const c = client();
  await boot(c);
  type(c);
  const saving = submit(c),
    request = c.requests.at(-1);
  request.respond(
    {
      error: 'History changed',
      recovery: {
        taskId: 'change',
        submission,
        state: 'not-recorded',
        expectedHistoryDigest: request.body.expectedHistoryDigest,
        expectedConfigDigest: request.body.expectedConfigDigest,
      },
    },
    400,
  );
  await saving;
  assert.equal(c.get('request-text').readOnly, false);
  assert.equal(c.get('save').disabled, true);
  assert.match(c.get('message').textContent, /refused before recording/);
  type(c, 'Updated request');
  await submit(c);
  assert.equal(postCount(c), 1);
  const reading = c.get('reload').onclick(),
    next = snapshot();
  next.historyDigest = 'd'.repeat(64);
  c.requests.at(-1).respond(next);
  await reading;
  assert.equal(c.get('save').disabled, false);
  assert.equal(postCount(c), 1);
  const nextSave = submit(c),
    nextRequest = c.requests.at(-1);
  assert.equal(nextRequest.body.submission, submission);
  assert.equal(nextRequest.body.expectedHistoryDigest, next.historyDigest);
  assert.equal(nextRequest.body.text, 'Updated request');
  nextRequest.respond({ task: 'change' });
  await nextSave;
  assert.equal(postCount(c), 2);
});

test('a mismatched or unbound refusal cannot unlock an uncertain submission', async () => {
  for (const mismatch of [
    { submission: '22222222-2222-4222-8222-222222222222' },
    { taskId: 'other' },
    { expectedHistoryDigest: 'd'.repeat(64) },
    { expectedConfigDigest: undefined },
  ]) {
    const c = client();
    await boot(c);
    type(c);
    const saving = submit(c),
      request = c.requests.at(-1);
    request.respond(
      {
        error: 'Rejected',
        recovery: {
          taskId: 'change',
          submission,
          state: 'not-recorded',
          expectedHistoryDigest: request.body.expectedHistoryDigest,
          expectedConfigDigest: request.body.expectedConfigDigest,
          ...mismatch,
        },
      },
      400,
    );
    await saving;
    assert.equal(c.get('request-text').readOnly, true);
    assert.equal(c.get('save').disabled, true);
    await submit(c);
    assert.equal(postCount(c), 1);
  }
});

test('unverified or damaged current records and disabled writes do not offer a usable save action', async () => {
  for (const alteration of [
    { state: 'unverified' },
    { state: 'invalid' },
    { allowTaskWrites: false },
  ]) {
    const c = client();
    await boot(c, { ...snapshot(), ...alteration });
    type(c);
    assert.equal(c.get('save').disabled, true);
    await submit(c);
    assert.equal(postCount(c), 0);
  }
});

test('stale reads cannot replace a newer recovery state or submitted text', async () => {
  const c = client(),
    old = c.requests[0],
    reading = c.run('read()');
  c.requests.at(-1).respond(snapshot());
  await reading;
  type(c, 'The current draft');
  old.respond({ ...snapshot(), state: 'present', current: { title: 'Older response' } });
  await tick();
  assert.equal(c.get('task-name').textContent, 'change');
  assert.equal(c.get('request-text').value, 'The current draft');
  assert.equal(c.get('save').disabled, false);
});

const connectedWorkspace = {
  workspace: {
    root: '/fixture',
    state: 'valid',
    config: {
      name: 'workspace',
      sources: [{ id: 'web', path: '../web', inputs: ['src'] }],
      checks: [],
    },
    discovery: { sources: [], candidates: [], locations: [] },
  },
  allowWorkspaceSetup: true,
  allowTaskWrites: false,
};

test('project setup returns to the same recovery even when task editing is disabled', async () => {
  const c = client({
    html: workspaceHtml('en'),
    path: '/workspace',
    hash: '#token=fixture&recoveryTask=change',
  });
  c.requests[0].respond(connectedWorkspace);
  await tick();
  for (const id of ['next-requirement', 'new-requirement']) {
    assert.equal(c.get(id).href, base + '/recovery');
    assert.equal(c.get(id).hidden, false);
  }
  assert.equal(c.get('next-action').hidden, false);
  assert.equal(c.replacements.at(-1), '/workspace#recoveryTask=change');
  assert.equal(postCount(c), 0);
});

test('project setup keeps unsafe and repeated recovery destinations blocked after cleanup and reload', async () => {
  for (const [hash, retained] of [
    ['recoveryTask=https%3A%2F%2Foutside.test', 'recoveryTask='],
    ['recoveryTask=..%2Fchange', 'recoveryTask='],
    ['recoveryTask=change&recoveryTask=another', 'recoveryTask=change&recoveryTask=another'],
    ['recoveryTask=%00change', 'recoveryTask='],
  ]) {
    const c = client({
      html: workspaceHtml('en'),
      path: '/workspace',
      hash: '#token=fixture&' + hash,
    });
    const cleaned = '/workspace#' + retained;
    assert.equal(c.replacements.at(-1), cleaned);
    assert.doesNotMatch(cleaned, /token|fixture|outside\.test|%00|\.\./);
    const reloaded = client({
      html: workspaceHtml('en'),
      path: '/workspace',
      hash: '#' + retained,
      storage: c.storage,
    });
    assert.equal(reloaded.replacements.at(-1), cleaned);
    for (const page of [c, reloaded]) {
      page.requests[0].respond({ ...connectedWorkspace, allowTaskWrites: true });
      await tick();
      for (const id of ['next-requirement', 'new-requirement']) {
        assert.equal(page.get(id).href, '/new');
        assert.equal(
          page.get(id).hidden,
          true,
          'An invalid recovery must not become a new request',
        );
      }
      assert.equal(page.get('next-action').hidden, true);
      assert.equal(page.get('return-context').hidden, false);
      assert.match(
        page.get('return-context').textContent,
        /invalid or repeated recovery identifier/,
      );
      assert.equal(page.requests.length, 1);
      assert.equal(postCount(page), 0);
    }
  }
});

test('saving newly connected projects keeps the recovery destination', async () => {
  const c = client({
    html: workspaceHtml('en'),
    path: '/workspace',
    hash: '#token=fixture&recoveryTask=change',
  });
  c.requests[0].respond({
    ...connectedWorkspace,
    workspace: { ...connectedWorkspace.workspace, state: 'absent', config: null },
    allowTaskWrites: true,
  });
  await tick();
  const row = c.get('sources').children[0];
  row.querySelectorAll('[data-field]').find((field) => field.dataset.field === 'inputs').value =
    'src';
  const preparing = c.get('preview-button').onclick();
  c.requests
    .at(-1)
    .respond({ digest: 'reviewed', sources: [{ id: 'main', root: '/fixture', files: 1 }] });
  await preparing;
  const saving = c.get('save').onclick();
  c.requests.at(-1).respond({ path: 'clinx.config.json' });
  await saving;
  assert.equal(c.get('next-action').hidden, false);
  assert.equal(c.get('next-requirement').href, base + '/recovery');
  assert.equal(c.get('new-requirement').href, base + '/recovery');
});
