import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';
import {
  workItemsScript,
  workItemsHtml,
  workItemsRecoveryHtml,
  workItemContextScript,
} from '../dist/review-work-items-ui.js';

// Original controlled fixtures test intent and recovery, not real-team gains.
const tick = () => new Promise(setImmediate);
const clone = (value) => JSON.parse(JSON.stringify(value));
const base = '/tasks/change';
const sha = (letter) => letter.repeat(64);
function item(id = 'service', dependencies = []) {
  return {
    taskId: 'change',
    workItem: id,
    item: {
      id,
      title: id === 'service' ? 'Interface output' : 'Web consumer',
      outcome: 'An explicitly scoped fixture output',
      sources: [id === 'service' ? 'api' : 'web'],
      dependsOn: dependencies,
    },
    selection: { id, declarationDigest: sha(id === 'service' ? 'a' : 'b') },
    basisDigest: sha('c'),
    head: null,
    latestSequence: 0,
    latest: null,
    history: { records: [], issues: [], truncated: false },
    current: { applicability: 'current', reasons: [], changes: [] },
    readiness: {
      state: dependencies.length ? 'waiting' : 'available',
      blockedDependencies: dependencies,
      reasons: [],
    },
  };
}
function listing(items = [item(), item('web', ['service'])]) {
  return {
    task: { id: 'change', scenarios: [] },
    configDigest: sha('d'),
    contractDigest: sha('e'),
    sources: [{ id: 'api' }, { id: 'web' }],
    items,
    issues: [],
    allowTaskWrites: true,
    hostWork: { records: [], issues: [], truncated: false },
  };
}
function saved(input, id = 'service') {
  return {
    id: input.id,
    record: { taskId: 'change', workItem: id, input: clone(input) },
    sha256: sha('f'),
  };
}
function client({
  storage = new Map(),
  routeBase = base,
  storageFails = false,
  storageClearFails = false,
  refreshError = null,
  locale = 'en',
} = {}) {
  let activeElement = null;
  const nodes = new Map(),
    requests = [],
    refreshes = [],
    messages = [],
    navigations = [];
  class Element {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.value = '';
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.open = false;
      this._text = '';
      this.parentElement = null;
      this.dataset = {};
      this.attributes = new Map();
      this.classList = { toggle() {} };
    }
    append(...values) {
      for (const value of values) {
        const child =
          typeof value === 'string'
            ? Object.assign(new Element('#text'), { textContent: value })
            : value;
        child.remove?.();
        child.parentElement = this;
        this.children.push(child);
      }
    }
    remove() {
      if (this.parentElement)
        this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
      this.parentElement = null;
    }
    replaceChildren(...values) {
      for (const child of this.children) child.parentElement = null;
      this.children = [];
      this._text = '';
      this.append(...values);
    }
    get textContent() {
      return this._text + this.children.map((child) => child.textContent).join('');
    }
    set textContent(value) {
      this.replaceChildren();
      this._text = String(value);
    }
    set innerHTML(_) {
      throw Error('Use literal user text');
    }
    querySelectorAll(selector) {
      return this.children.flatMap((child) => [
        ...(child.tagName === selector.toUpperCase() ? [child] : []),
        ...child.querySelectorAll(selector),
      ]);
    }
    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }
    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    }
    focus() {
      this.focused = true;
      activeElement = this;
    }
    scrollIntoView() {}
  }
  for (const match of (workItemsHtml('en') + workItemsRecoveryHtml()).matchAll(
    /<([a-z][a-z0-9-]*)\b[^>]*\bid="([^"]+)"[^>]*>/gi,
  )) {
    const el = new Element(match[1]);
    el.id = match[2];
    el.hidden = /\bhidden(?:\s|>|=)/.test(match[0]);
    nodes.set(el.id, el);
  }
  nodes.set('home-queue', new Element());
  nodes.set('product-overview', new Element());
  const find = (id) => {
    if (nodes.has(id)) return nodes.get(id);
    const visit = (el) => (el.id === id ? el : el.children.map(visit).find(Boolean));
    return [...nodes.values()].map(visit).find(Boolean);
  };
  const context = vm.createContext({
    refresh: async () => {
      refreshes.push('read-only');
      if (refreshError) throw Error(refreshError);
    },
    message: (text, error) => messages.push({ text, error }),
    apiBase: routeBase,
    token: 'fixture',
    current: { task: { id: 'change' } },
    say: (en, cn) => (locale === 'zh-CN' ? cn : en),
    $: find,
    URLSearchParams,
    crypto: { randomUUID },
    location: { assign: (url) => navigations.push(url) },
    window: {
      confirm: () => true,
      clinxDraft: { reset() {}, confirmReplaceAsync: async () => true },
    },
    document: {
      createElement: (tag) => new Element(tag),
      get activeElement() {
        return activeElement;
      },
    },
    sessionStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => {
        if (storageFails) throw Error('Unavailable');
        storage.set(key, value);
      },
      removeItem: (key) => {
        if (storageClearFails) throw Error('Cannot clear');
        return storage.delete(key);
      },
    },
    api: (path, options = {}) =>
      new Promise((resolve, reject) =>
        requests.push({
          path,
          method: options.method || 'GET',
          input: options.body ? JSON.parse(options.body) : undefined,
          respond: (value) => resolve(clone(value)),
          reject: (status, message = 'Unavailable') =>
            reject(Object.assign(Error(message), { status })),
        }),
      ),
  });
  vm.runInContext(workItemsScript, context);
  return {
    get: find,
    refreshes,
    messages,
    navigations,
    requests,
    storage,
    run: (source) => vm.runInContext(source, context),
    draft: () => clone(vm.runInContext('workItemsDraft', context)),
    async boot(data = listing(), writable = true, adoption = emptyAdoption()) {
      vm.runInContext(
        `workItemsAccess({capabilities:{workItems:true,taskWrites:${writable}}})`,
        context,
      );
      requests.at(-1).respond({ ...data, allowTaskWrites: writable });
      await tick();
      requests
        .findLast((request) => request.path === '/api/work-items/proposals/adoption')
        ?.respond(adoption);
      await tick();
    },
    set(id, value) {
      find(id).value = value;
      find(id).oninput?.();
    },
  };
}
async function progress(c, row = item()) {
  const starting = c.run(`wiBegin('progress','${row.item.id}')`);
  c.requests.at(-1).respond(row);
  await starting;
  c.set('work-item-actor', 'Fixture recorder');
  c.set('work-item-summary', 'Prepared the declared output');
  c.set('work-item-next', 'Inspect the output before proceeding');
}

const proposalOperation = '11111111-1111-4111-8111-111111111111';
function proposalRead(overrides = {}) {
  return {
    proposal: {
      version: 1,
      kind: 'clinx-work-items',
      taskId: 'change',
      basisDigest: sha('1'),
      summary: 'Prepare a consumer-facing fixture output',
      questions: ['Confirm the intended API consumer'],
      workItems: [clone(item().item)],
    },
    origin: { kind: 'native', operation: proposalOperation, outputDigest: sha('2') },
    current: true,
    issue: null,
    configDigest: sha('d'),
    contractDigest: sha('e'),
    existing: [],
    sources: [{ id: 'api' }, { id: 'web' }],
    scenarios: [],
    changes: { added: ['service'], removed: [], changed: [] },
    proposalDigest: sha('3'),
    ...overrides,
  };
}
const adoptionReference = {
  revision: '2026-10-18T00-00-00-000Z-' + proposalOperation,
  digest: sha('5'),
};
function emptyAdoption() {
  return { taskId: 'change', reference: null, adoption: null, declarationMatch: null, issues: [] };
}
function adoptedProposal({
  read = proposalRead(),
  workItems = read.proposal.workItems,
  declarationMatch = 'matches',
  reference = adoptionReference,
  rawReply = 'Original literal AI reply <retained>',
} = {}) {
  return {
    taskId: 'change',
    reference: clone(reference),
    adoption: {
      version: 1,
      kind: 'clinx-work-item-adoption',
      taskId: 'change',
      proposal: clone(read.proposal),
      rawReply,
      origin: clone(read.origin),
      adoptedWorkItems: clone(workItems),
      reason: 'Adopt the reviewed split',
      proposalDigest: read.proposalDigest,
      previewDigest: sha('4'),
    },
    declarationMatch,
    issues: [],
  };
}
function declarationsWithAdoption(data = listing([item()]), reference = adoptionReference) {
  const current = clone(data);
  current.task.workItemAdoption = clone(reference);
  return current;
}
async function readProposal(c, data = proposalRead(), source = { operation: proposalOperation }) {
  const reading = c.run(`wipRead(${JSON.stringify(source)})`);
  c.requests.at(-1).respond(data);
  await reading;
}
async function previewProposalSave(c) {
  const saving = c.run('wipSave()');
  const preview = c.requests.at(-1);
  assert.match(preview.path, /proposals\/preview$/);
  preview.respond({
    input: preview.input,
    workItems: preview.input.workItems,
    proposalDigest: sha('3'),
    previewDigest: sha('4'),
    changes: { added: ['service'], removed: [], changed: [] },
  });
  await tick();
  return { saving, post: c.requests.at(-1) };
}

