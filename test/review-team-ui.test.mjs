import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { reviewTeamHtml, reviewTeamPolicy } from '../dist/review-team-ui.js';
import { workbenchShell } from '../dist/review-design.js';
import { nativeGoalFeedbackContinuationSchema } from '../dist/schema.js';
import { feedbackSelectionScript } from '../dist/review-feedback-inspection-ui.js';

const uuid = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const digest = 'a'.repeat(64);
const member = { id: 'builder', name: 'Sample builder', role: 'contributor', status: 'active' };
const connection = {
  id: uuid(10),
  name: 'Sample team',
  origin: 'https://team.example.test',
  credentialFile: '/private/member-credential.json',
  identity: { workspace: { id: uuid(11), name: 'Sample team' }, member },
  digest,
};
const requirement = {
  id: 'shared-work',
  title: 'Shared delivery',
  outcome: 'A useful result',
  acceptance: [],
  revision: 4,
  contentRevision: 1,
};
const savedLink = {
  id: uuid(20),
  state: 'saved',
  taskId: 'local-task',
  connectionId: connection.id,
  requirementId: requirement.id,
  remote: { requirement },
  local: { workspaceId: 'local', configDigest: digest, taskDigest: digest },
  digest,
};
const candidate = {
  state: 'available',
  id: uuid(30),
  digest,
  manifest: { input: { title: 'Local result', components: [{ id: 'web' }] } },
};
const capabilities = { allowTeamWrites: true, allowTaskWrites: true, allowFeedback: true };
const tick = () => new Promise(setImmediate);
function remote(events = []) {
  return {
    connectionId: connection.id,
    identity: connection.identity,
    requirement,
    events: { items: events, nextCursor: null },
    responsibility: {
      requirementId: requirement.id,
      revision: 4,
      contentRevision: 1,
      responsibility: { owner: member, pendingHandoff: null, lastEvent: null },
    },
    feedbackHandling: { requirementId: requirement.id, revision: 4, contentRevision: 1, items: [] },
    capabilities,
    executed: false,
  };
}

function client({
  pathname = '/tasks/local-task/team',
  hash = '',
  storage = new Map([['clinx-review-token', 'local-access-token']]),
  locale = 'en',
  trackDrafts = false,
} = {}) {
  const elements = new Map(),
    requests = [],
    history = [],
    listeners = new Map();
  let counter = 100;
  class Element {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.value = '';
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.dataset = {};
      this._text = '';
      this.attributes = new Map();
      const classes = new Set();
      this.classList = {
        toggle(name, force) {
          const active = force === undefined ? !classes.has(name) : force;
          if (active) classes.add(name);
          else classes.delete(name);
          return active;
        },
        contains: (name) => classes.has(name),
      };
    }
    get textContent() {
      return this._text + this.children.map((child) => child.textContent ?? '').join('');
    }
    set textContent(value) {
      this.replaceChildren();
      this._text = String(value);
    }
    set innerHTML(value) {
      throw Error('Business strings must remain literal text: ' + value);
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
    querySelectorAll(selector) {
      const rows = [];
      for (const item of this.children) {
        if (
          (selector === 'input[type=checkbox]' &&
            item.tagName === 'INPUT' &&
            item.type === 'checkbox') ||
          (selector === 'input,textarea,select' &&
            ['INPUT', 'TEXTAREA', 'SELECT'].includes(item.tagName))
        )
          rows.push(item);
        rows.push(...(item.querySelectorAll?.(selector) || []));
      }
      return rows;
    }
    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }
    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    }
    hasAttribute(name) {
      return this.attributes.has(name);
    }
    scrollIntoView() {}
    focus() {
      this.focused = true;
    }
  }
  const html = reviewTeamHtml(locale);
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
  get('association-mode').value = 'existing';
  get('handling-state').value = 'received';
  const draftForms = [];
  if (trackDrafts) {
    for (const [, id, body] of html.matchAll(
      /<form[^>]*id="([^"]+)"[^>]*data-track-draft[^>]*>([\s\S]*?)<\/form>/g,
    )) {
      const form = get(id);
      for (const [, field] of body.matchAll(/<(?:input|textarea|select|div)\b[^>]*id="([^"]+)"/g))
        form.append(get(field));
      draftForms.push(form);
    }
  }
  const matching = (selector) => {
    if (selector === 'form[data-track-draft]') return draftForms;
    const found = new Set();
    const visit = (item) => {
      if (
        (selector === '[data-team-response]' && item.dataset?.teamResponse) ||
        (selector === '[data-adopt-event]' && item.dataset?.adoptEvent)
      )
        found.add(item);
      for (const child of item.children || []) visit(child);
    };
    for (const item of elements.values()) visit(item);
    return [...found];
  };
  const context = vm.createContext({
    ...(trackDrafts
      ? {
          MutationObserver: class {
            observe() {}
          },
        }
      : {}),
    document: {
      documentElement: { lang: locale },
      getElementById: trackDrafts ? (id) => elements.get(id) || null : get,
      ...(trackDrafts ? { addEventListener() {}, readyState: 'loading' } : {}),
      createElement: (tag) => new Element(tag),
      createTextNode: (text) => Object.assign(new Element('#text'), { textContent: text }),
      querySelectorAll: matching,
    },
    window: {
      confirm: () => true,
      addEventListener(name, fn) {
        const handlers = listeners.get(name) || [];
        handlers.push(fn);
        listeners.set(name, handlers);
      },
    },
    URL,
    URLSearchParams,
    setTimeout,
    crypto: { randomUUID: () => uuid(++counter) },
    location: {
      pathname,
      hash,
      origin: trackDrafts ? 'https://workbench.example.test' : 'http://127.0.0.1:43210',
      href: (trackDrafts ? 'https://workbench.example.test' : 'http://127.0.0.1:43210') + pathname,
    },
    history: { replaceState: (...args) => history.push(args) },
    sessionStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
    fetch: (path, options = {}) =>
      new Promise((resolve, reject) =>
        requests.push({
          path,
          method: options.method || 'GET',
          body: options.body ? JSON.parse(options.body) : undefined,
          headers: options.headers,
          settled: false,
          reject(error) {
            this.settled = true;
            reject(error);
          },
          respond(data, status = 200) {
            this.settled = true;
            resolve({ ok: status >= 200 && status < 300, status, json: async () => data });
          },
        }),
      ),
  });
  vm.runInContext(html.match(/<script>([\s\S]*)<\/script>/)[1], context);
  return {
    get,
    requests,
    history,
    storage,
    listeners,
    base: pathname.startsWith('/tasks/') ? pathname.slice(0, -5) : '',
    run: (source) => vm.runInContext(source, context),
  };
}
function unresponded(c, suffix) {
  const request = c.requests.find(
    (item) => !item.settled && item.path === c.base + '/api/team/' + suffix,
  );
  assert.ok(request, 'Expected request: ' + suffix);
  return request;
}
async function boot(
  c,
  {
    savedConnections = [connection],
    links = [savedLink],
    caps = capabilities,
    events = [],
    taskId = 'local-task',
    workspace,
    remoteData,
    workRows = [],
    localCandidates = [candidate],
    publications = [],
    adoptions = [],
    skipRemote = false,
  } = {},
) {
  unresponded(c, 'connections').respond({
    records: savedConnections,
    issues: [],
    truncated: false,
    capabilities: caps,
  });
  unresponded(c, 'links').respond({
    records: links,
    issues: [],
    truncated: false,
    taskId,
    ...(workspace ? { workspace } : {}),
    capabilities: caps,
  });
  await tick();
  if (!skipRemote && taskId && links.some((item) => item.state === 'saved')) {
    unresponded(c, 'updates?linkId=' + links.find((item) => item.state === 'saved').id).respond({
      ...(remoteData || remote(events)),
      capabilities: caps,
    });
    unresponded(c, 'candidates').respond({
      candidates: { records: localCandidates, issues: [], truncated: false },
      publications: { records: publications, issues: [], truncated: false },
      capabilities: caps,
    });
    assert.equal(
      c.requests.some((item) => !item.settled && item.path === c.base + '/api/team/feedback'),
      false,
    );
    await tick();
    unresponded(c, 'feedback').respond({
      records: adoptions,
      issues: [],
      truncated: false,
      capabilities: caps,
    });
  } else if (!skipRemote && savedConnections.length === 1)
    unresponded(c, 'work?connectionId=' + connection.id).respond({
      records: workRows,
      issues: [],
      truncated: false,
      nextCursor: null,
      capabilities: caps,
    });
  await tick();
  const inbox = c.requests.find(
    (item) =>
      !item.settled && item.path === c.base + '/api/team/work?connectionId=' + connection.id,
  );
  if (inbox) {
    inbox.respond({
      records: workRows,
      issues: [],
      truncated: false,
      nextCursor: null,
      capabilities: caps,
    });
    await tick();
  }
}
function fill(c, id, value) {
  c.get(id).value = value;
  c.get(id).oninput?.();
}
async function candidatePreview(c) {
  fill(c, 'local-candidate', candidate.id + ':web');
  fill(c, 'publication-url', 'https://preview.example.test/build-42');
  fill(c, 'publication-summary', 'Review this exact result');
  const preparing = c.get('publication-form').onsubmit(),
    request = c.requests.at(-1);
  assert.equal(request.path, c.base + '/api/team/candidates/preview');
  request.respond({ input: request.body, digest: 'b'.repeat(64), record: {}, executed: false });
  await preparing;
  return request;
}
function buttons(element) {
  return element.children.flatMap((child) => [
    ...(child.tagName === 'BUTTON' ? [child] : []),
    ...buttons(child),
  ]);
}

