import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, cpSync, mkdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { saveProfile } from '../dist/delivery/setup.js';
import { projectSet } from '../dist/linked.js';
import { captureBuild } from '../dist/evidence.js';
import { nativeProjects } from '../dist/delivery/plan.js';
import { previewExecution } from '../dist/execution/model.js';
import { temp } from './helpers.mjs';

function directories(t) {
  const home = realpathSync(temp(t));
  const root = join(home, 'client'),
    api = join(home, 'list');
  for (const dir of [root, api]) {
    mkdirSync(dir);
    writeFileSync(join(dir, 'row.json'), '[]');
    writeFileSync(join(dir, 'config.json'), '{}');
  }
  return { home, root, api, links: [{ id: 'api', root: api }] };
}
const build = {
  label: 'Selection',
  summary: 'List results',
  configuration: 'config.json',
  components: [
    { id: 'client', source: ['row.json'], recipe: 'config.json', artifact: 'row.json' },
    {
      id: 'service',
      source: ['@api/row.json'],
      recipe: '@api/config.json',
      artifact: '@api/row.json',
    },
  ],
};
test('capture CLI identifies project roles independently of machine and checkout location', async (t) => {
  const { root, api, home, links } = directories(t);
  const cli = fileURLToPath(new URL('../bin/clinx.mjs', import.meta.url));
  writeFileSync(join(home, 'build.json'), JSON.stringify(build));
  const run = (...flags) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [cli, 'capture', '--root', 'client', '--file', 'build.json', '--json', ...flags],
        { cwd: home, stdio: 'pipe', encoding: 'utf8' },
      ),
    );
  const before = run('--link', 'api=list');
  assert.deepEqual(before, await captureBuild(root, build, links));
  assert.throws(() => run('--link', 'api=list', '--link', 'api=client'));
  assert.throws(() => run('--link', 'missing'));
  cpSync(api, join(root, '@api'), { recursive: true });
  const plain = run();
  assert.notEqual(plain.components[1].source, before.components[1].source);
  assert.equal(plain.components[1].artifact, before.components[1].artifact);
  const other = directories(t);
  assert.deepEqual(await captureBuild(other.root, build, other.links), before);
  writeFileSync(join(api, 'row.json'), '[1]');
  const after = run('--link', 'api=list');
  assert.deepEqual(after.components[0], before.components[0]);
  assert.notEqual(after.components[1].source, before.components[1].source);
  assert.notEqual(after.components[1].artifact, before.components[1].artifact);
});
test('an editor cannot silently acquire a dependency or a build-only output directory', (t) => {
  const { links, api } = directories(t);
  const plan = {
    links,
    build,
    writable: ['row.json', '@api/out.json'],
    buildCommand: {},
    host: { host: 'codex' },
  };
  assert.deepEqual(nativeProjects(plan), []);
  plan.host.writeLinks = ['api'];
  assert.throws(() => nativeProjects(plan), /writeLinks/);
  delete plan.buildCommand;
  assert.deepEqual(nativeProjects(plan), [api]);
  plan.writable = ['@api/row.json'];
  plan.host = { host: 'claude' };
  assert.throws(() => nativeProjects(plan), /writeLinks/);
  plan.host.writeLinks = ['api'];
  assert.deepEqual(nativeProjects(plan), [api]);
  plan.host.host = 'command';
  assert.throws(() => nativeProjects(plan), /writeLinks/);
});
test('native access requires an exclusive preview for the exact directory instance', (t) => {
  const { root, api, home } = directories(t);
  const state = realpathSync(temp(t));
  const request = {
    host: 'codex',
    id: 'check',
    executable: process.execPath,
    cwd: root,
    prompt: 'Check the list',
    additionalWriteRoots: [api],
  };
  const preview = (changes = {}) => previewExecution(state, 'w', { ...request, ...changes }).digest;
  const first = preview();
  assert.throws(() => preview({ resources: ['console'] }));
  assert.throws(() => preview({ additionalWriteRoots: [home] }));
  assert.throws(() => preview({ additionalWriteRoots: [state] }));
  assert.throws(() => preview({ additionalWriteRoots: [api, api] }));
  assert.throws(() => preview({ host: 'command', prompt: undefined }));
  renameSync(api, join(home, 'previous'));
  mkdirSync(api);
  assert.notEqual(preview(), first);
});

test('directory separation also applies through a case alias on insensitive volumes', (t) => {
  const { root, home } = directories(t);
  const alternate = join(home, 'CLIENT');
  const child = join(root, 'nested');
  mkdirSync(child);
  const alias = existsSync(alternate) ? alternate : root;
  assert.throws(() => projectSet(child, [{ id: 'also', root: alias }]), /overlapping/);
  assert.throws(() => projectSet(child, undefined, alias), /separate/);
  assert.throws(
    () =>
      saveProfile(
        { plan: { root: join(home, 'list'), links: [{ id: 'api', root }] } },
        join(alias, 'profile.json'),
        realpathSync(temp(t)),
      ),
    /outside/,
  );
});
