import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import vm from 'node:vm';
import {
  scenarioReviewScript,
  scenarioReviewHtml,
  scenarioReviewRecoveryHtml,
} from '../dist/review-scenario-review-ui.js';
import { scenarioReviewState } from '../dist/review-scenario-state.js';

// Controlled DOM/API tests verify user intent, identity and recovery. They do
// not establish real browser layout quality or acceptance of a real project.
const tick = () => new Promise(setImmediate);
const base = '/tasks/change';
const storeKey = 'clinx-scenario-review:' + base + ':fixture';
const passId = '11111111-1111-4111-8111-111111111111';
const failId = '22222222-2222-4222-8222-222222222222';
const runId = '33333333-3333-4333-8333-333333333333';
const rawPass = 'a'.repeat(64),
  rawFail = 'b'.repeat(64);
const receipt = {
  path: '.clinx/runs/' + runId + '/receipt.json',
  claim: 'local',
  sha256: 'c'.repeat(64),
};
const clone = (value) => JSON.parse(JSON.stringify(value));
const target = {
  identity: 'Synthetic consumer',
  revision: 'fixture-2',
  environment: 'Isolated test',
  dataIdentity: 'fixture-data',
};
const scene = (id) => ({
  id,
  title: id === 'primary' ? 'Retry <script>literal</script>' : 'Other consumer',
  obligations: ['behavior'],
  target: clone(target),
});
function results({ writable = true, proof = true } = {}) {
  const data = {
    capabilities: { allowTaskWrites: writable },
    bindings: {
      configDigest: '1'.repeat(64),
      contractDigest: '2'.repeat(64),
      taskDigest: '3'.repeat(64),
      evidenceDigest: '4'.repeat(64),
      feedbackDigest: '5'.repeat(64),
    },
    receiptDetails: proof
      ? { path: receipt.path, claim: receipt.claim, receiptDigest: receipt.sha256 }
      : null,
    delivery: {
      task: { id: 'change', scenarios: [scene('primary'), scene('other')] },
      evidence: {
        records: [
          {
            id: passId,
            recordSha256: rawPass,
            recordDigest: 'd'.repeat(64),
            observation: {
              id: passId,
              taskId: 'change',
              scenario: 'primary',
              outcome: 'pass',
              target: clone(target),
              summary: 'Actual <img onerror=never> pass',
            },
          },
          {
            id: failId,
            recordSha256: rawFail,
            recordDigest: 'e'.repeat(64),
            observation: {
              id: failId,
              taskId: 'change',
              scenario: 'primary',
              outcome: 'fail',
              target: clone(target),
              summary: 'Earlier failure stays visible',
            },
          },
        ],
        issues: [],
        truncated: false,
      },
      feedback: { records: [], issues: [], truncated: false },
      receipt: {
        verdict: proof ? { claim: 'local', applicability: 'current', decision: 'supported' } : null,
      },
    },
    scenarios: null,
  };
  data.scenarios = {
    index: data.delivery.evidence,
    groups: data.delivery.task.scenarios.map((s) => ({
      scenario: s,
      linked: s.id === 'primary' ? [passId, failId] : [],
      targetComparisons: (s.id === 'primary' ? [passId, failId] : []).map((id) => ({
        observationId: id,
        state: 'same-recorded-values',
        fields: ['identity', 'revision', 'environment', 'dataIdentity'].map((field) => ({
          field,
          state: 'same',
        })),
      })),
    })),
  };
  return data;
}
function prepared(data = results(), scenario = 'primary', overrides = {}) {
  return {
    digest: '6'.repeat(64),
    head: null,
    latestSequence: 0,
    history: { records: [], issues: [], truncated: false },
    snapshot: {
      taskId: 'change',
      scenario: clone(data.delivery.task.scenarios.find((s) => s.id === scenario)),
      inputs: {
        configDigest: data.bindings.configDigest,
        contractDigest: data.bindings.contractDigest,
        taskDigest: data.bindings.taskDigest,
        definitionDigest: '7'.repeat(64),
        sources: [{ id: 'main', digest: '8'.repeat(64) }],
      },
      inventory: {
        evidenceDigest: data.bindings.evidenceDigest,
        feedbackDigest: data.bindings.feedbackDigest,
        evidenceComplete: true,
        feedbackComplete: true,
      },
      observations:
        scenario === 'primary'
          ? [
              {
                id: passId,
                sha256: rawPass,
                outcome: 'pass',
                integrity: 'intact',
                localBinding: 'matches',
                targetMatches: true,
                issues: [],
              },
              {
                id: failId,
                sha256: rawFail,
                outcome: 'fail',
                integrity: 'intact',
                localBinding: 'matches',
                targetMatches: true,
                issues: [],
              },
            ]
          : [],
      feedback: [],
      receipt: data.receiptDetails
        ? {
            selection: clone(receipt),
            integrity: 'matches',
            decision: 'supported',
            applicability: 'current',
            issues: [],
          }
        : null,
      issues: [],
      acceptedBlockers: [],
    },
    ...overrides,
  };
}
function record(input, p, overrides = {}) {
  return {
    version: 1,
    id: input.id,
    taskId: 'change',
    scenario: input.scenario,
    sequence: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    trust: 'local-review-not-attested',
    previousDigest: null,
    input: clone(input),
    snapshot: clone(p.snapshot),
    ...overrides,
  };
}
function listing(saved = null, overrides = {}) {
  const entry = saved ? { record: saved, sha256: '9'.repeat(64) } : null;
  return {
    taskId: 'change',
    scenarioId: saved?.scenario || 'primary',
    records: entry ? [entry] : [],
    latest: entry,
    current: {
      applicability: entry ? 'current' : 'unknown',
      reasons: [],
      basisDigest: entry ? saved.input.expectedBasisDigest : null,
    },
    issues: [],
    truncated: false,
    ...overrides,
  };
}
function ack(input, p, overrides = {}) {
  return {
    taskId: 'change',
    id: input.id,
    record: record(input, p),
    sha256: '9'.repeat(64),
    alreadyRecorded: false,
    ...overrides,
  };
}

