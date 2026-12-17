import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import vm from 'node:vm';
import { resultIssueScript, resultIssueHtml } from '../dist/review-result-feedback-ui.js';
import { nativeGoalResultsScript } from '../dist/review-goal-results-ui.js';

const clone = (value) => JSON.parse(JSON.stringify(value));
function selectedResult(threadState = 'idle') {
  const delivery = randomUUID(),
    threadId = randomUUID(),
    observationId = randomUUID();
  const origin = { kind: 'observation', id: observationId, sha256: 'e'.repeat(64) };
  const report = {
    version: 1,
    kind: 'clinx-goal-results',
    taskId: 'change',
    delivery,
    summary: 'Exact result selected by this native reply',
    results: [{ id: observationId, sha256: origin.sha256 }],
  };
  const basis = {
    delivery,
    requestDigest: 'a'.repeat(64),
    nativeRequestDigest: 'b'.repeat(64),
    goalIdentityDigest: 'c'.repeat(64),
  };
  return {
    origin,
    basis,
    data: {
      delivery: { task: { id: 'change' } },
      selection: { delivery, work: null },
      nativeGoal: {
        version: 1,
        driver: 'native-goal',
        taskId: 'change',
        ...basis,
        threadId,
        state: 'complete',
        threadState,
        goal: { threadId, status: 'complete' },
        nativeIssue: null,
        historyComplete: true,
        historyIssue: null,
        executed: false,
        feedbackContinuationBasis: { ...basis },
        turns: [
          {
            turnId: 'original-native-turn',
            digest: 'd'.repeat(64),
            state: 'completed',
            itemsView: 'full',
            errorPresent: false,
            issue: null,
            output: {
              incomplete: false,
              messages: [
                {
                  id: 'original-message',
                  phase: 'final_answer',
                  text: JSON.stringify(report),
                  truncated: false,
                },
              ],
            },
          },
        ],
        selectedResults: [
          {
            origin: {
              kind: 'native-goal-turn',
              delivery,
              threadId,
              goalIdentityDigest: basis.goalIdentityDigest,
              requestDigest: basis.nativeRequestDigest,
              turnId: 'original-native-turn',
              turnDigest: 'd'.repeat(64),
              messageId: 'original-message',
            },
            reportDigest: 'f'.repeat(64),
            report,
            records: [
              {
                reference: { id: observationId, sha256: origin.sha256 },
                observation: {
                  summary: 'Retained result report',
                  outcome: 'inconclusive',
                  target: { identity: 'Actual local fixture', revision: 'original' },
                },
                integrity: 'intact',
                localBinding: 'changed',
                remoteState: 'not-checked',
                issues: [],
              },
            ],
            meaning: 'agent-selected-observations',
            businessAcceptance: 'not-evaluated',
          },
        ],
      },
    },
  };
}
function acknowledgement(input, patch = {}) {
  const zh = input.locale === 'zh-CN';
  return {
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
        input.expected ??
        (zh
          ? '未提供具体预期；需结合原需求与所选成果查证。'
          : 'Specific expected behavior was not supplied; investigate it against the original requirement and selected result.'),
      reporter: zh ? '本机成果反馈者（未认证）' : 'Local result reviewer (unverified)',
      resultContext: {
        origin: clone(input.origin),
        ...(input.work ? { work: clone(input.work) } : {}),
      },
    },
    ...patch,
  };
}
function browser(
  data,
  { locale = 'en', respond = (input) => acknowledgement(input), storage = new Map() } = {},
) {
  class Element {
    constructor(id) {
      this.id = id;
      this.hidden = false;
      this.disabled = false;
      this.value = '';
      this.textContent = '';
      this.href = '';
      this.listeners = new Map();
      this.isConnected = true;
    }
    addEventListener(type, listener) {
      this.listeners.set(type, listener);
    }
    append(child) {
      child.parentElement = this;
    }
    removeAttribute(name) {
      if (name === 'href') this.href = '';
      else delete this[name];
    }
    focus() {}
    scrollIntoView() {}
  }
  const elements = new Map(),
    calls = [],
    navigations = [],
    timers = new Map();
  for (const match of resultIssueHtml(locale).matchAll(/<[^>]+\bid="([^"]+)"[^>]*>/g)) {
    const element = new Element(match[1]);
    element.hidden = /\bhidden\b/.test(match[0]);
    elements.set(element.id, element);
  }
  const el = (id) => {
    assert.ok(elements.has(id), 'missing real editor element ' + id);
    return elements.get(id);
  };
  el('result-issue-home').append(el('result-issue-editor'));
  const context = vm.createContext({
    window: {},
    currentResults: data,
    base: '/tasks/change',
    token: 'fixture',
    $: el,
    t: (en, zh) => (locale === 'zh-CN' ? zh : en),
    URL,
    URLSearchParams,
    crypto: { randomUUID },
    location: {
      origin: 'http://127.0.0.1:3000',
      pathname: '/tasks/change/results',
      assign: (href) => navigations.push(href),
    },
    sessionStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
    setTimeout: (callback) => {
      const id = timers.size + 1;
      timers.set(id, callback);
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    fetch: async (url, init) => {
      const call = {
        url,
        method: init.method,
        input: init.body ? JSON.parse(init.body) : undefined,
      };
      calls.push(call);
      const value = await respond(call.input, call);
      return { ok: true, status: 200, json: async () => value };
    },
  });
  vm.runInContext(resultIssueScript + '\n' + nativeGoalResultsScript, context);
  const run = (code) => vm.runInContext(code, context);
  const open = async (origin) => {
    context.testOrigin = origin;
    await run("startResultIssue(testOrigin,'Selected original result',null)");
  };
  const type = (text) => {
    el('result-issue-actual').value = text;
    el('result-issue-actual').listeners.get('input')();
  };
  return { context, run, open, type, calls, navigations, el, storage };
}

