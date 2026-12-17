import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { investigationHtml, investigationPolicy } from '../dist/review-investigation-ui.js';

const operation = '11111111-1111-4111-8111-111111111111',
  sha = (value) => value.repeat(64),
  selection = { id: '22222222-2222-4222-8222-222222222222', digest: sha('e') },
  tick = () => new Promise(setImmediate),
  citation = { path: 'original-requirement.md', sha256: sha('a') };
function report(extra = {}) {
  return {
    taskId: 'change',
    operation,
    reportDigest: sha('b'),
    configDigest: sha('c'),
    contractDigest: sha('d'),
    allowTaskWrites: true,
    current: 'current',
    issue: null,
    input: {
      selection,
      questions: [
        'Which existing boundary applies?',
        'Which recovery policy is intended?',
        'Can the isolated environment be accessed?',
        'Which integration remains?',
      ],
    },
    report: {
      version: 1,
      kind: 'clinx-investigation',
      summary: 'Investigated the available original fixture material.',
      findings: [
        {
          questionIndex: 0,
          classification: 'fact',
          answer: '<Literal> AI finding',
          impact: 'Check this interpretation.',
          citations: [citation],
        },
        {
          questionIndex: 1,
          classification: 'decision',
          answer: 'The source leaves two valid recovery policies.',
          impact: 'Changes the recovery behavior.',
          citations: [citation],
          options: [
            { id: 'retain', label: 'Retain pending edits', tradeoff: 'Requires retry handling.' },
            {
              id: 'clear',
              label: 'Clear pending edits',
              tradeoff: 'Requires entering edits again.',
            },
          ],
          recommendation: { option: 'retain', reason: 'Preserves the user’s work.' },
        },
        {
          questionIndex: 2,
          classification: 'access',
          answer: 'The environment was not accessed.',
          impact: 'Consumer verification remains unavailable.',
          citations: [],
          action: 'Connect the authorized isolated environment.',
        },
        {
          questionIndex: 3,
          classification: 'follow-up',
          answer: 'Inspect the declared consumer integration.',
          impact: 'Additional investigation can continue.',
          citations: [citation],
        },
      ],
    },
    citations: [0, 1, 3].map((questionIndex) => ({
      questionIndex,
      citation,
      state: 'current',
      issue: null,
    })),
    recordedDecisions: { state: 'none', choices: [] },
    ...extra,
  };
}
function client({
  storage = new Map(),
  hash = '#operation=' + operation + '&token=fixture',
  pathname = '/tasks/change/investigation',
  locale = 'en',
} = {}) {
  const html = investigationHtml(locale),
    nodes = new Map(),
    requests = [],
    navigations = [],
    handlers = new Map(),
    timers = new Map();
  let timerId = 0;
  class Element {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.dataset = {};
      this._text = '';
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.open = false;
      const classes = new Set();
      this.classList = {
        toggle(name, force) {
          const enabled = force === undefined ? !classes.has(name) : Boolean(force);
          if (enabled) classes.add(name);
          else classes.delete(name);
          return enabled;
        },
        contains: (name) => classes.has(name),
      };
    }
    append(...children) {
      this.children.push(...children);
    }
    replaceChildren(...children) {
      this.children = children;
      this._text = '';
    }
    set textContent(value) {
      this._text = String(value);
      this.children = [];
    }
    get textContent() {
      return this._text + this.children.map((child) => child.textContent).join('');
    }
    set innerHTML(_) {
      throw Error('Render report text literally');
    }
    removeAttribute(name) {
      delete this[name];
    }
    setAttribute(name, value) {
      this[name] = String(value);
    }
    getAttribute(name) {
      return this[name] ?? null;
    }
    querySelectorAll(selector) {
      return this.children.flatMap((child) => [
        ...(child.tagName === selector.toUpperCase() ? [child] : []),
        ...child.querySelectorAll(selector),
      ]);
    }
  }
  for (const match of html.matchAll(/<([a-z][a-z0-9-]*)\b[^>]*\bid="([^"]+)"[^>]*>/gi)) {
    const el = new Element(match[1]);
    el.hidden = /\bhidden(?:\s|>|=)/.test(match[0]);
    nodes.set(match[2], el);
  }
  const get = (id) =>
      nodes.get(id) || [...nodes.values()].flatMap(walk).find((node) => node.id === id),
    walk = (node) => [node, ...node.children.flatMap(walk)],
    context = vm.createContext({
      document: {
        documentElement: { lang: locale },
        getElementById: get,
        createElement: (tag) => new Element(tag),
        querySelectorAll: (selector) =>
          [...nodes.values()]
            .flatMap(walk)
            .filter(
              (node) =>
                selector === '[data-evidence-key]' && node.dataset.evidenceKey !== undefined,
            ),
      },
      URLSearchParams,
      crypto: { randomUUID: () => '33333333-3333-4333-8333-333333333333' },
      addEventListener: (name, handler) => handlers.set(name, handler),
      setTimeout(callback, delay) {
        timers.set(++timerId, { callback, delay });
        return timerId;
      },
      clearTimeout(id) {
        timers.delete(id);
      },
      location: { pathname, hash, assign: (href) => navigations.push(href) },
      history: {
        replaceState(_state, _title, href) {
          const next = new URL(href, 'http://original-fixture');
          context.location.pathname = next.pathname;
          context.location.hash = next.hash;
        },
      },
      sessionStorage: {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value),
        removeItem: (key) => storage.delete(key),
      },
      fetch: (path, options = {}) =>
        new Promise((resolve) =>
          requests.push({
            path,
            options,
            respond(value, status = 200) {
              resolve({ ok: status < 400, status, json: async () => value });
            },
          }),
        ),
    });
  vm.runInContext(html.match(/<script>([\s\S]*)<\/script>/)[1], context);
  return {
    html,
    get,
    requests,
    navigations,
    storage,
    timers,
    fireTimer() {
      const entry = timers.entries().next().value;
      assert.ok(entry);
      timers.delete(entry[0]);
      entry[1].callback();
      return entry[1].delay;
    },
    run: (code) => vm.runInContext(code, context),
    changeHash(hash) {
      context.location.hash = hash;
      handlers.get('hashchange')?.();
    },
    async boot(data = report()) {
      requests[0].respond(data);
      await tick();
    },
    radios: () =>
      get('investigation-attention')
        .querySelectorAll('input')
        .filter((input) => input.type === 'radio'),
    businessInputs: () =>
      get('investigation-attention')
        .querySelectorAll('input')
        .filter((input) => input.dataset.businessInput !== undefined),
  };
}
function choose(c, value = 'retain') {
  const radio = c.radios().find((radio) => radio.value === value);
  assert.equal(radio.disabled, false, 'A user must be able to operate the rendered choice');
  radio.checked = true;
  radio.onchange();
}
function assertInvestigationTarget(href, value = report(), pathname = '/tasks/change/work') {
  const target = new URL(href, 'http://127.0.0.1'),
    query = new URLSearchParams(target.hash.slice(1));
  assert.equal(target.pathname, pathname);
  assert.deepEqual([...query.keys()].sort(), [
    'focus',
    'investigation',
    'investigationPrevious',
    'purpose',
  ]);
  assert.equal(query.get('purpose'), 'investigate');
  assert.equal(query.get('focus'), 'discover');
  assert.deepEqual(JSON.parse(query.get('investigation')), value.input.selection);
  assert.deepEqual(JSON.parse(query.get('investigationPrevious')), {
    operation,
    reportDigest: value.reportDigest,
  });
}

test('investigation shells have a valid CSP and no requirement or result embedded', () => {
  for (const locale of ['en', 'zh-CN']) {
    const html = investigationHtml(locale),
      script = html.match(/<script>([\s\S]*)<\/script>/)[1];
    new vm.Script(script);
    assert.ok(
      investigationPolicy.includes(
        "'sha256-" + createHash('sha256').update(script).digest('base64') + "'",
      ),
    );
    assert.doesNotMatch(html, /Investigated the available original fixture material/);
  }
});

test('business decisions lead, engineering follow-ups stay visible without inputs, and other findings fold without preselection', async () => {
  const c = client();
  await c.boot();
  assert.equal(c.get('investigation-attention').children.length, 1);
  assert.equal(c.get('investigation-system').children.length, 2);
  assert.equal(c.get('investigation-system-section').hidden, false);
  assert.equal(c.get('investigation-system').querySelectorAll('input').length, 0);
  assert.equal(c.get('investigation-other').children.length, 1);
  assert.equal(c.get('investigation-other-section').open, false);
  assert.match(c.get('investigation-attention').textContent, /AI recommends: Retain pending edits/);
  assert.doesNotMatch(c.get('investigation-attention').textContent, /No file evidence is attached/);
  assert.equal(c.radios().length, 2);
  assert.ok(c.radios().every((radio) => !radio.checked));
  assert.equal(c.get('save-decisions').disabled, true);
  assert.ok(c.get('investigation-other').textContent.includes('<Literal> AI finding'));
  for (const card of [
    ...c.get('investigation-attention').children,
    ...c.get('investigation-system').children,
    ...c.get('investigation-other').children,
  ])
    assert.equal(
      card.querySelectorAll('h3')[0].textContent,
      report().input.questions[Number(card.dataset.question)],
    );
  assert.equal(c.requests.length, 1);
});

test('only explicit choices are posted with the displayed report and task basis', async () => {
  const c = client();
  await c.boot();
  choose(c);
  assert.equal(c.get('save-decisions').disabled, false);
  const saving = c.get('save-decisions').onclick(),
    request = c.requests[1],
    body = JSON.parse(request.options.body);
  assert.equal(request.path, '/tasks/change/api/investigations/' + operation + '/decisions');
  assert.deepEqual(body, {
    expectedReportDigest: sha('b'),
    expectedConfigDigest: sha('c'),
    expectedContractDigest: sha('d'),
    choices: [{ questionIndex: 1, option: 'retain' }],
  });
  assert.equal(c.get('save-decisions').disabled, true);
  request.respond({
    saved: true,
    alreadyRecorded: false,
    taskId: 'change',
    decisions: body.choices,
    acceptance: 'not-performed',
  });
  await saving;
  assert.equal(c.get('saved-choice-record').hidden, false);
  assert.equal(c.get('attention-heading').textContent, 'Saved business choices');
  assert.match(c.get('investigation-overview').textContent, /Saved business choices: 1/);
  assert.equal(c.get('investigation-attention').querySelectorAll('input').length, 0);
  assertInvestigationTarget(c.get('saved-continue').href);
  assert.deepEqual(c.navigations, [c.get('saved-continue').href]);
  assert.equal(c.get('continue-investigation').hidden, true);
  assert.equal(c.get('save-decisions').hidden, true);
  assert.equal(c.get('continue').hidden, true, 'Saved choices expose only one continuation action');
  assert.equal(c.requests.length, 2);
});

test('changed evidence for an unrelated AI finding remains visible but does not decide a separate business option', async () => {
  const value = report();
  value.citations[0].state = 'changed';
  const c = client();
  await c.boot(value);
  assert.equal(c.get('investigation-attention').children.length, 1);
  assert.equal(c.get('investigation-system').children.length, 3);
  assert.match(c.get('investigation-system').textContent, /Some supporting evidence changed/);
  assert.equal(c.get('investigation-system').querySelectorAll('input').length, 0);
  choose(c);
  assert.equal(c.get('save-decisions').disabled, false);
});

test('changed evidence for the decision itself blocks saving without erasing explicit choices', async () => {
  const value = report();
  value.citations[1].state = 'unavailable';
  const c = client();
  await c.boot(value);
  choose(c);
  assert.equal(c.get('save-decisions').disabled, true);
  assert.match(c.get('decision-note').textContent, /Evidence for a decision changed/);
  await c.get('save-decisions').onclick();
  assert.equal(c.requests.length, 1);
});

for (const current of ['changed', 'unavailable']) {
  test(
    'historical ' + current + ' results stay readable with all choice writes disabled',
    async () => {
      const c = client();
      await c.boot(
        report({
          current,
          configDigest: current === 'unavailable' ? null : sha('c'),
          contractDigest: current === 'unavailable' ? null : sha('d'),
        }),
      );
      assert.equal(c.get('investigation-content').hidden, false);
      assert.ok(c.radios().every((radio) => radio.disabled));
      assert.equal(c.get('save-decisions').disabled, true);
      assert.match(c.get('basis-status').textContent, /historical|Historical/);
      assert.equal(c.requests.length, 1);
    },
  );
}

test('a missing or malformed report only retries its read and preserves the original native work link', async () => {
  const c = client();
  c.requests[0].respond({ error: 'No complete investigation block' }, 400);
  await tick();
  assert.equal(c.get('investigation-content').hidden, true);
  assert.equal(c.get('native-work').href, '/tasks/change/agent#operation=' + operation);
  const reading = c.get('retry-read').onclick();
  assert.equal(c.requests[1].options.method, undefined);
  c.requests[1].respond(report({ report: { ...report().report, findings: [] } }));
  await reading;
  assert.equal(c.get('investigation-content').hidden, true);
  assert.match(
    c.get('investigation-status').textContent,
    /complete investigation result is not available/,
  );
  assert.ok(c.requests.every((request) => !request.options.body));
});

