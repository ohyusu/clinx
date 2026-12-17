import test from 'node:test';
import assert from 'node:assert/strict';
import { rm, readdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { Script, createContext, runInContext } from 'node:vm';
import { createHash, randomUUID } from 'node:crypto';
import { fixture, contract, json, put, cli } from './helpers.mjs';
import { startReview } from '../dist/review.js';
import { productPolicy } from '../dist/product-ui.js';
import { taskBrowserHtml, taskBrowserPolicy } from '../dist/review-tasks.js';
import { addFeedback } from '../dist/feedback.js';
import { checkpoint } from '../dist/task.js';
import { openWorkspace } from '../dist/workspace.js';

const token = (s) => new URLSearchParams(new URL(s.url).hash.slice(1)).get('token');
const call = async (s, path, options = {}) => {
  const response = await fetch(s.origin + path, {
    ...options,
    headers: { Authorization: 'Bearer ' + token(s), Origin: s.origin, ...options.headers },
  });
  return { status: response.status, data: await response.json() };
};
const report = (id) => ({
  id: 'consumer',
  title: 'Report ' + id,
  reportedAt: '2026-01-01T00:00:00.000Z',
  reporter: 'Reviewer',
  target: { identity: id, revision: 'test' },
  expected: 'Saved value',
  actual: id,
  steps: ['Reload'],
});

test('workflow preflight finds missing feedback without granting or requesting capabilities', () => {
  const html = taskBrowserHtml('en', false, true, true, { allowCheckWrites: true });
  const elements = new Map();
  const element = () => ({
    value: '',
    textContent: '',
    checked: false,
    hidden: false,
    children: [],
    dataset: {},
    attributes: {},
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    },
    set innerHTML(_) {
      throw new Error('Task content must remain literal');
    },
    classList: { toggle() {} },
    addEventListener(name, callback) {
      this[name] = callback;
    },
    replaceChildren(...children) {
      this.children = children;
    },
    append(...children) {
      this.children.push(...children);
    },
  });
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  const rows = [
    ...html.matchAll(
      /data-capability="([^"]+)" data-enabled="([^"]+)" data-presets="([^"]*)" data-label="([^"]+)"/g,
    ),
  ].map(([, capability, enabled, presets, label]) => {
    const input = element();
    return { dataset: { capability, enabled, presets, label }, querySelector: () => input };
  });
  assert.equal(rows.length, 9);
  get('workflow').value = 'review';
  const requests = [];
  const context = createContext({
    document: {
      documentElement: { lang: 'en' },
      getElementById: get,
      querySelectorAll: (selector) => (selector === '[data-capability]' ? rows : []),
      createElement: element,
      createTextNode: (text) => ({ textContent: text }),
    },
    location: { hash: '', pathname: '/' },
    history: { replaceState() {} },
    sessionStorage: { getItem: () => null },
    URLSearchParams,
    fetch: (...args) => requests.push(args),
  });
  runInContext(html.match(/<script>([\s\S]*)<\/script>/)[1], context);
  assert.equal(get('capability-restart').hidden, true);
  get('workflow').value = 'delivery';
  get('workflow').change();
  assert.equal(get('capability-flags').textContent, '--allow-feedback');
  assert.match(get('capability-summary').textContent, /1 of 4/);
  get('workflow').value = 'observations';
  get('workflow').change();
  assert.equal(get('capability-flags').textContent, '--allow-feedback --allow-attachments');
  get('workflow').value = 'checks';
  get('workflow').change();
  rows.find((r) => r.dataset.capability === '--allow-feedback').querySelector('input').checked =
    false;
  get('capability-options').change();
  assert.equal(get('capability-restart').hidden, true);
  assert.match(get('capability-summary').textContent, /1 selected capabilities/);
  assert.match(get('capability-summary').textContent, /readiness remain unverified/);
  get('workflow').value = 'review';
  get('workflow').change();
  assert.equal(get('capability-flags').textContent, '');
  assert.equal(get('capability-steps').children.length, 0);
  rows.find((r) => r.dataset.capability === '--allow-host-turns').querySelector('input').checked =
    true;
  get('capability-options').change();
  assert.equal(get('workflow').value, 'custom');
  assert.equal(get('capability-flags').textContent, '--allow-host-turns');
  assert.match(html, /does not prove connection, account access or model readiness/);
  assert.ok(
    !rows.some((r) => r.dataset.capability === '--allow-feedback' && r.dataset.enabled === 'true'),
  );
  assert.deepEqual(requests, []);
});

test('workspace capability shell reports independent flags even without readable configuration', async (t) => {
  const root = await fixture();
  await put(join(root, 'clinx.config.json'), '{broken');
  const server = await startReview(root, undefined, {
    allowTaskWrites: true,
    allowChecks: true,
    locale: 'en',
  });
  t.after(() => server.stop());
  const html = await (await fetch(server.origin + '/legacy')).text();
  assert.match(html, /data-capability="--allow-task-writes" data-enabled="true"/);
  assert.match(html, /data-capability="--allow-checks" data-enabled="true"/);
  assert.match(html, /data-capability="--allow-feedback" data-enabled="false"/);
  assert.match(
    html,
    /does not inspect source availability, tools, accounts, environments or acceptance/,
  );
  assert.ok(!html.includes(root) && !html.includes(token(server)));
  const denied = await call(server, '/tasks/change/api/feedback', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(report('change')),
  });
  assert.equal(denied.status, 403);
  assert.ok(!(await readdir(root)).includes('.clinx'));
});

test('workspace browser shells are data-free and use the matching CSP', async (t) => {
  const root = await fixture(),
    server = await startReview(root);
  t.after(() => server.stop());
  assert.equal(server.taskId, null);
  assert.equal(server.allowFeedback, false);
  for (const locale of ['en', 'zh-CN']) {
    const html = taskBrowserHtml(locale),
      script = html.match(/<script>([\s\S]*)<\/script>/)[1];
    new Script(script);
    assert.ok(
      taskBrowserPolicy.includes(
        "'sha256-" + createHash('sha256').update(script).digest('base64') + "'",
      ),
    );
    assert.ok(!html.includes('Fixture change'));
  }
  const shell = await fetch(server.origin),
    html = await shell.text();
  assert.equal(shell.headers.get('content-security-policy'), productPolicy);
  assert.match(html, /<html\b[^>]*\blang="zh-CN"(?:\s|>)/);
  assert.match(html, /data-mode="local"/);
  assert.match(html, /src="\/product-assets\/app\.js"/);
  assert.match(html, /href="\/product-assets\/style\.css"/);
  assert.ok(!html.includes(root) && !html.includes(token(server)));
  const legacy = await fetch(server.origin + '/legacy');
  assert.equal(legacy.status, 200);
  assert.equal(legacy.headers.get('content-security-policy'), taskBrowserPolicy);
  const legacyHtml = await legacy.text();
  assert.ok(!legacyHtml.includes(root) && !legacyHtml.includes(token(server)));
  assert.equal((await fetch(server.origin + '/api/tasks')).status, 401);
  assert.equal(
    (await call(server, '/api/tasks', { headers: { Origin: 'https://invalid.example' } })).status,
    403,
  );
  assert.equal((await call(server, '/api/delivery')).status, 404);
  assert.equal((await call(server, '/api/tasks')).data.tasks[0].id, 'change');
  assert.ok(!(await readdir(root)).includes('.clinx'));
});

test('workspace browser paginates actual tasks and keeps broken records visible without configuration', async (t) => {
  const root = await fixture();
  for (const id of ['another', 'z-last'])
    await json(join(root, 'clinx/tasks', id, 'contract.json'), {
      ...contract(),
      id,
      title: 'Title ' + id,
    });
  await put(join(root, 'clinx/tasks/broken/contract.json'), '{broken');
  await symlink(join(root, 'clinx/tasks/change'), join(root, 'clinx/tasks/link'));
  await rm(join(root, 'clinx.config.json'));
  const server = await startReview(root);
  t.after(() => server.stop());
  let page = await call(server, '/api/tasks?limit=2');
  assert.deepEqual(
    page.data.tasks.map((t) => t.id),
    ['another', 'broken'],
  );
  assert.equal(page.data.tasks[1].title, null);
  assert.ok(page.data.tasks[1].issues.length);
  page = await call(server, '/api/tasks?limit=2&after=' + encodeURIComponent(page.data.nextAfter));
  assert.deepEqual(
    page.data.tasks.map((t) => t.id),
    ['change', 'link'],
  );
  assert.equal(page.data.tasks[1].title, null);
  const last = await call(
    server,
    '/api/tasks?limit=2&after=' + encodeURIComponent(page.data.nextAfter),
  );
  assert.deepEqual(
    last.data.tasks.map((t) => t.id),
    ['z-last'],
  );
  assert.equal(last.data.nextAfter, null);
  assert.equal((await call(server, '/tasks/change/api/delivery')).status, 400);
  for (const path of [
    '/api/tasks?limit=0',
    '/api/tasks?limit=201',
    '/api/tasks?limit=1&limit=2',
    '/api/tasks?after=..%2Fescape',
    '/api/tasks?run=true',
    '/api/tasks?after=' + 'x'.repeat(2100),
  ])
    assert.equal((await call(server, path)).status, 400, path);
});

