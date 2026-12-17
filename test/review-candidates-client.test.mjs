import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { candidatesHtml, candidatesScript } from '../dist/review-candidates-ui.js';

// A controlled DOM exercises version selection and event binding. It does not
// establish browser layout quality, entry availability, or business acceptance.
const a = { id: '11111111-1111-4111-8111-111111111111', digest: 'a'.repeat(64) };
const b = { id: '22222222-2222-4222-8222-222222222222', digest: 'b'.repeat(64) };
const observation = { id: '33333333-3333-4333-8333-333333333333', digest: 'c'.repeat(64) };

function client(locale = 'en') {
  const elements = new Map(),
    feedback = [];
  let loads = 0,
    remembers = 0;
  const clock = { wall: Date.parse('2026-10-26T08:00:01.000Z'), mono: 0 };
  const timers = new Map(),
    events = new Map();
  let timerId = 0;
  class ClockDate extends Date {
    constructor(...args) {
      super(...(args.length ? args : [clock.wall]));
    }
    static now() {
      return clock.wall;
    }
  }
  const listen = (type, callback) => {
    const listeners = events.get(type) ?? [];
    listeners.push(callback);
    events.set(type, listeners);
  };
  class Element {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.dataset = {};
      this.attributes = {};
      this.parentElement = null;
      this.attached = false;
      this.hidden = false;
      this.open = false;
      this._text = '';
    }
    get isConnected() {
      return this.attached || Boolean(this.parentElement?.isConnected);
    }
    get textContent() {
      return this._text + this.children.map((child) => child.textContent).join('');
    }
    set textContent(value) {
      this.replaceChildren();
      this._text = String(value);
    }
    set innerHTML(_value) {
      throw Error('Untrusted candidate content must be rendered as text');
    }
    append(...children) {
      for (const child of children) {
        if (child.parentElement)
          child.parentElement.children = child.parentElement.children.filter(
            (existing) => existing !== child,
          );
        child.attached = false;
        child.parentElement = this;
        this.children.push(child);
      }
    }
    replaceChildren(...children) {
      for (const child of this.children) child.parentElement = null;
      this.children = [];
      this._text = '';
      this.append(...children);
    }
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    }
    querySelectorAll(tag) {
      return this.children.flatMap((child) => [
        ...(child.tagName === tag.toUpperCase() ? [child] : []),
        ...child.querySelectorAll(tag),
      ]);
    }
  }
  for (const match of candidatesHtml(locale).matchAll(/<([a-z]+)\b[^>]*id="([^"]+)"[^>]*>/g)) {
    const element = new Element(match[1]);
    element.attached = true;
    elements.set(match[2], element);
  }
  const issueHome = new Element('div'),
    issueEditor = new Element('section'),
    issueText = new Element('textarea');
  issueHome.attached = true;
  issueEditor.append(issueText);
  issueHome.append(issueEditor);
  elements.set('result-issue-home', issueHome);
  elements.set('result-issue-editor', issueEditor);
  elements.set('result-issue-actual', issueText);
  const node = (tag, text, className) => {
    const element = new Element(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
  };
  const context = vm.createContext({
    URL,
    Date: ClockDate,
    performance: { now: () => clock.mono },
    setTimeout: (callback, delay) => {
      const id = ++timerId;
      timers.set(id, { callback, at: clock.mono + delay });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    document: { addEventListener: listen },
    addEventListener: listen,
    console,
    node,
    zh: locale === 'zh-CN',
    t: (en, zh) => (locale === 'zh-CN' ? zh : en),
    $: (id) => {
      assert.ok(elements.has(id), id + ' must exist in the candidate HTML');
      return elements.get(id);
    },
    startResultIssue: (...args) => feedback.push(args),
    parkResultIssueEditor: () => {
      // Like document.getElementById, only connected nodes can be found.
      if (issueEditor.isConnected && issueEditor.parentElement !== issueHome)
        issueHome.append(issueEditor);
    },
    remember: () => remembers++,
    loadResults: () => loads++,
  });
  vm.runInContext('let selection={}, currentResults=null;\n' + candidatesScript, context);
  return {
    get: (id) => elements.get(id),
    feedback,
    get pendingTimers() {
      return timers.size;
    },
    advance(milliseconds, runTimers = true) {
      clock.wall += milliseconds;
      clock.mono += milliseconds;
      if (runTimers) {
        let iterations = 0;
        while ([...timers.values()].some((timer) => timer.at <= clock.mono)) {
          assert.ok(++iterations < 100, 'runtime expiry must not spin');
          const [id, timer] = [...timers].find(([, value]) => value.at <= clock.mono);
          timers.delete(id);
          timer.callback();
        }
      }
    },
    shiftWall(milliseconds) {
      clock.wall += milliseconds;
    },
    fire(type) {
      for (const callback of events.get(type) ?? []) callback();
    },
    get loads() {
      return loads;
    },
    get remembers() {
      return remembers;
    },
    render(data, selected) {
      context.data = data;
      if (selected) {
        context.nextSelection = selected;
        vm.runInContext('selection=nextSelection;', context);
      }
      vm.runInContext('currentResults=data;renderCandidateResults(data);', context);
    },
    run: (script) => vm.runInContext(script, context),
  };
}

function record(reference = a, title = 'Catalog ready to try') {
  return {
    reference,
    title,
    summary: 'Choose an item and inspect the preview.',
    components: [
      {
        id: 'web',
        title: 'Web',
        scope: 'Browse items and preview their details.',
        entries: [
          { id: 'preview', title: 'Catalog preview', kind: 'web', url: 'https://example.test/app' },
        ],
        runtime: {
          relation: 'recorded-match',
          freshness: 'within-window',
          observedAt: '2026-10-26T08:00:00.000Z',
          expiresAt: '2026-10-26T08:05:00.000Z',
          reference: observation,
        },
        feedback: {
          origin: {
            kind: 'candidate',
            ...reference,
            component: 'web',
            observation,
          },
        },
        details: {
          artifact: 'web-build-a',
          sourceDigest: 'd'.repeat(64),
          coverage: 'captured-bytes',
        },
      },
    ],
    details: { producer: 'original work', builtAt: '2026-10-26T07:59:00.000Z' },
  };
}

function result() {
  return {
    generatedAt: '2026-10-26T08:00:01.000Z',
    capabilities: { allowFeedback: true },
    delivery: { task: { mode: 'implementation', scenarios: [], obligations: [] } },
    candidates: {
      selection: { kind: 'explicit', candidate: a },
      records: [record()],
      issues: [],
      truncated: false,
    },
  };
}

function history(reference = a) {
  return {
    reference,
    title: 'Saved catalog candidate',
    createdAt: '2026-10-26T08:00:00.000Z',
    producer: { kind: 'external', identity: 'Local builder' },
    components: ['Web', 'Mobile'],
    originalIntegrity: 'not-checked',
  };
}

test('unselected saved results are discoverable without exposing unchecked experience actions', () => {
  const c = client('zh-CN'),
    data = result();
  data.candidates.selection = { kind: 'none' };
  data.candidates.records = [];
  data.candidates.history = [history(), history(b)];
  c.render(data);
  assert.equal(c.get('candidate-history').hidden, false);
  assert.equal(c.get('candidate-history').open, true);
  assert.match(
    c.get('candidate-history-list').textContent,
    /Saved catalog candidate.*Web · Mobile.*外部登记成果.*Local builder/,
  );
  assert.equal(c.get('candidate-history-note').hidden, false);
  assert.match(candidatesHtml('zh-CN'), /打开时再核对原始产物/);
  assert.equal(c.get('candidate-selected').querySelectorAll('a').length, 0);
  assert.equal(c.get('candidate-selected').querySelectorAll('button').length, 0);
  assert.equal(c.loads, 0);
  c.get('candidate-history-list').children[0].onclick();
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(selection)')), {
    candidate: a.id,
    candidateDigest: a.digest,
  });
  assert.equal(c.loads, 1);
  assert.equal(c.remembers, 1);
});

