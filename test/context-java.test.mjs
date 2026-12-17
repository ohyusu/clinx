import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { assess, compareAssessments } from '../dist/inspect.js';
import { contextGraph } from '../dist/context/graph.js';

const root = fileURLToPath(new URL('../examples/routes', import.meta.url));
const goal = '按区域筛选后翻到第二页 /departures ，核实消费者加载的制品';
const member = 'schedule/src/main/java/routes/Schedule.java';
const handler = 'departures/src/main/java/routes/Departures.java';
const paths = (pins) => pins.map((p) => p.path);
const relations = (graph) =>
  graph.edges.filter((e) => e.kind === 'depends-on' || e.kind === 'imports');

test('the packaged Java example exposes the route, same-package call and both Maven declarations', async () => {
  const report = await assess({ roots: [root], goal });
  assert.deepEqual(paths(report.suggestions), ['web/routes.js', handler, member]);
  const types = report.graph.edges.find((e) => e.via === 'routes.Schedule');
  const pom = report.graph.edges.find((e) => e.via === 'example.routes:schedule:1.0');
  assert.equal(types.kind, 'depends-on');
  assert.equal(types.basis, 'static');
  assert.deepEqual(paths(types.evidence), [
    handler,
    member,
    'departures/pom.xml',
    'schedule/pom.xml',
  ]);
  assert.deepEqual(types.evidence.slice(2), pom.evidence);
  assert.deepEqual(
    types.evidence.map((p) => p.line),
    [32, 6, 5, 4],
  );
  assert.deepEqual(
    paths(report.plan.controls).sort(),
    [...paths(types.evidence), 'web/routes.js'].sort(),
  );
  assert.ok(report.checks.every((c) => c.readiness === 'unknown'));
  assert.ok(!JSON.stringify(report).includes(root));
});

const coordinates = (artifact, version = '3') =>
  '<groupId>local.transit</groupId><artifactId>' +
  artifact +
  '</artifactId><version>' +
  version +
  '</version>';
const pom = (name, body = '') => '<project>' + coordinates(name) + body + '</project>';
const use = (version = '3', optional = '') =>
  '<dependencies><dependency>' +
  coordinates('fare', version) +
  optional +
  '</dependency></dependencies>';
const reference = 'package bus; class Route { int fare(){return Fare.amount();} }';
const definition = 'package bus; public class Fare { static int amount(){return 1;} }';

test('two authorized roots propagate source and version changes back to the requesting page, without invoking a wrapper', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'clinx-module-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  async function put(file, text) {
    const path = join(dir, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text, { mode: 0o700 });
  }
  await put('app/pom.xml', pom('app', use()));
  await put('app/mvnw', '#!/bin/sh\ntouch RAN');
  await put('app/screen.js', "fetch('/price')");
  await put(
    'app/src/Route.java',
    reference.replace('int fare()', '@GetMapping("/price") int fare()'),
  );
  await put('lib/pom.xml', pom('fare'));
  await put('lib/src/Fare.java', definition);
  const input = { roots: [join(dir, 'app'), join(dir, 'lib')], goal: 'Inspect /price' };
  const first = await assess(input);
  await put('lib/src/Fare.java', definition.replace('return 1', 'return 2'));
  const second = await assess(input);
  await put('app/pom.xml', pom('app', use('2')));
  const third = await assess(input);
  assert.equal(relations(third.graph).length, 0);
  assert.ok(third.gaps.some((g) => g.includes('Maven 直接依赖版本')));
  for (const [a, b] of [
    [first, second],
    [second, third],
    [third, second],
  ]) {
    const result = compareAssessments(a, b);
    for (const path of ['screen.js', 'src/Route.java'])
      assert.ok(result.affected.includes(a.graph.nodes.find((n) => n.path === path).id), path);
    assert.equal(result.execution, 'not-requested');
  }
  await put('app/pom.xml', pom('app', use()));
  await put('lib/duplicate/Fare.java', definition);
  const duplicate = await assess(input);
  const conflict = compareAssessments(second, duplicate);
  assert.equal(conflict.changed.length, 0);
  assert.ok(conflict.affected.includes(second.graph.nodes.find((n) => n.path === 'screen.js').id));
  assert.ok(!(await readdir(join(dir, 'app'))).includes('RAN'));
});

