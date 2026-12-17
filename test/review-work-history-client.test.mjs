import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { workHistoryScript } from '../dist/review-work-history-ui.js';

const ids = ['11111111', '22222222', '33333333', '44444444', '55555555', '66666666'].map(
  (prefix) => prefix + '-1234-4234-8234-123456789abc',
);
const digest = 'a'.repeat(64);
function state(overrides = {}) {
  const origin = { operation: ids[0], reportDigest: digest };
  const operations = ids.slice(1, 5).map((id, index) => ({
    id,
    requestDigest: String(index + 1).repeat(64),
    stage: index % 2 ? 'analysis' : 'plan',
    predecessor: origin,
    readiness: {
      claim: 'retained',
      prepared: 'available',
      request: 'available',
      acknowledgement: 'available',
      result: 'available',
    },
    state: 'completed',
    turn: 'turn-' + index,
  }));
  const summary = {
    kind: 'investigation-delegation-summary',
    taskId: 'change',
    delegation: ids[5],
    requestDigest: digest,
    scope: 'last-owner',
    advancing: false,
    state: 'completed',
    origin,
    latestReport: { operation: ids[4], reportDigest: digest },
    operations,
    currentOperation: null,
    lastOperation: operations.at(-1),
    ownerPresent: true,
    observedAt: '2026-01-01T00:00:00.000Z',
    issue: null,
    ...overrides,
  };
  const records = operations.map((operation) => ({
    ...operation,
    kind: 'browser',
    host: 'codex',
    source: null,
    connected: false,
    pendingRequests: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    instructionPreview: 'Internal planner text',
    delegation: {
      id: summary.delegation,
      requestDigest: digest,
      stage: operation.stage,
      predecessor: origin,
    },
  }));
  records.push({
    ...records[0],
    id: ids[0],
    instructionPreview: 'Internal planner text',
    delegation: undefined,
  });
  return { records, investigationDelegation: summary, issues: [], truncated: false };
}
function client(value, zh = false) {
  const nodes = new Map();
  const node = (tag = 'div') => ({
    tag,
    children: [],
    hidden: false,
    dataset: {},
    text: '',
    set textContent(value) {
      this.text = String(value);
      this.children = [];
    },
    get textContent() {
      return this.text + this.children.map((child) => child.textContent).join('');
    },
    set innerHTML(_) {
      throw new Error('Use literal text');
    },
    append(...items) {
      this.children.push(...items);
    },
    replaceChildren(...items) {
      this.text = '';
      this.children = items;
    },
  });
  const get = (id) => {
    if (!nodes.has(id)) nodes.set(id, node());
    return nodes.get(id);
  };
  let response = value;
  const calls = [];
  const context = vm.createContext({
    $: get,
    zh,
    base: '/tasks/change',
    token: 'test',
    document: { createElement: node },
    fetch: async (path, options) => {
      calls.push({ path, method: options.method || 'GET' });
      return { ok: true, json: async () => response };
    },
  });
  vm.runInContext(workHistoryScript, context);
  return {
    get,
    calls,
    read: () => vm.runInContext('loadWorkHistory()', context),
    run: (code) => vm.runInContext(code, context),
    update: (value) => {
      response = value;
    },
  };
}
const links = (node) => [...(node.tag === 'a' ? [node] : []), ...node.children.flatMap(links)];

test('history groups every exactly bound delegated step and retains original links while matching ordinary instructions stay ordinary', async () => {
  const c = client(state());
  await c.read();
  assert.equal(c.get('work-history-list').children.length, 1);
  assert.match(c.get('work-history-list').textContent, /Internal planner text/);
  const group = c.get('work-history-delegation');
  assert.doesNotMatch(group.textContent, /Internal planner text/);
  assert.match(group.textContent, /Organize source reads/);
  assert.match(group.textContent, /Investigate collected evidence/);
  for (const id of ids.slice(1, 5))
    assert.ok(links(group).some((link) => link.href.endsWith('/agent#operation=' + id)));
  assert.ok(group.children.some((child) => child.tag === 'details' && child.open !== true));
  assert.deepEqual(c.calls, [{ path: '/tasks/change/api/host-work', method: 'GET' }]);
});

