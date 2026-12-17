import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { hostConnectionHtml } from '../dist/review-host-connection-ui.js';

const id = '11111111-1111-4111-8111-111111111111';
const nextId = '22222222-2222-4222-8222-222222222222';
const tick = () => new Promise(setImmediate);
const status = (extra = {}) => ({
  allowSetup: true,
  allowLocalStart: false,
  localInstallation: { state: 'found', source: 'path', executable: '/fixture/codex' },
  localAttempt: null,
  enabled: false,
  allowCreate: false,
  endpoint: null,
  attempt: null,
  ...extra,
});
function client({
  locale = 'en',
  hash = 'feedback=issue-a&focus=build',
  pathname = '/tasks/change/connections',
  fixedTask = false,
  storage = new Map(),
  failWrite = false,
  failClipboard = false,
  ids = [id, nextId],
} = {}) {
  const nodes = new Map(),
    requests = [],
    urls = [],
    copied = [];
  const get = (id) => {
    if (id === 'wb-task-context') return fixedTask ? {} : null;
    if (!nodes.has(id))
      nodes.set(id, {
        value: '',
        checked: false,
        disabled: false,
        hidden: false,
        textContent: '',
        classList: { toggle() {} },
        focus() {
          this.focused = true;
        },
      });
    return nodes.get(id);
  };
  vm.runInNewContext(hostConnectionHtml(locale).match(/<script>([\s\S]*?)<\/script>/)[1], {
    document: { documentElement: { lang: locale }, getElementById: get },
    window: {},
    URL,
    URLSearchParams,
    location: {
      pathname,
      hash: '#token=fixture&' + hash,
      origin: 'http://127.0.0.1:4100',
    },
    history: {
      replaceState(_s, _t, url) {
        urls.push(url);
      },
    },
    crypto: { randomUUID: () => ids.shift() },
    navigator: {
      clipboard: {
        async writeText(text) {
          if (failClipboard) throw new Error('Clipboard denied');
          copied.push(text);
        },
      },
    },
    sessionStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem(key, value) {
        if (
          failWrite &&
          (key.startsWith('clinx-host-connection:') || key.startsWith('clinx-interface-reopen:'))
        )
          throw Error('Storage full');
        storage.set(key, value);
      },
      removeItem: (key) => storage.delete(key),
    },
    fetch: (path, options = {}) =>
      new Promise((resolve, reject) =>
        requests.push({
          path,
          method: options.method,
          headers: options.headers,
          body: options.body ? JSON.parse(options.body) : null,
          reject,
          respond(data, code = 200) {
            resolve({
              ok: code < 400,
              status: code,
              statusText: String(code),
              json: async () => data,
            });
          },
        }),
      ),
  });
  return { get, requests, storage, urls, copied };
}
async function boot(c, data = status()) {
  assert.equal(c.requests.length, 1);
  assert.equal(c.requests[0].method, 'GET');
  c.requests[0].respond(data);
  await tick();
}

test('connection setup preserves explicit proposal intent and work-item navigation without sending work', async () => {
  const c = client({ hash: 'purpose=work-items&focus=contract' });
  await boot(c);
  assert.equal(c.get('back').href, '/tasks/change/work#purpose=work-items&focus=contract');
  assert.equal(c.get('continue').href, c.get('back').href);
  assert.equal(c.requests.length, 1);
  assert.equal(c.requests[0].method, 'GET');
  const item = client({ hash: 'workItem=interface&workItemDigest=' + 'a'.repeat(64) });
  await boot(item);
  assert.match(item.get('back').href, /workItem=interface&workItemDigest=a{64}$/);
});

test('connection navigation preserves the exact investigation selection and removes its access token without starting work', async () => {
  const investigation = { id, digest: '7'.repeat(64) },
    query = new URLSearchParams({
      purpose: 'investigate',
      focus: 'discover',
      investigation: JSON.stringify(investigation),
    }),
    c = client({ hash: query.toString() });
  await boot(c, status({ enabled: true }));
  for (const link of ['back', 'continue']) {
    const restored = new URLSearchParams(c.get(link).href.split('#')[1]);
    assert.equal(restored.get('purpose'), 'investigate');
    assert.equal(restored.get('focus'), 'discover');
    assert.deepEqual(JSON.parse(restored.get('investigation')), investigation);
    assert.equal(restored.has('token'), false);
  }
  assert.equal(c.requests.length, 1);
  assert.equal(c.requests[0].method, 'GET');
});

test('opening connection setup only reads state and retains the original work selection without its token', async () => {
  const c = client();
  assert.equal(c.get('connect').disabled, true);
  assert.equal(c.get('locked').hidden, true);
  await boot(c);
  assert.equal(c.get('fields').disabled, false);
  assert.equal(c.get('create').checked, false);
  assert.equal(c.get('back').href, '/tasks/change/work#feedback=issue-a&focus=build');
  assert.equal(c.urls.at(-1), '/tasks/change/connections#feedback=issue-a&focus=build');
  assert.equal(c.requests.length, 1);
  const disabled = client();
  await boot(disabled, status({ allowSetup: false }));
  assert.equal(disabled.get('connection-form').hidden, true);
  assert.equal(disabled.get('locked').hidden, false);
  await disabled.get('connect').onclick();
  assert.equal(disabled.requests.length, 1);
});

test('connection setup preserves continuation context and always returns to the native original-work entry', async () => {
  const previous = JSON.stringify({
    id: '22222222-2222-4222-8222-222222222222',
    digest: 'a'.repeat(64),
  });
  for (const enabled of [false, true]) {
    const context = new URLSearchParams({
      previous,
      focus: 'build',
      scenario: 'checkout',
      feedback: 'issue-a',
    });
    const c = client({ hash: context.toString() });
    await boot(c, status({ enabled }));
    for (const id of ['back', 'continue']) {
      assert.ok(c.get(id).href.startsWith('/tasks/change/agent#'));
      const restored = new URLSearchParams(c.get(id).href.split('#')[1]);
      assert.equal(restored.get('previous'), previous);
      assert.equal(restored.get('scenario'), 'checkout');
      assert.equal(restored.get('feedback'), 'issue-a');
      assert.equal(restored.get('focus'), 'build');
      assert.equal(restored.has('token'), false);
    }
    assert.equal(c.requests.length, 1);
    assert.equal(c.requests[0].method, 'GET');
  }
  const repeated = client({ hash: 'previous=invalid&previous=still-invalid' });
  await boot(repeated);
  assert.deepEqual(
    new URLSearchParams(repeated.get('back').href.split('#')[1]).getAll('previous'),
    ['invalid', 'still-invalid'],
    'The destination validates raw repeated selections rather than silently choosing one',
  );
});

