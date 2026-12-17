import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { productOverviewScript } from '../dist/review-home-ui.js';
import { startReview } from '../dist/review.js';
import { fixture } from './helpers.mjs';

function home(base = '/tasks/change', zh = false) {
  const elements = new Map();
  let focusCalls = 0;
  const node = () => ({
    children: [],
    textContent: '',
    className: '',
    href: '',
    dataset: {},
    attributes: {},
    classList: {
      toggle() {},
    },
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    },
    removeAttribute(name) {
      delete this.attributes[name];
    },
    focus() {
      focusCalls += 1;
    },
    set innerHTML(_) {
      throw new Error('Home content must be rendered as text');
    },
    append(...items) {
      this.children.push(...items);
    },
    replaceChildren(...items) {
      this.children = items;
    },
  });
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, node());
    return elements.get(id);
  };
  const context = vm.createContext({
    $: get,
    document: {
      activeElement: null,
      createElement: node,
      getElementById: (id) => elements.get(id) ?? null,
      querySelectorAll(selector) {
        if (selector === '.home-progress a') {
          const links = [
            [get('home-materials-link'), 'requirement'],
            [get('home-ai-link'), 'ai'],
            [get('home-review-link'), 'review'],
          ];
          for (const [link, stage] of links) link.dataset.stage = stage;
          return links.map(([link]) => link);
        }
        return [];
      },
    },
    say: (en, cn) => (zh ? cn : en),
    apiBase: base,
    showPanel: (id) => {
      get('selected-panel').textContent = id;
    },
    inspect: (id) => {
      get('inspected-report').textContent = id;
    },
    current: {
      task: {
        mode: 'implementation',
        obligations: [{ checks: ['typecheck', 'unit'] }, { checks: ['unit'] }],
        scenarios: [{ surfaces: ['web', 'service'] }],
      },
      feedback: { records: [] },
    },
  });
  vm.runInContext(productOverviewScript, context);
  const view = {
    changes: [],
    plan: { claims: 1, conditions: 2 },
    scenarios: { declared: 1, targetGaps: 1, surfaces: { web: 1, service: 1, ios: 0 } },
    observations: { listed: 4, failedAssertions: 1, issues: 0, truncated: false },
    feedback: { recordedActive: 0, issues: 0, truncated: false },
    receiptState: 'not-selected',
    selectedClaim: null,
    decision: null,
    applicability: null,
    capabilities: { checks: false },
  };
  return {
    get,
    context,
    focusCalls: () => focusCalls,
    view,
    render: () => {
      context.view = view;
      vm.runInContext('renderProductOverview(view)', context);
    },
    activity: (data, state = 'ready') => {
      context.activityData = data;
      context.activityState = state;
      vm.runInContext('setHomeActivity(activityData,activityState)', context);
    },
  };
}

test('the served production activity loader opens delivery preparation from real HTTP task data', async (t) => {
  const root = await fixture();
  let server;
  t.after(async () => {
    await server?.stop();
    await rm(root, { recursive: true, force: true });
  });
  server = await startReview(root, undefined, { allowHostSetup: true, locale: 'zh-CN' });
  const headers = { Authorization: 'Bearer ' + new URL(server.url).hash.slice(7) };
  const read = async (path) => {
    const response = await fetch(server.origin + path, { headers });
    assert.equal(response.status, 200, path);
    return response.json();
  };
  const response = await fetch(server.origin + '/tasks/change/');
  assert.equal(response.status, 200);
  const html = await response.text();
  const loaderStart = html.indexOf('let hostWorkVersion=');
  const loaderEnd = html.indexOf("$('host-work-refresh').onclick=loadHostWork;", loaderStart);
  assert.ok(loaderStart >= 0 && loaderEnd > loaderStart, 'served activity loader is present');
  const result = await read('/tasks/change/api/delivery');
  const c = home('/tasks/change', true);
  c.context.current = result.delivery;
  Object.assign(c.view, result.overview);
  c.context.clearTimeout = () => {};
  c.context.document.hidden = true;
  const requests = [];
  c.context.api = async (path) => {
    requests.push(path);
    return read('/tasks/change' + path);
  };
  // Exercise the production loader, including its own success-state transition.
  vm.runInContext(html.slice(loaderStart, loaderEnd), c.context);
  c.render();
  assert.equal(c.get('home-next-action').href, '/tasks/change/work');
  await vm.runInContext('loadHostWork()', c.context);
  assert.deepEqual(requests, ['/api/host-work']);
  for (const id of ['home-next-action', 'home-ai-link'])
    assert.equal(c.get(id).href, '/tasks/change/work#delivery=prepare&focus=build');
  assert.equal(c.get('home-next-action').textContent, '准备交付');
  assert.match(c.get('home-next-after').textContent, /不会开始工作/);
  assert.equal(c.get('home-result-action').href, '/tasks/change/results');
});

test('a fresh natural-language requirement keeps delivery intent while pure design and prior work keep their routes', () => {
  for (const [mode, intake, expected] of [
    ['design', { state: 'needs-review' }, '/work#delivery=prepare&focus=build'],
    ['implementation', undefined, '/work#delivery=prepare&focus=build'],
    ['design', undefined, '/work'],
    ['diagnosis', { state: 'needs-review' }, '/work'],
    ['review', undefined, '/work'],
  ]) {
    const c = home('/tasks/change', true);
    c.context.current.task.mode = mode;
    c.context.current.task.intake = intake;
    c.context.current.evidence = { records: [], issues: [], truncated: false };
    c.context.current.feedback = { records: [], issues: [], truncated: false };
    c.view.observations.listed = 0;
    c.activity({ records: [], issues: [], truncated: false });
    c.render();
    assert.equal(c.get('home-next-action').href, '/tasks/change' + expected);
    assert.equal(c.get('home-ai-link').href, '/tasks/change' + expected);
    if (expected.includes('delivery=prepare')) {
      assert.equal(c.get('home-next-action').textContent, '准备交付');
      assert.match(c.get('home-next-after').textContent, /不会开始工作/);
      c.activity({ records: [], issues: [], truncated: true });
      assert.equal(c.get('home-next-action').href, '/tasks/change/work');
      c.activity({
        records: [
          {
            id: 'prior-work',
            kind: 'browser',
            state: 'completed',
            connected: false,
            pendingRequests: 0,
          },
        ],
        issues: [],
        truncated: false,
      });
      assert.equal(c.get('home-next-action').href, '/tasks/change/work');
    }
  }
});

