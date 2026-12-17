import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { reviewProgressHtml, reviewProgressScript } from '../dist/review-progress-ui.js';

const basis = {
  expectedSequence: 0,
  expectedPreviousDigest: null,
  expectedBindingDigest: 'a'.repeat(64),
};
const preview = (extra = {}) => ({
  ...basis,
  checkpoint: null,
  task: { mode: 'implementation' },
  allowTaskWrites: true,
  ...extra,
});
const key = 'clinx-text-draft:progress:access:/tasks/example';
function client(storage = new Map()) {
  const nodes = new Map(),
    requests = [],
    messages = [],
    draftResets = [];
  let refreshes = 0;
  const get = (id) => {
    if (!nodes.has(id))
      nodes.set(id, {
        value: '',
        hidden: true,
        disabled: false,
        classList: { toggle() {} },
        focus() {},
        scrollIntoView() {},
        setAttribute() {},
        reportValidity: () => true,
        addEventListener(name, fn) {
          this[name] = fn;
        },
      });
    return nodes.get(id);
  };
  const context = vm.createContext({
    $,
    token: 'access',
    apiBase: '/tasks/example',
    say: (en) => en,
    window: {
      clinxDraft: {
        reset(id) {
          draftResets.push(id);
        },
        confirmReplaceAsync: async () => true,
      },
    },
    sessionStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
      removeItem: (k) => storage.delete(k),
    },
    showPanel() {},
    message: (text) => messages.push(text),
    refresh: async () => {
      refreshes++;
    },
    api: (path, options = {}) =>
      new Promise((resolve, reject) =>
        requests.push({ path, body: options.body && JSON.parse(options.body), resolve, reject }),
      ),
  });
  function $(id) {
    return get(id);
  }
  vm.runInContext(reviewProgressScript + '\nprogressAccess(true);', context);
  return {
    get,
    requests,
    storage,
    messages,
    draftResets,
    refreshes: () => refreshes,
    run: (code) => vm.runInContext(code, context),
  };
}
async function open(ui, data = preview()) {
  const opening = ui.get('progress-open').onclick();
  ui.requests.shift().resolve(data);
  await opening;
}
function edit(ui) {
  ui.get('progress-summary').value = 'Completed empty state';
  ui.get('progress-next').value = 'Verify keyboard navigation';
  ui.get('progress-form').input();
}
const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

test('ordinary progress edits need one explicit save, close inline and refresh the task', async () => {
  const ui = client();
  await open(ui);
  edit(ui);
  assert.equal(ui.requests.length, 0);
  assert.equal(JSON.parse(ui.storage.get(key)).pending, null);
  const saving = ui.get('progress-form').submit({ preventDefault() {} });
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.requests[0].body.note.summary, 'Completed empty state');
  ui.requests.shift().resolve({ alreadyRecorded: false });
  await saving;
  assert.equal(ui.get('progress-editor').hidden, true);
  assert.equal(ui.storage.has(key), false);
  assert.equal(ui.refreshes(), 1);
  assert.match(ui.messages[0], /Progress saved/);
});

test('conflicting save preserves text and requires reading latest records before another save', async () => {
  const ui = client();
  await open(ui);
  edit(ui);
  const saving = ui.get('progress-form').submit();
  ui.requests.shift().reject(Object.assign(new Error('changed'), { status: 409 }));
  await saving;
  assert.equal(ui.get('progress-summary').value, 'Completed empty state');
  assert.equal(ui.get('progress-save').disabled, true);
  const reading = ui.get('progress-read-latest').onclick();
  ui.requests.shift().resolve(
    preview({
      expectedSequence: 1,
      expectedPreviousDigest: 'b'.repeat(64),
      checkpoint: {
        createdAt: '2026-01-01T00:00:00Z',
        note: { summary: '<script>someone else</script>', next: 'Review', blockers: [] },
      },
    }),
  );
  await reading;
  assert.match(ui.get('progress-latest-text').textContent, /someone else/);
  assert.equal(ui.get('progress-summary').value, 'Completed empty state');
  assert.equal(ui.get('progress-save').disabled, false);
  assert.equal(ui.requests.length, 0);
});

test('lost response survives reload and checks precisely the original save without automatic dispatch', async () => {
  const ui = client();
  await open(ui);
  edit(ui);
  const saving = ui.get('progress-form').submit(),
    original = ui.requests.shift();
  original.reject(new Error('Network disconnected'));
  await saving;
  assert.equal(ui.get('progress-fields').disabled, true);
  const restored = client(ui.storage);
  await open(restored, preview({ expectedSequence: 1, expectedPreviousDigest: 'b'.repeat(64) }));
  assert.equal(restored.requests.length, 0);
  assert.equal(restored.get('progress-save').textContent, 'Check last save');
  const checking = restored.get('progress-form').submit();
  assert.deepEqual(restored.requests[0].body, original.body);
  restored.requests.shift().resolve({ alreadyRecorded: true });
  await checking;
  assert.match(restored.messages[0], /No duplicate/);
});

