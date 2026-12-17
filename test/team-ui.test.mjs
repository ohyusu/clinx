import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { teamHtml, teamPolicy } from '../dist/team-ui.js';

const uuid = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const member = { id: 'reviewer', name: 'Sample reviewer', role: 'reviewer' };
const requirement = {
  id: 'sample',
  title: 'Sample requirement',
  outcome: 'A useful result',
  acceptance: [],
  revision: 4,
  contentRevision: 2,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:10:00.000Z',
};
function candidateEvent(id = 'candidate-a', requirementRevision = 2, sequence = 4) {
  return {
    id: uuid(100 + sequence),
    kind: 'candidate',
    sequence,
    requirementRevision,
    actor: { id: 'builder', name: 'Sample builder', role: 'contributor' },
    createdAt: '2026-01-01T00:09:00.000Z',
    appliesToCurrentRequirement: requirementRevision === 2,
    supersededBy: null,
    data: {
      id,
      requirementRevision,
      sourceRevision: 'source-a',
      artifactRevision: 'build-' + id,
      url: 'https://example.test/preview/' + id,
      summary: 'A member-supplied result',
      digest: 'a'.repeat(64),
      trust: 'member-supplied-reference',
    },
  };
}
const tick = () => new Promise(setImmediate);

function client({
  locale = 'en',
  hash = '',
  storage = new Map([['clinx-team-token', 'individual-token']]),
  failStorage = false,
  failPendingRead = false,
} = {}) {
  const elements = new Map(),
    requests = [],
    history = [],
    listeners = new Map(),
    confirmations = [];
  let counter = 0;
  class Element {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.value = '';
      this.hidden = false;
      this.disabled = false;
      this.dataset = {};
      this._text = '';
      this.classList = { toggle() {} };
    }
    get textContent() {
      return this._text + this.children.map((child) => child.textContent ?? '').join('');
    }
    set textContent(value) {
      this.replaceChildren();
      this._text = String(value);
    }
    set innerHTML(_value) {
      throw new Error('Member data must be rendered as literal text');
    }
    get options() {
      return this.children;
    }
    append(...children) {
      this.children.push(...children);
    }
    replaceChildren(...children) {
      this.children = [];
      this._text = '';
      this.append(...children);
    }
    focus() {
      this.focused = true;
    }
    scrollIntoView() {
      this.scrolled = true;
    }
  }
  const html = teamHtml(locale);
  for (const [, tag, attrs, id] of html.matchAll(/<([a-z]+)([^>]*\bid="([^"]+)"[^>]*)>/g)) {
    const element = new Element(tag);
    element.id = id;
    element.hidden = /\bhidden\b/.test(attrs);
    elements.set(id, element);
  }
  const get = (id) => {
    assert.ok(elements.has(id), 'Unknown UI element: ' + id);
    return elements.get(id);
  };
  get('decision-kind').value = 'candidate';
  get('decision-verdict').value = 'inconclusive';
  get('handling-state').value = 'received';
  const context = vm.createContext({
    document: {
      documentElement: { lang: locale },
      getElementById: get,
      createElement: (tag) => new Element(tag),
      createTextNode: (text) => Object.assign(new Element('#text'), { textContent: text }),
    },
    window: {
      confirm: (message) => {
        confirmations.push(message);
        return true;
      },
      addEventListener: (name, fn) => listeners.set(name, fn),
    },
    URL,
    URLSearchParams,
    crypto: { randomUUID: () => uuid(++counter) },
    location: { pathname: '/', hash },
    history: { replaceState: (...args) => history.push(args) },
    sessionStorage: {
      getItem: (key) => {
        if (failPendingRead && key.startsWith('clinx-team-pending:'))
          throw Error('Receipt storage unavailable');
        return storage.get(key) ?? null;
      },
      setItem: (key, value) => {
        if (failStorage) throw Error('Storage disabled');
        storage.set(key, String(value));
      },
      removeItem: (key) => storage.delete(key),
    },
    fetch: (path, options = {}) =>
      new Promise((resolve, reject) =>
        requests.push({
          path,
          method: options.method ?? 'GET',
          body: options.body ? JSON.parse(options.body) : undefined,
          headers: options.headers,
          reject,
          respond(data, status = 200) {
            resolve({ ok: status >= 200 && status < 300, status, json: async () => data });
          },
        }),
      ),
  });
  vm.runInContext(html.match(/<script>([\s\S]*)<\/script>/)[1], context);
  return {
    get,
    requests,
    storage,
    history,
    listeners,
    confirmations,
    run: (source) => vm.runInContext(source, context),
  };
}
async function boot(c, who = member, items = [requirement]) {
  assert.equal(c.requests[0].path, '/api/team/me');
  c.requests[0].respond({ workspace: { id: uuid(500), name: 'Sample team' }, member: who });
  await tick();
  assert.match(c.requests[1].path, /^\/api\/team\/work\?limit=20$/);
  c.requests[1].respond({
    items: items.map((item) =>
      item.requirement
        ? item
        : {
            requirement: item,
            responsibility: { owner: null, pendingHandoff: null, lastEvent: null },
            summary: { openFeedbackCount: 0, pendingCandidateCount: 0 },
          },
    ),
    nextCursor: null,
  });
  await tick();
}
async function answerDetail(
  c,
  pending,
  value = requirement,
  candidateItems = [candidateEvent()],
  activity = [],
  cursors = {},
) {
  const detail = c.requests.at(-1);
  assert.equal(detail.path, '/api/team/requirements/' + value.id);
  detail.respond({ requirement: value, events: { items: [], nextCursor: null } });
  await tick();
  const newest = c.requests.slice(-4);
  const candidates = newest.find((request) => request.path.includes('kind=candidate'));
  const events = newest.find((request) => request.path.includes('/events?order='));
  newest
    .find((request) => request.path.endsWith('/responsibility'))
    .respond({
      requirementId: value.id,
      revision: cursors.responsibilityRevision ?? value.revision,
      contentRevision: value.contentRevision,
      responsibility: cursors.responsibility ?? {
        owner: null,
        pendingHandoff: null,
        lastEvent: null,
      },
    });
  newest
    .find((request) => request.path.endsWith('/feedback-handling'))
    .respond({
      requirementId: value.id,
      revision: value.revision,
      contentRevision: value.contentRevision,
      items: cursors.handling ?? [],
    });
  assert.match(candidates.path, /order=desc/);
  assert.match(events.path, /order=desc/);
  candidates.respond({ items: candidateItems, nextCursor: cursors.candidates ?? null });
  events.respond({ items: activity, nextCursor: cursors.events ?? null });
  await pending;
}
async function open(
  c,
  value = requirement,
  candidateItems = [candidateEvent()],
  activity = [],
  cursors = {},
) {
  const pending = c.run(`openRequirement(${JSON.stringify(value.id)})`);
  await answerDetail(c, pending, value, candidateItems, activity, cursors);
}
function fill(c, id, value) {
  c.get(id).value = value;
  c.get(id).oninput?.();
}
function receiptFor(request, operation, requirementId = requirement.id, actorId = member.id) {
  return {
    requestId: request.body.requestId,
    requirementId,
    operation,
    actorId,
    inputDigest: 'b'.repeat(64),
    revision: 5,
    eventId: uuid(900),
    createdAt: '2026-01-01T00:11:00.000Z',
  };
}
async function finishRefresh(c, pending, value = requirement, candidateItems = [candidateEvent()]) {
  await tick();
  assert.match(c.requests.at(-1).path, /work\?limit=20$/);
  c.requests.at(-1).respond({
    items: [
      {
        requirement: value,
        responsibility: { owner: null, pendingHandoff: null, lastEvent: null },
        summary: { openFeedbackCount: 0, pendingCandidateCount: 0 },
      },
    ],
    nextCursor: null,
  });
  await tick();
  await answerDetail(c, pending, value, candidateItems);
}