test('explicit connect retains identity before submission and returns to the same work after success', async () => {
  const c = client();
  await boot(c);
  c.get('socket').value = '/fixture/host.sock';
  c.get('create').checked = true;
  const connecting = c.get('connect').onclick(),
    request = c.requests.at(-1);
  assert.deepEqual(request.body, { id, socket: '/fixture/host.sock', allowCreate: true });
  assert.equal(JSON.parse(c.storage.get('clinx-host-connection:fixture')).id, id);
  assert.equal(c.get('connect').disabled, true);
  await c.get('connect').onclick();
  assert.equal(c.requests.length, 2);
  request.respond(
    status({
      enabled: true,
      allowCreate: true,
      endpoint: request.body.socket,
      attempt: { input: request.body, state: 'checked', finishedAt: '2026-01-01T00:00:00Z' },
    }),
  );
  await connecting;
  assert.equal(c.storage.has('clinx-host-connection:fixture'), false);
  assert.equal(c.get('continue').hidden, false);
  assert.equal(c.get('continue').href, c.get('back').href);
  assert.equal(c.get('fields').disabled, true);
  assert.equal(c.get('fields').hidden, true);
  assert.match(c.get('message').textContent, /Connection checked/);
});

test('lost connection response survives reload, reads status and never automatically repeats the check', async () => {
  const c = client();
  await boot(c);
  c.get('socket').value = '/fixture/host.sock';
  const work = c.get('connect').onclick();
  const submitted = c.requests.at(-1).body;
  c.requests.at(-1).reject(Error('Lost connection'));
  await work;
  assert.equal(c.get('pending').hidden, false);
  const reopened = client({ storage: c.storage });
  await boot(reopened, status({ attempt: { input: submitted, state: 'checking' } }));
  assert.equal(reopened.get('socket').value, '/fixture/host.sock');
  assert.equal(reopened.get('connect').disabled, true);
  assert.equal(reopened.requests.length, 1);
  const reading = reopened.get('refresh').onclick();
  assert.equal(reopened.requests.at(-1).method, 'GET');
  reopened.requests.at(-1).respond(
    status({
      enabled: true,
      endpoint: submitted.socket,
      attempt: { input: submitted, state: 'checked', finishedAt: '2026-01-01T00:00:00Z' },
    }),
  );
  await reading;
  assert.equal(reopened.get('pending').hidden, true);
  assert.equal(reopened.get('continue').hidden, false);
  assert.ok(reopened.requests.every((r) => r.method === 'GET'));
});

test('a failed handshake keeps editable input and literal error detail without claiming connection', async () => {
  const c = client();
  await boot(c);
  c.get('socket').value = '/fixture/host.sock';
  const work = c.get('connect').onclick();
  const input = c.requests.at(-1).body;
  c.requests
    .at(-1)
    .respond(
      status({ attempt: { input, state: 'failed', issue: '<script>literal error</script>' } }),
    );
  await work;
  assert.equal(c.get('continue').hidden, true);
  assert.equal(c.get('fields').disabled, false);
  assert.equal(c.get('socket').value, input.socket);
  assert.equal(c.get('issue').textContent, '<script>literal error</script>');
  assert.equal(c.get('pending').hidden, true);
});

test('recovery storage failure blocks a new check and existing-endpoint diagnostics cannot change its permissions', async () => {
  const c = client({ failWrite: true });
  await boot(c);
  c.get('socket').value = '/fixture/host.sock';
  await c.get('connect').onclick();
  assert.equal(c.requests.length, 1);
  assert.equal(c.get('recovery').hidden, false);
  const configured = client({ hash: 'operation=22222222-2222-4222-8222-222222222222' });
  await boot(
    configured,
    status({ allowSetup: false, enabled: true, endpoint: '/fixture/original.sock' }),
  );
  configured.get('socket').value = '/fixture/different.sock';
  configured.get('create').checked = true;
  const work = configured.get('connect').onclick();
  assert.equal(configured.requests.at(-1).body.socket, '/fixture/original.sock');
  assert.equal(configured.requests.at(-1).body.allowCreate, false);
  configured.requests.at(-1).respond(
    status({
      enabled: true,
      endpoint: '/fixture/original.sock',
      attempt: {
        input: configured.requests.at(-1).body,
        state: 'checked',
        finishedAt: '2026-01-01T00:00:00Z',
      },
    }),
  );
  await work;
  assert.equal(
    configured.get('continue').href,
    '/tasks/change/agent#operation=22222222-2222-4222-8222-222222222222',
  );
});

test('failed recheck preserves binding and original work but does not offer a false AI continue', async () => {
  const socket = '/fixture/original.sock';
  const c = client();
  await boot(
    c,
    status({
      allowSetup: false,
      enabled: true,
      allowCreate: false,
      endpoint: socket,
      attempt: {
        input: { id, socket, allowCreate: false },
        state: 'failed',
        issue: 'Cannot connect',
      },
    }),
  );
  assert.equal(c.get('continue').hidden, true);
  assert.match(c.get('state').textContent, /latest connection check failed/);
  assert.match(c.get('message').textContent, /latest connection check failed/);
  assert.equal(c.get('connect').disabled, false, 'same endpoint may be explicitly rechecked');
  assert.equal(c.get('back').href, '/tasks/change/work#feedback=issue-a&focus=build');
  const retry = c.get('connect').onclick();
  assert.equal(c.requests.at(-1).body.socket, socket);
  assert.equal(c.requests.at(-1).body.allowCreate, false);
  c.requests.at(-1).respond(
    status({
      enabled: true,
      endpoint: socket,
      attempt: {
        input: c.requests.at(-1).body,
        state: 'checked',
        finishedAt: '2026-10-25T08:00:00Z',
      },
    }),
  );
  await retry;
  assert.equal(c.get('continue').hidden, false);
  assert.match(c.get('state').textContent, /availability is checked on demand/);
  assert.equal(c.requests.length, 2, 'checking must not start an AI turn');
});

test('fixed-task review retains selected work on return while workspace setup returns to requirements', async () => {
  const fixed = client({ pathname: '/connections', fixedTask: true });
  await boot(fixed);
  assert.equal(fixed.get('back').href, '/work#feedback=issue-a&focus=build');
  assert.equal(fixed.get('continue').textContent, 'Continue the selected work');
  const workspace = client({ pathname: '/connections', hash: '' });
  await boot(workspace);
  assert.equal(workspace.get('back').href, '/');
  assert.equal(workspace.get('continue').textContent, 'Open requirements');
});

test('a missing endpoint explains how to recover while keeping the address editable', async () => {
  const c = client();
  await boot(c);
  c.get('socket').value = '/fixture/missing.sock';
  const work = c.get('connect').onclick(),
    input = c.requests.at(-1).body;
  c.requests
    .at(-1)
    .respond(
      status({ attempt: { input, state: 'failed', issue: 'ENOENT: no such file or directory' } }),
    );
  await work;
  assert.match(c.get('message').textContent, /not found.*current socket path/);
  assert.equal(c.get('fields').hidden, false);
  assert.equal(c.get('fields').disabled, false);
  assert.equal(c.get('socket').value, input.socket);
});

test('local Codex onboarding copies a bound command without starting a process or posting a request', async () => {
  const c = client();
  await boot(
    c,
    status({
      allowSetup: false,
      localLaunchCommand:
        "'/bin/node' '/installed/clinx.mjs' 'workbench' '--root' '/project with spaces' '--with-codex'",
    }),
  );
  assert.equal(c.get('local-connect').hidden, false);
  await c.get('copy-launch').onclick();
  assert.equal(c.copied.length, 1);
  assert.match(c.copied[0], /'\/project with spaces'/);
  assert.match(c.copied[0], /--locale en$/);
  assert.equal(c.requests.length, 1);
  assert.equal(c.requests[0].method, 'GET');
  assert.match(c.get('message').textContent, /another terminal/);
  const denied = client({ failClipboard: true });
  await boot(denied, status({ localLaunchCommand: 'bound command' }));
  await denied.get('copy-launch').onclick();
  assert.equal(denied.get('launch-details').open, true);
  assert.match(denied.get('message').textContent, /Select and copy/);
  assert.equal(denied.requests.length, 1);
});

