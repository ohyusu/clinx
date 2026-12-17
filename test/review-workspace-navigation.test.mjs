import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { workbenchClientScript } from '../dist/review-workbench-client.js';
import { workbenchShell } from '../dist/review-design.js';
import { nativeGoalResultsScript } from '../dist/review-goal-results-ui.js';

const access = 'a'.repeat(64);
const tick = () => new Promise((resolve) => setImmediate(resolve));

function navigationClient({
  pathname = '/tasks/current/results',
  authenticated = true,
  workspace = true,
  locale = 'en',
} = {}) {
  const nodes = new Map(),
    requests = [],
    navigations = [],
    storageWrites = [],
    observers = [],
    windowEvents = new Map(),
    documentEvents = new Map();
  const stored = new Map(authenticated ? [['clinx-review-token', access]] : []);
  const accessState = { reloading: false };
  class Element {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.dataset = {};
      this.attributes = new Map();
      this.hidden = false;
      this.value = '';
      this.type = '';
      this._text = '';
      this.handlers = new Map();
      this.classList = { toggle() {}, contains: () => false };
    }
    set textContent(value) {
      this._text = String(value);
      this.children = [];
    }
    get textContent() {
      return this._text + this.children.map((child) => child.textContent || '').join('');
    }
    set innerHTML(_) {
      throw Error('Navigation content must remain literal');
    }
    append(...children) {
      this.children.push(...children);
      for (const child of children) child.parentElement = this;
    }
    replaceChildren(...children) {
      this._text = '';
      this.children = [];
      this.append(...children);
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
    }
    addEventListener(name, callback) {
      this.handlers.set(name, callback);
    }
    querySelectorAll() {
      return this.children.filter((child) =>
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(child.tagName),
      );
    }
    focus() {}
    scrollIntoView() {}
    close() {
      this.open = false;
    }
    showModal() {
      this.open = true;
    }
  }
  const base = /^\/tasks\/[^/]+/.exec(pathname)?.[0] || '';
  const html = workbenchShell(
    '<!doctype html><html><style></style><body><main><h1 id="results-title">Loading selected work</h1><p id="results-state" role="status"></p><form id="editor" data-track-draft><input id="description"></form></main></body></html>',
    {
      locale,
      base,
      section: '/results',
      workspace,
      taskWrites: true,
    },
  );
  for (const [, tag, attributes, id] of html.matchAll(/<([a-z]+)([^>]*\bid="([^"]+)"[^>]*)>/g)) {
    const element = new Element(tag);
    element.id = id;
    element.hidden = /\bhidden\b/.test(attributes);
    element.href = /\bhref="([^"]*)"/.exec(attributes)?.[1] || '';
    for (const [, name, value] of attributes.matchAll(/data-([a-z-]+)="([^"]*)"/g))
      element.dataset[name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
    nodes.set(id, element);
  }
  const get = (id) => nodes.get(id) || null;
  if (get('wb-work-list')) get('wb-work-list').textContent = 'Loading your work…';
  if (get('wb-workspace-name')) get('wb-workspace-name').textContent = 'Current project';
  if (get('wb-task-context'))
    get('wb-task-context').textContent = base.split('/').at(-1) || 'Current requirement';
  get('results-title').textContent = 'Loading selected work';
  const field = get('description'),
    form = get('editor');
  field.type = 'text';
  field.value = 'Original input';
  form.append(field);
  const add = (map, name, callback) => {
    const entries = map.get(name) || [];
    entries.push(callback);
    map.set(name, entries);
  };
  // Access recovery has dedicated loopback tests; expose its initialized public contract here.
  // The component remains active after normal authorization, independently of an upcoming reload.
  const location = {
    pathname,
    origin: 'https://workbench.example.test',
    href: 'https://workbench.example.test' + pathname,
    hash: '',
    reload() {},
    assign: (href) => navigations.push(href),
  };
  const context = vm.createContext({
    URL,
    URLSearchParams,
    AbortController,
    setTimeout,
    location,
    sessionStorage: {
      getItem: (key) => stored.get(key) ?? null,
      setItem(key, value) {
        storageWrites.push([key, value]);
        stored.set(key, String(value));
      },
      removeItem(key) {
        storageWrites.push([key, null]);
        stored.delete(key);
      },
    },
    window: {
      clinxAccess: { active: true, reloading: () => accessState.reloading },
      addEventListener: (name, callback) => add(windowEvents, name, callback),
      confirm: () => false,
    },
    document: {
      documentElement: { lang: locale },
      readyState: 'complete',
      getElementById: get,
      createElement: (tag) => new Element(tag),
      createTextNode: (text) => Object.assign(new Element('#text'), { textContent: text }),
      querySelectorAll: (selector) => (selector === 'form[data-track-draft]' ? [form] : []),
      addEventListener: (name, callback) => add(documentEvents, name, callback),
    },
    MutationObserver: class {
      constructor(callback) {
        this.callback = callback;
      }
      observe(target) {
        observers.push({ target, callback: this.callback });
      }
    },
    fetch: (url, options) =>
      new Promise((resolve, reject) => requests.push({ url, options, resolve, reject })),
  });
  vm.runInContext(workbenchClientScript, context);
  const respond = async (path, data, status = 200) => {
    const request = requests.find((item) => item.url === path && !item.settled);
    assert.ok(request, 'Expected navigation request: ' + path);
    request.settled = true;
    request.resolve({ ok: status >= 200 && status < 300, status, json: async () => data });
    await tick();
  };
  const notify = (id) => {
    for (const observer of observers.filter((item) => item.target === get(id))) observer.callback();
  };
  return {
    get,
    html,
    requests,
    navigations,
    storageWrites,
    stored,
    respond,
    notify,
    field,
    form,
    windowEvents,
    documentEvents,
    context,
    accessState,
  };
}

