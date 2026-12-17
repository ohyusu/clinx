import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { repairFixture } from './feedback-repair-fixture.mjs';
import { json, put } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { deliveryDelegations } from '../dist/delivery-delegation.js';
import { readDeliveryRounds } from '../dist/delivery-cycle.js';
import { deliveryStartInputSchema } from '../dist/schema.js';

const parse = async (path) => JSON.parse(await readFile(path, 'utf8'));
const rootPath = (f, id) => join(f.root, '.clinx/delivery-delegations/change', id, 'request.json');
const childPath = (f, id, name) => join(f.root, '.clinx/browser-host-operations/change', id, name);
function owner(t, f) {
  const manager = deliveryDelegations(f.root, {
    turns: () => f.bridge,
    enabled: () => f.state.enabled,
    taskWrites: () => true,
  });
  t.after(() => manager.stop());
  return manager;
}
async function waitFor(description, read, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('Timed out waiting for ' + description);
}
async function terminal(manager, id) {
  return waitFor('the exact delivery terminal state', async () => {
    const view = await manager.inspect('change', id);
    return !view.ownerPresent &&
      ['awaiting-review', 'failed', 'unknown', 'stopped'].includes(view.state)
      ? view
      : null;
  });
}
async function completed(t) {
  const f = await repairFixture(t, { mode: 'design' }),
    manager = owner(t, f),
    preview = await manager.prepare('change', {
      session: f.state.session,
      source: 'main',
      locale: 'zh-CN',
      instruction: 'Retain the original selection when the user returns.',
      allowLoad: true,
    });
  await manager.start('change', preview.delivery.input);
  const view = await terminal(manager, preview.delivery.input.id);
  assert.equal(view.state, 'awaiting-review', JSON.stringify(view));
  assert.ok(view.continuation, JSON.stringify(view));
  return { f, manager, view };
}

// Protocol fixtures prove identity, admission and dispatch behavior, not a real
// model's engineering result or a team's business acceptance.
test('an explicit new delivery carries the exact completed child and original user request into its actual first turn', async (t) => {
  const { f, manager, view } = await completed(t),
    previous = await f.bridge.inspect('change', view.operation),
    oldBytes = await readFile(rootPath(f, view.id)),
    starts = f.state.starts;
  assert.deepEqual(view.continuation, {
    delivery: view.id,
    requestDigest: view.requestDigest,
    operation: view.operation,
    digest: previous.continuationBasis.digest,
  });
  const prepared = await manager.prepare('change', { continuation: view.continuation });
  assert.equal(f.state.starts, starts, 'preparation sends no work');
  assert.notEqual(prepared.delivery.input.id, view.id, 'the user reviews a new mandate');
  assert.equal(prepared.input.session, previous.request.input.session);
  assert.equal(prepared.input.source, previous.request.input.source);
  assert.equal(prepared.input.locale, previous.request.input.locale);
  assert.equal(prepared.input.allowLoad, undefined, 'old attach permission is not promoted');
  assert.equal(prepared.input.instruction, undefined, 'original text is inherited once');
  assert.deepEqual(prepared.input.previous, previous.continuationBasis);
  assert.deepEqual(prepared.delivery.input.continuation, view.continuation);
  assert.throws(() =>
    deliveryStartInputSchema.parse({
      ...prepared.delivery.input,
      continuation: undefined,
    }),
  );
  await manager.start('change', prepared.delivery.input);
  const result = await terminal(manager, prepared.delivery.input.id),
    actual = await f.bridge.inspect('change', result.operation),
    saved = await parse(rootPath(f, result.id)),
    rounds = await readDeliveryRounds(f.root, saved);
  assert.equal(result.state, 'awaiting-review', JSON.stringify(result));
  assert.equal(f.state.starts, starts + 1);
  assert.deepEqual(actual.request.input.previous, previous.continuationBasis);
  assert.deepEqual(rounds[0].previous, previous.continuationBasis);
  assert.deepEqual(actual.request.inheritedUserRequests.sources, [
    { operation: view.operation, requestDigest: sha256(canonical(previous.request)) },
  ]);
  const sent = f.calls.filter((call) => call.method === 'turn/start').at(-1);
  assert.equal(sent.params.threadId, actual.request.input.session);
  const selectedPath = /at this JSON-encoded path: ("(?:\\.|[^"\\])*")\./.exec(
    sent.params.input[0].text,
  );
  assert.ok(selectedPath, 'the native request points to its exact continuation');
  const continuationPath = resolve(actual.request.cwd, JSON.parse(selectedPath[1]));
  assert.equal(continuationPath, childPath(f, result.operation, 'continuation.md'));
  const continuation = await readFile(continuationPath, 'utf8');
  assert.equal(sha256(continuation), actual.request.continuationDigest);
  const sourceBlocks = [...continuation.matchAll(/^(\x60{3,})json\n([\s\S]*?)\n\1$/gm)]
    .map((match) => match[2])
    .filter((body) => body.includes('"requestFile"'));
  assert.equal(sourceBlocks.length, 1, 'the sent continuation includes the exact request sources');
  const locators = JSON.parse(sourceBlocks[0]);
  assert.deepEqual(locators, [
    {
      operation: view.operation,
      requestDigest: sha256(canonical(previous.request)),
      requestFile: childPath(f, view.operation, 'request.json'),
    },
  ]);
  const originalRequest = await parse(locators[0].requestFile);
  assert.equal(sha256(canonical(originalRequest)), locators[0].requestDigest);
  assert.equal(originalRequest.taskId, actual.request.taskId);
  assert.equal(originalRequest.input.session, actual.request.input.session);
  assert.equal(originalRequest.input.source, actual.request.input.source);
  assert.equal(
    originalRequest.input.instruction,
    'Retain the original selection when the user returns.',
  );
  assert.equal(Date.parse(saved.expiresAt) - Date.parse(saved.createdAt), 20 * 60 * 1000);
  assert.ok((await readFile(rootPath(f, view.id))).equals(oldBytes));
  await manager.start('change', prepared.delivery.input);
  assert.equal(f.state.starts, starts + 1, 're-reading an existing start never dispatches twice');
});

