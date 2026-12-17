import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { reviewAccessScript } from '../dist/review-access-ui.js';

const origin = 'http://127.0.0.1:49713',
  access = 'a'.repeat(64),
  replacement = 'b'.repeat(64),
  key = 'clinx-review-token',
  tick = () => new Promise(setImmediate);

// Controlled browser primitives exercise the shipped access script, including
// deferred responses. Real layout/focus is checked separately in the browser.
function client(options = {}) {
  const nodes = [],
    events = new Map(),
    windowEvents = new Map(),
    requests = [],
    copies = [],
    storage = new Map(options.stored ? [[key, options.stored]] : []),
    writes = [],
    timers = new Map();
  let storageFailure = options.storageFailure ?? false,
    current = new URL(options.url ?? origin + '/tasks/change/?mode=review#operation=retained'),
    reloads = 0,
    timer = 0;
  const listen = (map, name, fn) => map.set(name, [...(map.get(name) ?? []), fn]);
  const event = (target, other = {}) => ({
    target,
    prevented: false,
    stopped: false,
    preventDefault() {
      this.prevented = true;
    },
    stopImmediatePropagation() {
      this.stopped = true;
    },
    ...other,
  });
  const create = (tag) => {
    const attributes = new Map();
    const node = {
      tagName: tag.toUpperCase(),
      id: '',
      children: [],
      parentElement: null,
      get isConnected() {
        for (let current = this; current; current = current.parentElement)
          if (current === document.body || current === document.head) return true;
        return false;
      },
      textContent: '',
      value: '',
      type: tag === 'input' ? 'text' : '',
      hidden: false,
      disabled: false,
      readOnly: false,
      inert: false,
      open: false,
      setAttribute(name, value) {
        attributes.set(name, String(value));
      },
      getAttribute(name) {
        return attributes.get(name) ?? null;
      },
      removeAttribute(name) {
        attributes.delete(name);
      },
      hasAttribute(name) {
        return attributes.has(name);
      },
      append(...children) {
        for (const child of children) {
          child.remove();
          this.children.push(child);
          child.parentElement = this;
        }
      },
      remove() {
        if (this.parentElement)
          this.parentElement.children = this.parentElement.children.filter(
            (child) => child !== this,
          );
        this.parentElement = null;
      },
      replaceChildren(...children) {
        for (const child of this.children) child.parentElement = null;
        this.children = [];
        this.append(...children);
      },
      contains(child) {
        return child === this || this.children.some((item) => item.contains(child));
      },
      closest(selector) {
        if (selector === 'form[data-track-draft]')
          return this.tagName === 'FORM' && this.hasAttribute('data-track-draft')
            ? this
            : (this.parentElement?.closest(selector) ?? null);
        return /a,button,select/.test(selector) && ['A', 'BUTTON', 'SELECT'].includes(this.tagName)
          ? this
          : (this.parentElement?.closest(selector) ?? null);
      },
      addEventListener(name, fn) {
        this['on' + name] = fn;
      },
      focus() {
        document.activeElement = this;
      },
      showModal() {
        this.open = true;
      },
      close() {
        this.open = false;
      },
    };
    nodes.push(node);
    return node;
  };
  const document = {
    documentElement: { lang: options.locale ?? 'en' },
    readyState: 'complete',
    createElement: create,
    getElementById: (id) => nodes.find((node) => node.isConnected && node.id === id) ?? null,
    querySelector: (selector) => (selector === '.wb-topbar' ? toolbar : null),
    querySelectorAll: (selector) =>
      nodes.filter(
        (node) =>
          node.isConnected &&
          (selector === 'textarea'
            ? node.tagName === 'TEXTAREA'
            : ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(node.tagName)),
      ),
    addEventListener: (name, fn) => listen(events, name, fn),
  };
  document.body = create('body');
  document.head = create('head');
  const page = create('main'),
    toolbar = create('div'),
    draft = create('textarea'),
    action = create('button');
  draft.id = 'instruction';
  draft.value = options.draft ?? '';
  draft.readOnly = options.readOnly ?? false;
  action.id = 'page-submit';
  const baseline = draft.value;
  let trackedForm = null;
  if (options.tracked) {
    trackedForm = create('form');
    trackedForm.id = 'agreement-form';
    trackedForm.setAttribute('data-track-draft', '');
    trackedForm.hidden = options.hiddenForm ?? false;
    trackedForm.append(draft);
  }
  page.append(toolbar, trackedForm ?? draft, action);
  document.body.append(page);
  if (options.pending) {
    const pending = create('a');
    pending.id = 'initial-pending-work';
    page.append(pending);
  }
  const location = {
    get href() {
      return current.href;
    },
    get origin() {
      return current.origin;
    },
    get pathname() {
      return current.pathname;
    },
    get hash() {
      return current.hash;
    },
    reload() {
      reloads++;
    },
  };
  const context = vm.createContext({
    document,
    location,
    URL,
    URLSearchParams,
    Headers,
    AbortController,
    window: {
      addEventListener: (name, fn) => listen(windowEvents, name, fn),
      clinxDraft: {
        hasChanges: () => options.dirty ?? Boolean(trackedForm && draft.value !== baseline),
        dirty: (id) => Boolean(trackedForm && id === trackedForm.id && draft.value !== baseline),
      },
    },
    history: {
      replaceState(_state, _unused, url) {
        current = new URL(url, origin);
      },
    },
    sessionStorage: {
      getItem(name) {
        if (storageFailure) throw Error('blocked');
        return storage.get(name) ?? null;
      },
      setItem(name, value) {
        if (storageFailure) throw Error('blocked');
        writes.push([name, value]);
        storage.set(name, value);
      },
    },
    setTimeout(fn, ms) {
      timers.set(++timer, { fn, ms });
      return timer;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    navigator: { clipboard: { writeText: async (value) => copies.push(value) } },
    fetch(path, settings = {}) {
      return new Promise((resolve, reject) => {
        settings.signal?.addEventListener('abort', () => reject(Error('aborted')));
        requests.push({
          path,
          settings,
          respond(body = { connected: true }, status = 200) {
            resolve({ ok: status === 200, status, json: async () => body });
          },
          reject,
        });
      });
    },
  });
  vm.runInContext(reviewAccessScript, context);
  const get = document.getElementById;
  return {
    get,
    page,
    draft,
    trackedForm,
    action,
    document,
    requests,
    copies,
    storage,
    writes,
    timers,
    context,
    location,
    reloads: () => reloads,
    setStorageFailure: (value) => (storageFailure = value),
    route: (value) => (current = new URL(value, origin)),
    submit(value) {
      get('wb-access-link').value = value;
      get('wb-access-form').onsubmit(event(get('wb-access-form')));
    },
    hash(value) {
      current.hash = value;
      const e = event(null);
      for (const fn of windowEvents.get('hashchange') ?? []) {
        fn(e);
        if (e.stopped) break;
      }
      return e;
    },
    dispatch(name, target = action, values = {}) {
      const e = event(target, values);
      for (const fn of events.get(name) ?? []) {
        fn(e);
        if (e.stopped) break;
      }
      return e;
    },
    dispatchWindow(name, values = {}) {
      const e = event(null, values);
      for (const fn of windowEvents.get(name) ?? []) {
        fn(e);
        if (e.stopped) break;
      }
      return e;
    },
    run: (code) => vm.runInContext(code, context),
  };
}

test('a fresh browser shows a focused connection gate without inventing access or destroying content', () => {
  for (const locale of ['en', 'zh-CN']) {
    const c = client({ locale });
    assert.equal(c.get('wb-browser-access').hidden, false);
    assert.equal(c.get('wb-browser-access').open, true);
    assert.equal(c.page.inert, true);
    assert.equal(c.document.activeElement.id, 'wb-access-link');
    assert.equal(c.requests.length, 0);
    assert.equal(c.writes.length, 0);
    assert.equal(c.reloads(), 0);
    assert.equal(c.get('wb-access-copy').hidden, true);
    assert.equal(c.get('wb-access-form').hidden, false);
    assert.equal(c.document.activeElement.id, 'wb-access-link');
    assert.equal(c.get('wb-access-link').type, 'password');
    assert.equal(c.get('wb-access-link').autocomplete, 'off');
    assert.equal(c.get('wb-access-link').getAttribute('autocapitalize'), 'off');
    assert.equal(c.get('wb-access-link').spellcheck, false);
  }
});

test('pasted links use only an exact same-origin GET probe and restore the original selectors after verification', async () => {
  const original = origin + '/tasks/change/?targets=missing#operation=retained&view=feedback';
  const c = client({ url: original });
  c.route('/tasks/change/'); // Page routing may consume the initial selectors.
  c.submit(origin + '/different#token=' + access);
  assert.equal(c.get('wb-access-link').value, '');
  assert.equal(c.storage.has(key), false);
  assert.equal(c.reloads(), 0);
  const probe = c.requests[0];
  assert.equal(probe.path, '/api/access');
  assert.equal(probe.settings.method, 'GET');
  assert.equal(probe.settings.headers.Authorization, 'Bearer ' + access);
  assert.equal(probe.settings.body, undefined);
  assert.equal(probe.settings.redirect, 'error');
  probe.respond();
  await tick();
  assert.equal(c.storage.get(key), access);
  assert.equal(c.reloads(), 1);
  assert.equal(c.location.href, original);
  assert.equal(c.requests.length, 1);
  assert.equal(c.copies.length, 0);
});

test('foreign, ambiguous and malformed connection links do not send requests or persist credentials', () => {
  const c = client();
  for (const link of [
    'https://127.0.0.1:49713/#token=' + access,
    'http://127.0.0.1:49714/#token=' + access,
    'http://localhost:49713/#token=' + access,
    'http://2130706433:49713/#token=' + access,
    'https://outside.invalid/#token=' + access,
    origin + '/#token=' + access + '&token=' + access,
    origin + '/#token=' + access + '&Token=' + access,
    origin + '/?token=' + access + '#token=' + access,
    origin + '/#token=short',
    origin + '/#token=' + access.toUpperCase(),
    origin + '/#token=' + access + '\n&view=task',
    'http://user@127.0.0.1:49713/#token=' + access,
    '/#token=' + access,
  ]) {
    c.submit(link);
    assert.equal(c.get('wb-access-link').value, '');
    assert.ok(!c.get('wb-access-status').textContent.includes(access));
  }
  assert.equal(c.requests.length, 0);
  assert.equal(c.writes.length, 0);
  assert.equal(c.reloads(), 0);
});

test('initial URL credentials are removed before page bootstrap and are persisted only after a successful GET', async () => {
  const c = client({
    url: origin + '/tasks/change/?q=test#token=' + access + '&operation=retained',
  });
  assert.ok(!c.location.href.includes(access));
  assert.equal(c.writes.length, 0);
  assert.equal(c.requests.length, 1);
  c.requests[0].respond();
  await tick();
  assert.equal(c.storage.get(key), access);
  assert.equal(c.location.href, origin + '/tasks/change/?q=test#operation=retained');
  assert.equal(c.reloads(), 1);
});

test('authentication, malformed response, network and timeout failures never simulate a connection', async () => {
  for (const fail of ['401', '500', 'body', 'network', 'timeout']) {
    const c = client();
    c.submit(origin + '/#token=' + access);
    if (fail === 'network') c.requests[0].reject(Error(access));
    else if (fail === 'timeout') {
      const timer = [...c.timers.values()][0];
      assert.equal(timer.ms, 10_000);
      timer.fn();
    } else
      c.requests[0].respond(
        fail === 'body' ? { connected: true, token: access } : {},
        Number(fail) || 200,
      );
    await tick();
    assert.equal(c.writes.length, 0);
    assert.equal(c.reloads(), 0);
    assert.equal(c.get('wb-browser-access').hidden, false);
    assert.equal(c.get('wb-access-connect').disabled, false);
    assert.ok(!c.get('wb-access-status').textContent.includes(access));
  }
});

test('storage failures retain the current page and offer retry without putting a token back in its URL', async () => {
  const c = client({ storageFailure: true });
  c.submit(origin + '/#token=' + access);
  c.requests[0].respond();
  await tick();
  assert.equal(c.reloads(), 0);
  assert.match(c.get('wb-access-status').textContent, /tab storage/);
  assert.ok(!c.location.href.includes(access));
  c.setStorageFailure(false);
  c.submit('');
  c.requests[1].respond();
  await tick();
  assert.equal(c.reloads(), 1);
  assert.equal(c.storage.get(key), access);
});

test('restored text, tracked edits and unknown submissions require an explicit choice before credential switching', async () => {
  for (const retained of [
    { draft: 'Read-only work, do not deploy.' },
    { dirty: true },
    { pending: true },
  ]) {
    const c = client({ stored: access, ...retained });
    c.requests[0].respond();
    await tick();
    c.hash('#token=' + replacement + '&operation=retained');
    c.requests[1].respond();
    await tick();
    assert.equal(c.get('wb-access-decisions').hidden, false);
    assert.equal(c.get('wb-access-title').textContent, 'Connection verified');
    assert.equal(c.get('wb-access-form').hidden, true);
    assert.equal(c.get('wb-access-help').hidden, true);
    assert.equal(c.get('wb-access-view-drafts').hidden, true);
    assert.equal(c.document.activeElement.id, 'wb-access-keep');
    assert.equal(c.storage.get(key), access);
    assert.equal(c.reloads(), 0);
    c.get('wb-access-keep').onclick();
    assert.equal(c.get('wb-browser-access').hidden, true);
    assert.equal(c.get('wb-access-readonly').hidden, false);
    assert.equal(c.page.inert, false);
    assert.equal(c.draft.readOnly, true);
    assert.equal(c.draft.value, retained.draft ?? '');
    assert.equal(c.action.disabled, true);
    assert.equal(c.dispatch('click').prevented, true);
    assert.equal(c.dispatch('submit').prevented, true);
    const before = c.requests.length;
    await assert.rejects(
      c.run("fetch('/tasks/change/api/host-turns',{method:'POST',body:'{}'})"),
      /Reconnect/,
    );
    assert.equal(c.requests.length, before);
    c.get('wb-access-reopen').onclick();
    assert.equal(c.get('wb-browser-access').hidden, false);
    assert.equal(c.get('wb-access-form').hidden, false);
    assert.equal(c.get('wb-access-help').hidden, false);
    assert.equal(c.get('wb-access-decisions').hidden, true);
    assert.equal(c.get('wb-access-view-drafts').hidden, false);
    await assert.rejects(
      c.run("fetch('/tasks/change/api/feedback',{method:'PATCH',body:'{}'})"),
      /Reconnect/,
    );
    await assert.rejects(
      c.run(
        "fetch(new URL('/tasks/change/api/feedback',location.origin),{method:'POST',body:'{}'})",
      ),
      /Reconnect/,
    );
    assert.equal(c.requests.length, before);
    c.submit(origin + '/#token=' + replacement);
    c.requests.at(-1).respond();
    await tick();
    c.get('wb-access-reload').onclick();
    assert.equal(c.reloads(), 0, 'discard still requires a fresh authenticated read');
    c.requests.at(-1).respond();
    await tick();
    assert.equal(c.storage.get(key), replacement);
    assert.equal(c.reloads(), 1);
  }
});

test('401 on a page write returns once and exposes recovery without replaying the write', async () => {
  const c = client({ stored: access, draft: 'Retain me' });
  c.requests[0].respond();
  await tick();
  const request = c.run(
    "fetch('/tasks/change/api/feedback',{method:'POST',headers:{Authorization:'Bearer " +
      access +
      "'},body:'{}'})",
  );
  c.requests[1].respond({ error: 'denied' }, 401);
  assert.equal((await request).status, 401);
  assert.equal(c.requests.length, 2);
  assert.equal(c.get('wb-browser-access').hidden, false);
  assert.equal(c.get('wb-access-copy').disabled, true);
  assert.equal(c.draft.value, 'Retain me');
  assert.equal(c.get('wb-access-view-drafts').hidden, false);
});

test('copy constructs a credential link only on explicit click after a fresh successful probe', async () => {
  const c = client({ stored: access });
  c.requests[0].respond();
  await tick();
  assert.equal(c.get('wb-browser-access').hidden, true);
  assert.equal(c.page.inert, false);
  assert.equal(c.copies.length, 0);
  const copying = c.get('wb-access-copy').onclick();
  assert.equal(c.copies.length, 0);
  c.requests[1].respond();
  await copying;
  assert.equal(c.copies.length, 1);
  const url = new URL(c.copies[0]);
  assert.equal(url.origin, origin);
  assert.equal(url.pathname, '/tasks/change/');
  assert.equal(url.search, '?mode=review');
  assert.equal(new URLSearchParams(url.hash.slice(1)).get('operation'), 'retained');
  assert.equal(new URLSearchParams(url.hash.slice(1)).get('token'), access);
  assert.ok(!c.location.href.includes(access));
  assert.ok(!c.get('wb-access-notice').textContent.includes(access));
  const expired = c.get('wb-access-copy').onclick();
  c.requests[2].respond({}, 401);
  await expired;
  assert.equal(c.copies.length, 1);
  assert.equal(c.get('wb-browser-access').hidden, false);
  assert.equal(c.get('wb-access-copy').disabled, true);
});

test('a newer invalid link cancels an in-flight verification instead of allowing its stale success to reconnect', async () => {
  const c = client();
  c.submit(origin + '/#token=' + access);
  c.hash('#token=invalid&operation=retained');
  c.requests[0].respond();
  await tick();
  assert.equal(c.writes.length, 0);
  assert.equal(c.reloads(), 0);
  assert.match(c.get('wb-access-status').textContent, /complete connection link/);
  assert.equal(c.get('wb-access-connect').disabled, false);
  c.submit(origin + '/#token=' + replacement);
  c.requests[1].respond();
  await tick();
  assert.equal(c.storage.get(key), replacement);
  assert.equal(c.reloads(), 1);
});

test('token-only fragment renewal preserves the selected operation and query instead of resetting navigation', async () => {
  const c = client({ stored: access });
  c.requests[0].respond();
  await tick();
  c.route('/tasks/change/?mode=review');
  c.hash('#token=' + replacement);
  c.requests[1].respond();
  await tick();
  assert.equal(c.location.href, origin + '/tasks/change/?mode=review#operation=retained');
  assert.equal(c.reloads(), 1);
});

test('old-credential 401 responses cannot erase a newer verified connection decision', async () => {
  const c = client({ stored: access, draft: 'Retained draft' });
  c.requests[0].respond();
  await tick();
  const earlier = c.run("fetch('/api/delivery',{headers:{Authorization:'Bearer " + access + "'}})");
  c.hash('#token=' + replacement);
  const laterOld = c.run(
    "fetch('/api/delivery',{headers:{Authorization:'Bearer " + access + "'}})",
  );
  c.requests[2].respond();
  await tick();
  const message = c.get('wb-access-status').textContent;
  c.requests[1].respond({}, 401);
  c.requests[3].respond({}, 401);
  await Promise.all([earlier, laterOld]);
  assert.equal(c.get('wb-access-status').textContent, message);
  assert.match(message, /Connection verified/);
  assert.equal(c.get('wb-access-decisions').hidden, false);
  assert.equal(c.reloads(), 0);
});

test('clean populated tracked forms permit navigation even when their editor is hidden', () => {
  for (const hiddenForm of [false, true]) {
    const c = client({ tracked: true, hiddenForm, draft: 'Saved requirement and scope' });
    assert.equal(c.context.window.clinxDraft.dirty('agreement-form'), false);
    const leaving = c.dispatchWindow('beforeunload');
    assert.equal(leaving.prevented, false);
    assert.equal(leaving.returnValue, undefined);
    assert.equal(c.get('wb-access-view-drafts').hidden, true);
    assert.equal(c.draft.value, 'Saved requirement and scope');
  }
});

test('changed tracked forms still protect navigation and reverting to their baseline clears protection', () => {
  for (const hiddenForm of [false, true]) {
    const c = client({
      tracked: true,
      hiddenForm,
      draft: 'Saved requirement',
      // Exercise the per-form fallback even before the global summary updates.
      dirty: false,
    });
    c.draft.value = 'Unsaved changed requirement';
    c.dispatch('input', c.draft);
    const leaving = c.dispatchWindow('beforeunload');
    assert.equal(leaving.prevented, true);
    assert.equal(leaving.returnValue, '');
    c.draft.value = 'Saved requirement';
    c.dispatch('input', c.draft);
    assert.equal(c.dispatchWindow('beforeunload').prevented, false);
  }
});

test('untracked nonempty text remains protected while read-only and access-owned fields retain their previous behavior', () => {
  const untracked = client({ draft: 'Retained native continuation text' });
  assert.equal(untracked.dispatchWindow('beforeunload').prevented, true);
  untracked.draft.hidden = true;
  assert.equal(untracked.dispatchWindow('beforeunload').prevented, true);
  const readOnly = client({ draft: 'Read-only original output', readOnly: true });
  assert.equal(readOnly.dispatchWindow('beforeunload').prevented, false);
  const owned = readOnly.document.createElement('textarea');
  owned.value = 'Access dialog content';
  readOnly.get('wb-browser-access').append(owned);
  assert.equal(readOnly.dispatchWindow('beforeunload').prevented, false);
});

test('expired access offers read-only previously verified work even when no draft was changed', async () => {
  const c = client({ stored: access, tracked: true, draft: 'Saved original PRD' });
  c.requests[0].respond();
  await tick();
  const oldRead = c.run(
    "fetch('/api/agreement',{headers:{Authorization:'Bearer " + access + "'}})",
  );
  c.requests[1].respond({}, 401);
  assert.equal((await oldRead).status, 401);
  assert.equal(c.get('wb-access-view-drafts').hidden, false);
  assert.match(c.get('wb-access-view-drafts').textContent, /retained page/);
  c.get('wb-access-view-drafts').onclick();
  assert.equal(c.get('wb-browser-access').hidden, true);
  assert.equal(c.get('wb-access-readonly').hidden, false);
  assert.match(c.get('wb-access-readonly').children[0].textContent, /stale/);
  assert.equal(c.page.inert, false);
  assert.equal(c.draft.value, 'Saved original PRD');
  assert.equal(c.draft.readOnly, true);
  assert.equal(c.action.disabled, true);
  const before = c.requests.length;
  await assert.rejects(c.run("fetch('/api/progress',{method:'POST',body:'{}'})"), /Reconnect/);
  assert.equal(c.requests.length, before, 'read-only inspection must not submit anything');
  c.get('wb-access-reopen').onclick();
  assert.equal(c.get('wb-browser-access').hidden, false);
  assert.equal(c.get('wb-access-view-drafts').hidden, false);
  assert.equal(c.reloads(), 0);
});

test('renewing an expired connection with a clean populated tracked form does not add a discard choice', async () => {
  const c = client({
    stored: access,
    tracked: true,
    hiddenForm: true,
    draft: 'Saved requirement',
  });
  c.requests[0].respond();
  await tick();
  const request = c.run(
    "fetch('/api/agreement',{headers:{Authorization:'Bearer " + access + "'}})",
  );
  c.requests[1].respond({}, 401);
  assert.equal((await request).status, 401);
  assert.equal(c.get('wb-browser-access').hidden, false);
  assert.equal(c.get('wb-access-view-drafts').hidden, false);
  assert.equal(c.dispatchWindow('beforeunload').prevented, false);
  c.submit(origin + '/#token=' + replacement);
  c.requests[2].respond();
  await tick();
  assert.equal(c.get('wb-access-decisions').hidden, true);
  assert.equal(c.storage.get(key), replacement);
  assert.equal(c.reloads(), 1);
  assert.equal(c.requests.length, 3);
  assert.equal(c.draft.value, 'Saved requirement');
});
test('edited native answers protect navigation only while their controls remain connected', () => {
  for (const resolution of ['answered', 'resolved', 'terminal']) {
    const c = client(),
      panel = c.document.createElement('section'),
      answer = c.document.createElement('input');
    answer.value = 'The exact user response must be retained';
    panel.append(answer);
    c.page.append(panel);
    c.dispatch('input', answer);
    assert.equal(answer.isConnected, true);
    assert.equal(c.dispatchWindow('beforeunload').prevented, true, resolution + ': unsaved answer');
    if (resolution === 'answered') panel.replaceChildren();
    else panel.remove();
    assert.equal(answer.isConnected, false);
    const leaving = c.dispatchWindow('beforeunload');
    assert.equal(leaving.prevented, false, resolution + ': removed original request');
    assert.equal(leaving.returnValue, undefined);
    assert.equal(
      answer.value,
      'The exact user response must be retained',
      'draft tracking does not erase the old response',
    );
  }
});

test('removed native text answers do not remain in document queries or leave protection behind', () => {
  const c = client(),
    panel = c.document.createElement('section'),
    answer = c.document.createElement('textarea');
  answer.id = 'native-answer';
  answer.value = 'Original response';
  panel.append(answer);
  c.page.append(panel);
  c.dispatch('input', answer);
  assert.equal(c.dispatchWindow('beforeunload').prevented, true);
  panel.replaceChildren(c.document.createElement('p'));
  assert.equal(c.document.getElementById('native-answer'), null);
  assert.equal(c.document.querySelectorAll('textarea').includes(answer), false);
  assert.equal(c.dispatchWindow('beforeunload').prevented, false);
});

test('an unconfirmed native answer stays protected when its present controls are disabled or hidden', () => {
  const c = client(),
    panel = c.document.createElement('section'),
    answer = c.document.createElement('input');
  answer.value = 'Keep my response until its actual result is confirmed';
  panel.append(answer);
  c.page.append(panel);
  c.dispatch('change', answer);
  answer.disabled = true;
  panel.hidden = true;
  assert.equal(answer.isConnected, true);
  const leaving = c.dispatchWindow('beforeunload');
  assert.equal(
    leaving.prevented,
    true,
    'a retained control is not discarded merely because submission is pending',
  );
  assert.equal(leaving.returnValue, '');
  assert.equal(answer.value, 'Keep my response until its actual result is confirmed');
  assert.equal(c.requests.length, 0, 'the draft guard never retries the answer');
});
