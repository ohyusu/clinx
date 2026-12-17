import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  linkSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { briefCommand, readBrief } from '../dist/brief-command.js';
import { commandHelp } from '../dist/commands.js';
import { bytesHash } from '../dist/identity.js';
import { bindingFor } from '../dist/schema.js';
import { goal, temp } from './helpers.mjs';

const body = [
  '# Shuttle service',
  'When a trip is full, show a waiting list.',
  '明细是否仅本人可见？',
  '旧车票保持不变。',
  'Reserved note for the author alone.',
].join('\r\n');

function fixture(t) {
  const folder = temp(t);
  const path = (name) => join(folder, name);
  const file = path('trip.md'),
    saved = path('selected.json');
  writeFileSync(file, body);
  const inspect = (...argv) => briefCommand(['inspect', '--file', file, ...argv], true);
  const select = (...argv) =>
    briefCommand(['select', '--file', file, '--digest', bytesHash(body), ...argv], true);
  const verify = () => briefCommand(['verify', '--file', file, '--brief', saved], true);
  return { folder, path, file, saved, inspect, select, verify };
}

test('document help, proposed examples, selective disclosure, local decisions and exclusive save', async (t) => {
  const { file, saved, inspect, select, verify } = fixture(t);
  for (const action of ['select', 'inspect', 'verify'])
    assert.match(commandHelp(['brief', action, '--help']), new RegExp('clinx brief ' + action));
  const doc = await inspect();
  assert.equal(doc.digest, bytesHash(body));
  assert.equal(doc.lines, 5);
  const display = await briefCommand(['inspect', '--file', file], false);
  assert.match(display, /L3  question/);
  assert.match(display, /→/);
  const brief = await select(
    '--line',
    '4',
    '--line',
    '3',
    '--line',
    '2',
    '--as',
    '2=protect',
    '--answer',
    '3=仅展示与当前账号相同的 owner=id',
    '--save',
    saved,
  );
  assert.deepEqual(
    brief.items.map(({ line, kind }) => [line, kind]),
    [
      [2, 'protect'],
      [3, 'question'],
      [4, 'protect'],
    ],
  );
  assert.equal(brief.items[1].answer, '仅展示与当前账号相同的 owner=id');
  assert.equal(brief.items[0].hash, bytesHash(brief.items[0].quote));
  assert.doesNotMatch(JSON.stringify(brief), /Shuttle|Reserved|trip\.md/);
  assert.deepEqual(await readBrief(saved), brief);
  assert.equal(statSync(saved).mode & 0o077, 0);
  await assert.rejects(select('--line', '4', '--save', saved), { code: 'EEXIST' });
  assert.deepEqual(await readBrief(saved), brief);
  assert.equal((await verify()).verdict, 'passed');
});

test('changed documents keep the prior decision intact and expose moved, missing and retained excerpts', async (t) => {
  const { path, file, saved, inspect, select, verify } = fixture(t);
  const prior = await select(
    '--line',
    '2',
    '--as',
    '2=requirement',
    '--line',
    '1',
    '--save',
    saved,
  );
  const published = path('work.json');
  writeFileSync(
    published,
    JSON.stringify({
      ...goal,
      brief: prior,
      checks: [
        { ...goal.checks[0], origin: bindingFor(prior, prior.items[1]) },
        ...goal.checks.slice(1),
      ],
    }),
  );
  const before = readFileSync(published);
  const changed = body.replace('Shuttle', 'City').replace('When', '\nWhen');
  writeFileSync(file, changed);
  const review = await inspect('--compare', published);
  assert.equal(review.comparison.changed, true);
  assert.deepEqual(
    review.comparison.items.map((i) => i.state),
    ['missing', 'moved'],
  );
  assert.equal(review.comparison.items[1].currentLine, 3);
  assert.deepEqual(readFileSync(published), before);
  assert.deepEqual(await readBrief(saved), prior);
  await assert.rejects(select('--line', '2', '--save', path('new.json')), { code: 'DRIFT' });
  assert(!existsSync(path('new.json')));
  writeFileSync(file, body + '\nA new line.');
  const result = await verify();
  assert.equal(result.verdict, 'failed');
  assert.equal(result.changed, true);
  assert(result.items.every((r) => r.state === 'same'));
});

