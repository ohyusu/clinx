import assert from 'node:assert/strict';
import test from 'node:test';
import { newId } from '../dist/identity.js';
import { initPersonal } from '../dist/storage/access.js';
import { TeamDatabase } from '../dist/storage/database.js';
import { Workspace } from '../dist/task.js';
import {
  content,
  deliver,
  observe,
  open,
  opinion,
  personal,
  record,
  request,
  target,
} from './helpers.mjs';

async function fixture(t) {
  const clock = () => 1000;
  let api;
  if (process.env.CLINX_TEST_POSTGRES) {
    const db = await TeamDatabase.open(process.env.CLINX_TEST_POSTGRES, true);
    t.after(() => db.close());
    const project = newId();
    await initPersonal(db, project);
    api = new Workspace(db, project, { mode: 'personal' }, clock);
  } else {
    api = (await personal(t, clock)).api;
  }
  let receipt = await deliver(api, await open(api));
  const append = async (count, item) => {
    for (let offset = 0; offset < count; offset += 256) {
      const items = Array.from({ length: Math.min(256, count - offset) }, (_, i) =>
        item(offset + i),
      );
      receipt = await record(api, receipt, items);
    }
    return receipt;
  };
  return { api, append };
}
const page = observe(content(), 'page', 'pass', 1000);
const query = observe(content(), 'query', 'pass', 1000);
const failed = observe(content(), 'page', 'fail', 1000);
function partial(view) {
  assert.equal(view.complete, false);
  assert.equal(view.ready, false);
  assert.equal(view.accepted, false);
  assert.equal(view.passing, 0);
  assert.equal(
    view.cells.reduce((n, c) => n + c.facts.length + c.excluded.length, 0),
    2048,
  );
  return view.cells;
}

test('the first overflow record can contradict an otherwise complete passing window', async (t) => {
  const { api, append } = await fixture(t);
  await append(2048, (i) => (i === 0 ? page : query));
  const full = await api.result('w');
  assert.equal(full.complete, true);
  assert.equal(full.ready, true);
  assert.equal(full.passing, 2);
  const last = await append(1, () => failed);
  const view = await api.result('w');
  const [web, service] = partial(view);
  assert.equal(web.state, 'conflict');
  assert.deepEqual(
    web.facts.map((f) => f.outcome),
    ['pass', 'fail'],
  );
  assert.equal(service.state, 'unknown');
  assert.equal(view.action, 'investigate-conflict');
  await assert.rejects(
    api.apply(
      request('review', { ...target(last), evidence: view.evidence, opinions: [opinion('query')] }),
    ),
    { code: 'MISSING_EVIDENCE' },
  );
});

test('large windows retain early and late failures and exclude a wrong build in the same batch', async (t) => {
  const { api, append } = await fixture(t);
  const wrong = observe(content('other'), 'page', 'pass', 1000);
  const queryFail = observe(content(), 'query', 'fail', 1000);
  await append(5000, (i) =>
    i === 0 ? failed : i === 4998 ? wrong : i === 4999 ? queryFail : query,
  );
  const [web, service] = partial(await api.result('w'));
  assert.equal(web.state, 'fail');
  assert.equal(web.excluded[0].reason, 'wrong-components');
  assert.equal(service.state, 'conflict');
  assert.equal(service.facts.at(-1).outcome, 'fail');
  assert.equal(service.facts.filter((f) => f.outcome === 'fail').length, 1);
});

test('an unread middle stays unknown and full history still contains the missing failure', async (t) => {
  const { api, append } = await fixture(t);
  await append(5000, (i) => (i === 2500 ? failed : page));
  const view = await api.result('w');
  assert.ok(partial(view).every((c) => c.state === 'unknown'));
  assert.equal(view.action, 'finish-reading');
  const rows = (await api.history('w')).items.flatMap(({ command }) => command.items ?? []);
  assert.equal(rows.length, 5000);
  assert.equal(rows[2500].outcome, 'fail');
});