test('unknown decision save restores original choices and reads saved acknowledgement without automatic POST', async () => {
  const c = client();
  await c.boot();
  choose(c, 'clear');
  const saving = c.get('save-decisions').onclick();
  c.requests[1].respond({ error: 'Connection lost' }, 503);
  await saving;
  assert.equal(c.get('decision-recover').hidden, false);
  assert.equal(c.get('save-decisions').disabled, true);
  const restored = client({ storage: c.storage });
  await restored.boot(
    report({
      current: 'changed',
      recordedDecisions: { state: 'recorded', choices: [{ questionIndex: 1, option: 'clear' }] },
    }),
  );
  assert.equal(restored.requests.length, 1);
  assert.equal(restored.get('saved-choice-record').hidden, false);
  assert.match(restored.get('saved-choice-record').textContent, /Clear pending edits/);
  assert.equal(restored.get('saved-continue').hidden, false);
  assert.equal(restored.get('save-decisions').hidden, true);
});

test('a refresh preserves chosen options and expanded evidence without sending anything', async () => {
  const c = client();
  await c.boot();
  choose(c);
  const evidence = c
    .get('investigation-attention')
    .querySelectorAll('details')
    .find((detail) => detail.children[0].textContent === 'Evidence and read status');
  evidence.open = true;
  const reading = c.get('retry-read').onclick();
  c.requests[1].respond(report());
  await reading;
  assert.equal(c.radios().find((radio) => radio.value === 'retain').checked, true);
  assert.equal(
    c
      .get('investigation-attention')
      .querySelectorAll('details')
      .find((detail) => detail.children[0].textContent === 'Evidence and read status').open,
    true,
  );
  assert.ok(c.requests.every((request) => request.options.body === undefined));
});

test('no business decision produces a continuation link and never saves an empty result', async () => {
  const value = report();
  value.report.findings[1] = {
    questionIndex: 1,
    classification: 'follow-up',
    answer: 'Continue investigation.',
    impact: 'No human option remains.',
    citations: [citation],
  };
  const c = client({ pathname: '/investigation' });
  await c.boot(value);
  assert.equal(c.get('save-decisions').hidden, true);
  assert.equal(c.get('continue').hidden, false);
  assertInvestigationTarget(c.get('continue').href, value, '/work');
  assert.equal(c.get('continue-investigation').hidden, true, 'Only one continuation is shown');
  assert.equal(c.get('continue').textContent, 'Prepare further investigation');
  assert.match(c.get('continuation-note').textContent, /does not send AI work/);
  await c.get('save-decisions').onclick();
  assert.equal(c.requests.length, 1);
  assert.deepEqual(c.navigations, []);
});

test('recorded choices retain one exact preparation action while remaining investigation stays separate', async () => {
  for (const locale of ['en', 'zh-CN']) {
    const value = report({
        recordedDecisions: {
          state: 'recorded',
          choices: [{ questionIndex: 1, option: 'retain' }],
        },
      }),
      c = client({ locale });
    await c.boot(value);
    assert.equal(c.get('saved-continue').hidden, false);
    assertInvestigationTarget(c.get('saved-continue').href, value);
    assert.equal(c.get('continue').hidden, true);
    assert.equal(c.get('continue-investigation').hidden, true);
    assert.equal(c.get('save-decisions').hidden, true);
    assert.equal(
      c.get('saved-continue').textContent,
      locale === 'en' ? 'Prepare further investigation' : '准备继续调查',
    );
    assert.equal(c.requests.length, 1);
    assert.deepEqual(c.navigations, [], 'Reading saved choices never automatically continues');
  }
});

test('unrelated citation gaps and historical task inputs keep the primary action bound to this investigation', async () => {
  for (const gap of ['changed', 'unavailable', 'missing', 'changed-basis', 'unavailable-basis']) {
    const value = report(),
      c = client();
    value.input.questions = [value.input.questions[0]];
    value.report.findings = [value.report.findings[0]];
    value.citations = [value.citations[0]];
    if (gap.endsWith('-basis')) value.current = gap.split('-')[0];
    else if (gap === 'missing') value.citations = [];
    else value.citations[0].state = gap;
    await c.boot(value);
    assertInvestigationTarget(c.get('continue').href, value);
    assert.equal(c.get('continue').hidden, false);
    assert.equal(c.get('continue-investigation').hidden, true);
    assert.equal(c.get('continue').textContent, 'Prepare further investigation');
    if (gap.endsWith('-basis'))
      assert.match(c.get('continuation-note').textContent, /historical report/);
    assert.equal(c.requests.length, 1);
    assert.deepEqual(c.navigations, []);
  }
});

test('the generic work preparation remains available only when no system investigation or source gap remains', async () => {
  const value = report(),
    c = client();
  value.input.questions = [value.input.questions[0]];
  value.report.findings = [value.report.findings[0]];
  value.citations = [value.citations[0]];
  await c.boot(value);
  assert.equal(c.get('continue').href, '/tasks/change/work');
  assert.equal(c.get('continue').textContent, 'Prepare next work');
  assert.equal(c.get('continue').hidden, false);
  assert.equal(c.get('continue-investigation').hidden, true);
  assert.equal(c.get('continuation-note').hidden, true);
  assert.equal(c.requests.length, 1);
  assert.deepEqual(c.navigations, []);

  const decision = report(),
    d = client();
  decision.input.questions = decision.input.questions.slice(0, 2);
  decision.report.findings = decision.report.findings.slice(0, 2);
  decision.citations = decision.citations.slice(0, 2);
  await d.boot(decision);
  choose(d);
  const saving = d.get('save-decisions').onclick(),
    request = d.requests[1],
    body = JSON.parse(request.options.body);
  request.respond({ saved: true, taskId: 'change', decisions: body.choices });
  await saving;
  assert.deepEqual(d.navigations, ['/tasks/change/work']);
  assert.equal(d.get('saved-continue').href, '/tasks/change/work');
  assert.equal(d.get('saved-continue').textContent, 'Prepare next work');
  assert.equal(d.requests.length, 2, 'Preparation navigation never dispatches another operation');
});

test('unknown choice saves retain the exact draft and cannot advance until their original result is recovered', async () => {
  const c = client();
  await c.boot();
  choose(c);
  const saving = c.get('save-decisions').onclick();
  c.requests[1].respond({ error: 'Reply unavailable after original save' }, 500);
  await saving;
  assert.deepEqual(c.navigations, []);
  for (const id of ['continue-investigation', 'continue', 'saved-continue']) {
    assert.equal(c.get(id).hidden, true);
    assert.equal(c.get(id).href, undefined);
  }
  assert.match(c.get('continuation-note').textContent, /preceding choice save/);
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(selectedChoices())')), [
    { questionIndex: 1, option: 'retain' },
  ]);
  const reading = c.get('decision-recover').onclick();
  c.requests[2].respond(
    report({
      recordedDecisions: {
        state: 'recorded',
        choices: [{ questionIndex: 1, option: 'retain' }],
      },
    }),
  );
  await reading;
  assert.equal(c.get('saved-continue').hidden, false);
  assertInvestigationTarget(c.get('saved-continue').href);
  assert.deepEqual(c.navigations, [], 'Recovery reads do not resume work or resend the save');
  assert.equal(c.requests.filter((request) => request.options.method === 'POST').length, 1);
});

test('failed refresh removes recorded-choice navigation until a successful read restores the same exact report', async () => {
  const value = report({
      recordedDecisions: {
        state: 'recorded',
        choices: [{ questionIndex: 1, option: 'retain' }],
      },
    }),
    c = client();
  await c.boot(value);
  const originalHref = c.get('saved-continue').href,
    reading = c.get('retry-read').onclick();
  assert.equal(c.get('saved-continue').hidden, true);
  assert.equal(c.get('saved-continue').href, undefined);
  c.requests[1].respond({ error: 'Current read unavailable' }, 400);
  await reading;
  assert.equal(c.get('saved-choice-record').hidden, false);
  assert.equal(c.get('saved-continue').href, undefined);
  assert.match(c.get('continuation-note').textContent, /retained report is historical/);
  const retry = c.get('retry-read').onclick();
  c.requests[2].respond(value);
  await retry;
  assert.equal(c.get('saved-continue').hidden, false);
  assert.equal(c.get('saved-continue').href, originalHref);
  assert.deepEqual(c.navigations, []);
  assert.ok(c.requests.every((request) => !request.options.method && !request.options.body));
});

test('missing exact selection cannot fall back to generic work even when no business decision remains', async () => {
  for (const recorded of [false, true]) {
    const value = report(),
      c = client();
    delete value.input.selection;
    if (recorded)
      value.recordedDecisions = {
        state: 'recorded',
        choices: [{ questionIndex: 1, option: 'retain' }],
      };
    else {
      value.report.findings[1] = {
        questionIndex: 1,
        classification: 'follow-up',
        answer: 'System investigation remains.',
        impact: 'Read its original sources.',
        citations: [citation],
      };
    }
    await c.boot(value);
    for (const id of ['continue-investigation', 'continue', 'saved-continue']) {
      assert.equal(c.get(id).hidden, true);
      assert.equal(c.get(id).href, undefined);
    }
    assert.match(c.get('continuation-note').textContent, /original investigation reference/);
    assert.equal(c.requests.length, 1);
    assert.deepEqual(c.navigations, []);
  }
});

test('every current decision requires a separate explicit choice while system follow-ups stay visible without inputs', async () => {
  const value = report();
  value.report.findings[2] = { ...value.report.findings[1], questionIndex: 2 };
  value.citations.push({ questionIndex: 2, citation, state: 'current', issue: null });
  value.report.findings[3].citations = [];
  const c = client();
  await c.boot(value);
  choose(c);
  assert.equal(c.get('save-decisions').disabled, true);
  const second = c.radios().find((radio) => radio.name === 'question-2' && radio.value === 'clear');
  second.checked = true;
  second.onchange();
  assert.equal(c.get('save-decisions').disabled, false);
  assert.equal(c.get('investigation-other').children.length, 1);
  assert.equal(c.get('investigation-system').children.length, 1);
  assert.ok(
    c.get('investigation-system').textContent.includes('Additional investigation can continue.'),
  );
  assert.equal(c.get('investigation-system').querySelectorAll('input').length, 0);
});

test('a failed refresh preserves the old report but cannot reuse it as a current save basis', async () => {
  const c = client();
  await c.boot();
  choose(c);
  const reading = c.get('retry-read').onclick();
  c.requests[1].respond({ error: 'Current source unavailable' }, 400);
  await reading;
  assert.equal(c.get('investigation-content').hidden, false);
  assert.equal(c.get('save-decisions').disabled, true);
  assert.match(c.get('decision-note').textContent, /current read failed/);
  for (const id of ['continue-investigation', 'continue', 'saved-continue']) {
    assert.equal(c.get(id).hidden, true);
    assert.equal(c.get(id).href, undefined);
  }
  assert.match(c.get('continuation-note').textContent, /retained report is historical/);
  await c.get('save-decisions').onclick();
  assert.equal(c.requests.length, 2);
});

test('the first read shows a short AI-classification count and keeps every original passage in closed details', async () => {
  const value = report(),
    summary = 'A complete original investigation summary. '.repeat(30),
    answer = 'A complete original explanation of both recovery policies. '.repeat(25),
    impact = 'A complete original explanation of impact and remaining uncertainty. '.repeat(20),
    reason = 'The full original recommendation reason is retained. '.repeat(10);
  value.report.summary = summary;
  value.report.findings[1].answer = answer;
  value.report.findings[1].impact = impact;
  value.report.findings[1].recommendation.reason = reason;
  const original = JSON.stringify(value),
    c = client();
  await c.boot(value);
  assert.equal(JSON.stringify(value), original, 'Presentation does not rewrite the AI report');
  assert.equal(
    c.get('investigation-overview').textContent,
    'Business decisions: 1 · System investigation: 2',
  );
  assert.ok(c.get('investigation-overview').textContent.length < 180);
  assert.equal(c.get('investigation-summary').textContent, summary);
  assert.equal(c.get('investigation-summary-details').open, false);
  const decision = c
      .get('investigation-attention')
      .children.find((card) => card.dataset.question === '1'),
    basis = decision
      .querySelectorAll('details')
      .find((detail) => detail.children[0].textContent === 'Investigation basis and impact');
  assert.equal(basis.open, false);
  assert.ok(basis.textContent.includes(answer));
  assert.ok(basis.textContent.includes(impact));
  assert.ok(basis.textContent.includes(reason));
  assert.match(decision.textContent, /AI proposed decision/);
  assert.doesNotMatch(decision.textContent, /Your decision/);
  assert.ok(c.radios().every((radio) => !radio.checked));
  basis.open = true;
  c.get('investigation-summary-details').open = true;
  assert.equal(c.get('investigation-summary').textContent, summary);
  assert.ok(basis.textContent.includes(answer));
  const access = c
    .get('investigation-system')
    .children.find((card) => card.dataset.question === '2');
  assert.match(
    access.textContent,
    /AI proposed next action: Connect the authorized isolated environment/,
  );
  assert.doesNotMatch(access.textContent, /Access or authorization needed/);
});

test('deciding later returns to the task without requiring all choices, saving or starting AI work', async () => {
  const c = client();
  await c.boot();
  assert.equal(c.get('back').href, '/tasks/change/');
  assert.match(c.html, /id="back"[^>]*>Decide later · back to task/);
  assert.equal(c.get('save-decisions').disabled, true);
  assert.equal(
    c.get('back').onclick,
    undefined,
    'The exit is ordinary navigation, never a submit action',
  );
  assert.equal(c.requests.length, 1);
  choose(c);
  const restored = client({ storage: c.storage });
  await restored.boot();
  assert.equal(restored.radios().find((radio) => radio.value === 'retain').checked, true);
  assert.equal(restored.requests.length, 1);
  assert.ok(restored.requests.every((request) => request.options.method === undefined));
});