test('each task URL keeps its own read-only delivery and feedback context', async (t) => {
  const root = await fixture();
  await json(join(root, 'clinx/tasks/other/contract.json'), {
    ...contract(),
    id: 'other',
    title: 'Other task',
  });
  for (const id of ['change', 'other']) await addFeedback(root, id, report(id));
  const server = await startReview(root);
  t.after(() => server.stop());
  for (const id of ['change', 'other', 'change']) {
    const base = '/tasks/' + id;
    assert.equal((await fetch(server.origin + base + '/')).status, 200);
    assert.equal((await call(server, base + '/api/delivery')).data.delivery.task.id, id);
    assert.equal((await call(server, base + '/api/feedback/consumer')).data.report.actual, id);
    const handoff = await call(server, base + '/api/feedback/consumer/handoff?sequence=1');
    assert.equal(handoff.data.taskId, id);
    assert.equal(
      (
        await call(server, base + '/api/feedback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(report(id)),
        })
      ).status,
      403,
    );
  }
  for (const path of [
    '/tasks/%2e%2e/api/delivery',
    '/tasks/change/api/tasks',
    '/api/feedback/consumer',
    '/tasks/other/api/execute',
  ])
    assert.equal((await call(server, path)).status, 404, path);
  const fixed = await startReview(root, 'change', { allowFeedback: true });
  t.after(() => fixed.stop());
  assert.equal((await call(fixed, '/api/tasks')).status, 404);
  assert.equal((await call(fixed, '/tasks/other/api/delivery')).status, 404);
  assert.ok(!(await readdir(join(root, '.clinx'))).includes('runs'));
});

test('empty workspace browsing is read-only and selected-task options remain explicit', async (t) => {
  const root = await fixture();
  await rm(join(root, 'clinx'), { recursive: true });
  await rm(join(root, 'clinx.config.json'));
  const server = await startReview(root);
  t.after(() => server.stop());
  assert.deepEqual((await call(server, '/api/tasks')).data, { tasks: [], nextAfter: null });
  for (const options of [{ receipt: 'record.json' }, { claim: 'claim' }])
    await assert.rejects(startReview(root, undefined, options), /Select a task ID/);
  for (const args of [
    ['--receipt', 'record.json'],
    ['--claim', 'claim'],
  ]) {
    const result = cli(root, 'review', ...args);
    assert.equal(result.status, 3);
    assert.match(result.err, /Select a task ID/);
  }
  assert.ok(!(await readdir(root)).includes('.clinx'));
});

test('opt-in workspace feedback stays on each request task and never expands a fixed review', async (t) => {
  const root = await fixture();
  await json(join(root, 'clinx/tasks/other/contract.json'), { ...contract(), id: 'other' });
  const server = await startReview(root, undefined, { allowFeedback: true });
  t.after(() => server.stop());
  for (const id of ['change', 'other']) {
    const response = await call(server, '/tasks/' + id + '/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(report(id)),
    });
    assert.equal(response.status, 200);
  }
  for (const id of ['other', 'change'])
    assert.equal(
      (await call(server, '/tasks/' + id + '/api/feedback/consumer')).data.report.actual,
      id,
    );
  assert.equal(
    (
      await call(server, '/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(report('unselected')),
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await call(server, '/tasks/change/api/feedback', {
        method: 'POST',
        headers: { Origin: 'https://invalid.example', 'Content-Type': 'application/json' },
        body: JSON.stringify(report('wrong-origin')),
      })
    ).status,
    403,
  );
  assert.ok(!(await readdir(join(root, '.clinx'))).includes('runs'));
});

function entryClient(authenticated = true, search = '', options = {}) {
  const elements = new Map(),
    requests = [],
    urls = [],
    assigned = [],
    saved = options.storage || new Map(),
    windowEvents = new Map();
  const element = () => ({
    value: '',
    textContent: '',
    hidden: true,
    children: [],
    dataset: {},
    attributes: {},
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    },
    set innerHTML(_) {
      throw new Error('Task content must remain literal');
    },
    classList: { toggle() {} },
    addEventListener(event, callback) {
      this[event] = callback;
    },
    replaceChildren(...items) {
      this.children = items;
    },
    append(...items) {
      this.children.push(...items);
    },
  });
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  const context = createContext({
    document: {
      documentElement: { lang: 'en' },
      getElementById: get,
      querySelectorAll: () => [],
      createElement: element,
      createTextNode: (text) => ({ textContent: text }),
    },
    window: {
      clinxDraft: { reset() {} },
      addEventListener(name, callback) {
        windowEvents.set(name, callback);
      },
    },
    crypto: { randomUUID },
    location: {
      hash: options.hash ?? (authenticated ? '#token=' + 'a'.repeat(64) : ''),
      pathname: '/',
      origin: 'http://127.0.0.1:43210',
      href: 'http://127.0.0.1:43210/' + search,
      search,
      assign: (path) => assigned.push(path),
    },
    history: {
      replaceState(_state, _title, url) {
        urls.push(url);
      },
    },
    sessionStorage: {
      getItem(key) {
        if (options.storageFailure === 'read' && key.startsWith('clinx-text-draft:'))
          throw Error('denied');
        return saved.get(key) ?? null;
      },
      setItem(key, value) {
        if (key.startsWith('clinx-text-draft:')) {
          if (options.storageFailure === 'save') throw Error('quota');
          if (options.storageFailure === 'silent') return;
        }
        saved.set(key, value);
      },
      removeItem: (key) => saved.delete(key),
    },
    URL,
    URLSearchParams,
    setTimeout,
    AbortController,
    DOMException,
    fetch: (url, requestOptions) =>
      new Promise((resolve, reject) => {
        requests.push({ url, options: requestOptions, resolve, reject, settled: false });
        if (!options.ignoreAbort)
          requestOptions.signal?.addEventListener('abort', () =>
            reject(new DOMException('Stopped', 'AbortError')),
          );
      }),
  });
  runInContext(taskBrowserHtml('en', false, true).match(/<script>([\s\S]*)<\/script>/)[1], context);
  const summaryRead = (request) =>
    /^\/tasks\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}\/api\/work-summary$/.test(request.url) &&
    (!request.options.method || request.options.method === 'GET') &&
    request.options.body === undefined;
  // Preserve the primary page flow's request indices; every supplementary summary
  // read remains in requests and is independently bounded and verified below.
  const mainRequests = () => requests.filter((request) => !summaryRead(request));
  const respondRequest = async (request, data, status = 200) => {
    assert.ok(request, 'Expected an issued request');
    request.settled = true;
    request.resolve({
      ok: status === 200,
      status,
      statusText: 'Unavailable',
      json: async () => data,
    });
    await new Promise((resolve) => setImmediate(resolve));
  };
  const respond = (index, data, status) => respondRequest(mainRequests()[index], data, status);
  return {
    get,
    requests,
    respond,
    respondRequest,
    urls,
    saved,
    assigned,
    changeHash(hash) {
      context.location.hash = hash;
      windowEvents.get('hashchange')?.();
    },
    get mainRequests() {
      return mainRequests();
    },
    get summaryRequests() {
      return requests.filter(summaryRead);
    },
    run: (source) => runInContext(source, context),
  };
}

