import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { repairFixture, until } from './feedback-repair-fixture.mjs';

async function prepared(f) {
  const lease = f.bridge.acquireDelegation(randomUUID());
  const preview = await lease.prepare(
    'change',
    {
      session: f.state.session,
      source: 'main',
      locale: 'en',
      previous: f.original.continuationBasis,
    },
    randomUUID(),
  );
  return { lease, preview };
}

test('a delegated final send guard retains a definite refusal without dispatching native work', async (t) => {
  const f = await repairFixture(t);
  const { lease, preview } = await prepared(f);
  try {
    let calls = 0;
    const result = await lease.start('change', preview.input, {
      beforeSend: async () => {
        calls++;
        throw new Error('The exact feedback changed while preparing');
      },
    });
    assert.equal(calls, 1);
    assert.equal(result.state, 'not-started');
    assert.match(result.error, /feedback changed/);
    assert.equal(f.state.starts, 1);
    const controller = new AbortController();
    controller.abort();
    const restored = await lease.start('change', preview.input, {
      signal: controller.signal,
      beforeSend: async () => assert.fail('recovery must not enter the send guard'),
    });
    assert.equal(restored.state, 'not-started');
    assert.equal(f.state.starts, 1, 'a refused reservation remains read-only');
  } finally {
    lease.release();
  }
});

test(
  'a deadline arriving during the final owner guard prevents native dispatch',
  { timeout: 10000 },
  async (t) => {
    const f = await repairFixture(t);
    const { lease, preview } = await prepared(f);
    const controller = new AbortController();
    let entered = false;
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    let pending;
    try {
      pending = lease.start('change', preview.input, {
        signal: controller.signal,
        beforeSend: async () => {
          entered = true;
          await gate;
        },
      });
      await until(() => entered);
      controller.abort();
      release();
      const result = await pending;
      assert.equal(result.state, 'not-started');
      assert.match(result.error, /cancelled before dispatch/);
      assert.equal(f.state.starts, 1);
    } finally {
      release();
      await pending;
      lease.release();
    }
  },
);

test('an already cancelled delegation starts no new reservation or native turn', async (t) => {
  const f = await repairFixture(t);
  const { lease, preview } = await prepared(f);
  const controller = new AbortController();
  controller.abort();
  try {
    await assert.rejects(
      lease.start('change', preview.input, { signal: controller.signal }),
      /cancelled before start/,
    );
    await assert.rejects(f.bridge.inspect('change', preview.input.id), { code: 'ENOENT' });
    assert.equal(f.state.starts, 1);
  } finally {
    lease.release();
  }
});
