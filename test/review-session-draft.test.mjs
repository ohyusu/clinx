import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { sessionDraftScript } from '../dist/review-session-draft.js';

function fixture() {
  const values = new Map(),
    notices = [],
    state = { failure: null };
  const context = vm.createContext({
    sessionStorage: {
      getItem: (key) => {
        if (state.failure === 'read') throw Error();
        return values.get(key) ?? null;
      },
      setItem: (key, value) => {
        if (state.failure === 'save') throw Error();
        values.set(key, value);
      },
      removeItem: (key) => {
        if (state.failure === 'clear') throw Error();
        values.delete(key);
      },
    },
    notice: (...args) => notices.push(args),
  });
  vm.runInContext(sessionDraftScript, context);
  const store = (scope = 'token:task:operation') =>
    vm.runInContext(
      "sessionDraftStore('test'," +
        JSON.stringify(scope) +
        ",v=>draftKeys(v,['version','text'])&&v.version===1&&typeof v.text==='string',notice)",
      context,
    );
  return { values, notices, state, store };
}

test('drafts are scoped to the review session, task and operation and never copy into a different scope', () => {
  const f = fixture(),
    a = f.store();
  assert.equal(a.read(), null);
  assert.equal(a.save({ version: 1, text: 'literal <img>\n原文' }), true);
  assert.equal(f.store().read().text, 'literal <img>\n原文');
  for (const scope of ['other:task:operation', 'token:other:operation', 'token:task:other'])
    assert.equal(f.store(scope).read(), null);
  assert.equal(a.clear(), true);
  assert.equal(a.read(), null);
});

test('malformed, oversized and foreign-shaped stored drafts are preserved and cannot be overwritten until explicitly cleared', () => {
  for (const raw of [
    '{bad',
    JSON.stringify({ version: 2, text: 'old' }),
    ' '.repeat(256 * 1024 + 1),
    JSON.stringify({ version: 1, text: 'x', pending: 'unexpected' }),
  ]) {
    const f = fixture(),
      a = f.store();
    f.values.set('clinx-text-draft:test:token:task:operation', raw);
    assert.equal(a.read(), null);
    assert.equal(a.save({ version: 1, text: 'new' }), false);
    assert.equal([...f.values.values()][0], raw);
    assert.deepEqual(f.notices[0], ['read', true]);
    assert.equal(a.clear(), true);
    assert.equal(a.save({ version: 1, text: 'new' }), true);
  }
});

test('storage failures retain the last stored version and report the exact failed action', () => {
  const f = fixture(),
    a = f.store();
  a.save({ version: 1, text: 'old' });
  f.state.failure = 'save';
  assert.equal(a.save({ version: 1, text: 'new' }), false);
  assert.deepEqual(f.notices.at(-1), ['save', true]);
  f.state.failure = null;
  assert.equal(a.read().text, 'old');
  f.state.failure = 'clear';
  assert.equal(a.clear(), false);
  assert.deepEqual(f.notices.at(-1), ['clear', true]);
  f.state.failure = 'read';
  assert.equal(a.read(), null);
  assert.deepEqual(f.notices.at(-1), ['read', true]);
  f.state.failure = null;
  assert.equal(a.save({ version: 1, text: 'new' }), false);
  assert.equal([...f.values.values()].length, 1);
});
