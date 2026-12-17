import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareCommand } from '../dist/prepare.js';
import { bytesHash } from '../dist/identity.js';
import { personal, goal, content, observe, open, deliver } from './helpers.mjs';

async function review(t) {
  const { api } = await personal(t);
  const agreed = { ...goal, checks: goal.checks.map((c) => ({ ...c, method: 'review' })) };
  const build = content();
  await deliver(api, await open(api, agreed), build);
  const view = await api.result('w');
  const prepare = (data) => prepareCommand(view, 'observed', 'manual', data).command;
  const row = observe(build);
  return { api, prepare, row };
}

test('manual observations identify the malformed loaded entry and explain the required component keys', async (t) => {
  const { row, prepare } = await review(t);
  const { id, artifact } = row.loaded[0];
  const bad = { component: id, artifact };
  for (const [data, position] of [
    [{ ...row, loaded: [bad] }, 'Observation 1 loaded[0]'],
    [
      [
        row,
        {
          ...row,
          loaded: [
            { id, artifact },
            { id: 'other', artifact: 'private text' },
          ],
        },
      ],
      'Observation 2 loaded[1]',
    ],
    [{ ...row, loaded: undefined }, 'Observation 1 loaded'],
    [{ ...row, loaded: { id, artifact } }, 'Observation 1 loaded'],
  ]) {
    assert.throws(
      () => prepare(data),
      (error) => {
        assert.equal(error.code, 'INVALID');
        assert.ok(error.message.startsWith(position));
        assert.match(error.message, /{id, artifact}.*SHA-256.*64 lowercase hex/);
        assert.match(error.message, /\[\] only/);
        assert.doesNotMatch(error.message, /private text/);
        return true;
      },
    );
  }
  assert.throws(() => prepare({ ...row, outcome: 'maybe' }), { name: 'ZodError' });
});

test('offline preparation never guesses loaded bytes and retains wrong versions for explicit exclusion', async (t) => {
  const { api, row, prepare } = await review(t);
  assert.deepEqual(prepare(row).items, [row]);
  assert.deepEqual(prepare({ ...row, loaded: [] }).items[0].loaded, []);
  const actual = [{ id: row.loaded[0].id, artifact: bytesHash('prior version') }];
  const command = prepare({ ...row, loaded: actual });
  assert.deepEqual(command.items[0].loaded, actual);
  await api.observe(command, 'manual');
  const result = await api.result('w');
  const cell = result.cells.find((item) => item.check === row.check);
  assert.equal(cell.excluded[0].reason, 'wrong-components');
  assert.deepEqual(cell.excluded[0].fact.loaded, actual);
  assert.equal(result.passing, 0);
});