test('a completed read enables actual radio interaction, refresh locks it temporarily, and a non-recommended choice remains selectable', async () => {
  const c = client();
  await c.boot();
  assert.ok(c.radios().every((radio) => radio.disabled === false));
  choose(c, 'clear');
  assert.equal(c.get('save-decisions').disabled, false);
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(selectedChoices())')), [
    { questionIndex: 1, option: 'clear' },
  ]);
  const reading = c.get('retry-read').onclick();
  assert.ok(c.radios().every((radio) => radio.disabled === true));
  c.requests[1].respond(report());
  await reading;
  assert.ok(c.radios().every((radio) => radio.disabled === false));
  assert.equal(c.radios().find((radio) => radio.value === 'clear').checked, true);
  assert.equal(c.radios().find((radio) => radio.value === 'retain').checked, false);
  choose(c, 'retain');
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(selectedChoices())')), [
    { questionIndex: 1, option: 'retain' },
  ]);
});

test('opening investigation results during a preceding page read recovers exact busy automatically without sending and then enables real choices', async () => {
  const c = client({ locale: 'zh-CN' });
  c.requests[0].respond({ error: 'Review is busy; retry after the current request' }, 503);
  await tick();
  assert.match(c.get('investigation-status').textContent, /正在自动重新读取/);
  assert.doesNotMatch(c.get('investigation-status').textContent, /Review is busy/);
  assert.equal(c.get('retry-read').disabled, true);
  assert.equal(c.fireTimer(), 250);
  await tick();
  assert.equal(c.requests[1].path, c.requests[0].path);
  c.requests[1].respond(report());
  await tick();
  assert.equal(c.get('retry-read').disabled, false);
  assert.ok(c.radios().every((radio) => !radio.disabled));
  choose(c, 'clear');
  assert.equal(c.get('save-decisions').disabled, false);
  assert.ok(
    c.requests.every(
      (request) => request.options.method === undefined && request.options.body === undefined,
    ),
  );
  const refreshing = c.get('retry-read').onclick();
  c.requests[2].respond({ error: 'Review is busy; retry after the current request' }, 503);
  await tick();
  assert.ok(c.radios().every((radio) => radio.disabled));
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(selectedChoices())')), [
    { questionIndex: 1, option: 'clear' },
  ]);
  c.fireTimer();
  await tick();
  c.requests[3].respond(report());
  await refreshing;
  assert.equal(c.radios().find((radio) => radio.value === 'clear').checked, true);
  assert.ok(c.radios().every((radio) => !radio.disabled));
  assert.equal(c.requests.length, 4);
});

test('investigation busy recovery stops at its read budget with localized manual retry and retained choices', async () => {
  const c = client({ locale: 'zh-CN' });
  await c.boot();
  choose(c, 'clear');
  const refreshing = c.get('retry-read').onclick();
  for (let attempt = 1; attempt <= 8; attempt++) {
    c.requests[attempt].respond({ error: 'Review is busy; retry after the current request' }, 503);
    await tick();
    if (attempt < 8) {
      c.fireTimer();
      await tick();
    }
  }
  await refreshing;
  assert.match(c.get('investigation-status').textContent, /自动重读已暂停/);
  assert.doesNotMatch(c.get('investigation-status').textContent, /Review is busy/);
  assert.equal(c.get('investigation-content').hidden, false);
  assert.equal(c.get('retry-read').disabled, false);
  assert.equal(c.get('save-decisions').disabled, true);
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(selectedChoices())')), [
    { questionIndex: 1, option: 'clear' },
  ]);
  assert.equal(c.timers.size, 0);
  assert.equal(c.requests.length, 9);
  assert.ok(
    c.requests.every(
      (request) => request.options.method === undefined && request.options.body === undefined,
    ),
  );
});

test('other investigation service failures and auth errors do not start busy recovery', async () => {
  for (const [status, error] of [
    [503, 'Source unavailable'],
    [429, 'Review is busy; retry after the current request'],
    [403, 'Review is busy; retry after the current request'],
  ]) {
    const c = client();
    c.requests[0].respond({ error }, status);
    await tick();
    assert.equal(c.requests.length, 1);
    assert.equal(c.timers.size, 0);
    assert.equal(c.get('retry-read').disabled, false);
  }
});

test('a historical result continues investigation from its exact original questions without saving or sending, and retains a typed draft', async () => {
  const selection = { id: '22222222-2222-4222-8222-222222222222', digest: sha('e') },
    value = businessReport({ kind: 'number', label: 'Retry budget', minimum: 0 }),
    c = client();
  value.input.selection = selection;
  const originalQuestions = JSON.stringify(value.input.questions);
  await c.boot(value);
  enterBusiness(c, '0');
  const reading = c.get('retry-read').onclick();
  c.requests[1].respond({ ...value, current: 'changed' });
  await reading;
  const link = c.get('continue-investigation'),
    target = new URL(link.href, 'http://127.0.0.1'),
    navigation = new URLSearchParams(target.hash.slice(1));
  assert.equal(link.hidden, false);
  assert.equal(target.pathname, '/tasks/change/work');
  assert.deepEqual([...navigation.keys()].sort(), [
    'focus',
    'investigation',
    'investigationPrevious',
    'purpose',
  ]);
  assert.equal(navigation.get('purpose'), 'investigate');
  assert.equal(navigation.get('focus'), 'discover');
  assert.deepEqual(JSON.parse(navigation.get('investigation')), selection);
  assert.deepEqual(JSON.parse(navigation.get('investigationPrevious')), {
    operation,
    reportDigest: value.reportDigest,
  });
  assert.equal(JSON.stringify(value.input.questions), originalQuestions);
  assert.equal(link.onclick, undefined, 'Continue investigation is navigation, not execution');
  assert.equal(c.get('back').href, '/tasks/change/');
  assert.equal(c.businessInputs()[0].value, '0');
  assert.equal(c.businessInputs()[0].disabled, true);
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(selectedChoices())')), [
    { questionIndex: 1, value: 0 },
  ]);
  const restored = client({ storage: c.storage });
  await restored.boot({ ...value, current: 'changed' });
  assert.equal(restored.businessInputs()[0].value, '0');
  assert.deepEqual(
    [...c.requests, ...restored.requests].map((request) => [
      request.options.method,
      request.options.body,
    ]),
    [
      [undefined, undefined],
      [undefined, undefined],
      [undefined, undefined],
    ],
  );
});

test('current system follow-ups, access questions and conflicts expose the original investigation navigation, while a current pure decision does not', async () => {
  const selection = { id: '22222222-2222-4222-8222-222222222222', digest: sha('e') };
  for (const classification of ['follow-up', 'access', 'conflict', 'decision']) {
    const value = report(),
      decision = value.report.findings[1],
      finding =
        classification === 'decision'
          ? { ...decision, questionIndex: 0 }
          : {
              questionIndex: 0,
              classification,
              answer: 'The original investigation record remains available.',
              impact: 'Further work can use the same original question.',
              citations:
                classification === 'conflict'
                  ? [citation, { path: 'second-original-requirement.md', sha256: sha('f') }]
                  : [],
              ...(classification === 'access'
                ? { action: 'Check the authorized access path.' }
                : {}),
            };
    value.input = { selection, questions: ['The original question'] };
    value.report.findings = [finding];
    value.citations = finding.citations.map((citation) => ({
      questionIndex: 0,
      citation,
      state: 'current',
      issue: null,
    }));
    const c = client({ pathname: '/investigation' });
    await c.boot(value);
    assert.equal(c.get('continue-investigation').hidden, true, classification);
    let continuationLink = 'continue';
    if (classification === 'decision') {
      assert.equal(c.get('continue').hidden, true);
      assert.ok(c.radios().every((radio) => !radio.checked && !radio.disabled));
      const reading = c.get('retry-read').onclick();
      c.requests[1].respond({ ...value, current: 'changed' });
      await reading;
      assert.equal(c.get('continue-investigation').hidden, false);
      continuationLink = 'continue-investigation';
    } else {
      assert.equal(c.get('continue').hidden, false);
    }
    const target = new URL(c.get(continuationLink).href, 'http://127.0.0.1');
    assert.equal(target.pathname, '/work');
    assert.deepEqual(
      JSON.parse(new URLSearchParams(target.hash.slice(1)).get('investigation')),
      selection,
    );
    assert.ok(c.requests.every((request) => !request.options.method && !request.options.body));
  }
});

test('missing or malformed original investigation selection cannot produce a guessed or stale continuation', async () => {
  const selection = { id: '22222222-2222-4222-8222-222222222222', digest: sha('e') };
  for (const invalid of [
    undefined,
    null,
    [],
    { id: operation },
    { id: 'latest', digest: sha('e') },
    { id: selection.id, digest: 'not-a-digest' },
    { ...selection, latest: true },
  ]) {
    const c = client(),
      value = report({ current: 'changed' });
    value.input.selection = invalid;
    await c.boot(value);
    assert.equal(c.get('continue-investigation').hidden, true);
    assert.equal(c.get('continue-investigation').href, undefined);
    assert.equal(c.requests.length, 1);
  }
  const c = client(),
    value = report();
  value.input.selection = selection;
  await c.boot(value);
  assert.equal(c.get('continue-investigation').hidden, false);
  const reading = c.get('retry-read').onclick(),
    invalidated = report({ current: 'unavailable' });
  delete invalidated.input.selection;
  c.requests[1].respond(invalidated);
  await reading;
  assert.equal(c.get('continue-investigation').hidden, true);
  assert.equal(
    c.get('continue-investigation').href,
    undefined,
    'The old selection is not retained as a current navigation guess',
  );
  assert.ok(c.requests.every((request) => !request.options.method && !request.options.body));
});

test('the concise localized historical state keeps the original backend reason in closed, literal read details', async () => {
  const issue = 'The task or engineering context changed. <Original diagnostic> & retained reason.',
    c = client({ locale: 'zh-CN' });
  await c.boot(report({ current: 'changed', issue }));
  assert.match(c.get('basis-status').textContent, /任务依据已变化/);
  assert.ok(!c.get('basis-status').textContent.includes(issue));
  assert.equal(c.get('investigation-read-details').hidden, false);
  assert.equal(c.get('investigation-read-details').open, false);
  assert.equal(c.get('investigation-read-issue').textContent, issue);
  c.get('investigation-read-details').open = true;
  assert.equal(c.get('investigation-read-issue').textContent, issue);
  const reading = c.get('retry-read').onclick();
  c.requests[1].respond(report({ current: 'unavailable', issue }));
  await reading;
  assert.equal(
    c.get('investigation-read-details').open,
    true,
    'A user-expanded diagnostic remains open after refresh',
  );
  assert.match(c.get('basis-status').textContent, /当前任务依据暂不可读/);
  assert.equal(c.get('investigation-read-issue').textContent, issue);
  assert.ok(!c.get('basis-status').textContent.includes(issue));
  const finalRead = c.get('retry-read').onclick();
  c.requests[2].respond(report());
  await finalRead;
  assert.equal(c.get('investigation-read-details').hidden, true);
  assert.equal(c.get('investigation-read-issue').textContent, '');
});

function businessReport(input) {
  const value = report(),
    original = value.report.findings[1];
  value.report.findings[1] = {
    questionIndex: original.questionIndex,
    classification: 'decision',
    answer: original.answer,
    impact: original.impact,
    citations: original.citations,
    input,
  };
  return value;
}
function enterBusiness(c, text, question = '1') {
  const input = c.businessInputs().find((input) => input.dataset.businessInput === question);
  assert.equal(input.disabled, false, 'The business input must be usable after the read finishes');
  input.value = text;
  input.oninput();
  return input;
}

test('minimal business input labels lead the page while complete historical questions stay traceable in closed details', async () => {
  for (const locale of ['en', 'zh-CN']) {
    for (const spec of [
      { kind: 'number', label: 'Reminder delay', unit: 'minutes', minimum: 0 },
      { kind: 'text', label: 'Customer confirmation label' },
    ]) {
      const originalQuestion =
          'Earlier engineering question: ' +
          'Which stored retry rule and transport mechanism should be investigated? '.repeat(20) +
          '<Keep the complete historical question literal.>',
        value = businessReport(spec),
        c = client({ locale });
      value.input.questions[1] = originalQuestion;
      const before = JSON.stringify({ report: value.report, input: value.input });
      await c.boot(value);
      const card = c
          .get('investigation-attention')
          .children.find((card) => card.dataset.question === '1'),
        heading = card.querySelectorAll('h3')[0],
        basis = card
          .querySelectorAll('details')
          .find((detail) => detail.dataset.evidenceKey === 'basis-1'),
        firstReadText = card.children
          .filter((child) => child.tagName !== 'DETAILS')
          .map((child) => child.textContent)
          .join('');
      assert.equal(heading.textContent, spec.label);
      assert.equal(firstReadText.includes(originalQuestion), false);
      assert.equal(firstReadText.split(spec.label).length - 1, 1, 'Do not repeat the long prompt');
      assert.equal(basis.open, false);
      assert.match(basis.textContent, /Original investigation question|原始调查问题/);
      assert.ok(
        basis.querySelectorAll('p').some((paragraph) => paragraph.textContent === originalQuestion),
      );
      assert.equal(c.businessInputs()[0].getAttribute('aria-labelledby'), heading.id);
      assert.equal(c.businessInputs()[0].value, '', 'The current label never prefills an answer');
      assert.equal(c.get('save-decisions').disabled, true);
      const exact = spec.kind === 'number' ? '0' : '  Ready for confirmation  ',
        expected = [{ questionIndex: 1, value: spec.kind === 'number' ? 0 : exact }];
      enterBusiness(c, exact);
      assert.equal(c.get('save-decisions').disabled, false);
      assert.deepEqual(JSON.parse(c.run('JSON.stringify(selectedChoices())')), expected);
      const restored = client({ locale, storage: c.storage });
      await restored.boot(value);
      assert.equal(restored.businessInputs()[0].value, exact);
      assert.deepEqual(JSON.parse(restored.run('JSON.stringify(selectedChoices())')), expected);
      const saving = restored.get('save-decisions').onclick(),
        request = restored.requests[1],
        body = JSON.parse(request.options.body);
      assert.deepEqual(body.choices, expected);
      request.respond({ saved: true, taskId: 'change', decisions: body.choices });
      await saving;
      assert.ok(restored.get('saved-choice-record').textContent.includes(spec.label));
      assert.equal(
        restored.get('saved-choice-record').textContent.includes(originalQuestion),
        false,
      );
      const recordedCard = restored
        .get('investigation-attention')
        .children.find((card) => card.dataset.question === '1');
      assert.equal(recordedCard.querySelectorAll('h3')[0].textContent, spec.label);
      assert.ok(
        recordedCard
          .querySelectorAll('details')
          .some((detail) => detail.textContent.includes(originalQuestion)),
      );
      assert.equal(
        JSON.stringify({ report: value.report, input: value.input }),
        before,
        'Presentation does not rewrite the original report or questions',
      );
      assert.equal(c.requests.length, 1, 'Typing and retaining a draft never dispatch AI work');
    }
  }
});