function client({
  data = results(),
  routeBase = base,
  storage = new Map(),
  storageFailure = {},
  confirm = async () => true,
} = {}) {
  const elements = new Map(),
    requests = [],
    navigations = [],
    resets = [];
  class Element {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.parentElement = null;
      this.rootAttached = false;
      this.dataset = {};
      this.value = '';
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this._text = '';
      const names = new Set();
      this.classList = {
        add: (n) => names.add(n),
        remove: (n) => names.delete(n),
        contains: (n) => names.has(n),
        toggle: (n, force) => {
          if (force ?? !names.has(n)) names.add(n);
          else names.delete(n);
        },
      };
    }
    get isConnected() {
      return this.parentElement ? this.parentElement.isConnected : this.rootAttached;
    }
    get textContent() {
      return this._text + this.children.map((x) => x.textContent ?? '').join('');
    }
    set textContent(value) {
      this.replaceChildren();
      this._text = String(value);
    }
    set innerHTML(_) {
      throw Error('Untrusted review text must remain literal');
    }
    append(...children) {
      for (const child of children) {
        const value =
          typeof child === 'string'
            ? Object.assign(new Element('#text'), { textContent: child })
            : child;
        value.remove();
        value.parentElement = this;
        this.children.push(value);
      }
    }
    appendChild(child) {
      this.append(child);
      return child;
    }
    replaceChildren(...children) {
      for (const child of this.children) child.parentElement = null;
      this.children = [];
      this._text = '';
      this.append(...children);
    }
    remove() {
      this.rootAttached = false;
      if (this.parentElement)
        this.parentElement.children = this.parentElement.children.filter((x) => x !== this);
      this.parentElement = null;
    }
    querySelectorAll(selector) {
      return this.children.flatMap((x) => [
        ...(x.tagName === selector.toUpperCase() ? [x] : []),
        ...x.querySelectorAll(selector),
      ]);
    }
    dispatchEvent(event) {
      this['on' + event.type]?.(event);
      if (event.bubbles) this.parentElement?.dispatchEvent(event);
      return true;
    }
    reportValidity() {
      return this.valid !== false;
    }
    focus() {}
    scrollIntoView() {}
  }
  const html = scenarioReviewHtml('en') + scenarioReviewRecoveryHtml('en');
  for (const match of html.matchAll(/<([a-z][a-z0-9-]*)\b[^>]*\bid="([^"]+)"[^>]*>/gi)) {
    const element = new Element(match[1]);
    element.id = match[2];
    element.rootAttached = true;
    element.hidden = /\bhidden(?:\s|>|=)/.test(match[0]);
    elements.set(element.id, element);
  }
  const get = (id) => {
    assert.ok(elements.has(id), 'Existing HTML ID: ' + id);
    const element = elements.get(id);
    assert.ok(element.isConnected, 'Element must remain attached: ' + id);
    return element;
  };
  const node = (tag, text, className) => {
    const el = new Element(tag);
    if (text !== undefined) el.textContent = text;
    if (className) el.classList.add(className);
    return el;
  };
  const request = (path, options = {}) =>
    new Promise((resolve, reject) =>
      requests.push({
        path,
        method: options.method ?? 'GET',
        body: options.body,
        respond: (value) => resolve(clone(value)),
        reject: (message = 'Request failed', status) =>
          reject(Object.assign(Error(message), { status })),
      }),
    );
  const context = vm.createContext({
    base: routeBase,
    token: 'fixture',
    parts: (routeBase + '/results').split('/'),
    currentResults: data,
    t: (en) => en,
    $: get,
    node,
    URLSearchParams,
    Event,
    crypto: { randomUUID },
    api: request,
    document: { createTextNode: (text) => node('#text', text) },
    window: {
      clinxDraft: { reset: (id) => resets.push(id), confirmReplaceAsync: confirm },
      confirm: () => true,
    },
    sessionStorage: {
      getItem: (key) => {
        if (storageFailure.action === 'read') throw Error('Storage unavailable');
        return storage.get(key) ?? null;
      },
      setItem: (key, value) => {
        if (storageFailure.action === 'save') throw Error('Storage unavailable');
        storage.set(key, value);
      },
      removeItem: (key) => {
        if (storageFailure.action === 'clear') throw Error('Storage unavailable');
        storage.delete(key);
      },
    },
    refreshScenarioReviewNavigation: (value, id) => navigations.push({ value, id }),
    loadResults: async () => {},
  });
  vm.runInContext(scenarioReviewScript, context);
  return {
    data,
    get,
    storage,
    requests,
    navigations,
    resets,
    run: (source) => vm.runInContext(source, context),
    setData(value) {
      context.currentResults = value;
    },
    pending() {
      return clone(vm.runInContext('scenarioReviewDraft', context));
    },
  };
}
async function open(c, scenario = 'primary', history = listing(null, { scenarioId: scenario })) {
  c.run('renderScenarioReview(currentResults,' + JSON.stringify(scenario) + ')');
  const request = c.requests.at(-1);
  assert.equal(request.method, 'GET');
  assert.equal(new URL('http://fixture' + request.path).searchParams.get('scenario'), scenario);
  request.respond(history);
  await tick();
}
async function begin(c, p = prepared(c.data)) {
  const promise = c.get('scenario-review-start').onclick();
  await tick();
  const request = c.requests.at(-1);
  assert.match(request.path, /^\/api\/scenario-reviews\/prepare\?/);
  request.respond(p);
  await promise;
  return p;
}
function fields(c, decision = 'accepted') {
  c.get('scenario-review-decision').value = decision;
  c.get('scenario-review-actor').value = 'Synthetic reviewer';
  c.get('scenario-review-reason').value =
    'Reviewed <script>literal</script> outcome; original failure retained.';
  c.get('scenario-review-form').oninput();
}
function choose(c, p, id = passId) {
  const index = p.snapshot.observations.findIndex((o) => o.id === id);
  assert.ok(index >= 0);
  const input = c.get('scenario-review-materials').querySelectorAll('input')[index];
  assert.equal(input.disabled, false, 'The visible observation choice must be usable');
  input.checked = true;
  input.onchange();
}
function acknowledge(c) {
  const inputs = c.get('scenario-review-materials').querySelectorAll('input');
  const box = inputs.at(-1);
  assert.equal(box.type, 'checkbox');
  assert.equal(box.disabled, false, 'Historical failure acknowledgement must be usable');
  box.checked = true;
  box.onchange();
}
async function ready(c, p = prepared(c.data)) {
  await open(c);
  await begin(c, p);
  fields(c);
  choose(c, p);
  acknowledge(c);
  assert.equal(c.get('scenario-review-save').disabled, false);
  return p;
}
function submit(c) {
  const promise = c.get('scenario-review-form').onsubmit({ preventDefault() {} });
  const request = c.requests.at(-1);
  assert.equal(request.method, 'POST');
  return { promise, request, input: JSON.parse(request.body) };
}
async function saved(c, submission, p) {
  submission.request.respond(ack(submission.input, p));
  await tick();
  c.requests.at(-1).respond(listing(record(submission.input, p)));
  await submission.promise;
}