function resultNavigationClient(options) {
  const c = navigationClient(options);
  Object.assign(c.context, {
    resultIssueBusy: false,
    resultIssueStorageBlocked: false,
    resultIssueDraft: null,
  });
  // Load the real results component, including the shared feedback protection predicate.
  vm.runInContext(nativeGoalResultsScript, c.context);
  return c;
}
const resultSelections = [
  {
    name: 'native reply',
    value: {
      delivery: '22222222-2222-4222-8222-222222222222',
      goalTurn: 'result-review',
    },
  },
  {
    name: 'external candidate without a native delivery',
    value: {
      candidate: '33333333-3333-4333-8333-333333333333',
      candidateDigest: 'b'.repeat(64),
    },
  },
  {
    name: 'observation material',
    value: {
      observation: '44444444-4444-4444-8444-444444444444',
      observationDigest: 'c'.repeat(64),
    },
  },
];
async function selectedResultNavigation(value, locale = 'en') {
  const c = resultNavigationClient({ locale });
  const selected = { ...value };
  const key = 'clinx-results:/tasks/current:' + access;
  const saved = JSON.stringify(selected);
  c.context.selection = selected;
  c.stored.set(key, saved);
  const href = '/tasks/current/results#' + new URLSearchParams(selected);
  await c.respond('/tasks/current/api/work-summary', summaryFor('current', href));
  await c.respond('/api/tasks?limit=12', { tasks: [{ id: 'current', title: 'Selected work' }] });
  return { c, selected, key, saved, href };
}
const anchors = (c) => c.get('wb-work-list').children.filter((node) => node.tagName === 'A');

test('workspace navigation starts with empty authenticated placeholders and never invents recent work', () => {
  for (const locale of ['en', 'zh-CN']) {
    const c = navigationClient({ pathname: '/', locale });
    const list = c.html.match(/<div id="wb-work-list"[^>]*>([\s\S]*?)<\/div>/)[1];
    assert.doesNotMatch(list, /<a|href=|aria-current=/);
    assert.match(list, locale === 'en' ? /Loading your work/ : /正在读取工作/);
    assert.doesNotMatch(
      c.html.match(/<section class="wb-work-group"[\s\S]*?<\/section>/)[0],
      /recent|最近/i,
    );
    assert.equal(anchors(c).length, 0);
  }
  const fixed = navigationClient({ pathname: '/results', workspace: false });
  assert.equal(fixed.get('wb-work-list'), null);
  assert.deepEqual(
    fixed.requests.map(({ url }) => url),
    ['/api/work-summary'],
  );
});