test('continue editing saves exact native feedback and opens preparation in both languages, including unloaded completed threads', async (t) => {
  for (const [locale, threadState] of [
    ['en', 'idle'],
    ['zh-CN', 'notLoaded'],
  ])
    await t.test(locale, async () => {
      const s = selectedResult(threadState);
      let release, saved;
      const response = new Promise((resolve) => {
        release = resolve;
      });
      const b = browser(s.data, {
        locale,
        respond: async (input) => {
          saved = acknowledgement(input);
          await response;
          return saved;
        },
      });
      await b.open(s.origin);
      b.type('The result loses entered values after returning.');
      await b.run('resultIssueCheckAvailability()');
      assert.equal(
        b.calls.length,
        0,
        'native feedback does not ask the legacy repair API for a fake operation',
      );
      assert.equal(
        b.el('result-issue-submit').textContent,
        locale === 'en' ? 'Continue editing' : '继续修改',
      );
      assert.equal(b.el('result-issue-submit').disabled, false);
      assert.equal(b.el('result-issue-record').hidden, false, 'record-only remains available');
      assert.equal(b.el('result-issue-next-delivery').hidden, true);
      const pending = b.el('result-issue-submit').onclick();
      assert.equal(
        b.el('result-issue-next-delivery').hidden,
        true,
        'an unconfirmed save cannot create a continuation',
      );
      assert.deepEqual(b.navigations, [], 'pending feedback cannot navigate');
      release();
      await pending;
      assert.deepEqual(
        b.calls.map((call) => [call.method, call.url]),
        [['POST', '/tasks/change/api/result-feedback']],
      );
      assert.deepEqual(b.calls[0].input.origin, s.origin);
      assert.equal(b.calls[0].input.work, undefined);
      const link = b.el('result-issue-next-delivery');
      assert.equal(link.hidden, false);
      assert.deepEqual(b.navigations, [link.href]);
      assert.equal(link.textContent, locale === 'en' ? 'Continue editing' : '继续修改');
      const url = new URL(link.href, 'http://127.0.0.1:3000');
      assert.equal(url.pathname, '/tasks/change/work');
      const params = new URLSearchParams(url.hash.slice(1));
      assert.deepEqual([...params.keys()].sort(), ['delivery', 'feedbackContinuation', 'focus']);
      assert.equal(params.get('delivery'), 'prepare');
      assert.equal(params.get('focus'), 'build');
      assert.deepEqual(JSON.parse(params.get('feedbackContinuation')), {
        ...s.basis,
        originalTurn: { turnId: 'original-native-turn', turnDigest: 'd'.repeat(64) },
        feedback: saved.id,
        selection: { sequence: saved.latest.sequence, digest: saved.latestEventSha256 },
      });
      assert.equal(
        link.onclick({
          preventDefault() {
            assert.fail('valid explicit navigation was blocked');
          },
        }),
        true,
      );
      assert.equal(
        b.calls.length,
        1,
        'showing or following the link does not submit a new native goal',
      );
      assert.equal(b.el('result-issue-next-delivery-note').hidden, false);
    });
});

