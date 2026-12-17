import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, rm } from 'node:fs/promises';
import { startReview } from '../dist/review.js';
import { fixture } from './helpers.mjs';

for (const setup of [false, true]) {
  test(`AI work preserves the delivery page before connection (setup ${setup})`, async (t) => {
    const root = await fixture();
    const before = await readdir(root);
    const server = await startReview(root, undefined, { allowHostSetup: setup });
    t.after(async () => {
      await server.stop();
      await rm(root, { recursive: true, force: true });
    });
    const headers = {
      Authorization:
        'Bearer ' + new URLSearchParams(new URL(server.url).hash.slice(1)).get('token'),
    };
    const page = await fetch(server.origin + '/tasks/change/work');
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.ok(
      html.includes('id="host-task-title"'),
      'work must keep its native delivery page before connection',
    );
    assert.match(html, /id="delivery-consent"/);
    assert.match(html, /id="host-connection-needed"/);
    assert.match(html, /id="host-connect"/);
    assert.doesNotMatch(html, /id="continue-task"/);

    const state = await fetch(server.origin + '/tasks/change/api/host-turns', { headers });
    assert.equal(state.status, 200);
    const info = await state.json();
    assert.equal(info.enabled, false);
    assert.equal(info.connection.allowSetup, setup);
    assert.equal(info.connection.allowLocalStart, false);
    assert.equal(info.connection.authentication.state, 'unknown');
    assert.equal(info.connection.authentication.checkedAt, null);

    const portable = await fetch(server.origin + '/tasks/change/continuation');
    assert.match(await portable.text(), /id="continue-task"/);
    assert.equal(
      (
        await fetch(server.origin + '/tasks/change/api/host-turns', {
          method: 'POST',
          headers: { ...headers, Origin: server.origin, 'Content-Type': 'application/json' },
          body: '{}',
        })
      ).status,
      403,
    );
    assert.deepEqual(
      await readdir(root),
      before,
      'reading work and connection state creates no work',
    );
  });
}
