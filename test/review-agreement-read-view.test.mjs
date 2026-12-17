import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { agreementHtml } from '../dist/review-agreement-ui.js';

const tick = () => new Promise(setImmediate);
const task = {
  id: 'change',
  title: '<Preview> reminder preferences',
  outcome: 'The saved preference appears on each consumer.\nFailed saves retain the edit.',
  mode: 'design',
  scope: ['Shared preference API', 'Web and mobile consumers'],
  sources: ['service', 'web', 'client'],
  context: [{ path: 'requirements/reminder.md', why: 'User behavior and recovery' }],
  invariants: ['Viewers cannot save preferences'],
  authority: [],
  nonGoals: ['Deployment'],
  intake: { text: 'Original supplied request', state: 'needs-review' },
};
const metadata = (extra = {}) => ({
  workspace: {
    name: 'Original example',
    configDigest: 'a'.repeat(64),
    sources: [
      { id: 'service', path: '/example/checkout/reminder-service', inputs: ['src'] },
      { id: 'web', path: '/example/checkout/reminder-web', inputs: ['src'] },
      { id: 'client', path: '/example/checkout/reminder-mobile', inputs: ['src'] },
    ],
  },
  task,
  contractDigest: 'b'.repeat(64),
  discovery: { sources: [] },
  allowTaskWrites: true,
  ...extra,
});
function client({
  pathname = '/tasks/change/agreement',
  locale = 'en',
  controlledMaterials = false,
  storage = new Map(),
} = {}) {
  const html = agreementHtml(locale),
    nodes = new Map(),
    requests = [],
    materialRequests = [];
  let dirty = false;
  const element = () => ({
    children: [],
    handlers: {},
    value: '',
    textContent: '',
    dataset: {},
    checked: false,
    disabled: false,
    hidden: false,
    classList: { toggle() {} },
    append(...children) {
      this.children.push(...children);
    },
    replaceChildren(...children) {
      this.children = children;
    },
    addEventListener(event, handler) {
      this.handlers[event] = handler;
    },
    click() {
      this.onclick?.();
      this.handlers.click?.();
    },
    focus() {
      this.focused = true;
    },
    querySelectorAll(selector) {
      const walk = (node) => [node, ...(node.children || []).flatMap(walk)];
      return walk(this).filter((node) =>
        selector === '[data-field]' ? Boolean(node.dataset?.field) : false,
      );
    },
  });
  const get = (id) => {
    if (!nodes.has(id)) {
      const node = element();
      const tag = html.match(new RegExp('<[^>]+\\bid="' + id + '"[^>]*>'))?.[0] || '';
      node.hidden = /\bhidden\b/.test(tag);
      nodes.set(id, node);
    }
    return nodes.get(id);
  };
  const context = vm.createContext({
    document: {
      documentElement: { lang: locale },
      getElementById: get,
      createElement: element,
      createTextNode: (text) => ({ textContent: text }),
      querySelectorAll(selector) {
        if (selector === '.context-row') return get('context-rows').children;
        if (['#sources input', '#sources input:checked'].includes(selector))
          return get('sources')
            .children.flatMap((node) => node.children)
            .filter(
              (node) =>
                node.type === 'checkbox' && (selector !== '#sources input:checked' || node.checked),
            );
        return [];
      },
    },
    window: {
      clinxDraft: {
        dirty: () => dirty,
        reset: () => {
          dirty = false;
        },
      },
    },
    URLSearchParams,
    crypto: { randomUUID: () => '11111111-1111-4111-8111-111111111111' },
    location: { pathname, hash: '#token=original-test' },
    history: { replaceState() {} },
    sessionStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
    fetch: (path, options = {}) =>
      path.endsWith('/api/materials') && !controlledMaterials
        ? Promise.resolve({ ok: true, json: async () => materialResponse() })
        : new Promise((resolve, reject) =>
            (path.endsWith('/api/materials') ? materialRequests : requests).push({
              path,
              options,
              reject,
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
    materialRequests,
    storage,
    setDirty: (value) => {
      dirty = value;
    },
    run: (code) => vm.runInContext(code, context),
  };
}
function materialResponse(extra = {}) {
  return {
    taskId: 'change',
    contractDigest: 'b'.repeat(64),
    configDigest: 'a'.repeat(64),
    inspection: {
      version: 1,
      documents: [],
      excluded: [],
      issues: [],
      truncated: false,
      semanticReview: 'not-performed',
      coverage: {
        scope: 'direct-static-links-only',
        documents: 0,
        assets: 0,
        bytes: 0,
        omittedReferences: 0,
      },
      digest: 'c'.repeat(64),
    },
    ...extra,
  };
}
async function boot(c, data = metadata()) {
  assert.equal(c.requests.length, 1);
  c.requests[0].respond(data);
  await tick();
}
const text = (node) => [node.textContent, ...(node.children || []).map(text)].join(' ');

test('existing requirements open as readable saved intent with no form fields or writes', async () => {
  const c = client();
  assert.equal(c.get('agreement-form').hidden, true);
  await boot(c);
  assert.equal(c.get('agreement-form').hidden, true);
  assert.equal(c.get('requirement-read').hidden, false);
  assert.equal(c.get('title').textContent, 'Requirement and material');
  assert.equal(c.get('read-title').textContent, task.title);
  assert.equal(c.get('read-outcome').textContent, task.outcome);
  assert.equal(text(c.get('read-scope')), ' Shared preference API Web and mobile consumers');
  assert.match(text(c.get('read-projects')), /reminder-service reminder-web reminder-mobile/);
  assert.doesNotMatch(text(c.get('read-projects')), /\/example\/checkout/);
  assert.match(text(c.get('read-material')), /reminder.md · User behavior and recovery/);
  assert.match(c.get('read-technical').textContent, /\/example\/checkout\/reminder-service/);
  assert.match(c.get('read-technical').textContent, /requirements\/reminder.md/);
  assert.equal(c.get('read-original-text').textContent, task.intake.text);
  assert.equal(c.get('read-intake-state').hidden, false);
  assert.equal(c.requests.length, 1);
  assert.doesNotMatch(
    c.html.match(/<section id="requirement-read"[\s\S]*?<\/section>/)[0],
    /<(?:input|textarea|select)\b/,
  );
  await c.run('saveAgreement({preventDefault(){}})');
  assert.equal(c.requests.length, 1, 'Hidden saved intent cannot submit an edit');
  const expanded = client(),
    large = metadata(),
    longWhy = 'Preserve the full supplied description. '.repeat(8);
  large.workspace.sources[1].path = '/example/second/reminder-service';
  large.task = {
    ...task,
    context: Array.from({ length: 5 }, (_, index) => ({
      path: 'material/input-' + index + '.md',
      why: index === 0 ? longWhy : 'Recorded material ' + index,
    })),
  };
  await boot(expanded, large);
  assert.match(text(expanded.get('read-projects')), /reminder-service · service/);
  assert.match(text(expanded.get('read-projects')), /reminder-service · web/);
  assert.equal(expanded.get('read-material').children.length, 3);
  assert.equal(expanded.get('read-material-rest').children.length, 2);
  assert.equal(expanded.get('read-material-more').hidden, false);
  assert.equal(expanded.get('read-material-more-title').textContent, 'Other 2 material items');
  const materialDetail = expanded.get('read-material').children[0].children[0];
  assert.match(materialDetail.children[0].textContent, /…$/);
  assert.equal(materialDetail.children[1].textContent, longWhy);
  assert.equal((expanded.html.match(/id="edit-requirement"/g) || []).length, 1);
  assert.ok(
    expanded.html.indexOf('id="edit-requirement"') < expanded.html.indexOf('id="read-outcome"'),
  );
});

test('editing is explicit and collapsing retains unsaved text, selection and recovery notice', async () => {
  const c = client();
  await boot(c);
  c.get('edit-requirement').onclick();
  assert.equal(c.get('agreement-form').hidden, false);
  assert.equal(c.get('requirement-read').hidden, true);
  assert.equal(c.get('edit-title').focused, true);
  c.get('edit-outcome').value = 'Human reviewed outcome with an unresolved question';
  c.get('reason').value = 'Preserve requested recovery behavior';
  c.setDirty(true);
  c.get('close-editor').onclick();
  assert.equal(c.get('agreement-form').hidden, true);
  assert.equal(c.get('read-outcome').textContent, task.outcome);
  assert.equal(c.get('edit-requirement').textContent, 'Continue editing');
  assert.equal(c.get('agreement-edit-notice').hidden, false);
  assert.match(c.get('agreement-edit-notice').textContent, /Unsaved changes are retained/);
  c.get('edit-requirement').onclick();
  assert.equal(c.get('edit-outcome').value, 'Human reviewed outcome with an unresolved question');
  assert.equal(c.get('reason').value, 'Preserve requested recovery behavior');
  assert.equal(c.run('contextDraft()[0].path'), 'requirements/reminder.md');
  assert.equal(c.requests.length, 1, 'Reading, opening and collapsing never writes or reloads');
});

test('conflicting edits keep the editor and draft visible with the original compare-and-save basis', async () => {
  const c = client();
  await boot(c);
  c.get('edit-requirement').onclick();
  c.get('edit-title').value = 'Revised requirement';
  c.get('reason').value = 'Clarified behavior';
  c.setDirty(true);
  const saving = c.run('saveAgreement({preventDefault(){}})');
  const request = c.requests[1];
  assert.equal(request.options.method, 'PATCH');
  assert.equal(JSON.parse(request.options.body).expectedContractDigest, 'b'.repeat(64));
  request.respond({ error: 'Agreement changed since inspection' }, 409);
  await saving;
  assert.equal(c.get('agreement-form').hidden, false);
  assert.equal(c.get('edit-title').value, 'Revised requirement');
  assert.equal(c.get('save').disabled, true);
  assert.match(c.get('message').textContent, /did not confirm success.*Keep this draft/s);
  c.get('close-editor').onclick();
  assert.equal(c.get('edit-requirement').textContent, 'Continue editing');
  assert.match(c.get('agreement-edit-notice').textContent, /save is unconfirmed/);
  c.get('edit-requirement').onclick();
  assert.equal(c.requests.length, 2, 'Continuing after a conflict never replays the save');
  assert.equal(c.get('save').disabled, true);
});

test('confirmed saves require a fresh read before presenting the saved draft as current intent', async () => {
  const c = client();
  await boot(c);
  c.get('edit-requirement').onclick();
  c.get('edit-title').value = 'Confirmed revision';
  c.get('reason').value = 'Clarified behavior';
  const saving = c.run('saveAgreement({preventDefault(){}})');
  c.requests[1].respond({ task: 'change', revision: 'revision-id' });
  await saving;
  c.get('close-editor').onclick();
  assert.equal(c.get('read-title').textContent, task.title);
  assert.equal(c.get('edit-requirement').disabled, true);
  assert.equal(c.get('summary-refresh').hidden, false);
  assert.match(c.get('agreement-edit-notice').textContent, /save was confirmed.*Read the saved/s);
  c.get('summary-refresh').onclick();
  assert.equal(c.requests.length, 3);
  assert.equal(c.requests[2].options.method, undefined);
  c.requests[2].respond(metadata({ task: { ...task, title: 'Confirmed revision' } }));
  await tick();
  assert.equal(c.get('read-title').textContent, 'Confirmed revision');
  assert.equal(c.get('edit-requirement').disabled, false);
});

test('read-only sessions and missing source mappings remain understandable without losing recorded intent', async () => {
  const c = client({ locale: 'zh-CN' });
  await boot(c, metadata({ allowTaskWrites: false, task: { ...task, sources: ['missing'] } }));
  assert.equal(c.get('requirement-read').hidden, false);
  assert.equal(c.get('agreement-form').hidden, true);
  assert.equal(c.get('edit-requirement').hidden, true);
  assert.match(text(c.get('read-projects')), /missing · 当前配置中不存在/);
  assert.match(c.get('message').textContent, /只读/);
  c.get('edit-requirement').onclick();
  assert.equal(c.get('agreement-form').hidden, true);
  assert.equal(c.requests.length, 1);
});

test('failed reads reveal no editor or fabricated summary and new requirements retain the original entry flow', async () => {
  const failed = client();
  failed.requests[0].respond({ error: 'Unreadable requirement' }, 400);
  await tick();
  assert.equal(failed.get('agreement-form').hidden, true);
  assert.equal(failed.get('requirement-read').hidden, true);
  assert.match(failed.get('message').textContent, /Unreadable requirement/);
  const create = client({ pathname: '/new' });
  await boot(create, metadata({ task: null, contractDigest: null }));
  assert.equal(create.get('agreement-form').hidden, false);
  assert.equal(create.get('requirement-read').hidden, true);
  assert.equal(create.get('intake-start').hidden, false);
  assert.equal(create.get('close-editor').hidden, true);
  assert.equal(create.get('edit-title').required, false);
});

test('asynchronous material reads preserve an open edit and its context annotations', async () => {
  const c = client({ controlledMaterials: true }),
    context = [
      { path: 'requirement.md', why: 'Original behavior', role: 'requirement', use: 'include' },
      { path: 'derived.md', why: 'Not an input to this task', role: 'derived', use: 'exclude' },
    ];
  await boot(c, metadata({ task: { ...task, context } }));
  assert.equal(c.materialRequests.length, 1);
  assert.equal(c.materialRequests[0].path, '/tasks/change/api/materials');
  assert.equal(c.materialRequests[0].options.method, undefined);
  c.get('edit-requirement').onclick();
  c.get('edit-outcome').value = 'Keep my newer draft outcome';
  c.get('reason').value = 'Clarify one business decision';
  c.setDirty(true);
  c.materialRequests[0].respond(
    materialResponse({
      inspection: {
        documents: [{ locator: { path: 'requirement.md' }, state: 'missing', assets: [] }],
        issues: [{ code: 'document-unavailable', document: { path: 'requirement.md' } }],
        truncated: false,
      },
    }),
  );
  await tick();
  assert.equal(c.get('agreement-form').hidden, false);
  assert.equal(c.get('requirement-read').hidden, true);
  assert.equal(c.get('edit-outcome').value, 'Keep my newer draft outcome');
  assert.equal(c.get('reason').value, 'Clarify one business decision');
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(contextDraft())')), context);
  assert.match(text(c.get('material-details')), /File missing/);
  assert.doesNotMatch(c.get('material-summary').textContent, /saved documents located/);
  assert.equal(c.requests.length, 1, 'A completed material read never sends an edit');
});

test('a new agreement read clears old material details and rejects late results for the preceding owner', async () => {
  const c = client({ controlledMaterials: true });
  await boot(c);
  const first = c.materialRequests[0];
  first.respond(
    materialResponse({
      inspection: {
        documents: [{ locator: { path: 'old-material.md' }, state: 'local-bytes', assets: [] }],
        issues: [],
        truncated: false,
      },
    }),
  );
  await tick();
  assert.match(text(c.get('material-details')), /old-material.md/);
  const oldRetry = c.run('loadMaterialStatus()'),
    older = c.materialRequests[1],
    reload = c.run('loadAgreement()');
  c.requests[1].respond(
    metadata({ contractDigest: 'd'.repeat(64), task: { ...task, title: 'New saved requirement' } }),
  );
  await reload;
  assert.equal(c.materialRequests.length, 3);
  assert.equal(
    c.get('material-details').children.length,
    0,
    'Old material evidence is not displayed under a newly read requirement',
  );
  c.get('edit-requirement').onclick();
  c.get('edit-title').value = 'A newer unsaved edit';
  c.materialRequests[2].respond(
    materialResponse({
      contractDigest: 'd'.repeat(64),
      inspection: {
        documents: [{ locator: { path: 'new-material.md' }, state: 'local-bytes', assets: [] }],
        issues: [],
        truncated: false,
      },
    }),
  );
  await tick();
  const newestText = text(c.get('material-details'));
  assert.match(newestText, /new-material.md/);
  older.respond(
    materialResponse({
      inspection: {
        documents: [
          { locator: { path: 'late-old-material.md' }, state: 'local-bytes', assets: [] },
        ],
        issues: [],
        truncated: false,
      },
    }),
  );
  await oldRetry;
  assert.equal(text(c.get('material-details')), newestText);
  assert.equal(c.get('edit-title').value, 'A newer unsaved edit');
  assert.equal(c.get('agreement-form').hidden, false);
});

for (const changed of ['contractDigest', 'configDigest']) {
  test(
    'material response with a changed ' +
      changed +
      ' remains unavailable without replacing the saved requirement',
    async () => {
      const c = client({ controlledMaterials: true });
      await boot(c);
      c.materialRequests[0].respond(materialResponse({ [changed]: 'e'.repeat(64) }));
      await tick();
      assert.equal(c.get('read-title').textContent, task.title);
      assert.equal(c.get('read-outcome').textContent, task.outcome);
      assert.match(c.get('material-summary').textContent, /Material declarations changed/);
      assert.equal(c.get('material-retry').hidden, false);
      assert.equal(c.get('material-details').children.length, 0);
      assert.equal(c.requests.length, 1);
    },
  );
}

test('material failure leaves the requirement readable and retry is explicit with an in-flight lock', async () => {
  const c = client({ controlledMaterials: true });
  await boot(c, metadata({ allowTaskWrites: false }));
  await c.run('loadMaterialStatus()');
  assert.equal(c.materialRequests.length, 1, 'Repeated calls do not duplicate an in-flight read');
  c.materialRequests[0].respond({ error: 'Fixture material unavailable' }, 400);
  await tick();
  assert.equal(c.get('requirement-read').hidden, false);
  assert.equal(c.get('agreement-form').hidden, true);
  assert.equal(c.get('read-outcome').textContent, task.outcome);
  assert.match(c.get('material-summary').textContent, /saved requirement remains readable/);
  assert.equal(c.get('material-retry').hidden, false);
  c.get('material-retry').onclick();
  c.get('material-retry').onclick();
  assert.equal(c.materialRequests.length, 2);
  assert.equal(c.get('material-retry').disabled, true);
  c.materialRequests[1].respond(materialResponse());
  await tick();
  assert.equal(c.get('material-retry').hidden, true);
  assert.equal(c.get('material-retry').disabled, false);
  assert.ok(
    c.materialRequests.every(
      (request) => request.options.method === undefined && request.options.body === undefined,
    ),
  );
});

test('editing and saving an existing requirement preserves role and use annotations including exclusions', async () => {
  const c = client(),
    context = [
      {
        source: 'web',
        path: 'requirement.md',
        why: 'Original business behavior',
        role: 'requirement',
        use: 'include',
      },
      { path: 'design.png', why: 'Supplied visual', role: 'visual' },
      {
        source: 'service',
        path: 'old-plan.md',
        why: 'Excluded derived history',
        role: 'derived',
        use: 'exclude',
      },
      { path: 'legacy.md', why: 'An unchanged legacy reference' },
    ];
  await boot(c, metadata({ task: { ...task, context } }));
  assert.match(text(c.get('read-material')), /Original requirement|Visual material|Excluded/);
  c.get('edit-requirement').onclick();
  c.get('edit-outcome').value = 'A clarified requested result';
  c.get('reason').value = 'Clarify only the expected result';
  const saving = c.run('saveAgreement({preventDefault(){}})'),
    request = c.requests[1],
    sent = JSON.parse(request.options.body);
  assert.deepEqual(sent.edit.context, context);
  assert.equal(sent.expectedContractDigest, 'b'.repeat(64));
  assert.equal(sent.expectedConfigDigest, 'a'.repeat(64));
  request.respond({ task: 'change', revision: 'a-confirmed-revision' });
  await saving;
  assert.deepEqual(JSON.parse(c.run('JSON.stringify(contextDraft())')), context);
  assert.equal(c.requests.length, 2);
});

test('new structured requirement recovery keeps all role and use metadata without submitting the restored draft', async () => {
  const storage = new Map(),
    first = client({ pathname: '/new', storage }),
    context = [
      {
        source: 'web',
        path: 'requirement.md',
        why: 'Original product behavior',
        role: 'requirement',
        use: 'include',
      },
      { path: 'draft-design.png', why: 'Supplied visual', role: 'visual' },
      {
        source: 'service',
        path: 'previous-plan.md',
        why: 'Not authorized as an input',
        role: 'derived',
        use: 'exclude',
      },
    ];
  await boot(first, metadata({ task: null, contractDigest: null }));
  first.run('setFormMode(false)');
  first.get('edit-title').value = 'Original structured fixture requirement';
  first.get('edit-outcome').value = 'Preserve the required consumer behavior';
  first.get('edit-scope').value = 'Consumer settings';
  first.run('for(const node of document.querySelectorAll("#sources input"))node.checked=true');
  for (const reference of context) first.run('contextRow(' + JSON.stringify(reference) + ')');
  assert.equal(first.run('persistRequirementDraft()'), true);
  const restored = client({ pathname: '/new', storage });
  await boot(restored, metadata({ task: null, contractDigest: null }));
  assert.equal(restored.get('edit-title').value, first.get('edit-title').value);
  assert.equal(restored.get('task-id').value, first.get('task-id').value);
  assert.equal(restored.get('intake-start').hidden, true);
  assert.deepEqual(JSON.parse(restored.run('JSON.stringify(contextDraft())')), context);
  assert.equal(restored.requests.length, 1);
  assert.equal(restored.materialRequests.length, 0);
  assert.match(restored.get('requirement-draft-status').textContent, /Draft restored/);
  const saving = restored.run('saveAgreement({preventDefault(){}})'),
    request = restored.requests[1],
    sent = JSON.parse(request.options.body);
  assert.equal(request.options.method, 'POST');
  assert.deepEqual(sent.edit.context, context);
  request.respond({ task: sent.edit.id });
  await saving;
  assert.equal(storage.has('clinx-text-draft:requirement:original-test:/new'), false);
});
