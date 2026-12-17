import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { hostApprovalScript } from '../dist/review-host-approval-ui.js';

class Element {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.dataset = {};
    this.attributes = new Map();
    this.value = '';
    this.open = false;
    this.className = '';
  }
  set textContent(value) {
    this.value = String(value);
    this.children = [];
  }
  get textContent() {
    return this.value + this.children.map((child) => child.textContent).join('');
  }
  set innerHTML(_) {
    throw new Error('Approval content must never use innerHTML');
  }
  append(...children) {
    for (const child of children) {
      child.parentElement = this;
      this.children.push(child);
    }
  }
  remove() {
    if (this.parentElement)
      this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
  }
  setAttribute(key, value) {
    this.attributes.set(key, value);
  }
  querySelectorAll(selector) {
    return this.children.flatMap((child) => [
      ...(selector === '*' || child.tagName.toLowerCase() === selector ? [child] : []),
      ...child.querySelectorAll(selector),
    ]);
  }
}

function renderer(locale = 'en') {
  const context = vm.createContext({
    document: { createElement: (tag) => new Element(tag) },
    t: (en, zh) => (locale === 'zh-CN' ? zh : en),
  });
  vm.runInContext(hostApprovalScript + '\nglobalThis.render = renderHostApproval;', context);
  const parent = new Element('div');
  return { parent, render: (request, state) => context.render(parent, request, state) };
}

function command(extra = {}) {
  return {
    key: '"command-approval"',
    method: 'item/commandExecution/requestApproval',
    params: {
      threadId: 'thread-1',
      turnId: 'turn-1',
      itemId: 'command-1',
      startedAtMs: 1,
      command: 'node scripts/check.mjs --mode strict',
      cwd: '/project',
      ...extra,
    },
  };
}

function file(extra = {}) {
  return {
    key: '"file-approval"',
    method: 'item/fileChange/requestApproval',
    params: {
      threadId: 'thread-1',
      turnId: 'turn-1',
      itemId: 'patch-1',
      startedAtMs: 1,
      reason: 'Update the requested behavior',
      ...extra,
    },
  };
}

const patch = {
  id: 'patch-1',
  type: 'fileChange',
  status: 'inProgress',
  changes: [
    {
      path: 'src/behavior.ts',
      kind: { type: 'update', move_path: 'src/new-behavior.ts' },
      diff: '@@ -1 +1 @@\n-old value\n+new value\n',
    },
    { path: 'src/added.txt', kind: { type: 'add' }, diff: '+literal content\n' },
    { path: 'src/deleted.txt', kind: { type: 'delete' }, diff: '--- a\n+++ b\n-removed\n' },
  ],
};
const event = (item = patch, method = 'item/started') => ({
  method,
  text: JSON.stringify(item),
});
function state(request, events = [event()]) {
  return {
    request: { taskId: 'example', input: { id: 'operation-1', session: 'thread-1' } },
    turn: 'turn-1',
    connected: true,
    pending: [request],
    events,
  };
}
const byClass = (root, className) =>
  root.querySelectorAll('*').filter((node) => node.className.split(' ').includes(className));
const visibleText = (root) =>
  root.tagName === 'DETAILS' && !root.open
    ? root.children
        .filter((child) => child.tagName === 'SUMMARY')
        .map(visibleText)
        .join('')
    : root.value + root.children.map(visibleText).join('');

test('command approvals show exact command, cwd and reason without creating actions or interpreting markup', () => {
  for (const locale of ['en', 'zh-CN']) {
    const view = renderer(locale);
    const request = command({
      command: 'echo "<img src=x onerror=bad>"',
      reason: '<svg/onload=bad>',
    });
    const before = JSON.stringify(request);
    const content = view.render(request);
    assert.ok(visibleText(content).includes(request.params.command));
    assert.ok(visibleText(content).includes('/project'));
    assert.ok(visibleText(content).includes(request.params.reason));
    assert.equal(content.querySelectorAll('button').length, 0);
    assert.equal(content.querySelectorAll('a').length, 0);
    assert.equal(content.querySelectorAll('img').length, 0);
    assert.equal(content.querySelectorAll('details').length, 1);
    assert.equal(content.querySelectorAll('details')[0].open, false);
    assert.equal(JSON.stringify(request), before);
  }
});