test('member login uses an individual bearer and strips URL credential fragments', async () => {
  const c = client({ hash: '#token=must-not-be-used' });
  assert.equal(c.requests[0].headers.Authorization, 'Bearer individual-token');
  assert.equal(c.history[0][2], '/');
  await boot(c);
  assert.match(c.get('member-name').textContent, /Sample reviewer/);
  assert.equal(c.get('create-section').hidden, true);
  assert.equal(c.get('decision-section').hidden, false);
});

test('viewer controls cannot submit writes even if their handlers are invoked', async () => {
  const c = client();
  await boot(c, { ...member, role: 'viewer' });
  await open(c);
  const count = c.requests.length;
  await c.get('create-form').onsubmit();
  await c.get('feedback-form').onsubmit();
  await c.get('decision-form').onsubmit();
  assert.equal(c.requests.length, count);
  assert.equal(c.get('feedback-section').hidden, true);
  assert.equal(c.get('decision-section').hidden, true);
});

test('new research requirements may have no acceptance conditions', async () => {
  const c = client();
  await boot(c, { ...member, role: 'contributor' });
  fill(c, 'create-title', 'Investigate the problem');
  fill(c, 'create-outcome', 'Explain the options and evidence');
  const saving = c.get('create-form').onsubmit();
  const request = c.requests.at(-1);
  assert.equal(request.method, 'POST');
  assert.deepEqual(request.body.requirement.acceptance, []);
  const created = { ...requirement, ...request.body.requirement, revision: 1, contentRevision: 1 };
  request.respond({
    receipt: { ...receiptFor(request, 'created', created.id), revision: 1 },
    replayed: false,
  });
  await finishRefresh(c, saving, created, []);
  assert.match(c.get('acceptance-list').textContent, /To be clarified/);
  assert.equal(c.get('create-title').value, '');
});

test('a changed requirement preserves the draft and requires explicit review before rebase', async () => {
  const c = client();
  await boot(c, { ...member, role: 'contributor' });
  await open(c);
  fill(c, 'edit-outcome', 'My retained draft');
  fill(c, 'edit-reason', 'Clarify behavior');
  const refresh = c.get('refresh-detail').onclick();
  await answerDetail(c, refresh, {
    ...requirement,
    outcome: 'Changed by another member',
    revision: 6,
    contentRevision: 3,
  });
  assert.equal(c.get('edit-outcome').value, 'My retained draft');
  assert.equal(c.get('edit-save').disabled, true);
  const before = c.requests.length;
  await c.get('edit-form').onsubmit();
  assert.equal(c.requests.length, before);
  c.get('edit-rebase').onclick();
  assert.equal(c.get('edit-save').disabled, false);
  const saving = c.get('edit-form').onsubmit();
  assert.equal(c.requests.at(-1).body.expectedRevision, 6);
  assert.equal(c.requests.at(-1).body.content.outcome, 'My retained draft');
  c.requests.at(-1).respond({ error: { code: 'conflict', message: 'Concurrent change' } }, 409);
  await saving;
  assert.match(c.get('message').textContent, /Keep this draft/);
  assert.equal(c.get('edit-outcome').value, 'My retained draft');
});

