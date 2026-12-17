import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { temp } from './helpers.mjs';
import { assess } from '../dist/index.js';
import { sessionNote } from '../dist/session.js';

const issue = '导出中断后重试会多一行，正常导出别变。请定位原因。';
function sample(t, scripts) {
  const root = temp(t);
  function put(path, body) {
    const dest = join(root, path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, body);
  }
  put('package.json', JSON.stringify({ scripts }));
  return { root, put, read: (prefix = '') => assess({ goal: prefix + issue, roots: [root] }) };
}
const lines = (r) => r.suggestions.map((s) => [s.path, s.line]);

test('follow the requested script through a renamed export and preserve both sites in the same loop', async (t) => {
  const { put, read, root } = sample(t, {
    monthly: 'node --enable-source-maps run.ts',
    export: 'node old.cjs',
    test: 'node old.cjs',
  });
  put('old.cjs', "require('fs').appendFileSync('old','bad')");
  put('run.ts', ["import { cycle as processRows } from './lib.ts';", 'processRows();'].join('\n'));
  put('lib.ts', "export { publish as cycle } from './results.js';");
  put(
    'results.ts',
    [
      "import {appendFileSync as put, readFileSync as read, writeFileSync as save} from 'node:fs';",
      "const positionFile='index.bin';",
      "function dead(){put('old','bad')}",
      'export function publish(){',
      " let p = Number(read(positionFile,'utf8'));",
      ' while(p<10) {',
      "  put('data.csv',String(p));",
      '  save(positionFile,String(++p));',
      ' }',
      '}',
    ].join('\n'),
  );
  const a = await read('我运行的是 npm run monthly。');
  assert.deepEqual(lines(a), [
    ['results.ts', 7],
    ['results.ts', 8],
  ]);
  assert.match(sessionNote(a).text, /context compare --help/);
  assert.deepEqual(lines(await read('从旧记录知道 node old.cjs 和 npm run monthly。')), []);
  assert.deepEqual(lines(await read('npm run absent。')), []);
  assert.deepEqual(lines(await read('node --require missing run.ts。')), []);
  assert.deepEqual(readdirSync(root).sort(), [
    'lib.ts',
    'old.cjs',
    'package.json',
    'results.ts',
    'run.ts',
  ]);
});

test('observed local declarations outrank a retired index and data imports never act as programs', async (t) => {
  const { put, read } = sample(t, { start: 'node run.cjs' });
  put(
    'run.cjs',
    [
      "const { publish }=require('./sink');",
      "const { appendFileSync: log, writeFileSync: save, readFileSync: read }=require('node:fs');",
      "const rows = require('./data.json');",
      "log('trace.txt','retry');",
      "const fileName='next';",
      'for(let i=+read(fileName);i<rows.length;i++){',
      ' publish(rows[i]);',
      ' save(fileName,String(i+1));',
      '}',
    ].join('\n'),
  );
  put('sink/index.js', "require('fs').appendFileSync('retired','')");
  put('sink/package.json', JSON.stringify({ main: './code.cjs' }));
  put(
    'sink/code.cjs',
    [
      "const { appendFileSync: append }=require('fs');",
      "exports.retired = () => append('old','x');",
      "exports.publish = row => append('table.csv',row);",
    ].join('\n'),
  );
  const missing = await read();
  assert.match(missing.gaps.join(' '), /data.json/);
  put('data.json', JSON.stringify(["require('fs').appendFileSync('old','')"]));
  const a = await read();
  assert.deepEqual(lines(a), [
    ['sink/code.cjs', 3],
    ['run.cjs', 8],
  ]);
  assert.deepEqual(lines(missing), lines(a));
  const children = a.graph.edges.filter((e) => e.kind === 'imports').map((e) => e.evidence[1].path);
  assert.ok(children.includes('sink/code.cjs'));
  assert.ok(!children.includes('sink/index.js'));
  assert.doesNotMatch(a.gaps.join(' '), /data.json/);
  put('sink/package.json', JSON.stringify({ main: '../run.cjs' }));
  assert.deepEqual(lines(await read()), [['run.cjs', 8]]);
});