test('the task retains the selected adopted suggestion and historical questions without taking over work-item actions', async () => {
  const c = client();
  const adopted = adoptedProposal();
  await c.boot(declarationsWithAdoption(), false, adopted);
  assert.equal(c.get('work-item-adoption').hidden, false);
  assert.equal(c.get('work-item-adoption').open, false);
  assert.match(c.get('work-item-adoption-heading').textContent, /Questions raised then: 1/);
  assert.equal(
    c.get('work-item-adoption-questions').children[0].textContent,
    adopted.adoption.proposal.questions[0],
  );
  assert.equal(c.get('work-item-adoption-continue').href, base + '/work');
  assert.equal(c.get('work-item-adoption-continue').hidden, false);
  assert.equal(
    c.get('work-item-adoption-native').href,
    base + '/agent#operation=' + proposalOperation,
  );
  assert.equal(c.get('work-item-adoption-raw').textContent, adopted.adoption.rawReply);
  assert.equal(c.get('work-item-primary-service').textContent, 'Prepare AI work');
  assert.equal(c.requests.filter((request) => request.method === 'POST').length, 0);
  assert.match(workItemsHtml('en'), /No later conclusions are recorded here/);
  assert.match(workItemsHtml('zh-CN'), /此处没有记录后续结论/);
});

test('adopted changes retain exact proposed and reviewed outputs, pasted origin and current-list drift', async () => {
  const c = client();
  const read = proposalRead({ origin: { kind: 'pasted' } });
  const edited = clone(read.proposal.workItems[0]);
  edited.title = 'Reviewed <literal> title';
  edited.outcome = 'Explicitly reviewed output';
  const adopted = adoptedProposal({
    read,
    workItems: [edited, item('web').item],
    declarationMatch: 'changed',
    rawReply: '<script>literal original reply</script>',
  });
  await c.boot(listing(), true, adopted);
  assert.match(c.get('work-item-adoption-basis').textContent, /has changed since this adoption/);
  assert.match(
    c.get('work-item-adoption-change-summary').textContent,
    /1 edited · 1 kept or added · 0 not adopted/,
  );
  assert.equal(c.get('work-item-adoption-comparison').children.length, 2);
  assert.match(c.get('work-item-adoption-comparison').textContent, /Reviewed <literal> title/);
  assert.match(c.get('work-item-adoption-comparison').textContent, /Explicitly reviewed output/);
  assert.match(
    c.get('work-item-adoption-comparison').textContent,
    /An explicitly scoped fixture output/,
  );
  assert.equal(c.get('work-item-adoption-raw').textContent, adopted.adoption.rawReply);
  assert.equal(c.get('work-item-adoption-native').hidden, true);
  assert.match(
    c.get('work-item-adoption-origin').textContent,
    /author and execution are not verified/,
  );
  assert.equal(c.get('work-item-adoption-continue').href, base + '/work');
});

test('no pointer or no historical questions creates no additional continuation action', async () => {
  const absent = client();
  await absent.boot();
  assert.equal(absent.get('work-item-adoption').hidden, true);
  const empty = proposalRead();
  empty.proposal.questions = [];
  const c = client();
  await c.boot(declarationsWithAdoption(), true, adoptedProposal({ read: empty }));
  assert.equal(c.get('work-item-adoption').hidden, false);
  assert.equal(c.get('work-item-adoption-question-block').hidden, true);
  assert.equal(c.get('work-item-adoption-continue').hidden, true);
  assert.equal(c.requests.filter((request) => request.path.includes('?')).length, 0);
});

test('a retained adoption pointer with an unreadable archive remains an explicit gap and can be reread', async () => {
  const c = client();
  await c.boot(declarationsWithAdoption(), true, {
    ...emptyAdoption(),
    reference: adoptionReference,
    issues: [{ path: 'revisions/original.json', error: 'Archive unavailable' }],
  });
  assert.equal(c.get('work-item-adoption').hidden, false);
  assert.equal(c.get('work-item-adoption-content').hidden, true);
  assert.match(c.get('work-item-adoption-message').textContent, /Archive unavailable/);
  const reread = c.get('work-item-adoption-refresh').onclick();
  c.requests.at(-1).respond(adoptedProposal());
  await reread;
  assert.equal(c.get('work-item-adoption-content').hidden, false);
  assert.equal(c.requests.filter((request) => request.method === 'POST').length, 0);
  const invalid = c.get('work-item-adoption-refresh').onclick();
  c.requests.at(-1).respond({ ...adoptedProposal(), taskId: 'another-task' });
  await invalid;
  assert.equal(c.get('work-item-adoption-content').hidden, true);
  assert.match(c.get('work-item-adoption-heading').textContent, /could not check/);
});

test('proposal candidate reading never chooses the latest request or applies a declaration', async () => {
  const c = client();
  await c.boot();
  const reading = c.run('wipCandidates()');
  c.requests.at(-1).respond({
    taskId: 'change',
    candidates: [
      { operation: proposalOperation, createdAt: '2026-01-01T00:00:00Z', state: 'completed' },
    ],
    issues: [],
    truncated: false,
  });
  await reading;
  assert.equal(c.run('workItemProposalDraft'), null);
  assert.equal(c.requests.length, 3);
  assert.equal(c.get('work-item-proposal-candidates').querySelectorAll('button').length, 1);
  assert.match(c.get('work-item-proposal-message').textContent, /Choose the request/);
  assert.equal(c.get('work-item-proposal-entry').open, false);
});

test('a successful proposal read collapses long input and analysis while showing work as read-only cards', async () => {
  const c = client();
  await c.boot();
  const data = proposalRead();
  data.origin = { kind: 'pasted' };
  data.proposal.summary = 'Long literal analysis. '.repeat(25);
  data.proposal.questions = Array.from(
    { length: 6 },
    (_, n) => `Unresolved question ${n + 1}: ` + 'retained detail '.repeat(20),
  );
  const text = 'Original AI response <literal> including the proposal';
  c.get('work-item-proposal-paste').value = text;
  c.get('work-item-proposal-paste-section').open = true;
  c.get('work-item-proposal-analysis').open = true;
  c.get('work-item-proposal-question-block').open = true;
  await readProposal(c, data, { text });
  assert.equal(c.get('work-item-proposal-paste-section').open, false);
  assert.equal(c.get('work-item-proposal-analysis').open, false);
  assert.equal(c.get('work-item-proposal-question-block').open, false);
  assert.match(c.get('work-item-proposal-question-count').textContent, /6 unresolved here/);
  assert.equal(c.get('work-item-proposal-summary').textContent, data.proposal.summary);
  assert.equal(c.get('work-item-proposal-questions').children.length, 6);
  assert.equal(c.get('work-item-proposal-edit').hidden, false);
  assert.equal(c.get('work-item-proposal-items').children.length, 1);
  assert.equal(c.get('work-item-proposal-raw').textContent, text);
  assert.equal(c.get('work-item-proposal-paste').value, text);
  assert.equal((workItemsHtml('en').match(/id="work-item-proposal-save"/g) || []).length, 1);
  assert.match(workItemsHtml('en'), /Adoption retains the reviewed split and original suggestion/);
  assert.match(workItemsHtml('zh-CN'), /采用会保留审阅后的工作拆分和原建议，此处没有记录后续结论/);
});

test('proposal cards need no manual fields to review and can be adopted without opening an editor', async () => {
  const c = client();
  await c.boot();
  const data = proposalRead();
  data.proposal.workItems.push(item('web', ['service']).item);
  await readProposal(c, data);
  const cards = c.get('work-item-proposal-items').children;
  assert.equal(cards.length, 2);
  for (const card of cards) {
    assert.equal(card.querySelectorAll('input').length, 0);
    assert.equal(card.querySelectorAll('textarea').length, 0);
    assert.equal(card.querySelectorAll('button').length, 1);
    assert.equal(card.querySelectorAll('button')[0].textContent, 'Adjust this item');
    assert.doesNotMatch(card.textContent, /Remove this item/);
  }
  assert.match(cards[0].textContent, /Interface output/);
  assert.match(cards[0].textContent, /An explicitly scoped fixture output/);
  assert.match(cards[0].textContent, /Projects: api/);
  assert.match(cards[1].textContent, /Needs these outputs first: Interface output/);
  assert.equal(c.get('work-item-proposal-save').disabled, false);
  const before = c.requests.length;
  const { saving, post } = await previewProposalSave(c);
  assert.equal(c.requests.length, before + 2);
  assert.deepEqual(post.input.workItems, data.proposal.workItems);
  assert.deepEqual(post.input.source, { operation: proposalOperation });
  post.reject(409, 'Fixture holds the adoption for inspection');
  await saving;
});