test('workspace entry gives one state-specific action without claiming environment readiness', async () => {
  for (const [state, flags, href, label] of [
    ['absent', { allowWorkspaceSetup: true }, '/workspace', 'Connect projects'],
    ['absent', {}, '/workspace', 'View setup instructions'],
    ['invalid', {}, '/workspace', 'Inspect configuration'],
    ['unavailable', { allowTaskWrites: true }, '/sources', 'Review project locations'],
    ['recorded', { allowTaskWrites: true }, '/new', 'Adjust scope'],
    ['recorded', {}, '#requirements', 'Browse requirements'],
  ]) {
    const c = entryClient();
    assert.equal(c.get('entry-action').hidden, true);
    assert.equal(c.get('workspace-entry').dataset.state, 'loading');
    assert.equal(c.get('empty').hidden, true, 'Loading is not an empty workspace');
    await c.respond(0, {
      workspace: { state, name: 'Original workspace', sourceCount: 1 },
      ...flags,
    });
    assert.equal(c.get('entry-action').href, href);
    assert.equal(c.get('entry-action').textContent, label);
    assert.equal(c.get('entry-action').hidden, false);
    assert.equal(c.get('workspace-entry').dataset.state, state);
    assert.ok(!/ready/i.test(c.get('entry-description').textContent));
    assert.ok(c.requests.every((request) => !request.options.method));
  }
  const c = entryClient(false);
  assert.equal(c.mainRequests.length, 0);
  assert.equal(c.get('entry-action').hidden, true);
  assert.match(c.get('entry-title').textContent, /access link/);
});

test('workspace entry failure and retry leave existing requirement cards accessible', async () => {
  const c = entryClient();
  await c.respond(1, {
    tasks: [{ id: 'original', title: 'Original requirement', issues: [] }],
    nextAfter: null,
  });
  await c.respond(0, { error: '<img onerror=bad> unreadable' }, 503);
  assert.equal(c.get('tasks').children.length, 1);
  assert.equal(c.get('entry-action').hidden, true);
  assert.equal(c.get('entry-retry').hidden, false);
  assert.equal(c.get('entry-error').textContent, '<img onerror=bad> unreadable');
  assert.equal(c.get('workspace-entry').dataset.state, 'error');
  c.get('entry-retry').click();
  assert.equal(c.get('workspace-entry').dataset.state, 'loading');
  assert.equal(c.mainRequests.length, 3);
  assert.equal(c.get('tasks').children.length, 1);
  await c.respond(2, {
    workspace: { state: 'recorded', name: 'Example', sourceCount: 1 },
    allowTaskWrites: true,
  });
  assert.equal(c.get('entry-action').href, '/new');
  assert.equal(c.get('entry-detail').hidden, true);
});

test('workspace entry refresh clears prior actions and ignores late success and failure responses', async () => {
  const c = entryClient();
  c.get('refresh').click();
  await c.respond(2, { workspace: { state: 'absent' }, allowWorkspaceSetup: true });
  await c.respond(0, {
    workspace: { state: 'recorded', name: 'Stale', sourceCount: 1 },
    allowTaskWrites: true,
  });
  assert.equal(c.get('entry-action').href, '/workspace');
  c.get('refresh').click();
  assert.equal(c.get('entry-action').hidden, true);
  c.get('refresh').click();
  await c.respond(6, {
    workspace: { state: 'recorded', name: 'Current', sourceCount: 1 },
    allowTaskWrites: true,
  });
  await c.respond(4, { error: 'Old failure' }, 503);
  assert.equal(c.get('entry-action').href, '/new');
  assert.match(c.get('entry-title').textContent, /Current/);
  assert.equal(c.get('entry-detail').hidden, true);
});

test('workspace entry reads only configuration and locations behind workspace-scoped authentication', async (t) => {
  const root = await fixture(),
    server = await startReview(root, undefined, { allowTaskWrites: true });
  t.after(async () => {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  });
  const route = '/api/workspace/entry';
  assert.equal((await fetch(server.origin + route)).status, 401);
  assert.equal(
    (await call(server, route, { headers: { Origin: 'https://invalid.example' } })).status,
    403,
  );
  assert.equal((await call(server, '/tasks/change' + route)).status, 404);
  const initial = await call(server, route);
  assert.equal(initial.data.workspace.state, 'recorded');
  assert.equal(initial.data.workspace.sourceCount, 1);
  assert.equal(initial.data.workspace.executed, false);
  assert.equal(initial.data.allowWorkspaceSetup, false);
  await rm(join(root, 'src'), { recursive: true });
  assert.equal(
    (await call(server, route)).data.workspace.state,
    'recorded',
    'This summary does not fingerprint input files',
  );
  await put(join(root, 'clinx.config.json'), '{invalid');
  assert.equal((await call(server, route)).data.workspace.state, 'invalid');
  assert.equal((await call(server, '/api/tasks')).data.tasks[0].id, 'change');
  await rm(join(root, 'clinx.config.json'));
  assert.equal((await call(server, route)).data.workspace.state, 'absent');
  await json(join(root, 'clinx.config.json'), {
    version: 1,
    name: 'example',
    sources: [{ id: 'main', path: 'missing', inputs: ['src'] }],
    checks: [],
  });
  assert.equal((await call(server, route)).data.workspace.state, 'unavailable');
  assert.ok(!(await readdir(root)).includes('.clinx'));
  const scoped = await startReview(root, 'change');
  try {
    assert.equal((await call(scoped, route)).status, 404);
  } finally {
    await scoped.stop();
  }
});

test('workspace search finds matches beyond the first 200 records and preserves exclusive cursors', async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  for (let index = 0; index < 205; index++) {
    const id = 'entry-' + String(index).padStart(3, '0');
    await json(join(root, 'clinx/tasks', id, 'contract.json'), {
      ...contract(),
      id,
      title: index === 204 ? '全栈 Search 需求' : 'Other work',
    });
  }
  await put(join(root, 'clinx.config.json'), '{invalid');
  const server = await startReview(root);
  t.after(() => server.stop());
  const first = await call(
    server,
    '/api/tasks?q=' + encodeURIComponent('全栈 ＳＥＡＲＣＨ') + '&limit=1',
  );
  assert.equal(first.status, 200);
  assert.equal(first.data.search.scanned, 200);
  assert.deepEqual(first.data.tasks, []);
  assert.equal(first.data.nextAfter, 'entry-198');
  const second = await call(
    server,
    '/api/tasks?q=' +
      encodeURIComponent('全栈 ＳＥＡＲＣＨ') +
      '&limit=1&after=' +
      first.data.nextAfter,
  );
  assert.deepEqual(
    second.data.tasks.map((task) => task.id),
    ['entry-204'],
  );
  assert.equal(second.data.nextAfter, null);
  assert.equal(second.data.search.scanned, 6);
  assert.ok(!(await readdir(root)).includes('.clinx'));
  for (const suffix of [
    'q=',
    'q=a&q=b',
    'q=%00',
    'q=' + 'x'.repeat(201),
    'q=a&after=../escape',
    'q=a&limit=0',
  ])
    assert.equal((await call(server, '/api/tasks?' + suffix)).status, 400, suffix);
  assert.equal((await fetch(server.origin + '/api/tasks?q=search')).status, 401);
  assert.equal(
    (await call(server, '/api/tasks?q=search', { headers: { Origin: 'https://invalid.example' } }))
      .status,
    403,
  );
  assert.equal((await call(server, '/tasks/change/api/tasks?q=search')).status, 404);
});

test('workspace recorded-state API preserves authentication and validates combined filters', async (t) => {
  const root = await fixture(),
    server = await startReview(root);
  t.after(async () => {
    await server.stop();
    await rm(root, { recursive: true, force: true });
  });
  await checkpoint(await openWorkspace(root), 'change', {
    focus: 'build',
    state: 'blocked',
    summary: 'Waiting for service input',
    next: 'Confirm shared interface',
    blockers: ['Unavailable interface'],
  });
  const path = '/api/tasks?state=blocked&q=shared';
  const result = await call(server, path);
  assert.equal(result.status, 200);
  assert.equal(result.data.search.state, 'blocked');
  assert.equal(result.data.tasks[0].checkpoint.next, 'Confirm shared interface');
  assert.equal((await call(server, '/api/tasks?state=active')).data.tasks.length, 0);
  assert.equal((await fetch(server.origin + path)).status, 401);
  assert.equal(
    (await call(server, path, { headers: { Origin: 'https://invalid.example' } })).status,
    403,
  );
  assert.equal((await call(server, '/tasks/change' + path)).status, 404);
  for (const query of [
    'state=complete',
    'state=all',
    'state=',
    'state=blocked&state=active',
    'state=blocked&q=',
    'state=blocked&after=../escape',
  ])
    assert.equal((await call(server, '/api/tasks?' + query)).status, 400, query);
  await put(join(root, 'clinx/tasks/change/checkpoints/00000002.json'), '{broken');
  assert.equal((await call(server, '/api/tasks?state=blocked')).data.tasks.length, 0);
  assert.equal((await call(server, '/api/tasks?state=unknown')).data.tasks.length, 0);
  const damaged = await call(server, '/api/tasks?state=attention');
  assert.equal(damaged.data.tasks[0].id, 'change');
  assert.equal(damaged.data.search.unreadable, 1);
});