test('feedback retains the exact historical candidate and its requirements version', async () => {
  const c = client();
  await boot(c);
  const old = candidateEvent('old-result', 1, 2);
  await open(c, requirement, [candidateEvent(), old]);
  c.get('feedback-candidate').value = old.data.id;
  c.get('feedback-candidate').onchange();
  fill(c, 'feedback-text', 'The historical version still needs explanation');
  const saving = c.get('feedback-form').onsubmit();
  assert.deepEqual(c.requests.at(-1).body.feedback, {
    requirementRevision: 1,
    candidate: { id: old.data.id, digest: old.data.digest },
    text: 'The historical version still needs explanation',
  });
  c.requests
    .at(-1)
    .respond({ error: { code: 'conflict', message: 'Review current records' } }, 409);
  await saving;
});

test('uncertain writes query their receipt, keep 404 unknown, and never resend automatically', async () => {
  const c = client();
  await boot(c);
  await open(c);
  fill(c, 'feedback-text', 'Please inspect this behavior');
  const saving = c.get('feedback-form').onsubmit(),
    original = c.requests.at(-1);
  original.reject(new Error('Connection lost'));
  await saving;
  assert.equal(c.get('pending-panel').hidden, false);
  assert.equal(c.get('feedback-save').disabled, true);
  assert.equal(c.get('feedback-text').value, 'Please inspect this behavior');
  assert.ok(c.storage.has('clinx-team-pending:reviewer'));
  const checking = c.get('pending-check').onclick();
  assert.match(c.requests.at(-1).path, new RegExp('/requests/' + original.body.requestId + '$'));
  c.requests.at(-1).respond({ error: { code: 'not_found', message: 'Not observed' } }, 404);
  await checking;
  assert.equal(c.get('pending-panel').hidden, false);
  assert.match(c.get('message').textContent, /remains unconfirmed/);
  assert.equal(c.requests.filter((request) => request.method === 'POST').length, 1);
  const resolved = c.get('pending-check').onclick();
  c.requests.at(-1).respond(receiptFor(original, 'feedback'));
  await finishRefresh(c, resolved, { ...requirement, revision: 5 });
  assert.equal(c.get('pending-panel').hidden, true);
  assert.equal(c.get('feedback-text').value, '');
  assert.equal(c.storage.has('clinx-team-pending:reviewer'), false);
  assert.equal(c.requests.filter((request) => request.method === 'POST').length, 1);
});

test('receipt metadata survives reload and stays isolated by member', async () => {
  const metadata = {
    requestId: uuid(80),
    requirementId: requirement.id,
    operation: 'feedback',
    actorId: member.id,
    form: 'feedback-form',
  };
  const storage = new Map([
    ['clinx-team-token', 'new-individual-token'],
    ['clinx-team-pending:reviewer', JSON.stringify(metadata)],
  ]);
  const c = client({ storage });
  await boot(c);
  assert.equal(c.get('pending-panel').hidden, false);
  assert.equal(c.requests.filter((request) => request.method === 'POST').length, 0);
  const another = client({ storage });
  await boot(another, { id: 'other-member', name: 'Another member', role: 'contributor' });
  assert.equal(another.get('pending-panel').hidden, true);
  assert.equal(storage.get('clinx-team-pending:reviewer'), JSON.stringify(metadata));
});

test('unreadable or inconsistent saved receipt metadata blocks writes without erasing the record', async () => {
  const metadata = {
    requestId: uuid(80),
    requirementId: requirement.id,
    operation: 'feedback',
    actorId: member.id,
    form: 'feedback-form',
  };
  for (const raw of [
    '{',
    '',
    'null',
    '[]',
    JSON.stringify({ ...metadata, actorId: 'another-member' }),
    JSON.stringify({ ...metadata, form: 'decision-form' }),
  ]) {
    const storage = new Map([
        ['clinx-team-token', 'individual-token'],
        ['clinx-team-pending:reviewer', raw],
      ]),
      c = client({ storage });
    await boot(c);
    await open(c);
    assert.equal(c.get('pending-panel').hidden, false);
    assert.match(c.get('pending-description').textContent, /cannot be read/);
    assert.equal(c.get('feedback-save').disabled, true);
    fill(c, 'feedback-text', 'Must not dispatch');
    const count = c.requests.length;
    await c.get('feedback-form').onsubmit();
    await c.get('pending-check').onclick();
    assert.equal(c.requests.length, count);
    assert.equal(storage.get('clinx-team-pending:reviewer'), raw);
  }
  const unavailable = client({ failPendingRead: true });
  await boot(unavailable);
  assert.equal(unavailable.get('pending-panel').hidden, false);
  assert.match(unavailable.get('pending-description').textContent, /New submissions are paused/);
});

test('corrupted receipt recovery requires original metadata and a matching server receipt', async () => {
  const key = 'clinx-team-pending:reviewer',
    storage = new Map([
      ['clinx-team-token', 'individual-token'],
      [key, '{'],
    ]),
    c = client({ storage });
  await boot(c);
  await open(c);
  storage.delete(key);
  const count = c.requests.length;
  await c.get('pending-check').onclick();
  assert.equal(c.requests.length, count);
  assert.equal(c.get('feedback-save').disabled, true);
  const metadata = {
    requestId: uuid(80),
    requirementId: requirement.id,
    operation: 'feedback',
    actorId: member.id,
    form: 'feedback-form',
  };
  storage.set(key, JSON.stringify(metadata));
  const checking = c.get('pending-check').onclick();
  assert.match(c.requests.at(-1).path, new RegExp('/requests/' + metadata.requestId + '$'));
  c.requests.at(-1).respond(receiptFor({ body: metadata }, 'feedback'));
  await finishRefresh(c, checking, { ...requirement, revision: 5 });
  assert.equal(c.get('pending-panel').hidden, true);
  assert.equal(c.get('feedback-save').disabled, false);
  assert.equal(c.requests.filter((request) => request.method === 'POST').length, 0);
});