test('stopped owned Codex is visible, offers explicit restart and never continues automatically', async () => {
  const c = client();
  await boot(
    c,
    status({
      enabled: true,
      localLaunchCommand: 'bound command',
      endpoint: '/owned/host.sock',
      localProcess: { state: 'stopped', issue: 'process exit' },
    }),
  );
  assert.equal(c.get('local-connect').hidden, false);
  assert.equal(c.get('continue').hidden, true);
  assert.equal(c.get('state').textContent, 'Codex connection stopped');
  assert.match(c.get('owned-lifecycle').textContent, /inspect native history/);
  assert.equal(c.requests.length, 1);
  const live = client();
  await boot(
    live,
    status({
      enabled: true,
      localLaunchCommand: 'bound command',
      endpoint: '/owned/host.sock',
      localProcess: { state: 'running', issue: null },
    }),
  );
  assert.equal(live.get('local-connect').hidden, true);
  assert.match(live.get('owned-lifecycle').textContent, /interrupt its work/);
  assert.equal(live.get('continue').hidden, false);
});

test('connection navigation retains previous investigation evidence including malformed selectors for rejection at the work entry', async () => {
  const investigation = { id, digest: '7'.repeat(64) };
  const previous = { operation: id, reportDigest: '8'.repeat(64) };
  for (const values of [
    [JSON.stringify(previous)],
    ['null'],
    ['false'],
    ['0'],
    [JSON.stringify(previous), JSON.stringify(previous)],
  ]) {
    const query = new URLSearchParams({
      purpose: 'investigate',
      focus: 'discover',
      investigation: JSON.stringify(investigation),
    });
    for (const value of values) query.append('investigationPrevious', value);
    const c = client({ hash: query.toString() });
    await boot(c, status({ enabled: true }));
    for (const url of [c.urls.at(-1), c.get('back').href, c.get('continue').href]) {
      const restored = new URLSearchParams(url.split('#')[1]);
      assert.deepEqual(restored.getAll('investigationPrevious'), values);
      assert.deepEqual(JSON.parse(restored.get('investigation')), investigation);
      assert.equal(restored.has('token'), false);
    }
    assert.equal(c.requests.length, 1);
    assert.equal(c.requests[0].method, 'GET');
  }
});

test('a missing or unobserved Codex command cannot be started and a later read can discover it', async () => {
  for (const installation of [
    { state: 'not-found', source: 'path', executable: null },
    { state: 'unsupported', source: null, executable: null },
    undefined,
    { state: 'found', source: 'path', executable: 'relative/codex' },
  ]) {
    const c = client({ locale: 'zh-CN', hash: 'delivery=prepare&focus=build' });
    await boot(c, status({ allowLocalStart: true, localInstallation: installation }));
    assert.equal(c.get('local-start').hidden, true);
    await c.get('local-start').onclick();
    assert.equal(c.requests.length, 1);
    assert.equal(c.get('manual-connection').open, false);
    if (installation?.state === 'not-found') {
      assert.equal(c.get('local-unavailable').hidden, false);
      assert.match(c.get('local-intro').textContent, /当前工作台的 PATH/);
      assert.doesNotMatch(c.get('local-title').textContent, /已安装|已找到/);
    }
    const reading = c.get('refresh').onclick();
    assert.equal(c.requests.at(-1).method, 'GET');
    c.requests.at(-1).respond(status({ allowLocalStart: true }));
    await reading;
    assert.equal(c.get('local-start').hidden, false);
    assert.equal(c.get('local-start').disabled, false);
    assert.equal(c.get('local-unavailable').hidden, true);
    assert.equal(c.get('local-executable').textContent, '/fixture/codex');
    assert.equal(c.get('continue').href, '/tasks/change/work#delivery=prepare&focus=build');
    assert.ok(c.requests.every((request) => request.method === 'GET'));
  }
  assert.match(hostConnectionHtml('en'), /href="https:\/\/developers\.openai\.com\/codex\/cli\/"/);
});