test('home and shared result entries follow the exact delivery and refresh to its record when certainty is lost', () => {
  const c = home('/tasks/change', true);
  c.get('wb-task-results');
  const delivery = {
    id: '77777777-7777-4777-8777-777777777777',
    requestDigest: 'a'.repeat(64),
    inputDigest: 'b'.repeat(64),
    operation: '88888888-8888-4888-8888-888888888888',
    operationReady: true,
    nativeState: 'completed',
    state: 'awaiting-review',
    ownerPresent: false,
    advancing: false,
    pendingRequests: 0,
  };
  c.render();
  c.activity({ records: [], issues: [], truncated: false, deliveryDelegation: delivery });
  for (const id of ['home-result-action', 'home-review-link', 'wb-task-results'])
    assert.equal(c.get(id).href, '/tasks/change/results#work=' + delivery.operation);
  assert.equal(c.get('home-result-action').textContent, '查看本次成果');
  assert.doesNotMatch(c.get('home-result-title').textContent, /完成|通过/);

  c.activity(
    { records: [], issues: [], truncated: false, deliveryDelegation: delivery },
    'unavailable',
  );
  for (const id of ['home-result-action', 'home-review-link', 'wb-task-results'])
    assert.equal(c.get(id).href, '/tasks/change/work#delivery=' + delivery.id);
  assert.equal(c.get('home-result-action').textContent, '核对当前工作');

  c.activity({
    records: [],
    issues: [],
    truncated: false,
    deliveryDelegation: { ...delivery, state: 'unknown' },
  });
  assert.equal(c.get('home-result-action').href, '/tasks/change/work#delivery=' + delivery.id);
});

test('home retains an explicitly selected historical receipt instead of mixing it with current delivery work', () => {
  const c = home('/tasks/change', true);
  const receipt = '.clinx/runs/99999999-9999-4999-8999-999999999999/receipt.json';
  c.context.current.receipt = { path: receipt };
  c.context.current.claim = 'historical';
  c.activity({
    records: [],
    issues: [],
    truncated: false,
    deliveryDelegation: {
      id: '77777777-7777-4777-8777-777777777777',
      requestDigest: 'a'.repeat(64),
      inputDigest: 'b'.repeat(64),
      operation: '88888888-8888-4888-8888-888888888888',
      operationReady: true,
      nativeState: 'completed',
      state: 'awaiting-review',
      ownerPresent: false,
      advancing: false,
      pendingRequests: 0,
    },
  });
  c.render();
  const expected =
    '/tasks/change/results#receipt=' + encodeURIComponent(receipt) + '&claim=historical';
  for (const id of ['home-result-action', 'home-review-link'])
    assert.equal(c.get(id).href, expected);
});

test('home points business decisions to their retained delivery and distinguishes owner loss from continuation', () => {
  const c = home('/tasks/change', true);
  const delivery = {
    id: '77777777-7777-4777-8777-777777777777',
    requestDigest: 'a'.repeat(64),
    inputDigest: 'b'.repeat(64),
    state: 'awaiting-decision',
    ownerPresent: true,
    advancing: true,
    pendingRequests: 0,
  };
  c.activity({ records: [], deliveryDelegation: delivery });
  c.render();
  assert.equal(c.get('home-state').textContent, '需要你确认业务行为');
  assert.equal(c.get('home-next-action').textContent, '回答业务问题');
  assert.equal(c.get('home-next-action').href, '/tasks/change/work#delivery=' + delivery.id);
  assert.match(c.get('home-next-description').textContent, /原预算和权限/);
  c.activity({
    records: [],
    deliveryDelegation: { ...delivery, ownerPresent: false, advancing: false },
  });
  assert.equal(c.get('home-state').textContent, '需要你确认业务行为');
  assert.match(c.get('home-next-description').textContent, /保存答案.*不会自动恢复/);
  c.activity({ records: [], deliveryDelegation: delivery }, 'unavailable');
  assert.equal(c.get('home-state').textContent, '交付状态待核对');
  assert.doesNotMatch(c.get('home-next-action').textContent, /回答/);
});

test('the overview follows the whole investigation between turns and opens its exact completed report', () => {
  const c = home(),
    report = '77777777-7777-4777-8777-777777777777';
  c.activity({
    records: [],
    investigationDelegation: {
      state: 'reading',
      advancing: true,
      scope: 'current-owner',
      ownerPresent: true,
    },
  });
  c.render();
  assert.equal(c.get('home-state').textContent, 'Investigation in progress');
  assert.equal(c.get('home-next-action').textContent, 'Follow investigation');
  assert.equal(c.get('home-next-action').href, '/tasks/change/work');
  assert.equal(c.get('home-ai-state').textContent, 'Investigation in progress');
  assert.equal(c.get('home-first-run').hidden, true);
  c.activity({
    records: [],
    investigationDelegation: {
      state: 'unknown',
      advancing: false,
      scope: 'single-archive',
      ownerPresent: false,
    },
  });
  assert.equal(c.get('home-state').textContent, 'Investigation status needs review');
  assert.equal(c.get('home-next-action').textContent, 'Review status');
  assert.equal(c.get('home-status').dataset.tone, 'attention');
  c.activity({
    records: [],
    investigationDelegation: {
      state: 'completed',
      advancing: false,
      scope: 'last-owner',
      ownerPresent: true,
      latestReport: { operation: report, reportDigest: 'a'.repeat(64) },
    },
  });
  assert.equal(c.get('home-next-action').href, '/tasks/change/investigation#operation=' + report);
  assert.equal(c.get('home-state').textContent, 'AI investigation ready to review');
});

test('home business waiting names the decision count and opens the exact report in both languages', () => {
  const reference = {
    operation: '77777777-7777-4777-8777-777777777777',
    reportDigest: 'a'.repeat(64),
  };
  for (const zh of [false, true]) {
    const c = home('/tasks/change', zh);
    c.activity({
      records: [],
      investigationDelegation: {
        state: 'waiting',
        scope: 'current-owner',
        advancing: true,
        ownerPresent: true,
        origin: reference,
        latestReport: reference,
        decisionWait: { ...reference, questionIndices: [0, 2] },
      },
    });
    c.render();
    assert.equal(
      c.get('home-state').textContent,
      zh ? '需要你确认 2 项业务问题' : 'Your confirmation is needed for 2 business questions',
    );
    assert.equal(
      c.get('home-next-action').href,
      '/tasks/change/investigation#operation=' + reference.operation + '&follow=1',
    );
    assert.equal(c.get('home-ai-link').href, c.get('home-next-action').href);
    assert.equal(c.get('home-ai-link').dataset.state, 'attention');
    assert.equal(c.get('product-overview').dataset.decisionState, 'needs-input');
    assert.doesNotMatch(c.get('home-next-action').href, /agent|continuation/);
    c.activity({
      records: [],
      investigationDelegation: {
        state: 'waiting',
        scope: 'current-owner',
        advancing: true,
        ownerPresent: true,
        origin: reference,
      },
    });
    assert.equal(
      c.get('home-next-action').href,
      '/tasks/change/work',
      'legacy waiting never infers a business report',
    );
  }
});

