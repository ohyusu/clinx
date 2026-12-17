import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { get } from 'node:http';
import { join } from 'node:path';
import { fixture } from './helpers.mjs';
import { startReview } from '../dist/review.js';
import { previewToken } from '../dist/product-workspace.js';

function client(server) {
  const url = new URL(server.url);
  const token = new URLSearchParams(url.hash.slice(1)).get('token');
  const origin = url.origin;
  return {
    origin,
    token,
    get: (path) => fetch(origin + path, { headers: { Authorization: 'Bearer ' + token } }),
    write: (path, method, body) =>
      fetch(origin + path, {
        method,
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
          Origin: origin,
        },
        body: JSON.stringify(body),
      }),
  };
}

const taskApi = (task, suffix) => '/tasks/' + encodeURIComponent(task) + '/api/' + suffix;

test('only the canonical workspace preview path admits a request without a bearer token', async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const service = await startReview(root);
  t.after(() => service.stop());
  const api = client(service);
  // Keep the request target verbatim instead of normalizing it in fetch.
  const status = (path) =>
    new Promise((resolve, reject) => {
      get(api.origin, { path }, (response) => {
        response.resume();
        resolve(response.statusCode);
      }).on('error', reject);
    });
  const preview = '/api/product/work/change/candidates/' + randomUUID() + '/artifacts/html/preview';
  assert.equal(await status(preview), 404);
  assert.equal(await status('/tasks/change' + preview), 401);
  assert.equal(await status(preview.replace('/html/', '/%68tml/')), 401);
  assert.equal(await status(preview.replace('/change/', '/./')), 401);
  assert.equal(await status('//['), 400);
  assert.equal((await api.get('/api/access')).status, 200);
});

test('a saved acceptance plan is readable and writable through the product route', async (t) => {
  const root = await fixture((config) => {
    config.checks = [];
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const service = await startReview(root, undefined, {
    allowTaskWrites: true,
    allowWorkspaceSetup: true,
  });
  t.after(() => service.stop());
  const api = client(service);

  const plan = await (await api.get(taskApi('change', 'plan'))).json();
  const draft = {
    expectedConfigDigest: plan.configDigest,
    expectedContractDigest: plan.contractDigest,
    reason: 'Record the completion standard for this delivery',
    plan: {
      defaultClaim: 'local',
      claims: ['local'],
      obligations: [
        {
          id: 'c1',
          description: 'The export completes for a large order set',
          claims: ['local'],
          external: 'The business owner tries it in a real environment',
        },
      ],
    },
  };
  const preview = await api.write(taskApi('change', 'plan/preview'), 'POST', draft);
  const previewText = await preview.text();
  assert.equal(preview.status, 200, previewText);
  const previewBody = JSON.parse(previewText);
  assert.equal(previewBody.executed, false);
  const saved = await api.write(taskApi('change', 'plan'), 'PATCH', {
    ...draft,
    expectedPreviewDigest: previewBody.digest,
  });
  assert.equal(saved.status, 200, await saved.text());

  const results = await (await api.get(taskApi('change', 'results'))).json();
  assert.deepEqual(
    results.requirements.map((row) => [row.id, row.description, row.disposition]),
    [['c1', 'The export completes for a large order set', 'not-assessed']],
  );
});

test('a delivered HTML result previews under its own bound URL and refuses others', async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const service = await startReview(root, undefined, {
    allowAttachments: true,
    allowFeedback: true,
    allowTaskWrites: true,
  });
  t.after(() => service.stop());
  const api = client(service);

  const page = '<!doctype html><title>delivered</title><p>usable result</p>';
  await writeFile(join(root, 'src/delivered.html'), page);
  const fileSha = createHash('sha256').update(page).digest('hex');

  const draft = {
    version: 1,
    id: randomUUID(),
    title: 'Delivered page',
    producer: { kind: 'external', identity: 'regression fixture', description: 'synthetic' },
    components: [
      {
        id: 'page',
        title: 'Page',
        artifacts: ['html'],
        dependsOn: [],
        build: {
          identity: 'fixture',
          inputs: [
            {
              source: 'main',
              scope: 'delivered page',
              files: [{ path: 'src/delivered.html', sha256: fileSha }],
            },
          ],
          configuration: [],
          records: ['html'],
        },
      },
    ],
    artifacts: [{ id: 'html', kind: 'local', original: 'html' }],
    entries: [],
    originals: [
      {
        id: 'html',
        source: 'main',
        path: 'src/delivered.html',
        description: 'delivered page',
        expectedSha256: fileSha,
      },
    ],
    limitations: [],
  };
  const candidate = await api.write(taskApi('change', 'candidates/preview'), 'POST', draft);
  const previewText = await candidate.text();
  assert.equal(candidate.status, 200, previewText);
  const previewBody = JSON.parse(previewText);
  assert.equal(previewBody.kind, 'candidate-preview');
  const savedCandidate = await api.write(taskApi('change', 'candidates'), 'POST', draft);
  const savedText = await savedCandidate.text();
  assert.equal(savedCandidate.status, 200, savedText);
  const savedBody = JSON.parse(savedText);
  const record = {
    id: savedBody.id,
    digest: savedBody.digest,
  };
  assert.match(record.id, /^[a-f0-9-]{36}$/);
  assert.match(record.digest, /^[a-f0-9]{64}$/);
  const detail = await (
    await api.get('/api/product/work/change/candidates/' + record.id + '?digest=' + record.digest)
  ).json();
  const artifact = detail.artifacts[0];
  const content = await (
    await api.get(
      '/api/product/work/change/candidates/' +
        record.id +
        '/artifacts/' +
        artifact.id +
        '?digest=' +
        record.digest,
    )
  ).json();
  assert.match(content.previewHref, /\/preview\?digest=[a-f0-9]{64}&token=[a-f0-9]{43}$/);

  // Framed loads cannot attach the Bearer header, so the bound URL must work alone.
  const framed = await fetch(api.origin + content.previewHref);
  assert.equal(framed.status, 200);
  assert.equal(framed.headers.get('x-frame-options'), 'SAMEORIGIN');
  const policy = framed.headers.get('content-security-policy');
  assert.match(policy, /frame-ancestors 'self'/);
  assert.match(policy, /(?:^|;\s*)sandbox\s+allow-scripts\b/);
  assert.doesNotMatch(policy, /allow-same-origin/);
  assert.equal(await framed.text(), page);

  const wrong = await fetch(
    api.origin + content.previewHref.replace(/token=[a-f0-9]+$/, 'token=' + 'a'.repeat(43)),
  );
  assert.equal(wrong.status, 404);
  const unbound = await fetch(api.origin + content.previewHref.replace(/&token=[a-f0-9]+$/, ''));
  assert.equal(unbound.status, 404);

  const expected = previewToken(api.token, {
    task: 'change',
    candidate: record.id,
    digest: record.digest,
    artifact: artifact.id,
  });
  assert.equal(expected.length, 43);
});