test('sidebar reads use local authenticated GETs and render only safe literal task links', async () => {
  const c = navigationClient({ pathname: '/' });
  assert.deepEqual(
    c.requests.map((request) => request.url),
    ['/api/tasks?limit=12', '/api/workspace/entry'],
  );
  for (const request of c.requests) {
    assert.equal(request.options.headers.Authorization, 'Bearer ' + access);
    assert.equal(request.options.method, undefined);
    assert.equal(request.options.body, undefined);
    assert.ok(request.options.signal instanceof AbortSignal);
  }
  await c.respond('/api/tasks?limit=12', {
    tasks: [
      { id: 'actual', title: '<script>Actual project work</script>' },
      { id: '../foreign', title: 'Wrong path' },
      { id: 'empty', title: '   ' },
      { id: 'history', title: null, recovery: { state: 'missing-contract' } },
    ],
  });
  await c.respond('/api/workspace/entry', {
    workspace: { state: 'recorded', name: '<b>My project</b>' },
  });
  assert.deepEqual(
    anchors(c).map((anchor) => anchor.href),
    ['/tasks/actual/', '/tasks/history/recovery'],
  );
  assert.equal(anchors(c)[0].textContent, '<script>Actual project work</script>');
  assert.equal(c.get('wb-workspace-name').textContent, '<b>My project</b>');
  assert.deepEqual(c.storageWrites, []);
  assert.ok(!JSON.stringify([...c.stored]).includes('Actual project work'));
});

test('sidebar keeps the current work and at most eleven other rows when it is outside the first returned page', async () => {
  const c = navigationClient();
  const rows = Array.from({ length: 15 }, (_, index) => ({
    id: 'work-' + index,
    title: 'Loaded work ' + index,
  }));
  await c.respond('/api/tasks?limit=12', { tasks: [{ id: 'bad/id', title: 'Invalid' }, ...rows] });
  const items = anchors(c);
  assert.equal(items.length, 12);
  assert.equal(items[0].href, '/tasks/current/');
  assert.equal(items[0].getAttribute('aria-current'), 'page');
  assert.deepEqual(
    items.slice(1).map((item) => item.href),
    rows.slice(0, 11).map((row) => '/tasks/' + row.id + '/'),
  );
  assert.equal(
    items[0].textContent,
    'current',
    'an initial loading heading is never promoted to the selected task name',
  );
  c.get('results-title').textContent = 'Authenticated current work <img onerror=bad>';
  c.notify('results-title');
  c.notify('wb-task-context');
  assert.equal(items[0].textContent, 'Authenticated current work <img onerror=bad>');
  assert.equal(items[0].href, '/tasks/current/');
  assert.deepEqual(c.storageWrites, []);
  assert.ok(!JSON.stringify([...c.stored]).includes('Authenticated current work'));
});

test('a current row already in the response is selected once without displacing or duplicating it', async () => {
  const c = navigationClient();
  const rows = [
    { id: 'first', title: 'First' },
    { id: 'current', title: 'Current work from the list' },
    ...Array.from({ length: 13 }, (_, index) => ({
      id: 'more-' + index,
      title: 'More work ' + index,
    })),
  ];
  await c.respond('/api/tasks?limit=12', { tasks: rows });
  assert.equal(anchors(c).length, 12);
  assert.deepEqual(
    anchors(c).map((item) => item.href),
    rows.slice(0, 12).map((row) => '/tasks/' + row.id + '/'),
  );
  assert.equal(anchors(c).filter((item) => item.getAttribute('aria-current') === 'page').length, 1);
  assert.equal(anchors(c).filter((item) => item.href === '/tasks/current/').length, 1);
});