test('workbench keeps missing targets and historical failures visible without blocking implementation', () => {
  const c = home();
  c.render();
  assert.equal(c.get('home-state').textContent, 'Ready to continue');
  assert.equal(c.get('home-status').dataset.tone, 'neutral');
  assert.equal(c.get('home-ai-link').attributes['aria-current'], 'step');
  assert.equal(c.get('home-materials-link').attributes['aria-current'], undefined);
  assert.match(c.get('home-next-after').textContent, /Preparing context does not start work/);
  assert.equal(c.get('home-checks').textContent, 2);
  assert.equal(c.get('home-next-action').href, '/tasks/change/work');
  assert.match(c.get('home-target-note').textContent, /Unspecified verification targets: 1/);
  assert.match(c.get('home-target-note').textContent, /configured checks can continue/);
  assert.equal(c.get('home-surfaces').children.length, 2);
  assert.equal(c.get('home-surfaces').children[0].href, '/tasks/change/scenarios?surface=web');
  assert.match(c.get('home-surfaces').children[0].children[2].textContent, /1 targets unspecified/);
  assert.match(c.get('home-index-note').textContent, /not completed delivery/);
  assert.match(c.get('home-history-note').textContent, /1 historical observations report failure/);
  assert.equal(c.get('home-todos').children.length, 0);
  assert.equal(c.get('home-observations-link').href, '/tasks/change/observations');
  assert.equal(c.get('home-conditions-link').href, '/tasks/change/plan');
  assert.equal(c.get('home-check-action').textContent, 'View checks');
  assert.equal(c.get('home-queue').hidden, false);
  assert.equal(c.get('home-queue-list').children.length, 2);
  assert.match(
    c.get('home-queue-list').children[0].children[1].children[0].textContent,
    /Prepare the missing verification targets/,
  );
  c.view.capabilities.checks = true;
  c.render();
  assert.equal(c.get('home-check-action').textContent, 'Run project checks');
  assert.equal(c.get('home-check-action').href, '/tasks/change/execution');
});

test('the overview enters configured native work directly without changing context-review or live-operation routes', () => {
  const c = home();
  c.view.capabilities.hostTurns = true;
  c.render();
  c.activity({ records: [], issues: [], truncated: false });
  assert.equal(c.get('home-next-action').href, '/tasks/change/work');
  assert.equal(c.get('home-ai-link').href, '/tasks/change/work');
  c.view.changes = ['Inputs changed'];
  c.render();
  assert.equal(c.get('home-next-action').href, '/tasks/change/work#focus=discover');
  c.view.changes = [];
  c.view.capabilities.hostTurns = false;
  c.render();
  assert.equal(c.get('home-next-action').href, '/tasks/change/work');
  assert.equal(c.get('home-ai-link').href, '/tasks/change/work');
});

