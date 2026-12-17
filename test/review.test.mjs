import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { Script } from 'node:vm';
import { createHash } from 'node:crypto';
import { request, Server } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fixture, cli, bin, put } from './helpers.mjs';
import { addFeedback, updateFeedback } from '../dist/feedback.js';
import { startReview } from '../dist/review.js';
import { productPolicy } from '../dist/product-ui.js';
import { reviewHtml, reviewPolicy } from '../dist/review-ui.js';

test(
  'shutdown failure is observable from both stop and closed without leaving closed pending',
  { timeout: 5000 },
  async () => {
    const root = await fixture(),
      review = await startReview(root),
      originalClose = Server.prototype.close;
    Server.prototype.close = function (callback) {
      return originalClose.call(this, (error) => {
        callback(error ?? new Error('Synthetic shutdown notification failure'));
      });
    };
    try {
      await assert.rejects(review.stop(), /Synthetic shutdown notification failure/);
      await assert.rejects(review.closed, /Synthetic shutdown notification failure/);
      await assert.rejects(review.stop(), /Synthetic shutdown notification failure/);
      await assert.rejects(fetch(review.origin));
    } finally {
      Server.prototype.close = originalClose;
    }
  },
);

const report = () => ({
  id: 'consumer',
  title: '<img src=x onerror="alert(1)">',
  reportedAt: '2026-01-01T00:00:00.000Z',
  reporter: 'Synthetic reviewer',
  target: { identity: 'Synthetic browser', revision: 'test' },
  expected: 'Saved value',
  actual: 'Old value',
  steps: ['Save', 'Reload'],
});
const update = (sequence) => ({
  expectedSequence: sequence,
  state: 'investigating',
  actor: 'Synthetic maintainer',
  summary: 'Inspect the observed behavior',
  next: 'Reproduce it',
  references: [],
});
const token = (s) => new URLSearchParams(new URL(s.url).hash.slice(1)).get('token');
const call = async (s, path, method = 'GET', value, headers = {}) => {
  const response = await fetch(s.origin + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + token(s),
      Origin: s.origin,
      'Content-Type': 'application/json',
      ...headers,
    },
    ...(value === undefined ? {} : { body: JSON.stringify(value) }),
  });
  return { status: response.status, data: await response.json() };
};
async function session(t, options = {}) {
  const root = await fixture();
  const review = await startReview(root, 'change', options);
  t.after(() => review.stop());
  return { root, review };
}

test('review shell scripts compile with matching CSP and contain no project data', () => {
  for (const locale of ['en', 'zh-CN']) {
    const html = reviewHtml(locale);
    const script = html.match(/<script>([\s\S]*)<\/script>/)[1];
    new Script(script);
    const hash = createHash('sha256').update(script).digest('base64');
    assert.ok(reviewPolicy.includes(`'sha256-${hash}'`));
    assert.ok(!html.includes('Fixture change'));
    assert.ok(html.includes('sandbox="allow-scripts allow-modals"'));
    assert.ok(!html.includes('allow-same-origin'));
  }
});

test('workspace root serves the product shell and external assets with the product CSP', async (t) => {
  const root = await fixture();
  for (const locale of ['en', 'zh-CN']) {
    const review = await startReview(root, undefined, { locale });
    t.after(() => review.stop());
    const shell = await fetch(review.origin);
    assert.equal(shell.status, 200);
    assert.equal(shell.headers.get('content-security-policy'), productPolicy);
    assert.equal(shell.headers.get('cache-control'), 'no-store');
    assert.equal(shell.headers.get('referrer-policy'), 'no-referrer');
    const html = await shell.text();
    assert.match(html, new RegExp('<html\\b[^>]*\\blang="' + locale + '"(?:\\s|>)'));
    assert.match(html, /data-mode="local"/);
    assert.match(html, /<script\b[^>]*type="module"[^>]*src="\/product-assets\/app\.js"/);
    assert.match(html, /<link\b[^>]*rel="stylesheet"[^>]*href="\/product-assets\/style\.css"/);
    assert.ok(!html.includes(token(review)) && !html.includes(root));
    for (const [path, type] of [
      ['/product-assets/app.js', /^text\/javascript/],
      ['/product-assets/style.css', /^text\/css/],
    ]) {
      const asset = await fetch(review.origin + path);
      assert.equal(asset.status, 200);
      assert.match(asset.headers.get('content-type'), type);
      assert.equal(asset.headers.get('content-security-policy'), productPolicy);
      assert.ok((await asset.text()).length > 0);
    }
  }
  assert.ok(!(await readdir(root)).includes('.clinx'));
});