test('opening reads only history; explicit prepare pins selected scope and raw receipt without choosing evidence or a conclusion', async () => {
  const c = client();
  await open(c);
  assert.equal(c.requests.length, 1);
  assert.equal(c.pending(), null);
  const p = await begin(c),
    request = c.requests.at(-1),
    query = new URL('http://fixture' + request.path).searchParams;
  assert.equal(query.get('scenario'), 'primary');
  assert.equal(query.get('receipt'), receipt.path);
  assert.equal(query.get('sha256'), receipt.sha256);
  assert.equal(query.get('claim'), 'local');
  assert.deepEqual(c.pending().observations, []);
  assert.deepEqual(c.pending().acknowledgedFailures, []);
  assert.equal(c.pending().fields.decision, '');
  assert.equal(c.get('scenario-review-save').disabled, true);
  assert.match(c.get('scenario-review-materials').textContent, /Actual <img onerror=never> pass/);
  assert.match(c.get('scenario-review-materials').textContent, /Earlier failure stays visible/);
  assert.deepEqual(c.pending().basis, { digest: p.digest, head: null, receipt });
  assert.ok(c.requests.every((r) => r.method === 'GET'));
});

test('accepted review requires explicit pass and failure acknowledgement; payload uses exact raw hashes and one submission', async () => {
  const c = client();
  await open(c);
  const p = await begin(c);
  fields(c);
  choose(c, p);
  assert.equal(c.get('scenario-review-save').disabled, true);
  acknowledge(c);
  assert.equal(c.get('scenario-review-save').disabled, false);
  choose(c, p, failId);
  assert.equal(c.get('scenario-review-save').disabled, true);
  c.run('srChooseObservation(' + JSON.stringify(p.snapshot.observations[1]) + ',false)');
  const submission = submit(c);
  c.get('scenario-review-form').onsubmit({ preventDefault() {} });
  assert.equal(c.requests.filter((r) => r.method === 'POST').length, 1);
  assert.deepEqual(submission.input.observations, [{ id: passId, sha256: rawPass }]);
  assert.deepEqual(submission.input.acknowledgedFailures, [{ id: failId, sha256: rawFail }]);
  assert.deepEqual(submission.input.receipt, receipt);
  assert.equal(submission.input.expectedBasisDigest, p.digest);
  assert.equal(submission.input.expectedHead, null);
  assert.equal(submission.input.scenario, 'primary');
  assert.deepEqual(JSON.parse(c.storage.get(storeKey)).pending, submission.input);
  await saved(c, submission, p);
  assert.equal(c.pending(), null);
  assert.equal(c.storage.has(storeKey), false);
  assert.match(
    c.get('scenario-review-message').textContent,
    /local human conclusion, not overall requirement acceptance/,
  );
  assert.equal(c.data.delivery.evidence.records[1].observation.outcome, 'fail');
});

