import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { workspaceHtml } from '../dist/review-workspace-ui.js';

function client({ hash = '', storage = new Map(), locale = 'en' } = {}) {
  const elements = new Map(),
    requests = [],
    timers = new Map(),
    scrollCalls = [],
    history = [],
    navigations = [],
    storageAccess = [];
  let nextTimer = 0;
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
        ...(tags.includes(child.tagName) ||
        (selector === '[data-field]' && child.dataset.field) ||
        (selector === '.source-row' && child.className === 'source-row')
          ? [child]
          : []),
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
  const context = vm.createContext({
    window: { addEventListener() {}, scrollTo: (...args) => scrollCalls.push(args) },
    document: {
      documentElement: { lang: locale },
      getElementById: get,
      createElement: (tag) => new Element(tag),
      createTextNode: (value) => Object.assign(new Element('#text'), { textContent: value }),
      querySelectorAll: (selector) =>
        selector === '.source-row' ? get('sources').querySelectorAll(selector) : [],
    },
    URLSearchParams,
    location: {
      pathname: '/workspace',
      hash: '#token=fixture&' + hash.replace(/^#/, ''),
      assign: (href) => navigations.push(href),
    },
    history: { replaceState: (...args) => history.push(args) },
    sessionStorage: {
      getItem: (key) => {
        storageAccess.push(['read', key]);
        return storage.get(key) ?? null;
      },
      setItem: (key, value) => {
        storageAccess.push(['write', key]);
        return storage.set(key, String(value));
      },
      removeItem: (key) => {
        storageAccess.push(['remove', key]);
        return storage.delete(key);
      },
    },
    setTimeout(callback) {
      timers.set(++nextTimer, callback);
      return nextTimer;
    },
    clearTimeout: (id) => timers.delete(id),
    fetch: (path, options = {}) =>
      new Promise((resolve, reject) =>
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
  vm.runInContext(workspaceHtml(locale).match(/<script>([\s\S]*)<\/script>/)[1], context);
  return {
    get,
    requests,
    storage,
    timers,
    scrollCalls,
    history,
    navigations,
    storageAccess,
    run: (source) => vm.runInContext(source, context),
  };
}

const tick = () => new Promise(setImmediate);
const initial = {
  workspace: {
    root: '/fixture',
    state: 'absent',
    config: null,
    discovery: { sources: [], candidates: [], locations: [] },
  },
  allowWorkspaceSetup: true,
  allowTaskWrites: true,
};
async function boot(c, info = initial) {
  assert.equal(c.requests[0].path, '/api/workspace');
  c.requests[0].respond(info);
  await tick();
}
const row = (c) => c.get('sources').children[0];
const field = (row, key) =>
  row.querySelectorAll('[data-field]').find((x) => x.dataset.field === key);
const browse = (row) =>
  row
    .querySelectorAll('button')
    .find((x) => ['Show files and directories', '查看文件和目录'].includes(x.textContent));
const choose = (row) => row.querySelectorAll('input').filter((x) => x.type === 'checkbox');
const listing = {
  directory: '/fixture',
  entries: [
    { name: 'src', kind: 'directory' },
    { name: 'package.json', kind: 'file' },
  ],
  truncated: false,
  omitted: 0,
};
async function show(c, r = row(c), data = listing) {
  const waiting = browse(r).onclick();
  assert.equal(c.requests.at(-1).path, '/api/workspace/inputs');
  c.requests.at(-1).respond(data);
  await waiting;
}
test('selecting discovered projects fills actual paths, opens input choices and preserves other selections', async () => {
  const c = client();
  const sources = [
    {
      id: 'repo-console',
      root: '/fixture/console',
      location: 'console',
      origin: 'discovered',
      index: [],
      diagnostics: [],
    },
    {
      id: 'repo-service',
      root: '/fixture/services/api',
      location: 'services/api',
      origin: 'discovered',
      index: [],
      diagnostics: [],
    },
  ];
  await boot(c, {
    ...initial,
    workspace: { ...initial.workspace, discovery: { sources, candidates: [], locations: [] } },
  });
  const buttons = c.get('discovered-projects').querySelectorAll('button');
  assert.equal(buttons.length, 2);
  buttons[0].onclick();
  assert.equal(c.get('sources').children.length, 1);
  assert.equal(field(row(c), 'path').value, 'console');
  assert.equal(c.requests.at(-1).path, '/api/workspace/inputs');
  assert.deepEqual(c.requests.at(-1).body, { path: 'console' });
  c.requests.at(-1).respond({ ...listing, directory: '/fixture/console' });
  await tick();
  assert.ok(choose(row(c)).every((box) => !box.checked));
  choose(row(c))[0].checked = true;
  choose(row(c))[0].onchange();
  buttons[1].onclick();
  assert.equal(c.get('sources').children.length, 2);
  assert.equal(field(row(c), 'inputs').value, 'src');
  assert.equal(field(c.get('sources').children[1], 'path').value, 'services/api');
  c.requests.at(-1).respond({ ...listing, directory: '/fixture/services/api' });
  await tick();
  const count = c.requests.length;
  buttons[0].onclick();
  assert.equal(c.requests.length, count);
  assert.equal(c.get('sources').children.length, 2);
  assert.ok(
    c.requests.every(
      (request) => request.path === '/api/workspace' || request.path === '/api/workspace/inputs',
    ),
  );
  assert.equal(c.get('save').disabled, true);
});

test('first setup selects real directory entries, previews exact scope and saves only after review', async () => {
  const c = client();
  await boot(c);
  const r = row(c);
  assert.equal(field(r, 'id').value, 'main');
  await show(c);
  assert.ok(choose(r).every((x) => !x.checked));
  assert.ok(choose(r).every((x) => x.hasAttribute('data-draft-ignore')));
  assert.equal(field(r, 'inputs').value, '');
  for (const box of choose(r)) {
    box.checked = true;
    box.onchange();
  }
  assert.equal(field(r, 'inputs').value, 'src\npackage.json');
  const preparing = c.get('preview-button').onclick();
  const request = c.requests.at(-1);
  assert.equal(request.path, '/api/workspace/preview');
  assert.deepEqual(request.body.sources[0].inputs, ['src', 'package.json']);
  assert.equal(c.get('save').disabled, true);
  request.respond({ digest: 'digest', sources: [{ id: 'main', root: '/fixture', files: 4 }] });
  await preparing;
  assert.equal(c.get('save').disabled, false);
  assert.equal(c.get('save').hidden, false);
  assert.equal(c.get('preview-button').hidden, true);
  const saving = c.get('save').onclick();
  assert.equal(c.requests.at(-1).path, '/api/workspace');
  assert.equal(c.requests.at(-1).body.expectedDigest, 'digest');
  c.requests.at(-1).respond({ path: 'clinx.config.json' });
  await saving;
  assert.equal(c.get('fields').disabled, true);
  assert.equal(c.get('saved').hidden, false);
  assert.equal(c.get('new-requirement').hidden, false);
  assert.equal(c.get('setup-section').hidden, true);
  assert.equal(c.get('next-action').hidden, false);
  assert.match(c.get('current').textContent, /Configuration recorded/);
});
test('editing invalidates the reviewed action and a failed save keeps the draft without a success route', async () => {
  const c = client();
  await boot(c);
  const r = row(c);
  await show(c);
  choose(r)[0].checked = true;
  choose(r)[0].onchange();
  const first = c.get('preview-button').onclick();
  c.requests
    .at(-1)
    .respond({ digest: 'first', sources: [{ id: 'main', root: '/fixture', files: 1 }] });
  await first;
  field(r, 'inputs').value = 'package.json';
  field(r, 'inputs').oninput();
  assert.equal(c.get('save').hidden, true);
  assert.equal(c.get('save').disabled, true);
  assert.equal(c.get('preview-button').hidden, false);
  const second = c.get('preview-button').onclick();
  c.requests
    .at(-1)
    .respond({ digest: 'second', sources: [{ id: 'main', root: '/fixture', files: 1 }] });
  await second;
  const saving = c.get('save').onclick();
  assert.equal(c.requests.at(-1).body.expectedDigest, 'second');
  c.requests.at(-1).respond({ error: 'Configuration changed since preview' }, 409);
  await saving;
  assert.equal(c.get('setup-section').hidden, false);
  assert.equal(c.get('next-action').hidden, true);
  assert.equal(c.get('fields').disabled, false);
  assert.equal(field(r, 'inputs').value, 'package.json');
  assert.match(c.get('message').textContent, /Keep this draft/);
});
test('changing a project directory drops its selection and late listings cannot repopulate it', async () => {
  const c = client();
  await boot(c);
  const r = row(c);
  await show(c);
  choose(r)[0].checked = true;
  choose(r)[0].onchange();
  const old = browse(r).onclick(),
    requestA = c.requests.at(-1);
  field(r, 'path').value = '../other';
  field(r, 'path').oninput();
  assert.equal(field(r, 'inputs').value, '');
  assert.equal(choose(r).length, 0);
  const newer = browse(r).onclick(),
    requestB = c.requests.at(-1);
  requestB.respond({
    ...listing,
    directory: '/other',
    entries: [{ name: 'new-file', kind: 'file' }],
  });
  await newer;
  requestA.respond(listing);
  await old;
  assert.deepEqual(
    choose(r).map((x) => x.value),
    ['new-file'],
  );
  assert.equal(field(r, 'inputs').value, '');
  assert.match(r.textContent, /Previous scope/);
  assert.match(r.textContent, /src/);
});
test('manual scope remains editable and a removed row ignores its in-flight listing', async () => {
  const c = client();
  await boot(c);
  const r = row(c);
  field(r, 'inputs').value = 'src/nested\nREADME.md';
  field(r, 'inputs').oninput();
  await show(c);
  assert.equal(field(r, 'inputs').value, 'src/nested\nREADME.md');
  assert.ok(choose(r).every((x) => !x.checked));
  const reading = browse(r).onclick();
  r.querySelectorAll('button')
    .find((x) => x.textContent === 'Remove project')
    .onclick();
  c.requests.at(-1).respond(listing);
  await reading;
  assert.equal(c.get('sources').children.length, 0);
});
test('listing errors remove stale choices and read-only setup never requests an arbitrary directory', async () => {
  const c = client();
  await boot(c);
  const r = row(c);
  await show(c);
  const pending = browse(r).onclick();
  c.requests.at(-1).respond({ error: 'Directory unavailable' }, 400);
  await pending;
  assert.equal(choose(r).length, 0);
  assert.match(r.textContent, /Directory unavailable/);
  const readonly = client();
  await boot(readonly, { ...initial, allowWorkspaceSetup: false, allowTaskWrites: false });
  const before = readonly.requests.length;
  await browse(row(readonly)).onclick();
  assert.equal(readonly.requests.length, before);
  assert.equal(readonly.get('fields').disabled, true);
});
test('an existing configuration shows the next action without exposing replacement setup', async () => {
  const c = client();
  await boot(c, {
    ...initial,
    workspace: {
      ...initial.workspace,
      state: 'valid',
      config: {
        name: 'existing',
        sources: [{ id: 'main', path: '.', inputs: ['src'] }],
        checks: [],
      },
    },
  });
  assert.equal(c.get('setup-section').hidden, true);
  assert.equal(c.get('next-action').hidden, false);
  assert.equal(c.get('configuration-details').open, true);
  assert.equal(c.get('next-requirement').hidden, false);
  assert.ok(c.requests.every((r) => r.method === 'GET'));
});

const configured = {
  ...initial,
  workspace: {
    ...initial.workspace,
    state: 'valid',
    config: { name: 'existing', sources: [{ id: 'main', path: '.', inputs: ['src'] }], checks: [] },
  },
};

async function prepareIntakeSetup(c, digest = 'intake-reviewed') {
  const r = row(c);
  await show(c, r);
  choose(r)[0].checked = true;
  choose(r)[0].onchange();
  const preparing = c.get('preview-button').onclick(),
    request = c.requests.at(-1);
  assert.equal(request.path, '/api/workspace/preview');
  assert.deepEqual(request.body.sources[0].inputs, ['src']);
  request.respond({ digest, sources: [{ id: 'main', root: '/fixture', files: 2 }] });
  await preparing;
}

test('setup returns to the exact retained request only after its reviewed configuration is saved', async () => {
  for (const locale of ['en', 'zh-CN']) {
    const taskId = 'task-original-01',
      draftKey = 'retained-request-fixture',
      draft = JSON.stringify({
        taskId,
        text: 'Keep this exact requirement and its selected scope',
      }),
      storage = new Map([[draftKey, draft]]),
      c = client({ locale, hash: '#intake=' + taskId + '&body=must-not-travel', storage });
    await boot(c);
    assert.equal(c.history[0][2], '/workspace#intake=' + taskId);
    assert.equal(c.get('next-requirement').href, '/new#intake=' + taskId);
    assert.equal(c.get('new-requirement').href, '/new#intake=' + taskId);
    assert.equal(
      c.get('next-requirement').textContent,
      locale === 'en' ? 'Continue your request' : '继续刚才的需求',
    );
    assert.equal(c.get('return-context').hidden, false);
    assert.equal(c.navigations.length, 0);
    await prepareIntakeSetup(c);
    const saving = c.get('save').onclick(),
      request = c.requests.at(-1);
    assert.equal(request.path, '/api/workspace');
    assert.equal(request.method, 'POST');
    assert.equal(request.body.expectedDigest, 'intake-reviewed');
    assert.deepEqual(request.body.setup.sources[0].inputs, ['src']);
    assert.equal(c.navigations.length, 0, 'A pending configuration write does not leave this page');
    request.respond({ path: 'clinx.config.json', alreadyConfigured: false });
    await saving;
    assert.deepEqual(c.navigations, ['/new#intake=' + taskId]);
    assert.equal(c.get('setup-section').hidden, true);
    assert.equal(storage.get(draftKey), draft);
    assert.ok(
      c.storageAccess.every(([, key]) => key !== draftKey),
      'Setup never reads, modifies or removes the request draft',
    );
    assert.ok(
      c.requests.every((item) => item.path.startsWith('/api/workspace')),
      'Setup never creates a task or starts AI work',
    );
  }
});

test('an already connected project offers the exact request return without automatic navigation or writes', async () => {
  const c = client({ hash: '#intake=task-kept' });
  await boot(c, { ...configured, allowTaskWrites: false });
  assert.equal(c.get('setup-section').hidden, true);
  assert.equal(c.get('next-action').hidden, false);
  assert.equal(c.get('next-requirement').hidden, false);
  assert.equal(c.get('next-requirement').href, '/new#intake=task-kept');
  assert.equal(c.get('next-requirement').textContent, 'Continue your request');
  assert.deepEqual(c.navigations, []);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('a rejected or uncertain setup save preserves the request return and the reviewed scope', async () => {
  for (const uncertain of [false, true]) {
    const c = client({ hash: '#intake=task-kept' });
    await boot(c);
    await prepareIntakeSetup(c);
    const saving = c.get('save').onclick(),
      request = c.requests.at(-1);
    if (uncertain) request.reject(new Error('Connection lost before confirmation'));
    else request.respond({ error: 'Configuration changed since preview' }, 409);
    await saving;
    assert.deepEqual(c.navigations, []);
    assert.equal(c.get('setup-section').hidden, false);
    assert.equal(c.get('next-action').hidden, true);
    assert.equal(field(row(c), 'inputs').value, 'src');
    assert.equal(c.get('next-requirement').href, '/new#intake=task-kept');
    assert.match(c.get('message').textContent, /Keep this draft/);
    assert.ok(c.requests.every((item) => item.path.startsWith('/api/workspace')));
  }
});

test('ambiguous or invalid return selectors never choose another request and recovery stays distinct', async () => {
  for (const hash of [
    '#intake=',
    '#intake=first&intake=second',
    '#intake=../escape',
    '#intake=task-kept&recoveryTask=saved-task',
  ]) {
    const c = client({ hash });
    await boot(c, configured);
    assert.equal(c.get('return-context').hidden, false);
    assert.equal(c.get('return-context').classList.contains('error'), true);
    assert.match(
      c.get('return-context').textContent,
      /invalid or repeated|both a saved requirement/,
    );
    assert.equal(c.get('next-action').hidden, true);
    assert.equal(c.get('next-requirement').hidden, true);
    assert.equal(c.get('new-requirement').hidden, true);
    assert.deepEqual(c.navigations, []);
    assert.doesNotMatch(c.history[0][2], /token|fixture|\.\.\//);
    assert.ok(c.requests.every((request) => request.method === 'GET'));
  }
  const recovery = client({ hash: '#recoveryTask=saved-task' });
  await boot(recovery, configured);
  assert.equal(recovery.get('next-requirement').href, '/tasks/saved-task/recovery');
  assert.equal(recovery.get('next-requirement').textContent, 'Return to requirement recovery');
  assert.equal(recovery.get('next-requirement').hidden, false);
  assert.deepEqual(recovery.navigations, []);
});