test('blocked needs a blocker, closing keeps draft, readonly and malformed storage cannot write', async () => {
  const ui = client();
  await open(ui);
  edit(ui);
  ui.get('progress-state').value = 'blocked';
  await ui.get('progress-form').submit();
  assert.equal(ui.requests.length, 0);
  assert.match(ui.get('progress-status').textContent, /blocking/);
  ui.get('progress-close').onclick();
  assert.equal(ui.get('progress-editor').hidden, true);
  assert.equal(JSON.parse(ui.storage.get(key)).fields.state, 'blocked');
  ui.run('progressAccess(false)');
  await ui.get('progress-form').submit();
  assert.equal(ui.requests.length, 0);
  const bad = client(new Map([[key, '{not-json']]));
  await open(bad);
  assert.equal(bad.storage.get(key), '{not-json');
  assert.equal(bad.get('progress-save').disabled, true);
  assert.equal(bad.get('progress-storage-reset').hidden, false);
  await flush();
});

test('roles restore with the draft and submit once; clearing all roles is explicit', async () => {
  const ui = client();
  await open(ui);
  edit(ui);
  ui.get('progress-owner').value = ' Mira ';
  ui.get('progress-reviewer').value = '<b>Quality team</b>';
  ui.get('progress-recipient').value = 'Nico';
  ui.get('progress-form').input();
  const restored = client(ui.storage);
  await open(restored);
  assert.equal(restored.get('progress-recipient').value, 'Nico');
  const saving = restored.get('progress-form').submit();
  assert.deepEqual(restored.requests[0].body.note.responsibility, {
    owner: 'Mira',
    reviewer: '<b>Quality team</b>',
    recipient: 'Nico',
  });
  restored.requests.shift().resolve({ alreadyRecorded: false });
  await saving;
  assert.equal(restored.storage.has(key), false);
  await open(
    restored,
    preview({
      checkpoint: {
        note: {
          state: 'active',
          summary: 'Saved',
          next: 'Review',
          blockers: [],
          focus: 'build',
          responsibility: { owner: 'Mira' },
        },
      },
    }),
  );
  assert.equal(restored.get('progress-owner').value, 'Mira');
  restored.get('progress-owner').value = '';
  const clearing = restored.get('progress-form').submit();
  assert.deepEqual(restored.requests[0].body.note.responsibility, {});
  restored.requests.shift().resolve({});
  await clearing;
});

test('a pre-role draft preserves saved responsibility, while a pre-role uncertain submission replays exactly', async () => {
  const fields = {
    state: 'active',
    summary: 'Original text',
    next: 'Review',
    blockers: '',
    focus: 'build',
  };
  const pending = { ...basis, note: { ...fields, blockers: [] } };
  for (const uncertain of [false, true]) {
    const storage = new Map([
      [key, JSON.stringify({ version: 1, fields, basis, pending: uncertain ? pending : null })],
    ]);
    const ui = client(storage);
    await open(
      ui,
      preview({
        checkpoint: { note: { ...pending.note, responsibility: { owner: 'Saved owner' } } },
      }),
    );
    assert.equal(ui.get('progress-owner').value, 'Saved owner');
    assert.equal(ui.requests.length, 0);
    ui.get('progress-close').onclick();
    assert.equal(JSON.parse(storage.get(key)).version, 2);
    const restored = client(storage);
    await open(restored);
    const saving = restored.get('progress-form').submit();
    const request = restored.requests.shift();
    if (uncertain) assert.deepEqual(request.body, pending);
    else assert.deepEqual(request.body.note.responsibility, { owner: 'Saved owner' });
    request.resolve({ alreadyRecorded: uncertain });
    await saving;
  }
});

test('conflicting role changes show the newest assignment without replacing the draft assignment', async () => {
  const ui = client();
  await open(ui);
  edit(ui);
  ui.get('progress-owner').value = 'My draft owner';
  const saving = ui.get('progress-form').submit();
  ui.requests.shift().reject(Object.assign(new Error('changed'), { status: 409 }));
  await saving;
  const reading = ui.get('progress-read-latest').onclick();
  ui.requests.shift().resolve(
    preview({
      expectedSequence: 1,
      expectedPreviousDigest: 'b'.repeat(64),
      checkpoint: {
        createdAt: '2026-01-01T00:00:00Z',
        note: {
          summary: 'Saved by someone else',
          next: 'Review',
          blockers: [],
          responsibility: { owner: '<i>Other owner</i>' },
        },
      },
    }),
  );
  await reading;
  assert.match(ui.get('progress-latest-text').textContent, /Owner: <i>Other owner<\/i>/);
  assert.equal(ui.get('progress-owner').value, 'My draft owner');
  assert.equal(ui.get('progress-save').disabled, false);
  assert.equal(ui.requests.length, 0);
});