test('search reports unreadable records without following links or inventing matches', async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  for (let index = 0; index < 12; index++)
    await put(join(root, 'clinx/tasks/broken-' + index + '/contract.json'), '{bad');
  await symlink(join(root, 'clinx/tasks/change'), join(root, 'clinx/tasks/linked'));
  const server = await startReview(root);
  t.after(() => server.stop());
  const result = (await call(server, '/api/tasks?q=absent')).data;
  assert.equal(result.tasks.length, 0);
  assert.equal(result.search.unreadable, 13);
  assert.equal(result.search.issues.length, 10);
  assert.equal(result.nextAfter, null);
  const byId = (await call(server, '/api/tasks?q=linked')).data;
  assert.equal(byId.tasks[0].id, 'linked');
  assert.equal(byId.tasks[0].title, null);
  const mode = (await call(server, '/api/tasks?q=' + encodeURIComponent('实施'))).data;
  assert.deepEqual(
    mode.tasks.map((task) => task.id),
    ['change'],
  );
  const literal = (await call(server, '/api/tasks?q=' + encodeURIComponent('.*'))).data;
  assert.deepEqual(literal.tasks, []);
});

const searchBatch = (
  query,
  { tasks = [], nextAfter = null, scanned = 200, unreadable = 0, issues = [] } = {},
) => ({ tasks, nextAfter, search: { query, scanned, unreadable, issues } });
const submitSearch = (c, query) => {
  c.get('filter').value = query;
  c.get('search-form').submit({ preventDefault() {} });
};
const turn = () => new Promise((resolve) => setImmediate(resolve));

test('search automatically crosses empty batches and labels incomplete record reads', async () => {
  const c = entryClient();
  await c.respond(1, { tasks: [], nextAfter: null });
  submitSearch(c, 'target');
  assert.match(c.mainRequests[2].url, /q=target/);
  assert.equal(c.get('search-stop').hidden, false);
  await c.respond(
    2,
    searchBatch('target', {
      nextAfter: 'middle',
      unreadable: 1,
      issues: [{ id: 'damaged', error: '<bad record>' }],
    }),
  );
  assert.match(c.mainRequests[3].url, /after=middle/);
  await c.respond(
    3,
    searchBatch('target', {
      tasks: [{ id: 'target', title: 'Target work', issues: [] }],
      scanned: 12,
    }),
  );
  assert.equal(c.get('tasks').children.length, 1);
  assert.match(c.get('count').textContent, /212 records/);
  assert.match(c.get('count').textContent, /Some matches may be missing/);
  assert.equal(c.get('search-issues').hidden, false);
  assert.equal(c.get('search-issue-list').children[0].textContent, 'damaged: <bad record>');
  assert.equal(c.get('search-stop').hidden, true);
  assert.equal(c.get('search-more').hidden, true);
});

test('search pauses at the automatic batch budget and continues without discarding current results', async () => {
  const c = entryClient();
  await c.respond(1, { tasks: [], nextAfter: null });
  submitSearch(c, 'needle');
  for (let index = 0; index < 10; index++)
    await c.respond(
      2 + index,
      searchBatch('needle', {
        nextAfter: 'part-' + index,
        tasks: index === 0 ? [{ id: 'one', title: 'needle one', issues: [] }] : [],
      }),
    );
  assert.equal(c.mainRequests.length, 12);
  assert.equal(c.get('search-more').hidden, false);
  assert.match(c.get('count').textContent, /2000 records/);
  c.get('search-more').click();
  assert.match(c.mainRequests[12].url, /after=part-9/);
  await c.respond(
    12,
    searchBatch('needle', { scanned: 1, tasks: [{ id: 'two', title: 'needle two', issues: [] }] }),
  );
  assert.equal(c.get('tasks').children.length, 2);
  assert.equal(c.get('search-more').hidden, true);
});

test('stopping search preserves the last consumed cursor, and a new search ignores late data', async () => {
  const c = entryClient();
  await c.respond(1, { tasks: [], nextAfter: null });
  submitSearch(c, 'old');
  await c.respond(
    2,
    searchBatch('old', {
      nextAfter: 'consumed',
      tasks: [{ id: 'old', title: 'old match', issues: [] }],
    }),
  );
  c.get('search-stop').click();
  await turn();
  assert.equal(c.get('tasks').children.length, 1);
  assert.equal(c.get('search-more').hidden, false);
  c.get('search-more').click();
  assert.match(c.mainRequests[4].url, /after=consumed/);
  submitSearch(c, 'new');
  await c.respond(
    4,
    searchBatch('old', { tasks: [{ id: 'late', title: 'late old', issues: [] }] }),
  );
  await c.respond(
    5,
    searchBatch('new', { tasks: [{ id: 'new', title: 'New match', issues: [] }], scanned: 2 }),
  );
  assert.equal(c.get('tasks').children.length, 1);
  assert.match(c.get('count').textContent, /Search “new”/);
  assert.doesNotMatch(c.get('count').textContent, /old/);
});

test('search errors retain partial results and retry only the unconsumed range', async () => {
  const c = entryClient();
  await c.respond(1, { tasks: [], nextAfter: null });
  submitSearch(c, 'needle');
  await c.respond(
    2,
    searchBatch('needle', {
      nextAfter: 'consumed',
      tasks: [{ id: 'one', title: 'needle one', issues: [] }],
    }),
  );
  await c.respond(3, { error: 'Temporary read failure' }, 503);
  assert.equal(c.get('tasks').children.length, 1);
  assert.equal(c.get('search-more').hidden, false);
  c.get('search-more').click();
  assert.match(c.mainRequests[4].url, /after=consumed/);
  await c.respond(4, searchBatch('needle', { scanned: 0 }));
  assert.equal(c.get('tasks').children.length, 1);
  assert.equal(c.get('search-more').hidden, true);
});

test('search keeps its query through pages and URL reloads, and clear restores normal browsing', async () => {
  const c = entryClient(true, '?q=needle');
  assert.match(c.mainRequests[1].url, /q=needle/);
  const tasks = Array.from({ length: 50 }, (_, index) => ({
    id: 'task-' + index,
    title: 'needle',
    issues: [],
  }));
  await c.respond(1, searchBatch('needle', { tasks, nextAfter: 'task-49', scanned: 50 }));
  assert.equal(c.get('next').disabled, false);
  assert.equal(c.mainRequests.length, 2);
  c.get('next').click();
  assert.match(c.mainRequests[2].url, /after=task-49/);
  assert.match(c.mainRequests[2].url, /q=needle/);
  await c.respond(2, searchBatch('needle', { scanned: 3 }));
  assert.equal(c.get('first').disabled, false);
  c.get('first').click();
  assert.ok(!c.mainRequests[3].url.includes('after='));
  c.get('search-clear').click();
  assert.ok(!c.mainRequests[4].url.includes('q='));
  await c.respond(4, {
    tasks: [{ id: 'existing', title: 'Existing', issues: [] }],
    nextAfter: null,
  });
  assert.equal(c.get('search-clear').hidden, true);
  assert.equal(c.get('search-issues').hidden, true);
});

const queueBatch = (state, options = {}, query = '') => {
  const result = searchBatch(query, options);
  result.search.state = state;
  return result;
};
const cardText = (node) => (node.textContent || '') + (node.children || []).map(cardText).join(' ');

test('recorded-state filters search the workspace across empty batches and survive reload links', async () => {
  const c = entryClient(true, '?state=blocked');
  assert.match(c.mainRequests[1].url, /state=blocked/);
  assert.equal(c.get('task-state-blocked').attributes['aria-pressed'], 'true');
  await c.respond(1, queueBatch('blocked', { nextAfter: 'empty-first-batch' }));
  assert.match(c.mainRequests[2].url, /state=blocked/);
  assert.match(c.mainRequests[2].url, /after=empty-first-batch/);
  await c.respond(
    2,
    queueBatch('blocked', {
      scanned: 7,
      tasks: [
        {
          id: 'later',
          title: '<img src=x> A literal requirement',
          mode: 'implementation',
          issues: [],
          checkpoint: {
            state: 'blocked',
            focus: 'build',
            createdAt: '2026-01-01T00:00:00Z',
            next: '<script> literal next',
            responsibility: { owner: '<b>Mira</b>', reviewer: 'Quality team', recipient: 'Nico' },
            blockers: ['Waiting for the declared service'],
            shortened: true,
            blockersOmitted: 2,
          },
        },
      ],
    }),
  );
  const card = c.get('tasks').children[0];
  assert.match(cardText(card), /Recorded handoff state:\s+Blocked/);
  assert.match(cardText(card), /Recorded next step:.*<script> literal next/);
  assert.match(cardText(card), /Handoff saved/);
  assert.match(cardText(card), /Owner · <b>Mira<\/b>/);
  assert.match(cardText(card), /Reviewer · Quality team/);
  assert.match(cardText(card), /Hand off to · Nico/);
  assert.match(cardText(card), /Full handoff:\s+Open the work for the full saved handoff/);
  assert.match(c.get('count').textContent, /207 records/);
  assert.equal(c.urls.at(-1), '/?state=blocked');
  assert.equal(c.get('search-more').hidden, true);
  assert.ok(c.requests.every((request) => !request.options.method));
});