test('an unauthorized write clears its rejected submission receipt without losing the draft', async () => {
  const c = client();
  await boot(c);
  await open(c);
  fill(c, 'feedback-text', 'Retain this draft');
  const saving = c.get('feedback-form').onsubmit();
  c.requests
    .at(-1)
    .respond({ error: { code: 'unauthorized', message: 'Credential revoked' } }, 401);
  await saving;
  assert.equal(c.get('login-panel').hidden, false);
  assert.equal(c.get('feedback-text').value, 'Retain this draft');
  assert.equal(c.storage.has('clinx-team-pending:reviewer'), false);
  assert.equal(c.storage.has('clinx-team-token'), false);
});

test('storage failure prevents dispatch rather than reporting an unknown execution', async () => {
  const c = client({ failStorage: true });
  await boot(c);
  await open(c);
  fill(c, 'feedback-text', 'Needs persistence');
  const count = c.requests.length;
  await c.get('feedback-form').onsubmit();
  assert.equal(c.requests.length, count);
  assert.match(c.get('message').textContent, /cannot retain/);
  assert.doesNotMatch(c.get('message').textContent, /not confirmed/);
});

test('a late requirement read cannot switch the selected requirement', async () => {
  const other = { ...requirement, id: 'other', title: 'Other requirement' },
    c = client();
  await boot(c, member, [requirement, other]);
  const old = c.run('openRequirement("sample")'),
    oldRequest = c.requests.at(-1);
  const latest = c.run('openRequirement("other")');
  await answerDetail(c, latest, other, []);
  oldRequest.respond({ requirement, events: { items: [], nextCursor: null } });
  await old;
  assert.equal(c.get('requirement-title').textContent, 'Other requirement');
  assert.match(c.history.at(-1)[2], /requirement=other$/);
});

test('history pagination preserves direction and handles changed snapshot conflicts without replay', async () => {
  const c = client();
  await boot(c);
  await open(c, requirement, [candidateEvent()], [], { candidates: 'snapshot/cursor' });
  const pending = c.get('candidates-more').onclick();
  assert.match(
    c.requests.at(-1).path,
    /kind=candidate&order=desc&limit=20&cursor=snapshot%2Fcursor$/,
  );
  c.requests.at(-1).respond({ error: { code: 'conflict', message: 'Requirements changed' } }, 409);
  await pending;
  assert.equal(c.get('candidates-more').disabled, true);
  assert.match(c.get('message').textContent, /Refresh the requirement/);
});

test('superseded decisions are historical and historical candidates cannot be newly accepted in this UI', async () => {
  const oldCandidate = candidateEvent('old', 1, 2);
  const event = {
    id: uuid(77),
    kind: 'decision',
    sequence: 3,
    requirementRevision: 2,
    actor: member,
    createdAt: requirement.updatedAt,
    appliesToCurrentRequirement: true,
    supersededBy: uuid(78),
    data: {
      kind: 'requirement',
      requirementRevision: 2,
      questionId: 'budget',
      question: 'Keep the budget?',
      answer: 'Yes',
      reason: 'Initial decision',
    },
  };
  const c = client();
  await boot(c);
  await open(c, requirement, [candidateEvent(), oldCandidate], [event]);
  assert.match(c.get('event-list').textContent, /Superseded decision/);
  assert.equal(c.get('decision-question-select').options.length, 1);
  c.get('decision-candidate').value = oldCandidate.data.id;
  fill(c, 'decision-reason', 'Review old behavior');
  const before = c.requests.length;
  await c.get('decision-form').onsubmit();
  assert.equal(c.requests.length, before);
  assert.match(c.get('message').textContent, /current requirements/);
});

test('a retained question draft keeps its identity when the latest history page no longer includes it', async () => {
  const question = {
    id: uuid(77),
    kind: 'decision',
    sequence: 3,
    requirementRevision: 2,
    actor: member,
    createdAt: requirement.updatedAt,
    appliesToCurrentRequirement: true,
    supersededBy: null,
    data: {
      kind: 'requirement',
      requirementRevision: 2,
      questionId: 'budget',
      question: 'Keep the budget?',
      answer: 'Yes',
      reason: 'Initial decision',
    },
  };
  const c = client();
  await boot(c);
  await open(c, requirement, [], [question]);
  c.get('decision-kind').value = 'requirement';
  c.get('decision-kind').onchange();
  c.get('decision-question-select').value = 'budget';
  c.get('decision-question-select').onchange();
  fill(c, 'decision-answer', 'Use the revised budget');
  fill(c, 'decision-reason', 'The reviewed estimate changed');
  const refreshed = c.get('refresh-detail').onclick();
  await answerDetail(c, refreshed, { ...requirement, revision: 8 }, [], []);
  assert.equal(c.get('decision-question-select').value, 'budget');
  assert.match(
    c.get('decision-question-select').textContent,
    /Draft question \(outside loaded history\)/,
  );
  assert.equal(c.get('decision-question').value, 'Keep the budget?');
  const saving = c.get('decision-form').onsubmit(),
    request = c.requests.at(-1);
  assert.equal(request.body.decision.questionId, 'budget');
  assert.equal(request.body.decision.requirementRevision, 2);
  assert.equal(request.body.expectedRevision, 8);
  request.respond({ error: { code: 'conflict', message: 'Another decision was recorded' } }, 409);
  await saving;
  await open(c, { ...requirement, id: 'another' }, [], []);
  assert.equal(c.get('decision-question-select').value, '');
  assert.equal(c.get('decision-question').value, '');
});

