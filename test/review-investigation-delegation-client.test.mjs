import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {
  investigationDelegationHtml,
  investigationDelegationScript,
} from '../dist/review-investigation-delegation-ui.js';

const operation = '11111111-1111-4111-8111-111111111111';
const delegation = '22222222-2222-4222-8222-222222222222';
const successor = '33333333-3333-4333-8333-333333333333';
const digest = 'a'.repeat(64);
const base = '/tasks/change';
const tick = () => new Promise(setImmediate);
const report = (extra = {}) => ({
  taskId: 'change',
  operation,
  reportDigest: digest,
  current: 'current',
  delegationEnabled: true,
  report: { findings: [{ questionIndex: 0, classification: 'follow-up', citations: [] }] },
  citations: [],
  ...extra,
});
const view = (extra = {}) => ({
  id: delegation,
  taskId: 'change',
  origin: { operation, reportDigest: digest },
  state: 'planning',
  activeOperation: successor,
  activeOperationRequestReady: true,
  latestReport: null,
  cycles: 1,
  reads: 0,
  bytes: 0,
  stopReasons: [],
  message: 'Original coordinator detail <literal>',
  ownerPresent: true,
  ...extra,
});
const recoveryKey =
  'clinx-investigation-delegation:fixture-token:' + base + ':' + operation + ':' + digest;
const pending = () => ({ version: 1, id: delegation, origin: { operation, reportDigest: digest } });

function client({ storage = new Map(), locale = 'en', token = 'fixture-token' } = {}) {
  const elements = new Map(),
    requests = [],
    timers = new Map(),
    followBindings = [];
  let timerId = 0;
  class Element {
    children = [];
    hidden = false;
    disabled = false;
    textContent = '';
    attributes = new Map();
    classList = { toggle() {} };
    append(...children) {
      this.children.push(...children);
    }
    replaceChildren(...children) {
      this.children = children;
    }
    removeAttribute(key) {
      this.attributes.delete(key);
      if (key === 'href') delete this.href;
    }
    scrollIntoView() {
      this.scrolled = true;
    }
    focus() {
      this.focused = true;
    }
    set innerHTML(_value) {
      throw new Error('Delegation output must be literal text');
    }
  }
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const context = vm.createContext({
    $: get,
    say: (en, zh) => (locale === 'zh-CN' ? zh : en),
    loaded: null,
    base,
    token,
    operation,
    readFailed: false,
    sha: (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value),
    validOperation: (value) =>
      typeof value === 'string' &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value),
    canonical: (value) => JSON.stringify(value),
    document: { createElement: () => new Element(), querySelector: () => get('business-value') },
    URLSearchParams,
    encodeURIComponent,
    crypto: { randomUUID: () => delegation },
    beginInvestigationReportFollow: (id, origin) =>
      followBindings.push({ id, origin: JSON.parse(JSON.stringify(origin)) }),
    sessionStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
    api: (path, options = {}) =>
      new Promise((resolve, reject) => {
        requests.push({
          path,
          method: options.method ?? 'GET',
          body: options.body ? JSON.parse(options.body) : undefined,
          recoveryAtRequest: storage.get(recoveryKey),
          respond: resolve,
          reject,
        });
      }),
    setTimeout: (fn) => {
      timers.set(++timerId, fn);
      return timerId;
    },
    clearTimeout: (id) => timers.delete(id),
  });
  vm.runInContext(investigationDelegationScript, context);
  return {
    get,
    requests,
    storage,
    timers,
    followBindings,
    run: (code) => vm.runInContext(code, context),
    render(data = report()) {
      context.loaded = data;
      vm.runInContext('renderInvestigationDelegation(loaded)', context);
    },
  };
}
async function available(c) {
  c.render();
  assert.equal(c.requests.length, 1);
  c.requests[0].respond({ available: true, current: null, note: '' });
  await tick();
}
const starts = (c) =>
  c.requests.filter((request) => request.method === 'POST' && !request.path.endsWith('/stop'));