test('review binds loopback and defaults to read-only without running checks', async (t) => {
  const { root, review } = await session(t);
  const shell = await fetch(review.origin);
  assert.equal(shell.headers.get('cache-control'), 'no-store');
  assert.equal(shell.headers.get('referrer-policy'), 'no-referrer');
  const html = await shell.text();
  assert.ok(!html.includes(token(review)) && !html.includes(root));
  assert.match(html, /<html\b[^>]*\blang="zh-CN"(?:\s|>)/);
  assert.equal(shell.headers.get('content-security-policy'), reviewPolicy);
  assert.equal((await fetch(review.origin + '/api/delivery')).status, 401);
  const view = await call(review, '/api/delivery');
  assert.equal(view.data.delivery.task.id, 'change');
  assert.equal(view.data.allowFeedback, false);
  assert.equal(view.data.delivery.receipt.state, 'not-selected');
  assert.equal((await call(review, '/api/feedback', 'POST', report())).status, 403);
  assert.ok(!(await readdir(root)).includes('.clinx'));
});

test('review rejects wrong tokens, cross-origin writes and unexpected hosts', async (t) => {
  const { review } = await session(t, { allowFeedback: true });
  for (const value of ['x', 'é'.repeat(64), '0'.repeat(64)]) {
    assert.equal(
      (await call(review, '/api/delivery', 'GET', undefined, { Authorization: 'Bearer ' + value }))
        .status,
      401,
    );
  }
  assert.equal(
    (await call(review, '/api/feedback', 'POST', report(), { Origin: 'https://invalid.example' }))
      .status,
    403,
  );
  assert.equal(
    (
      await fetch(review.origin + '/api/feedback', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token(review), 'Content-Type': 'application/json' },
        body: JSON.stringify(report()),
      })
    ).status,
    403,
  );
  const hostStatus = await new Promise((resolve, reject) => {
    const req = request(review.origin, { headers: { Host: 'invalid.example' } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(hostStatus, 421);
  assert.equal((await call(review, '/api/delivery')).status, 200);
});

test('browser access probe retains Bearer and origin checks and returns no workspace or credential data', async (t) => {
  const { review } = await session(t);
  assert.equal((await fetch(review.origin + '/api/access')).status, 401);
  assert.equal(
    (
      await call(review, '/api/access', 'GET', undefined, {
        Authorization: 'Bearer ' + '0'.repeat(64),
      })
    ).status,
    401,
  );
  assert.equal(
    (await call(review, '/api/access', 'GET', undefined, { Origin: 'https://outside.invalid' }))
      .status,
    403,
  );
  const response = await fetch(review.origin + '/api/access', {
    headers: { Authorization: 'Bearer ' + token(review) },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { connected: true });
  assert.notEqual((await call(review, '/api/access', 'POST', {})).status, 200);
});

test('review saves feedback to the fixed task, retains history and rejects concurrent edits', async (t) => {
  const { root, review } = await session(t, { allowFeedback: true });
  assert.equal((await call(review, '/api/feedback', 'POST', report())).data.sequence, 1);
  assert.equal((await call(review, '/api/feedback', 'POST', report())).data.alreadyRecorded, true);
  assert.equal((await call(review, '/api/feedback/consumer', 'PATCH', update(1))).data.sequence, 2);
  assert.equal(
    (await call(review, '/api/feedback/consumer', 'PATCH', update(1))).data.alreadyRecorded,
    true,
  );
  const conflict = await call(review, '/api/feedback/consumer', 'PATCH', {
    ...update(1),
    summary: 'Conflict',
  });
  assert.equal(conflict.status, 409);
  const history = await call(review, '/api/feedback/consumer');
  assert.equal(history.data.latest.sequence, 2);
  assert.equal(history.data.report.actual, 'Old value');
  const view = await call(review, '/api/delivery');
  assert.equal(view.data.delivery.feedback.records.length, 1);
  assert.ok(view.data.html.includes('&lt;img'));
  assert.ok(!view.data.html.includes(report().title));
  assert.ok(!(await readdir(join(root, '.clinx'))).includes('runs'));
  assert.equal((await call(review, '/api/tasks/other/feedback', 'POST', report())).status, 404);
  assert.equal((await call(review, '/api/execute', 'POST', {})).status, 404);
  assert.equal((await call(review, '/api/feedback/%2e%2e%2fother')).status, 404);
});

test('review rejects malformed bodies and resolution without evidence without losing the report', async (t) => {
  const { review } = await session(t, { allowFeedback: true });
  const headers = {
    Authorization: 'Bearer ' + token(review),
    Origin: review.origin,
    'Content-Type': 'application/json',
  };
  for (const body of ['{broken', JSON.stringify({ ...report(), actual: 'x'.repeat(66000) })]) {
    const response = await fetch(review.origin + '/api/feedback', {
      method: 'POST',
      headers,
      body,
    });
    assert.equal(response.status, 400);
  }
  assert.equal(
    (await call(review, '/api/feedback', 'POST', report(), { 'Content-Type': 'text/plain' }))
      .status,
    400,
  );
  assert.equal((await call(review, '/api/feedback', 'POST', {})).status, 400);
  await call(review, '/api/feedback', 'POST', report());
  const unresolved = await call(review, '/api/feedback/consumer', 'PATCH', {
    ...update(1),
    state: 'resolved',
    next: null,
  });
  assert.equal(unresolved.status, 400);
  assert.match(unresolved.data.error, /requires verification references/);
  assert.equal((await call(review, '/api/feedback/consumer')).data.latest.sequence, 1);
});

test('refresh reconciles the explicitly selected receipt against changed sources', async (t) => {
  const root = await fixture();
  const run = cli(root, 'verify', 'change', '--run');
  assert.equal(run.status, 0);
  const review = await startReview(root, 'change', { receipt: run.out.receipt });
  t.after(() => review.stop());
  assert.equal(
    (await call(review, '/api/delivery')).data.delivery.receipt.verdict.applicability,
    'current',
  );
  await put(join(root, 'src/input.txt'), 'changed');
  assert.equal(
    (await call(review, '/api/delivery')).data.delivery.receipt.verdict.applicability,
    'stale',
  );
});

test('invalid or occupied ports fail, and stop closes only the owned server', async (t) => {
  const { root, review } = await session(t);
  await assert.rejects(startReview(root, 'change', { port: -1 }), /Port/);
  await assert.rejects(
    startReview(root, 'change', { port: Number(new URL(review.origin).port) }),
    /EADDRINUSE/,
  );
  assert.equal((await call(review, '/api/delivery')).status, 200);
  await Promise.all([review.stop(), review.stop(), review.closed]);
  await assert.rejects(fetch(review.origin));
});

test('CLI review starts outside its checkout and shuts down on SIGTERM', async (t) => {
  const root = await fixture();
  const child = spawn(process.execPath, [bin, 'review', 'change', '--json', '--locale', 'zh-CN'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => {
    if (child.exitCode === null) child.kill('SIGKILL');
  });
  const closed = once(child, 'exit');
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  const ready = await new Promise((resolve, reject) => {
    let stdout = '';
    const timer = setTimeout(() => reject(new Error('No review startup: ' + stderr)), 15000);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', () => {
      clearTimeout(timer);
      reject(new Error(stderr || 'Exited before startup'));
    });
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.includes('\n')) {
        clearTimeout(timer);
        resolve(JSON.parse(stdout.split('\n')[0]));
      }
    });
  });
  assert.equal(ready.localOnly, true);
  assert.equal(ready.allowFeedback, false);
  const origin = new URL(ready.url).origin;
  assert.equal((await fetch(origin)).status, 200);
  child.kill('SIGTERM');
  assert.deepEqual(await closed, [0, null]);
  await assert.rejects(fetch(origin));
});