test('member strings and result references render as text and never become page markup', async () => {
  const c = client();
  await boot(c, { ...member, name: '<img src=x onerror=bad()>' });
  const candidate = candidateEvent();
  candidate.data.summary = '<script>not executable</script>';
  await open(c, { ...requirement, title: '<script>requirement</script>' }, [candidate]);
  assert.match(c.get('member-name').textContent, /<img/);
  assert.match(c.get('requirement-title').textContent, /<script>/);
  assert.match(c.get('candidate-list').textContent, /<script>not executable<\/script>/);
  for (const locale of ['en', 'zh-CN']) {
    const html = teamHtml(locale),
      script = html.match(/<script>([\s\S]*)<\/script>/)[1];
    assert.ok(
      teamPolicy.includes("'sha256-" + createHash('sha256').update(script).digest('base64') + "'"),
    );
    assert.doesNotMatch(
      html,
      /<input[^>]+id="(?:requestId|expectedRevision|contentRevision|candidate-digest)"/,
    );
  }
});

test('team work views use the bounded server projection and keep business source text literal', async () => {
  const c = client();
  const source = {
    system: 'Issue tracker',
    reference: '<img src=x>',
    url: 'https://example.test/issues/42',
  };
  const mine = { ...requirement, id: 'mine', title: 'My delivery', businessSource: source };
  await boot(c, { ...member, role: 'contributor' }, [
    {
      requirement: mine,
      responsibility: { owner: member, pendingHandoff: null, lastEvent: null },
      summary: { openFeedbackCount: 1, pendingCandidateCount: 0 },
    },
    {
      requirement,
      responsibility: { owner: null, pendingHandoff: null, lastEvent: null },
      summary: { openFeedbackCount: 0, pendingCandidateCount: 1 },
    },
  ]);
  c.get('work-mine').onclick();
  assert.match(c.get('requirement-list').textContent, /My delivery/);
  assert.doesNotMatch(c.get('requirement-list').textContent, /Sample requirement/);
  c.get('work-unclaimed').onclick();
  assert.match(c.get('requirement-list').textContent, /Sample requirement/);
  assert.match(c.get('work-count-note').textContent, /loaded page/);
  await open(c, mine);
  assert.match(c.get('business-source').textContent, /Issue tracker.*<img src=x>/);
});

test('claiming responsibility keeps one pending request after a lost response', async () => {
  const c = client();
  await boot(c, { ...member, role: 'contributor' });
  await open(c);
  assert.equal(c.get('responsibility-action').value, 'claim');
  fill(c, 'responsibility-reason', 'I will take this delivery');
  const saving = c.get('responsibility-form').onsubmit(),
    original = c.requests.at(-1);
  assert.equal(original.path, '/api/team/requirements/sample/responsibility');
  assert.equal(original.body.expectedRevision, requirement.revision);
  assert.deepEqual(original.body.responsibility, {
    action: 'claim',
    reason: 'I will take this delivery',
  });
  original.reject(new Error('Connection lost'));
  await saving;
  const metadata = JSON.parse(c.storage.get('clinx-team-pending:reviewer'));
  assert.equal(metadata.operation, 'responsibility');
  const checking = c.get('pending-check').onclick();
  assert.match(c.requests.at(-1).path, new RegExp('/requests/' + original.body.requestId + '$'));
  c.requests.at(-1).respond({ error: { code: 'not_found', message: 'No receipt observed' } }, 404);
  await checking;
  assert.equal(c.requests.filter((request) => request.method === 'POST').length, 1);
  assert.equal(c.get('responsibility-save').disabled, true);
});

test('handoff acceptance binds the current offer and does not replace the owner before saving', async () => {
  const c = client(),
    owner = { id: 'builder', name: 'Current owner', role: 'contributor' };
  const offer = {
    id: uuid(700),
    digest: 'c'.repeat(64),
    from: owner,
    to: { ...member, role: 'contributor' },
    reason: 'Please continue',
    createdAt: requirement.updatedAt,
  };
  await boot(c, { ...member, role: 'contributor' });
  await open(c, requirement, [], [], {
    responsibility: {
      owner,
      pendingHandoff: offer,
      lastEvent: { id: uuid(700), digest: offer.digest },
    },
  });
  assert.match(c.get('responsibility-status').textContent, /Current owner/);
  assert.match(c.get('responsibility-status').textContent, /remains responsible/);
  assert.equal(c.get('responsibility-action').value, 'accept');
  fill(c, 'responsibility-reason', 'I reviewed the handoff context');
  const saving = c.get('responsibility-form').onsubmit(),
    request = c.requests.at(-1);
  assert.deepEqual(request.body.responsibility.offer, { id: offer.id, digest: offer.digest });
  request.respond({ error: { code: 'conflict', message: 'The handoff changed' } }, 409);
  await saving;
  assert.equal(c.get('responsibility-reason').value, 'I reviewed the handoff context');
});