test('the delegation is one explicit action, with read-only limits and optional details', () => {
  for (const locale of ['en', 'zh-CN']) {
    const html = investigationDelegationHtml(locale);
    assert.match(html, /id="investigation-delegation" hidden/);
    assert.match(html, /<details><summary>/);
    assert.doesNotMatch(html, /<input|<select|<textarea|<details open/);
    assert.equal((html.match(/id="investigation-delegation-start"/g) ?? []).length, 1);
    assert.match(
      html,
      locale === 'en'
        ? /2 investigation cycles, 4 native turns, 16 read attempts, 2 MiB of captured content and a 15-minute scheduling window/
        : /2 个查证周期、4 个原生回合、16 次读取尝试、2 MiB 捕获内容，调度窗口为 15 分钟/,
    );
  }
});

test('rendering checks availability once per exact report and does not start work', async () => {
  const c = client();
  await available(c);
  assert.equal(c.get('investigation-delegation').hidden, false);
  assert.equal(c.get('investigation-delegation-start').disabled, false);
  assert.equal(c.requests[0].method, 'GET');
  assert.match(c.requests[0].path, /^\/api\/investigation-delegations\?operation=/);
  c.render();
  c.render({ ...report(), report: { ...report().report } });
  assert.equal(c.requests.length, 1);
  assert.equal(starts(c).length, 0);
  c.render(report({ current: 'changed' }));
  assert.equal(c.get('investigation-delegation-start').disabled, true);
  c.run('readFailed=true');
  c.render();
  assert.equal(c.get('investigation-delegation-start').disabled, true);
  assert.equal(c.requests.length, 1);
});

test('missing or disabled delegation capability leaves old reports unchanged and makes no hidden request', async () => {
  for (const delegationEnabled of [undefined, false]) {
    const c = client();
    const data = report();
    if (delegationEnabled === undefined) delete data.delegationEnabled;
    else data.delegationEnabled = delegationEnabled;
    c.render(data);
    assert.equal(c.get('investigation-delegation').hidden, true);
    assert.equal(c.requests.length, 0);
    await c.get('investigation-delegation-start').onclick();
    await c.get('investigation-delegation-refresh').onclick();
    await c.get('investigation-delegation-stop').onclick();
    assert.equal(c.requests.length, 0);
  }
  const c = client();
  c.render();
  const oldRead = c.requests[0];
  c.render(report({ delegationEnabled: false }));
  oldRead.respond({ available: false, current: view(), note: '' });
  await tick();
  assert.equal(c.get('investigation-delegation').hidden, true);
  assert.equal(c.timers.size, 0);
  assert.equal(c.requests.length, 1);
  c.render();
  assert.equal(c.requests.length, 2, 'reenabling explicitly rereads the exact report');
});

test('starting reserves recovery first and sends one exact request without changing business inputs', async () => {
  const c = client();
  await available(c);
  c.get('business-value').value = '0';
  const starting = c.get('investigation-delegation-start').onclick();
  assert.equal(starts(c).length, 1);
  assert.deepEqual(c.followBindings, [
    { id: delegation, origin: { operation, reportDigest: digest } },
  ]);
  const request = c.requests.at(-1);
  assert.deepEqual(request.body, {
    id: delegation,
    operation,
    expectedReportDigest: digest,
  });
  assert.deepEqual(JSON.parse(request.recoveryAtRequest), pending());
  assert.ok(!request.recoveryAtRequest.includes('fixture-token'));
  await c.get('investigation-delegation-start').onclick();
  assert.equal(starts(c).length, 1);
  request.respond(view());
  await starting;
  assert.equal(c.get('investigation-delegation-start').hidden, true);
  assert.equal(c.get('business-value').value, '0');
  assert.equal(c.get('investigation-delegation-work').href, base + '/agent#operation=' + successor);
  assert.equal(
    c.get('investigation-delegation-status').textContent,
    'Preparing the investigation plan',
  );
  assert.equal(c.get('investigation-delegation-detail').textContent, view().message);
  assert.equal(c.timers.size, 1);
  assert.match(
    c.get('investigation-delegation-counts').textContent,
    /Investigation cycles: 1 \/ 2/,
  );
});

