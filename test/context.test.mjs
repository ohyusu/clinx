import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, readFile, symlink, link, mkdir, rm, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { assess, compareAssessments } from '../dist/inspect.js';
import { contextCommand } from '../dist/context/commands.js';
import { schedule, minimumChange, nextRepair } from '../dist/context/plan.js';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'clinx-context-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const put = async (name, data) => {
    const file = join(dir, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, data);
    return file;
  };
  return { dir, put };
}

test('read-only discovery finds a cross-source entry and a contradictory guide without executing anything', async (t) => {
  const { dir, put } = await fixture(t);
  await put(
    'a/view.js',
    "import { total } from './query.js'\nfetch('/api/orders?page=1')\n// order filter",
  );
  await put('a/query.js', 'export function total(items){ return items.length; }');
  await put('a/README.md', 'See /api/old-orders for the current route.');
  await put(
    'a/package.json',
    JSON.stringify({
      scripts: {
        test: 'touch RAN',
        check: "throw new Error('must not run')",
        'test:unit': 'x',
        prepare: 'touch side-effect',
        'check; bad': 'bad',
      },
    }),
  );
  await put('a/pnpm-lock.yaml', 'lockfileVersion: 9');
  const handler = await put(
    'b/src/OrderController.java',
    '@RequestMapping("/api")\nclass OrderController {\n@GetMapping("/orders")\npublic String filter(int page) { return "ok"; }\n}',
  );
  await put('b/.github/CODEOWNERS', '/src/ @example');
  await put('b/pom.xml', '<project><artifactId>demo</artifactId></project>');
  const input = {
    roots: [join(dir, 'a'), join(dir, 'b')],
    goal: '订单页筛选后翻页总数出错，保留资格规则',
  };
  const first = await assess(input);
  assert.deepEqual(
    first.checks.map((c) => c.argv),
    [
      ['pnpm', 'run', 'test'],
      ['pnpm', 'run', 'check'],
      ['pnpm', 'run', 'test:unit'],
      ['mvn', 'test'],
    ],
  );
  assert.ok(first.checks.every((c) => c.readiness === 'unknown'));
  assert.deepEqual(await readdir(join(dir, 'a')).then((x) => x.sort()), [
    'README.md',
    'package.json',
    'pnpm-lock.yaml',
    'query.js',
    'view.js',
  ]);
  assert.equal(first.mode, 'static');
  assert.deepEqual(first.intent.protect, ['订单页筛选后翻页总数出错，保留资格规则']);
  assert.equal(first.cases.find((c) => c.kind === 'counterexample').state, 'proposed');
  assert.ok(first.suggestions.length > 0 && first.suggestions.length <= 3);
  assert.ok(first.gaps.some((g) => g.includes('文档版本')));
  const request = first.graph.edges.find((e) => e.kind === 'calls');
  assert.equal(request.via, '/api/orders');
  assert.deepEqual(
    request.evidence.map((e) => e.line),
    [2, 3],
  );
  assert.equal(
    request.evidence[1].digest,
    createHash('sha256')
      .update(await readFile(handler))
      .digest('hex'),
  );
  assert.ok(first.graph.edges.some((e) => e.kind === 'owned-by' && e.from === request.to));
  assert.ok(first.graph.edges.some((e) => e.kind === 'imports'));
  assert.ok(first.plan.hypotheses.every((h) => h.refute));
  assert.ok(first.plan.ready.every((id) => id.startsWith('trace-')));
  assert.doesNotMatch(JSON.stringify(first), /touch RAN|public String|@example/);
  assert.equal(JSON.stringify(first).includes(dir), false);
  const stable = await assess(input);
  assert.equal(first.snapshot, stable.snapshot);
  await put('b/src/OrderController.java', 'class OrderController {}');
  const second = await assess(input);
  const changes = compareAssessments(first, second);
  assert.ok(changes.snapshotChanged);
  assert.ok(changes.changed.includes(request.to));
  assert.ok(changes.affected.includes(request.from));
  assert.equal(changes.execution, 'not-requested');
});