test('changing status discards earlier search responses and keeps status when clearing search words', async () => {
  const c = entryClient(true, '?state=blocked&q=needle');
  c.get('task-state-handoff').click();
  assert.match(c.mainRequests[2].url, /state=handoff/);
  assert.match(c.mainRequests[2].url, /q=needle/);
  await c.respond(
    1,
    queueBatch('blocked', { tasks: [{ id: 'old', title: 'Old', issues: [] }] }, 'needle'),
  );
  assert.equal(c.get('tasks').children.length, 0);
  await c.respond(
    2,
    queueBatch(
      'handoff',
      {
        scanned: 1,
        tasks: [{ id: 'new', title: 'New', issues: [], checkpoint: { state: 'handoff' } }],
      },
      'needle',
    ),
  );
  assert.match(cardText(c.get('tasks').children[0]), /New/);
  c.get('search-clear').click();
  assert.match(c.mainRequests[3].url, /state=handoff/);
  assert.doesNotMatch(c.mainRequests[3].url, /q=/);
  assert.equal(c.urls.at(-1), '/?state=handoff');
  assert.equal(c.saved.get('clinx-review-task-filter'), 'state=handoff');
  c.get('task-state-all').click();
  assert.doesNotMatch(c.mainRequests[4].url, /state=|q=/);
  assert.equal(c.urls.at(-1), '/');
});

test('state-filter failures preserve completed batches and retry the unconsumed range', async () => {
  const c = entryClient(true, '?state=active');
  await c.respond(
    1,
    queueBatch('active', {
      nextAfter: 'consumed',
      tasks: [{ id: 'one', title: 'One', issues: [], checkpoint: { state: 'active' } }],
    }),
  );
  await c.respond(2, { error: 'Read failure' }, 503);
  assert.equal(c.get('tasks').children.length, 1);
  assert.equal(c.get('search-more').hidden, false);
  c.get('search-more').click();
  assert.match(c.mainRequests[3].url, /after=consumed.*state=active/);
  await c.respond(3, queueBatch('blocked'));
  assert.match(c.get('message').textContent, /progress could not be verified/);
  assert.equal(c.get('tasks').children.length, 1);
});

test('invalid filter links do not silently widen the queue and can be corrected explicitly', async () => {
  for (const search of [
    '?state=complete',
    '?state=',
    '?state=active&state=blocked',
    '?q=one&q=two',
  ]) {
    const c = entryClient(true, search);
    assert.equal(c.mainRequests.length, 1, search);
    assert.equal(c.mainRequests[0].url, '/api/workspace/entry');
    assert.match(c.get('message').textContent, /Invalid or repeated/);
    c.get('task-state-unknown').click();
    assert.match(c.mainRequests[1].url, /state=unknown/);
  }
});

test('damaged records are visibly different from tasks without a handoff and never advertise prepared work', async () => {
  const c = entryClient();
  await c.respond(1, {
    nextAfter: null,
    tasks: [
      { id: 'damaged', title: null, checkpoint: null, issues: [{ error: 'Broken record' }] },
      { id: 'new', title: 'New requirement', checkpoint: null, issues: [] },
    ],
  });
  const [bad, fresh] = c.get('tasks').children;
  assert.equal(bad.dataset.state, 'attention');
  assert.match(cardText(bad), /Needs a look.*Some records need attention/);
  assert.doesNotMatch(cardText(bad), /prepare.*AI|Open requirement/);
  assert.equal(fresh.dataset.state, 'unknown');
  assert.match(cardText(fresh), /Read progress.*Open this work to read its current progress/);
  assert.doesNotMatch(cardText(fresh), /Recorded next step|Handoff saved/);
});

test('lost requirement cards expose retained history without a broken continuation link', async () => {
  const c = entryClient();
  await c.respond(1, {
    tasks: [
      {
        id: 'saved-work',
        title: null,
        mode: null,
        checkpoint: null,
        issues: [
          { path: 'clinx/tasks/saved-work/contract.json', error: 'Current contract missing' },
        ],
        recovery: {
          state: 'missing-contract',
          records: [
            {
              kind: 'observation',
              path: '.clinx/evidence/saved-work/record/record.json',
              sha256: 'a'.repeat(64),
            },
          ],
          issues: [],
          truncated: false,
        },
      },
    ],
    nextAfter: null,
  });
  const visit = (node) => [node, ...(node.children || []).flatMap(visit)];
  const nodes = visit(c.get('tasks'));
  const text = nodes.map((n) => n.textContent || '').join('\n');
  assert.match(text, /Needs recovery/);
  assert.match(text, /Review and recover/);
  assert.match(text, /Nothing was restored or restarted/);
  assert.match(text, /\.clinx\/evidence\/saved-work/);
  assert.deepEqual(
    [...new Set(nodes.filter((n) => n.href).map((n) => n.href))],
    ['/tasks/saved-work/recovery'],
  );
  assert.equal(c.get('empty').hidden, true);
  assert.ok(c.requests.every((r) => !r.options.method));
});

test('unreadable archive roots are not presented as an empty workspace', async () => {
  const c = entryClient();
  await c.respond(1, {
    tasks: [],
    nextAfter: null,
    issues: [{ path: '.clinx/evidence', error: 'Cannot safely read history' }],
  });
  assert.match(c.get('empty').textContent, /could not be read/);
  assert.equal(c.get('search-issues').hidden, false);
});

test('empty archive candidate pages retain a forward path instead of claiming no requirements', async () => {
  const c = entryClient();
  await c.respond(1, { tasks: [], nextAfter: 'empty-049' });
  assert.match(c.get('empty').textContent, /Continue to the next records/);
  assert.equal(c.get('next').disabled, false);
  c.get('next').click();
  await c.respond(2, { tasks: [], nextAfter: 'empty-099' });
  assert.match(c.get('empty').textContent, /Continue to the next records/);
  assert.equal(c.get('next').disabled, false);
});

test('unverified history does not claim a valid requirement was found', async () => {
  const c = entryClient();
  await c.respond(1, {
    tasks: [
      {
        id: 'unmatched',
        title: null,
        mode: null,
        checkpoint: null,
        issues: [{ path: 'clinx/tasks/unmatched/contract.json', error: 'Missing contract' }],
        recovery: {
          state: 'unverified-history',
          records: [],
          issues: [
            { path: '.clinx/evidence/unmatched/example/record.json', error: 'Identity mismatch' },
          ],
          truncated: false,
        },
      },
    ],
    nextAfter: null,
  });
  const visit = (node) => [node, ...(node.children || []).flatMap(visit)];
  const text = visit(c.get('tasks'))
    .map((n) => n.textContent || '')
    .join('\n');
  assert.match(text, /Inspect history/);
  assert.match(text, /No matching record has been established/);
  assert.doesNotMatch(text, /Saved history remains|Needs recovery/);
});