test('missing access, unreadable responses and an empty workspace do not create task links or persist names', async () => {
  const unauthenticated = navigationClient({ pathname: '/', authenticated: false });
  assert.equal(unauthenticated.requests.length, 0);
  assert.match(unauthenticated.get('wb-work-list').textContent, /access link/);
  for (const value of [
    { tasks: [] },
    { tasks: [], issues: [{ error: 'Unreadable' }] },
    { error: 'Unavailable' },
  ]) {
    const c = navigationClient({ pathname: '/' });
    await c.respond('/api/tasks?limit=12', value, value.error ? 500 : 200);
    assert.equal(anchors(c).length, 0);
    assert.match(
      c.get('wb-work-list').textContent,
      value.error ? /try again/ : value.issues ? /could not be read/ : /New work will appear/,
    );
    assert.deepEqual(c.storageWrites, []);
  }
});

test('leaving the page aborts both sidebar reads and late results cannot replace the next page context', async () => {
  const c = navigationClient();
  for (const callback of c.windowEvents.get('pagehide') || []) callback({});
  assert.ok(c.requests.every((request) => request.options.signal.aborted));
  await c.respond('/api/tasks?limit=12', {
    tasks: [{ id: 'late', title: 'A previous page result' }],
  });
  await c.respond('/api/workspace/entry', {
    workspace: { state: 'recorded', name: 'A previous workspace' },
  });
  assert.equal(anchors(c).length, 0);
  assert.doesNotMatch(c.get('wb-work-list').textContent, /previous page/);
  assert.equal(c.get('wb-workspace-name').textContent, 'Current project');
  assert.deepEqual(c.storageWrites, []);
});

test('sidebar reads leave form drafts and the existing beforeunload protection intact', async () => {
  const c = navigationClient();
  c.field.value = 'Unsaved user input';
  for (const callback of c.documentEvents.get('input') || []) callback({});
  await c.respond('/api/tasks?limit=12', { tasks: [{ id: 'current', title: 'Read task title' }] });
  await c.respond('/api/workspace/entry', {
    workspace: { state: 'recorded', name: 'Read project' },
  });
  assert.equal(c.field.value, 'Unsaved user input');
  const event = {
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
  };
  for (const callback of c.windowEvents.get('beforeunload') || []) callback(event);
  assert.equal(event.prevented, true);
  assert.equal(vm.runInContext('window.clinxDraft.hasChanges()', c.context), true);
  assert.deepEqual(c.storageWrites, []);
  assert.ok(
    c.requests.every((request) => !request.options.method && request.options.body === undefined),
  );
});
function summaryFor(taskId, href, state = 'review') {
  return {
    taskId,
    state,
    stage: state === 'review' ? 'result' : 'work',
    title: state === 'review' ? 'Results to review' : 'Needs your input',
    description: 'Read the original work in its current context.',
    action: { label: state === 'review' ? 'View results' : 'Respond to request', href },
    observedAt: '2026-11-02T08:00:00Z',
    incomplete: false,
  };
}
function clickWork(anchor, change = {}) {
  const event = {
    button: 0,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    ...change,
  };
  return { event, completed: anchor.handlers.get('click')(event) };
}

test('the current work entry and sidebar share exact result selectors without navigating during reads', async () => {
  const c = navigationClient();
  const href =
    '/tasks/current/results#delivery=22222222-2222-4222-8222-222222222222&goalTurn=33333333-3333-4333-8333-333333333333&goalCursor=4';
  await c.respond('/tasks/current/api/work-summary', summaryFor('current', href));
  await c.respond('/api/tasks?limit=12', { tasks: [{ id: 'current', title: 'Actual work' }] });
  for (const anchor of [c.get('wb-task-current'), c.get('wb-task-context'), anchors(c)[0]]) {
    assert.equal(anchor.href, href);
    assert.equal(anchor.dataset.workState, 'review');
  }
  assert.deepEqual(c.navigations, [], 'summary reads never navigate or start work');
  assert.ok(c.requests.every(({ options }) => !options.method && options.body === undefined));
  assert.deepEqual(c.storageWrites, []);
});

