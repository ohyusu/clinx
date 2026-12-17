import test from 'node:test';
import assert from 'node:assert/strict';
import { createContext, runInContext } from 'node:vm';
import { planDraftScript } from '../dist/review-plan-draft-ui.js';

const fields = () => ({
  claims: 'local\n',
  defaultClaim: 'local',
  reason: 'unfinished ',
  obligations: [
    {
      id: 'part-',
      description: 'incomplete\n',
      claims: 'local\n',
      kind: 'external',
      external: '  preserve whitespace ',
      checks: ['previous'],
    },
  ],
});
const saved = (changes = {}) => ({
  version: 1,
  taskId: 'first',
  contractDigest: 'a'.repeat(64),
  configDigest: 'b'.repeat(64),
  fields: fields(),
  pending: false,
  ...changes,
});
function client(
  data = null,
  { writable = true, failRead = false, failWrite = false, failRemove = false } = {},
) {
  const elements = new Map(),
    storage = new Map(),
    rows = [];
  const get = (id) => {
    if (!elements.has(id))
      elements.set(id, {
        value: '',
        textContent: '',
        checked: false,
        hidden: false,
        disabled: false,
        classList: { toggle() {} },
        addEventListener() {},
        replaceChildren() {
          rows.length = 0;
        },
      });
    return elements.get(id);
  };
  const loaded = {
    task: { id: 'first', claims: ['local'], defaultClaim: 'local', obligations: [] },
    contractDigest: 'a'.repeat(64),
    configDigest: 'b'.repeat(64),
    allowTaskWrites: writable,
  };
  const context = createContext({
    TextEncoder,
    JSON,
    Set,
    Map,
    Object,
    Error,
    loaded,
    busy: false,
    token: 'session-one',
    base: '/tasks/first',
    $: get,
    say: (en) => en,
    fields: fields(),
    rows,
    sessionStorage: {
      getItem(key) {
        if (failRead) throw Error('unavailable');
        return storage.get(key) ?? null;
      },
      setItem(key, value) {
        if (failWrite) throw Error('quota');
        storage.set(key, value);
      },
      removeItem(key) {
        if (failRemove) throw Error('remove failed');
        storage.delete(key);
      },
    },
    invalidate() {
      get('save').disabled = true;
    },
    message(text) {
      get('message').textContent = text;
    },
    addObligation(item, row) {
      rows.push(row);
    },
    setBusy(value) {
      context.busy = value;
      runInContext('draftControls()', context);
    },
  });
  runInContext(planDraftScript, context);
  runInContext('rawPlanFields=()=>fields', context);
  const key = runInContext('planDraftKey()', context);
  if (data !== null) storage.set(key, typeof data === 'string' ? data : JSON.stringify(data));
  return { get, storage, rows, loaded, key, run: (source) => runInContext(source, context) };
}

test('plan draft is optional, preserves incomplete edits, and remains task/session scoped', () => {
  const c = client();
  assert.equal(c.run('persistPlanDraft()'), true);
  assert.equal(c.storage.size, 0);
  c.get('draft-remember').checked = true;
  assert.equal(c.run('persistPlanDraft()'), true);
  assert.deepEqual(JSON.parse(c.storage.get(c.key)).fields, fields());
  c.run('readPlanDraft()');
  assert.equal(c.run('draftHeld'), true);
  assert.equal(c.get('claims').value, '');
  c.run('restorePlanDraft()');
  assert.equal(c.get('claims').value, 'local\n');
  assert.equal(c.rows[0].external, '  preserve whitespace ');
  assert.equal(c.get('save').disabled, true);
  c.run("loaded.task.id='second';base='/tasks/second';readPlanDraft()");
  assert.equal(c.run('draftHeld'), false);
  assert.ok(c.storage.has(c.key));
  c.run("loaded.task.id='first';base='/tasks/first';token='session-two';readPlanDraft()");
  assert.equal(c.run('draftHeld'), false);
  assert.ok(c.storage.has(c.key));
});

test('changed agreement/configuration and uncertain saves require explicit comparison before rebasing edits', () => {
  for (const change of [
    { contractDigest: 'c'.repeat(64) },
    { configDigest: 'c'.repeat(64) },
    { pending: true },
  ]) {
    const c = client(saved(change));
    c.run('readPlanDraft()');
    assert.equal(c.get('draft-review-row').hidden, false);
    assert.equal(c.get('draft-restore').disabled, true);
    const before = c.storage.get(c.key);
    c.run('restorePlanDraft()');
    assert.equal(c.storage.get(c.key), before);
    assert.equal(c.rows.length, 0);
    c.get('draft-reviewed').checked = true;
    c.run('draftControls();restorePlanDraft()');
    const next = JSON.parse(c.storage.get(c.key));
    assert.equal(next.contractDigest, c.loaded.contractDigest);
    assert.equal(next.configDigest, c.loaded.configDigest);
    assert.equal(next.pending, false);
    assert.equal(c.get('save').disabled, true);
    assert.deepEqual(next.fields, fields());
  }
  const readonly = client(saved(), { writable: false });
  readonly.run('readPlanDraft();restorePlanDraft()');
  assert.equal(readonly.rows.length, 0);
  assert.equal(readonly.get('draft-restore').disabled, true);
});

test('invalid or foreign drafts are retained for explicit disposal and cannot become editing authority', () => {
  for (const data of [
    '{broken',
    saved({ taskId: 'other' }),
    saved({ unexpected: 'field' }),
    saved({ pending: 'false' }),
    'x'.repeat(256 * 1024 + 1),
  ]) {
    const c = client(data),
      before = c.storage.get(c.key);
    c.run('readPlanDraft();restorePlanDraft()');
    assert.equal(c.run('draftHeld'), true);
    assert.equal(c.get('draft-restore').disabled, true);
    assert.equal(c.storage.get(c.key), before);
    assert.equal(c.rows.length, 0);
    c.run('forgetPlanDraft()');
    assert.equal(c.storage.has(c.key), false);
  }
});

test('storage failures do not discard retained drafts or claim retention succeeded', () => {
  const blocked = client(saved(), { failWrite: true });
  blocked.get('draft-remember').checked = true;
  const before = blocked.storage.get(blocked.key);
  assert.equal(blocked.run('planPending=true;persistPlanDraft()'), false);
  assert.equal(blocked.storage.get(blocked.key), before);
  assert.match(blocked.get('draft-status').textContent, /retention failed/);
  const read = client(saved(), { failRead: true });
  read.run('readPlanDraft()');
  assert.equal(read.run('draftHeld'), false);
  assert.match(read.get('draft-status').textContent, /storage unavailable/);
  const remove = client(saved({ pending: true }), { failRemove: true });
  remove.run('readPlanDraft()');
  assert.equal(remove.run('forgetPlanDraft()'), false);
  assert.ok(remove.storage.has(remove.key));
  assert.equal(remove.run('draftHeld'), true);
});
