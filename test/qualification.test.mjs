import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { mkdtemp, rm, writeFile, mkdir, symlink, link, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { bytesHash, digest } from '../dist/identity.js';
import { candidateId } from '../dist/verify.js';
import { qualificationCommand as cli } from '../dist/qualification/commands.js';
const invoke = (...args) => cli(args);
const catalog = await invoke('catalog');

async function trial(t) {
  const dir = await mkdtemp(join(tmpdir(), 'clinx-qualification-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = (id) => join(dir, id);
  const put = async (name, value) => {
    await writeFile(path(name), JSON.stringify(value));
    return path(name);
  };
  const key = (id) => path(id + '.pem');
  const principal = (id) => invoke('keygen', id, key(id));
  const [author, coordinator, tester, peer] = await Promise.all(
    ['author', 'chair', 'tester', 'peer'].map(principal),
  );
  const dual = ['qa', 'adopter'];
  const expires = Date.now() + 86400000;
  const policy = {
    id: 'test',
    expires,
    authors: [author],
    coordinator,
    inspectors: [
      { ...tester, roles: catalog.roles.filter((r) => !dual.includes(r)) },
      { ...peer, roles: dual },
    ],
  };
  const plan = {
    ...catalog.plan,
    scope: 'Local review of one controlled configuration',
    expires,
    combinations: [
      {
        ...catalog.plan.combinations[0],
        environment: 'isolated',
        consumer: 'web',
        data: 'readers',
        binding: digest('observed configuration'),
      },
    ],
  };
  const arc = path('package.bin'),
    data = 'test archive';
  await writeFile(arc, data);
  const candidate = {
    label: 'test',
    summary: 'fresh build',
    configuration: digest('settings'),
    components: [
      {
        id: 'release',
        source: digest('source'),
        recipe: digest('recipe'),
        artifact: bytesHash(data),
      },
    ],
  };
  const policyPath = await put('policy.json', policy);
  const pin = await invoke('trust', policyPath);
  const base = ['--trust', pin.trust, '--policy', policyPath, '--package', arc];
  const freeze = [
    ...base,
    '--plan',
    await put('plan.json', plan),
    '--candidate',
    await put('candidate.json', candidate),
    '--key',
    key('chair'),
  ];
  const target = await invoke('freeze', ...freeze);
  const args = [...base, '--manifest', await put('manifest.json', target)];
  const root = path('evidence');
  await mkdir(root);
  const audit = [...args, '--root', root];
  const getForm = (id) => invoke('form', ...args, '--id', id);
  async function sign(id, form, as = id) {
    return invoke(
      'sign',
      ...audit,
      '--key',
      key(as),
      '--input',
      await put(id + '-form.json', form),
    );
  }
  async function fill(id) {
    const form = await getForm(id);
    for (const item of form.items) {
      const requirement = catalog.requirements.find((c) => c.id === item.check);
      const file = id + '-' + item.check + '.txt';
      await writeFile(join(root, file), 'Synthetic test output ' + file);
      Object.assign(item, {
        outcome: 'pass',
        mode: requirement.evidence,
        actual: 'Simulated test data for a signature test only',
        observedAt: Date.now(),
        files: [file],
      });
    }
    return form;
  }
  const seal = async (reports) => [
    '--seal',
    await put('seal.json', await invoke('seal', ...audit, ...reports, '--key', key('chair'))),
  ];
  const verify = (...extra) => invoke('verify', ...audit, ...extra);
  return {
    path,
    put,
    policy,
    plan,
    author,
    candidate,
    key,
    base,
    freeze,
    target,
    args,
    audit,
    arc,
    root,
    getForm,
    sign,
    fill,
    seal,
    verify,
  };
}

test('catalog covers 18 sets of three, journeys and 14 gates with two dual sign-offs', async (t) => {
  const f = await trial(t);
  assert.equal(catalog.requirements.length, 73);
  assert.equal(catalog.requirements.filter((c) => c.family === 'scenario').length, 54);
  assert.equal(catalog.requirements.filter((c) => c.family === 'gate').length, 14);
  assert.equal(f.target.target.candidateId, candidateId(f.candidate));
  const empty = await f.verify();
  assert.equal(empty.required, 75);
  assert.equal(empty.passing, 0);
  assert.ok(empty.rows.every((r) => r.outcome === 'unknown'));
  assert.equal(empty.releaseAuthorized, false);
  assert.equal(empty.superiorityCertified, false);
  const a = await f.fill('tester'),
    b = await f.fill('peer');
  const reports = [
    '--report',
    await f.put('one.json', await f.sign('tester', a)),
    '--report',
    await f.put('two.json', await f.sign('peer', b)),
  ];
  const unsigned = await f.verify(...reports);
  assert.equal(unsigned.state, 'blocked');
  assert.equal(unsigned.passing, 75);
  const seal = await f.seal(reports);
  const result = await f.verify(...reports, ...seal);
  assert.equal(result.state, 'ready-for-review');
  assert.equal(result.sealed, true);
  assert.equal(result.releaseAuthorized, false);
  assert.equal(result.superiorityCertified, false);
  const missing = await f.verify(...reports.slice(0, 2), ...seal);
  assert.equal(missing.state, 'blocked');
  assert.equal(missing.sealed, false);
  assert.deepEqual(
    missing.rows.filter((r) => r.outcome === 'unknown').map((r) => r.check),
    ['G08', 'G10'],
  );
  await writeFile(join(f.root, a.items[0].files[0]), 'changed after approval');
  const changed = await f.verify(...reports, ...seal);
  assert.equal(changed.state, 'blocked');
  assert.ok(changed.rows[0].gaps.includes('changed-evidence'));
  await writeFile(f.arc, 'other build');
  const swapped = await f.verify(...reports, ...seal);
  assert.equal(swapped.passing, 0);
  assert.ok(swapped.gaps.includes('changed-package'));
  await assert.rejects(invoke('freeze', ...f.freeze), /component/);
});

test('pinned authority separates authors, coordinator and review roles and rejects altered manifests', async (t) => {
  const f = await trial(t);
  const p = f.policy;
  await assert.rejects(invoke('keygen', 'author', f.key('author')), /EEXIST/);
  for (const policy of [
    { ...p, coordinator: f.author },
    { ...p, coordinator: { ...p.coordinator, publicKey: f.author.publicKey } },
    {
      ...p,
      inspectors: [
        { ...p.inspectors[0], roles: catalog.roles.filter((r) => r !== 'qa') },
        { ...p.inspectors[1], roles: ['qa'] },
      ],
    },
  ]) {
    await assert.rejects(invoke('trust', await f.put('invalid.json', policy)));
  }
  await assert.rejects(invoke('freeze', ...f.freeze.slice(0, -1), f.key('author')), /signing key/);
  const forged = structuredClone(f.target);
  forged.target.plan.scope = 'Unrelated release';
  await f.put('manifest.json', forged);
  await assert.rejects(f.verify(), /signature/);
  await f.put('manifest.json', f.target);
  await f.put('policy.json', { ...p, id: 'altered' });
  await assert.rejects(f.verify(), /independently pinned/);
  await f.put('policy.json', p);
  await f.put('plan.json', {
    ...f.plan,
    combinations: [{ ...f.plan.combinations[0], checks: ['G13'] }],
  });
  await assert.rejects(invoke('freeze', ...f.freeze), /every catalog/);
});
test('failure, unknown, timeout, skipped and transferred items stay in the denominator after sealing', async (t) => {
  const f = await trial(t);
  const reports = [];
  for (const id of ['tester', 'peer']) {
    const form = await f.fill(id);
    const outcomes = ['fail', 'unknown', 'timeout', 'skipped', 'takeover'];
    form.items.forEach((item, i) => {
      item.outcome = outcomes[i % 5];
      if (item.outcome !== 'fail') item.files = [];
    });
    reports.push('--report', await f.put(id + '.json', await f.sign(id, form)));
  }
  const seal = await f.seal(reports);
  const result = await f.verify(...reports, ...seal);
  assert.equal(result.sealed, true);
  assert.equal(result.state, 'blocked');
  assert.equal(result.passing, 0);
  assert.deepEqual(
    result.rows.slice(0, 5).map((r) => r.outcome),
    ['fail', 'unknown', 'timeout', 'skipped', 'takeover'],
  );
  const forged = JSON.parse(await readFile(reports[1], 'utf8'));
  forged.batch.items[0].outcome = 'pass';
  await f.put('tester.json', forged);
  await assert.rejects(f.verify(...reports, ...seal), /signature/);
});
test('wrong key, impersonation, wrong hardware, copied evidence, old timestamps and duplicate claims never qualify', async (t) => {
  const f = await trial(t);
  const g = await f.fill('tester');
  g.items = g.items.filter((i) =>
    ['S06.positive', 'S01.positive', 'S01.neighbor', 'G13'].includes(i.check),
  );
  const first = g.items[0];
  await assert.rejects(f.sign('tester', g, 'author'), /signing key/);
  await assert.rejects(f.sign('tester', { ...g, inspector: 'peer' }, 'peer'), /unauthorized/);
  await assert.rejects(f.sign('tester', { ...g, manifest: digest('other') }), /current/);
  await assert.rejects(
    f.sign('tester', { ...g, items: [{ ...first, observedAt: f.target.target.created - 1 }] }),
    /freeze/,
  );
  await assert.rejects(f.sign('tester', { ...g, items: [{ ...first, files: [] }] }), /Attach/);
  const duplicate = g.items[1];
  duplicate.files = first.files;
  g.items.find((i) => i.check === 'S06.positive').mode = 'simulation';
  g.items.find((i) => i.check === 'G13').mode = 'self-report';
  const reports = ['--report', await f.put('batch.json', await f.sign('tester', g))];
  const result = await f.verify(...reports);
  assert.equal(result.passing, 0);
  assert.equal(result.rows.filter((r) => r.gaps.includes('reused-primary-evidence')).length, 2);
  assert.equal(result.rows.filter((r) => r.gaps.includes('insufficient-observation')).length, 2);
  const additional = await f.sign('tester', { ...g, items: [{ ...first, outcome: 'fail' }] });
  const conflict = await f.verify(
    ...reports,
    '--report',
    await f.put('additional.json', additional),
  );
  assert.equal(conflict.rows[0].outcome, 'fail');
  assert.ok(conflict.rows[0].gaps.includes('conflicting-reports'));
  await assert.rejects(f.seal(reports), /each item/);
});
test('evidence path escapes, symbolic links, hard links and expired trust are rejected', async (t) => {
  const f = await trial(t),
    g = await f.getForm('tester');
  const symlinkPath = join(f.root, 'linked.txt'),
    hard = join(f.root, 'hard.txt');
  await symlink(f.path('candidate.json'), symlinkPath);
  await link(f.path('candidate.json'), hard);
  for (const file of ['../candidate.json', 'linked.txt', 'hard.txt']) {
    const item = {
      ...g.items[0],
      outcome: 'pass',
      observedAt: Date.now(),
      actual: 'read',
      mode: 'observed',
      files: [file],
    };
    await assert.rejects(f.sign('tester', { ...g, items: [item] }));
  }
  t.mock.method(Date, 'now', () => f.policy.expires);
  await assert.rejects(f.verify(), /expired/);
});

test('the CLI returns a nonzero status with a machine-readable row for every uninspected requirement', async (t) => {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const f = await trial(t);
  const cliPath = fileURLToPath(new URL('../bin/clinx.mjs', import.meta.url));
  const p = spawnSync(process.execPath, [cliPath, 'qualify', 'verify', ...f.audit, '--json'], {
    cwd: f.root,
    env: { PATH: process.env.PATH, CLINX_HOME: f.path('unused') },
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(p.status, 1);
  const result = JSON.parse(p.stdout);
  assert.equal(result.state, 'blocked');
  assert.equal(result.required, 75);
  assert.equal(result.rows[0].reported.length, 0);
  assert.equal(result.rows[0].outcome, 'unknown');
});