test('history preserves user collapse across polling and refuses detached or changed selection clicks', () => {
  const c = client(),
    data = result();
  data.candidates.selection = { kind: 'none' };
  data.candidates.records = [];
  data.candidates.history = [history()];
  c.render(data);
  const stale = c.get('candidate-history-list').children[0];
  c.get('candidate-history').open = false;
  c.render(structuredClone(data));
  assert.equal(c.get('candidate-history').open, false);
  stale.onclick();
  assert.equal(c.loads, 0);
  const changed = c.get('candidate-history-list').children[0];
  c.run('selection={candidate:"different"};');
  changed.onclick();
  assert.equal(c.loads, 0);
});

test('a failed explicit selection is not replaced by discovered metadata', () => {
  const c = client(),
    data = result();
  data.candidates.records = [];
  data.candidates.history = [history(b)];
  c.render(data, { candidate: a.id, candidateDigest: a.digest });
  assert.match(c.get('candidate-selected').textContent, /could not be confirmed/);
  assert.doesNotMatch(c.get('candidate-selected').textContent, /Saved catalog candidate/);
  assert.equal(c.get('candidate-selected').querySelectorAll('a').length, 0);
  assert.equal(c.get('candidate-history-list').children.length, 1);
  assert.equal(c.loads, 0);
});