test('candidate feedback retains its exact component and runtime observation without adding a legacy work identity', async () => {
  const s = selectedResult(),
    candidate = {
      kind: 'candidate',
      id: randomUUID(),
      digest: '1'.repeat(64),
      component: 'web',
      observation: { id: randomUUID(), digest: '2'.repeat(64) },
    };
  s.data.nativeGoal.selectedResults[0].report.candidates = [
    { id: candidate.id, digest: candidate.digest, observations: [candidate.observation] },
  ];
  s.data.candidates = {
    records: [
      {
        reference: { id: candidate.id, digest: candidate.digest },
        components: [{ id: 'web', feedback: { origin: candidate } }],
      },
    ],
  };
  const b = browser(s.data);
  await b.open(candidate);
  b.type('The exact displayed component is missing the saved entry.');
  await b.el('result-issue-record').onclick();
  assert.equal(b.calls.length, 1);
  assert.deepEqual(b.calls[0].input.origin, candidate);
  assert.equal(b.calls[0].input.work, undefined);
  assert.equal(b.el('result-issue-next-delivery').hidden, false);
  const ref = JSON.parse(
    new URLSearchParams(b.el('result-issue-next-delivery').href.split('#')[1]).get(
      'feedbackContinuation',
    ),
  );
  assert.equal(ref.delivery, s.basis.delivery);
  assert.equal(ref.feedback, b.calls[0].input.id);
});

test('a mismatched or unsafe saved feedback receipt never exposes a next-delivery link', async (t) => {
  const cases = {
    task: (value) => ({ ...value, taskId: 'other' }),
    origin: (value) => ({
      ...value,
      report: {
        ...value.report,
        resultContext: {
          origin: { kind: 'observation', id: randomUUID(), sha256: '8'.repeat(64) },
        },
      },
    }),
    digest: (value) => ({ ...value, latestEventSha256: 'not-a-digest' }),
    sequence: (value) => ({ ...value, latest: { sequence: Number.MAX_SAFE_INTEGER + 1 } }),
  };
  for (const [name, mutate] of Object.entries(cases))
    await t.test(name, async () => {
      const s = selectedResult(),
        b = browser(s.data, { respond: (input) => mutate(acknowledgement(input)) });
      await b.open(s.origin);
      b.type('Keep this exact feedback text if the acknowledgement is wrong.');
      await b.el('result-issue-submit').onclick();
      assert.equal(b.el('result-issue-next-delivery').hidden, true);
      assert.equal(b.el('result-issue-next-delivery').href, '');
      assert.equal(
        b.el('result-issue-actual').value,
        'Keep this exact feedback text if the acknowledgement is wrong.',
      );
      assert.equal(b.calls.length, 1);
    });
});