test('an unresolved original connection outranks a missing or newly found installation', async () => {
  const storage = new Map([
    ['clinx-host-connection:fixture', JSON.stringify({ kind: 'local', id })],
  ]);
  const c = client({ storage, hash: 'delivery=' + nextId });
  await boot(
    c,
    status({
      allowLocalStart: true,
      localInstallation: { state: 'not-found', source: 'path', executable: null },
    }),
  );
  assert.equal(c.get('local-unavailable').hidden, true);
  assert.equal(c.get('local-connect').hidden, true);
  assert.match(c.get('refresh').textContent, /original connection/);
  assert.equal(c.get('continue').hidden, true);
  const reading = c.get('refresh').onclick();
  c.requests.at(-1).respond(status({ allowLocalStart: true }));
  await reading;
  await c.get('local-start').onclick();
  assert.equal(c.requests.length, 2);
  assert.deepEqual(JSON.parse(storage.get('clinx-host-connection:fixture')), { kind: 'local', id });
  assert.equal(c.get('local-connect').hidden, true);
  assert.equal(c.get('continue').href, '/tasks/change/work#delivery=' + nextId);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('the authentication action checks the bound host and then returns to the same request without sending work', async () => {
  const c = client({ hash: 'delivery=prepare&focus=build' });
  const bound = status({
    enabled: true,
    endpoint: '/fixture/original.sock',
    authentication: { state: 'required', checkedAt: '2026-01-01T00:00:00Z' },
  });
  await boot(c, bound);
  assert.equal(c.get('connection-check').hidden, false);
  assert.equal(c.get('local-connect').hidden, true);
  assert.match(c.get('state').textContent, /authentication needs attention/);
  const checking = c.get('connection-check').onclick();
  const request = c.requests.at(-1);
  assert.equal(request.path, '/tasks/change/api/host-connection');
  assert.equal(request.body.socket, '/fixture/original.sock');
  request.respond({
    ...bound,
    authentication: { state: 'configured', checkedAt: '2026-01-01T00:00:01Z' },
    attempt: { input: request.body, state: 'checked', finishedAt: '2026-01-01T00:00:01Z' },
  });
  await checking;
  assert.equal(c.get('connection-check').hidden, true);
  assert.equal(c.get('continue').hidden, false);
  assert.equal(c.get('continue').href, '/tasks/change/work#delivery=prepare&focus=build');
  assert.equal(c.requests.filter((request) => request.method === 'POST').length, 1);
});

test('explicit local Codex connection retains intent and request identity without starting work', async () => {
  const selected = new URLSearchParams({
    focus: 'discover',
    scenario: 'checkout',
    workItem: 'interface',
    workItemDigest: 'a'.repeat(64),
    verification: 'check-a',
    feedback: 'issue-a',
  });
  const c = client({ hash: selected.toString() });
  await boot(c, status({ allowLocalStart: true, localLaunchCommand: 'fallback command' }));
  assert.equal(c.get('local-start').hidden, false);
  assert.equal(c.get('local-start').disabled, false);
  assert.equal(c.get('local-fallback').hidden, true);
  assert.equal(c.get('manual-connection').open, false);
  const work = c.get('local-start').onclick(),
    request = c.requests.at(-1);
  assert.equal(request.path, '/tasks/change/api/host-connection/local');
  assert.deepEqual(request.body, { id });
  assert.deepEqual(JSON.parse(c.storage.get('clinx-host-connection:fixture')), {
    kind: 'local',
    id,
  });
  assert.equal(c.get('local-start').disabled, true);
  assert.equal(c.get('connect').disabled, true);
  await c.get('local-start').onclick();
  await c.get('connect').onclick();
  assert.equal(c.requests.length, 2);
  request.respond(
    status({
      allowLocalStart: true,
      enabled: true,
      allowCreate: true,
      endpoint: '/fixture/local.sock',
      localProcess: { state: 'running' },
      localAttempt: {
        id,
        state: 'connected',
        startedAt: '2026-01-01T00:00:00Z',
        finishedAt: '2026-01-01T00:00:01Z',
      },
    }),
  );
  await work;
  assert.equal(c.storage.has('clinx-host-connection:fixture'), false);
  assert.equal(c.get('continue').hidden, false);
  assert.match(c.get('continue').href, /^\/tasks\/change\/work#/);
  assert.equal(c.get('continue').href, c.get('back').href);
  const restored = new URLSearchParams(c.get('continue').href.split('#')[1]);
  for (const [key, value] of selected) assert.equal(restored.get(key), value);
  assert.equal(restored.has('token'), false);
  assert.equal(c.get('local-start').hidden, true);
  assert.equal(c.get('local-connect').hidden, true);
  assert.match(c.get('message').textContent, /Codex is connected.*review the request/);
  assert.equal(c.requests.filter((request) => request.method === 'POST').length, 1);
});

test('a local connection requires its recovery identity to survive a storage readback', async () => {
  class DiscardedConnectionStorage extends Map {
    set(key, value) {
      return key === 'clinx-host-connection:fixture' ? this : super.set(key, value);
    }
  }
  const c = client({ storage: new DiscardedConnectionStorage() });
  await boot(c, status({ allowLocalStart: true }));
  await c.get('local-start').onclick();
  assert.equal(c.requests.length, 1);
  assert.equal(c.get('local-start').disabled, true);
  assert.match(c.get('message').textContent, /recovery could not be stored/);
});
test('lost local startup response is recovered by GET for the same identity with no replay', async () => {
  const c = client();
  await boot(c, status({ allowLocalStart: true }));
  const work = c.get('local-start').onclick();
  c.requests.at(-1).reject(Error('Lost response'));
  await work;
  assert.equal(c.get('pending').hidden, false);
  assert.equal(c.get('forget').hidden, true);
  await c.get('forget').onclick();
  await c.get('local-start').onclick();
  assert.equal(c.requests.length, 2);
  const reopened = client({ storage: c.storage });
  await boot(reopened, status({ allowLocalStart: true, localAttempt: { id, state: 'starting' } }));
  assert.equal(reopened.get('local-start').disabled, true);
  assert.equal(reopened.get('connect').disabled, true);
  const read = reopened.get('refresh').onclick();
  reopened.requests.at(-1).respond(
    status({
      allowLocalStart: true,
      enabled: true,
      endpoint: '/fixture/local.sock',
      localProcess: { state: 'running' },
      localAttempt: { id, state: 'connected' },
    }),
  );
  await read;
  assert.equal(reopened.get('pending').hidden, true);
  assert.equal(reopened.get('continue').hidden, false);
  assert.equal(reopened.storage.has('clinx-host-connection:fixture'), false);
  assert.ok(reopened.requests.every((request) => request.method === 'GET'));
});

test('pending startup acknowledgement retains its identity and blocks all other connection mutations', async () => {
  const c = client();
  await boot(c, status({ allowLocalStart: true }));
  const work = c.get('local-start').onclick();
  c.requests
    .at(-1)
    .respond(status({ allowLocalStart: true, localAttempt: { id, state: 'starting' } }), 202);
  await work;
  assert.equal(c.get('pending').hidden, false);
  assert.equal(c.get('local-start').disabled, true);
  assert.equal(c.get('connect').disabled, true);
  assert.equal(c.get('continue').hidden, true);
  assert.match(c.get('state').textContent, /Connecting local Codex/);
  await c.get('local-start').onclick();
  await c.get('connect').onclick();
  assert.equal(c.requests.length, 2);
  const otherTab = client();
  await boot(otherTab, status({ allowLocalStart: true, localAttempt: { id, state: 'starting' } }));
  await otherTab.get('local-start').onclick();
  await otherTab.get('connect').onclick();
  assert.equal(otherTab.requests.length, 1);
  assert.equal(otherTab.get('local-start').disabled, true);
});

test('a failed local connection permits only an explicit new attempt with a new identity', async () => {
  const c = client();
  await boot(c, status({ allowLocalStart: true }));
  const work = c.get('local-start').onclick();
  c.requests.at(-1).respond(
    status({
      allowLocalStart: true,
      localAttempt: { id, state: 'failed', issue: '<script>not installed</script>' },
    }),
  );
  await work;
  assert.equal(c.get('pending').hidden, true);
  assert.equal(c.get('continue').hidden, true);
  assert.equal(c.get('local-start').disabled, false);
  assert.equal(c.get('local-issue').textContent, '<script>not installed</script>');
  assert.equal(c.get('local-issue-details').hidden, false);
  assert.match(c.get('local-start').textContent, /Try connecting/);
  assert.equal(c.requests.length, 2);
  const retry = c.get('local-start').onclick();
  assert.deepEqual(c.requests.at(-1).body, { id: nextId });
  c.requests.at(-1).respond(
    status({
      allowLocalStart: true,
      localAttempt: { id: nextId, state: 'failed', issue: 'Still unavailable' },
    }),
  );
  await retry;
  assert.equal(c.requests.filter((request) => request.method === 'POST').length, 2);
});

test('local connection capability and recovery storage gate the POST while preserving command fallback', async () => {
  for (const extra of [
    { allowLocalStart: false },
    { allowLocalStart: true, enabled: true, endpoint: '/fixture/bound.sock' },
  ]) {
    const c = client();
    await boot(c, status({ localLaunchCommand: 'fallback command', ...extra }));
    assert.equal(c.get('local-start').hidden, true);
    await c.get('local-start').onclick();
    assert.equal(c.requests.length, 1);
  }
  const unavailable = client({ failWrite: true });
  await boot(unavailable, status({ allowLocalStart: true }));
  await unavailable.get('local-start').onclick();
  assert.equal(unavailable.requests.length, 1);
  assert.equal(unavailable.get('recovery').hidden, false);
  assert.equal(unavailable.get('local-start').disabled, true);
});

test('another attempt cannot settle local recovery but retained exact history can', async () => {
  const storage = new Map([
    ['clinx-host-connection:fixture', JSON.stringify({ kind: 'local', id })],
  ]);
  const c = client({ storage });
  await boot(
    c,
    status({
      allowLocalStart: true,
      localAttempt: { id: nextId, state: 'failed', issue: 'Other tab failed' },
    }),
  );
  assert.equal(c.get('pending').hidden, false);
  assert.equal(c.get('local-start').disabled, true);
  assert.equal(c.get('local-issue').textContent, '');
  const read = c.get('refresh').onclick();
  c.requests.at(-1).respond(
    status({
      allowLocalStart: true,
      localAttempt: { id: nextId, state: 'failed', issue: 'Other tab failed' },
      localAttempts: [
        { id, state: 'failed', issue: 'This connection failed' },
        { id: nextId, state: 'failed' },
      ],
    }),
  );
  await read;
  assert.equal(c.get('pending').hidden, true);
  assert.equal(c.get('local-issue').textContent, 'This connection failed');
  assert.equal(c.get('local-start').disabled, false);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('a stopped or uncleaned owned process keeps its binding and never starts a replacement', async () => {
  for (const processState of ['stopped', 'running']) {
    const c = client();
    await boot(
      c,
      status({
        allowLocalStart: true,
        enabled: false,
        endpoint: processState === 'stopped' ? '/fixture/local.sock' : null,
        localProcess: { state: processState, issue: 'Owned process requires attention' },
        localLaunchCommand: 'fallback command',
        localAttempt: { id, state: 'failed', issue: 'Restart the workbench explicitly' },
      }),
    );
    assert.equal(c.get('continue').hidden, true);
    assert.equal(c.get('local-start').hidden, true);
    assert.equal(c.get('connect').disabled, true);
    await c.get('local-start').onclick();
    await c.get('connect').onclick();
    assert.equal(c.requests.length, 1);
    if (processState === 'stopped') {
      assert.equal(c.get('state').textContent, 'Codex connection stopped');
      assert.equal(c.get('fields').hidden, true);
      assert.match(c.get('owned-lifecycle').textContent, /inspect native history/);
    } else {
      assert.match(c.get('state').textContent, /original connection needs attention/);
      assert.equal(c.get('local-connect').hidden, true);
    }
  }
});

test('a recovered successful start that has since stopped settles recovery without suggesting work can continue', async () => {
  const storage = new Map([
    ['clinx-host-connection:fixture', JSON.stringify({ kind: 'local', id })],
  ]);
  const c = client({ storage });
  await boot(
    c,
    status({
      allowLocalStart: true,
      enabled: false,
      endpoint: '/fixture/local.sock',
      localProcess: { state: 'stopped' },
      localAttempt: { id, state: 'connected' },
    }),
  );
  assert.equal(c.get('pending').hidden, true);
  assert.equal(c.storage.has('clinx-host-connection:fixture'), false);
  assert.equal(c.get('continue').hidden, true);
  assert.equal(c.get('local-start').hidden, true);
  assert.match(c.get('message').textContent, /Restart the workbench explicitly/);
  await c.get('local-start').onclick();
  await c.get('connect').onclick();
  assert.equal(c.requests.length, 1);
});

test('a manual connection check in another tab disables local startup until its state settles', async () => {
  const c = client();
  await boot(c, status({ allowLocalStart: true, attempt: { input: { id }, state: 'checking' } }));
  assert.equal(c.get('local-start').disabled, true);
  assert.equal(c.get('connect').disabled, true);
  await c.get('local-start').onclick();
  await c.get('connect').onclick();
  assert.equal(c.requests.length, 1);
  const read = c.get('refresh').onclick();
  c.requests.at(-1).respond(
    status({
      allowLocalStart: true,
      attempt: { input: { id }, state: 'failed', issue: 'No endpoint' },
    }),
  );
  await read;
  assert.equal(c.get('local-start').disabled, false);
  assert.equal(c.get('connect').disabled, false);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

const closedGateAttempts = () =>
  Array.from({ length: 32 }, (_, index) => ({
    id: '90000000-0000-4000-8000-' + String(index).padStart(12, '0'),
    state: 'failed',
    startedAt: '2026-01-01T00:00:00Z',
    finishedAt: '2026-01-01T00:00:01Z',
    issue: 'Unavailable',
  }));

test('an exact structured local refusal clears only its submitted identity and shows why no start occurred', async () => {
  const c = client();
  await boot(c, status({ allowLocalStart: true }));
  const work = c.get('local-start').onclick();
  c.requests.at(-1).respond(
    status({
      allowLocalStart: true,
      localStartLimitReached: true,
      localAttempts: closedGateAttempts(),
      localRefusal: {
        id,
        state: 'not-started',
        issue: 'Attempt limit reached; restart explicitly',
      },
    }),
  );
  await work;
  assert.equal(c.get('pending').hidden, true);
  assert.equal(c.storage.has('clinx-host-connection:fixture'), false);
  assert.equal(c.get('local-start').hidden, true);
  assert.match(c.get('message').textContent, /Codex was not started/);
  assert.match(c.get('local-issue').textContent, /Attempt limit reached/);
  await c.get('local-start').onclick();
  assert.equal(c.requests.length, 2);
});

test('a mismatched or malformed refusal is never accepted as proof the pending request did not start', async () => {
  for (const localRefusal of [
    { id: nextId, state: 'not-started', issue: 'Other request' },
    { id, state: 'failed', issue: 'Wrong marker' },
    { id, state: 'not-started' },
    { id, state: 'not-started', issue: 'Extra field', unchecked: true },
  ]) {
    const c = client();
    await boot(c, status({ allowLocalStart: true }));
    const work = c.get('local-start').onclick();
    c.requests.at(-1).respond(status({ allowLocalStart: true, localRefusal }));
    await work;
    assert.equal(c.get('pending').hidden, false);
    assert.equal(c.get('local-start').disabled, true);
    await c.get('local-start').onclick();
    assert.equal(c.requests.length, 2);
  }
});

test('a lost limit-refusal response recovers only from the closed lifetime gate and complete exact history', async () => {
  const c = client();
  await boot(c, status({ allowLocalStart: true }));
  const work = c.get('local-start').onclick();
  c.requests.at(-1).reject(Error('Lost refusal response'));
  await work;
  const reopened = client({ storage: c.storage });
  await boot(
    reopened,
    status({
      allowLocalStart: true,
      localStartLimitReached: true,
      localAttempts: closedGateAttempts(),
    }),
  );
  assert.equal(reopened.get('pending').hidden, true);
  assert.equal(reopened.storage.has('clinx-host-connection:fixture'), false);
  assert.equal(reopened.get('local-start').hidden, true);
  assert.match(
    reopened.get('message').textContent,
    /connection was not started.*restart it explicitly/,
  );
  await reopened.get('local-start').onclick();
  assert.equal(reopened.requests.length, 1);
});

test('incomplete cap histories and GET-only refusal markers never clear unknown startup recovery', async () => {
  const complete = closedGateAttempts();
  const duplicates = closedGateAttempts();
  duplicates[31] = duplicates[0];
  const malformed = closedGateAttempts();
  delete malformed[31].finishedAt;
  const live = closedGateAttempts();
  live[31] = { ...live[31], id, state: 'starting', finishedAt: null };
  for (const extra of [
    { localStartLimitReached: true, localAttempts: complete.slice(1) },
    { localStartLimitReached: false, localAttempts: complete },
    { localStartLimitReached: true, localAttempts: duplicates },
    { localStartLimitReached: true, localAttempts: malformed },
    { localStartLimitReached: true, localAttempts: live },
    { localRefusal: { id, state: 'not-started', issue: 'Not an exact POST receipt' } },
  ]) {
    const storage = new Map([
      ['clinx-host-connection:fixture', JSON.stringify({ kind: 'local', id })],
    ]);
    const c = client({ storage });
    await boot(c, status({ allowLocalStart: true, ...extra }));
    assert.equal(c.get('pending').hidden, false);
    await c.get('local-start').onclick();
    assert.equal(c.requests.length, 1);
  }
});

test('a refused competing start does not hide an earlier live startup in retained history', async () => {
  const c = client();
  await boot(c, status({ allowLocalStart: true }));
  const work = c.get('local-start').onclick();
  c.requests.at(-1).respond(
    status({
      allowLocalStart: true,
      localAttempt: { id, state: 'failed', issue: 'Another connection is starting' },
      localAttempts: [
        { id: nextId, state: 'starting' },
        { id, state: 'failed' },
      ],
    }),
  );
  await work;
  assert.equal(c.get('pending').hidden, true);
  assert.equal(c.get('local-start').disabled, true);
  assert.equal(c.get('connect').disabled, true);
  await c.get('local-start').onclick();
  await c.get('connect').onclick();
  assert.equal(c.requests.length, 2);
});

const interfaceToken = 'a'.repeat(64);
const interfaceUrl = `http://127.0.0.1:4200/#token=${interfaceToken}`;
const interfaceResponse = (extra = {}) => ({ id, url: interfaceUrl, taskId: null, ...extra });
const interfaceStorageKey = 'clinx-interface-reopen:fixture';

test('the advanced interface entry is collapsed and opens only a reviewed link in another tab', async () => {
  for (const locale of ['en', 'zh-CN']) {
    const html = hostConnectionHtml(locale);
    assert.match(html, /<details id="interface-details">/);
    assert.match(html, /id="interface-entry" target="_blank" rel="noopener" hidden/);
  }
  const html = hostConnectionHtml('zh-CN');
  assert.match(html, /工作台界面/);
  assert.match(html, /准备新的工作台入口/);
  assert.match(html, /不能恢复已退出的启动进程/);
  const c = client({ hash: `operation=${nextId}&purpose=investigate&focus=discover` });
  await boot(c);
  c.get('socket').value = '/fixture/unsaved.sock';
  c.get('create').checked = true;
  const oldNavigation = [...c.urls];
  assert.equal(c.requests.length, 1);
  assert.equal(c.get('interface-entry').hidden, true);
  const prepare = c.get('interface-reopen').onclick();
  const request = c.requests.at(-1);
  assert.equal(request.path, '/api/interface/reopen');
  assert.equal(request.method, 'POST');
  assert.equal(request.headers.Authorization, 'Bearer fixture');
  assert.deepEqual(request.body, { id });
  assert.deepEqual(JSON.parse(c.storage.get(interfaceStorageKey)), { id });
  await c.get('interface-reopen').onclick();
  assert.equal(c.requests.length, 2, 'Concurrent clicks do not submit another request');
  request.respond(interfaceResponse());
  await prepare;
  const entry = new URL(c.get('interface-entry').href);
  assert.equal(entry.origin, 'http://127.0.0.1:4200');
  assert.equal(entry.pathname, '/tasks/change/agent');
  assert.equal(
    entry.hash,
    `#token=${interfaceToken}&operation=${nextId}&purpose=investigate&focus=discover`,
  );
  assert.equal(c.get('interface-entry').hidden, false);
  assert.equal(c.get('interface-reopen').disabled, true);
  assert.equal(c.get('interface-reopen').textContent, 'Entry ready');
  assert.equal(c.get('socket').value, '/fixture/unsaved.sock');
  assert.equal(c.get('create').checked, true);
  assert.deepEqual(c.urls, oldNavigation, 'Preparing an interface never navigates the old page');
  assert.deepEqual(c.copied, []);
  assert.equal(JSON.stringify([...c.storage.values()]).includes(interfaceToken), false);
  await c.get('interface-reopen').onclick();
  assert.equal(c.requests.length, 2);
});

test('interface entry retains raw invalid and repeated work selectors for validation at the current task route', async () => {
  for (const hash of [
    'operation=invalid',
    `operation=${id}&operation=${nextId}`,
    `previous=${id}&purpose=requirement&focus=contract`,
  ]) {
    const c = client({ hash });
    await boot(c);
    const prepare = c.get('interface-reopen').onclick();
    c.requests.at(-1).respond(interfaceResponse());
    await prepare;
    assert.equal(
      c.get('interface-entry').href,
      `http://127.0.0.1:4200/tasks/change/agent#token=${interfaceToken}&${hash}`,
    );
  }
  const workspace = client({ pathname: '/connections', hash: `operation=${id}` });
  await boot(workspace);
  const prepare = workspace.get('interface-reopen').onclick();
  workspace.requests.at(-1).respond(interfaceResponse());
  await prepare;
  assert.equal(workspace.get('interface-entry').href, interfaceUrl);
});

test('a fixed-task interface checks authenticated task context before requesting its new entry', async () => {
  const c = client({
    locale: 'zh-CN',
    pathname: '/connections',
    fixedTask: true,
    hash: `operation=${nextId}`,
  });
  await boot(c);
  const prepare = c.get('interface-reopen').onclick();
  assert.equal(c.requests.at(-1).path, '/api/agreement');
  assert.equal(c.requests.at(-1).method, 'GET');
  assert.equal(c.requests.length, 2);
  c.requests.at(-1).respond({ task: { id: 'fixed-task' } });
  await tick();
  assert.equal(c.requests.at(-1).path, '/api/interface/reopen');
  c.requests.at(-1).respond(interfaceResponse({ taskId: 'fixed-task' }));
  await prepare;
  assert.equal(
    c.get('interface-entry').href,
    `http://127.0.0.1:4200/agent#token=${interfaceToken}&operation=${nextId}`,
  );
  assert.equal(c.get('interface-reopen').textContent, '入口已准备好');
  assert.equal(c.get('interface-reopen').disabled, true);
});

test('unavailable or changed fixed task scope never supplies a guessed destination', async () => {
  for (const task of [null, {}, { id: '../other' }]) {
    const c = client({ pathname: '/connections', fixedTask: true });
    await boot(c);
    const prepare = c.get('interface-reopen').onclick();
    c.requests.at(-1).respond({ task });
    await prepare;
    assert.equal(c.requests.length, 2);
    assert.equal(c.get('interface-entry').hidden, true);
    assert.deepEqual(JSON.parse(c.storage.get(interfaceStorageKey)), { id });
  }
  const c = client({ pathname: '/connections', fixedTask: true });
  await boot(c);
  const prepare = c.get('interface-reopen').onclick();
  c.requests.at(-1).respond({ task: { id: 'fixed-task' } });
  await tick();
  c.requests.at(-1).respond(interfaceResponse({ taskId: 'other-task' }));
  await prepare;
  assert.equal(c.get('interface-entry').hidden, true);
  const retry = c.get('interface-reopen').onclick();
  c.requests.at(-1).respond({ task: { id: 'other-task' } });
  await retry;
  assert.equal(c.requests.length, 4, 'Changed task context prevents a second POST');
});

test('unknown interface responses retain one identity across explicit retries and page reloads', async () => {
  const c = client();
  await boot(c);
  const prepare = c.get('interface-reopen').onclick();
  c.requests.at(-1).reject(Error('Lost response'));
  await prepare;
  assert.equal(c.get('interface-entry').hidden, true);
  assert.match(c.get('interface-message').textContent, /result is unconfirmed/);
  assert.equal(c.get('interface-reopen').textContent, 'Retry this workbench entry');
  assert.equal(c.get('interface-reopen').disabled, false);
  assert.deepEqual(JSON.parse(c.storage.get(interfaceStorageKey)), { id });
  const reopened = client({ storage: c.storage, ids: [nextId] });
  await boot(reopened);
  assert.equal(reopened.requests.length, 1, 'Restoration never resends automatically');
  const retry = reopened.get('interface-reopen').onclick();
  assert.deepEqual(reopened.requests.at(-1).body, { id });
  reopened.requests.at(-1).respond(interfaceResponse());
  await retry;
  assert.equal(reopened.get('interface-entry').hidden, false);
  assert.equal(reopened.requests.length, 2);
});

test('malformed interface receipts and nonlocal or credential-bearing URLs remain unknown', async () => {
  for (const data of [
    null,
    {},
    interfaceResponse({ id: nextId }),
    interfaceResponse({ taskId: 'change' }),
    interfaceResponse({ extra: true }),
    ...[
      `https://127.0.0.1:4200/#token=${interfaceToken}`,
      `http://localhost:4200/#token=${interfaceToken}`,
      `http://127.1:4200/#token=${interfaceToken}`,
      `http://2130706433:4200/#token=${interfaceToken}`,
      `http://example.test:4200/#token=${interfaceToken}`,
      `http://user@127.0.0.1:4200/#token=${interfaceToken}`,
      `http://user:password@127.0.0.1:4200/#token=${interfaceToken}`,
      `http://127.0.0.1:4200/?token=other#token=${interfaceToken}`,
      `http://127.0.0.1:4200/agent#token=${interfaceToken}`,
      `http://127.0.0.1:4200/#token=${interfaceToken}&token=${interfaceToken}`,
      `http://127.0.0.1:4200/#token=${interfaceToken}&operation=${id}`,
      'http://127.0.0.1:4200/#token=short',
      `http://127.0.0.1:4100/#token=${interfaceToken}`,
      `http://127.0.0.1:65536/#token=${interfaceToken}`,
      `http://127.0.0.1:4200/#token=${interfaceToken}\n`,
    ].map((url) => interfaceResponse({ url })),
  ]) {
    const c = client({ ids: [id, nextId] });
    await boot(c);
    const prepare = c.get('interface-reopen').onclick();
    c.requests.at(-1).respond(data);
    await prepare;
    assert.equal(c.get('interface-entry').hidden, true, JSON.stringify(data));
    assert.equal(c.get('interface-entry').href, undefined);
    assert.deepEqual(JSON.parse(c.storage.get(interfaceStorageKey)), { id });
    const retry = c.get('interface-reopen').onclick();
    assert.deepEqual(c.requests.at(-1).body, { id });
    c.requests.at(-1).respond(interfaceResponse());
    await retry;
    assert.equal(c.get('interface-entry').hidden, false);
    assert.equal(c.requests.length, 3);
  }
});

test('interface HTTP failures do not expose error credentials or replace the reserved ID', async () => {
  const c = client();
  await boot(c);
  const prepare = c.get('interface-reopen').onclick();
  c.requests.at(-1).respond({ error: interfaceUrl }, 503);
  await prepare;
  assert.equal(c.get('interface-entry').hidden, true);
  assert.equal(c.get('interface-message').textContent.includes(interfaceToken), false);
  const retry = c.get('interface-reopen').onclick();
  assert.deepEqual(c.requests.at(-1).body, { id });
  c.requests.at(-1).respond(interfaceResponse());
  await retry;
  assert.equal(c.get('interface-entry').hidden, false);
});

const interfaceLimitError = 'Interface opening limit reached; use an existing workbench entry';
const interfaceLimitReceipt = {
  error: interfaceLimitError,
  code: 'INTERFACE_OPEN_LIMIT',
  hint: 'Continue using an existing workbench entry.',
};

test('an exact interface limit refusal preserves the page and disables further retries', async () => {
  const c = client({ locale: 'zh-CN' });
  await boot(c);
  c.get('socket').value = '/fixture/unsaved.sock';
  c.get('create').checked = true;
  const oldNavigation = [...c.urls];
  const prepare = c.get('interface-reopen').onclick();
  c.requests.at(-1).respond(interfaceLimitReceipt, 400);
  await prepare;
  assert.equal(
    c.get('interface-message').textContent,
    '已达到新入口数量上限，请继续使用已打开的工作台。',
  );
  assert.equal(c.get('interface-reopen').disabled, true);
  assert.equal(c.get('interface-reopen').textContent, '新入口数量已达上限');
  assert.equal(c.get('interface-entry').hidden, true);
  assert.deepEqual(JSON.parse(c.storage.get(interfaceStorageKey)), { id });
  assert.equal(c.storage.get('clinx-review-token'), 'fixture');
  assert.equal(c.get('socket').value, '/fixture/unsaved.sock');
  assert.equal(c.get('create').checked, true);
  assert.deepEqual(c.urls, oldNavigation);
  assert.deepEqual(c.copied, []);
  await c.get('interface-reopen').onclick();
  assert.equal(c.requests.length, 2);
  const refresh = c.get('refresh').onclick();
  c.requests.at(-1).respond(status());
  await refresh;
  assert.equal(c.get('interface-reopen').disabled, true);
  await c.get('interface-reopen').onclick();
  assert.equal(c.requests.length, 3, 'Reading connection status never re-enables the limit retry');
});

test('similar limit errors and other response statuses remain unknown and retain the same retry ID', async () => {
  for (const [data, code] of [
    [{ ...interfaceLimitReceipt, error: 'Interface opening limit reached' }, 400],
    [{ ...interfaceLimitReceipt, error: interfaceLimitError + ' ' }, 400],
    [{ ...interfaceLimitReceipt, code: 'INTERFACE_OPEN_LIMIT_OTHER' }, 400],
    [{ ...interfaceLimitReceipt, code: 'interface_open_limit' }, 400],
    [{ error: interfaceLimitError }, 400],
    [interfaceLimitReceipt, 503],
    [interfaceLimitReceipt, 200],
    [{ error: 'Other interface failure' }, 400],
  ]) {
    const c = client();
    await boot(c);
    const prepare = c.get('interface-reopen').onclick();
    c.requests.at(-1).respond(data, code);
    await prepare;
    assert.match(c.get('interface-message').textContent, /result is unconfirmed/);
    assert.equal(c.get('interface-reopen').disabled, false);
    assert.equal(c.get('interface-entry').hidden, true);
    assert.deepEqual(JSON.parse(c.storage.get(interfaceStorageKey)), { id });
    const retry = c.get('interface-reopen').onclick();
    assert.deepEqual(c.requests.at(-1).body, { id });
    c.requests.at(-1).respond(interfaceResponse());
    await retry;
    assert.equal(c.get('interface-entry').hidden, false);
  }
});

test('interface recovery storage failures and invalid records prevent new requests', async () => {
  for (const options of [
    { failWrite: true },
    { storage: new Map([[interfaceStorageKey, '{invalid']]) },
    { storage: new Map([[interfaceStorageKey, JSON.stringify({ id: 'invalid' })]]) },
    { storage: new Map([[interfaceStorageKey, JSON.stringify({ id, url: interfaceUrl })]]) },
  ]) {
    const c = client(options);
    await boot(c);
    await c.get('interface-reopen').onclick();
    assert.equal(c.requests.length, 1);
    assert.equal(c.get('interface-entry').hidden, true);
    assert.equal(c.get('interface-reopen').disabled, true);
  }
});

test('connection settings retain the exact selected feedback version on return and reload', async () => {
  const selection = { sequence: 2, digest: 'a'.repeat(64) },
    query = new URLSearchParams({
      feedback: 'issue-a',
      feedbackSelection: JSON.stringify(selection),
      focus: 'build',
    }),
    c = client({ hash: query.toString() });
  await tick();
  for (const route of [c.get('back').href, c.get('continue').href, c.urls.at(-1)]) {
    const restored = new URLSearchParams(route.split('#')[1]);
    assert.equal(restored.get('feedback'), 'issue-a');
    assert.deepEqual(JSON.parse(restored.get('feedbackSelection')), selection);
  }
  assert.ok(c.requests.every((r) => !r.method || r.method === 'GET'));
});

test('connection routes retain complete delivery, inquiry and repair intent for destination validation', async () => {
  const continuation = {
    delivery: id,
    requestDigest: 'b'.repeat(64),
    operation: nextId,
    digest: 'c'.repeat(64),
  };
  for (const hash of [
    'delivery=prepare&focus=build',
    'delivery=prepare&focus=build&deliveryContinuation=' +
      encodeURIComponent(JSON.stringify(continuation)),
    'delivery=' + id,
    'repair=' + id,
    'inquiry=' + id,
    'delivery=prepare&deliveryContinuation=&deliveryContinuation=%7B%7D&unexpected=retained',
    'repair=&repair=invalid&inquiry=invalid&focus=&focus=bad',
  ]) {
    const c = client({ hash: hash + '&token=discarded' });
    await boot(c, status({ enabled: true, endpoint: '/fixture/host.sock' }));
    const expected = [...new URLSearchParams(hash)];
    for (const href of [c.get('back').href, c.get('continue').href, c.urls.at(-1)]) {
      const query = new URLSearchParams(href.split('#')[1]);
      assert.deepEqual([...query], expected);
      assert.equal(query.has('token'), false);
    }
    assert.equal(c.requests.length, 1);
    const restored = client({ hash: c.urls.at(-1).split('#')[1] });
    await boot(restored);
    assert.deepEqual([...new URLSearchParams(restored.get('back').href.split('#')[1])], expected);
    const prepare = c.get('interface-reopen').onclick();
    c.requests.at(-1).respond(interfaceResponse());
    await prepare;
    const entry = new URL(c.get('interface-entry').href);
    const query = new URLSearchParams(entry.hash.slice(1));
    assert.equal(entry.pathname, '/tasks/change/agent');
    assert.deepEqual(query.getAll('token'), [interfaceToken]);
    query.delete('token');
    assert.deepEqual([...query], expected);
    assert.deepEqual(
      c.requests.map(({ path, method }) => [path, method]),
      [
        ['/tasks/change/api/host-connection', 'GET'],
        ['/api/interface/reopen', 'POST'],
      ],
      'Opening an interface never sends an AI request',
    );
  }
});

test('authentication is distinct from connection status and missing observations keep existing endpoints usable', async () => {
  for (const locale of ['en', 'zh-CN']) {
    for (const [state, english, chinese] of [
      ['configured', 'Host authentication is configured.', '宿主认证已配置。'],
      [
        'not-required',
        'This provider does not require OpenAI sign-in.',
        '当前服务提供方无需 OpenAI 登录。',
      ],
      [
        'required',
        'The host did not report an available account. Check authentication settings in the host, then check this connection again.',
        '宿主未报告可用账户，请在宿主检查认证设置后重新检查。',
      ],
      [
        'unknown',
        'Authentication has not been confirmed. Check this connection to read its current status.',
        '认证状态尚不能确认，可检查当前连接读取状态。',
      ],
      [
        undefined,
        'Authentication has not been confirmed. Check this connection to read its current status.',
        '认证状态尚不能确认，可检查当前连接读取状态。',
      ],
    ]) {
      const c = client({ locale });
      await boot(
        c,
        status({
          enabled: true,
          endpoint: '/fixture/host.sock',
          ...(state ? { authentication: { state, checkedAt: null } } : {}),
        }),
      );
      assert.equal(c.get('authentication').textContent, locale === 'en' ? english : chinese);
      assert.equal(c.get('continue').hidden, false);
      assert.equal(c.get('connect').disabled, false);
      assert.equal(c.get('endpoint').textContent, '/fixture/host.sock');
      assert.equal(
        c.get('continue').textContent,
        state === 'required'
          ? locale === 'en'
            ? 'Return to current requirement'
            : '返回当前需求'
          : locale === 'en'
            ? 'Continue the selected work'
            : '继续刚才的工作',
      );
      if (state === 'required')
        assert.equal(c.get('message').textContent, c.get('authentication').textContent);
      assert.equal(c.requests.length, 1);
      assert.equal(c.requests[0].method, 'GET');
    }
  }
});

test('explicit connection checks without a reported account direct users to review host authentication without starting login or work', async () => {
  for (const local of [false, true]) {
    const c = client();
    await boot(c, status({ allowLocalStart: local }));
    c.get('socket').value = '/fixture/host.sock';
    const checking = c.get(local ? 'local-start' : 'connect').onclick();
    const request = c.requests.at(-1);
    request.respond(
      status({
        enabled: true,
        endpoint: '/fixture/host.sock',
        authentication: { state: 'required', checkedAt: '2026-10-30T00:00:00Z' },
        ...(local
          ? { localAttempt: { id, state: 'connected' } }
          : {
              attempt: {
                input: request.body,
                state: 'checked',
                finishedAt: '2026-10-30T00:00:00Z',
              },
            }),
      }),
    );
    await checking;
    assert.match(
      c.get('message').textContent,
      /The host did not report an available account\. Check authentication settings in the host/,
    );
    assert.equal(c.get('continue').textContent, 'Return to current requirement');
    assert.equal(c.get('continue').href, c.get('back').href);
    assert.equal(c.get('continue').hidden, false);
    assert.equal(c.requests.length, 2);
    assert.ok(c.requests.every(({ path }) => path.startsWith('/tasks/change/api/host-connection')));
  }
});