test('explicit proposal adjustment is local, collapse keeps edits and read view follows changed titles and dependencies', async () => {
  const c = client();
  await c.boot();
  const data = proposalRead();
  data.proposal.workItems.push(item('web', ['service']).item);
  await readProposal(c, data);
  const cards = c.get('work-item-proposal-items').children;
  const before = c.requests.length;
  const adjust = cards[0].querySelectorAll('button')[0];
  adjust.onclick();
  const title = cards[0].querySelectorAll('input')[0];
  title.value = 'Contract reviewed';
  title.oninput();
  assert.equal(adjust.textContent, 'Done adjusting');
  assert.equal(c.get('work-item-proposal-editor-service').hidden, false);
  adjust.onclick();
  assert.equal(c.get('work-item-proposal-editor-service').hidden, true);
  assert.equal(adjust.textContent, 'Adjust this item');
  assert.equal(adjust.getAttribute('aria-expanded'), 'false');
  assert.match(cards[1].textContent, /Needs these outputs first: Contract reviewed/);
  assert.equal(c.requests.length, before);
  assert.equal(c.run('workItemProposalDraft.workItems[0].title'), 'Contract reviewed');
  assert.equal(
    JSON.parse(c.storage.get('clinx-work-item-proposal:' + base + ':fixture')).workItems[0].title,
    'Contract reviewed',
  );
  adjust.onclick();
  assert.equal(cards[0].querySelectorAll('input')[0].value, 'Contract reviewed');
  cards[1].querySelectorAll('button')[0].onclick();
  const summaries = cards[1].querySelectorAll('summary');
  assert.match(summaries[0].textContent, /Projects: web/);
  assert.match(summaries[1].textContent, /Needs these outputs first: Contract reviewed/);
  const dependency = cards[1].querySelectorAll('details')[1].querySelectorAll('input')[0];
  dependency.checked = false;
  dependency.onchange();
  assert.match(summaries[1].textContent, /No prerequisites/);
  cards[1].querySelectorAll('button')[0].onclick();
  assert.match(cards[1].textContent, /Needs these outputs first: No prerequisites/);
  assert.deepEqual(clone(c.run('workItemProposalDraft.workItems[1].dependsOn')), []);
  const { saving, post } = await previewProposalSave(c);
  assert.equal(post.input.workItems[0].title, 'Contract reviewed');
  assert.deepEqual(post.input.workItems[1].dependsOn, []);
  post.reject(409, 'Fixture holds the adoption for inspection');
  await saving;
});

test('proposal validation locates missing projects and dependencies, expands only the affected item and permits correction', async () => {
  const c = client();
  await c.boot();
  const data = proposalRead();
  const broken = item('web', ['missing-output']).item;
  broken.sources = ['missing-project'];
  data.proposal.workItems.push(broken);
  await readProposal(c, data);
  assert.match(
    c.get('work-item-proposal-issue-web').textContent,
    /Unavailable project: missing-project/,
  );
  assert.match(
    c.get('work-item-proposal-issue-web').textContent,
    /Missing prerequisite: missing-output/,
  );
  const before = c.requests.length;
  await c.run('wipSave()');
  assert.equal(c.requests.length, before);
  assert.equal(c.get('work-item-proposal-editor-service').hidden, true);
  assert.equal(c.get('work-item-proposal-editor-web').hidden, false);
  const details = c.get('work-item-proposal-editor-web').querySelectorAll('details');
  const sourceChoices = details[0].querySelectorAll('input');
  const missingSource = sourceChoices.find((input) => input.value === 'missing-project');
  missingSource.checked = false;
  missingSource.onchange();
  const web = sourceChoices.find((input) => input.value === 'web');
  web.checked = true;
  web.onchange();
  const missingDependency = details[1]
    .querySelectorAll('input')
    .find((input) => input.value === 'missing-output');
  missingDependency.checked = false;
  missingDependency.onchange();
  assert.equal(c.get('work-item-proposal-issue-web').hidden, true);
  assert.equal(c.run('wipValidate()'), true);
  assert.equal(c.requests.length, before);
});

test('proposal dependency cycles identify and expand each cycle member without requiring unrelated edits', async () => {
  const c = client();
  await c.boot();
  const data = proposalRead();
  data.proposal.workItems[0].dependsOn = ['web'];
  data.proposal.workItems.push(item('web', ['service']).item, item('client').item);
  await readProposal(c, data);
  const before = c.requests.length;
  await c.run('wipSave()');
  assert.equal(c.requests.length, before);
  for (const id of ['service', 'web']) {
    assert.match(c.get('work-item-proposal-issue-' + id).textContent, /Dependency cycle:/);
    assert.equal(c.get('work-item-proposal-editor-' + id).hidden, false);
  }
  assert.equal(c.get('work-item-proposal-editor-client').hidden, true);
  assert.equal(c.get('work-item-proposal-issue-client').hidden, true);
  const dependency = c
    .get('work-item-proposal-editor-service')
    .querySelectorAll('details')[1]
    .querySelectorAll('input')
    .find((input) => input.value === 'web');
  dependency.checked = false;
  dependency.onchange();
  assert.equal(c.run('wipValidate()'), true);
  assert.equal(c.get('work-item-proposal-issue-service').hidden, true);
  assert.equal(c.get('work-item-proposal-issue-web').hidden, true);
});

test('unreadable proposal drafts cannot be overwritten by manual or candidate reads before explicit removal', async () => {
  const key = 'clinx-work-item-proposal:' + base + ':fixture';
  const storage = new Map([[key, 'original-unreadable-copy']]);
  const c = client({ storage });
  await c.boot();
  assert.equal(c.get('work-item-proposal-paste-read').disabled, true);
  const reading = c.run('wipCandidates()');
  c.requests.at(-1).respond({
    taskId: 'change',
    candidates: [
      { operation: proposalOperation, createdAt: '2026-01-01T00:00:00Z', state: 'completed' },
    ],
    issues: [],
    truncated: false,
  });
  await reading;
  assert.equal(c.get('work-item-proposal-candidates').querySelectorAll('button')[0].disabled, true);
  const count = c.requests.length;
  await c.run(`wipRead({operation:'${proposalOperation}'})`);
  await c.run("wipRead({text:'Another complete AI response'})");
  assert.equal(c.requests.length, count);
  assert.equal(storage.get(key), 'original-unreadable-copy');
  assert.equal(c.run('workItemProposalDraft'), null);
  c.get('work-item-proposal-clear').onclick();
  assert.equal(storage.has(key), false);
  await readProposal(c);
  assert.equal(c.run('workItemProposalDraft.source.operation'), proposalOperation);
});

test('an exact proposal deep link waits for capability and reads only its selected operation', async () => {
  const c = client();
  c.run(
    `workItemProposalNavigate(new URLSearchParams('work-item-proposal&proposalOperation=${proposalOperation}'))`,
  );
  assert.equal(c.requests.length, 0);
  await c.boot();
  assert.match(c.requests.at(-1).path, /proposals\/read$/);
  assert.deepEqual(c.requests.at(-1).input, { operation: proposalOperation });
  c.requests.at(-1).respond(proposalRead());
  await tick();
  assert.equal(c.get('work-item-proposal').open, true);
  assert.equal(c.requests.filter((r) => r.path.endsWith('/save')).length, 0);
});

test('proposal reading preserves omitted existing items and requires an explicit removal', async () => {
  const c = client();
  await c.boot();
  await readProposal(c, proposalRead({ existing: [item('web').item] }));
  assert.deepEqual(clone(c.run('workItemProposalDraft.workItems.map(item=>item.id)')), [
    'service',
    'web',
  ]);
  assert.match(c.get('work-item-proposal-change-summary').textContent, /0 removed/);
  assert.match(
    c.get('work-item-proposal-kept').textContent,
    /omitted by AI has been kept: Web consumer/,
  );
  const raw = JSON.parse(c.get('work-item-proposal-raw').textContent);
  assert.deepEqual(
    raw.proposal.workItems.map((item) => item.id),
    ['service'],
  );
  const card = c.get('work-item-proposal-items').children[1];
  assert.equal(card.querySelectorAll('button').length, 1);
  card.querySelectorAll('button')[0].onclick();
  card
    .querySelectorAll('button')
    .find((button) => button.textContent === 'Remove this item')
    .onclick();
  assert.deepEqual(clone(c.run('workItemProposalDraft.workItems.map(item=>item.id)')), ['service']);
  assert.match(c.get('work-item-proposal-removed').textContent, /Web consumer/);
  assert.equal(c.requests.filter((r) => r.path.endsWith('/save')).length, 0);
});