test('missing runtime choice preserves a known checkpoint and only asks for relevant information', async (t) => {
  const { put, read } = sample(t, { start: 'node run.js' });
  put(
    'step.js',
    "const fs=require('fs');exports.read=()=>+fs.readFileSync('slot');\nexports.save=n=>fs.writeFileSync('slot',String(n))",
  );
  for (const [spec, gap] of [
    ['process.env.CHANNEL', /CHANNEL/],
    ["'./absent.js'", /absent.js/],
    ['process.env.MAIL_PASSWORD', /动态/],
  ]) {
    put(
      'run.js',
      "const step=require('./step');\nconst writer=require(" +
        spec +
        ');\nfor(let i=step.read();i<4;i++){writer(i);step.save(i+1)}',
    );
    const r = await read();
    assert.deepEqual(lines(r), [['step.js', 2]]);
    assert.match(r.gaps.join(' '), gap);
    assert.doesNotMatch(r.gaps.join(' '), /MAIL_PASSWORD/);
  }
});

test('never infer a file writer from an unused function, shadowed name or fake fs method', async (t) => {
  const { put, read } = sample(t, { start: 'node index.js' });
  for (const source of [
    "import * as fs from 'fs'; function run(){fs.appendFileSync('never','x')}",
    "import {appendFileSync as send} from 'fs';function log(send){send('a','b')} log(console.log)",
    "const log={appendFileSync:()=>1};log.appendFileSync('file','row')",
    'const pattern=/fs.appendFileSync()/; console.log(pattern)',
    "function run(require){require('fs').appendFileSync('x','y')}run(console.log)",
    "function broken( {require('fs').appendFileSync('x','y')",
  ]) {
    put('index.js', source);
    assert.deepEqual(lines(await read()), [], source);
  }
});

test('a script reference in a document cannot replace the user’s entry', async (t) => {
  const { put, read } = sample(t, { test: 'node check.js', postinstall: 'node check.js' });
  put('check.js', "require('fs').appendFileSync('marker','data')");
  put('README.md', '导出中断后重试重复行，node check.js');
  assert.deepEqual(lines(await read()), []);
});

test('an unresolved explicit entry cannot silently select the manifest or the wrong working directory', async (t) => {
  const { put, read } = sample(t, { start: 'node main.js' });
  const source = "require('fs').appendFileSync('table.csv','row')";
  put('main.js', source);
  put('sub/main.js', source);
  put('batch.json', JSON.stringify({ value: 'a'.repeat(2600) }));
  assert.deepEqual(lines(await read('node sub/main。')), [['sub/main.js', 1]]);
  for (const name of [
    'node ../else.js',
    'node "../else.js"',
    'cd sub && node main.js',
    'node ./missing',
    'npm --prefix sub run start',
  ]) {
    const result = await read(name + '。');
    assert.deepEqual(lines(result), [], name);
  }
});

test('ignore unreachable writes and redact restricted targets when explaining missing dependencies', async (t) => {
  const { put, read } = sample(t, { start: 'node run.js' });
  for (const expression of [
    'if(false) log()',
    'function accept(f){};accept(()=>log())',
    'function save(){return;log()} save()',
    'const hooks={save:log,...JSON.parse("{}")};hooks.save()',
  ]) {
    put('run.js', "function log(){require('fs').appendFileSync('table.csv','row')}\n" + expression);
    assert.deepEqual(lines(await read()), [], expression);
  }
  for (const path of ['keystore.hidden.json', 'user-tokens.hidden.json', '.hidden/index.js']) {
    put('run.js', "require('./" + path + "')");
    const r = await read();
    assert.doesNotMatch(sessionNote(r).text, /hidden/);
    assert.match(r.gaps.join(' '), /受限/);
  }
});

test('a called factory can return a row writer or a progress method without attributing header setup', async (t) => {
  const { put, read } = sample(t, { feed: 'node boot.mjs' });
  put(
    'boot.mjs',
    [
      "import {openLog} from './writer.mjs';",
      "import {track} from './progress.mjs';",
      'const emit=openLog(), step=track();',
      'for(let j=step.from;j<4;j++){emit(j);step.save(j+1)}',
    ].join('\n'),
  );
  put(
    'writer.mjs',
    [
      "import fs from 'fs';",
      'export function openLog(){',
      " if(!fs.existsSync('list')) fs.writeFileSync('list','header');",
      " return item=>fs.appendFileSync('list',String(item));",
      '}',
    ].join('\n'),
  );
  put(
    'progress.mjs',
    [
      "import fs from 'fs';",
      'export function track(){return {from:0,',
      " save(n){fs.writeFileSync('resume',String(n))},",
      " remove(){fs.writeFileSync('retired','')}",
      '}}',
    ].join('\n'),
  );
  const actual = lines(await read());
  assert.deepEqual(actual, [
    ['boot.mjs', 1],
    ['writer.mjs', 4],
    ['progress.mjs', 3],
  ]);
});