test('history metadata stays plain text and malformed pointers cannot be selected', () => {
  const c = client(),
    data = result(),
    row = history();
  row.title = '<img src=x onerror=bad()>Artifact';
  row.producer.identity = '<script>bad()</script>';
  data.candidates.selection = { kind: 'none' };
  data.candidates.records = [];
  data.candidates.history = [row, { ...history(b), reference: { id: b.id, digest: 'bad' } }];
  c.render(data);
  assert.match(c.get('candidate-history-list').textContent, /<img.*<script>/);
  assert.equal(c.get('candidate-history-list').querySelectorAll('img').length, 0);
  assert.equal(c.get('candidate-history-list').querySelectorAll('script').length, 0);
  assert.equal(c.get('candidate-history-list').children.length, 1);
});

function button(parent, className) {
  return parent.querySelectorAll('button').find((value) => value.className === className);
}

function click(link) {
  let prevented = false;
  link.onclick({ preventDefault: () => (prevented = true) });
  return prevented;
}

test('exact candidate is visible without scenarios, obligations or selected check records', () => {
  const c = client(),
    data = result();
  c.render(data);
  assert.equal(c.get('candidate-results').hidden, false);
  const selected = c.get('candidate-selected');
  assert.match(selected.textContent, /Catalog ready to try.*Browse items/);
  assert.equal(selected.querySelectorAll('a')[0].href, 'https://example.test/app');
  assert.equal(selected.querySelectorAll('a')[0].rel, 'noopener noreferrer');
  assert.equal(selected.querySelectorAll('a')[0].target, '_blank');
  assert.equal(c.loads, 0);
  assert.equal(c.remembers, 0);
  assert.ok(selected.querySelectorAll('details').every((element) => !element.open));
  assert.match(selected.textContent, /Recorded files match/);
  assert.doesNotMatch(selected.textContent, /accepted|currently live|Ready for production/i);
});

test('explicit old candidate stays selected even when a newer candidate comes first', () => {
  const c = client(),
    data = result();
  data.candidates.records.unshift(record(b, 'Newer result B'));
  c.render(data, { candidate: a.id, candidateDigest: a.digest });
  assert.match(c.get('candidate-selected').textContent, /Catalog ready to try/);
  assert.doesNotMatch(c.get('candidate-selected').textContent, /Newer result B/);
  assert.equal(c.get('candidate-history').hidden, false);
  assert.equal(c.get('candidate-history-list').children[1].disabled, true);
});

test('one or several explicitly delivered candidates expose their own entries without another choice', () => {
  for (const count of [1, 2]) {
    const c = client(),
      data = result();
    data.candidates.selection = { kind: 'delivery' };
    if (count === 2) data.candidates.records.push(record(b, 'Mobile result B'));
    c.render(data, { work: 'original-work' });
    const selected = c.get('candidate-selected');
    assert.equal(selected.querySelectorAll('a').length, count);
    assert.equal(selected.querySelectorAll('article').length, count);
    assert.equal(c.get('candidate-history').hidden, true);
    assert.doesNotMatch(selected.textContent, /No exact result|Choose a recorded result/);
    const reports = selected
      .querySelectorAll('button')
      .filter((element) => element.className === 'candidate-feedback');
    for (const report of reports) report.onclick();
    assert.equal(c.feedback.length, count);
    assert.equal(c.feedback[0][0].id, a.id);
    if (count === 2) assert.equal(c.feedback[1][0].id, b.id);
    assert.equal(c.loads, 0);
  }
});