test('a proposal deep link with an existing draft or corrupt draft does not recurse or replace it', async () => {
  const c = client();
  await c.boot();
  await readProposal(c);
  const prior = clone(c.run('workItemProposalDraft'));
  const count = c.requests.length;
  c.run(
    `workItemProposalNavigate(new URLSearchParams('work-item-proposal&proposalOperation=${randomUUID()}'))`,
  );
  assert.deepEqual(clone(c.run('workItemProposalDraft')), prior);
  assert.equal(c.requests.length, count);
  assert.equal(c.get('work-item-proposal-requested').hidden, false);
  c.run('workItemProposalDraft=null;workItemProposalCorrupt=true');
  c.run(
    `workItemProposalNavigate(new URLSearchParams('work-item-proposal&proposalOperation=${proposalOperation}'))`,
  );
  assert.equal(c.requests.length, count);
  assert.equal(c.get('work-item-proposal-requested').hidden, false);
});

test('stale proposals remain editable but cannot be saved or silently rebased', async () => {
  const c = client();
  await c.boot();
  await readProposal(c, proposalRead({ current: false, issue: 'Raw basis changed' }));
  assert.equal(c.get('work-item-proposal-save').disabled, true);
  assert.equal(c.get('work-item-proposal-fields').disabled, false);
  c.get('work-item-proposal-items').children[0].querySelectorAll('button')[0].onclick();
  const title = c.get('work-item-proposal-items').children[0].querySelectorAll('input')[0];
  title.value = 'Retained local edit';
  title.oninput();
  const before = c.requests.length;
  await c.run('wipSave()');
  assert.equal(c.requests.length, before);
  assert.equal(c.run('workItemProposalDraft.workItems[0].title'), 'Retained local edit');
  assert.match(c.get('work-item-proposal-message').textContent, /proposal basis changed/);
});

test('single-item edits block proposal saving without preventing proposal inspection', async () => {
  const c = client();
  await c.boot();
  await progress(c);
  const before = c.draft();
  await readProposal(c);
  assert.equal(c.get('work-item-proposal-edit').hidden, false);
  assert.equal(c.get('work-item-proposal-save').disabled, true);
  assert.deepEqual(c.draft(), before);
});

test('proposal save fixes its source and edited array before sending and only reads after uncertainty', async () => {
  const c = client();
  await c.boot();
  await readProposal(c);
  const { saving, post } = await previewProposalSave(c);
  assert.match(post.path, /proposals\/save$/);
  assert.deepEqual(post.input.source, { operation: proposalOperation });
  assert.deepEqual(clone(c.run('workItemProposalDraft.pending')), post.input);
  post.reject(400, 'Reply lost after publication');
  await saving;
  const pending = clone(c.run('workItemProposalDraft.pending'));
  assert.equal(c.get('work-item-proposal-fields').disabled, true);
  assert.equal(c.get('work-items-new').disabled, true);
  const recovery = c.run('wipRecover()');
  assert.equal(c.requests.at(-1).path, '/api/work-items');
  c.requests.at(-1).respond(declarationsWithAdoption());
  await tick();
  assert.equal(c.requests.at(-1).path, '/api/work-items/proposals/adoption');
  c.requests.at(-1).respond(adoptedProposal());
  await recovery;
  assert.equal(c.run('workItemProposalDraft'), null);
  assert.equal(c.get('work-item-adoption').open, true);
  assert.equal(c.requests.filter((r) => r.path.endsWith('/proposals/save')).length, 1);
  assert.equal(c.refreshes.length, 1);
  assert.deepEqual(pending.workItems, [item().item]);
});

test('busy or uncertain proposal saves prevent opening editors and mutating existing editor fields', async () => {
  const c = client();
  await c.boot();
  const data = proposalRead();
  data.proposal.workItems.push(item('web', ['service']).item);
  await readProposal(c, data);
  const cards = c.get('work-item-proposal-items').children;
  cards[0].querySelectorAll('button')[0].onclick();
  const title = cards[0].querySelectorAll('input')[0];
  const source = cards[0].querySelectorAll('details')[0].querySelectorAll('input')[0];
  const remove = cards[0]
    .querySelectorAll('button')
    .find((button) => button.textContent === 'Remove this item');
  const expected = clone(c.run('workItemProposalDraft.workItems'));
  const { saving, post } = await previewProposalSave(c);
  for (const button of c.get('work-item-proposal-items').querySelectorAll('button'))
    assert.equal(button.disabled, true);
  cards[1].querySelectorAll('button')[0].onclick();
  assert.equal(c.get('work-item-proposal-editor-web').hidden, true);
  title.value = 'Should not be retained';
  title.oninput();
  source.checked = false;
  source.onchange();
  remove.onclick();
  assert.deepEqual(clone(c.run('workItemProposalDraft.workItems')), expected);
  post.reject(400, 'Reply lost after publication');
  await saving;
  title.oninput();
  source.onchange();
  remove.onclick();
  cards[1].querySelectorAll('button')[0].onclick();
  assert.deepEqual(clone(c.run('workItemProposalDraft.workItems')), expected);
  assert.equal(c.get('work-item-proposal-editor-web').hidden, true);
});

test('matching declarations alone never clear uncertain proposal saves without the exact current adoption archive', async () => {
  for (const mismatch of ['absent', 'gap', 'proposal', 'preview', 'items', 'reference']) {
    const c = client();
    await c.boot();
    await readProposal(c);
    const { saving, post } = await previewProposalSave(c);
    post.reject(undefined, 'Lost save acknowledgement');
    await saving;
    const retained = clone(c.run('workItemProposalDraft.pending'));
    const recovering = c.run('wipRecover()');
    c.requests.at(-1).respond(declarationsWithAdoption());
    await tick();
    let archive = adoptedProposal();
    if (mismatch === 'absent') archive = emptyAdoption();
    if (mismatch === 'gap')
      archive = {
        ...emptyAdoption(),
        reference: adoptionReference,
        issues: [{ path: 'revisions/original.json', error: 'Missing archive' }],
      };
    if (mismatch === 'proposal') archive.adoption.proposalDigest = sha('8');
    if (mismatch === 'preview') archive.adoption.previewDigest = sha('8');
    if (mismatch === 'items') archive.adoption.adoptedWorkItems[0].title = 'Another adopted value';
    if (mismatch === 'reference') archive.reference.digest = sha('8');
    c.requests.at(-1).respond(archive);
    await recovering;
    assert.deepEqual(clone(c.run('workItemProposalDraft.pending')), retained, mismatch);
    assert.equal(c.get('work-item-proposal-exit-recovery').hidden, false, mismatch);
    assert.match(
      c.get('work-item-proposal-message').textContent,
      /adoption record is not confirmed/,
      mismatch,
    );
    assert.equal(
      c.requests.filter((request) => request.path.endsWith('/proposals/save')).length,
      1,
      mismatch,
    );
    assert.equal(c.refreshes.length, 0, mismatch);
  }
});

test('unknown proposal save survives reload and remains reachable after overview failure', async () => {
  const storage = new Map(),
    c = client({ storage });
  await c.boot();
  await readProposal(c);
  const { saving, post } = await previewProposalSave(c);
  post.reject(undefined, 'Disconnected');
  await saving;
  const pending = clone(c.run('workItemProposalDraft.pending'));
  const restored = client({ storage });
  assert.deepEqual(clone(restored.run('workItemProposalDraft.pending')), pending);
  restored.get('product-overview').hidden = true;
  restored.run('wiControls()');
  assert.equal(restored.get('work-items').parentElement, restored.get('work-items-recovery'));
  assert.equal(restored.get('work-items').hidden, false);
  const recovering = restored.run('wipRecover()');
  restored.requests.at(-1).respond(listing([]));
  await recovering;
  assert.deepEqual(clone(restored.run('workItemProposalDraft.pending')), pending);
  assert.equal(restored.requests.filter((r) => r.method === 'POST').length, 0);
  assert.match(
    restored.get('work-item-proposal-message').textContent,
    /differ from this submission/,
  );
});

test('proposal recovery requires exact task and full declaration equality', async () => {
  const c = client();
  await c.boot();
  await readProposal(c);
  const { saving, post } = await previewProposalSave(c);
  post.reject(undefined);
  await saving;
  const recovery = c.run('wipRecover()');
  c.requests.at(-1).respond(listing([item(), item('another')]));
  await recovery;
  assert.ok(c.run('workItemProposalDraft.pending'));
  assert.equal(c.refreshes.length, 0);
});

