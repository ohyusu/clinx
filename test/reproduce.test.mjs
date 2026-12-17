import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest, bytesHash } from '../dist/identity.js';
import { Journal } from '../dist/delivery/journal.js';
import { rootIdentity } from '../dist/delivery/recovery.js';
import { LocalDelivery } from '../dist/delivery/workbench.js';
import { personal, temp } from './helpers.mjs';

const target = '筛选 gold 后点下一页混进了其他等级，帮我修好，先在本机验。';
const browser = process.env.CLINX_BROWSER_EXECUTABLE;
const live = { skip: !browser && 'Set CLINX_BROWSER_EXECUTABLE to verify narrowing' };
const page =
  '<button>Next</button><output></output><script>document.querySelector("button").onclick=async()=>{const r=await(await fetch("/rows")).json();document.querySelector("output").textContent=r.area;}</script>';
const rows = '{"area":"North"}';
const query = '/rows?area=north';

async function setup(t, { screen = false, broken = false, serve } = {}) {
  const { database, dir, api } = await personal(t);
  const root = realpathSync(temp(t)),
    linked = realpathSync(temp(t));
  const site = join(root, 'page.html'),
    service = join(linked, 'list.json');
  writeFileSync(site, page);
  writeFileSync(join(root, 'config'), 'v1');
  writeFileSync(service, broken ? '{"area":"South"}' : rows);
  const hits = [];
  const server = createServer((req, res) => {
    hits.push(req.url);
    if (serve) return serve(req, res);
    if (req.url === '/') return res.writeHead(200, { 'Content-Type': 'text/html' }).end(page);
    const text = readFileSync(service, 'utf8');
    res
      .writeHead(200, {
        'Content-Type': 'application/json',
        'X-Artifact': bytesHash(text),
        'X-Instance': 'app-1',
      })
      .end(text);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const criteria = [
    { id: 'items', subject: 'api' },
    ...(screen ? [{ id: 'display', subject: 'web' }] : []),
  ].map((c) => ({
    ...c,
    category: 'required',
    method: 'automated',
    when: 'Go to page two',
    expect: 'See North',
  }));
  const assertions = [{ field: ['area'], is: 'North' }];
  const profile = {
    title: 'Filter',
    checks: criteria,
    combinations: [
      {
        id: 'visit',
        environment: 'isolated',
        consumer: 'list',
        data: 'local',
        checks: criteria.map((c) => c.id),
      },
    ],
    plan: {
      root,
      links: [{ id: 'api', root: linked }],
      writable: ['page.html', '@api/list.json'],
      host: { host: 'codex', executable: process.execPath, writeLinks: ['api'] },
      ...(screen ? { browser } : {}),
      build: {
        label: 'Results',
        summary: 'Filtered list',
        configuration: 'config',
        components: screen
          ? [
              { id: 'ui', artifact: 'page.html', recipe: 'config', source: ['page.html'] },
              {
                id: 'svc',
                artifact: '@api/list.json',
                source: ['@api/list.json'],
                recipe: 'config',
              },
            ]
          : [
              {
                id: 'svc',
                artifact: '@api/list.json',
                source: ['page.html', '@api/list.json'],
                recipe: 'config',
              },
            ],
      },
      probes: [
        {
          combination: 'visit',
          timeoutMs: 4500,
          base: 'http://127.0.0.1:' + server.address().port,
          bindings: [
            {
              id: 'svc',
              kind: 'service',
              path: '/rows',
              header: 'X-Artifact',
              instance: 'X-Instance',
            },
            ...(screen ? [{ id: 'ui', kind: 'asset', path: '/' }] : []),
          ],
          tests: [
            { kind: 'http', path: query, check: 'items', status: 200, assertions },
            ...(screen
              ? [
                  {
                    kind: 'browser',
                    path: '/',
                    check: 'display',
                    expectedRequest: query,
                    responseAssertions: assertions,
                    steps: [
                      { action: 'click', selector: 'button' },
                      { action: 'wait', selector: 'output:not(:empty)' },
                    ],
                    assertions: [{ selector: 'output', values: ['North'] }],
                  },
                ]
              : []),
          ],
        },
      ],
    },
  };
  const session = new LocalDelivery({ scope: dir, profile }, [root, linked], database);
  t.after(() => session.close());
  const post = (verb, input) => session.post(api, verb, input);
  const review = async () => {
    const { dossier, approval } = await post('reproduce-preview', { goal: target });
    assert.equal(approval, digest(dossier));
    assert.equal(dossier.goal, target);
    return { request: dossier.request, approval };
  };
  const unchanged = async () => {
    assert.deepEqual((await api.list()).items, []);
    assert(!existsSync(join(dir, 'execution', 'operations.sqlite')));
    assert.equal(readFileSync(site, 'utf8'), page);
  };
  return { dir, linked, site, service, hits, session, post, review, unchanged };
}

test('reproduction never dispatches through a lookup or makes a real delivery, including retries', async (t) => {
  const { dir, post, review, unchanged, hits } = await setup(t);
  await assert.rejects(post('reproduce-preview', { goal: target, writable: ['other'] }));
  const p = await review();
  await assert.rejects(post('reproduce-result', p), { code: 'NOT_STARTED' });
  await assert.rejects(post('reproduce', { ...p, approval: '0'.repeat(64) }), {
    code: 'REVIEW_REQUIRED',
  });
  await assert.rejects(post('reproduce', { ...p, base: 'http://127.0.0.1:1' }));
  assert.deepEqual(hits, []);
  const [a, b] = await Promise.all([post('reproduce', p), post('reproduce', p)]);
  assert.deepEqual(a, b);
  assert.equal(a.digest, digest(a.report));
  assert.equal(a.report.recommendation.status, 'clear');
  assert(!JSON.stringify(a.report).includes('area=north'));
  a.report.recommendation.edits.push('page.html');
  assert.deepEqual(await post('reproduce-result', p), b);
  assert.deepEqual(await post('reproduce', p), b);
  await assert.rejects(post('reproduce-plan', { ...p, digest: b.digest, edits: ['page.html'] }), {
    code: 'SCOPE',
  });
  // One trial makes two version reads around one semantic request.
  assert.deepEqual(hits, ['/rows', query, '/rows']);
  await unchanged();
  assert(!existsSync(join(dir, 'delivery', 'requests.sqlite')));
});
test('changed files, stop before dispatch and shutdown invalidate an observation without invoking the project', async (t) => {
  const { site, session, post, review, hits } = await setup(t);
  const p = await review();
  writeFileSync(site, page + ' ');
  await assert.rejects(post('reproduce', p), { code: 'STALE' });
  writeFileSync(site, page);
  await assert.rejects(post('reproduce', p), { code: 'STALE' });
  const stop = await review();
  await post('reproduce-stop', stop);
  await assert.rejects(post('reproduce', stop), { code: 'STOPPED' });
  const q = await review();
  await session.close();
  await assert.rejects(post('reproduce', q), { code: 'STOPPED' });
  assert.deepEqual(hits, []);
});
test('an interrupted request is never resent by a concurrent reader or a later click', async (t) => {
  const { promise: started, resolve } = Promise.withResolvers();
  const { review, post, hits, unchanged } = await setup(t, { serve: () => resolve() });
  const p = await review(),
    another = await review();
  const run = post('reproduce', p);
  const lookup = post('reproduce-result', p);
  const done = Promise.allSettled([run, lookup]);
  await started;
  await assert.rejects(post('reproduce', another), { code: 'ACTIVE' });
  await post('reproduce-stop', p);
  assert((await done).every((v) => v.status === 'rejected'));
  await assert.rejects(post('reproduce', p), { code: 'STOPPED' });
  assert.deepEqual(hits, ['/rows']);
  await unchanged();
});
test('a completed overlapping delivery between preview and trial invalidates even identical bytes', async (t) => {
  const { dir, linked, post, review, hits } = await setup(t);
  const p = await review();
  const journal = new Journal(dir, 'other', 'self');
  t.after(() => journal.close());
  const job = {
    request: 'other',
    work: 'task',
    project: 'other',
    actor: 'self',
    revision: 1,
    root: linked,
    rootIdentity: rootIdentity(linked),
    state: 'unknown',
    input: digest('plan'),
    approval: digest('approval'),
    startedAt: Date.now(),
    updatedAt: Date.now(),
    expiresAt: Date.now() + 10000,
    reason: '',
    detail: '',
    actions: [],
    rounds: [],
  };
  journal.reserve(job);
  await assert.rejects(review(), { code: 'ACTIVE' });
  journal.release('other', job.approval, 'Verified local effects');
  await assert.rejects(post('reproduce', p), { code: 'ACTIVE' });
  assert.deepEqual(hits, []);
  assert.equal((await post('reproduce', await review())).report.recommendation.status, 'clear');
});
test(
  'a scoped trial strips unneeded native grants, keeps human checks and refuses expanded edits',
  live,
  async (t) => {
    const { review, post, unchanged } = await setup(t, { screen: true });
    const p = await review(),
      { report, digest: hash } = await post('reproduce', p);
    assert.deepEqual(report.recommendation.edits, ['page.html'], JSON.stringify(report));
    const choose = (edits, digest = hash) => post('reproduce-plan', { ...p, digest, edits });
    await assert.rejects(choose(['page.html'], '0'.repeat(64)), { code: 'STALE' });
    await assert.rejects(choose(['page.html', '@api/list.json']), { code: 'SCOPE' });
    await assert.rejects(choose(['page.html', 'page.html']), { code: 'SCOPE' });
    const { preview } = await choose(['page.html']);
    assert.equal(preview.plan.host.writeLinks, undefined);
    assert.deepEqual(preview.prompt.writable, ['page.html']);
    assert.equal(preview.prompt.reproduction.digest, hash);
    assert(preview.work.goal.checks.some((c) => c.method === 'review'));
    await unchanged();
  },
);
test(
  'another edit review replaces rather than duplicates a permit, and a stale narrowed plan cannot be sent',
  live,
  async (t) => {
    const { post, review, service, unchanged } = await setup(t, { screen: true, broken: true });
    const p = await review(),
      { digest: hash, report } = await post('reproduce', p);
    assert.equal(report.action, 'trace-both');
    const choose = (edits) => post('reproduce-plan', { ...p, edits, digest: hash });
    const send = ({ preview, request, approval, openRequest }) =>
      post('begin', { work: preview.work.work, request, approval, openRequest });
    const first = await choose(report.recommendation.edits);
    const second = await choose(['@api/list.json']);
    assert.deepEqual(second.preview.plan.host.writeLinks, ['api']);
    assert.deepEqual(second.preview.prompt.writable, ['@api/list.json']);
    await assert.rejects(send(first), { code: 'REVIEW_REQUIRED' });
    writeFileSync(service, rows);
    await assert.rejects(send(second), { code: 'STALE' });
    await assert.rejects(choose(['@api/list.json']), { code: 'STALE' });
    await unchanged();
  },
);