test('prepare responses for another task, scene or receipt cannot replace selection with a new draft', async () => {
  for (const tamper of [
    (p) => (p.snapshot.taskId = 'other-task'),
    (p) => (p.snapshot.scenario.id = 'other'),
    (p) => (p.snapshot.receipt.selection.sha256 = 'f'.repeat(64)),
  ]) {
    const c = client();
    await open(c);
    const p = prepared(c.data);
    tamper(p);
    await begin(c, p);
    assert.equal(c.pending(), null);
    assert.equal(c.storage.has(storeKey), false);
    assert.match(c.get('scenario-review-message').textContent, /do not match/);
  }
});

test('late history and prepare responses cannot paint a closed or newly selected scene', async () => {
  const c = client();
  c.run('renderScenarioReview(currentResults,"primary")');
  const oldHistory = c.requests.at(-1);
  await open(c, 'other');
  oldHistory.respond(listing());
  await tick();
  assert.match(c.get('scenario-review-title').textContent, /Other consumer/);
  assert.equal(c.run('scenarioReviewCache.has("primary")'), false);
  const pending = c.get('scenario-review-start').onclick();
  await tick();
  const oldPrepare = c.requests.at(-1);
  c.run('closeScenarioReview()');
  oldPrepare.respond(prepared(c.data, 'other'));
  await pending;
  assert.equal(c.pending(), null);
  assert.equal(c.get('scenario-review-panel').hidden, true);
});

test('history and prepare read identities are validated, and malformed history is never a current navigation conclusion', async () => {
  const input = {
    id: randomUUID(),
    scenario: 'primary',
    expectedBasisDigest: '6'.repeat(64),
    expectedHead: null,
    decision: 'accepted',
    actor: 'Reviewer',
    reason: 'Original <script>literal</script>',
    observations: [{ id: passId, sha256: rawPass }],
    acknowledgedFailures: [{ id: failId, sha256: rawFail }],
    receipt,
  };
  for (const change of [
    (h) => (h.taskId = 'other-task'),
    (h) => (h.scenarioId = 'other'),
    (h) => (h.latest.record.input.id = randomUUID()),
    (h) => (h.records = []),
  ]) {
    const c = client(),
      h = listing(record(input, prepared(c.data)));
    change(h);
    await open(c, 'primary', h);
    assert.equal(c.run('scenarioReviewNavigationState(currentResults,"primary")'), null);
    assert.match(c.get('scenario-review-status').textContent, /cannot be matched/);
  }
});