test('digest, predecessor, task or channel mismatch never hides ordinary records under a delegation', async () => {
  for (const change of [
    (data) => {
      data.records[0].requestDigest = 'f'.repeat(64);
    },
    (data) => {
      data.records[0].delegation.predecessor = { operation: ids[5], reportDigest: digest };
    },
    (data) => {
      data.records[0].kind = 'terminal';
    },
  ]) {
    const data = state();
    change(data);
    const c = client(data);
    await c.read();
    assert.equal(c.get('work-history-list').children.length, 2);
  }
  const data = state();
  data.investigationDelegation.taskId = 'other';
  const c = client(data);
  await c.read();
  assert.match(c.get('work-history-message').textContent, /Could not read/);
  assert.equal(c.get('work-history-delegation').hidden, true);
});

test('stopped investigation preserves an exact live pending request without claiming further automatic work', async () => {
  const data = state({ state: 'stopped' });
  data.records[1].connected = true;
  data.records[1].pendingRequests = 1;
  const c = client(data);
  await c.read();
  assert.match(c.get('work-history-delegation').textContent, /Needs your response/);
  assert.ok(
    links(c.get('work-history-delegation')).some(
      (link) => link.textContent === 'Handle request' && link.href.endsWith(ids[2]),
    ),
  );
  data.records[1].connected = false;
  c.update(data);
  await c.read();
  assert.match(c.get('work-history-delegation').textContent, /Retained investigation record/);
  assert.doesNotMatch(
    c.get('work-history-delegation').textContent,
    /system is continuing|Handle request/,
  );
});

test('unreadable refresh clears prior delegation live status and malformed membership arrays cannot render actions', async () => {
  const data = state();
  const c = client(data);
  await c.read();
  const invalid = state();
  invalid.investigationDelegation.operations = {};
  c.update(invalid);
  await c.read();
  assert.equal(c.get('work-history-delegation').hidden, true);
  assert.equal(links(c.get('work-history-delegation')).length, 0);
  assert.match(c.get('work-history-message').textContent, /Could not read/);
});

test('a separate failed observation labels retained history without changing trusted summary or replaying work', async () => {
  const data = state({
    state: 'investigating',
    advancing: true,
    scope: 'current-owner',
    latestReport: null,
  });
  data.records[0].connected = true;
  data.records[0].pendingRequests = 1;
  const c = client(data);
  await c.read();
  const before = c.run('JSON.stringify(workHistoryData)');
  c.run("setWorkHistoryDelegationObservation('unavailable')");
  const group = c.get('work-history-delegation');
  assert.match(group.textContent, /latest investigation status could not be read/);
  assert.match(group.textContent, /Pending on previous read/);
  assert.doesNotMatch(group.textContent, /system is continuing|In progress|Handle request/);
  assert.ok(
    links(group).some(
      (link) => link.textContent === 'Inspect retained request' && link.href.endsWith(ids[1]),
    ),
  );
  assert.ok(
    links(group).some(
      (link) => link.textContent === 'Inspect retained investigation' && link.href.endsWith(ids[0]),
    ),
  );
  assert.equal(c.run('JSON.stringify(workHistoryData)'), before);
  c.run("setWorkHistoryDelegationObservation('ready')");
  assert.match(group.textContent, /Needs your response/);
  assert.equal(c.run('JSON.stringify(workHistoryData)'), before);
  assert.deepEqual(c.calls, [{ path: '/tasks/change/api/host-work', method: 'GET' }]);
});

