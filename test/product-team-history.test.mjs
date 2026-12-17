import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import {
  initTeamStore,
  addTeamMember,
  createTeamRequirement,
  addTeamFeedback,
  listTeamRequirements,
  listTeamEvents,
  getTeamRequirement,
  getTeamRequestReceipt,
} from '../dist/team-store.js';

const errorCode = (code) => (error) => error.code === code;
const initial = (id = 'delivery', large = false) => ({
  requestId: randomUUID(),
  requirement: {
    id,
    title: 'Maintain a continuous delivery history',
    outcome: 'Keep the same requirement identity across continuing collaboration.',
    acceptance: large
      ? Array.from({ length: 128 }, (_, index) => String(index).padStart(3, '0') + 'x'.repeat(2045))
      : ['Retain earlier requests and decisions.'],
  },
});
async function setup(t, large = false) {
  const directory = await fs.mkdtemp(join(tmpdir(), 'clinx-team-history-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await initTeamStore(directory, { name: 'Continuity team' });
  const { credential } = await addTeamMember(directory, {
    id: 'member',
    name: 'Member',
    role: 'maintainer',
  });
  const input = initial('delivery', large);
  await createTeamRequirement(directory, credential, input);
  return {
    directory,
    credential,
    input,
    path: join(await fs.realpath(directory), 'requirements/delivery.json'),
  };
}
const feedback = (revision, text = 'Keep this observation.') => ({
  requestId: randomUUID(),
  expectedRevision: revision,
  feedback: { requirementRevision: 1, text },
});

test(
  'a team can retain more than 256 requirement identities with bounded listing pages',
  { timeout: 120_000 },
  async (t) => {
    const { directory, credential } = await setup(t);
    for (let index = 0; index < 257; index++)
      await createTeamRequirement(
        directory,
        credential,
        initial('work-' + String(index).padStart(3, '0')),
      );
    const ids = [];
    let cursor;
    do {
      const page = await listTeamRequirements(directory, credential, {
        limit: 50,
        ...(cursor ? { cursor } : {}),
      });
      assert.ok(page.items.length <= 50);
      ids.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    } while (cursor);
    assert.equal(ids.length, 258);
    assert.equal(new Set(ids).size, 258);
    assert.equal(
      (await getTeamRequirement(directory, credential, 'work-256')).requirement.id,
      'work-256',
    );
    await assert.rejects(
      listTeamRequirements(directory, credential, { limit: 51 }),
      errorCode('invalid_request'),
    );
  },
);

test(
  'a requirement retains its identity, all receipts and paginated events beyond 256 events and 2 MiB',
  { timeout: 180_000 },
  async (t) => {
    const { directory, credential, input, path } = await setup(t);
    const requests = [];
    for (let revision = 1; revision < 258; revision++) {
      const given = feedback(revision, String(revision).padStart(4, '0') + 'x'.repeat(8188));
      requests.push(given);
      await addTeamFeedback(directory, credential, 'delivery', given);
    }
    assert.equal(
      (await getTeamRequirement(directory, credential, 'delivery')).requirement.revision,
      258,
    );
    const manifest = JSON.parse(await fs.readFile(path, 'utf8'));
    assert.equal(manifest.format, 2);
    assert.equal(manifest.requirement.id, 'delivery');
    assert.ok((await fs.stat(path)).size < 2 * 1024 * 1024);
    let historyBytes = 0;
    const segments = join(directory, 'requirements/.segments/delivery');
    for (const entry of await fs.readdir(segments)) {
      const size = (await fs.stat(join(segments, entry))).size;
      assert.ok(size <= 2 * 1024 * 1024);
      historyBytes += size;
    }
    assert.ok(historyBytes > 2 * 1024 * 1024);
    const sequences = [];
    let cursor;
    do {
      const page = await listTeamEvents(directory, credential, 'delivery', {
        limit: 50,
        order: 'asc',
        ...(cursor ? { cursor } : {}),
      });
      assert.ok(page.items.length <= 50);
      sequences.push(...page.items.map((item) => item.sequence));
      cursor = page.nextCursor;
    } while (cursor);
    assert.deepEqual(
      sequences,
      Array.from({ length: 258 }, (_, index) => index + 1),
    );
    assert.equal((await createTeamRequirement(directory, credential, input)).replayed, true);
    assert.equal(
      (await addTeamFeedback(directory, credential, 'delivery', requests[0])).replayed,
      true,
    );
    assert.equal(
      (await getTeamRequestReceipt(directory, credential, 'delivery', requests.at(-1).requestId))
        .revision,
      258,
    );
    await assert.rejects(
      addTeamFeedback(directory, credential, 'delivery', {
        ...requests[0],
        feedback: { requirementRevision: 1, text: 'Different payload' },
      }),
      errorCode('request_id_conflict'),
    );
    await assert.rejects(
      addTeamFeedback(directory, credential, 'delivery', feedback(257)),
      errorCode('conflict'),
    );
  },
);

test('segmented history fails closed for a missing, tampered, substituted or symlinked segment', async (t) => {
  const { directory, credential, path } = await setup(t, true);
  const manifestBytes = await fs.readFile(path);
  const manifest = JSON.parse(manifestBytes);
  assert.equal(manifest.format, 2);
  const segmentPath = join(
    directory,
    'requirements/.segments/delivery',
    manifest.history.hash + '.json',
  );
  const original = await fs.readFile(segmentPath);
  await fs.writeFile(segmentPath, Buffer.concat([original, Buffer.from(' ')]));
  await assert.rejects(
    getTeamRequirement(directory, credential, 'delivery'),
    errorCode('invalid_store'),
  );
  await fs.writeFile(segmentPath, original);
  await fs.unlink(segmentPath);
  await assert.rejects(
    getTeamRequirement(directory, credential, 'delivery'),
    errorCode('invalid_store'),
  );
  const outside = join(directory, 'unrelated.json');
  await fs.writeFile(outside, original, { mode: 0o600 });
  await fs.symlink(outside, segmentPath);
  await assert.rejects(
    getTeamRequirement(directory, credential, 'delivery'),
    errorCode('invalid_store'),
  );
  await fs.unlink(segmentPath);
  await fs.writeFile(segmentPath, original, { mode: 0o600 });
  manifest.history.lastSequence = 2;
  await fs.writeFile(path, JSON.stringify(manifest));
  await assert.rejects(
    getTeamRequirement(directory, credential, 'delivery'),
    errorCode('invalid_store'),
  );
  await fs.writeFile(path, manifestBytes);
  assert.equal(
    (await getTeamRequirement(directory, credential, 'delivery')).requirement.revision,
    1,
  );
});

test('an interrupted manifest publication keeps the old history and the exact request can be retried once', async (t) => {
  const { directory, credential, path } = await setup(t, true);
  const before = await fs.readFile(path);
  const given = feedback(1);
  const originalRename = fs.rename;
  fs.rename = async (from, to) => {
    if (to === path)
      throw Object.assign(new Error('Synthetic interruption before manifest commit'), {
        code: 'EIO',
      });
    return originalRename(from, to);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(
      addTeamFeedback(directory, credential, 'delivery', given),
      /Synthetic interruption/,
    );
  } finally {
    fs.rename = originalRename;
    syncBuiltinESMExports();
  }
  assert.deepEqual(await fs.readFile(path), before);
  assert.equal(
    (await getTeamRequirement(directory, credential, 'delivery')).requirement.revision,
    1,
  );
  await assert.rejects(
    getTeamRequestReceipt(directory, credential, 'delivery', given.requestId),
    errorCode('not_found'),
  );
  const saved = await addTeamFeedback(directory, credential, 'delivery', given);
  assert.equal(saved.receipt.revision, 2);
  assert.equal((await addTeamFeedback(directory, credential, 'delivery', given)).replayed, true);
  assert.equal((await listTeamEvents(directory, credential, 'delivery')).items.length, 2);
});

test('a lost response after segmented manifest commit is resolved from the original receipt without a new event', async (t) => {
  const { directory, credential, path } = await setup(t, true);
  const given = feedback(1);
  const originalRename = fs.rename;
  fs.rename = async (from, to) => {
    await originalRename(from, to);
    if (to === path) throw new Error('Synthetic interruption after manifest commit');
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(
      addTeamFeedback(directory, credential, 'delivery', given),
      /Synthetic interruption/,
    );
  } finally {
    fs.rename = originalRename;
    syncBuiltinESMExports();
  }
  const receipt = await getTeamRequestReceipt(directory, credential, 'delivery', given.requestId);
  assert.equal(receipt.revision, 2);
  assert.equal((await addTeamFeedback(directory, credential, 'delivery', given)).replayed, true);
  assert.equal(
    (await getTeamRequirement(directory, credential, 'delivery')).requirement.revision,
    2,
  );
});