test('stdin, missing command and unknown fields are not silently reinterpreted as shell commands', () => {
  const view = renderer();
  let content = view.render(command({ kind: 'writeStdin', command: 'continue\n' }));
  assert.match(visibleText(content), /Input for an existing terminal/);
  assert.match(visibleText(content), /not a new command launch/);
  content = view.render(
    command({ command: ['node', 'test.mjs'], cwd: null, unknownScope: 'scope' }),
  );
  assert.match(visibleText(content), /No readable command/);
  assert.match(visibleText(content), /no directory is inferred/);
  assert.match(visibleText(content), /Additional fields.*unknownScope/);
  assert.doesNotMatch(visibleText(content), /node,test.mjs/);
  content = view.render(command({ kind: 'future-kind' }));
  assert.match(visibleText(content), /approval kind is not recognized/);
});

test('extra access and continuing rules stay visible without adding session or policy decisions', () => {
  const view = renderer();
  const content = view.render(
    command({
      networkApprovalContext: { host: 'example.test', protocol: 'https' },
      additionalPermissions: {
        network: { enabled: true },
        fileSystem: { read: ['/assets'], write: ['/output'], entries: [] },
      },
      proposedExecpolicyAmendment: ['node', 'scripts/check.mjs'],
      proposedNetworkPolicyAmendments: [{ host: 'example.test', action: 'allow' }],
      availableDecisions: ['accept', 'acceptForSession', 'decline'],
    }),
  );
  const text = visibleText(content);
  assert.match(text, /https · example.test/);
  assert.match(text, /Additional access requested/);
  assert.match(text, /Requested readable paths\/assets/);
  assert.match(text, /Requested writable paths\/output/);
  assert.match(text, /filesystem rules/);
  assert.match(text, /future commands/);
  assert.match(text, /network access · not applied here/);
  assert.equal(content.querySelectorAll('button').length, 0);
  assert.doesNotMatch(text, /acceptForSession/);
});

test('host metadata and unapplied future rules use disclosures without hiding the current scope', () => {
  for (const locale of ['en', 'zh-CN']) {
    const view = renderer(locale);
    const request = command({
      reason: 'Need the declared dependency metadata',
      environmentId: 'env-sample-41',
      commandActions: [{ type: 'read', file: 'package.json' }],
      availableDecisions: ['accept', 'acceptForSession', 'decline'],
      additionalPermissions: {
        network: { enabled: true },
        fileSystem: { read: ['/assets'], write: ['/tool-logs'] },
      },
      proposedExecpolicyAmendment: ['node', 'scripts/check.mjs'],
      proposedNetworkPolicyAmendments: [{ host: 'registry.example.test', action: 'allow' }],
    });
    const content = view.render(request);
    const text = visibleText(content);
    for (const literal of [request.params.command, request.params.reason, '/assets', '/tool-logs'])
      assert.ok(text.includes(literal));
    for (const literal of [
      'env-sample-41',
      'package.json',
      'acceptForSession',
      'registry.example.test',
    ])
      assert.ok(!text.includes(literal));
    const rules = content
      .querySelectorAll('details')
      .find((item) =>
        item.textContent.includes(locale === 'en' ? 'not applied here' : '此处不应用'),
      );
    const metadata = content
      .querySelectorAll('details')
      .find(
        (item) => item.children[0].textContent === (locale === 'en' ? 'Host details' : '宿主详情'),
      );
    assert.equal(rules.open, false);
    assert.equal(metadata.open, false);
    assert.ok(
      text.includes(locale === 'en' ? 'future commands and network access' : '未来命令与网络访问'),
    );
    metadata.open = true;
    assert.ok(visibleText(content).includes('env-sample-41'));
    assert.ok(visibleText(content).includes('"acceptForSession"'));
    assert.ok(
      visibleText(content).includes(
        locale === 'en' ? 'not a complete account of command effects' : '不代表命令的全部影响',
      ),
    );
    rules.open = true;
    assert.ok(visibleText(content).includes('registry.example.test'));
    assert.ok(
      visibleText(content).includes(
        locale === 'en'
          ? 'no policy-change or session-wide permission option'
          : '不提供修改策略或会话级权限选项',
      ),
    );
    assert.equal(content.querySelectorAll('button').length, 0);
  }
});

