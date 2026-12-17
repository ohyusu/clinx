import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import {
  personal,
  open,
  deliver,
  content,
  request,
  target,
  observe,
  record,
  goal,
} from './helpers.mjs';
import { previewProbe, runProbe } from '../dist/probe.js';
import { digest } from '../dist/identity.js';

test('an interrupted observation blocks further effects until an explicit reconciliation, never redelivers', async (t) => {
  const { api } = await personal(t);
  let r = await deliver(api, await open(api));
  r = await record(api, r, [observe(content()), observe(content(), 'query')]);
  const intent = request('reserve', {
    ...target(r),
    operation: 'lookup-1',
    approval: digest('approved'),
  });
  await assert.rejects(api.apply(intent));
  r = await api.reserveProbe(intent);
  const snapshot = await api.result('w');
  assert.equal(snapshot.action, 'lookup-original');
  assert.equal(snapshot.ready, false);
  await assert.rejects(api.reserveProbe(intent));
  await assert.rejects(api.apply(request('archive', { expected: r.seq, reason: 'in flight' })));
  await assert.rejects(api.apply(request('record', { ...target(r), items: [observe(content())] })));
  const reconcile = request('reconcile', {
    ...target(r),
    reason: 'Original process stopped. No pending effects',
    operation: 'lookup-1',
    confirmedStopped: true,
  });
  await assert.rejects(api.apply({ ...reconcile, confirmedStopped: false }));
  r = await api.apply(reconcile);
  assert.equal(r.window, 2);
  assert.equal((await api.result('w')).passing, 0);
});
test('a racing observer cannot duplicate an approved probe', async (t) => {
  const server = createServer();
  let calls = 0;
  server.on('request', (req, res) => {
    calls++;
    res.writeHead(200, {
      'X-Artifact': content().components[0].artifact,
      'X-Instance': 'consumer-one',
    });
    res.end('{"count":1}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const input = {
    ...goal,
    checks: goal.checks.slice(1),
    combinations: [{ ...goal.combinations[0], checks: ['query'] }],
  };
  const { api } = await personal(t);
  const r = await deliver(api, await open(api, input));
  const plan = {
    base: 'http://127.0.0.1:' + server.address().port,
    rev: r.rev,
    candidate: r.candidate,
    work: 'w',
    window: 1,
    combination: 'local',
    bindings: [
      { kind: 'service', id: 'app', path: '/items', header: 'x-artifact', instance: 'x-instance' },
    ],
    tests: [
      {
        kind: 'http',
        path: '/items?offset=1',
        status: 200,
        assertions: [{ field: ['count'], is: 1 }],
        check: 'query',
      },
    ],
  };
  await assert.rejects(previewProbe(api, { ...plan, base: 'https://example.invalid' }));
  const p = await previewProbe(api, plan);
  await assert.rejects(runProbe(api, plan, 'stale', 'incorrect'));
  assert.equal(calls, 0);
  const outcomes = await Promise.allSettled(
    ['one', 'two'].map((id) => runProbe(api, plan, p.digest, id)),
  );
  assert.equal(outcomes.filter((x) => x.status === 'fulfilled').length, 1);
  assert.equal(calls, 3);
  assert.equal((await api.result('w')).ready, true);
});