test('an unconfirmed start is recovered by GET under the retained ID and is never resubmitted', async () => {
  const c = client();
  await available(c);
  const starting = c.get('investigation-delegation-start').onclick();
  c.requests.at(-1).reject(new Error('Lost response'));
  await starting;
  assert.equal(c.timers.size, 0);
  assert.equal(c.get('investigation-delegation-history').hidden, false);
  await c.get('investigation-delegation-start').onclick();
  assert.equal(starts(c).length, 1);
  const recovering = c.get('investigation-delegation-refresh').onclick();
  assert.equal(c.requests.at(-1).method, 'GET');
  assert.equal(c.requests.at(-1).path, '/api/investigation-delegations/' + delegation);
  c.requests.at(-1).respond(view({ state: 'reading' }));
  await recovering;
  assert.equal(starts(c).length, 1);
  const reopened = client({ storage: c.storage });
  reopened.render();
  assert.equal(reopened.requests[0].path, '/api/investigation-delegations/' + delegation);
  assert.equal(reopened.requests[0].method, 'GET');
  reopened.requests[0].respond(view({ state: 'unknown', ownerPresent: false }));
  await tick();
  assert.equal(starts(reopened).length, 0);
  assert.equal(reopened.timers.size, 0);
  assert.equal(reopened.get('investigation-delegation-absent').hidden, false);
});

test('availability can show an existing canonical delegation; subsequent polling reads its exact ID', async () => {
  const c = client();
  c.render();
  c.requests[0].respond({ available: false, current: view({ state: 'reading' }), note: '' });
  await tick();
  assert.equal(c.get('investigation-delegation-start').hidden, true);
  const timer = [...c.timers.values()][0];
  timer();
  assert.equal(c.requests.at(-1).path, '/api/investigation-delegations/' + delegation);
  c.requests.at(-1).respond(
    view({
      state: 'completed',
      latestReport: { operation: successor, reportDigest: 'b'.repeat(64) },
    }),
  );
  await tick();
  assert.equal(c.timers.size, 0);
  assert.equal(
    c.get('investigation-delegation-results').href,
    base + '/investigation#operation=' + successor + '&follow=1',
  );
  assert.equal(starts(c).length, 0);
});

test('a latest-report page binds the existing delegation origin and keeps polling after its report advances', async () => {
  const currentReport = { operation: successor, reportDigest: 'b'.repeat(64) };
  const nextReport = {
    operation: '44444444-4444-4444-8444-444444444444',
    reportDigest: 'c'.repeat(64),
  };
  const c = client();
  c.render(report(currentReport));
  c.requests[0].respond({
    available: false,
    current: view({ state: 'investigating', latestReport: currentReport }),
    note: '',
  });
  await tick();
  assert.equal(c.get('investigation-delegation-history').hidden, true);
  assert.equal(c.get('investigation-delegation-start').hidden, true);
  assert.equal(
    c.get('investigation-delegation-results').href,
    base + '/investigation#operation=' + successor + '&follow=1',
  );
  const timer = [...c.timers.values()][0];
  timer();
  assert.equal(c.requests.at(-1).path, '/api/investigation-delegations/' + delegation);
  c.requests.at(-1).respond(view({ state: 'reading', latestReport: nextReport, cycles: 2 }));
  await tick();
  assert.equal(c.get('investigation-delegation-history').hidden, true);
  assert.equal(
    c.get('investigation-delegation-results').href,
    base + '/investigation#operation=' + nextReport.operation + '&follow=1',
  );
  assert.equal(c.timers.size, 1);
  const stop = c.get('investigation-delegation-stop').onclick();
  c.requests.at(-1).respond(view({ state: 'stopped', latestReport: nextReport, cycles: 2 }));
  await stop;
  assert.equal(c.get('investigation-delegation-history').hidden, true);
  assert.equal(c.get('investigation-delegation-stop').hidden, true);
  assert.equal(starts(c).length, 0);
});