test('only matching current snapshot changes navigation; stale or mismatched reviews retain historical failure facts', async () => {
  const input = {
    id: randomUUID(),
    scenario: 'primary',
    expectedBasisDigest: '6'.repeat(64),
    expectedHead: null,
    decision: 'accepted',
    actor: '<Reviewer>',
    reason: 'Earlier <script>literal</script> review',
    observations: [{ id: passId, sha256: rawPass }],
    acknowledgedFailures: [{ id: failId, sha256: rawFail }],
    receipt,
  };
  for (const [index, change] of [
    () => {},
    (h) => (h.current.applicability = 'stale'),
    (h) => (h.truncated = true),
    (h) => (h.latest.record.snapshot.inputs.configDigest = 'f'.repeat(64)),
    (h) => (h.latest.record.snapshot.inventory.evidenceDigest = 'f'.repeat(64)),
    (h) => (h.latest.record.input.receipt.sha256 = 'f'.repeat(64)),
  ].entries()) {
    const c = client(),
      h = listing(record(input, prepared(c.data)));
    change(h); // share changes in history and latest as a real listing would
    h.records = h.latest ? [clone(h.latest)] : [];
    const before = clone(c.data);
    await open(c, 'primary', h);
    const nav = c.run('scenarioReviewNavigationState(currentResults,"primary")');
    const expectedCurrent = index === 0;
    const state = scenarioReviewState(c.data, c.data.delivery.task.scenarios[0], nav);
    assert.equal(state.reason, expectedCurrent ? 'recorded-review' : 'recorded-failure');
    assert.equal(state.recordedFailures, 1);
    assert.deepEqual(c.data, before);
    assert.match(
      c.get('scenario-review-records').textContent,
      /Earlier <script>literal<\/script> review/,
    );
  }
});

test('draft survives scene and result refresh; changed basis needs explicit adoption and never rewrites pinned raw hashes', async () => {
  const c = client();
  const p = await ready(c);
  const original = c.pending();
  c.run('closeScenarioReview()');
  assert.equal(c.get('scenario-review-form').hidden, true);
  const refreshed = results();
  c.setData(refreshed);
  await open(c, 'other');
  assert.deepEqual(c.pending(), original);
  const resume = c.get('scenario-review-resume-open').onclick();
  await tick();
  const changed = prepared(refreshed, 'primary', { digest: 'f'.repeat(64) });
  changed.snapshot.observations[0].sha256 = '0'.repeat(64);
  const query = new URL('http://fixture' + c.requests.at(-1).path).searchParams;
  assert.equal(query.get('scenario'), 'primary');
  c.requests.at(-1).respond(changed);
  await resume;
  assert.equal(c.pending().id, original.id);
  assert.deepEqual(c.pending().basis, original.basis);
  assert.equal(c.get('scenario-review-save').disabled, true);
  assert.equal(c.get('scenario-review-adopt').hidden, false);
  c.get('scenario-review-adopt').onclick();
  assert.equal(c.pending().id, original.id);
  assert.equal(c.pending().basis.digest, changed.digest);
  assert.deepEqual(c.pending().fields, original.fields);
  assert.deepEqual(c.pending().observations, original.observations);
  assert.equal(c.get('scenario-review-save').disabled, true);
  assert.match(c.get('scenario-review-selection-issues').textContent, /pinned observation/);
  assert.equal(c.requests.filter((r) => r.method === 'POST').length, 0);
});

test('replacing an existing scene draft is explicit and a delayed confirmation cannot replace a changed context', async () => {
  let allow;
  const c = client({ confirm: () => new Promise((resolve) => (allow = resolve)) });
  await ready(c);
  const original = c.pending();
  await open(c, 'other');
  const pending = c.get('scenario-review-start').onclick();
  await tick();
  const count = c.requests.length;
  await open(c, 'primary');
  allow(true);
  await pending;
  assert.deepEqual(c.pending(), original);
  assert.equal(c.requests.length, count + 1);
  assert.equal(c.requests.filter((r) => r.method === 'POST').length, 0);
});

test('unknown save is restored without replay and read-only session recovers the exact original submission', async () => {
  const c = client();
  const p = await ready(c),
    submission = submit(c);
  submission.request.reject('Connection ended');
  await submission.promise;
  const stored = c.storage.get(storeKey);
  assert.deepEqual(c.pending().pending, submission.input);
  const restored = client({ data: results({ writable: false }), storage: c.storage });
  assert.equal(restored.requests.length, 0);
  assert.equal(restored.storage.get(storeKey), stored);
  await open(restored);
  assert.equal(restored.get('scenario-review-start').hidden, true);
  const recovery = restored.get('scenario-review-resume-open').onclick();
  await tick();
  const request = restored.requests.at(-1);
  assert.match(request.path, new RegExp('/' + submission.input.id + '\\?scenario=primary$'));
  request.respond({ ...ack(submission.input, p), scenarioId: 'primary' });
  await tick();
  restored.requests.at(-1).respond(listing(record(submission.input, p)));
  await recovery;
  assert.equal(restored.pending(), null);
  assert.equal(restored.storage.has(storeKey), false);
  assert.ok(restored.requests.every((r) => r.method === 'GET'));
});