test('business waiting is grouped as a decision on the exact report rather than a native permission request', async () => {
  const reference = { operation: ids[4], reportDigest: digest };
  const data = state({
    state: 'waiting',
    scope: 'current-owner',
    advancing: true,
    latestReport: reference,
    decisionWait: { ...reference, questionIndices: [1, 3] },
  });
  data.records[0].connected = true;
  data.records[0].pendingRequests = 1;
  const c = client(data);
  await c.read();
  const group = c.get('work-history-delegation'),
    actions = group.children.find((node) => node.tag === 'div');
  assert.match(group.textContent, /Your confirmation is needed for 2 business questions/);
  assert.equal(links(actions).length, 1);
  assert.equal(
    links(actions)[0].href,
    '/tasks/change/investigation#operation=' + ids[4] + '&follow=1',
  );
  assert.equal(links(actions)[0].textContent, 'Answer business questions');
  assert.doesNotMatch(actions.textContent, /Handle request|Follow investigation/);
  assert.ok(c.calls.every((call) => call.method === 'GET'));
  c.run("setWorkHistoryDelegationObservation('unavailable')");
  assert.match(group.textContent, /latest investigation status could not be read/);
  assert.doesNotMatch(group.textContent, /system will recheck/);
  assert.ok(links(group).some((link) => link.textContent === 'Review retained business questions'));
  assert.ok(
    links(group)
      .filter((link) => link.textContent === 'Review retained business questions')
      .every((link) => !link.href.includes('follow=')),
  );
  data.investigationDelegation.decisionWait.reportDigest = 'b'.repeat(64);
  c.update(data);
  await c.read();
  assert.equal(group.hidden, true);
  assert.match(c.get('work-history-message').textContent, /Could not read/);
});

test('history uses the recorded purpose for its title and exact result destination while keeping instruction text in closed details', async () => {
  const cases = [
    ['requirement', '理解需求', '/agreement#proposalOperation='],
    ['investigate', '查证需求问题', '/investigation#operation='],
    ['work-items', '准备交付建议', '/#work-item-proposal&proposalOperation='],
    [undefined, '推进需求', '/results#work='],
  ];
  for (const [purpose, title, destination] of cases) {
    const data = state();
    data.records = [data.records.at(-1)];
    delete data.investigationDelegation;
    data.records[0].purpose = purpose;
    data.records[0].instructionPreview =
      '<script>planner questionIndex=2</script> investigate requirement';
    const c = client(data, true);
    await c.read();
    const card = c.get('work-history-list').children[0];
    const heading = card.children.find((child) => child.tag === 'h3');
    assert.equal(heading.textContent, title);
    const detail = card.children.find((child) => child.tag === 'details');
    assert.notEqual(detail.open, true);
    assert.equal(detail.children[1].textContent, data.records[0].instructionPreview);
    assert.ok(links(card).some((link) => link.href === '/tasks/change' + destination + ids[0]));
    assert.ok(c.calls.every((call) => call.method === 'GET'));
  }
});

test('unknown work retains its outcome and original navigation without linking an unconfirmed result', async () => {
  const data = state();
  data.records = [{ ...data.records.at(-1), state: 'unknown', purpose: 'investigate' }];
  delete data.investigationDelegation;
  const c = client(data, true);
  await c.read();
  const card = c.get('work-history-list').children[0];
  assert.match(card.textContent, /结果未知/);
  assert.ok(links(card).every((link) => link.href.endsWith('/agent#operation=' + ids[0])));
  assert.ok(c.calls.every((call) => call.method === 'GET'));
});