test('initialized access recovery allows a click to follow the newly waiting operation', async () => {
  const c = navigationClient();
  assert.equal(c.context.window.clinxAccess.active, true);
  assert.equal(c.context.window.clinxAccess.reloading(), false);
  await c.respond(
    '/tasks/current/api/work-summary',
    summaryFor('current', '/tasks/current/results#delivery=22222222-2222-4222-8222-222222222222'),
  );
  const action = clickWork(c.get('wb-task-current'));
  assert.equal(action.event.defaultPrevented, true);
  assert.equal(c.get('wb-task-current').getAttribute('aria-busy'), 'true');
  const href = '/tasks/current/work#operation=33333333-3333-4333-8333-333333333333';
  await c.respond('/tasks/current/api/work-summary', summaryFor('current', href, 'needs-input'));
  await action.completed;
  assert.deepEqual(c.navigations, [href]);
  assert.equal(c.get('wb-task-current').getAttribute('aria-busy'), null);
  assert.ok(c.requests.every(({ options }) => !options.method && options.body === undefined));
});

test('access reload prevents late successful reads and failed-read fallbacks from navigating', async () => {
  for (const status of [200, 500]) {
    const c = navigationClient();
    const original = '/tasks/current/results#delivery=22222222-2222-4222-8222-222222222222';
    await c.respond('/tasks/current/api/work-summary', summaryFor('current', original));
    const anchor = c.get('wb-task-current');
    const action = clickWork(anchor);
    c.accessState.reloading = true;
    assert.equal(c.context.window.clinxAccess.active, true);
    assert.equal(c.context.window.clinxAccess.reloading(), true);
    await c.respond(
      '/tasks/current/api/work-summary',
      status === 200
        ? summaryFor(
            'current',
            '/tasks/current/work#operation=33333333-3333-4333-8333-333333333333',
            'needs-input',
          )
        : { error: 'Unavailable' },
      status,
    );
    await action.completed;
    assert.deepEqual(c.navigations, []);
    assert.equal(anchor.href, original, 'A late read cannot replace the route selected for reload');
    assert.equal(anchor.getAttribute('aria-busy'), null);
    assert.ok(c.requests.every(({ options }) => !options.method && options.body === undefined));
    assert.deepEqual(c.storageWrites, []);
  }
});

test('result protection covers native, external and observation feedback before opening any work entry', async () => {
  for (const locale of ['en', 'zh-CN']) {
    for (const source of resultSelections) {
      const { c, selected, key, saved, href } = await selectedResultNavigation(
        source.value,
        locale,
      );
      const entries = [c.get('wb-task-current'), c.get('wb-task-context'), anchors(c)[0]];
      const requestCount = c.requests.length;
      for (const state of [
        { phase: 'pending', busy: true, storageBlocked: false },
        { phase: 'pending', busy: false, storageBlocked: false },
        { phase: 'draft', busy: false, storageBlocked: false },
        { phase: 'saved', busy: false, storageBlocked: true },
      ]) {
        const draft = { phase: state.phase, input: { actual: 'Retained change request' } };
        c.context.resultIssueDraft = draft;
        c.context.resultIssueBusy = state.busy;
        c.context.resultIssueStorageBlocked = state.storageBlocked;
        for (const anchor of entries) {
          const action = clickWork(anchor);
          await action.completed;
          assert.equal(action.event.defaultPrevented, true);
          assert.equal(anchor.getAttribute('aria-busy'), null);
          assert.equal(anchor.href, href);
        }
        assert.equal(c.requests.length, requestCount, source.name + ' needs no navigation read');
        assert.deepEqual(c.navigations, []);
        assert.equal(c.context.selection, selected);
        assert.equal(c.stored.get(key), saved);
        assert.equal(c.context.resultIssueDraft, draft);
        assert.equal(draft.input.actual, 'Retained change request');
        assert.match(
          c.get('results-state').textContent,
          locale === 'en' ? /current selection is unchanged/ : /当前选择保持不变/,
        );
      }
      c.context.resultIssueDraft.phase = 'saved';
      c.context.resultIssueBusy = false;
      c.context.resultIssueStorageBlocked = false;
      const action = clickWork(entries[0]);
      const next = '/tasks/current/work#operation=55555555-5555-4555-8555-555555555555';
      await c.respond(
        '/tasks/current/api/work-summary',
        summaryFor('current', next, 'needs-input'),
      );
      await action.completed;
      assert.deepEqual(
        c.navigations,
        [next],
        source.name + ' allows navigation after confirmation',
      );
      assert.equal(entries[0].getAttribute('aria-busy'), null);
      assert.equal(c.context.selection, selected);
      assert.equal(c.stored.get(key), saved);
      assert.deepEqual(c.storageWrites, []);
      assert.ok(c.requests.every(({ options }) => !options.method && options.body === undefined));
    }
  }
});

