// Start a private, socket-only disposable PostgreSQL cluster, never an existing server.
import { mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
const dir = mkdtempSync('/tmp/clinx-db-');
const data = join(dir, 'cluster');
function run(name, args, env = {}) {
  const r = spawnSync(name, args, { stdio: 'inherit', env: { ...process.env, ...env } });
  if (r.error) throw r.error;
  if (r.status !== 0) throw Error(name + ' failed with status ' + r.status);
}
let started = false;
try {
  run('initdb', [
    '--no-locale',
    '-E',
    'UTF8',
    '--auth-local=trust',
    '--auth-host=reject',
    '-D',
    data,
    '-U',
    'clinx',
  ]);
  run('pg_ctl', [
    '-D',
    data,
    '-l',
    join(dir, 'postgres.log'),
    '-o',
    "-c listen_addresses='' -k " + dir,
    '-w',
    'start',
  ]);
  started = true;
  run(
    process.execPath,
    [
      '--test',
      '--test-concurrency=1',
      'test/workspace.test.mjs',
      'test/answer-team.test.mjs',
      'test/read-coverage.test.mjs',
      'test/reporter-inbox.test.mjs',
      'test/attention.test.mjs',
      'test/artifacts.test.mjs',
      'test/continuity.test.mjs',
      'test/regression.test.mjs',
      'test/regression-version.test.mjs',
    ],
    {
      CLINX_TEST_POSTGRES: 'postgresql://clinx@localhost/postgres?host=' + encodeURIComponent(dir),
    },
  );
} finally {
  if (started) run('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']);
  rmSync(dir, { force: true, recursive: true });
}