test('a rejected save can exit recovery explicitly only after inspection while retaining the original request', async () => {
  const c = client();
  await c.boot();
  await readProposal(c);
  const { saving, post } = await previewProposalSave(c);
  post.reject(409, 'Task changed');
  await saving;
  const original = clone(c.run('workItemProposalDraft.pending'));
  c.run('wipExitRecovery()');
  assert.deepEqual(clone(c.run('workItemProposalDraft.pending')), original);
  const recovering = c.run('wipRecover()');
  c.requests.at(-1).respond(listing([]));
  await recovering;
  assert.equal(c.get('work-item-proposal-exit-recovery').hidden, false);
  assert.match(c.get('work-item-proposal-message').textContent, /does not prove the save failed/);
  c.get('work-item-proposal-exit-recovery').onclick();
  assert.equal(c.run('workItemProposalDraft.pending'), null);
  assert.deepEqual(clone(c.run('workItemProposalDraft.lastSubmission.input')), original);
  assert.equal(c.get('work-item-proposal-save').disabled, true);
  assert.equal(c.get('work-item-proposal-fields').disabled, false);
  assert.equal(c.requests.filter((r) => r.path.endsWith('/proposals/save')).length, 1);
});

test('reinspection preserves edits but rejects another output under the same operation', async () => {
  const c = client();
  await c.boot();
  await readProposal(c);
  c.run("workItemProposalDraft.workItems[0].title='My retained edit'");
  await readProposal(c, proposalRead({ proposalDigest: sha('8') }));
  assert.equal(c.run('workItemProposalDraft.workItems[0].title'), 'My retained edit');
  assert.equal(c.get('work-item-proposal-save').disabled, true);
  assert.equal(c.run('workItemProposalDraft.read.proposalDigest'), sha('3'));
});

test('proposal storage failure prevents save and mismatched native origin is rejected', async () => {
  const c = client({ storageFails: true });
  await c.boot();
  await readProposal(c, proposalRead({ origin: { kind: 'native', operation: randomUUID() } }));
  assert.equal(c.run('workItemProposalDraft'), null);
  await readProposal(c);
  const saving = c.run('wipSave()');
  const preview = c.requests.at(-1);
  preview.respond({
    input: preview.input,
    workItems: preview.input.workItems,
    proposalDigest: sha('3'),
    previewDigest: sha('4'),
  });
  await saving;
  assert.equal(c.requests.filter((r) => r.path.endsWith('/proposals/save')).length, 0);
});

test('old capability snapshots do not read new APIs; empty work items remain optional and collapsed', async () => {
  const c = client();
  c.run('workItemsAccess({capabilities:{taskWrites:true}})');
  assert.equal(c.requests.length, 0);
  assert.equal(c.get('work-items').hidden, true);
  await c.boot(listing([]));
  assert.equal(c.get('work-items').open, false);
  assert.equal(c.get('work-items-empty').hidden, false);
});

test('parallel rows distinguish waiting dependencies and link only precisely associated original work', async () => {
  const c = client();
  const data = listing();
  data.hostWork.records = [
    { id: 'other', kind: 'browser', workItem: { id: 'service', declarationDigest: sha('9') } },
    { id: 'original', kind: 'browser', workItem: data.items[0].selection, connected: false },
  ];
  await c.boot(data);
  const first = c.get('work-item-service'),
    waiting = c.get('work-item-web');
  assert.match(first.textContent, /Inspect original work/);
  assert.ok(first.querySelectorAll('a').some((a) => a.href.endsWith('#operation=original')));
  assert.ok(first.querySelectorAll('a').every((a) => !a.href.endsWith('other')));
  assert.match(waiting.textContent, /Waiting for dependencies/);
  assert.match(waiting.textContent, /Inspect dependency: Interface output/);
  assert.ok(
    waiting
      .querySelectorAll('a')
      .some((a) => a.href.includes('focus=discover') && a.href.includes('workItem=web')),
  );
});

test('each row keeps one primary action and a closed native menu for secondary actions', async () => {
  const c = client();
  const data = listing();
  data.hostWork.records = [
    { id: 'original', kind: 'browser', workItem: data.items[0].selection, connected: true },
  ];
  await c.boot(data);
  const actions = c.get('work-item-service').children[1];
  assert.equal(actions.children.length, 2);
  assert.equal(actions.children[0].textContent, 'Open current work');
  assert.equal(actions.children[0].href, base + '/agent#operation=original');
  const menu = actions.children[1];
  assert.equal(menu.tagName, 'DETAILS');
  assert.equal(menu.open, false);
  assert.equal(menu.children[0].tagName, 'SUMMARY');
  assert.equal(menu.children[0].textContent, 'More actions');
  assert.deepEqual(
    menu.querySelectorAll('button').map((b) => b.textContent),
    ['Record progress', 'Edit'],
  );
  assert.equal(menu.querySelectorAll('a')[0].href, base + '/results#work=original');
  assert.equal(c.requests.length, 2, 'opening a row does not prepare or execute work');
});

test('changed progress shows localized reasons on demand with raw details separately collapsed', async () => {
  const c = client({ locale: 'zh-CN' });
  const row = item();
  row.current = {
    applicability: 'stale',
    changes: [
      { kind: 'shared-task' },
      { kind: 'configuration' },
      { kind: 'declaration' },
      { kind: 'source', id: 'api' },
      { kind: 'dependency', id: 'web' },
      { kind: 'legacy-binding' },
    ],
    reasons: ['Raw changed input diagnostic: fixture digest mismatch'],
  };
  await c.boot(listing([row, item('web')]));
  const actions = c.get('work-item-service').children[1],
    primary = actions.children[0],
    panel = c.get('work-item-detail-service');
  assert.equal(primary.textContent, '核对变化');
  assert.equal(primary.type, 'button');
  assert.equal(primary.getAttribute('aria-controls'), panel.id);
  assert.equal(primary.getAttribute('aria-expanded'), 'false');
  assert.equal(panel.hidden, true);
  assert.equal(panel.textContent, '');
  assert.ok(!c.get('work-item-service').textContent.includes('fixture digest'));
  primary.onclick();
  assert.equal(panel.hidden, false);
  assert.equal(primary.getAttribute('aria-expanded'), 'true');
  assert.equal(c.get('work-item-detail-title-service').focused, true);
  assert.match(panel.textContent, /共享需求内容或参考资料已变化/);
  assert.match(panel.textContent, /工作区配置已变化/);
  assert.match(panel.textContent, /本项的预期产出、范围或依赖声明已变化/);
  assert.match(panel.textContent, /工程输入已变化：api/);
  assert.match(panel.textContent, /依赖依据已变化：Web consumer/);
  assert.match(panel.textContent, /旧版记录绑定整个任务/);
  assert.match(panel.textContent, /AI 请求和检查结果仍可能绑定整个任务/);
  const raw = panel.querySelectorAll('details')[0];
  assert.equal(raw.open, false);
  assert.equal(raw.children[0].textContent, '原始读取详情');
  assert.match(raw.textContent, /fixture digest mismatch/);
  assert.equal(c.requests.length, 2);
  primary.onclick();
  assert.equal(panel.hidden, true);
  assert.equal(primary.getAttribute('aria-expanded'), 'false');
});

test('dependency primary reveals named local links without abandoning a retained draft', async () => {
  const c = client();
  await c.boot();
  await progress(c);
  const before = c.draft();
  const primary = c.get('work-item-web').children[1].children[0];
  assert.equal(primary.textContent, 'View awaited outputs');
  assert.equal(primary.disabled, false);
  for (const id of ['work-item-progress-web', 'work-item-declaration-web'])
    assert.equal(c.get(id).disabled, true);
  primary.onclick();
  const panel = c.get('work-item-detail-web');
  assert.equal(panel.hidden, false);
  const dependency = panel.querySelectorAll('a')[0];
  assert.equal(dependency.textContent, 'Inspect dependency: Interface output');
  assert.equal(dependency.href, base + '/#work-item=service');
  let prevented = false;
  dependency.onclick({ preventDefault: () => (prevented = true), metaKey: true });
  assert.equal(prevented, false, 'modified clicks retain native navigation');
  dependency.onclick({ preventDefault: () => (prevented = true) });
  assert.equal(prevented, true);
  assert.equal(c.get('work-item-service').focused, true);
  assert.deepEqual(c.draft(), before);
  assert.equal(c.requests.length, 3, 'the local dependency view does not fetch or write');
});

test('read-only unknown rows can inspect changes and never reuse an older handoff as current', async () => {
  const c = client({ locale: 'zh-CN' });
  const row = item();
  row.current = {
    applicability: 'unknown',
    changes: [{ kind: 'unavailable' }],
    reasons: ['Read failed'],
  };
  row.readiness.state = 'unknown';
  row.latest = saved({
    state: 'handoff',
    summary: 'Older output',
    next: 'Inspect it',
    blockers: [],
  });
  await c.boot(listing([row]), false);
  const primary = c.get('work-item-service').children[1].children[0];
  assert.equal(primary.disabled, false);
  assert.equal(primary.textContent, '核对变化');
  primary.onclick();
  assert.match(c.get('work-item-detail-service').textContent, /不能沿用原交接声明作为当前依据/);
  assert.ok(!c.get('work-item-service').textContent.includes('查看交接说明'));
  assert.equal(c.get('work-item-progress-service').disabled, true);
  assert.equal(c.requests.length, 2);
});