test('recorded handoff focus stays secondary until the current work summary supplies the action', async () => {
  const c = entryClient();
  const focuses = ['build', 'contract', 'discover', 'verify', 'learn'];
  await c.respond(1, {
    tasks: focuses.map((focus) => ({
      id: 'next-' + focus,
      title: 'Requirement ' + focus,
      mode: 'implementation',
      checkpoint: { state: 'active', focus, next: 'Recorded next step', blockers: [] },
      issues: [],
    })),
    nextAfter: null,
  });
  for (const [index, focus] of focuses.entries()) {
    const { card, primary, badge, details } = taskCardParts(c, index);
    assert.equal(primary.textContent, 'Open work');
    assert.equal(primary.href, '/tasks/next-' + focus + '/');
    assert.equal(badge.textContent, 'Read progress');
    assert.match(cardText(details), /Recorded next step:\s+Recorded next step/);
    assert.equal(Boolean(details.open), false);
    assert.ok(!taskNodes(card).some((node) => node.href?.includes('/work#')));
  }
  for (const focus of focuses) {
    const id = 'next-' + focus;
    await c.respondRequest(
      c.summaryRequests.find((request) => request.url === '/tasks/' + id + '/api/work-summary'),
      liveSummary(id, {
        state: 'review',
        title: 'Review the current result',
        action: { label: 'Review result', href: '/tasks/' + id + '/results' },
      }),
    );
  }
  for (const [index, focus] of focuses.entries()) {
    const { card, primary, badge } = taskCardParts(c, index);
    assert.equal(card.dataset.liveState, 'review');
    assert.equal(badge.textContent, 'Review the current result');
    assert.equal(primary.href, '/tasks/next-' + focus + '/results');
    assert.equal(primary.attributes['aria-label'], 'Review result · Requirement ' + focus);
    const titleLink = taskNodes(card).find((node) => node.textContent === 'Requirement ' + focus);
    assert.equal(titleLink.href, primary.href, 'the title follows the current action too');
  }
  assert.equal(c.mainRequests.length, 2);
  assert.equal(c.summaryRequests.length, focuses.length);
  assert.ok(
    c.requests.every((request) => !request.options.method || request.options.method === 'GET'),
  );
});

test('saved blockers and handoffs stay inspectable without being presented as freshly read execution state', async () => {
  const c = entryClient();
  const cases = [
    { id: 'broken', state: 'active', blockers: [], issues: [{ error: 'Unreadable checkpoint' }] },
    { id: 'blocked', state: 'blocked', blockers: ['Waiting for a decision'], issues: [] },
    { id: 'handoff', state: 'handoff', blockers: [], issues: [] },
    { id: 'fresh', state: null, blockers: [], issues: [] },
  ];
  await c.respond(1, {
    tasks: cases.map(({ id, state, blockers, issues }) => ({
      id,
      title: 'Requirement ' + id,
      mode: 'implementation',
      checkpoint: state ? { state, focus: 'build', next: 'Retained work', blockers } : null,
      issues,
    })),
    nextAfter: null,
  });
  for (const [index, item] of cases.entries()) {
    const { card, primary, badge, details } = taskCardParts(c, index);
    assert.equal(primary.href, '/tasks/' + item.id + '/');
    assert.equal(primary.textContent, 'Open work');
    assert.equal(badge.textContent, item.issues.length ? 'Needs a look' : 'Read progress');
    assert.equal(card.dataset.liveState, undefined);
    assert.ok(!taskNodes(card).some((node) => node.href?.includes('/work#')));
    if (item.state) assert.match(cardText(details), /Recorded handoff state/);
  }
  assert.match(cardText(taskCardParts(c, 1).details), /Waiting for a decision/);
});

test('homepage accepts the original request and creates only one exact task before preparing work', async () => {
  const c = entryClient();
  await c.respond(0, {
    workspace: { state: 'recorded', name: 'Current project', sourceCount: 1 },
    allowTaskWrites: true,
  });
  await c.respond(1, { tasks: [], nextAfter: null });
  c.get('home-intake-text').value = 'Build a useful view\nKeep the original details.';
  const saving = c.get('home-intake-form').submit({ preventDefault() {} });
  await c.get('home-intake-form').submit({ preventDefault() {} });
  assert.equal(c.mainRequests.length, 3);
  assert.equal(c.mainRequests[2].url, '/api/agreement');
  await c.respond(2, {
    task: null,
    workspace: { name: 'Current project', configDigest: 'a'.repeat(64), sources: [{ id: 'main' }] },
    allowTaskWrites: true,
  });
  const input = JSON.parse(c.mainRequests[3].options.body);
  assert.equal(c.mainRequests[3].url, '/api/tasks');
  assert.equal(input.intake.text, c.get('home-intake-text').value);
  assert.deepEqual(input.intake.sources, ['main']);
  await c.respond(3, { task: input.intake.id });
  await saving;
  assert.deepEqual(c.assigned, [
    '/tasks/' + input.intake.id + '/work#delivery=prepare&focus=build',
  ]);
  assert.equal(c.requests.filter((item) => item.options.method === 'POST').length, 1);
  assert.ok(![...c.saved.keys()].some((key) => key.startsWith('clinx-text-draft:')));
});

test('homepage keeps a named draft before project setup and never puts its text in the URL', async () => {
  const c = entryClient();
  await c.respond(0, {
    workspace: { state: 'absent' },
    allowWorkspaceSetup: true,
    allowTaskWrites: true,
  });
  c.get('home-intake-text').value = 'Private original requirement with https://example.test/doc';
  await c.get('home-intake-form').submit({ preventDefault() {} });
  const key = [...c.saved.keys()].find((key) => key.startsWith('clinx-text-draft:requirement:'));
  const draft = JSON.parse(c.saved.get(key));
  assert.equal(draft.fields['intake-text'], c.get('home-intake-text').value);
  assert.equal(draft.configDigest, '');
  assert.deepEqual(c.assigned, ['/workspace#intake=' + draft.fields['task-id']]);
  assert.ok(!c.assigned[0].includes('Private') && !c.assigned[0].includes('token'));
  assert.ok(c.requests.every((item) => !item.options.method));
});

test('homepage storage failure keeps typed text on the page without navigation or creation', async () => {
  for (const storageFailure of ['read', 'save', 'silent']) {
    const c = entryClient(true, '', { storageFailure });
    await c.respond(0, {
      workspace: { state: 'absent' },
      allowWorkspaceSetup: true,
      allowTaskWrites: true,
    });
    c.get('home-intake-text').value = 'Do not lose this request';
    await c.get('home-intake-form').submit({ preventDefault() {} });
    assert.equal(c.get('home-intake-text').value, 'Do not lose this request');
    assert.equal(c.assigned.length, 0);
    assert.ok(c.requests.every((item) => !item.options.method));
    assert.match(
      c.get('home-intake-status').textContent,
      /Could not (read|retain)|retained draft is unavailable/,
    );
    assert.equal(c.get('home-intake-text').disabled, false);
  }
});

test('homepage reload of an unconfirmed creation inspects the original request before any explicit retry', async () => {
  const first = entryClient();
  await first.respond(0, {
    workspace: { state: 'recorded', name: 'Current project', sourceCount: 1 },
    allowTaskWrites: true,
  });
  first.get('home-intake-text').value = 'Keep the same task';
  const saving = first.get('home-intake-form').submit({ preventDefault() {} });
  await first.respond(2, {
    task: null,
    workspace: { configDigest: 'a'.repeat(64), sources: [{ id: 'main' }] },
    allowTaskWrites: true,
  });
  const input = JSON.parse(first.mainRequests[3].options.body);
  await first.respond(3, { error: 'Lost response' }, 500);
  await saving;
  assert.equal(first.assigned.length, 0);
  const restored = entryClient(true, '', { storage: first.saved });
  assert.equal(restored.get('home-intake-text').value, 'Keep the same task');
  assert.equal(restored.get('home-intake-text').disabled, true);
  const inspecting = restored.get('home-intake-form').submit({ preventDefault() {} });
  assert.equal(restored.mainRequests[2].url, '/tasks/' + input.intake.id + '/api/agreement');
  await restored.respond(2, { error: 'ENOENT: original task not observed' }, 400);
  await inspecting;
  assert.deepEqual(restored.assigned, []);
  assert.ok(restored.requests.every((item) => !item.options.method));
  assert.equal(restored.get('home-intake-frozen').textContent, 'Keep the same task');
  const retry = restored.get('home-intake-retry').click();
  assert.equal(restored.mainRequests[3].options.body, first.mainRequests[3].options.body);
  await restored.respond(3, { task: input.intake.id });
  await retry;
  assert.deepEqual(restored.assigned, [
    '/tasks/' + input.intake.id + '/work#delivery=prepare&focus=build',
  ]);
});