test('not-yet-observed save enables only an explicit unchanged retry and pending cannot be edited or discarded', async () => {
  const c = client();
  const p = await ready(c),
    submission = submit(c);
  submission.request.reject('Unknown');
  await submission.promise;
  const original = c.pending();
  fields(c, 'needs-work');
  await c.get('scenario-review-discard').onclick();
  assert.deepEqual(c.pending(), original);
  const recover = c.get('scenario-review-recover').onclick();
  c.requests.at(-1).reject('Not yet observed', 404);
  await recover;
  assert.equal(c.requests.filter((r) => r.method === 'POST').length, 1);
  assert.equal(c.get('scenario-review-retry-save').hidden, false);
  const retry = c.get('scenario-review-retry-save').onclick(),
    request = c.requests.at(-1);
  assert.equal(request.method, 'POST');
  assert.equal(request.body, submission.request.body);
  request.respond(ack(submission.input, p));
  await tick();
  c.requests.at(-1).respond(listing(record(submission.input, p)));
  await retry;
  assert.equal(c.pending(), null);
});

test('4xx after publication remains an unknown submission until original record recovery; it never becomes a new editable save', async () => {
  for (const status of [400, 409]) {
    const c = client();
    const p = await ready(c),
      submission = submit(c);
    submission.request.reject('Publication cleanup error', status);
    await submission.promise;
    assert.deepEqual(c.pending().pending, submission.input);
    assert.equal(c.get('scenario-review-fields').disabled, true);
    const recovery = c.get('scenario-review-recover').onclick();
    c.requests.at(-1).respond({ ...ack(submission.input, p), scenarioId: 'primary' });
    await tick();
    c.requests.at(-1).respond(listing(record(submission.input, p)));
    await recovery;
    assert.equal(c.pending(), null);
    assert.equal(c.requests.filter((r) => r.method === 'POST').length, 1);
  }
});

test('wrong save and recovery receipts leave the exact pending payload available and do not create success', async () => {
  for (const tamper of [
    (a) => (a.taskId = 'other-task'),
    (a) => (a.id = randomUUID()),
    (a) => (a.sha256 = 'invalid'),
    (a) => (a.record.input.reason = 'A different submission'),
    (a) => (a.record.snapshot.taskId = 'other-task'),
  ]) {
    const c = client();
    const p = await ready(c),
      submission = submit(c),
      response = ack(submission.input, p);
    tamper(response);
    submission.request.respond(response);
    await submission.promise;
    assert.deepEqual(c.pending().pending, submission.input);
    assert.match(c.get('scenario-review-message').textContent, /did not confirm/);
    const recovery = c.get('scenario-review-recover').onclick();
    const wrong = { ...ack(submission.input, p), scenarioId: 'other' };
    c.requests.at(-1).respond(wrong);
    await recovery;
    assert.deepEqual(c.pending().pending, submission.input);
    assert.equal(c.get('scenario-review-retry-save').hidden, true);
    assert.equal(c.requests.filter((r) => r.method === 'POST').length, 1);
  }
});

test('unavailable local storage prevents submission, and unreadable stored draft is retained without replacement', async () => {
  const storageFailure = {},
    c = client({ storageFailure });
  await ready(c);
  storageFailure.action = 'save';
  const before = c.requests.length;
  c.get('scenario-review-form').onsubmit({ preventDefault() {} });
  await tick();
  assert.equal(c.requests.length, before);
  assert.equal(c.pending().pending, null);
  assert.match(c.get('scenario-review-message').textContent, /could not retain/);
  for (const raw of ['invalid json', JSON.stringify({ version: 1, taskId: 'wrong' })]) {
    const storage = new Map([[storeKey, raw]]),
      broken = client({ storage });
    await open(broken);
    await broken.get('scenario-review-start').onclick();
    assert.equal(storage.get(storeKey), raw);
    assert.equal(broken.pending(), null);
    assert.equal(broken.requests.length, 1);
    assert.equal(broken.get('scenario-review-clear-corrupt').hidden, false);
  }
});