test('feedback handling fetches the exact original event before recording a response result', async () => {
  const c = client(),
    owner = { ...member, role: 'contributor' };
  const feedback = {
    id: uuid(600),
    sequence: 4,
    kind: 'feedback',
    actor: member,
    requirementRevision: 2,
    appliesToCurrentRequirement: true,
    supersededBy: null,
    createdAt: requirement.updatedAt,
    data: { requirementRevision: 2, text: 'Please fix this behavior' },
  };
  await boot(c, owner);
  await open(c, requirement, [candidateEvent()], [feedback], {
    responsibility: { owner, pendingHandoff: null, lastEvent: null },
  });
  c.get('handling-feedback').value = feedback.id;
  c.get('handling-state').value = 'addressed';
  c.get('handling-candidate').value = 'candidate-a';
  fill(c, 'handling-summary', 'The updated preview responds to this feedback');
  const saving = c.get('handling-form').onsubmit(),
    exact = c.requests.at(-1);
  assert.equal(exact.method, 'GET');
  assert.equal(exact.path, '/api/team/requirements/sample/events/' + feedback.id);
  exact.respond({
    requirementId: requirement.id,
    revision: requirement.revision,
    contentRevision: requirement.contentRevision,
    event: feedback,
    digest: 'd'.repeat(64),
  });
  await tick();
  const request = c.requests.at(-1);
  assert.equal(request.path, '/api/team/requirements/sample/feedback-handling');
  assert.deepEqual(request.body.handling.feedback, { id: feedback.id, digest: 'd'.repeat(64) });
  assert.deepEqual(request.body.handling.candidate, { id: 'candidate-a', digest: 'a'.repeat(64) });
  request.respond({ error: { code: 'conflict', message: 'Refresh current records' } }, 409);
  await saving;
  assert.match(c.get('handling-status').textContent, /reviewer still decides/);
});

test('stale responsibility projections cannot authorize a claim', async () => {
  const c = client();
  await boot(c, { ...member, role: 'contributor' });
  await open(c, requirement, [], [], { responsibilityRevision: requirement.revision + 1 });
  assert.equal(c.get('responsibility-save').disabled, true);
  const count = c.requests.length;
  fill(c, 'responsibility-reason', 'Do not save stale state');
  await c.get('responsibility-form').onsubmit();
  assert.equal(c.requests.length, count);
  assert.match(c.get('responsibility-status').textContent, /not current/);
});
test('responsibility history does not preserve write controls after a member role is reduced', async () => {
  const c = client(),
    owner = { ...member, role: 'contributor' };
  await boot(c, { ...member, role: 'viewer' });
  await open(c, requirement, [], [], {
    responsibility: { owner, pendingHandoff: null, lastEvent: null },
  });
  assert.equal(c.get('handling-section').hidden, true);
  const count = c.requests.length;
  await c.get('handling-form').onsubmit();
  assert.equal(c.requests.length, count);
});

function candidateCard(c, candidate) {
  const card = c
    .get('candidate-list')
    .children.find((item) =>
      item.children.some(
        (child) =>
          child.tagName === 'DETAILS' &&
          child.textContent.includes(candidate.data.id + ' · ' + candidate.data.digest),
      ),
    );
  assert.ok(card, 'The exact result card is visible');
  return card;
}

function reviewButton(c, candidate, label = 'Review this result') {
  const card = candidateCard(c, candidate);
  const descendants = (element) =>
    element.children.flatMap((child) => [child, ...descendants(child)]);
  const button = descendants(card).find(
    (element) => element.tagName === 'BUTTON' && element.textContent === label,
  );
  assert.ok(button, 'The result card has its review action');
  return button;
}

test('a result card opens its exact review context and submits only after an explicit decision', async () => {
  const c = client(),
    chosen = candidateEvent('selected', 2, 4),
    newer = candidateEvent('newer', 2, 9);
  const previous = {
    id: uuid(201),
    kind: 'decision',
    sequence: 5,
    requirementRevision: 2,
    actor: member,
    createdAt: requirement.updatedAt,
    appliesToCurrentRequirement: true,
    supersededBy: null,
    data: {
      kind: 'candidate',
      requirementRevision: 2,
      candidate: { id: chosen.data.id, digest: chosen.data.digest },
      verdict: 'needs-work',
      reason: 'Review the keyboard interaction',
    },
  };
  const otherIdentity = {
    ...previous,
    id: uuid(202),
    sequence: 6,
    data: {
      ...previous.data,
      candidate: { id: chosen.data.id, digest: 'b'.repeat(64) },
      reason: 'A different result identity must not appear',
    },
  };
  await boot(c);
  await open(c, requirement, [newer, chosen], [previous, otherIdentity]);
  const before = c.requests.length;
  reviewButton(c, chosen).onclick();
  assert.equal(c.requests.length, before);
  assert.equal(c.get('decision-kind').value, 'candidate');
  assert.equal(c.get('decision-candidate').value, chosen.data.id);
  assert.equal(c.get('decision-section').open, true);
  assert.equal(c.get('decision-verdict').focused, true);
  assert.match(c.get('decision-context').textContent, /build-selected/);
  assert.match(c.get('decision-context').textContent, /Requirements version: 2/);
  assert.match(c.get('decision-context').textContent, /Review the keyboard interaction/);
  assert.doesNotMatch(c.get('decision-context').textContent, /different result identity/);
  c.get('decision-verdict').value = 'needs-work';
  c.get('decision-verdict').onchange();
  fill(c, 'decision-reason', 'The keyboard path still needs work');
  const saving = c.get('decision-form').onsubmit(),
    request = c.requests.at(-1);
  assert.equal(request.method, 'POST');
  assert.equal(request.path, '/api/team/requirements/sample/decisions');
  assert.deepEqual(request.body.decision.candidate, {
    id: chosen.data.id,
    digest: chosen.data.digest,
  });
  assert.equal(request.body.decision.requirementRevision, 2);
  assert.equal(request.body.expectedRevision, 4);
  request.respond({ error: { code: 'conflict', message: 'Refresh the shared record' } }, 409);
  await saving;
  assert.equal(c.requests.filter((item) => item.method === 'POST').length, 1);
});

