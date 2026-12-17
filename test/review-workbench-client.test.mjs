import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { workbenchClientScript } from '../dist/review-workbench-client.js';

function readClient() {
  const requests = [],
    waits = [],
    context = vm.createContext({
      fetch(path, options) {
        return new Promise((resolve, reject) =>
          requests.push({
            path,
            options,
            reject,
            respond(result, status = 200) {
              resolve({ ok: status === 200, status, json: async () => result });
            },
            malformed() {
              resolve({
                ok: false,
                status: 503,
                json: async () => {
                  throw Error('Invalid JSON');
                },
              });
            },
          }),
        );
      },
      setTimeout(resolve, delay) {
        waits.push({ resolve, delay });
      },
      stillCurrent: true,
      waiting: 0,
    });
  vm.runInContext(workbenchClientScript, context);
  return { requests, waits, context, run: (code) => vm.runInContext(code, context) };
}

const reviewBusy = { error: 'Review is busy; retry after the current request' },
  readTick = () => new Promise(setImmediate);

test('only exact review busy on a local bodyless GET retries with the same request and a bounded delay budget', async () => {
  const c = readClient(),
    reading = c.run(
      "workbenchJsonRequest('/tasks/change/api/delivery?claim=consumer',{headers:{Authorization:'Bearer fixture'}},{waiting:()=>waiting++,current:()=>stillCurrent})",
    );
  const delays = [250, 500, 1000, 1500, 2000, 2500, 3000];
  for (const delay of delays) {
    c.requests.at(-1).respond(reviewBusy, 503);
    await readTick();
    const timer = c.waits.shift();
    assert.equal(timer.delay, delay);
    timer.resolve();
    await readTick();
  }
  c.requests.at(-1).respond(reviewBusy, 503);
  const result = await reading;
  assert.equal(result.busy, true);
  assert.equal(result.response.status, 503);
  assert.equal(c.requests.length, 8);
  assert.equal(c.waits.length, 0);
  assert.equal(c.context.waiting, 7);
  assert.equal(
    delays.reduce((a, b) => a + b, 0),
    10_750,
  );
  assert.ok(
    c.requests.every(
      (request) =>
        request.path === '/tasks/change/api/delivery?claim=consumer' &&
        request.options.headers.Authorization === 'Bearer fixture' &&
        request.options.body === undefined,
    ),
  );
});

test('a busy GET can recover but stale or aborted waiting reads never start another request', async () => {
  const c = readClient(),
    reading = c.run("workbenchJsonRequest('/api/saved-context',{}, {current:()=>stillCurrent})");
  c.requests[0].respond(reviewBusy, 503);
  await readTick();
  c.waits.shift().resolve();
  await readTick();
  c.requests[1].respond({ title: 'Only the successful read' });
  assert.equal((await reading).result.title, 'Only the successful read');
  for (const invalidate of ['stillCurrent=false', 'signal.aborted=true']) {
    const stopped = readClient();
    stopped.run('var signal={aborted:false}');
    const pending = stopped.run(
      "workbenchJsonRequest('/api/delivery',{signal},{current:()=>stillCurrent})",
    );
    stopped.requests[0].respond(reviewBusy, 503);
    await readTick();
    stopped.run(invalidate);
    stopped.waits.shift().resolve();
    await pending;
    assert.equal(stopped.requests.length, 1);
  }
});

test('writes, auth failures, other overloads, remote URLs and requests with bodies never retry', async () => {
  for (const [path, options, body, status] of [
    ['/api/feedback', { method: 'POST', body: '{}' }, reviewBusy, 503],
    ['/api/task', { method: 'PUT', body: '{}' }, reviewBusy, 503],
    ['/api/task', { method: 'DELETE' }, reviewBusy, 503],
    ['/api/delivery', { body: '{}' }, reviewBusy, 503],
    ['/api/delivery', {}, reviewBusy, 429],
    ['/api/delivery', {}, reviewBusy, 401],
    ['/api/delivery', {}, reviewBusy, 403],
    ['/api/delivery', {}, { error: 'Source read unavailable' }, 503],
    ['/api/delivery', {}, { error: reviewBusy.error + '.' }, 503],
    ['https://outside.invalid/api/delivery', {}, reviewBusy, 503],
    ['//outside.invalid/api/delivery', {}, reviewBusy, 503],
    ['/download', {}, reviewBusy, 503],
  ]) {
    const c = readClient(),
      pending = c.run(
        'workbenchJsonRequest(' + JSON.stringify(path) + ',' + JSON.stringify(options) + ')',
      );
    c.requests[0].respond(body, status);
    await pending;
    assert.equal(c.requests.length, 1, path + ' ' + (options.method || 'GET') + ' ' + status);
    assert.equal(c.waits.length, 0);
  }
  for (const failure of ['network', 'json']) {
    const c = readClient(),
      pending = c.run("workbenchJsonRequest('/api/delivery')");
    failure === 'network'
      ? c.requests[0].reject(Error('Connection lost'))
      : c.requests[0].malformed();
    await assert.rejects(pending, /Connection lost|Invalid JSON/);
    assert.equal(c.requests.length, 1);
    assert.equal(c.waits.length, 0);
  }
});

