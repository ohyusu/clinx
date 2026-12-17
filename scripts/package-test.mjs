import {
  readFileSync,
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  realpathSync,
} from 'node:fs';
import { rehearse } from './rehearse.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const tmp = mkdtempSync(join(tmpdir(), 'clinx-package-'));
const env = {
  PATH: process.env.PATH,
  HOME: tmp,
  CLINX_HOME: join(tmp, 'private'),
  npm_config_registry: 'https://registry.npmjs.org/',
  npm_config_cache: process.env.npm_config_cache || join(process.env.HOME, '.npm'),
};
try {
  const npm = ['--ignore-scripts', '--no-audit', '--no-fund'];
  const [pack] = JSON.parse(
    execFileSync('npm', ['pack', '--json', '--pack-destination', tmp, ...npm], {
      encoding: 'utf8',
      env,
    }),
  );
  const tarball = join(tmp, pack.filename);
  console.log('Package SHA-256', createHash('sha256').update(readFileSync(tarball)).digest('hex'));
  const files = pack.files.map((s) => s.path);
  for (const file of [
    'bin/clinx.mjs',
    'npm-shrinkwrap.json',
    'dist/cli.js',
    'dist/index.d.ts',
    'web/index.html',
    'web/start.js',
    'web/first-plan.js',
    'web/flow.js',
    'web/reproduce.js',
    'web/site.js',
    'web/site-steps.js',
    'dist/delivery/site-actions.js',
    'dist/delivery/site-paths.js',
    'web/experience.js',
    'dist/delivery/first.js',
    'web/consumer.js',
    'web/continuity.js',
    'web/return.js',
    'dist/delivery/recovery.js',
    'dist/delivery/continuation.js',
    'dist/local-notes.js',
    'dist/projects.js',
    'dist/attention.js',
    'dist/session.js',
    'dist/return.js',
    'web/rehearsal.js',
    'dist/context/rehearsal.js',
    'dist/context/label.js',
    'dist/context/decision.js',
    'dist/answer.js',
    'dist/context/scope.js',
    'dist/handoff.js',
    'skills/clinx-knowledge/SKILL.md',
    'method',
    'schemas/Command.json',
    'dist/revisit/server.js',
    'dist/revisit/engine.js',
    'dist/revisit/session.js',
    'web/revisit.html',
    'web/revisit.js',
    'web/revisit.css',
    'examples/reservations/package.json',
  ]) {
    assert.ok(files.includes(file) || files.some((f) => f.startsWith(file + '/')), file);
  }
  assert.ok(
    files.every(
      (f) => !f.match(/(^|\/)(target|node_modules|\.clinx|\.env)(\/|$)|\.sqlite$|\.jar$/),
    ),
    files.filter((f) => f.includes('target')).join(','),
  );
  writeFileSync(join(tmp, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  execFileSync('npm', ['install', '--prefer-offline', '--omit=dev', tarball, ...npm], {
    env,
    cwd: tmp,
    stdio: 'inherit',
    timeout: 150000,
  });
  const root = join(tmp, 'node_modules', 'clinx'),
    bin = join(tmp, 'node_modules', '.bin', 'clinx');
  const manifest = JSON.parse(readFileSync(join(root, 'package.json')));
  const lock = JSON.parse(readFileSync(join(root, 'npm-shrinkwrap.json'))).packages;
  const checked = new Set();
  function deps(dir, tree) {
    for (const name of Object.keys(tree.dependencies ?? {})) {
      let p = dir;
      while (!existsSync(join(p, 'node_modules', name, 'package.json'))) {
        if (p === tmp || !p.startsWith(tmp)) throw Error('Missing ' + name);
        p = join(p, '..');
      }
      const dep = join(p, 'node_modules', name);
      if (checked.has(dep)) continue;
      checked.add(dep);
      const installed = JSON.parse(readFileSync(join(dep, 'package.json')));
      const versions = Object.entries(lock)
        .filter(([k]) => k === 'node_modules/' + name || k.endsWith('/node_modules/' + name))
        .map(([, v]) => v.version);
      assert.ok(
        versions.includes(installed.version),
        name + ' ' + installed.version + ' not pinned',
      );
      deps(dep, installed);
    }
  }
  deps(root, manifest);
  function cli(...args) {
    const r = spawnSync(bin, [...args, '--json'], {
      cwd: tmp,
      env,
      encoding: 'utf8',
      timeout: 40000,
    });
    assert.equal(r.status, 0, args.join(' ') + ' ' + r.stdout + ' ' + r.stderr);
    return JSON.parse(r.stdout);
  }
  assert.equal(cli('--version'), manifest.version);
  assert.equal(cli('assess', 'Check a route', '--root', tmp).mode, 'static');
  const session = cli('assess', '把标题从「甲」改为「乙」', '--session', '--root', tmp);
  assert.equal(session.saved, false);
  assert.match(session.text, /未登记工作/);
  assert.ok(!existsSync(env.CLINX_HOME));
  const goal = cli('draft', 'Verify the departure page', '--root', tmp);
  writeFileSync(join(tmp, 'goal.json'), JSON.stringify(goal));
  cli('start', 'dispatch', '--file', 'goal.json', '--request', 'first');
  assert.equal(cli('show', 'dispatch').work.seq, 1);
  assert.deepEqual(cli('deliver', 'recovery', 'dispatch'), {
    project: 'local',
    work: 'dispatch',
    delivery: null,
  });
  assert(!existsSync(join(env.CLINX_HOME, 'delivery')));
  assert.equal(cli('receipt', 'first').work, 'dispatch');
  assert.ok(cli('skills', 'list').items.length >= 2);
  const selection = cli('skills', 'preview', 'dispatch', 'builtin/clinx-delivery');
  cli('skills', 'lock', 'dispatch', 'builtin/clinx-delivery', '--confirm', selection.previewDigest);
  const read = cli('skills', 'read', 'dispatch', 'clinx-delivery');
  assert.equal(cli('skills', 'export-observations', 'dispatch').counts.retained, 0);
  const report = [
    'skills',
    'observe',
    'dispatch',
    'clinx-delivery',
    read.digest,
    'local',
    'read',
    'first',
  ];
  const both = cli(...report, '--inspect');
  assert.deepEqual(both.receipt, cli(...report));
  assert.deepEqual(both.inspection, cli('skills', 'inspect', 'dispatch'));
  assert.equal(both.inspection.selected[0].hostObservation, 'unknown');
  assert.equal(both.inspection.selected[0].observations.length, 1);
  const textReport = spawnSync(bin, [...report, '--inspect'], {
    cwd: tmp,
    env,
    encoding: 'utf8',
    timeout: 40000,
  });
  assert.equal(textReport.status, 0);
  assert.ok(textReport.stdout.includes('reported') && textReport.stdout.includes('unassessed'));
  assert.equal(cli('skills', 'export-observations', 'dispatch').counts.retained, 1);
  const remembered = cli('project', 'bind', 'routes', '--root', join(root, 'examples', 'routes'));
  assert.deepEqual(cli('project', 'list').items, [remembered]);
  assert.equal(cli('assess', 'route', '--project', 'routes', '--session').project, 'routes');
  assert.deepEqual(cli('attention', '--project', 'routes'), { items: [], next: null });
  assert.ok(cli('project', 'forget', 'routes', '--expect', remembered.version).workPreserved);
  cli('execution', 'hosts');
  const input = {
    id: 'hello',
    cwd: realpathSync(tmp),
    executable: realpathSync(process.execPath),
    host: 'command',
    args: ['-e', 'console.log(40+2)'],
  };
  writeFileSync(join(tmp, 'command.json'), JSON.stringify(input));
  const flags = ['--work', 'dispatch', '--file', 'command.json'];
  const plan = cli('execution', 'preview', ...flags);
  assert.equal(cli('execution', 'run', ...flags, '--approve', plan.digest).state, 'completed');
  assert.equal(
    cli('execution', 'status', '--work', 'dispatch', '--id', 'hello').state,
    'completed',
  );
  cli('evaluate', 'baseline');
  assert.equal(cli('qualify', 'catalog').requirements.length, 73);
  for (const cmd of ['qualify', 'delivery', 'device', 'outcomes', 'context', 'ops']) {
    assert.ok(cli(cmd === 'delivery' ? 'deliver' : cmd, 'help').includes('clinx'));
  }
  const bad = spawnSync(bin, ['show', '--json'], { env, cwd: tmp, encoding: 'utf8' });
  assert.notEqual(bad.status, 0);
  assert.ok(JSON.parse(bad.stdout).error);
  if (process.argv.length > 2) rehearse({ tmp, root, tarball, files, locations: checked.size });
  console.log(
    'Isolated installation and CLI checks passed. Runtime dependency locations:',
    checked.size,
  );
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