test('a final report binds its producer and refuses a later read with another delegation identity', async () => {
  const finalReport = { operation: successor, reportDigest: 'b'.repeat(64) };
  const c = client();
  c.render(report(finalReport));
  c.requests[0].respond({
    available: false,
    current: view({
      state: 'investigating',
      latestReport: finalReport,
      activeOperation: null,
      activeOperationRequestReady: false,
      cycles: 2,
      reads: 4,
      bytes: 256,
    }),
    note: 'Finishing the producing investigation',
  });
  await tick();
  [...c.timers.values()][0]();
  assert.equal(c.requests[1].path, '/api/investigation-delegations/' + delegation);
  c.requests[1].respond(
    view({
      id: '55555555-5555-4555-8555-555555555555',
      state: 'completed',
      latestReport: finalReport,
      cycles: 2,
      reads: 4,
      bytes: 256,
    }),
  );
  await tick();
  assert.equal(c.get('investigation-delegation-history').hidden, false);
  assert.equal(c.get('investigation-delegation-start').hidden, true);
  assert.equal(c.get('investigation-delegation-start').disabled, true);
  assert.equal(c.run('investigationDelegationView.id'), delegation);
  assert.equal(
    c.run('investigationDelegationView.state'),
    'investigating',
    'A different producer cannot supply this investigation’s completion',
  );
  assert.equal(c.timers.size, 0);
  assert.doesNotMatch(c.get('investigation-delegation-results').href, /follow=/);
  assert.equal(starts(c).length, 0);
});

test('availability rejects cross-task and unrelated reports and bound reads reject changed origins', async () => {
  const selected = { operation: successor, reportDigest: 'b'.repeat(64) };
  for (const current of [
    view(),
    view({ latestReport: { operation: successor, reportDigest: digest } }),
    view({ latestReport: selected, taskId: 'another-task' }),
  ]) {
    const c = client();
    c.render(report(selected));
    c.requests[0].respond({ available: false, current, note: '' });
    await tick();
    assert.equal(c.get('investigation-delegation-history').hidden, false);
    assert.equal(c.get('investigation-delegation-work').hidden, true);
    assert.equal(c.timers.size, 0);
  }
  const c = client();
  c.render(report(selected));
  c.requests[0].respond({ available: false, current: view({ latestReport: selected }), note: '' });
  await tick();
  [...c.timers.values()][0]();
  c.requests.at(-1).respond(view({ origin: selected, latestReport: selected }));
  await tick();
  assert.equal(c.get('investigation-delegation-history').hidden, false);
  assert.equal(c.timers.size, 0);
  assert.equal(starts(c).length, 0);
});

test('a failed automatic read keeps the prior record as historical and stops polling', async () => {
  const c = client({ storage: new Map([[recoveryKey, JSON.stringify(pending())]]) });
  c.render();
  c.requests[0].respond(view({ state: 'waiting' }));
  await tick();
  const timer = [...c.timers.values()][0];
  timer();
  c.requests.at(-1).reject(new Error('Busy or offline'));
  await tick();
  assert.equal(c.timers.size, 0);
  assert.equal(c.get('investigation-delegation-history').hidden, false);
  assert.equal(c.get('investigation-delegation-work').href, base + '/agent#operation=' + successor);
  assert.equal(c.get('investigation-delegation-stop').disabled, true);
  const read = c.get('investigation-delegation-refresh').onclick();
  c.requests.at(-1).respond(view({ state: 'waiting' }));
  await read;
  assert.equal(c.get('investigation-delegation-history').hidden, true);
  assert.equal(c.timers.size, 1);
  assert.equal(starts(c).length, 0);
});

test('only an explicit stop action posts and an unconfirmed stop is resolved by reading', async () => {
  const c = client({ storage: new Map([[recoveryKey, JSON.stringify(pending())]]) });
  c.render();
  c.requests[0].respond(view());
  await tick();
  assert.equal(c.requests.filter((request) => request.method === 'POST').length, 0);
  const stopping = c.get('investigation-delegation-stop').onclick();
  const request = c.requests.at(-1);
  assert.equal(request.path, '/api/investigation-delegations/' + delegation + '/stop');
  assert.equal(request.method, 'POST');
  assert.deepEqual(request.body, {});
  request.reject(new Error('Lost stop receipt'));
  await stopping;
  assert.equal(c.get('investigation-delegation-stop').disabled, true);
  const recovering = c.get('investigation-delegation-refresh').onclick();
  assert.equal(c.requests.at(-1).method, 'GET');
  c.requests
    .at(-1)
    .respond(view({ state: 'stopped', activeOperation: null, activeOperationRequestReady: false }));
  await recovering;
  assert.equal(c.get('investigation-delegation-stop').hidden, true);
  assert.equal(c.get('investigation-delegation-work').hidden, true);
  assert.equal(c.requests.filter((item) => item.path.endsWith('/stop')).length, 1);
});

