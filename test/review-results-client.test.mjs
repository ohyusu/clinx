import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { resultsHtml } from '../dist/review-results-ui.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'parse5';
import { startReview } from '../dist/review.js';
import { addEvidence } from '../dist/evidence.js';
import { openWorkspace } from '../dist/workspace.js';
import { nativeGoalFixture, nativeTurn, untilGoal } from './host-goal-fixture.mjs';
import { json, put } from './helpers.mjs';
import { reviewDraftDom } from './review-draft-fixture.mjs';

// Controlled DOM tests exercise explicit selection and asynchronous reads. They
// do not establish browser layout quality or real project acceptance.
const base = '/tasks/change';
const operation = '11111111-1111-4111-8111-111111111111';
const otherOperation = '22222222-2222-4222-8222-222222222222';
const receipt = '.clinx/runs/33333333-3333-4333-8333-333333333333/receipt.json';
const otherReceipt = '.clinx/runs/44444444-4444-4444-8444-444444444444/receipt.json';
const observation = '55555555-5555-4555-8555-555555555555';
const tick = () => new Promise(setImmediate);

function client(
  html,
  {
    hash = '',
    search = '',
    pathname = base + '/results',
    storage = new Map(),
    storageFailure = {},
    draftTracking = false,
  } = {},
) {
  const elements = new Map(),
    timers = new Map(),
    requests = [],
    replacedUrls = [],
    navigatedUrls = [];
  class Element {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.dataset = {};
      this.attributes = new Map();
      this.listeners = new Map();
      this.parentElement = null;
      this.rootAttached = false;
      this.value = '';
      this.disabled = false;
      this.checked = false;
      this.hidden = false;
      this.open = false;
      this._text = '';
      const classes = new Set();
      this.classList = {
        add: (name) => classes.add(name),
        remove: (name) => classes.delete(name),
        contains: (name) => classes.has(name),
        toggle(name, force) {
          if (force ?? !classes.has(name)) classes.add(name);
          else classes.delete(name);
        },
      };
    }
    get isConnected() {
      return this.parentElement ? this.parentElement.isConnected : this.rootAttached;
    }
    get options() {
      return this.children;
    }
    get textContent() {
      return this._text + this.children.map((child) => child.textContent ?? '').join('');
    }
    set textContent(value) {
      this.replaceChildren();
      this._text = String(value);
    }
    set innerHTML(_value) {
      throw new Error('Result and observation content must be rendered as literal text');
    }
    append(...children) {
      for (const value of children) {
        const child =
          typeof value === 'string'
            ? Object.assign(new Element('#text'), { textContent: value })
            : value;
        child.remove?.();
        child.parentElement = this;
        this.children.push(child);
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
      if (!this.parentElement) return;
      this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
      this.parentElement = null;
    }
    matches(selector) {
      return selector.startsWith('#')
        ? this.id === selector.slice(1)
        : this.tagName === selector.toUpperCase();
    }
    querySelectorAll(selector) {
      const selectors = selector.split(',').map((item) => item.trim());
      return this.children.flatMap((child) => [
        ...(selectors.some((item) => child.matches(item)) ? [child] : []),
        ...child.querySelectorAll(selector),
      ]);
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }
    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    }
    removeAttribute(name) {
      this.attributes.delete(name);
      if (name === 'href') delete this.href;
    }
    addEventListener(name, handler) {
      this.listeners.set(name, handler);
    }
    dispatchEvent(event) {
      this['on' + event.type]?.(event);
      this.listeners.get(event.type)?.(event);
      if (event.bubbles) this.parentElement?.dispatchEvent(event);
      return true;
    }
    reportValidity() {
      return this.valid !== false;
    }
    focus() {}
    scrollIntoView() {
      this.scrollCount = (this.scrollCount || 0) + 1;
    }
  }
  for (const match of html.matchAll(/<([a-z][a-z0-9-]*)\b[^>]*\bid="([^"]+)"[^>]*>/gi)) {
    const element = new Element(match[1]);
    element.id = match[2];
    element.rootAttached = true;
    element.hidden = /\bhidden(?:\s|>|=)/.test(match[0]);
    element.disabled = /\bdisabled(?:\s|>|=)/.test(match[0]);
    if (element.tagName === 'BUTTON') {
      const text = html.slice(match.index + match[0].length).match(/^([^<]*)<\/button>/i)?.[1];
      if (text !== undefined)
        element.textContent = text
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'");
    }
    elements.set(element.id, element);
  }
  const get = (id) => {
    assert.ok(elements.has(id), 'Script must reference an existing DOM element: ' + id);
    return elements.get(id);
  };
  const context = vm.createContext({
    crypto: webcrypto,
    setTimeout: (callback) => {
      const id = Symbol();
      timers.set(id, callback);
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    window: { addEventListener() {} },
    document: {
      documentElement: { lang: html.match(/<html lang="([^"]+)"/)?.[1] ?? 'en' },
      getElementById: (id) => {
        const element = get(id);
        return element.isConnected ? element : null;
      },
      createElement: (tag) => new Element(tag),
      createTextNode: (text) => Object.assign(new Element('#text'), { textContent: text }),
      querySelectorAll: () => [],
    },
    URL,
    URLSearchParams,
    Event,
    location: {
      pathname,
      origin: 'http://127.0.0.1:43210',
      assign: (href) => navigatedUrls.push(href),
      hash: '#token=fixture&' + hash.replace(/^#/, ''),
      search,
    },
    history: { replaceState: (...args) => replacedUrls.push(args) },
    sessionStorage: {
      getItem: (key) => {
        if (key.startsWith('clinx-feedback-update:') && storageFailure.action === 'read')
          throw Error('Storage read unavailable');
        return storage.get(key) ?? null;
      },
      setItem: (key, value) => {
        if (key.startsWith('clinx-feedback-update:') && storageFailure.action === 'save')
          throw Error('Storage write unavailable');
        storage.set(key, String(value));
      },
      removeItem: (key) => {
        if (key.startsWith('clinx-feedback-update:') && storageFailure.action === 'clear')
          throw Error('Storage removal unavailable');
        return storage.delete(key);
      },
    },
    fetch: (path, options = {}) =>
      new Promise((resolve, reject) =>
        requests.push({
          path,
          method: options.method ?? 'GET',
          body: options.body,
          reject,
          respond(data, status = 200) {
            resolve({
              ok: status >= 200 && status < 300,
              status,
              statusText: String(status),
              json: async () => data,
            });
          },
        }),
      ),
  });
  const drafts = draftTracking ? reviewDraftDom(context, html, elements, Element, storage) : null;
  const script = html.match(/<script>([\s\S]*)<\/script>/)?.[1];
  assert.ok(script, 'Results page must include its controlled client script');
  vm.runInContext(script, context);
  return {
    get,
    elements,
    requests,
    storage,
    replacedUrls,
    navigatedUrls,
    drafts,
    run: (source) => vm.runInContext(source, context),
  };
}

const scenario = (id, entry = 'Read the declared fixture entry') => ({
  id,
  title: id === 'primary' ? 'Current consumer path' : 'Other consumer path',
  surfaces: ['web'],
  entry,
  preconditions: ['Use the isolated fixture'],
  steps: ['Inspect the changed behavior'],
  expected: ['The consumer can retry'],
  recovery: 'Stop the owned fixture',
  obligations: ['behavior'],
});
function review(overrides = {}) {
  const scenarios = [scenario('primary'), scenario('other')];
  const evidence = {
    records: [],
    issues: [],
    truncated: false,
    integrity: 'not-checked',
    localBinding: 'not-checked',
    remoteState: 'not-checked',
    instruction: 'Assertions are not acceptance',
  };
  return {
    version: 1,
    generatedAt: '2026-10-13T10:00:00.000Z',
    executed: false,
    selection: {
      work: null,
      execution: null,
      receipt: null,
      claim: 'local',
      claimSource: 'task-default',
      scenario: null,
      scenarioSource: null,
    },
    bindings: { configDigest: 'a'.repeat(64), contractDigest: 'b'.repeat(64), taskDigest: null },
    delivery: {
      version: 1,
      generatedAt: '2026-10-13T10:00:00.000Z',
      task: {
        version: 1,
        id: 'change',
        title: 'Original requirement',
        outcome: 'Make the retry path usable',
        mode: 'design',
        scope: ['Original fixture only'],
        defaultClaim: 'local',
        claims: ['local', 'consumer'],
        scenarios,
        obligations: [
          { id: 'behavior', description: 'Retry behavior', claims: ['local'], checks: ['unit'] },
        ],
      },
      taskDigest: null,
      claim: 'local',
      otherClaims: ['consumer'],
      continuity: 'available',
      changes: [],
      checkpoint: null,
      receipt: { path: null, state: 'not-selected', verdict: null, issue: null },
      obligations: [],
      evidence,
      feedback: { records: [], issues: [], truncated: false, integrity: 'not-checked' },
      next: [],
      limits: [],
    },
    requirements: [
      {
        id: 'behavior',
        description: 'Retry behavior',
        claims: ['local'],
        checks: ['unit'],
        external: null,
        scenarios: scenarios.map(({ id, title, surfaces }) => ({ id, title, surfaces })),
        selected: true,
        disposition: 'not-assessed',
        reason: 'No verification selected',
      },
    ],
    scenarios: {
      task: { id: 'change', title: 'Original requirement' },
      groups: scenarios.map((item) => ({
        scenario: item,
        linked: [],
        targetComparisons: [],
        candidates: [],
      })),
      unassigned: [],
      formerScenarios: [],
      index: evidence,
      executed: false,
      applicability: 'not-checked',
    },
    scenarioFeedback: {
      groups: scenarios.map(({ id }) => ({ scenario: id, linked: [] })),
      unassigned: [],
      formerScenarios: [],
    },
    work: null,
    execution: null,
    receiptDetails: null,
    receipts: {
      records: [
        {
          path: otherReceipt,
          runId: '44444444-4444-4444-8444-444444444444',
          claim: 'local',
          startedAt: '2026-10-13T10:00:00.000Z',
          finishedAt: '2026-10-13T10:01:00.000Z',
          checks: 1,
        },
        {
          path: receipt,
          runId: '33333333-3333-4333-8333-333333333333',
          claim: 'local',
          startedAt: '2026-10-13T09:00:00.000Z',
          finishedAt: '2026-10-13T09:01:00.000Z',
          checks: 1,
        },
      ],
      issues: [],
      truncated: false,
      inspected: 2,
      taskDigest: 'c'.repeat(64),
      applicability: 'not-checked',
    },
    issues: [],
    historicalScenario: null,
    ...overrides,
  };
}

function selectedReview({ execution = null, selectedReceipt = receipt } = {}) {
  const data = review();
  data.selection = {
    ...data.selection,
    execution,
    receipt: selectedReceipt,
    claimSource: execution ? 'execution' : 'explicit',
  };
  data.receiptDetails = {
    path: selectedReceipt,
    runId: selectedReceipt.split('/')[2],
    claim: 'local',
    receiptDigest: 'd'.repeat(64),
    taskDigest: 'c'.repeat(64),
    integrity: 'not-checked',
    applicability: 'not-checked',
    checks: [
      {
        id: 'unit',
        execution: 'completed',
        observation: 'fail',
        reason: 'Retry still failed',
        exitCode: 1,
        signal: null,
        outputTruncated: false,
        artifacts: [],
        summary: { total: 2, passed: 1, failed: 1, skipped: 0 },
      },
    ],
  };
  data.delivery.receipt = {
    path: selectedReceipt,
    state: 'evaluated',
    verdict: { decision: 'failed', applicability: 'current', reasons: [] },
    issue: null,
  };
  if (execution) {
    data.execution = {
      request: {
        taskId: 'change',
        input: { id: execution, claim: 'local' },
        runId: selectedReceipt.split('/')[2],
      },
      state: 'finished',
      error: null,
      receiptAvailable: true,
      receiptDigest: 'd'.repeat(64),
      receiptIssue: null,
      checks: data.receiptDetails.checks,
    };
  }
  return data;
}

function withObservation(data = review()) {
  const item = {
    id: observation,
    path: '.clinx/evidence/change/' + observation + '/record.json',
    recordSha256: 'e'.repeat(64),
    observation: {
      scenario: 'primary',
      obligations: ['behavior'],
      summary: 'Recorded consumer retry failed',
      outcome: 'fail',
      observedAt: '2026-10-13T09:00:00.000Z',
      target: { identity: 'fixture-web', revision: 'build-1' },
    },
  };
  data.capabilities = { allowFeedback: true, allowAttachments: true };
  data.delivery.evidence.records.push(item);
  data.scenarios.groups[0].linked.push(observation);
  data.scenarios.groups[0].targetComparisons.push({
    observationId: observation,
    state: 'incomplete',
    fields: ['identity', 'revision', 'environment', 'dataIdentity'].map((field) => ({
      field,
      state: 'missing-declaration',
    })),
  });
  return data;
}
const entry = (digest = 'e'.repeat(64)) => ({
  record: {
    id: observation,
    observation: {
      scenario: 'primary',
      obligations: ['behavior'],
      summary: 'Recorded consumer retry failed',
      outcome: 'fail',
      observedAt: '2026-10-13T09:00:00.000Z',
      target: { identity: 'fixture-web', revision: 'build-1' },
    },
  },
  recordSha256: digest,
  integrity: 'intact',
  localBinding: 'matches',
  reasons: [],
});
const params = (request) => new URL(request.path, 'http://127.0.0.1').searchParams;
const links = (c, id) => c.get(id).querySelectorAll('a');
const feedbackLinks = (c) =>
  links(c, 'scenario-observations').filter((link) => link.href?.includes('observation-digest='));
async function ready(c, data = review()) {
  assert.equal(c.requests.length, 1);
  assert.equal(c.requests[0].method, 'GET');
  c.requests[0].respond(data);
  await tick();
  assert.equal(c.get('results-error').hidden, true, c.get('results-error').textContent);
  assert.equal(c.get('results-content').hidden, false);
}

test('opening results lists real receipt-index counts without silently selecting the latest receipt', async () => {
  const c = client(resultsHtml());
  assert.equal(c.requests[0].path, base + '/api/results');
  await ready(c);
  assert.equal(c.get('receipt-choice').options.length, 3);
  assert.equal(c.get('receipt-choice').value, '');
  assert.equal(c.get('receipt-review').disabled, true);
  assert.match(c.get('receipt-choice').textContent, /local/);
  assert.equal(c.get('check-list').children.length, 0);
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(selection)')), {});
  assert.equal(c.requests.length, 1, 'Discovery must not trigger an assessment of the newest run');
});

test('result review recommends a claim-matching run without selecting it implicitly', async () => {
  const c = client(resultsHtml());
  await ready(c);
  const recommendation = c.get('receipt-recommendation');
  assert.equal(recommendation.hidden, false);
  assert.match(recommendation.textContent, /Suggested matching run/);
  assert.match(recommendation.textContent, /Review suggested run/);
  assert.equal(JSON.parse(c.run('JSON.stringify(selection)')).receipt, undefined);
  assert.equal(c.requests.length, 1, 'Showing a recommendation must remain read-only');

  recommendation.querySelector('button').onclick();
  assert.equal(c.requests.length, 2);
  assert.deepEqual(Object.fromEntries(params(c.requests[1])), {
    receipt: otherReceipt,
    claim: 'local',
  });
});

test('result review with no matching claim sends the user to explicit scope selection', async () => {
  const c = client(resultsHtml());
  const data = review();
  data.selection.claim = 'consumer';
  await ready(c, data);
  assert.equal(c.get('receipt-recommendation').hidden, false);
  assert.match(c.get('receipt-recommendation').textContent, /No run matches this scope/);
  assert.match(c.get('receipt-recommendation').textContent, /Review check plan/);
  assert.match(c.get('review-next-inline').textContent, /Choose a recorded run/);
  assert.equal(c.requests.length, 1);
});

test('scenario actions expose one primary next step and readable empty state', async () => {
  const c = client(resultsHtml());
  const data = review();
  data.capabilities = { allowHostTurns: true, allowChecks: true, allowAttachments: true };
  await ready(c, data);
  assert.equal(c.get('continue-scenario').classList.contains('primary'), true);
  assert.equal(c.get('run-scenario').classList.contains('primary'), false);
  assert.equal(c.get('observe-scenario').classList.contains('primary'), false);
  assert.equal(c.get('scenario-primary').textContent, 'Ask AI to find the target');
  assert.equal(c.get('scenario-primary').href, base + '/work#scenario=primary&focus=discover');
  assert.match(c.get('scenario-summary').textContent, /missing targets/);
  assert.equal(c.get('scenario-more-actions').open, false);
  assert.equal(c.get('scenario-empty').hidden, true);

  const empty = review();
  empty.delivery.task.scenarios = [];
  c.run('renderResults(' + JSON.stringify(empty) + ')');
  assert.equal(c.get('scenario-empty').hidden, false);
  assert.match(resultsHtml(), /id="scenario-empty"[^>]*role="status"[^>]*aria-live="polite"/);
});

test('scenario filters surface only the scenarios needing the selected follow-up', async () => {
  const c = client(resultsHtml());
  const data = review();
  data.delivery.task.scenarios[0].target = {
    identity: 'fixture-app',
    revision: 'v1',
    environment: 'local',
    dataIdentity: 'fixture-data',
  };
  await ready(c, data);
  assert.equal(c.get('scenario-list').children.length, 2);
  c.get('scenario-filter').value = 'target';
  c.get('scenario-filter').onchange();
  assert.equal(c.get('scenario-list').children.length, 1);
  assert.equal(c.get('scenario-list').children[0].dataset.scenario, 'other');
  assert.match(c.get('scenario-filter-count').textContent, /Showing 1 of 2 scenarios/);
});

test('missing targets remain discoverable when the scenario also has a recorded failure or active feedback', async () => {
  const c = client(resultsHtml());
  const data = withObservation();
  data.delivery.feedback.records.push({
    id: 'other-problem',
    recordedState: 'open',
    report: { title: 'Other scenario issue', scenario: 'other' },
  });
  await ready(c, data);
  assert.match(c.get('scenario-summary').textContent, /2 missing targets/);
  assert.match(c.get('scenario-summary').textContent, /1 with open issues/);
  assert.match(c.get('scenario-summary').textContent, /1 need review/);
  c.get('scenario-filter').value = 'target';
  c.get('scenario-filter').onchange();
  assert.deepEqual(
    c.get('scenario-list').children.map((item) => item.dataset.scenario),
    ['primary', 'other'],
  );
  assert.match(c.get('scenario-list').children[0].textContent, /Recorded failure needs review/);
  assert.match(c.get('scenario-list').children[1].textContent, /Issue needs follow-up/);
  assert.equal(c.get('scenario-primary').textContent, 'Inspect the recorded failure');
});

test('read-only scenarios without targets offer observation inspection or portable target investigation without promising writes', async () => {
  for (const outcome of [null, 'pass', 'fail']) {
    const c = client(resultsHtml());
    const data = outcome ? withObservation() : review();
    data.capabilities = {
      allowHostTurns: false,
      allowChecks: false,
      allowAttachments: false,
      allowFeedback: false,
    };
    if (outcome) data.delivery.evidence.records[0].observation.outcome = outcome;
    await ready(c, data);
    const primary = c.get('scenario-primary');
    assert.doesNotMatch(primary.textContent, /Complete|Edit|Record|Run|Fix/);
    if (!outcome) {
      assert.equal(primary.textContent, 'Prepare target investigation');
      assert.equal(primary.href, base + '/work#scenario=primary&focus=discover');
    } else {
      assert.equal(
        primary.textContent,
        outcome === 'fail' ? 'Inspect the recorded failure' : 'Inspect this observation',
      );
      assert.equal(primary.href, base + '/observations#observation=' + observation);
      assert.equal(c.requests.length, 1);
      const reading = primary.onclick({ preventDefault() {} });
      const inspected = entry();
      inspected.record.observation.outcome = outcome;
      c.requests[1].respond({ records: [inspected] });
      await reading;
      assert.match(
        c.get('scenario-observations').textContent,
        /Archive intact.*Local inputs match/,
      );
      assert.equal(feedbackLinks(c).length, 0);
    }
    assert.ok(c.requests.every((request) => request.method === 'GET'));
  }
});

test('an empty scenario filter clears only scenario selection and restores the selected work and run after reload', async () => {
  for (const run of [{ execution: operation }, { receipt, claim: 'local' }]) {
    const preserved = { work: otherOperation, ...run };
    const c = client(resultsHtml(), {
      hash: new URLSearchParams({ ...preserved, scenario: 'primary' }).toString(),
    });
    const data = selectedReview({ execution: run.execution });
    Object.assign(data.selection, preserved, { scenario: 'primary' });
    await ready(c, data);
    c.get('scenario-filter').value = 'issue';
    c.get('scenario-filter').onchange();
    assert.match(c.get('scenario-list').textContent, /No scenarios match this filter/);
    assert.equal(c.get('scenario-detail').hidden, true);
    assert.equal(c.get('scenario-missing').hidden, true);
    assert.equal(c.requests.length, 1);
    assert.deepEqual(JSON.parse(c.storage.get('clinx-results:' + base + ':fixture')), preserved);

    const reloaded = client(resultsHtml(), { storage: c.storage });
    assert.equal(
      reloaded.requests.length,
      1,
      'A valid retained selection must still request its original result',
    );
    assert.deepEqual(Object.fromEntries(params(reloaded.requests[0])), preserved);
    const refreshed = selectedReview({ execution: run.execution });
    Object.assign(refreshed.selection, preserved);
    await ready(reloaded, refreshed);
    assert.equal(reloaded.get('results-error').hidden, true);
    assert.equal(reloaded.get('results-content').hidden, false);
    assert.deepEqual(
      JSON.parse(reloaded.storage.get('clinx-results:' + base + ':fixture')),
      preserved,
    );
    assert.ok(reloaded.requests.every((request) => request.method === 'GET'));
  }
});

test('recorded-run cards reveal available history and select exact receipt facts without carrying a prior execution', async () => {
  for (const hasExecution of [false, true]) {
    const selected = {
      work: otherOperation,
      scenario: 'primary',
      ...(hasExecution ? { execution: operation } : {}),
    };
    const c = client(resultsHtml(), { hash: new URLSearchParams(selected).toString() });
    const data = hasExecution ? selectedReview({ execution: operation }) : review();
    Object.assign(data.selection, selected);
    await ready(c, data);
    assert.equal(c.get('record-selector').open, !hasExecution);
    assert.equal(c.get('receipt-empty').hidden, true);
    assert.equal(c.get('receipt-cards').children.length, 2);
    const cards = c.get('receipt-cards').children;
    assert.match(cards[1].textContent, /1 checks.*Scope: local.*Review this run/);
    assert.equal(c.requests.length, 1, 'Showing recorded runs must not select one implicitly');

    // Pick the older card to prevent index ordering from standing in for intent.
    cards[1].querySelector('button').onclick();
    assert.equal(c.requests.length, 2);
    assert.equal(c.requests[1].method, 'GET');
    assert.deepEqual(Object.fromEntries(params(c.requests[1])), {
      work: otherOperation,
      scenario: 'primary',
      receipt,
      claim: 'local',
    });
    assert.equal(c.get('results-content').hidden, true);
    const next = selectedReview();
    Object.assign(next.selection, { work: otherOperation, scenario: 'primary' });
    c.requests[1].respond(next);
    await tick();
    assert.equal(c.get('receipt-choice').value, receipt);
    assert.equal(c.get('record-selector').open, false);
    assert.ok(c.requests.every((request) => request.method === 'GET'));
  }
});

test('unavailable native execution offers context preparation while retaining the selected scenario', async () => {
  for (const allowHostTurns of [false, undefined]) {
    const c = client(resultsHtml(), { hash: 'scenario=other' });
    const data = review();
    data.selection.scenario = 'other';
    data.capabilities = { allowHostTurns };
    await ready(c, data);
    assert.equal(c.get('continue-scenario').textContent, 'Prepare AI context');
    assert.equal(c.get('continue-scenario').href, base + '/work#scenario=other&focus=verify');
    assert.match(c.get('continue-scenario').title, /Direct AI execution is unavailable/);
    assert.equal(c.requests.length, 1, 'Rendering continuation must not prepare or start a turn');
  }
});

test('observation details show recorded targets literally instead of substituting current declarations', async () => {
  const c = client(resultsHtml());
  const data = withObservation();
  data.delivery.task.scenarios[0].target = {
    identity: 'current-declared-target',
    revision: 'current-declared-version',
    environment: 'current-declared-environment',
    dataIdentity: 'current-declared-data',
  };
  data.delivery.evidence.records[0].observation.target = {
    identity: 'Observed <script>literal target</script>',
    revision: 'observed-build-2',
    environment: 'observed-environment',
  };
  await ready(c, data);
  const details = c.get('scenario-observations').querySelector('details');
  assert.equal(details.querySelector('summary').textContent, 'Observed target and version');
  assert.deepEqual(
    details.querySelectorAll('dd').map((field) => field.textContent),
    [
      'Observed <script>literal target</script>',
      'observed-build-2',
      'observed-environment',
      'Not recorded',
    ],
  );
  assert.doesNotMatch(details.textContent, /current-declared/);
  assert.equal(details.querySelector('script'), null);
  assert.equal(feedbackLinks(c).length, 0, 'Visible target metadata is not an inspected reference');
  assert.equal(
    c.requests.length,
    1,
    'Target disclosure must not implicitly inspect an observation',
  );
});

test('an execution remains the selected identity across scenario changes without persisting its derived receipt and claim', async () => {
  const c = client(resultsHtml(), { hash: 'execution=' + operation });
  assert.equal(params(c.requests[0]).get('execution'), operation);
  await ready(c, selectedReview({ execution: operation }));
  c.run("chooseScenario('other')");
  assert.equal(params(c.requests[1]).get('execution'), operation);
  assert.equal(params(c.requests[1]).get('scenario'), 'other');
  assert.equal(params(c.requests[1]).has('receipt'), false);
  assert.equal(params(c.requests[1]).has('claim'), false);
  const data = selectedReview({ execution: operation });
  data.selection.scenario = 'other';
  c.requests[1].respond(data);
  await tick();
  assert.match(c.get('scenario-title').textContent, /Other consumer/);
  assert.deepEqual(JSON.parse(c.storage.get('clinx-results:' + base + ':fixture')), {
    execution: operation,
    scenario: 'other',
  });
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('an explicitly chosen older receipt and claim survive refresh instead of following index order', async () => {
  const hash = new URLSearchParams({ receipt, claim: 'local' }).toString();
  const c = client(resultsHtml(), { hash });
  await ready(c, selectedReview());
  assert.equal(c.get('receipt-choice').value, receipt);
  c.get('results-retry').onclick();
  assert.equal(params(c.requests[1]).get('receipt'), receipt);
  assert.equal(params(c.requests[1]).get('claim'), 'local');
  assert.equal(params(c.requests[1]).has('execution'), false);
  c.requests[1].respond(selectedReview());
  await tick();
  assert.equal(c.get('receipt-choice').value, receipt);
  assert.match(c.get('check-list').textContent, /Retry still failed/);
});

test('reviewing another receipt is explicit and replaces only the execution selection', async () => {
  const c = client(resultsHtml(), {
    hash: new URLSearchParams({
      execution: operation,
      work: otherOperation,
      scenario: 'primary',
    }).toString(),
  });
  const data = selectedReview({ execution: operation });
  data.selection.work = otherOperation;
  await ready(c, data);
  c.get('receipt-choice').value = otherReceipt;
  c.get('receipt-choice').onchange();
  assert.equal(c.requests.length, 1, 'Choosing a menu item alone does not read a new result');
  c.get('receipt-review').onclick();
  const query = params(c.requests[1]);
  assert.equal(query.get('receipt'), otherReceipt);
  assert.equal(query.get('claim'), 'local');
  assert.equal(query.has('execution'), false);
  assert.equal(query.get('work'), otherOperation);
  assert.equal(query.get('scenario'), 'primary');
  c.requests[1].respond(selectedReview({ selectedReceipt: otherReceipt }));
  await tick();
});

test('duplicate or conflicting link selections do not fall back to a remembered successful result', () => {
  for (const hash of [
    'execution=' + operation + '&execution=' + otherOperation,
    new URLSearchParams({ execution: operation, receipt, claim: 'local' }).toString(),
    new URLSearchParams({ receipt }).toString(),
  ]) {
    const storage = new Map([
      [
        'clinx-results:' + base + ':fixture',
        JSON.stringify({ receipt: otherReceipt, claim: 'local' }),
      ],
    ]);
    const c = client(resultsHtml(), { hash, storage });
    assert.equal(c.requests.length, 0);
    assert.equal(c.get('results-error').hidden, false);
    assert.equal(c.get('results-content').hidden, true);
  }
});

test('unavailable selections can be cleared from the error view after invalid links or a failed server read', async () => {
  const html = resultsHtml();
  assert.ok(html.indexOf('id="reset-results-selection"') < html.indexOf('id="results-content"'));
  const storage = new Map([
    ['clinx-results:' + base + ':fixture', JSON.stringify({ receipt, claim: 'local' })],
  ]);
  const invalid = client(html, {
    hash: 'execution=' + operation + '&execution=' + otherOperation,
    storage,
  });
  assert.equal(invalid.requests.length, 0);
  assert.equal(invalid.get('results-content').hidden, true);
  assert.equal(invalid.get('reset-results-selection').hidden, false);
  invalid.get('reset-results-selection').onclick();
  assert.equal(invalid.requests[0].path, base + '/api/results');
  assert.deepEqual(JSON.parse(storage.get('clinx-results:' + base + ':fixture')), {});
  invalid.requests[0].respond(review());
  await tick();
  assert.equal(invalid.get('results-content').hidden, false);
  assert.equal(invalid.get('reset-results-selection').hidden, true);

  const failed = client(html, { hash: 'execution=' + operation });
  failed.requests[0].respond({ error: 'Selected request could not be read' }, 503);
  await tick();
  assert.equal(failed.get('results-content').hidden, true);
  assert.equal(failed.get('reset-results-selection').hidden, false);
  failed.get('reset-results-selection').onclick();
  assert.equal(failed.requests[1].path, base + '/api/results');
  failed.requests[1].respond(review());
  await tick();
  assert.equal(failed.get('results-error').hidden, true);
  assert.equal(failed.get('results-content').hidden, false);
});

test('failed and out-of-order result reads cannot restore prior checks as current results', async () => {
  const c = client(resultsHtml(), { hash: 'execution=' + operation });
  await ready(c, selectedReview({ execution: operation }));
  c.get('results-retry').onclick();
  assert.equal(c.get('results-content').hidden, true);
  assert.equal(c.get('check-list').textContent, '');
  c.get('results-retry').onclick();
  c.requests[2].respond({ error: 'Current archive is unavailable' }, 503);
  await tick();
  c.requests[1].respond(selectedReview({ execution: operation }));
  await tick();
  assert.equal(c.get('results-content').hidden, true);
  assert.equal(c.get('check-list').textContent, '');
  assert.match(c.get('results-error').textContent, /Current archive is unavailable/);
  c.get('results-retry').onclick();
  const fresh = selectedReview({ execution: operation });
  fresh.delivery.task.title = 'Fresh selected requirement';
  c.requests[3].respond(fresh);
  await tick();
  assert.equal(c.get('results-content').hidden, false);
  assert.equal(c.get('results-title').textContent, 'Fresh selected requirement');
});

test('removed historical scenarios remain separate from current scenarios and their observations', async () => {
  const c = client(resultsHtml(), { hash: 'execution=' + operation });
  const data = withObservation(selectedReview({ execution: operation }));
  const historical = '66666666-6666-4666-8666-666666666666';
  data.delivery.evidence.records.push({
    id: historical,
    observation: {
      scenario: 'removed',
      summary: 'Historical removed-path success',
      outcome: 'pass',
    },
  });
  data.scenarios.formerScenarios.push(historical);
  data.historicalScenario = {
    source: 'execution',
    id: 'removed',
    current: 'missing',
    declaration: scenario('removed'),
  };
  data.selection.scenario = 'removed';
  await ready(c, data);
  assert.equal(c.get('scenario-detail').hidden, true);
  assert.equal(c.get('scenario-missing').hidden, false);
  assert.match(c.get('scenario-history').textContent, /no longer|original/i);
  assert.match(c.get('extra-records').textContent, /Historical removed-path success/);
  c.run("chooseScenario('primary')");
  data.selection.scenario = 'primary';
  c.requests[1].respond(data);
  await tick();
  assert.equal(c.get('scenario-detail').hidden, false);
  assert.match(c.get('scenario-observations').textContent, /Recorded consumer retry failed/);
  assert.doesNotMatch(
    c.get('scenario-observations').textContent,
    /Historical removed-path success/,
  );
  assert.match(c.get('extra-records').textContent, /Historical removed-path success/);
  assert.equal(params(c.requests[1]).get('execution'), operation);
});

test('viewing a different current scenario retains the original operation scenario warning even if its declaration is unchanged', async () => {
  const c = client(resultsHtml(), { hash: 'execution=' + operation + '&scenario=other' });
  const data = selectedReview({ execution: operation });
  data.selection.scenario = 'other';
  data.historicalScenario = {
    source: 'execution',
    id: 'primary',
    current: 'same',
    declaration: scenario('primary'),
  };
  await ready(c, data);
  assert.match(c.get('scenario-title').textContent, /Other consumer/);
  assert.equal(c.get('scenario-history').hidden, false);
  assert.match(c.get('scenario-history').textContent, /Original operation scenario: primary/);
  assert.match(c.get('scenario-history').textContent, /different scenario/);
  assert.match(c.get('check-list').textContent, /Retry still failed/);
});

test('only plain HTTP(S) entries without credentials become external links', async () => {
  const c = client(resultsHtml());
  await ready(c);
  const rejected = [
    'javascript:alert(1)',
    'file:///tmp/fixture',
    '//example.test/path',
    'Read https://example.test/path',
    'https://user:password@example.test/path',
    'https://%75ser@example.test/path',
    'https://example.test/path\nscript',
    'https://example.test/path with spaces',
    'https://example.test\\@elsewhere.test/',
  ];
  for (const value of rejected) {
    assert.equal(c.run('safeEntry(' + JSON.stringify(value) + ')'), null, value);
    const data = review();
    data.delivery.task.scenarios[0].entry = value;
    c.run('renderResults(' + JSON.stringify(data) + ')');
    assert.equal(links(c, 'scenario-entry').length, 0, value);
    assert.equal(c.get('scenario-entry').textContent, value);
  }
  const data = review();
  data.delivery.task.scenarios[0].entry = 'https://example.test/preview?build=one';
  c.run('renderResults(' + JSON.stringify(data) + ')');
  const [link] = links(c, 'scenario-entry');
  assert.equal(link.href, 'https://example.test/preview?build=one');
  assert.equal(link.target, '_blank');
  assert.match(link.rel, /noopener/);
  assert.match(link.rel, /noreferrer/);
});

test('observation feedback links are created only after an explicit identity-checked read and pin returned bytes', async () => {
  const c = client(resultsHtml());
  await ready(c, withObservation());
  assert.equal(feedbackLinks(c).length, 0);
  const button = c.get('scenario-observations').querySelector('button');
  button.onclick();
  assert.equal(button.disabled, true);
  assert.equal(feedbackLinks(c).length, 0);
  assert.equal(c.requests[1].path, base + '/api/observations/' + observation);
  c.requests[1].respond({ records: [entry()] });
  await tick();
  const [link] = feedbackLinks(c);
  const hash = new URLSearchParams(new URL(link.href, 'http://127.0.0.1').hash.slice(1));
  assert.equal(hash.get('observation'), observation);
  assert.equal(hash.get('observation-digest'), 'e'.repeat(64));
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('wrong observation identity and late observation reads cannot provide feedback for the new scenario', async () => {
  const c = client(resultsHtml());
  await ready(c, withObservation());
  const button = c.get('scenario-observations').querySelector('button');
  button.onclick();
  c.requests[1].respond({ records: [{ ...entry(), record: { id: otherOperation } }] });
  await tick();
  assert.equal(feedbackLinks(c).length, 0);
  assert.match(
    c.get('scenario-observations').textContent,
    /could not be read|changed after the results snapshot/i,
  );
  assert.equal(
    c.get('scenario-observations').querySelector('button'),
    null,
    'A changed record withdraws the old card until the result snapshot is refreshed',
  );
  const next = client(resultsHtml());
  await ready(next, withObservation());
  next.get('scenario-observations').querySelector('button').onclick();
  next.run("chooseScenario('other')");
  const data = withObservation();
  data.selection.scenario = 'other';
  next.requests[2].respond(data);
  await tick();
  next.requests[1].respond({ records: [entry()] });
  await tick();
  assert.equal(feedbackLinks(next).length, 0);
  assert.doesNotMatch(
    next.get('scenario-observations').textContent,
    /Recorded consumer retry failed|Archive intact/,
  );
  assert.match(next.get('scenario-title').textContent, /Other consumer/);
});

test('an observation with the requested ID but a different recorded scenario cannot seed scenario feedback', async () => {
  const c = client(resultsHtml());
  await ready(c, withObservation());
  c.get('scenario-observations').querySelector('button').onclick();
  c.requests[1].respond({
    records: [{ ...entry(), record: { id: observation, observation: { scenario: 'other' } } }],
  });
  await tick();
  assert.equal(feedbackLinks(c).length, 0);
  assert.match(
    c.get('scenario-observations').textContent,
    /could not be read|changed after the results snapshot/i,
  );
  assert.doesNotMatch(c.get('scenario-observations').textContent, /Archive intact/);
});

test('scenario requirements keep external evidence and the assessment reason visible', async () => {
  const c = client(resultsHtml());
  const data = review();
  data.requirements[0] = {
    ...data.requirements[0],
    checks: [],
    external: 'Observe the actual consumer on the released target and record the decision',
    reason: 'No saved consumer observation is attached to this scenario',
  };
  await ready(c, data);
  assert.match(c.get('scenario-requirements').textContent, /Observe the actual consumer/);
  assert.match(c.get('scenario-requirements').textContent, /No saved consumer observation/);
  assert.match(c.get('scenario-requirements').textContent, /human|external evidence/i);
  assert.doesNotMatch(c.get('scenario-requirements').textContent, /no automated check mapping/i);
});

test('a changed observation snapshot cannot leave an old summary beside a new inspected record', async () => {
  for (const change of [
    (record) => ({ ...record, observation: { ...record.observation, summary: 'New summary' } }),
    (record) => ({ ...record, observation: { ...record.observation, outcome: 'pass' } }),
    (record) => ({
      ...record,
      observation: { ...record.observation, target: { identity: 'different-target' } },
    }),
    (record) => ({
      ...record,
      observation: { ...record.observation, obligations: ['other-condition'] },
    }),
    (record) => ({
      ...record,
      observation: { ...record.observation, observedAt: '2026-10-14T09:00:00.000Z' },
    }),
  ]) {
    const c = client(resultsHtml());
    const data = withObservation();
    await ready(c, data);
    const button = c.get('scenario-observations').querySelector('button');
    button.onclick();
    const inspected = entry();
    inspected.record = change(inspected.record);
    c.requests[1].respond({ records: [inspected] });
    await tick();
    assert.doesNotMatch(
      c.get('scenario-observations').textContent,
      /Recorded consumer retry failed/,
    );
    assert.match(
      c.get('scenario-observations').textContent,
      /changed after the results snapshot|刷新结果/i,
    );
    assert.equal(feedbackLinks(c).length, 0);
  }
});

test('an observation inspection must match the raw metadata bytes from the result index', async () => {
  for (const indexedDigest of ['e'.repeat(64), undefined, 'not-a-digest']) {
    const c = client(resultsHtml());
    const data = withObservation();
    data.delivery.evidence.records[0].recordSha256 = indexedDigest;
    await ready(c, data);
    c.get('scenario-observations').querySelector('button').onclick();
    // The semantic observation is identical; only the raw archived bytes differ.
    c.requests[1].respond({ records: [entry('f'.repeat(64))] });
    await tick();
    assert.equal(feedbackLinks(c).length, 0);
    assert.doesNotMatch(c.get('scenario-observations').textContent, /Archive intact/);
    assert.match(c.get('scenario-observations').textContent, /changed after the results snapshot/);
  }
});

test('rereading an observation removes its previous inspected state and pinned feedback link before a failure', async () => {
  const c = client(resultsHtml());
  await ready(c, withObservation());
  const button = c.get('scenario-observations').querySelector('button');
  button.onclick();
  c.requests[1].respond({ records: [entry()] });
  await tick();
  assert.equal(feedbackLinks(c).length, 1);
  button.onclick();
  assert.equal(
    feedbackLinks(c).length,
    0,
    'Old inspected feedback must not remain actionable during a fresh read',
  );
  c.requests[2].respond({ error: 'Observation archive is now unavailable' }, 503);
  await tick();
  assert.equal(feedbackLinks(c).length, 0);
  assert.doesNotMatch(c.get('scenario-observations').textContent, /Archive intact/);
  assert.match(c.get('scenario-observations').textContent, /now unavailable/);
});

test('design mode and missing target remain explicit while real selected engineering failures are readable', async () => {
  const c = client(resultsHtml(), { hash: 'execution=' + operation });
  const data = selectedReview({ execution: operation });
  data.capabilities = {
    allowFeedback: true,
    allowAttachments: true,
    allowChecks: true,
    allowHostTurns: false,
  };
  await ready(c, data);
  assert.match(c.get('results-mode').textContent, /Design review.*no implementation acceptance/i);
  assert.match(
    c.get('scenario-target').textContent,
    /target is not yet known.*engineering results remain readable/i,
  );
  assert.match(c.get('check-summary').textContent, /not met/i);
  assert.match(c.get('check-list').textContent, /Retry still failed.*exit 1/);
  assert.deepEqual(
    JSON.parse(new URLSearchParams(c.get('run-checks').href.split('#')[1]).get('verification')),
    { receipt, claim: 'local', digest: data.receiptDetails.receiptDigest },
  );
  const scenarioCheck = new URLSearchParams(c.get('run-scenario').href.split('#')[1]);
  assert.equal(scenarioCheck.get('scenario'), 'primary');
  assert.deepEqual(JSON.parse(scenarioCheck.get('verification')), {
    receipt,
    claim: 'local',
    digest: data.receiptDetails.receiptDigest,
  });
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('read-only results do not advertise check execution or feedback writes', async () => {
  const c = client(resultsHtml(), { hash: 'execution=' + operation });
  const data = selectedReview({ execution: operation });
  data.capabilities = {
    allowFeedback: false,
    allowAttachments: false,
    allowChecks: false,
    allowHostTurns: false,
  };
  await ready(c, data);
  assert.equal(c.get('run-checks').textContent, 'View check plan');
  assert.deepEqual(
    JSON.parse(new URLSearchParams(c.get('run-checks').href.split('#')[1]).get('verification')),
    { receipt, claim: 'local', digest: data.receiptDetails.receiptDigest },
  );
  assert.equal(c.get('run-scenario').textContent, 'View check plan');
  const scenarioCheck = new URLSearchParams(c.get('run-scenario').href.split('#')[1]);
  assert.equal(scenarioCheck.get('scenario'), 'primary');
  assert.deepEqual(JSON.parse(scenarioCheck.get('verification')), {
    receipt,
    claim: 'local',
    digest: data.receiptDetails.receiptDigest,
  });
  assert.doesNotMatch(
    c.get('check-list').textContent,
    /Report a problem with this check|反馈此检查的问题/,
  );
});

test('read-only results explain that check execution is disabled when no receipt is selected', async () => {
  const c = client(resultsHtml());
  const data = review();
  data.capabilities = {
    allowFeedback: false,
    allowAttachments: false,
    allowChecks: false,
    allowHostTurns: false,
  };
  await ready(c, data);
  assert.match(c.get('check-summary').textContent, /disabled|未启用|read-only|只读/i);
  assert.equal(c.get('run-checks').href, base + '/execution#claim=local');
});

test('a failed AI output panel does not hide selected checks and read-only capabilities do not offer feedback writes', async () => {
  const c = client(resultsHtml(), { hash: 'work=' + otherOperation + '&execution=' + operation });
  const data = withObservation(selectedReview({ execution: operation }));
  data.selection.work = otherOperation;
  data.issues = [{ scope: 'work', message: 'AI operation archive is unavailable' }];
  data.capabilities = { allowFeedback: false, allowAttachments: false };
  await ready(c, data);
  assert.equal(c.get('work-panel').hidden, false);
  assert.match(c.get('work-progress').textContent, /could not be read/i);
  assert.match(c.get('check-list').textContent, /Retry still failed/);
  assert.equal(c.get('report-scenario').hidden, true);
  assert.equal(c.get('observe-scenario').hidden, true);
  const button = c.get('scenario-observations').querySelector('button');
  button.onclick();
  c.requests[1].respond({ records: [entry()] });
  await tick();
  assert.equal(feedbackLinks(c).length, 0);
  assert.equal(
    links(c, 'scenario-observations').filter((link) => link.href?.includes('/observations#'))
      .length,
    1,
  );
});

test('result brief leads with the intended outcome and opens the run selector without selecting history', async () => {
  const c = client(resultsHtml());
  await ready(c);
  assert.equal(c.get('review-outcome').textContent, 'Make the retry path usable');
  assert.match(c.get('review-check-state').textContent, /Choose a run/);
  assert.match(c.get('review-coverage').textContent, /1 declared conditions to review/);
  assert.equal(c.get('review-next').hidden, true);
  assert.equal(c.get('review-next-inline').textContent, 'Choose a recorded run');
  c.get('record-selector').open = false;
  let prevented = false;
  c.get('review-next-inline').onclick({
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.equal(c.get('record-selector').open, true);
  assert.equal(c.requests.length, 1);
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(selection)')), {});
});

test('a supported local result exposes uncovered conditions even when no business scenario exists', async () => {
  const c = client(resultsHtml(), { hash: 'receipt=' + receipt + '&claim=local' });
  const data = selectedReview();
  data.delivery.task.scenarios = [];
  data.delivery.receipt.verdict.decision = 'supported';
  data.requirements[0].disposition = 'satisfied';
  data.requirements.push({
    id: 'actual-consumer',
    description: 'Actual consumer can retry',
    claims: ['consumer'],
    checks: [],
    external: 'Check the deployed consumer',
    scenarios: [],
    selected: false,
    disposition: 'not-assessed',
    reason: 'Outside this claim',
  });
  await ready(c, data);
  assert.match(c.get('review-coverage').textContent, /1 supported.*0 still to review/);
  assert.match(c.get('review-coverage-note').textContent, /1 outside this scope/);
  assert.match(
    c.get('review-condition-list').children[0].textContent,
    /^Actual consumer can retry/,
  );
  assert.equal(data.requirements[0].id, 'behavior', 'Presentation must not reorder the snapshot');
  assert.match(
    c.get('review-condition-list').textContent,
    /Actual consumer can retry.*Outside the selected scope.*consumer.*Check the deployed consumer/,
  );
  assert.equal(c.get('review-next').hidden, true);
  assert.equal(c.get('review-next-inline').textContent, 'See uncovered conditions');
  c.get('review-next-inline').onclick({ preventDefault() {} });
  assert.equal(c.get('review-conditions').open, true);
  assert.equal(c.requests.length, 1);
  assert.doesNotMatch(c.get('review-next-title').textContent, /complete|accepted/i);
});

test('stale or unknown applicability cannot count historical condition support as current and preserves the selected scenario for rechecking', async () => {
  for (const applicability of ['stale', 'unknown']) {
    const c = client(resultsHtml(), {
      hash: 'receipt=' + receipt + '&claim=local&scenario=primary',
    });
    const data = selectedReview();
    data.selection.scenario = 'primary';
    data.delivery.receipt.verdict = { decision: 'supported', applicability, reasons: [] };
    data.requirements[0].disposition = 'satisfied';
    data.requirements[0].reason = 'Previously supported';
    await ready(c, data);
    assert.match(c.get('review-coverage').textContent, /1 declared conditions to review/);
    assert.match(c.get('review-condition-list').textContent, /Not assessed in this selection/);
    const recheck = new URLSearchParams(c.get('review-next').href.split('#')[1]);
    assert.equal(recheck.get('scenario'), 'primary');
    assert.deepEqual(JSON.parse(recheck.get('verification')), {
      receipt,
      claim: 'local',
      digest: data.receiptDetails.receiptDigest,
    });
    assert.equal(c.requests.length, 1);
  }
});

test('recheck link keeps an explicitly verified AI work identity with the current plan', async () => {
  const c = client(resultsHtml(), { hash: 'work=' + otherOperation });
  const data = selectedReview();
  data.selection.work = otherOperation;
  data.workSelection = { id: otherOperation, digest: 'e'.repeat(64) };
  await ready(c, data);
  const params = new URLSearchParams(c.get('run-checks').href.split('#')[1]);
  assert.deepEqual(JSON.parse(params.get('work')), data.workSelection);
  assert.deepEqual(JSON.parse(params.get('verification')), {
    receipt,
    claim: 'local',
    digest: data.receiptDetails.receiptDigest,
  });
  const scenarioParams = new URLSearchParams(c.get('run-scenario').href.split('#')[1]);
  assert.equal(scenarioParams.get('scenario'), 'primary');
  assert.deepEqual(JSON.parse(scenarioParams.get('work')), data.workSelection);
  assert.deepEqual(
    JSON.parse(scenarioParams.get('verification')),
    JSON.parse(params.get('verification')),
  );
  assert.equal(c.requests.length, 1);
});

test('an unfinished or unknown check opens the same operation without mixed plan inputs or a new run', async () => {
  for (const state of ['starting', 'running', 'finishing', 'cancelling', 'unknown']) {
    const c = client(resultsHtml(), {
      hash: 'work=' + otherOperation + '&execution=' + operation + '&scenario=primary',
    });
    const data = selectedReview({ execution: operation });
    data.selection.work = otherOperation;
    data.selection.scenario = 'primary';
    data.workSelection = { id: otherOperation, digest: 'e'.repeat(64) };
    data.execution.state = state;
    data.receiptDetails = null;
    data.delivery.receipt = { path: null, state: 'unselected', verdict: null, issue: null };
    await ready(c, data);
    const link = new URLSearchParams(c.get('review-next').href.split('#')[1]);
    assert.equal(link.get('operation'), operation);
    assert.equal(link.has('claim'), false);
    assert.equal(link.has('scenario'), false);
    assert.equal(link.has('work'), false);
    assert.equal(link.has('verification'), false);
    assert.equal(
      c.get('review-next').textContent,
      state === 'unknown' ? 'Inspect execution record' : 'View current check',
    );
    assert.equal(c.requests.length, 1);
  }
});

test('scenario checks keep the displayed scope while unreadable selected AI work is inspected without an invented continuation', async () => {
  for (const workSelection of [null, { id: operation, digest: 'e'.repeat(64) }]) {
    const c = client(resultsHtml(), { hash: 'work=' + otherOperation + '&scenario=other' });
    const data = selectedReview();
    data.selection.work = otherOperation;
    data.selection.scenario = 'other';
    data.workSelection = workSelection;
    await ready(c, data);
    const check = new URLSearchParams(c.get('run-scenario').href.split('#')[1]);
    const work = new URLSearchParams(c.get('continue-scenario').href.split('#')[1]);
    assert.equal(check.get('scenario'), 'other');
    assert.deepEqual(JSON.parse(check.get('verification')), {
      receipt,
      claim: 'local',
      digest: 'd'.repeat(64),
    });
    assert.equal(check.has('work'), false);
    assert.equal(work.get('operation'), otherOperation);
    for (const key of ['scenario', 'verification', 'work', 'previous', 'session'])
      assert.equal(work.has(key), false);
    assert.equal(c.get('continue-scenario').textContent, 'Inspect original work');
    assert.equal(c.requests.length, 1);
  }
});

test('the scenario repair action names its exact feedback and prepares build context without starting work', async () => {
  for (const allowHostTurns of [false, true]) {
    const c = client(resultsHtml());
    const data = selectedReview();
    data.capabilities = { allowHostTurns, allowChecks: true };
    const history = feedbackHistory({ id: 'retry-problem' });
    indexedFeedback(data, feedbackHistory({ id: 'other-problem', scenario: 'other' }), history);
    await ready(c, data);
    const pending = c.get('scenario-primary').onclick({ preventDefault() {} });
    assert.equal(c.requests.at(-1).path, base + '/api/feedback/' + history.id);
    c.requests.at(-1).respond(history);
    await pending;
    const primary = new URLSearchParams(c.run('location.href').split('#')[1]);
    assert.equal(primary.get('feedback'), 'retry-problem');
    assert.equal(primary.get('scenario'), 'primary');
    assert.equal(primary.get('focus'), 'build');
    assert.equal(primary.has('previous'), false);
    assert.deepEqual(JSON.parse(primary.get('verification')), {
      receipt,
      claim: 'local',
      digest: 'd'.repeat(64),
    });
    assert.equal(c.requests.length, 2);
    assert.deepEqual(JSON.parse(primary.get('feedbackSelection')), {
      sequence: 2,
      digest: history.latestEventSha256,
    });
    assert.ok(c.requests.every((r) => r.method === 'GET'));
  }
});

test('a recorded consumer failure remains a review need and its primary action explicitly inspects the original observation', async () => {
  const c = client(resultsHtml());
  const data = withObservation();
  data.delivery.task.scenarios[0].target = {
    identity: 'fixture-web',
    revision: 'build-1',
    environment: 'local',
    dataIdentity: 'fixture',
  };
  data.capabilities.allowChecks = true;
  data.scenarios.index.truncated = true;
  await ready(c, data);
  const choice = c.get('scenario-list').children[0];
  assert.notEqual(choice.dataset.status, 'observed');
  assert.match(choice.textContent, /Recorded failure needs review/);
  assert.equal(c.get('scenario-primary').textContent, 'Inspect the recorded failure');
  assert.match(c.get('scenario-observations').textContent, /Observation history is incomplete/);
  assert.equal(c.get('scenario-primary').href, base + '/observations#observation=' + observation);
  assert.equal(c.requests.length, 1, 'Rendering a review need must not inspect or accept evidence');
  const opening = c.get('scenario-primary').onclick({ preventDefault() {} });
  assert.equal(c.requests.length, 2);
  assert.equal(c.requests[1].path, base + '/api/observations/' + observation);
  assert.equal(c.requests[1].method, 'GET');
  c.requests[1].respond({ records: [entry()] });
  await opening;
  assert.match(c.get('scenario-observations').textContent, /Archive intact.*Local inputs match/);
  assert.equal(feedbackLinks(c).length, 1);
  assert.match(
    choice.textContent,
    /Recorded failure needs review/,
    'Inspection must not promote historical assertions to acceptance',
  );
});

test('a passing observation against a different target leads to inspection rather than a green recorded state', async () => {
  const c = client(resultsHtml());
  const data = withObservation();
  data.delivery.task.scenarios[0].target = {
    identity: 'fixture-web',
    revision: 'build-2',
    environment: 'local',
    dataIdentity: 'fixture',
  };
  data.delivery.evidence.records[0].observation.outcome = 'pass';
  data.scenarios.groups[0].targetComparisons[0].state = 'different-recorded-values';
  await ready(c, data);
  assert.notEqual(c.get('scenario-list').children[0].dataset.status, 'observed');
  assert.match(c.get('scenario-list').children[0].textContent, /Target records differ/);
  assert.equal(c.get('scenario-primary').textContent, 'Inspect this observation');
  assert.equal(c.requests.length, 1);
  const opening = c.get('scenario-primary').onclick({ preventDefault() {} });
  c.requests[1].respond({ error: 'Archive unavailable' }, 503);
  await opening;
  assert.equal(feedbackLinks(c).length, 0);
  assert.match(c.get('scenario-observations').textContent, /Archive unavailable/);
});

test('complete passing metadata still leads to explicit observation inspection before another engineering check', async () => {
  const c = client(resultsHtml());
  const data = withObservation();
  const target = {
    identity: 'fixture-web',
    revision: 'build-1',
    environment: 'local',
    dataIdentity: 'fixture',
  };
  data.delivery.task.scenarios[0].target = target;
  data.delivery.evidence.records[0].observation.target = target;
  data.delivery.evidence.records[0].observation.outcome = 'pass';
  data.scenarios.groups[0].targetComparisons[0] = {
    observationId: observation,
    state: 'same-recorded-values',
    fields: Object.keys(target).map((field) => ({ field, state: 'same' })),
  };
  data.capabilities.allowChecks = true;
  await ready(c, data);
  assert.equal(c.get('scenario-list').children[0].dataset.status, 'observed');
  assert.match(c.get('scenario-list').children[0].textContent, /still needs review/);
  assert.equal(c.get('scenario-primary').textContent, 'Inspect this observation');
  assert.equal(c.requests.length, 1);
  const opening = c.get('scenario-primary').onclick({ preventDefault() {} });
  const inspected = entry();
  inspected.record.observation = { ...data.delivery.evidence.records[0].observation };
  c.requests[1].respond({ records: [inspected] });
  await opening;
  assert.match(c.get('scenario-observations').textContent, /Archive intact.*Local inputs match/);
  assert.equal(c.requests.length, 2);
  assert.ok(c.requests.every((r) => r.method === 'GET'));
});

test('unassigned active feedback is visible before scenario details and incomplete indexes never imply no outstanding work', async () => {
  for (const incomplete of [false, true]) {
    const c = client(resultsHtml());
    const data = review();
    data.delivery.feedback.records = [
      {
        id: 'consumer-failure',
        recordedState: 'awaiting-verification',
        report: { title: '<script>Consumer failure</script>' },
      },
      { id: 'old-closed', recordedState: 'resolved', report: { title: 'Closed report' } },
    ];
    data.delivery.feedback.truncated = incomplete;
    await ready(c, data);
    assert.match(c.get('review-feedback-count').textContent, /^1 recorded issues/);
    assert.match(
      c.get('review-feedback-list').textContent,
      /<script>Consumer failure<\/script>.*Awaiting verification.*Not assigned to a scenario/,
    );
    assert.doesNotMatch(c.get('review-feedback-list').textContent, /Closed report/);
    assert.equal(c.get('review-next').href, base + '/#feedback=consumer-failure');
    if (incomplete) assert.match(c.get('review-feedback-note').textContent, /incomplete/);
    assert.ok(c.requests.every((r) => r.method === 'GET'));
  }
  const c = client(resultsHtml());
  const data = review();
  data.delivery.feedback.issues.push({ path: 'feedback-record', error: 'Unreadable fixture' });
  await ready(c, data);
  assert.match(c.get('review-feedback-count').textContent, /in this index/);
  assert.equal(c.get('review-next').hidden, true);
  assert.equal(c.get('review-next-inline').textContent, 'Inspect index details');
  c.get('review-next-inline').onclick({ preventDefault() {} });
  assert.equal(c.get('other-records').open, true);
});

test('saved code review refreshes the result summary and marks a failed refresh explicitly', async () => {
  const c = client(resultsHtml());
  await ready(c, review());
  const refreshing = c.run('codeReviewAfterSave()');
  const updated = review();
  updated.delivery.feedback.records = [
    { id: 'code-review', recordedState: 'open', report: { title: 'Preserve ordering' } },
  ];
  c.requests.at(-1).respond(updated);
  await refreshing;
  assert.match(c.get('review-feedback-count').textContent, /^1 recorded issues/);
  assert.equal(c.get('review-next').href, base + '/#feedback=code-review');
  const failed = c.run('codeReviewAfterSave()');
  const rejected = assert.rejects(failed, /refresh failed/);
  c.requests.at(-1).reject(new Error('refresh failed'));
  await rejected;
  assert.match(c.get('review-feedback-count').textContent, /refresh summary/);
  assert.match(c.get('review-feedback-note').textContent, /no longer current/);
  assert.equal(c.get('review-feedback-list').children.length, 0);
  assert.ok(c.requests.every((r) => r.method === 'GET'));
});

test('result guidance keeps unknown AI work separate from a readable check failure', async () => {
  const c = client(resultsHtml(), { hash: 'work=' + otherOperation + '&execution=' + operation });
  const data = selectedReview({ execution: operation });
  data.selection.work = otherOperation;
  await ready(c, data);
  assert.equal(c.get('review-next').href, base + '/agent#operation=' + otherOperation);
  assert.match(c.get('review-check-state').textContent, /not met/);
  assert.match(c.get('check-list').textContent, /Retry still failed/);
  assert.equal(c.requests.length, 1);
});

test('failure guidance carries the reviewed run into AI work and keeps scenario feedback reachable', async () => {
  const c = client(resultsHtml(), { hash: 'execution=' + operation });
  const data = selectedReview({ execution: operation });
  data.capabilities = { allowHostTurns: true };
  data.selection.scenario = 'primary';
  const history = feedbackHistory({ id: 'handled-report', state: 'resolved' });
  indexedFeedback(data, history);
  await ready(c, data);
  assert.equal(c.get('review-next').hidden, false);
  const repair = new URL(c.get('review-next').href, 'http://localhost');
  assert.equal(repair.pathname, base + '/work');
  const query = new URLSearchParams(repair.hash.slice(1));
  assert.equal(query.get('focus'), 'build');
  assert.equal(query.get('scenario'), 'primary');
  assert.deepEqual(JSON.parse(query.get('verification')), {
    receipt,
    claim: 'local',
    digest: 'd'.repeat(64),
  });
  const scenarioWork = new URLSearchParams(c.get('continue-scenario').href.split('#')[1]);
  assert.equal(scenarioWork.get('scenario'), 'primary');
  assert.equal(scenarioWork.get('focus'), 'verify');
  assert.deepEqual(JSON.parse(scenarioWork.get('verification')), {
    receipt,
    claim: 'local',
    digest: data.receiptDetails.receiptDigest,
  });
  const feedbackWork = links(c, 'scenario-feedback').find((a) =>
    /Continue from this feedback/.test(a.textContent),
  );
  const continuing = feedbackWork.onclick({ preventDefault() {} });
  c.requests.at(-1).respond(history);
  await continuing;
  const feedbackQuery = new URLSearchParams(c.run('location.href').split('#')[1]);
  assert.equal(feedbackQuery.get('feedback'), 'handled-report');
  assert.equal(feedbackQuery.get('scenario'), 'primary');
  assert.equal(feedbackQuery.get('focus'), 'verify');
  assert.equal(feedbackQuery.has('previous'), false);
  assert.deepEqual(
    JSON.parse(feedbackQuery.get('verification')),
    JSON.parse(scenarioWork.get('verification')),
  );
  assert.equal(c.requests.length, 2);
});

test('scenario feedback and inspected feedback use the same work stage for open and handled reports', async () => {
  for (const state of ['open', 'investigating', 'awaiting-verification', 'resolved', 'dismissed']) {
    const history = feedbackHistory({ state }),
      data = indexedFeedback(selectedReview(), history);
    data.capabilities = { allowHostTurns: true };
    const c = client(resultsHtml());
    await ready(c, data);
    const route = links(c, 'scenario-feedback').find((a) =>
      /Continue from this feedback/.test(a.textContent),
    );
    const continuing = route.onclick({ preventDefault() {} });
    c.requests.at(-1).respond(history);
    await continuing;
    const scenarioQuery = new URLSearchParams(c.run('location.href').split('#')[1]);
    const expected = ['open', 'investigating'].includes(state) ? 'build' : 'verify';
    assert.equal(scenarioQuery.get('focus'), expected, state);
    assert.equal(scenarioQuery.get('feedback'), history.id);
    const action = await inspectFeedback(
      c,
      history,
      links(c, 'scenario-feedback').find((a) => a.href === base + '/#feedback=' + history.id),
    );
    const detailQuery = new URLSearchParams(action.href.split('#')[1]);
    assert.equal(detailQuery.get('focus'), scenarioQuery.get('focus'), state);
    assert.equal(detailQuery.get('scenario'), 'primary');
    assert.equal(detailQuery.get('verification'), scenarioQuery.get('verification'));
    assert.equal(updateWrites(c).length, 0);
  }
});

test('an unavailable receipt can be reread in place and a failed read hides the previous brief', async () => {
  const c = client(resultsHtml(), { hash: 'receipt=' + receipt + '&claim=local' });
  const data = selectedReview();
  data.receiptDetails = null;
  data.delivery.receipt = {
    path: receipt,
    state: 'unreadable',
    verdict: null,
    issue: 'Receipt unavailable',
  };
  await ready(c, data);
  assert.equal(c.get('review-next-inline').textContent, 'Read results again');
  const next = c.get('review-next-inline').onclick({ preventDefault() {} });
  assert.equal(c.get('results-content').hidden, true);
  assert.equal(c.requests.length, 2);
  c.requests[1].respond({ error: 'Task changed while reading' }, 409);
  await next;
  await tick();
  assert.equal(c.get('results-content').hidden, true);
  assert.match(c.get('results-error').textContent, /Task changed/);
  assert.ok(c.requests.every((r) => r.method === 'GET'));
});

test('only a held live connection promotes pending AI input above result review', async () => {
  for (const connected of [true, false]) {
    const c = client(resultsHtml(), { hash: 'work=' + otherOperation + '&execution=' + operation });
    const data = selectedReview({ execution: operation });
    data.selection.work = otherOperation;
    data.work = {
      request: { input: { id: otherOperation }, createdAt: data.generatedAt, cwd: '/fixture' },
      connected,
      state: 'completed',
      pending: [{ key: 'request-1' }],
      output: null,
      outputIssue: null,
      outputSource: 'unavailable',
    };
    await ready(c, data);
    assert.equal(c.get('review-next').hidden, false);
    assert.equal(c.get('review-next-inline').hidden, true);
    if (connected)
      assert.equal(c.get('review-next').href, base + '/agent#operation=' + otherOperation);
    else {
      assert.equal(c.get('review-next').textContent, 'Inspect original work');
      assert.equal(c.get('review-next').href, base + '/agent#operation=' + otherOperation);
    }
    assert.equal(c.requests.length, 1);
  }
});

test('explicit recheck result shows original outcomes and carries pinned runs into detailed comparison', async () => {
  const c = client(resultsHtml(), { hash: 'execution=' + operation }),
    data = selectedReview({ execution: operation });
  const original = {
    ...data.receiptDetails,
    path: otherReceipt,
    receiptDigest: 'a'.repeat(64),
    basis: undefined,
    checks: [{ ...data.receiptDetails.checks[0], observation: 'fail' }],
  };
  data.receiptDetails.checks[0].observation = 'pass';
  data.recheck = {
    selection: { receipt: otherReceipt, claim: 'local', digest: original.receiptDigest },
    original: {
      selection: { receipt: otherReceipt, claim: 'local', digest: original.receiptDigest },
      recorded: original,
    },
    issue: null,
  };
  await ready(c, data);
  assert.equal(c.get('recheck-results').hidden, false);
  assert.match(c.get('recheck-checks').textContent, /Recorded failure.*Recorded pass/);
  const link = c.get('recheck-checks').children[0].children.find((n) => n.tagName === 'A');
  const query = new URLSearchParams(link.href.split('#')[1]);
  assert.equal(JSON.parse(query.get('left')).receipt, otherReceipt);
  assert.equal(JSON.parse(query.get('right')).receipt, receipt);
  assert.equal(query.get('check'), data.receiptDetails.checks[0].id);
  assert.equal(c.requests.length, 1);
  let prevented = false;
  const switching = c.get('recheck-original').onclick({
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.equal(c.get('results-content').hidden, true);
  assert.equal(c.requests.length, 2);
  const originalQuery = new URL(c.requests[1].path, 'http://localhost').searchParams;
  assert.equal(originalQuery.get('receipt'), otherReceipt);
  assert.equal(originalQuery.get('claim'), 'local');
  assert.equal(originalQuery.has('execution'), false);
  assert.equal(originalQuery.has('work'), false);
  c.requests[1].respond(selectedReview({ selectedReceipt: otherReceipt }));
  await switching;
  assert.equal(c.get('results-content').hidden, false);
  assert.equal(c.get('recheck-results').hidden, true);
  assert.equal(c.requests[1].method, 'GET');
});

test('opening the original recheck retains selected work and scenario without attaching the newer execution or losing a review draft', async () => {
  const c = client(resultsHtml(), {
    hash: 'work=' + otherOperation + '&execution=' + operation + '&scenario=primary',
  });
  const data = selectedReview({ execution: operation });
  data.selection.work = otherOperation;
  data.selection.scenario = 'primary';
  const original = { receipt: otherReceipt, claim: 'local', digest: 'a'.repeat(64) };
  data.recheck = {
    selection: original,
    original: {
      selection: original,
      recorded: { ...data.receiptDetails, path: otherReceipt, receiptDigest: original.digest },
    },
    issue: null,
  };
  await ready(c, data);
  const draft = {
    version: 1,
    id: '66666666-6666-4666-8666-666666666666',
    selection: {
      operation: otherOperation,
      outputDigest: 'f'.repeat(64),
      itemId: 'review-file',
      changeIndex: 0,
    },
    observedTaskDigest: 'c'.repeat(64),
    reportedAt: '2026-10-13T10:00:00Z',
    reporter: 'Fixture reviewer',
    actual: 'Unsaved review text',
    expected: 'Keep the selected file context',
    pending: true,
    saved: false,
  };
  c.run('codeReviewDraft=' + JSON.stringify(draft));
  const href = new URLSearchParams(c.get('recheck-original').href.split('#')[1]);
  assert.equal(href.get('work'), otherOperation);
  assert.equal(href.get('scenario'), 'primary');
  assert.equal(href.has('execution'), false);
  const switching = c.get('recheck-original').onclick({ preventDefault() {} });
  const query = new URL(c.requests[1].path, 'http://localhost').searchParams;
  assert.equal(query.get('work'), otherOperation);
  assert.equal(query.get('scenario'), 'primary');
  assert.equal(query.get('receipt'), otherReceipt);
  assert.equal(query.get('claim'), 'local');
  assert.equal(query.has('execution'), false);
  assert.ok([...c.storage.values()].includes(JSON.stringify(draft)));
  const older = selectedReview({ selectedReceipt: otherReceipt });
  older.selection.work = otherOperation;
  older.selection.scenario = 'primary';
  c.requests[1].respond(older);
  await switching;
  assert.ok([...c.storage.values()].includes(JSON.stringify(draft)));
  assert.equal(c.requests.length, 2);
  assert.ok(c.requests.every((r) => r.method === 'GET'));
});

test('linked work checks need no extra initial selection and a reviewed older attempt can return to the latest linkage', async () => {
  const c = client(resultsHtml(), { hash: 'work=' + otherOperation });
  const older = '77777777-7777-4777-8777-777777777777';
  const data = selectedReview({ execution: operation });
  data.selection.work = otherOperation;
  data.selection.claimSource = 'work';
  data.workChecks = {
    automatic: true,
    selected: operation,
    issue: null,
    records: [
      { id: operation, claim: 'local', state: 'finished', createdAt: '2026-10-17T10:00:00Z' },
      { id: older, claim: '<literal>', state: 'unknown', createdAt: '2026-10-17T09:00:00Z' },
    ],
  };
  await ready(c, data);
  assert.match(c.get('work-check-notice').textContent, /latest explicitly linked/);
  assert.match(c.get('work-check-attempts').textContent, /<literal>/);
  assert.equal(c.get('work-check-follow').hidden, true);
  assert.equal(c.requests.length, 1);
  const saved = [...c.storage.entries()].find(([key]) => key.startsWith('clinx-results:'));
  assert.deepEqual(JSON.parse(saved[1]), { work: otherOperation });
  c.get('work-check-attempts').children[1].children[1].onclick();
  assert.match(c.requests[1].path, new RegExp('execution=' + older));
  assert.doesNotMatch(c.requests[1].path, /receipt=|claim=/);
  const explicit = selectedReview({ execution: older });
  explicit.selection.work = otherOperation;
  explicit.workChecks = { ...data.workChecks, automatic: false, selected: older };
  c.requests[1].respond(explicit);
  await tick();
  assert.equal(c.get('work-check-follow').hidden, false);
  c.get('work-check-follow').onclick();
  assert.match(c.requests[2].path, new RegExp('work=' + otherOperation));
  assert.doesNotMatch(c.requests[2].path, /execution=|receipt=|claim=/);
  c.requests[2].respond({ error: 'Associated history changed' }, 409);
  await tick();
  assert.equal(c.get('results-content').hidden, true);
});

function selectedCompletedWork(data) {
  data.selection.work = otherOperation;
  data.workSelection = { id: otherOperation, digest: 'e'.repeat(64) };
  data.work = {
    request: {
      input: { id: otherOperation, session: operation, source: 'fixture', focus: 'design' },
      createdAt: '2026-10-18T10:00:00.000Z',
      cwd: '/original-fixture',
      checkout: { state: 'unavailable' },
    },
    result: { id: otherOperation, state: 'completed' },
    state: 'completed',
    connected: false,
    pending: [],
    continuationBasis: { id: otherOperation, digest: 'f'.repeat(64) },
    continuationIssue: null,
    outputIssue: null,
    previousOperation: null,
    output: null,
  };
  return data;
}

test('results preserve the explicit work item through repair without narrowing the engineering claim', async () => {
  const c = client(resultsHtml(), { hash: 'work=' + otherOperation + '&scenario=primary' });
  const data = selectedCompletedWork(selectedReview());
  data.selection.scenario = 'primary';
  data.selectedWorkItem = {
    selection: { id: 'interaction', declarationDigest: 'a'.repeat(64) },
    context: { item: { title: '<Original interaction>' } },
    source: 'work',
    issue: null,
  };
  data.capabilities = { allowHostTurns: true, allowChecks: true };
  await ready(c, data);
  assert.equal(c.get('result-work-item').hidden, false);
  assert.equal(
    c.get('result-work-item-title').textContent,
    'Associated work: <Original interaction>',
  );
  assert.match(c.get('result-work-item-note').textContent, /full declared scope/);
  const query = new URLSearchParams(c.get('continue-scenario').href.split('#')[1]);
  assert.equal(query.get('workItem'), 'interaction');
  assert.equal(query.get('workItemDigest'), 'a'.repeat(64));
  assert.deepEqual(JSON.parse(query.get('previous')), data.work.continuationBasis);
  const check = new URLSearchParams(c.get('run-checks').href.split('#')[1]);
  assert.deepEqual(JSON.parse(check.get('work')), data.workSelection);
  assert.equal(check.has('workItem'), false);
  assert.equal(c.requests.length, 1);
});

test('review repair carries the selected original work basis and explicit new context, distinct from its check association', async () => {
  const c = client(resultsHtml(), { hash: 'work=' + otherOperation + '&scenario=primary' });
  const data = selectedCompletedWork(selectedReview());
  data.selection.scenario = 'primary';
  data.capabilities = { allowHostTurns: true, allowChecks: true };
  data.delivery.receipt.verdict.decision = 'failed';
  data.receiptDetails.checks[0].observation = 'fail';
  const history = feedbackHistory({ id: 'retry-problem', state: 'open' });
  indexedFeedback(data, history);
  await ready(c, data);
  const continuing = c.get('scenario-primary').onclick({ preventDefault() {} });
  c.requests.at(-1).respond(history);
  await continuing;
  for (const element of [
    c.get('continue-scenario'),
    { href: c.run('location.href') },
    ...c.get('check-summary').querySelectorAll('a'),
  ]) {
    const query = new URLSearchParams(element.href.split('#')[1]);
    assert.deepEqual(JSON.parse(query.get('previous')), data.work.continuationBasis);
    assert.notEqual(JSON.parse(query.get('previous')).digest, data.workSelection.digest);
    assert.equal(query.get('scenario'), 'primary');
    assert.deepEqual(JSON.parse(query.get('verification')), {
      receipt,
      claim: 'local',
      digest: 'd'.repeat(64),
    });
    for (const key of ['session', 'source', 'work', 'operation'])
      assert.equal(query.has(key), false);
  }
  const primary = new URLSearchParams(c.run('location.href').split('#')[1]);
  assert.equal(primary.get('focus'), 'build');
  assert.equal(primary.get('feedback'), 'retry-problem');
  const check = new URLSearchParams(c.get('run-scenario').href.split('#')[1]);
  assert.deepEqual(JSON.parse(check.get('work')), data.workSelection);
  assert.equal(c.get('continue-scenario').textContent, 'Continue original AI work');
  assert.deepEqual(
    c.requests.map((r) => r.method),
    ['GET', 'GET'],
  );
});

test('unknown, live, mismatched or incomplete original work never silently creates a separate repair', async () => {
  for (const change of [
    (data) => {
      data.work = null;
    },
    (data) => {
      data.work.state = 'unknown';
    },
    (data) => {
      data.work.connected = true;
    },
    (data) => {
      data.work.pending.push({ id: 'input' });
    },
    (data) => {
      data.work.continuationBasis = null;
    },
    (data) => {
      data.work.continuationBasis.id = operation;
    },
    (data) => {
      data.work.continuationBasis.digest = 'malformed';
    },
    (data) => {
      data.work.result.id = operation;
    },
    (data) => {
      data.work.outputIssue = 'unreadable';
    },
    (data) => {
      data.work.continuationIssue = 'unreadable';
    },
    (data) => {
      data.work.previousOperation = { issue: 'unreadable' };
    },
  ]) {
    const c = client(resultsHtml(), { hash: 'work=' + otherOperation });
    const data = selectedCompletedWork(selectedReview());
    data.delivery.receipt.verdict.decision = 'failed';
    data.receiptDetails.checks[0].observation = 'fail';
    data.delivery.feedback.records = [
      {
        id: 'retry-problem',
        recordedState: 'open',
        report: { title: 'Retry issue', scenario: 'primary' },
      },
    ];
    change(data);
    await ready(c, data);
    for (const element of [
      c.get('continue-scenario'),
      c.get('scenario-primary'),
      ...c.get('check-summary').querySelectorAll('a'),
    ]) {
      assert.equal(element.textContent, 'Inspect original work');
      assert.equal(element.href, base + '/agent#operation=' + otherOperation);
    }
    assert.equal(c.requests.length, 1);
  }
});

test('a pinned original work stays inspectable when direct AI execution is disabled', async () => {
  const c = client(resultsHtml(), { hash: 'work=' + otherOperation });
  const data = selectedCompletedWork(selectedReview());
  data.capabilities = { allowHostTurns: false };
  await ready(c, data);
  const link = c.get('continue-scenario').href;
  assert.equal(link.split('#')[0], base + '/agent');
  assert.equal(c.get('continue-scenario').textContent, 'Review original work and context');
  assert.deepEqual(
    JSON.parse(new URLSearchParams(link.split('#')[1]).get('previous')),
    data.work.continuationBasis,
  );
  assert.equal(c.requests.length, 1);
});

function feedbackHistory({
  id = 'retry-problem',
  scenario = 'primary',
  state = 'investigating',
} = {}) {
  const report = {
    id,
    title: '<script>Retry remains unavailable</script>',
    ...(scenario ? { scenario } : {}),
    reportedAt: '2026-10-13T09:00:00.000Z',
    reporter: '<b>Fixture reviewer</b>',
    target: {
      identity: '<device>fixture</device>',
      revision: 'build-1',
      environment: '<lab>isolated</lab>',
      dataIdentity: 'fixture-data-v2',
    },
    observedTaskDigest: null,
    actual: '<img src=x onerror=alert(1)> Retry is missing',
    expected: '<strong>Retry</strong> restores the saved operation',
    steps: ['Open the <fixture> entry', 'Trigger failure & retry'],
    references: [],
  };
  const reference = { kind: 'observation', id: observation, sha256: 'e'.repeat(64) };
  const first = {
    version: 1,
    taskId: 'change',
    id,
    sequence: 1,
    createdAt: report.reportedAt,
    trust: 'local-feedback-not-attested',
    previousDigest: null,
    capturedInputs: {
      definitionDigest: 'a'.repeat(64),
      taskDigest: 'b'.repeat(64),
      sources: [{ id: 'fixture', digest: 'c'.repeat(64) }],
    },
    event: { kind: 'report', report },
    links: [],
  };
  const latest = {
    ...first,
    sequence: 2,
    createdAt: '2026-10-13T09:05:00.000Z',
    previousDigest: 'd'.repeat(64),
    event: {
      kind: 'update',
      update: {
        expectedSequence: 1,
        state,
        actor: '<reviewer>Maintainer</reviewer>',
        summary: 'Found <retry-state> mismatch',
        next: 'Inspect <consumer> behavior',
        references: [reference],
      },
    },
    links: [{ reference, sha256: 'e'.repeat(64) }],
  };
  return {
    taskId: 'change',
    id,
    report,
    latest,
    latestEventSha256: 'c'.repeat(64),
    events: [first, latest],
    recordedState: state,
    integrity: 'consistent',
    localBinding: 'changed',
    reportBasis: 'not-specified',
    reviewRequired: true,
    references: [
      {
        reference,
        integrity: 'matches',
        supportsResolution: false,
        reason: '<record> Needs actual consumer review',
      },
    ],
    issues: ['<local> Inputs changed after capture'],
  };
}

function indexedFeedback(data, ...histories) {
  data.delivery.feedback.records = histories.map((history) => ({
    id: history.id,
    path: '.clinx/feedback/change/' + history.id,
    sequence: history.latest.sequence,
    report: structuredClone(history.report),
    recordedState: history.recordedState,
    latest: structuredClone(history.latest),
  }));
  data.scenarioFeedback.unassigned = histories.filter((h) => !h.report.scenario).map((h) => h.id);
  data.scenarioFeedback.formerScenarios = histories
    .filter(
      (h) =>
        h.report.scenario && !data.delivery.task.scenarios.some((s) => s.id === h.report.scenario),
    )
    .map((h) => h.id);
  for (const group of data.scenarioFeedback.groups)
    group.linked = histories.filter((h) => h.report.scenario === group.scenario).map((h) => h.id);
  return data;
}

function clickFeedback(anchor, overrides = {}) {
  let prevented = false;
  const pending = anchor.onclick({
    button: 0,
    preventDefault() {
      prevented = true;
    },
    ...overrides,
  });
  return { pending, prevented };
}

async function inspectFeedback(c, history, anchor = links(c, 'review-feedback-list')[0]) {
  const { pending, prevented } = clickFeedback(anchor);
  assert.equal(prevented, true);
  assert.equal(c.requests.at(-1).path, base + '/api/feedback/' + history.id);
  assert.equal(c.requests.at(-1).method, 'GET');
  c.requests.at(-1).respond(history);
  await pending;
  return c.get('result-feedback-continue');
}

test('hero, issue list, scenario and extra-record feedback links inspect in place while preserving native modified navigation', async () => {
  for (const entry of ['hero', 'list', 'scenario', 'extra']) {
    const history = feedbackHistory({ scenario: entry === 'extra' ? undefined : 'primary' });
    if (entry === 'extra') delete history.report.scenario;
    const c = client(resultsHtml());
    await ready(c, indexedFeedback(review(), history));
    const anchor =
      entry === 'hero'
        ? c.get('review-next')
        : entry === 'list'
          ? links(c, 'review-feedback-list')[0]
          : entry === 'scenario'
            ? links(c, 'scenario-feedback').find(
                (a) => a.href === base + '/#feedback=' + history.id,
              )
            : links(c, 'extra-records')[0];
    assert.ok(anchor, entry);
    assert.equal(anchor.href, base + '/#feedback=' + history.id);
    for (const modified of [
      { metaKey: true },
      { ctrlKey: true },
      { shiftKey: true },
      { altKey: true },
      { button: 1 },
    ]) {
      const clicked = clickFeedback(anchor, modified);
      assert.equal(clicked.prevented, false, entry);
      assert.equal(c.requests.length, 1);
      assert.equal(c.get('result-feedback-panel').hidden, true);
    }
    const before = [...c.storage.entries()];
    await inspectFeedback(c, history, anchor);
    assert.equal(c.get('result-feedback-panel').hidden, false);
    assert.equal(c.get('result-feedback-panel').isConnected, true);
    assert.equal(c.get('result-feedback-panel').getAttribute('aria-busy'), 'false');
    assert.equal(c.get('result-feedback-full').href, anchor.href);
    assert.deepEqual(
      [...c.storage.entries()],
      before,
      'Opening feedback keeps the result selection',
    );
    assert.ok(c.requests.every((r) => r.method === 'GET'));
  }
});

test('feedback inspection renders full recorded context as literal text and keeps only the feedback scenario with original work and receipt', async () => {
  const history = feedbackHistory({ scenario: 'other' });
  const data = indexedFeedback(selectedCompletedWork(selectedReview()), history);
  data.capabilities = { allowHostTurns: true };
  data.selection.scenario = 'primary';
  const c = client(resultsHtml(), { hash: 'work=' + otherOperation + '&scenario=primary' });
  await ready(c, data);
  const action = await inspectFeedback(c, history);
  const text = c.get('result-feedback-body').textContent;
  for (const literal of [
    history.report.actual,
    history.report.expected,
    history.report.target.identity,
    history.report.target.environment,
    history.report.target.dataIdentity,
    ...history.report.steps,
    history.latest.event.update.summary,
    history.latest.event.update.next,
    history.references[0].reason,
    history.issues[0],
    history.report.reporter,
  ])
    assert.ok(text.includes(literal), literal);
  assert.match(text, /Only references in the latest event|latest event.*references/);
  assert.match(text, /Local inputs changed/);
  assert.match(text, /does not attest remote behavior/);
  assert.match(text, /#2.*#1/s, 'History is shown with the most recent event first');
  assert.equal(c.get('result-feedback-title').textContent, history.report.title);
  assert.equal(action.hidden, false);
  assert.equal(action.href.split('#')[0], base + '/work');
  const context = new URLSearchParams(action.href.split('#')[1]);
  assert.equal(context.get('feedback'), history.id);
  assert.equal(context.get('focus'), 'build');
  assert.equal(context.get('scenario'), 'other');
  assert.deepEqual(JSON.parse(context.get('previous')), data.work.continuationBasis);
  assert.notEqual(JSON.parse(context.get('previous')).digest, data.workSelection.digest);
  assert.deepEqual(JSON.parse(context.get('verification')), {
    receipt,
    claim: 'local',
    digest: 'd'.repeat(64),
  });
  assert.deepEqual([...context.keys()].sort(), [
    'feedback',
    'feedbackSelection',
    'focus',
    'previous',
    'scenario',
    'verification',
  ]);
  assert.match(c.get('result-feedback-note').textContent, /checks this exact feedback version/);
  assert.equal(c.run('currentScenario'), 'primary');
  assert.ok(c.requests.every((r) => r.method === 'GET'));
});

test('unassigned and former-scenario feedback never inherit the currently viewed scene', async () => {
  for (const former of [false, true]) {
    const history = feedbackHistory({ scenario: former ? 'removed-scene' : null });
    const data = indexedFeedback(selectedCompletedWork(selectedReview()), history);
    data.selection.scenario = 'primary';
    data.capabilities = { allowHostTurns: false };
    const c = client(resultsHtml(), { hash: 'work=' + otherOperation + '&scenario=primary' });
    await ready(c, data);
    const action = await inspectFeedback(c, history, links(c, 'extra-records')[0]);
    const query = new URLSearchParams(action.href.split('#')[1]);
    assert.equal(query.has('scenario'), false);
    assert.equal(query.get('feedback'), history.id);
    assert.deepEqual(JSON.parse(query.get('previous')), data.work.continuationBasis);
    assert.equal(action.href.split('#')[0], base + '/agent');
    assert.equal(c.run('currentScenario'), 'primary');
    assert.match(
      c.get('result-feedback-state').textContent,
      former ? /Former scenario/ : /No scenario assigned/,
    );
    if (former)
      assert.match(
        c.get('result-feedback-note').textContent,
        /not assigned to the current scenario/,
      );
  }
});

test('a changed feedback report, latest event, sequence or state remains readable but withdraws the continuation until refreshed', async () => {
  for (const mutate of [
    (h) => {
      h.report.actual = 'A newer reported fact';
    },
    (h) => {
      h.latest.event.update.summary = 'Newer handling progress';
    },
    (h) => {
      h.latest.sequence = 3;
    },
    (h) => {
      h.recordedState = 'awaiting-verification';
    },
  ]) {
    const history = feedbackHistory(),
      c = client(resultsHtml());
    await ready(c, indexedFeedback(review(), history));
    const changed = structuredClone(history);
    mutate(changed);
    const action = await inspectFeedback(c, changed);
    assert.equal(action.hidden, true);
    assert.equal(action.href, undefined);
    assert.match(c.get('result-feedback-error').textContent, /differs from the results snapshot/);
    assert.equal(c.get('result-feedback-refresh').hidden, false);
    assert.equal(c.get('result-feedback-retry').hidden, true);
    assert.ok(c.get('result-feedback-body').textContent.includes(changed.report.actual));
    assert.equal(c.requests.length, 2);
  }
});

test('wrong feedback identity, task, report identity or inconsistent history cannot expose prior content or a continuation', async () => {
  for (const mutate of [
    (h) => {
      h.id = 'different';
    },
    (h) => {
      h.taskId = 'different-task';
    },
    (h) => {
      h.report.id = 'different-report';
    },
    (h) => {
      h.integrity = 'invalid';
    },
    (h) => {
      h.latest = null;
    },
    (h) => {
      h.events = [];
    },
    (h) => {
      h.references = null;
    },
  ]) {
    const history = feedbackHistory(),
      c = client(resultsHtml());
    await ready(c, indexedFeedback(review(), history));
    await inspectFeedback(c, history);
    const read = c.run('readResultFeedback()');
    assert.equal(c.get('result-feedback-continue').hidden, true);
    assert.equal(c.get('result-feedback-continue').href, undefined);
    assert.equal(c.get('result-feedback-body').textContent, '');
    const changed = structuredClone(history);
    mutate(changed);
    c.requests.at(-1).respond(changed);
    await read;
    assert.equal(c.get('result-feedback-body').textContent, '');
    assert.equal(c.get('result-feedback-continue').hidden, true);
    assert.equal(c.get('result-feedback-retry').hidden, false);
    assert.match(c.get('result-feedback-error').textContent, /cannot be matched/);
  }
});

test('feedback read failures clear old actions and retry only the same selected record', async () => {
  const history = feedbackHistory(),
    c = client(resultsHtml());
  await ready(c, indexedFeedback(review(), history));
  await inspectFeedback(c, history);
  const rereading = c.run('readResultFeedback()');
  assert.equal(c.get('result-feedback-continue').href, undefined);
  c.requests.at(-1).respond({ error: '<offline> Cannot read this record' }, 503);
  await rereading;
  assert.equal(c.get('result-feedback-body').textContent, '');
  assert.equal(c.get('result-feedback-continue').hidden, true);
  assert.equal(c.get('result-feedback-error').textContent, '<offline> Cannot read this record');
  assert.equal(c.get('result-feedback-retry').hidden, false);
  const retrying = c.get('result-feedback-retry').onclick();
  assert.equal(c.requests.at(-1).path, base + '/api/feedback/' + history.id);
  c.requests.at(-1).respond(history);
  await retrying;
  assert.equal(c.get('result-feedback-continue').hidden, false);
  assert.equal(c.get('result-feedback-error').hidden, true);
  assert.ok(c.requests.every((r) => r.method === 'GET'));
});

test('closed, replaced, scene-switched and refreshed feedback reads ignore late responses', async () => {
  for (const change of ['close', 'escape', 'replace', 'scene', 'refresh']) {
    const old = feedbackHistory(),
      newer = feedbackHistory({ id: 'other-issue', scenario: 'other' });
    newer.report.actual = 'Visible replacement problem';
    const data = indexedFeedback(review(), old, newer),
      c = client(resultsHtml());
    await ready(c, data);
    const pending = clickFeedback(links(c, 'review-feedback-list')[0]).pending;
    const late = c.requests.at(-1);
    if (change === 'close') c.get('result-feedback-close').onclick();
    if (change === 'escape')
      c.get('result-feedback-panel').onkeydown({ key: 'Escape', preventDefault() {} });
    if (change === 'replace') await inspectFeedback(c, newer, links(c, 'review-feedback-list')[1]);
    if (change === 'scene') {
      c.run("chooseScenario('other')");
      const next = structuredClone(data);
      next.selection.scenario = 'other';
      c.requests.at(-1).respond(next);
      await tick();
    }
    if (change === 'refresh') {
      const refreshing = c.run('loadResults()');
      c.requests.at(-1).respond(data);
      await refreshing;
    }
    late.respond(old);
    await pending;
    assert.equal(c.get('result-feedback-panel').isConnected, true, change);
    assert.equal(c.get('result-feedback-panel').hidden, change !== 'replace', change);
    assert.ok(!c.get('result-feedback-body').textContent.includes(old.report.actual), change);
    if (change === 'replace') {
      assert.ok(c.get('result-feedback-body').textContent.includes(newer.report.actual));
      assert.equal(
        new URLSearchParams(c.get('result-feedback-continue').href.split('#')[1]).get('feedback'),
        newer.id,
      );
    } else assert.equal(c.get('result-feedback-continue').hidden, true, change);
  }
});

test('feedback panel returns to its connected parking node before card teardown and same-scene filtering', async () => {
  const history = feedbackHistory(),
    data = indexedFeedback(review(), history),
    c = client(resultsHtml());
  await ready(c, data);
  await inspectFeedback(c, history);
  c.get('result-feedback-close').onclick();
  assert.equal(c.get('result-feedback-panel').parentElement, c.get('result-feedback-parking'));
  c.get('review-feedback-list').replaceChildren();
  c.run('renderReviewBrief(currentResults)');
  await inspectFeedback(c, history);
  c.get('scenario-filter').value = 'all';
  c.get('scenario-filter').onchange();
  assert.equal(c.get('result-feedback-panel').hidden, true);
  assert.equal(c.get('result-feedback-panel').isConnected, true);
  await inspectFeedback(
    c,
    history,
    links(c, 'scenario-feedback').find((a) => a.href === base + '/#feedback=' + history.id),
  );
  const refreshing = c.run('loadResults()');
  assert.equal(c.get('result-feedback-panel').isConnected, true);
  c.requests.at(-1).respond(data);
  await refreshing;
  await inspectFeedback(c, history);
  assert.equal(c.get('result-feedback-panel').isConnected, true);
  assert.ok(c.requests.every((r) => r.method === 'GET'));
});

test('a failed summary refresh after saving code feedback invalidates an outstanding feedback detail read', async () => {
  const history = feedbackHistory(),
    c = client(resultsHtml());
  await ready(c, indexedFeedback(review(), history));
  const reading = clickFeedback(links(c, 'review-feedback-list')[0]).pending;
  const late = c.requests.at(-1);
  const refreshing = c.run('codeReviewAfterSave()');
  const failed = assert.rejects(refreshing, /Summary unavailable/);
  c.requests.at(-1).respond({ error: 'Summary unavailable' }, 503);
  await failed;
  assert.equal(c.get('result-feedback-panel').hidden, true);
  assert.equal(c.get('result-feedback-panel').isConnected, true);
  assert.equal(c.get('review-feedback-list').children.length, 0);
  late.respond(history);
  await reading;
  assert.equal(c.get('result-feedback-panel').hidden, true);
  assert.equal(c.get('result-feedback-body').textContent, '');
  assert.equal(c.get('result-feedback-continue').hidden, true);
  assert.equal(c.get('result-feedback-continue').href, undefined);
});

test('refreshing a changed feedback snapshot rereads that issue and uses its current summary and pins the exact inspected feedback version', async () => {
  const history = feedbackHistory(),
    data = indexedFeedback(selectedCompletedWork(selectedReview()), history);
  data.capabilities = { allowHostTurns: true };
  const c = client(resultsHtml(), { hash: 'work=' + otherOperation + '&scenario=primary' });
  await ready(c, data);
  const changed = structuredClone(history);
  changed.latest.event.update.summary = 'Later progress after the result was loaded';
  await inspectFeedback(c, changed);
  const refreshed = c.get('result-feedback-refresh').onclick();
  assert.equal(c.get('result-feedback-panel').hidden, true);
  assert.equal(params(c.requests.at(-1)).get('work'), otherOperation);
  c.requests.at(-1).respond(indexedFeedback(structuredClone(data), changed));
  await tick();
  assert.equal(c.requests.at(-1).path, base + '/api/feedback/' + history.id);
  c.requests.at(-1).respond(changed);
  await refreshed;
  assert.equal(c.get('result-feedback-error').hidden, true);
  const query = new URLSearchParams(c.get('result-feedback-continue').href.split('#')[1]);
  assert.equal(query.get('feedback'), history.id);
  assert.deepEqual(JSON.parse(query.get('previous')), data.work.continuationBasis);
  assert.deepEqual([...query.keys()].sort(), [
    'feedback',
    'feedbackSelection',
    'focus',
    'previous',
    'scenario',
    'verification',
  ]);
  assert.ok(
    c.get('result-feedback-body').textContent.includes(changed.latest.event.update.summary),
  );
  assert.ok(c.requests.every((r) => r.method === 'GET'));
});

test('resolved feedback is an inspectable recorded state and never changes the selected engineering assessment', async () => {
  const history = feedbackHistory({ state: 'resolved' });
  history.localBinding = 'matches';
  history.reviewRequired = false;
  history.references[0].supportsResolution = true;
  const c = client(resultsHtml());
  await ready(c, indexedFeedback(selectedReview(), history));
  const before = c.get('review-check-state').textContent;
  const action = await inspectFeedback(
    c,
    history,
    links(c, 'scenario-feedback').find((a) => a.href === base + '/#feedback=' + history.id),
  );
  assert.match(c.get('result-feedback-state').textContent, /Recorded as resolved/);
  assert.match(
    c.get('result-feedback-body').textContent,
    /does not establish that the problem is resolved/,
  );
  assert.equal(c.get('review-check-state').textContent, before);
  assert.equal(c.get('review-check-state').dataset.state, 'failed');
  assert.equal(new URLSearchParams(action.href.split('#')[1]).get('focus'), 'verify');
  assert.equal(c.requests.length, 2);
});

const updateStorageKey = 'clinx-feedback-update:' + base + ':fixture';
const updateDraft = (c) => JSON.parse(c.run('JSON.stringify(resultUpdateDraft)'));
const updateWrites = (c) => c.requests.filter((r) => r.method === 'PATCH');
const submitUpdate = (c) => c.get('result-feedback-update-form').onsubmit({ preventDefault() {} });
function editUpdate(c, fields = {}) {
  for (const [name, value] of Object.entries({
    actor: 'Fixture reviewer',
    summary: 'Retry state now retained',
    next: 'Inspect the consumer retry',
    ...fields,
  }))
    c.get('result-update-' + name).value = value;
  c.get('result-feedback-update-form').oninput();
}
async function beginUpdate(c, history, anchor) {
  await inspectFeedback(c, history, anchor);
  assert.equal(c.get('result-feedback-edit').hidden, false);
  await c.get('result-feedback-edit').onclick();
  assert.equal(c.get('result-feedback-update-form').hidden, false);
}
async function updateClient({ history = feedbackHistory(), data, storage, storageFailure } = {}) {
  data ??= indexedFeedback(selectedReview(), history);
  data.capabilities = { ...data.capabilities, allowFeedback: true };
  const c = client(resultsHtml(), { storage, storageFailure });
  await ready(c, data);
  await beginUpdate(c, history);
  return { c, history, data };
}
function appendUpdate(history, input) {
  const next = structuredClone(history),
    latest = {
      ...structuredClone(history.latest),
      sequence: history.latest.sequence + 1,
      createdAt: '2026-10-13T09:10:00.000Z',
      previousDigest: 'a'.repeat(64),
      event: { kind: 'update', update: structuredClone(input) },
      links: input.references.map((reference) => ({
        reference: structuredClone(reference),
        sha256: reference.sha256,
      })),
    };
  next.events.push(latest);
  next.latest = latest;
  next.recordedState = input.state;
  next.references = input.references.map((reference) => ({
    reference: structuredClone(reference),
    integrity: 'matches',
    supportsResolution: false,
    reason: 'Still requires consumer review',
  }));
  return next;
}
async function failUpdate(c, response = { error: 'Connection interrupted' }, status = 503) {
  const saving = submitUpdate(c),
    request = c.requests.at(-1);
  assert.equal(request.method, 'PATCH');
  request.respond(response, status);
  await saving;
  return JSON.parse(request.body);
}
async function recoverUpdate(c, history) {
  const reading = c.get('result-update-recover').onclick();
  assert.equal(c.requests.at(-1).method, 'GET');
  assert.equal(c.requests.at(-1).path, base + '/api/feedback/' + history.id);
  c.requests.at(-1).respond(history);
  await reading;
}

test('an inline update draft survives close and reload without writing or borrowing another feedback context', async () => {
  const first = feedbackHistory(),
    second = feedbackHistory({ id: 'second-issue', scenario: 'other' });
  const data = indexedFeedback(selectedReview(), first, second),
    storage = new Map();
  const { c } = await updateClient({ history: first, data, storage });
  const form = c.get('result-feedback-update-form');
  editUpdate(c, { summary: '<literal> original finding' });
  const saved = JSON.parse(storage.get(updateStorageKey));
  assert.equal(saved.id, first.id);
  assert.equal(saved.baseSequence, first.latest.sequence);
  assert.equal(saved.fields.summary, '<literal> original finding');
  assert.equal(saved.pending, null);
  c.get('result-feedback-close').onclick();
  assert.equal(form.parentElement, c.get('result-update-parking'));
  assert.equal(form.hidden, true);
  await inspectFeedback(c, second, links(c, 'review-feedback-list')[1]);
  assert.equal(updateDraft(c).id, first.id);
  assert.equal(c.get('result-feedback-title').textContent, second.report.title);
  c.run('window.clinxDraft={confirmReplaceAsync:async()=>false,reset(){}}');
  await c.get('result-feedback-edit').onclick();
  assert.equal(updateDraft(c).id, first.id);
  assert.equal(c.get('result-feedback-update-form'), form);
  assert.equal(updateWrites(c).length, 0);
  const reloaded = client(resultsHtml(), { storage });
  assert.equal(updateDraft(reloaded).fields.summary, '<literal> original finding');
  assert.equal(reloaded.get('result-feedback-update-form').hidden, true);
  await ready(reloaded, data);
  assert.equal(reloaded.get('result-update-save').disabled, true);
  const resume = reloaded.get('result-update-resume-open').onclick();
  assert.equal(reloaded.requests.at(-1).path, base + '/api/feedback/' + first.id);
  reloaded.requests.at(-1).respond(first);
  await resume;
  assert.equal(reloaded.get('result-update-summary').value, '<literal> original finding');
  assert.equal(reloaded.get('result-update-save').disabled, false);
  assert.equal(updateWrites(reloaded).length, 0);
});

test('replacing the single draft requires explicit confirmation and a changed selected feedback cancels a delayed replacement', async () => {
  const first = feedbackHistory(),
    second = feedbackHistory({ id: 'second-issue' });
  const { c } = await updateClient({
    history: first,
    data: indexedFeedback(review(), first, second),
  });
  editUpdate(c);
  await inspectFeedback(c, second, links(c, 'review-feedback-list')[1]);
  c.run(
    'let resolveReplacement;window.clinxDraft={confirmReplaceAsync:()=>new Promise(r=>resolveReplacement=r),reset(){}}',
  );
  const replacing = c.get('result-feedback-edit').onclick();
  assert.equal(updateDraft(c).id, first.id);
  c.get('result-feedback-close').onclick();
  c.run('resolveReplacement(true)');
  await replacing;
  assert.equal(updateDraft(c).id, first.id);
  await inspectFeedback(c, second, links(c, 'review-feedback-list')[1]);
  const confirmed = c.get('result-feedback-edit').onclick();
  c.run('resolveReplacement(true)');
  await confirmed;
  assert.equal(updateDraft(c).id, second.id);
  assert.equal(c.get('result-update-summary').value, '');
  assert.equal(c.get('result-update-actor').value, '');
  assert.equal(updateWrites(c).length, 0);
});

test('read-only and stale feedback snapshots cannot begin inline updates or submit a previously retained draft', async () => {
  for (const mode of ['read-only', 'stale']) {
    const history = feedbackHistory(),
      data = indexedFeedback(review(), history),
      c = client(resultsHtml());
    data.capabilities = { allowFeedback: mode !== 'read-only' };
    await ready(c, data);
    const detail = structuredClone(history);
    if (mode === 'stale') detail.latest.event.update.summary = 'Changed after snapshot';
    await inspectFeedback(c, detail);
    assert.equal(c.get('result-feedback-edit').hidden, true, mode);
    await c.get('result-feedback-edit').onclick();
    assert.equal(updateDraft(c), null, mode);
    assert.equal(updateWrites(c).length, 0);
  }
  const { c, history, data } = await updateClient();
  editUpdate(c);
  const readonly = structuredClone(data);
  readonly.capabilities.allowFeedback = false;
  c.run('renderResults(' + JSON.stringify(readonly) + ')');
  await recoverUpdate(c, history);
  assert.equal(c.get('result-update-save').disabled, true);
  await submitUpdate(c);
  assert.equal(updateWrites(c).length, 0);
  assert.equal(updateDraft(c).fields.summary, 'Retry state now retained');
});

test('double submission writes once with the original feedback sequence and late acknowledgement cannot reopen another issue', async () => {
  const first = feedbackHistory(),
    second = feedbackHistory({ id: 'second-issue', scenario: 'other' });
  const { c } = await updateClient({
    history: first,
    data: indexedFeedback(selectedReview(), first, second),
  });
  editUpdate(c);
  const saving = submitUpdate(c),
    request = c.requests.at(-1),
    payload = JSON.parse(request.body);
  assert.equal(request.path, base + '/api/feedback/' + first.id);
  assert.equal(payload.expectedSequence, first.latest.sequence);
  assert.deepEqual(payload.references, []);
  assert.equal(c.get('result-update-fields').disabled, true);
  await submitUpdate(c);
  assert.equal(updateWrites(c).length, 1);
  await inspectFeedback(c, second, links(c, 'review-feedback-list')[1]);
  await c.get('result-feedback-edit').onclick();
  assert.equal(updateDraft(c).id, first.id);
  request.respond({ taskId: first.taskId, id: first.id, sequence: payload.expectedSequence + 1 });
  await saving;
  assert.equal(updateDraft(c), null);
  assert.equal(c.run('resultFeedbackContext.id'), second.id);
  assert.equal(c.get('result-feedback-panel').hidden, false);
  assert.equal(updateWrites(c).length, 1);
  assert.match(c.get('result-update-message').textContent, /Update recorded at #3/);
});

test('unmatched successful update acknowledgements retain the exact pending input and cannot be submitted again', async () => {
  for (const reply of [
    {},
    { taskId: 'other-task', id: 'retry-problem', sequence: 3 },
    { taskId: 'change', id: 'other-issue', sequence: 3 },
    { taskId: 'change', id: 'retry-problem', sequence: 4 },
    {
      taskId: 'change',
      id: 'retry-problem',
      sequence: 3,
      record: {
        taskId: 'change',
        id: 'retry-problem',
        sequence: 3,
        event: { kind: 'update', update: { summary: 'Different' } },
      },
    },
  ]) {
    const { c } = await updateClient();
    editUpdate(c);
    const input = await failUpdate(c, reply, 200);
    assert.deepEqual(updateDraft(c).pending.input, input);
    assert.equal(updateDraft(c).baseSequence, 2);
    assert.equal(c.get('result-update-fields').disabled, true);
    assert.equal(c.get('result-update-retry-submit').hidden, true);
    assert.match(c.get('result-update-message').textContent, /did not confirm/);
    await submitUpdate(c);
    assert.equal(updateWrites(c).length, 1);
    assert.equal(
      c.requests.length,
      3,
      'No automatic recovery or refresh follows an unmatched response',
    );
  }
});

test('unknown updates reload without replay and only explicit retry resends unchanged original bytes', async () => {
  const storage = new Map(),
    { c, history, data } = await updateClient({ storage });
  editUpdate(c, { summary: '<literal> pending result' });
  c.run('chooseResultUpdateReference(' + JSON.stringify('receipt:' + receipt) + ',true)');
  const input = await failUpdate(c);
  assert.deepEqual(input.references, [{ kind: 'receipt', path: receipt, sha256: 'd'.repeat(64) }]);
  const reloaded = client(resultsHtml(), { storage });
  await ready(reloaded, data);
  assert.deepEqual(updateDraft(reloaded).pending.input, input);
  assert.equal(updateWrites(reloaded).length, 0);
  const inspect = reloaded.get('result-update-resume-open').onclick();
  reloaded.requests.at(-1).respond(history);
  await inspect;
  assert.equal(reloaded.get('result-update-retry-submit').hidden, false);
  assert.match(reloaded.get('result-update-message').textContent, /may still be in flight/);
  assert.equal(updateDraft(reloaded).baseSequence, 2);
  assert.equal(updateWrites(reloaded).length, 0);
  const retry = reloaded.get('result-update-retry-submit').onclick();
  const request = reloaded.requests.at(-1);
  assert.equal(request.path, base + '/api/feedback/' + history.id);
  assert.deepEqual(JSON.parse(request.body), input);
  await reloaded.get('result-update-retry-submit').onclick();
  assert.equal(updateWrites(reloaded).length, 1);
  request.respond({ error: 'Still unknown' }, 503);
  await retry;
  assert.deepEqual(updateDraft(reloaded).pending.input, input);
});

test('unknown pending updates cannot be replaced by a second draft or retried after write access is removed', async () => {
  const first = feedbackHistory(),
    second = feedbackHistory({ id: 'second-issue' });
  const { c, data } = await updateClient({
    history: first,
    data: indexedFeedback(review(), first, second),
  });
  editUpdate(c);
  await failUpdate(c);
  await inspectFeedback(c, second, links(c, 'review-feedback-list')[1]);
  c.run(
    "window.clinxDraft={confirmReplaceAsync:()=>{throw Error('Unknown submissions cannot be replaced')},reset(){}}",
  );
  await c.get('result-feedback-edit').onclick();
  assert.equal(updateDraft(c).id, first.id);
  await c.get('result-update-discard').onclick();
  assert.ok(updateDraft(c).pending);
  const readonly = structuredClone(data);
  readonly.capabilities.allowFeedback = false;
  c.run('renderResults(' + JSON.stringify(readonly) + ')');
  await recoverUpdate(c, first);
  assert.equal(c.get('result-update-retry-submit').hidden, false);
  assert.equal(c.get('result-update-retry-submit').disabled, true);
  await c.get('result-update-retry-submit').onclick();
  assert.equal(updateWrites(c).length, 1);
});

test('read-only recovery recognizes the immediate saved update even after later events and never replays it', async () => {
  const { c, history } = await updateClient();
  editUpdate(c);
  const input = await failUpdate(c);
  const recorded = appendUpdate(history, input);
  const later = appendUpdate(recorded, {
    ...input,
    expectedSequence: 3,
    actor: 'Another reviewer',
    summary: 'Later unrelated progress',
  });
  await recoverUpdate(c, later);
  assert.equal(updateDraft(c), null);
  assert.equal(c.storage.has(updateStorageKey), false);
  assert.match(c.get('result-update-message').textContent, /Update recorded at #3/);
  assert.equal(updateWrites(c).length, 1);
  assert.equal(c.get('result-update-refresh-results').hidden, false);
});

test('a conflicting or newer update preserves the original draft until explicitly adopting the reviewed basis', async () => {
  for (const uncertain of [false, true]) {
    const { c, history } = await updateClient();
    editUpdate(c, { summary: 'Keep my finding' });
    const input = uncertain
      ? await failUpdate(c)
      : JSON.parse(c.run('JSON.stringify(resultUpdateInput())'));
    const changed = appendUpdate(history, {
      ...input,
      actor: 'Other reviewer',
      summary: 'Concurrent finding',
    });
    await recoverUpdate(c, changed);
    assert.equal(updateDraft(c).baseSequence, 2);
    assert.equal(updateDraft(c).fields.summary, 'Keep my finding');
    assert.equal(c.get('result-update-save').disabled, true);
    assert.equal(c.get('result-update-retry-submit').hidden, true);
    assert.equal(c.get('result-update-adopt').hidden, false);
    assert.match(c.get('result-update-current-progress').textContent, /Concurrent finding/);
    const writes = updateWrites(c).length;
    await c.get('result-update-adopt').onclick();
    assert.equal(updateDraft(c).baseSequence, 3);
    assert.equal(updateDraft(c).pending, null);
    assert.equal(updateDraft(c).fields.summary, 'Keep my finding');
    assert.equal(updateWrites(c).length, writes);
    const saving = submitUpdate(c);
    assert.equal(JSON.parse(c.requests.at(-1).body).expectedSequence, 3);
    c.requests.at(-1).respond({ error: 'Leave pending for explicit recovery' }, 503);
    await saving;
  }
});

test('invalid recovery identity or incomplete history cannot release the pending update guard', async () => {
  for (const mutate of [
    (h) => {
      h.taskId = 'other-task';
    },
    (h) => {
      h.id = 'other-feedback';
    },
    (h) => {
      h.report.id = 'other-report';
    },
    (h) => {
      h.integrity = 'not-checked';
    },
    (h) => {
      h.events.shift();
    },
  ]) {
    const { c, history } = await updateClient();
    editUpdate(c);
    const input = await failUpdate(c),
      invalid = appendUpdate(history, input);
    mutate(invalid);
    const reading = c.get('result-update-recover').onclick();
    c.requests.at(-1).respond(invalid);
    await reading;
    assert.deepEqual(updateDraft(c).pending.input, input);
    assert.equal(c.get('result-update-save').disabled, true);
    assert.equal(c.get('result-update-retry-submit').hidden, true);
    assert.equal(c.get('result-update-adopt').hidden, true);
    assert.equal(updateWrites(c).length, 1);
  }
});

test('draft storage failures prevent dispatch and preserve unreadable or prior recovery bytes', async () => {
  const storageFailure = {},
    { c } = await updateClient({ storageFailure });
  editUpdate(c);
  const before = c.storage.get(updateStorageKey);
  storageFailure.action = 'save';
  await submitUpdate(c);
  assert.equal(updateWrites(c).length, 0);
  assert.equal(c.storage.get(updateStorageKey), before);
  assert.match(c.get('result-update-message').textContent, /could not be retained/);
  for (const raw of ['{broken', JSON.stringify({ version: 2 }), ' '.repeat(256 * 1024 + 1)]) {
    const storage = new Map([[updateStorageKey, raw]]),
      restored = client(resultsHtml(), { storage });
    const history = feedbackHistory(),
      data = indexedFeedback(review(), history);
    data.capabilities = { allowFeedback: true };
    await ready(restored, data);
    await inspectFeedback(restored, history);
    await restored.get('result-feedback-edit').onclick();
    assert.equal(updateDraft(restored), null);
    assert.equal(storage.get(updateStorageKey), raw);
    assert.equal(updateWrites(restored).length, 0);
    assert.equal(restored.get('result-update-reset-storage').hidden, false);
  }
});

test('a confirmed save stays confirmed when refreshing the result summary fails, and does not leave an old update available to submit', async () => {
  const { c, history } = await updateClient();
  editUpdate(c);
  const saving = submitUpdate(c),
    request = c.requests.at(-1);
  request.respond({ taskId: history.taskId, id: history.id, sequence: 3 });
  await tick();
  assert.equal(c.requests.at(-1).method, 'GET');
  assert.match(c.requests.at(-1).path, /\/api\/results/);
  assert.equal(updateDraft(c), null);
  c.requests.at(-1).respond({ error: 'Summary refresh unavailable' }, 503);
  await saving;
  assert.match(c.get('result-update-message').textContent, /Update recorded at #3/);
  assert.match(c.get('result-update-message').textContent, /summary still needs refresh/);
  assert.doesNotMatch(c.get('result-update-message').textContent, /Save outcome unknown/);
  assert.equal(c.get('result-update-refresh-results').hidden, false);
  await submitUpdate(c);
  assert.equal(updateWrites(c).length, 1);
  assert.equal(c.storage.has(updateStorageKey), false);
});

test('confirmed saves whose recovery bytes cannot be cleared are safely recognized after reload without another write', async () => {
  const storageFailure = {},
    storage = new Map(),
    { c, history, data } = await updateClient({ storage, storageFailure });
  editUpdate(c);
  const saving = submitUpdate(c),
    request = c.requests.at(-1),
    input = JSON.parse(request.body);
  c.get('result-feedback-close').onclick();
  storageFailure.action = 'clear';
  request.respond({ taskId: history.taskId, id: history.id, sequence: 3 });
  await saving;
  assert.equal(updateDraft(c), null);
  assert.ok(JSON.parse(storage.get(updateStorageKey)).pending);
  assert.match(c.get('result-update-message').textContent, /Update recorded at #3/);
  assert.match(c.get('result-update-message').textContent, /could not be cleared/);
  const reloaded = client(resultsHtml(), { storage });
  await ready(reloaded, data);
  await recoverUpdate(reloaded, appendUpdate(history, input));
  assert.equal(updateDraft(reloaded), null);
  assert.equal(storage.has(updateStorageKey), false);
  assert.equal(updateWrites(reloaded).length, 0);
});

test('a retained newer draft is not erased when recovery confirms an older pending payload', async () => {
  const storage = new Map(),
    { c, history, data } = await updateClient({ storage });
  editUpdate(c);
  const input = await failUpdate(c);
  const retained = JSON.parse(storage.get(updateStorageKey));
  retained.fields.summary = 'Newer unsent finding';
  storage.set(updateStorageKey, JSON.stringify(retained));
  const reloaded = client(resultsHtml(), { storage });
  await ready(reloaded, data);
  await recoverUpdate(reloaded, appendUpdate(history, input));
  assert.equal(updateDraft(reloaded).fields.summary, 'Newer unsent finding');
  assert.equal(updateDraft(reloaded).baseSequence, 3);
  assert.equal(updateDraft(reloaded).pending, null);
  assert.equal(reloaded.get('result-update-save').disabled, true);
  assert.equal(updateWrites(reloaded).length, 0);
});

test('explicit observation selection pins inspected raw bytes for update while a recorded failure cannot support resolving', async () => {
  const history = feedbackHistory(),
    data = indexedFeedback(withObservation(selectedReview()), history);
  data.delivery.receipt.verdict.claim = 'local';
  const { c } = await updateClient({ history, data });
  editUpdate(c, { state: 'resolved' });
  const key = 'observation:' + observation;
  c.run('chooseResultUpdateReference(' + JSON.stringify(key) + ',true)');
  assert.deepEqual(updateDraft(c).references, []);
  const reading = c.run('inspectResultUpdateObservation(' + JSON.stringify(key) + ')');
  const checked = entry();
  checked.record.taskId = 'change';
  checked.record.observation.observer = 'Fixture observer';
  checked.record.observation.limitations = ['Local fixture only'];
  checked.recordDigest = 'f'.repeat(64);
  c.requests.at(-1).respond({ records: [checked] });
  await reading;
  assert.deepEqual(updateDraft(c).references, []);
  c.run('chooseResultUpdateReference(' + JSON.stringify(key) + ',true)');
  assert.deepEqual(updateDraft(c).references, [
    { kind: 'observation', id: observation, sha256: checked.recordSha256 },
  ]);
  assert.notEqual(updateDraft(c).references[0].sha256, checked.recordDigest);
  assert.equal(c.get('result-update-save').disabled, true);
  await submitUpdate(c);
  assert.equal(updateWrites(c).length, 0);
  editUpdate(c, { state: 'investigating' });
  const input = await failUpdate(c);
  assert.deepEqual(input.references, [
    { kind: 'observation', id: observation, sha256: checked.recordSha256 },
  ]);
});

test('refresh preserves the same feedback identity when it disappears from the bounded result index', async () => {
  const history = feedbackHistory(),
    c = client(resultsHtml());
  await ready(c, indexedFeedback(review(), history));
  const changed = structuredClone(history);
  changed.latest.event.update.summary = 'Changed after reading the index';
  await inspectFeedback(c, changed);
  const refreshing = c.get('result-feedback-refresh').onclick();
  const fresh = review();
  fresh.delivery.feedback.truncated = true;
  c.requests.at(-1).respond(fresh);
  await refreshing;
  assert.equal(c.get('result-feedback-panel').hidden, false);
  assert.equal(c.get('result-feedback-title').textContent, history.report.title);
  assert.match(c.get('result-feedback-error').textContent, /no longer contains this feedback/);
  assert.equal(c.get('result-feedback-continue').hidden, true);
  assert.equal(c.get('result-feedback-continue').href, undefined);
  assert.equal(c.get('result-feedback-edit').hidden, true);
  assert.equal(c.get('result-feedback-full').href, base + '/#feedback=' + history.id);
  assert.equal(c.requests.length, 3, 'No other issue or archived write is selected');
});

test('a stale feedback refresh cannot reopen the panel over a later result selection', async () => {
  const history = feedbackHistory(),
    c = client(resultsHtml());
  await ready(c, indexedFeedback(review(), history));
  await inspectFeedback(c, history);
  const refreshing = c.get('result-feedback-refresh').onclick(),
    oldRead = c.requests.at(-1);
  const choosing = c.run("chooseScenario('other')");
  const fresh = indexedFeedback(review(), history);
  fresh.selection.scenario = 'other';
  c.requests.at(-1).respond(fresh);
  await choosing;
  await tick();
  oldRead.respond(indexedFeedback(review(), history));
  await refreshing;
  assert.equal(c.get('result-feedback-panel').hidden, true);
  assert.equal(c.get('scenario-title').textContent, 'Other consumer path');
  assert.equal(c.requests.length, 4, 'Late refresh cannot read or reopen the old issue');
});

test('a client error response is not proof of no write and a subsequently observed append is never replayed', async () => {
  for (const status of [400, 403, 409]) {
    const { c, history } = await updateClient();
    editUpdate(c);
    const input = await failUpdate(c, { error: 'Client error after possible publication' }, status);
    assert.deepEqual(updateDraft(c).pending.input, input);
    assert.equal(updateDraft(c).pending.responseStatus, status);
    assert.equal(c.get('result-update-edit-rejected').hidden, true);
    assert.equal(c.get('result-update-save').hidden, true);
    await c.get('result-update-edit-rejected').onclick();
    assert.ok(updateDraft(c).pending, 'Editing requires a read-only history recovery first');
    await recoverUpdate(c, appendUpdate(history, input));
    assert.equal(updateDraft(c), null);
    assert.equal(c.storage.has(updateStorageKey), false);
    assert.match(c.get('result-update-message').textContent, /Update recorded at #3/);
    assert.equal(updateWrites(c).length, 1);
  }
});

test('only a completed client error plus unchanged inspected history permits explicit editing with the original sequence', async () => {
  for (const status of [400, 503]) {
    const { c, history } = await updateClient();
    editUpdate(c);
    const input = await failUpdate(c, { error: 'Request failed' }, status);
    await recoverUpdate(c, history);
    assert.equal(c.get('result-update-edit-rejected').hidden, status !== 400);
    await c.get('result-update-edit-rejected').onclick();
    assert.equal(updateDraft(c).baseSequence, input.expectedSequence);
    if (status === 503) {
      assert.deepEqual(updateDraft(c).pending.input, input);
      assert.equal(c.get('result-update-save').disabled, true);
    } else {
      assert.equal(updateDraft(c).pending, null);
      assert.equal(c.get('result-update-save').hidden, false);
      editUpdate(c, { summary: 'Corrected progress description' });
      const saving = submitUpdate(c),
        request = c.requests.at(-1);
      assert.equal(JSON.parse(request.body).expectedSequence, input.expectedSequence);
      assert.equal(JSON.parse(request.body).summary, 'Corrected progress description');
      request.respond({ error: 'Stop after proving explicit dispatch' }, 503);
      await saving;
    }
    assert.equal(updateWrites(c).length, status === 400 ? 2 : 1);
  }
});

test('a pending write that starts while draft replacement or discard awaits confirmation cannot be discarded', async () => {
  for (const action of ['replace', 'discard']) {
    const first = feedbackHistory(),
      second = feedbackHistory({ id: 'second-issue' });
    const { c } = await updateClient({
      history: first,
      data: indexedFeedback(review(), first, second),
    });
    editUpdate(c);
    if (action === 'replace') await inspectFeedback(c, second, links(c, 'review-feedback-list')[1]);
    c.run(
      'let resolveDraftChoice;window.clinxDraft={confirmReplaceAsync:()=>new Promise(r=>resolveDraftChoice=r),reset(){}}',
    );
    const deciding = c
      .get(action === 'replace' ? 'result-feedback-edit' : 'result-update-discard')
      .onclick();
    const saving = submitUpdate(c),
      request = c.requests.at(-1);
    assert.equal(request.method, 'PATCH');
    request.respond({ error: 'No acknowledgement' }, 503);
    await saving;
    c.run('resolveDraftChoice(true)');
    await deciding;
    assert.equal(updateDraft(c).id, first.id);
    assert.ok(updateDraft(c).pending);
    assert.equal(updateWrites(c).length, 1);
  }
});

test('unreadable storage cannot be treated as an empty draft and never overwrites the retained unknown submission', async () => {
  const storage = new Map(),
    { c, history, data } = await updateClient({ storage });
  editUpdate(c);
  await failUpdate(c);
  const retained = storage.get(updateStorageKey);
  const restored = client(resultsHtml(), { storage, storageFailure: { action: 'read' } });
  await ready(restored, data);
  await inspectFeedback(restored, history);
  await restored.get('result-feedback-edit').onclick();
  assert.equal(updateDraft(restored), null);
  assert.equal(storage.get(updateStorageKey), retained);
  assert.equal(restored.get('result-update-reset-storage').hidden, false);
  assert.equal(updateWrites(restored).length, 0);
});

test('finishing a prior saved update refresh cannot release the busy guard of a different feedback submission', async () => {
  const first = feedbackHistory(),
    second = feedbackHistory({ id: 'second-issue', scenario: 'other' });
  const { c, data } = await updateClient({
    history: first,
    data: indexedFeedback(selectedReview(), first, second),
  });
  editUpdate(c, { summary: 'First issue progress' });
  const firstSave = submitUpdate(c),
    firstRequest = c.requests.at(-1);
  const firstHistory = appendUpdate(first, JSON.parse(firstRequest.body));
  firstRequest.respond({ taskId: first.taskId, id: first.id, sequence: 3 });
  await tick();
  assert.match(c.requests.at(-1).path, /\/api\/results/);
  c.requests.at(-1).respond(indexedFeedback(structuredClone(data), firstHistory, second));
  await tick();
  const lateFirstRead = c.requests.at(-1);
  assert.equal(lateFirstRead.path, base + '/api/feedback/' + first.id);
  await beginUpdate(c, second, links(c, 'review-feedback-list')[1]);
  editUpdate(c, { summary: 'Second issue progress' });
  const secondSave = submitUpdate(c),
    secondRequest = c.requests.at(-1);
  assert.equal(secondRequest.path, base + '/api/feedback/' + second.id);
  assert.equal(c.run('resultUpdateBusy'), true);
  lateFirstRead.respond(firstHistory);
  await firstSave;
  assert.equal(c.run('resultFeedbackContext.id'), second.id);
  assert.equal(updateDraft(c).id, second.id);
  assert.equal(c.run('resultUpdateBusy'), true);
  assert.equal(c.get('result-update-fields').disabled, true);
  assert.equal(c.get('result-update-recover').disabled, true);
  await submitUpdate(c);
  assert.equal(updateWrites(c).length, 2);
  secondRequest.respond({ error: 'Second outcome remains unconfirmed' }, 503);
  await secondSave;
  assert.equal(c.run('resultUpdateBusy'), false);
  assert.equal(updateDraft(c).pending.id, second.id);
});

test('target investigation and unobserved verification keep the exact scenario, selected evidence and original AI basis', async () => {
  for (const hasTarget of [false, true]) {
    for (const allowHostTurns of [false, true]) {
      const c = client(resultsHtml(), { hash: 'work=' + otherOperation + '&scenario=primary' });
      const data = selectedCompletedWork(selectedReview());
      data.selection.scenario = 'primary';
      data.capabilities = { allowHostTurns, allowAttachments: true, allowChecks: true };
      data.selectedWorkItem = {
        selection: { id: 'interaction', declarationDigest: 'a'.repeat(64) },
        context: { item: { title: 'Retry interaction' } },
        source: 'work',
        issue: null,
      };
      if (hasTarget)
        data.delivery.task.scenarios[0].target = {
          identity: 'fixture-app',
          revision: 'v1',
          environment: 'local',
          dataIdentity: 'fixture-data',
        };
      await ready(c, data);
      const primary = c.get('scenario-primary');
      assert.equal(primary.href.split('#')[0], base + (allowHostTurns ? '/work' : '/agent'));
      const query = new URLSearchParams(primary.href.split('#')[1]);
      assert.equal(query.get('scenario'), 'primary');
      assert.equal(query.get('focus'), hasTarget ? 'verify' : 'discover');
      assert.deepEqual(JSON.parse(query.get('previous')), data.work.continuationBasis);
      assert.deepEqual(JSON.parse(query.get('verification')), {
        receipt,
        claim: 'local',
        digest: 'd'.repeat(64),
      });
      assert.equal(query.get('workItem'), 'interaction');
      assert.equal(query.get('workItemDigest'), 'a'.repeat(64));
      assert.equal(
        primary.textContent,
        !allowHostTurns
          ? 'Review original work and context'
          : hasTarget
            ? 'Prepare verification with AI'
            : 'Ask AI to find the target',
      );
      assert.equal(
        c.get('observe-scenario').href,
        base + '/attachment#scenario=primary',
        'Manual recording remains an explicit secondary action',
      );
      assert.equal(c.requests.length, 1);
      assert.equal(
        c.requests[0].method,
        'GET',
        'Preparing a link does not dispatch work or save an observation',
      );
    }
  }
});

test('missing target preparation inspects uncertain original work instead of silently creating another operation', async () => {
  for (const mutate of [
    (data) => {
      data.work.state = 'unknown';
    },
    (data) => {
      data.work.connected = true;
    },
    (data) => {
      data.work.pending = [{ id: 'waiting' }];
    },
    (data) => {
      data.work.continuationBasis = null;
    },
  ]) {
    const c = client(resultsHtml(), { hash: 'work=' + otherOperation + '&scenario=primary' });
    const data = selectedCompletedWork(selectedReview());
    data.capabilities = { allowHostTurns: true, allowAttachments: true };
    mutate(data);
    await ready(c, data);
    assert.equal(c.get('scenario-primary').textContent, 'Inspect original work');
    assert.equal(c.get('scenario-primary').href, base + '/agent#operation=' + otherOperation);
    assert.equal(c.requests.length, 1);
  }
});

test('an explicit scenario link reveals that scenario once without moving the reader on later refreshes', async () => {
  const c = client(resultsHtml(), { hash: 'scenario=primary' });
  const data = review();
  data.selection.scenario = 'primary';
  await ready(c, data);
  assert.equal(c.get('scenario-detail').scrollCount, 1);
  c.run('renderResults(' + JSON.stringify(data) + ')');
  assert.equal(
    c.get('scenario-detail').scrollCount,
    1,
    'Refreshing current evidence must not move the reader',
  );
  const ordinary = client(resultsHtml());
  await ready(ordinary, review());
  assert.equal(
    ordinary.get('scenario-detail').scrollCount,
    undefined,
    'An unscoped review retains its overview',
  );
  const missing = client(resultsHtml(), { hash: 'scenario=removed' });
  const removed = review();
  removed.selection.scenario = 'removed';
  await ready(missing, removed);
  assert.equal(missing.get('scenario-missing').hidden, false);
  assert.equal(missing.get('scenario-missing').scrollCount, 1);
  assert.equal(
    missing.get('scenario-detail').scrollCount,
    undefined,
    'Do not substitute another scene for a removed selection',
  );
});

test('verification materials are visible before run selection with recorded scope and outcome, without claiming acceptance', async () => {
  for (const locale of ['en', 'zh-CN']) {
    const html = resultsHtml({ locale });
    assert.ok(html.indexOf('id="available-materials"') < html.indexOf('id="check-panel"'));
    const c = client(html);
    const data = withObservation();
    data.delivery.evidence.records[0].observation.assessment = {
      scope: 'component',
      intents: ['defensive'],
      substitutes: ['Isolated service response'],
      unobserved: ['Business acceptance'],
    };
    await ready(c, data);
    assert.equal(c.get('available-materials').hidden, false);
    const card = c.get('available-materials-list').children[0];
    assert.match(card.textContent, /Recorded consumer retry failed/);
    assert.match(
      card.textContent,
      locale === 'en' ? /Recorded scope: Component/ : /记录范围：组件/,
    );
    assert.match(card.textContent, locale === 'en' ? /Recorded failure/ : /记录为失败/);
    assert.match(
      card.textContent,
      locale === 'en' ? /business acceptance remains unverified/ : /尚未业务验收/,
    );
    assert.doesNotMatch(
      card.textContent,
      /Archive intact|Local inputs match|归档完整|本地输入匹配/,
    );
    assert.equal(c.get('receipt-choice').value, '');
    assert.equal(c.get('review-check-state').dataset.state, 'unselected');
    assert.deepEqual(JSON.parse(c.run('JSON.stringify(selection)')), {});
    assert.equal(c.requests.length, 1);
  }
});

test('opening a material selects only its exact scenario and reads the original observation, preserving work and run selection', async () => {
  for (const selected of [
    {},
    { work: otherOperation, receipt, claim: 'local' },
    { execution: operation },
  ]) {
    const c = client(resultsHtml(), { hash: new URLSearchParams(selected).toString() });
    const data = withObservation(
      selected.receipt
        ? selectedReview()
        : selected.execution
          ? selectedReview({ execution: operation })
          : review(),
    );
    Object.assign(data.selection, selected);
    const item = data.delivery.evidence.records[0];
    item.observation.scenario = 'other';
    data.scenarios.groups[0].linked = [];
    data.scenarios.groups[1].linked = [item.id];
    await ready(c, data);
    const button = c.get('available-materials-list').querySelector('button');
    const read = button.onclick();
    button.onclick();
    assert.equal(c.requests.length, 2, 'One deliberate click reads once, without selecting a run');
    assert.equal(c.requests[1].path, base + '/api/observations/' + item.id);
    assert.equal(c.get('scenario-title').textContent, 'Other consumer path');
    assert.deepEqual(JSON.parse(c.run('JSON.stringify(selection)')), {
      ...selected,
      scenario: 'other',
    });
    const inspected = entry();
    inspected.record.observation = structuredClone(item.observation);
    c.requests[1].respond({ records: [inspected] });
    await read;
    assert.match(c.get('scenario-observations').textContent, /Archive intact.*Local inputs match/);
    assert.equal(
      c.get('review-check-state').dataset.state,
      selected.receipt || selected.execution ? 'failed' : 'unselected',
    );
    assert.ok(c.requests.every((request) => request.method === 'GET'));
  }
});

test('material overview keeps pass, failure, inconclusive and historical records and reveals the remaining bounded records', async () => {
  const c = client(resultsHtml());
  const data = withObservation();
  const original = data.delivery.evidence.records[0];
  data.delivery.evidence.records = Array.from({ length: 6 }, (_, index) => ({
    ...structuredClone(original),
    id: `${(index + 6).toString(16)}5555555-5555-4555-8555-555555555555`,
    observation: {
      ...structuredClone(original.observation),
      summary: 'Retained material ' + index,
      outcome: ['pass', 'fail', 'inconclusive'][index % 3],
      ...(index === 2 ? { scenario: 'removed' } : {}),
    },
  }));
  data.delivery.evidence.records[3].observation.scenario = undefined;
  data.scenarios.groups[0].linked = data.delivery.evidence.records
    .filter((item) => item.observation.scenario === 'primary')
    .map((item) => item.id);
  await ready(c, data);
  assert.equal(c.get('available-materials-list').children.length, 4);
  assert.match(c.get('available-materials-count').textContent, /6/);
  assert.match(
    c.get('available-materials-list').textContent,
    /Recorded pass.*Recorded failure.*Inconclusive/,
  );
  assert.match(
    c.get('available-materials-list').textContent,
    /Historical scenario: removed.*No scenario assigned/,
  );
  assert.equal(c.get('available-materials-list').children[2].querySelector('button'), null);
  assert.equal(
    c.get('available-materials-list').children[2].querySelector('a').href,
    base + '/observations#observation=' + data.delivery.evidence.records[2].id,
  );
  c.get('available-materials-more').onclick();
  assert.equal(c.get('available-materials-list').children.length, 6);
  assert.match(
    c.get('available-materials-list').children[5].textContent,
    /Retained material 5.*Inconclusive/,
  );
  c.get('available-materials-more').onclick();
  assert.equal(c.get('available-materials-list').children.length, 4);
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(selection)')), {});
  assert.equal(c.requests.length, 1);
});

test('missing scenarios and inconsistent associations retain material links without assigning them to the current scenario', async () => {
  for (const kind of ['no-scenarios', 'missing-association', 'duplicate-id']) {
    const c = client(resultsHtml());
    const data = withObservation();
    if (kind === 'no-scenarios') {
      data.delivery.task.scenarios = [];
      data.scenarios.groups = [];
    } else if (kind === 'missing-association') data.scenarios.groups[0].linked = [];
    else data.delivery.evidence.records.push(structuredClone(data.delivery.evidence.records[0]));
    await ready(c, data);
    const card = c.get('available-materials-list').children[0];
    assert.equal(card.querySelector('button'), null);
    assert.equal(card.querySelector('a').href, base + '/observations#observation=' + observation);
    assert.match(
      card.textContent,
      kind === 'no-scenarios' ? /Historical scenario/ : /association needs checking/,
    );
    assert.equal(c.requests.length, 1);
    assert.deepEqual(JSON.parse(c.run('JSON.stringify(selection)')), {});
  }
});

test('incomplete material history is disclosed even with no readable records and never appears verified', async () => {
  for (const [locale, hasRecords] of [
    ['en', false],
    ['en', true],
    ['zh-CN', false],
    ['zh-CN', true],
  ]) {
    const c = client(resultsHtml({ locale }));
    const data = hasRecords ? withObservation() : review();
    if (hasRecords)
      data.delivery.task.scenarios[0].target = {
        identity: 'fixture-web',
        revision: 'build-1',
        environment: 'isolated',
        dataIdentity: 'fixture-data',
      };
    data.delivery.evidence.truncated = true;
    data.delivery.evidence.issues = [{ path: 'original/record.json', error: 'Archive missing' }];
    await ready(c, data);
    assert.equal(c.get('available-materials').hidden, false);
    assert.match(
      c.get('available-materials-note').textContent,
      locale === 'en' ? /could not be read or were not listed/ : /部分材料暂不可读或未列出/,
    );
    assert.match(
      c.get('available-materials-note').textContent,
      locale === 'en'
        ? /records do not establish business acceptance/
        : /已有记录不代表业务验收通过/,
    );
    assert.equal(c.get('available-materials-details').hidden, false);
    assert.match(
      c.get('available-materials-issues').textContent,
      locale === 'en'
        ? /not include all history.*Archive missing/
        : /未包含全部历史.*Archive missing/,
    );
    assert.doesNotMatch(
      c.get('available-materials-list').textContent,
      /Archive intact|Local inputs match|归档完整|本地输入匹配/,
    );
    assert.equal(c.requests.length, 1);
  }
});

test('material shortcut uses the existing exact observation identity check and refuses changed metadata', async () => {
  for (const mutate of [
    (value) => {
      value.record.id = otherOperation;
    },
    (value) => {
      value.recordSha256 = 'f'.repeat(64);
    },
    (value) => {
      value.record.observation.scenario = 'other';
    },
    (value) => {
      value.record.observation.outcome = 'pass';
    },
  ]) {
    const c = client(resultsHtml());
    await ready(c, withObservation());
    const read = c.get('available-materials-list').querySelector('button').onclick();
    const inspected = entry();
    mutate(inspected);
    c.requests[1].respond({ records: [inspected] });
    await read;
    assert.match(c.get('scenario-observations').textContent, /changed after the results snapshot/);
    assert.equal(feedbackLinks(c).length, 0);
    assert.doesNotMatch(c.get('scenario-observations').textContent, /Archive intact/);
    assert.equal(c.get('review-check-state').dataset.state, 'unselected');
    assert.ok(c.requests.every((request) => request.method === 'GET'));
  }
});

test('material reads and old shortcuts cannot overwrite a later result snapshot or scenario selection', async () => {
  for (const change of ['refresh', 'scenario']) {
    const c = client(resultsHtml());
    const data = withObservation();
    await ready(c, data);
    const oldButton = c.get('available-materials-list').querySelector('button');
    const reading = oldButton.onclick(),
      pending = c.requests[1];
    if (change === 'refresh') {
      c.get('results-retry').onclick();
      const fresh = review();
      fresh.selection.scenario = 'other';
      c.requests[2].respond(fresh);
      await tick();
    } else {
      c.get('scenario-list').children[1].onclick();
      const fresh = withObservation();
      fresh.selection.scenario = 'other';
      c.requests[2].respond(fresh);
      await tick();
    }
    pending.respond({ records: [entry()] });
    await reading;
    assert.equal(c.get('scenario-title').textContent, 'Other consumer path');
    assert.doesNotMatch(
      c.get('scenario-observations').textContent,
      /Archive intact|Local inputs match/,
    );
    const before = c.requests.length;
    await oldButton.onclick();
    assert.equal(
      c.requests.length,
      before,
      'Detached prior snapshot controls must not issue reads',
    );
    assert.ok(c.requests.every((request) => request.method === 'GET'));
  }
});

test('material overview sorts validated observation timestamps without selecting or promoting newer outcomes', async () => {
  for (const locale of ['en', 'zh-CN']) {
    const c = client(resultsHtml({ locale })),
      data = withObservation(),
      original = data.delivery.evidence.records[0];
    const samples = [
      ['old-pass', '2026-10-12T10:00:00Z', 'pass'],
      ['invalid-text', 'not-a-date', 'pass'],
      ['latest-failure', '2026-10-21T14:00:00.123Z', 'fail'],
      ['middle-unknown', '2026-10-18T10:00:00Z', 'inconclusive'],
      ['same-time', '2026-10-21T14:00:00.123000Z', 'inconclusive'],
      ['impossible-date', '2026-02-30T12:00:00Z', 'pass'],
      ['no-date', undefined, 'fail'],
      ['no-zone', '2026-10-22T10:00:00', 'pass'],
      ['epoch', '1970-01-01T00:00:00Z', 'inconclusive'],
    ];
    data.delivery.evidence.records = samples.map(([summary, observedAt, outcome], index) => ({
      ...structuredClone(original),
      id: `0000000${index}-5555-4555-8555-555555555555`,
      observation: { ...structuredClone(original.observation), summary, observedAt, outcome },
    }));
    data.scenarios.groups[0].linked = data.delivery.evidence.records.map((item) => item.id);
    const before = structuredClone(data.delivery.evidence.records);
    await ready(c, data);
    const headings = () =>
      c
        .get('available-materials-list')
        .children.map((card) => card.querySelector('h3').textContent);
    assert.deepEqual(headings(), ['latest-failure', 'same-time', 'middle-unknown', 'old-pass']);
    const first = c.get('available-materials-list').children[0];
    assert.match(first.textContent, locale === 'en' ? /Recorded failure/ : /记录为失败/);
    assert.match(first.textContent, locale === 'en' ? /Observed:/ : /观察时间：/);
    assert.equal(
      first.querySelector('button').textContent,
      locale === 'en' ? 'View verification details' : '查看验证详情',
    );
    assert.match(
      c.get('available-materials-note').textContent,
      locale === 'en' ? /do not establish business acceptance/ : /不代表业务验收通过/,
    );
    assert.deepEqual(JSON.parse(c.run('JSON.stringify(selection)')), {});
    assert.equal(c.requests.length, 1);
    c.get('available-materials-more').onclick();
    assert.deepEqual(headings(), [
      'latest-failure',
      'same-time',
      'middle-unknown',
      'old-pass',
      'epoch',
      'invalid-text',
      'impossible-date',
      'no-date',
      'no-zone',
    ]);
    for (const card of c.get('available-materials-list').children.slice(5))
      assert.match(
        card.textContent,
        locale === 'en' ? /excluded from date ordering/ : /未参与新旧排序/,
      );
    assert.deepEqual(
      data.delivery.evidence.records,
      before,
      'sorting cannot mutate the input index',
    );
    assert.deepEqual(
      JSON.parse(
        c.run('JSON.stringify(currentResults.delivery.evidence.records.map(item=>item.id))'),
      ),
      before.map((item) => item.id),
      'current evidence remains in its original order',
    );
    assert.ok(c.requests.every((request) => request.method === 'GET'));
  }
});

test('refreshing sorted materials retains expanded state and the exact work and receipt selection without inspection or writes', async () => {
  const selected = { work: operation, receipt, claim: 'local', scenario: 'primary' };
  const c = client(resultsHtml(), { hash: new URLSearchParams(selected).toString() }),
    data = withObservation(selectedReview());
  data.selection = { ...selected };
  const original = data.delivery.evidence.records[0];
  data.delivery.evidence.records = Array.from({ length: 6 }, (_, index) => ({
    ...structuredClone(original),
    id: `0000000${index}-5555-4555-8555-555555555555`,
    observation: {
      ...structuredClone(original.observation),
      summary: 'Original material ' + index,
      observedAt: `2026-10-${String(12 + index).padStart(2, '0')}T10:00:00Z`,
    },
  }));
  data.scenarios.groups[0].linked = data.delivery.evidence.records.map((item) => item.id);
  await ready(c, data);
  c.get('available-materials-more').onclick();
  assert.equal(c.get('available-materials-list').children.length, 6);
  const refreshed = structuredClone(data);
  refreshed.delivery.evidence.records.push({
    ...structuredClone(original),
    id: '00000006-5555-4555-8555-555555555555',
    observation: {
      ...structuredClone(original.observation),
      summary: 'New local material, still unreviewed',
      observedAt: '2026-10-21T10:00:00Z',
      outcome: 'fail',
      scenario: 'removed',
    },
  });
  c.run('renderResults(' + JSON.stringify(refreshed) + ')');
  assert.equal(
    c.get('available-materials-list').children.length,
    7,
    'a new snapshot must not collapse the user-expanded list',
  );
  const first = c.get('available-materials-list').children[0];
  assert.match(
    first.textContent,
    /New local material.*Recorded failure.*Historical scenario: removed/,
  );
  assert.equal(first.querySelector('button'), null);
  assert.equal(
    first.querySelector('a').href,
    base + '/observations#observation=00000006-5555-4555-8555-555555555555',
  );
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(selection)')), selected);
  assert.equal(
    c.requests.length,
    1,
    'sorting and refresh must not inspect or adopt the newest record',
  );
  assert.ok(c.requests.every((request) => request.method === 'GET'));
});

test('recorded previews are directly accessible without selecting runs or inventing scenario targets', async () => {
  for (const locale of ['en', 'zh-CN']) {
    const c = client(resultsHtml({ locale }));
    const data = withObservation();
    const item = data.delivery.evidence.records[0];
    delete item.observation.scenario;
    item.observation.experience = {
      title: 'Retry preview <literal>',
      url: 'http://127.0.0.1:49152/preview?revision=one',
    };
    item.observation.target = {
      identity: 'Isolated candidate',
      revision: 'candidate-manifest-one',
      environment: 'Local responses',
    };
    data.scenarios.groups[0].linked = [];
    await ready(c, data);
    const card = c.get('available-materials-list').children[0];
    assert.equal(card.querySelector('h3').textContent, item.observation.experience.title);
    const anchors = card.querySelectorAll('a');
    const preview = anchors.find((a) => a.href === item.observation.experience.url);
    assert.ok(preview);
    assert.equal(preview.target, '_blank');
    assert.equal(preview.rel, 'noopener noreferrer');
    const feedback = anchors.find((a) => a.href?.includes('observation-digest='));
    assert.equal(
      feedback.href,
      base + '/#observation=' + item.id + '&observation-digest=' + item.recordSha256,
    );
    assert.match(card.textContent, /candidate-manifest-one/);
    assert.match(
      card.textContent,
      locale === 'en'
        ? /current availability and deployed version are not checked/
        : /当前可用性与部署版本未核对/,
    );
    assert.equal(
      c.requests.length,
      1,
      'Rendering never fetches a preview or inspects another record',
    );
    assert.deepEqual(JSON.parse(c.run('JSON.stringify(selection)')), {});
    assert.equal(data.delivery.task.scenarios[0].target, undefined);
    assert.equal(
      card.querySelector('button'),
      null,
      'Unassigned material does not acquire a scenario',
    );
    assert.equal(
      preview.onclick({
        preventDefault() {
          assert.fail('Current explicit preview click is allowed');
        },
      }),
      true,
    );
    assert.equal(c.requests.length, 1);
  }
});

test('preview feedback preserves exact historical identity and is absent without write capability or unambiguous metadata', async () => {
  for (const variant of ['readonly', 'duplicate', 'invalid-digest', 'historical']) {
    const c = client(resultsHtml());
    const data = withObservation();
    const item = data.delivery.evidence.records[0];
    item.observation.experience = {
      title: 'Historical result',
      url: 'https://example.test/preview',
    };
    item.observation.scenario = 'removed';
    if (variant === 'readonly') data.capabilities.allowFeedback = false;
    if (variant === 'duplicate') data.delivery.evidence.records.push(structuredClone(item));
    if (variant === 'invalid-digest') item.recordSha256 = 'not-a-digest';
    await ready(c, data);
    const card = c.get('available-materials-list').children[0];
    const links = card.querySelectorAll('a');
    assert.ok(links.some((a) => a.href === item.observation.experience.url));
    assert.equal(
      links.some((a) => a.href?.includes('observation-digest=')),
      variant === 'historical',
    );
    assert.match(card.textContent, /Historical scenario: removed/);
    assert.equal(c.requests.length, 1);
  }
});

test('malformed preview metadata is never turned into links or preferred titles', async () => {
  const bad = [
    { title: 'Untrusted', url: 'javascript:alert(1)' },
    { title: 'Untrusted', url: 'https://user:secret@example.test/' },
    { title: 'Untrusted', url: ' https://example.test/' },
    { title: 'Untrusted', url: 'https://example.test/\npath' },
    { title: 'Untrusted', url: 'https://example.test\\@elsewhere.test/' },
    { title: 'Untrusted', url: 'file:///tmp/preview.html' },
    { title: 'Untrusted', url: 'https://example.test/', extra: true },
    { title: ' ', url: 'https://example.test/' },
    { title: 'x'.repeat(161), url: 'https://example.test/' },
    { title: 'Untrusted', url: 'https://example.test/' + 'x'.repeat(4096) },
    { title: 'Invalid\0title', url: 'https://example.test/' },
  ];
  for (const experience of bad) {
    const c = client(resultsHtml());
    const data = withObservation();
    data.delivery.evidence.records[0].observation.experience = experience;
    await ready(c, data);
    const card = c.get('available-materials-list').children[0];
    assert.equal(
      card.querySelector('h3').textContent,
      data.delivery.evidence.records[0].observation.summary,
    );
    assert.equal(card.querySelectorAll('a').length, 0);
    assert.equal(c.requests.length, 1);
  }
});

test('preview and feedback actions from an earlier result snapshot cannot act after refresh', async () => {
  const c = client(resultsHtml());
  const data = withObservation();
  data.delivery.evidence.records[0].observation.experience = {
    title: 'Original candidate',
    url: 'https://example.test/preview',
  };
  await ready(c, data);
  const previous = c.get('available-materials-list').children[0].querySelectorAll('a');
  assert.equal(previous.length, 2);
  const reloading = c.run('loadResults()');
  for (const link of previous) {
    let prevented = false;
    link.onclick({
      preventDefault() {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
  }
  c.requests[1].respond(withObservation());
  await reloading;
  for (const link of previous) {
    let prevented = false;
    link.onclick({
      preventDefault() {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
  }
  assert.equal(c.requests.length, 2);
  assert.ok(c.requests.every((r) => r.method === 'GET'));
});

test('direct feedback continuation reads exact bytes and refuses missing digests, changed summaries and late task results', async () => {
  for (const mode of ['missing-digest', 'changed', 'late']) {
    const history = feedbackHistory(),
      data = indexedFeedback(selectedReview(), history),
      c = client(resultsHtml());
    data.capabilities = { allowHostTurns: true };
    await ready(c, data);
    const continuing = c.get('scenario-primary').onclick({ preventDefault() {} }),
      read = c.requests.at(-1);
    assert.equal(read.path, base + '/api/feedback/' + history.id);
    const response = structuredClone(history);
    if (mode === 'missing-digest') delete response.latestEventSha256;
    if (mode === 'changed') response.latest.event.update.summary = 'New handling progress';
    if (mode === 'late') {
      const refresh = c.run('loadResults()');
      c.requests.at(-1).respond(structuredClone(data));
      await refresh;
    }
    read.respond(response);
    await continuing;
    assert.equal(c.run('location.href'), undefined, mode);
    assert.equal(c.get('result-feedback-continue').hidden, true, mode);
    assert.ok(
      c.requests.every((request) => request.method === 'GET'),
      mode,
    );
  }
});

test('an observation problem never borrows the currently selected AI work for record-only submission', async () => {
  for (const attached of [false, true]) {
    const c = client(resultsHtml()),
      data = withObservation();
    data.selection.work = otherOperation;
    data.work = {
      request: { input: { id: otherOperation, session: operation } },
      result: { id: otherOperation, state: 'completed' },
      state: 'completed',
      connected: false,
      pending: [],
      events: [],
      continuationBasis: { id: otherOperation, digest: 'f'.repeat(64) },
    };
    const item = data.delivery.evidence.records[0];
    item.observation.experience = {
      title: 'Historical result',
      url: 'https://example.test/preview',
    };
    if (attached) item.observation.operation = operation;
    await ready(c, data);
    const card = c.get('available-materials-list').children[0],
      action = card.querySelectorAll('a').find((a) => a.href.includes('observation-digest='));
    await action.onclick({ preventDefault() {} });
    assert.equal(c.get('result-issue-editor').parentElement, c.get('result-issue-home'));
    c.get('result-issue-actual').value = 'This historical preview has the wrong amount';
    c.get('result-issue-actual').dispatchEvent(new Event('input'));
    const saving = c.get('result-issue-record').onclick(),
      request = c.requests.at(-1),
      input = JSON.parse(request.body);
    assert.equal(request.path, base + '/api/result-feedback');
    assert.equal(
      input.work,
      undefined,
      'A current selection cannot become the owner of another result',
    );
    assert.deepEqual(input.origin, { kind: 'observation', id: item.id, sha256: item.recordSha256 });
    request.respond({
      taskId: 'change',
      id: input.id,
      integrity: 'consistent',
      latest: { sequence: 1 },
      latestEventSha256: 'b'.repeat(64),
      report: {
        id: input.id,
        reportedAt: input.reportedAt,
        actual: input.actual,
        expected:
          'Specific expected behavior was not supplied; investigate it against the original requirement and selected result.',
        reporter: 'Local result reviewer (unverified)',
        resultContext: { origin: input.origin },
      },
    });
    await saving;
    assert.match(c.get('result-issue-status').textContent, /No AI work was requested/);
  }
});

test('scenario problem carries only the exact eligible implementation work into repair availability', async () => {
  const cases = [
    { name: 'matching scenario', scenario: 'primary', linked: true },
    { name: 'task-level delivery', linked: true },
    { name: 'another scenario', scenario: 'other' },
    { name: 'unknown work', state: 'unknown' },
    { name: 'connected work', connected: true },
    { name: 'pending input', pending: [{ id: 'approval' }] },
    { name: 'missing continuation', missingBasis: true },
    { name: 'different continuation identity', mismatchedBasis: true },
    { name: 'design-only task', mode: 'design' },
    { name: 'discovery work', focus: 'discover' },
    { name: 'proposal work', purpose: 'work-item-proposal' },
    {
      name: 'narrowed work item',
      workItem: { id: 'interaction', declarationDigest: 'a'.repeat(64) },
    },
    { name: 'another feedback repair', feedback: 'another-problem' },
    {
      name: 'selected verification',
      verification: { receipt, claim: 'local', digest: 'd'.repeat(64) },
    },
  ];
  for (const item of cases) {
    const c = client(resultsHtml()),
      data = withObservation();
    data.selection.work = otherOperation;
    data.bindings.taskDigest = 'c'.repeat(64);
    data.delivery.task.mode = item.mode ?? 'implementation';
    data.work = {
      request: {
        input: {
          id: otherOperation,
          session: operation,
          focus: item.focus ?? 'build',
          ...(item.scenario ? { scenario: item.scenario } : {}),
          ...Object.fromEntries(
            ['purpose', 'workItem', 'feedback', 'verification']
              .filter((key) => item[key] !== undefined)
              .map((key) => [key, item[key]]),
          ),
        },
      },
      result: { id: otherOperation, state: item.state ?? 'completed' },
      state: item.state ?? 'completed',
      connected: item.connected ?? false,
      pending: item.pending ?? [],
      events: [],
      continuationBasis: item.missingBasis
        ? null
        : { id: item.mismatchedBasis ? operation : otherOperation, digest: 'f'.repeat(64) },
    };
    data.workSelection = { id: otherOperation, digest: 'e'.repeat(64) };
    await ready(c, data);
    await c.get('report-scenario').onclick({ preventDefault() {} });
    const input = JSON.parse(c.run('JSON.stringify(resultIssueDraft.input)'));
    assert.deepEqual(input.origin, {
      kind: 'scenario',
      id: 'primary',
      taskDigest: data.bindings.taskDigest,
    });
    if (item.linked) {
      assert.deepEqual(input.work, data.work.continuationBasis, item.name);
      assert.notEqual(input.work.digest, data.workSelection.digest);
    } else assert.equal(input.work, undefined, item.name);
    c.get('result-issue-actual').value = 'The saved item is absent after refresh';
    c.get('result-issue-actual').dispatchEvent(new Event('input'));
    const checking = c.run('resultIssueCheckAvailability()'),
      request = c.requests.at(-1),
      submitted = JSON.parse(request.body).input;
    assert.equal(request.path, base + '/api/feedback-repairs/availability');
    assert.deepEqual(submitted.origin, input.origin);
    assert.deepEqual(submitted.work, input.work, item.name);
    request.respond({
      available: Boolean(item.linked),
      original: item.linked ? data.work.continuationBasis : null,
      reason: item.linked ? null : 'No exact original implementation work',
      mode: data.delivery.task.mode,
    });
    await checking;
    assert.equal(c.get('result-issue-submit').disabled, !item.linked, item.name);
    assert.equal(
      c.requests.some((request) => request.path === base + '/api/feedback-repairs'),
      false,
      'Inspecting repair availability never dispatches work',
    );
  }
});

function selectedDeliveryMaterials({ preview = true, outcome = 'inconclusive', version = 2 } = {}) {
  const data = selectedCompletedWork(withObservation(review()));
  data.delivery.task.mode = 'implementation';
  data.receipts.records = [];
  data.work.request.taskId = 'change';
  data.work.request.input.focus = 'build';
  data.work.request.input.expectedDigest = 'a'.repeat(64);
  data.work.result.error = null;
  const item = data.delivery.evidence.records[0];
  item.observation.summary = 'Exact selected report';
  item.observation.outcome = outcome;
  item.observation.artifacts = [{ path: 'report.txt', description: 'Recorded report' }];
  if (preview)
    item.observation.experience = {
      title: 'Selected preview <literal>',
      url: 'https://example.test/selected-preview',
    };
  const reference = { id: item.id, sha256: item.recordSha256 };
  const report = {
    version,
    kind: 'clinx-delivery-progress',
    taskId: 'change',
    operation: otherOperation,
    delivery: operation,
    basisDigest: 'a'.repeat(64),
    disposition: 'review',
    summary: 'The report selected this preview and material.',
    remaining: [],
    blockers: [],
    results: [reference],
  };
  data.selectedDelivery = {
    operation: otherOperation,
    delivery: operation,
    progressDigest: 'b'.repeat(64),
    report,
    issue: null,
    results: {
      operation: otherOperation,
      progressDigest: 'b'.repeat(64),
      meaning: 'agent-selected-observations',
      businessAcceptance: 'not-evaluated',
      records: [
        {
          reference: { ...reference },
          observation: structuredClone(item.observation),
          integrity: 'intact',
          localBinding: 'matches',
          remoteState: 'not-checked',
          issues: [],
        },
      ],
    },
  };
  return data;
}

test('exact report-selected previews lead results without asking for a run and never select newer task materials', async () => {
  for (const locale of ['en', 'zh-CN'])
    for (const version of [2, 3]) {
      const c = client(resultsHtml({ locale }), { hash: 'work=' + otherOperation });
      const data = selectedDeliveryMaterials({ version });
      const newer = structuredClone(data.delivery.evidence.records[0]);
      newer.id = '66666666-6666-4666-8666-666666666666';
      newer.observation.summary = 'Unrelated newest material';
      newer.observation.observedAt = '2026-10-14T10:00:00Z';
      newer.observation.experience = {
        title: 'Unrelated preview',
        url: 'https://example.test/newer',
      };
      data.delivery.evidence.records.push(newer);
      await ready(c, data);
      const card = c.get('selected-results-list').children[0];
      assert.equal(card.dataset.observation, observation);
      assert.equal(card.querySelector('h3').textContent, 'Selected preview <literal>');
      assert.equal(c.get('selected-results-list').children.length, 1);
      assert.equal(c.get('available-materials-list').children.length, 1);
      assert.equal(c.get('available-materials-list').children[0].dataset.observation, newer.id);
      assert.equal(c.get('review-next').hidden, true);
      assert.equal(
        c.get('review-next-inline').textContent,
        locale === 'en' ? 'View selected preview' : '查看本次预览',
      );
      assert.equal(c.get('review-check-state').dataset.state, 'unselected');
      const preview = card
        .querySelectorAll('a')
        .find((a) => a.href === 'https://example.test/selected-preview');
      assert.equal(preview.target, '_blank');
      assert.equal(preview.rel, 'noopener noreferrer');
      assert.equal(c.requests.length, 1, 'Projection does not probe previews or send work');
      assert.equal(JSON.parse(c.run('JSON.stringify(selection)')).work, otherOperation);
      assert.equal(data.delivery.receipt.verdict, null);
    }
});

test('selected logs and reports are readable materials, never promoted to an experience entry', async () => {
  const c = client(resultsHtml()),
    data = selectedDeliveryMaterials({ preview: false });
  await ready(c, data);
  const card = c.get('selected-results-list').children[0];
  assert.equal(card.dataset.kind, 'material');
  assert.match(card.textContent, /Report and evidence.*recorded attachments/);
  assert.doesNotMatch(card.textContent, /Open preview|Recorded experience entry/);
  assert.equal(c.get('review-next-inline').textContent, 'Read selected materials');
  assert.equal(
    card.querySelectorAll('a')[0].href,
    base + '/observations#observation=' + observation,
  );
  assert.equal(c.requests.length, 1);
});

test('a stale or unknown receipt preserves its conclusion while the exact selected preview stays the primary reading action', async () => {
  for (const applicability of ['stale', 'unknown']) {
    const c = client(resultsHtml()),
      data = selectedDeliveryMaterials();
    const selected = selectedReview();
    data.selection.receipt = selected.selection.receipt;
    data.receiptDetails = selected.receiptDetails;
    data.receiptDetails.checks[0].observation = 'pass';
    data.delivery.receipt = {
      ...selected.delivery.receipt,
      verdict: { decision: 'supported', applicability, reasons: ['Original inputs need review'] },
    };
    await ready(c, data);
    assert.equal(c.get('review-check-state').dataset.state, applicability);
    assert.equal(c.get('review-next-inline').textContent, 'View selected preview');
    assert.equal(c.get('review-next').hidden, true);
    assert.equal(c.get('run-checks').href.startsWith(base + '/execution'), true);
    assert.equal(c.requests.length, 1);
  }
});

test('selected results never replace active or unknown work, pending input, or known check failures', async () => {
  const cases = [
    {
      name: 'unknown work',
      patch: (d) => {
        d.work.state = 'unknown';
      },
      action: 'Inspect original work',
    },
    {
      name: 'connected work',
      patch: (d) => {
        d.work.connected = true;
      },
      action: 'Open AI work',
    },
    {
      name: 'pending request',
      patch: (d) => {
        d.work.connected = true;
        d.work.pending = [{}];
      },
      action: 'Open AI request',
    },
    {
      name: 'unknown execution',
      patch: (d) => {
        d.selection.execution = operation;
        d.execution = { request: { input: { id: operation } }, state: 'unknown' };
      },
      action: 'Inspect execution record',
    },
    {
      name: 'failed check',
      patch: (d) => {
        const selected = selectedReview();
        d.selection.receipt = receipt;
        d.receiptDetails = selected.receiptDetails;
        d.delivery.receipt = selected.delivery.receipt;
      },
      action: 'Prepare AI repair',
    },
  ];
  for (const item of cases) {
    const c = client(resultsHtml()),
      data = selectedDeliveryMaterials();
    item.patch(data);
    await ready(c, data);
    assert.equal(c.get('review-next').textContent, item.action, item.name);
    assert.equal(c.get('review-next-inline').hidden, true, item.name);
    assert.equal(c.requests.length, 1);
  }
});

test('remaining work and decisions return to the original delivery without dispatching or asking the user to schedule checks', async () => {
  for (const disposition of ['continue', 'blocked']) {
    const c = client(resultsHtml()),
      data = selectedDeliveryMaterials();
    data.selectedDelivery.report.disposition = disposition;
    data.selectedDelivery.report.remaining = ['Complete the original retry behavior'];
    if (disposition === 'blocked')
      data.selectedDelivery.report.blockers = [
        { kind: 'decision', description: 'Confirm the retry policy' },
      ];
    await ready(c, data);
    assert.equal(c.get('review-next').textContent, 'Review this delivery');
    assert.equal(c.get('review-next').href, base + '/work#delivery=' + operation);
    assert.match(
      c.get('selected-results-progress').textContent,
      /Complete the original retry behavior/,
    );
    assert.equal(c.requests.length, 1);
  }
});

test('invalid selected-result bindings and unavailable originals retain a gap without borrowing another material', async () => {
  const cases = [
    (d) => {
      d.selectedDelivery.results.progressDigest = 'c'.repeat(64);
    },
    (d) => {
      d.selectedDelivery.results.records[0].reference.sha256 = 'd'.repeat(64);
    },
    (d) => {
      d.selectedDelivery.operation = operation;
    },
    (d) => {
      d.selectedDelivery.issue = 'Original delivery changed';
    },
  ];
  for (const patch of cases) {
    const c = client(resultsHtml()),
      data = selectedDeliveryMaterials();
    patch(data);
    await ready(c, data);
    assert.equal(c.get('selected-results-list').children.length, 0);
    assert.ok(c.get('selected-results-status').textContent);
    assert.notEqual(c.get('review-next-inline').textContent, 'View selected preview');
  }
  for (const integrity of ['invalid', 'not-checked']) {
    const c = client(resultsHtml()),
      data = selectedDeliveryMaterials();
    const row = data.selectedDelivery.results.records[0];
    row.integrity = integrity;
    row.observation = null;
    row.issues = ['The original bytes are missing or changed'];
    await ready(c, data);
    const card = c.get('selected-results-list').children[0];
    assert.equal(card.dataset.observation, observation);
    assert.equal(card.dataset.kind, 'unavailable');
    assert.equal(card.querySelectorAll('a').length, 1);
    assert.equal(card.querySelector('a').href, base + '/observations#observation=' + observation);
    assert.equal(
      c.get('available-materials').hidden,
      true,
      'The pinned identity is not substituted by history',
    );
    assert.notEqual(c.get('review-next-inline').textContent, 'View selected preview');
  }
});

test('selected material feedback preserves the exact report reference without claiming this work produced it', async () => {
  const c = client(resultsHtml()),
    data = selectedDeliveryMaterials();
  await ready(c, data);
  const card = c.get('selected-results-list').children[0];
  const action = card.querySelectorAll('a').find((a) => a.href.includes('observation-digest='));
  await action.onclick({ preventDefault() {} });
  assert.equal(c.get('result-issue-editor').parentElement, c.get('result-issue-home'));
  c.get('result-issue-actual').value = 'The selected preview still loses the retry input';
  c.get('result-issue-actual').dispatchEvent(new Event('input'));
  const saving = c.get('result-issue-record').onclick(),
    request = c.requests.at(-1);
  const input = JSON.parse(request.body);
  assert.equal(request.path, base + '/api/result-feedback');
  assert.deepEqual(input.origin, { kind: 'observation', id: observation, sha256: 'e'.repeat(64) });
  assert.equal(input.work, undefined);
  request.respond({
    taskId: 'change',
    id: input.id,
    integrity: 'consistent',
    latest: { sequence: 1 },
    latestEventSha256: 'b'.repeat(64),
    report: {
      id: input.id,
      reportedAt: input.reportedAt,
      actual: input.actual,
      expected:
        'Specific expected behavior was not supplied; investigate it against the original requirement and selected result.',
      reporter: 'Local result reviewer (unverified)',
      resultContext: { origin: input.origin },
    },
  });
  await saving;
  assert.match(c.get('result-issue-status').textContent, /No AI work was requested/);
});

test('refresh hides selected material actions and old references cannot reopen a preview or submit feedback', async () => {
  const c = client(resultsHtml()),
    data = selectedDeliveryMaterials();
  await ready(c, data);
  const card = c.get('selected-results-list').children[0];
  const preview = card.querySelectorAll('a').find((a) => a.href.startsWith('https:'));
  const feedback = card.querySelectorAll('a').find((a) => a.href.includes('observation-digest='));
  const refresh = c.get('results-retry').onclick();
  assert.equal(c.get('selected-results').hidden, true);
  let prevented = 0;
  preview.onclick({
    preventDefault() {
      prevented++;
    },
  });
  feedback.onclick({
    preventDefault() {
      prevented++;
    },
  });
  assert.equal(prevented, 2);
  c.requests.at(-1).respond(review());
  await refresh;
  assert.equal(c.get('selected-results').hidden, true);
  assert.equal(c.requests.length, 2);
});

function nativeDeliveryResults({
  preview = true,
  state = 'complete',
  outcome = 'inconclusive',
} = {}) {
  const data = selectedDeliveryMaterials({ preview, outcome }),
    records = data.selectedDelivery.results.records;
  const report = {
    version: 1,
    kind: 'clinx-goal-results',
    taskId: 'change',
    delivery: operation,
    summary: 'Actual native output <literal>',
    results: records.map((row) => ({ ...row.reference })),
  };
  const turn = {
    turnId: 'real-native-turn',
    state: 'completed',
    itemsView: 'full',
    digest: 'd'.repeat(64),
    observedAt: '2026-10-13T10:00:00Z',
    errorPresent: false,
    output: {
      messages: [
        {
          id: 'real-native-message',
          phase: 'final_answer',
          text: JSON.stringify(report),
          truncated: false,
        },
      ],
      incomplete: false,
    },
    issue: null,
  };
  data.selection = { ...data.selection, work: null, delivery: operation };
  data.work = null;
  data.workSelection = null;
  data.selectedDelivery = null;
  data.nativeGoal = {
    version: 1,
    driver: 'native-goal',
    taskId: 'change',
    delivery: operation,
    requestDigest: 'a'.repeat(64),
    nativeRequestDigest: 'b'.repeat(64),
    threadId: otherOperation,
    goalIdentityDigest: 'c'.repeat(64),
    state,
    goal: { threadId: otherOperation, status: state === 'unknown' ? 'active' : state },
    observedAt: '2026-10-13T10:00:00Z',
    nativeIssue: state === 'unknown' ? 'Native outcome unknown' : null,
    historyComplete: true,
    historyIssue: null,
    turns: [turn],
    selectedResults: [
      {
        origin: {
          kind: 'native-goal-turn',
          delivery: operation,
          threadId: otherOperation,
          goalIdentityDigest: 'c'.repeat(64),
          requestDigest: 'b'.repeat(64),
          turnId: turn.turnId,
          turnDigest: turn.digest,
          messageId: 'real-native-message',
        },
        reportDigest: 'f'.repeat(64),
        report,
        records,
        meaning: 'agent-selected-observations',
        businessAcceptance: 'not-evaluated',
      },
    ],
    executed: false,
  };
  return data;
}

test('hiding an exact result declaration preserves surrounding code indentation, prose bytes and the complete original reply', async () => {
  const data = nativeDeliveryResults();
  const turn = data.nativeGoal.turns[0];
  const message = turn.output.messages[0];
  const prefix = '    *literal*  \n    print("<keep> & value")\n\n';
  const suffix = '\n\n## Follow-up\n\nKeep this exact wording.  \nAnd this line.\n';
  const declaration =
    '```clinx-goal-results\n' + JSON.stringify(data.nativeGoal.selectedResults[0].report) + '\n```';
  const original = prefix + declaration + suffix;
  message.text = original;
  data.selection.goalTurn = turn.turnId;
  const c = client(resultsHtml(), {
    hash: 'delivery=' + operation + '&goalTurn=' + turn.turnId,
  });
  await ready(c, data);
  const panel = c.get('native-goal-output').children[0];
  assert.equal(panel.open, true);
  const body = panel.children.find((node) => node.className === 'goal-message-body');
  assert.ok(body);
  const code = body.querySelector('pre').querySelector('code');
  assert.equal(code.textContent.split('\n')[0], '*literal*  ');
  assert.match(code.textContent, /print\("<keep> & value"\)/);
  assert.equal(body.querySelector('em'), null, 'Literal asterisks remain code, not emphasis');
  assert.equal(body.querySelector('h3').textContent, 'Follow-up');
  assert.match(body.textContent, /Keep this exact wording/);
  assert.doesNotMatch(body.textContent, /clinx-goal-results/);
  assert.equal(
    c.run(
      'nativeGoalMessagePresentation(nativeGoalResultsView(currentResults), currentResults.nativeGoal.turns[0], currentResults.nativeGoal.turns[0].output.messages[0])',
    ),
    prefix + suffix,
    'Only the exact declaration is removed; every surrounding character is retained',
  );
  const source = panel.children.find((node) => node.className === 'goal-turn-source');
  assert.equal(source.querySelector('pre').textContent, original);
  assert.equal(c.requests.length, 1);
  assert.ok(c.requests.every(({ method }) => method === 'GET'));
});

test('native delivery URL requests exact goal results and never combines it with a legacy work selector', async () => {
  const c = client(resultsHtml(), { hash: 'delivery=' + operation });
  await ready(c, nativeDeliveryResults());
  assert.equal(c.requests[0].path, base + '/api/results?delivery=' + operation);
  assert.equal(JSON.parse(c.run('JSON.stringify(selection)')).delivery, operation);
  assert.equal(c.get('native-goal-original').href, base + '/work#delivery=' + operation);
  assert.equal(c.get('work-panel').hidden, true);
  const conflicting = client(resultsHtml(), {
    hash: 'delivery=' + operation + '&work=' + otherOperation,
  });
  await tick();
  assert.equal(conflicting.requests.length, 0);
  assert.match(conflicting.get('results-error').textContent, /one exact delivery or work/);
});
test('completed native replies expose selected previews and ordinary reports without requiring a new plan', async () => {
  for (const locale of ['en', 'zh-CN'])
    for (const preview of [true, false]) {
      const c = client(resultsHtml({ locale }), { hash: 'delivery=' + operation }),
        data = nativeDeliveryResults({ preview });
      await ready(c, data);
      assert.equal(c.get('native-goal-results').hidden, false);
      assert.equal(c.get('native-goal-output').children.length, 1);
      assert.match(c.get('native-goal-output').textContent, /real-native-turn/);
      const card = c.get('native-goal-materials').querySelector('article');
      assert.equal(card.dataset.observation, observation);
      assert.equal(card.dataset.kind, preview ? 'preview' : 'material');
      assert.equal(
        c.get('review-next-inline').textContent,
        preview
          ? locale === 'en'
            ? 'View selected preview'
            : '查看本次预览'
          : locale === 'en'
            ? 'Read selected materials'
            : '阅读本次材料',
      );
      assert.equal(c.get('review-check-state').dataset.state, 'unselected');
      assert.equal(c.get('available-materials-list').children.length, 0);
      assert.equal(c.requests.length, 1);
      if (!preview)
        assert.equal(
          card.querySelectorAll('a').some((link) => link.href.startsWith('https:')),
          false,
        );
    }
});

function nativePreviewFor(delivery, material, title) {
  const data = nativeDeliveryResults(),
    goal = data.nativeGoal,
    selected = goal.selectedResults[0],
    record = data.delivery.evidence.records[0];
  data.selection.delivery = delivery;
  goal.delivery = delivery;
  selected.origin.delivery = delivery;
  selected.report.delivery = delivery;
  record.id = material;
  record.observation.experience = { title, url: 'https://example.test/' + material };
  record.observation.summary = title;
  selected.report.results[0].id = material;
  selected.records[0].reference.id = material;
  selected.records[0].observation = structuredClone(record.observation);
  goal.turns[0].output.messages[0].text = JSON.stringify(selected.report);
  data.candidates = { selection: { kind: 'none' }, records: [], issues: [], truncated: false };
  return data;
}

test('two native goals on the same task keep the current exact preview above an empty candidate picker without inheriting an old selection', async () => {
  const laterMaterial = '66666666-6666-4666-8666-666666666666',
    first = nativePreviewFor(operation, observation, 'Original goal preview'),
    second = nativePreviewFor(otherOperation, laterMaterial, 'Current goal preview');
  first.delivery.evidence.records[0].observation.observedAt = '2026-10-15T10:00:00Z';
  second.delivery.evidence.records[0].observation.observedAt = '2026-10-14T10:00:00Z';
  const history = [first.delivery.evidence.records[0], second.delivery.evidence.records[0]];
  first.delivery.evidence.records = structuredClone(history);
  second.delivery.evidence.records = structuredClone(history);
  for (const locale of ['en', 'zh-CN']) {
    const storage = new Map(),
      html = resultsHtml({ locale });
    const previous = client(html, { hash: 'delivery=' + operation, storage });
    await ready(previous, structuredClone(first));
    assert.equal(previous.get('candidate-results').hidden, true);
    assert.equal(
      previous.get('native-goal-materials').querySelector('article').dataset.observation,
      observation,
    );
    storage.set(
      'clinx-results:' + base + ':fixture',
      JSON.stringify({
        delivery: operation,
        candidate: observation,
        candidateDigest: 'a'.repeat(64),
        observation,
        observationDigest: 'b'.repeat(64),
      }),
    );
    const current = client(html, { hash: 'delivery=' + otherOperation, storage });
    assert.equal(current.requests[0].path, base + '/api/results?delivery=' + otherOperation);
    await ready(current, structuredClone(second));
    assert.equal(current.get('candidate-results').hidden, true);
    assert.equal(current.get('native-goal-results').hidden, false);
    const cards = current.get('native-goal-materials').querySelectorAll('article');
    assert.equal(cards.length, 1);
    assert.equal(cards[0].dataset.observation, laterMaterial);
    assert.equal(cards[0].querySelector('h3').textContent, 'Current goal preview');
    const links = cards[0].querySelectorAll('a');
    assert.ok(links.some((link) => link.href === 'https://example.test/' + laterMaterial));
    assert.ok(links.every((link) => link.href !== 'https://example.test/' + observation));
    assert.match(
      cards[0].textContent,
      locale === 'en'
        ? /current availability and deployed version are not checked/
        : /当前可用性与部署版本未核对/,
    );
    assert.match(
      current.get('review-next-inline').textContent,
      locale === 'en' ? /View selected preview/ : /查看本次预览/,
    );
    assert.equal(current.get('review-check-state').dataset.state, 'unselected');
    assert.equal(current.run('selection.candidate'), undefined);
    assert.equal(current.run('selection.observation'), undefined);
  }
});

test('native preview presentation preserves explicit candidate choices and every unresolved original or selection issue', async () => {
  for (const kind of [
    'candidate',
    'observation',
    'candidate issue',
    'material issue',
    'native issue',
    'partial history',
    'changed original',
  ]) {
    const data = nativePreviewFor(operation, observation, 'Current goal preview'),
      params = new URLSearchParams({ delivery: operation });
    if (kind === 'candidate' || kind === 'observation') {
      params.set('candidate', otherOperation);
      params.set('candidateDigest', 'a'.repeat(64));
      data.selection.candidate = otherOperation;
      data.selection.candidateDigest = 'a'.repeat(64);
      data.candidates.selection = {
        kind: 'explicit',
        candidate: { id: otherOperation, digest: 'a'.repeat(64) },
      };
      if (kind === 'observation') {
        params.set('observation', observation);
        params.set('observationDigest', 'b'.repeat(64));
        data.selection.observation = observation;
        data.selection.observationDigest = 'b'.repeat(64);
      }
    }
    if (kind === 'candidate issue')
      data.candidates.issues.push('Candidate original could not be read');
    if (kind === 'material issue')
      data.nativeGoal.selectedResults[0].records[0].issues.push('Original requires review');
    if (kind === 'native issue') data.nativeGoal.nativeIssue = 'Original goal requires review';
    if (kind === 'partial history') data.nativeGoal.historyComplete = false;
    if (kind === 'changed original')
      data.nativeGoal.selectedResults[0].records[0].localBinding = 'changed';
    const c = client(resultsHtml(), { hash: params.toString() });
    await ready(c, data);
    assert.equal(c.get('candidate-results').hidden, false, kind);
    if (kind === 'candidate' || kind === 'observation') {
      assert.equal(c.run('selection.candidate'), otherOperation);
      assert.match(c.get('candidate-selected').textContent, /different result was not substituted/);
    }
  }
});

test('multiple exact native previews remain separate user choices without selecting a first or newest result', async () => {
  const data = nativePreviewFor(operation, observation, 'First recorded preview'),
    another = nativePreviewFor(
      operation,
      '66666666-6666-4666-8666-666666666666',
      'Second recorded preview',
    ),
    selected = data.nativeGoal.selectedResults[0];
  selected.records.push(another.nativeGoal.selectedResults[0].records[0]);
  selected.report.results.push(another.nativeGoal.selectedResults[0].report.results[0]);
  data.nativeGoal.turns[0].output.messages[0].text = JSON.stringify(selected.report);
  const c = client(resultsHtml(), { hash: 'delivery=' + operation });
  await ready(c, data);
  assert.equal(c.get('candidate-results').hidden, true);
  const cards = c.get('native-goal-materials').querySelectorAll('article');
  assert.equal(cards.length, 2);
  assert.deepEqual(
    cards.map((card) => card.dataset.observation),
    [observation, '66666666-6666-4666-8666-666666666666'],
  );
  assert.equal(c.run('selection.candidate'), undefined);
  assert.equal(c.run('selection.observation'), undefined);
  assert.equal(
    c.get('review-next').hidden,
    true,
    'the next action opens the exact list rather than selecting a preview URL',
  );
  assert.equal(c.requests.length, 1);
});

test('active, unknown and blocked native goals keep the same delivery as primary action while retaining historical materials', async () => {
  for (const state of ['active', 'unknown', 'paused', 'blocked', 'usageLimited', 'budgetLimited']) {
    const c = client(resultsHtml(), { hash: 'delivery=' + operation });
    await ready(c, nativeDeliveryResults({ state }));
    assert.equal(c.get('review-next').href, base + '/work#delivery=' + operation);
    assert.equal(c.get('review-next').hidden, false);
    assert.equal(c.get('native-goal-materials').querySelectorAll('article').length, 1);
    assert.doesNotMatch(
      c.get('review-next-title').textContent,
      /completion|completed|Try this|Open this delivery’s recorded preview/,
    );
  }
});
test('malformed native provenance or partial final output cannot borrow selected materials or legacy continuation', async () => {
  for (const mutate of [
    (data) => {
      data.nativeGoal.selectedResults[0].origin.turnId = 'another-turn';
    },
    (data) => {
      data.nativeGoal.selectedResults[0].origin.turnDigest = '0'.repeat(64);
    },
    (data) => {
      data.nativeGoal.turns[0].output.incomplete = true;
    },
    (data) => {
      data.nativeGoal.turns[0].errorPresent = null;
    },
    (data) => {
      data.nativeGoal.selectedResults[0].records[0].reference.sha256 = '0'.repeat(64);
    },
  ]) {
    const c = client(resultsHtml(), { hash: 'delivery=' + operation }),
      data = nativeDeliveryResults();
    mutate(data);
    await ready(c, data);
    assert.equal(c.get('native-goal-materials').querySelectorAll('article').length, 0);
    assert.equal(c.get('review-next').href, base + '/work#delivery=' + operation);
    const continuation = c.run(
      "continuationLink(currentResults,new URLSearchParams({focus:'build'}))",
    );
    assert.equal(continuation, base + '/work#delivery=' + operation);
    assert.equal(c.requests.length, 1);
  }
});
test('native selected material feedback pins the original observation without inventing legacy work', async () => {
  const c = client(resultsHtml(), { hash: 'delivery=' + operation }),
    data = nativeDeliveryResults();
  await ready(c, data);
  const card = c.get('native-goal-materials').querySelector('article');
  const feedback = card
    .querySelectorAll('a')
    .find((link) => link.href.includes('observation-digest='));
  await feedback.onclick({ preventDefault() {} });
  c.get('result-issue-actual').value = 'This goal preview loses my entered text';
  c.get('result-issue-actual').dispatchEvent(new Event('input'));
  const saving = c.get('result-issue-record').onclick(),
    request = c.requests.at(-1),
    input = JSON.parse(request.body);
  assert.equal(request.path, base + '/api/result-feedback');
  assert.deepEqual(input.origin, { kind: 'observation', id: observation, sha256: 'e'.repeat(64) });
  assert.equal(input.work, undefined);
  request.respond({
    taskId: 'change',
    id: input.id,
    integrity: 'consistent',
    latest: { sequence: 1 },
    latestEventSha256: 'b'.repeat(64),
    report: {
      id: input.id,
      reportedAt: input.reportedAt,
      actual: input.actual,
      expected:
        'Specific expected behavior was not supplied; investigate it against the original requirement and selected result.',
      reporter: 'Local result reviewer (unverified)',
      resultContext: { origin: input.origin },
    },
  });
  await saving;
  assert.match(c.get('result-issue-status').textContent, /No AI work was requested/);
});
test('refresh detaches native preview and feedback actions and retains the exact delivery selector', async () => {
  const c = client(resultsHtml(), { hash: 'delivery=' + operation });
  await ready(c, nativeDeliveryResults());
  const card = c.get('native-goal-materials').querySelector('article');
  const preview = card.querySelectorAll('a').find((link) => link.href.startsWith('https:'));
  const feedback = card
    .querySelectorAll('a')
    .find((link) => link.href.includes('observation-digest='));
  const refresh = c.get('results-retry').onclick();
  let prevented = 0;
  assert.equal(c.get('native-goal-results').hidden, true);
  preview.onclick({
    preventDefault() {
      prevented++;
    },
  });
  feedback.onclick({
    preventDefault() {
      prevented++;
    },
  });
  assert.equal(prevented, 2);
  c.requests.at(-1).respond(nativeDeliveryResults());
  await refresh;
  assert.equal(c.requests.at(-1).path, base + '/api/results?delivery=' + operation);
});

test('native history pages keep earlier materials reachable and reload the same snapshot without borrowing another delivery', async () => {
  const first = nativeDeliveryResults();
  first.nativeGoal.page = {
    cursor: 'saved-first-page',
    nextCursor: 'saved-older-page',
    snapshotDigest: '8'.repeat(64),
  };
  first.nativeGoal.selectedResults = [];
  first.nativeGoal.turns[0].output.messages[0].text = 'A later reply with no selected material.';
  first.selection.goalCursor = 'saved-first-page';
  const c = client(resultsHtml(), {
    hash: 'delivery=' + operation + '&goalCursor=saved-first-page',
  });
  await ready(c, first);
  assert.match(c.get('native-goal-materials').textContent, /on this page.*Other saved replies/);
  assert.equal(c.get('candidate-results').hidden, true);
  assert.equal(c.get('native-goal-more').hidden, false);
  assert.match(resultsHtml(), /id="native-goal-more"[^>]*>Find earlier materials<\/button>/);
  assert.equal(JSON.parse(c.run('JSON.stringify(selection)')).goalCursor, 'saved-first-page');
  const staleMore = c.get('native-goal-page').onclick,
    loading = staleMore(),
    request = c.requests.at(-1);
  const query = new URL(request.path, 'http://localhost').searchParams;
  assert.equal(query.get('delivery'), operation);
  assert.equal(query.get('goalCursor'), 'saved-older-page');
  assert.equal(query.has('goalTurn'), false);
  const older = nativeDeliveryResults();
  older.selection.goalCursor = 'saved-older-page';
  older.nativeGoal.page = {
    cursor: 'saved-older-page',
    nextCursor: null,
    snapshotDigest: '8'.repeat(64),
  };
  request.respond(older);
  await loading;
  assert.equal(c.get('native-goal-more').hidden, true);
  assert.match(c.get('native-goal-materials').textContent, /Open preview/);
  const exact = c
    .get('native-goal-materials')
    .querySelectorAll('a')
    .find((link) => /View this result/.test(link.textContent));
  const exactSelection = new URLSearchParams(exact.href.split('#')[1]);
  assert.equal(exactSelection.get('delivery'), operation);
  assert.equal(exactSelection.get('goalTurn'), older.nativeGoal.turns[0].turnId);
  const count = c.requests.length;
  await staleMore();
  assert.equal(
    c.requests.length,
    count,
    'a button from another page cannot replace the current page',
  );
  const reload = client(resultsHtml(), { storage: c.storage });
  assert.equal(
    new URL(reload.requests[0].path, 'http://localhost').searchParams.get('goalCursor'),
    'saved-older-page',
  );
  await ready(reload, older);
  assert.equal(JSON.parse(reload.run('JSON.stringify(selection)')).goalCursor, 'saved-older-page');
  assert.ok(reload.requests.every((request) => request.method === 'GET'));
  const other = client(resultsHtml(), { hash: 'delivery=' + otherOperation, storage: c.storage });
  assert.equal(other.requests[0].path, base + '/api/results?delivery=' + otherOperation);
  other.requests[0].respond(older);
  await tick();
  assert.equal(other.get('results-error').hidden, false);
  assert.match(other.get('results-error').textContent, /differ from this delivery/);
  assert.equal(other.get('native-goal-results').hidden, true);
});

test('native result page and turn links require an explicit delivery and cannot combine or replace their selection', async () => {
  const storage = new Map([
    ['clinx-review-token', 'secret'],
    [
      'clinx-results:' + base + ':secret',
      JSON.stringify({ delivery: operation, goalCursor: 'prior-page' }),
    ],
  ]);
  for (const hash of [
    'goalCursor=saved-page',
    'goalTurn=old-turn',
    'delivery=' + operation + '&goalCursor=page&goalTurn=old-turn',
    'delivery=' + operation + '&goalCursor=page&goalCursor=other',
    'delivery=' + operation + '&goalTurn=../another',
  ]) {
    const c = client(resultsHtml(), { hash, storage: new Map(storage) });
    await tick();
    assert.equal(c.requests.length, 0, hash);
    assert.equal(c.get('results-error').hidden, false);
  }
  const data = nativeDeliveryResults();
  data.selection.goalTurn = data.nativeGoal.turns[0].turnId;
  data.nativeGoal.page = {
    cursor: 'exact-old-turn-page',
    nextCursor: null,
    snapshotDigest: '7'.repeat(64),
  };
  const c = client(resultsHtml(), {
    hash: 'delivery=' + operation + '&goalTurn=' + data.selection.goalTurn,
  });
  await ready(c, data);
  const saved = JSON.parse(c.run('JSON.stringify(selection)'));
  assert.equal(saved.goalCursor, 'exact-old-turn-page');
  assert.equal(saved.goalTurn, undefined);
  const refreshed = c.get('results-retry').onclick();
  const replacement = structuredClone(data);
  replacement.selection.goalTurn = null;
  replacement.selection.goalCursor = 'different-page';
  c.requests.at(-1).respond(replacement);
  await refreshed;
  assert.equal(c.get('results-error').hidden, false);
  assert.equal(JSON.parse(c.run('JSON.stringify(selection)')).goalCursor, 'exact-old-turn-page');
});

test('shortened native display can expose only an exactly matching declaration verified from its complete original', async () => {
  const make = () => {
    const data = nativeDeliveryResults(),
      turn = data.nativeGoal.turns[0],
      source = data.nativeGoal.selectedResults[0];
    turn.output.messages[0].text = 'Long explanation was shortened before its declaration.';
    turn.output.messages[0].truncated = true;
    turn.output.incomplete = true;
    turn.issue =
      'The displayed reply is shortened; selected materials were verified from the complete native original';
    turn.resultDeclaration = {
      messageId: source.origin.messageId,
      reportDigest: source.reportDigest,
    };
    return data;
  };
  const c = client(resultsHtml(), { hash: 'delivery=' + operation });
  await ready(c, make());
  assert.match(c.get('native-goal-materials').textContent, /Open preview/);
  assert.match(c.get('native-goal-output').textContent, /complete native original/);
  for (const mutate of [
    (data) => {
      data.nativeGoal.turns[0].resultDeclaration.reportDigest = '0'.repeat(64);
    },
    (data) => {
      data.nativeGoal.turns[0].resultDeclaration.messageId = 'another-message';
    },
    (data) => {
      data.nativeGoal.turns[0].resultDeclaration = null;
    },
    (data) => {
      delete data.nativeGoal.turns[0].resultDeclaration;
    },
    (data) => {
      data.nativeGoal.turns[0].itemsView = 'summary';
    },
    (data) => {
      data.nativeGoal.turns[0].errorPresent = true;
    },
  ]) {
    const data = make();
    mutate(data);
    const invalid = client(resultsHtml(), { hash: 'delivery=' + operation });
    await ready(invalid, data);
    assert.equal(invalid.get('native-goal-materials').querySelectorAll('a').length, 0);
    assert.match(invalid.get('native-goal-status').textContent, /could not be verified/);
  }
});

function nativeSearchPage(index, { material = false, shortened = false, more = true } = {}) {
  const data = nativeDeliveryResults();
  data.selection.goalCursor = index ? 'search-page-' + index : null;
  data.nativeGoal.threadState = 'idle';
  data.nativeGoal.page = {
    cursor: 'search-page-' + index,
    nextCursor: more ? 'search-page-' + (index + 1) : null,
    snapshotDigest: '7'.repeat(64),
  };
  if (!material) {
    const original = data.nativeGoal.turns[0];
    data.nativeGoal.selectedResults = [];
    data.nativeGoal.turns = Array.from({ length: 8 }, (_, item) => {
      const turn = structuredClone(original);
      turn.turnId = 'page-' + index + '-reply-' + item;
      turn.output.messages[0].id = turn.turnId + '-message';
      turn.output.messages[0].text = 'A complete saved reply with no result declaration.';
      turn.output.messages[0].truncated = shortened;
      turn.output.incomplete = shortened;
      turn.issue = shortened
        ? 'The displayed reply is shortened; its complete native original contains no result declaration'
        : null;
      turn.resultDeclaration = null;
      turn.resultScanComplete = true;
      return turn;
    });
  }
  return data;
}
test('same-page native result links load the exact reply and current page through the shared document click guard', async () => {
  const c = client(resultsHtml(), {
    hash: 'delivery=' + operation + '&goalCursor=search-page-15',
    draftTracking: true,
  });
  const initial = nativeSearchPage(15, { material: true });
  initial.nativeGoal.turns.push(...nativeSearchPage(15).nativeGoal.turns.slice(0, 7));
  await ready(c, initial);
  assert.equal(c.get('native-goal-output').children.length, 8);
  const exact = c
    .get('native-goal-materials')
    .querySelectorAll('a')
    .find((link) => /View this result/.test(link.textContent));
  assert.ok(exact);
  exact.href = new URL(exact.href, 'http://127.0.0.1:43210').href;
  const selected = c.drafts.click(exact);
  assert.ok(
    selected.captureCount >= 2,
    'both shared access and draft capture handlers run before the target',
  );
  assert.equal(selected.event.defaultPrevented, true);
  assert.equal(selected.event.propagationStopped, false);
  assert.equal(c.requests.length, 2);
  const selectedQuery = new URL(c.requests.at(-1).path, 'http://localhost').searchParams;
  assert.deepEqual(Object.fromEntries(selectedQuery), {
    delivery: operation,
    goalTurn: 'real-native-turn',
  });
  const single = nativeSearchPage(15, { material: true, more: false });
  single.selection.goalCursor = null;
  single.selection.goalTurn = 'real-native-turn';
  c.requests.at(-1).respond(single);
  await selected.result;
  assert.equal(c.get('native-goal-output').children.length, 1);
  assert.equal(c.get('native-goal-more').hidden, true);
  assert.match(c.get('native-goal-materials').textContent, /Open preview/);

  const restored = client(resultsHtml(), { storage: c.storage, draftTracking: true });
  const restoredQuery = new URL(restored.requests[0].path, 'http://localhost').searchParams;
  assert.equal(restoredQuery.get('delivery'), operation);
  assert.equal(restoredQuery.get('goalCursor'), single.nativeGoal.page.cursor);
  await ready(restored, {
    ...single,
    selection: { ...single.selection, goalTurn: null, goalCursor: single.nativeGoal.page.cursor },
  });
  assert.equal(restored.requests.length, 1);
  assert.equal(restored.get('native-goal-output').children.length, 1);

  const current = c.drafts.click(c.get('native-goal-current'));
  assert.ok(current.captureCount >= 2);
  assert.equal(current.event.defaultPrevented, true);
  assert.equal(c.requests.length, 3);
  assert.deepEqual(
    Object.fromEntries(new URL(c.requests.at(-1).path, 'http://localhost').searchParams),
    { delivery: operation },
  );
  c.requests.at(-1).respond(nativeSearchPage(0));
  await current.result;
  assert.equal(c.get('native-goal-output').children.length, 8);
  assert.equal(
    c.requests.length,
    3,
    'explicit current-page navigation does not restart automatic material search',
  );
  assert.equal(c.get('native-goal-search-stop').hidden, true);

  const reply = c.get('native-goal-output').querySelectorAll('a')[0];
  const individual = c.drafts.click(reply);
  assert.equal(individual.event.defaultPrevented, true);
  assert.equal(
    new URL(c.requests.at(-1).path, 'http://localhost').searchParams.get('goalTurn'),
    'page-0-reply-0',
  );
  const oneReply = nativeSearchPage(0, { more: false });
  oneReply.selection.goalTurn = 'page-0-reply-0';
  oneReply.nativeGoal.turns = oneReply.nativeGoal.turns.slice(0, 1);
  c.requests.at(-1).respond(oneReply);
  await individual.result;
  assert.equal(c.get('native-goal-output').children.length, 1);

  const stale = c.drafts.click(exact);
  assert.equal(stale.event.defaultPrevented, true);
  assert.equal(
    c.requests.length,
    4,
    'detached earlier result links cannot change a later selection',
  );
});
test('native result links preserve modified clicks and reject stale origins without replacing an unavailable exact reply', async () => {
  const c = client(resultsHtml(), {
    hash: 'delivery=' + operation + '&goalCursor=search-page-15',
    draftTracking: true,
  });
  await ready(c, nativeSearchPage(15, { material: true }));
  const link = c
    .get('native-goal-materials')
    .querySelectorAll('a')
    .find((item) => /View this result/.test(item.textContent));
  const href = link.href;
  for (const init of [
    { metaKey: true },
    { ctrlKey: true },
    { shiftKey: true },
    { altKey: true },
    { button: 1 },
  ]) {
    const clicked = c.drafts.click(link, init);
    assert.ok(clicked.captureCount >= 2);
    assert.equal(clicked.event.defaultPrevented, false);
    assert.equal(c.requests.length, 1);
    assert.equal(link.href, href);
  }
  link.target = '_blank';
  assert.equal(c.drafts.click(link).event.defaultPrevented, false);
  assert.equal(c.requests.length, 1);
  link.target = '';
  assert.equal(c.drafts.click(link, { defaultPrevented: true }).event.defaultPrevented, true);
  assert.equal(c.requests.length, 1, 'a previously cancelled event cannot run the target action');

  link.href = base + '/results#delivery=' + otherOperation + '&goalTurn=real-native-turn';
  assert.equal(c.drafts.click(link).event.defaultPrevented, true);
  assert.equal(c.requests.length, 1, 'a changed link cannot use its former source binding');
  link.href = href;
  const missing = c.drafts.click(link);
  assert.equal(c.requests.length, 2);
  c.requests
    .at(-1)
    .respond(
      { error: 'The exact native turn has not been archived in this history snapshot' },
      400,
    );
  await missing.result;
  assert.match(c.get('results-error').textContent, /exact native turn has not been archived/);
  assert.equal(c.requests.length, 2);
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(selection)')), {
    delivery: operation,
    goalTurn: 'real-native-turn',
  });
  const selectionKey = c.run('selectionKey');
  assert.deepEqual(JSON.parse(c.storage.get(selectionKey)), {
    delivery: operation,
    goalTurn: 'real-native-turn',
  });
  const reloaded = client(resultsHtml(), { storage: c.storage, draftTracking: true });
  assert.equal(
    reloaded.run('selectionKey'),
    selectionKey,
    'reload retains the same verified browser identity',
  );
  assert.deepEqual(
    Object.fromEntries(new URL(reloaded.requests[0].path, 'http://localhost').searchParams),
    { delivery: operation, goalTurn: 'real-native-turn' },
  );
  reloaded.requests[0].respond(
    { error: 'The exact native turn has not been archived in this history snapshot' },
    400,
  );
  await tick();
  assert.equal(
    reloaded.requests.length,
    1,
    'a failed exact selection is never replaced with the current page',
  );
});

test('a bare delivery finds early materials across 121 saved replies without making the user page through logs', async () => {
  const c = client(resultsHtml(), { hash: 'delivery=' + operation });
  await ready(c, nativeSearchPage(0, { shortened: true }));
  assert.equal(c.requests.length, 2, 'the bare delivery begins read-only material lookup');
  assert.equal(c.get('native-goal-search-stop').hidden, false);
  for (let index = 1; index <= 15; index++) {
    const request = c.requests.at(-1),
      query = new URL(request.path, 'http://localhost').searchParams;
    assert.equal(request.method, 'GET');
    assert.equal(query.get('delivery'), operation);
    assert.equal(query.get('goalCursor'), 'search-page-' + index);
    request.respond(nativeSearchPage(index, { material: index === 15, more: index !== 15 }));
    await tick();
  }
  assert.equal(c.requests.length, 16);
  assert.equal(c.get('native-goal-search-stop').hidden, true);
  assert.match(c.get('native-goal-materials').textContent, /Open preview/);
  assert.match(c.get('native-goal-search-status').textContent, /Found recorded materials/);
  const selection = JSON.parse(c.run('JSON.stringify(selection)'));
  assert.equal(selection.goalCursor, 'search-page-15');
  assert.equal(selection.candidate, undefined, 'finding a declaration never adopts a candidate');
  assert.equal(selection.observation, undefined);
  const reload = client(resultsHtml(), { storage: c.storage });
  await ready(reload, nativeSearchPage(15, { material: true, more: false }));
  assert.equal(reload.requests.length, 1);
  assert.equal(
    new URL(reload.requests[0].path, 'http://localhost').searchParams.get('goalCursor'),
    'search-page-15',
  );
});
test('material lookup is cancellable and stops on an unreadable or mismatched source without silently skipping it', async () => {
  const cancelled = client(resultsHtml(), { hash: 'delivery=' + operation });
  await ready(cancelled, nativeSearchPage(0));
  cancelled.get('native-goal-search-stop').onclick();
  cancelled.requests[1].respond(nativeSearchPage(1, { material: true }));
  await tick();
  assert.equal(cancelled.requests.length, 2);
  assert.equal(JSON.parse(cancelled.run('JSON.stringify(selection)')).goalCursor, 'search-page-0');
  assert.match(cancelled.get('native-goal-search-status').textContent, /cancelled/);
  for (const corrupt of ['source', 'snapshot', 'cursor']) {
    const c = client(resultsHtml(), { hash: 'delivery=' + operation });
    await ready(c, nativeSearchPage(0));
    const page = nativeSearchPage(1);
    if (corrupt === 'source') {
      page.nativeGoal.turns[0].resultScanComplete = false;
      page.nativeGoal.turns[0].issue = 'Native turn original changed';
    } else if (corrupt === 'snapshot') page.nativeGoal.page.snapshotDigest = '6'.repeat(64);
    else page.nativeGoal.page.nextCursor = page.nativeGoal.page.cursor;
    c.requests[1].respond(page);
    await tick();
    assert.equal(c.requests.length, 2, corrupt);
    assert.equal(JSON.parse(c.run('JSON.stringify(selection)')).goalCursor, 'search-page-0');
    assert.match(c.get('native-goal-search-status').textContent, /stopped/);
  }
});
test('opening or editing feedback during material lookup preserves the real tracked draft and current page', async () => {
  for (const edit of [false, true]) {
    const c = client(resultsHtml(), { hash: 'delivery=' + operation, draftTracking: true });
    const first = nativeSearchPage(0);
    await ready(c, first);
    assert.equal(c.requests.length, 2);
    const record = first.delivery.evidence.records[0];
    await c.run(
      'startResultIssue(' +
        JSON.stringify({ kind: 'observation', id: record.id, sha256: record.recordSha256 }) +
        ',"Retain this problem",$("native-goal-materials"))',
    );
    if (edit) {
      c.drafts.input(
        c.get('result-issue-actual'),
        'Do not replace this unsaved feedback while reading older results.',
      );
      assert.equal(c.run('window.clinxDraft.hasChanges()'), true);
    }
    c.requests[1].respond(nativeSearchPage(1, { material: true }));
    await tick();
    assert.equal(c.requests.length, 2);
    assert.equal(c.get('result-issue-editor').hidden, false);
    assert.equal(JSON.parse(c.run('JSON.stringify(selection)')).goalCursor, 'search-page-0');
    assert.match(c.get('native-goal-search-status').textContent, /preserve.*feedback/);
    if (edit) {
      assert.match(c.get('result-issue-actual').value, /Do not replace/);
      assert.equal(c.drafts.beforeunload().prevented, true);
    }
  }
});
test('explicit result choices and restored selections never start automatic material lookup', async () => {
  for (const suffix of [
    '&goalCursor=search-page-0',
    '&goalTurn=real-native-turn',
    '&candidate=' + observation + '&candidateDigest=' + 'a'.repeat(64),
    '&observation=' + observation + '&observationDigest=' + 'b'.repeat(64),
    '&candidate=',
    '&observation=',
    '&component=web',
    '&candidate=' + observation + '&candidate=' + otherOperation,
  ]) {
    const c = client(resultsHtml(), { hash: 'delivery=' + operation + suffix });
    if (!c.requests.length) {
      await tick();
      assert.equal(c.requests.length, 0);
      continue;
    }
    const page = nativeSearchPage(0);
    page.selection = {
      ...page.selection,
      ...Object.fromEntries(new URLSearchParams(suffix.slice(1))),
    };
    if (page.selection.goalTurn) {
      page.nativeGoal.turns = nativeDeliveryResults().nativeGoal.turns;
      page.nativeGoal.selectedResults = [];
    }
    c.requests[0].respond(page);
    await tick();
    assert.equal(c.requests.length, 1, suffix);
    assert.equal(c.get('native-goal-search-stop').hidden, true);
  }
  const first = client(resultsHtml(), {
    hash: 'delivery=' + operation + '&goalCursor=search-page-0',
  });
  const initial = nativeSearchPage(0);
  initial.selection.goalCursor = 'search-page-0';
  await ready(first, initial);
  const restored = client(resultsHtml(), { storage: first.storage });
  await ready(restored, initial);
  assert.equal(restored.requests.length, 1);
});

test('single-task HTTP results confirm saved feedback from the loaded task and recover the exact next improvement after reload', async (t) => {
  const cleanups = [];
  const host = await nativeGoalFixture({ after: (cleanup) => cleanups.push(cleanup) });
  const contractPath = join(host.root, 'clinx/tasks/change/contract.json');
  await json(contractPath, {
    ...JSON.parse(await readFile(contractPath, 'utf8')),
    mode: 'design',
    intake: {
      text: 'Deliver a useful reading list and retain its exact result.',
      state: 'needs-review',
    },
  });
  const server = await startReview(host.root, 'change', {
    locale: 'zh-CN',
    allowFeedback: true,
    allowTaskWrites: true,
    allowHostTurns: true,
    allowHostCreate: true,
    allowHostRead: true,
    codexSocket: host.socket,
  });
  t.after(async () => {
    await server.stop();
    for (const cleanup of cleanups.reverse()) await cleanup();
  });
  const address = new URL(server.url),
    token = new URLSearchParams(address.hash.slice(1)).get('token');
  assert.equal(address.pathname, '/', 'exercise the real single-task mount');
  async function wire(path, { method = 'GET', body } = {}) {
    const response = await fetch(address.origin + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        ...(body === undefined
          ? {}
          : { 'Content-Type': 'application/json', Origin: address.origin }),
      },
      ...(body === undefined ? {} : { body }),
    });
    return { status: response.status, value: await response.json() };
  }
  async function call(path, input, expected = 200) {
    const value = await wire(
      path,
      input === undefined ? {} : { method: 'POST', body: JSON.stringify(input) },
    );
    assert.equal(value.status, expected, JSON.stringify(value.value));
    return value.value;
  }
  const prepared = await call('/api/deliveries/preview', {
    driver: 'native-goal',
    source: 'main',
    locale: 'zh-CN',
  });
  const started = await call('/api/deliveries', prepared.delivery.input, 202),
    id = started.id;
  await untilGoal(async () => (await call('/api/deliveries/' + id)).nativeState === 'active');
  const artifact = '.clinx/inbox/consumer-result.txt';
  await put(join(host.root, artifact), 'Original result artifact for the HTTP/client test');
  const material = await addEvidence(await openWorkspace(host.root), 'change', {
    obligations: ['behavior'],
    observedAt: new Date().toISOString(),
    observer: 'Isolated protocol fixture',
    method: 'tool',
    target: { identity: 'Local fixture', revision: id },
    outcome: 'inconclusive',
    summary: 'Exact reading-list result material',
    artifacts: [{ path: artifact, description: 'Original material' }],
    limitations: ['Fixture only; not authenticated-host or business acceptance'],
  });
  host.complete([
    nativeTurn(
      'single-task-final',
      'completed',
      JSON.stringify({
        version: 1,
        kind: 'clinx-goal-results',
        taskId: 'change',
        delivery: id,
        summary: 'The original selected material',
        results: [{ id: material.record.id, sha256: material.recordSha256 }],
      }),
    ),
  ]);
  await untilGoal(async () => {
    const value = await call('/api/deliveries/' + id);
    return (
      value.state === 'awaiting-review' &&
      value.nativeState === 'complete' &&
      value.nativeGoal.turns.length === 1
    );
  });
  const page = await fetch(address.origin + '/results', {
    headers: { Authorization: 'Bearer ' + token },
  });
  assert.equal(page.status, 200);
  const html = await page.text();
  const c = client(html, { pathname: '/results', hash: 'delivery=' + id, draftTracking: true });
  async function relay(request) {
    const response = await wire(request.path, {
      method: request.method,
      ...(request.body === undefined ? {} : { body: request.body }),
    });
    assert.equal(response.status, 200, JSON.stringify(response.value));
    request.respond(response.value, response.status);
    return response.value;
  }
  async function readInitialResult(view) {
    const selected = view.requests.find(
      (request) => request.path === '/api/results?delivery=' + id,
    );
    assert.ok(selected, 'the page requests its exact selected delivery');
    assert.equal(selected.method, 'GET');
    const summaries = view.requests.filter((request) => request.path === '/api/work-summary');
    assert.ok(summaries.every((request) => request.method === 'GET'));
    const [value] = await Promise.all([relay(selected), ...summaries.map(relay)]);
    return value;
  }
  const result = await readInitialResult(c);
  await tick();
  assert.equal(c.run('resultIssueTask()'), 'change');
  function feedbackLink(view) {
    const link = view
      .get('native-goal-materials')
      .querySelectorAll('a')
      .find((item) => item.className === 'selected-result-feedback');
    assert.ok(link, 'the actual HTTP result renders its material feedback action');
    return link;
  }
  await feedbackLink(c).onclick({ preventDefault() {} });
  c.drafts.input(
    c.get('result-issue-actual'),
    '增加按书名搜索，保留当前受邀成员权限，并核对空、有结果和无结果状态。',
  );
  assert.equal(c.run('window.clinxDraft.hasChanges()'), true);
  assert.equal(c.drafts.beforeunload().prevented, true);
  assert.equal(c.get('result-issue-submit').textContent, '继续修改');
  const initialSelection = c.run('JSON.stringify(selection)');
  function blockedNavigation(view, expectedText) {
    const count = view.requests.length;
    const before = view.run('JSON.stringify(selection)');
    const clicked = view.drafts.click(view.get('native-goal-current'));
    assert.ok(clicked.captureCount >= 2, 'the actual shared document capture handlers run');
    assert.equal(clicked.event.defaultPrevented, true);
    assert.equal(
      view.requests.length,
      count,
      'protected input cannot fetch or switch a result page',
    );
    assert.equal(view.run('JSON.stringify(selection)'), before);
    assert.equal(view.get('result-issue-actual').value, expectedText);
    assert.equal(view.get('result-issue-editor').hidden, false);
    assert.equal(
      view.get('wb-discard-dialog').open,
      false,
      'navigation keeps the draft without a discard replay',
    );
    assert.match(view.get('results-state').textContent, /未保存|尚未确认/);
  }
  blockedNavigation(c, c.get('result-issue-actual').value);
  assert.equal(c.run('JSON.stringify(selection)'), initialSelection);
  const saving = c.get('result-issue-submit').onclick(),
    post = c.requests.at(-1);
  assert.equal(post.path, '/api/result-feedback');
  assert.equal(post.method, 'POST');
  assert.deepEqual(c.navigatedUrls, [], 'pending feedback cannot open preparation');
  assert.equal(
    c.drafts.beforeunload().prevented,
    true,
    'a pending feedback receipt remains protected',
  );
  blockedNavigation(c, c.get('result-issue-actual').value);
  const input = JSON.parse(post.body);
  assert.equal(input.locale, 'zh-CN');
  assert.equal(input.expected, undefined);
  assert.deepEqual(input.origin, {
    kind: 'observation',
    id: material.record.id,
    sha256: material.recordSha256,
  });
  const saved = await relay(post);
  await saving;
  assert.equal(
    c.get('result-issue-actual').closest('form[data-track-draft]').id,
    'result-issue-form',
  );
  assert.equal(c.run('window.clinxDraft.hasChanges()'), false);
  assert.equal(
    c.drafts.beforeunload().prevented,
    false,
    'saved feedback permits the explicit next-improvement link',
  );
  assert.equal(c.run('resultIssueDraft.phase'), 'saved');
  assert.match(c.get('result-issue-status').textContent, /意见已保存/);
  assert.deepEqual(c.navigatedUrls, [c.get('result-issue-next-delivery').href]);
  assert.equal(c.get('result-issue-next-delivery').hidden, false);
  const next = new URL(c.get('result-issue-next-delivery').href, address.origin);
  assert.equal(next.pathname, '/work');
  const selection = new URLSearchParams(next.hash.slice(1));
  assert.equal(selection.get('delivery'), 'prepare');
  assert.equal(selection.get('focus'), 'build');
  const reference = JSON.parse(selection.get('feedbackContinuation'));
  assert.deepEqual(reference, {
    ...result.nativeGoal.feedbackContinuationBasis,
    originalTurn: {
      turnId: result.nativeGoal.selectedResults[0].origin.turnId,
      turnDigest: result.nativeGoal.selectedResults[0].origin.turnDigest,
    },
    feedback: saved.id,
    selection: { sequence: saved.latest.sequence, digest: saved.latestEventSha256 },
  });
  const nextPreview = await call('/api/deliveries/preview', {
    driver: 'native-goal',
    locale: 'zh-CN',
    feedbackContinuation: reference,
  });
  assert.deepEqual(nextPreview.delivery.input.selection.feedbackContinuation, reference);
  assert.equal(
    host.calls.filter(
      (item) => item.method === 'thread/goal/set' && item.params.objective !== undefined,
    ).length,
    1,
    'saving feedback and reviewing its next scope never start another native goal',
  );

  const afterSaved = c.drafts.click(c.get('native-goal-current'));
  assert.ok(afterSaved.captureCount >= 2);
  assert.equal(afterSaved.event.defaultPrevented, true);
  const currentRead = c.requests.at(-1);
  assert.equal(currentRead.path, '/api/results?delivery=' + id);
  assert.equal(currentRead.method, 'GET');
  await relay(currentRead);
  await afterSaved.result;
  assert.equal(c.get('native-goal-output').children.length, 1);
  assert.equal(c.run('resultIssueDraft.phase'), 'saved');
  assert.equal(c.run('window.clinxDraft.hasChanges()'), false);

  const reloaded = client(html, {
    pathname: '/results',
    hash: 'delivery=' + id,
    storage: c.storage,
    draftTracking: true,
  });
  await readInitialResult(reloaded);
  await tick();
  const recovering = feedbackLink(reloaded).onclick({ preventDefault() {} }),
    originalRead = reloaded.requests.at(-1);
  assert.equal(originalRead.path, '/api/feedback/' + saved.id);
  assert.equal(originalRead.method, 'GET');
  const original = await call(originalRead.path);
  originalRead.respond({ ...original, taskId: 'another-task' });
  await recovering;
  assert.equal(
    reloaded.get('result-issue-next-delivery').hidden,
    true,
    'a receipt cannot establish its own task identity',
  );
  assert.match(reloaded.get('result-issue-status').textContent, /无法核对|无法确认/);
  assert.equal(reloaded.run('resultIssueDraft.input.id'), saved.id);
  assert.equal(
    reloaded.drafts.beforeunload().prevented,
    true,
    'a wrong-task receipt cannot mark a restored draft saved',
  );

  const readingAgain = reloaded.get('result-issue-recover').onclick();
  await relay(reloaded.requests.at(-1));
  await readingAgain;
  assert.equal(reloaded.get('result-issue-next-delivery').hidden, false);
  assert.equal(
    reloaded.get('result-issue-next-delivery').href,
    c.get('result-issue-next-delivery').href,
  );
  assert.equal(reloaded.run('resultIssueDraft.input.id'), saved.id);
  assert.equal(
    reloaded.drafts.beforeunload().prevented,
    false,
    'confirmed reload recovery restores the saved baseline',
  );
  assert.ok(reloaded.requests.every((request) => request.method === 'GET'));
  assert.deepEqual(reloaded.navigatedUrls, [], 'restored receipts do not resume navigation');
  assert.equal(c.requests.filter((request) => request.method === 'POST').length, 1);

  reloaded.get('result-issue-new').onclick();
  assert.equal(reloaded.get('result-issue-actual').value, '');
  assert.equal(
    reloaded.drafts.beforeunload().prevented,
    false,
    'an empty new problem has no unsaved text',
  );
  reloaded.drafts.input(
    reloaded.get('result-issue-actual'),
    '第二条受控问题：保留无搜索结果时的提示。',
  );
  assert.equal(reloaded.drafts.beforeunload().prevented, true);
  const saveAgain = reloaded.get('result-issue-submit').onclick(),
    secondPost = reloaded.requests.at(-1);
  assert.equal(secondPost.path, '/api/result-feedback');
  const secondSaved = await wire(secondPost.path, {
    method: secondPost.method,
    body: secondPost.body,
  });
  assert.equal(secondSaved.status, 200);
  secondPost.reject(Error('response lost after the real HTTP save'));
  await saveAgain;
  assert.equal(reloaded.run('resultIssueDraft.phase'), 'pending');
  assert.equal(reloaded.get('result-issue-next-delivery').hidden, true);
  assert.equal(
    reloaded.drafts.beforeunload().prevented,
    true,
    'a lost receipt retains the problem and leave guard',
  );
  blockedNavigation(reloaded, reloaded.get('result-issue-actual').value);
  const recoverAgain = reloaded.get('result-issue-recover').onclick();
  await relay(reloaded.requests.at(-1));
  await recoverAgain;
  assert.equal(reloaded.run('resultIssueDraft.input.id'), secondSaved.value.id);
  assert.deepEqual(reloaded.navigatedUrls, [], 'lost-response recovery leaves the result open');
  assert.equal(reloaded.get('result-issue-next-delivery').hidden, false);
  assert.equal(reloaded.drafts.beforeunload().prevented, false);
  assert.equal(
    reloaded.requests.filter((request) => request.method === 'POST').length,
    1,
    'recovery reads the exact feedback and never resubmits',
  );
  reloaded.get('result-issue-new').onclick();
  assert.equal(reloaded.drafts.beforeunload().prevented, false);

  const unknownTask = client(html, { pathname: '/results', hash: 'delivery=' + id });
  assert.equal(unknownTask.run('resultIssueTaskMatches("change")'), false);
  const conflictingRoute = client(html, {
    pathname: '/tasks/another-task/results',
    hash: 'delivery=' + id,
  });
  const conflictingResultRead = conflictingRoute.requests.find(
    (request) => request.path === '/tasks/another-task/api/results?delivery=' + id,
  );
  assert.ok(conflictingResultRead);
  conflictingResultRead.respond(result);
  await tick();
  assert.equal(
    conflictingRoute.run('resultIssueTaskMatches("change")'),
    false,
    'a route and independently loaded task must agree',
  );
});

test('result reading and feedback have persistent neighboring regions while verification starts disclosed on demand', () => {
  for (const locale of ['en', 'zh-CN']) {
    const document = parse(resultsHtml({ locale }));
    const ids = new Map();
    const visit = (node) => {
      const id = node.attrs?.find((attribute) => attribute.name === 'id')?.value;
      if (id) {
        assert.equal(ids.has(id), false, 'Every interactive result element has one owner: ' + id);
        ids.set(id, node);
      }
      for (const child of node.childNodes ?? []) visit(child);
    };
    visit(document);
    const within = (id, parent) => {
      for (let node = ids.get(id); node; node = node.parentNode)
        if (node === ids.get(parent)) return true;
      return false;
    };
    assert.equal(ids.get('results-discussion').tagName, 'aside');
    assert.equal(within('results-title', 'results-work-heading'), true);
    assert.equal(
      ids.get('results-work-home').childNodes.find((node) => node.nodeName === '#text').value,
      locale === 'en' ? 'Work record' : '工作记录',
    );
    assert.equal(within('results-reading-status', 'results-work-heading'), true);
    for (const id of [
      'candidate-results',
      'native-goal-results',
      'selected-results',
      'work-panel',
    ]) {
      assert.equal(
        within(id, 'results-reading-content'),
        true,
        id + ' belongs to the reading region',
      );
      assert.equal(
        within(id, 'results-verification'),
        false,
        id + ' is not hidden behind verification',
      );
    }
    assert.equal(within('result-issue-editor', 'results-discussion'), true);
    assert.equal(
      within('result-issue-editor', 'results-content'),
      false,
      'Reloading results keeps the feedback region',
    );
    assert.equal(within('review-next', 'results-discussion'), true);
    assert.equal(ids.get('results-verification').tagName, 'details');
    assert.equal(
      ids.get('results-verification').attrs.some((attribute) => attribute.name === 'open'),
      false,
    );
    assert.equal(within('check-panel', 'results-verification'), true);
    assert.equal(within('business-panel', 'results-verification'), true);
  }
});

test('reading a selected report shows its complete Markdown summary instead of truncating it into a title', async () => {
  const data = nativeDeliveryResults({ preview: false });
  const summary =
    '## Review findings\n\n' +
    'The recorded retry behavior still needs a clearer explanation. '.repeat(16) +
    '\n\n**The final paragraph must remain visible.**\n\n    <original> & literal\n';
  data.nativeGoal.selectedResults[0].records[0].observation.summary = summary;
  data.candidates = {
    selection: { kind: 'none' },
    records: [],
    history: [],
    issues: [],
    truncated: false,
  };
  const c = client(resultsHtml(), { hash: 'delivery=' + operation });
  await ready(c, data);
  const card = c.get('native-goal-materials').querySelector('article');
  const body = card.children.find((element) => element.className === 'selected-material-body');
  assert.ok(body);
  assert.equal(body.querySelector('h3').textContent, 'Review findings');
  assert.match(body.textContent, /The final paragraph must remain visible/);
  assert.equal(
    c.get('candidate-results').hidden,
    true,
    'A verified report does not need an empty experience picker',
  );
  assert.match(body.querySelector('pre').querySelector('code').textContent, /<original> & literal/);
  assert.equal(card.dataset.observation, observation);
  assert.equal(
    card.querySelectorAll('a').some((anchor) => anchor.href.startsWith('https:')),
    false,
  );
  assert.equal(c.get('results-reading-status').dataset.state, 'review');
  assert.equal(c.requests.length, 1);
  assert.ok(c.requests.every(({ method }) => method === 'GET'));
});

test('a readable saved final reply opens in the main reader while its exact original stays available', async () => {
  const data = nativeDeliveryResults({ preview: false });
  const message = data.nativeGoal.turns[0].output.messages[0];
  const fence = String.fromCharCode(96).repeat(3);
  message.text =
    '# What changed\n\nThe retry interaction now explains its next step.\n\n' +
    fence +
    'clinx-goal-results\n' +
    JSON.stringify(data.nativeGoal.selectedResults[0].report) +
    '\n' +
    fence +
    '\n\nPlease review the wording before another change.\n';
  const c = client(resultsHtml(), { hash: 'delivery=' + operation });
  await ready(c, data);
  const reply = c.get('native-goal-output').children[0];
  assert.equal(
    reply.open,
    true,
    'The final answer is readable without opening a protocol disclosure',
  );
  const body = reply.children.find((element) => element.className === 'goal-message-body');
  assert.match(body.textContent, /The retry interaction now explains/);
  assert.doesNotMatch(body.textContent, /clinx-goal-results/);
  const source = reply.children.find((element) => element.className === 'goal-turn-source');
  assert.equal(source.querySelector('pre').textContent, message.text);
  assert.equal(c.get('results-current-work').href, base + '/work#delivery=' + operation);
  assert.equal(c.get('results-title').textContent, data.delivery.task.title);
  assert.equal(c.requests.length, 1);
});

test('the reading header keeps exact work context and distinguishes ongoing, blocked and unknown native states', async () => {
  for (const [state, expected] of [
    ['complete', 'review'],
    ['active', 'working'],
    ['blocked', 'attention'],
    ['unknown', 'unknown'],
  ]) {
    const c = client(resultsHtml(), { hash: 'delivery=' + operation });
    const data = nativeDeliveryResults({ state });
    await ready(c, data);
    assert.equal(c.get('results-reading-status').dataset.state, expected);
    assert.equal(c.get('results-title').textContent, data.delivery.task.title);
    assert.equal(c.get('results-current-work').href, base + '/work#delivery=' + operation);
    assert.match(c.get('results-version-identity').textContent, new RegExp(operation));
    assert.doesNotMatch(c.get('results-reading-status').textContent, /accepted|deployed|verified/i);
    assert.equal(c.requests.length, 1);
    assert.ok(c.requests.every(({ method }) => method === 'GET'));
  }
});

test('a failed reread withdraws result status while preserving the neighboring feedback and its exact origin', async () => {
  const data = nativeDeliveryResults();
  const c = client(resultsHtml(), { hash: 'delivery=' + operation });
  await ready(c, data);
  const card = c.get('native-goal-materials').querySelector('article');
  const feedback = card
    .querySelectorAll('a')
    .find((anchor) => anchor.className === 'selected-result-feedback');
  await feedback.onclick({ preventDefault() {} });
  c.get('result-issue-actual').value = 'Keep this opinion beside the result while reconnecting.';
  c.get('result-issue-actual').dispatchEvent(new Event('input'));
  const original = c.run('JSON.stringify(resultIssueDraft.input.origin)');
  assert.equal(c.get('result-issue-editor').parentElement, c.get('result-issue-home'));
  const refresh = c.get('results-retry').onclick();
  assert.equal(c.get('results-reading-status').dataset.state, 'loading');
  c.requests.at(-1).reject(new Error('The result read was interrupted'));
  await refresh;
  assert.equal(c.get('results-reading-status').dataset.state, 'unknown');
  assert.equal(c.get('results-title').textContent, data.delivery.task.title);
  assert.equal(c.get('results-content').hidden, true);
  assert.equal(c.get('result-issue-editor').hidden, false);
  assert.equal(c.get('result-issue-editor').isConnected, true);
  assert.equal(c.get('result-issue-editor').parentElement, c.get('result-issue-home'));
  assert.equal(
    c.get('result-issue-actual').value,
    'Keep this opinion beside the result while reconnecting.',
  );
  assert.equal(c.run('JSON.stringify(resultIssueDraft.input.origin)'), original);
  assert.equal(c.requests.length, 2);
  assert.ok(c.requests.every(({ method }) => method === 'GET'));
});

test('a retained unknown feedback submission is discoverable in the discussion rail and recovers read-only', async () => {
  const data = nativeDeliveryResults();
  data.nativeGoal.threadState = 'idle';
  data.nativeGoal.feedbackContinuationBasis = {
    delivery: operation,
    requestDigest: data.nativeGoal.requestDigest,
    nativeRequestDigest: data.nativeGoal.nativeRequestDigest,
    goalIdentityDigest: data.nativeGoal.goalIdentityDigest,
  };
  const c = client(resultsHtml(), { hash: 'delivery=' + operation });
  await ready(c, data);
  const card = c.get('native-goal-materials').querySelector('article');
  await card
    .querySelectorAll('a')
    .find((anchor) => anchor.className === 'selected-result-feedback')
    .onclick({ preventDefault() {} });
  c.get('result-issue-actual').value =
    'Improve this exact result, preserving the original wording.';
  c.get('result-issue-actual').dispatchEvent(new Event('input'));
  const saving = c.get('result-issue-submit').onclick();
  const request = c.requests.at(-1);
  assert.equal(request.path, base + '/api/result-feedback');
  const input = JSON.parse(request.body);
  request.reject(new Error('The response was lost after saving'));
  await saving;
  assert.equal(c.run('resultIssueDraft.phase'), 'pending');
  assert.equal(c.navigatedUrls.length, 0);
  c.get('result-issue-close').onclick();
  assert.equal(c.get('results-discussion-resume').hidden, false);

  const reloaded = client(resultsHtml(), { hash: 'delivery=' + operation, storage: c.storage });
  const readOnly = JSON.parse(JSON.stringify(data));
  readOnly.capabilities.allowFeedback = false;
  await ready(reloaded, readOnly);
  assert.equal(reloaded.requests.length, 1, 'Discovering a retained draft does not replay it');
  assert.equal(reloaded.get('results-discussion-resume').hidden, false);
  const recovering = reloaded.get('results-discussion-resume').onclick();
  const read = reloaded.requests.at(-1);
  assert.equal(read.method, 'GET');
  assert.equal(read.path, base + '/api/feedback/' + input.id);
  read.respond({
    taskId: 'change',
    id: input.id,
    integrity: 'consistent',
    recordedState: 'open',
    latest: { sequence: 1 },
    latestEventSha256: '9'.repeat(64),
    report: {
      id: input.id,
      reportedAt: input.reportedAt,
      actual: input.actual,
      expected:
        'Specific expected behavior was not supplied; investigate it against the original requirement and selected result.',
      reporter: 'Local result reviewer (unverified)',
      resultContext: { origin: input.origin },
    },
  });
  await recovering;
  assert.equal(reloaded.run('resultIssueDraft.phase'), 'saved');
  assert.equal(
    reloaded.get('result-issue-new').disabled,
    true,
    'Readonly recovery does not offer a new feedback write',
  );
  assert.equal(
    reloaded.get('result-issue-editor').parentElement,
    reloaded.get('result-issue-home'),
  );
  assert.equal(reloaded.get('result-issue-actual').value, input.actual);
  assert.deepEqual(
    JSON.parse(reloaded.run('JSON.stringify(resultIssueDraft.input.origin)')),
    input.origin,
  );
  assert.equal(
    reloaded.navigatedUrls.length,
    0,
    'Recovery never starts another delivery or navigates implicitly',
  );
  assert.deepEqual(
    reloaded.requests.map(({ method }) => method),
    ['GET', 'GET'],
  );
  const followup = new URL(
    reloaded.get('result-issue-next-delivery').href,
    'http://127.0.0.1:43210',
  );
  const reference = JSON.parse(
    new URLSearchParams(followup.hash.slice(1)).get('feedbackContinuation'),
  );
  assert.equal(reference.delivery, operation);
  assert.equal(reference.feedback, input.id);
  assert.deepEqual(reference.selection, { sequence: 1, digest: '9'.repeat(64) });
});

test('saved prose without a selected material remains readable without inventing a runnable result or feedback origin', async () => {
  const data = nativeDeliveryResults({ preview: false });
  data.nativeGoal.selectedResults = [];
  data.nativeGoal.turns[0].output.messages[0].text =
    '# Findings\n\nThis is the saved explanation only.';
  data.candidates = {
    selection: { kind: 'none' },
    records: [],
    history: [],
    issues: [],
    truncated: false,
  };
  const c = client(resultsHtml(), { hash: 'delivery=' + operation });
  await ready(c, data);
  assert.equal(c.get('candidate-results').hidden, true);
  assert.equal(c.get('native-goal-output').children[0].open, true);
  assert.match(c.get('native-goal-output').textContent, /This is the saved explanation only/);
  assert.match(c.get('results-reading-note').textContent, /No runnable preview/);
  assert.match(c.get('results-discussion-copy').textContent, /without a selected result/);
  assert.equal(c.get('result-issue-editor').hidden, true);
  assert.equal(c.get('native-goal-materials').querySelectorAll('a').length, 0);
  assert.equal(c.requests.length, 1);
  assert.equal(c.get('results-current-work').href, base + '/work#delivery=' + operation);
});

test('opening a specific record reveals its disclosure ancestors without starting checks', async () => {
  const c = client(resultsHtml());
  await ready(c);
  const verification = c.get('results-verification');
  const scenarios = c.get('results-scenario-records');
  verification.append(scenarios);
  scenarios.append(c.get('business-panel'));
  assert.equal(verification.open, false);
  assert.equal(scenarios.open, false);
  c.run("reviewJump(null,'business-panel')");
  assert.equal(verification.open, true);
  assert.equal(scenarios.open, true);
  assert.equal(c.get('business-panel').scrollCount, 1);
  assert.equal(c.requests.length, 1);
});

test('a retained feedback draft remains readable without write controls until the current result grants feedback capability', async () => {
  for (const locale of ['en', 'zh-CN']) {
    const data = nativeDeliveryResults();
    data.nativeGoal.threadState = 'idle';
    data.nativeGoal.feedbackContinuationBasis = {
      delivery: operation,
      requestDigest: data.nativeGoal.requestDigest,
      nativeRequestDigest: data.nativeGoal.nativeRequestDigest,
      goalIdentityDigest: data.nativeGoal.goalIdentityDigest,
    };
    const c = client(resultsHtml({ locale }), { hash: 'delivery=' + operation });
    await ready(c, data);
    const card = c.get('native-goal-materials').querySelector('article');
    await card
      .querySelectorAll('a')
      .find((anchor) => anchor.className === 'selected-result-feedback')
      .onclick({ preventDefault() {} });
    const text = 'Keep this exact wording and original result while access changes.';
    c.get('result-issue-actual').value = text;
    c.get('result-issue-actual').dispatchEvent(new Event('input'));
    const original = c.run('JSON.stringify(resultIssueDraft.input.origin)');
    assert.equal(c.get('result-issue-record').disabled, false);
    assert.equal(c.get('result-issue-submit').disabled, false);
    c.get('result-issue-close').onclick();

    const readOnly = JSON.parse(JSON.stringify(data));
    readOnly.capabilities.allowFeedback = false;
    const reloaded = client(resultsHtml({ locale }), {
      hash: 'delivery=' + operation,
      storage: c.storage,
    });
    await ready(reloaded, readOnly);
    assert.equal(reloaded.get('results-discussion-resume').hidden, false);
    await reloaded.get('results-discussion-resume').onclick();
    assert.equal(reloaded.get('result-issue-editor').hidden, false);
    assert.equal(
      reloaded.get('result-issue-editor').parentElement,
      reloaded.get('result-issue-home'),
    );
    assert.equal(reloaded.get('result-issue-actual').value, text);
    assert.equal(reloaded.run('JSON.stringify(resultIssueDraft.input.origin)'), original);
    assert.equal(reloaded.get('result-issue-record').disabled, true);
    assert.equal(reloaded.get('result-issue-submit').disabled, true);
    await reloaded.get('result-issue-record').onclick();
    await reloaded.run("submitResultIssue('record',false,false,true)");
    await reloaded.run('resultIssueCheckAvailability()');
    assert.equal(
      reloaded.requests.length,
      1,
      'A readonly restored draft cannot make a write or availability request',
    );
    assert.equal(reloaded.run('resultIssueDraft.phase'), 'draft');

    const refreshing = reloaded.get('results-retry').onclick();
    assert.equal(reloaded.get('result-issue-record').disabled, true);
    reloaded.requests.at(-1).respond(data);
    await refreshing;
    assert.equal(reloaded.get('result-issue-record').disabled, false);
    assert.equal(reloaded.get('result-issue-submit').disabled, false);
    assert.equal(reloaded.get('result-issue-actual').value, text);
    assert.equal(reloaded.run('JSON.stringify(resultIssueDraft.input.origin)'), original);

    const readAgain = reloaded.get('results-retry').onclick();
    assert.equal(
      reloaded.get('result-issue-record').disabled,
      true,
      'Loading withdraws an earlier write capability',
    );
    await reloaded.get('result-issue-record').onclick();
    reloaded.requests.at(-1).respond(readOnly);
    await readAgain;
    assert.equal(reloaded.get('result-issue-record').disabled, true);
    assert.equal(reloaded.get('result-issue-submit').disabled, true);
    assert.equal(reloaded.get('result-issue-actual').value, text);
    assert.equal(reloaded.run('JSON.stringify(resultIssueDraft.input.origin)'), original);
    assert.ok(reloaded.requests.every(({ method }) => method === 'GET'));
    assert.deepEqual(reloaded.navigatedUrls, []);
  }
});
