import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';
import { resultIssueScript, resultIssueHtml } from '../dist/review-result-feedback-ui.js';

const origin = {
  kind: 'observation',
  id: '11111111-1111-4111-8111-111111111111',
  sha256: 'a'.repeat(64),
};
const work = { id: '22222222-2222-4222-8222-222222222222', digest: 'b'.repeat(64) };
const availability = { available: true, reason: null, original: work, mode: 'implementation' };
function browser(storage = new Map(), { failStorage = false } = {}) {
  const nodes = new Map(),
    requests = [],
    timers = new Map();
  let timerId = 0;
  const element = () => ({
    value: '',
    textContent: '',
    hidden: false,
    disabled: false,
    isConnected: true,
    listeners: {},
    attributes: new Map(),
    removeAttribute(name) {
      this.attributes.delete(name);
      if (name === 'href') this.href = '';
    },
    parentElement: null,
    children: [],
    addEventListener(name, fn) {
      this.listeners[name] = fn;
    },
    append(child) {
      if (child.parentElement)
        child.parentElement.children = child.parentElement.children.filter((x) => x !== child);
      this.children.push(child);
      child.parentElement = this;
    },
    focus() {},
    scrollIntoView() {},
  });
  for (const match of resultIssueHtml('zh-CN').matchAll(/id="([^"]+)"/g))
    nodes.set(match[1], element());
  const get = (id) => {
    assert.ok(nodes.has(id), id);
    return nodes.get(id);
  };
  get('result-issue-home').append(get('result-issue-editor'));
  const context = vm.createContext({
    window: {},
    crypto: { randomUUID },
    Date,
    URLSearchParams,
    location: { origin: 'http://fixture' },
    sessionStorage: {
      getItem: (k) => storage.get(k) || null,
      setItem: (k, v) => {
        if (failStorage) throw Error('unavailable');
        storage.set(k, v);
      },
    },
    document: { getElementById: get },
    setTimeout: (fn) => {
      const id = ++timerId;
      timers.set(id, fn);
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    fetch: (path, options) =>
      new Promise((resolve, reject) =>
        requests.push({
          path,
          options,
          reject,
          respond: (data, status = 200) =>
            resolve({ ok: status < 400, status, statusText: 'error', json: async () => data }),
        }),
      ),
  });
  vm.runInContext(
    "const $=id=>document.getElementById(id),base='/tasks/change',token='token',t=(en,zh)=>zh;" +
      resultIssueScript,
    context,
  );
  return {
    storage,
    requests,
    timers,
    context,
    get,
    element,
    async open(source = origin, selectedWork = work) {
      await context.startResultIssue(source, '订单预览', null, {
        work: selectedWork,
        mode: 'implementation',
      });
    },
    input(id, text) {
      get(id).value = text;
      get(id).listeners.input();
    },
    async eligible(value = availability) {
      const pending = context.resultIssueCheckAvailability();
      requests.at(-1).respond(value);
      await pending;
    },
  };
}
function history(input, overrides = {}) {
  return {
    taskId: 'change',
    id: input.id,
    integrity: 'consistent',
    latest: { sequence: 1 },
    latestEventSha256: 'c'.repeat(64),
    report: {
      id: input.id,
      reportedAt: input.reportedAt,
      actual: input.actual,
      expected: input.expected ?? '未提供具体预期；需结合原需求与所选成果查证。',
      reporter: '本机成果反馈者（未认证）',
      resultContext: { origin: input.origin, ...(input.work ? { work: input.work } : {}) },
    },
    ...overrides,
  };
}
function repair(body, state = 'submitted', overrides = {}) {
  return {
    kind: 'clinx-feedback-repair',
    taskId: 'change',
    id: body.id,
    requestDigest: 'd'.repeat(64),
    request: {
      version: 1,
      taskId: 'change',
      input: body,
      createdAt: new Date().toISOString(),
      operation: body.id,
      report: history(body.input).report,
      origin: work,
    },
    feedback: { id: body.input.id, selection: { sequence: 1, digest: 'c'.repeat(64) } },
    state,
    stage: 'start',
    issue: null,
    operation:
      state === 'submitted' || state === 'completed'
        ? { request: { input: { id: body.id, feedback: body.input.id } } }
        : null,
    connected: state === 'submitted',
    ...overrides,
  };
}
const tick = () => new Promise(setImmediate);

test('one required description delegates once with exact origin and continuation basis', async () => {
  const c = browser(),
    scene = { kind: 'scenario', id: 'checkout', taskDigest: 'e'.repeat(64) };
  await c.open(scene);
  assert.equal(c.requests.length, 0);
  assert.equal(c.get('result-issue-optional').open, false);
  c.input('result-issue-actual', '选择商品后，确认按钮没有反应');
  await c.eligible();
  assert.equal(c.get('result-issue-submit').disabled, false);
  const promise = c.get('result-issue-submit').onclick();
  const request = c.requests.at(-1),
    body = JSON.parse(request.options.body);
  assert.equal(request.path, '/tasks/change/api/feedback-repairs');
  assert.equal(body.version, 1);
  assert.deepEqual(body.input.origin, scene);
  assert.deepEqual(body.input.work, work);
  assert.equal(body.input.locale, 'zh-CN');
  assert.equal(body.input.expected, undefined);
  assert.equal(body.input.reporter, undefined);
  assert.ok(c.storage.size);
  request.respond(repair(body));
  await promise;
  assert.match(c.get('result-issue-status').textContent, /正在处理/);
  assert.equal(c.get('result-issue-submit').hidden, true);
  assert.equal(c.get('result-issue-new').hidden, true);
  assert.equal(c.get('result-issue-progress').href, '/tasks/change/work#repair=' + body.id);
  await c.get('result-issue-submit').onclick();
  assert.equal(c.requests.filter((r) => r.path.endsWith('/api/feedback-repairs')).length, 1);
});

test('record only uses feedback API, accepts omitted expectation, and never starts work', async () => {
  const c = browser();
  await c.open();
  c.input('result-issue-actual', '<script>literal problem text</script>');
  const saving = c.get('result-issue-record').onclick(),
    request = c.requests.at(-1),
    input = JSON.parse(request.options.body);
  assert.equal(request.path, '/tasks/change/api/result-feedback');
  request.respond(history(input));
  await saving;
  assert.match(c.get('result-issue-status').textContent, /未委托 AI/);
  assert.ok(
    c.requests.every(
      (r) => !r.path.includes('host-turns') && !r.path.endsWith('/feedback-repairs'),
    ),
  );
  assert.equal(c.get('result-issue-actual').value, '<script>literal problem text</script>');
});

test('lost repair response retains submission and restores only through GET after reload', async () => {
  const c = browser();
  await c.open();
  c.input('result-issue-actual', '按钮失效');
  await c.eligible();
  const submitting = c.get('result-issue-submit').onclick(),
    request = c.requests.at(-1),
    body = JSON.parse(request.options.body);
  request.reject(Error('connection lost'));
  await submitting;
  assert.equal(c.get('result-issue-actual').disabled, true);
  const next = browser(c.storage),
    opening = next.open();
  await tick();
  assert.equal(next.requests.length, 1);
  assert.equal(next.requests[0].options.method, 'GET');
  assert.equal(next.requests[0].path, '/tasks/change/api/feedback-repairs/' + body.id);
  next.requests[0].respond(repair(body, 'completed'));
  await opening;
  assert.equal(next.get('result-issue-actual').value, '按钮失效');
  assert.match(next.get('result-issue-status').textContent, /未选择自动复验/);
  assert.equal(next.get('result-issue-progress').textContent, '查看本轮产出');
  assert.doesNotMatch(next.get('result-issue-status').textContent, /已解决|修复完成|验收通过/);
  assert.equal(next.get('result-issue-new').hidden, false);
  await next.get('result-issue-submit').onclick();
  assert.equal(next.requests.length, 1);
});

test('lost record-only response is recovered by exact report read with no second POST', async () => {
  const c = browser();
  await c.open();
  c.input('result-issue-actual', '列表为空');
  const saving = c.get('result-issue-record').onclick(),
    request = c.requests.at(-1),
    input = JSON.parse(request.options.body);
  request.reject(Error('lost'));
  await saving;
  const recovering = c.get('result-issue-recover').onclick();
  assert.equal(c.requests.at(-1).options.method, 'GET');
  assert.equal(c.requests.at(-1).path, '/tasks/change/api/feedback/' + input.id);
  c.requests.at(-1).respond(history(input));
  await recovering;
  assert.equal(c.requests.filter((r) => r.options.method === 'POST').length, 1);
});

test('unavailable implementation repair leaves record-only available and makes no submission', async () => {
  const c = browser();
  await c.open();
  c.input('result-issue-actual', '需要调整方案');
  await c.eligible({
    available: false,
    reason: '当前任务仅允许方案分析',
    original: work,
    mode: 'design',
  });
  assert.equal(c.get('result-issue-submit').disabled, true);
  assert.equal(c.get('result-issue-record').disabled, false);
  assert.match(c.get('result-issue-eligibility').textContent, /仅允许方案/);
  await c.get('result-issue-submit').onclick();
  assert.equal(c.requests.length, 1);
});

test('late availability for earlier text cannot enable sending changed text', async () => {
  const c = browser();
  await c.open();
  c.input('result-issue-actual', '第一条说明');
  const pending = c.context.resultIssueCheckAvailability();
  c.input('result-issue-actual', '修改后的说明');
  c.requests.at(-1).respond(availability);
  await pending;
  assert.equal(c.get('result-issue-submit').disabled, true);
});

test('mismatched report identity or content never counts as a saved problem', async () => {
  for (const mutation of [
    (r) => (r.taskId = 'other'),
    (r) => (r.report.actual = 'another problem'),
    (r) => (r.report.resultContext.origin.sha256 = 'f'.repeat(64)),
    (r) => (r.latestEventSha256 = null),
  ]) {
    const c = browser();
    await c.open();
    c.input('result-issue-actual', '原问题');
    const saving = c.get('result-issue-record').onclick(),
      request = c.requests.at(-1),
      input = JSON.parse(request.options.body),
      response = history(input);
    mutation(response);
    request.respond(response);
    await saving;
    assert.match(c.get('result-issue-status').textContent, /暂未确认/);
    assert.equal(c.get('result-issue-new').hidden, true);
    assert.equal(c.get('result-issue-actual').disabled, true);
  }
});

test('mismatched repair input or native operation is retained as unconfirmed', async () => {
  for (const mutation of [
    (r) => (r.request.input.input.actual = 'other'),
    (r) => (r.operation.request.input.id = work.id),
    (r) => (r.requestDigest = null),
  ]) {
    const c = browser();
    await c.open();
    c.input('result-issue-actual', '原问题');
    await c.eligible();
    const saving = c.get('result-issue-submit').onclick(),
      request = c.requests.at(-1),
      body = JSON.parse(request.options.body),
      response = repair(body);
    mutation(response);
    request.respond(response);
    await saving;
    assert.match(c.get('result-issue-status').textContent, /暂未确认/);
    assert.equal(c.get('result-issue-new').hidden, true);
  }
});

test('browser recovery storage failure prevents any mutation request', async () => {
  const c = browser(new Map(), { failStorage: true });
  await c.open();
  c.input('result-issue-actual', '原问题');
  await c.get('result-issue-record').onclick();
  assert.equal(c.requests.length, 0);
  assert.match(c.get('result-issue-storage').textContent, /暂不提交/);
  assert.equal(c.get('result-issue-actual').value, '原问题');
});

test('unknown repair read never replays a missing or rejected record', async () => {
  const c = browser();
  await c.open();
  c.input('result-issue-actual', '原问题');
  await c.eligible();
  const submit = c.get('result-issue-submit').onclick();
  c.requests.at(-1).reject(Error('lost'));
  await submit;
  for (const status of [404, 500]) {
    const pending = c.get('result-issue-recover').onclick();
    assert.equal(c.requests.at(-1).options.method, 'GET');
    c.requests.at(-1).respond({ error: 'not readable' }, status);
    await pending;
  }
  assert.equal(
    c.requests.filter((r) => r.path.endsWith('/feedback-repairs') && r.options.method === 'POST')
      .length,
    1,
  );
  assert.equal(c.get('result-issue-actual').value, '原问题');
});

test('direct repair link restores exact archived input without a browser draft', async () => {
  const c = browser(),
    body = {
      version: 1,
      id: randomUUID(),
      input: {
        id: randomUUID(),
        reportedAt: new Date().toISOString(),
        locale: 'zh-CN',
        origin,
        work,
        actual: '归档问题',
      },
    };
  const opening = c.context.recoverResultIssue(body.id);
  c.requests.at(-1).respond(repair(body, 'completed'));
  await opening;
  assert.equal(c.requests.length, 1);
  assert.equal(c.requests[0].options.method, 'GET');
  assert.equal(c.get('result-issue-actual').value, '归档问题');
  assert.match(c.get('result-issue-status').textContent, /本轮修复处理已结束/);
});

test('polling progress preserves the editor beside its selected result', async () => {
  const c = browser(),
    card = c.element();
  await c.context.startResultIssue(origin, '预览', card, { work });
  c.input('result-issue-actual', '原问题');
  await c.eligible();
  const submit = c.get('result-issue-submit').onclick(),
    request = c.requests.at(-1),
    body = JSON.parse(request.options.body);
  request.respond(repair(body));
  await submit;
  const reading = c.get('result-issue-recover').onclick();
  c.requests.at(-1).respond(repair(body, 'completed'));
  await reading;
  assert.equal(c.get('result-issue-editor').parentElement, card);
});

test('only confirmed not-started work links to explicit continuation of the same saved problem', async () => {
  for (const state of ['not-started', 'unknown', 'submitted']) {
    const c = browser();
    await c.open();
    c.input('result-issue-actual', '原问题');
    await c.eligible();
    const saving = c.get('result-issue-submit').onclick(),
      request = c.requests.at(-1),
      body = JSON.parse(request.options.body);
    request.respond(repair(body, state));
    await saving;
    assert.equal(c.get('result-issue-resume').hidden, state !== 'not-started');
    if (state === 'not-started') {
      const query = new URLSearchParams(c.get('result-issue-resume').href.split('#')[1]);
      assert.equal(query.get('feedback'), body.input.id);
      assert.deepEqual(JSON.parse(query.get('feedbackSelection')), {
        sequence: 1,
        digest: 'c'.repeat(64),
      });
      assert.deepEqual(JSON.parse(query.get('previous')), work);
      assert.equal(query.get('focus'), 'build');
    }
    assert.equal(c.requests.filter((r) => r.path.endsWith('/api/feedback-repairs')).length, 1);
  }
});

test('code review source does not acquire another selected work from the current page', async () => {
  const c = browser(),
    selection = {
      operation: work.id,
      outputDigest: 'a'.repeat(64),
      itemId: 'file-1',
      changeIndex: 0,
    };
  vm.runInContext(
    'resultIssueEnvironment=()=>({work:' +
      JSON.stringify({ id: origin.id, digest: origin.sha256 }) +
      '});',
    c.context,
  );
  const opening = c.context.startResultCodeFeedback(selection);
  c.requests.at(-1).respond({
    allowFeedback: true,
    taskDigest: 'f'.repeat(64),
    origin: { selection, path: 'src/checkout.ts', movePath: null },
  });
  await opening;
  const input = JSON.parse(vm.runInContext('JSON.stringify(resultIssueDraft.input)', c.context));
  assert.equal(input.work, undefined);
  assert.deepEqual(input.origin, { kind: 'code-review', selection, taskDigest: 'f'.repeat(64) });
});

test('only an exact server-confirmed unrecorded rejection unlocks the retained draft', async () => {
  for (const action of ['record', 'repair']) {
    for (const variant of ['exact', 'wrong-task', 'wrong-input', 'plain-400']) {
      const c = browser();
      await c.open();
      c.input('result-issue-actual', '原问题');
      if (action === 'repair') await c.eligible();
      const saving = c.context.submitResultIssue(action),
        request = c.requests.at(-1),
        submitted = JSON.parse(request.options.body);
      const rejection = {
        error: 'Scenario requirement changed since inspection; read the selected scenario again',
        notRecorded: true,
        taskId: 'change',
        input: structuredClone(submitted),
      };
      if (variant === 'wrong-task') rejection.taskId = 'different';
      if (variant === 'wrong-input')
        (action === 'repair' ? rejection.input.input : rejection.input).actual = 'unrelated';
      if (variant === 'plain-400') delete rejection.notRecorded;
      request.respond(rejection, 400);
      await saving;
      assert.equal(
        c.get('result-issue-actual').disabled,
        variant !== 'exact',
        action + ':' + variant,
      );
      assert.equal(c.get('result-issue-actual').value, '原问题');
      assert.equal(c.get('result-issue-recover').hidden, variant === 'exact');
      assert.equal(
        c.requests.filter((r) =>
          r.path.endsWith(action === 'repair' ? '/api/feedback-repairs' : '/api/result-feedback'),
        ).length,
        1,
      );
      if (variant === 'exact')
        assert.match(c.get('result-issue-status').textContent, /尚未记录或开始处理/);
    }
  }
});

test('known handling conditions stay in Chinese with optional raw details and no unsupported design action', async () => {
  const c = browser();
  await c.open();
  c.input('result-issue-actual', '方案有遗漏');
  await c.eligible({
    available: false,
    reason: 'Repair requires implementation scope; the feedback can still be recorded',
    original: work,
    mode: 'design',
  });
  assert.match(c.get('result-issue-eligibility').textContent, /尚未授权实施修改/);
  assert.doesNotMatch(c.get('result-issue-eligibility').textContent, /requires implementation/);
  assert.equal(Boolean(c.get('result-issue-submit').hidden), true);
  assert.notEqual(c.get('result-issue-submit').textContent, '提交并调查');
  assert.equal(c.get('result-issue-record').disabled, false);
  assert.equal(c.get('result-issue-details').hidden, false);
  assert.match(c.get('result-issue-raw').textContent, /requires implementation/);
});

test('a confirmed unrecorded draft can explicitly adopt refreshed source without losing text', async () => {
  const c = browser(),
    scene = { kind: 'scenario', id: 'checkout', taskDigest: 'e'.repeat(64) };
  await c.open(scene);
  c.input('result-issue-actual', '优惠金额错误');
  c.input('result-issue-expected', '保持金额精度');
  const saving = c.get('result-issue-record').onclick(),
    request = c.requests.at(-1),
    original = JSON.parse(request.options.body);
  request.respond(
    {
      error: 'Scenario requirement changed since inspection; read the selected scenario again',
      notRecorded: true,
      taskId: 'change',
      input: original,
    },
    400,
  );
  await saving;
  const refreshed = { ...scene, taskDigest: 'f'.repeat(64) };
  await c.open(refreshed);
  assert.equal(c.get('result-issue-rebind').hidden, false);
  assert.deepEqual(
    JSON.parse(vm.runInContext('JSON.stringify(resultIssueDraft.input.origin)', c.context)),
    scene,
    'Clicking a new source does not silently rebind the draft',
  );
  c.get('result-issue-rebind').onclick();
  const updated = JSON.parse(vm.runInContext('JSON.stringify(resultIssueDraft.input)', c.context));
  assert.deepEqual(updated.origin, refreshed);
  assert.equal(updated.actual, original.actual);
  assert.equal(updated.expected, original.expected);
  assert.notEqual(updated.id, original.id);
  assert.match(c.get('result-issue-status').textContent, /改用刚选择的当前成果/);
  assert.equal(c.requests.length, 1, 'Changing the draft source sends no request');
  const retry = c.get('result-issue-record').onclick(),
    retryRequest = c.requests.at(-1);
  assert.deepEqual(JSON.parse(retryRequest.options.body), updated);
  retryRequest.respond(history(updated));
  await retry;
  assert.match(c.get('result-issue-status').textContent, /问题已记录/);
});

test('unknown submission cannot rebind to a refreshed source or replace original text', async () => {
  const c = browser();
  await c.open();
  c.input('result-issue-actual', '不能丢失的原问题');
  const saving = c.get('result-issue-record').onclick(),
    request = c.requests.at(-1);
  request.reject(Error('connection lost'));
  await saving;
  const reopen = c.open({ ...origin, sha256: 'f'.repeat(64) });
  await tick();
  assert.equal(c.requests.at(-1).options.method, 'GET');
  c.requests.at(-1).respond({ error: 'unknown' }, 404);
  await reopen;
  assert.equal(c.get('result-issue-rebind').hidden, true);
  c.get('result-issue-rebind').onclick();
  assert.equal(c.get('result-issue-actual').value, '不能丢失的原问题');
  assert.equal(c.get('result-issue-actual').disabled, true);
  assert.equal(c.requests.filter((r) => r.options.method === 'POST').length, 1);
  assert.deepEqual(
    JSON.parse(vm.runInContext('JSON.stringify(resultIssueDraft.input.origin)', c.context)),
    origin,
  );
});

const recheckSelection = {
  version: 1,
  executionBoundary: 'local-process',
  claim: 'local',
  scopeDigest: 'e'.repeat(64),
};
const recheckAvailability = {
  ...availability,
  verification: {
    available: true,
    reason: null,
    selection: recheckSelection,
    checks: [
      {
        id: 'unit',
        command: ['node', '--test', 'test/checkout.test.mjs'],
        cwd: '/fixture/web',
        timeoutMs: 120000,
        sideEffects: 'local',
      },
    ],
    warning: 'local-process',
  },
};
function recheck(body, state = 'running', options = {}) {
  const execution = '33333333-3333-4333-8333-333333333333',
    selected = { id: body.id, digest: 'f'.repeat(64) };
  return {
    state,
    issue: null,
    execution,
    work: selected,
    result: {
      request: { input: { id: execution, work: selected } },
      receiptAvailable: true,
      receiptIssue: null,
    },
    delivery:
      state === 'finished'
        ? {
            receipt: {
              state: 'evaluated',
              verdict: { applicability: 'current', decision: 'supported' },
            },
            obligations: [],
          }
        : null,
    ...options,
  };
}

test('repair and recheck discloses OS execution scope and preserves the exact selection across reload without replay', async () => {
  const c = browser();
  await c.open();
  c.input('result-issue-actual', '提交失败');
  await c.eligible(recheckAvailability);
  assert.equal(c.get('result-issue-submit').textContent, '提交修复并复验');
  assert.equal(c.get('result-issue-repair-only').hidden, false);
  assert.match(c.get('result-issue-check-warning').textContent, /本机操作系统权限.*不受 AI 沙箱/);
  assert.match(c.get('result-issue-check-commands').textContent, /checkout.test.mjs/);
  assert.match(c.get('result-issue-check-commands').textContent, /fixture\/web/);
  assert.match(c.get('result-issue-check-commands').textContent, /120 秒/);
  const sending = c.get('result-issue-submit').onclick(),
    request = c.requests.at(-1),
    body = JSON.parse(request.options.body);
  assert.deepEqual(body.verification, recheckSelection);
  request.reject(Error('lost response'));
  await sending;
  const next = browser(c.storage),
    opening = next.open();
  await tick();
  assert.equal(next.requests[0].options.method, 'GET');
  next.requests[0].respond(repair(body, 'completed', { verification: recheck(body) }));
  await opening;
  assert.match(next.get('result-issue-status').textContent, /正在复验修复结果/);
  assert.equal(next.get('result-issue-new').hidden, true);
  assert.ok(next.timers.size > 0, 'Recheck stays observed after native completion');
  const polling = next.get('result-issue-recover').onclick();
  next.requests
    .at(-1)
    .respond(repair(body, 'completed', { verification: recheck(body, 'finished') }));
  await polling;
  assert.equal(
    next.get('result-issue-progress').href,
    '/tasks/change/results#work=' + body.id + '&execution=33333333-3333-4333-8333-333333333333',
  );
  assert.equal(next.get('result-issue-progress').textContent, '查看复验结果');
  assert.match(next.get('result-issue-status').textContent, /业务验收仍由你决定/);
  assert.equal(next.get('result-issue-new').hidden, false);
  assert.equal(next.timers.size, 0);
  assert.ok(next.requests.every((request) => request.options.method === 'GET'));
});

test('repair-only and record-only never select offered local-process verification', async () => {
  for (const button of ['result-issue-repair-only', 'result-issue-record']) {
    const c = browser();
    await c.open();
    c.input('result-issue-actual', '列表为空');
    await c.eligible(recheckAvailability);
    const sending = c.get(button).onclick(),
      request = c.requests.at(-1),
      body = JSON.parse(request.options.body);
    assert.equal(body.verification, undefined);
    request.respond(button === 'result-issue-record' ? history(body) : repair(body, 'completed'));
    await sending;
    if (button === 'result-issue-repair-only') {
      assert.equal(c.get('result-issue-progress').textContent, '查看本轮产出');
      assert.equal(c.get('result-issue-progress').href, '/tasks/change/results#work=' + body.id);
    }
  }
});

test('not-recorded unlock requires an exact verification selection, including process authority', async () => {
  for (const variant of ['exact', 'missing', 'scope', 'boundary']) {
    const c = browser();
    await c.open();
    c.input('result-issue-actual', '保留问题');
    await c.eligible(recheckAvailability);
    const sending = c.get('result-issue-submit').onclick(),
      request = c.requests.at(-1),
      body = JSON.parse(request.options.body),
      input = structuredClone(body);
    if (variant === 'missing') delete input.verification;
    if (variant === 'scope') input.verification.scopeDigest = '1'.repeat(64);
    if (variant === 'boundary') input.verification.executionBoundary = 'ai-sandbox';
    request.respond({ error: 'Scope changed', notRecorded: true, taskId: 'change', input }, 400);
    await sending;
    assert.equal(c.get('result-issue-actual').disabled, variant !== 'exact', variant);
    assert.equal(c.get('result-issue-actual').value, '保留问题');
    assert.equal(
      c.requests.filter((request) => request.path.endsWith('/api/feedback-repairs')).length,
      1,
    );
  }
});

test('recheck failed stale unreadable and mismatched records never become accepted results', async () => {
  const cases = [
    [
      'failed',
      {
        delivery: {
          receipt: {
            state: 'evaluated',
            verdict: { applicability: 'current', decision: 'failed' },
          },
        },
      },
      /复验发现问题/,
    ],
    [
      'stale',
      {
        delivery: {
          receipt: {
            state: 'evaluated',
            verdict: { applicability: 'stale', decision: 'supported' },
          },
        },
      },
      /不适用于当前版本/,
    ],
    ['unreadable', { delivery: { receipt: { state: 'unreadable', verdict: null } } }, /暂不可读/],
    [
      'unresolved',
      {
        delivery: {
          receipt: {
            state: 'evaluated',
            verdict: { applicability: 'current', decision: 'unresolved' },
          },
        },
      },
      /未确认项/,
    ],
    ['mismatched', { work: { id: work.id, digest: work.digest } }, /尚未确认/],
  ];
  for (const [name, options, expected] of cases) {
    const c = browser();
    await c.open();
    c.input('result-issue-actual', '真实问题');
    await c.eligible(recheckAvailability);
    const sending = c.get('result-issue-submit').onclick(),
      request = c.requests.at(-1),
      body = JSON.parse(request.options.body);
    request.respond(
      repair(body, 'completed', { verification: recheck(body, 'finished', options) }),
    );
    await sending;
    assert.match(c.get('result-issue-status').textContent, expected, name);
    assert.doesNotMatch(
      c.get('result-issue-status').textContent,
      /复验结果可供审阅|已解决|验收通过/,
    );
    if (name === 'mismatched')
      assert.equal(c.get('result-issue-progress').href, '/tasks/change/work#repair=' + body.id);
  }
});

test('unknown recheck neither replays nor claims it is still running', async () => {
  const c = browser();
  await c.open();
  c.input('result-issue-actual', '真实问题');
  await c.eligible(recheckAvailability);
  const sending = c.get('result-issue-submit').onclick(),
    request = c.requests.at(-1),
    body = JSON.parse(request.options.body);
  request.respond(repair(body, 'completed', { verification: recheck(body, 'unknown') }));
  await sending;
  assert.match(c.get('result-issue-status').textContent, /复验状态尚未确认/);
  assert.equal(c.timers.size, 0);
  const reading = c.get('result-issue-recover').onclick();
  assert.equal(c.requests.at(-1).options.method, 'GET');
  c.requests.at(-1).respond(repair(body, 'completed', { verification: recheck(body, 'unknown') }));
  await reading;
  assert.equal(
    c.requests.filter((request) => request.path.endsWith('/api/feedback-repairs')).length,
    1,
  );
});

test('unreviewable verification offers cannot authorize rechecks', async () => {
  for (const mutate of [
    (value) => (value.selection.executionBoundary = 'ai-sandbox'),
    (value) => (value.selection.scopeDigest = ''),
    (value) => (value.checks[0].sideEffects = 'external'),
    (value) => delete value.checks[0].cwd,
  ]) {
    const offered = structuredClone(recheckAvailability);
    mutate(offered.verification);
    const c = browser();
    await c.open();
    c.input('result-issue-actual', '问题');
    await c.eligible(offered);
    assert.equal(c.get('result-issue-submit').textContent, '提交并修复');
    assert.equal(c.get('result-issue-repair-only').hidden, true);
    const sending = c.get('result-issue-submit').onclick(),
      request = c.requests.at(-1),
      body = JSON.parse(request.options.body);
    assert.equal(body.verification, undefined);
    request.respond(repair(body));
    await sending;
  }
});

test('requested verification cannot be silently dropped by a repair response', async () => {
  for (const verification of [undefined, { state: 'not-selected', issue: null }]) {
    const c = browser();
    await c.open();
    c.input('result-issue-actual', '原问题');
    await c.eligible(recheckAvailability);
    const sending = c.get('result-issue-submit').onclick(),
      request = c.requests.at(-1),
      body = JSON.parse(request.options.body);
    request.respond(repair(body, 'completed', { verification }));
    await sending;
    assert.match(c.get('result-issue-status').textContent, /提交暂未确认/);
    assert.equal(c.get('result-issue-actual').disabled, true);
    assert.equal(c.get('result-issue-new').hidden, true);
  }
});

const repairPolicy = { version: 1, maxRounds: 3, maxDurationMs: 1200000 };
const cycleAvailability = {
  ...recheckAvailability,
  repairPolicy: { available: true, reason: null, selection: repairPolicy },
};
function automaticRepair(body, state = 'repairing', options = {}) {
  const first = repair(body, 'completed', { verification: recheck(body, 'finished') });
  const child = '44444444-4444-4444-8444-444444444444';
  const currentWork = { id: child, digest: 'f'.repeat(64) };
  const verification = recheck({ id: child }, state === 'finished' ? 'finished' : 'running');
  return {
    ...first,
    cycle: {
      state,
      round: 2,
      maxRounds: body.repairPolicy.maxRounds,
      expiresAt: new Date(
        Date.parse(first.request.createdAt) + body.repairPolicy.maxDurationMs,
      ).toISOString(),
      elapsedMs: 120000,
      current: {
        round: 2,
        operationId: child,
        operation: { request: { input: { id: child, feedback: body.input.id } } },
        work: currentWork,
        verification,
      },
      rounds: [
        {
          round: 1,
          operationId: body.id,
          work: first.verification.work,
          execution: first.verification.execution,
        },
        { round: 2, operationId: child, work: currentWork, execution: verification.execution },
      ],
      stop:
        state === 'finished'
          ? { code: 'checks-supported', message: 'Selected checks support the claim' }
          : state === 'stopped'
            ? { code: 'round-limit', message: 'Round limit reached' }
            : null,
      ...options,
    },
  };
}

test('automatic repair is one budgeted primary action and alternatives do not inherit its policy', async () => {
  for (const button of [
    'result-issue-submit',
    'result-issue-once',
    'result-issue-repair-only',
    'result-issue-record',
  ]) {
    const c = browser();
    await c.open();
    c.input('result-issue-actual', '点击确认后没有结果');
    await c.eligible(cycleAvailability);
    assert.equal(c.get('result-issue-submit').textContent, '提交并自动修复');
    assert.match(c.get('result-issue-budget').textContent, /最多 3 轮.*最长 20 分钟/);
    assert.equal(c.get('result-issue-once').hidden, false);
    assert.equal(c.get('result-issue-alternatives').hidden, false);
    const sending = c.get(button).onclick(),
      request = c.requests.at(-1),
      body = JSON.parse(request.options.body);
    assert.deepEqual(
      body.repairPolicy,
      button === 'result-issue-submit' ? repairPolicy : undefined,
      button,
    );
    assert.deepEqual(
      body.verification,
      ['result-issue-submit', 'result-issue-once'].includes(button) ? recheckSelection : undefined,
      button,
    );
    request.respond(
      button === 'result-issue-submit'
        ? automaticRepair(body)
        : button === 'result-issue-record'
          ? history(body)
          : repair(
              body,
              'completed',
              button === 'result-issue-once' ? { verification: recheck(body, 'finished') } : {},
            ),
    );
    await sending;
    if (button === 'result-issue-submit') {
      assert.match(c.get('result-issue-status').textContent, /正在自动修复.*第 2\/3 轮/);
      assert.match(c.get('result-issue-status').textContent, /时间预算剩余上限/);
      assert.equal(c.get('result-issue-new').hidden, true);
      assert.equal(c.get('result-issue-stop').hidden, false);
      assert.equal(c.get('result-issue-progress').href, '/tasks/change/work#repair=' + body.id);
    }
  }
  assert.match(
    resultIssueHtml('zh-CN'),
    /<details id="result-issue-alternatives"><summary>其他处理方式/,
  );
});

test('current child result replaces first-round success and remains bound through a lost submit response', async () => {
  const c = browser();
  await c.open();
  c.input('result-issue-actual', '结果不对');
  await c.eligible(cycleAvailability);
  const sending = c.get('result-issue-submit').onclick(),
    request = c.requests.at(-1),
    body = JSON.parse(request.options.body);
  request.reject(Error('response lost'));
  await sending;
  const next = browser(c.storage),
    opening = next.open();
  await tick();
  next.requests.at(-1).respond(automaticRepair(body, 'verifying'));
  await opening;
  assert.match(next.get('result-issue-status').textContent, /正在检查本轮修复/);
  assert.doesNotMatch(next.get('result-issue-status').textContent, /待你审阅|已解决|验收通过/);
  const reading = next.get('result-issue-recover').onclick();
  const result = automaticRepair(body, 'finished');
  next.requests.at(-1).respond(result);
  await reading;
  assert.equal(
    next.get('result-issue-progress').href,
    '/tasks/change/results#work=' +
      result.cycle.current.operationId +
      '&execution=' +
      result.cycle.current.verification.execution,
  );
  assert.equal(next.get('result-issue-progress').textContent, '体验修复结果');
  assert.match(next.get('result-issue-status').textContent, /问题仍保留，等待你审阅/);
  assert.equal(next.get('result-issue-stop').hidden, true);
  assert.equal(next.get('result-issue-new').hidden, false);
  assert.equal(next.timers.size, 0);
  assert.ok(next.requests.every((request) => request.options.method === 'GET'));
});

test('incoherent current cycle cannot expose first-round success or silently drop its budget', async () => {
  for (const mutate of [
    (value) => (value.cycle.current.operation.request.input.id = work.id),
    (value) => (value.cycle.current.operation.request.input.feedback = 'other-feedback'),
    (value) => (value.cycle.current.work.id = value.id),
    (value) => (value.cycle.current.verification.work.digest = '1'.repeat(64)),
    (value) => (value.cycle.rounds[1].operationId = work.id),
    (value) => (value.cycle.maxRounds = 2),
    (value) =>
      (value.cycle.expiresAt = new Date(Date.parse(value.cycle.expiresAt) + 1000).toISOString()),
    (value) => (value.cycle = null),
    (value) => delete value.request.input.repairPolicy,
  ]) {
    const c = browser();
    await c.open();
    c.input('result-issue-actual', '保留真实问题');
    await c.eligible(cycleAvailability);
    const sending = c.get('result-issue-submit').onclick(),
      request = c.requests.at(-1),
      body = JSON.parse(request.options.body);
    const result = automaticRepair(body, 'finished');
    mutate(result);
    request.respond(result);
    await sending;
    assert.match(c.get('result-issue-status').textContent, /提交暂未确认/);
    assert.equal(c.get('result-issue-new').hidden, true);
    assert.equal(c.get('result-issue-progress').hidden, true);
    assert.equal(c.get('result-issue-stop').hidden, true);
  }
});

test('budgeted policy rejection only unlocks an exactly matching unrecorded request', async () => {
  for (const variant of ['exact', 'missing', 'rounds', 'duration']) {
    const c = browser();
    await c.open();
    c.input('result-issue-actual', '问题草稿');
    await c.eligible(cycleAvailability);
    const sending = c.get('result-issue-submit').onclick(),
      request = c.requests.at(-1),
      body = JSON.parse(request.options.body),
      input = structuredClone(body);
    if (variant === 'missing') delete input.repairPolicy;
    if (variant === 'rounds') input.repairPolicy.maxRounds = 2;
    if (variant === 'duration') input.repairPolicy.maxDurationMs = 60000;
    request.respond({ error: 'Scope changed', notRecorded: true, taskId: 'change', input }, 400);
    await sending;
    assert.equal(c.get('result-issue-actual').disabled, variant !== 'exact', variant);
  }
});

test('stop is exact, cancellation is not completion, and a lost stop response is never replayed after reload', async () => {
  const c = browser();
  await c.open();
  c.input('result-issue-actual', '确认按钮失效');
  await c.eligible(cycleAvailability);
  const sending = c.get('result-issue-submit').onclick(),
    request = c.requests.at(-1),
    body = JSON.parse(request.options.body);
  const result = automaticRepair(body);
  request.respond(result);
  await sending;
  const stopping = c.get('result-issue-stop').onclick(),
    stop = c.requests.at(-1);
  assert.equal(stop.path, '/tasks/change/api/feedback-repairs/' + body.id + '/cancel');
  assert.deepEqual(JSON.parse(stop.options.body), { requestDigest: result.requestDigest });
  stop.reject(Error('stop response lost'));
  await stopping;
  assert.match(c.get('result-issue-status').textContent, /停止请求暂未确认/);
  assert.equal(c.get('result-issue-stop').disabled, true);
  await c.get('result-issue-stop').onclick();
  assert.equal(c.requests.filter((request) => request.path.endsWith('/cancel')).length, 1);
  const next = browser(c.storage),
    opening = next.open();
  await tick();
  next.requests.at(-1).respond(
    automaticRepair(body, 'stopping', {
      stop: { code: 'cancelled', message: 'Cancel requested' },
    }),
  );
  await opening;
  assert.match(next.get('result-issue-status').textContent, /正在停止自动处理/);
  assert.doesNotMatch(next.get('result-issue-status').textContent, /已按你的请求停止/);
  assert.equal(next.get('result-issue-stop').disabled, true);
  assert.ok(next.timers.size > 0);
  const reading = next.get('result-issue-recover').onclick();
  next.requests
    .at(-1)
    .respond(automaticRepair(body, 'stopped', { stop: { code: 'cancelled', message: 'Stopped' } }));
  await reading;
  assert.match(next.get('result-issue-status').textContent, /自动处理已停止.*已按你的请求停止/s);
  assert.equal(next.get('result-issue-stop').hidden, true);
  assert.equal(next.timers.size, 0);
  assert.ok(next.requests.every((request) => request.options.method === 'GET'));
});

test('waiting input and budget stops retain the parent progress route without claiming success', async () => {
  for (const [state, stop, expected] of [
    ['waiting-input', null, /需要你介入一次/],
    ['stopped', { code: 'round-limit', message: 'Limit reached' }, /已达到约定修复轮数/],
    ['stopped', { code: 'deadline', message: 'Budget reached' }, /已达到约定时间上限/],
    ['unknown', { code: 'native-unconfirmed', message: 'Unknown' }, /进展待核对/],
  ]) {
    const c = browser();
    await c.open();
    c.input('result-issue-actual', '待修复问题');
    await c.eligible(cycleAvailability);
    const sending = c.get('result-issue-submit').onclick(),
      request = c.requests.at(-1),
      body = JSON.parse(request.options.body);
    request.respond(automaticRepair(body, state, { stop }));
    await sending;
    assert.match(c.get('result-issue-status').textContent, expected);
    assert.equal(c.get('result-issue-progress').href, '/tasks/change/work#repair=' + body.id);
    assert.doesNotMatch(c.get('result-issue-status').textContent, /待你审阅|已解决|验收通过/);
    assert.equal(c.timers.size > 0, state === 'waiting-input');
  }
});

test('malformed policy offers preserve one-shot recheck semantics', async () => {
  for (const mutation of [
    (value) => (value.maxRounds = 4),
    (value) => (value.maxDurationMs = 1800001),
    (value) => (value.extra = true),
  ]) {
    const offer = structuredClone(cycleAvailability);
    mutation(offer.repairPolicy.selection);
    const c = browser();
    await c.open();
    c.input('result-issue-actual', '问题');
    await c.eligible(offer);
    assert.equal(c.get('result-issue-submit').textContent, '提交修复并复验');
    assert.equal(c.get('result-issue-budget').hidden, true);
    const sending = c.get('result-issue-submit').onclick(),
      request = c.requests.at(-1),
      body = JSON.parse(request.options.body);
    assert.equal(body.repairPolicy, undefined);
    assert.deepEqual(body.verification, recheckSelection);
    request.respond(repair(body, 'completed', { verification: recheck(body, 'finished') }));
    await sending;
  }
});

test('automatic progress observation respects a user-collapsed editor', async () => {
  const c = browser();
  await c.open();
  c.input('result-issue-actual', '确认按钮失效');
  await c.eligible(cycleAvailability);
  const sending = c.get('result-issue-submit').onclick(),
    request = c.requests.at(-1),
    body = JSON.parse(request.options.body);
  request.respond(automaticRepair(body));
  await sending;
  c.get('result-issue-close').onclick();
  assert.equal(c.get('result-issue-editor').hidden, true);
  const observe = [...c.timers.values()].at(-1);
  observe();
  await tick();
  assert.equal(c.requests.at(-1).options.method, 'GET');
  c.requests.at(-1).respond(automaticRepair(body, 'verifying'));
  await tick();
  assert.equal(c.get('result-issue-editor').hidden, true);
  assert.match(c.get('result-issue-status').textContent, /正在检查本轮修复/);
});

test('only an exact unaccepted cancellation response permits an explicit stop retry', async () => {
  for (const variant of [
    'exact',
    'missing-marker',
    'other-task',
    'other-id',
    'other-status',
    'changed-draft',
  ]) {
    const c = browser();
    await c.open();
    c.input('result-issue-actual', '问题仍然存在');
    await c.eligible(cycleAvailability);
    const sending = c.get('result-issue-submit').onclick(),
      request = c.requests.at(-1),
      body = JSON.parse(request.options.body);
    request.respond(automaticRepair(body));
    await sending;
    const stopping = c.get('result-issue-stop').onclick(),
      stop = c.requests.at(-1);
    const rejection = {
      error: 'Owner busy',
      cancelNotRecorded: true,
      taskId: 'change',
      id: body.id,
    };
    if (variant === 'missing-marker') delete rejection.cancelNotRecorded;
    if (variant === 'other-task') rejection.taskId = 'other';
    if (variant === 'other-id') rejection.id = work.id;
    if (variant === 'changed-draft')
      vm.runInContext('resultIssueDraft={...resultIssueDraft}', c.context);
    stop.respond(rejection, variant === 'other-status' ? 400 : 503);
    await stopping;
    assert.equal(c.get('result-issue-stop').disabled, variant !== 'exact', variant);
    assert.equal(
      c.requests.filter((request) => request.path.endsWith('/cancel')).length,
      1,
      'No automatic stop retry',
    );
    if (variant === 'exact') {
      assert.match(c.get('result-issue-status').textContent, /停止请求尚未受理/);
      const retry = c.get('result-issue-stop').onclick();
      assert.equal(c.requests.filter((request) => request.path.endsWith('/cancel')).length, 2);
      c.requests
        .at(-1)
        .respond(
          automaticRepair(body, 'stopping', { stop: { code: 'cancelled', message: 'Requested' } }),
        );
      await retry;
      assert.equal(c.get('result-issue-stop').disabled, true);
    } else assert.match(c.get('result-issue-status').textContent, /停止请求暂未确认/);
  }
});