test('local connection preview keeps credentials in a private file reference and never sends a team token', async () => {
  const c = client({ pathname: '/team' });
  await boot(c, { savedConnections: [], links: [], taskId: null });
  fill(c, 'connection-name', 'My member connection');
  fill(c, 'connection-origin', 'https://team.example.test');
  fill(c, 'credential-file', '/private/my-credential.json');
  const preparing = c.get('connection-form').onsubmit(),
    request = c.requests.at(-1);
  assert.equal(request.path, '/api/team/connections/preview');
  assert.equal(request.headers.Authorization, 'Bearer local-access-token');
  assert.equal(request.body.credentialFile, '/private/my-credential.json');
  assert.equal(Object.hasOwn(request.body, 'token'), false);
  assert.match(request.body.id, /^[a-f0-9-]{36}$/);
  request.respond({
    input: request.body,
    digest,
    record: { identity: connection.identity },
    executed: false,
  });
  await preparing;
  assert.equal(c.requests.filter((item) => item.method === 'POST').length, 1);
  assert.doesNotMatch(c.get('preview-content').textContent, /my-credential/);
  assert.equal(
    [...c.storage.values()].some((value) => String(value).includes('/private/my-credential')),
    false,
  );
});

test('candidate publication uses an exact local selection and an uncertain save only reads its original receipt', async () => {
  const c = client();
  await boot(c);
  const prepared = await candidatePreview(c);
  assert.deepEqual(prepared.body.candidate, { id: candidate.id, digest, component: 'web' });
  c.get('save-confirm').checked = true;
  const saving = c.get('save-reviewed').onclick(),
    request = c.requests.at(-1);
  assert.equal(request.path, c.base + '/api/team/candidates');
  assert.equal(request.body.expectedPreviewDigest, 'b'.repeat(64));
  request.reject(Error('Connection lost'));
  await saving;
  assert.equal(c.get('pending-panel').hidden, false);
  assert.equal(c.get('publication-preview').disabled, true);
  const checking = c.get('pending-check').onclick(),
    read = c.requests.at(-1);
  assert.equal(read.method, 'GET');
  assert.equal(read.path, c.base + '/api/team/candidates/' + prepared.body.requestId);
  read.respond({ error: 'No record observed' }, 404);
  await checking;
  assert.equal(
    c.requests.filter(
      (item) => item.path === c.base + '/api/team/candidates' && item.method === 'POST',
    ).length,
    1,
  );
  assert.match(c.get('message').textContent, /do not submit again/);
  const pending = JSON.parse(c.storage.get('clinx-team-local-pending:/tasks/local-task/team'));
  assert.equal(pending.id, prepared.body.requestId);
  assert.equal(Object.hasOwn(pending, 'credentialFile'), false);
});

test('team feedback adoption reads the exact event and prepares a local record without starting AI', async () => {
  const event = {
    id: uuid(40),
    kind: 'feedback',
    sequence: 4,
    requirementRevision: 1,
    actor: member,
    createdAt: '2026-01-01T00:00:00Z',
    appliesToCurrentRequirement: true,
    supersededBy: null,
    data: { text: '<script>Literal feedback</script>', requirementRevision: 1 },
  };
  const c = client();
  await boot(c, { events: [event] });
  assert.match(c.get('events-list').textContent, /<script>Literal feedback<\/script>/);
  const preparing = c.run('prepareAdoption("' + event.id + '")'),
    exact = c.requests.at(-1);
  assert.equal(exact.path, c.base + '/api/team/events/' + event.id + '?linkId=' + savedLink.id);
  exact.respond({
    requirementId: requirement.id,
    revision: 4,
    contentRevision: 1,
    event,
    digest: 'c'.repeat(64),
  });
  await tick();
  const preview = c.requests.at(-1);
  assert.equal(preview.path, c.base + '/api/team/feedback/preview');
  assert.deepEqual(preview.body.event, { id: event.id, digest: 'c'.repeat(64) });
  preview.respond({ input: preview.body, digest, record: {}, executed: false });
  await preparing;
  assert.equal(
    c.requests.some((item) => /host-turns|deliveries|feedback-repairs/.test(item.path)),
    false,
  );
  assert.match(c.get('preview-content').textContent, /does not start an agent/);
});

test('read-only capabilities block previews even when UI handlers are invoked directly', async () => {
  const c = client({ pathname: '/team' });
  await boot(c, {
    savedConnections: [],
    links: [],
    taskId: null,
    caps: { allowTeamWrites: false, allowTaskWrites: false, allowFeedback: false },
  });
  fill(c, 'connection-name', 'Read-only');
  fill(c, 'connection-origin', connection.origin);
  fill(c, 'credential-file', connection.credentialFile);
  const count = c.requests.length;
  await c.get('connection-form').onsubmit();
  assert.equal(c.requests.length, count);
  assert.equal(c.get('connection-preview').disabled, true);
  assert.match(c.get('capability-note').textContent, /disabled/);
});

test('pending local associations cannot publish and require an exact read before offering local resume', async () => {
  const c = client(),
    pendingLink = { ...savedLink, state: 'pending' };
  await boot(c, { links: [pendingLink] });
  assert.equal(c.get('publication-preview').disabled, true);
  assert.match(c.get('links-list').textContent, /pending/);
  assert.equal(
    buttons(c.get('links-list')).some((button) => /Continue saving/.test(button.textContent)),
    false,
  );
  const reading = c.run('inspectRetained("links","' + savedLink.id + '",$("links-list"))');
  c.requests.at(-1).respond(pendingLink);
  await reading;
  const resume = buttons(c.get('links-list')).find((button) =>
    /Continue saving the original local record/.test(button.textContent),
  );
  assert.ok(resume);
  const continuing = resume.onclick();
  const request = c.requests.at(-1);
  assert.equal(request.path, c.base + '/api/team/links/' + savedLink.id + '/resume');
  assert.deepEqual(request.body, { expectedDigest: digest });
  request.respond({ state: 'pending', record: pendingLink, executed: false });
  await continuing;
  assert.equal(c.requests.filter((item) => item.method === 'POST').length, 1);
  assert.equal(c.get('pending-panel').hidden, false);
});

test('blocked feedback continuation shows its original handoff without offering a new AI work link', async () => {
  const c = client({ pathname: '/team' });
  await boot(c, { savedConnections: [], links: [], taskId: null });
  const value = {
    nextAction: {
      kind: 'feedback-handoff',
      prepareFields: null,
      blockedReason: 'The original native work is still active',
      handoff: { markdown: '<script>Review this handoff literally</script>' },
    },
  };
  c.run('renderNextAction(' + JSON.stringify(value) + ',$("save-outcome"))');
  assert.match(c.get('save-outcome').textContent, /original native work is still active/);
  assert.match(
    c.get('save-outcome').textContent,
    /<script>Review this handoff literally<\/script>/,
  );
  assert.equal(
    c.get('save-outcome').children.some((item) => item.tagName === 'A'),
    false,
  );
});

