import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { z } from 'zod';
import * as model from '../dist/index.js';

const read = (p) => readFileSync(p, 'utf8');
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const json = (p) => JSON.parse(read(p));
const manifest = json('package.json'),
  lock = json('npm-shrinkwrap.json');
assert.equal(manifest.version, lock.version);
assert.equal(lock.lockfileVersion, 3);
assert.deepEqual(manifest.dependencies, lock.packages[''].dependencies);
assert.deepEqual(manifest.devDependencies, lock.packages[''].devDependencies);
assert.ok(!existsSync('package-lock.json'), 'Only npm-shrinkwrap.json may lock the distribution');
for (const [k, p] of Object.entries(lock.packages))
  if (k) {
    assert.ok(
      /^https:\/\/registry\.npmjs\.org\//.test(p.resolved) && p.integrity.startsWith('sha512-'),
      k,
    );
    if (!p.optional || existsSync(k))
      assert.equal(json(join(k, 'package.json')).version, p.version, k);
  }
const schemas = {
  ...model.publicSchemas,
  ...model.evaluationSchemas,
  ...model.qualificationSchemas,
  ...model.executionSchemas,
};
for (const k of [
  'BuildInput',
  'Share',
  'Probe',
  'DevicePlan',
  'DeviceTrace',
  'DeliveryPlan',
  'DeliveryProfile',
])
  schemas[k] = model[k];
assert.deepEqual(
  readdirSync('schemas').sort(),
  Object.keys(schemas)
    .map((k) => k + '.json')
    .sort(),
  'Stale schemas',
);
for (const [name, s] of Object.entries(schemas))
  assert.deepEqual(
    json('schemas/' + name + '.json'),
    z.toJSONSchema(s, { target: 'draft-2020-12', io: 'input' }),
    name,
  );

const paths = execFileSync(
  'git',
  ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
  { encoding: 'utf8' },
)
  .split('\0')
  .filter(Boolean)
  .sort();
assert.ok(
  paths.includes('src/schema.ts') && paths.includes('README.md'),
  'Run in the source checkout',
);
const docs = {};
for (const path of paths) {
  assert.ok(
    !/(^|\/)(?:node_modules|target|\.clinx|dist|coverage|\.env(?:\.[^/]+)?)(?:\/|$)|\.(?:sqlite|log|jar|pem|tgz|key|zip)$/.test(
      path,
    ),
    path,
  );
  assert.ok(lstatSync(path).isFile(), 'Expected a regular file at ' + path);
  const raw = read(path);
  assert.ok(!/[\u0000\u001b]/u.test(raw) && !/[ \t]+$/m.test(raw), path);
  assert.ok(
    !/\/(?:Users|home)\/[a-z\d._-]+\//i.test(raw) &&
      !/-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/.test(raw),
    'Machine-specific content in ' + path,
  );
  if (path.endsWith('.json')) JSON.parse(raw);
  if (!path.endsWith('.md')) continue;
  const body = raw.replace(/```[^]*?```/g, '');
  for (const [, url] of body.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^(https?:|mailto:|#)/.test(url)) continue;
    const target = relative('.', resolve(dirname(path), decodeURIComponent(url.split('#')[0])));
    assert.ok(!target.startsWith('..') && paths.includes(target), path + ' links to ' + target);
  }
  if (path === 'AGENTS.md' || path.startsWith('skills/')) continue;
  const en = path.replace(/\.zh-CN\.md$/, '.md');
  const zh = en.replace(/\.md$/, '.zh-CN.md');
  assert.ok(paths.includes(en) && paths.includes(zh), 'Missing translation for ' + path);
  if (en === path) docs[en] = { english: sha(en), chinese: sha(zh) };
}
const file = 'docs/translations.json';
if (process.argv[2] === '--record-reviewed-guides' && process.argv.length === 3) {
  writeFileSync(file, JSON.stringify(docs, null, 2) + '\n');
} else {
  assert.deepEqual(
    json(file),
    docs,
    'Review both languages against actual behavior before updating guide checksums',
  );
}
console.log(
  'Repository checks passed for ' +
    paths.length +
    ' files, ' +
    Object.keys(schemas).length +
    ' schemas, ' +
    Object.keys(docs).length +
    ' guide pairs.',
);