test('filesystem entries and unknown access scope remain readable without opening original JSON', () => {
  const view = renderer();
  const content = view.render(
    command({
      networkApprovalContext: {
        protocol: 'https',
        host: 'registry.example.test',
        futureNetworkBoundary: 'host-specified-boundary',
      },
      additionalPermissions: {
        network: { enabled: true, futureNetworkRule: 'declared-network-rule' },
        fileSystem: {
          read: { malformedRead: '/raw-read' },
          write: ['/tool-logs'],
          entries: [{ path: '/private-data/**', access: 'deny' }],
          globScanMaxDepth: 3,
          futureFsRule: 'declared-fs-rule',
        },
        futureAccessRule: { resource: 'declared-extra-resource' },
      },
    }),
  );
  const text = visibleText(content);
  for (const value of [
    'https · registry.example.test',
    'host-specified-boundary',
    'declared-network-rule',
    '/raw-read',
    '/tool-logs',
    '/private-data/**',
    '"deny"',
    'declared-fs-rule',
    'declared-extra-resource',
  ])
    assert.ok(text.includes(value));
  assert.match(text, /Unrecognized format; host value follows/);
  assert.match(text, /Requested glob scan depth · host value3/);
  assert.match(text, /Additional access fields are not interpreted/);
  assert.equal(content.querySelectorAll('button').length, 0);
});

test('malformed access and metadata retain visible format notices and literal original values', () => {
  const view = renderer();
  for (const [extra, notice, literal] of [
    [
      { networkApprovalContext: ['destination'] },
      /Network access details could not be interpreted/,
      'destination',
    ],
    [
      { additionalPermissions: ['unknown-scope'] },
      /Additional permission details could not be interpreted/,
      'unknown-scope',
    ],
    [
      { additionalPermissions: { network: ['network-scope'] } },
      /Network permission details could not be interpreted/,
      'network-scope',
    ],
    [
      { additionalPermissions: { fileSystem: ['filesystem-scope'] } },
      /Filesystem permission details could not be interpreted/,
      'filesystem-scope',
    ],
  ]) {
    const content = view.render(command(extra));
    assert.match(visibleText(content), notice);
    assert.ok(visibleText(content).includes(literal));
  }
  const content = view.render(
    command({
      environmentId: { id: 'unrecognized-environment' },
      commandActions: 'unrecognized-actions',
      availableDecisions: { future: 'unrecognized-decision' },
    }),
  );
  const text = visibleText(content);
  assert.match(text, /execution environment identifier has an unrecognized format/);
  assert.match(text, /Parsed action hints have an unrecognized format/);
  assert.match(text, /Native decision options have an unrecognized format/);
  assert.ok(content.textContent.includes('unrecognized-environment'));
  assert.ok(content.textContent.includes('unrecognized-actions'));
  assert.ok(content.textContent.includes('unrecognized-decision'));
});