test('feedback becoming pending during a work read blocks successful navigation and failed-read fallback', async () => {
  for (const source of resultSelections) {
    for (const status of [200, 500]) {
      for (const sidebar of [false, true]) {
        const { c, selected, key, saved, href } = await selectedResultNavigation(source.value);
        const anchor = sidebar ? anchors(c)[0] : c.get('wb-task-current');
        const action = clickWork(anchor);
        assert.equal(anchor.getAttribute('aria-busy'), 'true');
        c.context.resultIssueDraft = {
          phase: 'pending',
          input: { actual: 'Submission outcome is not yet confirmed' },
        };
        if (sidebar) {
          const pendingRequestCount = c.requests.length;
          await clickWork(anchor).completed;
          assert.equal(c.requests.length, pendingRequestCount);
          assert.equal(anchor.getAttribute('aria-busy'), null);
          assert.deepEqual(c.navigations, []);
        }
        await c.respond(
          '/tasks/current/api/work-summary',
          status === 200
            ? summaryFor(
                'current',
                '/tasks/current/results#delivery=22222222-2222-4222-8222-222222222222',
              )
            : { error: 'Unavailable' },
          status,
        );
        await action.completed;
        assert.deepEqual(c.navigations, [], source.name);
        assert.equal(anchor.getAttribute('aria-busy'), null);
        assert.equal(anchor.href, href);
        assert.equal(c.context.selection, selected);
        assert.equal(c.stored.get(key), saved);
        const requestCount = c.requests.length;
        await clickWork(anchor).completed;
        assert.equal(c.requests.length, requestCount);
        assert.equal(anchor.getAttribute('aria-busy'), null);
        assert.deepEqual(c.navigations, []);
        assert.deepEqual(c.storageWrites, []);
      }
    }
  }
});

test('result guard and notice errors cannot turn a protected work read into fallback navigation', async () => {
  for (const failure of ['guard', 'notice']) {
    const { c, selected, key, saved, href } = await selectedResultNavigation(
      resultSelections[1].value,
    );
    const anchor = c.get('wb-task-current');
    const action = clickWork(anchor);
    if (failure === 'guard') {
      c.context.nativeGoalNavigationProtected = () => {
        throw Error('Result state unavailable');
      };
    } else {
      c.context.resultIssueDraft = { phase: 'pending', input: { actual: 'Retained request' } };
      Object.defineProperty(c.get('results-state'), 'textContent', {
        set() {
          throw Error('Notice unavailable');
        },
      });
    }
    await c.respond(
      '/tasks/current/api/work-summary',
      summaryFor('current', '/tasks/current/results'),
    );
    await action.completed;
    assert.deepEqual(c.navigations, []);
    assert.equal(anchor.getAttribute('aria-busy'), null);
    assert.equal(anchor.href, href);
    assert.equal(c.context.selection, selected);
    assert.equal(c.stored.get(key), saved);
    assert.deepEqual(c.storageWrites, []);
  }
});