test('own blockers lead to investigation while an exact original operation retains priority', async () => {
  const c = client();
  const row = item();
  row.latest = saved({
    state: 'blocked',
    summary: 'Waiting for a fixture',
    next: 'Inspect fixture',
    blockers: ['Missing fixture'],
  });
  await c.boot(listing([row]));
  let primary = c.get('work-item-service').children[1].children[0];
  assert.equal(primary.textContent, 'Investigate the blocker');
  const params = new URLSearchParams(primary.href.split('#')[1]);
  assert.equal(params.get('focus'), 'discover');
  assert.equal(params.get('workItem'), row.item.id);
  assert.equal(params.get('workItemDigest'), row.selection.declarationDigest);
  const data = listing([row]);
  data.hostWork.records = [
    { id: 'original', kind: 'browser', workItem: row.selection, connected: false },
  ];
  const read = c.run('loadWorkItems()');
  c.requests.at(-1).respond(data);
  await read;
  primary = c.get('work-item-service').children[1].children[0];
  assert.equal(primary.textContent, 'Inspect original work');
  assert.equal(primary.href, base + '/agent#operation=original');
});

test('current handoff opens its local note rather than preparing another AI request', async () => {
  const c = client();
  const row = item();
  row.latest = saved({
    state: 'handoff',
    summary: 'Output published locally',
    next: 'Consumer should inspect',
    blockers: [],
  });
  await c.boot(listing([row]));
  const primary = c.get('work-item-service').children[1].children[0];
  assert.equal(primary.textContent, 'View handoff note');
  primary.onclick();
  assert.match(c.get('work-item-detail-service').textContent, /Output published locally/);
  assert.match(
    c.get('work-item-detail-service').textContent,
    /does not verify the output or approve acceptance/,
  );
  assert.equal(c.requests.length, 2);
  row.current = { applicability: 'unknown', reasons: [], changes: [{ kind: 'unavailable' }] };
  row.readiness.state = 'unknown';
  const read = c.run('loadWorkItems()');
  c.requests.at(-1).respond(listing([row]));
  await read;
  assert.equal(c.get('work-item-action-changes-service').getAttribute('aria-expanded'), 'true');
  assert.match(
    c.get('work-item-detail-service').textContent,
    /earlier handoff cannot be treated as current/,
  );
  assert.doesNotMatch(c.get('work-item-detail-service').textContent, /Output published locally/);
});

test('row disclosure and keyboard focus survive a read-only refresh', async () => {
  const c = client();
  const row = item();
  row.current = {
    applicability: 'stale',
    reasons: ['Original fixture read'],
    changes: [{ kind: 'source', id: 'api' }],
  };
  await c.boot(listing([row]));
  const menu = c.get('work-item-more-service');
  menu.open = true;
  menu.ontoggle();
  c.get('work-item-action-changes-service').onclick();
  const raw = c.get('work-item-detail-service').querySelectorAll('details')[0];
  raw.open = true;
  raw.ontoggle();
  const read = c.run('loadWorkItems()');
  c.requests.at(-1).respond(listing([row]));
  await read;
  assert.equal(c.get('work-item-more-service').open, true);
  assert.equal(c.get('work-item-detail-service').hidden, false);
  assert.equal(c.get('work-item-detail-service').querySelectorAll('details')[0].open, true);
  assert.equal(c.get('work-item-detail-title-service').focused, true);
  assert.equal(c.get('work-item-action-changes-service').getAttribute('aria-expanded'), 'true');
});

test('declaration guidance describes scoped progress and preserves the legacy binding boundary', () => {
  const html = workItemsHtml('zh-CN');
  assert.match(html, /不会仅因其他独立工作项调整而需要重记/);
  assert.match(html, /共享需求、参考资料与配置仍需核对/);
  assert.match(html, /旧版记录保留整个任务的绑定/);
  assert.doesNotMatch(html, /拆分变更会要求重新核对绑定旧约定的进展与结果/);
});

test('failed refresh removes stale actionable rows while retaining an unfinished draft', async () => {
  const c = client();
  await c.boot();
  await progress(c);
  const before = c.draft();
  const refreshing = c.run('loadWorkItems()');
  c.requests.at(-1).reject(503);
  await refreshing;
  assert.equal(c.get('work-items-list').children.length, 0);
  assert.equal(c.get('work-item-fields').disabled, true);
  assert.deepEqual(c.draft(), before);
  assert.match(c.get('work-items-message').textContent, /Could not read/);
});

test('progress unknown submission survives reload and exact recovery never resends', async () => {
  const storage = new Map(),
    c = client({ storage });
  await c.boot();
  await progress(c);
  const saving = c.run('wiSave()'),
    post = c.requests.at(-1);
  post.reject(undefined, 'Connection lost');
  await saving;
  const pending = c.draft().pending.input;
  assert.equal(c.get('work-item-fields').disabled, true);
  const restored = client({ storage });
  await restored.boot();
  const recovery = restored.run('wiRecover()');
  assert.match(restored.requests.at(-1).path, /progress\/submission/);
  restored.requests.at(-1).respond(saved(pending));
  await recovery;
  assert.equal(restored.draft(), null);
  assert.equal(restored.requests.filter((r) => r.method === 'POST').length, 0);
});

test('network unknown followed by 404 permits only unchanged UUID retry', async () => {
  const c = client();
  await c.boot();
  await progress(c);
  const saving = c.run('wiSave()'),
    first = c.requests.at(-1);
  first.reject(undefined);
  await saving;
  const original = clone(first.input),
    recovering = c.run('wiRecover()');
  c.requests.at(-1).reject(404);
  await recovering;
  assert.equal(c.get('work-item-rebase').hidden, true);
  assert.equal(c.get('work-item-retry').hidden, false);
  const retrying = c.get('work-item-retry').onclick();
  assert.deepEqual(c.requests.at(-1).input, original);
  c.requests.at(-1).respond(saved(original));
  await retrying;
  assert.equal(c.draft(), null);
});

test('CAS rejection requires exact 404 before explicit rebasing and keeps request UUID and text', async () => {
  const c = client();
  await c.boot();
  await progress(c);
  const saving = c.run('wiSave()'),
    first = c.requests.at(-1);
  first.reject(409, 'Progress changed');
  await saving;
  assert.equal(c.get('work-item-rebase').hidden, true);
  const recovery = c.run('wiRecover()');
  c.requests.at(-1).reject(404);
  await recovery;
  assert.equal(c.get('work-item-rebase').hidden, false);
  const rebasing = c.run('wiRebase()'),
    fresh = { ...item(), basisDigest: sha('1'), head: { id: 'older', digest: sha('2') } };
  assert.match(c.requests.at(-1).path, /progress\?item=service/);
  c.requests.at(-1).respond(fresh);
  await rebasing;
  assert.equal(c.draft().pending, null);
  assert.equal(c.draft().requestId, first.input.id);
  assert.equal(c.get('work-item-summary').value, 'Prepared the declared output');
  const again = c.run('wiSave()');
  assert.equal(c.requests.at(-1).input.id, first.input.id);
  assert.equal(c.requests.at(-1).input.expectedBasisDigest, sha('1'));
  c.requests.at(-1).respond(saved(c.requests.at(-1).input));
  await again;
});

test('4xx after publication still recovers the original record instead of editing or resending', async () => {
  const c = client();
  await c.boot();
  await progress(c);
  const saving = c.run('wiSave()'),
    post = c.requests.at(-1);
  post.reject(400, 'Cleanup failed');
  await saving;
  assert.ok(c.draft().pending);
  const reading = c.run('wiRecover()');
  c.requests.at(-1).respond(saved(post.input));
  await reading;
  assert.equal(c.draft(), null);
  assert.equal(c.requests.filter((r) => r.method === 'POST').length, 1);
});

test('declaration save uses checked preview; lost response compares current definitions without replay', async () => {
  const c = client();
  await c.boot();
  await c.run("wiBegin('declaration','service')");
  c.set('work-item-outcome', 'Revised fixture output');
  const saving = c.run('wiSave()'),
    preview = c.requests.at(-1);
  assert.match(preview.path, /\/preview$/);
  preview.respond({ workItems: preview.input.workItems, digest: sha('7') });
  await tick();
  const post = c.requests.at(-1);
  assert.equal(post.input.expectedPreviewDigest, sha('7'));
  post.reject(undefined, 'Lost response');
  await saving;
  const recovering = c.run('wiRecover()'),
    data = listing();
  data.items = data.items.map((row) => ({
    ...row,
    item: post.input.workItems.find((i) => i.id === row.item.id),
  }));
  c.requests.at(-1).respond(data);
  await recovering;
  assert.equal(c.draft(), null);
  assert.equal(c.requests.filter((r) => r.path.endsWith('/save')).length, 1);
});