test('a number decision shows one empty input, declares only its supported constraints and preserves a real zero', async () => {
  const c = client(),
    value = businessReport({
      kind: 'number',
      label: 'Retry budget',
      unit: 'attempts',
      minimum: 0,
      maximum: 10,
      integer: true,
    });
  await c.boot(value);
  assert.equal(c.radios().length, 0);
  assert.equal(c.businessInputs().length, 1);
  const input = c.businessInputs()[0];
  assert.equal(input.type, 'number');
  assert.equal(input.value, '', 'Zero is not prefilled just because it is the minimum');
  assert.equal(input.disabled, false);
  assert.equal(input.min, '0');
  assert.equal(input.max, '10');
  assert.equal(input.step, '1');
  assert.equal(c.get('save-decisions').disabled, true);
  assert.doesNotMatch(c.get('investigation-attention').textContent, /AI recommends/);
  enterBusiness(c, '0');
  assert.equal(c.get('save-decisions').disabled, false);
  const saving = c.get('save-decisions').onclick(),
    request = c.requests[1],
    body = JSON.parse(request.options.body);
  assert.deepEqual(body.choices, [{ questionIndex: 1, value: 0 }]);
  assert.equal(typeof body.choices[0].value, 'number');
  assert.equal(input.disabled, true);
  request.respond({ saved: true, taskId: 'change', decisions: body.choices });
  await saving;
  assert.match(c.get('saved-choice-record').textContent, /0 attempts/);
});

test('numeric constraints reject invalid values without keeping an earlier valid choice or corrupting the editable draft', async () => {
  const value = businessReport({
      kind: 'number',
      label: 'Retry budget',
      minimum: 0,
      maximum: 10,
      integer: true,
    }),
    c = client();
  await c.boot(value);
  enterBusiness(c, '3');
  assert.equal(c.get('save-decisions').disabled, false);
  for (const invalid of ['-1', '11', '1.5', 'Infinity', 'not a number', '']) {
    enterBusiness(c, invalid);
    assert.equal(c.get('save-decisions').disabled, true, invalid);
    assert.deepEqual(JSON.parse(c.run('JSON.stringify(selectedChoices())')), [], invalid);
    assert.equal(c.run('draftCorrupt'), false);
    assert.equal(c.businessInputs()[0].value, invalid);
  }
  enterBusiness(c, '1.5');
  const restored = client({ storage: c.storage });
  await restored.boot(value);
  assert.equal(restored.businessInputs()[0].value, '1.5');
  assert.equal(restored.businessInputs()[0].disabled, false);
  assert.equal(restored.get('save-decisions').disabled, true);
  enterBusiness(restored, '0');
  assert.equal(restored.get('save-decisions').disabled, false);
});

test('a decimal input without optional bounds permits finite fractional values and exposes no guessed bounds', async () => {
  const c = client();
  await c.boot(businessReport({ kind: 'number', label: 'Adjustment factor' }));
  const input = c.businessInputs()[0];
  assert.equal(input.min, undefined);
  assert.equal(input.max, undefined);
  assert.equal(input.step, 'any');
  enterBusiness(c, '0.25');
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(selectedChoices())')), [
    { questionIndex: 1, value: 0.25 },
  ]);
  assert.equal(c.get('save-decisions').disabled, false);
});

test('a text decision stays blank until typed and retains the exact short text across reload and save', async () => {
  const value = businessReport({ kind: 'text', label: 'Consumer-visible group name' }),
    c = client();
  await c.boot(value);
  const input = c.businessInputs()[0];
  assert.equal(input.type, 'text');
  assert.equal(input.value, '');
  assert.equal(input.maxLength, 1024);
  assert.equal(input.min, undefined);
  assert.equal(input.max, undefined);
  enterBusiness(c, '   ');
  assert.equal(c.get('save-decisions').disabled, true);
  enterBusiness(c, 'x'.repeat(1025));
  assert.equal(c.get('save-decisions').disabled, true);
  assert.equal(c.run('draftCorrupt'), false);
  const exact = '  Original display name <literal>  ';
  enterBusiness(c, exact);
  const restored = client({ storage: c.storage });
  await restored.boot(value);
  assert.equal(restored.businessInputs()[0].value, exact);
  assert.equal(restored.get('save-decisions').disabled, false);
  const saving = restored.get('save-decisions').onclick(),
    request = restored.requests[1],
    body = JSON.parse(request.options.body);
  assert.deepEqual(body.choices, [{ questionIndex: 1, value: exact }]);
  request.respond({ saved: true, taskId: 'change', decisions: body.choices });
  await saving;
  assert.ok(restored.get('saved-choice-record').textContent.includes(exact));
});

test('a scalar save receipt must match its value type and recovery never turns numeric zero into a text answer', async () => {
  const value = businessReport({
      kind: 'number',
      label: 'Retry budget',
      unit: 'attempts',
      minimum: 0,
    }),
    c = client();
  await c.boot(value);
  enterBusiness(c, '0');
  const saving = c.get('save-decisions').onclick();
  c.requests[1].respond({
    saved: true,
    taskId: 'change',
    decisions: [{ questionIndex: 1, value: '0' }],
  });
  await saving;
  assert.match(c.get('investigation-status').textContent, /save is unconfirmed/);
  assert.equal(c.get('saved-choice-record').hidden, true);
  assert.equal(c.businessInputs()[0].disabled, true);
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(selectedChoices())')), [
    { questionIndex: 1, value: 0 },
  ]);
  const restored = client({ storage: c.storage });
  await restored.boot({
    ...value,
    current: 'changed',
    recordedDecisions: { state: 'recorded', choices: [{ questionIndex: 1, value: 0 }] },
  });
  assert.equal(restored.requests.length, 1);
  assert.equal(restored.get('saved-choice-record').hidden, false);
  assert.match(restored.get('saved-choice-record').textContent, /0 attempts/);
  assert.equal(restored.get('save-decisions').hidden, true);
});

test('an explicit scalar retry retains the typed value and original basis after a read confirms no saved choice', async () => {
  const value = businessReport({ kind: 'number', label: 'Retry budget', minimum: 0 }),
    c = client();
  await c.boot(value);
  enterBusiness(c, '0');
  const saving = c.get('save-decisions').onclick(),
    original = c.requests[1].options.body;
  c.requests[1].respond({ error: 'Unconfirmed connection' }, 503);
  await saving;
  const restored = client({ storage: c.storage });
  await restored.boot(value);
  assert.equal(restored.requests.length, 1);
  assert.equal(restored.businessInputs()[0].value, '0');
  assert.equal(restored.businessInputs()[0].disabled, true);
  const retry = restored.get('save-decisions').onclick();
  assert.equal(restored.requests[1].options.body, original);
  restored.requests[1].respond({
    saved: true,
    taskId: 'change',
    decisions: [{ questionIndex: 1, value: 0 }],
  });
  await retry;
});

test('scalar inputs lock during refresh and remain disabled against changed task inputs without losing typed drafts', async () => {
  const value = businessReport({ kind: 'number', label: 'Retry budget', minimum: 0 }),
    c = client();
  await c.boot(value);
  enterBusiness(c, '0');
  const reading = c.get('retry-read').onclick();
  assert.equal(c.businessInputs()[0].disabled, true);
  c.requests[1].respond({ ...value, current: 'changed' });
  await reading;
  assert.equal(c.businessInputs()[0].disabled, true);
  assert.equal(c.businessInputs()[0].value, '0');
  assert.equal(c.get('save-decisions').disabled, true);
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(selectedChoices())')), [
    { questionIndex: 1, value: 0 },
  ]);
  assert.ok(c.requests.every((request) => request.options.body === undefined));
});

test('unsupported or mixed business input declarations do not create editable fields', async () => {
  for (const input of [
    { kind: 'boolean', label: 'Unsupported control' },
    { kind: 'text', label: 'Invalid numeric constraint', minimum: 0 },
    { kind: 'text', label: 'Invalid unit', unit: 'items' },
    { kind: 'number', label: 'Invalid bounds', minimum: 10, maximum: 0 },
  ]) {
    const c = client();
    await c.boot(businessReport(input));
    assert.equal(c.get('investigation-content').hidden, true);
    assert.equal(c.businessInputs().length, 0);
    assert.match(
      c.get('investigation-status').textContent,
      /complete investigation result is not available/,
    );
  }
  const c = client(),
    mixed = businessReport({ kind: 'number', label: 'Ambiguous decision' });
  mixed.report.findings[1].options = report().report.findings[1].options;
  mixed.report.findings[1].recommendation = report().report.findings[1].recommendation;
  await c.boot(mixed);
  assert.equal(c.get('investigation-content').hidden, true);
});

test('existing option decisions and a minimal business field coexist without changing either saved value type', async () => {
  const value = report(),
    c = client(),
    exact = '  Original consumer group  ';
  value.input.questions[2] = 'What group name should consumers see?';
  value.report.findings[2] = {
    questionIndex: 2,
    classification: 'decision',
    answer: 'The original source leaves the name undecided.',
    impact: 'This value appears to consumers.',
    citations: [],
    input: { kind: 'text', label: 'Group name' },
  };
  await c.boot(value);
  assert.equal(c.radios().length, 2);
  assert.equal(c.businessInputs().length, 1);
  assert.ok(c.radios().every((radio) => !radio.checked && !radio.disabled));
  assert.equal(c.businessInputs()[0].value, '');
  choose(c, 'clear');
  assert.equal(c.get('save-decisions').disabled, true);
  enterBusiness(c, exact, '2');
  assert.equal(c.get('save-decisions').disabled, false);
  const saving = c.get('save-decisions').onclick(),
    request = c.requests[1],
    choices = JSON.parse(request.options.body).choices;
  assert.deepEqual(choices, [
    { questionIndex: 1, option: 'clear' },
    { questionIndex: 2, value: exact },
  ]);
  request.respond({ saved: true, taskId: 'change', decisions: choices });
  await saving;
  assert.match(c.get('saved-choice-record').textContent, /Clear pending edits/);
  assert.ok(c.get('saved-choice-record').textContent.includes(exact));
});

function followUpReport(value = report()) {
  value.followUp = {
    previous: {
      status: 'available',
      reference: {
        operation: '33333333-3333-4333-8333-333333333333',
        reportDigest: sha('f'),
      },
    },
    questions: value.report.findings.map((finding) => ({
      identity: { reportDigest: value.reportDigest, questionIndex: finding.questionIndex },
      classification: finding.classification,
      next: {
        fact: 'review-finding',
        decision: 'decision',
        access: 'access',
        'follow-up': 'investigate',
      }[finding.classification],
      citations: { current: finding.citations.length, changed: 0, unavailable: 0 },
      comparison: {
        previousClassification: finding.classification,
        classificationChanged: false,
        wordingChanged: false,
        citations: { added: [], removed: [], retained: finding.citations },
      },
    })),
  };
  return value;
}

function comparisonDetails(c, group, question) {
  return c
    .get(group)
    .children.find((card) => card.dataset.question === String(question))
    ?.querySelectorAll('details')
    .find((detail) => detail.dataset.evidenceKey === 'comparison-' + question);
}

test('classification and citation gaps separate engineering investigation from editable business choices', async () => {
  const value = report();
  value.input.questions.push(
    'Which contradictory source applies?',
    'Which additional fact is current?',
  );
  value.report.findings.push(
    {
      questionIndex: 4,
      classification: 'conflict',
      answer: 'Two declared sources disagree.',
      impact: 'The system must check the authoritative boundary.',
      citations: [citation, { path: 'other-source.md', sha256: sha('f') }],
    },
    {
      ...value.report.findings[0],
      questionIndex: 5,
      answer: 'An independently cited record remains available.',
    },
  );
  value.citations = value.citations.filter((checked) => checked.questionIndex !== 0);
  value.citations.push(
    ...value.report.findings[4].citations.map((citation) => ({
      questionIndex: 4,
      citation,
      state: 'current',
    })),
    { questionIndex: 5, citation, state: 'current' },
  );
  for (const locale of ['en', 'zh-CN']) {
    const c = client({ locale });
    await c.boot(value);
    assert.deepEqual(
      c.get('investigation-attention').children.map((card) => card.dataset.question),
      ['1'],
    );
    assert.deepEqual(
      c.get('investigation-system').children.map((card) => card.dataset.question),
      ['0', '2', '3', '4'],
    );
    assert.deepEqual(
      c.get('investigation-other').children.map((card) => card.dataset.question),
      ['5'],
    );
    assert.equal(c.get('investigation-system').querySelectorAll('input').length, 0);
    assert.equal(c.get('investigation-system').querySelectorAll('button').length, 0);
    assert.equal(c.get('investigation-system').querySelectorAll('select').length, 0);
    assert.equal(c.radios().length, 2);
    assert.ok(c.radios().every((input) => !input.checked));
    assert.doesNotMatch(c.get('investigation-system').textContent, /undefined/);
    choose(c);
    assert.equal(
      c.get('save-decisions').disabled,
      false,
      'Unrelated engineering gaps do not block a valid business choice',
    );
    assertInvestigationTarget(c.get('continue-investigation').href, value);
    assert.equal(c.requests.length, 1, 'Showing system work does not schedule or send anything');
  }
});