test('explicit selection overrides a delivered collection and a collection with duplicate identities is not inferred', () => {
  for (const kind of ['explicit-over-collection', 'duplicate-collection']) {
    const c = client(),
      data = result();
    data.candidates.selection = { kind: 'delivery' };
    data.candidates.records.push(record(kind === 'duplicate-collection' ? a : b));
    c.render(
      data,
      kind === 'explicit-over-collection' ? { candidate: a.id, candidateDigest: a.digest } : {},
    );
    assert.equal(c.get('candidate-selected').querySelectorAll('a').length, 0);
  }
  const c = client(),
    data = result();
  data.candidates.selection = { kind: 'delivery', candidate: a };
  data.candidates.records.push(record(b, 'Other delivered result'));
  c.render(data, { candidate: a.id, candidateDigest: a.digest });
  assert.equal(c.get('candidate-selected').querySelectorAll('a').length, 1);
  assert.doesNotMatch(c.get('candidate-selected').textContent, /Other delivered result/);
});

test('none, missing, duplicate and mismatched explicit selections never fall back to the first record', () => {
  for (const kind of ['none', 'missing', 'duplicate', 'explicit-mismatch']) {
    const c = client(),
      data = result();
    if (kind === 'none') data.candidates.selection = { kind: 'none' };
    if (kind === 'missing') data.candidates.selection.candidate = b;
    if (kind === 'duplicate') data.candidates.records.push(record());
    c.render(
      data,
      kind === 'explicit-mismatch' ? { candidate: b.id, candidateDigest: b.digest } : {},
    );
    assert.equal(c.get('candidate-selected').querySelectorAll('a').length, 0, kind);
    assert.equal(c.get('candidate-selected').querySelectorAll('button').length, 0, kind);
    assert.match(c.get('candidate-selected').textContent, /No exact result|could not be confirmed/);
    assert.equal(c.loads, 0);
  }
});

test('switching candidate carries only its exact identity and clears prior observation selection', () => {
  const c = client(),
    data = result();
  data.candidates.records.push(record(b, 'Second result'));
  c.render(data, {
    candidate: a.id,
    candidateDigest: a.digest,
    observation: observation.id,
    observationDigest: observation.digest,
    work: 'original-work',
    scenario: 'catalog',
  });
  c.get('candidate-history-list').children[1].onclick();
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(selection)')), {
    candidate: b.id,
    candidateDigest: b.digest,
    work: 'original-work',
    scenario: 'catalog',
  });
  assert.equal(c.loads, 1);
  assert.equal(c.remembers, 1);
});

test('stale entry, feedback and history actions cannot operate after selection or snapshot changes', () => {
  for (const change of ['snapshot', 'selection', 'clear']) {
    const c = client(),
      data = result();
    data.candidates.records.push(record(b, 'Second result'));
    c.render(data);
    const entry = c.get('candidate-selected').querySelectorAll('a')[0],
      report = button(c.get('candidate-selected'), 'candidate-feedback'),
      choice = c.get('candidate-history-list').children[1];
    if (change === 'snapshot') c.render(result());
    if (change === 'selection') c.run('selection={work:"different-work"};');
    if (change === 'clear') c.run('clearCandidateResults();');
    assert.equal(click(entry), true, change);
    report.onclick();
    choice.onclick();
    assert.equal(c.feedback.length, 0, change);
    assert.equal(c.loads, 0, change);
  }
});

test('each component retains its own scope, version relation and time limitation', () => {
  for (const locale of ['en', 'zh-CN']) {
    const c = client(locale),
      data = result();
    const component = data.candidates.records[0].components[0];
    const service = structuredClone(component);
    service.id = 'service';
    service.title = 'Service';
    service.scope = 'Read-only preview API';
    service.runtime.relation = 'mismatch';
    delete service.feedback;
    const device = structuredClone(service);
    device.id = 'device';
    device.title = 'Mobile';
    device.runtime.relation = 'unknown';
    device.runtime.freshness = 'expired';
    device.entries = [
      { id: 'phone', title: 'Test device', kind: 'device', locator: 'Open build A' },
    ];
    data.candidates.records[0].components.push(service, device);
    c.render(data);
    const selected = c.get('candidate-selected');
    assert.equal(selected.querySelectorAll('article').length, 3);
    assert.equal(selected.querySelectorAll('a').length, 2);
    assert.match(
      selected.textContent,
      locale === 'en'
        ? /Recorded files match.*differs from this version.*has not been confirmed.*has expired/s
        : /记录的文件一致.*记录结果与这份成果不同.*尚未核对运行版本.*观察记录已过期/s,
    );
    assert.match(selected.textContent, /Open build A/);
  }
});