test('read-only draft can inspect current materials but cannot choose, adopt or resubmit', async () => {
  const c = client();
  await ready(c);
  const original = c.pending();
  const readonly = client({ data: results({ writable: false }), storage: c.storage });
  await open(readonly);
  const inspect = readonly.get('scenario-review-resume-open').onclick();
  await tick();
  readonly.requests.at(-1).respond(prepared(readonly.data, 'primary', { digest: 'f'.repeat(64) }));
  await inspect;
  fields(readonly, 'needs-work');
  readonly.get('scenario-review-adopt').onclick();
  const disabledChoice = readonly.get('scenario-review-materials').querySelectorAll('input')[1];
  assert.equal(disabledChoice.disabled, true);
  disabledChoice.checked = true;
  disabledChoice.onchange();
  readonly.get('scenario-review-form').onsubmit({ preventDefault() {} });
  assert.deepEqual(readonly.pending(), original);
  assert.equal(readonly.get('scenario-review-fields').disabled, true);
  assert.ok(readonly.requests.every((r) => r.method === 'GET'));
});

test('confirmed save remains confirmed when its history refresh fails; no retry replays the write', async () => {
  const c = client();
  const p = await ready(c),
    submission = submit(c);
  submission.request.respond(ack(submission.input, p));
  await tick();
  c.requests.at(-1).reject('History temporarily unreadable');
  await submission.promise;
  assert.equal(c.pending(), null);
  assert.equal(c.storage.has(storeKey), false);
  assert.match(c.get('scenario-review-message').textContent, /Review saved/);
  assert.match(c.get('scenario-review-status').textContent, /temporarily unreadable/);
  assert.equal(c.get('scenario-review-refresh-results').hidden, false);
  assert.equal(c.requests.filter((r) => r.method === 'POST').length, 1);
});

test('rejected and unobserved submission can be explicitly edited while retaining ID and basis until review', async () => {
  const c = client();
  await ready(c);
  const submission = submit(c);
  submission.request.reject('Basis conflict', 409);
  await submission.promise;
  const original = c.pending();
  assert.equal(c.get('scenario-review-edit-rejected').hidden, true);
  const recovery = c.get('scenario-review-recover').onclick();
  c.requests.at(-1).reject('Not observed', 404);
  await recovery;
  assert.equal(c.get('scenario-review-edit-rejected').hidden, false);
  c.get('scenario-review-edit-rejected').onclick();
  assert.equal(c.pending().pending, null);
  assert.equal(c.pending().id, original.id);
  assert.deepEqual(c.pending().basis, original.basis);
  assert.deepEqual(c.pending().fields, original.fields);
  assert.equal(c.get('scenario-review-save').disabled, true);
  assert.equal(c.requests.filter((r) => r.method === 'POST').length, 1);
});

test('slow confirmation cannot replace or discard a draft that started saving meanwhile', async () => {
  for (const action of ['replace', 'discard']) {
    let allow;
    const c = client({ confirm: () => new Promise((resolve) => (allow = resolve)) });
    const p = await ready(c);
    if (action === 'replace') await open(c, 'other');
    const waiting = c
      .get(action === 'replace' ? 'scenario-review-start' : 'scenario-review-discard')
      .onclick();
    await tick();
    const submission = submit(c);
    const pending = c.pending();
    allow(true);
    await waiting;
    assert.deepEqual(c.pending(), pending);
    assert.equal(
      c.requests.filter((r) => r.path.startsWith('/api/scenario-reviews/prepare')).length,
      1,
    );
    submission.request.reject('Unknown');
    await submission.promise;
    assert.deepEqual(c.pending().pending, submission.input);
    assert.equal(c.requests.filter((r) => r.method === 'POST').length, 1);
  }
});

test('read-only unknown submission can observe absence but cannot use the retry or editing paths', async () => {
  const c = client();
  await ready(c);
  const submission = submit(c);
  submission.request.reject('Connection ended');
  await submission.promise;
  const readonly = client({ data: results({ writable: false }), storage: c.storage });
  await open(readonly);
  const recovery = readonly.get('scenario-review-recover').onclick();
  readonly.requests.at(-1).reject('Not observed', 404);
  await recovery;
  assert.equal(readonly.get('scenario-review-retry-save').disabled, true);
  readonly.get('scenario-review-retry-save').onclick();
  readonly.get('scenario-review-edit-rejected').onclick();
  assert.deepEqual(readonly.pending().pending, submission.input);
  assert.ok(readonly.requests.every((r) => r.method === 'GET'));
});