test('home summaries hydrate real sidebar links without another background scan and recovery keeps its own route', async () => {
  const c = navigationClient({ pathname: '/' });
  const href = '/tasks/delivered/results#delivery=22222222-2222-4222-8222-222222222222';
  c.context.window.clinxWorkNavigation.update('delivered', summaryFor('delivered', href));
  await c.respond('/api/tasks?limit=12', {
    tasks: [
      { id: 'delivered', title: 'Delivered work' },
      { id: 'recover', title: null, recovery: { state: 'missing-contract' } },
    ],
  });
  assert.equal(anchors(c)[0].href, href);
  assert.equal(anchors(c)[1].href, '/tasks/recover/recovery');
  assert.equal(anchors(c)[1].handlers.has('click'), false);
  assert.equal(c.requests.length, 2, 'home already owns the bounded summary reads');
  const modified = clickWork(anchors(c)[0], { metaKey: true });
  await modified.completed;
  assert.equal(modified.event.defaultPrevented, false);
  assert.equal(c.requests.length, 2);
  assert.deepEqual(c.navigations, []);
});

test('unreadable or foreign summaries retain a readable task fallback and never select an arbitrary result', async () => {
  const valid = summaryFor(
    'current',
    '/tasks/current/results#delivery=22222222-2222-4222-8222-222222222222',
  );
  for (const [summary, status] of [
    [{ error: 'Unavailable' }, 500],
    [{ ...valid, taskId: 'another' }, 200],
    [{ ...valid, state: 'completed' }, 200],
    [{ ...valid, action: { label: 'Foreign', href: '/tasks/another/results' } }, 200],
    [{ ...valid, action: { label: 'Remote', href: 'https://outside.example/results' } }, 200],
    [
      { ...valid, action: { label: 'Token', href: '/tasks/current/results#token=unexpected' } },
      200,
    ],
    [{ ...valid, action: { label: 'API', href: '/tasks/current/api/work-summary' } }, 200],
  ]) {
    const c = navigationClient();
    await c.respond('/tasks/current/api/work-summary', summary, status);
    assert.equal(c.get('wb-task-current').href, '/tasks/current/');
    assert.deepEqual(c.navigations, []);
    const action = clickWork(c.get('wb-task-current'));
    await c.respond('/tasks/current/api/work-summary', summary, status);
    await action.completed;
    assert.deepEqual(c.navigations, ['/tasks/current/']);
    assert.ok(c.requests.every(({ options }) => !options.method && options.body === undefined));
  }
});

test('single-task work uses its own summary scope and still opens current questions', async () => {
  const c = navigationClient({ pathname: '/results', workspace: false });
  const href =
    '/investigation#operation=33333333-3333-4333-8333-333333333333&reportDigest=' +
    'a'.repeat(64) +
    '&follow=1';
  await c.respond('/api/work-summary', summaryFor('fixed', href, 'needs-input'));
  assert.equal(c.get('wb-task-current').href, href);
  assert.equal(c.get('wb-task-context').href, href);
  assert.equal(c.get('wb-work-list'), null);
  assert.deepEqual(c.navigations, []);
});

test('a later navigation intent and page departure prevent delayed summary navigation', async () => {
  const c = navigationClient({ pathname: '/' });
  await c.respond('/api/tasks?limit=12', {
    tasks: [
      { id: 'first', title: 'First work' },
      { id: 'second', title: 'Second work' },
    ],
  });
  const first = clickWork(anchors(c)[0]),
    second = clickWork(anchors(c)[1]);
  await c.respond(
    '/tasks/second/api/work-summary',
    summaryFor('second', '/tasks/second/work#delivery=prepare&focus=build', 'ready'),
  );
  await second.completed;
  await c.respond('/tasks/first/api/work-summary', summaryFor('first', '/tasks/first/results'));
  await first.completed;
  assert.deepEqual(c.navigations, ['/tasks/second/work#delivery=prepare&focus=build']);

  const departed = navigationClient();
  const action = clickWork(departed.get('wb-task-current'));
  for (const callback of departed.windowEvents.get('pagehide') || []) callback({});
  await departed.respond(
    '/tasks/current/api/work-summary',
    summaryFor('current', '/tasks/current/results'),
  );
  await action.completed;
  assert.deepEqual(departed.navigations, []);
  assert.ok(departed.requests.every(({ options }) => options.signal.aborted));
});