function client(options = {}) {
  const events = {},
    windowEvents = {},
    observers = [],
    nodes = new Map();
  const get = (id) => {
    if (id === 'wb-discard-dialog' && options.dialog === false) return null;
    if (!nodes.has(id))
      nodes.set(id, {
        hidden: true,
        dataset: {},
        textContent: '',
        classList: { toggle() {} },
        addEventListener(name, fn) {
          this[name] = fn;
        },
        showModal() {
          this.open = true;
        },
        close() {
          this.open = false;
        },
      });
    return nodes.get(id);
  };
  if (options.titleSource) {
    get('wb-task-context').dataset.titleSource = options.titleSource;
    get('wb-task-context').textContent = 'example';
    get(options.titleSource).textContent = 'Loading selected task';
    if (options.titleReady) get('wb-task-context').dataset.titleReadySource = 'product-overview';
  }
  const control = (value = '') => ({
    value,
    type: 'text',
    id: 'description',
    dataset: {},
    hasAttribute: () => false,
  });
  const field = control('Original');
  const form = {
    id: 'editor',
    dataset: {},
    controls: [field],
    querySelectorAll() {
      return this.controls;
    },
    scrollIntoView() {},
  };
  const window = {
    addEventListener(name, fn, capture) {
      windowEvents[name] = fn;
      if (name === 'hashchange') assert.equal(capture, true);
    },
    confirm() {
      if ('confirm' in options) return options.confirm;
      throw Error('Native confirm should not be used when the inline dialog is available');
    },
  };
  const location = {
    hash: '',
    reloads: 0,
    assignments: [],
    reload() {
      this.reloads++;
    },
    assign(value) {
      this.assignments.push(value);
    },
  };
  const context = vm.createContext({
    URLSearchParams,
    location,
    sessionStorage: {
      getItem(key) {
        assert.equal(key, 'clinx-review-task-filter');
        return options.savedFilter ?? null;
      },
      setItem() {
        throw Error('Reading a return link must not change navigation memory');
      },
    },
    window,
    document: {
      documentElement: { lang: 'en' },
      readyState: 'complete',
      getElementById: get,
      querySelectorAll: () => [form],
      addEventListener(name, fn) {
        events[name] = fn;
      },
    },
    MutationObserver: class {
      constructor(callback) {
        observers.push(callback);
      }
      observe() {}
    },
  });
  vm.runInContext(workbenchClientScript, context);
  const change = () => events.input();
  const beforeunload = () => {
    const event = {
      prevented: false,
      preventDefault() {
        this.prevented = true;
      },
    };
    windowEvents.beforeunload(event);
    return event;
  };
  return {
    get,
    form,
    field,
    window,
    events,
    observers,
    control,
    change,
    beforeunload,
    location,
    windowEvents,
  };
}

test('a renewed local access URL reloads with its token and destination before fragment routers consume it', () => {
  const c = client();
  c.location.hash = '#token=renewed-session&view=feedback&feedback=example';
  let stopped = false;
  c.windowEvents.hashchange({
    stopImmediatePropagation() {
      stopped = true;
    },
  });
  assert.equal(stopped, true);
  assert.equal(c.location.reloads, 1);
  assert.equal(c.location.hash, '#token=renewed-session&view=feedback&feedback=example');
  assert.equal(c.beforeunload().prevented, false);
  c.field.value = 'Unsubmitted draft';
  c.change();
  c.windowEvents.hashchange({ stopImmediatePropagation() {} });
  assert.equal(c.location.reloads, 2);
  assert.equal(
    c.beforeunload().prevented,
    true,
    'renewed access must not bypass unsaved-edit protection',
  );
  assert.equal(c.field.value, 'Unsubmitted draft');
});