test('changed inputs and active feedback take priority; local actions retain task context', () => {
  const c = home();
  c.view.changes = ['Changed context'];
  c.view.feedback.recordedActive = 2;
  c.render();
  assert.equal(c.get('home-state').textContent, 'Task context changed');
  assert.equal(c.get('home-status').dataset.tone, 'attention');
  assert.equal(c.get('home-materials-link').attributes['aria-current'], 'step');
  assert.equal(c.get('home-next-action').href, '/tasks/change/work#focus=discover');
  c.view.changes = [];
  c.render();
  assert.equal(c.get('home-state').textContent, 'Problem needs follow-up');
  assert.equal(c.get('home-review-link').attributes['aria-current'], 'step');
  assert.equal(c.get('home-next-action').href, '#view=feedback');
  let prevented = false;
  c.get('home-next-action').onclick({
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.equal(c.get('selected-panel').textContent, 'feedback-panel');
  c.get('home-feedback-link').onclick({ preventDefault() {} });
  assert.equal(c.get('selected-panel').textContent, 'feedback-panel');
});

test('a saved blocked handoff remains visible, literal and complete without claiming a live state', () => {
  const c = home('/tasks/change', true);
  const note = {
    state: 'blocked',
    summary: '<img onerror=bad> Previous work',
    next: '核对参数，再继续实现',
    blockers: ['分页约定待确认', '错误状态待确认', '需要核对数据', '保留第四条阻塞'],
  };
  c.context.current.checkpoint = { createdAt: '2026-10-16T08:00:00.000Z', note };
  c.render();
  c.activity({ records: [], issues: [], truncated: false });
  assert.equal(c.get('home-state').textContent, '交接记录有阻塞');
  assert.equal(c.get('home-status').dataset.tone, 'attention');
  assert.match(c.get('home-next-description').textContent, /分页约定待确认.*另有阻塞：3/);
  assert.match(c.get('home-next-blockers').textContent, /分页约定待确认.*另有阻塞：3/);
  assert.equal(c.get('home-next-action').href, '#home-handoff');
  assert.equal(c.get('home-next-action').textContent, '查看阻塞与下一步');
  assert.equal(c.get('home-first-run').hidden, true);
  assert.equal(c.get('home-handoff-summary').textContent, note.summary);
  assert.equal(c.get('home-handoff-blockers').children.length, 4);
  assert.equal(c.get('home-handoff-blockers').children[3].textContent, note.blockers[3]);
  assert.equal(c.get('home-next-handoff').hidden, true);
  c.get('home-next-action').onclick({ preventDefault() {} });
  assert.equal(c.get('home-handoff').open, true);
  assert.equal(c.focusCalls(), 1);
  c.view.changes = ['Changed input'];
  c.render();
  assert.equal(c.get('home-state').textContent, '任务依据已变化');
  assert.equal(c.get('home-next-blockers').hidden, true);
  assert.match(c.get('home-handoff-basis').textContent, /已有变化/);
  c.activity({ records: [{ id: 'live', kind: 'browser', connected: true, pendingRequests: 1 }] });
  assert.equal(c.get('home-state').textContent, '需要你处理');
  assert.equal(c.get('home-next-action').href, '/tasks/change/agent#operation=live');
  delete c.context.current.checkpoint;
  c.render();
  assert.equal(c.get('home-handoff').hidden, true);
  assert.equal(c.get('home-handoff-summary').textContent, '');
  assert.equal(c.get('home-handoff-blockers').children.length, 0);
  assert.equal(c.get('home-next-handoff').hidden, true);
});

test('first-use guidance only appears after complete empty activity reads and never replaces saved work', () => {
  const c = home();
  c.render();
  assert.equal(c.get('home-first-run').hidden, true);
  c.activity({ records: [], issues: [], truncated: false });
  assert.equal(c.get('home-first-run').hidden, false);
  c.activity(null, 'unavailable');
  assert.equal(c.get('home-first-run').hidden, true);
  c.activity({ records: [], issues: [{ error: 'Unreadable' }], truncated: false });
  assert.equal(c.get('home-first-run').hidden, true);
  c.activity({ records: [], issues: [], truncated: true });
  assert.equal(c.get('home-first-run').hidden, true);
  c.activity({ records: [], issues: [], truncated: false });
  c.context.current.checkpoint = {
    createdAt: '2026-10-16T08:00:00Z',
    note: { state: 'handoff', summary: 'Saved work', next: 'Review changes', blockers: [] },
  };
  c.render();
  assert.equal(c.get('home-first-run').hidden, true);
  assert.equal(c.get('home-next-title').textContent, 'Pick up the recorded next step');
  assert.equal(c.get('home-next-blockers').hidden, true);
});

test('incomplete indexes and no plan stay visible without replacing mode-specific continuation', () => {
  const c = home('');
  c.view.scenarios.targetGaps = 0;
  c.context.current.task.scenarios[0].target = { identity: 'Recorded only' };
  c.view.observations.failedAssertions = 0;
  c.view.feedback.truncated = true;
  c.render();
  assert.equal(c.get('home-next-action').href, '/work');
  assert.match(c.get('home-index-note').textContent, /Partial record index/);
  assert.match(c.get('home-feedback-note').textContent, /only partially read/);
  assert.equal(c.get('home-feedback-all').href, '#view=feedback');
  c.view.feedback.truncated = false;
  c.render();
  assert.equal(c.get('home-next-action').href, '/work');
  assert.match(c.get('home-surfaces').children[0].children[2].textContent, /execution to review/);
  c.view.plan.claims = 0;
  c.context.current.task.mode = 'design';
  c.render();
  assert.equal(c.get('home-next-action').href, '/work');
  c.view.scenarios.declared = 0;
  c.view.scenarios.surfaces = {};
  c.render();
  assert.equal(c.get('home-surfaces-empty').hidden, false);
  vm.runInContext('renderProductOverview(null)', c.context);
  assert.equal(c.get('product-overview').hidden, true);
});

test('surface text stays literal and the Chinese workbench uses localized action labels', () => {
  const c = home('/tasks/change', true);
  const literal = '<img src=x onerror=alert(1)>';
  c.view.scenarios.surfaces = { [literal]: 1 };
  c.render();
  assert.equal(c.get('home-surfaces').children[0].children[0].textContent, literal);
  assert.equal(c.get('home-next-action').textContent, '准备 AI 工作');
  assert.equal(c.get('home-check-action').textContent, '查看工程检查');
  assert.equal(c.get('home-surfaces').children[0].innerHTML, undefined);
});

test('original feedback titles stay literal and original report IDs open without another lookup', () => {
  const c = home(),
    title = '<img src=x onerror=alert(1)> Original mismatch',
    id = 'original-panel';
  c.context.current.feedback.records = [
    { id, recordedState: 'investigating', report: { title } },
    { id: 'resolved-report', recordedState: 'resolved', report: { title: 'Historical report' } },
  ];
  c.view.feedback.recordedActive = 1;
  c.render();
  assert.equal(c.get('home-next-description').textContent, title);
  assert.equal(c.get('home-next-action').href, '/tasks/change/#feedback=original-panel');
  assert.equal(c.get('home-todos').children.length, 1);
  const problem = c.get('home-todos').children[0];
  assert.equal(problem.children[0].children[0].textContent, title);
  assert.equal(problem.innerHTML, undefined);
  assert.equal(problem.href, '/tasks/change/#feedback=original-panel');
  for (const action of [c.get('home-next-action'), problem]) {
    action.onclick({ preventDefault() {} });
    assert.equal(c.get('selected-panel').textContent, 'feedback-panel');
    assert.equal(c.get('inspected-report').textContent, id);
  }
});

test('only connected work offers live actions and pending input takes priority over other tasks', () => {
  const c = home();
  c.view.changes = ['Changed inputs'];
  c.view.feedback.recordedActive = 1;
  c.render();
  c.activity({
    records: [
      {
        id: 'historical',
        kind: 'terminal',
        state: 'unknown',
        connected: false,
        pendingRequests: 2,
      },
      { id: 'connected', kind: 'browser', state: 'running', connected: true, pendingRequests: 0 },
      { id: 'waiting', kind: 'browser', state: 'running', connected: true, pendingRequests: 1 },
    ],
  });
  assert.equal(c.get('home-next-action').href, '/tasks/change/agent#operation=waiting');
  assert.equal(c.get('home-next-action').textContent, 'Review request');
  assert.equal(c.get('home-state').textContent, 'Needs your input');
  assert.equal(c.get('home-status').dataset.tone, 'attention');
  assert.match(c.get('home-live-note').textContent, /Connected operations in this instance: 2/);
  c.view.changes = [];
  c.view.feedback.recordedActive = 0;
  c.activity({
    records: [
      { id: 'old-failure', kind: 'browser', state: 'failed', connected: false, pendingRequests: 0 },
      {
        id: 'historical',
        kind: 'terminal',
        state: 'unknown',
        connected: false,
        pendingRequests: 2,
      },
    ],
    truncated: true,
  });
  assert.equal(c.get('home-next-action').href, '/tasks/change/work');
  assert.match(c.get('home-live-note').textContent, /No live AI connection/);
  assert.match(c.get('home-activity-note').textContent, /history is incomplete/);
  c.activity(null, 'unavailable');
  assert.equal(c.get('home-state').textContent, 'Ready to continue');
  assert.match(c.get('home-live-note').textContent, /state unavailable/);
  assert.doesNotMatch(c.get('home-live-note').textContent, /No live/);
});

test('only an evaluated current result becomes the primary review action and stale evidence is not promoted', () => {
  const c = home();
  c.view.receiptState = 'evaluated';
  c.view.applicability = 'current';
  c.view.decision = 'supported';
  c.view.selectedClaim = 'local';
  c.render();
  assert.equal(c.get('home-state').textContent, 'Result is ready for review');
  assert.equal(c.get('home-status').dataset.tone, 'review');
  assert.equal(c.get('home-review-link').attributes['aria-current'], 'step');
  assert.equal(c.get('home-next-action').href, '/tasks/change/results');
  assert.equal(c.get('home-result-title').textContent, 'Evidence supports the selected claim');
  assert.match(c.get('home-result-scope').textContent, /local.*Other claims are not assessed/);
  c.context.current.receipt = { path: '.clinx/runs/selected/receipt.json' };
  c.context.current.claim = 'local';
  c.render();
  assert.equal(
    c.get('home-next-action').href,
    '/tasks/change/results#receipt=.clinx%2Fruns%2Fselected%2Freceipt.json&claim=local',
  );
  assert.equal(c.get('home-result-action').href, c.get('home-next-action').href);
  c.view.applicability = 'stale';
  c.render();
  assert.equal(c.get('home-next-action').href, '/tasks/change/work');
  assert.equal(c.get('home-result-title').textContent, 'Result needs applicability review');
  assert.doesNotMatch(c.get('home-result-title').textContent, /supports|passed|complete/i);
  c.view.receiptState = 'unreadable';
  c.render();
  assert.equal(c.get('home-result-title').textContent, 'Selected run unavailable');
  assert.equal(c.get('home-next-action').href, '/tasks/change/work');
  c.view.receiptState = 'not-selected';
  c.render();
  assert.equal(c.get('home-result-title').textContent, 'Choose a run to see its result');
});

test('served workbench navigation preserves task routes and every page script CSP', async (t) => {
  const root = await fixture();
  const server = await startReview(root, undefined, { locale: 'zh-CN' });
  t.after(() => server.stop());
  const routes = [
    '',
    'agreement',
    'scenarios',
    'plan',
    'execution',
    'results',
    'observations',
    'continuation',
    'work',
    'connections',
    'attachment',
    'scenario-observations',
    'agent',
    'comparison',
    'diagnostic-comparison',
  ];
  for (const route of routes) {
    const response = await fetch(server.origin + '/tasks/change/' + route);
    const html = await response.text();
    assert.equal(response.status, 200, route);
    const bodyClasses = /<body[^>]*class="([^"]*)"/.exec(html)?.[1].split(/\s+/) ?? [];
    assert.ok(bodyClasses.includes('clinx-app'));
    assert.equal(bodyClasses.includes('wb-task-overview'), route === '');
    assert.match(html, /href="\/tasks\/change\/scenarios"/);
    assert.match(html, /aria-current="page"/);
    assert.ok(!html.includes(root));
    assert.ok(!html.includes('Fixture change'));
    assert.ok(!html.includes(new URL(server.url).hash.slice(7)));
    for (const script of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      new vm.Script(script[1]);
      const hash = createHash('sha256').update(script[1]).digest('base64');
      assert.ok(
        response.headers.get('content-security-policy').includes(`'sha256-${hash}'`),
        route,
      );
    }
  }
  const workspaceResponse = await fetch(server.origin);
  const workspace = await workspaceResponse.text();
  assert.equal(workspaceResponse.status, 200);
  assert.match(workspace, /<html[^>]*lang="zh-CN"[^>]*data-mode="local"/);
  assert.match(workspace, /<script type="module" src="\/product-assets\/app\.js"><\/script>/);
  assert.match(workspace, /href="\/product-assets\/style\.css"/);
  assert.match(workspaceResponse.headers.get('content-security-policy'), /script-src 'self'/);
  assert.doesNotMatch(workspaceResponse.headers.get('content-security-policy'), /unsafe-inline/);
  assert.doesNotMatch(workspace, /<script>/);
  assert.doesNotMatch(workspace, /href="\/scenarios"/);
  assert.ok(!workspace.includes(root));
  assert.ok(!workspace.includes('Fixture change'));
  assert.ok(!workspace.includes(new URL(server.url).hash.slice(7)));
  for (const path of ['/product-assets/app.js', '/product-assets/style.css']) {
    const asset = await fetch(server.origin + path);
    assert.equal(asset.status, 200, path);
    assert.match(asset.headers.get('content-type'), path.endsWith('.js') ? /javascript/ : /css/);
  }
  const legacyResponse = await fetch(server.origin + '/legacy');
  const legacy = await legacyResponse.text();
  assert.equal(legacyResponse.status, 200);
  assert.match(legacy, /我的工作/);
  assert.doesNotMatch(legacy, /href="\/scenarios"/);
  for (const script of legacy.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    new vm.Script(script[1]);
    const hash = createHash('sha256').update(script[1]).digest('base64');
    assert.ok(legacyResponse.headers.get('content-security-policy').includes(`'sha256-${hash}'`));
  }
  assert.equal((await fetch(server.origin + '/tasks/change/api/delivery')).status, 401);
  const fixed = await startReview(root, 'change');
  t.after(() => fixed.stop());
  const fixedHtml = await (await fetch(fixed.origin)).text();
  assert.match(fixedHtml, /href="\/scenarios"/);
  assert.doesNotMatch(fixedHtml, /class="wb-workspace-crumb"|id="wb-new-requirement"/);
});