test('follow a temporary write to the file read at restart, without matching a different rename', async (t) => {
  const { put, read } = sample(t, { run: 'node ship.cjs' });
  put(
    'ship.cjs',
    [
      "const {writeFileSync,readFileSync,renameSync}=require('fs');",
      "const mark='item';",
      'for(let k=Number(readFileSync(mark));k<4;k++){',
      " writeFileSync('items.tsv',String(k),{flag:'a'});",
      " writeFileSync(mark+'.new',String(k+1));",
      " renameSync(mark+'.new',mark);",
      '}',
    ].join('\n'),
  );
  const r = await read();
  assert.deepEqual(lines(r), [
    ['ship.cjs', 4],
    ['ship.cjs', 5],
  ]);
  assert.match(r.suggestions[1].reason, /第 6 行/);
  assert.match(r.next, /第 4 行.*第 5 行/);
  assert.match(sessionNote(r).text, /下一步.*第 4 行.*第 5 行/);
  assert.ok(
    r.plan.hypotheses.some((h) => h.refute.includes('同一批次') && h.controls.length === 2),
  );
  put(
    'ship.cjs',
    [
      "const fs=require('fs');",
      "for(let k=+fs.readFileSync('item');k<3;k++){",
      "fs.writeFileSync('rows.csv',String(k),{flag:'a'});",
      "fs.writeFileSync('file.new','x');fs.renameSync('file.new','other')}",
    ].join('\n'),
  );
  assert.deepEqual(lines(await read()), []);
});

test('request the actual branch, without exposing the test value or choosing an implementation', async (t) => {
  const { put, read } = sample(t, { run: 'node router.js' });
  for (const path of ['one', 'two'])
    put(path + '.js', "exports.emit=()=>require('fs').appendFileSync('data','line')");
  put(
    'router.js',
    [
      "const {emit:left}=require('./one');const {emit:right}=require('./two');",
      "const emit=process.env.STYLE==='unreported-value'?left:right;",
      "for (const n of [1,2]){emit(n);require('fs').writeFileSync('cursor',String(n))}",
    ].join('\n'),
  );
  const r = await read();
  assert.deepEqual(lines(r), [['router.js', 3]]);
  assert.match(r.next, /router.js 第 2 行.*STYLE/);
  const note = sessionNote(r).text;
  assert.equal(note.split('STYLE').length, 2);
  assert.doesNotMatch(note, /unreported-value/);
});

test('when only a link was excluded, keep the local progress clue without following the linked writer', async (t) => {
  const { symlinkSync } = await import('node:fs');
  const { put, root, read } = sample(t, { run: 'node router.js' });
  const other = temp(t);
  writeFileSync(
    join(other, 'print.js'),
    "exports.save=()=>require('fs').appendFileSync('external','data')",
  );
  symlinkSync(other, join(root, 'outside'), 'dir');
  put(
    'router.js',
    "const {save}=require('./outside/print.js');\nfor(let n=0;n<2;n++){save();require('fs').writeFileSync('progress',String(n))}",
  );
  const r = await read();
  assert.equal(r.sources[0].partial, true);
  assert.equal(r.sources[0].omissions.link, 1);
  assert.match(r.next, /跳过链接/);
  assert.deepEqual(lines(r), [['router.js', 2]]);
  assert.ok(!r.graph.nodes.some((n) => n.path.includes('print.js')));
  assert.ok(!JSON.stringify(r).includes(other));
  assert.deepEqual(readdirSync(other), ['print.js']);
});

test('an external resume input and a read of prior rows are distinct from a second writer', async (t) => {
  const { put, read } = sample(t, { start: 'node main.js' });
  put(
    'main.js',
    [
      "const fs=require('node:fs');",
      'const n=Number(process.env.BEGIN);',
      'for(const order of orders.slice(n)){',
      " fs.appendFileSync('list.tsv',order);",
      '}',
    ].join('\n'),
  );
  const a = await read();
  assert.deepEqual(lines(a), [
    ['main.js', 4],
    ['main.js', 2],
  ]);
  assert.match(a.next, /BEGIN/);
  put(
    'main.js',
    [
      "const fs=require('node:fs');",
      "const text=fs.existsSync('records') ? fs.readFileSync('records','utf8') : '';",
      "const saved=new Set(text.split(',').map(p=>p.trim()));",
      "for(const id of batch){if(!saved.has(id))fs.appendFileSync('records',id+',')}",
    ].join('\n'),
  );
  const b = await read();
  assert.deepEqual(lines(b), [
    ['main.js', 4],
    ['main.js', 2],
  ]);
  assert.doesNotMatch(b.gaps.join(' '), /多个运行分支|选择的渠道/);
  assert.match(b.next, /重新读取/);
});
