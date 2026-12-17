import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { hostApprovalHistoryScript } from '../dist/review-host-approval-history-ui.js';

class Element {
  constructor(tag = 'div') {
    this.tagName = tag;
    this.children = [];
    this.dataset = {};
    this.open = false;
    this.hidden = false;
    this.text = '';
  }
  set textContent(value) {
    this.text = String(value);
    this.children = [];
  }
  get textContent() {
    return this.text + this.children.map((child) => child.textContent).join('');
  }
  set innerHTML(_) {
    throw Error('Permission records must be literal text');
  }
  append(...children) {
    this.children.push(...children);
  }
  replaceChildren() {
    this.children = [];
    this.text = '';
  }
  querySelectorAll(tag) {
    return this.children.flatMap((child) => [
      ...(child.tagName === tag ? [child] : []),
      ...child.querySelectorAll(tag),
    ]);
  }
}
function client(zh = false) {
  const elements = new Map();
  const $ = (id) => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const context = vm.createContext({
    $,
    t: (en, cn) => (zh ? cn : en),
    document: { createElement: (tag) => new Element(tag) },
  });
  vm.runInContext(
    hostApprovalHistoryScript + '\nglobalThis.view=hostApprovalHistoryView;',
    context,
  );
  return { $, ...context.view };
}
const digest = 'a'.repeat(64);
const field = { state: 'omitted', digest, reason: 'free-text-not-retained' };
function record(state = 'send-attempted') {
  return {
    request: { taskId: 'example', input: { id: 'work-1', session: 'session-1' } },
    turn: 'turn-1',
    approvalHistory: {
      status: 'available',
      issue: null,
      entries: [
        {
          request: {
            id: 'work-1',
            taskId: 'example',
            threadId: 'session-1',
            turnId: 'turn-1',
            requestKey: '"request-1"',
            itemId: 'item-1',
            method: 'item/commandExecution/requestApproval',
            recordedAt: '2026-01-01T00:00:00.000Z',
            paramsDigest: digest,
            command: field,
            reason: field,
            cwd: field,
            grantRoot: { state: 'absent' },
            permissions: {
              status: 'interpreted',
              networkEnabled: true,
              readPathCount: null,
              writePathCount: 1,
            },
            networkDestinationPresent: true,
            futureRulesPresent: true,
            extraParameters: true,
          },
          reply: {
            state,
            decision: state === 'not-recorded' ? null : 'accept',
            reservedAt: '2026-01-01T00:01:00.000Z',
            attemptedAt: state === 'send-attempted' ? '2026-01-01T00:01:01.000Z' : null,
            issue: null,
          },
          hostApplied: 'unknown',
        },
      ],
    },
  };
}

test('permission history distinguishes recorded choice, send attempt and unknown native application', () => {
  for (const zh of [false, true]) {
    const ui = client(zh);
    const data = record();
    data.approvalHistory.entries[0].request.itemId = '<img src=x onerror=bad>';
    ui.render(data);
    assert.equal(ui.$('approval-history').open, false);
    assert.equal(ui.$('approval-history').hidden, false);
    const content = ui.$('approval-history-content');
    assert.match(content.textContent, zh ? /宿主是否采纳未知/ : /native application unknown/);
    assert.match(content.textContent, zh ? /正文未保存/ : /Text not retained/);
    assert.match(content.textContent, /<img src=x onerror=bad>/);
    assert.equal(content.querySelectorAll('img').length, 0);
    for (const tag of ['button', 'input', 'textarea', 'a'])
      assert.equal(content.querySelectorAll(tag).length, 0);
    assert.match(content.textContent, /a{64}/);
  }
});

test('missing, unavailable and cross-operation histories never display a previous choice as current', () => {
  const ui = client();
  ui.render(record());
  for (const history of [
    undefined,
    { status: 'missing', entries: [], issue: null },
    { status: 'unavailable', entries: [], issue: 'Bad record' },
  ]) {
    ui.render({ ...record(), approvalHistory: history });
    const text = ui.$('approval-history-content').textContent;
    assert.doesNotMatch(text, /Recorded choice/);
    assert.match(
      text,
      history?.status === 'unavailable' ? /could not be read/ : /does not establish/,
    );
  }
  for (const key of ['id', 'taskId', 'threadId', 'turnId']) {
    const data = record();
    data.approvalHistory.entries[0].request[key] = 'another';
    ui.render(data);
    assert.match(ui.$('approval-history-content').textContent, /could not be read or matched/);
    assert.doesNotMatch(ui.$('approval-history-content').textContent, /Recorded choice/);
  }
});

test('same-operation polling preserves open metadata; switching work or clearing removes old state', () => {
  const ui = client();
  ui.render(record('reserved'));
  ui.$('approval-history').open = true;
  ui.$('approval-history-content').querySelectorAll('details')[0].open = true;
  ui.render(record());
  assert.equal(ui.$('approval-history').open, true);
  assert.equal(ui.$('approval-history-content').querySelectorAll('details')[0].open, true);
  const next = record();
  next.request.input.id = 'work-2';
  next.approvalHistory.entries[0].request.id = 'work-2';
  ui.render(next);
  assert.equal(ui.$('approval-history').open, false);
  assert.equal(ui.$('approval-history-content').querySelectorAll('details')[0].open, false);
  ui.clear();
  assert.equal(ui.$('approval-history').hidden, true);
  assert.equal(ui.$('approval-history-content').textContent, '');
});

test('uninterpreted scope and unreadable response remain explicit without granting an action', () => {
  const ui = client();
  const data = record('unavailable');
  data.approvalHistory.entries[0].reply.decision = null;
  data.approvalHistory.entries[0].reply.issue = 'Reply binding mismatch';
  data.approvalHistory.entries[0].request.permissions.status = 'uninterpreted';
  ui.render(data);
  const text = ui.$('approval-history-content').textContent;
  assert.match(text, /Response record unavailable/);
  assert.match(text, /Reply binding mismatch/);
  assert.match(text, /not fully interpreted/);
  assert.match(text, /cannot reconstruct the full requested scope/);
  assert.doesNotMatch(text, /Recorded choice/);
});