test('historical result cards and members without review rights explain why review is unavailable', async () => {
  for (const [role, candidate, explanation] of [
    ['reviewer', candidateEvent('historical', 1, 2), /earlier requirement version/],
    ['viewer', candidateEvent(), /reviewer or maintainer/],
    ['contributor', candidateEvent(), /reviewer or maintainer/],
  ]) {
    const c = client();
    await boot(c, { ...member, role });
    await open(c, requirement, [candidate]);
    const button = reviewButton(c, candidate),
      before = c.requests.length;
    assert.equal(button.disabled, true);
    assert.match(c.get('candidate-list').textContent, explanation);
    button.onclick();
    assert.equal(c.requests.length, before);
    assert.equal(c.get('decision-candidate').value, '');
    fill(c, 'decision-reason', 'Do not dispatch an unavailable review');
    await c.get('decision-form').onsubmit();
    assert.equal(c.requests.length, before);
  }
});

test('refresh cannot replace a selected review with a missing, changed or historical result', async () => {
  const original = candidateEvent('original', 2, 4);
  for (const scenario of ['missing', 'digest', 'requirements']) {
    const c = client(),
      updatedRequirement = {
        ...requirement,
        revision: 7,
        contentRevision: scenario === 'requirements' ? 3 : 2,
      },
      replacement =
        scenario === 'digest'
          ? { ...original, data: { ...original.data, digest: 'c'.repeat(64) } }
          : candidateEvent('replacement', updatedRequirement.contentRevision, 7);
    await boot(c);
    await open(c, requirement, [original]);
    reviewButton(c, original).onclick();
    fill(c, 'decision-reason', 'Keep the exact original review');
    c.get('decision-verdict').value = 'accepted';
    c.get('decision-verdict').onchange();
    if (scenario === 'missing') {
      c.get('feedback-candidate').value = original.data.id;
      c.get('feedback-candidate').onchange();
      fill(c, 'feedback-text', 'Keep this feedback attached to its original result');
    }
    const refreshing = c.get('refresh-detail').onclick(),
      readingCount = c.requests.length;
    assert.equal(c.get('decision-save').disabled, true);
    await c.get('decision-form').onsubmit();
    assert.equal(c.requests.length, readingCount);
    await answerDetail(c, refreshing, updatedRequirement, [replacement]);
    assert.equal(c.get('decision-save').disabled, true);
    assert.equal(c.get('decision-reason').value, 'Keep the exact original review');
    assert.match(c.get('decision-context').textContent, /build-original/);
    assert.match(c.get('decision-context').textContent, /Requirements version: 2/);
    assert.notEqual(c.get('decision-candidate').value, 'replacement');
    if (!c.get('decision-rebase').hidden) c.get('decision-rebase').onclick();
    assert.equal(c.get('decision-save').disabled, true);
    const before = c.requests.length;
    await c.get('decision-form').onsubmit();
    assert.equal(c.requests.length, before);
    assert.equal(c.requests.filter((item) => item.method === 'POST').length, 0);
    if (scenario === 'missing') {
      assert.equal(c.get('feedback-candidate').value, original.data.id);
      assert.match(c.get('feedback-target').textContent, /build-original/);
      const saving = c.get('feedback-form').onsubmit(),
        request = c.requests.at(-1);
      assert.deepEqual(request.body.feedback.candidate, {
        id: original.data.id,
        digest: original.data.digest,
      });
      request.respond(
        { error: { code: 'conflict', message: 'Original result needs refresh' } },
        409,
      );
      await saving;
    }
  }
});

test('switching result cards keeps an edited decision until the member explicitly clears it', async () => {
  const c = client({ locale: 'zh-CN' }),
    first = candidateEvent('first'),
    second = candidateEvent('second', 2, 5);
  await boot(c);
  await open(c, requirement, [first, second]);
  reviewButton(c, first, '审阅这份成果').onclick();
  fill(c, 'decision-reason', '这份决定只针对第一份成果');
  c.get('decision-verdict').value = 'accepted';
  c.get('decision-verdict').onchange();
  reviewButton(c, first, '审阅这份成果').onclick();
  assert.equal(c.get('decision-reason').value, '这份决定只针对第一份成果');
  reviewButton(c, second, '审阅这份成果').onclick();
  assert.equal(c.get('decision-candidate').value, first.data.id);
  assert.equal(c.get('decision-reason').value, '这份决定只针对第一份成果');
  assert.match(c.get('message').textContent, /已保留当前决定草稿/);
  c.get('decision-candidate').value = second.data.id;
  c.get('decision-candidate').onchange();
  assert.equal(c.get('decision-candidate').value, first.data.id);
  c.get('decision-kind').value = 'requirement';
  c.get('decision-kind').onchange();
  assert.equal(c.get('decision-kind').value, 'candidate');
  c.get('decision-clear').onclick();
  reviewButton(c, second, '审阅这份成果').onclick();
  assert.equal(c.get('decision-candidate').value, second.data.id);
  assert.equal(c.get('decision-reason').value, '');
  assert.equal(c.get('decision-verdict').value, 'inconclusive');
  assert.match(c.get('decision-context').textContent, /build-second/);
  assert.equal(c.confirmations.length, 0);
  assert.equal(c.requests.filter((item) => item.method === 'POST').length, 0);
});