test('unavailable project actions retain the exact draft and open the matching read-only diagnosis', async () => {
  for (const [state, path, label] of [
    ['invalid', '/workspace', 'Inspect configuration'],
    ['unavailable', '/sources', 'Review project locations'],
  ])
    for (const action of ['submit', 'entry']) {
      const c = entryClient();
      await c.respond(0, {
        workspace: { state },
        allowWorkspaceSetup: false,
        allowTaskWrites: true,
      });
      c.get('home-intake-text').value = 'Keep this exact requirement while fixing ' + state;
      c.get('home-intake-text').input();
      assert.equal(c.get('home-intake-submit').disabled, false);
      assert.equal(c.get('home-intake-submit').textContent, label);
      if (action === 'submit') await c.get('home-intake-form').submit({ preventDefault() {} });
      else c.get('entry-action').click({ preventDefault() {} });
      assert.equal(c.assigned.length, 1);
      assert.ok(c.assigned[0].startsWith(path + '#intake='));
      assert.ok(
        JSON.stringify([...c.saved]).includes('Keep this exact requirement while fixing ' + state),
      );
      assert.ok(c.requests.every((request) => !request.options.method));
    }
});

test('returning users see work first and can reopen the same retained draft without submitting it', async () => {
  const c = entryClient();
  const entry = {
    workspace: { state: 'recorded', name: 'Example', sourceCount: 1 },
    allowTaskWrites: true,
  };
  const page = { tasks: [{ id: 'existing', title: 'Existing work', issues: [] }], nextAfter: null };
  await c.respond(0, entry);
  await c.respond(1, page);
  assert.equal(c.get('new-requirement').hidden, true);
  assert.equal(c.get('home-work-list').hidden, false);
  assert.equal(c.get('home-page-title').textContent, 'My work');
  c.get('home-new-work').click();
  assert.equal(c.get('new-requirement').hidden, false);
  c.get('home-intake-text').value = 'Retain this exact new request';
  c.get('home-intake-text').input();
  const savedBefore = JSON.stringify([...c.saved]);
  c.get('home-intake-close').click();
  assert.equal(c.get('new-requirement').hidden, true);
  assert.equal(c.get('home-new-work').textContent, 'Continue draft');
  c.get('home-new-work').click();
  assert.equal(c.get('home-intake-text').value, 'Retain this exact new request');
  assert.equal(JSON.stringify([...c.saved]), savedBefore);
  assert.ok(
    c.requests.every((request) => !request.options.method || request.options.method === 'GET'),
  );
  const restored = entryClient(true, '', { storage: c.saved });
  await restored.respond(0, entry);
  await restored.respond(1, page);
  assert.equal(restored.get('new-requirement').hidden, false);
  assert.equal(restored.get('home-intake-text').value, 'Retain this exact new request');
  assert.deepEqual(restored.assigned, []);
});

test('the primary new-work link opens the same composer on arrival and in the current page', async () => {
  const c = entryClient(true, '', { hash: '#token=' + 'a'.repeat(64) + '&new' });
  await c.respond(1, {
    tasks: [{ id: 'existing', title: 'Existing work', issues: [] }],
    nextAfter: null,
  });
  assert.equal(c.get('new-requirement').hidden, false);
  c.get('home-intake-close').click();
  assert.equal(c.get('new-requirement').hidden, true);
  c.changeHash('#new');
  assert.equal(c.get('new-requirement').hidden, false);
  assert.deepEqual(c.assigned, []);
  assert.ok(c.urls.every((url) => !url.includes('token=')));
  assert.ok(
    c.requests.every((request) => !request.options.method || request.options.method === 'GET'),
  );
});

test('only a successfully read empty workspace opens first-work onboarding automatically', async () => {
  const empty = entryClient();
  await empty.respond(1, { tasks: [], nextAfter: null });
  assert.equal(empty.get('new-requirement').hidden, false);
  assert.equal(empty.get('home-work-list').hidden, true);
  assert.equal(empty.get('home-intake-close').hidden, true);
  assert.equal(empty.get('home-page-title').textContent, 'Start with a goal');
  const incomplete = entryClient();
  await incomplete.respond(1, {
    tasks: [],
    nextAfter: null,
    issues: [{ path: 'unreadable', error: 'Unavailable' }],
  });
  assert.equal(incomplete.get('new-requirement').hidden, true);
  assert.equal(incomplete.get('home-work-list').hidden, false);
  assert.equal(incomplete.get('search-issues').hidden, false);
  const filtered = entryClient(true, '?q=missing');
  await filtered.respond(1, {
    tasks: [],
    nextAfter: null,
    search: { query: 'missing', state: 'all', scanned: 1, unreadable: 0, issues: [] },
  });
  assert.equal(filtered.get('new-requirement').hidden, true);
  assert.equal(filtered.get('home-work-list').hidden, false);
  assert.match(filtered.get('empty').textContent, /No requirements match/);
});

test('homepage labels creation and saved-record filters without mixing them with current work', () => {
  const html = taskBrowserHtml('zh-CN', true, true);
  assert.match(html, /<h1 id="home-page-title">我的工作<\/h1>/);
  assert.match(html, /<details id="home-recorded-filters">/);
  assert.match(html, /<textarea id="home-intake-text"[^>]*maxlength="16384"/);
  assert.match(html, /<h2 id="home-list-title">工作<\/h2>/);
  assert.match(html, /class="home-list-message"/);
});

test('an invalid homepage filter preserves a failed exact intake selector through browser reload', async () => {
  const first = entryClient();
  await first.respond(0, {
    workspace: { state: 'absent' },
    allowWorkspaceSetup: true,
    allowTaskWrites: true,
  });
  first.get('home-intake-text').value = 'A different retained request';
  await first.get('home-intake-form').submit({ preventDefault() {} });
  const key = [...first.saved.keys()].find((key) =>
    key.startsWith('clinx-text-draft:requirement:'),
  );
  const prior = first.saved.get(key);
  const selected = entryClient(true, '?state=not-a-state', {
    storage: first.saved,
    hash: '#token=' + 'a'.repeat(64) + '&intake=missing-intake',
  });
  const url = new URL(selected.urls.at(-1), 'http://localhost');
  assert.equal(url.search, '?state=not-a-state');
  assert.equal(url.hash, '#intake=missing-intake');
  assert.equal(selected.get('home-intake-text').value, '');
  assert.match(selected.get('home-intake-status').textContent, /selected draft is unavailable/);
  const reloaded = entryClient(true, url.search, { storage: selected.saved, hash: url.hash });
  assert.equal(reloaded.get('home-intake-text').value, '');
  assert.equal(reloaded.get('home-intake-submit').disabled, true);
  assert.match(reloaded.get('home-intake-status').textContent, /selected draft is unavailable/);
  assert.equal(reloaded.saved.get(key), prior);
  assert.ok(reloaded.requests.every((request) => !request.options.method));
  assert.deepEqual(reloaded.assigned, []);
});

function taskNodes(node) {
  return [node, ...(node.children || []).flatMap(taskNodes)];
}
function taskCardParts(c, index = 0) {
  const card = c.get('tasks').children[index],
    nodes = taskNodes(card);
  return {
    card,
    primary: nodes.find((node) =>
      String(node.className || '')
        .split(' ')
        .includes('task-open-link'),
    ),
    badge: nodes.find((node) =>
      String(node.className || '')
        .split(' ')
        .includes('task-state'),
    ),
    details: nodes.find((node) => node.className === 'task-record-details'),
  };
}
function liveSummary(taskId, change = {}) {
  return {
    taskId,
    observedAt: '2026-10-31T12:00:00Z',
    stage: 'result',
    state: 'review',
    title: 'Ready for your review',
    description: 'Read the result produced for this work.',
    incomplete: false,
    action: {
      label: 'Review result',
      href: '/tasks/' + taskId + '/results#delivery=22222222-2222-4222-8222-222222222222',
    },
    ...change,
  };
}

test('work summaries enrich the first twelve valid rows with at most two reads in flight and never block the list', async () => {
  const c = entryClient();
  const valid = Array.from({ length: 15 }, (_, index) => ({
    id: 'valid-' + index,
    title: 'Work ' + index,
    issues: [],
  }));
  await c.respond(1, {
    tasks: [
      { id: '../outside', title: 'Invalid identifier', issues: [] },
      { id: 'unreadable', title: null, issues: [{ error: 'Unreadable record' }] },
      {
        id: 'recover',
        title: null,
        issues: [],
        recovery: { state: 'missing-contract', records: [], issues: [] },
      },
      ...valid,
    ],
    nextAfter: 'next-page',
  });
  assert.equal(c.get('tasks').children.length, 18);
  assert.equal(c.get('next').disabled, false);
  assert.equal(c.get('list-tools').hidden, false);
  assert.match(c.get('message').textContent, /Workspace records updated/);
  assert.equal(c.summaryRequests.length, 2);
  assert.equal(taskCardParts(c, 3).primary.href, '/tasks/valid-0/');
  for (let index = 0; index < 12; index++) {
    const pending = c.summaryRequests.filter((request) => !request.settled);
    assert.ok(pending.length > 0 && pending.length <= 2, 'at most two independent summary reads');
    const request = pending[0],
      id = request.url.split('/')[2];
    assert.equal(request.options.headers.Authorization, 'Bearer ' + 'a'.repeat(64));
    assert.equal(request.options.body, undefined);
    await c.respondRequest(request, liveSummary(id));
  }
  assert.deepEqual(
    c.summaryRequests.map((request) => request.url),
    valid.slice(0, 12).map((row) => '/tasks/' + row.id + '/api/work-summary'),
  );
  assert.equal(c.summaryRequests.filter((request) => !request.settled).length, 0);
  assert.equal(taskCardParts(c, 17).primary.href, '/tasks/valid-14/');
  assert.equal(taskCardParts(c, 17).badge.textContent, 'Read progress');
  assert.ok(
    c.requests.every((request) => !request.options.method || request.options.method === 'GET'),
  );
  assert.ok(!JSON.stringify([...c.saved]).includes('Work 14'));
});