test('read-only mode can inspect unknown progress but cannot edit or retry', async () => {
  const storage = new Map(),
    c = client({ storage });
  await c.boot();
  await progress(c);
  const save = c.run('wiSave()'),
    input = c.requests.at(-1).input;
  c.requests.at(-1).reject(undefined);
  await save;
  const readOnly = client({ storage });
  await readOnly.boot(listing(), false);
  assert.equal(readOnly.get('work-item-save').disabled, true);
  const recovering = readOnly.run('wiRecover()');
  readOnly.requests.at(-1).respond(saved(input));
  await recovering;
  assert.equal(
    readOnly.requests.some((request) => request.method === 'POST'),
    false,
  );
});

test('fixed-task routes retain drafts and storage failure stops writes', async () => {
  const c = client({ routeBase: '' });
  await c.boot();
  await progress(c);
  assert.ok(c.storage.has('clinx-work-items::fixture'));
  const failed = client({ storageFails: true });
  await failed.boot();
  await progress(failed);
  const saving = failed.run('wiSave()');
  await saving;
  assert.equal(failed.requests.filter((r) => r.method === 'POST').length, 0);
  assert.match(failed.get('work-items-message').textContent, /Draft recovery could not be saved/);
});

test('selection URL requires both identifiers and serializes API selection without widening scope', () => {
  const context = vm.createContext({
    document: { documentElement: { lang: 'en' } },
    location: { hash: '#workItem=service&workItemDigest=' + sha('a') },
    URLSearchParams,
  });
  vm.runInContext(workItemContextScript, context);
  assert.deepEqual(clone(vm.runInContext('linkedWorkItem', context)), item().selection);
  assert.equal(
    vm.runInContext(
      "parseWorkItemLink(new URLSearchParams('workItem=service')).selection",
      context,
    ),
    null,
  );
  assert.match(
    vm.runInContext("parseWorkItemLink(new URLSearchParams('workItem=service')).error", context),
    /incomplete/,
  );
  assert.equal(
    vm.runInContext("workItemParams(new URLSearchParams()).get('workItem')", context),
    JSON.stringify(item().selection),
  );
  assert.throws(
    () => vm.runInContext('assertPreparedWorkItem({},linkedWorkItem)', context),
    /does not preserve/,
  );
});

test('rebasing declaration preserves concurrent edits to untouched fields', async () => {
  const c = client();
  await c.boot();
  await c.run("wiBegin('declaration','service')");
  c.set('work-item-title', 'My clearer title');
  const refreshing = c.run('wiReadBasis()'),
    latest = listing();
  latest.items[0].item.outcome = 'A newer output agreed elsewhere';
  c.requests.at(-1).respond(latest);
  await refreshing;
  assert.equal(c.get('work-item-title').value, 'My clearer title');
  assert.equal(c.get('work-item-outcome').value, 'A newer output agreed elsewhere');
  assert.equal(c.draft().merge, null);
  const input = clone(c.run('wiDeclarationInput(workItemsDraft)'));
  assert.equal(input.workItems[0].outcome, 'A newer output agreed elsewhere');
});

test('overlapping declaration changes require explicit field choices and never silently overwrite', async () => {
  const c = client();
  await c.boot();
  await c.run("wiBegin('declaration','service')");
  c.set('work-item-outcome', 'My different output');
  const refreshing = c.run('wiReadBasis()'),
    latest = listing();
  latest.contractDigest = sha('9');
  latest.items[0].item.outcome = 'Concurrent output';
  latest.items[0].item.title = 'Concurrent title';
  c.requests.at(-1).respond(latest);
  await refreshing;
  assert.equal(c.get('work-item-merge').hidden, false);
  assert.equal(c.get('work-item-save').disabled, true);
  assert.match(c.get('work-item-conflicts').textContent, /Concurrent output/);
  assert.match(c.get('work-item-conflicts').textContent, /My different output/);
  c.run('wiApplyMerge()');
  assert.ok(c.draft().merge);
  const choice = c.get('work-item-conflicts').querySelectorAll('select')[0];
  choice.value = 'draft';
  choice.onchange();
  c.run('wiApplyMerge()');
  assert.equal(c.draft().merge, null);
  assert.equal(c.get('work-item-title').value, 'Concurrent title');
  assert.equal(c.get('work-item-outcome').value, 'My different output');
  assert.equal(c.draft().basis.contractDigest, sha('9'));
  assert.equal(
    c.requests.some((request) => request.method === 'POST'),
    false,
  );
});

test('recovery rejects a record from a different item even when input and digest match', async () => {
  const c = client();
  await c.boot();
  await progress(c);
  const saving = c.run('wiSave()'),
    post = c.requests.at(-1);
  post.reject(undefined);
  await saving;
  const recovering = c.run('wiRecover()');
  c.requests.at(-1).respond(saved(post.input, 'web'));
  await recovering;
  assert.ok(c.draft().pending);
  assert.match(c.get('work-items-message').textContent, /differs from the original request/);
});

test('editing progress preserves unedited responsibility and refresh adopts the current labels', async () => {
  const c = client();
  await c.boot();
  const row = item();
  row.latest = {
    record: {
      input: {
        state: 'active',
        actor: 'Recorder',
        summary: 'Started',
        next: 'Inspect',
        blockers: [],
        responsibility: { owner: 'Recorded owner', recipient: 'Recorded recipient' },
      },
    },
  };
  await progress(c, row);
  assert.deepEqual(
    clone(c.run('wiProgressInput(workItemsDraft).responsibility')),
    row.latest.record.input.responsibility,
  );
  const refreshing = c.run('wiReadBasis()');
  row.latest.record.input.responsibility = { reviewer: 'Current recorded reviewer' };
  c.requests.at(-1).respond(row);
  await refreshing;
  assert.deepEqual(
    clone(c.run('wiProgressInput(workItemsDraft).responsibility')),
    row.latest.record.input.responsibility,
  );
});

test('unconfirmed save remains reachable when the overview fails and stable form returns on recovery', async () => {
  const c = client();
  await c.boot();
  await progress(c);
  const saving = c.run('wiSave()');
  c.requests.at(-1).reject(undefined);
  await saving;
  const panel = c.get('work-items');
  c.get('product-overview').hidden = true;
  c.run('parkWorkItems()');
  assert.equal(panel.parentElement, c.get('work-items-recovery'));
  assert.equal(c.get('work-items-recovery').hidden, false);
  assert.ok(c.draft().pending);
  c.get('product-overview').hidden = false;
  c.run('parkWorkItems()');
  assert.equal(panel.parentElement, c.get('work-items-slot'));
  assert.equal(c.get('work-items-recovery').hidden, true);
});

test('linked work item beyond the first rows opens the list and focuses that exact item', async () => {
  const c = client();
  c.run("wiRequestFocus(new URLSearchParams('work-item=late'))");
  const rows = [item(), ...Array.from({ length: 5 }, (_, n) => item('work-' + n)), item('late')];
  await c.boot(listing(rows));
  assert.equal(c.get('work-items').open, true);
  assert.equal(c.get('work-item-late').focused, true);
  assert.equal(c.requests.filter((request) => request.method === 'POST').length, 0);
});

async function saveDefinition(c, { lostResponse = false } = {}) {
  await c.boot();
  await c.run("wiBegin('declaration','service')");
  c.set('work-item-title', 'Updated fixture output');
  const saving = c.run('wiSave()'),
    preview = c.requests.at(-1);
  preview.respond({ workItems: preview.input.workItems, digest: sha('7') });
  await tick();
  const post = c.requests.at(-1);
  if (lostResponse) {
    post.reject(undefined, 'Lost response');
    await saving;
    return { post, saving };
  }
  post.respond({});
  await tick();
  return { post, saving };
}
function declarationsMatching(post) {
  const data = listing();
  data.items = data.items.map((row) => ({
    ...row,
    item: post.input.workItems.find((value) => value.id === row.item.id),
  }));
  return data;
}

test('confirmed declaration save refreshes the global summary only after current definitions match', async () => {
  const c = client(),
    { post, saving } = await saveDefinition(c);
  assert.equal(c.refreshes.length, 0);
  assert.match(c.requests.at(-1).path, /\/api\/work-items$/);
  c.requests.at(-1).respond(declarationsMatching(post));
  await saving;
  assert.deepEqual(c.refreshes, ['read-only']);
  assert.equal(c.draft(), null);
  assert.equal(c.requests.filter((request) => request.path.endsWith('/save')).length, 1);
});

test('unknown declaration submission waits for explicit matching recovery before global refresh', async () => {
  const c = client(),
    { post } = await saveDefinition(c, { lostResponse: true });
  assert.equal(c.refreshes.length, 0);
  const recovering = c.run('wiRecover()');
  c.requests.at(-1).respond(declarationsMatching(post));
  await recovering;
  assert.deepEqual(c.refreshes, ['read-only']);
  assert.equal(c.requests.filter((request) => request.path.endsWith('/save')).length, 1);
});

