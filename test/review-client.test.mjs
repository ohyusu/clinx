import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';
import { reviewHtml } from '../dist/review-ui.js';
import { productOverviewHtml } from '../dist/review-home-ui.js';

// Controlled DOM/fetch doubles exercise the shipped script's response ordering.
// Browser rendering, actual HTTP and layout are verified separately.
function client({
  storage = new Map(),
  pathname = '/',
  storageFailure = false,
  hash = '',
  controlledHost = false,
  controlledSaved = false,
  controlledTimers = false,
  locale = 'en',
  taskId = 'change',
} = {}) {
  const elements = new Map(),
    events = {},
    timers = new Map();
  let timerId = 0;
  const element = (tag = 'div') => ({
    tagName: tag.toUpperCase(),
    parentElement: null,
    children: [],
    dataset: {},
    get options() {
      return this.children;
    },
    value: '',
    textContent: '',
    disabled: false,
    classList: { toggle() {} },
    addEventListener() {},
    setAttribute() {},
    reset() {},
    focus() {},
    scrollIntoView() {
      this.scrolled = true;
    },
    select() {
      this.selected = true;
    },
    replaceChildren(...children) {
      for (const child of this.children) child.parentElement = null;
      this.children = [];
      this.append(...children);
    },
    append(...children) {
      for (const child of children) {
        child.remove?.();
        child.parentElement = this;
        this.children.push(child);
      }
    },
    remove() {
      if (this.parentElement)
        this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
      this.parentElement = null;
    },
    querySelectorAll(selector) {
      return this.children.flatMap((child) => [
        ...(child.tagName === selector.toUpperCase() ? [child] : []),
        ...(child.querySelectorAll?.(selector) || []),
      ]);
    },
  });
  const get = (id) => {
    if (!elements.has(id)) {
      const node = element();
      node.id = id;
      elements.set(id, node);
    }
    return elements.get(id);
  };
  const requests = [];
  const savedRequests = [];
  const copied = [];
  const context = vm.createContext({
    window: {
      addEventListener(name, listener) {
        events[name] = listener;
      },
    },
    setTimeout: (callback, delay) => {
      if (!controlledTimers) return 0;
      timers.set(++timerId, { callback, delay });
      return timerId;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    document: {
      documentElement: { lang: locale },
      getElementById: get,
      createElement: element,
      createTextNode: (text) => ({ textContent: text }),
      querySelectorAll: (selector) =>
        selector === '.panel'
          ? ['overview-panel', 'delivery-panel', 'report-panel', 'feedback-panel'].map(get)
          : [],
    },
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    crypto: { randomUUID },
    navigator: {
      clipboard: {
        writeText: async (text) => {
          copied.push(text);
        },
      },
    },
    location: { hash, pathname },
    history: { replaceState() {} },
    sessionStorage: {
      getItem(key) {
        if (storageFailure) throw new Error('Storage unavailable');
        return storage.get(key) ?? null;
      },
      setItem(key, value) {
        if (storageFailure) throw new Error('Storage unavailable');
        storage.set(key, value);
      },
      removeItem(key) {
        if (storageFailure) throw new Error('Storage unavailable');
        storage.delete(key);
      },
    },
    fetch: (path, options = {}) =>
      path.endsWith('/api/saved-context')
        ? controlledSaved
          ? new Promise((resolve) =>
              savedRequests.push({
                path,
                options,
                respond(data, status = 200) {
                  resolve({ ok: status === 200, status, json: async () => data });
                },
              }),
            )
          : Promise.resolve({
              ok: true,
              json: async () => ({
                kind: 'saved-task-context',
                task: { id: 'change', title: 'Task', outcome: 'Outcome' },
                checkpoint: null,
                sequence: 0,
                issues: [],
                sourceReview: 'not-performed',
              }),
            })
        : path.endsWith('/api/host-work') && !controlledHost
          ? Promise.resolve({
              ok: true,
              json: async () => ({
                records: [],
                issues: [],
                truncated: false,
                allowHostTurns: false,
              }),
            })
          : new Promise((resolve) =>
              requests.push({
                path,
                method: options.method ?? 'GET',
                body: options.body,
                respondBytes(bytes, headers = {}) {
                  resolve({
                    ok: true,
                    headers: new Headers(headers),
                    arrayBuffer: async () => Uint8Array.from(bytes).buffer,
                  });
                },
                respond(data, status = 200) {
                  resolve({ ok: status === 200, status, json: async () => data });
                },
              }),
            ),
  });
  vm.runInContext(reviewHtml(locale).match(/<script>([\s\S]*)<\/script>/)[1], context);
  // Most cases isolate operations after an authenticated identity read. Tests
  // passing taskId:null exercise initial independent identity discovery.
  if (taskId) vm.runInContext('authenticatedTaskId=' + JSON.stringify(taskId), context);
  return {
    get,
    requests,
    savedRequests,
    copied,
    storage,
    events,
    timers,
    fireTimer() {
      const entry = timers.entries().next().value;
      assert.ok(entry, 'A bounded retry must have a scheduled delay');
      timers.delete(entry[0]);
      entry[1].callback();
      return entry[1].delay;
    },
    run: (source) => vm.runInContext(source, context),
  };
}
function history(id) {
  return {
    taskId: 'change',
    id,
    latest: { sequence: 1 },
    latestEventSha256: 'a'.repeat(64),
    integrity: 'consistent',
    report: {
      id,
      title: id,
      reporter: 'Reviewer',
      reportedAt: '2026-01-01T00:00:00Z',
      target: { identity: id, revision: 'build' },
      steps: ['Open ' + id],
      expected: 'Expected ' + id,
      actual: 'Actual ' + id,
    },
    localBinding: 'matches',
    reviewRequired: true,
    recordedState: 'open',
    events: [],
    references: [],
    issues: [],
  };
}

function reportAcknowledgement(request, alreadyRecorded = false) {
  const report = JSON.parse(request.body);
  return {
    taskId: 'change',
    id: report.id,
    sequence: 1,
    alreadyRecorded,
    path: `.clinx/feedback/change/${report.id}/00000001.json`,
    record: {
      taskId: 'change',
      id: report.id,
      sequence: 1,
      previousDigest: null,
      event: { kind: 'report', report },
    },
  };
}

test('review preserves the latest report selection when earlier reads arrive late', async () => {
  const c = client();
  const earlier = c.run('inspect("first")');
  const later = c.run('inspect("second")');
  c.requests[1].respond({
    ...history('second'),
    report: { ...history('second').report, title: 'Checkout fails' },
  });
  await later;
  c.requests[0].respond(history('first'));
  await earlier;
  assert.equal(c.get('selected-id').textContent, 'Checkout fails');
  assert.equal(c.run('selected.id'), 'second');
  const continued = new URLSearchParams(c.get('feedback-continuation').href.split('#')[1]);
  assert.equal(continued.get('feedback'), 'second');
  assert.deepEqual(JSON.parse(continued.get('feedbackSelection')), {
    sequence: 1,
    digest: 'a'.repeat(64),
  });
  assert.equal(c.get('feedback-continuation').hidden, false);
});

test('localized task overview labels keep internal surface IDs out of the Chinese UI', () => {
  const html = reviewHtml('zh-CN');
  assert.match(html, /端覆盖声明/);
  assert.match(html, /动态客户端/);
});

test('feedback inspection displays actual target context literally and missing context stays unknown', async () => {
  const c = client(),
    value = history('context');
  value.report.target.environment = '<script>fixture</script>';
  value.report.target.dataIdentity = 'fixture & revision';
  const inspect = c.run('inspect("context")');
  c.requests[0].respond(value);
  await inspect;
  const text = (node) => node.textContent + (node.children ?? []).map(text).join('');
  assert.match(text(c.get('inspection')), /Observed environment: <script>fixture<\/script>/);
  assert.match(text(c.get('inspection')), /Observed data identity: fixture & revision/);
  const legacy = c.run('inspect("legacy")');
  c.requests[1].respond(history('legacy'));
  await legacy;
  assert.match(text(c.get('inspection')), /Observed environment: Not recorded/);
  assert.match(text(c.get('inspection')), /Observed data identity: Not recorded/);
});

test('a late failure cannot clear a newer selected report or disable its editor', async () => {
  const c = client();
  c.run('reportAccessDisabled=false;$("update-fields").disabled=false');
  const earlier = c.run('inspect("first")');
  const later = c.run('inspect("second")');
  c.requests[1].respond(history('second'));
  await later;
  c.requests[0].respond({ error: 'Earlier report became unavailable' }, 400);
  await earlier;
  assert.equal(c.run('selected.id'), 'second');
  assert.equal(c.get('update-fields').disabled, false);
  assert.doesNotMatch(c.get('message').textContent, /Earlier report/);
});

test('selecting another report immediately removes the old content and holds edits', async () => {
  const c = client();
  const first = c.run('inspect("first")');
  c.requests[0].respond(history('first'));
  await first;
  const next = c.run('inspect("second")');
  assert.equal(c.run('selected'), null);
  assert.equal(c.get('inspection').children.length, 0);
  assert.equal(c.get('feedback-continuation').hidden, true);
  assert.equal(c.get('update-fields').disabled, true);
  c.requests[1].respond(history('second'));
  await next;
  assert.equal(c.run('selected.id'), 'second');
});

const snapshot = {
  delivery: {
    task: { id: 'change', title: 'Task', outcome: 'Outcome' },
    feedback: { records: [], issues: [], truncated: false },
    receipt: { path: null },
    evidence: { records: [] },
  },
  html: '<p>Snapshot</p>',
  allowFeedback: true,
};

test('refresh hides the actionable workbench before reading and keeps it hidden on failure', async () => {
  const c = client();
  c.get('product-overview').hidden = false;
  const refresh = c.run('refresh()');
  assert.equal(c.get('product-overview').hidden, true);
  c.requests[0].respond({ error: 'Current task unavailable' }, 503);
  await assert.rejects(refresh, /Current task unavailable/);
  assert.equal(c.get('product-overview').hidden, true);
});

test('a feedback deep link opens and inspects only the linked report without sending a write', async () => {
  const c = client({ hash: '#feedback=original-report' }),
    loading = c.run('openInitialReview()');
  assert.equal(c.get('feedback-panel').hidden, false);
  assert.equal(c.get('known-id').value, 'original-report');
  c.requests[0].respond(snapshot);
  await new Promise(setImmediate);
  assert.equal(c.requests[1].path, '/api/feedback/original-report');
  c.requests[1].respond(history('original-report'));
  await loading;
  assert.equal(c.run('selected.id'), 'original-report');
  assert.ok(c.requests.every((r) => r.body === undefined));
});

test('same-page feedback links use hash navigation and read the newly selected report', async () => {
  const c = client();
  const first = c.run('inspect("first-report")');
  c.requests[0].respond(history('first-report'));
  await first;
  const stale = c.run('inspect("first-report")');
  c.run('token="fixture-token";location.hash="#feedback=second-report"');
  const navigation = c.events.hashchange();
  assert.equal(c.run('selected'), null);
  assert.equal(c.get('inspection').children.length, 0);
  assert.equal(c.get('update-fields').disabled, true);
  assert.equal(c.get('feedback-continuation').hidden, true);
  c.requests[1].respond(history('first-report'));
  await stale;
  assert.equal(c.run('selected'), null);
  assert.equal(c.get('update-fields').disabled, true);
  c.requests[2].respond(snapshot);
  await new Promise(setImmediate);
  assert.equal(c.get('update-fields').disabled, true);
  assert.equal(c.requests[3].path, '/api/feedback/second-report');
  c.requests[3].respond(history('second-report'));
  await navigation;
  assert.equal(c.get('feedback-panel').hidden, false);
  assert.equal(c.run('selected.id'), 'second-report');
  assert.ok(c.requests.every((r) => r.body === undefined));
});

test('feedback deep links remain readable when task overview fails and never enable writing from history alone', async () => {
  const c = client({ hash: '#feedback=original-report' }),
    loading = c.run('openInitialReview()');
  c.run("$('report-fields').disabled=true");
  c.requests[0].respond({ error: 'Configuration unavailable' }, 503);
  await new Promise(setImmediate);
  c.requests[1].respond(history('original-report'));
  await loading;
  assert.equal(c.run('selected.id'), 'original-report');
  assert.equal(c.get('update-fields').disabled, true);
  assert.match(
    c.get('message').textContent,
    /task overview could not be read: Configuration unavailable/,
  );
});

test('initial navigation cannot override a user who changes the task view during loading', async () => {
  const c = client({ hash: '#feedback=original-report' }),
    loading = c.run('openInitialReview()');
  c.run('showPanel("delivery-panel")');
  c.requests[0].respond(snapshot);
  await loading;
  assert.equal(c.requests.length, 1);
  assert.equal(c.get('delivery-panel').hidden, false);
  assert.equal(c.run('selected'), null);
});

test('invalid and ambiguous navigation fragments never inspect arbitrary reports while an evidence link only changes view', async () => {
  for (const hash of [
    '#feedback=../escape',
    '#feedback=one&feedback=two',
    '#feedback=one&view=evidence',
    '#view=unknown',
  ]) {
    const c = client({ hash }),
      loading = c.run('openInitialReview()');
    c.requests[0].respond(snapshot);
    await loading;
    assert.equal(c.requests.length, 1, hash);
    assert.match(c.get('message').textContent, /Invalid task navigation link/);
  }
  const c = client({ hash: '#view=evidence' }),
    loading = c.run('openInitialReview()');
  c.requests[0].respond(snapshot);
  await loading;
  assert.equal(c.get('delivery-panel').hidden, false);
  assert.equal(c.requests.length, 1);
  assert.ok(c.requests.every((r) => r.body === undefined));
});

test('a completed write does not move the reader back to a report they left', async () => {
  const c = client();
  const first = c.run('inspect("first")');
  c.requests[0].respond(history('first'));
  await first;
  c.run('reportAccessDisabled=false;$("update-fields").disabled=false');
  const writing = c.run('submitUpdate({preventDefault(){}})');
  const second = c.run('inspect("second")');
  c.requests[2].respond(history('second'));
  await second;
  c.requests[1].respond({ taskId: 'change', id: 'first', sequence: 2 });
  await new Promise(setImmediate);
  assert.equal(c.requests[3].path, '/api/delivery');
  c.requests[3].respond(snapshot);
  await writing;
  assert.equal(c.run('selected.id'), 'second');
  assert.equal(c.requests.length, 4, 'No new inspection of the earlier report');
  assert.match(c.get('message').textContent, /current selection kept: first/);
});

test('a delayed write conflict cannot disable another report selected meanwhile', async () => {
  const c = client();
  const first = c.run('inspect("first")');
  c.requests[0].respond(history('first'));
  await first;
  c.run('reportAccessDisabled=false;$("update-fields").disabled=false');
  const writing = c.run('submitUpdate({preventDefault(){}})');
  const second = c.run('inspect("second")');
  c.requests[2].respond(history('second'));
  await second;
  c.requests[1].respond({ error: 'changed since inspection' }, 409);
  await writing;
  assert.equal(c.run('selected.id'), 'second');
  assert.equal(c.get('update-fields').disabled, false);
  assert.match(c.get('message').textContent, /Update result for first/);
});

test('overlapping refreshes retain the newest requested snapshot', async () => {
  const c = client();
  const old = c.run('refresh()');
  const fresh = c.run('refresh()');
  const view = (title) => ({
    ...snapshot,
    delivery: { ...snapshot.delivery, task: { title, outcome: 'Outcome' } },
  });
  c.requests[1].respond(view('Current'));
  await fresh;
  c.requests[0].respond(view('Earlier'));
  await old;
  assert.equal(c.get('task-title').textContent, 'Current');
  assert.equal(c.run('current.task.title'), 'Current');
});

test('an earlier refresh failure cannot report failure after a current snapshot loaded', async () => {
  const c = client();
  const old = c.run('refresh()');
  const fresh = c.run('refresh()');
  c.requests[1].respond(snapshot);
  await fresh;
  c.requests[0].respond({ error: 'Earlier snapshot unavailable' }, 400);
  await assert.doesNotReject(old);
  assert.equal(c.run('current.task.title'), 'Task');
});

test('a confirmed report stays accessible when its follow-up refresh fails', async () => {
  const c = client();
  c.run(
    'current = {taskDigest: "test-digest"}; reportAccessDisabled=false;$("update-fields").disabled=false',
  );
  c.get('steps').value = 'Observe a result';
  c.get('scenario').value = 'reported-scene';
  const saving = c.run('submitReport({preventDefault(){}})');
  const savedId = JSON.parse(c.requests[0].body).id;
  c.requests[0].respond(reportAcknowledgement(c.requests[0]));
  await new Promise(setImmediate);
  c.requests[1].respond({ error: 'Refresh unavailable' }, 503);
  await saving;
  assert.equal(c.get('known-id').value, savedId);
  assert.equal(c.get('feedback-panel').hidden, false);
  assert.equal(c.get('report-panel').hidden, true);
  assert.ok(c.get('message').textContent.includes('Report saved: ' + savedId));
  assert.equal(
    c.get('message').children.find((node) => node.href)?.href,
    '/results#scenario=reported-scene',
  );
  assert.equal(c.run('pendingReport'), null, 'A confirmed save is not an uncertain pending write');
});

test('continuation is prepared for the inspected sequence and copied only on explicit action', async () => {
  const c = client();
  const inspection = c.run('inspect("first")');
  c.requests[0].respond(history('first'));
  await inspection;
  const preparing = c.run('prepareHandoff()');
  assert.equal(
    c.requests[1].path,
    '/api/feedback/first/handoff?sequence=1&digest=' + 'a'.repeat(64),
  );
  c.requests[1].respond({
    taskId: 'change',
    feedbackId: 'first',
    sequence: 1,
    latestEventSha256: 'a'.repeat(64),
    markdown: '# Continue first',
  });
  await preparing;
  assert.equal(c.get('handoff-text').value, '# Continue first');
  assert.equal(c.copied.length, 0);
  await c.run('copyHandoff()');
  assert.deepEqual(c.copied, ['# Continue first']);
  c.run('navigator.clipboard.writeText = async () => { throw new Error("Unavailable"); }');
  await c.run('copyHandoff()');
  assert.equal(c.get('handoff-text').selected, true);
  assert.match(c.get('message').textContent, /copy it manually/);
});

test('a continuation prepared for an earlier report cannot reappear after switching', async () => {
  const c = client();
  const first = c.run('inspect("first")');
  c.requests[0].respond(history('first'));
  await first;
  const preparing = c.run('prepareHandoff()');
  const second = c.run('inspect("second")');
  c.requests[2].respond(history('second'));
  await second;
  c.requests[1].respond({ markdown: 'Earlier private report' });
  await preparing;
  assert.equal(c.get('handoff-text').value, '');
  assert.equal(c.get('handoff-copy').disabled, true);
  assert.equal(c.get('handoff-preview').hidden, true);
  assert.equal(c.run('selected.id'), 'second');
});

test('evidence selection clears the old snapshot and preserves the newest response', async () => {
  const c = client();
  c.get('evidence-path').value = '.clinx/runs/old/receipt.json';
  c.get('evidence-claim').value = 'local';
  const old = c.run('applyEvidence()');
  assert.equal(c.get('snapshot').srcdoc, '');
  assert.match(c.requests[0].path, /receipt=/);
  c.get('evidence-path').value = '.clinx/runs/new/receipt.json';
  const fresh = c.run('applyEvidence()');
  const selected = {
    ...snapshot,
    delivery: {
      ...snapshot.delivery,
      claim: 'local',
      receipt: { path: '.clinx/runs/new/receipt.json' },
    },
  };
  c.requests[1].respond(selected);
  await fresh;
  c.requests[0].respond({ error: 'Old selection failed' }, 400);
  await old;
  assert.equal(c.get('snapshot').hidden, false);
  assert.match(c.get('evidence-current').textContent, /runs\/new/);
  assert.doesNotMatch(c.get('message').textContent, /Old selection failed/);
});

test('a failed selection clears the prior verdict and remains the refresh target', async () => {
  const c = client();
  c.get('evidence-path').value = 'missing.json';
  c.get('evidence-claim').value = 'unknown';
  const selecting = c.run('applyEvidence()');
  c.requests[0].respond({ error: 'Unknown claim' }, 400);
  await selecting;
  assert.equal(c.get('snapshot').srcdoc, '');
  assert.match(c.get('evidence-current').textContent, /could not be reviewed/);
  const retry = c.run('refresh()');
  assert.match(c.requests[1].path, /claim=unknown/);
  c.requests[1].respond(snapshot);
  await retry;
});

test('a confirmed feedback update remains saved when evidence refresh fails', async () => {
  const c = client(),
    inspection = c.run('inspect("first")');
  c.requests[0].respond(history('first'));
  await inspection;
  c.run('reportAccessDisabled=false;$("update-fields").disabled=false');
  const saving = c.run('submitUpdate({preventDefault(){}})');
  c.requests[1].respond({ taskId: 'change', id: 'first', sequence: 2 });
  await new Promise(setImmediate);
  c.requests[2].respond({ error: 'Selected claim changed' }, 400);
  await saving;
  assert.match(c.get('message').textContent, /Update saved: first · #2/);
  assert.doesNotMatch(c.get('message').textContent, /Correct the input/);
  assert.equal(c.get('known-id').value, 'first');
  assert.equal(c.get('update-submit').disabled, false);
});

test('unmatched successful update responses retain the draft and sequence without another write or refresh', async () => {
  for (const response of [
    {},
    { id: 'first', sequence: 2 },
    { taskId: 'other-task', id: 'first', sequence: 2 },
    { taskId: 'change', id: 'other-report', sequence: 2 },
    { taskId: 'change', id: 'first', sequence: 3 },
  ]) {
    const c = client(),
      inspection = c.run('inspect("first")');
    c.requests[0].respond(history('first'));
    await inspection;
    c.run(
      'reportAccessDisabled=false;$("update-fields").disabled=false;window.clinxDraft={reset:()=>{throw Error("Retain draft")}}',
    );
    c.get('update-summary').value = 'Keep this pending finding';
    const saving = c.run('submitUpdate({preventDefault(){}})');
    c.requests[1].respond(response);
    await saving;
    assert.equal(c.get('update-summary').value, 'Keep this pending finding');
    assert.equal(c.run('selected.latest.sequence'), 1);
    assert.equal(c.get('update-fields').disabled, true);
    assert.equal(c.requests.length, 2);
    assert.match(c.get('message').textContent, /acknowledgement is unconfirmed/);
    await c.run('submitUpdate({preventDefault(){}})');
    assert.equal(c.requests.length, 2, 'reinspection is required before another update');
  }
});

test('an unmatched late update acknowledgement cannot disable another selected report', async () => {
  const c = client(),
    first = c.run('inspect("first")');
  c.requests[0].respond(history('first'));
  await first;
  c.run('reportAccessDisabled=false;$("update-fields").disabled=false');
  const saving = c.run('submitUpdate({preventDefault(){}})');
  const second = c.run('inspect("second")');
  c.requests[2].respond(history('second'));
  await second;
  c.requests[1].respond({ taskId: 'change', id: 'wrong-report', sequence: 2 });
  await saving;
  assert.equal(c.run('selected.id'), 'second');
  assert.equal(c.get('update-fields').disabled, false);
  assert.equal(c.requests.length, 3);
  assert.match(c.get('message').textContent, /unconfirmed for first/);
});

test('overview is hidden during refresh and stays unavailable after a failed newest read', async () => {
  const c = client();
  c.get('overview-body').hidden = false;
  c.get('overview-workflow').hidden = false;
  c.get('delivery-summary').hidden = false;
  const loading = c.run('refresh()');
  assert.equal(c.get('overview-body').hidden, true);
  assert.equal(c.get('overview-workflow').hidden, true);
  assert.equal(c.get('delivery-summary').hidden, true);
  c.requests[0].respond({ error: 'Current sources unavailable' }, 400);
  await assert.rejects(loading, /Current sources unavailable/);
  assert.equal(c.get('overview-workflow').hidden, true);
  assert.equal(c.get('delivery-summary').hidden, true);
  assert.match(c.get('overview-state').textContent, /could not be read/);
});

const receiptFiles = (name) => ({
  path: name,
  receiptDigest: 'a'.repeat(64),
  runId: 'run',
  checks: [
    {
      id: name,
      execution: 'completed',
      exitCode: 0,
      signal: null,
      outputTruncated: false,
      artifacts: [],
    },
  ],
});

test('compiler grouping counts only matching complete preview lines, with bounded groups', () => {
  const c = client();
  const sample =
    'src/a.ts(1,2): error TS1005: expected\nsrc/a.ts(2,3): error TS1005: expected\nordinary output\nother.ts(1,1): error TS1109: expression';
  const partial = c.run('diagnosticSummary(' + JSON.stringify(sample) + ',true)');
  assert.match(partial, /preview: 2/);
  assert.match(partial, /src\/a.ts · TS1005 · 2/);
  assert.doesNotMatch(partial, /other.ts/);
  assert.match(partial, /not distinct defects or tests/);
  const complete = c.run('diagnosticSummary(' + JSON.stringify(sample) + ',false)');
  assert.match(complete, /preview: 3/);
  assert.match(complete, /other.ts · TS1109 · 1/);
  assert.match(c.run('diagnosticSummary("",false)'), /No matching/);
  const many = Array.from(
    { length: 100 },
    (_, i) => 'file' + i + '.ts(1,1): error TS1005: token',
  ).join('\n');
  const grouped = c.run('diagnosticSummary(' + JSON.stringify(many) + ',false)');
  assert.match(grouped, /Diagnostic lines in unlisted groups: 80/);
  assert.doesNotMatch(grouped, /file20.ts/);
});

test('partial UTF-8 preview stays literal, reports limits, and clears on invalid or late reads', async () => {
  const c = client();
  c.run(
    'var fileData={path:"receipt",receiptDigest:"digest",runId:"run",checks:[{id:"check"}]};var fileMeta={path:"output"};var fileButton={};',
  );
  const read = () =>
    c.run('readReceiptFile(fileData,0,0,fileMeta,true,fileButton,receiptArtifactsVersion)');
  let loading = read();
  const bytes = Buffer.concat([
    Buffer.from('<script>unsafe()</script>\nsource.ts(1,1): error TS1005: x\n'),
    Buffer.from([0xe4, 0xb8]),
  ]);
  c.requests.at(-1).respondBytes(bytes, {
    'x-clinx-artifact-bytes': String(bytes.length + 10),
    'x-clinx-preview-truncated': 'true',
  });
  await loading;
  assert.match(c.get('receipt-artifact-text').textContent, /<script>unsafe/);
  assert.doesNotMatch(c.get('receipt-artifact-text').textContent, /\ufffd/);
  assert.match(c.get('receipt-artifact-status').textContent, /Partial preview/);
  assert.match(c.get('receipt-artifact-diagnostics').textContent, /preview: 1/);
  loading = read();
  c.requests
    .at(-1)
    .respondBytes([255], { 'x-clinx-artifact-bytes': '1', 'x-clinx-preview-truncated': 'false' });
  await loading;
  assert.equal(c.get('receipt-artifact-preview').hidden, true);
  assert.equal(c.get('receipt-artifact-diagnostics').textContent, '');
  assert.match(c.get('receipt-artifact-status').textContent, /could not be shown/);
  loading = read();
  c.run('clearReceiptArtifacts()');
  c.requests.at(-1).respondBytes(bytes, {
    'x-clinx-artifact-bytes': String(bytes.length),
    'x-clinx-preview-truncated': 'false',
  });
  await loading;
  assert.equal(c.get('receipt-artifact-text').textContent, '');
  assert.equal(c.get('receipt-artifact-diagnostics').textContent, '');
});
test('receipt file metadata never replaces a newer selected receipt with a late response', async () => {
  const c = client();
  c.run('current={receipt:{path:"first"}}');
  const first = c.run('loadReceiptArtifacts()');
  c.run('current={receipt:{path:"second"}}');
  const second = c.run('loadReceiptArtifacts()');
  c.requests[1].respond(receiptFiles('second'));
  await second;
  c.requests[0].respond(receiptFiles('first'));
  await first;
  assert.equal(c.get('receipt-artifact-list').children[0].children[0].textContent, 'second');
});
test('receipt file refresh clears old metadata and rejects a late failure from an earlier selection', async () => {
  const c = client();
  c.run('current={receipt:{path:"first"}}');
  const first = c.run('loadReceiptArtifacts()');
  c.run('current={receipt:{path:"second"}}');
  const second = c.run('loadReceiptArtifacts()');
  c.requests[1].respond(receiptFiles('second'));
  await second;
  c.requests[0].respond({ error: 'old selection failure' }, 400);
  await first;
  assert.doesNotMatch(c.get('receipt-artifact-status').textContent, /old selection/);
  const next = c.run('loadReceiptArtifacts()');
  assert.equal(c.get('receipt-artifact-list').children.length, 0);
  assert.equal(c.get('receipt-artifact-preview').hidden, true);
  c.requests[2].respond({ error: 'current file index unavailable' }, 400);
  await next;
  assert.equal(c.get('receipt-artifact-list').children.length, 0);
  assert.match(c.get('receipt-artifact-status').textContent, /current file index unavailable/);
});

function reportDraftClient() {
  const c = client();
  c.run(
    'current={taskDigest:"original-basis",task:{}};reportAccessDisabled=false;$("update-fields").disabled=false',
  );
  c.run(`draftData=${JSON.stringify(receiptFiles('saved/receipt.json'))}`);
  return c;
}
test('drafting from a check preserves user text and retains pinned references across changed context', () => {
  const c = reportDraftClient();
  c.get('report-title').value = 'User title';
  c.get('actual').value = 'User observation';
  c.run(
    'draftFromCheck(draftData,draftData.checks[0],receiptArtifactsVersion,"original-basis","Expected behavior")',
  );
  assert.equal(c.get('report-title').value, 'User title');
  assert.equal(c.get('actual').value, 'User observation');
  assert.equal(c.get('expected').value, 'Expected behavior');
  assert.equal(c.get('target').value, '');
  assert.equal(c.get('revision').value, '');
  assert.equal(c.get('steps').value, '');
  assert.equal(c.get('reporter').value, '');
  assert.equal(c.run('reportReferences[0].sha256'), 'a'.repeat(64));
  c.run('current.taskDigest="new-basis";renderReportDraft()');
  assert.equal(c.run('reportBasis.digest'), 'original-basis');
  assert.match(c.get('report-basis').textContent, /changed/);
  c.run(
    'draftFromCheck(draftData,draftData.checks[0],receiptArtifactsVersion,"new-basis","New expectation")',
  );
  assert.equal(c.run('reportReferences.length'), 1);
  assert.equal(c.get('expected').value, 'Expected behavior');
});
test('a readonly or uncertain report cannot be silently replaced by a result draft', () => {
  const c = reportDraftClient();
  c.run(
    'reportAccessDisabled=true;draftFromCheck(draftData,draftData.checks[0],receiptArtifactsVersion,"basis","Expected")',
  );
  assert.equal(c.run('reportReferences.length'), 0);
  c.run(
    'reportAccessDisabled=false;$("update-fields").disabled=false;pendingReport={id:"unknown-save"};draftFromCheck(draftData,draftData.checks[0],receiptArtifactsVersion,"basis","Expected")',
  );
  assert.equal(c.run('reportReferences.length'), 0);
  assert.match(c.get('message').textContent, /previous submission/);
  c.run(
    'pendingReport=null;draftFromCheck(draftData,draftData.checks[0],receiptArtifactsVersion,"basis","Expected");draftData.receiptDigest="b".repeat(64);draftFromCheck(draftData,draftData.checks[0],receiptArtifactsVersion,"basis","Expected")',
  );
  assert.equal(c.run('reportReferences[0].sha256'), 'a'.repeat(64));
  assert.match(c.get('message').textContent, /different bytes/);
});
test('a report submits its original draft basis and pinned receipt on a stable retry', async () => {
  const c = reportDraftClient();
  c.run(
    'draftFromCheck(draftData,draftData.checks[0],receiptArtifactsVersion,"original-basis","Expected");current.taskDigest="new-basis"',
  );
  c.get('steps').value = 'Observe result';
  const first = c.run('submitReport({preventDefault(){}})');
  assert.equal(c.get('report-fields').disabled, true);
  const body = JSON.parse(c.requests[0].body);
  assert.equal(body.observedTaskDigest, 'original-basis');
  assert.equal(body.references[0].sha256, 'a'.repeat(64));
  c.requests[0].respond({ error: 'Uncertain connection' }, 503);
  await first;
  assert.equal(c.get('report-fields').disabled, false);
  const retry = c.run('submitReport({preventDefault(){}})');
  assert.deepEqual(JSON.parse(c.requests[1].body), body);
  c.requests[1].respond({ error: 'Still unknown' }, 503);
  await retry;
});

test('completing a report save restores editing for the inspected feedback without bypassing readonly access', () => {
  const c = reportDraftClient();
  c.run('selected={id:"saved"};setReportWriting(true)');
  assert.equal(c.get('update-fields').disabled, true);
  c.run('setReportWriting(false)');
  assert.equal(c.get('update-fields').disabled, false);
  c.run('reportAccessDisabled=true;setReportWriting(false)');
  assert.equal(c.get('report-fields').disabled, true);
  assert.equal(c.get('update-fields').disabled, true);
});

function retainedDraftClient(options = {}) {
  const c = client(options);
  c.run(
    'current={taskDigest:"a".repeat(64),task:{}};reportAccessDisabled=false;$("update-fields").disabled=false',
  );
  c.get('report-title').value = '<img src=x onerror=alert(1)>';
  c.get('steps').value = 'Open the actual app\nObserve the result';
  c.get('scenario').value = 'old-scenario';
  c.get('target-environment').value = 'Isolated device <lab>';
  c.get('target-data').value = 'fixture & 42';
  return c;
}

test('tab draft retention is opt-in and reload restores literal fields, pinned evidence and original context without posting', () => {
  const c = retainedDraftClient();
  c.run('beginReportDraft()');
  assert.equal(c.storage.has(c.run('reportDraftKey')), false);
  c.get('report-remember').checked = true;
  c.run(
    'reportReferences=[{kind:"receipt",path:"saved/receipt.json",sha256:"b".repeat(64)}];beginReportDraft()',
  );
  const restored = client({ storage: c.storage });
  assert.equal(restored.get('report-title').value, c.get('report-title').value);
  assert.equal(restored.get('steps').value, c.get('steps').value);
  assert.equal(restored.get('scenario').value, 'old-scenario');
  assert.equal(restored.get('target-environment').value, 'Isolated device <lab>');
  assert.equal(restored.get('target-data').value, 'fixture & 42');
  assert.equal(restored.run('reportBasis.digest'), 'a'.repeat(64));
  assert.equal(restored.run('reportReferences[0].sha256'), 'b'.repeat(64));
  assert.equal(restored.requests.length, 0);
  restored.run('current={taskDigest:"c".repeat(64)};renderReportDraft();setReportWriting(false)');
  assert.match(restored.get('report-basis').textContent, /changed/);
  assert.equal(
    restored.get('report-fields').disabled,
    true,
    'Recovery does not grant feedback access',
  );
  const other = client({ storage: c.storage, pathname: '/tasks/other/' });
  assert.equal(other.get('report-title').value, '');
});

test('uncertain submission identity is retained before fetch and survives reload for an identical retry', async () => {
  const c = retainedDraftClient();
  c.get('report-remember').checked = true;
  const first = c.run('submitReport({preventDefault(){}})');
  const payload = JSON.parse(c.requests[0].body);
  assert.equal(payload.target.environment, 'Isolated device <lab>');
  assert.equal(payload.target.dataIdentity, 'fixture & 42');
  const stored = JSON.parse(c.storage.get(c.run('reportDraftKey')));
  assert.equal(stored.pending.id, payload.id);
  assert.doesNotMatch(c.get('report-draft-status').textContent, /has not been published/);
  c.requests[0].respond({ error: 'Connection lost' }, 503);
  await first;
  const restored = client({ storage: c.storage });
  assert.equal(restored.requests.length, 0, 'Reload does not replay the POST');
  assert.match(restored.get('report-draft-status').textContent, /uncertain submission/);
  assert.match(restored.get('report-recover-submission').textContent, new RegExp(payload.id));
  restored.run(
    'current={taskDigest:"b".repeat(64)};reportAccessDisabled=false;$("update-fields").disabled=false',
  );
  const retry = restored.run('submitReport({preventDefault(){}})');
  assert.deepEqual(JSON.parse(restored.requests[0].body), payload);
  restored.requests[0].respond(reportAcknowledgement(restored.requests[0], true));
  await new Promise(setImmediate);
  restored.requests[1].respond({ error: 'Read unavailable' }, 503);
  await retry;
  assert.equal(c.storage.has(c.run('reportDraftKey')), false);
  assert.equal(restored.get('known-id').value, payload.id);
  assert.equal(restored.get('report-recover-submission').hidden, true);
});

test('malformed, oversized and inconsistent tab drafts stay unapplied and are only removed explicitly', () => {
  const c = retainedDraftClient();
  c.get('report-remember').checked = true;
  c.run('beginReportDraft()');
  const key = c.run('reportDraftKey'),
    valid = c.storage.get(key),
    data = JSON.parse(valid);
  for (const raw of [
    '{',
    'x'.repeat(256 * 1024 + 1),
    JSON.stringify({ ...data, version: 2 }),
    JSON.stringify({ ...data, fields: { ...data.fields, scenario: '../other' } }),
    JSON.stringify({ ...data, fields: { ...data.fields, 'target-environment': 42 } }),
    JSON.stringify({ ...data, fields: { ...data.fields, 'target-data': 'x'.repeat(16385) } }),
    JSON.stringify({ ...data, basis: { digest: 'bad' } }),
    JSON.stringify({ ...data, references: [{ kind: 'receipt', path: 'saved', sha256: null }] }),
    JSON.stringify({
      ...data,
      pending: {
        id: randomUUID(),
        reportedAt: new Date().toISOString(),
        observedTaskDigest: 'b'.repeat(64),
      },
    }),
  ]) {
    const storage = new Map([[key, raw]]),
      restored = client({ storage });
    assert.equal(restored.get('report-title').value, '');
    assert.equal(restored.run('pendingReport'), undefined);
    assert.equal(storage.get(key), raw);
    assert.match(restored.get('report-draft-status').textContent, /invalid or too large/);
    restored.run('resetReportDraft()');
    assert.equal(storage.has(key), false);
  }
});

test('original tab drafts recover missing target context and retry the same uncertain submission', async () => {
  const c = retainedDraftClient();
  c.get('target-environment').value = '';
  c.get('target-data').value = '';
  c.get('report-remember').checked = true;
  const submission = c.run('submitReport({preventDefault(){}})');
  const payload = JSON.parse(c.requests[0].body);
  c.requests[0].respond({ error: 'Connection lost' }, 503);
  await submission;
  const key = c.run('reportDraftKey'),
    original = JSON.parse(c.storage.get(key));
  delete original.fields['target-environment'];
  delete original.fields['target-data'];
  const bytes = JSON.stringify(original);
  c.storage.set(key, bytes);
  const restored = client({ storage: c.storage });
  assert.equal(restored.get('target-environment').value, '');
  assert.equal(restored.get('target-data').value, '');
  assert.equal(restored.run('pendingReport.id'), payload.id);
  assert.equal(restored.requests.length, 0);
  assert.equal(c.storage.get(key), bytes, 'Read does not rewrite stored legacy data');
  restored.run(
    'current={taskDigest:"b".repeat(64)};reportAccessDisabled=false;$("update-fields").disabled=false',
  );
  const retry = restored.run('submitReport({preventDefault(){}})');
  assert.deepEqual(JSON.parse(restored.requests[0].body), payload);
  restored.requests[0].respond({ error: 'Still unavailable' }, 503);
  await retry;
});

test('storage errors preserve editable content and prevent submission when requested recovery cannot be saved', async () => {
  const c = retainedDraftClient({ storageFailure: true });
  c.get('report-remember').checked = true;
  await c.run('submitReport({preventDefault(){}})');
  assert.equal(c.requests.length, 0);
  assert.match(c.get('report-draft-status').textContent, /could not be retained/);
  assert.equal(c.get('report-title').value, '<img src=x onerror=alert(1)>');
  c.get('report-remember').checked = false;
  const submission = c.run('submitReport({preventDefault(){}})');
  assert.equal(c.requests.length, 1);
  c.requests[0].respond({ error: 'Unavailable' }, 503);
  await submission;
  assert.equal(c.run('forgetReportDraft()'), false);
  assert.match(c.get('report-draft-status').textContent, /could not be removed/);
});

test('turning retention off preserves form contents and reset clears retained submission identity', () => {
  const c = retainedDraftClient();
  c.get('report-remember').checked = true;
  c.run('beginReportDraft()');
  const key = c.run('reportDraftKey');
  assert.ok(c.storage.has(key));
  c.get('report-remember').checked = false;
  c.run('forgetReportDraft()');
  assert.equal(c.storage.has(key), false);
  assert.equal(c.get('steps').value, 'Open the actual app\nObserve the result');
  c.get('report-remember').checked = true;
  c.run('persistReportDraft();resetReportDraft()');
  assert.equal(c.storage.has(key), false);
  assert.equal(c.run('pendingReport'), null);
  assert.equal(c.run('reportBasis'), undefined);
});

const observationEntry = (id = '11111111-1111-4111-8111-111111111111') => ({
  id,
  recordSha256: 'd'.repeat(64),
  recordDigest: 'e'.repeat(64),
  integrity: 'intact',
  localBinding: 'changed',
  reasons: ['Historical source revision'],
  record: {
    id,
    capturedInputs: { taskDigest: 'a'.repeat(64) },
    observation: {
      summary: 'Observed failure <literal>',
      outcome: 'fail',
      obligations: ['browser-journey'],
      observer: 'Original observer',
      observedAt: '2026-01-01T00:00:00Z',
      limitations: ['No remote attestation'],
      target: {
        identity: 'Actual device',
        revision: 'old-build',
        environment: 'isolated <lab>',
        dataIdentity: 'fixture-v2',
      },
    },
  },
});
async function observationClient(options = {}) {
  const entry = observationEntry();
  const c = client({
    hash: '#observation=' + entry.id + '&observation-digest=' + entry.recordSha256,
    ...options,
  });
  const load = c.run('openInitialReview()');
  c.requests[0].respond(snapshot);
  await new Promise(setImmediate);
  assert.equal(c.requests[1].path, '/api/observations/' + entry.id);
  c.requests[1].respond({ records: [entry] });
  await load;
  return { c, entry };
}

test('observation navigation reads a pinned record and only explicit drafting preserves its historical basis', async () => {
  const { c, entry } = await observationClient();
  assert.equal(c.get('report-panel').hidden, false);
  assert.equal(c.get('actual').value, '');
  assert.ok(c.requests.every((r) => r.body === undefined));
  c.get('report-remember').checked = true;
  c.run('draftFromObservation()');
  assert.equal(c.get('actual').value, entry.record.observation.summary);
  assert.equal(c.get('target').value, 'Actual device');
  assert.equal(c.get('revision').value, 'old-build');
  assert.equal(c.get('target-environment').value, 'isolated <lab>');
  assert.equal(
    c.get('reporter').value,
    '',
    'Original observer is not assumed to be the new reporter',
  );
  assert.equal(c.run('reportBasis.digest'), 'a'.repeat(64));
  assert.equal(c.run('reportReferences[0].sha256'), entry.recordSha256);
  c.run('draftFromObservation()');
  assert.equal(c.run('reportReferences.length'), 1);
  const restored = client({ storage: c.storage });
  assert.equal(restored.get('actual').value, entry.record.observation.summary);
  assert.equal(restored.run('reportReferences[0].id'), entry.id);
  assert.equal(restored.requests.length, 0);
  c.run('reportAccessDisabled=false;$("update-fields").disabled=false');
  const posting = c.run('submitReport({preventDefault(){}})');
  const payload = JSON.parse(c.requests[2].body);
  assert.equal(payload.observedTaskDigest, 'a'.repeat(64));
  assert.deepEqual(payload.references, [
    { kind: 'observation', id: entry.id, sha256: entry.recordSha256 },
  ]);
  c.requests[2].respond({ error: 'Unknown save' }, 503);
  await posting;
});

test('observation drafting preserves user context and refuses uncertain submissions, mixed bases and readonly sessions', async () => {
  const { c } = await observationClient();
  c.get('actual').value = 'Existing investigation';
  c.get('target').value = 'Different stated target';
  c.run('draftFromObservation()');
  assert.equal(c.get('actual').value, 'Existing investigation');
  assert.equal(c.get('target').value, 'Different stated target');
  assert.equal(
    c.get('revision').value,
    '',
    'Never combine a different target with observed version',
  );
  assert.equal(c.get('target-environment').value, '');
  c.run('reportReferences=[];pendingReport={id:"uncertain"};draftFromObservation()');
  assert.equal(c.run('reportReferences.length'), 0);
  c.run('pendingReport=null;reportBasis={digest:"b".repeat(64)};draftFromObservation()');
  assert.equal(c.run('reportReferences.length'), 0);
  assert.match(c.get('message').textContent, /different task basis/);
  c.run('reportBasis=undefined;reportAccessDisabled=true;draftFromObservation()');
  assert.equal(c.run('reportReferences.length'), 0);
});

test('changed observations and late reads cannot create or replace draft candidates', async () => {
  const c = client(),
    entry = observationEntry();
  c.run('reportAccessDisabled=false;$("update-fields").disabled=false');
  const stale = c.run(`loadObservationDraft("${entry.id}","${'d'.repeat(64)}")`);
  const latest = c.run(`loadObservationDraft("${entry.id}","${'f'.repeat(64)}")`);
  c.requests[1].respond({ records: [entry] });
  await latest;
  assert.match(c.get('observation-draft-status').textContent, /changed or is unavailable/);
  c.requests[0].respond({ records: [entry] });
  await stale;
  assert.equal(c.run('observationDraft'), undefined);
  c.run('draftFromObservation()');
  assert.equal(c.run('reportReferences.length'), 0);
  const leaving = c.run(`loadObservationDraft("${entry.id}","${'d'.repeat(64)}")`);
  c.run('showPanel("delivery-panel")');
  c.requests[2].respond({ records: [entry] });
  await leaving;
  assert.equal(c.run('observationDraft'), undefined);
});

test('ambiguous observation links and malformed retained observation references never get imported', async () => {
  const id = observationEntry().id,
    digest = 'd'.repeat(64);
  for (const hash of [
    '#observation=../escape&observation-digest=' + digest,
    '#observation=' + id,
    '#observation-digest=' + digest,
    '#observation=' + id + '&observation=' + id + '&observation-digest=' + digest,
    '#observation=' + id + '&view=evidence&observation-digest=' + digest,
  ]) {
    const c = client({ hash }),
      load = c.run('openInitialReview()');
    c.requests[0].respond(snapshot);
    await load;
    assert.equal(c.requests.length, 1);
    assert.match(c.get('message').textContent, /Invalid task navigation/);
  }
  const { c } = await observationClient();
  c.get('report-remember').checked = true;
  c.run('draftFromObservation()');
  const key = c.run('reportDraftKey'),
    good = JSON.parse(c.storage.get(key));
  for (const references of [
    [{ kind: 'observation', id: '../other', sha256: digest }],
    [{ kind: 'observation', id, sha256: null }],
    [good.references[0], good.references[0]],
  ]) {
    const storage = new Map([[key, JSON.stringify({ ...good, references })]]),
      recovered = client({ storage });
    assert.equal(recovered.run('reportReferences.length'), 0);
    assert.match(recovered.get('report-draft-status').textContent, /invalid or too large/);
  }
});

async function updateReferenceClient() {
  const c = client(),
    entry = observationEntry();
  const loaded = c.run('refresh()');
  c.requests.at(-1).respond({
    ...snapshot,
    delivery: {
      ...snapshot.delivery,
      evidence: {
        records: [{ id: entry.id, observation: entry.record.observation }],
        issues: [],
        truncated: false,
      },
    },
  });
  await loaded;
  const opened = c.run('inspect("original")');
  const report = history('original');
  report.report.target = {
    identity: 'Actual device',
    revision: 'before-repair',
    environment: '<original & environment>',
  };
  c.requests.at(-1).respond(report);
  await opened;
  return { c, entry, key: 'observation:' + entry.id };
}
const uiValue = (c, source) => JSON.parse(c.run('JSON.stringify(' + source + ')'));

test('update evidence requires inspection and explicit selection, compares actual targets and pins submitted bytes', async () => {
  const { c, entry, key } = await updateReferenceClient();
  c.run(`chooseUpdateReference(${JSON.stringify(key)},true)`);
  assert.deepEqual(uiValue(c, 'updateReferenceValues()'), []);
  const reading = c.run(`inspectUpdateReference(${JSON.stringify(key)})`);
  assert.ok(c.requests.at(-1).path.endsWith(entry.id));
  assert.equal(c.requests.at(-1).body, undefined);
  c.requests.at(-1).respond({ records: [entry] });
  await reading;
  assert.deepEqual(uiValue(c, 'updateReferenceValues()'), []);
  const lines = uiValue(c, `updateReferenceRows.get(${JSON.stringify(key)}).lines`)
    .flat()
    .join('\n');
  assert.match(lines, /same recorded value/);
  assert.match(lines, /different recorded values/);
  assert.match(lines, /comparison incomplete/);
  assert.match(lines, /<original & environment>/);
  assert.match(lines, /Historical source revision/);
  assert.match(lines, /does not close feedback/);
  c.run(`chooseUpdateReference(${JSON.stringify(key)},true)`);
  const writing = c.run('submitUpdate({preventDefault(){}})');
  const request = c.requests.at(-1),
    payload = JSON.parse(request.body);
  assert.deepEqual(payload.references, [
    { kind: 'observation', id: entry.id, sha256: entry.recordSha256 },
  ]);
  assert.equal(payload.expectedSequence, 1);
  const count = c.requests.length;
  await c.run('submitUpdate({preventDefault(){}})');
  assert.equal(c.requests.length, count, 'duplicate submit while in flight must not write');
  request.respond({ error: 'changed since inspection' }, 409);
  await writing;
  assert.equal(c.get('update-fields').disabled, true);
  assert.equal(uiValue(c, 'updateReferenceValues()')[0].sha256, entry.recordSha256);
});

test('refresh retains selected update bytes even outside the new index and reinspection needs explicit deselection', async () => {
  const { c, entry, key } = await updateReferenceClient();
  let reading = c.run(`inspectUpdateReference(${JSON.stringify(key)})`);
  c.requests.at(-1).respond({ records: [entry] });
  await reading;
  c.run(`chooseUpdateReference(${JSON.stringify(key)},true)`);
  const refresh = c.run('refresh()');
  c.requests.at(-1).respond(snapshot);
  await refresh;
  assert.equal(uiValue(c, 'updateReferenceValues()')[0].sha256, entry.recordSha256);
  const count = c.requests.length;
  await c.run(`inspectUpdateReference(${JSON.stringify(key)})`);
  assert.equal(c.requests.length, count);
  c.run(`chooseUpdateReference(${JSON.stringify(key)},false)`);
  reading = c.run(`inspectUpdateReference(${JSON.stringify(key)})`);
  c.requests.at(-1).respond({ records: [{ ...entry, recordSha256: 'f'.repeat(64) }] });
  await reading;
  assert.deepEqual(uiValue(c, 'updateReferenceValues()'), []);
  c.run(`chooseUpdateReference(${JSON.stringify(key)},true)`);
  assert.equal(uiValue(c, 'updateReferenceValues()')[0].sha256, 'f'.repeat(64));
});

test('late and malformed candidate inspections cannot authorize update references on another report', async () => {
  const { c, entry, key } = await updateReferenceClient();
  const old = c.run(`inspectUpdateReference(${JSON.stringify(key)})`),
    oldRequest = c.requests.at(-1);
  const next = c.run('inspect("another")');
  c.requests.at(-1).respond(history('another'));
  await next;
  oldRequest.respond({ records: [entry] });
  await old;
  assert.deepEqual(uiValue(c, 'updateReferenceValues()'), []);
  assert.equal(c.run(`updateReferenceRows.get(${JSON.stringify(key)}).pinned`), null);
  const invalid = c.run(`inspectUpdateReference(${JSON.stringify(key)})`);
  c.requests.at(-1).respond({ records: [{ ...entry, recordSha256: null }] });
  await invalid;
  c.run(`chooseUpdateReference(${JSON.stringify(key)},true)`);
  assert.deepEqual(uiValue(c, 'updateReferenceValues()'), []);
  assert.match(
    c.run(`updateReferenceRows.get(${JSON.stringify(key)}).error`),
    /Missing record digest/,
  );
});

test('receipt candidates pin inspected bytes without claiming execution metadata proves acceptance', async () => {
  const { c } = await updateReferenceClient(),
    path = '.clinx/runs/11111111-1111-4111-8111-111111111111/receipt.json',
    key = 'receipt:' + path;
  c.run(`current.receipt.path=${JSON.stringify(path)};renderUpdateReferences()`);
  const read = c.run(`inspectUpdateReference(${JSON.stringify(key)})`);
  assert.match(c.requests.at(-1).path, /api\/receipt-artifacts\?/);
  c.requests.at(-1).respond({
    path,
    receiptDigest: 'b'.repeat(64),
    claim: 'http',
    checks: [{ id: 'http', execution: 'completed', exitCode: 0 }],
  });
  await read;
  assert.match(
    uiValue(c, `updateReferenceRows.get(${JSON.stringify(key)}).lines`)
      .flat()
      .join('\n'),
    /target equivalence is not established/,
  );
  c.run(`chooseUpdateReference(${JSON.stringify(key)},true)`);
  assert.deepEqual(uiValue(c, 'updateReferenceValues()'), [
    { kind: 'receipt', path, sha256: 'b'.repeat(64) },
  ]);
  c.run('reportAccessDisabled=true');
  const count = c.requests.length;
  await c.run('submitUpdate({preventDefault(){}})');
  assert.equal(c.requests.length, count);
});

test('update evidence caps explicit selections and failed reinspection removes the prior candidate digest', async () => {
  const { c, entry, key } = await updateReferenceClient();
  for (let i = 0; i < 9; i++)
    c.run(
      `updateReferenceRows.set('observation:fixture-${i}',{reference:{kind:'observation',id:'fixture-${i}'},label:'fixture',pinned:'${'a'.repeat(64)}',lines:[],checked:false,busy:false})`,
    );
  for (let i = 0; i < 9; i++) c.run(`chooseUpdateReference('observation:fixture-${i}',true)`);
  assert.equal(c.run('updateReferenceValues().length'), 8);
  assert.match(c.get('message').textContent, /at most eight/);
  const read = c.run(`inspectUpdateReference(${JSON.stringify(key)})`);
  c.requests.at(-1).respond({ records: [entry] });
  await read;
  const failed = c.run(`inspectUpdateReference(${JSON.stringify(key)})`);
  c.requests.at(-1).respond({ error: 'Archive unavailable' }, 400);
  await failed;
  assert.equal(c.run(`updateReferenceRows.get(${JSON.stringify(key)}).pinned`), null);
  assert.match(
    c.run(`updateReferenceRows.get(${JSON.stringify(key)}).error`),
    /Archive unavailable/,
  );
});

test('task observation discovery includes other claims without selecting records and rejects late index reads', async () => {
  const { c } = await updateReferenceClient(),
    extra = observationEntry('22222222-2222-4222-8222-222222222222');
  const index = {
    records: [{ id: extra.id, observation: extra.record.observation }],
    issues: [],
    truncated: true,
  };
  const loading = c.run('loadUpdateObservations()');
  assert.equal(c.requests.at(-1).path, '/api/observations');
  c.requests.at(-1).respond(index);
  await loading;
  assert.equal(c.run(`updateReferenceRows.has('observation:${extra.id}')`), true);
  assert.deepEqual(uiValue(c, 'updateReferenceValues()'), []);
  assert.match(c.get('update-observations-status').textContent, /No claim filter/);
  assert.match(c.get('update-observations-status').textContent, /truncated/);
  const late = c.run('loadUpdateObservations()'),
    lateRequest = c.requests.at(-1);
  const switched = c.run('inspect("different-report")');
  c.requests.at(-1).respond(history('different-report'));
  await switched;
  lateRequest.respond(index);
  await late;
  assert.equal(c.run('updateObservationIndex'), null);
  assert.equal(c.run(`updateReferenceRows.has('observation:${extra.id}')`), false);
});

test('known observation lookup inspects beyond discovery and preserves useful errors without selecting it', async () => {
  const { c } = await updateReferenceClient(),
    entry = observationEntry('33333333-3333-4333-8333-333333333333');
  c.get('update-observation-id').value = '../record.json';
  const count = c.requests.length;
  await c.run('inspectKnownUpdateObservation()');
  assert.equal(c.requests.length, count);
  c.get('update-observation-id').value = entry.id;
  let read = c.run('inspectKnownUpdateObservation()');
  c.requests.at(-1).respond({ error: 'Record unavailable' }, 400);
  await read;
  assert.match(
    c.run(`updateReferenceRows.get('observation:${entry.id}').error`),
    /Record unavailable/,
  );
  read = c.run('inspectKnownUpdateObservation()');
  c.requests.at(-1).respond({ records: [entry] });
  await read;
  assert.deepEqual(uiValue(c, 'updateReferenceValues()'), []);
  assert.equal(
    c.run(`updateReferenceRows.get('observation:${entry.id}').pinned`),
    entry.recordSha256,
  );
});

test('observation draft carries its explicit historical scenario without overwriting a selected user scenario', async () => {
  const c = client(),
    entry = observationEntry();
  entry.record.observation.scenario = 'historical-scenario';
  c.run('reportAccessDisabled=false;$("update-fields").disabled=false');
  const read = c.run(`loadObservationDraft('${entry.id}','${entry.recordSha256}')`);
  c.requests.at(-1).respond({ records: [entry] });
  await read;
  c.run('draftFromObservation()');
  assert.equal(c.get('scenario').value, 'historical-scenario');
  assert.ok(c.get('scenario').options.some((x) => x.value === 'historical-scenario'));
  c.get('scenario').value = 'user-scenario';
  c.run('draftFromObservation()');
  assert.equal(c.get('scenario').value, 'user-scenario');
});

const checkDraftRecord = () => ({
  path: '.clinx/runs/12345678-1234-4234-8234-123456789abc/receipt.json',
  runId: '12345678-1234-4234-8234-123456789abc',
  claim: 'local',
  taskDigest: 'a'.repeat(64),
  receiptDigest: 'b'.repeat(64),
  integrity: 'not-checked',
  applicability: 'not-checked',
  checks: [
    {
      id: 'unit',
      execution: 'completed',
      observation: 'fail',
      reason: 'Original failed assertion <literal>',
      exitCode: 1,
      signal: null,
      outputTruncated: false,
      artifacts: [],
    },
  ],
});
async function checkDraftClient({ mapped = true } = {}) {
  const c = client(),
    data = checkDraftRecord(),
    operation = '23456789-1234-4234-8234-123456789abc';
  c.run(
    `current=${JSON.stringify({ taskDigest: data.taskDigest, task: { obligations: [{ id: 'behavior', checks: ['unit'], description: 'Actual expected behavior' }] } })};reportAccessDisabled=false;$("update-fields").disabled=false`,
  );
  const loading = c.run(`loadCheckDraft('${operation}','unit','${data.receiptDigest}')`);
  c.requests[0].respond({
    request: {
      input: { id: operation },
      runId: data.runId,
      taskDigest: data.taskDigest,
      scenario: { id: 'consumer', obligations: [mapped ? 'behavior' : 'other'] },
    },
    receiptAvailable: true,
    receiptDigest: data.receiptDigest,
    receipt: data.path,
    state: 'finished',
  });
  await new Promise(setImmediate);
  c.requests[1].respond(data);
  await loading;
  return { c, data, operation };
}

test('execution check feedback pins the displayed receipt and preserves failures through saved draft without inventing actual targets', async () => {
  const { c, data } = await checkDraftClient();
  assert.equal(c.get('actual').value, '');
  assert.equal(c.run('reportReferences.length'), 0);
  assert.ok(c.requests.every((r) => r.body === undefined));
  c.get('report-remember').checked = true;
  const add = c.run('addCheckDraft()');
  c.requests[2].respond(data);
  await add;
  assert.match(c.get('actual').value, /completed.*fail/);
  assert.match(c.get('actual').value, /Original failed assertion <literal>/);
  assert.equal(c.get('expected').value, 'Actual expected behavior');
  assert.equal(c.get('scenario').value, 'consumer');
  assert.equal(c.get('target').value, '');
  assert.equal(c.get('revision').value, '');
  assert.equal(c.get('reporter').value, '');
  assert.equal(c.run('reportReferences[0].sha256'), data.receiptDigest);
  assert.equal(c.run('reportBasis.digest'), data.taskDigest);
  const restored = client({ storage: c.storage });
  assert.equal(restored.get('actual').value, c.get('actual').value);
  assert.equal(restored.get('scenario').value, 'consumer');
});

test('unrelated checks do not inherit a scenario and changed receipt bytes cannot enter the feedback draft', async () => {
  const { c, data } = await checkDraftClient({ mapped: false });
  assert.equal(c.run('checkDraft.mappedScenario'), undefined);
  const adding = c.run('addCheckDraft()');
  c.requests[2].respond({ ...data, receiptDigest: 'c'.repeat(64) });
  await adding;
  assert.equal(c.run('reportReferences.length'), 0);
  assert.equal(c.get('actual').value, '');
  assert.equal(c.get('scenario').value, '');
  assert.match(c.get('check-draft-status').textContent, /changed since inspection/);
  assert.equal(c.get('check-draft-add').disabled, true);
});

test('check draft ignores late navigation and preserves existing text, uncertain submissions and task basis', async () => {
  const { c, data } = await checkDraftClient();
  let adding = c.run('addCheckDraft()');
  c.run('showPanel("delivery-panel")');
  c.requests[2].respond(data);
  await adding;
  assert.equal(c.run('reportReferences.length'), 0);
  c.get('actual').value = 'User investigation';
  c.get('scenario').value = 'user-scene';
  c.run('pendingReport={id:"pending"}');
  adding = c.run('addCheckDraft()');
  c.requests[3].respond(data);
  await adding;
  assert.equal(c.run('reportReferences.length'), 0);
  c.run('pendingReport=null;reportBasis={digest:"c".repeat(64)}');
  adding = c.run('addCheckDraft()');
  c.requests[4].respond(data);
  await adding;
  assert.equal(c.run('reportReferences.length'), 0);
  assert.match(c.get('message').textContent, /different task basis/);
  c.run('reportBasis=undefined');
  adding = c.run('addCheckDraft()');
  c.requests[5].respond(data);
  await adding;
  assert.equal(c.get('actual').value, 'User investigation');
  assert.equal(c.get('scenario').value, 'user-scene');
});

test('check preview rejects altered display identity, and long reasons point to the pinned original instead of breaking the form', async () => {
  const { c, data, operation } = await checkDraftClient();
  const changed = c.run(`loadCheckDraft('${operation}','unit','${'d'.repeat(64)}')`);
  c.requests[2].respond({
    request: { input: { id: operation }, runId: data.runId, taskDigest: data.taskDigest },
    receiptAvailable: true,
    receiptDigest: data.receiptDigest,
    receipt: data.path,
    state: 'finished',
  });
  await new Promise(setImmediate);
  c.requests[3].respond(data);
  await changed;
  assert.equal(c.run('checkDraft'), undefined);
  assert.match(c.get('check-draft-status').textContent, /changed since the execution view/);
  c.run(
    `longData=${JSON.stringify(data)};longData.checks[0].reason='x'.repeat(20000);draftFromCheck(longData,longData.checks[0],receiptArtifactsVersion,longData.taskDigest,'Expected')`,
  );
  assert.match(c.get('actual').value, /exceeds the draft text limit/);
  assert.ok(c.get('actual').value.length < 16384);
  assert.equal(c.run('reportReferences[0].sha256'), data.receiptDigest);
});

test('check feedback links reject incomplete, mixed and repeated selectors before reading operations', async () => {
  const id = '23456789-1234-4234-8234-123456789abc',
    digest = 'b'.repeat(64);
  for (const hash of [
    '#check=unit',
    '#check-digest=' + digest,
    '#check-operation=' + id + '&check=unit',
    '#check-operation=../escape&check=unit&check-digest=' + digest,
    '#check-operation=' + id + '&check=unit&check=other&check-digest=' + digest,
    '#check-operation=' + id + '&check=unit&check-digest=' + digest + '&view=evidence',
  ]) {
    const c = client({ hash }),
      loading = c.run('openInitialReview()');
    c.requests[0].respond(snapshot);
    await loading;
    assert.equal(c.requests.length, 1);
    assert.match(c.get('message').textContent, /Invalid task navigation/);
    assert.equal(c.run('checkDraft'), undefined);
  }
});

test('JUnit navigation renders literal reasons and clears late or failed requests', async () => {
  const c = client();
  c.run(
    'var fileData={path:"receipt",receiptDigest:"digest",runId:"run",checks:[{id:"check"}]};var fileMeta={path:"output"};var fileButton={};',
  );
  const report = {
    summary: { total: 2, passed: 0, failed: 1, skipped: 1 },
    cases: [
      {
        id: '<script>case</script>',
        status: 'fail',
        detail: '<img onerror="bad()">',
        truncated: true,
      },
    ],
    omittedFailed: 0,
    omittedSkipped: 0,
  };
  const read = () =>
    c.run('readReceiptFile(fileData,0,0,fileMeta,"junit",fileButton,receiptArtifactsVersion)');
  let loading = read();
  c.requests.at(-1).respond(report);
  await loading;
  assert.match(c.get('receipt-artifact-text').textContent, /<script>case<\/script>/);
  assert.match(c.get('receipt-artifact-text').textContent, /<img onerror/);
  assert.match(c.get('receipt-artifact-text').textContent, /shortened/);
  assert.match(c.get('receipt-artifact-text').textContent, /not proof/);
  loading = read();
  c.run('clearReceiptArtifacts()');
  c.requests.at(-1).respond(report);
  await loading;
  assert.equal(c.get('receipt-artifact-text').textContent, '');
  loading = read();
  c.requests.at(-1).respond({ error: 'invalid report' }, 400);
  await loading;
  assert.equal(c.get('receipt-artifact-preview').hidden, true);
  assert.match(c.get('receipt-artifact-status').textContent, /invalid report/);
  const empty = {
    summary: { total: 0, passed: 0, failed: 0, skipped: 0 },
    cases: [],
    omittedFailed: 0,
    omittedSkipped: 0,
  };
  assert.match(c.run('junitSummary(' + JSON.stringify(empty) + ')'), /does not make the check/);
});

const homeSnapshot = {
  changes: [],
  plan: { claims: 1, conditions: 2 },
  scenarios: { declared: 1, targetGaps: 1, surfaces: { web: 1 } },
  feedback: { recordedActive: 0, issues: 0, truncated: false },
  observations: { listed: 3, failedAssertions: 1 },
  capabilities: { checks: false },
};
function renderHome(c) {
  c.run('current={task:{mode:"design",scenarios:[],obligations:[]},feedback:{records:[]}}');
  c.run('renderProductOverview(' + JSON.stringify(homeSnapshot) + ')');
}
const hostRecord = (id) => ({
  id,
  kind: 'browser',
  host: 'codex',
  session: 'session',
  state: 'submitted',
  connected: true,
  pendingRequests: 1,
  createdAt: '2026-01-01T00:00:00Z',
  exitCode: null,
});
const hostIndex = (id) => ({
  records: [hostRecord(id)],
  issues: [],
  truncated: false,
  allowHostTurns: true,
});
const investigationOperation = '11111111-1111-4111-8111-111111111111';
function investigatedIndex(choiceState = 'none') {
  return {
    ...hostIndex(investigationOperation),
    records: [
      {
        ...hostRecord(investigationOperation),
        state: 'completed',
        connected: false,
        pendingRequests: 0,
        purpose: 'investigate',
      },
    ],
    investigationSummary: {
      kind: 'investigation-summary',
      taskId: 'change',
      state: 'available',
      sourceReview: 'not-performed',
      operation: investigationOperation,
      choiceState,
      issue: null,
    },
  };
}

test('home opens a completed investigation directly and clears it after newer ordinary work or a failed activity read', async () => {
  const c = client({ controlledHost: true });
  renderHome(c);
  const loading = c.run('loadHostWork()');
  c.requests[0].respond(investigatedIndex());
  await loading;
  assert.equal(c.get('home-next-action').textContent, 'View investigation results');
  assert.equal(
    c.get('home-next-action').href,
    '/investigation#operation=' + investigationOperation,
  );
  assert.match(c.get('home-next-description').textContent, /unresolved gaps/);
  assert.match(c.get('home-state-note').textContent, /not been checked/);
  assert.equal(c.get('home-activity-list').children[0].href, c.get('home-next-action').href);
  assert.equal(c.requests.length, 1, 'No fourth request or extra AI work is created');
  c.run('setHomeActivity(' + JSON.stringify(investigatedIndex('recorded')) + ',"ready")');
  assert.equal(c.get('home-next-action').href, '/work');
  c.run(
    'setHomeActivity({records:[],issues:[],truncated:false,investigationSummary:{state:"none"}},"ready")',
  );
  assert.equal(c.get('home-next-action').href, '/work');
  c.run(
    'setHomeActivity({records:[],issues:[],truncated:false,investigationSummary:{state:"unavailable"}},"ready")',
  );
  assert.match(c.get('home-activity-note').textContent, /no older success was substituted/);
  c.run('setHomeActivity(' + JSON.stringify(investigatedIndex()) + ',"ready")');
  const failed = c.run('loadHostWork()');
  c.requests[1].respond({ error: 'Activity temporarily unavailable' }, 503);
  await failed;
  assert.equal(c.get('home-next-action').href, '/work');
  assert.equal(c.run('homeInvestigation()'), null);
});

test('home opens the recent investigation across saved-context changes without pretending it is current or replacing live input', () => {
  const c = client();
  renderHome(c);
  c.run('setHomeActivity(' + JSON.stringify(investigatedIndex()) + ',"ready")');
  c.run('homeView.changes=["Current input changed"];renderProductOverview(homeView)');
  assert.equal(
    c.get('home-next-action').href,
    '/investigation#operation=' + investigationOperation,
  );
  assert.equal(c.get('home-next-action').textContent, 'View investigation results');
  assert.match(
    c.get('home-next-description').textContent,
    /Opening this result automatically checks whether its sources are still current/,
  );
  assert.ok(c.get('home-queue-list').children.some((node) => node.href === '#home-changes'));
  c.run('setHomeActivity(' + JSON.stringify(investigatedIndex('recorded')) + ',"ready")');
  assert.equal(c.get('home-next-action').href, '/work#focus=discover');
  c.run(
    'setHomeActivity(' +
      JSON.stringify({
        ...investigatedIndex(),
        records: [hostRecord('live')],
      }) +
      ',"ready")',
  );
  assert.equal(c.get('home-next-action').href, '/agent#operation=live');
});

test('saved context offers the investigated result while full project review is pending without an additional request', async () => {
  const c = client({ controlledSaved: true, controlledHost: true, pathname: '/tasks/change/' }),
    loading = c.run('refresh()');
  assert.equal(c.requests.length, 2);
  c.savedRequests[0].respond(savedHome());
  c.requests
    .find((request) => request.path.endsWith('/api/host-work'))
    .respond(investigatedIndex());
  await new Promise(setImmediate);
  assert.equal(c.run('current'), undefined);
  assert.equal(c.get('home-saved-context').hidden, false);
  assert.equal(c.get('home-saved-continue').textContent, 'View investigation results');
  assert.equal(
    c.get('home-saved-continue').href,
    '/tasks/change/investigation#operation=' + investigationOperation,
  );
  assert.match(c.get('home-saved-investigation-note').textContent, /not been checked/);
  assert.equal(c.requests.length, 2);
  c.requests
    .find((request) => request.path.endsWith('/api/delivery'))
    .respond({ error: 'Source review unavailable' }, 503);
  await assert.rejects(loading, /Source review unavailable/);
  assert.match(c.get('home-saved-status').textContent, /historical/);
  assert.equal(c.get('home-saved-continue').textContent, 'View investigation results');
});

test('failed host reads retain prior operation links without promoting stale live actions', async () => {
  const c = client({ controlledHost: true });
  renderHome(c);
  const older = c.run('loadHostWork()'),
    newer = c.run('loadHostWork()');
  c.requests[1].respond(hostIndex('new'));
  await newer;
  assert.equal(c.get('home-next-action').href, '/agent#operation=new');
  c.requests[0].respond(hostIndex('old'));
  await older;
  assert.equal(c.get('home-next-action').href, '/agent#operation=new');
  const failing = c.run('loadHostWork()');
  c.requests[2].respond({ error: 'Connection unavailable' }, 503);
  await failing;
  assert.equal(c.get('home-next-action').href, '/work');
  assert.match(c.get('home-live-note').textContent, /state unavailable/);
  assert.equal(c.get('host-work-list').children.length, 1);
  assert.equal(c.get('host-work-list').children[0].children[0].href, '/agent#operation=new');
  assert.match(
    c.get('host-work-list').children[0].children[0].textContent,
    /current state unknown/,
  );
  assert.doesNotMatch(
    c.get('host-work-list').children[0].children[0].textContent,
    /Needs your input/,
  );
  const secondFailure = c.run('loadHostWork()');
  c.requests[3].respond({ error: 'Access expired' }, 401);
  await secondFailure;
  assert.equal(
    c.get('host-work-list').children.length,
    1,
    'Repeated failed reads retain the same historical link',
  );
  assert.equal(
    c.get('home-next-action').href,
    '/work',
    'Historical links cannot restore live action',
  );
  const recovered = c.run('loadHostWork()');
  c.requests[4].respond({ records: [], issues: [], truncated: false, allowHostTurns: false });
  await recovered;
  assert.equal(
    c.get('host-work-list').children.length,
    0,
    'New successful read supersedes earlier history',
  );
  assert.equal(c.get('home-next-action').href, '/work');
});

test('home polls a continuing investigation between native turns and keeps failed reads recoverable without replay', async () => {
  const c = client({ controlledHost: true, controlledTimers: true });
  renderHome(c);
  const index = {
    records: [],
    issues: [],
    truncated: false,
    allowHostTurns: true,
    investigationDelegation: {
      state: 'reading',
      scope: 'current-owner',
      advancing: true,
      ownerPresent: true,
      delegation: '66666666-6666-4666-8666-666666666666',
    },
  };
  const initial = c.run('loadHostWork()');
  c.requests[0].respond(index);
  await initial;
  assert.equal(c.get('home-next-action').textContent, 'Follow investigation');
  assert.equal(c.run('homeActivity.investigationDelegation.advancing'), true);
  assert.ok(
    c.timers.size > 0,
    'continuous investigation schedules a read even without connected native records',
  );
  const failing = c.run('loadHostWork()');
  c.requests[1].respond({ error: 'Temporary status outage' }, 503);
  await failing;
  assert.equal(c.get('home-next-action').textContent, 'Review status');
  assert.equal(c.run('homeActivity.investigationDelegation.state'), 'unavailable');
  assert.equal(c.run('homeActivity.investigationDelegation.advancing'), false);
  assert.equal(
    c.run('homeActivity.investigationDelegation.delegation'),
    index.investigationDelegation.delegation,
  );
  assert.ok(c.timers.size > 0, 'the failed read remains scheduled for recovery');
  const recover = c.run('loadHostWork()');
  c.requests[2].respond(index);
  await recover;
  assert.equal(c.get('home-next-action').textContent, 'Follow investigation');
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('host responses cannot resurrect the prior home while task refresh fails', async () => {
  const c = client({ controlledHost: true });
  renderHome(c);
  const refreshing = c.run('refresh()');
  assert.equal(c.get('product-overview').hidden, true);
  c.requests[0].respond(hostIndex('live'));
  await new Promise(setImmediate);
  assert.equal(c.get('product-overview').hidden, true);
  c.requests[1].respond({ error: 'Task unavailable' }, 503);
  await assert.rejects(refreshing, /Task unavailable/);
  const host = c.run('loadHostWork()');
  c.requests[2].respond(hostIndex('still-live'));
  await host;
  assert.equal(c.get('product-overview').hidden, true);
});

test('host polling keeps existing problem links and their keyboard focus target intact', () => {
  const c = client();
  renderHome(c);
  c.run(
    'current.feedback.records=[{id:"original",recordedState:"open",report:{title:"Problem"}}];homeView.feedback.recordedActive=1;renderProductOverview(homeView)',
  );
  const row = c.get('home-todos').children[0];
  c.run('setHomeActivity(' + JSON.stringify(hostIndex('live')) + ',"ready")');
  assert.equal(c.get('home-todos').children[0], row);
  assert.equal(c.get('home-report-action').hidden, true);
});

test('switching a report keeps unsaved feedback updates and selected evidence when cancelled', async () => {
  const c = client();
  const first = c.run('inspect("first")');
  c.requests[0].respond(history('first'));
  await first;
  c.get('update-summary').value = 'Keep this finding';
  c.run(
    'updateReferenceRows.set("observation:proof",{checked:true,pinned:"digest",reference:{kind:"observation",id:"proof"}});window.clinxDraft={confirmReplace:()=>false,reset:()=>{throw Error("Unexpected reset")}}',
  );
  const count = c.requests.length;
  await c.run('inspect("second")');
  assert.equal(c.requests.length, count);
  assert.equal(c.run('selected.id'), 'first');
  assert.equal(c.get('update-summary').value, 'Keep this finding');
  assert.equal(c.run('updateReferenceValues().length'), 1);
  assert.match(reviewHtml('en'), /id="update-form" data-track-draft/);
  c.run('window.clinxDraft={confirmReplace:()=>true,reset:()=>{}}');
  const second = c.run('inspect("second")');
  c.requests[count].respond(history('second'));
  await second;
  assert.equal(c.run('selected.id'), 'second');
  assert.equal(c.run('updateReferenceValues().length'), 0);
});

test('confirmed feedback writes retain edits made during submission instead of silently resetting', async () => {
  const c = client();
  const first = c.run('inspect("first")');
  c.requests[0].respond(history('first'));
  await first;
  c.run(
    'reportAccessDisabled=false;$("update-fields").disabled=false;window.clinxDraft={reset:()=>{throw Error("New edits must remain dirty")}}',
  );
  c.get('update-summary').value = 'Submitted finding';
  const saving = c.run('submitUpdate({preventDefault(){}})');
  c.get('update-summary').value = 'Newer finding';
  c.requests[1].respond({ taskId: 'change', id: 'first', sequence: 2 });
  await saving;
  assert.equal(c.get('update-summary').value, 'Newer finding');
  assert.equal(c.requests.length, 2);
  assert.match(c.get('message').textContent, /Update saved.*newer draft is retained/);
});

const scenarioDigest = 'a'.repeat(64);
const scenarioSnapshot = {
  ...snapshot,
  delivery: {
    ...snapshot.delivery,
    taskDigest: scenarioDigest,
    task: {
      ...snapshot.delivery.task,
      scenarios: [
        {
          id: 'retry',
          title: 'Recover an empty result',
          entry: 'Open the existing page',
          preconditions: ['Use the declared fixture'],
          steps: ['Planned step, not observed'],
          expected: ['A retry action is available', 'Retry preserves the selection'],
          target: {
            identity: 'Declared device',
            revision: 'declared-version',
            environment: 'Declared environment',
            dataIdentity: 'Declared data',
          },
        },
      ],
    },
  },
};
const scenarioLink = '#report-scenario=retry&scenario-digest=' + scenarioDigest;
const elementText = (node) => node.textContent + (node.children || []).map(elementText).join('');
async function readScenarioDraft(c, value = scenarioSnapshot) {
  const reading = c.run('openInitialReview()');
  c.requests.at(-1).respond(value);
  await reading;
}

test('a scene report link prepares only declared expectations and preserves actual observation fields as unknown', async () => {
  const c = client({ hash: scenarioLink });
  await readScenarioDraft(c);
  assert.equal(c.get('report-panel').hidden, false);
  assert.equal(c.get('scenario').value, 'retry');
  assert.equal(c.get('report-title').value, 'Recover an empty result');
  assert.equal(
    c.get('expected').value,
    'A retry action is available\nRetry preserves the selection',
  );
  for (const id of [
    'actual',
    'target',
    'revision',
    'target-environment',
    'target-data',
    'steps',
    'reporter',
  ])
    assert.equal(c.get(id).value, '', id);
  assert.equal(c.run('reportBasis.digest'), scenarioDigest);
  assert.equal(c.run('reportReferences.length'), 0);
  assert.match(elementText(c.get('scenario-draft-detail')), /Planned step, not observed/);
  assert.match(elementText(c.get('scenario-draft-detail')), /Use the declared fixture/);
  assert.equal(c.get('scenario-draft-return').href, '/results#scenario=retry');
  assert.ok(c.requests.every((request) => request.body === undefined));
});

test('scene report navigation never overwrites existing fields and refuses another scene, basis or uncertain submission', async () => {
  for (const mode of ['same', 'other-scene', 'old-basis', 'unknown-basis', 'uncertain']) {
    const c = client({ hash: scenarioLink });
    c.get('report-title').value = 'My original title';
    c.get('expected').value = 'My original expectation';
    c.get('actual').value = 'Actually saw an error';
    c.get('target').value = 'Actual target';
    c.get('steps').value = 'Actual reproduction';
    c.get('scenario').value = mode === 'other-scene' ? 'earlier-scene' : 'retry';
    c.run(
      'reportBasis={digest:' +
        JSON.stringify(
          mode === 'old-basis' ? 'b'.repeat(64) : mode === 'unknown-basis' ? null : scenarioDigest,
        ) +
        '};reportReferences=[{kind:"observation",id:"retained",sha256:"retained-digest"}]',
    );
    if (mode === 'uncertain') c.run('pendingReport={id:"original-submission"}');
    await readScenarioDraft(c);
    for (const [id, value] of [
      ['report-title', 'My original title'],
      ['expected', 'My original expectation'],
      ['actual', 'Actually saw an error'],
      ['target', 'Actual target'],
      ['steps', 'Actual reproduction'],
    ])
      assert.equal(c.get(id).value, value, mode + ': ' + id);
    assert.equal(c.run('reportReferences[0].id'), 'retained');
    if (mode === 'other-scene') assert.equal(c.get('scenario').value, 'earlier-scene');
    if (mode !== 'same') assert.match(c.get('scenario-draft-status').textContent, /preserved/i);
    if (mode === 'uncertain') assert.equal(c.run('pendingReport.id'), 'original-submission');
    assert.ok(c.requests.every((request) => request.body === undefined));
  }
});

test('changed, missing, invalid and read-only scenario links cannot create a misleading draft', async () => {
  for (const [hash, value, pattern] of [
    [
      scenarioLink,
      {
        ...scenarioSnapshot,
        delivery: { ...scenarioSnapshot.delivery, taskDigest: 'b'.repeat(64) },
      },
      /basis changed/i,
    ],
    [scenarioLink, snapshot, /scenario or task basis changed/i],
    [scenarioLink, { ...scenarioSnapshot, allowFeedback: false }, /read-only/i],
    ['#report-scenario=retry', scenarioSnapshot, /Invalid task navigation/],
    [scenarioLink + '&report-scenario=retry', scenarioSnapshot, /Invalid task navigation/],
    [
      scenarioLink + '&scenario-digest=' + scenarioDigest,
      scenarioSnapshot,
      /Invalid task navigation/,
    ],
    [scenarioLink + '&feedback=some-report', scenarioSnapshot, /Invalid task navigation/],
    [
      '#report-scenario=../escape&scenario-digest=' + scenarioDigest,
      scenarioSnapshot,
      /Invalid task navigation/,
    ],
  ]) {
    const c = client({ hash });
    await readScenarioDraft(c, value);
    assert.equal(c.get('report-title').value, '', hash);
    assert.equal(c.get('expected').value, '', hash);
    assert.equal(c.run('reportBasis'), undefined);
    assert.match(c.get('message').textContent, pattern);
    assert.ok(c.requests.every((request) => request.body === undefined));
  }
});

test('a failed or superseded scene load preserves the existing draft without applying stale scenario context', async () => {
  const c = client({ hash: scenarioLink });
  c.get('actual').value = 'Retained actual behavior';
  const first = c.run('openInitialReview()');
  c.requests.at(-1).respond({ error: 'Current task unavailable' }, 503);
  await first;
  assert.equal(c.get('actual').value, 'Retained actual behavior');
  assert.equal(c.get('scenario').value, '');
  const second = c.run('openInitialReview()');
  c.run('showPanel("feedback-panel")');
  c.requests.at(-1).respond(scenarioSnapshot);
  await second;
  assert.equal(c.get('report-title').value, '');
  assert.equal(c.get('actual').value, 'Retained actual behavior');
  assert.equal(c.get('feedback-panel').hidden, false);
});

test('feedback details retain a scene return link while continuation includes only currently declared scenarios', async () => {
  for (const currentScenario of [true, false]) {
    const c = client();
    c.run(
      'current=' + JSON.stringify(currentScenario ? scenarioSnapshot.delivery : snapshot.delivery),
    );
    const reading = c.run('inspect("original-report")');
    c.requests.at(-1).respond({
      ...history('original-report'),
      report: { ...history('original-report').report, scenario: 'retry' },
    });
    await reading;
    assert.equal(c.get('feedback-results').hidden, false);
    assert.equal(c.get('feedback-results').href, '/results#scenario=retry');
    assert.equal(
      c.get('feedback-continuation').href,
      '/work#feedback=original-report' +
        (currentScenario ? '&scenario=retry' : '') +
        '&' +
        new URLSearchParams({
          feedbackSelection: JSON.stringify({ sequence: 1, digest: 'a'.repeat(64) }),
        }),
    );
  }
});

test('a superseded scenario navigation read cannot import old context after a newer refresh fails', async () => {
  const c = client({ hash: scenarioLink });
  c.run('current=' + JSON.stringify(scenarioSnapshot.delivery));
  const opening = c.run('openInitialReview()');
  const original = c.requests.at(-1);
  const refreshing = c.run('refresh()');
  c.requests.at(-1).respond({ error: 'Newer refresh failed' }, 503);
  await assert.rejects(refreshing, /Newer refresh failed/);
  original.respond(scenarioSnapshot);
  await opening;
  assert.equal(c.get('report-title').value, '');
  assert.equal(c.get('expected').value, '');
  assert.equal(c.run('reportBasis'), undefined);
  assert.match(c.get('message').textContent, /could not be read.*draft is preserved/);
});

const linkedReceiptPath = '.clinx/runs/11111111-1111-4111-8111-111111111111/receipt.json';
const linkedReceiptHash =
  '#view=evidence&receipt=' + encodeURIComponent(linkedReceiptPath) + '&claim=implementation';
const linkedReceiptSnapshot = {
  ...snapshot,
  allowFeedback: false,
  delivery: {
    ...snapshot.delivery,
    claim: 'implementation',
    task: { ...snapshot.delivery.task, claims: ['implementation'] },
    receipt: { path: linkedReceiptPath, state: 'evaluated', verdict: null, issue: null },
  },
};

test('receipt deep link replaces the stored choice and reads the exact receipt and its files without writing', async () => {
  const storage = new Map([
    [
      'clinx-review-selection:null:',
      JSON.stringify({ receipt: '.clinx/runs/old/receipt.json', claim: 'old' }),
    ],
  ]);
  const c = client({ storage, hash: linkedReceiptHash });
  const loading = c.run('openInitialReview()');
  const query = new URL(c.requests[0].path, 'http://localhost').searchParams;
  assert.equal(query.get('receipt'), linkedReceiptPath);
  assert.equal(query.get('claim'), 'implementation');
  assert.equal(c.get('snapshot').srcdoc, '');
  assert.equal(c.get('delivery-panel').hidden, false);
  c.requests[0].respond(linkedReceiptSnapshot);
  await new Promise(setImmediate);
  assert.equal(new URL(c.requests[1].path, 'http://localhost').pathname, '/api/receipt-artifacts');
  assert.equal(
    new URL(c.requests[1].path, 'http://localhost').searchParams.get('receipt'),
    linkedReceiptPath,
  );
  c.requests[1].respond({ checks: [] });
  await loading;
  assert.equal(c.get('evidence-path').value, linkedReceiptPath);
  assert.equal(c.get('evidence-claim').value, 'implementation');
  assert.equal(c.get('receipt-artifacts-details').open, true);
  assert.equal(c.get('report-fields').disabled, true);
  assert.ok(c.requests.every((r) => r.body === undefined));
});

test('invalid receipt links reject missing, duplicate, conflicting and escaped selectors and clear previous facts', async () => {
  for (const hash of [
    '#receipt=' + encodeURIComponent(linkedReceiptPath),
    '#claim=implementation',
    linkedReceiptHash + '&receipt=' + encodeURIComponent(linkedReceiptPath),
    linkedReceiptHash + '&claim=implementation',
    linkedReceiptHash + '&feedback=problem',
    linkedReceiptHash + '&observation=11111111-1111-4111-8111-111111111111',
    linkedReceiptHash + '&report-scenario=checkout',
    linkedReceiptHash + '&check-operation=11111111-1111-4111-8111-111111111111',
    linkedReceiptHash + '&other=ignored',
    '#view=evidence&receipt=../outside/receipt.json&claim=implementation',
    '#view=evidence&receipt=' + encodeURIComponent(linkedReceiptPath) + '&claim=',
  ]) {
    const c = client({ hash });
    c.run(
      'current=' +
        JSON.stringify(linkedReceiptSnapshot.delivery) +
        ';evidenceSelection={receipt:"old",claim:"old"}',
    );
    c.get('snapshot').srcdoc = '<p>Old passing verdict</p>';
    c.get('receipt-artifact-list').append({ textContent: 'Old files' });
    await c.run('openInitialReview()');
    assert.equal(c.requests.length, 0, hash);
    assert.equal(c.run('current'), undefined, hash);
    assert.equal(c.get('snapshot').srcdoc, '', hash);
    assert.equal(c.get('snapshot').hidden, true, hash);
    assert.equal(c.get('receipt-artifact-list').children.length, 0, hash);
    assert.equal(c.get('evidence-path').value, '', hash);
    assert.equal(c.get('evidence-picker').open, true, hash);
    assert.equal(c.get('report-fields').disabled, true, hash);
    assert.match(c.get('message').textContent, /Invalid receipt link/, hash);
  }
});

test('receipt deep link failure clears old results and retains only the explicit selection for retry', async () => {
  for (const response of [
    { status: 400, data: { error: 'Unknown claim: implementation' } },
    {
      status: 200,
      data: {
        ...linkedReceiptSnapshot,
        delivery: {
          ...linkedReceiptSnapshot.delivery,
          receipt: {
            path: linkedReceiptPath,
            state: 'unreadable',
            verdict: null,
            issue: 'Receipt no longer exists',
          },
        },
      },
    },
    {
      status: 200,
      data: {
        ...linkedReceiptSnapshot,
        delivery: { ...linkedReceiptSnapshot.delivery, claim: 'different' },
      },
    },
  ]) {
    const c = client({ hash: linkedReceiptHash });
    c.get('snapshot').srcdoc = 'Old result';
    const loading = c.run('openInitialReview()');
    c.requests[0].respond(response.data, response.status);
    await loading;
    assert.equal(c.requests.length, 1);
    assert.equal(c.run('current'), undefined);
    assert.equal(c.get('snapshot').srcdoc, '');
    assert.equal(c.get('snapshot').hidden, true);
    assert.equal(c.get('receipt-artifacts-load').disabled, true);
    assert.match(c.get('evidence-current').textContent, /could not be reviewed/);
    assert.equal(c.run('evidenceSelection.receipt'), linkedReceiptPath);
    assert.equal(c.run('evidenceSelection.claim'), 'implementation');
  }
});

test('same-page receipt navigation invalidates older reads and cannot restore their facts', async () => {
  const c = client();
  const old = c.run('refresh()');
  c.get('snapshot').srcdoc = 'Old result';
  c.run('token="fixture-token";location.hash=' + JSON.stringify(linkedReceiptHash));
  const navigation = c.events.hashchange();
  assert.equal(c.get('snapshot').srcdoc, '');
  c.requests[0].respond(snapshot);
  await old;
  assert.equal(c.run('current'), undefined);
  c.requests[1].respond(linkedReceiptSnapshot);
  await new Promise(setImmediate);
  c.requests[2].respond({ checks: [] });
  await navigation;
  assert.equal(c.run('current.receipt.path'), linkedReceiptPath);
  assert.equal(c.get('delivery-panel').hidden, false);
  assert.ok(c.requests.every((r) => r.body === undefined));
});

test('leaving a linked receipt while it loads does not reopen its files or change the chosen view', async () => {
  const c = client({ hash: linkedReceiptHash });
  const loading = c.run('openInitialReview()');
  c.run('showPanel("report-panel")');
  c.requests[0].respond(linkedReceiptSnapshot);
  await loading;
  assert.equal(c.requests.length, 1);
  assert.equal(c.get('report-panel').hidden, false);
});

test('task subviews use explicit links while a normal visit starts from overview', async () => {
  for (const [view, panel] of [
    ['overview', 'overview-panel'],
    ['report', 'report-panel'],
    ['feedback', 'feedback-panel'],
  ]) {
    const c = client({ hash: '#view=' + view });
    const loading = c.run('openInitialReview()');
    c.requests[0].respond(snapshot);
    await loading;
    assert.equal(c.get(panel).hidden, false);
    assert.equal(c.get('task-subview').hidden, view === 'overview');
    assert.ok(c.requests.every((r) => r.body === undefined));
  }
  const storage = new Map([['clinx-review-panel:fixture:/tasks/change', 'report-panel']]);
  const c = client({ storage, pathname: '/tasks/change/' });
  assert.equal(c.get('overview-panel').hidden, false);
  assert.equal(c.get('task-subview').hidden, true);
  assert.equal(c.get('report-panel').hidden, true);
});

const blockedHome = {
  createdAt: '2026-01-01T00:00:00Z',
  note: {
    state: 'blocked',
    summary: 'Implementation is prepared',
    next: 'Confirm the target and continue',
    blockers: ['Choose the environment'],
    focus: 'build',
  },
};
function savedHome(title = 'Saved requirement') {
  return {
    kind: 'saved-task-context',
    task: { id: 'change', title, outcome: 'Saved objective', mode: 'implementation' },
    checkpoint: blockedHome,
    sequence: 1,
    issues: [],
    sourceReview: 'not-performed',
  };
}

test('a busy overview read recovers automatically while freshly read saved context and user drafts stay available', async () => {
  const c = client({
      controlledSaved: true,
      controlledTimers: true,
      pathname: '/tasks/change/',
      locale: 'zh-CN',
    }),
    loading = c.run('refresh()');
  c.get('actual').value = 'Original unsaved problem';
  c.get('progress-summary').value = 'Original unsaved progress';
  c.savedRequests[0].respond(savedHome());
  await new Promise(setImmediate);
  c.requests[0].respond({ error: 'Review is busy; retry after the current request' }, 503);
  await new Promise(setImmediate);
  assert.equal(c.run('current'), undefined);
  assert.equal(c.get('task-title').textContent, 'Saved requirement');
  assert.match(c.get('message').textContent, /正在自动重新读取/);
  assert.doesNotMatch(c.get('message').textContent, /Review is busy|暂不可读/);
  assert.equal(c.get('home-saved-context').hidden, false);
  assert.match(c.get('home-saved-status').textContent, /当前来源和证据仍在核对/);
  assert.equal(c.fireTimer(), 250);
  await new Promise(setImmediate);
  assert.equal(c.requests[1].path, c.requests[0].path);
  c.requests[1].respond(snapshot);
  await loading;
  assert.equal(c.run('current.task.title'), 'Task');
  assert.equal(c.get('actual').value, 'Original unsaved problem');
  assert.equal(c.get('progress-summary').value, 'Original unsaved progress');
  assert.ok(c.requests.every((request) => request.method === 'GET' && request.body === undefined));
});

test('exhausted exact busy reads give localized recovery text and retain saved history instead of replacing it with failure', async () => {
  const c = client({ controlledSaved: true, controlledTimers: true, locale: 'zh-CN' }),
    loading = c.run('token="fixture";openInitialReview()');
  c.savedRequests[0].respond(savedHome());
  await new Promise(setImmediate);
  for (let attempt = 0; attempt < 8; attempt++) {
    c.requests[attempt].respond({ error: 'Review is busy; retry after the current request' }, 503);
    await new Promise(setImmediate);
    if (attempt < 7) {
      c.fireTimer();
      await new Promise(setImmediate);
    }
  }
  await loading;
  assert.match(c.get('message').textContent, /自动重读已暂停/);
  assert.doesNotMatch(c.get('message').textContent, /Review is busy/);
  assert.equal(c.get('task-title').textContent, 'Saved requirement');
  assert.equal(c.run('current'), undefined);
  assert.equal(c.get('home-saved-context').hidden, false);
  assert.match(c.get('home-saved-status').textContent, /本次重新读取的历史/);
  assert.equal(c.timers.size, 0);
  assert.equal(c.requests.length, 8);
});

test('a later refresh prevents an earlier busy retry from issuing reads or replacing current state and drafts', async () => {
  const c = client({ controlledSaved: true, controlledTimers: true }),
    earlier = c.run('refresh()');
  c.savedRequests[0].respond(savedHome('Earlier saved title'));
  c.requests[0].respond({ error: 'Review is busy; retry after the current request' }, 503);
  await new Promise(setImmediate);
  c.get('actual').value = 'Keep the latest draft';
  const later = c.run('refresh()');
  c.savedRequests[1].respond(savedHome('New saved title'));
  c.requests[1].respond(snapshot);
  await later;
  c.fireTimer();
  await earlier;
  assert.equal(c.requests.length, 2);
  assert.equal(c.run('current.task.title'), 'Task');
  assert.equal(c.get('task-title').textContent, 'Task');
  assert.equal(c.get('actual').value, 'Keep the latest draft');
});

test('a busy reread keeps prior saved context clearly historical until a new GET succeeds, including a failed reread', async () => {
  const c = client({ controlledSaved: true, controlledTimers: true }),
    first = c.run('refresh()');
  c.savedRequests[0].respond(savedHome('Previously read title'));
  await new Promise(setImmediate);
  c.requests[0].respond(snapshot);
  await first;
  c.get('home-saved-details').open = true;
  c.get('progress-summary').value = 'Retain this draft';
  const refresh = c.run('refresh()');
  assert.equal(c.get('home-saved-context').hidden, false);
  assert.equal(c.run('homeSavedContext.task.title'), 'Previously read title');
  assert.match(c.get('home-saved-status').textContent, /earlier read/);
  assert.doesNotMatch(c.get('home-saved-status').textContent, /read again for this refresh/);
  c.savedRequests[1].respond({ error: 'Review is busy; retry after the current request' }, 503);
  await new Promise(setImmediate);
  c.fireTimer();
  await new Promise(setImmediate);
  c.savedRequests[2].respond({ error: 'Saved contract unavailable' }, 400);
  await new Promise(setImmediate);
  assert.equal(c.run('homeSavedContext.task.title'), 'Previously read title');
  assert.match(c.get('home-saved-status').textContent, /could not reread.*earlier read/);
  assert.equal(c.get('home-saved-issues').textContent, 'Saved contract unavailable');
  assert.equal(c.get('home-saved-details').open, true);
  c.requests[1].respond(snapshot);
  await refresh;
  assert.equal(c.get('progress-summary').value, 'Retain this draft');
  const final = c.run('refresh()');
  c.savedRequests[3].respond(savedHome('Newly read title'));
  await new Promise(setImmediate);
  assert.equal(c.run('homeSavedContext.task.title'), 'Newly read title');
  assert.match(c.get('home-saved-status').textContent, /read again for this refresh/);
  c.requests[2].respond(snapshot);
  await final;
});

test('a failed current review never describes retained older notes as freshly read or current sources as still checking', async () => {
  const c = client({ controlledSaved: true }),
    first = c.run('refresh()');
  c.savedRequests[0].respond(savedHome());
  await new Promise(setImmediate);
  c.requests[0].respond(snapshot);
  await first;
  const later = c.run('refresh()');
  c.requests[1].respond({ error: 'Source unavailable' }, 400);
  await assert.rejects(later, /Source unavailable/);
  assert.match(
    c.get('home-saved-status').textContent,
    /Current source review failed.*historical from an earlier read/,
  );
  assert.doesNotMatch(
    c.get('home-saved-status').textContent,
    /checks current sources|read again for this refresh/,
  );
  assert.equal(c.get('home-saved-context').hidden, false);
  c.savedRequests[1].respond(savedHome('Fresh saved title'));
  await new Promise(setImmediate);
  assert.match(c.get('home-saved-status').textContent, /freshly read saved notes are historical/);
  assert.equal(c.get('task-title').textContent, 'Fresh saved title');
});

test('fresh saved notes render before full source review without becoming current or replacing drafts', async () => {
  const c = client({ controlledSaved: true, pathname: '/tasks/change/' });
  c.get('progress-summary').value = 'Keep this unsaved draft';
  c.get('actual').value = 'Keep this problem draft';
  const loading = c.run('refresh()');
  assert.equal(c.savedRequests[0].path, '/tasks/change/api/saved-context');
  assert.equal(c.requests[0].path, '/tasks/change/api/delivery');
  c.savedRequests[0].respond(savedHome());
  await new Promise(setImmediate);
  assert.equal(c.run('current'), undefined);
  assert.equal(c.get('task-title').textContent, 'Saved requirement');
  assert.equal(c.get('home-saved-context').hidden, false);
  assert.match(c.get('home-saved-status').textContent, /still being checked/);
  assert.equal(c.get('home-saved-next').textContent, blockedHome.note.next);
  assert.equal(c.get('home-saved-blockers').children[0].textContent, blockedHome.note.blockers[0]);
  assert.equal(c.get('home-saved-continue').href, '/tasks/change/work#focus=discover');
  assert.equal(c.get('product-overview').hidden, true);
  c.get('home-saved-details').open = true;
  c.requests[0].respond(snapshot);
  await loading;
  assert.equal(c.run('current.task.title'), 'Task');
  assert.equal(c.get('task-title').textContent, 'Task');
  assert.equal(c.get('home-saved-details').open, true);
  assert.equal(c.get('home-saved-context').hidden, false);
  assert.match(c.get('home-saved-status').textContent, /Saved note only/);
  assert.equal(c.get('progress-summary').value, 'Keep this unsaved draft');
  assert.equal(c.get('actual').value, 'Keep this problem draft');
  assert.ok(c.savedRequests.every((request) => request.options.body === undefined));
});

test('a full response wins over a late saved-record read and keeps evidence selection intact', async () => {
  const c = client({ controlledSaved: true });
  c.run('evidenceSelection={receipt:"saved-receipt",claim:"local"}');
  const loading = c.run('refresh()');
  assert.match(c.requests[0].path, /receipt=saved-receipt&claim=local/);
  c.requests[0].respond(snapshot);
  await loading;
  c.savedRequests[0].respond(savedHome('Late older label'));
  await new Promise(setImmediate);
  assert.equal(c.get('task-title').textContent, 'Task');
  assert.equal(c.get('home-saved-context').hidden, true);
  assert.equal(c.run('evidenceSelection.receipt'), 'saved-receipt');
  assert.equal(c.run('evidenceSelection.claim'), 'local');
});

test('overlapping refreshes reject both older saved notes and older source results', async () => {
  const c = client({ controlledSaved: true });
  const earlier = c.run('refresh()'),
    later = c.run('refresh()');
  c.savedRequests[1].respond(savedHome('Newest saved title'));
  await new Promise(setImmediate);
  c.savedRequests[0].respond(savedHome('Old saved title'));
  c.requests[0].respond(snapshot);
  await earlier;
  assert.equal(c.get('task-title').textContent, 'Newest saved title');
  assert.equal(c.run('current'), undefined);
  c.requests[1].respond(snapshot);
  await later;
  assert.equal(c.get('task-title').textContent, 'Task');
  assert.equal(c.get('home-saved-context').hidden, true);
});

test('full source review failure keeps late saved notes explicitly historical', async () => {
  const c = client({ controlledSaved: true });
  const loading = c.run('refresh()');
  c.requests[0].respond({ error: 'Source read interrupted' }, 400);
  await assert.rejects(loading, /Source read interrupted/);
  c.savedRequests[0].respond(savedHome());
  await new Promise(setImmediate);
  assert.equal(c.run('current'), undefined);
  assert.equal(c.get('home-saved-context').hidden, false);
  assert.match(c.get('home-saved-status').textContent, /could not be checked.*historical/);
  assert.equal(c.get('home-saved-next').textContent, blockedHome.note.next);
  assert.equal(c.get('product-overview').hidden, true);
});

test('an unreadable saved record does not prevent a full read or fill missing history with old data', async () => {
  const c = client({ controlledSaved: true });
  const loading = c.run('refresh()');
  c.savedRequests[0].respond({ error: 'Saved contract is unreadable' }, 400);
  await new Promise(setImmediate);
  assert.equal(c.run('current'), undefined);
  assert.match(c.get('home-saved-status').textContent, /could not be read/);
  assert.equal(c.get('home-saved-next').textContent, '');
  c.requests[0].respond(snapshot);
  await loading;
  assert.equal(c.run('current.task.title'), 'Task');
  assert.equal(c.get('home-saved-context').hidden, true);
});

test('receipt-navigation invalidation prevents an old saved read from restoring facts', async () => {
  const c = client({ controlledSaved: true });
  const loading = c.run('refresh()');
  c.run('clearLinkedReceiptView()');
  c.savedRequests[0].respond(savedHome('Invalidated saved title'));
  c.requests[0].respond(snapshot);
  await loading;
  await new Promise(setImmediate);
  assert.equal(c.run('current'), undefined);
  assert.equal(c.run('homeSavedContext'), null);
  assert.equal(c.get('home-saved-context').hidden, true);
});

test('saved note previews stay short while complete text and unreadable-history gaps remain inspectable', async () => {
  const c = client({ controlledSaved: true }),
    value = savedHome(),
    full = 'A complete fixture detail. '.repeat(200);
  value.checkpoint = {
    ...blockedHome,
    note: { ...blockedHome.note, next: full, blockers: [full, 'A second complete blocker'] },
  };
  const loading = c.run('refresh()');
  c.savedRequests[0].respond(value);
  await new Promise(setImmediate);
  assert.equal(Array.from(c.get('home-saved-next').textContent).length, 181);
  assert.equal(c.get('home-saved-full-next').textContent, full);
  assert.equal(c.get('home-saved-full-blockers').children.length, 2);
  assert.equal(c.get('home-saved-full-blockers').children[0].textContent, full);
  c.requests[0].respond(snapshot);
  await loading;
  const reread = c.run('refresh()');
  c.savedRequests[1].respond({
    ...savedHome(),
    checkpoint: null,
    sequence: 2,
    issues: [{ path: 'checkpoints/00000002.json', error: 'Invalid JSON' }],
  });
  await new Promise(setImmediate);
  assert.match(c.get('home-saved-status').textContent, /newest saved progress is unreadable/);
  assert.equal(c.get('home-saved-full-next').textContent, '');
  assert.equal(c.get('home-saved-full-blockers').children.length, 0);
  assert.match(c.get('home-saved-issues').textContent, /00000002.json: Invalid JSON/);
  c.requests[1].respond(snapshot);
  await reread;
});

test('late saved-read failure does not describe a failed source read as still running', async () => {
  const c = client({ controlledSaved: true });
  const loading = c.run('refresh()');
  c.requests[0].respond({ error: 'Source unavailable' }, 400);
  await assert.rejects(loading);
  c.savedRequests[0].respond({ error: 'Saved record unavailable' }, 400);
  await new Promise(setImmediate);
  assert.match(c.get('home-saved-status').textContent, /current source review are unavailable/);
  assert.doesNotMatch(c.get('home-saved-status').textContent, /being checked/);
  assert.equal(c.run('current'), undefined);
});

function renderBlockedHome(c, writes = false) {
  renderHome(c);
  c.run('current.checkpoint=' + JSON.stringify(blockedHome));
  c.run(
    'renderProductOverview(' +
      JSON.stringify({ ...homeSnapshot, capabilities: { checks: false, taskWrites: writes } }) +
      ')',
  );
}

test('the blocker action reads the saved note with zero inputs or progress requests; editing is explicit', async () => {
  const c = client();
  renderBlockedHome(c, true);
  assert.equal(c.get('home-next-action').textContent, 'View blockers and next step');
  assert.equal(c.get('home-next-description').textContent, 'Choose the environment');
  c.get('progress-summary').value = 'Retained unsaved note';
  c.get('home-next-action').onclick({ preventDefault() {} });
  assert.equal(c.requests.length, 0);
  assert.equal(c.get('home-handoff').open, true);
  assert.equal(c.get('home-handoff-next').textContent, blockedHome.note.next);
  assert.equal(
    c.get('home-handoff-blockers').children[0].textContent,
    blockedHome.note.blockers[0],
  );
  assert.notEqual(c.get('progress-editor').hidden, false);
  assert.equal(c.get('progress-summary').value, 'Retained unsaved note');
  assert.equal(c.get('home-handoff-continue').href, '/work#focus=discover');
  assert.equal(c.get('home-handoff-update').hidden, false);
  c.get('home-handoff-update').onclick();
  assert.equal(c.requests.length, 1);
  assert.equal(c.requests[0].path, '/api/progress');
  assert.equal(c.requests[0].body, undefined);
  c.requests[0].respond({
    expectedSequence: 1,
    expectedPreviousDigest: 'a'.repeat(64),
    expectedBindingDigest: 'b'.repeat(64),
    checkpoint: blockedHome,
    task: { mode: 'implementation' },
    allowTaskWrites: true,
  });
  await new Promise(setImmediate);
  assert.equal(c.get('progress-editor').hidden, false);
  assert.equal(c.get('progress-state').value, 'blocked');
  assert.equal(c.get('progress-blockers').value, 'Choose the environment');
  assert.equal(c.requests.length, 1);
});

test('read-only blocker review opens the complete saved note and does not request write access', () => {
  const c = client();
  renderBlockedHome(c);
  assert.equal(c.get('home-next-action').textContent, 'View blockers and next step');
  assert.equal(c.get('home-next-handoff').hidden, true);
  c.get('home-next-action').onclick({ preventDefault() {} });
  assert.equal(c.get('home-handoff').open, true);
  assert.equal(c.get('home-handoff').scrolled, true);
  assert.equal(c.get('home-handoff-update').hidden, true);
  assert.equal(c.get('home-handoff-continue').href, '/work#focus=discover');
  assert.equal(c.requests.length, 0);
});

test('saved-handoff initial and hash navigation retain read-only semantics and do not replay drafts', async () => {
  const c = client({ hash: '#home-handoff' });
  c.get('progress-summary').value = 'Retained unsaved note';
  const opening = c.run('openInitialReview()');
  assert.equal(c.requests[0].path, '/api/delivery');
  c.requests[0].respond({
    ...snapshot,
    delivery: { ...snapshot.delivery, checkpoint: blockedHome },
  });
  await opening;
  assert.equal(c.get('home-handoff').open, true);
  assert.notEqual(c.get('progress-editor').hidden, false);
  assert.equal(c.get('progress-summary').value, 'Retained unsaved note');
  assert.equal(c.requests.filter((request) => request.path === '/api/progress').length, 0);
  c.run('token="fixture";location.hash="#home-handoff"');
  const repeated = c.events.hashchange();
  c.requests
    .at(-1)
    .respond({ ...snapshot, delivery: { ...snapshot.delivery, checkpoint: blockedHome } });
  await repeated;
  assert.equal(c.get('home-handoff').open, true);
  assert.equal(
    c.requests.filter((request) => request.path === '/api/progress' || request.body !== undefined)
      .length,
    0,
  );
});

test('ambiguous saved-handoff links do not change another explicit selection or open an editor', async () => {
  for (const hash of [
    'home-handoff=edit',
    'home-handoff&feedback=original',
    'home-handoff&home-handoff',
    'home-handoff&receipt=.clinx/runs/one/receipt.json&claim=local',
  ]) {
    const c = client();
    c.run('selected={id:"original"}');
    await c.run('openInitialReview(new URLSearchParams(' + JSON.stringify(hash) + '))');
    assert.equal(c.run('selected.id'), 'original');
    assert.equal(c.requests.length, 0);
    assert.notEqual(c.get('progress-editor').hidden, false);
    assert.match(c.get('message').textContent, /Invalid saved-handoff link/);
  }
});

test('long handoff text is excerpted only in the next action, and resolving recorded blockers restores AI preparation', () => {
  const c = client();
  renderBlockedHome(c, true);
  const long = '確認🙂'.repeat(80);
  c.run(
    'current.checkpoint.note.blockers=' +
      JSON.stringify([long]) +
      ';renderProductOverview(homeView)',
  );
  assert.equal(Array.from(c.get('home-next-description').textContent).length, 121);
  assert.equal(c.get('home-handoff-blockers').children[0].textContent, long);
  c.run(
    'current.checkpoint.note.state="active";current.checkpoint.note.blockers=[];renderProductOverview(homeView)',
  );
  assert.equal(c.get('home-next-action').href, '/work');
  assert.equal(c.get('home-next-action').onclick, null);
  assert.equal(c.get('home-next-handoff').hidden, false);
});

test('home shows literal saved responsibility without altering the main action, and removes it when cleared', () => {
  const c = client();
  renderBlockedHome(c, true);
  const action = c.get('home-next-action').textContent;
  c.run(
    'current.checkpoint.note.responsibility=' +
      JSON.stringify({ owner: '<b>Mira</b>', reviewer: 'Quality team', recipient: 'Nico' }) +
      ';renderProductOverview(homeView)',
  );
  assert.equal(
    c.get('home-responsibility').textContent,
    'Owner: <b>Mira</b> · Reviewer: Quality team · Hand off to: Nico',
  );
  assert.equal(
    c.get('home-handoff-responsibility').textContent,
    c.get('home-responsibility').textContent,
  );
  assert.equal(c.get('home-responsibility').hidden, false);
  assert.equal(c.get('home-next-action').textContent, action);
  assert.equal(c.requests.length, 0);
  c.run('current.checkpoint.note.responsibility={};renderProductOverview(homeView)');
  assert.equal(c.get('home-responsibility').hidden, true);
  assert.equal(c.get('home-handoff-responsibility').textContent, '');
});

test('home preparation suggestions reuse requirement context and a current missing-target scenario without opening forms', () => {
  const c = client({ pathname: '/tasks/change/' });
  const view = {
    ...homeSnapshot,
    plan: { claims: 0, conditions: 0 },
    observations: { listed: 0, failedAssertions: 0 },
  };
  c.run(
    'current={task:{mode:"design",scenarios:[{id:"browser",surfaces:["web"]},{id:"service",surfaces:["service"]}],obligations:[]},feedback:{records:[]}}',
  );
  c.run('renderProductOverview(' + JSON.stringify(view) + ')');
  let links = c.get('home-queue-list').children.map((node) => node.href);
  assert.ok(links.includes('/tasks/change/work#focus=contract'));
  assert.ok(links.includes('/tasks/change/results#scenario=browser'));
  assert.ok(!links.some((href) => /\/(plan|scenarios)(?:[?#]|$)/.test(href)));
  c.run(
    'current.task.scenarios[0].target={identity:"fixture",revision:"v1",environment:"local",dataIdentity:"data"};renderProductOverview(' +
      JSON.stringify(view) +
      ')',
  );
  links = c.get('home-queue-list').children.map((node) => node.href);
  assert.ok(
    links.includes('/tasks/change/results#scenario=service'),
    'An unchanged count must not keep a stale scenario link',
  );
  assert.equal(c.requests.length, 0, 'Suggestions neither dispatch AI work nor save a declaration');
});

const parentHomeId = '11111111-1234-4234-8234-123456789abc',
  parentInitialId = '22222222-1234-4234-8234-123456789abc',
  parentReportId = '33333333-1234-4234-8234-123456789abc';
function parentHomeIndex(change = {}) {
  const parent = {
    kind: 'requirement-inquiry',
    id: parentHomeId,
    taskId: 'change',
    inputDigest: 'a'.repeat(64),
    expectedPreviewDigest: 'b'.repeat(64),
    initialOperation: parentInitialId,
    state: 'investigating',
    ownerPresent: true,
    advancing: true,
    currentOperation: {
      id: parentReportId,
      stage: 'investigate',
      requestReady: false,
      state: null,
    },
    requirement: { operation: parentInitialId, proposalDigest: 'c'.repeat(64) },
    investigation: null,
    latestReport: null,
    delegation: null,
    preludeOperations: [
      { id: parentInitialId, stage: 'requirement', requestDigest: 'd'.repeat(64) },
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
    records: [],
    requirementInquiry: parent,
    requirementInquiryIssue: null,
    issues: [],
    truncated: false,
    allowHostTurns: true,
  };
}
test('home parent polling covers a claim-only gap and retained identity after a failed read without replay', async () => {
  const c = client({ controlledHost: true, controlledTimers: true, pathname: '/tasks/change/' });
  renderHome(c);
  const data = parentHomeIndex();
  const first = c.run('loadHostWork()');
  c.requests[0].respond(data);
  await first;
  assert.equal(c.get('home-next-action').href, '/tasks/change/work#inquiry=' + parentHomeId);
  assert.ok(c.timers.size > 0);
  assert.equal(
    c.get('host-work-list').children.length,
    1,
    'parent exists even without native request metadata',
  );
  assert.doesNotMatch(c.get('host-work-status').textContent, /No operations/);
  const failed = c.run('loadHostWork()');
  c.requests[1].respond({ error: 'Read unavailable' }, 503);
  await failed;
  assert.equal(c.run('homeActivity.requirementInquiry.id'), parentHomeId);
  assert.equal(
    c.run('homeActivity.requirementInquiry.state'),
    'investigating',
    'read failure is an observation, not a forged state',
  );
  assert.equal(c.get('home-next-action').href, '/tasks/change/work#inquiry=' + parentHomeId);
  assert.match(c.get('home-state-note').textContent, /No work is replayed/);
  assert.ok(c.timers.size > 0);
  const recovered = c.run('loadHostWork()');
  c.requests[2].respond(
    parentHomeIndex({
      state: 'completed',
      advancing: false,
      currentOperation: null,
      latestReport: { operation: parentReportId, reportDigest: 'e'.repeat(64) },
    }),
  );
  await recovered;
  assert.equal(
    c.get('home-next-action').href,
    '/tasks/change/investigation#operation=' + parentReportId + '&reportDigest=' + 'e'.repeat(64),
  );
  assert.equal(c.timers.size, 0);
  assert.equal(
    c.requests.every((request) => request.path.endsWith('/api/host-work')),
    true,
  );
});
test('home history groups exact parent members and late older responses cannot move the exact result backward', async () => {
  const c = client({ controlledHost: true, pathname: '/tasks/change/' });
  renderHome(c);
  const older = c.run('loadHostWork()'),
    newer = c.run('loadHostWork()'),
    data = parentHomeIndex({
      state: 'completed',
      advancing: false,
      currentOperation: null,
      latestReport: { operation: parentReportId, reportDigest: 'e'.repeat(64) },
    });
  data.records = [
    {
      ...hostRecord(parentInitialId),
      connected: false,
      pendingRequests: 0,
      state: 'completed',
      requestDigest: 'd'.repeat(64),
      inquiry: {
        id: parentHomeId,
        inputDigest: data.requirementInquiry.inputDigest,
        stage: 'requirement',
      },
    },
    { ...hostRecord(parentReportId), connected: false, pendingRequests: 0, state: 'failed' },
  ];
  c.requests[1].respond(data);
  await newer;
  assert.equal(
    c.get('host-work-list').children.length,
    2,
    'one parent and the independent failed record',
  );
  const group = c.get('host-work-list').children[0];
  assert.ok(
    group
      .querySelectorAll('a')
      .some((link) => link.href.endsWith('/agent#operation=' + parentInitialId)),
  );
  assert.ok(
    c
      .get('host-work-list')
      .children[1].querySelectorAll('a')
      .some((link) => link.href.endsWith('/agent#operation=' + parentReportId)),
  );
  c.requests[0].respond(parentHomeIndex());
  await older;
  assert.equal(
    c.get('home-next-action').href,
    '/tasks/change/investigation#operation=' + parentReportId + '&reportDigest=' + 'e'.repeat(64),
  );
  assert.equal(c.get('host-work-list').children.length, 2);
  assert.equal(c.requests.length, 2);
});
test('home history keeps a user-expanded exact inquiry across read refreshes and never labels retained native records live', async () => {
  const c = client({ controlledHost: true, pathname: '/tasks/change/' });
  renderHome(c);
  const data = parentHomeIndex();
  data.records = [
    {
      ...hostRecord(parentInitialId),
      connected: true,
      pendingRequests: 1,
      requestDigest: 'd'.repeat(64),
      inquiry: {
        id: parentHomeId,
        inputDigest: data.requirementInquiry.inputDigest,
        stage: 'requirement',
      },
    },
  ];
  const first = c.run('loadHostWork()');
  c.requests[0].respond(data);
  await first;
  let detail = c.get('host-work-list').querySelectorAll('details')[0];
  detail.open = true;
  detail.ontoggle();
  const refresh = c.run('loadHostWork()');
  c.requests[1].respond(data);
  await refresh;
  assert.equal(c.get('host-work-list').querySelectorAll('details')[0].open, true);
  const failed = c.run('loadHostWork()');
  c.requests[2].respond({ error: 'Read failed' }, 503);
  await failed;
  assert.equal(c.get('home-next-action').href, '/tasks/change/work#inquiry=' + parentHomeId);
  assert.match(c.get('home-state-note').textContent, /No work is replayed/);
  assert.equal(
    c.run('homeActivity.records[0].connected'),
    true,
    'retained metadata is not rewritten to invent a native outcome',
  );
  assert.doesNotMatch(c.get('home-state-note').textContent, /connected AI/);
  assert.equal(c.get('host-work-list').querySelectorAll('details')[0].open, true);
});

test('preview feedback uses its readable recorded title and retains pinned context without asserting the live page', async () => {
  const entry = observationEntry();
  entry.record.observation.experience = {
    title: 'Consumer retry <preview>',
    url: 'https://example.test/preview?revision=one',
  };
  const c = client();
  c.run('reportAccessDisabled=false;$("update-fields").disabled=false');
  const loading = c.run(`loadObservationDraft("${entry.id}","${entry.recordSha256}")`);
  c.requests[0].respond({ records: [entry] });
  await loading;
  const content = (node) => node.textContent + (node.children ?? []).map(content).join('');
  assert.match(content(c.get('observation-draft-detail')), /Consumer retry <preview>/);
  assert.match(content(c.get('observation-draft-detail')), /https:\/\/example.test\/preview/);
  c.run('draftFromObservation()');
  assert.equal(c.get('report-title').value, 'Review observed behavior: Consumer retry <preview>');
  assert.equal(c.get('actual').value, entry.record.observation.summary);
  assert.equal(c.get('revision').value, entry.record.observation.target.revision);
  assert.equal(c.run('reportReferences[0].sha256'), entry.recordSha256);
  assert.equal(c.requests.length, 1, 'No preview fetching or feedback submission');
  c.get('report-title').value = 'My own diagnosis';
  c.run('draftFromObservation()');
  assert.equal(c.get('report-title').value, 'My own diagnosis');
});

test('feedback remains independently readable through authenticated task identity when the overview fails', async () => {
  const c = client({ taskId: null, hash: '#feedback=original-report' }),
    opening = c.run('openInitialReview()');
  c.requests[0].respond({ error: 'Project configuration unavailable' }, 503);
  await new Promise(setImmediate);
  assert.equal(c.requests[1].path, '/api/task-identity');
  c.requests[1].respond({ kind: 'clinx-task-identity', taskId: 'change' });
  await new Promise(setImmediate);
  assert.equal(c.requests[2].path, '/api/feedback/original-report');
  c.requests[2].respond(history('original-report'));
  await opening;
  assert.equal(c.run('selected.id'), 'original-report');
  assert.equal(c.get('update-fields').disabled, true);
  assert.equal(c.run('reportAccessDisabled'), true);
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('feedback identity cannot cross a routed task even when its overview is unavailable', async () => {
  const c = client({ taskId: null, pathname: '/tasks/change/' }),
    reading = c.run('inspect("original-report")');
  c.requests[0].respond({ ...history('original-report'), taskId: 'another-task' });
  await reading;
  assert.equal(c.run('selected'), null);
  assert.equal(c.get('feedback-continuation').hidden, true);
  assert.equal(c.get('update-fields').disabled, true);
  assert.equal(c.requests.length, 1);
});

test('missing or malformed feedback raw digest stays readable without an unpinned continuation', async () => {
  for (const digest of [undefined, 'f'.repeat(63), 'A'.repeat(64), null]) {
    const c = client(),
      reading = c.run('inspect("original-report")');
    c.requests[0].respond({ ...history('original-report'), latestEventSha256: digest });
    await reading;
    assert.equal(c.run('selected.id'), 'original-report');
    assert.equal(c.get('feedback-continuation').hidden, true);
    assert.equal(c.get('handoff-prepare').disabled, true);
    await c.run('prepareHandoff()');
    assert.equal(c.requests.length, 1);
  }
});

test('an unknown successful report acknowledgement retains the exact submission and draft', async () => {
  for (const mutate of [
    () => ({}),
    (value) => ({ ...value, taskId: 'another-task' }),
    (value) => ({ ...value, id: 'another-report' }),
    (value) => ({ ...value, record: undefined }),
    (value) => ({ ...value, path: '.clinx/feedback/change/wrong/00000001.json' }),
    (value) => ({
      ...value,
      record: {
        ...value.record,
        event: {
          kind: 'report',
          report: { ...value.record.event.report, actual: 'Other finding' },
        },
      },
    }),
  ]) {
    const c = client();
    c.run('reportAccessDisabled=false;current={task:{id:"change"},taskDigest:"a".repeat(64)}');
    c.get('report-title').value = 'Keep original finding';
    c.get('actual').value = 'Keep observed result';
    c.get('steps').value = 'Open preview';
    const saving = c.run('submitReport({preventDefault(){}})'),
      request = c.requests[0],
      submitted = JSON.parse(request.body);
    request.respond(mutate(reportAcknowledgement(request)));
    await saving;
    assert.equal(c.run('pendingReport.id'), submitted.id);
    assert.deepEqual(JSON.parse(c.run('JSON.stringify(pendingReport)')), submitted);
    assert.equal(c.get('actual').value, 'Keep observed result');
    assert.equal(c.requests.length, 1);
    assert.match(c.get('message').textContent, /acknowledgement is unconfirmed/);
  }
});

test('report submission cannot clear a draft or send a write without task identity', async () => {
  const c = client({ taskId: null });
  c.run('reportAccessDisabled=false;current={taskDigest:"a".repeat(64)}');
  c.get('actual').value = 'Unsaved finding';
  await c.run('submitReport({preventDefault(){}})');
  assert.equal(c.requests.length, 0);
  assert.equal(c.get('actual').value, 'Unsaved finding');
  assert.equal(c.run('pendingReport'), undefined);
  assert.match(c.get('message').textContent, /task identity is unavailable/);
});

function homeDeliveryIndex(change = {}) {
  return {
    ...parentHomeIndex({ state: 'completed', ownerPresent: false, advancing: false }),
    deliveryDelegation: {
      id: '77777777-7777-4777-8777-777777777777',
      requestDigest: 'a'.repeat(64),
      inputDigest: 'b'.repeat(64),
      state: 'running',
      ownerPresent: true,
      advancing: true,
      pendingRequests: 0,
      ...change,
    },
  };
}

test('unavailable activity cannot re-promote a retained native request or investigation owner as live', () => {
  const c = client({ pathname: '/tasks/change/' });
  renderHome(c);
  c.run('homeSavedContext={task:{id:"change"}}');
  const id = '99999999-9999-4999-8999-999999999999';
  c.run('setHomeActivity(' + JSON.stringify(hostIndex(id)) + ',"ready")');
  assert.equal(c.get('home-saved-continue').textContent, 'Review AI request');
  c.run('setHomeActivity(homeActivity,"unavailable")');
  assert.equal(c.run('homeInquiryActivity().records[0].connected'), false);
  assert.notEqual(c.get('home-saved-continue').textContent, 'Review AI request');
  assert.notEqual(c.get('home-saved-continue').textContent, 'Open AI work');
  assert.equal(c.requests.length, 0, 'No native work may be resent from historical navigation');

  c.run(
    'homeActivity.investigationDelegation={state:"reading",advancing:true,ownerPresent:true,scope:"current-owner"};homeActivityState="ready"',
  );
  assert.equal(c.run('homeDelegationActive()'), true);
  c.run('homeActivityState="unavailable"');
  assert.equal(c.run('homeDelegationActive()'), false, 'A failed read cannot prove owner liveness');
  const observed = JSON.parse(
    c.run('JSON.stringify(homeInquiryActivity().investigationDelegation)'),
  );
  assert.equal(observed.state, 'unknown');
  assert.equal(observed.ownerPresent, false);
  assert.equal(observed.advancing, false);
  assert.equal(
    c.run('deriveHomeState(current.task.mode,homeView,homeInquiryActivity()).reason.code'),
    'delegation-review',
  );
  c.run('homeActivity.requirementInquiry=' + JSON.stringify(parentHomeIndex().requirementInquiry));
  assert.equal(c.run('homeInquiryActivity().requirementInquiry.ownerPresent'), false);
  assert.equal(c.run('homeInquiryActivity().requirementInquiry.advancing'), false);
});

test('delivery main action, progress link and saved fallback all follow the same root despite earlier inquiry history', () => {
  const c = client({ pathname: '/tasks/change/', locale: 'zh-CN' });
  renderHome(c);
  c.run('homeSavedContext={task:{id:"change"}}');
  const data = homeDeliveryIndex();
  c.run('setHomeActivity(' + JSON.stringify(data) + ',"ready");renderHomeSavedAction()');
  const href = '/tasks/change/work#delivery=' + data.deliveryDelegation.id;
  for (const id of ['home-next-action', 'home-ai-link', 'home-saved-continue'])
    assert.equal(c.get(id).href, href);
  assert.equal(c.get('home-ai-state').textContent, '正在交付');
  assert.match(c.get('home-live-note').textContent, /系统承担常规工程步骤/);
  assert.equal(c.get('home-first-run').hidden, true);
  c.run(
    'setHomeActivity(' + JSON.stringify(homeDeliveryIndex({ pendingRequests: 1 })) + ',"ready")',
  );
  assert.equal(c.get('home-next-action').textContent, '处理待办');
  assert.equal(c.get('home-ai-link').dataset.state, 'attention');
  assert.match(c.get('home-live-note').textContent, /回答当前问题/);
  c.run('setHomeActivity(homeActivity,"unavailable");renderHomeSavedAction()');
  assert.equal(c.get('home-next-action').href, href);
  assert.equal(c.get('home-ai-state').textContent, '交付状态待核对');
  assert.equal(c.get('home-ai-link').dataset.state, 'attention');
  assert.match(c.get('home-live-note').textContent, /暂时读不到交付进展/);
  assert.equal(c.requests.length, 0, 'Rendering and recovery navigation dispatch no work');
});

test('delivery summary errors retain other history and never fabricate a root link', () => {
  const c = client({ pathname: '/tasks/change/' });
  renderHome(c);
  const data = {
    ...homeDeliveryIndex(),
    deliveryDelegation: null,
    deliveryDelegationIssue: 'Archive unreadable',
  };
  c.run('setHomeActivity(' + JSON.stringify(data) + ',"ready")');
  assert.equal(c.get('home-next-action').href, '/tasks/change/work');
  assert.equal(c.get('home-ai-link').href, '/tasks/change/work');
  assert.equal(c.get('home-ai-state').textContent, 'Delivery status needs checking');
  assert.equal(c.run('homeActivity.requirementInquiry.id'), parentHomeId);
  assert.equal(c.get('product-overview').dataset.decisionIncomplete, 'true');
  assert.equal(c.requests.length, 0);
});

test('home polls a delivery across child-free preparation, retains exact recovery after read failure and stops after a terminal read', async () => {
  const c = client({ controlledHost: true, controlledTimers: true, pathname: '/tasks/change/' });
  renderHome(c);
  const data = { ...homeDeliveryIndex({ state: 'preparing' }), requirementInquiry: null };
  const loading = c.run('loadHostWork()');
  c.requests[0].respond(data);
  await loading;
  const href = '/tasks/change/work#delivery=' + data.deliveryDelegation.id;
  assert.equal(c.get('home-next-action').href, href);
  assert.ok(c.timers.size > 0, 'Root progress polls before a child request is present');
  assert.doesNotMatch(c.get('host-work-status').textContent, /No operations/);
  const failed = c.run('loadHostWork()');
  c.requests[1].respond({ error: 'Read unavailable' }, 503);
  await failed;
  assert.equal(c.run('homeActivity.deliveryDelegation.id'), data.deliveryDelegation.id);
  assert.equal(
    c.run('homeActivity.deliveryDelegation.state'),
    'preparing',
    'An observation failure preserves the saved state',
  );
  assert.equal(c.get('home-next-action').href, href);
  assert.equal(c.get('home-ai-state').textContent, 'Delivery status needs checking');
  assert.ok(c.timers.size > 0);
  const recovered = c.run('loadHostWork()');
  c.requests[2].respond({
    ...data,
    deliveryDelegation: {
      ...data.deliveryDelegation,
      state: 'awaiting-review',
      ownerPresent: false,
      advancing: false,
    },
  });
  await recovered;
  assert.equal(c.get('home-next-action').href, href);
  assert.equal(c.get('home-next-action').textContent, 'Review this delivery');
  assert.equal(c.timers.size, 0);
  assert.ok(
    c.requests.every(
      (request) => request.path.endsWith('/api/host-work') && !request.options?.body,
    ),
  );
});

test('task workspace keeps current work and real results ahead of activity and folded technical context', () => {
  for (const locale of ['en', 'zh-CN']) {
    const html = productOverviewHtml(locale).split('</style>')[1];
    const current = html.indexOf('<section class="home-current"');
    const result = html.indexOf('<section id="home-result"');
    const activity = html.indexOf('<section class="home-activity"');
    const context = html.indexOf('<aside class="home-context"');
    const saved = html.indexOf('<section id="home-saved-context"');
    assert.ok(current >= 0 && current < result && result < activity && activity < context);
    const main = html.slice(current, context);
    assert.equal((main.match(/id="home-next-action"/g) || []).length, 1);
    assert.doesNotMatch(main, /id="home-(?:conditions|checks|observations)-link"/);
    assert.match(html.slice(context, saved), /<details class="home-context-section home-records">/);
    assert.match(html.slice(context, saved), /id="home-conditions-link"/);
    assert.match(html.slice(context, saved), /<\/aside><\/div><\/div>\s*$/);
    assert.ok(saved > context, 'Saved recovery remains outside the hidden current-work container');
    assert.match(html, /id="home-result"[^>]* hidden/);
    assert.match(html, /id="home-problems"[^>]* hidden/);
    assert.doesNotMatch(html, /wb-overview-grid|wb-focus-head/);
  }
});

test('an exact selected result receives the one primary action and returns it when inputs need review', () => {
  const c = client({ pathname: '/tasks/change/' });
  renderHome(c);
  c.run('setHomeActivity({records:[],issues:[],truncated:false,allowHostTurns:true},"ready")');
  c.run('current.receipt={path:".clinx/runs/selected/receipt.json"};current.claim="local/exact"');
  const view = {
    ...homeSnapshot,
    receiptState: 'evaluated',
    applicability: 'current',
    decision: 'supported',
    selectedClaim: 'local/exact',
  };
  c.run('renderProductOverview(' + JSON.stringify(view) + ')');
  const primary = c.get('home-next-action');
  const group = c.get('home-primary-action-group');
  const resultHref =
    '/tasks/change/results#receipt=.clinx%2Fruns%2Fselected%2Freceipt.json&claim=local%2Fexact';
  assert.equal(c.get('home-result').hidden, false);
  assert.equal(primary.href, resultHref);
  assert.equal(group.parentElement, c.get('home-result-primary-slot'));
  assert.equal(
    c.get('home-result-action').hidden,
    true,
    'The result does not duplicate its primary action',
  );
  c.run('document.activeElement=$("home-next-action")');
  let focused = 0;
  primary.focus = () => {
    focused += 1;
  };
  c.run('renderProductOverview(' + JSON.stringify({ ...view, applicability: 'stale' }) + ')');
  assert.equal(group.parentElement, c.get('home-primary-slot'));
  assert.equal(c.get('home-result-action').hidden, false);
  assert.equal(
    c.get('home-result-action').href,
    resultHref,
    'The secondary result still names the exact receipt and claim',
  );
  assert.match(c.get('home-result-title').textContent, /applicability/);
  assert.equal(focused, 1, 'Moving the same action during refresh preserves keyboard focus');
  assert.equal(c.requests.length, 0, 'Presentation never starts or repeats work');
});

test('a completed delivery is consumable in place while an unreadable original delivery retains recovery', () => {
  const c = client({ pathname: '/tasks/change/' });
  renderHome(c);
  const operation = '88888888-8888-4888-8888-888888888888';
  const data = {
    ...homeDeliveryIndex({
      state: 'awaiting-review',
      ownerPresent: false,
      advancing: false,
      operation,
      operationReady: true,
      nativeState: 'completed',
    }),
    requirementInquiry: null,
    records: [],
  };
  c.run('setHomeActivity(' + JSON.stringify(data) + ',"ready")');
  const resultHref = '/tasks/change/results#work=' + operation;
  assert.equal(c.get('home-result').hidden, false);
  assert.equal(c.get('home-next-action').href, resultHref);
  assert.equal(c.get('home-primary-action-group').parentElement, c.get('home-result-primary-slot'));
  assert.equal(c.get('home-result-action').hidden, true);
  c.run('setHomeActivity(homeActivity,"unavailable")');
  assert.equal(
    c.get('home-result').hidden,
    true,
    'Unverified retained work is not shown as a fresh result',
  );
  assert.equal(c.get('home-primary-action-group').parentElement, c.get('home-primary-slot'));
  assert.equal(
    c.get('home-next-action').href,
    '/tasks/change/work#delivery=' + data.deliveryDelegation.id,
  );
  assert.match(c.get('home-next-title').textContent, /needs checking/);
  assert.equal(c.requests.length, 0);
});

test('a first request shows literal goals and project context without empty result or feedback panels', () => {
  const c = client({ pathname: '/tasks/change/' });
  renderHome(c);
  const goal = '<img src=x onerror=alert(1)> Keep the requested behavior';
  c.run(
    'current.task.outcome=' +
      JSON.stringify(goal) +
      ';current.task.sources=["app-ui","api"];current.task.intake={state:"reviewed"}',
  );
  c.get('actual').value = 'Unsent feedback draft';
  const view = { ...homeSnapshot, capabilities: { checks: false, feedback: true } };
  c.run('renderProductOverview(' + JSON.stringify(view) + ')');
  assert.equal(c.get('home-objective').textContent, goal);
  assert.equal(c.get('home-projects').textContent, 'Projects · app-ui · api');
  assert.equal(c.get('home-result').hidden, true);
  assert.equal(c.get('home-problems').hidden, true);
  assert.equal(c.get('home-report-action').hidden, false);
  const incomplete = { ...view, feedback: { recordedActive: 0, issues: 1, truncated: true } };
  c.run('renderProductOverview(' + JSON.stringify(incomplete) + ')');
  assert.equal(c.get('home-problems').hidden, false, 'An incomplete feedback read remains visible');
  assert.match(c.get('home-feedback-note').textContent, /partially read/);
  c.run(
    'current.feedback.records=[{id:"original-feedback",recordedState:"open",report:{title:"Review this exact problem"}}]',
  );
  c.run(
    'renderProductOverview(' +
      JSON.stringify({ ...view, feedback: { recordedActive: 1, issues: 0, truncated: false } }) +
      ')',
  );
  assert.equal(c.get('home-next-action').href, '/tasks/change/#feedback=original-feedback');
  assert.equal(c.get('home-problems').hidden, false);
  assert.equal(c.get('home-todos').children[0].href, '/tasks/change/#feedback=original-feedback');
  assert.equal(
    c.get('actual').value,
    'Unsent feedback draft',
    'Recomposition does not replace an existing draft',
  );
  assert.equal(c.requests.length, 0);
});
