import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { cpSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { previewDelivery } from '../dist/delivery/plan.js';
import { runDelivery } from '../dist/delivery/run.js';
import { captureBuild } from '../dist/evidence.js';
import { temp, personal, open, goal, request, deliver, target } from './helpers.mjs';

const selected = '{"city":"North","page":2}';
const mixed = '{"city":"South","page":2}';

async function fixture(t, extra = '') {
  const { api, dir } = await personal(t);
  await open(api, {
    ...goal,
    checks: [
      { ...goal.checks[0], subject: 'api', expect: 'Second page in the response' },
      goal.checks[1],
    ],
  });
  const home = realpathSync(temp(t));
  const root = join(home, 'web');
  const linked = join(home, 'service');
  mkdirSync(root);
  mkdirSync(linked);
  const client = join(root, 'row.json');
  const response = join(linked, 'row.json');
  writeFileSync(client, selected);
  writeFileSync(response, mixed);
  writeFileSync(join(root, 'config.json'), '{}');
  writeFileSync(join(linked, 'config.json'), '{}');
  writeFileSync(
    join(root, 'host.mjs'),
    `
    import assert from 'node:assert/strict';
    import {readFileSync,writeFileSync} from 'node:fs';
    import {join} from 'node:path';
    let text='';
    for await (const chunk of process.stdin) text+=chunk;
    const {root,links,writable}=JSON.parse(text);
    assert.equal(root,process.cwd());
    assert.deepEqual(writable,['@api/row.json']);
    assert.equal(links[0].id,'api');
    writeFileSync(join(links[0].root,'row.json'),readFileSync('row.json'));
  ` + extra,
  );
  let hits = 0;
  const server = createServer((_req, res) => {
    hits++;
    res.setHeader('Content-Type', 'application/json');
    res.end(readFileSync(response));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const plan = {
    work: 'w',
    root,
    links: [{ id: 'api', root: linked }],
    writable: ['@api/row.json'],
    host: {
      host: 'command',
      executable: process.execPath,
      args: ['host.mjs'],
      inputs: ['host.mjs'],
      timeoutMs: 5000,
    },
    expiresAt: Date.now() + 120000,
    maxRepairs: 0,
    build: {
      summary: 'Search results',
      label: 'Select by city',
      configuration: 'config.json',
      components: [
        {
          id: 'app',
          source: ['row.json', '@api/row.json'],
          artifact: '@api/row.json',
          recipe: '@api/config.json',
        },
      ],
    },
    probes: [
      {
        base: 'http://127.0.0.1:' + server.address().port,
        combination: 'local',
        timeoutMs: 3000,
        bindings: [{ kind: 'asset', id: 'app', path: '/value' }],
        tests: [
          ['page', 'page', 2],
          ['query', 'city', 'North'],
        ].map(([check, field, is]) => ({
          kind: 'http',
          check,
          path: '/value',
          status: 200,
          assertions: [{ field: [field], is }],
        })),
      },
    ],
  };
  const preview = (input = plan) => previewDelivery(api, dir, input);
  const run = (approval) => runDelivery(api, dir, plan, 'run1', approval);
  return { api, dir, plan, client, response, linked, home, preview, run, hits: () => hits };
}

test('a real editor changes the linked namesake and checks the served artifact without accepting', async (t) => {
  const { api, plan, client, response, preview, run, hits } = await fixture(t);
  writeFileSync(join(plan.root, 'app.ts'), 'export const render = () => true;');
  writeFileSync(join(plan.links[0].root, 'app.ts'), 'export const city = "city between pages";');
  const approved = await preview();
  assert.ok(approved.prompt.context.suggestions.some((s) => s.path === '@api/app.ts'));
  assert.deepEqual(approved.prompt.links, plan.links);
  assert.deepEqual(approved.prompt.writable, plan.writable);
  assert.equal(readFileSync(response, 'utf8'), mixed);
  assert.equal(hits(), 0);
  const result = await run(approved.digest);
  assert.equal(result.state, 'ready-for-review', result.reason);
  assert.equal(result.current.accepted, false);
  assert.deepEqual(result.rounds[0].changed, plan.writable);
  assert.deepEqual(
    result.rounds[0].checks.map((c) => c.state),
    ['pass', 'pass'],
  );
  assert.equal(readFileSync(client, 'utf8'), selected);
  assert.equal(readFileSync(response, 'utf8'), selected);
  assert(hits() >= 2);
  assert.deepEqual(
    (await api.result('w')).content,
    await captureBuild(plan.root, plan.build, plan.links),
  );
});

for (const [name, extra, changedFile] of [
  ['primary namesake', "writeFileSync('row.json','changed')", 'web/row.json'],
  [
    'linked recipe',
    "writeFileSync(join(links[0].root,'config.json'),'changed')",
    'service/config.json',
  ],
])
  test('unapproved edit to ' + name + ' stops before capture and checks', async (t) => {
    const { preview, run, hits, api, response, home } = await fixture(t, extra);
    const result = await run((await preview()).digest);
    assert.equal(result.state, 'blocked');
    assert.equal(result.reason, 'PROTECTED');
    assert.equal(result.rounds.length, 0);
    assert(!(await api.result('w')).work.candidate);
    // Detection happens after the command. Neither edit is silently rolled back.
    assert.equal(readFileSync(join(home, changedFile), 'utf8'), 'changed');
    assert.equal(readFileSync(response, 'utf8'), selected);
    assert.equal(hits(), 0);
  });

test('linked plans reject invalid aliases, overlap, omitted sources and write scope expansion', async (t) => {
  const { plan, linked, home, dir, preview, hits, response } = await fixture(t);
  for (const links of [
    [],
    [{ id: '../bad', root: linked }],
    [...plan.links, ...plan.links],
    [{ id: 'api', root: 'relative' }],
  ]) {
    await assert.rejects(preview({ ...plan, links }), { name: 'ZodError' });
  }
  for (const root of [plan.root, home, dir]) {
    await assert.rejects(preview({ ...plan, links: [{ id: 'api', root }] }), { code: 'ROOT' });
  }
  for (const [code, change] of [
    ['ROOT', (p) => (p.build.components[0].source = ['row.json'])],
    ['ROOT', (p) => (p.build.components[0].source = ['@api/row.json'])],
    ['PATH', (p) => p.build.components[0].source.push('@other/row.json')],
    ['PATH', (p) => p.build.components[0].source.push('@api/../web/row.json')],
    ['INPUT', (p) => p.host.inputs.push('@api/row.json')],
    ['PROTECTED', (p) => p.writable.push('other.json')],
    [
      'PROTECTED',
      (p) => {
        p.build.components[0].source.push('@api/config.json');
        p.writable.push('@api/config.json');
      },
    ],
  ]) {
    const copy = structuredClone(plan);
    change(copy);
    await assert.rejects(preview(copy), { code });
  }
  assert.equal(readFileSync(response, 'utf8'), mixed);
  assert.equal(hits(), 0);
});

test('approval covers the exact write list and the current linked source', async (t) => {
  const { plan, preview, run, response, hits } = await fixture(t);
  const before = await preview();
  plan.writable.push('row.json');
  await assert.rejects(run(before.digest), { code: 'STALE' });
  assert.equal(readFileSync(response, 'utf8'), mixed);
  plan.writable.pop();
  writeFileSync(response, mixed + ' ');
  await assert.rejects(run(before.digest), { code: 'STALE' });
  assert.equal(readFileSync(response, 'utf8'), mixed + ' ');
  assert.equal(hits(), 0);
});

test('replacing a linked directory with identical bytes invalidates approval before editing', async (t) => {
  const { home, linked, preview, run, hits, response } = await fixture(t);
  const before = await preview();
  const backup = join(home, 'original');
  renameSync(linked, backup);
  cpSync(backup, linked, { recursive: true });
  const after = await preview();
  assert.equal(after.tree, before.tree);
  assert.notEqual(after.digest, before.digest);
  await assert.rejects(run(before.digest), { code: 'STALE' });
  assert.equal(readFileSync(response, 'utf8'), mixed);
  assert.equal(hits(), 0);
});

test('feedback repair verifies both projects against the reported candidate before dispatch', async (t) => {
  const { api, plan, client, response, preview, run, hits } = await fixture(t);
  const { work } = await api.result('w');
  const delivered = await deliver(api, work, await captureBuild(plan.root, plan.build, plan.links));
  const reproduction = {
    before: 'Results match the chosen city',
    steps: ['Click Next'],
    after: 'The next page includes another city',
  };
  await api.apply(
    request('feedback', {
      ...target(delivered),
      issue: { check: 'query', combination: 'local', description: 'Wrong city', reproduction },
    }),
  );
  const item = (await api.result('w')).issues.at(-1);
  plan.followUp = [{ issueId: item.id, ...reproduction }];
  const approved = await preview();
  for (const file of [response, client]) {
    const bytes = readFileSync(file, 'utf8');
    writeFileSync(file, bytes + ' ');
    await assert.rejects(preview(), { code: 'FEEDBACK_BASE' });
    await assert.rejects(run(approved.digest), { code: 'FEEDBACK_BASE' });
    assert.equal(readFileSync(file, 'utf8'), bytes + ' ');
    writeFileSync(file, bytes);
  }
  assert.equal((await api.result('w')).work.seq, approved.work.seq);
  assert.equal(hits(), 0);
});