test('requirement and member changes clear review selection and reject detached result actions', async () => {
  const c = client(),
    candidate = candidateEvent(),
    another = { ...requirement, id: 'another', title: 'Another requirement' };
  await boot(c);
  await open(c, requirement, [candidate]);
  const originalButton = reviewButton(c, candidate);
  originalButton.onclick();
  const moving = c.run('openRequirement("another")');
  originalButton.onclick();
  assert.equal(c.get('decision-candidate').value, '');
  await answerDetail(c, moving, another, [candidate]);
  originalButton.onclick();
  assert.equal(c.get('decision-candidate').value, '');
  const secondButton = reviewButton(c, candidate);
  secondButton.onclick();
  assert.equal(c.get('decision-candidate').value, candidate.data.id);
  c.run('expire()');
  secondButton.onclick();
  assert.equal(c.get('decision-candidate').value, '');
  fill(c, 'credential', 'another-individual-credential');
  const connecting = c.get('login-form').onsubmit();
  c.requests.at(-1).respond({
    workspace: { id: uuid(700), name: 'Another team' },
    member: { ...member, name: 'Another member with the same local id' },
  });
  await tick();
  c.requests.at(-1).respond({
    items: [
      {
        requirement: another,
        responsibility: { owner: null, pendingHandoff: null, lastEvent: null },
        summary: { openFeedbackCount: 0, pendingCandidateCount: 0 },
      },
    ],
    nextCursor: null,
  });
  await tick();
  await answerDetail(c, connecting, another, [candidate]);
  assert.equal(c.get('decision-candidate').value, '');
  secondButton.onclick();
  assert.equal(c.get('decision-candidate').value, '');
  assert.match(c.get('message').textContent, /different member or requirement/);
  reviewButton(c, candidate).onclick();
  assert.equal(c.get('decision-candidate').value, candidate.data.id);
  assert.equal(c.requests.filter((item) => item.method === 'POST').length, 0);
});

test('readable result labels preserve full records and exact decisions with or without a summary', async () => {
  for (const locale of ['en', 'zh-CN']) {
    for (const hasSummary of [true, false]) {
      const c = client({ locale }),
        candidate = candidateEvent('result-00000001'),
        other = candidateEvent('result-00000002', 2, 5);
      const summary =
        'Keep the selected order filters after refreshing. ' +
        'x'.repeat(180) +
        '\n<img src=x onerror=alert(1)>';
      candidate.data.artifactRevision = 'candidate-sha256:' + 'c'.repeat(240);
      other.data.artifactRevision = 'candidate-sha256:' + 'd'.repeat(240);
      other.data.digest = 'b'.repeat(64);
      if (hasSummary) {
        candidate.data.summary = summary;
        other.data.summary = summary;
      } else {
        delete candidate.data.summary;
        delete other.data.summary;
      }
      await boot(c);
      await open(c, requirement, [candidate, other]);
      const card = candidateCard(c, candidate),
        heading = card.children[0],
        record = card.children.find((item) => item.tagName === 'DETAILS');
      assert.equal(heading.tagName, 'H3');
      assert.doesNotMatch(heading.textContent, /candidate-sha256:/);
      assert.ok(Array.from(heading.textContent).length <= 81);
      if (hasSummary) {
        assert.match(heading.textContent, /^Keep the selected order filters/);
        assert.ok(
          card.children.some((item) => item.textContent === summary),
          'The complete member summary remains literal text',
        );
      } else {
        assert.equal(
          heading.textContent,
          locale === 'en' ? 'Result without a summary' : '未填写摘要的成果',
        );
        assert.doesNotMatch(card.textContent, /undefined/);
      }
      assert.ok(record);
      assert.notEqual(record.open, true);
      assert.ok(record.textContent.includes(candidate.data.artifactRevision));
      assert.ok(record.textContent.includes(candidate.data.id + ' · ' + candidate.data.digest));
      for (const field of ['decision-candidate', 'feedback-candidate']) {
        const option = c.get(field).options.find((item) => item.value === candidate.data.id),
          sibling = c.get(field).options.find((item) => item.value === other.data.id);
        assert.ok(option);
        assert.doesNotMatch(option.textContent, /candidate-sha256:/);
        assert.ok(option.textContent.includes(locale === 'en' ? 'requirements v2' : '要求版本 2'));
        assert.notEqual(
          option.textContent,
          sibling.textContent,
          'Equal summaries still have distinct short identifiers',
        );
      }
      assert.match(
        teamHtml(locale),
        /#candidate-list article,\.review-context\{min-width:0;overflow-wrap:anywhere\}/,
      );
      const before = c.requests.length;
      reviewButton(c, candidate, locale === 'en' ? 'Review this result' : '审阅这份成果').onclick();
      assert.equal(c.requests.length, before);
      assert.equal(c.get('decision-candidate').value, candidate.data.id);
      const context = c.get('decision-context'),
        contextRecord = context.children.find((item) => item.tagName === 'DETAILS');
      assert.ok(context.children[0].textContent.includes(heading.textContent));
      assert.doesNotMatch(context.children[0].textContent, /candidate-sha256:/);
      assert.ok(contextRecord.textContent.includes(candidate.data.artifactRevision));
      assert.notEqual(contextRecord.open, true);
      if (hasSummary) assert.ok(context.children.some((item) => item.textContent === summary));
      c.get('decision-verdict').value = 'needs-work';
      c.get('decision-verdict').onchange();
      fill(c, 'decision-reason', 'The selected filters still need correction');
      const saving = c.get('decision-form').onsubmit(),
        request = c.requests.at(-1);
      assert.equal(request.method, 'POST');
      assert.equal(request.path, '/api/team/requirements/sample/decisions');
      assert.deepEqual(request.body.decision.candidate, {
        id: candidate.data.id,
        digest: candidate.data.digest,
      });
      assert.equal(request.body.decision.requirementRevision, 2);
      assert.equal(request.body.expectedRevision, requirement.revision);
      request.respond({ error: { code: 'conflict', message: 'Inspect current records' } }, 409);
      await saving;
      assert.equal(c.get('decision-reason').value, 'The selected filters still need correction');
    }
  }
});