test('current result actions keep their exact task and selectors while foreign or invalid targets fall back to that work', async () => {
  const c = entryClient(),
    delivery = '22222222-2222-4222-8222-222222222222';
  const cases = [
    {
      suffix: '/results#delivery=' + delivery,
      href: (id) => 'http://127.0.0.1:43210/tasks/' + id + '/results#delivery=' + delivery,
    },
    {
      suffix: '/work#operation=' + delivery,
      href: (id) => '/tasks/' + id + '/work#operation=' + delivery,
    },
    { href: () => '/tasks/a-different-task/results#delivery=' + delivery },
    { href: (id) => 'https://outside.example/tasks/' + id + '/results' },
    { href: (id) => 'http://user:pass@127.0.0.1:43210/tasks/' + id + '/results' },
    { href: (id) => '/tasks/' + id + '/results?token=unexpected' },
    { href: (id) => '/tasks/' + id + '/results#token=unexpected' },
    { href: (id) => '/tasks/' + id + '/../a-different-task/results' },
    { href: (id) => '/tasks/' + id + '/results', change: { taskId: 'a-different-task' } },
    { href: (id) => '/tasks/' + id + '/results', change: { state: 'complete' } },
    { href: () => 'javascript:alert(1)' },
  ];
  await c.respond(1, {
    tasks: cases.map((_, index) => ({
      id: 'exact-' + index,
      title: '<b>Literal work ' + index + '</b>',
      issues: [],
    })),
    nextAfter: null,
  });
  for (const [index, item] of cases.entries()) {
    const id = 'exact-' + index;
    await c.respondRequest(
      c.summaryRequests.find((request) => request.url === '/tasks/' + id + '/api/work-summary'),
      liveSummary(id, {
        title: '<script>Literal result</script>',
        description: '<img onerror=bad> remains text',
        action: { label: 'Review this exact result', href: item.href(id) },
        ...item.change,
      }),
    );
    const { primary, card } = taskCardParts(c, index);
    const titleLink = taskNodes(card).find(
      (node) => node.textContent === '<b>Literal work ' + index + '</b>',
    );
    assert.equal(primary.href, '/tasks/' + id + (item.suffix || '/'));
    assert.equal(titleLink.href, primary.href, 'the work title opens the same exact next step');
    assert.equal(titleLink.attributes['aria-label'], primary.attributes['aria-label']);
    assert.ok(!primary.href.includes('token='));
    assert.ok(primary.attributes['aria-label'].includes('<b>Literal work ' + index + '</b>'));
  }
  assert.match(cardText(taskCardParts(c).card), /<script>Literal result<\/script>/);
  assert.ok(c.requests.every((request) => !request.options.method));
});

test('home attention prioritizes verified actions and keeps their exact work links', async () => {
  const c = entryClient();
  const states = [
    'working',
    'review',
    'needs-input',
    'reconcile',
    'follow-up',
    'handoff',
    'ready',
    'invalid',
  ];
  await c.respond(1, {
    tasks: states.map((state) => ({ id: state, title: '<b>Work ' + state + '</b>', issues: [] })),
    nextAfter: 'next-page',
  });
  assert.equal(c.get('home-attention').hidden, true);
  for (const state of states) {
    await c.respondRequest(
      c.summaryRequests.find((request) => request.url === '/tasks/' + state + '/api/work-summary'),
      liveSummary(state, { state, title: 'Action for ' + state }),
    );
  }
  assert.equal(c.get('home-attention').hidden, false);
  assert.equal(c.get('home-attention-scope').hidden, false);
  const cards = c.get('home-attention-list').children;
  assert.deepEqual(
    cards.map((card) => card.dataset.liveState),
    ['needs-input', 'reconcile', 'follow-up'],
  );
  for (const card of cards) {
    const state = card.dataset.liveState;
    const link = taskNodes(card).find((node) => node.className === 'home-attention-action');
    assert.equal(link.href, liveSummary(state).action.href);
    assert.equal(link.attributes['aria-label'], 'Review result · <b>Work ' + state + '</b>');
    assert.match(cardText(card), new RegExp('Action for ' + state));
  }
  assert.ok(c.requests.every((request) => !request.options.method));
});

test('refresh and pagination invalidate old summaries even when the transport delivers after abort', async () => {
  for (const action of ['refresh', 'next'])
    for (const lateFailure of [false, true]) {
      const c = entryClient(true, '', { ignoreAbort: true });
      await c.respond(1, {
        tasks: [
          {
            id: 'same',
            title: 'Same work',
            checkpoint: { state: 'active', focus: 'build' },
            issues: [],
          },
        ],
        nextAfter: 'page-two',
      });
      const prior = c.summaryRequests[0];
      c.get(action).click();
      assert.equal(prior.options.signal.aborted, true);
      assert.equal(c.get('tasks').children.length, 0);
      assert.equal(c.get('home-attention').hidden, true);
      await c.respondRequest(c.mainRequests.at(-1), {
        tasks: [{ id: 'same', title: 'Fresh work title', issues: [] }],
        nextAfter: null,
      });
      const current = c.summaryRequests.at(-1);
      assert.notEqual(current, prior);
      const fresh = liveSummary('same', { title: 'Fresh result needs review' });
      await c.respondRequest(current, fresh);
      await c.respondRequest(
        prior,
        lateFailure
          ? { error: 'Late failure' }
          : liveSummary('same', { state: 'working', title: 'Old execution still working' }),
        lateFailure ? 500 : 200,
      );
      const { card, primary, badge } = taskCardParts(c);
      assert.equal(card.dataset.liveState, 'review');
      assert.equal(badge.textContent, 'Fresh result needs review');
      assert.equal(primary.href, fresh.action.href);
      assert.match(primary.attributes['aria-label'], /Fresh work title/);
      assert.doesNotMatch(cardText(card), /Old execution|Late failure/);
      assert.equal(c.get('home-attention').hidden, false);
      assert.match(cardText(c.get('home-attention-list')), /Fresh work title/);
      assert.doesNotMatch(cardText(c.get('home-attention-list')), /Old execution|Late failure/);
    }
});

test('failed and incomplete summary shapes keep work readable without promoting recorded focus or a fabricated result', async () => {
  const c = entryClient();
  await c.respond(1, {
    tasks: [
      {
        id: 'failed',
        title: 'Failed summary',
        checkpoint: { state: 'active', focus: 'verify', next: 'Old next action' },
        issues: [],
      },
      {
        id: 'invalid',
        title: 'Invalid summary',
        checkpoint: { state: 'handoff', focus: 'build' },
        issues: [],
      },
    ],
    nextAfter: 'more',
  });
  await c.respondRequest(c.summaryRequests[0], { error: 'Summary unavailable' }, 500);
  const invalid = liveSummary('invalid');
  delete invalid.incomplete;
  await c.respondRequest(c.summaryRequests[1], invalid);
  for (const [index, id] of ['failed', 'invalid'].entries()) {
    const { card, primary, badge } = taskCardParts(c, index);
    assert.equal(card.dataset.liveState, 'reconcile');
    assert.equal(badge.textContent, 'Needs a look');
    assert.equal(primary.textContent, 'Open work');
    assert.equal(primary.href, '/tasks/' + id + '/');
    assert.ok(
      !taskNodes(card).some(
        (node) => node.href?.includes('/results') || node.href?.includes('/work#'),
      ),
    );
  }
  assert.equal(c.get('next').disabled, false);
  assert.match(cardText(taskCardParts(c).details), /Old next action/);
  assert.ok(c.requests.every((request) => !request.options.method));
});