test('a stale continuation click is blocked after native state or source identity changes, while feedback stays saved', async () => {
  const s = selectedResult(),
    b = browser(s.data);
  await b.open(s.origin);
  b.type('Preserve the exact saved feedback during status refresh.');
  await b.el('result-issue-submit').onclick();
  const original = clone(s.data.nativeGoal),
    staleClick = b.el('result-issue-next-delivery').onclick;
  s.data.nativeGoal.threadState = 'active';
  let prevented = false;
  assert.equal(
    staleClick({
      preventDefault() {
        prevented = true;
      },
    }),
    false,
  );
  assert.equal(prevented, true);
  b.run('resultIssueControls()');
  assert.equal(b.el('result-issue-next-delivery').hidden, true);
  assert.equal(b.run('resultIssueDraft.phase'), 'saved');
  assert.equal(
    b.el('result-issue-actual').value,
    'Preserve the exact saved feedback during status refresh.',
  );
  s.data.nativeGoal = { ...original, threadState: 'systemError' };
  b.run('resultIssueControls()');
  assert.equal(b.el('result-issue-next-delivery').hidden, true);
  s.data.nativeGoal = { ...clone(original), threadState: 'notLoaded' };
  s.data.nativeGoal.selectedResults[0].origin.turnDigest = '7'.repeat(64);
  b.run('resultIssueControls()');
  assert.equal(b.el('result-issue-next-delivery').hidden, true);
  s.data.nativeGoal = { ...original, threadState: 'notLoaded' };
  b.run('resultIssueControls()');
  assert.equal(b.el('result-issue-next-delivery').hidden, false);
  assert.equal(b.calls.length, 1, 'refreshing eligibility does not resend feedback or start work');
});

test('earlier-page feedback pins one exact turn and ambiguous declarations require opening a specific reply', async () => {
  const s = selectedResult();
  s.data.selection.goalCursor = 'older-fixed-page';
  s.data.nativeGoal.page = {
    cursor: 'older-fixed-page',
    nextCursor: null,
    snapshotDigest: '9'.repeat(64),
  };
  const b = browser(s.data);
  await b.open(s.origin);
  b.type('Repair the earlier selected original without borrowing a later reply.');
  await b.el('result-issue-submit').onclick();
  const ref = JSON.parse(
    new URLSearchParams(b.el('result-issue-next-delivery').href.split('#')[1]).get(
      'feedbackContinuation',
    ),
  );
  assert.deepEqual(ref.originalTurn, {
    turnId: 'original-native-turn',
    turnDigest: 'd'.repeat(64),
  });
  const second = clone(s.data.nativeGoal.selectedResults[0]);
  second.origin.turnId = 'another-native-declaration';
  second.origin.messageId = 'another-final';
  second.origin.turnDigest = '8'.repeat(64);
  const turn = clone(s.data.nativeGoal.turns[0]);
  turn.turnId = second.origin.turnId;
  turn.digest = second.origin.turnDigest;
  turn.output.messages[0].id = second.origin.messageId;
  s.data.nativeGoal.turns.push(turn);
  s.data.nativeGoal.selectedResults.push(second);
  b.run('resultIssueControls()');
  assert.equal(
    b.el('result-issue-next-delivery').hidden,
    true,
    'array order does not choose the feedback source',
  );
  assert.equal(b.run('resultIssueDraft.phase'), 'saved');
  s.data.nativeGoal.turns.pop();
  s.data.nativeGoal.selectedResults.pop();
  b.run('resultIssueControls()');
  assert.equal(b.el('result-issue-next-delivery').hidden, false);
  assert.equal(b.calls.length, 1);
});

test('restoring a saved native feedback draft confirms the same receipt read-only before exposing its continuation', async () => {
  const s = selectedResult(),
    storage = new Map();
  let saved;
  const first = browser(s.data, {
    storage,
    respond: (input) => {
      saved = acknowledgement(input);
      return saved;
    },
  });
  await first.open(s.origin);
  first.type('Keep the source and feedback across a page reload.');
  await first.el('result-issue-submit').onclick();
  const second = browser(clone(s.data), {
    storage,
    respond: (_input, call) => {
      assert.equal(call.method, 'GET');
      assert.equal(call.url, '/tasks/change/api/feedback/' + saved.id);
      return saved;
    },
  });
  assert.equal(second.el('result-issue-next-delivery').hidden, true);
  await second.open(s.origin);
  assert.equal(second.el('result-issue-next-delivery').hidden, false);
  assert.equal(
    second.el('result-issue-next-delivery').href,
    first.el('result-issue-next-delivery').href,
  );
  assert.equal(second.calls.length, 1);
  assert.equal(second.run('resultIssueDraft.input.id'), saved.id);
  assert.equal(second.run('resultIssueDraft.action'), 'record');
  assert.deepEqual(
    second.navigations,
    [],
    'recovering a save never resumes navigation automatically',
  );
});