function graphFor(changes = {}, incomplete = false) {
  const files = Object.entries({
    'app/pom.xml': pom('app', use()),
    'lib/pom.xml': pom('fare'),
    'app/Route.java': reference,
    'lib/Fare.java': definition,
    ...changes,
  }).map(([path, text]) => ({ source: 'local', path, text, digest: 'a'.repeat(64) }));
  const gaps = new Set();
  const { graph } = contextGraph(files, 'Inspect fare', [], gaps, incomplete);
  return { edges: relations(graph), gaps: [...gaps], partial: graph.partial };
}

test('declared direct versions cannot be inferred from plugins, profiles, test dependencies or prose', () => {
  for (const body of [
    '<!-- ' + use() + ' -->',
    '<build><plugins><plugin>' + use() + '</plugin></plugins></build>',
    '<profiles><profile>' + use() + '</profile></profiles>',
    '<dependencyManagement>' + use() + '</dependencyManagement>',
    use('3', '<scope>test</scope>'),
    use('3', '<classifier>other</classifier>'),
    use('3', '<type>pom</type>'),
    use('${revision}'),
    use('[1,4)'),
    use() + use(),
    use().replace('local.transit', 'other'),
    use().replace('version', 'other'),
  ]) {
    const value = graphFor({ 'app/pom.xml': pom('app', body) });
    assert.deepEqual(value.edges, [], body);
    assert.ok(value.gaps.length);
  }
  for (const xml of [
    '<!DOCTYPE project>' + pom('app', use()),
    pom('app', use()) + '<project/>',
    pom('app', use()) + '<!--',
    pom('app', use()).slice(0, -1),
  ]) {
    const value = graphFor({ 'app/pom.xml': xml });
    assert.deepEqual(value.edges, []);
    assert.ok(value.gaps.some((g) => g.includes('Maven 清单')));
  }
});

test('duplicate coordinates and duplicate Java classes abstain at their own level', () => {
  const duplicate = graphFor({ 'other/pom.xml': pom('fare') });
  assert.deepEqual(duplicate.edges, []);
  assert.ok(duplicate.gaps.some((g) => g.includes('相同坐标')));
  const repeated = graphFor({ 'other/Fare.java': definition });
  assert.deepEqual(
    repeated.edges.map((e) => e.via),
    ['local.transit:fare:3'],
  );
  assert.ok(repeated.gaps.some((g) => g.includes('同名类型')));
  assert.deepEqual(
    graphFor({ 'other/Fare.java': definition.replace('bus', 'other') }).edges.map((e) => e.via),
    ['local.transit:fare:3', 'bus.Fare'],
  );
  assert.deepEqual(graphFor({}, true).edges, []);
});

test('ignore comments, quoted fragments, other packages, shadowing and test-only classes', () => {
  for (const example of [
    '/* Fare.amount(); */',
    '// Fare.amount();\n',
    'String s = "Fare.amount()";',
    'String s = """\nFare.amount();\n""";',
    'var Fare = local(); Fare.amount();',
    'other.Fare.amount();',
    'class Fare {} Fare.amount();',
  ]) {
    const value = graphFor({
      'app/Route.java': 'package bus; class Route { void read(){' + example + '} }',
    });
    assert.deepEqual(
      value.edges.map((e) => e.via),
      ['local.transit:fare:3'],
      example,
    );
  }
  for (const text of [
    'package bus; import other.Fare; class Route {int price(){return Fare.amount();}}',
    'package bus; import other.*; class Route {int price(){return Fare.amount();}}',
  ]) {
    assert.equal(graphFor({ 'app/Route.java': text }).edges.length, 1);
  }
  assert.equal(
    graphFor({ 'lib/Fare.java': '', 'lib/src/test/java/Fare.java': definition }).edges.length,
    1,
  );
  const imported = graphFor({
    'app/Route.java': 'package draw; import bus.Fare; class Route {}',
  }).edges;
  assert.equal(imported[1].kind, 'imports');
  assert.equal(imported[1].via, 'bus.Fare');
});

test('partial graph scans cannot infer a unique Java producer', () => {
  for (const text of [' '.repeat(1601), 'Fare.amount();\n'.repeat(8100)]) {
    const result = graphFor({ 'app/Route.java': reference + '\n' + text });
    assert.equal(result.partial, true);
    assert.ok(!result.edges.some((e) => e.via === 'bus.Fare'));
  }
});