test('fixed-task results path persists and restores a full draft before explicitly re-reading and saving its original scope', async () => {
  const fixedKey = 'clinx-scenario-review::fixture';
  const c = client({ routeBase: '' });
  const p = await ready(c),
    original = c.pending();
  assert.deepEqual(JSON.parse(c.storage.get(fixedKey)), original);
  assert.equal(c.storage.has(storeKey), false);
  const restored = client({ routeBase: '', data: null, storage: c.storage });
  assert.deepEqual(restored.pending(), original);
  assert.equal(restored.requests.length, 0);
  assert.equal(restored.get('scenario-review-clear-corrupt').hidden, true);
  assert.equal(restored.get('scenario-review-recovery').hidden, false);
  restored.setData(results());
  await open(restored);
  const resume = restored.get('scenario-review-resume-open').onclick();
  await tick();
  restored.requests.at(-1).respond(p);
  await resume;
  assert.deepEqual(restored.pending(), original);
  assert.equal(restored.get('scenario-review-actor').value, original.fields.actor);
  const submission = submit(restored);
  assert.equal(submission.input.id, original.id);
  await saved(restored, submission, p);
  assert.equal(restored.pending(), null);
  assert.equal(restored.storage.has(fixedKey), false);
});

test('fixed-task pending save remains visible and can recover read-only when the current results are unavailable', async () => {
  const c = client({ routeBase: '' });
  const p = await ready(c),
    submission = submit(c);
  submission.request.reject('Connection ended');
  await submission.promise;
  const restored = client({ routeBase: '', data: null, storage: c.storage });
  assert.equal(restored.requests.length, 0);
  assert.equal(restored.get('scenario-review-recovery').hidden, false);
  assert.deepEqual(restored.pending().pending, submission.input);
  const recovery = restored.get('scenario-review-resume-open').onclick();
  await tick();
  const request = restored.requests.at(-1);
  assert.equal(request.method, 'GET');
  assert.match(request.path, new RegExp('/' + submission.input.id + '\\?scenario=primary$'));
  request.respond({ ...ack(submission.input, p), scenarioId: 'primary' });
  await recovery;
  assert.equal(restored.pending(), null);
  assert.equal(restored.requests.length, 1);
  assert.match(restored.get('scenario-review-message').textContent, /Review saved/);
  assert.equal(restored.get('scenario-review-recovery').hidden, false);
});

test('external recovery section stays hidden while empty and appears for retained draft or failed preparation without a draft', async () => {
  const c = client();
  assert.equal(c.get('scenario-review-recovery').hidden, true);
  await open(c);
  assert.equal(c.get('scenario-review-recovery').hidden, true);
  const begin = c.get('scenario-review-start').onclick();
  await tick();
  assert.equal(c.get('scenario-review-recovery').hidden, false);
  c.requests.at(-1).reject('Materials temporarily unreadable');
  await begin;
  assert.equal(c.pending(), null);
  assert.equal(c.get('scenario-review-recovery').hidden, false);
  assert.match(c.get('scenario-review-message').textContent, /temporarily unreadable/);
  const preparing = c.get('scenario-review-start').onclick();
  await tick();
  c.requests.at(-1).respond(prepared(c.data));
  await preparing;
  c.run('closeScenarioReview()');
  assert.equal(c.get('scenario-review-form').hidden, true);
  assert.equal(c.get('scenario-review-recovery').hidden, false);
  assert.equal(c.get('scenario-review-resume').hidden, false);
});

test('first material preparation enables visible observation and failure choices before a decision is selected', async () => {
  const c = client();
  await open(c);
  const p = await begin(c);
  assert.equal(c.get('scenario-review-decision').value, '');
  const choices = c.get('scenario-review-materials').querySelectorAll('input');
  assert.equal(choices.length, 3);
  assert.ok(choices.every((input) => input.disabled === false));
  choose(c, p);
  acknowledge(c);
  assert.deepEqual(c.pending().observations, [{ id: passId, sha256: rawPass }]);
  assert.deepEqual(c.pending().acknowledgedFailures, [{ id: failId, sha256: rawFail }]);
  assert.equal(c.pending().fields.decision, '');
  assert.equal(c.get('scenario-review-save').disabled, true);
});

test('restored draft preparation enables visible choices without requiring an unrelated decision change', async () => {
  const c = client();
  await open(c);
  const p = await begin(c);
  const restored = client({ storage: c.storage });
  await open(restored);
  const read = restored.get('scenario-review-resume-open').onclick();
  await tick();
  assert.equal(restored.get('scenario-review-fields').disabled, true);
  restored.requests.at(-1).respond(p);
  await read;
  assert.equal(restored.get('scenario-review-decision').value, '');
  const choices = restored.get('scenario-review-materials').querySelectorAll('input');
  assert.equal(choices.length, 3);
  assert.ok(choices.every((input) => input.disabled === false));
  choose(restored, p);
  acknowledge(restored);
  assert.deepEqual(restored.pending().observations, [{ id: passId, sha256: rawPass }]);
  assert.deepEqual(restored.pending().acknowledgedFailures, [{ id: failId, sha256: rawFail }]);
  assert.equal(restored.get('scenario-review-save').disabled, true);
  assert.ok(restored.requests.every((request) => request.method === 'GET'));
});