test('activity links keep original identities, show recorded outcomes literally and keep live requests first', () => {
  const c = home();
  c.context.current.evidence = {
    records: [
      {
        id: 'original-observation',
        observation: {
          summary: '<img src=x> Recorded mismatch',
          observedAt: '2026-10-14T12:00:00Z',
          outcome: 'fail',
        },
      },
    ],
  };
  c.context.current.feedback.records = [
    {
      id: 'original-report',
      recordedState: 'resolved',
      report: { title: 'Recorded resolution', reportedAt: '2026-10-14T11:00:00Z' },
    },
  ];
  c.render();
  c.activity({
    records: [
      {
        id: 'waiting-operation',
        kind: 'browser',
        state: 'submitted',
        connected: true,
        pendingRequests: 1,
        createdAt: '2026-10-12T12:00:00Z',
      },
      {
        id: 'older-operation',
        kind: 'terminal',
        state: 'completed',
        connected: false,
        pendingRequests: 0,
        createdAt: '2026-10-12T11:00:00Z',
      },
    ],
  });
  const rows = c.get('home-activity-list').children;
  assert.equal(rows[0].href, '/tasks/change/agent#operation=waiting-operation');
  assert.equal(rows[1].href, '/tasks/change/observations#observation=original-observation');
  assert.equal(rows[1].children[1].children[0].textContent, '<img src=x> Recorded mismatch');
  assert.match(rows[1].children[1].children[1].textContent, /Reported failure/);
  assert.equal(rows[2].href, '/tasks/change/#feedback=original-report');
  rows[2].onclick({ preventDefault() {} });
  assert.equal(c.get('inspected-report').textContent, 'original-report');
  assert.equal(rows[3].href, '/tasks/change/continuation#operation=older-operation');
  assert.equal(c.get('home-activity-more').hidden, false);
  c.get('home-activity-more').onclick();
  const expandedRows = c.get('home-activity-list').children;
  assert.equal(expandedRows[3].hidden, false);
  assert.match(expandedRows[3].children[1].children[0].textContent, /AI turn completed/);
  assert.doesNotMatch(expandedRows[3].children[1].children[0].textContent, /delivery|accepted/i);
  c.activity(null, 'unavailable');
  assert.equal(c.get('home-activity-list').children.length, 2);
  assert.doesNotMatch(c.get('home-ai-state').textContent, /connected|completed/i);
});

