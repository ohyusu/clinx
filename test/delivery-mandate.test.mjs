import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, json, put } from './helpers.mjs';
import { repairFixture, until } from './feedback-repair-fixture.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { openWorkspace } from '../dist/workspace.js';
import { parseTask } from '../dist/schema.js';
import { taskHandoff } from '../dist/task-handoff.js';
import {
  previewDeliveryAuthorization,
  saveDeliveryAuthorization,
} from '../dist/delivery-authorization.js';

const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));
async function consent(root, id = randomUUID()) {
  const file = join(root, 'clinx/tasks/change/contract.json');
  const original = await readJson(file);
  original.mode = 'design';
  original.intake = { text: 'Keep the original saved selection.', state: 'needs-review' };
  await json(file, original);
  const preview = await previewDeliveryAuthorization(root, 'change', {
    deliveryId: id,
    expectedConfigDigest: sha256(canonical((await openWorkspace(root)).config)),
    expectedContractDigest: sha256(canonical(original)),
    intent: 'local-delivery',
    locale: 'en',
  });
  const saved = await saveDeliveryAuthorization(root, 'change', preview.saveInput);
  assert.equal(saved.state, 'saved');
  assert.deepEqual(
    preview.candidate,
    saved.contract,
    'preview retains the exact saved authorization reference',
  );
  return {
    id,
    authorization: saved.contract.deliveryAuthorization,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
}
const input = (f) => ({ session: f.state.session, source: 'main', focus: 'build', locale: 'en' });
const continuation = (f, id) =>
  readFile(join(f.root, '.clinx/browser-host-operations/change', id, 'continuation.md'), 'utf8');

test('a saved delivery declaration preserves unreviewed intake but never grants a new ordinary handoff the old mandate', async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const delivery = await consent(root);
  const task = await readJson(join(root, 'clinx/tasks/change/contract.json'));
  assert.equal(task.mode, 'implementation');
  assert.equal(task.intake.state, 'needs-review');
  assert.throws(
    () => parseTask({ ...task, deliveryAuthorization: undefined }),
    /Review the original/,
  );
  assert.throws(() => parseTask({ ...task, mode: 'review' }), /Review the original/);
  const ordinary = await taskHandoff(root, 'change', { focus: 'build', locale: 'en' });
  assert.doesNotMatch(ordinary.markdown, /explicitly delegated local engineering delivery/);
  assert.match(ordinary.markdown, /Review the proposal with the user before recording/);
  const owned = await taskHandoff(root, 'change', { focus: 'build', locale: 'en', delivery });
  assert.match(owned.markdown, /explicitly delegated local engineering delivery/);
  assert.doesNotMatch(owned.markdown, /Review the proposal with the user before recording/);
  await assert.rejects(
    taskHandoff(root, 'change', { focus: 'verify', delivery }),
    /exact build selection and consent/,
  );
  await assert.rejects(
    taskHandoff(root, 'change', { focus: 'build', delivery: { ...delivery, id: randomUUID() } }),
    /exact consent/,
  );
  await assert.rejects(
    taskHandoff(root, 'change', {
      focus: 'build',
      delivery: { ...delivery, expiresAt: '2000-01-01T00:00:00.000Z' },
    }),
    /expired/,
  );
});

test('only the exact current native lease dispatches the mandate; later ordinary turns keep their own scope', async (t) => {
  const f = await repairFixture(t);
  const delivery = await consent(f.root);
  await assert.rejects(f.bridge.prepare('change', { ...input(f), delivery }), /Unrecognized key/);
  const lease = f.bridge.acquireDelegation(delivery.id);
  t.after(() => lease.release());
  await assert.rejects(
    lease.prepare('change', input(f), randomUUID(), {
      delivery: { ...delivery, id: randomUUID() },
    }),
    /exact current delegation lease/,
  );
  const owned = await lease.prepare('change', input(f), randomUUID(), { delivery });
  delivery.id = randomUUID(); // The caller cannot mutate the retained internal selection.
  await lease.start('change', owned.input);
  await until(async () => (await f.bridge.inspect('change', owned.input.id)).state === 'completed');
  assert.match(
    await continuation(f, owned.input.id),
    /explicitly delegated local engineering delivery/,
  );
  lease.release();
  const ordinary = await f.bridge.prepare('change', input(f));
  await f.bridge.start('change', ordinary.input);
  await until(
    async () => (await f.bridge.inspect('change', ordinary.input.id)).state === 'completed',
  );
  assert.doesNotMatch(
    await continuation(f, ordinary.input.id),
    /explicitly delegated local engineering delivery/,
  );
  assert.equal(f.state.starts, 3);
});

test('expiry at the actual send boundary retains not-started evidence and sends no native work', async (t) => {
  const f = await repairFixture(t);
  const delivery = await consent(f.root);
  const lease = f.bridge.acquireDelegation(delivery.id);
  t.after(() => lease.release());
  const owned = await lease.prepare('change', input(f), randomUUID(), { delivery });
  let clockMock;
  const result = await lease.start('change', owned.input, {
    beforeSend: async () => {
      clockMock = t.mock.method(Date, 'now', () => Date.parse(delivery.expiresAt) + 1);
    },
  });
  clockMock.mock.restore();
  assert.equal(result.state, 'not-started');
  assert.match(result.error, /expired/);
  assert.equal(f.state.starts, 1);
});

test('released owners cannot reuse prepared mandate work and configuration changes invalidate its authority', async (t) => {
  const f = await repairFixture(t);
  const delivery = await consent(f.root);
  const lease = f.bridge.acquireDelegation(delivery.id);
  const owned = await lease.prepare('change', input(f), randomUUID(), { delivery });
  lease.release();
  await assert.rejects(lease.start('change', owned.input), /no longer active/);
  await assert.rejects(f.bridge.start('change', owned.input), /preview is missing/);
  const configFile = join(f.root, 'clinx.config.json');
  const config = await readJson(configFile);
  config.name = 'changed-workspace';
  await json(configFile, config);
  await assert.rejects(
    taskHandoff(f.root, 'change', { focus: 'build', delivery }),
    /exact consent, workspace or original material/,
  );
  assert.equal(f.state.starts, 1);
});

test('original material changed after consent or at the send boundary blocks new work without replay', async (t) => {
  const f = await repairFixture(t);
  const material = join(f.root, 'requirement.md');
  await put(material, 'Keep the saved selection.');
  const task = await readJson(f.contractPath);
  task.context = [{ path: 'requirement.md', why: 'Original request' }];
  await json(f.contractPath, task);
  const delivery = await consent(f.root);
  await put(material, 'Delete the saved selection.');
  await assert.rejects(
    taskHandoff(f.root, 'change', { focus: 'build', delivery }),
    /Original delivery materials changed since consent/,
  );
  await put(material, 'Keep the saved selection.');
  const lease = f.bridge.acquireDelegation(delivery.id);
  t.after(() => lease.release());
  const owned = await lease.prepare('change', input(f), randomUUID(), { delivery });
  const result = await lease.start('change', owned.input, {
    beforeSend: () => put(material, 'Delete the saved selection.'),
  });
  assert.equal(result.state, 'not-started');
  assert.match(result.error, /Original delivery materials changed since consent/);
  assert.equal(f.state.starts, 1);
});