test('command disclosure choices survive stable polling and changed request details', () => {
  const view = renderer();
  const request = command({
    environmentId: 'env-sample-41',
    proposedExecpolicyAmendment: ['node', 'scripts/check.mjs'],
  });
  const first = view.render(request);
  const metadata = first
    .querySelectorAll('details')
    .find((item) => item.children[0].textContent === 'Host details');
  const rules = first
    .querySelectorAll('details')
    .find((item) => item.children[0].textContent.includes('not applied here'));
  metadata.open = true;
  rules.open = true;
  assert.equal(view.render(request), first);
  const next = view.render({ ...request, params: { ...request.params, reason: 'Updated reason' } });
  assert.notEqual(next, first);
  assert.equal(view.parent.children.length, 1);
  assert.equal(
    next.querySelectorAll('details').find((item) => item.children[0].textContent === 'Host details')
      .open,
    true,
  );
  assert.equal(
    next
      .querySelectorAll('details')
      .find((item) => item.children[0].textContent.includes('not applied here')).open,
    true,
  );
  assert.match(visibleText(next), /Updated reason/);
});

test('file approvals join only the exact current started item and show readable proposed changes', () => {
  const view = renderer();
  const request = file({ grantRoot: '/project/generated' });
  const current = state(request);
  const before = JSON.stringify(current);
  const content = view.render(request, current);
  const text = visibleText(content);
  assert.match(text, /Requested continuing write scope\/project\/generated/);
  assert.match(text, /may be incomplete or outdated/);
  assert.match(text, /3 proposed file entries/);
  assert.match(text, /src\/behavior.ts/);
  assert.match(text, /Proposed destinationsrc\/new-behavior.ts/);
  assert.equal(byClass(content, 'approval-added').length, 1);
  assert.equal(byClass(content, 'approval-removed').length, 2);
  assert.equal(byClass(content, 'approval-hunk').length, 1);
  assert.equal(byClass(content, 'approval-diff')[0].textContent, patch.changes[0].diff);
  assert.equal(byClass(content, 'approval-diff')[1].textContent, '+literal content\n');
  assert.equal(content.querySelectorAll('details').length, 2);
  assert.equal(JSON.stringify(current), before);
});

test('file descriptions never borrow changes from another thread, turn, operation or unrelated pending request', () => {
  const request = file();
  for (const change of [
    (current) => (current.request.input.session = 'another-thread'),
    (current) => (current.turn = 'another-turn'),
    (current) => (current.pending = []),
    (current) => (current.pending = [file({ itemId: 'another-item' })]),
    (current) => (current.connected = false),
    (current) => delete current.request.taskId,
    (current) => delete current.request.input.session,
  ]) {
    const view = renderer();
    const current = state(request);
    change(current);
    const content = view.render(request, current);
    assert.match(visibleText(content), /could not be matched/);
    assert.equal(byClass(content, 'approval-diff').length, 0);
  }
  const view = renderer();
  const current = state(request, [event({ ...patch, id: 'another-item' })]);
  current.output = { fileChanges: [{ ...patch, id: 'patch-1' }] };
  const content = view.render(request, current);
  assert.match(visibleText(content), /No complete proposed file item/);
  assert.equal(byClass(content, 'approval-diff').length, 0);
});

test('truncated, malformed, missing and completed file events never revive older proposed diffs', () => {
  const request = file({ changes: patch.changes });
  for (const events of [
    [],
    [event(), { method: 'item/started', text: '{"id":"patch-1", "changes": [' }],
    [event(), { method: 'item/started', text: 'null' }],
    [event(), event({ ...patch, status: 'completed' }, 'item/completed')],
    [event(), event({ ...patch, status: 'failed' })],
  ]) {
    const view = renderer();
    const content = view.render(request, state(request, events));
    assert.equal(byClass(content, 'approval-diff').length, 0);
    assert.match(visibleText(content), /retained|current proposed file change/);
    assert.match(visibleText(content), /Additional fields.*changes/);
    assert.doesNotMatch(visibleText(content), /src\/behavior.ts/);
  }
});

