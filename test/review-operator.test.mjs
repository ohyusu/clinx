import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render } from '../dist/output.js';
import { evaluate } from '../dist/verify.js';
import { Finding } from '../dist/schema.js';
import { snapshot } from '../dist/operations/snapshot.js';
import { inspectSnapshot } from '../dist/operations/health.js';
import {
  personal,
  content,
  open,
  deliver,
  request,
  target,
  record,
  observe,
  goal,
} from './helpers.mjs';
test('a review declaration is not a producer, an automated result or a decision', async (t) => {
  const { api, dir } = await personal(t);
  const review = { ...goal, checks: goal.checks.map((c) => ({ ...c, method: 'review' })) };
  const r = await deliver(api, await open(api, review));
  const first = { ...observe(content()), operator: 'agent' };
  const command = request('record', { ...target(r), items: [first] });
  await assert.rejects(api.apply(command), { code: 'OPERATOR' });
  await assert.rejects(record(api, r, [first]), { code: 'OPERATOR' });
  await assert.rejects(record(api, r, [{ ...first, operator: 'unclassified' }], 'manual'));
  assert.equal((await api.result('w')).work.seq, r.seq);
  await record(api, r, [first, observe(content(), 'query')], 'manual');
  const result = await api.result('w');
  const list = result.cells.flatMap((c) => c.facts);
  assert.equal(list[0].operator, 'agent');
  assert.equal(list[0].method, 'review');
  assert.equal(list[0].producer, 'self');
  assert.equal(list[1].operator, undefined);
  assert(!result.accepted);
  const words = render(result, false);
  assert(words.includes('operator (self-reported): agent'));
  assert(words.includes('operator (self-reported): unspecified'));
  assert(!Finding.safeParse({ ...list[0], method: 'automated' }).success);
  const actor = await api.me();
  const evidence = new Set();
  for (const operator of ['agent', 'assisted', 'human', undefined]) {
    const current = { ...list[0], operator };
    const view = evaluate(
      {
        work: result.work,
        content: result.content,
        now: Date.now(),
        findings: [current, list[1]],
        issues: [],
        opinions: [],
        complete: true,
        revoked: new Set(),
      },
      actor,
    );
    assert(!view.accepted);
    assert.equal(view.passing, 2);
    evidence.add(view.evidence);
  }
  assert.equal(evidence.size, 4);
  inspectSnapshot(await snapshot({ state: dir }));
});