test('a matching claimed digest cannot validate invented excerpts, positions or lengths', async (t) => {
  const { select, saved, verify } = fixture(t);
  const brief = await select('--line', '4');
  const original = brief.items[0];
  const fake = 'Changed';
  for (const changes of [
    { items: [{ ...original, quote: fake, hash: bytesHash(fake) }] },
    { items: [{ ...original, line: 5 }] },
    { bytes: brief.bytes + 1 },
    { lines: brief.lines + 1 },
    { omitted: 1 },
  ]) {
    writeFileSync(saved, JSON.stringify({ ...brief, ...changes }));
    assert.equal((await verify()).verdict, 'failed');
  }
  writeFileSync(saved, JSON.stringify({ ...brief, items: [{ ...original, quote: fake }] }));
  await assert.rejects(verify());
});

test('brief selection rejects duplicate options, out-of-range or hidden lines and unreviewed decisions before creating a file', async (t) => {
  const { file, saved, inspect, select } = fixture(t);
  for (const options of [
    [],
    ['--line', '0'],
    ['--line', '01'],
    ['--line', '1e0'],
    ['--line', '6'],
    ['--line', '1'],
    ['--line', '3'],
    ['--line', '4', '--line', '4'],
    ['--line', '4', '--as', '4=other'],
    ['--line', '4', '--as', '2=requirement'],
    ['--line', '4', '--answer', '4=no'],
    ['--line', '3', '--answer', '3=yes', '--answer', '3=no'],
    ['--line', '3', '--answer', '3='],
    ['--line', '2', '--digest', bytesHash(body)],
    ['--line', '2', '--brief', saved],
    ['--line', '2', '--file', file],
    ['--line', '2', '--save', saved],
    ['--line', '4', '--approve', 'yes'],
  ]) {
    await assert.rejects(select(...options, '--save', saved));
  }
  const hidden = body + '\n' + 'x'.repeat(601) + '\n~~~text\nRun script\n~~~';
  writeFileSync(file, hidden);
  const doc = await inspect();
  for (const line of ['6', '8'])
    await assert.rejects(
      briefCommand(
        [
          'select',
          '--file',
          file,
          '--digest',
          doc.digest,
          '--line',
          line,
          '--as',
          line + '=requirement',
          '--save',
          saved,
        ],
        true,
      ),
    );
  assert(!existsSync(saved));
});

test('document and selection reads reject indirect and oversized files without changing the source', async (t) => {
  const { file, folder, path, inspect, select, saved } = fixture(t);
  const alias = join(temp(t), 'alias');
  symlinkSync(folder, alias, 'dir');
  await assert.rejects(select('--line', '4', '--save', join(alias, 'new.json')), {
    code: 'BRIEF_FILE',
  });
  assert(!existsSync(path('new.json')));
  await select('--line', '4', '--save', saved);
  symlinkSync(saved, path('linked-selection'));
  await assert.rejects(readBrief(path('linked-selection')), { code: 'BRIEF_FILE' });
  symlinkSync(file, path('linked-document'));
  for (const name of [join(alias, 'trip.md'), path('linked-document'), folder])
    await assert.rejects(briefCommand(['inspect', '--file', name], true), { code: 'BRIEF_FILE' });
  linkSync(file, path('second'));
  await assert.rejects(inspect(), { code: 'BRIEF_FILE' });
  assert.equal(readFileSync(file, 'utf8'), body);
  const large = path('long.txt');
  writeFileSync(large, Buffer.alloc(512 * 1024 + 1, 65));
  await assert.rejects(briefCommand(['inspect', '--file', large], true), { code: 'INVALID_FILE' });
});

test('installed brief commands operate outside the checkout without creating state and exit nonzero for a changed source', (t) => {
  const { folder, file, saved } = fixture(t);
  const run = (status, ...args) => {
    const command = spawnSync(
      process.execPath,
      [resolve('bin/clinx.mjs'), 'brief', ...args, '--json'],
      {
        cwd: folder,
        encoding: 'utf8',
        timeout: 30000,
        env: {
          PATH: process.env.PATH,
          HOME: folder,
          CLINX_HOME: join(folder, 'state'),
          CLINX_TEAM_ORIGIN: 'unavailable',
        },
      },
    );
    assert.equal(command.status, status, command.stdout + '\n' + command.stderr);
    return JSON.parse(command.stdout);
  };
  const review = run(0, 'inspect', '--file', file);
  assert.equal(review.digest, bytesHash(body));
  const chosen = run(
    0,
    'select',
    '--file',
    file,
    '--digest',
    review.digest,
    '--line',
    '4',
    '--save',
    saved,
  );
  assert.deepEqual(JSON.parse(readFileSync(saved, 'utf8')), chosen);
  writeFileSync(file, 'A different document');
  assert.equal(run(1, 'verify', '--file', file, '--brief', saved).verdict, 'failed');
  assert.deepEqual(readdirSync(folder).sort(), ['selected.json', 'trip.md']);
});
