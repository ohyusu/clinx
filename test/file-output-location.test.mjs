import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { assess } from '../dist/inspect.js';
import { sessionNote } from '../dist/session.js';

const goal = '导出清单中断后重试多出一行，正常导出不要变';
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'clinx-output-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  async function put(path, body) {
    const n = join(dir, path);
    await mkdir(dirname(n), { recursive: true });
    await writeFile(n, body);
  }
  await put(
    'tools/package.json',
    JSON.stringify({ scripts: { 'export:table': 'node ./runner.mjs' } }),
  );
  await put('tools/runner.mjs', "import {run} from './app/run.mjs';\nrun();");
  await put(
    'tools/app/run.mjs',
    "import {put} from './table.mjs';import {save} from './cursor.mjs';\nexport function run(){put();save()}",
  );
  await put(
    'tools/app/table.mjs',
    "import * as fs from 'node:fs';\n// fs.appendFileSync('audit','ignored')\nexport function put(){fs.appendFileSync('table.csv','row')}",
  );
  await put(
    'tools/app/cursor.mjs',
    "import * as fs from 'node:fs';\nexport function save(){fs.writeFileSync('cursor','1')}",
  );
  await put('README.md', goal);
  await put(
    'tools/app/unused.mjs',
    '// ' + goal + "\nrequire('fs').appendFileSync('untouched','row')",
  );
  return { dir, put, read: () => assess({ goal, roots: [dir] }) };
}

test('follow a literal nested package entry to output and progress, preserving evidence and ignoring inactive code', async (t) => {
  const { read, dir } = await fixture(t);
  const r = await read();
  assert.deepEqual(
    r.suggestions.map((p) => [p.path, p.line]),
    [
      ['tools/app/run.mjs', 1],
      ['tools/app/table.mjs', 3],
      ['tools/app/cursor.mjs', 2],
    ],
  );
  for (const p of r.suggestions)
    assert.ok(
      r.graph.nodes.some(
        (n) => n.path === p.path && n.source === p.source && n.digest === p.digest,
      ),
    );
  const note = sessionNote(r);
  assert.match(note.text, /runner\.mjs/);
  assert.match(note.text, /静态导入/);
  assert.equal(note.saved, false);
  assert.deepEqual((await readdir(dir)).sort(), ['README.md', 'tools']);
  const explicit = await assess({ goal: goal + '，核对 tools/runner.mjs', roots: [dir] });
  assert.equal(explicit.suggestions[0].path, 'tools/runner.mjs');
});

test('ambiguous exports, unresolved imports, comments, dynamic loading and shell fragments are not proof of the writer', async (t) => {
  const { read, put, dir } = await fixture(t);
  await put('tools/runner.mjs', "import './app/run.mjs';import './app/unused.mjs';");
  const a = await read();
  assert.deepEqual(a.suggestions, []);
  assert.match(a.gaps.join(' '), /多个/);
  for (const code of [
    "import './app/not-present.mjs';import './app/run.mjs';",
    "/* import './app/run.mjs' */\nconsole.log('appendFileSync()')",
    "import('./app/'+file);\nimport './app/run.mjs';",
    "require(moduleName);require('./app/run.mjs')",
    "import '../../../../other/app.mjs';",
  ]) {
    await put('tools/runner.mjs', code);
    assert.deepEqual((await read()).suggestions, [], code);
  }
  for (const scripts of [
    { export: 'node runner.mjs && touch launched' },
    { export: 'node runner.mjs', download: 'node second.mjs' },
  ]) {
    await put('tools/package.json', JSON.stringify({ scripts }));
    assert.deepEqual((await read()).suggestions, []);
  }
  assert.ok(!(await readdir(dir)).includes('launched'));
  assert.ok(!(await readdir(join(dir, 'tools'))).includes('launched'));
});

test('an English export retry can follow a TypeScript entry and CJS relative literal without crediting a document', async (t) => {
  const { dir, put } = await fixture(t);
  await put('tools/package.json', JSON.stringify({ scripts: { download: 'tsx ./main.ts' } }));
  await put('tools/main.ts', "const {dump}=require('./writer');\ndump()");
  await put(
    'tools/writer.ts',
    "import {writeFile} from 'node:fs/promises';\nexport async function dump(){await writeFile('output','')}",
  );
  const result = await assess({ roots: [dir], goal: 'CSV download has duplicate rows on retry' });
  assert.deepEqual(
    result.suggestions.map((p) => p.path),
    ['tools/main.ts', 'tools/writer.ts'],
  );
  assert.match(result.gaps.join(' '), /进度保存位置/);
});