test('one explicit previous report comparison is folded, literal, and never promotes citation declarations to current evidence', async () => {
  const value = followUpReport(),
    hostile = '<img src=x onerror="alert(1)">',
    declaration = { path: hostile, sha256: sha('0') },
    item = value.followUp.questions[3];
  item.comparison = {
    previousClassification: 'access',
    classificationChanged: true,
    wordingChanged: true,
    citations: { added: [declaration], removed: [citation], retained: [] },
  };
  value.citations = value.citations.filter((checked) => checked.questionIndex !== 3);
  const c = client();
  await c.boot(value);
  const details = comparisonDetails(c, 'investigation-system', 3);
  assert.ok(details);
  assert.equal(details.open, false);
  assert.ok(details.textContent.includes(hostile));
  assert.equal(details.querySelectorAll('img').length, 0);
  assert.match(details.textContent, /Record differences only/);
  assert.match(details.textContent, /Added citation declarations · 1/);
  assert.match(details.textContent, /Removed citation declarations · 1/);
  assert.match(details.textContent, /Reported access gap → Further investigation/);
  assert.doesNotMatch(details.textContent, /Bytes match|issue resolved|new fact confirmed/i);
  assert.match(
    c.get('investigation-system').textContent,
    /Some supporting evidence changed or is unavailable/,
  );
  assert.ok(
    c
      .get('investigation-previous-detail')
      .textContent.includes(value.followUp.previous.reference.operation),
  );
  assert.equal(c.get('investigation-previous').open, false);
  assert.equal(c.requests.length, 1);
  details.open = true;
  const reading = c.get('retry-read').onclick();
  c.requests[1].respond(value);
  await reading;
  assert.equal(
    comparisonDetails(c, 'investigation-system', 3).open,
    true,
    'A deliberate expanded comparison survives refresh',
  );
});

test('unavailable, unlinked, missing and mismatched previous comparisons never imply unchanged findings or current conclusions', async () => {
  const configurations = [
    [
      'unavailable',
      (value) => {
        value.followUp.previous = {
          ...value.followUp.previous,
          status: 'unavailable',
          issue: '<script>missing archive</script>',
        };
      },
    ],
    [
      'none',
      (value) => {
        value.followUp.previous = { status: 'none' };
      },
    ],
    [
      'missing',
      (value) => {
        delete value.followUp;
      },
    ],
    [
      'wrong-report',
      (value) => {
        value.followUp.questions.forEach((item) => {
          item.identity.reportDigest = sha('1');
        });
      },
    ],
    [
      'missing-comparison',
      (value) => {
        value.followUp.questions.forEach((item) => {
          item.comparison = null;
        });
      },
    ],
  ];
  for (const [kind, change] of configurations) {
    const value = followUpReport();
    change(value);
    const c = client();
    await c.boot(value);
    assert.equal(comparisonDetails(c, 'investigation-system', 3), undefined, kind);
    assert.equal(
      c.get('investigation-system').children.length,
      2,
      'Missing comparison does not hide current report follow-ups',
    );
    assert.equal(c.get('investigation-attention').children.length, 1);
    assert.doesNotMatch(
      c.get('investigation-previous-detail').textContent,
      /identical|resolved|completed/i,
    );
    if (kind === 'unavailable') {
      assert.match(c.get('investigation-previous-heading').textContent, /unavailable/);
      assert.ok(
        c
          .get('investigation-previous-detail')
          .textContent.includes('<script>missing archive</script>'),
      );
      assert.equal(c.get('investigation-previous-detail').querySelectorAll('script').length, 0);
      assert.match(
        c.get('investigation-previous-detail').textContent,
        /No change or progress was inferred/,
      );
    }
    assert.equal(c.requests.length, 1);
  }
});

test('system records survive busy and failed reads as historical while explicit choice drafts remain untouched', async () => {
  const value = followUpReport(),
    c = client();
  await c.boot(value);
  choose(c, 'clear');
  const priorSystemText = c.get('investigation-system').textContent,
    priorDraft = JSON.parse(c.run('JSON.stringify(draft)'));
  const reading = c.get('retry-read').onclick();
  assert.equal(c.get('investigation-system-read-status').hidden, false);
  assert.equal(c.get('investigation-system').textContent, priorSystemText);
  c.requests[1].respond({ error: 'Review is busy; retry after the current request' }, 503);
  await tick();
  assert.equal(c.requests.length, 2);
  assert.equal(c.timers.size, 1);
  c.fireTimer();
  await tick();
  c.requests[2].respond({ error: 'source temporarily unreadable' }, 400);
  await reading;
  assert.equal(c.get('investigation-system').textContent, priorSystemText);
  assert.equal(c.get('investigation-system-read-status').hidden, false);
  assert.match(
    c.get('investigation-system-read-status').textContent,
    /retained records|Current sources could not be checked/,
  );
  assert.equal(c.radios().find((input) => input.value === 'clear').checked, true);
  assert.ok(c.radios().every((input) => input.disabled));
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(draft)')), priorDraft);
  assert.equal(c.get('continue-investigation').hidden, true);
  assert.equal(c.get('save-decisions').disabled, true);
  assert.ok(c.requests.every((request) => request.options.method === undefined));
  const refresh = c.get('retry-read').onclick();
  c.requests[3].respond(value);
  await refresh;
  assert.equal(c.get('investigation-system-read-status').hidden, true);
  assert.equal(c.radios().find((input) => input.value === 'clear').checked, true);
  assert.equal(c.get('save-decisions').disabled, false);
  assertInvestigationTarget(c.get('continue-investigation').href, value);
  assert.deepEqual(c.navigations, []);
});

test('compact engineering excerpts keep full original questions, answers and access actions in expandable basis', async () => {
  const value = report(),
    question = 'Original engineering question with a long locator and qualified context. '.repeat(
      20,
    ),
    answer = 'Full unresolved system investigation explanation. '.repeat(30),
    action = 'Full AI access suggestion with scope and prerequisites. '.repeat(30);
  value.input.questions[2] = question;
  value.report.findings[2].answer = answer;
  value.report.findings[2].action = action;
  value.input.questions[3] = question + ' Follow-up variant.';
  value.report.findings[3].answer = answer + ' Follow-up variant.';
  const c = client();
  await c.boot(value);
  assert.match(
    c.html,
    /\.investigation-system-card h3,\.investigation-system-card \.system-next\{[^}]*-webkit-line-clamp:2/,
  );
  for (const index of [2, 3]) {
    const card = c
        .get('investigation-system')
        .children.find((item) => item.dataset.question === String(index)),
      basis = card
        .querySelectorAll('details')
        .find((detail) => detail.dataset.evidenceKey === 'basis-' + index);
    assert.equal(basis.open, false);
    assert.ok(basis.textContent.includes(value.input.questions[index]));
    assert.ok(basis.textContent.includes(value.report.findings[index].answer));
    assert.ok(basis.textContent.includes(value.report.findings[index].impact));
    if (index === 2) assert.ok(basis.textContent.includes(action));
    assert.equal(card.querySelectorAll('input').length, 0);
    const excerpt = card.children.find((child) => child.className === 'system-next');
    assert.ok(excerpt, 'Only a visually bounded excerpt is shown before the full basis');
    basis.open = true;
    assert.equal(basis.open, true);
  }
  const refreshing = c.get('retry-read').onclick();
  c.requests[1].respond(value);
  await refreshing;
  assert.ok(
    c
      .get('investigation-system')
      .children.every(
        (card) =>
          card
            .querySelectorAll('details')
            .find((detail) => detail.dataset.evidenceKey === 'basis-' + card.dataset.question).open,
      ),
  );
});