test('unavailable, invalid and silently failing storage prevent a start without losing existing recovery', async () => {
  for (const kind of ['read', 'write', 'silent', 'invalid']) {
    const storage = new Map();
    if (kind === 'invalid') storage.set(recoveryKey, JSON.stringify({ ...pending(), id: 'bad' }));
    const c = client({ storage });
    if (kind === 'read') c.run('sessionStorage.getItem=()=>{throw Error("unavailable")}');
    c.render();
    if (!['read', 'invalid'].includes(kind)) {
      c.requests[0].respond({ available: true, current: null, note: '' });
      await tick();
      if (kind === 'write') c.run('sessionStorage.setItem=()=>{throw Error("unavailable")}');
      else c.run('sessionStorage.setItem=()=>{}');
      await c.get('investigation-delegation-start').onclick();
    }
    assert.equal(starts(c).length, 0, kind);
    assert.equal(c.get('investigation-delegation-start').disabled, true, kind);
    if (kind === 'invalid') assert.match(storage.get(recoveryKey), /bad/);
  }
});

test('malformed or mismatched start receipts stay unconfirmed and cannot make unsafe links', async () => {
  const mutations = [
    { id: successor },
    { taskId: 'another-task' },
    { origin: { operation: successor, reportDigest: digest } },
    {
      origin: { operation: successor, reportDigest: 'b'.repeat(64) },
      latestReport: { operation, reportDigest: digest },
    },
    { origin: { operation, reportDigest: 'b'.repeat(64) } },
    { activeOperation: 'https://external.invalid/' },
    { latestReport: { operation: successor, reportDigest: 'bad' } },
    { state: 'accepted' },
    { cycles: 3 },
    { reads: 17 },
    { bytes: 2097153 },
    { stopReasons: ['x'.repeat(4097)] },
    { ownerPresent: 'true' },
  ];
  for (const mutation of mutations) {
    const c = client();
    await available(c);
    const starting = c.get('investigation-delegation-start').onclick();
    c.requests.at(-1).respond(view(mutation));
    await starting;
    assert.equal(c.get('investigation-delegation-history').hidden, false, JSON.stringify(mutation));
    assert.equal(c.get('investigation-delegation-work').hidden, true);
    assert.equal(c.timers.size, 0);
    assert.equal(starts(c).length, 1);
    assert.deepEqual(JSON.parse(c.storage.get(recoveryKey)), pending());
  }
});

test('stale availability, start and read responses cannot replace another report or trigger more work', async () => {
  const next = report({ operation: successor, reportDigest: 'b'.repeat(64) });
  const first = client();
  first.render();
  first.render(next);
  first.requests[0].respond({ available: true, current: view(), note: 'Stale report' });
  await tick();
  assert.notEqual(first.get('investigation-delegation-status').textContent, 'Stale report');
  first.requests[1].respond({ available: false, current: null, note: 'Latest report' });
  await tick();
  assert.equal(first.get('investigation-delegation-detail').textContent, 'Latest report');

  const second = client();
  await available(second);
  const starting = second.get('investigation-delegation-start').onclick();
  const oldStart = second.requests.at(-1);
  second.render(next);
  oldStart.respond(view());
  await starting;
  assert.equal(second.timers.size, 0);
  assert.equal(second.get('investigation-delegation-work').hidden, true);
  assert.equal(starts(second).length, 1);
  assert.deepEqual(JSON.parse(second.storage.get(recoveryKey)), pending());

  const third = client({ storage: new Map([[recoveryKey, JSON.stringify(pending())]]) });
  third.render();
  const oldRead = third.requests.at(-1);
  third.render(next);
  oldRead.respond(view());
  await tick();
  assert.equal(third.timers.size, 0);
  assert.equal(third.get('investigation-delegation-work').hidden, true);
});

