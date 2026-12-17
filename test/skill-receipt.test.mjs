import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { skillsCommand } from '../dist/skills/commands.js';
import { SkillLibrary } from '../dist/skills/service.js';

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'clinx-skill-receipt-')));
  const state = join(root, 'state');
  const lib = new SkillLibrary(state);
  t.after(() => {
    lib.close();
    rmSync(root, { recursive: true, force: true });
  });
  // Compare the wire representation, including round trips through persistent state.
  const run = async (...args) =>
    JSON.parse(JSON.stringify(await skillsCommand([...args, '--state', state])));
  function pin(task, version = '1', expiresAt) {
    const path = mkdtempSync(join(root, 'source-'));
    writeFileSync(
      join(path, 'SKILL.md'),
      '---\nname: timetable\ndescription: Verify changed departure times\n---\nCheck the selected stop.\n',
    );
    writeFileSync(
      join(path, 'clinx.json'),
      JSON.stringify({ owner: 'editor', version, expiresAt }),
    );
    const item = lib.import({ source: 'travel', kind: 'offline', path });
    const request = { task, refs: [item.ref] };
    lib.lock(request, lib.preview(request).previewDigest);
    return item;
  }
  return { run, pin, lib };
}

const report = (item, evidence = 'reading-1', task = 'trip') => [
  'observe',
  task,
  item.name,
  item.digest,
  'desk',
  'read',
  evidence,
];

test('inspect with a report returns the original receipt and a fresh view in both replay directions', async (t) => {
  const { run, pin } = fixture(t);
  const item = pin('trip');
  const read = await run('read', 'trip', item.name);
  assert.equal(read.digest, item.digest);
  assert.equal(read.use, 'unknown');
  assert.equal((await run('export-observations', 'trip')).counts.retained, 0);
  const first = report(item);
  const combined = await run(...first, '--inspect');
  const { receipt, inspection } = combined;
  assert.deepEqual(receipt, {
    task: 'trip',
    name: item.name,
    digest: read.digest,
    host: 'desk',
    kind: 'read',
    evidence: 'reading-1',
    origin: 'reported',
    at: receipt.at,
  });
  assert.equal(new Date(receipt.at).toISOString(), receipt.at);
  assert.deepEqual(combined, {
    receipt: await run(...first),
    inspection: await run('inspect', 'trip'),
  });
  const second = report(item, 'reading-2');
  const secondReceipt = await run(...second);
  const latest = await run('inspect', 'trip');
  assert.deepEqual(await run(...second, '--inspect'), {
    receipt: secondReceipt,
    inspection: latest,
  });
  assert.deepEqual(await run(...first, '--inspect'), { receipt, inspection: latest });
  assert.deepEqual(inspection.selected[0].observations, [receipt]);
  assert.deepEqual(latest.selected[0].observations, [receipt, secondReceipt]);
  assert.equal(latest.selected[0].hostObservation, 'unknown');
  assert.equal(latest.selected[0].effect, 'unassessed');
  const exported = await run('export-observations', 'trip');
  assert.equal(exported.counts.retained, 2);
  assert.equal(exported.effect, 'unassessed');
});

test('a combined report rejects a different pinned version and a reused evidence identity', async (t) => {
  const { run, pin, lib } = fixture(t);
  const old = pin('trip');
  const current = pin('return', '2');
  assert.equal(current.name, old.name);
  assert.notEqual(current.digest, old.digest);
  await assert.rejects(run(...report(current), '--inspect'), /different version/);
  await assert.rejects(
    run(...report(old, 'reading-1', 'return'), '--inspect'),
    /different version/,
  );
  const saved = await run(...report(old), '--inspect');
  const changed = report(old);
  changed[5] = 'reported-used';
  await assert.rejects(run(...changed, '--inspect'), /Conflicting/);
  assert.deepEqual(await run('inspect', 'trip'), saved.inspection);
  const { receipt } = await run(...report(current, 'reading-1', 'return'), '--inspect');
  assert.equal(receipt.digest, current.digest);
  lib.observe(
    'trip',
    { name: old.name, digest: old.digest, kind: 'read', host: 'desk', evidence: 'direct' },
    'adapter',
  );
  await assert.rejects(run(...report(old, 'direct'), '--inspect'), /Conflicting/);
  assert.equal((await run('export-observations', 'trip')).counts.retained, 2);
});