test('tampered continuation selectors and independently supplied previous references never fall back to a fresh delivery', async (t) => {
  const { f, manager, view } = await completed(t),
    starts = f.state.starts,
    calls = f.calls.length;
  for (const change of [
    { delivery: randomUUID() },
    { requestDigest: '0'.repeat(64) },
    { operation: f.original.request.input.id },
    { digest: '0'.repeat(64) },
  ])
    await assert.rejects(
      manager.prepare('change', { continuation: { ...view.continuation, ...change } }),
    );
  await assert.rejects(
    manager.prepare('change', {
      session: f.state.session,
      source: 'main',
      locale: 'zh-CN',
      previous: { id: view.operation, digest: view.continuation.digest },
    }),
  );
  await assert.rejects(
    manager.prepare('change', {
      continuation: view.continuation,
      session: randomUUID(),
    }),
  );
  assert.equal(f.state.starts, starts);
  assert.equal(f.calls.length, calls, 'invalid selectors cause no host attachment or dispatch');
});

test('missing results, unknown results and broken lineage disable the exact continuation', async (t) => {
  for (const change of ['missing-result', 'unknown-result', 'missing-lineage', 'tampered-result'])
    await t.test(change, async (t) => {
      const { f, manager, view } = await completed(t),
        starts = f.state.starts;
      if (change === 'missing-result') await rm(childPath(f, view.operation, 'result.json'));
      else if (change === 'missing-lineage')
        await rm(childPath(f, view.operation, 'continuation.md'));
      else {
        const result = await parse(childPath(f, view.operation, 'result.json'));
        if (change === 'unknown-result') result.state = 'unknown';
        else result.requestDigest = '0'.repeat(64);
        await json(childPath(f, view.operation, 'result.json'), result);
      }
      const observed = await manager.inspect('change', view.id);
      assert.equal(observed.state, 'unknown', JSON.stringify(observed));
      assert.equal(observed.continuation, null);
      await assert.rejects(manager.prepare('change', { continuation: view.continuation }));
      assert.equal(f.state.starts, starts);
    });
});

test('a predecessor changed after preview cannot be used to start a new delivery', async (t) => {
  const { f, manager, view } = await completed(t),
    preview = await manager.prepare('change', { continuation: view.continuation }),
    starts = f.state.starts;
  await rm(childPath(f, view.operation, 'continuation.md'));
  await assert.rejects(manager.start('change', preview.delivery.input), /predecessor/);
  assert.equal(f.state.starts, starts);
  await assert.rejects(readFile(rootPath(f, preview.delivery.input.id)), { code: 'ENOENT' });
});

test('current source and native policy changes after continuation preview prevent dispatch', async (t) => {
  for (const change of ['source', 'policy'])
    await t.test(change, async (t) => {
      const { f, manager, view } = await completed(t),
        preview = await manager.prepare('change', { continuation: view.continuation }),
        starts = f.state.starts;
      if (change === 'source') await put(join(f.root, 'src/input.txt'), 'changed after review');
      else f.state.sandbox = { type: 'readOnly' };
      await manager.start('change', preview.delivery.input);
      const result = await terminal(manager, preview.delivery.input.id);
      assert.equal(result.state, 'failed', JSON.stringify(result));
      assert.equal(f.state.starts, starts);
    });
});

test('a live turn awaiting a native response never advertises a completed predecessor', async (t) => {
  const f = await repairFixture(t, {
      afterAcknowledgement: async ({ state }) => {
        if (state.starts === 1) return;
        state.hold = true;
        state.current.ws.send(
          JSON.stringify({
            id: 'waiting-business-answer',
            method: 'item/tool/requestUserInput',
            params: {
              threadId: state.session,
              turnId: state.current.turn,
              itemId: 'business-question',
              questions: [{ id: 'choice', question: 'Which existing behavior should remain?' }],
            },
          }),
        );
      },
    }),
    manager = owner(t, f),
    preview = await manager.prepare('change', {
      session: f.state.session,
      source: 'main',
      locale: 'zh-CN',
    });
  await manager.start('change', preview.delivery.input);
  const view = await waitFor('the exact native pending request', async () => {
    const current = await manager.inspect('change', preview.delivery.input.id);
    return current.pendingRequests === 1 ? current : null;
  });
  assert.equal(view.continuation, null);
  const starts = f.state.starts;
  await assert.rejects(
    manager.prepare('change', {
      continuation: {
        delivery: view.id,
        requestDigest: view.requestDigest,
        operation: view.operation,
        digest: '0'.repeat(64),
      },
    }),
  );
  assert.equal(f.state.starts, starts);
  f.complete();
  await terminal(manager, view.id);
});