test('an all-fact report reads availability once without a new action, while a saved delegation remains inspectable', async () => {
  const data = report({
    report: { findings: [{ questionIndex: 0, classification: 'fact', citations: [] }] },
  });
  const c = client();
  c.render(data);
  assert.equal(c.get('investigation-delegation').hidden, true);
  assert.equal(c.requests.length, 1);
  assert.equal(c.requests[0].method, 'GET');
  c.requests[0].respond({ available: false, current: null, note: '' });
  await tick();
  assert.equal(c.get('investigation-delegation').hidden, true);
  c.render(data);
  assert.equal(c.requests.length, 1);
  assert.equal(starts(c).length, 0);
  const saved = client({ storage: new Map([[recoveryKey, JSON.stringify(pending())]]) });
  saved.render(data);
  assert.equal(saved.get('investigation-delegation').hidden, false);
  assert.equal(saved.requests[0].method, 'GET');
  saved.requests[0].respond(view({ state: 'completed', ownerPresent: false }));
  await tick();
  assert.equal(saved.get('investigation-delegation-start').hidden, true);
});

test('a fact/fact/decision result reveals its existing delegation even without a local recovery ticket', async () => {
  const selected = { operation: successor, reportDigest: 'b'.repeat(64) };
  const data = report({
    ...selected,
    report: {
      findings: [
        { questionIndex: 0, classification: 'fact', citations: [] },
        { questionIndex: 1, classification: 'fact', citations: [] },
        {
          questionIndex: 2,
          classification: 'decision',
          citations: [],
          input: { kind: 'text', label: 'Delay value and unit' },
        },
      ],
    },
  });
  const c = client();
  c.get('business-value').value = 'unsaved value';
  c.render(data);
  assert.equal(c.get('investigation-delegation').hidden, true);
  assert.equal(c.requests.length, 1);
  c.requests[0].respond({
    available: false,
    current: view({ state: 'planning', latestReport: selected }),
    note: '',
  });
  await tick();
  assert.equal(c.get('investigation-delegation').hidden, false);
  assert.equal(c.get('investigation-delegation-start').hidden, true);
  assert.equal(c.get('business-value').value, 'unsaved value');
  assert.equal(starts(c).length, 0);
  const timer = [...c.timers.values()][0];
  timer();
  assert.equal(c.requests.at(-1).path, '/api/investigation-delegations/' + delegation);
  c.requests.at(-1).respond(view({ state: 'completed', latestReport: selected }));
  await tick();
  assert.equal(c.get('investigation-delegation').hidden, false);
  assert.equal(
    c.get('investigation-delegation-status').textContent,
    'Investigation ended · review the findings',
  );
  assert.equal(c.timers.size, 0);
  c.render(data);
  assert.equal(c.requests.length, 2);
  assert.equal(starts(c).length, 0);
});

test('Chinese state summaries keep native coordinator details out of the primary status', async () => {
  const c = client({ locale: 'zh-CN' });
  c.render();
  c.requests[0].respond({
    available: false,
    current: view({ state: 'waiting', stopReasons: ['Original unresolved dependency <literal>'] }),
    note: '',
  });
  await tick();
  assert.equal(c.get('investigation-delegation-status').textContent, '查证有待处理事项');
  assert.equal(c.get('investigation-delegation-detail').textContent, view().message);
  assert.equal(
    c.get('investigation-delegation-reasons').children[0].textContent,
    'Original unresolved dependency <literal>',
  );
  assert.equal(c.get('investigation-delegation-work').textContent, '查看当前工作');
});