test('save feedback only stays with the selected result and keeps explicit continuation available', async () => {
  const s = selectedResult(),
    b = browser(s.data);
  await b.open(s.origin);
  b.type('Keep the document content but simplify its navigation.');
  assert.equal(b.el('result-issue-record').textContent, 'Save feedback only');
  await b.el('result-issue-record').onclick();
  assert.equal(b.calls.length, 1);
  assert.equal(b.calls[0].url, '/tasks/change/api/result-feedback');
  assert.deepEqual(b.navigations, []);
  assert.equal(b.el('result-issue-next-delivery').hidden, false);
});

test('a lost feedback response is recovered read-only without continuing or resending', async () => {
  const s = selectedResult();
  let saved;
  const b = browser(s.data, {
    respond: (input, call) => {
      if (call.method === 'POST') {
        saved = acknowledgement(input);
        throw new Error('connection lost after server save');
      }
      assert.equal(call.url, '/tasks/change/api/feedback/' + saved.id);
      return saved;
    },
  });
  await b.open(s.origin);
  b.type('Keep this exact result as the source while reconnecting.');
  await b.el('result-issue-submit').onclick();
  assert.equal(b.run('resultIssueDraft.phase'), 'pending');
  assert.equal(b.el('result-issue-next-delivery').hidden, true);
  assert.deepEqual(b.navigations, []);
  await b.el('result-issue-recover').onclick();
  assert.equal(b.run('resultIssueDraft.phase'), 'saved');
  assert.deepEqual(
    b.calls.map((call) => call.method),
    ['POST', 'GET'],
  );
  assert.deepEqual(b.navigations, []);
  assert.equal(b.el('result-issue-next-delivery').hidden, false);
});

test('changing the result identity during a save does not carry a stale continuation into preparation', async () => {
  const s = selectedResult();
  let release;
  const pendingResponse = new Promise((resolve) => {
    release = resolve;
  });
  const b = browser(s.data, {
    respond: async (input) => {
      await pendingResponse;
      return acknowledgement(input);
    },
  });
  await b.open(s.origin);
  b.type('This request belongs to the original result only.');
  const pending = b.el('result-issue-submit').onclick();
  b.run("currentResults.nativeGoal.state='active'");
  release();
  await pending;
  assert.equal(b.run('resultIssueDraft.phase'), 'saved');
  assert.equal(b.calls.length, 1);
  assert.deepEqual(b.navigations, []);
  assert.equal(b.el('result-issue-next-delivery').hidden, true);
  assert.match(b.el('result-issue-status').textContent, /context has changed/);
});

test('readable native output removes only the exact selected declaration and retains other originals', async () => {
  const s = selectedResult(),
    b = browser(s.data);
  const original = s.data.nativeGoal.turns[0].output.messages[0].text;
  const render = () =>
    b.run(
      'nativeGoalMessagePresentation(nativeGoalResultsView(currentResults),currentResults.nativeGoal.turns[0],currentResults.nativeGoal.turns[0].output.messages[0])',
    );
  assert.equal(render(), s.data.nativeGoal.selectedResults[0].report.summary);
  const prose = '## Result\n\nA **readable** explanation.';
  s.data.nativeGoal.turns[0].output.messages[0].text =
    prose +
    '\n\n' +
    String.fromCharCode(96).repeat(3) +
    'clinx-goal-results\n' +
    original +
    '\n' +
    String.fromCharCode(96).repeat(3);
  assert.equal(render(), prose + '\n\n', 'whitespace outside the exact declaration is retained');
  const changed = JSON.parse(original);
  changed.summary = 'A different, unselected report';
  const unmatched = JSON.stringify(changed);
  s.data.nativeGoal.turns[0].output.messages[0].text = unmatched;
  assert.equal(render(), unmatched, 'unmatched protocol text remains part of the readable output');
  s.data.nativeGoal.turns[0].output.messages[0].text = original;
  s.data.nativeGoal.turns[0].output.messages[0].truncated = true;
  assert.equal(render(), original, 'a truncated source cannot be simplified');
});