test('unknown file formats retain original details and visibly identify incomplete entries', () => {
  const request = file();
  const malformed = {
    ...patch,
    changes: [
      null,
      {
        path: 'future.txt',
        kind: { type: '__proto__' },
        diff: '<script>bad()</script>',
        extra: true,
      },
      { path: 'missing.txt', kind: { type: 'update', move_path: ['bad'] }, diff: null },
    ],
    futureField: true,
  };
  const view = renderer('zh-CN');
  const content = view.render(request, state(request, [event(malformed)]));
  assert.match(visibleText(content), /没有可读路径/);
  assert.match(visibleText(content), /修改类型无法识别/);
  assert.match(visibleText(content), /未提供可读的差异正文/);
  assert.match(visibleText(content), /futureField/);
  assert.match(visibleText(content), /<script>bad\(\)<\/script>/);
  assert.equal(content.querySelectorAll('script').length, 0);
  assert.ok(content.textContent.includes(JSON.stringify(malformed)));
});

test('display limits are explicit and retain the original item for review', () => {
  const request = file();
  const manyLines = '@@ -1 +1 @@\n' + '+content\n'.repeat(1300);
  const many = {
    ...patch,
    changes: Array.from({ length: 65 }, (_, i) => ({
      ...patch.changes[0],
      path: `file-${i}.txt`,
      diff: i ? 'content' : manyLines,
    })),
  };
  const view = renderer();
  const content = view.render(request, state(request, [event(many)]));
  assert.match(visibleText(content), /first 1,200 lines/);
  assert.match(visibleText(content), /first 64 file entries/);
  assert.equal(byClass(content, 'approval-file').length, 64);
  assert.ok(content.querySelectorAll('details')[0].textContent.includes('file-64.txt'));
});

test('stable polling preserves expanded details and changed events refresh only the display', () => {
  const request = file();
  const view = renderer();
  const current = state(request);
  const first = view.render(request, current);
  first.querySelectorAll('details')[1].open = true;
  assert.equal(view.render(request, current), first);
  current.events.push(event({ ...patch, id: 'unrelated' }));
  assert.equal(view.render(request, current), first);
  current.events.push(event({ ...patch, changes: [] }));
  const next = view.render(request, current);
  assert.notEqual(next, first);
  assert.equal(view.parent.children.length, 1);
  assert.equal(next.querySelectorAll('details')[1].open, true);
  assert.equal(byClass(next, 'approval-diff').length, 0);
  assert.match(visibleText(next), /No readable proposed file entries/);
});

test('unrecognized approval requests render a literal original fallback without actionable controls', () => {
  for (const request of [
    undefined,
    { method: 'future/approval', params: { message: '<img src=x>' } },
    { method: 'item/fileChange/requestApproval', params: null },
  ]) {
    const view = renderer();
    const content = view.render(request);
    assert.match(visibleText(content), /cannot be interpreted/);
    assert.equal(content.querySelectorAll('details').length, 1);
    assert.equal(content.querySelectorAll('button').length, 0);
  }
});

test('long approvals lead with reason and directory and keep non-actionable policy copies collapsed', () => {
  const view = renderer();
  const script = 'node -e "' + '/* scoped work */\n'.repeat(300) + '"';
  const request = command({
    command: script,
    reason: 'Run the requested regression checks',
    proposedExecpolicyAmendment: ['node', '-e', script],
  });
  const content = view.render(request);
  const text = visibleText(content);
  assert.ok(text.indexOf(request.params.reason) < text.indexOf(script));
  assert.ok(text.indexOf('/project') < text.indexOf(script));
  assert.equal(text.split(script).length - 1, 1);
  const commandBody = byClass(content, 'approval-command')[0];
  assert.equal(commandBody.textContent, script);
  assert.equal(commandBody.tabIndex, 0);
  assert.equal(commandBody.attributes.get('role'), 'region');
  const rule = content
    .querySelectorAll('details')
    .find((el) => el.textContent.includes('not applied here'));
  assert.equal(rule.open, false);
  assert.ok(
    rule.textContent.includes(JSON.stringify(request.params.proposedExecpolicyAmendment, null, 2)),
  );
  assert.equal(content.querySelectorAll('button').length, 0);
});