test('an open result expires without a reload, remote probe or loss of the feedback draft', () => {
  for (const locale of ['en', 'zh-CN']) {
    const c = client(locale),
      data = result();
    c.render(data);
    const selected = c.get('candidate-selected'),
      card = selected.querySelectorAll('article')[0],
      runtime = selected
        .querySelectorAll('div')
        .find((value) => value.className === 'candidate-runtime'),
      details = runtime.querySelectorAll('details')[0],
      entry = selected.querySelectorAll('a')[0],
      report = button(selected, 'candidate-feedback'),
      editor = c.get('result-issue-editor');
    details.open = true;
    c.get('result-issue-actual').value = 'Keep this unfinished feedback';
    card.append(editor);
    assert.equal(c.pendingTimers, 1);
    c.advance(298_999);
    assert.equal(runtime.dataset.state, 'recorded-match');
    c.advance(1);
    assert.equal(runtime.dataset.state, 'unknown');
    assert.match(runtime.textContent, locale === 'en' ? /has expired/ : /已过期/);
    assert.equal(c.pendingTimers, 0);
    assert.equal(runtime.querySelectorAll('details')[0], details);
    assert.equal(details.open, true);
    assert.equal(editor.parentElement, card);
    assert.equal(c.get('result-issue-actual').value, 'Keep this unfinished feedback');
    assert.equal(selected.querySelectorAll('a')[0], entry);
    assert.equal(
      entry.onclick({
        preventDefault() {
          assert.fail('current entry stays available');
        },
      }),
      true,
    );
    report.onclick();
    assert.deepEqual(c.feedback[0][0], data.candidates.records[0].components[0].feedback.origin);
    assert.equal(c.loads, 0);
    assert.equal(c.remembers, 0);
  }
});

test('background tab and restored page immediately expire without waiting for a delayed timer', () => {
  for (const event of ['visibilitychange', 'pageshow', 'focus']) {
    const c = client(),
      data = result();
    c.render(data);
    c.advance(400_000, false);
    c.fire(event);
    const runtime = c
      .get('candidate-selected')
      .querySelectorAll('div')
      .find((value) => value.className === 'candidate-runtime');
    assert.equal(runtime.dataset.state, 'unknown', event);
    assert.match(runtime.textContent, /has expired/);
    assert.equal(c.pendingTimers, 0);
    assert.equal(c.loads, 0);
  }
});

test('missing, inconsistent and future observation boundaries cannot show a current match', () => {
  for (const mutate of [
    (data, runtime) => delete runtime.expiresAt,
    (data, runtime) => {
      runtime.expiresAt = 'not-a-date';
    },
    (data, runtime) => {
      runtime.expiresAt = runtime.observedAt;
    },
    (data, runtime) => {
      runtime.expiresAt = '2026-10-26T08:06:00.000Z';
    },
    (data, runtime) => delete runtime.observedAt,
    (data, runtime) => {
      runtime.observedAt = '2026-10-26T08:00:02.000Z';
    },
    (data) => delete data.generatedAt,
    (data) => {
      data.generatedAt = 'not-a-date';
    },
    (data, runtime) => {
      runtime.freshness = 'unknown';
    },
    (data, runtime) => {
      runtime.freshness = 'expired';
    },
  ]) {
    const c = client(),
      data = result();
    mutate(data, data.candidates.records[0].components[0].runtime);
    c.render(data);
    const runtime = c
      .get('candidate-selected')
      .querySelectorAll('div')
      .find((value) => value.className === 'candidate-runtime');
    assert.equal(runtime.dataset.state, 'unknown');
    assert.doesNotMatch(runtime.querySelectorAll('strong')[0].textContent, /match/);
    assert.equal(c.pendingTimers, 0);
    assert.equal(c.get('candidate-selected').querySelectorAll('a').length, 1);
    assert.ok(button(c.get('candidate-selected'), 'candidate-feedback'));
  }
});