test('withdrawal after reading prevents both a new report and replay of an old one', async (t) => {
  const { run, pin } = fixture(t);
  const item = pin('trip');
  await run('read', 'trip', item.name);
  const first = await run(...report(item), '--inspect');
  await run('withdraw', item.ref, 'retired');
  for (const id of ['reading-1', 'reading-2'])
    await assert.rejects(run(...report(item, id), '--inspect'), /unavailable/);
  const status = await run('inspect', 'trip');
  assert.equal(status.available, false);
  assert.deepEqual(status.selected[0].observations, [first.receipt]);
});

test('expiry between reading and reporting prevents writing a receipt', async (t) => {
  const { run, pin } = fixture(t);
  const expires = Date.now() + 60_000;
  const item = pin('trip', '1', new Date(expires).toISOString());
  await run('read', 'trip', item.name);
  t.mock.method(Date, 'now', () => expires);
  await assert.rejects(run(...report(item), '--inspect'), /unavailable/);
  assert.equal((await run('inspect', 'trip')).selected[0].restriction, 'expired');
  assert.equal((await run('export-observations', 'trip')).counts.retained, 0);
});

test('combined reports respect erasure and a permanent collection stop without blocking plain reads', async (t) => {
  const { run, pin } = fixture(t);
  const item = pin('trip');
  const args = report(item);
  await run(...args, '--inspect');
  const [{ id }] = (await run('export-observations', 'trip')).items;
  const erase = ['forget-observations', 'trip', id];
  const preview = await run(...erase);
  await run(...erase, '--confirm', preview.previewDigest);
  await assert.rejects(run(...args, '--inspect'), /removed/);
  await assert.rejects(run(...args), /removed/);
  await run('stop-observing', 'trip');
  await assert.rejects(run(...report(item, 'reading-2'), '--inspect'), /stopped/);
  assert.equal((await run('read', 'trip', item.name)).use, 'unknown');
  const exported = await run('export-observations', 'trip');
  assert.equal(exported.collecting, false);
  assert.equal(exported.counts.removed, 1);
  assert.equal(exported.counts.retained, 0);
});

test('inspect is a single opt-in flag only on observe and cannot bypass payload validation', async (t) => {
  const { run, pin } = fixture(t);
  const item = pin('trip');
  const args = report(item);
  for (const invalid of [
    [...args, '--inspect', '--inspect'],
    [...args, '--inspect=false'],
    [...args, '--inspect', '--result', 'better'],
    ['read', 'trip', item.name, '--inspect'],
    ['inspect', 'trip', '--inspect'],
    ['stop-observing', 'trip', '--inspect'],
  ])
    await assert.rejects(run(...invalid));
  const exported = await run('export-observations', 'trip');
  assert.equal(exported.collecting, true);
  assert.equal(exported.counts.retained, 0);
});

test('a failed post-write inspection rolls back only the new report', async (t) => {
  const { run, pin } = fixture(t);
  const item = pin('trip');
  const previous = await run(...report(item));
  const inspect = SkillLibrary.prototype.inspect;
  const fault = t.mock.method(SkillLibrary.prototype, 'inspect', function (...args) {
    const view = inspect.apply(this, args);
    if (view.selected.some((s) => s.observations.some((o) => o.evidence === 'reading-2')))
      throw Error('inspection interrupted');
    return view;
  });
  const args = report(item, 'reading-2');
  await assert.rejects(run(...args, '--inspect'), /inspection interrupted/);
  fault.mock.restore();
  assert.deepEqual((await run('inspect', 'trip')).selected[0].observations, [previous]);
  const retried = await run(...args, '--inspect');
  assert.deepEqual(retried.inspection.selected[0].observations, [previous, retried.receipt]);
});

test('a contradictory comparison cannot silently persist the final option', async (t) => {
  const { run, pin } = fixture(t);
  const item = pin('trip');
  for (const flags of [[], ['--inspect']]) {
    await assert.rejects(
      run(
        'observe',
        'trip',
        item.name,
        item.digest,
        'desk',
        'comparison',
        'review',
        '--result',
        'worse',
        '--result=better',
        ...flags,
      ),
      /--result only once/,
    );
  }
  assert.equal((await run('export-observations', 'trip')).counts.retained, 0);
});