test('symlinks, linked bytes, secrets, generated content, malformed files and budgets do not widen discovery', async (t) => {
  const { dir, put } = await fixture(t);
  const outside = await put('unrelated/test.ts', 'export const secretVisible = true;');
  const root = join(dir, 'work');
  await put('work/.env.json', '{}');
  await put('work/credentials.yml', '{}');
  await put('work/build/out.js', '{}');
  await put('work/package.json', '{');
  await put('work/too-large.ts', ' '.repeat(256 * 1024 + 1));
  await put('work/binary.ts', Buffer.from([0, 1]));
  await symlink(outside, join(root, 'alias.ts'));
  await symlink(dirname(outside), join(root, 'linked-dir'));
  await link(outside, join(root, 'other.ts'));
  const report = await contextCommand(['assess', '--goal', 'secretVisible', '--root', root]);
  assert.equal(report.sources[0].files, 1);
  assert.equal(report.sources[0].partial, true);
  assert.equal(report.sources[0].omissions.link, 3);
  assert.equal(report.sources[0].omissions.budget, 1);
  assert.deepEqual(report.suggestions, []);
  assert.deepEqual(report.checks, []);
  assert.ok(report.gaps.some((g) => g.includes('清单')));
  await assert.rejects(assess({ roots: [root, root], goal: 'look' }), /distinct/);
  await assert.rejects(assess({ roots: [root, dir], goal: 'look' }), /distinct/);
  await assert.rejects(assess({ roots: [join(root, 'linked-dir')], goal: 'look' }), /explicit/);
  await assert.rejects(assess({ roots: [outside], goal: 'look' }), /explicit/);
  await assert.rejects(contextCommand(['assess', '--goal', 'look']));
  await assert.rejects(assess({ roots: Array(13).fill(root), goal: 'look' }));
});

test('ambiguous duplicate sources abstain and a missing topic does not select the first document', async (t) => {
  const { dir, put } = await fixture(t);
  for (const side of ['left', 'right'])
    await put(side + '/orders/owner.ts', 'export const refundSettlement = true;');
  const roots = [join(dir, 'left/orders'), join(dir, 'right/orders')];
  const report = await assess({ roots, goal: 'refundSettlement' });
  assert.notEqual(report.sources[0].id, report.sources[1].id);
  assert.deepEqual(report.suggestions, []);
  assert.ok(report.gaps.some((g) => g.includes('同名')));
  const unknown = await assess({ roots: [roots[0]], goal: '会员积分过期规则' });
  assert.deepEqual(unknown.suggestions, []);
  assert.deepEqual(unknown.plan.ready, []);
  assert.equal((await assess({ roots: [], goal: '预约' })).cases.length, 3);
});

test('independent controls are selected only with confirmed coverage and writable scope', () => {
  const control = (id, covers, writable = true, shared = false) => ({
    id,
    covers,
    writable,
    shared,
  });
  const controls = [
    control('readonly', ['a', 'b'], false),
    control('local', ['a']),
    control('other', ['b']),
    control('common', ['a', 'b'], true, true),
  ];
  assert.deepEqual(minimumChange(['a', 'b'], controls).selected, ['common']);
  assert.deepEqual(minimumChange(['a', 'b'], controls.slice(0, 3)).selected, ['local', 'other']);
  assert.equal(minimumChange(['a', 'b', 'c'], controls).state, 'unresolved');
  const action = (id, depends, resources = [], writes = [], reads = []) => ({
    id,
    label: id,
    depends,
    resources,
    writes,
    reads,
    requires: 'read',
    risk: 'high',
    cost: 'low',
    covers: [],
    invalidatedBy: [],
  });
  const plan = [
    action('a', [], ['port']),
    action('b', [], ['port']),
    action('c', [], [], ['lib']),
    action('d', [], [], [], ['lib/src']),
    action('e', ['a', 'b', 'c', 'd']),
  ];
  assert.deepEqual(schedule(plan).waves, [['a', 'c'], ['b', 'd'], ['e']]);
  assert.deepEqual(schedule(plan, [], []).ready, []);
  assert.throws(() => schedule([action('a', ['b']), action('b', ['a'])]), /Cyclic/);
  assert.throws(() => schedule([action('a', ['z'])]), /Unknown/);
  assert.throws(() => schedule(plan, ['e']), /prerequisite/);
  const failure = { basis: 'x', failures: ['a', 'b'], evidence: ['one'] };
  assert.equal(nextRepair([failure, failure]), 'no-progress');
  assert.equal(nextRepair([failure, { ...failure, failures: ['a'] }]), 'propose');
  assert.equal(nextRepair([failure, failure, failure]), 'budget');
});

test('package and symbol references remain proposals even when source graph has cycles', async (t) => {
  const { dir, put } = await fixture(t);
  await put(
    'one/package.json',
    JSON.stringify({ name: 'one', dependencies: { two: '*' }, scripts: { test: 'test' } }),
  );
  await put('one/package-lock.json', '{}');
  await put('one/yarn.lock', '');
  await put('two/package.json', JSON.stringify({ name: 'two', dependencies: { one: '*' } }));
  await put('one/src/Use.java', 'import org.sample.SharedPolicy;');
  await put('two/src/SharedPolicy.java', 'public class SharedPolicy {}');
  const value = await assess({
    goal: 'SharedPolicy 依赖实际加载',
    roots: [join(dir, 'one'), join(dir, 'two')],
  });
  assert.equal(value.graph.edges.filter((e) => e.kind === 'depends-on').length, 2);
  assert.equal(value.graph.edges.filter((e) => e.kind === 'imports').length, 1);
  assert.equal(value.checks.length, 0);
  assert.ok(value.gaps.some((g) => g.includes('冲突')));
  assert.ok(value.cases.some((c) => c.id === 'artifact-counterexample'));
  assert.equal(value.plan.waves.at(-1)[0], 'review');
});