test('a scheduled task follows package main ahead of an inactive index and combines recovery with dispatch', async (t) => {
  const { put, read } = await fixture(t);
  await put(
    'tools/package.json',
    JSON.stringify({ scripts: { monthly: 'node ./app/', health: 'node inspect.js' } }),
  );
  await put('tools/inspect.js', "require('fs').appendFileSync('ping.log','ok')");
  await put('tools/app/package.json', JSON.stringify({ main: './active.cjs' }));
  await put('tools/app/index.js', "require('fs').appendFileSync('unused.tsv','unused')");
  await put(
    'tools/app/active.cjs',
    [
      "const fs=require('fs');",
      "const {put}=require('./emit.cjs');",
      "let n=Number(fs.readFileSync('seek.txt'));",
      "while(n<4){put(n); fs.writeFileSync('seek.txt', String(++n));}",
    ].join('\n'),
  );
  await put(
    'tools/app/emit.cjs',
    "exports.put=n=>require('fs').appendFileSync('report.tsv',String(n))",
  );
  const result = await read();
  assert.deepEqual(
    result.suggestions.map((p) => [p.path, p.line]),
    [
      ['tools/app/emit.cjs', 1],
      ['tools/app/active.cjs', 4],
    ],
  );
  assert.match(result.suggestions[0].reason, /monthly/);
  for (const main of ['../runner.mjs', 'missing.js', '/elsewhere.js']) {
    await put('tools/app/package.json', JSON.stringify({ main }));
    assert.deepEqual((await read()).suggestions, []);
  }
});

test('two equivalent jobs with unrelated names require clarification even if an old document names one', async (t) => {
  const { put, read } = await fixture(t);
  await put(
    'tools/package.json',
    JSON.stringify({ scripts: { hourly: 'node app', weekly: 'node runner.mjs' } }),
  );
  await put('tools/app/index.js', "require('./run.mjs')");
  const result = await read();
  assert.deepEqual(result.suggestions, []);
  assert.match(result.gaps.join(' '), /多个/);
});

test('a stated invocation wins over an unrelated launcher, without running the supplied command', async (t) => {
  const { dir, put } = await fixture(t);
  await put('tools/package.json', JSON.stringify({ scripts: { export: 'node ./app/unused.mjs' } }));
  const result = await assess({
    goal: '我用 node tools/runner.mjs 导出文件时断电，重试后多了一条记录。只读定位。',
    roots: [dir],
  });
  assert.ok(result.suggestions.some((s) => s.path === 'tools/app/table.mjs'));
  assert.ok(result.suggestions.some((s) => s.path === 'tools/app/cursor.mjs'));
  assert.ok(!result.suggestions.some((s) => s.path === 'tools/app/unused.mjs'));
  assert.match(result.suggestions[0].reason, /原话/);
  const two = await assess({
    goal: goal + '，执行过 node tools/runner.mjs 和 node tools/app/unused.mjs',
    roots: [dir],
  });
  assert.deepEqual(two.suggestions, []);
  assert.match(two.gaps.join(' '), /多个/);
});

test('keep a known progress site but do not assign a writer selected by an unknown runtime argument', async (t) => {
  const { read, put } = await fixture(t);
  await put(
    'tools/package.json',
    JSON.stringify({ scripts: { buildList: 'node .' }, main: 'app/runner.cjs' }),
  );
  const writer = 'const save=require(process.argv[3]);';
  const path =
    "const fs=require('fs'); let offset=+fs.readFileSync('last');for(const i of data){save(i);fs.writeFileSync('last',String(++offset))}";
  for (const [body, gap] of [
    [writer, /动态/],
    ["const save=process.argv[3]?require('./table.mjs'):require('./unused.mjs')", /多个/],
  ]) {
    await put('tools/app/runner.cjs', body + '\n' + path);
    const current = await read();
    assert.deepEqual(
      current.suggestions.map((s) => s.path),
      ['tools/app/runner.cjs'],
    );
    assert.match(current.gaps.join(' '), gap);
  }
});

test('unrelated lifecycle hooks cannot hide a scheduled descriptor append, and a read-only descriptor is not a write hint', async (t) => {
  const { put, read, dir } = await fixture(t);
  await put(
    'tools/package.json',
    JSON.stringify({ scripts: { prepare: 'node -e "throw Error()"', quarter: 'node runner.mjs' } }),
  );
  const file = 'tools/app/table.mjs';
  for (const flag of ['r', 'a']) {
    await put(
      file,
      [
        "import fs from 'node:fs';",
        'export function put(){',
        " const sink=fs.openSync('batch.tsv','" + flag + "');",
        " try{fs.writeSync(sink,'row')} finally{fs.closeSync(sink)}",
        '}',
      ].join('\n'),
    );
    const result = await read();
    assert.equal(
      result.suggestions.find((s) => s.path === file)?.line,
      flag === 'r' ? undefined : 4,
    );
  }
  const cause = await assess({
    goal: '我执行 node ./tools/runner.mjs 导出账单，中途失败，重试后重复写了一笔。请定位。',
    roots: [dir],
  });
  assert.ok(cause.suggestions.some((s) => s.path === file));
  assert.ok(cause.suggestions.some((s) => s.path === 'tools/app/cursor.mjs'));
});