function inquiryState(overrides = {}) {
  const data = state(),
    origin = data.investigationDelegation.origin;
  const inquiry = {
    kind: 'requirement-inquiry',
    id: '77777777-1234-4234-8234-123456789abc',
    taskId: 'change',
    inputDigest: 'e'.repeat(64),
    expectedPreviewDigest: 'f'.repeat(64),
    initialOperation: ids[0],
    state: 'completed',
    ownerPresent: true,
    advancing: false,
    currentOperation: null,
    requirement: { operation: ids[0], proposalDigest: digest },
    investigation: { id: ids[1], digest },
    latestReport: data.investigationDelegation.latestReport,
    delegation: { id: ids[5], requestDigest: digest, origin },
    preludeOperations: [
      { id: ids[0], stage: 'requirement', requestDigest: data.records.at(-1).requestDigest },
    ],
    budget: {
      nativeTurnsUsed: 6,
      nativeTurnsLimit: 6,
      reads: 2,
      bytes: 40,
      expiresAt: '2026-01-01T00:15:00.000Z',
    },
    message: 'protocol detail',
    issue: null,
    ...overrides,
  };
  data.requirementInquiry = inquiry;
  data.requirementInquiryIssue = null;
  data.records = data.records.map((record) => ({
    ...record,
    inquiry: {
      id: inquiry.id,
      inputDigest: inquiry.inputDigest,
      stage: record.id === ids[0] ? 'requirement' : record.delegation.stage,
    },
  }));
  return data;
}
test('one parent history card contains exact prelude and child records, cumulative turns and retained result without a second start', async () => {
  const data = inquiryState(),
    before = JSON.stringify(data),
    c = client(data, true);
  await c.read();
  assert.equal(c.get('work-history-list').children.length, 0);
  const group = c.get('work-history-delegation');
  assert.equal(group.children.length, 1);
  assert.match(group.textContent, /需求理解与查证 · 待审阅/);
  assert.match(group.textContent, /AI 回合 6\/6/);
  assert.match(group.textContent, /不代表完成实施或业务验收/);
  assert.ok(
    links(group).some(
      (link) =>
        link.href === '/tasks/change/investigation#operation=' + ids[4] + '&reportDigest=' + digest,
    ),
  );
  for (const record of data.records)
    assert.ok(links(group).some((link) => link.href.endsWith('/agent#operation=' + record.id)));
  assert.deepEqual(
    c.calls.map((call) => call.method),
    ['GET'],
  );
  assert.equal(JSON.stringify(data), before);
  const detail = group.children[0].children.find((item) => item.tag === 'details');
  detail.open = true;
  detail.ontoggle();
  await c.read();
  assert.equal(
    c.get('work-history-delegation').children[0].children.find((item) => item.tag === 'details')
      .open,
    true,
  );
});
test('history never hides missing or mismatched inquiry membership behind an unrelated parent', async () => {
  const data = inquiryState();
  data.records[0].inquiry.inputDigest = '0'.repeat(64);
  delete data.records[1].inquiry;
  data.records[2].requestDigest = '0'.repeat(64);
  const c = client(data);
  await c.read();
  assert.equal(c.get('work-history-list').children.length, 3);
  for (const record of data.records.slice(0, 3))
    assert.ok(
      links(c.get('work-history-list')).some((link) =>
        link.href.endsWith('/agent#operation=' + record.id),
      ),
    );
  const wrongChild = inquiryState();
  wrongChild.requirementInquiry.delegation.requestDigest = '0'.repeat(64);
  c.update(wrongChild);
  await c.read();
  assert.equal(c.get('work-history-delegation').children[0].tag, 'section');
  assert.match(
    c.get('work-history-delegation').textContent,
    /Investigation ended/,
    'independent child summary remains separately visible',
  );
  assert.equal(
    c.get('work-history-delegation').children[0].children.find((item) => item.tag === 'details')
      .children.length,
    2,
    'only exact prelude is a parent member',
  );
});
test('unknown parent and lost observation stay read-only, retaining identity rather than inviting another request', async () => {
  const data = inquiryState({ state: 'unknown', ownerPresent: false, advancing: false }),
    c = client(data);
  await c.read();
  const group = c.get('work-history-delegation');
  assert.match(group.textContent, /outcome needs checking/);
  assert.ok(
    links(group).some(
      (link) => link.href === '/tasks/change/work#inquiry=' + data.requirementInquiry.id,
    ),
  );
  assert.equal(
    links(group).some((link) => /follow=1/.test(link.href)),
    false,
  );
  c.run('setWorkHistoryDelegationObservation("unavailable")');
  assert.match(group.textContent, /latest state could not be read/);
  assert.doesNotMatch(group.textContent, /system is continuing/);
  assert.deepEqual(
    c.calls.map((call) => call.method),
    ['GET'],
  );
});
test('parent business action uses its exact report and drops live follow when the observation fails', async () => {
  const data = inquiryState({ state: 'waiting', ownerPresent: true, advancing: true });
  Object.assign(data.investigationDelegation, {
    state: 'waiting',
    scope: 'current-owner',
    advancing: true,
    decisionWait: { ...data.requirementInquiry.latestReport, questionIndices: [2] },
  });
  const c = client(data);
  await c.read();
  const group = c.get('work-history-delegation');
  assert.match(group.textContent, /1 business questions/);
  assert.ok(
    links(group).some((link) => link.href.endsWith('&reportDigest=' + digest + '&follow=1')),
  );
  c.run('setWorkHistoryDelegationObservation("unavailable")');
  assert.equal(
    links(group).some((link) => /follow=1/.test(link.href)),
    false,
  );
  assert.ok(
    links(group).some((link) => link.href.endsWith('#inquiry=' + data.requirementInquiry.id)),
  );
});
test('unreadable parent projection preserves ordinary records and never guesses membership', async () => {
  const data = inquiryState();
  data.requirementInquiry = null;
  data.requirementInquiryIssue = 'Archive is missing';
  delete data.investigationDelegation;
  const c = client(data);
  await c.read();
  assert.equal(c.get('work-history-list').children.length, 5);
  assert.match(c.get('work-history-delegation').textContent, /Archive is missing/);
});
test('an unreadable history refresh keeps the parent read-only and a later verified refresh clears only that read failure', async () => {
  const original = inquiryState({
      state: 'investigating',
      advancing: true,
      currentOperation: null,
    }),
    c = client(original);
  await c.read();
  c.update({ records: [] });
  await c.read();
  assert.match(c.get('work-history-delegation').textContent, /latest state could not be read/);
  assert.equal(c.run('workHistoryData.requirementInquiry.state'), 'investigating');
  assert.ok(
    links(c.get('work-history-delegation')).some((link) =>
      link.href.endsWith('#inquiry=' + original.requirementInquiry.id),
    ),
  );
  c.update(original);
  await c.read();
  assert.match(c.get('work-history-delegation').textContent, /Follow the same inquiry/);
  assert.doesNotMatch(
    c.get('work-history-delegation').textContent,
    /latest state could not be read/,
  );
  assert.equal(
    c.calls.every((call) => call.method === 'GET'),
    true,
  );
});
test('wrong-task parent does not consume readable originals even when the server sends membership labels', async () => {
  const original = inquiryState({ taskId: 'other' });
  delete original.investigationDelegation;
  const c = client(original);
  await c.read();
  assert.equal(c.get('work-history-list').children.length, 5);
  assert.match(c.get('work-history-delegation').textContent, /could not be verified/);
  assert.equal(
    links(c.get('work-history-delegation')).some((link) => link.href.includes('#inquiry=')),
    false,
  );
});
test('parent original step states stay localized and an unknown state does not expose internal protocol text', async () => {
  const data = inquiryState();
  ['failed', 'interrupted', 'not-started', 'unrecognized-state'].forEach((state, index) => {
    data.records[index].state = state;
  });
  const c = client(data, true);
  await c.read();
  const group = c.get('work-history-delegation');
  for (const text of ['失败', '已中断', '未提交', '已有记录'])
    assert.match(group.textContent, new RegExp(text));
  assert.doesNotMatch(group.textContent, /failed|interrupted|not-started|unrecognized-state/);
});