test('common page-change goals propose a real counterexample and a prohibition does not request release', async () => {
  for (const text of ['换页时保留已选区域', 'Keep the selected district when changing pages']) {
    const result = await assess({ roots: [], goal: text });
    assert.ok(result.cases.some((c) => c.id === 'pagination-counterexample'));
    assert.deepEqual(result.intent.protect, [text]);
  }
  for (const text of [
    '修复错别字，不要部署',
    'Correct a typo without deploying',
    'Use the async API. Do not release.',
  ]) {
    const result = await assess({ roots: [], goal: text });
    assert.equal(result.intent.finish, 'change');
    assert.ok(!result.cases.some((c) => c.id === 'sync-counterexample'));
  }
  const release = await assess({ roots: [], goal: '部署并提供观察指标' });
  assert.equal(release.intent.finish, 'release');
  assert.equal(release.intent.authority, 'read-only');
});

test('a local URL passed to fetch connects a page and its handler even when the files share a name', async (t) => {
  const { dir, put } = await fixture(t);
  const impl = [
    'export async function load(page,filter) {',
    " const request = new URL('/events', location.origin);",
    " request.searchParams.set('page', String(page));",
    " if (page===1) request.searchParams.set('filter',filter);",
    ' const result = await fetch(request);',
    ' return result.json();',
    '}',
    "throw Error('Static discovery must not evaluate this file');",
  ].join('\n');
  const handler = "router.get('/events', serve);";
  await put('web/list.js', impl);
  await put('service/list.js', handler);
  await put('other/list.js', "fetch('/archives')");
  const roots = ['web', 'service', 'other'].map((n) => join(dir, n));
  const result = await assess({ roots, goal: '/events list.js' });
  const call = result.graph.edges.find((e) => e.kind === 'calls');
  assert.equal(call.via, '/events');
  assert.equal(call.basis, 'static');
  assert.deepEqual(
    call.evidence.map((p) => p.line),
    [5, 1, 2, 4],
  );
  assert.equal(result.suggestions[0].line, 4);
  assert.match(result.suggestions[0].reason, /查询参数/);
  assert.equal(call.evidence[0].source, call.evidence[2].source);
  assert.notEqual(call.evidence[0].source, call.evidence[1].source);
  assert.deepEqual(
    new Set(result.suggestions.slice(0, 2).map((p) => p.source)),
    new Set(call.evidence.map((p) => p.source)),
  );
  await put('other/list.js', handler);
  const ambiguous = await assess({ roots, goal: '/events list.js' });
  assert.equal(ambiguous.graph.edges.filter((e) => e.kind === 'calls').length, 2);
  assert.deepEqual(ambiguous.suggestions, []);
  assert(ambiguous.gaps.some((g) => g.includes('多个候选服务')));
});

test('constructed request hints require a consumed same-origin literal with no intervening reassignment or escape', async (t) => {
  const { dir, put } = await fixture(t);
  const declaration = "const url: URL = new URL('/trips?sort=asc', window.location.href);";
  const use = 'return fetch(url.href);';
  const examples = [
    ['direct', "await fetch(new URL('/trips',location.origin));", true],
    [
      'inline',
      declaration + '\n// parameter only\nurl.searchParams.append("from",city);\n' + use,
      true,
    ],
    ['unused', declaration, false],
    ['other', declaration + '\nfetch(other);', false],
    ['mutation', declaration + "\nurl.pathname='/archives';\n" + use, false],
    ['callback', declaration + '\nrewrite(url);\n' + use, false],
    ['distant', declaration + '\n'.repeat(21) + use, false],
    ['scope', declaration + '\n}\nfunction read(url) {\n' + use, false],
    ['relativeHost', "fetch(new URL('//trips',location.origin));", false],
    ['foreign', "fetch(new URL('/trips','https://remote.invalid'));", false],
    ['alias', "const url = new URL('/trips',settings.origin);\n" + use, false],
    ['dynamic', "fetch(new URL('/trips'+suffix,location.href));", false],
    ['parameter', declaration + "\nurl.searchParams.set('x',url.pathname='/else');\n" + use, false],
    ['notAnArgument', "fetch(prefix + new URL('/trips',window.location.href));", false],
  ];
  await put('server/routes.js', "app.get('/trips',browse);");
  for (const [name, source] of examples) await put('client/' + name + '.ts', source);
  const result = await assess({ goal: 'trips', roots: [join(dir, 'client'), join(dir, 'server')] });
  const found = result.graph.edges.filter((e) => e.kind === 'calls').map((e) => e.evidence[0].path);
  assert.deepEqual(
    found.sort(),
    examples
      .filter((row) => row[2])
      .map((row) => row[0] + '.ts')
      .sort(),
  );
});
