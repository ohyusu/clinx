import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareCommand, submission } from '../dist/prepare.js';
import {
  content,
  deliver,
  goal,
  observe,
  open,
  opinion,
  personal,
  record,
  request,
  target,
} from './helpers.mjs';
import { digest } from '../dist/identity.js';

async function setup(t) {
  let now = 1_000_000;
  const { api } = await personal(t, () => ++now);
  const checks = goal.checks.map((c) => ({
    ...c,
    category: c.id === 'query' ? 'explore' : 'required',
  }));
  const a = content();
  const start = await deliver(api, await open(api, { ...goal, checks }), a);
  const issued = await api.apply(
    request('feedback', {
      ...target(start),
      issue: {
        description: 'Wrong city',
        check: 'page',
        combination: 'local',
        reproduction: { before: 'Chosen', steps: ['Filter'], after: 'Empty list' },
      },
    }),
  );
  const b = content('B');
  const next = await deliver(api, issued, b);
  await record(api, next, [observe(b, 'page', 'pass', ++now), observe(b, 'query', 'pass', ++now)]);
  const view = await api.result('w');
  const issue = view.issues[0];
  const close = {
    issueId: issue.id,
    reason: 'Repeated in the same city',
    event: issue.retest.event,
  };
  return { api, view, close };
}

test('offline preparation preserves the exact retest point, rejects mixed snapshots and never changes projects or channels', async (t) => {
  const { api, view, close } = await setup(t);
  const propose = (v = view, c = close) => prepareCommand(v, 'confirmed', 'close', c);
  const sealed = propose();
  assert.deepEqual(sealed.command.confirmed, {
    event: close.event,
    finding: digest(view.cells[0].facts[0]),
  });
  for (const tamper of [
    (v) => (v.work.project = 'invalid/'),
    (v) => v.work.window++,
    (v) => (v.work.archived = true),
    (v) => (v.content.components[0].artifact = digest('other')),
    (v) => (v.cells[0].criterion.expect = 'Different expectation'),
    (v) => (v.cells[0].facts[0].actual = 'Other report'),
    (v) => (v.cells[0].state = 'conflict'),
    (v) => v.cells.splice(1),
    (v) => v.cells.push(v.cells[0]),
    (v) => (v.issues[0].retest.state = 'waiting'),
    (v) => (v.issues[0].retest.factIndex = 1),
    (v) => (v.issues[0].retest.candidate = digest('stale')),
    (v) => (v.complete = false),
  ]) {
    const copy = structuredClone(view);
    tamper(copy);
    assert.throws(() => propose(copy), String(tamper));
  }
  assert.throws(() => propose(view, { ...close, event: close.event - 1 }));
  assert.throws(() => submission(sealed, 'elsewhere', 'apply'));
  assert.throws(() => submission(sealed, 'local', 'manual'));
  assert.throws(() => submission({ ...sealed, via: 'manual' }, 'local', 'manual'));
  assert.throws(() => prepareCommand(view, 'unchanged', 'deliver', view.content));
  assert.throws(() => prepareCommand(view, 'record', 'manual', observe(content('B'))));
  assert.deepEqual(await api.result('w'), view);
  const receipt = await api.apply(submission(sealed, 'local', 'apply'));
  assert.deepEqual(receipt.retest, sealed.command.confirmed);
});
test('review accepts only explicit choices, attaches exploratory evidence per item and preserves a late rejection', async (t) => {
  const { view, api, close } = await setup(t);
  const review = (r, items) => prepareCommand(r, 'opinion', 'review', items);
  assert.throws(() => review(view, [opinion('page')]));
  await api.apply(prepareCommand(view, 'closed', 'close', close).command);
  const current = await api.result('w');
  for (const items of [
    [],
    [opinion('page'), opinion('page')],
    [opinion('else')],
    [{ ...opinion('query'), cellEvidence: digest('other') }],
    [{ ...opinion('query'), stance: undefined }],
  ])
    assert.throws(() => review(current, items));
  assert.throws(() => review({ ...current, mayReview: false }, [opinion('page')]));
  const reviewed = review(current, [opinion('page'), opinion('query', 'reject')]);
  assert.deepEqual(reviewed.command.opinions, [
    opinion('page'),
    { ...opinion('query', 'reject'), cellEvidence: current.cells[1].cellEvidence },
  ]);
  assert.equal(reviewed.command.evidence, current.evidence);
  await api.apply(reviewed.command);
  const result = await api.result('w');
  assert(result.accepted);
  assert.equal(result.cells[1].opinion.stance, 'reject');
});