test('clock rollback cannot renew an observation and changing results clears its old timer', () => {
  const c = client(),
    data = result();
  c.render(data);
  c.shiftWall(-1);
  c.fire('focus');
  const runtime = c
    .get('candidate-selected')
    .querySelectorAll('div')
    .find((value) => value.className === 'candidate-runtime');
  assert.equal(runtime.dataset.state, 'unknown');
  assert.equal(c.pendingTimers, 0);
  c.advance(2);
  c.fire('focus');
  assert.equal(runtime.dataset.state, 'unknown');
  c.render(data);
  assert.equal(c.pendingTimers, 1);
  c.render({ delivery: data.delivery });
  assert.equal(c.pendingTimers, 0);
  assert.equal(c.get('candidate-results').hidden, true);
});

test('runtime reasoning is folded behind status details in both languages', () => {
  for (const locale of ['en', 'zh-CN']) {
    const c = client(locale),
      data = result();
    data.candidates.records[0].components[0].runtime.reason = 'Artifact capture differs at /app.js';
    c.render(data);
    const runtime = c
      .get('candidate-selected')
      .querySelectorAll('div')
      .find((element) => element.className === 'candidate-runtime');
    const details = runtime.querySelectorAll('details')[0];
    assert.ok(details);
    assert.equal(details.open, false);
    assert.equal(
      details.querySelectorAll('summary')[0].textContent,
      locale === 'en' ? 'Why this status' : '核对依据',
    );
    assert.match(details.textContent, /Artifact capture differs/);
    assert.ok(
      runtime.children
        .filter((child) => child !== details)
        .every((child) => !child.textContent.includes('Artifact capture differs')),
    );
  }
});

test('matching labels describe the captured coverage and incomplete coverage never says match', () => {
  for (const [coverage, label] of [
    ['captured-bytes', '记录的文件一致'],
    ['reported-identity', '记录的版本一致'],
    ['mixed', '记录的文件与版本一致'],
    ['incomplete', '尚未核对运行版本'],
    [undefined, '尚未核对运行版本'],
  ]) {
    const c = client('zh-CN'),
      data = result();
    data.candidates.records[0].components[0].details.coverage = coverage;
    c.render(data);
    const runtime = c
      .get('candidate-selected')
      .querySelectorAll('div')
      .find((element) => element.className === 'candidate-runtime');
    assert.equal(runtime.querySelectorAll('strong')[0].textContent, label);
    assert.equal(
      runtime.dataset.state,
      coverage === 'incomplete' || coverage === undefined ? 'unknown' : 'recorded-match',
    );
    const details = runtime.querySelectorAll('details')[0];
    assert.equal(details.open, false);
    assert.match(details.textContent, /尚未确认浏览器实际加载了哪些文件/);
  }
});

test('feedback pins candidate, component and exact runtime observation without user identifier fields', () => {
  const c = client(),
    data = result();
  c.render(data);
  const report = button(c.get('candidate-selected'), 'candidate-feedback');
  report.onclick();
  assert.equal(c.feedback.length, 1);
  assert.deepEqual(c.feedback[0][0], data.candidates.records[0].components[0].feedback.origin);
  assert.equal(c.feedback[0][1], 'Catalog ready to try · Web');
  assert.equal(c.feedback[0][2].dataset.component, 'web');
  assert.equal(c.get('candidate-selected').querySelectorAll('input').length, 0);
  assert.equal(c.get('candidate-selected').querySelectorAll('textarea').length, 0);
});

test('inconsistent candidate or observation feedback identity is not offered', () => {
  for (const change of ['candidate', 'digest', 'component', 'observation', 'missing-observation']) {
    const c = client(),
      data = result(),
      origin = data.candidates.records[0].components[0].feedback.origin;
    if (change === 'candidate') origin.id = b.id;
    if (change === 'digest') origin.digest = b.digest;
    if (change === 'component') origin.component = 'other';
    if (change === 'observation') origin.observation = b;
    if (change === 'missing-observation') delete origin.observation;
    c.render(data);
    assert.equal(button(c.get('candidate-selected'), 'candidate-feedback'), undefined, change);
    assert.equal(c.get('candidate-selected').querySelectorAll('a').length, 1);
  }
});

test('record-only feedback remains possible without a repair work binding or runtime observation', () => {
  const c = client(),
    data = result(),
    component = data.candidates.records[0].components[0];
  component.runtime = { relation: 'unknown', freshness: 'unknown' };
  delete component.feedback.origin.observation;
  c.render(data);
  button(c.get('candidate-selected'), 'candidate-feedback').onclick();
  assert.equal(c.feedback.length, 1);
  assert.equal(c.feedback[0][0].observation, undefined);
});

