// Both clusters and socket paths are created here. No ambient application database is used.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { operationsCommand as ops } from '../dist/operations/commands.js';
import { TeamDatabase } from '../dist/storage/database.js';
import { initTeam, setMember } from '../dist/storage/access.js';
import { Workspace } from '../dist/task.js';
import { digest } from '../dist/identity.js';
const base = mkdtempSync('/tmp/clinx-backup-'),
  data = join(base, 'source');
const bin = dirname(execFileSync('which', ['initdb'], { encoding: 'utf8' }).trim());
const tool = (tool, args) =>
  execFileSync(join(bin, tool), args, {
    env: { PATH: bin + ':/usr/bin:/bin', LC_ALL: 'C' },
    stdio: 'ignore',
    timeout: 90000,
  });
let running = false;
try {
  tool('initdb', [
    '--no-locale',
    '-E',
    'UTF8',
    '--auth-local=trust',
    '--auth-host=reject',
    '-D',
    data,
    '-U',
    'fixture',
  ]);
  tool('pg_ctl', [
    '-D',
    data,
    '-l',
    join(base, 'pg.log'),
    '-w',
    '-o',
    "-c listen_addresses='' -k " + base,
    'start',
  ]);
  running = true;
  const db = await TeamDatabase.open(
    'postgresql://fixture@localhost:5432/postgres?host=' + encodeURIComponent(base),
    true,
  );
  try {
    const owner = await initTeam(db, 'project', 'owner');
    const access = { mode: 'team', token: owner };
    const executor = await setMember(db, 'project', access, 'author', ['contributor'], 0);
    await setMember(db, 'project', access, 'former', ['reader'], 0);
    await setMember(db, 'project', access, 'former', [], 1);
    await setMember(db, 'project', access, 'reviewer', ['reviewer'], 0);
    const api = new Workspace(db, 'project', { mode: 'team', token: executor.token });
    const goal = {
      title: 'Example',
      detail: 'Deliver a test artifact',
      finish: 'preview',
      restrictions: [],
      checks: [
        {
          id: 'check',
          subject: 'experience',
          method: 'review',
          when: 'Open',
          expect: 'Visible',
          category: 'required',
        },
      ],
      combinations: [
        {
          id: 'group',
          environment: 'test',
          consumer: 'reviewer',
          data: 'sample',
          checks: ['check'],
        },
      ],
      executor: 'author',
      reviewer: 'reviewer',
      independent: true,
      freshnessSeconds: 600,
    };
    await api.apply({ type: 'open', work: 'example', requestId: 'initial', goal, expected: 0 });
    await api.apply({
      type: 'deliver',
      work: 'example',
      requestId: 'delivery',
      rev: 1,
      expected: 1,
      content: {
        label: 'Example',
        summary: 'Check output',
        configuration: digest('config'),
        components: [
          {
            id: 'app',
            source: digest('source'),
            recipe: digest('recipe'),
            artifact: digest('artifact'),
          },
        ],
      },
    });
  } finally {
    await db.close();
  }
  const src = ['--pg-socket', base, '--database', 'postgres', '--user', 'fixture'];
  const h = await ops(['health', ...src]);
  assert.equal(h.coverage.missing, 1);
  const archive = join(base, 'archive'),
    to = join(base, 'recovered');
  const saved = await ops(['backup', ...src, '--to', archive]);
  tool('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']);
  running = false;
  const from = ['--from', archive, '--digest', saved.sha256];
  await ops(['verify', ...from]);
  const restored = await ops(['restore', ...from, '--to', to, '--pg-bin', bin]);
  assert.equal(restored.health.receipts, 2);
  assert.equal(restored.verified, true);
  assert.equal(restored.sealed, true);
  assert(!existsSync(join(to, 'cluster', 'postmaster.pid')));
  assert(existsSync(join(to, '.clinx-recovery')));
  console.log(
    'PASS: two isolated socket-only PostgreSQL clusters, original stopped before recovery. Data-only restore verified and sealed.',
  );
} finally {
  if (running) tool('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']);
  if (!existsSync(join(base, 'recovered', 'cluster', 'postmaster.pid')))
    rmSync(base, { recursive: true, force: true });
}
