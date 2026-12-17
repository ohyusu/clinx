import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { fixture } from './helpers.mjs';
import { startReview } from '../dist/review.js';
import { createReviewOwner } from '../dist/review-owner.js';

function client(server) {
  const url = new URL(server.url);
  const token = new URLSearchParams(url.hash.slice(1)).get('token');
  return (path, options = {}) =>
    fetch(url.origin + path, {
      ...options,
      headers: {
        Authorization: 'Bearer ' + token,
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers,
      },
    });
}

test('product root preserves authorization, Origin checks and task-scoped boundaries', async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const service = await startReview(root, undefined, { allowWorkspaceSetup: true });
  t.after(() => service.stop());
  const origin = new URL(service.url).origin;
  const request = client(service);
  const page = await fetch(origin + '/app/projects');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /product-assets\/app.js/);
  assert.doesNotMatch(page.headers.get('content-security-policy'), /unsafe-inline|unsafe-eval/);

  const visitedAssets = new Set();
  const pendingAssets = ['/product-assets/app.js'];
  while (pendingAssets.length) {
    const path = pendingAssets.pop();
    if (visitedAssets.has(path)) continue;
    visitedAssets.add(path);
    const asset = await fetch(origin + path);
    assert.equal(asset.status, 200, 'Every imported product module must be served: ' + path);
    assert.match(asset.headers.get('content-type') || '', /javascript/);
    const source = await asset.text();
    for (const match of source.matchAll(/(?:\bfrom\s*|\bimport\s*)['"](\.\/[^'"]+\.js)['"]/g)) {
      const dependency = new URL(match[1], origin + path);
      assert.equal(dependency.origin, origin);
      assert.ok(dependency.pathname.startsWith('/product-assets/'));
      pendingAssets.push(dependency.pathname);
    }
  }
  assert.ok(visitedAssets.size > 1, 'The product entry must load its imported modules');
  assert.equal((await fetch(origin + '/api/product/catalog')).status, 401);
  const input = { requestId: randomUUID(), project: { name: 'A durable project' } };
  assert.equal(
    (await request('/api/product/projects', { method: 'POST', body: JSON.stringify(input) }))
      .status,
    403,
  );
  const saved = await request('/api/product/projects', {
    method: 'POST',
    headers: { Origin: origin },
    body: JSON.stringify(input),
  });
  assert.ok(saved.ok, await saved.text());
  const reads = await Promise.all(Array.from({ length: 6 }, () => request('/api/product/catalog')));
  assert.deepEqual(
    reads.map((result) => result.status),
    [200, 200, 200, 200, 200, 200],
  );
  // The product home reads the work queue from its own read lane; a first visit
  // must not reject its own concurrent reads as work inspection contention.
  const workReads = await Promise.all(
    ['active', 'blocked', 'handoff', 'attention'].map((state) =>
      request('/api/product/work?limit=6&state=' + state),
    ),
  );
  assert.deepEqual(
    workReads.map((result) => result.status),
    [200, 200, 200, 200],
  );
  // A task page reads its saved plan, scenarios, work items and results together.
  // Those reads must not consume the ordinary work-inspection slots, or the page
  // rejects its own first load.
  const taskReads = await Promise.all(
    ['plan', 'scenarios', 'work-items', 'results'].map((name) => {
      const path = '/tasks/change/api/' + name;
      return fetch(new URL(service.url).origin + path, {
        headers: {
          Authorization:
            'Bearer ' + new URLSearchParams(new URL(service.url).hash.slice(1)).get('token'),
        },
      });
    }),
  );
  assert.deepEqual(
    taskReads.map((result) => result.status),
    [200, 200, 200, 200],
  );
  assert.equal((await reads[0].json()).projects[0].name, 'A durable project');
  const fixed = await startReview(root, 'change');
  t.after(() => fixed.stop());
  assert.equal((await client(fixed)('/api/product/catalog')).status, 404);
});

test('a read-only product entry cannot create a project even with valid origin', async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const service = await startReview(root);
  t.after(() => service.stop());
  const response = await client(service)('/api/product/projects', {
    method: 'POST',
    headers: { Origin: new URL(service.url).origin },
    body: JSON.stringify({ requestId: randomUUID(), project: { name: 'Denied mutation' } }),
  });
  assert.equal(response.status, 403);
  assert.deepEqual((await (await client(service)('/api/product/catalog')).json()).projects, []);
});

test('product reads remain bounded and drain before the owner completes shutdown', async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const owner = await createReviewOwner(root);
  const lease = await owner.attach(root);
  const releases = Array.from({ length: 8 }, () => lease.admit(false, true));
  assert.ok(releases.every(Boolean));
  assert.equal(lease.admit(false, true), null);
  const ordinary = lease.admit(false);
  assert.ok(ordinary, 'catalog reads must not consume the work execution lane');
  let stopped = false;
  lease.release();
  const stopping = owner.stop().then(() => {
    stopped = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(stopped, false);
  assert.equal(lease.admit(false, true), null);
  for (const release of releases) release();
  ordinary();
  await stopping;
  assert.equal(stopped, true);
});