test('native feedback continuation reuses the existing work preparation and pending metadata stays scoped to its task', async () => {
  const storage = new Map([
    ['clinx-review-token', 'local-access-token'],
    [
      'clinx-team-local-pending:/tasks/other-task/team',
      JSON.stringify({
        kind: 'candidates',
        id: uuid(99),
        digest,
        scope: '/tasks/other-task/team',
        taskId: 'other-task',
        linkId: uuid(98),
      }),
    ],
  ]);
  const c = client({ storage });
  await boot(c);
  assert.equal(c.get('pending-panel').hidden, true);
  const reference = {
    delivery: uuid(80),
    requestDigest: digest,
    nativeRequestDigest: digest,
    goalIdentityDigest: digest,
    originalTurn: { turnId: 'original-turn-1', turnDigest: digest },
    feedback: 'feedback',
    selection: { sequence: 1, digest },
  };
  c.run(
    'renderNextAction(' +
      JSON.stringify({
        nextAction: {
          kind: 'native-goal-feedback',
          preparation: { feedbackContinuation: reference },
        },
      }) +
      ',$("save-outcome"))',
  );
  const link = c.get('save-outcome').children.find((item) => item.tagName === 'A');
  assert.ok(link);
  const params = new URLSearchParams(link.href.split('#')[1]);
  assert.equal(params.get('delivery'), 'prepare');
  assert.deepEqual(
    nativeGoalFeedbackContinuationSchema.parse(JSON.parse(params.get('feedbackContinuation'))),
    reference,
  );
  assert.match(link.href, /^\/tasks\/local-task\/work#/);
  assert.ok(storage.has('clinx-team-local-pending:/tasks/other-task/team'));
});

test('team pages keep the local CSP and expose team navigation without internal request fields', () => {
  for (const locale of ['en', 'zh-CN']) {
    const html = reviewTeamHtml(locale),
      script = html.match(/<script>([\s\S]*)<\/script>/)[1];
    assert.ok(
      reviewTeamPolicy.includes(
        "'sha256-" + createHash('sha256').update(script).digest('base64') + "'",
      ),
    );
    assert.match(reviewTeamPolicy, /connect-src 'self'/);
    assert.doesNotMatch(
      html,
      /<input[^>]+id="(?:requestId|expectedPreviewDigest|event-digest|candidate-digest)"/,
    );
    const workspace = workbenchShell(html, { locale, base: '', section: '/team', workspace: true });
    const task = workbenchShell(html, {
      locale,
      base: '/tasks/local-task',
      section: '/team',
      workspace: true,
    });
    assert.match(workspace, /href="\/team"[^>]*aria-current="page"/);
    assert.match(task, /href="\/tasks\/local-task\/team"[^>]*aria-current="page"/);
  }
});

test('a saved-feedback response action becomes available when the save finishes and only prepares a shared update', async () => {
  const c = client();
  await boot(c);
  const result = {
    state: 'saved',
    responseAction: {
      connectionId: connection.id,
      requirementId: requirement.id,
      operation: 'feedback-handling',
      data: {
        feedback: { id: uuid(40), digest },
        state: 'received',
        summary: 'Received for local work',
      },
    },
  };
  c.run('busy=true;renderResponseAction(' + JSON.stringify(result) + ',$("save-outcome"))');
  const button = buttons(c.get('save-outcome'))[0];
  assert.equal(button.disabled, true);
  c.run('busy=false;controls()');
  assert.equal(button.disabled, false);
  const preparing = button.onclick(),
    request = c.requests.at(-1);
  assert.equal(request.path, c.base + '/api/team/actions/preview?linkId=' + savedLink.id);
  assert.equal(request.body.data.state, 'received');
  request.respond({ input: request.body, digest, record: {}, executed: false });
  await preparing;
  assert.equal(
    c.requests.some((item) => item.path === c.base + '/api/team/actions?linkId=' + savedLink.id),
    false,
  );
});

test('a formerly responsible member whose current role is read-only cannot handle feedback', async () => {
  const c = client(),
    observed = remote();
  observed.identity = { ...connection.identity, member: { ...member, role: 'viewer' } };
  await boot(c, { remoteData: observed });
  assert.equal(c.get('handling-form').hidden, true);
  assert.equal(c.run('manages()'), false);
  const count = c.requests.length;
  await c.run('prepareHandling()');
  assert.equal(c.requests.length, count);
});

test('workspace delivery work reads the real records projection instead of the remote HTTP items envelope', async () => {
  const c = client({ pathname: '/team' });
  await boot(c, {
    links: [],
    taskId: null,
    workRows: [
      {
        requirement,
        responsibility: { owner: null, pendingHandoff: null, lastEvent: null },
        summary: { pendingCandidateCount: 1, openFeedbackCount: 2 },
      },
    ],
    workspace: {
      tasks: [{ id: 'existing-local', title: 'Existing local work' }],
      sources: [{ id: 'web' }],
    },
  });
  assert.match(c.get('work-list').textContent, /Shared delivery/);
  assert.match(c.get('work-list').textContent, /Results to review: 1/);
  const selecting = buttons(c.get('work-list'))[0].onclick(),
    request = c.requests.at(-1);
  assert.equal(request.path, '/api/team/requirements/shared-work?connectionId=' + connection.id);
  request.respond(remote());
  await selecting;
  assert.match(c.get('remote-detail').textContent, /A useful result/);
  assert.equal(c.get('association-preview').disabled, false);
});

test('ordinary feedback continuation uses the existing host parser and renders the structured handoff markdown', async () => {
  const c = client();
  await boot(c);
  const selection = { sequence: 2, digest };
  const value = {
    nextAction: {
      kind: 'feedback-handoff',
      handoff: { markdown: 'Review the original feedback and its sources.' },
      prepareFields: {
        feedback: 'team-feedback-42',
        feedbackSelection: selection,
        focus: 'build',
        locale: 'en',
      },
    },
  };
  c.run('renderNextAction(' + JSON.stringify(value) + ',$("save-outcome"))');
  const link = c.get('save-outcome').children.find((item) => item.tagName === 'A');
  assert.ok(link);
  const params = new URLSearchParams(link.href.split('#')[1]);
  assert.equal(params.get('feedback'), 'team-feedback-42');
  assert.equal(params.get('focus'), 'build');
  const parser = vm.createContext({ URLSearchParams, zh: false });
  vm.runInContext(feedbackSelectionScript, parser);
  const parsed = vm.runInContext(
    'parseFeedbackSelection(new URLSearchParams(' + JSON.stringify(params.toString()) + '))',
    parser,
  );
  assert.equal(parsed.error, '');
  assert.equal(parsed.selection.sequence, 2);
  assert.equal(parsed.selection.digest, digest);
  assert.match(c.get('save-outcome').textContent, /original feedback and its sources/);
});

test('refresh rereads the selected workspace requirement and keeps real drafts while programmatic choices remain pristine', async () => {
  const c = client({ pathname: '/team', trackDrafts: true });
  const workspace = {
    tasks: [{ id: 'existing-local', title: 'Existing local work' }],
    sources: [{ id: 'web' }],
  };
  const workRows = [
    {
      requirement,
      responsibility: { owner: null, pendingHandoff: null },
      summary: { pendingCandidateCount: 0, openFeedbackCount: 0 },
    },
  ];
  await boot(c, { links: [], taskId: null, workspace, workRows });
  assert.equal(c.run('window.clinxDraft.hasChanges()'), false);
  const reading = buttons(c.get('work-list'))[0].onclick();
  const unclaimed = remote();
  unclaimed.responsibility.responsibility.owner = null;
  unresponded(c, 'requirements/shared-work?connectionId=' + connection.id).respond(unclaimed);
  await reading;
  assert.equal(c.get('responsibility-action').value, 'claim');
  assert.equal(c.run('window.clinxDraft.hasChanges()'), false);
  fill(c, 'local-task', 'existing-local');
  fill(
    c,
    'responsibility-reason',
    'Keep this explanation while reading the current responsibility.',
  );
  assert.equal(c.run('window.clinxDraft.dirty("association-form")'), true);
  assert.equal(c.run('window.clinxDraft.dirty("responsibility-form")'), true);
  c.get('refresh').onclick();
  unresponded(c, 'connections').respond({
    records: [connection],
    issues: [],
    truncated: false,
    capabilities,
  });
  unresponded(c, 'links').respond({
    records: [],
    issues: [],
    truncated: false,
    taskId: null,
    workspace,
    capabilities,
  });
  await tick();
  unresponded(c, 'work?connectionId=' + connection.id).respond({
    records: [{ ...workRows[0], responsibility: { owner: member, pendingHandoff: null } }],
    issues: [],
    truncated: false,
    nextCursor: null,
    capabilities,
  });
  await tick();
  unresponded(c, 'requirements/shared-work?connectionId=' + connection.id).respond(remote());
  await tick();
  assert.match(c.get('responsibility-status').textContent, /Sample builder/);
  assert.equal(c.get('responsibility-action').value, 'offer');
  assert.equal(c.get('local-task').value, 'existing-local');
  assert.equal(
    c.get('responsibility-reason').value,
    'Keep this explanation while reading the current responsibility.',
  );
  assert.equal(c.run('window.clinxDraft.dirty("association-form")'), true);
  assert.equal(c.run('window.clinxDraft.dirty("responsibility-form")'), true);
  assert.equal(c.requests.filter((item) => item.method !== 'GET').length, 0);
});

test('reverted drafts no longer block leaving after another form is saved, while real changes and pending saves remain protected', async () => {
  const c = client({ trackDrafts: true });
  await boot(c);
  const blocksLeaving = () => {
    const event = {
      prevented: false,
      preventDefault() {
        this.prevented = true;
      },
    };
    for (const listener of c.listeners.get('beforeunload') || []) listener(event);
    return event.prevented;
  };
  assert.equal(c.run('window.clinxDraft.hasChanges()'), false);
  assert.equal(blocksLeaving(), false);
  fill(c, 'responsibility-reason', 'Temporary explanation');
  assert.equal(c.run('window.clinxDraft.hasChanges()'), true);
  assert.equal(blocksLeaving(), true);
  fill(c, 'responsibility-reason', '');
  assert.equal(c.run('window.clinxDraft.hasChanges()'), false);
  assert.equal(blocksLeaving(), false);
  c.run('window.confirm=()=>false');
  assert.equal(c.run('confirmContextChange()'), true);
  const prepared = await candidatePreview(c);
  assert.equal(blocksLeaving(), true);
  c.get('save-confirm').checked = true;
  const saving = c.get('save-reviewed').onclick();
  unresponded(c, 'candidates').respond({
    state: 'confirmed',
    requestId: prepared.body.requestId,
    record: { input: prepared.body },
    executed: false,
    acceptance: 'not-assessed',
  });
  await tick();
  await boot(c);
  await saving;
  assert.equal(c.get('responsibility-reason').value, '');
  assert.equal(c.run('window.clinxDraft.hasChanges()'), false);
  assert.equal(blocksLeaving(), false);
  fill(c, 'responsibility-reason', 'This explanation still needs to be saved.');
  assert.equal(c.run('window.clinxDraft.hasChanges()'), true);
  assert.equal(blocksLeaving(), true);
  assert.equal(c.run('confirmContextChange()'), false);
  fill(c, 'responsibility-reason', '');
  c.run('pending={kind:"candidates"}');
  assert.equal(blocksLeaving(), true);
  c.run('pending=null;pendingIssue=true');
  assert.equal(blocksLeaving(), true);
  c.run('pendingIssue=false');
  assert.equal(blocksLeaving(), false);
});

test('catalog refresh cannot replace a missing member connection or retain that member’s remote panels', async () => {
  const c = client();
  await boot(c, {
    events: [
      {
        id: uuid(47),
        kind: 'feedback',
        sequence: 4,
        requirementRevision: 1,
        actor: member,
        createdAt: '2026-01-01T00:00:00Z',
        appliesToCurrentRequirement: true,
        supersededBy: null,
        data: { text: 'Feedback from the first connection', requirementRevision: 1 },
      },
    ],
  });
  assert.match(c.get('remote-detail').textContent, /Shared delivery/);
  assert.match(c.get('events-list').textContent, /first connection/);
  const remaining = {
    ...connection,
    id: uuid(91),
    name: 'Another member',
    identity: {
      ...connection.identity,
      member: { ...member, id: 'other-member', name: 'Another member' },
    },
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const count = c.requests.length;
    c.get('refresh').onclick();
    unresponded(c, 'connections').respond({
      records: [remaining],
      issues: [],
      truncated: false,
      capabilities,
    });
    unresponded(c, 'links').respond({
      records: [savedLink],
      issues: [],
      truncated: false,
      capabilities,
      taskId: 'local-task',
    });
    await tick();
    assert.equal(c.get('connection-select').value, '');
    assert.equal(c.get('remote-detail').textContent, '');
    assert.equal(c.get('events-list').textContent, '');
    assert.equal(c.get('publication-preview').disabled, true);
    assert.equal(c.requests.length, count + 2);
    assert.match(c.get('message').textContent, /Choose a member connection explicitly/);
  }
});

test('linked work presents the next action and keeps completed setup out of the main path', async () => {
  const c = client({ trackDrafts: true });
  await boot(c);
  assert.match(c.get('journey-title').textContent, /Share a result/);
  assert.match(c.get('journey-context').textContent, /Shared delivery/);
  assert.match(c.get('journey-context').textContent, /Sample builder/);
  assert.equal(c.get('connection-panel').open, false);
  assert.equal(c.get('associations-panel').open, false);
  assert.equal(c.get('responsibility-panel').open, false);
  assert.equal(c.get('association-section').hidden, true);
  assert.equal(c.get('publication-panel').open, false);
  buttons(c.get('journey-actions'))
    .find((item) => /Choose a result/.test(item.textContent))
    .onclick();
  assert.equal(c.get('publication-panel').open, true);
  assert.equal(c.run('window.clinxDraft.hasChanges()'), false);
  assert.equal(
    c.requests.some((item) => item.method !== 'GET'),
    false,
  );

  fill(c, 'connection-name', 'Keep my member setup draft');
  c.get('refresh').onclick();
  await boot(c);
  assert.equal(c.get('connection-name').value, 'Keep my member setup draft');
  assert.equal(c.get('connection-panel').open, true);
  assert.equal(c.get('connection-setup').open, true);
  assert.equal(c.run('window.clinxDraft.dirty("connection-form")'), true);

  const updated = client();
  const changed = remote();
  changed.requirement = { ...requirement, revision: 5, contentRevision: 2 };
  await boot(updated, { remoteData: changed });
  assert.match(updated.get('journey-title').textContent, /updated team requirements/);
  assert.equal(updated.get('association-section').hidden, false);
  assert.equal(updated.get('publication-preview').disabled, true);
  assert.equal(
    updated.requests.some((item) => item.method !== 'GET'),
    false,
  );
});

test('team work filters use loaded ownership and summary facts and retain exact existing local links', async () => {
  const c = client({ pathname: '/team' });
  const other = { ...member, id: 'teammate', name: 'Teammate' };
  const rows = [
    {
      requirement,
      responsibility: { owner: member, pendingHandoff: null },
      summary: { pendingCandidateCount: 0, openFeedbackCount: 0 },
    },
    {
      requirement: { ...requirement, id: 'offered', title: 'Offered work' },
      responsibility: { owner: other, pendingHandoff: { to: member } },
      summary: { pendingCandidateCount: 0, openFeedbackCount: 0 },
    },
    {
      requirement: { ...requirement, id: 'review', title: 'Review work' },
      responsibility: { owner: other, pendingHandoff: null },
      summary: { pendingCandidateCount: 1, openFeedbackCount: 0 },
    },
    {
      requirement: { ...requirement, id: 'feedback', title: 'Feedback work' },
      responsibility: { owner: other, pendingHandoff: null },
      summary: { pendingCandidateCount: 0, openFeedbackCount: 2 },
    },
  ];
  await boot(c, {
    taskId: null,
    workRows: rows,
    workspace: { tasks: [{ id: savedLink.taskId, title: 'Local delivery' }], sources: [] },
  });
  assert.match(c.get('work-count-note').textContent, /cover loaded work/);
  assert.match(c.get('work-all').textContent, /4$/);
  const related = c.get('work-list').children[0].children.find((item) => item.tagName === 'A');
  assert.equal(related.href, '/tasks/local-task/team#link=' + savedLink.id);
  c.get('work-mine').onclick();
  assert.equal(c.get('work-list').children.length, 2);
  assert.match(c.get('work-list').textContent, /Shared delivery/);
  assert.match(c.get('work-list').textContent, /Offered work/);
  assert.doesNotMatch(c.get('work-list').textContent, /Review work|Feedback work/);
  c.get('work-review').onclick();
  assert.equal(c.get('work-list').children.length, 1);
  assert.match(c.get('work-list').textContent, /Review work/);
  c.get('work-feedback').onclick();
  assert.match(c.get('work-list').textContent, /Feedback work/);
  assert.equal(
    c.requests.some((item) => item.method !== 'GET'),
    false,
  );
});

test('a fresh page restores a named adopted feedback through its exact record without choosing the latest result', async () => {
  const event = {
    id: uuid(210),
    kind: 'feedback',
    sequence: 9,
    requirementRevision: 1,
    actor: member,
    createdAt: '2026-01-01T00:00:00Z',
    appliesToCurrentRequirement: true,
    supersededBy: null,
    data: { text: 'Correct the saved filter on mobile', requirementRevision: 1 },
  };
  const adopted = {
    state: 'saved',
    feedback: { recordedState: 'open' },
    id: uuid(211),
    taskId: savedLink.taskId,
    record: {
      id: uuid(211),
      input: { id: uuid(211), linkId: savedLink.id, event: { id: event.id, digest } },
      remote: { event, requirement },
    },
  };
  const other = {
    ...adopted,
    id: uuid(212),
    record: {
      ...adopted.record,
      id: uuid(212),
      input: { ...adopted.record.input, id: uuid(212), linkId: uuid(999) },
      remote: {
        event: { ...event, data: { text: 'Feedback for another association' } },
        requirement,
      },
    },
  };
  const c = client();
  await boot(c, { events: [event], adoptions: [adopted, other] });
  assert.match(c.get('journey-title').textContent, /Continue from adopted feedback/);
  assert.match(c.get('adoptions-list').textContent, /Correct the saved filter on mobile/);
  assert.doesNotMatch(c.get('adoptions-list').textContent, /Feedback for another association/);
  assert.match(c.get('adoptions-list').textContent, /another association/);
  assert.equal(
    c.requests.some((item) => item.path.endsWith('/feedback/' + adopted.id)),
    false,
  );
  buttons(c.get('journey-actions'))[0].onclick();
  assert.equal(c.get('adoptions-panel').open, true);
  const continuing = buttons(c.get('adoptions-list'))
    .find((item) => /Continue this feedback/.test(item.textContent))
    .onclick();
  const original = unresponded(c, 'feedback/' + adopted.id);
  assert.equal(original.method, 'GET');
  original.respond({
    ...adopted,
    nextAction: {
      kind: 'feedback-handoff',
      prepareFields: {
        feedback: 'original-local-feedback',
        feedbackSelection: { sequence: 3, digest },
        focus: 'build',
      },
    },
  });
  await continuing;
  const card = c.get('adoptions-list').children[0];
  const outcome = card.children.at(-1);
  const next = outcome.children.find((item) => item.tagName === 'A');
  assert.ok(next);
  const params = new URLSearchParams(next.href.split('#')[1]);
  assert.equal(params.get('feedback'), 'original-local-feedback');
  assert.deepEqual(JSON.parse(params.get('feedbackSelection')), { sequence: 3, digest });
  assert.equal(c.requests.filter((item) => item.method !== 'GET').length, 0);
  assert.equal(
    c.requests.some((item) => /host-turns|deliveries|feedback-repairs/.test(item.path)),
    false,
  );
});

test('changing member context clears old work immediately and ignores a late continuation read', async () => {
  const otherConnection = {
    ...connection,
    id: uuid(230),
    name: 'Other member connection',
    identity: {
      ...connection.identity,
      member: { ...member, id: 'other-member', name: 'Other member' },
    },
  };
  const adoption = {
    state: 'saved',
    id: uuid(231),
    record: {
      id: uuid(231),
      input: { id: uuid(231), linkId: savedLink.id },
      remote: { event: { data: { text: 'Original member feedback' } } },
    },
  };
  const c = client();
  await boot(c, { savedConnections: [connection, otherConnection], adoptions: [adoption] });
  const card = c.get('adoptions-list').children[0],
    outcome = card.children.at(-1);
  const reading = buttons(card)[0].onclick();
  const original = unresponded(c, 'feedback/' + adoption.id);
  c.get('connection-select').value = otherConnection.id;
  c.get('connection-select').onchange();
  assert.equal(c.get('remote-detail').textContent, '');
  assert.equal(c.get('events-list').textContent, '');
  assert.equal(c.get('adoptions-list').textContent, '');
  assert.equal(c.get('publication-preview').disabled, true);
  original.respond({
    ...adoption,
    nextAction: {
      kind: 'feedback-handoff',
      prepareFields: { feedback: 'must-not-appear', focus: 'build' },
    },
  });
  await reading;
  assert.equal(outcome.children.length, 0);
  unresponded(c, 'work?connectionId=' + otherConnection.id).respond({
    records: [],
    nextCursor: null,
    capabilities,
  });
  await tick();
  assert.doesNotMatch(c.get('journey-context').textContent, /Shared delivery|Sample builder/);
  assert.equal(
    c.requests.some((item) => item.method !== 'GET'),
    false,
  );
});

test('unconfirmed publication guides users to its original receipt instead of another share', async () => {
  const c = client();
  const publication = {
    state: 'unknown',
    requestId: uuid(240),
    context: {
      linkId: savedLink.id,
      localCandidate: { id: candidate.id, digest, component: 'web' },
    },
    candidate: { summary: 'Saved mobile result' },
  };
  await boot(c, { publications: [publication] });
  assert.match(c.get('journey-title').textContent, /needs confirmation/);
  buttons(c.get('journey-actions'))[0].onclick();
  assert.equal(c.get('publication-panel').open, true);
  assert.equal(c.get('publication-history').open, true);
  assert.match(c.get('publications-list').textContent, /Saved mobile result/);
  const reading = buttons(c.get('publications-list'))[0].onclick();
  const original = unresponded(c, 'candidates/' + publication.requestId);
  original.respond(publication);
  await reading;
  assert.equal(c.requests.filter((item) => item.method !== 'GET').length, 0);
});

test('pending local feedback remains a recovery step rather than a completed adoption', async () => {
  const c = client();
  const adoption = {
    state: 'pending',
    id: uuid(250),
    record: {
      id: uuid(250),
      input: { id: uuid(250), linkId: savedLink.id },
      remote: { event: { data: { text: 'Retained feedback draft' } } },
    },
  };
  await boot(c, { adoptions: [adoption] });
  assert.match(c.get('journey-title').textContent, /Confirm the saved feedback adoption/);
  assert.match(c.get('adoptions-list').textContent, /Local save pending/);
  assert.doesNotMatch(c.get('adoptions-list').textContent, /Continue this feedback/);
  buttons(c.get('journey-actions'))[0].onclick();
  assert.equal(c.get('adoptions-panel').open, true);
  assert.equal(
    c.requests.some((item) => item.method !== 'GET'),
    false,
  );
});

test('invalid or unavailable explicit associations never select a different saved link', async () => {
  for (const hash of [
    '#link=' + uuid(260),
    '#link=invalid',
    '#link=',
    '#link=' + savedLink.id + '&link=' + uuid(260),
  ]) {
    const c = client({ hash });
    await boot(c, { skipRemote: true });
    assert.equal(c.requests.length, 2);
    assert.equal(c.run('selectedLink'), null);
    assert.equal(c.get('remote-detail').textContent, '');
    assert.match(c.get('journey-title').textContent, /Choose the original linked work/);
    assert.match(c.get('message').textContent, /no other work was selected/);
    assert.equal(c.get('publication-preview').disabled, true);
  }
});

test('a selected association disappearing on refresh requires an explicit new choice', async () => {
  const c = client();
  await boot(c);
  const before = c.requests.length;
  c.get('refresh').onclick();
  unresponded(c, 'connections').respond({ records: [connection], capabilities });
  unresponded(c, 'links').respond({
    records: [{ ...savedLink, id: uuid(270), requirementId: 'different-work' }],
    taskId: savedLink.taskId,
    capabilities,
  });
  await tick();
  assert.equal(c.requests.length, before + 2);
  assert.equal(c.run('selectedLink'), null);
  assert.match(c.get('journey-title').textContent, /Choose the original linked work/);
  assert.equal(c.get('remote-detail').textContent, '');
  assert.equal(c.get('adoptions-list').textContent, '');
});

test('explicitly changing member consumes the initial deep link and keeps that member on refresh', async () => {
  const otherConnection = {
    ...connection,
    id: uuid(280),
    identity: {
      ...connection.identity,
      member: { ...member, id: 'second-builder', name: 'Second builder' },
    },
  };
  const otherRequirement = { ...requirement, id: 'second-work', title: 'Second member work' };
  const otherRemote = {
    ...remote(),
    identity: otherConnection.identity,
    requirement: otherRequirement,
    responsibility: {
      ...remote().responsibility,
      requirementId: otherRequirement.id,
      responsibility: { owner: otherConnection.identity.member, pendingHandoff: null },
    },
  };
  const otherRows = [
    {
      requirement: otherRequirement,
      responsibility: otherRemote.responsibility.responsibility,
      summary: { pendingCandidateCount: 0, openFeedbackCount: 0 },
    },
  ];
  const c = client({ hash: '#link=' + savedLink.id });
  await boot(c, { savedConnections: [connection, otherConnection] });
  c.get('connection-select').value = otherConnection.id;
  c.get('connection-select').onchange();
  unresponded(c, 'work?connectionId=' + otherConnection.id).respond({
    records: otherRows,
    nextCursor: null,
    capabilities,
  });
  await tick();
  const reading = buttons(c.get('work-list'))[0].onclick();
  unresponded(c, 'requirements/second-work?connectionId=' + otherConnection.id).respond(
    otherRemote,
  );
  await reading;
  const before = c.requests.length;
  c.get('refresh').onclick();
  unresponded(c, 'connections').respond({ records: [connection, otherConnection], capabilities });
  unresponded(c, 'links').respond({ records: [savedLink], taskId: savedLink.taskId, capabilities });
  await tick();
  unresponded(c, 'work?connectionId=' + otherConnection.id).respond({
    records: otherRows,
    nextCursor: null,
    capabilities,
  });
  await tick();
  unresponded(c, 'requirements/second-work?connectionId=' + otherConnection.id).respond(
    otherRemote,
  );
  await tick();
  assert.equal(c.get('connection-select').value, otherConnection.id);
  assert.match(c.get('journey-context').textContent, /Second member work/);
  assert.equal(
    c.requests.slice(before).some((item) => item.path.includes('updates?linkId=' + savedLink.id)),
    false,
  );
  assert.equal(c.history.at(-1)[2], '/tasks/local-task/team');
});

test('handoff recipients stay bound to the current member directory and stale reads cannot replace them', async () => {
  const otherConnection = {
    ...connection,
    id: uuid(290),
    identity: {
      ...connection.identity,
      member: { ...member, id: 'second-builder', name: 'Second builder' },
    },
  };
  const c = client({ pathname: '/team' });
  await boot(c, { savedConnections: [connection, otherConnection], links: [], taskId: null });
  async function chooseMember(value, title) {
    c.get('connection-select').value = value.id;
    c.get('connection-select').onchange();
    const req = { ...requirement, id: 'work-' + value.identity.member.id, title };
    unresponded(c, 'work?connectionId=' + value.id).respond({
      records: [
        {
          requirement: req,
          responsibility: { owner: value.identity.member, pendingHandoff: null },
          summary: { pendingCandidateCount: 0, openFeedbackCount: 0 },
        },
      ],
      nextCursor: null,
      capabilities,
    });
    await tick();
    const reading = buttons(c.get('work-list'))[0].onclick();
    unresponded(c, 'requirements/' + req.id + '?connectionId=' + value.id).respond({
      ...remote(),
      identity: value.identity,
      requirement: req,
      responsibility: {
        ...remote().responsibility,
        requirementId: req.id,
        responsibility: { owner: value.identity.member, pendingHandoff: null },
      },
    });
    await reading;
  }
  await chooseMember(connection, 'First member work');
  const first = c.get('members-load').onclick();
  unresponded(c, 'members?connectionId=' + connection.id).respond({
    members: [{ ...member, id: 'receiver', name: 'First team recipient' }],
  });
  await first;
  fill(c, 'handoff-member', 'receiver');
  const late = c.get('members-load').onclick();
  const lateRequest = unresponded(c, 'members?connectionId=' + connection.id);
  await chooseMember(otherConnection, 'Second member work');
  assert.equal(c.get('handoff-member').value, '');
  assert.doesNotMatch(c.get('handoff-member').textContent, /First team recipient/);
  fill(c, 'responsibility-reason', 'Hand over the selected work');
  const before = c.requests.length;
  await c.get('responsibility-form').onsubmit();
  assert.equal(c.requests.length, before);
  assert.match(c.get('message').textContent, /Read the members/);
  const second = c.get('members-load').onclick();
  unresponded(c, 'members?connectionId=' + otherConnection.id).respond({
    members: [{ ...member, id: 'receiver', name: 'Second team recipient' }],
  });
  await second;
  lateRequest.respond({
    members: [{ ...member, id: 'receiver', name: 'Late first team recipient' }],
  });
  await late;
  assert.match(c.get('handoff-member').textContent, /Second team recipient/);
  assert.doesNotMatch(c.get('handoff-member').textContent, /Late first team recipient/);
  fill(c, 'handoff-member', 'receiver');
  const preparing = c.get('responsibility-form').onsubmit();
  const request = unresponded(c, 'actions/preview');
  assert.equal(request.body.connectionId, otherConnection.id);
  assert.equal(request.body.data.toMemberId, 'receiver');
  request.respond({ input: request.body, digest, record: {} });
  await preparing;
  assert.match(c.get('preview-content').textContent, /Receiving member: Second team recipient/);
  assert.doesNotMatch(c.get('preview-content').textContent, /First team recipient/);
  assert.equal(c.requests.filter((item) => item.method === 'POST').length, 1);
  assert.ok(
    c.requests
      .filter((item) => item.method === 'POST')
      .every((item) => item.path.endsWith('/preview')),
  );
});

test('closed feedback stays in history while a new result becomes the next action', async () => {
  for (const recordedState of ['resolved', 'dismissed']) {
    const c = client();
    const adoption = {
      state: 'saved',
      id: uuid(300),
      feedback: { recordedState },
      record: {
        id: uuid(300),
        input: { id: uuid(300), linkId: savedLink.id },
        remote: { event: { data: { text: 'Previously handled feedback' } } },
      },
    };
    await boot(c, { adoptions: [adoption] });
    assert.match(c.get('journey-title').textContent, /Share a result/);
    assert.match(c.get('adoptions-list').textContent, /Previously handled feedback/);
    assert.doesNotMatch(c.get('adoptions-list').textContent, /Continue this feedback/);
    assert.equal(
      c.requests.some((item) => item.method !== 'GET'),
      false,
    );
  }
});

test('saving an updated association continues the exact confirmed new link instead of asking to associate again', async () => {
  const c = client();
  const changed = remote();
  changed.requirement = { ...requirement, revision: 5, contentRevision: 2 };
  await boot(c, { remoteData: changed });
  const preparing = c.get('association-form').onsubmit();
  const preview = unresponded(c, 'links/preview');
  const newLink = {
    ...savedLink,
    id: preview.body.id,
    remote: { requirement: changed.requirement },
  };
  preview.respond({ input: preview.body, digest, record: newLink });
  await preparing;
  c.get('save-confirm').checked = true;
  const saving = c.get('save-reviewed').onclick();
  unresponded(c, 'links').respond(newLink);
  await tick();
  await boot(c, { links: [newLink, savedLink], remoteData: changed });
  await saving;
  assert.equal(c.run('selectedLink'), newLink.id);
  assert.equal(c.get('association-section').hidden, true);
  assert.match(c.get('journey-title').textContent, /Share a result/);
  assert.equal(c.requests.filter((item) => item.method === 'POST').length, 2);
  assert.equal(
    c.requests.filter((item) => item.method === 'POST' && item.path.endsWith('/links')).length,
    1,
  );
});

test('invalid explicit link state survives document reload while access tokens are removed', async () => {
  for (const original of [
    'link=invalid',
    'link=',
    'link=' + uuid(310),
    'link=' + savedLink.id + '&link=' + uuid(310),
  ]) {
    const c = client({ hash: '#' + original + '&token=temporary-tab-secret' });
    await boot(c, { skipRemote: true });
    const address = c.history.at(-1)[2],
      hash = address.slice(address.indexOf('#'));
    assert.match(address, /#link=/);
    assert.doesNotMatch(address, /token|temporary-tab-secret/);
    const reloaded = client({ hash, storage: c.storage });
    await boot(reloaded, { skipRemote: true });
    assert.equal(reloaded.requests.length, 2);
    assert.equal(reloaded.run('selectedLink'), null);
    assert.match(reloaded.get('journey-title').textContent, /Choose the original linked work/);
    assert.equal(reloaded.get('publication-preview').disabled, true);
  }
});

test('a missing original member does not erase the exact link before a document reload', async () => {
  const c = client({ hash: '#link=' + savedLink.id });
  await boot(c);
  const otherConnection = {
    ...connection,
    id: uuid(320),
    identity: {
      ...connection.identity,
      member: { ...member, id: 'different-member', name: 'Different member' },
    },
  };
  c.get('refresh').onclick();
  unresponded(c, 'connections').respond({ records: [otherConnection], capabilities });
  unresponded(c, 'links').respond({ records: [savedLink], taskId: savedLink.taskId, capabilities });
  await tick();
  assert.equal(c.history.at(-1)[2], '/tasks/local-task/team#link=' + savedLink.id);
  const reloaded = client({ hash: '#link=' + savedLink.id });
  await boot(reloaded, { savedConnections: [otherConnection], skipRemote: true });
  assert.equal(reloaded.requests.length, 2);
  assert.equal(reloaded.run('selectedLink'), null);
  assert.match(reloaded.get('message').textContent, /Restore the original member connection/);
});

test('an in-flight first association never replaces a different work selected before its result arrives', async () => {
  for (const finishReadingBeforeSave of [true, false]) {
    const c = client();
    const second = { ...requirement, id: 'other-selected-work', title: 'Other selected work' };
    const secondRemote = {
      ...remote(),
      requirement: second,
      responsibility: { ...remote().responsibility, requirementId: second.id },
    };
    const rows = [requirement, second].map((req) => ({
      requirement: req,
      responsibility: { owner: member, pendingHandoff: null },
      summary: { pendingCandidateCount: 0, openFeedbackCount: 0 },
    }));
    await boot(c, { links: [], workRows: rows });
    const firstReading = buttons(c.get('work-list'))[0].onclick();
    unresponded(c, 'requirements/' + requirement.id + '?connectionId=' + connection.id).respond(
      remote(),
    );
    await firstReading;
    const preparing = c.get('association-form').onsubmit();
    const preview = unresponded(c, 'links/preview');
    const linked = { ...savedLink, id: preview.body.id };
    preview.respond({ input: preview.body, digest, record: linked });
    await preparing;
    c.get('save-confirm').checked = true;
    const saving = c.get('save-reviewed').onclick();
    const save = unresponded(c, 'links');
    const choosingSecond = buttons(c.get('work-list'))[1].onclick();
    const secondRead = unresponded(
      c,
      'requirements/' + second.id + '?connectionId=' + connection.id,
    );
    if (finishReadingBeforeSave) {
      secondRead.respond(secondRemote);
      await choosingSecond;
    }
    const before = c.requests.length;
    save.respond(linked);
    await saving;
    assert.equal(c.requests.length, before);
    assert.equal(c.run('selectedLink'), null);
    if (!finishReadingBeforeSave) {
      secondRead.respond(secondRemote);
      await choosingSecond;
    }
    assert.equal(c.run('remoteRequirement().id'), second.id);
    assert.match(c.get('journey-context').textContent, /Other selected work/);
    const originalLink = c.get('save-outcome').children.find((item) => item.tagName === 'A');
    assert.ok(originalLink);
    assert.equal(originalLink.href, '/tasks/local-task/team#link=' + linked.id);
    c.get('refresh').onclick();
    unresponded(c, 'connections').respond({ records: [connection], capabilities });
    unresponded(c, 'links').respond({ records: [linked], taskId: savedLink.taskId, capabilities });
    await tick();
    unresponded(c, 'work?connectionId=' + connection.id).respond({
      records: rows,
      nextCursor: null,
      capabilities,
    });
    await tick();
    unresponded(c, 'requirements/' + second.id + '?connectionId=' + connection.id).respond(
      secondRemote,
    );
    await tick();
    assert.equal(c.run('selectedLink'), null);
    assert.equal(c.run('remoteRequirement().id'), second.id);
    assert.equal(
      c.requests.some(
        (item) => item.path === '' + c.base + '/api/team/updates?linkId=' + linked.id,
      ),
      false,
    );
    assert.equal(c.requests.filter((item) => item.method === 'POST').length, 2);
  }
});

function inboxRow(value = requirement, owner = member, summary = {}) {
  return {
    requirement: value,
    responsibility: { owner, pendingHandoff: null },
    summary: { pendingCandidateCount: 0, openFeedbackCount: 0, ...summary },
  };
}
function collaborationEvents() {
  const shared = {
    id: uuid(210),
    kind: 'candidate',
    sequence: 3,
    requirementRevision: 1,
    actor: member,
    createdAt: '2026-10-31T08:00:00Z',
    appliesToCurrentRequirement: true,
    supersededBy: null,
    data: {
      id: uuid(211),
      digest,
      requirementRevision: 1,
      artifactRevision: 'candidate-sha256:' + digest,
      summary: 'A readable result for the shared requirement',
      url: 'https://preview.example.test/team-result',
    },
  };
  const feedback = {
    id: uuid(212),
    kind: 'feedback',
    sequence: 4,
    requirementRevision: 1,
    actor: { ...member, name: 'Reviewer' },
    createdAt: '2026-10-31T08:10:00Z',
    appliesToCurrentRequirement: true,
    supersededBy: null,
    data: { text: '<script>Keep this feedback literal</script>', requirementRevision: 1 },
  };
  return [shared, feedback];
}

test('the team inbox opens shared results and feedback without requiring a local association or any write', async () => {
  for (const locale of ['en', 'zh-CN']) {
    const c = client({ pathname: '/team', locale });
    await boot(c, {
      taskId: null,
      links: [],
      workRows: [inboxRow(requirement, member, { pendingCandidateCount: 1, openFeedbackCount: 1 })],
    });
    const reading = buttons(c.get('work-list'))[0].onclick();
    c.requests.at(-1).respond(remote(collaborationEvents()));
    await reading;
    assert.equal(c.get('team-selected-title').textContent, requirement.title);
    assert.equal(c.get('team-selected-outcome').textContent, requirement.outcome);
    assert.equal(c.get('journey-panel').hidden, true);
    assert.equal(c.get('journey-actions').children.length, 0);
    assert.match(c.get('team-selected-meta').textContent, /Sample builder/);
    assert.equal(c.get('team-action-dialog').hidden, true);
    assert.equal(c.get('team-action-association').hidden, true);
    assert.equal(c.get('team-view-panel-results').hidden, false);
    assert.match(c.get('team-results-list').textContent, /A readable result/);
    const resultLink = c
      .get('team-results-list')
      .children[0].children.find((item) => item.tagName === 'A');
    assert.equal(resultLink.href, 'https://preview.example.test/team-result');
    assert.equal(
      c.get('team-review-link').href,
      'https://team.example.test/#requirement=shared-work',
    );
    c.get('team-view-feedback').onclick();
    assert.equal(c.get('team-view-panel-feedback').hidden, false);
    assert.equal(c.get('team-view-panel-results').hidden, true);
    assert.equal(c.get('team-view-feedback').getAttribute('aria-selected'), 'true');
    assert.match(
      c.get('team-feedback-list').textContent,
      /<script>Keep this feedback literal<\/script>/,
    );
    assert.equal(buttons(c.get('team-feedback-list')).length, 0);
    c.get('team-view-activity').onclick();
    assert.match(c.get('events-list').textContent, /A readable result/);
    assert.match(c.get('events-list').textContent, /Keep this feedback literal/);
    assert.ok(c.requests.every((item) => item.method === 'GET'));
  }
});

test('team search combines real loaded titles and owners with the existing work filters', async () => {
  const c = client({ pathname: '/team' }),
    other = { ...member, id: 'other', name: 'Design owner' };
  await boot(c, {
    taskId: null,
    links: [],
    workRows: [
      inboxRow({ ...requirement, id: 'checkout', title: 'Checkout update' }, member, {
        pendingCandidateCount: 2,
      }),
      inboxRow({ ...requirement, id: 'profile', title: 'Profile improvement' }, other, {
        openFeedbackCount: 1,
      }),
    ],
  });
  const before = c.requests.length;
  fill(c, 'team-work-search', 'Design owner');
  assert.equal(c.get('work-list').children.length, 1);
  assert.match(c.get('work-list').textContent, /Profile improvement/);
  assert.doesNotMatch(c.get('work-list').textContent, /Checkout update/);
  c.get('work-review').onclick();
  assert.match(c.get('work-list').textContent, /No matching work/);
  fill(c, 'team-work-search', 'checkout');
  assert.match(c.get('work-list').textContent, /Checkout update/);
  assert.match(c.get('work-list').textContent, /Results to review: 2/);
  assert.match(c.get('work-count-note').textContent, /Loaded work: 2/);
  assert.equal(c.requests.length, before);
});

test('local association is an explicit side action and closing the panel preserves the draft', async () => {
  const c = client({ pathname: '/team', trackDrafts: true });
  await boot(c, {
    taskId: null,
    links: [],
    workRows: [inboxRow()],
    workspace: { tasks: [{ id: 'existing-task', title: 'Existing project work' }], sources: [] },
  });
  const reading = buttons(c.get('work-list'))[0].onclick();
  c.requests.at(-1).respond(remote());
  await reading;
  c.get('team-associate').onclick();
  assert.equal(c.get('team-action-dialog').hidden, false);
  assert.equal(c.get('team-action-association').hidden, false);
  assert.equal(c.get('team-action-connection').hidden, true);
  assert.equal(c.get('team-action-context').textContent, requirement.title);
  fill(c, 'local-task', 'existing-task');
  c.get('team-action-close').onclick();
  assert.equal(c.get('team-action-dialog').hidden, true);
  assert.equal(c.get('local-task').value, 'existing-task');
  c.get('team-associate').onclick();
  assert.equal(c.get('local-task').value, 'existing-task');
  assert.ok(c.requests.every((item) => item.method === 'GET'));
  const preparing = c.get('association-form').onsubmit();
  const request = c.requests.at(-1);
  assert.equal(request.path, '/api/team/links/preview');
  assert.equal(request.body.requirementId, requirement.id);
  assert.equal(request.body.taskId, 'existing-task');
  request.respond({
    input: request.body,
    digest,
    task: { title: 'Existing project work' },
    record: {},
    executed: false,
  });
  await preparing;
  assert.equal(c.get('preview-panel').hidden, false);
  assert.equal(c.get('save-confirm').checked, false);
  assert.equal(c.get('save-reviewed').disabled, true);
  assert.equal(c.requests.filter((item) => item.method === 'POST').length, 1);
});

test('a linked task keeps the team inbox visible and a result preview stays a separate explicit save', async () => {
  const c = client({ trackDrafts: true });
  await boot(c, { workRows: [inboxRow()], events: collaborationEvents() });
  assert.equal(c.get('work-section').hidden, false);
  assert.equal(c.get('work-list').children[0].getAttribute('aria-current'), 'true');
  c.get('team-share').onclick();
  assert.equal(c.get('team-action-publication').hidden, false);
  await candidatePreview(c);
  assert.equal(c.get('team-action-dialog').hidden, false);
  assert.equal(c.get('team-action-context').textContent, requirement.title);
  assert.equal(c.get('preview-panel').hidden, false);
  assert.equal(c.get('save-reviewed').disabled, true);
  assert.equal(c.requests.filter((item) => item.method === 'POST').length, 1);
  c.get('team-action-close').onclick();
  assert.equal(c.get('publication-summary').value, 'Review this exact result');
  c.get('team-share').onclick();
  assert.equal(c.get('publication-summary').value, 'Review this exact result');
  assert.equal(c.get('preview-panel').hidden, true);
  assert.equal(c.get('save-reviewed').disabled, true);
  assert.equal(c.requests.filter((item) => item.method === 'POST').length, 1);
});

test('switching an exact local association clears the previous team inbox and result panels before reading another team', async () => {
  const secondMember = { ...member, id: 'second-member', name: 'Second member' };
  const secondConnection = {
    ...connection,
    id: uuid(220),
    name: 'Second team',
    identity: { workspace: { id: uuid(221), name: 'Second team' }, member: secondMember },
  };
  const secondRequirement = { ...requirement, id: 'second-work', title: 'Second team work' };
  const secondLink = {
    ...savedLink,
    id: uuid(222),
    connectionId: secondConnection.id,
    requirementId: secondRequirement.id,
    remote: { requirement: secondRequirement },
  };
  const c = client({ hash: '#link=' + savedLink.id });
  await boot(c, {
    savedConnections: [connection, secondConnection],
    links: [savedLink, secondLink],
    workRows: [inboxRow()],
    events: collaborationEvents(),
  });
  assert.match(c.get('team-results-list').textContent, /A readable result/);
  const reading = c.run('selectLink(' + JSON.stringify(secondLink.id) + ')');
  assert.doesNotMatch(c.get('work-list').textContent, /Shared delivery/);
  assert.equal(c.get('team-results-list').textContent, '');
  assert.equal(c.get('team-feedback-list').textContent, '');
  assert.equal(c.get('team-selected-header').hidden, true);
  const next = remote();
  next.requirement = secondRequirement;
  next.connectionId = secondConnection.id;
  next.identity = secondConnection.identity;
  next.responsibility.responsibility.owner = secondMember;
  unresponded(c, 'updates?linkId=' + secondLink.id).respond(next);
  unresponded(c, 'candidates').respond({
    candidates: { records: [] },
    publications: { records: [] },
    capabilities,
  });
  await tick();
  unresponded(c, 'feedback').respond({ records: [], capabilities });
  await reading;
  unresponded(c, 'work?connectionId=' + secondConnection.id).respond({
    records: [inboxRow(secondRequirement, secondMember)],
    nextCursor: null,
    capabilities,
  });
  await tick();
  assert.equal(c.get('team-selected-title').textContent, secondRequirement.title);
  assert.match(c.get('team-selected-meta').textContent, /Second member/);
  assert.doesNotMatch(c.get('work-list').textContent, /Shared delivery/);
  assert.ok(c.requests.every((item) => item.method === 'GET'));
});

test('the team action panel keeps an unknown publication identity available without repeating the save', async () => {
  const c = client();
  await boot(c);
  c.get('team-share').onclick();
  await candidatePreview(c);
  c.get('save-confirm').checked = true;
  c.get('save-confirm').onchange();
  const saving = c.get('save-reviewed').onclick(),
    original = c.requests.at(-1);
  assert.equal(original.path, c.base + '/api/team/candidates');
  original.reject(Error('Publication response lost'));
  await saving;
  assert.equal(c.get('team-action-pending').hidden, false);
  assert.equal(c.get('journey-panel').hidden, false);
  assert.match(c.get('journey-title').textContent, /Confirm the previous save first/);
  assert.match(c.get('team-action-status').textContent, /unknown|lost|original/i);
  const posts = c.requests.filter((item) => item.method === 'POST').length;
  const checking = c.get('team-action-pending').onclick();
  const check = c.requests.at(-1);
  assert.equal(check.method, 'GET');
  assert.equal(check.path, c.base + '/api/team/candidates/' + original.body.input.requestId);
  check.respond({ error: 'Not observed' }, 404);
  await checking;
  assert.equal(c.requests.filter((item) => item.method === 'POST').length, posts);
  assert.equal(c.get('save-reviewed').disabled, true);
});
test('choosing a team identity focuses the visible selector without opening a modal around it', async () => {
  const other = { ...connection, id: uuid(230), name: 'Another team' };
  const c = client({ pathname: '/team' });
  await boot(c, {
    savedConnections: [connection, other],
    links: [],
    taskId: null,
    skipRemote: true,
  });
  assert.equal(c.get('team-action-dialog').hidden, true);
  assert.match(c.get('journey-title').textContent, /Choose your team identity/);
  buttons(c.get('journey-actions'))[0].onclick();
  assert.equal(c.get('connection-select').focused, true);
  assert.equal(c.get('team-action-dialog').hidden, true);
  assert.equal(c.requests.length, 2);
});
test('an empty or unselected team connection hides unavailable inbox tools and keeps a real localized empty state', async () => {
  for (const locale of ['en', 'zh-CN'])
    for (const savedConnections of [
      [],
      [connection, { ...connection, id: uuid(240), name: 'Another member' }],
    ]) {
      const c = client({ pathname: '/team', locale });
      assert.equal(c.get('team-work-search-field').hidden, true);
      assert.equal(c.get('team-work-filters').hidden, true);
      assert.equal(c.get('work-more').hidden, true);
      for (const filter of ['all', 'mine', 'review', 'feedback']) {
        assert.ok(c.get('work-' + filter).textContent.trim());
        assert.equal(c.get('work-' + filter).disabled, true);
      }
      await boot(c, { savedConnections, links: [], taskId: null, skipRemote: true });
      assert.equal(c.get('team-work-search-field').hidden, true);
      assert.equal(c.get('team-work-filters').hidden, true);
      assert.equal(c.get('work-more').hidden, true);
      assert.equal(c.get('work-count-note').textContent, '');
      assert.match(
        c.get('work-list').textContent,
        locale === 'en' ? /Choose your team/ : /选择你的团队/,
      );
      if (savedConnections.length)
        assert.match(
          c.get('work-list').textContent,
          locale === 'en' ? /Choose a member connection above/ : /先选择上方成员连接/,
        );
      else
        assert.match(
          c.get('work-list').textContent,
          locale === 'en' ? /Connect your team/ : /接入团队后/,
        );
      assert.equal(c.requests.length, 2);
      assert.ok(c.requests.every((request) => request.method === 'GET'));
    }
});

test('choosing a team reveals named inbox filters and pagination appears only for a real next cursor', async () => {
  const c = client({ pathname: '/team' });
  await boot(c, {
    savedConnections: [connection, { ...connection, id: uuid(241) }],
    links: [],
    taskId: null,
    skipRemote: true,
  });
  c.get('connection-select').value = connection.id;
  c.get('connection-select').onchange();
  unresponded(c, 'work?connectionId=' + connection.id).respond({
    records: [inboxRow(requirement, member, { pendingCandidateCount: 1, openFeedbackCount: 1 })],
    nextCursor: 'page-2',
    capabilities,
  });
  await tick();
  assert.equal(c.get('team-work-search-field').hidden, false);
  assert.equal(c.get('team-work-filters').hidden, false);
  for (const [filter, label] of [
    ['all', 'All'],
    ['mine', 'Mine'],
    ['review', 'To review'],
    ['feedback', 'Feedback'],
  ]) {
    assert.match(c.get('work-' + filter).textContent, new RegExp(label));
    assert.equal(c.get('work-' + filter).disabled, false);
  }
  assert.equal(c.get('work-more').hidden, false);
  assert.equal(c.get('work-more').disabled, false);
  c.get('work-more').onclick();
  unresponded(c, 'work?connectionId=' + connection.id + '&cursor=page-2').respond({
    records: [],
    nextCursor: null,
    capabilities,
  });
  await tick();
  assert.equal(c.get('work-more').hidden, true);
  assert.match(c.get('work-list').textContent, /Shared delivery/);
  const count = c.requests.length;
  c.get('connection-select').value = '';
  c.get('connection-select').onchange();
  assert.equal(c.get('team-work-filters').hidden, true);
  assert.equal(c.get('team-work-search-field').hidden, true);
  assert.equal(c.get('work-more').hidden, true);
  assert.doesNotMatch(c.get('work-list').textContent, /Shared delivery/);
  assert.equal(c.requests.length, count);
});
test('ordinary shared browsing yields to real results while unavailable reads and restricted local actions keep their guidance', async () => {
  const c = client({ pathname: '/team' });
  await boot(c, { taskId: null, links: [], workRows: [inboxRow()] });
  const reading = buttons(c.get('work-list'))[0].onclick();
  c.requests.at(-1).respond(remote(collaborationEvents()));
  await reading;
  assert.equal(c.get('journey-panel').hidden, true);
  assert.equal(c.get('journey-actions').children.length, 0);
  assert.equal(c.get('team-associate').hidden, false);
  assert.equal(c.get('team-view-panel-results').hidden, false);
  assert.match(c.get('team-results-list').textContent, /A readable result/);
  const rereading = c.run('selectRemote(' + JSON.stringify(requirement.id) + ', false)');
  assert.equal(c.get('journey-panel').hidden, false);
  assert.match(c.get('journey-title').textContent, /Reading the selected work/);
  c.requests.at(-1).reject(Error('Shared work cannot be read'));
  await rereading;
  assert.equal(c.get('journey-panel').hidden, false);
  assert.match(c.get('journey-title').textContent, /Read this work again/);
  assert.match(c.get('journey-description').textContent, /inputs are kept/);
  assert.ok(c.requests.every((request) => request.method === 'GET'));

  const restricted = client({ pathname: '/team' });
  await boot(restricted, {
    taskId: null,
    links: [],
    workRows: [inboxRow()],
    caps: { ...capabilities, allowTaskWrites: false },
  });
  const selected = buttons(restricted.get('work-list'))[0].onclick();
  restricted.requests.at(-1).respond(remote(collaborationEvents()));
  await selected;
  assert.equal(restricted.get('journey-panel').hidden, false);
  assert.match(
    restricted.get('journey-scope').textContent,
    /local association changes are disabled/,
  );
  assert.equal(restricted.get('team-associate').disabled, true);
  assert.equal(restricted.get('team-view-panel-results').hidden, false);
  assert.ok(restricted.requests.every((request) => request.method === 'GET'));
});