test('empty and partial business answers preserve manual investigation in advanced details; only valid complete choices prioritize saving', async () => {
  const value = report();
  value.report.findings[2] = {
    questionIndex: 2,
    classification: 'decision',
    answer: 'A business value remains unspecified.',
    impact: 'The explicit value changes the intended outcome.',
    citations: [],
    input: { kind: 'number', label: 'Business allowance', minimum: 0, integer: true },
  };
  const c = client();
  await c.boot(value);
  const next = c.get('continue-investigation'),
    save = c.get('save-decisions');
  assert.equal(
    c.run('canChoose()'),
    true,
    'Fields are usable even though saving is not yet available',
  );
  assert.equal(next.hidden, false);
  assert.equal(next.classList.contains('primary-link'), false);
  assert.match(c.html, /Manual continuation \(advanced\)[\s\S]*id="continue-investigation"/);
  assert.equal(save.disabled, true);
  assertInvestigationTarget(next.href, value);
  assert.match(c.get('continuation-note').textContent, /before answering business questions/);
  assert.match(c.get('continuation-note').textContent, /Unsaved choices are not applied/);
  assert.match(c.html, /#save-decisions:enabled,[^{]*\{color:white;background:#6a54b8/);
  assert.doesNotMatch(c.html, /#save-decisions[,\{]/);
  await save.onclick();
  assert.equal(c.requests.length, 1, 'An empty answer does not create a save request');

  enterBusiness(c, '0', '2');
  assert.equal(
    save.disabled,
    true,
    'One entered field does not bypass the remaining explicit option',
  );
  assert.equal(next.hidden, false);
  assert.equal(next.classList.contains('primary-link'), false);
  assertInvestigationTarget(next.href, value);
  await save.onclick();
  assert.equal(c.requests.length, 1, 'Partial answers remain local drafts');
  assert.deepEqual(c.navigations, []);

  choose(c, 'clear');
  assert.equal(save.disabled, false);
  assert.equal(next.hidden, false, 'Continuing investigation remains available without saving');
  assert.equal(next.classList.contains('primary-link'), false);
  assertInvestigationTarget(next.href, value);
  enterBusiness(c, '0.5', '2');
  assert.equal(
    save.disabled,
    true,
    'Invalid numeric input restores the investigation action without relaxing validation',
  );
  assert.equal(next.classList.contains('primary-link'), false);
  enterBusiness(c, '0', '2');
  assert.equal(save.disabled, false);
  assert.equal(next.classList.contains('primary-link'), false);
  assert.equal(c.requests.length, 1, 'Completing fields never saves automatically');
  const saving = save.onclick(),
    request = c.requests[1],
    body = JSON.parse(request.options.body);
  assert.deepEqual(body.choices, [
    { questionIndex: 1, option: 'clear' },
    { questionIndex: 2, value: 0 },
  ]);
  request.respond({ saved: true, taskId: value.taskId, decisions: body.choices });
  await saving;
  assert.equal(c.get('saved-choice-record').hidden, false);
  assertInvestigationTarget(c.get('saved-continue').href, value);
});

test('the integrated investigation action immediately locks during source refresh and stays locked after a failed read', async () => {
  const c = client(),
    value = report({ delegationEnabled: true });
  await c.boot(value);
  c.requests[1].respond({ available: true, current: null, note: 'Original local scope' });
  await tick();
  assert.equal(c.get('investigation-delegation-start').disabled, false);
  const reading = c.get('retry-read').onclick();
  assert.equal(c.get('investigation-delegation-start').disabled, true);
  c.requests[2].respond({ error: 'Original source unavailable' }, 503);
  await reading;
  assert.equal(c.get('investigation-delegation-start').disabled, true);
  await c.get('investigation-delegation-start').onclick();
  assert.equal(c.requests.filter((request) => request.options.method === 'POST').length, 0);
});

test('saving business choices with system investigation enabled rechecks the report in place without navigating to manual preparation or starting work', async () => {
  const c = client(),
    value = report({ delegationEnabled: true });
  await c.boot(value);
  c.requests[1].respond({ available: true, current: null, note: 'Original local scope' });
  await tick();
  choose(c);
  const saving = c.get('save-decisions').onclick(),
    request = c.requests[2],
    body = JSON.parse(request.options.body);
  request.respond({ saved: true, taskId: 'change', decisions: body.choices });
  await tick();
  assert.equal(c.requests[3].path, '/tasks/change/api/investigations/' + operation);
  assert.equal(c.get('investigation-delegation-start').disabled, true);
  c.requests[3].respond({
    ...value,
    current: 'changed',
    recordedDecisions: { state: 'recorded', choices: body.choices },
  });
  await saving;
  assert.equal(c.get('saved-choice-record').hidden, false);
  assert.deepEqual(c.navigations, []);
  assert.equal(c.requests.filter((item) => item.options.method === 'POST').length, 1);
  assert.equal(c.get('investigation-delegation-start').disabled, true);
});

for (const [state, expected] of [
  ['queued', /后续进展以下方查证状态为准/],
  ['continued', /已关联到本次查证/],
  ['blocked', /暂不能继续.*无需再次提交答案/],
  ['not-owned', /当前没有可直接继续的查证过程/],
  ['not-applicable', /未应用到其他查证过程/],
  ['invalid', /继续状态尚未确认.*无需再次提交答案/],
]) {
  test(`a confirmed business save stays confirmed when continuation is ${state}`, async () => {
    const c = client({ locale: 'zh-CN' }),
      value = report({ delegationEnabled: true });
    await c.boot(value);
    c.requests[1].respond({ available: true, current: null, note: 'Original local scope' });
    await tick();
    choose(c);
    const saving = c.get('save-decisions').onclick(),
      request = c.requests[2],
      body = JSON.parse(request.options.body);
    request.respond({
      saved: true,
      taskId: 'change',
      decisions: body.choices,
      decisionContinuation:
        state === 'invalid'
          ? { state: 'continued', delegation: '<untrusted>' }
          : {
              state,
              delegation: '33333333-3333-4333-8333-333333333333',
              issue: 'Internal detail must not replace the saved result',
            },
    });
    await tick();
    assert.equal(c.get('saved-choice-record').hidden, false);
    assert.equal(c.get('decision-continuation').hidden, false);
    assert.match(c.get('decision-continuation').textContent, expected);
    assert.doesNotMatch(c.get('decision-continuation').textContent, /Internal detail|<untrusted>/);
    c.requests[3].respond({
      ...value,
      current: 'changed',
      recordedDecisions: { state: 'recorded', choices: body.choices },
    });
    await saving;
    assert.match(c.get('decision-continuation').textContent, expected);
    assert.equal(c.get('save-decisions').hidden, true);
    assert.equal(
      c.storage.size,
      1,
      'Only the existing browser capability remains; no pending save is kept',
    );
    assert.deepEqual(c.navigations, []);
    assert.equal(c.requests.filter((item) => item.options.method === 'POST').length, 1);
  });
}

test('a later report shows exactly bound previous answers without new fields or writes', async () => {
  const value = report(),
    choices = [{ questionIndex: 1, option: 'retain' }];
  value.inheritedDecisions = {
    state: 'recorded',
    target: { operation, reportDigest: value.reportDigest },
    configDigest: value.configDigest,
    contractDigest: value.contractDigest,
    choices,
    provenance: { operation: '33333333-3333-4333-8333-333333333333', reportDigest: sha('f') },
    issue: null,
  };
  const c = client({ locale: 'zh-CN' });
  await c.boot(value);
  assert.equal(c.radios().length, 0);
  assert.equal(c.get('save-decisions').hidden, true);
  assert.equal(c.get('saved-choice-record').hidden, false);
  assert.match(
    c.get('saved-choice-record').textContent,
    /Retain pending edits.*此前已明确保存的相同答案/,
  );
  const source = c.get('saved-choice-record').children.find((item) => item.tagName === 'A');
  assert.equal(
    source.href,
    '/tasks/change/investigation#operation=' + value.inheritedDecisions.provenance.operation,
  );
  await c.get('save-decisions').onclick();
  assert.equal(c.requests.filter((item) => item.options.method === 'POST').length, 0);
  assert.deepEqual(c.navigations, []);
});

for (const mismatch of ['report', 'task', 'source', 'choice', 'unavailable']) {
  test(`inherited answers with a ${mismatch} mismatch are not applied or requested again`, async () => {
    const value = report();
    value.inheritedDecisions = {
      state: 'recorded',
      target: { operation, reportDigest: value.reportDigest },
      configDigest: value.configDigest,
      contractDigest: value.contractDigest,
      choices: [{ questionIndex: 1, option: 'retain' }],
      provenance: { operation: '33333333-3333-4333-8333-333333333333', reportDigest: sha('f') },
      issue: null,
    };
    const inherited = value.inheritedDecisions;
    if (mismatch === 'report') inherited.target.reportDigest = sha('a');
    if (mismatch === 'task') inherited.contractDigest = sha('a');
    if (mismatch === 'source') inherited.provenance.operation = 'not-an-operation';
    if (mismatch === 'choice') inherited.choices[0].option = 'not-an-option';
    if (mismatch === 'unavailable') inherited.state = 'unavailable';
    const c = client({ locale: 'zh-CN' });
    await c.boot(value);
    assert.equal(c.get('saved-choice-record').hidden, true);
    assert.equal(c.get('save-decisions').disabled, true);
    assert.equal(
      c.radios().length,
      0,
      'Unconfirmed prior answers must not become another questionnaire',
    );
    assert.match(c.get('decision-note').textContent, /此前答案暂时无法与本报告核对.*无需重复填写/);
    await c.get('save-decisions').onclick();
    assert.equal(c.requests.length, 1);
  });
}

test('an exact report digest link opens and retains its identity across a refresh', async () => {
  const c = client({
    hash: '#operation=' + operation + '&reportDigest=' + sha('b') + '&token=fixture',
  });
  assert.equal(c.requests.length, 1);
  await c.boot();
  assert.equal(c.run('loaded.reportDigest'), sha('b'));
  const hash = c.run('location.hash');
  assert.equal(new URLSearchParams(hash.slice(1)).get('reportDigest'), sha('b'));
  assert.doesNotMatch(hash, /token/);
  const refreshed = client({ hash, storage: c.storage });
  await refreshed.boot();
  assert.equal(refreshed.run('loaded.reportDigest'), sha('b'));
  assert.equal(refreshed.run('selectedReportDigest'), sha('b'));
  assert.equal(refreshed.requests.filter((request) => request.options.method === 'POST').length, 0);
});

for (const suffix of [
  'reportDigest=',
  'reportDigest=not-a-digest',
  'reportDigest=' + sha('B'),
  'reportDigest=' + sha('b') + '&reportDigest=' + sha('b'),
]) {
  test('invalid exact report digest navigation never reads: ' + suffix, () => {
    const c = client({ hash: '#operation=' + operation + '&token=fixture&' + suffix });
    assert.equal(c.requests.length, 0);
    assert.equal(c.run('operation'), null);
    assert.equal(c.run('location.hash'), '');
    assert.equal(c.get('retry-read').disabled, true);
  });
}

test('an exact report digest link refuses a mismatched response and retry keeps the same binding', async () => {
  const c = client({
    hash: '#operation=' + operation + '&reportDigest=' + sha('f') + '&token=fixture',
  });
  await c.boot();
  assert.equal(c.run('loaded'), null);
  assert.equal(c.run('readFailed'), true);
  assert.equal(c.get('save-decisions').disabled, true);
  assert.match(c.get('investigation-status').textContent, /does not match the exact report/);
  const retry = c.get('retry-read').onclick();
  c.requests[1].respond(report({ reportDigest: sha('f') }));
  await retry;
  assert.equal(c.run('loaded.reportDigest'), sha('f'));
  assert.equal(c.run('selectedReportDigest'), sha('f'));
  assert.equal(c.requests.length, 2);
});

test('same-operation digest navigation rereads and rejects the preceding late response', async () => {
  const c = client({
    hash: '#operation=' + operation + '&reportDigest=' + sha('b') + '&token=fixture',
  });
  c.changeHash('#operation=' + operation + '&reportDigest=' + sha('f'));
  assert.equal(c.requests.length, 2);
  c.requests[1].respond(
    report({ reportDigest: sha('f'), taskTitle: 'Exact newly selected report' }),
  );
  await tick();
  c.requests[0].respond(report({ taskTitle: 'Incorrect old digest' }));
  await tick();
  assert.equal(c.run('loaded.reportDigest'), sha('f'));
  assert.equal(c.get('investigation-task-title').textContent, 'Exact newly selected report');
  c.changeHash(
    '#operation=' + operation + '&reportDigest=' + sha('f') + '&reportDigest=' + sha('b'),
  );
  assert.equal(c.requests.length, 2);
  assert.equal(c.run('selectedReportDigest'), sha('f'));
  assert.equal(new URLSearchParams(c.run('location.hash').slice(1)).get('reportDigest'), sha('f'));
});

test('same-operation digest navigation preserves the original draft without applying it to a different report', async () => {
  const c = client({
    hash: '#operation=' + operation + '&reportDigest=' + sha('b') + '&token=fixture',
  });
  await c.boot();
  choose(c, 'clear');
  c.changeHash('#operation=' + operation + '&reportDigest=' + sha('f'));
  c.requests[1].respond(report({ reportDigest: sha('f') }));
  await tick();
  assert.equal(c.run('draft.reportDigest'), sha('b'));
  assert.equal(c.get('save-decisions').disabled, true);
  assert.ok(c.radios().every((radio) => !radio.checked));
  c.changeHash('#operation=' + operation + '&reportDigest=' + sha('b'));
  c.requests[2].respond(report());
  await tick();
  assert.equal(c.radios().find((radio) => radio.value === 'clear').checked, true);
  assert.equal(c.requests.filter((request) => request.options.method === 'POST').length, 0);
});

test('same-operation digest navigation cannot discard a draft after storage failure', async () => {
  const c = client({
    hash: '#operation=' + operation + '&reportDigest=' + sha('b') + '&token=fixture',
  });
  await c.boot();
  choose(c, 'clear');
  c.storage.set = () => {
    throw Error('Original storage failure');
  };
  c.changeHash('#operation=' + operation + '&reportDigest=' + sha('f'));
  assert.equal(c.requests.length, 1);
  assert.equal(c.run('selectedReportDigest'), sha('b'));
  assert.equal(new URLSearchParams(c.run('location.hash').slice(1)).get('reportDigest'), sha('b'));
  assert.equal(c.radios().find((radio) => radio.value === 'clear').checked, true);
});

test('same-page report navigation reads the selected report and preserves each report draft without saving or starting work', async () => {
  const c = client(),
    nextOperation = '44444444-4444-4444-8444-444444444444';
  await c.boot();
  choose(c, 'clear');
  c.changeHash('#operation=' + nextOperation);
  assert.equal(
    c.get('investigation-content').hidden,
    true,
    'Old content cannot be shown under the new report URL',
  );
  assert.equal(c.requests[1].path, '/tasks/change/api/investigations/' + nextOperation);
  c.requests[1].respond(report({ operation: nextOperation }));
  await tick();
  assert.equal(c.get('investigation-content').hidden, false);
  assert.ok(
    c.radios().every((radio) => !radio.checked),
    'Old answers are not applied to another report',
  );
  assert.match(c.get('native-work').href, new RegExp(nextOperation + '$'));
  c.changeHash('#operation=' + operation);
  c.requests[2].respond(report());
  await tick();
  assert.equal(c.radios().find((radio) => radio.value === 'clear').checked, true);
  assert.equal(c.requests.filter((item) => item.options.method === 'POST').length, 0);
});

test('a preceding report read cannot replace a newly selected report and invalid links cannot silently select work', async () => {
  const c = client(),
    nextOperation = '44444444-4444-4444-8444-444444444444';
  c.changeHash('#operation=' + nextOperation);
  assert.equal(c.requests.length, 2);
  c.requests[1].respond(report({ operation: nextOperation }));
  await tick();
  c.requests[0].respond(report({ taskTitle: 'Incorrect old report' }));
  await tick();
  assert.equal(c.run('loaded.operation'), nextOperation);
  assert.notEqual(c.get('investigation-task-title').textContent, 'Incorrect old report');
  c.changeHash('#operation=' + operation + '&operation=' + nextOperation);
  assert.equal(c.requests.length, 2);
  assert.match(c.get('investigation-status').textContent, /report link is invalid/);
  assert.equal(c.run('operation'), nextOperation);
});

test('an in-flight choice save prevents report switching and keeps its exact original response binding', async () => {
  const c = client(),
    nextOperation = '44444444-4444-4444-8444-444444444444';
  await c.boot();
  choose(c);
  const saving = c.get('save-decisions').onclick(),
    request = c.requests[1],
    body = JSON.parse(request.options.body);
  c.changeHash('#operation=' + nextOperation);
  assert.equal(c.run('operation'), operation);
  assert.equal(c.requests.length, 2);
  assert.match(c.get('investigation-status').textContent, /save is still being checked/);
  request.respond({ saved: true, taskId: 'change', decisions: body.choices });
  await saving;
  assert.equal(c.get('saved-choice-record').hidden, false);
  assert.equal(c.run('operation'), operation);
});

test('report switching cannot discard a business draft when its storage fails', async () => {
  const c = client(),
    nextOperation = '44444444-4444-4444-8444-444444444444';
  await c.boot();
  c.storage.set = () => {
    throw new Error('Original storage failure');
  };
  choose(c, 'clear');
  c.changeHash('#operation=' + nextOperation);
  assert.equal(c.run('operation'), operation);
  assert.equal(c.requests.length, 1);
  assert.equal(c.radios().find((radio) => radio.value === 'clear').checked, true);
  assert.match(c.get('investigation-status').textContent, /could not be retained/);
});

const liveDelegationId = '33333333-3333-4333-8333-333333333333',
  liveNextOperation = '44444444-4444-4444-8444-444444444444';
function liveDelegation(extra = {}) {
  return {
    id: liveDelegationId,
    taskId: 'change',
    origin: { operation, reportDigest: sha('b') },
    latestReport: { operation: liveNextOperation, reportDigest: sha('f') },
    state: 'waiting',
    activeOperation: null,
    cycles: 1,
    reads: 2,
    bytes: 100,
    stopReasons: [],
    message: 'Independent results retained; waiting for the business answer.',
    ownerPresent: true,
    decisionWait: {
      operation: liveNextOperation,
      reportDigest: sha('f'),
      questionIndices: [1],
    },
    ...extra,
  };
}
async function liveClient({
  retained = true,
  draft = false,
  following = true,
  digest = null,
} = {}) {
  const storage = new Map();
  if (retained)
    storage.set(
      'clinx-investigation-delegation:fixture:/tasks/change:' + operation + ':' + sha('b'),
      JSON.stringify({
        version: 1,
        id: liveDelegationId,
        origin: { operation, reportDigest: sha('b') },
      }),
    );
  const c = client({
    storage,
    locale: 'zh-CN',
    hash:
      '#operation=' +
      operation +
      '&token=fixture' +
      (digest ? '&reportDigest=' + digest : '') +
      (following ? '&follow=1' : ''),
  });
  await c.boot(report({ delegationEnabled: true }));
  if (draft) choose(c, 'clear');
  return c;
}
const liveNextReport = () =>
  report({
    operation: liveNextOperation,
    reportDigest: sha('f'),
    delegationEnabled: true,
    taskTitle: 'Independent findings are available',
  });

test('a previously started live investigation displays its new report without another user action or write', async () => {
  const c = await liveClient();
  c.requests[1].respond(liveDelegation());
  await tick();
  assert.equal(c.requests[2].path, '/tasks/change/api/investigations/' + liveNextOperation);
  assert.equal(
    c.run('operation'),
    operation,
    'Keep the visible report until its successor is read',
  );
  c.requests[2].respond(liveNextReport());
  await tick();
  assert.equal(c.run('operation'), liveNextOperation);
  assert.equal(c.get('investigation-task-title').textContent, 'Independent findings are available');
  assert.match(c.get('investigation-status').textContent, /已自动显示最新查证结果/);
  assert.ok(c.radios().every((radio) => !radio.checked));
  assert.equal(c.requests.filter((request) => request.options.method === 'POST').length, 0);
});

test('following an exact report updates its URL digest and keeps that binding on refresh', async () => {
  const c = await liveClient({ digest: sha('b') });
  c.requests[1].respond(liveDelegation());
  await tick();
  c.requests[2].respond(liveNextReport());
  await tick();
  const hash = c.run('location.hash'),
    query = new URLSearchParams(hash.slice(1));
  assert.equal(query.get('operation'), liveNextOperation);
  assert.equal(query.get('reportDigest'), sha('f'));
  assert.equal(query.get('follow'), '1');
  const refreshed = client({ hash, storage: c.storage });
  await refreshed.boot(liveNextReport());
  assert.equal(refreshed.run('loaded.reportDigest'), sha('f'));
  assert.equal(refreshed.run('investigationReportFollow'), true);
});

test('a trusted follow update with the same operation and a newer digest reads that exact report', async () => {
  const c = await liveClient({ digest: sha('b') });
  c.requests[1].respond(
    liveDelegation({
      latestReport: { operation, reportDigest: sha('f') },
      decisionWait: { operation, reportDigest: sha('f'), questionIndices: [1] },
    }),
  );
  await tick();
  assert.equal(c.requests[2].path, '/tasks/change/api/investigations/' + operation);
  c.requests[2].respond(report({ reportDigest: sha('f'), delegationEnabled: true }));
  await tick();
  assert.equal(c.run('operation'), operation);
  assert.equal(c.run('loaded.reportDigest'), sha('f'));
  assert.equal(new URLSearchParams(c.run('location.hash').slice(1)).get('reportDigest'), sha('f'));
});

test('a draft preserves an exact linked report while a newer report is available', async () => {
  const c = await liveClient({ digest: sha('b'), draft: true });
  c.requests[1].respond(liveDelegation());
  await tick();
  assert.equal(c.requests.length, 2);
  assert.equal(c.run('loaded.reportDigest'), sha('b'));
  assert.equal(new URLSearchParams(c.run('location.hash').slice(1)).get('reportDigest'), sha('b'));
  assert.equal(c.radios().find((radio) => radio.value === 'clear').checked, true);
});

test('an unsaved answer keeps its report visible while independent results become available', async () => {
  const c = await liveClient({ draft: true });
  c.requests[1].respond(liveDelegation());
  await tick();
  assert.equal(c.requests.length, 2);
  assert.equal(c.run('operation'), operation);
  assert.equal(c.radios().find((radio) => radio.value === 'clear').checked, true);
  assert.match(
    c.get('investigation-delegation-results').href,
    new RegExp(liveNextOperation + '&follow=1$'),
  );
});

test('typing an answer while a newer report is loading cannot replace the original form', async () => {
  const c = await liveClient();
  c.requests[1].respond(liveDelegation());
  await tick();
  choose(c, 'clear');
  c.requests[2].respond(liveNextReport());
  await tick();
  assert.equal(c.run('operation'), operation);
  assert.equal(c.radios().find((radio) => radio.value === 'clear').checked, true);
  assert.equal(c.requests.filter((request) => request.options.method === 'POST').length, 0);
});

for (const invalid of ['operation', 'digest', 'questions']) {
  test(
    'automatic report following refuses a mismatched ' +
      invalid +
      ' and retains the visible report',
    async () => {
      const c = await liveClient();
      c.requests[1].respond(liveDelegation());
      await tick();
      const next = liveNextReport();
      if (invalid === 'operation') next.operation = operation;
      if (invalid === 'digest') next.reportDigest = sha('a');
      if (invalid === 'questions')
        ((next.input = { ...next.input, questions: [...next.input.questions] }),
          (next.input.questions[0] = 'Another question'));
      c.requests[2].respond(next);
      await tick();
      assert.equal(c.run('operation'), operation);
      assert.match(c.get('investigation-status').textContent, /已保留当前内容/);
    },
  );
}

test('reopening a historical report without live following does not redirect even when a start identity was retained', async () => {
  const c = await liveClient({ following: false });
  c.requests[1].respond(liveDelegation());
  await tick();
  assert.equal(c.requests.length, 2);
  assert.equal(c.run('operation'), operation);
});

test('explicitly revisiting a previous report stops automatic following even when the start identity is retained', async () => {
  const c = await liveClient();
  c.requests[1].respond(liveDelegation());
  await tick();
  c.requests[2].respond(liveNextReport());
  await tick();
  c.requests[3].respond({
    available: false,
    current: liveDelegation(),
    note: 'Existing investigation',
  });
  await tick();
  c.changeHash('#operation=' + operation);
  c.requests[4].respond(report({ delegationEnabled: true }));
  await tick();
  c.requests[5].respond(liveDelegation());
  await tick();
  assert.equal(c.run('operation'), operation);
  assert.equal(c.requests.length, 6);
  assert.doesNotMatch(c.run('reportNavigationHash()'), /follow/);
  assert.equal(c.run('investigationReportFollowId'), null);
  assert.equal(c.run('investigationReportFollowOrigin'), null);
});

test('reopening a live result follows its exact delegation even though its start was recorded on the original report', async () => {
  const c = client({ hash: '#operation=' + liveNextOperation + '&token=fixture&follow=1' });
  await c.boot(liveNextReport());
  c.requests[1].respond({
    available: false,
    current: liveDelegation(),
    note: 'Existing investigation',
  });
  await tick();
  assert.equal(c.run('investigationReportFollowId'), liveDelegationId);
  assert.equal(
    c.run('JSON.stringify(investigationReportFollowOrigin)'),
    JSON.stringify({ operation, reportDigest: sha('b') }),
  );
  assert.equal(c.requests.length, 2, 'No need to reread a report that is already displayed');
});

for (const follow of ['follow=0', 'follow=1&follow=1']) {
  test('invalid automatic-follow navigation is rejected: ' + follow, () => {
    const c = client({ hash: '#operation=' + operation + '&token=fixture&' + follow });
    assert.equal(c.requests.length, 0);
    assert.equal(c.run('operation'), null);
  });
}

const newerOperation = '55555555-5555-4555-8555-555555555555';
function newerDelegation() {
  return liveDelegation({
    latestReport: { operation: newerOperation, reportDigest: sha('a') },
    decisionWait: { operation: newerOperation, reportDigest: sha('a'), questionIndices: [1] },
  });
}
function newerReport() {
  return report({
    operation: newerOperation,
    reportDigest: sha('a'),
    delegationEnabled: true,
    taskTitle: 'The latest independently read report',
  });
}

for (const first of ['older', 'newer']) {
  test(
    'automatic report reads keep the current delegation latest when ' + first + ' returns first',
    async () => {
      const c = await liveClient();
      c.requests[1].respond(liveDelegation());
      await tick();
      const older = c.requests[2];
      assert.equal(older.path, '/tasks/change/api/investigations/' + liveNextOperation);
      c.fireTimer();
      c.requests[3].respond(newerDelegation());
      await tick();
      const newer = c.requests[4];
      assert.equal(newer.path, '/tasks/change/api/investigations/' + newerOperation);
      const originalVersion = c.run('version');
      if (first === 'older') {
        older.respond(liveNextReport());
        await tick();
        assert.equal(
          c.run('operation'),
          operation,
          'An obsolete result cannot change the visible report',
        );
        assert.equal(
          c.run('version'),
          originalVersion,
          'An obsolete result cannot invalidate the newer read',
        );
        newer.respond(newerReport());
      } else {
        newer.respond(newerReport());
        await tick();
        older.respond(liveNextReport());
      }
      await tick();
      assert.equal(c.run('operation'), newerOperation);
      assert.equal(c.run('loaded.reportDigest'), sha('a'));
      assert.equal(
        c.get('investigation-task-title').textContent,
        'The latest independently read report',
      );
      assert.equal(c.requests.filter((request) => request.options.method === 'POST').length, 0);
    },
  );
}

for (const invalidation of [
  'owner missing',
  'unknown',
  'stopped',
  'failed read',
  'wrong identity',
]) {
  test('an in-flight report cannot override delegation uncertainty: ' + invalidation, async () => {
    const c = await liveClient();
    c.requests[1].respond(liveDelegation());
    await tick();
    c.fireTimer();
    const state = liveDelegation();
    delete state.decisionWait;
    if (invalidation === 'owner missing') state.ownerPresent = false;
    if (['unknown', 'stopped'].includes(invalidation)) state.state = invalidation;
    if (invalidation === 'wrong identity') state.id = newerOperation;
    c.requests[3].respond(
      invalidation === 'failed read' ? { error: 'Temporary read failure' } : state,
      invalidation === 'failed read' ? 500 : 200,
    );
    await tick();
    const status = c.get('investigation-delegation-status').textContent;
    c.requests[2].respond(liveNextReport());
    await tick();
    assert.equal(c.run('operation'), operation);
    assert.equal(c.get('investigation-delegation-status').textContent, status);
    assert.equal(c.requests.filter((request) => request.options.method === 'POST').length, 0);
  });
}

test('a newer digest for the same report operation invalidates the preceding read', async () => {
  const c = await liveClient();
  c.requests[1].respond(liveDelegation());
  await tick();
  c.fireTimer();
  c.requests[3].respond(
    liveDelegation({
      latestReport: { operation: liveNextOperation, reportDigest: sha('a') },
      decisionWait: { operation: liveNextOperation, reportDigest: sha('a'), questionIndices: [1] },
    }),
  );
  await tick();
  c.requests[2].respond(liveNextReport());
  await tick();
  assert.equal(c.run('operation'), operation);
  c.requests[4].respond({ ...liveNextReport(), reportDigest: sha('a') });
  await tick();
  assert.equal(c.run('operation'), liveNextOperation);
  assert.equal(c.run('loaded.reportDigest'), sha('a'));
});

test('switching to explicit history on the same operation invalidates its pending automatic read', async () => {
  const c = await liveClient();
  c.requests[1].respond(liveDelegation());
  await tick();
  c.changeHash('#operation=' + operation);
  c.requests[2].respond(liveNextReport());
  await tick();
  assert.equal(c.run('operation'), operation);
  assert.equal(c.run('investigationReportFollow'), false);
  assert.equal(c.requests.filter((request) => request.options.method === 'POST').length, 0);
});

test('a pending business save keeps its exact report while an earlier automatic read finishes', async () => {
  const c = await liveClient();
  c.requests[1].respond(liveDelegation());
  await tick();
  choose(c, 'clear');
  const saving = c.get('save-decisions').onclick();
  const save = c.requests[3],
    body = JSON.parse(save.options.body);
  c.requests[2].respond(liveNextReport());
  await tick();
  assert.equal(c.run('operation'), operation);
  assert.equal(c.run('writing'), true);
  assert.equal(c.run('draft.pending'), true);
  assert.equal(c.radios().find((radio) => radio.value === 'clear').checked, true);
  save.respond({ error: 'Save acknowledgement unavailable' }, 500);
  await saving;
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(draft.choices)')), body.choices);
  assert.equal(c.requests.filter((request) => request.options.method === 'POST').length, 1);
});

test('an explicit start that immediately returns a completed report follows it without a polling turn', async () => {
  const c = await liveClient({ retained: false, following: false });
  c.requests[1].respond({ available: true, current: null, note: 'Ready' });
  await tick();
  const starting = c.get('investigation-delegation-start').onclick();
  assert.equal(c.requests[2].options.method, 'POST');
  c.requests[2].respond(liveDelegation({ state: 'completed', decisionWait: undefined }));
  await starting;
  await tick();
  assert.equal(c.timers.size, 0);
  assert.equal(c.requests[3]?.path, '/tasks/change/api/investigations/' + liveNextOperation);
  c.requests[3].respond(liveNextReport());
  await tick();
  assert.equal(c.run('operation'), liveNextOperation);
  assert.equal(c.requests.filter((request) => request.options.method === 'POST').length, 1);
});

test('returning to the same latest reference does not revive an older read attempt', async () => {
  const c = await liveClient();
  c.requests[1].respond(liveDelegation());
  await tick();
  c.fireTimer();
  c.requests[3].respond(newerDelegation());
  await tick();
  c.fireTimer();
  c.requests[5].respond(liveDelegation());
  await tick();
  assert.equal(c.requests[6].path, c.requests[2].path);
  c.requests[2].respond(liveNextReport());
  await tick();
  assert.equal(
    c.run('operation'),
    operation,
    'A superseded attempt stays obsolete even after A → B → A',
  );
  c.requests[4].respond(newerReport());
  await tick();
  assert.equal(c.run('operation'), operation);
  c.requests[6].respond(liveNextReport());
  await tick();
  assert.equal(c.run('operation'), liveNextOperation);
  assert.equal(c.requests.filter((request) => request.options.method === 'POST').length, 0);
});

test('an obsolete busy report read does not keep retrying or block the latest report', async () => {
  const c = await liveClient();
  c.requests[1].respond(liveDelegation());
  await tick();
  c.requests[2].respond({ error: 'Review is busy; retry after the current request' }, 503);
  await tick();
  assert.equal(c.fireTimer(), 2000);
  c.requests[3].respond(newerDelegation());
  await tick();
  assert.equal(c.fireTimer(), 250);
  await tick();
  assert.equal(c.requests.length, 5, 'The obsolete busy read does not fetch again');
  c.requests[4].respond(newerReport());
  await tick();
  assert.equal(c.run('operation'), newerOperation);
  assert.equal(c.requests.filter((request) => request.options.method === 'POST').length, 0);
});

test('a report arriving during delegation refresh stays put and is read again after the state is confirmed', async () => {
  const c = await liveClient();
  c.requests[1].respond(liveDelegation());
  await tick();
  c.fireTimer();
  c.requests[2].respond(liveNextReport());
  await tick();
  assert.equal(c.run('operation'), operation);
  c.requests[3].respond(liveDelegation());
  await tick();
  assert.equal(c.requests[4].path, '/tasks/change/api/investigations/' + liveNextOperation);
  c.requests[4].respond(liveNextReport());
  await tick();
  assert.equal(c.run('operation'), liveNextOperation);
});

test('answering the current live business question opts into the same investigation and displays its next report after one save', async () => {
  const c = await liveClient({ following: false });
  c.requests[1].respond(
    liveDelegation({
      latestReport: null,
      decisionWait: { operation, reportDigest: sha('b'), questionIndices: [1] },
    }),
  );
  await tick();
  assert.equal(c.run('investigationReportFollow'), false);
  assert.equal(c.requests.length, 2);
  assert.equal(
    c.get('investigation-delegation-decision').href,
    '/tasks/change/investigation#operation=' + operation + '&follow=1',
  );
  let prevented = false;
  c.get('investigation-delegation-decision').onclick({
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.equal(c.run('investigationReportFollow'), true);
  assert.equal(c.run('investigationReportFollowId'), liveDelegationId);
  assert.equal(
    c.run('JSON.stringify(investigationReportFollowOrigin)'),
    JSON.stringify({ operation, reportDigest: sha('b') }),
  );
  assert.equal(c.requests.length, 2, 'Choosing the answer entry sends no new work or read');
  choose(c, 'clear');
  const saving = c.get('save-decisions').onclick(),
    body = JSON.parse(c.requests[2].options.body);
  c.requests[2].respond({
    saved: true,
    taskId: 'change',
    decisions: body.choices,
    decisionContinuation: { state: 'queued', delegation: liveDelegationId },
  });
  await tick();
  c.requests[3].respond(
    report({
      delegationEnabled: true,
      recordedDecisions: { state: 'recorded', choices: body.choices },
    }),
  );
  await saving;
  assert.equal(c.run('operation'), operation);
  c.fireTimer();
  c.requests[4].respond(liveDelegation({ state: 'completed', decisionWait: undefined }));
  await tick();
  assert.equal(c.requests[5].path, '/tasks/change/api/investigations/' + liveNextOperation);
  c.requests[5].respond(liveNextReport());
  await tick();
  assert.equal(c.run('operation'), liveNextOperation);
  assert.equal(c.requests.filter((request) => request.options.method === 'POST').length, 1);
  assert.deepEqual(c.navigations, []);
});

function completedLiveDelegation(extra = {}) {
  return liveDelegation({
    state: 'completed',
    cycles: 2,
    reads: 4,
    bytes: 256,
    decisionWait: undefined,
    message: 'This bounded investigation ended with its cumulative reads retained.',
    ...extra,
  });
}

function assertCompletedDelegation(c, { locale = 'en', ownerPresent = true } = {}) {
  assert.equal(c.run('investigationDelegationView.id'), liveDelegationId);
  assert.equal(c.run('investigationDelegationView.origin.operation'), operation);
  assert.equal(c.run('investigationDelegationView.origin.reportDigest'), sha('b'));
  assert.equal(c.get('investigation-delegation-start').hidden, true);
  assert.equal(c.get('investigation-delegation-start').disabled, true);
  assert.equal(c.get('investigation-delegation-history').hidden, true);
  assert.equal(c.get('investigation-delegation-absent').hidden, ownerPresent);
  assert.equal(c.get('investigation-delegation-stop').hidden, true);
  assert.equal(c.get('investigation-delegation-work').hidden, true);
  assert.equal(c.timers.size, 0);
  assert.equal(
    c.get('investigation-delegation-status').textContent,
    locale === 'en' ? 'Investigation ended · review the findings' : '查证已结束 · 请审阅发现',
  );
  assert.equal(
    c.get('investigation-delegation-counts').textContent,
    locale === 'en'
      ? 'Investigation cycles: 2 / 2 · Read attempts: 4 / 16 · Captured bytes: 256 / 2097152'
      : '查证周期：2 / 2 · 读取尝试：4 / 16 · 捕获字节：256 / 2097152',
  );
}

test('one explicit start follows its final report and rereads the producing delegation before showing its completion and cumulative limits', async () => {
  const c = await liveClient({ retained: false, following: false });
  c.requests[1].respond({ available: true, current: null, note: 'Ready' });
  await tick();
  const starting = c.get('investigation-delegation-start').onclick();
  c.requests[2].respond(completedLiveDelegation());
  await starting;
  await tick();
  c.requests[3].respond(liveNextReport());
  await tick();
  assert.equal(c.run('operation'), liveNextOperation);
  assert.equal(
    c.run('investigationDelegationView'),
    null,
    'The old view is not accepted as fresh final-report ownership',
  );
  assert.equal(c.get('investigation-delegation-start').disabled, true);
  const ownership = c.requests[4];
  assert.equal(
    ownership.path,
    '/tasks/change/api/investigation-delegations?operation=' +
      liveNextOperation +
      '&reportDigest=' +
      sha('f'),
  );
  assert.equal(ownership.options.method, undefined);
  ownership.respond({
    available: false,
    current: completedLiveDelegation(),
    note: 'The exact report belongs to its producing investigation.',
  });
  await tick();
  assertCompletedDelegation(c, { locale: 'zh-CN' });
  await c.get('investigation-delegation-start').onclick();
  assert.equal(c.requests.filter((request) => request.options.method === 'POST').length, 1);
  assert.equal(c.requests.length, 5);
  assert.equal(
    c.storage.has(
      'clinx-investigation-delegation:fixture:/tasks/change:' + liveNextOperation + ':' + sha('f'),
    ),
    false,
    'Final ownership is read from the server, not fabricated as a new start ticket',
  );
});

for (const entry of ['direct', 'refresh']) {
  test(
    'opening the final report by ' +
      entry +
      ' recovers the original completion without starting work',
    async () => {
      const first = client({ hash: '#operation=' + liveNextOperation + '&token=fixture&follow=1' });
      await first.boot(liveNextReport());
      first.requests[1].respond({
        available: false,
        current: completedLiveDelegation(),
        note: 'Exact producing investigation',
      });
      await tick();
      const c =
        entry === 'direct'
          ? first
          : client({
              storage: first.storage,
              hash: '#operation=' + liveNextOperation + '&follow=1',
            });
      if (entry === 'refresh') {
        await c.boot(liveNextReport());
        assert.match(c.requests[1].path, /investigation-delegations\?operation=/);
        c.requests[1].respond({
          available: false,
          current: completedLiveDelegation(),
          note: 'Exact producing investigation',
        });
        await tick();
      }
      assertCompletedDelegation(c);
      assert.equal(c.run('operation'), liveNextOperation);
      assert.equal(c.requests.length, 2);
      assert.ok(
        c.requests.every((request) => !request.options.method || request.options.method === 'GET'),
      );
    },
  );
}

test('explicit history retains its selected report while displaying the same completed investigation and accumulated limits', async () => {
  const c = await liveClient({ following: false });
  c.requests[1].respond(completedLiveDelegation());
  await tick();
  assertCompletedDelegation(c, { locale: 'zh-CN' });
  assert.equal(c.run('operation'), operation);
  assert.equal(c.run('investigationReportFollow'), false);
  assert.equal(
    c.requests.length,
    2,
    'A later completed result remains a link until explicitly selected',
  );
  assert.ok(
    c.requests.every((request) => !request.options.method || request.options.method === 'GET'),
  );
});

for (const mismatch of ['task', 'operation', 'digest', 'missing archive']) {
  test('final-report ownership failure stays conservative: ' + mismatch, async () => {
    const c = client({ hash: '#operation=' + liveNextOperation + '&token=fixture&follow=1' });
    await c.boot(liveNextReport());
    const current = completedLiveDelegation();
    if (mismatch === 'task') current.taskId = 'another-task';
    if (mismatch === 'operation') current.latestReport = { operation, reportDigest: sha('f') };
    if (mismatch === 'digest')
      current.latestReport = { operation: liveNextOperation, reportDigest: sha('a') };
    c.requests[1].respond(
      mismatch === 'missing archive'
        ? { error: 'Producing investigation archive is missing' }
        : { available: false, current, note: '' },
      mismatch === 'missing archive' ? 404 : 200,
    );
    await tick();
    assert.equal(c.run('operation'), liveNextOperation);
    assert.equal(c.run('investigationDelegationView'), null);
    assert.equal(c.get('investigation-delegation-history').hidden, false);
    assert.equal(c.get('investigation-delegation-start').disabled, true);
    assert.equal(c.timers.size, 0);
    await c.get('investigation-delegation-start').onclick();
    assert.equal(c.requests.length, 2);
    assert.ok(
      c.requests.every((request) => !request.options.method || request.options.method === 'GET'),
    );
  });
}

test('a final completion without its original owner remains an archive and does not restore or restart work', async () => {
  const c = client({ hash: '#operation=' + liveNextOperation + '&token=fixture&follow=1' });
  await c.boot(liveNextReport());
  c.requests[1].respond({
    available: false,
    current: completedLiveDelegation({ ownerPresent: false }),
    note: 'Archived completion',
  });
  await tick();
  assertCompletedDelegation(c, { ownerPresent: false });
  assert.doesNotMatch(c.get('investigation-delegation-results').href, /follow=/);
  assert.equal(c.run('investigationReportFollowId'), null);
  assert.equal(c.requests.length, 2);
  assert.ok(
    c.requests.every((request) => !request.options.method || request.options.method === 'GET'),
  );
});

for (const mismatch of [
  'another delegation',
  'changed original report',
  'changed original digest',
  'no producing investigation',
]) {
  test(
    'following a final report cannot lose its established investigation identity: ' + mismatch,
    async () => {
      const c = await liveClient();
      c.requests[1].respond(completedLiveDelegation());
      await tick();
      c.requests[2].respond(liveNextReport());
      await tick();
      const current =
        mismatch === 'no producing investigation'
          ? null
          : completedLiveDelegation(
              mismatch === 'another delegation'
                ? { id: '66666666-6666-4666-8666-666666666666' }
                : {
                    origin: {
                      operation:
                        mismatch === 'changed original digest' ? operation : newerOperation,
                      reportDigest: sha('a'),
                    },
                  },
            );
      c.requests[3].respond({
        available: !current,
        current,
        note: 'Mismatched producing investigation',
      });
      await tick();
      assert.equal(c.run('operation'), liveNextOperation);
      assert.equal(c.run('investigationReportFollowId'), liveDelegationId);
      assert.equal(c.get('investigation-delegation-history').hidden, false);
      assert.equal(
        c.run('investigationDelegationView'),
        null,
        'The mismatched fresh response cannot become the final report’s current investigation',
      );
      assert.equal(c.get('investigation-delegation-start').disabled, true);
      assert.equal(c.timers.size, 0);
      await c.get('investigation-delegation-start').onclick();
      assert.equal(c.requests.length, 4);
      assert.equal(c.requests.filter((request) => request.options.method === 'POST').length, 0);
    },
  );
}

test('explicit navigation to another historical report clears the prior follow constraint before accepting its exact ownership', async () => {
  const c = await liveClient();
  c.requests[1].respond(completedLiveDelegation());
  await tick();
  c.requests[2].respond(liveNextReport());
  await tick();
  c.requests[3].respond({
    available: false,
    current: completedLiveDelegation(),
    note: 'Original producing investigation',
  });
  await tick();
  c.changeHash('#operation=' + newerOperation);
  c.requests[4].respond(newerReport());
  await tick();
  c.requests[5].respond({
    available: false,
    current: completedLiveDelegation({
      id: '66666666-6666-4666-8666-666666666666',
      origin: { operation: newerOperation, reportDigest: sha('a') },
      latestReport: null,
    }),
    note: 'The explicitly selected historical investigation',
  });
  await tick();
  assert.equal(c.run('operation'), newerOperation);
  assert.equal(c.run('investigationReportFollow'), false);
  assert.equal(c.run('investigationReportFollowId'), null);
  assert.equal(c.run('investigationReportFollowOrigin'), null);
  assert.equal(c.run('investigationDelegationView.id'), '66666666-6666-4666-8666-666666666666');
  assert.equal(c.get('investigation-delegation-history').hidden, true);
  assert.equal(c.requests.length, 6);
  assert.equal(c.requests.filter((request) => request.options.method === 'POST').length, 0);
});