test('home links open the same feedback and report views in another tab without hidden panel memory', () => {
  const c = home();
  c.view.capabilities.feedback = true;
  c.render();
  assert.equal(c.get('home-report-action').href, '#view=report');
  assert.equal(c.get('home-feedback-all').href, '#view=feedback');
  assert.equal(c.get('home-activity-all').href, '#host-work-history');
  let prevented = false;
  c.get('home-activity-all').onclick({
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.equal(c.get('host-work-history').open, true);
});

test('expanding activity exposes every read record beyond the former five-row limit and preserves incomplete coverage', () => {
  const c = home();
  c.render();
  const records = Array.from({ length: 9 }, (_, i) => ({
    id: 'saved-' + i,
    kind: 'terminal',
    state: 'completed',
    connected: false,
    pendingRequests: 0,
    createdAt: new Date(Date.UTC(2026, 9, 14, i)).toISOString(),
  }));
  c.activity({ records, issues: [], truncated: false });
  assert.equal(c.get('home-activity-list').children.filter((row) => !row.hidden).length, 3);
  assert.match(c.get('home-activity-coverage').textContent, /3 of 9/);
  c.get('home-activity-more').onclick();
  const rows = c.get('home-activity-list').children;
  assert.equal(rows.filter((row) => !row.hidden).length, 9);
  assert.equal(rows[8].href, '/tasks/change/continuation#operation=saved-0');
  assert.match(c.get('home-activity-coverage').textContent, /all 9.*records read/);
  c.activity({ records, issues: [], truncated: true });
  assert.match(c.get('home-activity-coverage').textContent, /incomplete/);
  c.get('home-activity-more').onclick();
  assert.equal(c.get('home-activity-list').children.filter((row) => !row.hidden).length, 3);
  assert.match(c.get('home-activity-coverage').textContent, /incomplete/);
});

test('unchanged AI activity polling keeps existing activity links focusable in place', () => {
  const c = home();
  c.render();
  const index = {
    records: [
      {
        id: 'active',
        kind: 'browser',
        state: 'submitted',
        connected: true,
        pendingRequests: 0,
        createdAt: '2026-10-14T10:00:00Z',
      },
    ],
  };
  c.activity(index);
  const row = c.get('home-activity-list').children[0];
  c.activity(structuredClone(index));
  assert.equal(c.get('home-activity-list').children[0], row);
});

test('unchanged follow-up polling does not duplicate suggestions and changed facts retain focus', () => {
  const c = home();
  c.render();
  const list = c.get('home-queue-list');
  assert.equal(list.children.length, 2);
  const first = list.children[0];
  c.context.document.activeElement = first;
  c.render();
  assert.equal(list.children.length, 2);
  assert.equal(list.children[0], first);

  c.view.observations.failedAssertions = 0;
  c.render();
  assert.equal(list.children.length, 1);
  assert.equal(list.children[0].href, first.href);
  assert.ok(c.focusCalls() > 0);
});

test('home explains changed inputs in place and keeps the primary action explicit without replacing a live decision', () => {
  const c = home('/tasks/change', true);
  c.view.changes = [
    'Contract or referenced design changed',
    'Declared source inputs changed',
    '<custom input> changed',
  ];
  c.render();
  assert.equal(c.get('home-changes').hidden, false);
  assert.equal(c.get('home-changes').open, true);
  assert.deepEqual(
    c.get('home-changes-list').children.map((node) => node.textContent),
    ['需求或引用的设计资料有变化', '工程文件有变化', '<custom input> changed'],
  );
  assert.equal(c.get('home-next-action').textContent, '继续调查变化');
  assert.equal(c.get('home-next-action').href, '/tasks/change/work#focus=discover');
  assert.equal(c.get('home-changes-continue').hidden, true);
  c.activity({
    records: [{ id: 'waiting', kind: 'browser', connected: true, pendingRequests: 1 }],
  });
  assert.equal(c.get('home-next-action').href, '/tasks/change/agent#operation=waiting');
  const changeAction = c
    .get('home-queue-list')
    .children.find((node) => node.href === '#home-changes');
  assert.ok(changeAction);
  c.get('home-changes').open = false;
  changeAction.onclick({ preventDefault() {} });
  assert.equal(c.get('selected-panel').textContent, 'overview-panel');
  assert.equal(c.get('home-changes').open, true);
  assert.equal(c.get('home-changes-continue').hidden, false);
  c.view.changes = [];
  c.render();
  assert.equal(c.get('home-changes').hidden, true);
  assert.equal(c.get('home-changes-list').children.length, 0);
});

const inquiryHomeId = '11111111-1234-4234-8234-123456789abc',
  inquiryHomeInitial = '22222222-1234-4234-8234-123456789abc',
  inquiryHomeReport = '33333333-1234-4234-8234-123456789abc';
function homeInquiryIndex(change = {}) {
  const parent = {
    kind: 'requirement-inquiry',
    id: inquiryHomeId,
    taskId: 'change',
    inputDigest: 'a'.repeat(64),
    expectedPreviewDigest: 'b'.repeat(64),
    initialOperation: inquiryHomeInitial,
    state: 'investigating',
    ownerPresent: true,
    advancing: true,
    currentOperation: {
      id: inquiryHomeReport,
      stage: 'investigate',
      requestReady: false,
      state: null,
    },
    requirement: { operation: inquiryHomeInitial, proposalDigest: 'c'.repeat(64) },
    investigation: null,
    latestReport: null,
    delegation: null,
    preludeOperations: [
      { id: inquiryHomeInitial, stage: 'requirement', requestDigest: 'd'.repeat(64) },
    ],
    budget: {
      nativeTurnsUsed: 2,
      nativeTurnsLimit: 6,
      reads: 0,
      bytes: 0,
      expiresAt: '2026-01-01T00:15:00.000Z',
    },
    message: 'internal text',
    issue: null,
    ...change,
  };
  return {
    records: [
      {
        id: inquiryHomeInitial,
        kind: 'browser',
        host: 'codex',
        state: 'completed',
        createdAt: '2026-01-01T00:00:00.000Z',
        connected: false,
        pendingRequests: 0,
        requestDigest: 'd'.repeat(64),
        inquiry: { id: parent.id, inputDigest: parent.inputDigest, stage: 'requirement' },
      },
    ],
    requirementInquiry: parent,
    requirementInquiryIssue: null,
    issues: [],
    truncated: false,
  };
}
test('homepage follows one exact inquiry through claim-only progress to result, without treating native completion as delivery', () => {
  const c = home('/tasks/change', true);
  c.activity(homeInquiryIndex());
  c.render();
  assert.equal(c.get('home-next-action').href, '/tasks/change/work#inquiry=' + inquiryHomeId);
  assert.match(c.get('home-state').textContent, /查证/);
  assert.equal(c.get('home-activity-list').children.length, 1);
  c.activity(
    homeInquiryIndex({
      state: 'completed',
      advancing: false,
      currentOperation: null,
      latestReport: { operation: inquiryHomeReport, reportDigest: 'e'.repeat(64) },
    }),
  );
  assert.equal(
    c.get('home-next-action').href,
    '/tasks/change/investigation#operation=' +
      inquiryHomeReport +
      '&reportDigest=' +
      'e'.repeat(64),
  );
  assert.match(c.get('home-state-note').textContent, /不代表完成实施或业务验收/);
  c.view.feedback.recordedActive = 1;
  c.render();
  assert.equal(c.get('home-next-action').href, '#view=feedback');
  assert.ok(
    c.get('home-activity-list').children.some((item) => item.href.includes(inquiryHomeReport)),
  );
});
test('homepage preserves exact parent identity on lost observation and keeps unmatched originals separately visible', () => {
  const c = home(),
    data = homeInquiryIndex();
  data.records.push({
    ...data.records[0],
    id: inquiryHomeReport,
    inquiry: { ...data.records[0].inquiry, inputDigest: '0'.repeat(64) },
  });
  c.activity(data);
  c.render();
  assert.equal(c.get('home-activity-list').children.length, 2);
  c.activity(data, 'unavailable');
  assert.equal(c.get('home-next-action').href, '/tasks/change/work#inquiry=' + inquiryHomeId);
  assert.match(c.get('home-state-note').textContent, /No work is replayed/);
  assert.doesNotMatch(c.get('home-state-note').textContent, /system continues/);
  const invalid = homeInquiryIndex({ taskId: 'other' });
  c.activity(invalid);
  assert.equal(c.get('home-next-action').href, '/tasks/change/work');
  assert.equal(
    c.get('home-activity-list').children.length,
    1,
    'wrong-task summary cannot absorb the native record',
  );
});
test('homepage completed inquiry with no investigation links the exact original proposal, never a guessed latest record', () => {
  const c = home();
  c.activity(homeInquiryIndex({ state: 'completed', advancing: false, currentOperation: null }));
  c.render();
  assert.equal(
    c.get('home-next-action').href,
    '/tasks/change/agreement#proposalOperation=' + inquiryHomeInitial,
  );
  assert.match(c.get('home-state').textContent, /understanding ready to review/);
});
test('homepage opens an independent pending investigation rather than the older completed parent result', () => {
  const c = home(),
    data = homeInquiryIndex({
      state: 'completed',
      advancing: false,
      currentOperation: null,
      latestReport: { operation: inquiryHomeReport, reportDigest: 'e'.repeat(64) },
    }),
    independent = '44444444-1234-4234-8234-123456789abc';
  data.investigationDelegation = {
    state: 'completed',
    latestReport: data.requirementInquiry.latestReport,
  };
  data.investigationSummary = {
    state: 'available',
    sourceReview: 'not-performed',
    operation: independent,
    choiceState: 'none',
  };
  c.activity(data);
  c.render();
  assert.equal(
    c.get('home-next-action').href,
    '/tasks/change/investigation#operation=' + independent,
  );
  assert.ok(
    c.get('home-queue-list').children.some((item) => item.href.includes(inquiryHomeReport)),
    'original parent findings remain secondary',
  );
});

const activeRepair = {
  id: '55555555-5555-4555-8555-555555555555',
  requestDigest: 'd'.repeat(64),
  feedbackId: 'checkout-problem',
  activeFeedback: true,
  createdAt: '2026-10-23T09:00:00Z',
  state: 'completed',
  connected: false,
  verification: { state: 'running', issue: null },
};
function completedRepair(record = activeRepair, applicability = 'current', decision = 'supported') {
  const execution = '66666666-6666-4666-8666-666666666666',
    work = { id: record.id, digest: 'e'.repeat(64) };
  return {
    ...record,
    verification: {
      state: 'finished',
      issue: null,
      execution,
      work,
      result: {
        request: { input: { id: execution, work } },
        receiptAvailable: true,
        receiptIssue: null,
      },
      delivery: {
        receipt: { state: 'evaluated', verdict: { applicability, decision } },
        obligations: [],
      },
    },
  };
}

test('home follows repair through automatic checks and opens the exact result without asking for another start', () => {
  const c = home('/tasks/change', true);
  c.view.feedback.recordedActive = 1;
  c.activity({
    records: [],
    feedbackRepairs: { records: [activeRepair], issues: [], truncated: false },
  });
  c.render();
  assert.equal(c.get('home-state').textContent, '正在复验修复结果');
  assert.equal(c.get('home-status').dataset.tone, 'running');
  assert.equal(c.get('home-next-action').href, '/tasks/change/work#repair=' + activeRepair.id);
  c.activity({
    records: [],
    feedbackRepairs: { records: [completedRepair(activeRepair)], issues: [], truncated: false },
  });
  assert.equal(c.get('home-state').textContent, '复验结果可供审阅');
  assert.equal(c.get('home-status').dataset.tone, 'review');
  assert.match(c.get('home-next-description').textContent, /业务验收仍由你决定/);
  assert.equal(
    c.get('home-next-action').href,
    '/tasks/change/results#work=' +
      activeRepair.id +
      '&execution=66666666-6666-4666-8666-666666666666',
  );
});

test('home distinguishes failed stale unreadable and unavailable recheck results', () => {
  for (const [record, title, tone] of [
    [completedRepair(activeRepair, 'current', 'failed'), '复验发现问题', 'danger'],
    [completedRepair(activeRepair, 'stale'), '复验结果已不适用于当前版本', 'attention'],
    [
      {
        ...completedRepair(),
        verification: {
          ...completedRepair().verification,
          delivery: { receipt: { state: 'unreadable' } },
        },
      },
      '复验结果暂不可读',
      'attention',
    ],
    [{ ...activeRepair, verification: { state: 'unknown' } }, '复验状态尚未确认', 'attention'],
  ]) {
    const c = home('/tasks/change', true);
    c.view.feedback.recordedActive = 1;
    c.activity({ records: [], feedbackRepairs: { records: [record] } });
    c.render();
    assert.equal(c.get('home-state').textContent, title);
    assert.equal(c.get('home-status').dataset.tone, tone);
  }
});

test('failed home refresh does not continue presenting a retained repair as running', () => {
  const c = home('/tasks/change', true),
    data = { records: [], feedbackRepairs: { records: [activeRepair] } };
  c.view.feedback.recordedActive = 1;
  c.activity(data);
  c.render();
  c.activity(data, 'unavailable');
  assert.equal(c.get('home-state').textContent, '修复进展待核对');
  assert.equal(c.get('home-status').dataset.tone, 'attention');
  assert.equal(c.get('product-overview').dataset.decisionState, 'reconcile');
});

test('closed repair history does not replace current tasks, and unselected checks show output only', () => {
  const c = home('/tasks/change', true);
  c.activity({
    records: [],
    feedbackRepairs: { records: [{ ...activeRepair, activeFeedback: false }] },
  });
  c.render();
  assert.notEqual(c.get('home-state').textContent, '正在复验修复结果');
  c.activity({
    records: [],
    feedbackRepairs: { records: [{ ...activeRepair, verification: { state: 'not-selected' } }] },
  });
  assert.equal(c.get('home-next-action').textContent, '查看本轮产出');
  assert.equal(c.get('home-next-action').href, '/tasks/change/results#work=' + activeRepair.id);
});

test('partial repair history shows a review prompt and preserves the original link instead of an old result', () => {
  for (const partial of [{ truncated: true }, { issues: [{ error: 'archive missing' }] }]) {
    const c = home('/tasks/change', true),
      old = completedRepair();
    c.activity({ records: [], feedbackRepairs: { records: [old], ...partial } });
    c.render();
    assert.equal(c.get('home-state').textContent, '修复进展待核对');
    assert.equal(c.get('home-status').dataset.tone, 'attention');
    assert.match(c.get('home-next-description').textContent, /旧结果/);
    assert.equal(c.get('home-next-action').href, '/tasks/change/work#repair=' + old.id);
    assert.equal(c.get('product-overview').dataset.decisionState, 'reconcile');
  }
});

test('home prefers a precisely bound owner repair over historical completion despite truncated history', () => {
  const c = home('/tasks/change', true),
    old = completedRepair({ ...activeRepair, id: '77777777-7777-4777-8777-777777777777' });
  c.activity({
    records: [],
    feedbackRepairs: {
      records: [old, activeRepair],
      truncated: true,
      currentOwner: {
        records: [{ id: activeRepair.id, requestDigest: activeRepair.requestDigest }],
        truncated: false,
        observedAt: '2026-10-23T10:00:00Z',
      },
    },
  });
  c.render();
  assert.equal(c.get('home-state').textContent, '正在复验修复结果');
  assert.equal(c.get('home-next-action').href, '/tasks/change/work#repair=' + activeRepair.id);
  assert.equal(c.get('product-overview').dataset.decisionIncomplete, 'true');
});

test('home keeps an unreadable current owner identity instead of opening the readable older result', () => {
  const c = home('/tasks/change', true),
    id = '88888888-8888-4888-8888-888888888888';
  c.activity({
    records: [],
    feedbackRepairs: {
      records: [completedRepair()],
      issues: [{ error: 'current record unreadable' }],
      currentOwner: {
        records: [{ id, requestDigest: 'f'.repeat(64) }],
        truncated: false,
        observedAt: '2026-10-23T10:00:00Z',
      },
    },
  });
  c.render();
  assert.equal(c.get('home-state').textContent, '修复进展待核对');
  assert.equal(c.get('home-next-action').href, '/tasks/change/work#repair=' + id);
  assert.notEqual(c.get('home-status').dataset.tone, 'review');
});

test('an unreadable repair index with no known identity navigates to work without a fabricated selection', () => {
  const c = home('/tasks/change', true);
  c.activity({
    records: [],
    feedbackRepairs: { records: [], issues: [{ error: 'directory unreadable' }] },
  });
  c.render();
  assert.equal(c.get('home-state').textContent, '修复进展待核对');
  assert.equal(c.get('home-next-action').href, '/tasks/change/work');
});

test('home current repair cycle stays one journey and replaces the parent result with exact child output', () => {
  const c = home('/tasks/change', true),
    first = completedRepair(activeRepair),
    child = completedRepair({ ...activeRepair, id: '88888888-8888-4888-8888-888888888888' });
  const record = {
    ...first,
    cycle: {
      state: 'verifying',
      round: 2,
      maxRounds: 3,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      elapsedMs: 120000,
      current: {
        round: 2,
        operationId: child.id,
        operation: { request: { input: { id: child.id } } },
        work: child.verification.work,
        verification: { ...child.verification, state: 'running' },
      },
      rounds: [
        {
          round: 1,
          operationId: first.id,
          work: first.verification.work,
          execution: first.verification.execution,
        },
        {
          round: 2,
          operationId: child.id,
          work: child.verification.work,
          execution: child.verification.execution,
        },
      ],
      stop: null,
    },
  };
  c.activity({ records: [], feedbackRepairs: { records: [record] } });
  c.render();
  assert.equal(c.get('home-state').textContent, '正在检查本轮修复');
  assert.equal(c.get('home-next-action').href, '/tasks/change/work#repair=' + first.id);
  assert.match(c.get('home-next-description').textContent, /第 2\/3 轮/);
  record.cycle.state = 'finished';
  record.cycle.current.verification = child.verification;
  record.cycle.stop = { code: 'checks-supported', message: 'Checks support the selected claim' };
  c.activity({ records: [], feedbackRepairs: { records: [record] } });
  assert.equal(c.get('home-state').textContent, '修复结果待你审阅');
  assert.equal(c.get('home-status').dataset.tone, 'review');
  assert.equal(
    c.get('home-next-action').href,
    '/tasks/change/results#work=' + child.id + '&execution=' + child.verification.execution,
  );
  c.activity({ records: [], feedbackRepairs: { records: [record] } }, 'unavailable');
  assert.equal(c.get('home-state').textContent, '修复进展待核对');
  assert.equal(c.get('home-next-action').href, '/tasks/change/work#repair=' + first.id);
  assert.equal(c.get('home-status').dataset.tone, 'attention');
});