test('malformed pending role drafts are retained but cannot silently dispatch', async () => {
  const fields = {
    state: 'active',
    summary: 'Original text',
    next: 'Review',
    blockers: '',
    focus: 'build',
    owner: '',
    reviewer: '',
    recipient: '',
  };
  for (const pending of [
    null,
    { ...basis, note: null },
    {
      ...basis,
      note: {
        state: 'active',
        summary: fields.summary,
        next: fields.next,
        blockers: [],
        focus: 'build',
        responsibility: { owner: 'Unmatched hidden owner' },
      },
    },
  ]) {
    if (pending === null) continue;
    const original = JSON.stringify({ version: 2, fields, basis, pending });
    const ui = client(new Map([[key, original]]));
    await open(ui);
    assert.equal(ui.get('progress-save').disabled, true);
    assert.equal(ui.storage.get(key), original);
    await ui.get('progress-form').submit();
    assert.equal(ui.requests.length, 0);
  }
});

test('restored uncertain save remains recoverable when the overview read fails', async () => {
  const ui = client();
  await open(ui);
  edit(ui);
  ui.get('progress-owner').value = 'Mira';
  const saving = ui.get('progress-form').submit(),
    original = ui.requests.shift();
  original.reject(new Error('Disconnected'));
  await saving;
  const restored = client(ui.storage),
    opening = restored.get('progress-open').onclick();
  restored.requests.shift().reject(new Error('Overview unavailable'));
  await opening;
  assert.equal(restored.get('progress-save').disabled, false);
  assert.equal(restored.get('progress-fields').disabled, true);
  assert.equal(restored.requests.length, 0);
  const retry = restored.get('progress-form').submit();
  assert.deepEqual(restored.requests[0].body, original.body);
  restored.requests.shift().resolve({ alreadyRecorded: true });
  await retry;
  assert.equal(restored.storage.has(key), false);
});

test('legacy draft migration waits for readable current roles across a failed read and another reload', async () => {
  const fields = {
    state: 'active',
    summary: 'My old draft',
    next: 'Review',
    blockers: '',
    focus: 'build',
  };
  const ui = client(new Map([[key, JSON.stringify({ version: 1, fields, basis, pending: null })]]));
  const opening = ui.get('progress-open').onclick();
  ui.requests.shift().reject(new Error('Unavailable'));
  await opening;
  assert.equal(ui.get('progress-fields').disabled, true);
  ui.get('progress-close').onclick();
  assert.equal(JSON.parse(ui.storage.get(key)).version, 1);
  const restored = client(ui.storage),
    retryOpen = restored.get('progress-open').onclick();
  restored.requests.shift().reject(new Error('Still unavailable'));
  await retryOpen;
  const reading = restored.get('progress-read-latest').onclick();
  restored.requests.shift().resolve(
    preview({
      checkpoint: {
        createdAt: '2026-01-01T00:00:00Z',
        note: { ...fields, blockers: [], responsibility: { owner: 'Saved owner' } },
      },
    }),
  );
  await reading;
  assert.equal(restored.get('progress-summary').value, 'My old draft');
  assert.equal(restored.get('progress-owner').value, 'Saved owner');
  assert.equal(restored.get('progress-fields').disabled, false);
  const saving = restored.get('progress-form').submit();
  assert.deepEqual(restored.requests[0].body.note.responsibility, { owner: 'Saved owner' });
  restored.requests.shift().resolve({});
  await saving;
});

test('reading and saving are distinct, and a loaded blocked checkpoint keeps its recorded state', async () => {
  const ui = client();
  const opening = ui.get('progress-open').onclick();
  assert.equal(ui.get('progress-save').textContent, 'Reading…');
  assert.equal(ui.get('progress-save').disabled, true);
  assert.equal(ui.get('progress-fields').disabled, true);
  assert.equal(ui.get('progress-state').value, '', 'No active state is fabricated before the read');
  assert.deepEqual(ui.draftResets, []);
  const request = ui.requests.shift();
  assert.equal(request.body, undefined);
  request.resolve(
    preview({
      checkpoint: {
        note: {
          state: 'blocked',
          summary: 'Waiting for access',
          next: 'Continue after access is available',
          blockers: ['Access unavailable'],
          focus: 'build',
        },
      },
    }),
  );
  await opening;
  assert.equal(ui.get('progress-state').value, 'blocked');
  assert.equal(ui.get('progress-blockers').value, 'Access unavailable');
  assert.equal(ui.get('progress-save').textContent, 'Save progress');
  assert.deepEqual(ui.draftResets, ['progress-form']);
  assert.equal(ui.storage.has(key), false);
  assert.equal(ui.requests.length, 0);
  const saving = ui.get('progress-form').submit();
  assert.equal(ui.get('progress-save').textContent, 'Saving…');
  assert.equal(ui.requests[0].body.note.state, 'blocked');
  ui.requests.shift().resolve({});
  await saving;
});