test('ordinary fragment navigation and empty access values do not trigger access recovery', () => {
  const c = client();
  for (const hash of ['', '#home-handoff', '#view=feedback', '#token=&view=feedback']) {
    c.location.hash = hash;
    c.windowEvents.hashchange({
      stopImmediatePropagation() {
        assert.fail('normal routing must remain available');
      },
    });
    assert.equal(c.location.reloads, 0);
  }
});

test('the explicit workspace return link preserves only validated search filters', () => {
  const c = client({ savedFilter: 'q=paging+contract&state=blocked' });
  assert.equal(c.get('wb-workspace-return').href, '/?q=paging+contract&state=blocked');
  assert.equal(c.get('wb-workspace-return').textContent, 'Back to requirement list');
  for (const savedFilter of [
    '',
    'state=complete',
    'state=',
    'state=blocked&state=active',
    'q=one&q=two',
    'q=',
    'q=%00',
    'q=' + 'x'.repeat(201),
    'token=secret&state=blocked',
    'https://outside.example/?q=work',
    'return=//outside.example',
  ]) {
    const invalid = client({ savedFilter });
    assert.equal(invalid.get('wb-workspace-return').href, undefined, savedFilter);
    assert.equal(invalid.get('wb-workspace-return').textContent, '');
  }
  const literal = client({ savedFilter: 'q=%3Cscript%3E' });
  assert.equal(literal.get('wb-workspace-return').href, '/?q=%3Cscript%3E');
});

test('draft guard protects edits, structural changes and reloads without storing or submitting them', () => {
  const c = client();
  assert.equal(c.beforeunload().prevented, false);
  c.field.value = 'Unsaved';
  c.change();
  assert.equal(c.beforeunload().prevented, true);
  assert.equal(c.get('wb-unsaved').hidden, false);
  c.field.value = 'Original';
  c.change();
  assert.equal(c.beforeunload().prevented, false);
  c.form.controls.push(c.control('New row'));
  c.observers[0]();
  assert.equal(c.beforeunload().prevented, true);
  c.window.clinxDraft.reset('editor');
  assert.equal(c.beforeunload().prevented, false);
  c.form.controls.pop();
  c.observers[0]();
  assert.equal(c.beforeunload().prevented, true);
});

test('replacing a draft requires an explicit in-page choice; cancel retains fields and success resets only its baseline', () => {
  const c = client();
  c.field.value = 'Keep this';
  c.change();
  let actions = 0;
  const event = () => ({
    target: { closest: () => button },
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
    stopImmediatePropagation() {},
  });
  const button = {
    dataset: { replaceDraft: 'editor' },
    click() {
      const e = event();
      c.events.click(e);
      if (!e.prevented) actions++;
    },
  };
  const first = event();
  c.events.click(first);
  assert.equal(first.prevented, true);
  assert.equal(c.get('wb-discard-dialog').open, true);
  c.get('wb-keep-editing').onclick();
  assert.equal(actions, 0);
  assert.equal(c.field.value, 'Keep this');
  assert.equal(c.beforeunload().prevented, true);
  c.events.click(event());
  c.get('wb-replace-draft').onclick();
  assert.equal(actions, 1);
  assert.equal(c.beforeunload().prevented, true, 'An uncertain request must retain protection');
  c.window.clinxDraft.reset('editor');
  assert.equal(c.beforeunload().prevented, false);
});

test('invalid fields reveal collapsed containers and actionable messages remain literal', () => {
  const c = client();
  const details = { tagName: 'DETAILS', open: false, hidden: true };
  c.events.invalid({ target: { parentElement: details } });
  assert.equal(details.open, true);
  assert.equal(details.hidden, false);
  const message = c.get('message');
  message.textContent = '<img onerror=bad> could not be saved';
  message.classList.contains = () => true;
  c.observers[1]();
  assert.equal(c.get('wb-action-message').textContent, message.textContent);
  assert.equal(c.get('wb-action-message').hidden, false);
  assert.equal(c.get('wb-action-message').innerHTML, undefined);
});

test('asynchronous replacement keeps clean forms immediate and dirty forms protected until an inline choice', async () => {
  const c = client();
  assert.equal(c.window.clinxDraft.confirmReplaceAsync('editor'), true);
  assert.notEqual(c.get('wb-discard-dialog').open, true);
  c.field.value = 'Keep this update';
  c.change();
  const cancelled = c.window.clinxDraft.confirmReplaceAsync('editor');
  assert.equal(c.get('wb-discard-dialog').open, true);
  c.get('wb-keep-editing').onclick();
  assert.equal(await cancelled, false);
  assert.equal(c.field.value, 'Keep this update');
  assert.equal(c.beforeunload().prevented, true);
  const accepted = c.window.clinxDraft.confirmReplaceAsync('editor');
  c.get('wb-replace-draft').onclick();
  assert.equal(await accepted, true);
  assert.equal(c.get('wb-discard-dialog').open, false);
  assert.equal(c.field.value, 'Keep this update');
  assert.equal(
    c.beforeunload().prevented,
    true,
    'Only the caller can replace data or reset its baseline',
  );
});