test('mismatched declarations and failed draft cleanup do not refresh or discard recovery', async () => {
  const different = client(),
    first = await saveDefinition(different);
  different.requests.at(-1).respond(listing());
  await first.saving;
  assert.equal(different.refreshes.length, 0);
  assert.ok(different.draft().pending);
  const retained = client({ storageClearFails: true }),
    second = await saveDefinition(retained);
  retained.requests.at(-1).respond(declarationsMatching(second.post));
  await second.saving;
  assert.equal(retained.refreshes.length, 0);
  assert.ok(retained.draft().pending);
});

test('summary refresh failure reports confirmed declarations without recreating or replaying the save', async () => {
  const c = client({ refreshError: 'Overview unavailable' }),
    { post, saving } = await saveDefinition(c);
  c.requests.at(-1).respond(declarationsMatching(post));
  await saving;
  assert.equal(c.draft(), null);
  assert.equal(c.refreshes.length, 1);
  assert.match(
    c.messages.at(-1).text,
    /declarations were confirmed.*overall summary could not be refreshed/,
  );
  assert.equal(c.requests.filter((request) => request.path.endsWith('/save')).length, 1);
});

function investigationReceipt(request, extra = {}) {
  return {
    taskId: 'change',
    request: clone(request),
    requestDigest: sha('7'),
    selection: { id: request.id, digest: sha('8') },
    questionsCount: 1,
    executed: false,
    sourceCurrent: true,
    sourceIssue: null,
    ...extra,
  };
}

test('unadopted proposal questions prepare an investigation without saving the split or sending AI work', async () => {
  const c = client();
  await c.boot();
  await readProposal(c);
  const before = c.requests.length,
    preparing = c.get('work-item-proposal-investigate').onclick(),
    request = c.requests.at(-1);
  assert.equal(request.path, '/api/investigations/inputs');
  assert.equal(request.method, 'POST');
  assert.deepEqual(request.input.source, { operation: proposalOperation });
  assert.equal(request.input.expectedProposalDigest, sha('3'));
  assert.ok(c.storage.get('clinx-work-item-proposal:' + base + ':fixture:investigation'));
  assert.equal(c.navigations.length, 0);
  request.respond(investigationReceipt(request.input));
  await preparing;
  assert.equal(c.requests.length, before + 1);
  assert.equal(
    c.requests.some(
      (request) => request.path.endsWith('/proposals/save') || request.path.includes('/host-turns'),
    ),
    false,
  );
  const href = new URL(c.navigations[0], 'http://fixture.invalid'),
    selectors = new URLSearchParams(href.hash.slice(1));
  assert.equal(href.pathname, base + '/work');
  assert.equal(selectors.get('purpose'), 'investigate');
  assert.equal(selectors.get('focus'), 'discover');
  assert.deepEqual(JSON.parse(selectors.get('investigation')), {
    id: request.input.id,
    digest: sha('8'),
  });
  assert.equal(c.run('workItemProposalDraft.pending'), null);
});

test('adopted questions retain the exact adoption pointer as investigation input', async () => {
  const c = client();
  await c.boot(declarationsWithAdoption(), true, adoptedProposal());
  assert.equal(c.get('work-item-adoption-investigate').hidden, false);
  const preparing = c.get('work-item-adoption-investigate').onclick(),
    request = c.requests.at(-1);
  assert.deepEqual(request.input.adoption, adoptionReference);
  assert.equal(Object.hasOwn(request.input, 'source'), false);
  request.respond(investigationReceipt(request.input));
  await preparing;
  assert.equal(c.navigations.length, 1);
});

test('unconfirmed investigation preparation restores its original id and source without replay and recovers only a matching receipt', async () => {
  const first = client();
  await first.boot();
  await readProposal(first);
  const preparing = first.get('work-item-proposal-investigate').onclick(),
    original = clone(first.requests.at(-1).input);
  first.requests.at(-1).reject(503, 'Unconfirmed connection');
  await preparing;
  assert.equal(first.navigations.length, 0);
  const restored = client({ storage: first.storage });
  await restored.boot();
  assert.equal(
    restored.requests.filter((request) => request.path === '/api/investigations/inputs').length,
    0,
  );
  assert.equal(restored.get('investigation-preparation-recover').hidden, false);
  const reading = restored.get('investigation-preparation-recover').onclick();
  assert.equal(restored.requests.at(-1).path, '/api/investigations/inputs/' + original.id);
  assert.equal(restored.requests.at(-1).method, 'GET');
  restored.requests.at(-1).respond(
    investigationReceipt(original, {
      request: { ...original, expectedProposalDigest: sha('9') },
    }),
  );
  await reading;
  assert.equal(restored.navigations.length, 0);
  assert.match(restored.get('investigation-preparation-status').textContent, /Could not confirm/);
  const again = restored.get('investigation-preparation-recover').onclick();
  restored.requests.at(-1).respond(investigationReceipt(original));
  await again;
  assert.equal(restored.navigations.length, 1);
  assert.deepEqual(
    JSON.parse(restored.storage.get('clinx-work-item-proposal:' + base + ':fixture:investigation'))
      .request,
    original,
  );
});

test('a missing preparation receipt permits an explicit retry of exactly the same request', async () => {
  const c = client();
  await c.boot();
  await readProposal(c);
  const preparing = c.get('work-item-proposal-investigate').onclick(),
    original = clone(c.requests.at(-1).input);
  c.requests.at(-1).reject(503);
  await preparing;
  const check = c.get('investigation-preparation-recover').onclick();
  c.requests.at(-1).reject(404, 'No saved input');
  await check;
  assert.equal(c.get('investigation-preparation-retry').hidden, false);
  const retry = c.get('investigation-preparation-retry').onclick();
  assert.deepEqual(c.requests.at(-1).input, original);
  c.requests.at(-1).respond(investigationReceipt(original));
  await retry;
});

test('read-only workbenches explain why an investigation cannot be saved and storage failure submits nothing', async () => {
  const readonly = client();
  await readonly.boot(listing(), false, adoptedProposal());
  assert.equal(readonly.get('work-item-adoption-investigate').disabled, true);
  assert.match(readonly.get('work-item-adoption-investigate-note').textContent, /read-only/);
  const count = readonly.requests.length;
  await readonly.get('work-item-adoption-investigate').onclick();
  assert.equal(readonly.requests.length, count);
  const failed = client({ storageFails: true });
  await failed.boot();
  await readProposal(failed);
  const before = failed.requests.length;
  await failed.get('work-item-proposal-investigate').onclick();
  assert.equal(failed.requests.length, before);
  assert.equal(failed.navigations.length, 0);
  assert.match(failed.get('investigation-preparation-status').textContent, /Could not retain/);
});

test('investigation preparation reports its in-flight save and only offers recovery after uncertainty', async () => {
  const c = client();
  await c.boot();
  await readProposal(c);
  const preparing = c.get('work-item-proposal-investigate').onclick(),
    original = clone(c.requests.at(-1).input),
    count = c.requests.length;
  assert.match(
    c.get('investigation-preparation-status').textContent,
    /Saving the original questions.*No AI work has been sent/,
  );
  assert.match(c.get('work-item-proposal-investigate').textContent, /Preparing investigation/);
  assert.doesNotMatch(
    c.get('work-item-proposal-investigate-note').textContent,
    /Inspect the retained preparation/,
  );
  assert.equal(c.get('investigation-preparation-recover').hidden, true);
  assert.equal(c.get('investigation-preparation-retry').hidden, true);
  await c.get('work-item-proposal-investigate').onclick();
  assert.equal(c.requests.length, count);
  c.requests.at(-1).reject(503, 'Receipt unavailable');
  await preparing;
  assert.equal(c.get('investigation-preparation-recover').hidden, false);
  assert.match(c.get('investigation-preparation-status').textContent, /Preparation is unconfirmed/);
  const reading = c.get('investigation-preparation-recover').onclick();
  assert.match(
    c.get('investigation-preparation-status').textContent,
    /Reading the saved original questions.*No AI work will be resent/,
  );
  assert.equal(c.get('investigation-preparation-recover').hidden, true);
  assert.equal(c.get('investigation-preparation-retry').hidden, true);
  assert.doesNotMatch(
    c.get('work-item-proposal-investigate-note').textContent,
    /Inspect the retained preparation/,
  );
  assert.equal(c.requests.at(-1).method, 'GET');
  c.requests.at(-1).respond(
    investigationReceipt(original, {
      sourceCurrent: null,
      sourceIssue: 'Current sources are checked during AI preparation.',
    }),
  );
  await reading;
  assert.equal(c.navigations.length, 1);
  assert.match(
    c.get('investigation-preparation-status').textContent,
    /Investigation context is saved/,
  );
  assert.equal(c.get('work-item-proposal-investigate').textContent, 'Let AI investigate first');
});