test('an initial read failure leaves fields unbound and retry loads saved progress without writing a draft', async () => {
  const ui = client();
  const opening = ui.get('progress-open').onclick();
  ui.requests.shift().reject(new Error('Unavailable'));
  await opening;
  assert.equal(ui.get('progress-fields').disabled, true);
  assert.equal(ui.get('progress-save').disabled, true);
  assert.equal(ui.run('progressBasis'), null);
  assert.deepEqual(ui.draftResets, []);
  assert.equal(ui.storage.has(key), false);
  const reading = ui.get('progress-read-latest').onclick();
  assert.equal(ui.get('progress-save').textContent, 'Reading…');
  ui.requests.shift().resolve(
    preview({
      checkpoint: {
        createdAt: '2026-01-01T00:00:00Z',
        note: {
          state: 'blocked',
          summary: 'Saved blocker',
          next: 'Resolve blocker',
          blockers: ['Dependency'],
          focus: 'verify',
        },
      },
    }),
  );
  await reading;
  assert.equal(ui.get('progress-state').value, 'blocked');
  assert.equal(ui.get('progress-summary').value, 'Saved blocker');
  assert.equal(ui.get('progress-fields').disabled, false);
  assert.equal(ui.get('progress-save').textContent, 'Save progress');
  assert.deepEqual(ui.draftResets, ['progress-form']);
  assert.equal(ui.storage.has(key), false);
  assert.equal(ui.requests.length, 0);
});

test('a conflicting active draft is labelled restored and never replaced by a newer blocked checkpoint', async () => {
  const first = client();
  await open(first);
  edit(first);
  const original = first.storage.get(key);
  const ui = client(first.storage);
  await open(
    ui,
    preview({
      expectedSequence: 1,
      expectedPreviousDigest: 'b'.repeat(64),
      checkpoint: {
        createdAt: '2026-01-01T00:00:00Z',
        note: {
          state: 'blocked',
          summary: 'New blocked record',
          next: 'Resolve blocker',
          blockers: ['Dependency'],
          focus: 'build',
        },
      },
    }),
  );
  assert.equal(
    ui.get('progress-state').value,
    'active',
    'This is the retained draft, not the loaded checkpoint',
  );
  assert.match(ui.get('progress-status').textContent, /draft is restored/);
  assert.match(ui.get('progress-latest-text').textContent, /New blocked record/);
  assert.match(ui.get('progress-latest-text').textContent, /Status: Blocked/);
  assert.equal(ui.get('progress-save').disabled, true);
  assert.deepEqual(ui.draftResets, []);
  assert.equal(ui.storage.get(key), original);
  const oldBasis = JSON.stringify(ui.run('progressBasis'));
  const reading = ui.get('progress-read-latest').onclick();
  ui.requests.shift().reject(new Error('Unavailable'));
  await reading;
  assert.equal(JSON.stringify(ui.run('progressBasis')), oldBasis);
  assert.equal(ui.get('progress-summary').value, 'Completed empty state');
  assert.equal(ui.get('progress-save').disabled, true);
  assert.deepEqual(ui.draftResets, []);
  assert.equal(ui.requests.length, 0);
});

test('progress status starts with a noncommittal placeholder in both languages', () => {
  for (const locale of ['en', 'zh-CN']) {
    const html = reviewProgressHtml(locale);
    assert.match(html, /<select id="progress-state" required><option value="" disabled selected>/);
    assert.doesNotMatch(html, /<option value="active" selected>/);
  }
});

test('reopening after a failed initial read clears the read conflict only after loading a fresh basis', async () => {
  const ui = client();
  const opening = ui.get('progress-open').onclick();
  ui.requests.shift().reject(new Error('Unavailable'));
  await opening;
  ui.get('progress-close').onclick();
  assert.equal(ui.storage.has(key), false);
  const retry = ui.get('progress-open').onclick();
  assert.equal(ui.get('progress-save').disabled, true);
  ui.requests.shift().resolve(preview());
  await retry;
  assert.equal(ui.get('progress-save').disabled, false);
  assert.equal(ui.get('progress-state').value, 'active');
  assert.deepEqual(ui.draftResets, ['progress-form']);
  assert.equal(ui.requests.length, 0);
});