test('typed business waiting points to the exact report and existing input without creating another request', async () => {
  for (const locale of ['en', 'zh-CN']) {
    const c = client({ locale }),
      decisionWait = { operation, reportDigest: digest, questionIndices: [2] };
    c.render(
      report({
        report: { findings: [{ questionIndex: 2, classification: 'decision', citations: [] }] },
      }),
    );
    c.get('business-value').value = 'unsaved answer';
    c.requests[0].respond({
      available: false,
      current: view({ state: 'waiting', decisionWait }),
      note: '',
    });
    await tick();
    assert.equal(
      c.get('investigation-delegation-status').textContent,
      locale === 'en' ? 'Your business answers are needed' : '需要你确定业务答案',
    );
    assert.equal(
      c.get('investigation-delegation-decision').href,
      base + '/investigation#operation=' + operation + '&follow=1',
    );
    assert.equal(c.get('investigation-delegation-decision').hidden, false);
    assert.equal(
      c.get('investigation-delegation-work').hidden,
      true,
      'business decisions do not route to a native permission page',
    );
    assert.match(
      c.get('investigation-delegation-after').textContent,
      locale === 'en' ? /No new start is needed/ : /无需再次启动/,
    );
    assert.equal(c.run('investigationDelegationContinuationGuard().blocked'), true);
    let prevented = false;
    c.get('investigation-delegation-decision').onclick({
      preventDefault: () => {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
    assert.equal(c.get('investigation-question-2').scrolled, true);
    assert.equal(c.get('business-value').focused, true);
    assert.equal(c.get('business-value').value, 'unsaved answer');
    assert.deepEqual(c.followBindings, [
      { id: delegation, origin: { operation, reportDigest: digest } },
    ]);
    assert.ok(c.requests.every((request) => request.method === 'GET'));
    assert.equal(starts(c).length, 0);
  }
});

test('business waiting on a later report links to that report and never focuses an earlier answer', async () => {
  const c = client(),
    decisionWait = { operation: successor, reportDigest: 'b'.repeat(64), questionIndices: [1] };
  c.render();
  c.requests[0].respond({
    available: false,
    current: view({
      state: 'waiting',
      latestReport: { operation: successor, reportDigest: 'b'.repeat(64) },
      decisionWait,
    }),
    note: '',
  });
  await tick();
  assert.equal(
    c.get('investigation-delegation-decision').href,
    base + '/investigation#operation=' + successor + '&follow=1',
  );
  assert.equal(c.get('investigation-delegation-decision').onclick, null);
  assert.equal(c.get('business-value').focused, undefined);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('business and latest-result entries withdraw following while status is being checked or retained after a failed read', async () => {
  const c = client(),
    decisionWait = { operation: successor, reportDigest: 'b'.repeat(64), questionIndices: [1] };
  c.render();
  c.requests[0].respond({
    available: false,
    current: view({
      state: 'waiting',
      latestReport: { operation: successor, reportDigest: 'b'.repeat(64) },
      decisionWait,
    }),
    note: '',
  });
  await tick();
  for (const name of ['decision', 'results'])
    assert.equal(
      c.get('investigation-delegation-' + name).href,
      base + '/investigation#operation=' + successor + '&follow=1',
    );
  [...c.timers.values()][0]();
  for (const name of ['decision', 'results'])
    assert.equal(
      c.get('investigation-delegation-' + name).href,
      base + '/investigation#operation=' + successor,
    );
  c.requests.at(-1).reject(Error('State unavailable'));
  await tick();
  for (const name of ['decision', 'results'])
    assert.equal(
      c.get('investigation-delegation-' + name).href,
      base + '/investigation#operation=' + successor,
    );
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('a formerly current business action cannot enable following after its status becomes uncertain', async () => {
  const c = client(),
    decisionWait = { operation, reportDigest: digest, questionIndices: [2] };
  c.render(
    report({
      report: { findings: [{ questionIndex: 2, classification: 'decision', citations: [] }] },
    }),
  );
  c.requests[0].respond({
    available: false,
    current: view({ state: 'waiting', decisionWait }),
    note: '',
  });
  await tick();
  const previousAction = c.get('investigation-delegation-decision').onclick;
  [...c.timers.values()][0]();
  let prevented = false;
  previousAction({
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, false);
  assert.equal(c.get('investigation-delegation-decision').onclick, null);
  assert.deepEqual(c.followBindings, []);
  assert.equal(c.get('business-value').focused, undefined);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('historical result links do not opt into following a retained coordinator', async () => {
  for (const mutation of [
    { ownerPresent: false },
    { state: 'unknown' },
    { state: 'stopped' },
    { state: 'failed' },
  ]) {
    const c = client();
    c.render();
    c.requests[0].respond({
      available: false,
      current: view({
        latestReport: { operation: successor, reportDigest: 'b'.repeat(64) },
        ...mutation,
      }),
      note: '',
    });
    await tick();
    assert.equal(
      c.get('investigation-delegation-results').href,
      base + '/investigation#operation=' + successor,
      JSON.stringify(mutation),
    );
    assert.deepEqual(c.followBindings, []);
    assert.ok(c.requests.every((request) => request.method === 'GET'));
  }
});

test('legacy waits and unpersisted operation claims never invent a native request or automatic answer continuation', async () => {
  for (const readiness of [undefined, false]) {
    const c = client(),
      current = view({
        state: 'waiting',
        activeOperationRequestReady: readiness,
        message: 'business decision waiting; will continue automatically',
      });
    c.render();
    c.requests[0].respond({ available: false, current, note: '' });
    await tick();
    assert.equal(c.get('investigation-delegation-work').hidden, true);
    assert.equal(c.get('investigation-delegation-work').href, undefined);
    assert.equal(c.get('investigation-delegation-decision').hidden, true);
    assert.equal(c.get('investigation-delegation-after').hidden, true);
    assert.equal(
      c.get('investigation-delegation-status').textContent,
      'Investigation needs attention',
    );
    assert.ok(c.requests.every((request) => request.method === 'GET'));
  }
});

test('malformed decision references fail closed instead of advertising answer-triggered continuation', async () => {
  const valid = { operation, reportDigest: digest, questionIndices: [0] };
  for (const mutation of [
    { decisionWait: { ...valid, operation: successor } },
    { decisionWait: { ...valid, reportDigest: 'b'.repeat(64) } },
    { decisionWait: { ...valid, questionIndices: [] } },
    { decisionWait: { ...valid, questionIndices: [0, 0] } },
    { decisionWait: { ...valid, questionIndices: [32] } },
    { decisionWait: { ...valid, questionIndices: ['0'] } },
    { decisionWait: { ...valid, extra: true } },
    { decisionWait: valid, ownerPresent: false },
    { decisionWait: valid, state: 'unknown' },
    { activeOperationRequestReady: 'true' },
  ]) {
    const c = client();
    c.render();
    c.requests[0].respond({
      available: false,
      current: view({ state: 'waiting', ...mutation }),
      note: '',
    });
    await tick();
    assert.equal(c.get('investigation-delegation-history').hidden, false, JSON.stringify(mutation));
    assert.equal(c.get('investigation-delegation-decision').hidden, true);
    assert.equal(c.get('investigation-delegation-after').hidden, true);
    assert.equal(c.get('investigation-delegation-work').hidden, true);
    assert.equal(c.run('investigationDelegationContinuationGuard().blocked'), true);
    assert.equal(starts(c).length, 0);
  }
});

test('business wait read failure keeps its report and draft but withdraws the automatic-continuation promise', async () => {
  const c = client(),
    decisionWait = { operation, reportDigest: digest, questionIndices: [0] };
  c.render();
  c.requests[0].respond({
    available: false,
    current: view({ state: 'waiting', decisionWait }),
    note: '',
  });
  await tick();
  c.get('business-value').value = 'kept';
  [...c.timers.values()][0]();
  c.requests.at(-1).reject(new Error('Temporary read outage'));
  await tick();
  assert.equal(c.get('investigation-delegation-after').hidden, true);
  assert.equal(
    c.get('investigation-delegation-decision').textContent,
    'Review retained business questions',
  );
  assert.equal(
    c.get('investigation-delegation-decision').href,
    base + '/investigation#operation=' + operation,
  );
  assert.equal(c.get('business-value').value, 'kept');
  assert.equal(c.get('investigation-delegation-decision').onclick, null);
  assert.deepEqual(c.followBindings, []);
  assert.equal(c.run('investigationDelegationContinuationGuard().blocked'), true);
  assert.doesNotMatch(
    c.run('investigationDelegationContinuationGuard().note'),
    /system will then continue/,
  );
  assert.equal(starts(c).length, 0);
});

test('manual continuation stays unavailable until observation completes and during unknown work, without trapping an explicit terminal archive', async () => {
  const c = client();
  c.run(
    'globalThis.continuationRenders=0;globalThis.renderContinuation=()=>{continuationRenders++}',
  );
  c.render();
  assert.equal(c.run('investigationDelegationContinuationGuard().blocked'), true);
  c.requests[0].respond({ available: true, current: null, note: '' });
  await tick();
  assert.equal(c.run('investigationDelegationContinuationGuard().blocked'), false);
  assert.ok(c.run('continuationRenders') > 0);
  for (const state of ['unknown', 'completed', 'stopped', 'failed']) {
    c.run(
      'showInvestigationDelegationView(' +
        JSON.stringify(view({ state, ownerPresent: false })) +
        ')',
    );
    assert.equal(c.run('investigationDelegationContinuationGuard().blocked'), state === 'unknown');
  }
  assert.equal(starts(c).length, 0);
});