test('escape cancels an asynchronous replacement and allows a later independent decision', async () => {
  const c = client();
  c.field.value = 'Unsaved';
  const first = c.window.clinxDraft.confirmReplaceAsync('editor');
  c.get('wb-discard-dialog').cancel();
  assert.equal(await first, false);
  assert.equal(c.get('wb-discard-dialog').open, false);
  assert.equal(c.field.value, 'Unsaved');
  const next = c.window.clinxDraft.confirmReplaceAsync('editor');
  c.get('wb-replace-draft').onclick();
  assert.equal(await next, true);
});

test('pending asynchronous and button decisions cannot overwrite each other', async () => {
  const c = client();
  c.field.value = 'Unsaved';
  let actions = 0;
  const event = () => ({
    target: { closest: () => button },
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
    stopImmediatePropagation() {},
  });
  const button = {
    dataset: { replaceDraft: 'editor' },
    click() {
      const e = event();
      c.events.click(e);
      if (!e.prevented) actions++;
    },
  };
  const first = c.window.clinxDraft.confirmReplaceAsync('editor');
  assert.equal(c.window.clinxDraft.confirmReplaceAsync('editor'), false);
  button.click();
  c.get('wb-replace-draft').onclick();
  assert.equal(await first, true);
  assert.equal(actions, 0, 'A later button must not replace the pending async decision');
  button.click();
  assert.equal(c.window.clinxDraft.confirmReplaceAsync('editor'), false);
  c.get('wb-replace-draft').onclick();
  assert.equal(actions, 1, 'The original button decision still receives its acceptance');
});

test('asynchronous replacement uses the existing confirmation fallback without an inline dialog', () => {
  for (const accepted of [false, true]) {
    const c = client({ dialog: false, confirm: accepted });
    c.field.value = 'Unsaved';
    assert.equal(c.window.clinxDraft.confirmReplaceAsync('editor'), accepted);
    assert.equal(c.beforeunload().prevented, true);
  }
});

test('task context mirrors only a rendered task title without promoting the initial placeholder', () => {
  for (const source of ['task-title', 'results-title', 'continue-task', 'title']) {
    const c = client({ titleSource: source });
    const context = c.get('wb-task-context');
    assert.equal(context.textContent, 'example');
    const title = '<img onerror="bad()"> A very specific requirement';
    c.get(source).textContent = title;
    c.observers[0]();
    assert.equal(context.textContent, title);
    assert.equal(context.title, title);
    assert.equal(context.innerHTML, undefined);
    c.get(source).textContent = '';
    c.observers[0]();
    assert.equal(context.textContent, 'example');
    assert.equal(context.title, 'example');
  }
});

test('failed overview headings never become a task title before current task content is available', () => {
  const c = client({ titleSource: 'task-title', titleReady: true });
  c.get('task-title').textContent = 'Task overview unavailable';
  c.observers[0]();
  assert.equal(c.get('wb-task-context').textContent, 'example');
  c.get('task-title').textContent = 'Authenticated task title';
  c.get('product-overview').hidden = false;
  c.observers[1]();
  assert.equal(c.get('wb-task-context').textContent, 'Authenticated task title');
  c.get('product-overview').hidden = true;
  c.get('task-title').textContent = 'A later unavailable overview';
  c.observers[0]();
  assert.equal(c.get('wb-task-context').textContent, 'Authenticated task title');
});

test('forms with their own draft notice suppress duplicate overlays while keeping all loss guards', () => {
  const c = client({ dialog: false, confirm: false });
  c.form.dataset.draftNotice = 'inline';
  c.field.value = 'Unsubmitted request';
  c.change();
  assert.equal(c.get('wb-unsaved').hidden, true);
  assert.equal(c.window.clinxDraft.dirty('editor'), true);
  assert.equal(c.form.dataset.unsaved, 'true');
  assert.equal(c.beforeunload().prevented, true);
  assert.equal(c.window.clinxDraft.confirmReplace('editor'), false);
  delete c.form.dataset.draftNotice;
  c.change();
  assert.equal(c.get('wb-unsaved').hidden, false);
  c.window.clinxDraft.reset('editor');
  assert.equal(c.beforeunload().prevented, false);
});
