import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, cli } from './helpers.mjs';

const id = '88888888-8888-4888-8888-888888888888';
test('candidate producer CLI rejects mixed, repeated or incomplete native selectors before any archive is created', async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const contract = await readFile(join(root, 'clinx/tasks/change/contract.json'), 'utf8');
  const cases = [
    [[], /Choose --record or --delivery/],
    [['--record', id, '--delivery', id], /Choose --record or --delivery/],
    [['--record', id, '--turn', 'native-1'], /--turn requires --delivery/],
    [['--delivery', id, '--delivery', id], /Use --delivery only once/],
    [['--delivery', id, '--turn', 'one', '--turn', 'two'], /Use --turn only once/],
    [['--record', id, '--record', id], /Use --record only once/],
  ];
  for (const [args, message] of cases) {
    const result = cli(root, 'candidate', 'producer', 'change', ...args);
    assert.notEqual(result.status, 0);
    assert.match([JSON.stringify(result.out), result.err].join('\n'), message);
  }
  assert.equal(await readFile(join(root, 'clinx/tasks/change/contract.json'), 'utf8'), contract);
  await assert.rejects(access(join(root, '.clinx')), { code: 'ENOENT' });
});
test('candidate producer help explains actual native turn identity without selecting the latest work', async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = cli(root, 'candidate', 'producer', '--help');
  assert.equal(result.status, 0);
  const value = JSON.stringify(result.out);
  assert.match(value, /--delivery/);
  assert.match(value, /--turn/);
  assert.match(value, /exactly one observed in-progress turn/);
  assert.match(value, /No latest-turn selection/);
});