test('readonly capabilities preserve experience links but remove feedback actions', () => {
  const c = client(),
    data = result();
  data.capabilities.allowFeedback = false;
  c.render(data);
  assert.equal(button(c.get('candidate-selected'), 'candidate-feedback'), undefined);
  assert.equal(c.get('candidate-selected').querySelectorAll('a').length, 1);
});

test('entry protocols, credentials, controls and literal markup cannot become executable content', () => {
  const c = client(),
    data = result(),
    item = data.candidates.records[0],
    component = item.components[0];
  item.title = '<img src=x onerror=alert(1)>';
  component.scope = '<script>alert(1)</script>';
  component.details = { note: '</pre><script>alert(1)</script>' };
  component.entries = [
    'javascript:alert(1)',
    'data:text/html,hello',
    'file:///tmp/result',
    'https://name:password@example.test/',
    'https://example.test/ bad',
    'https://example.test/\\bad',
    'https://example.test/\u0000',
    'https://example.test/safe',
  ].map((url, index) => ({ id: 'e' + index, title: '<img>entry', kind: 'web', url }));
  c.render(data);
  const selected = c.get('candidate-selected');
  assert.equal(selected.querySelectorAll('a').length, 1);
  assert.equal(selected.querySelectorAll('a')[0].href, 'https://example.test/safe');
  assert.match(selected.textContent, /<img src=x onerror=alert\(1\)>/);
  assert.equal(selected.querySelectorAll('script').length, 0);
  assert.equal(selected.querySelectorAll('img').length, 0);
});

test('download, missing entry and incomplete history are disclosed without blocking other parts', () => {
  const c = client('zh-CN'),
    data = result(),
    component = data.candidates.records[0].components[0];
  component.entries[0].kind = 'download';
  component.entries[0].url = 'https://example.test/build.zip';
  const empty = structuredClone(component);
  empty.id = 'backend';
  empty.entries = [];
  delete empty.feedback;
  data.candidates.records[0].components.push(empty);
  data.candidates.issues.push('Recorded manifest missing');
  data.candidates.truncated = true;
  c.render(data);
  assert.match(c.get('candidate-selected').textContent, /下载安装/);
  assert.match(c.get('candidate-selected').textContent, /这部分尚未记录体验入口/);
  assert.equal(c.get('candidate-issues-details').hidden, false);
  assert.match(c.get('candidate-issues').textContent, /Recorded manifest missing.*部分成果历史/);
});

test('duplicate component identities do not create ambiguous entry or feedback actions', () => {
  const c = client(),
    data = result();
  data.candidates.records[0].components.push(
    structuredClone(data.candidates.records[0].components[0]),
  );
  c.render(data);
  assert.equal(c.get('candidate-selected').querySelectorAll('a').length, 0);
  assert.equal(c.get('candidate-selected').querySelectorAll('button').length, 0);
  assert.match(
    c.get('candidate-selected').textContent,
    /parts of this result could not be confirmed/,
  );
});

test('missing candidate projection clears a previous result instead of retaining old actions', () => {
  const c = client();
  c.render(result());
  c.render({ delivery: { task: {} } });
  assert.equal(c.get('candidate-results').hidden, true);
  assert.equal(c.get('candidate-selected').children.length, 0);
});

test('clearing or rerendering candidates parks a mounted feedback draft before removing its card', () => {
  for (const action of ['clear', 'render', 'missing-projection']) {
    const c = client(),
      data = result();
    c.render(data);
    const card = c.get('candidate-selected').querySelectorAll('article')[0],
      editor = c.get('result-issue-editor'),
      draft = c.get('result-issue-actual');
    draft.value = 'Keep this exact problem and candidate binding';
    editor.draftOrigin = structuredClone(data.candidates.records[0].components[0].feedback.origin);
    card.append(editor);
    assert.equal(editor.parentElement, card);
    assert.equal(editor.isConnected, true);
    if (action === 'clear') c.run('clearCandidateResults();');
    if (action === 'render') c.render(result());
    if (action === 'missing-projection') c.render({});
    assert.equal(editor.isConnected, true, action);
    assert.equal(editor.parentElement, c.get('result-issue-home'), action);
    assert.equal(draft.value, 'Keep this exact problem and candidate binding');
    assert.deepEqual(editor.draftOrigin, data.candidates.records[0].components[0].feedback.origin);
    assert.equal(card.children.includes(editor), false);
  }
});