test('shutdown releases an interrupted body without publishing a partial report', async (t) => {
  const { root, review } = await session(t, { allowFeedback: true });
  const req = request(review.origin + '/api/feedback', {
    method: 'POST',
    headers: {
      Host: new URL(review.origin).host,
      Origin: review.origin,
      Authorization: 'Bearer ' + token(review),
      'Content-Type': 'application/json',
      'Content-Length': 1000,
    },
  });
  req.on('error', () => {});
  req.write('{"id":');
  await new Promise((resolve) => req.once('socket', (socket) => socket.once('connect', resolve)));
  await review.stop();
  req.destroy();
  assert.ok(!(await readdir(root)).includes('.clinx'));
  await assert.rejects(fetch(review.origin));
});

test('read-only review prepares a handoff but rejects a stale inspected sequence', async (t) => {
  const { root, review } = await session(t);
  await addFeedback(root, 'change', report());
  const endpoint = '/api/feedback/consumer/handoff?sequence=1';
  assert.equal((await fetch(review.origin + endpoint)).status, 401);
  const result = await call(review, endpoint);
  assert.equal(result.status, 200);
  assert.equal(result.data.feedbackId, 'consumer');
  assert.equal(result.data.workspace, await realpath(root));
  assert.match(result.data.markdown, /原任务/);
  await updateFeedback(root, 'change', 'consumer', update(1));
  assert.equal((await call(review, endpoint)).status, 409);
  assert.equal((await call(review, '/api/feedback/consumer')).data.latest.sequence, 2);
  assert.ok(!(await readdir(join(root, '.clinx'))).includes('runs'));
});
