// Optional real Java/Web acceptance. Uses the existing example harness, Maven
// reactor, candidate archives and shipping workbench. No model or external QA.
// The fixed evaluator and source repair are outside both candidate repositories.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { root as project, json, put } from './helpers.mjs';
import { observationInput } from './candidate-observation-fixture.mjs';
import { hash, verifyBuild } from '../examples/candidate-delivery/build.mjs';
import { observeCandidate } from '../examples/candidate-delivery/observe.mjs';
import { cases } from './fixtures/java-web/consumer-oracle.mjs';
import { startHarness } from '../examples/candidate-delivery/test/harness.mjs';
import { openWorkspace } from '../dist/workspace.js';
import { verify, reconcile } from '../dist/verify.js';
import { saveCandidate, readCandidate } from '../dist/experience-candidates.js';
import {
  saveCandidateObservation,
  readCandidateObservation,
} from '../dist/candidate-observations.js';
import { readFeedback } from '../dist/feedback-store.js';
import { startReview } from '../dist/review.js';

const modulePath = process.argv[2];
if (!modulePath)
  throw new Error('Pass an already installed Playwright module and optional output parent');
const { chromium } = createRequire(import.meta.url)(resolve(modulePath));
const root = await realpath(await mkdtemp(join(process.argv[3] || tmpdir(), 'clinx-java-web-')));
const backend = join(root, 'backend'),
  web = join(root, 'web');
const javaHome = process.env.CLINX_JAVA_HOME || process.env.JAVA_HOME;
if (!javaHome) throw new Error('Select an installed JDK 17+ using CLINX_JAVA_HOME or JAVA_HOME');
const java = join(await realpath(javaHome), 'bin/java');
process.env.JAVA_HOME = await realpath(javaHome);
const selectedMavenRepo = resolve(process.env.CLINX_MAVEN_LOCAL_REPO || join(root, 'maven-repo'));
await mkdir(selectedMavenRepo, { recursive: true });
const mavenRepo = await realpath(selectedMavenRepo);
const settings = join(root, 'public-maven-settings.xml');
await writeFile(settings, '<settings xmlns="http://maven.apache.org/SETTINGS/1.0.0"/>\n', {
  flag: 'wx',
});
// Do not inherit enterprise Maven settings, injected arguments or Java agents.
for (const name of [
  'MAVEN_ARGS',
  'MAVEN_OPTS',
  'JAVA_TOOL_OPTIONS',
  '_JAVA_OPTIONS',
  'JDK_JAVA_OPTIONS',
])
  delete process.env[name];
const script = fileURLToPath(import.meta.url);
const sourceFixture = join(project, 'test/fixtures/java-web');
console.log('EVIDENCE ' + root);

function git(cwd, ...args) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')),
  );
  Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
  });
  return execFileSync(
    'git',
    [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'user.name=Original Evaluation',
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { cwd, env, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] },
  );
}
async function initRepo(path) {
  await put(join(path, '.gitignore'), 'target/\n.clinx/\n');
  git(path, 'init', '-q', '-b', 'main', '--template=');
  git(path, 'add', '.');
  git(path, 'commit', '-qm', 'Original evaluation source');
}
async function inputs() {
  const result = [];
  for (const [source, dir] of [
    ['backend', backend],
    ['web', web],
  ]) {
    const paths = git(dir, 'ls-files', '-z')
      .split('\0')
      .filter(Boolean)
      .filter((p) =>
        source === 'backend'
          ? /^(pom\.xml|(?:application|policy)\/(?:pom\.xml|src\/.*))$/.test(p)
          : p.startsWith('app/'),
      )
      .sort();
    result.push({
      source,
      scope:
        source === 'backend'
          ? 'Native reactor inputs, including read-only shared eligibility policy'
          : 'Browser consumer sources',
      files: await Promise.all(
        paths.map(async (path) => ({ path, sha256: hash(await readFile(join(dir, path))) })),
      ),
    });
  }
  return result;
}

async function prepare() {
  await mkdir(backend);
  for (const name of ['pom.xml', 'policy', 'application'])
    await cp(join(project, 'examples/maven-reactor', name), join(backend, name), {
      recursive: true,
      filter: (p) => !p.split('/').includes('target'),
    });
  await cp(
    join(sourceFixture, 'SelectionHttp.java'),
    join(backend, 'application/src/main/java/example/SelectionHttp.java'),
  );
  await mkdir(join(web, 'app/web'), { recursive: true });
  const html = await readFile(
    join(project, 'examples/candidate-delivery/app/web/index.html'),
    'utf8',
  );
  const anchor = '<p id="status">';
  assert.ok(html.includes(anchor));
  await put(
    join(web, 'app/web/index.html'),
    html.replace(
      anchor,
      '<form id="filters"><label>Tier <input name="tier" autocomplete="off" /></label><button type="submit">Apply</button></form>\n      <button id="next" type="button">Next page</button>\n      ' +
        anchor,
    ),
  );
  await cp(join(sourceFixture, 'app.mjs'), join(web, 'app/web/app.mjs'));
  await json(join(web, 'app/contract.json'), { webProtocol: 1, serviceProtocol: 1 });
  await initRepo(backend);
  await initRepo(web);
  await put(
    join(root, 'PRD.md'),
    '# Tier filter in the pending-item console\n\nPreserve the unfiltered eligible list. Apply exact case-sensitive tier filtering before pagination and total, reject an explicit empty tier, and return no results for unknown tiers. Tenant and region remain server-owned. Reuse the existing Java eligibility policy without modifying its source or tests. The API and browser consumer must agree. Local validation only; no deployment.\n',
  );
  const evaluator = join(root, 'evaluator');
  await mkdir(evaluator);
  await cp(join(sourceFixture, 'consumer-oracle.mjs'), join(evaluator, 'consumer-oracle.mjs'));
  await cp(
    join(project, 'examples/candidate-delivery/observe.mjs'),
    join(evaluator, 'capture.mjs'),
  );
  const original = JSON.parse(
    await readFile(join(project, 'examples/maven-reactor/clinx.config.json'), 'utf8'),
  ).checks[0];
  const check = {
    ...original,
    id: 'reactor-build',
    source: 'backend',
    command: [
      'mvn',
      '-B',
      '-ntp',
      '-s',
      settings,
      '-gs',
      settings,
      ...(process.env.CLINX_MAVEN_OFFLINE === '1' ? ['-o'] : []),
      '-Dmaven.repo.local=' + mavenRepo,
      'package',
    ],
    description: 'Native Maven reactor packaging and original named tests',
  };
  await json(join(root, 'clinx.config.json'), {
    version: 1,
    name: 'native-java-web-delivery',
    sources: [
      {
        id: 'backend',
        path: 'backend',
        inputs: ['pom.xml', 'policy', 'application'],
        exclude: ['policy/target', 'application/target'],
      },
      { id: 'web', path: 'web', inputs: ['app'] },
      { id: 'evaluator', path: 'evaluator', inputs: ['consumer-oracle.mjs', 'capture.mjs'] },
    ],
    checks: [
      check,
      {
        id: 'consumer-http',
        source: 'evaluator',
        description:
          'Independent live HTTP checks against the selected candidate and original runtime',
        command: [process.execPath, 'consumer-oracle.mjs'],
        timeoutMs: 60000,
        reuse: 'run-only',
        result: {
          format: 'junit',
          from: 'files',
          paths: ['result.xml'],
          minTests: cases.length,
          expectedTests: cases.map(([name]) => 'JavaWebConsumer#' + name),
        },
      },
    ],
  });
  await json(join(root, 'clinx/tasks/change/contract.json'), {
    version: 1,
    id: 'change',
    title: 'Tier filter for the pending-item console',
    outcome:
      'Exact tier filtering before pagination, consistent totals, server-owned scope and preserved unfiltered behavior',
    mode: 'implementation',
    sources: ['backend', 'web', 'evaluator'],
    scope: [
      'Java API application module and separate browser repository',
      'Shared eligibility policy and existing tests are read-only',
    ],
    nonGoals: ['No deployment or external service'],
    defaultClaim: 'consumer',
    claims: ['native-build', 'consumer'],
    obligations: [
      {
        id: 'native-tests',
        description: 'Both original Java modules build and their exact regression cases pass',
        claims: ['native-build'],
        checks: ['reactor-build'],
      },
      {
        id: 'consumer-behavior',
        description: 'The exact running candidate passes all independent HTTP assertions',
        claims: ['consumer'],
        checks: ['consumer-http'],
      },
    ],
  });
}

async function build(name) {
  const before = await inputs();
  // Remove only generated outputs in this newly created, owned fixture.
  for (const module of ['policy', 'application'])
    await rm(join(backend, module, 'target'), { recursive: true, force: true });
  const run = await verify(await openWorkspace(root), 'change', 'native-build');
  assert.equal(run.verdict.decision, 'supported', JSON.stringify(run.verdict));
  const receipt = JSON.parse(await readFile(join(root, run.receipt), 'utf8'));
  assert.deepEqual(receipt.checks[0].summary, { total: 3, passed: 3, failed: 0, skipped: 0 });
  assert.deepEqual(await inputs(), before, 'source changed during native build');
  const paths = {
    'contract.json': join(web, 'app/contract.json'),
    'web/app.mjs': join(web, 'app/web/app.mjs'),
    'web/index.html': join(web, 'app/web/index.html'),
    'service/application.jar': join(backend, 'application/target/application-1.0-SNAPSHOT.jar'),
    'service/policy.jar': join(backend, 'policy/target/policy-1.0-SNAPSHOT.jar'),
  };
  const bytes = Object.fromEntries(
    await Promise.all(
      Object.entries(paths).map(async ([key, path]) => [key, await readFile(path)]),
    ),
  );
  const files = Object.fromEntries(Object.entries(bytes).map(([key, value]) => [key, hash(value)]));
  const part = (names) => {
    const selected = Object.fromEntries(names.map((p) => [p, files[p]]));
    return { artifact: hash(JSON.stringify(selected)), protocol: 1, files: selected };
  };
  const identity = {
    version: 1,
    inputs: { sources: before, builder: hash(await readFile(script)), mavenReceipt: run.receipt },
    files,
    components: {
      web: part(['contract.json', 'web/app.mjs', 'web/index.html']),
      service: part(['service/application.jar', 'service/policy.jar']),
    },
  };
  const manifest = { ...identity, id: hash(JSON.stringify(identity)) };
  const directory = join(root, 'builds', manifest.id);
  await mkdir(join(root, 'builds'), { recursive: true });
  await mkdir(directory);
  for (const [path, value] of Object.entries(bytes)) await put(join(directory, path), value);
  await json(join(directory, 'manifest.json'), manifest);
  const build = { directory, manifest, receipt: run.receipt, sourceInputs: before };
  await verifyBuild(build);
  await json(join(root, name + '-build.json'), {
    name,
    manifest,
    receipt: run.receipt,
    summary: receipt.checks[0].summary,
  });
  return build;
}

async function launchJava(build) {
  const cp = ['service/application.jar', 'service/policy.jar']
    .map((p) => join(build.directory, p))
    .join(delimiter);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawn(
    java,
    ['--add-modules', 'jdk.httpserver', '-cp', cp, 'example.SelectionHttp'],
    { cwd: build.directory, env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr = (stderr + chunk).slice(-4096)));
  const ended = new Promise((resolve) => {
    child.once('exit', resolve);
    child.once('error', resolve);
  });
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
    try {
      await ended;
    } finally {
      clearTimeout(timer);
    }
  };
  const reader = createInterface({ input: child.stdout });
  try {
    const receipt = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('Java service startup timed out')), 20000);
      const onExit = () => finish(new Error('Java service exited before readiness: ' + stderr));
      const onError = (error) => finish(error);
      const onLine = (line) => {
        try {
          const value = JSON.parse(line);
          if (value.type === 'listening') finish(null, value);
        } catch (error) {
          finish(error);
        }
      };
      function finish(error, value) {
        clearTimeout(timer);
        reader.off('line', onLine);
        child.off('exit', onExit);
        child.off('error', onError);
        error ? reject(error) : resolve(value);
      }
      reader.on('line', onLine);
      child.once('exit', onExit);
      child.once('error', onError);
    });
    assert.ok(Number.isInteger(receipt.port) && receipt.port > 0 && receipt.port <= 65535);
    assert.equal(receipt.artifact, build.manifest.components.service.artifact);
    assert.deepEqual(receipt.loadedFiles, build.manifest.components.service.files);
    return { receipt, url: 'http://127.0.0.1:' + receipt.port, stop };
  } catch (error) {
    await stop();
    throw error;
  } finally {
    reader.close();
  }
}

async function register(build, entry, predecessor) {
  const originals = [
    {
      id: 'build',
      path: relative(root, join(build.directory, 'manifest.json')),
      description: 'Exact native build manifest',
    },
    {
      id: 'maven-receipt',
      path: build.receipt,
      description: 'Original Maven verification receipt',
    },
  ];
  for (const [id, path] of [
    ['page', 'web/index.html'],
    ['script', 'web/app.mjs'],
    ['contract', 'contract.json'],
    ['application-jar', 'service/application.jar'],
    ['policy-jar', 'service/policy.jar'],
  ])
    originals.push({
      id,
      path: relative(root, join(build.directory, path)),
      description: 'Built ' + path,
      expectedSha256: build.manifest.files[path],
    });
  const declaration = {
    version: 1,
    id: randomUUID(),
    title: 'Pending-item console · ' + (predecessor ? 'successor' : 'original'),
    producer: {
      kind: 'external',
      identity: 'native-java-web-evaluation',
      description: 'Explicit Maven build and real local browser; no native model',
    },
    components: [
      {
        id: 'web',
        title: 'Browser consumer',
        build: {
          identity: build.manifest.id,
          inputs: build.sourceInputs.filter((x) => x.source === 'web'),
          configuration: [],
          records: ['build'],
        },
        artifacts: ['page', 'script', 'contract'],
        dependsOn: ['service'],
      },
      {
        id: 'service',
        title: 'Java service and shared policy JAR',
        build: {
          identity: build.manifest.id,
          inputs: build.sourceInputs.filter((x) => x.source === 'backend'),
          configuration: [],
          records: ['build', 'maven-receipt', 'application-jar', 'policy-jar'],
        },
        artifacts: ['service'],
        dependsOn: [],
      },
    ],
    originals,
    artifacts: [
      ...['page', 'script', 'contract'].map((id) => ({ id, kind: 'local', original: id })),
      {
        id: 'service',
        kind: 'remote',
        namespace: 'local-java-loaded-jars',
        identity: build.manifest.components.service.artifact,
      },
    ],
    entries: [
      {
        id: 'browser',
        kind: 'web',
        title: 'Open pending-item console',
        url: entry + '/',
        components: ['web', 'service'],
      },
    ],
    limitations: [
      'Owned local runtime; no remote platform attestation or automatic business acceptance',
    ],
    ...(predecessor ? { predecessor } : {}),
  };
  await saveCandidate(root, 'change', declaration);
  const saved = await readCandidate(root, 'change', declaration.id);
  assert.equal(saved.state, 'available');
  return { id: declaration.id, digest: saved.digest };
}
async function observe(name, build, reference, url, expected) {
  const raw = await observeCandidate(url, build.manifest);
  const input = await observationInput(root, reference, raw);
  input.observer = { id: 'java-web-http', version: '1' };
  const saved = await saveCandidateObservation(root, 'change', input);
  assert.equal(saved.observation.historicalRelation, expected);
  await json(join(root, name + '-observation.json'), {
    raw,
    reference: saved.reference,
    relation: saved.observation.historicalRelation,
  });
  return saved.reference;
}

// Execute the same frozen independent oracle through the actual Clinx check
// runner. Its mutable target is runtime context, so historical replay cannot
// establish a current pass. Exact target bytes and HTTP captures are retained
// in the receipt's original stdout; the JUnit cases are fixed independently.
async function oracle(name, url, build, candidate, observation) {
  const target = { entry: url + '/', candidate, observation, manifest: build.manifest };
  const evaluator = join(root, 'evaluator');
  await rm(join(evaluator, 'result.xml'), { force: true });
  const selection = { ...candidate, observation };
  const run = await verify(await openWorkspace(root), 'change', 'consumer', false, {
    candidate: selection,
  });
  const receiptBytes = await readFile(join(root, run.receipt));
  const receipt = JSON.parse(receiptBytes);
  assert.deepEqual(receipt.candidate, { selection, archiveState: 'unchanged' });
  const check = receipt.checks[0];
  assert.equal(check.id, 'consumer-http');
  assert.equal(check.outputTruncated, false);
  const stdout = check.artifacts.find((x) => x.path === 'consumer-http.stdout');
  assert.ok(stdout, JSON.stringify(check));
  const bytes = await readFile(join(root, dirname(run.receipt), stdout.path));
  assert.equal(hash(bytes), stdout.sha256);
  const value = JSON.parse(bytes.toString('utf8'));
  assert.deepEqual(value.target, target);
  assert.deepEqual(check.summary, {
    total: cases.length,
    passed: value.passed,
    failed: value.failed,
    skipped: 0,
  });
  const targetRelation = run.verdict.checks[0].candidateTarget.relation;
  assert.equal(
    run.verdict.decision,
    targetRelation !== 'recorded-match' ? 'unresolved' : value.failed ? 'failed' : 'supported',
  );
  assert.equal(run.verdict.runtimeEvidence.state, 'observed-this-run');
  const historical = await reconcile(await openWorkspace(root), 'change', run.receipt, 'consumer');
  assert.equal(historical.decision, 'unresolved');
  assert.equal(historical.runtimeEvidence.state, 'historical');
  assert.equal(historical.runtimeEvidence.observedDecision, run.verdict.decision);
  const result = {
    ...value,
    receipt: run.receipt,
    receiptDigest: hash(receiptBytes),
    verdict: run.verdict,
    historical,
  };
  await json(join(root, name + '-oracle.json'), result);
  console.log(name, value.passed + '/' + cases.length + ' actual Clinx JUnit HTTP assertions');
  return result;
}
async function browserFlow(page, url, name, build) {
  const initialResponse = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/items');
  await page.goto(url + '/');
  const initialHttp = await initialResponse;
  const firstHeaders = await initialHttp.allHeaders();
  assert.equal(firstHeaders['x-candidate-artifact'], build.manifest.components.service.artifact);
  assert.ok(firstHeaders['x-candidate-instance'] && firstHeaders['x-entry-instance']);
  async function identity(response) {
    const headers = await response.allHeaders();
    for (const key of ['x-candidate-artifact', 'x-candidate-instance', 'x-entry-instance'])
      assert.equal(headers[key], firstHeaders[key]);
    assert.equal(response.status(), 200);
    return Object.fromEntries(
      ['x-candidate-artifact', 'x-candidate-instance', 'x-entry-instance'].map((key) => [
        key,
        headers[key],
      ]),
    );
  }
  await identity(initialHttp);
  const status = page.locator('#status');
  await page.waitForFunction(() => document.querySelector('#status').dataset.render === '1');
  const initial = {
    ids: await page.locator('#items li').evaluateAll((xs) => xs.map((x) => x.dataset.id)),
    total: await status.getAttribute('data-total'),
  };
  await page.getByRole('textbox', { name: 'Tier' }).fill('gold');
  const firstResponse = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/items');
  await page.getByRole('button', { name: 'Apply' }).click();
  const first = await firstResponse;
  await page.waitForFunction(() => document.querySelector('#status').dataset.render === '2');
  const firstPage = {
    ids: await page.locator('#items li').evaluateAll((xs) => xs.map((x) => x.dataset.id)),
    total: await status.getAttribute('data-total'),
    request: new URL(first.url()).search,
    identity: await identity(first),
  };
  const secondResponse = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/items');
  await page.getByRole('button', { name: 'Next page' }).click();
  const second = await secondResponse;
  await page.waitForFunction(() => document.querySelector('#status').dataset.render === '3');
  const secondPage = {
    ids: await page.locator('#items li').evaluateAll((xs) => xs.map((x) => x.dataset.id)),
    total: await status.getAttribute('data-total'),
    request: new URL(second.url()).search,
    identity: await identity(second),
  };
  await page.screenshot({ path: join(root, name + '-consumer.png') });
  const result = { initial, firstPage, secondPage };
  await json(join(root, name + '-browser.json'), result);
  return result;
}
async function repair() {
  const file = join(backend, 'application/src/main/java/example/SelectionHttp.java');
  const source = await readFile(file, 'utf8');
  assert.equal(source.split('List<Row> selected = eligible;').length, 2);
  await writeFile(
    file,
    source.replace(
      'List<Row> selected = eligible;',
      [
        'String tier = values.get("tier");',
        '            if (tier != null && tier.isEmpty()) throw new IllegalArgumentException("empty tier");',
        '            List<Row> selected = tier == null ? eligible : eligible.stream()',
        '                    .filter(row -> row.tier().equals(tier)).toList();',
      ].join('\n'),
    ),
  );
  const script = join(web, 'app/web/app.mjs'),
    before = await readFile(script, 'utf8');
  const marker = '// Baseline defect: the existing tier control is not sent.';
  assert.equal(before.split(marker).length, 2);
  await writeFile(
    script,
    before.replace(
      marker,
      "const tier = form.elements.tier.value;\n    if (tier !== '') url.searchParams.set('tier', tier);",
    ),
  );
}

let harness, review, browser;
try {
  await prepare();
  const evaluatorPaths = [
    script,
    join(root, 'evaluator/consumer-oracle.mjs'),
    join(root, 'evaluator/capture.mjs'),
  ];
  const evaluatorHashes = await Promise.all(
    evaluatorPaths.map(async (path) => hash(await readFile(path))),
  );
  const evaluatorHash = hash(JSON.stringify(evaluatorHashes));
  const policyBefore = git(backend, 'ls-files', '-z', 'policy').split('\0').filter(Boolean);
  const policyHashes = await Promise.all(
    policyBefore.map(async (path) => hash(await readFile(join(backend, path)))),
  );
  const a = await build('a');
  harness = await startHarness(
    { webBuild: a, serviceBuild: a },
    { launchService: launchJava, forwardQueries: true },
  );
  const ca = await register(a, harness.url);
  const oa = await observe('a', a, ca, harness.url, 'recorded-match');
  const before = await oracle('a', harness.url, a, ca, oa);
  assert.equal(before.passed, 4);
  assert.equal(before.failed, 6);
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CLINX_BROWSER_EXECUTABLE
      ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
      : {}),
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const actualA = await browserFlow(page, harness.url, 'a', a);
  assert.deepEqual(actualA.secondPage.ids, ['silver']);
  assert.equal(actualA.secondPage.total, '3');
  assert.equal(new URLSearchParams(actualA.secondPage.request).has('tier'), false);

  review = await startReview(root, undefined, {
    allowFeedback: true,
    allowAttachments: true,
    allowTaskWrites: true,
    locale: 'zh-CN',
  });
  const workbench = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  // This is an end-to-end observation deadline, not a product latency goal.
  workbench.setDefaultTimeout(45000);
  const requests = [];
  workbench.on('pageerror', (e) => errors.push(e.message));
  workbench.on('response', (response) => {
    const path = new URL(response.url()).pathname;
    if (path.startsWith('/api/')) requests.push({ path, status: response.status() });
  });
  async function inspectReceipt(run, name, counts) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      const token = new URLSearchParams(new URL(review.url).hash.slice(1)).get('token');
      const details = workbench.locator('details.result-evidence');
      if (!(await details.evaluate((e) => e.open)))
        await details.locator(':scope > summary').click();
      const links = details.getByRole('link', { name: '查看本次检查', exact: true });
      await links.first().waitFor();
      assert.equal(await links.count(), 1, 'selected observation must not acquire another run');
      const href = await links.first().getAttribute('href');
      const selected = new URL(href, review.origin);
      const fragment = new URLSearchParams(selected.hash.slice(1));
      assert.equal(fragment.get('receipt'), run.receipt);
      assert.equal(fragment.get('receiptDigest'), run.receiptDigest);
      assert.equal(fragment.get('candidate'), run.target.candidate.id);
      assert.equal(fragment.get('candidateDigest'), run.target.candidate.digest);
      assert.equal(fragment.get('observation'), run.target.observation.id);
      assert.equal(fragment.get('observationDigest'), run.target.observation.digest);
      fragment.set('token', token);
      selected.hash = fragment.toString();
      await page.goto(selected.href);
      page.setDefaultTimeout(45000);
      await page
        .locator('#check-summary')
        .getByText('所选声明尚待确认', { exact: false })
        .waitFor({ state: 'attached' });
      const verification = page.locator('#results-verification');
      if (!(await verification.evaluate((e) => e.open))) {
        const empty = page.locator('#results-reading-empty-checks');
        if (await empty.isVisible()) await empty.click();
        else await verification.locator(':scope > summary').click();
      }
      const checks = page.locator('#check-records');
      if (!(await checks.evaluate((e) => e.open))) await checks.locator(':scope > summary').click();
      await page.locator('#check-list').getByText(counts, { exact: true }).waitFor();
      await page
        .locator('#check-summary')
        .getByText(/仅代表历史运行结果/)
        .waitFor();
      await page.locator('#check-panel').screenshot({ path: join(root, name + '-receipt.png') });
      // Follow the shipping results-page recheck link, not a handcrafted plan.
      const checkLink = await page.locator('#run-checks').getAttribute('href');
      assert.ok(checkLink);
      await page.goto(new URL(checkLink, review.origin).href);
      await page.waitForFunction(() => {
        try {
          return !!JSON.parse(document.querySelector('#plan').textContent).candidate;
        } catch {
          return false;
        }
      });
      const plan = JSON.parse(await page.locator('#plan').textContent());
      assert.deepEqual(plan.candidate, {
        ...run.target.candidate,
        observation: run.target.observation,
      });
      assert.equal(plan.verification.selection.receipt, run.receipt);
      assert.equal(plan.verification.selection.digest, run.receiptDigest);
      assert.equal(plan.plan.claim, 'consumer');
      assert.ok(plan.boundDigest && plan.digest !== plan.boundDigest);
    } finally {
      await page.close();
    }
  }
  async function selectResult(candidate, observation, name) {
    try {
      await workbench.goto(entry(candidate, observation));
      await workbench
        .locator('section[aria-label="运行观察"]')
        .getByText(/已选：该次捕获与本版相符/)
        .waitFor();
    } catch (error) {
      await json(join(root, name + '-workbench-failure.json'), {
        errors,
        requests,
        body: (await workbench.locator('body').innerText()).slice(0, 12000),
      });
      await workbench.screenshot({ path: join(root, name + '-workbench-failure.png') });
      throw error;
    }
  }
  const entry = (candidate, observation) =>
    review.origin +
    '/app/work/change?' +
    new URLSearchParams({
      view: 'results',
      candidate: candidate.id,
      candidateDigest: candidate.digest,
      observation: observation.id,
      observationDigest: observation.digest,
    }) +
    new URL(review.url).hash;
  await selectResult(ca, oa, 'a');
  await inspectReceipt(before, 'a', '10 项报告 · 4 通过 · 6 失败 · 0 跳过');
  await workbench.getByRole('button', { name: '提出修改', exact: true }).click();
  const editor = workbench.locator('.result-feedback-editor');
  await editor
    .getByLabel('实际情况', { exact: true })
    .fill(
      '选择 gold 后第二页仍显示 silver，合计 3。应在分页前应用精确 tier 过滤，第二页为 review，合计 2。',
    );
  const response = workbench.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === '/api/product/work/change/feedback' &&
      r.request().method() === 'POST',
  );
  await editor.getByRole('button', { name: '仅保存反馈', exact: true }).click();
  const saved = await response;
  assert.equal(saved.ok(), true, await saved.text());
  const data = await saved.json(),
    feedback = data.feedback;
  assert.deepEqual(feedback.report.resultContext.origin.observation, oa);
  assert.equal(feedback.report.resultContext.origin.digest, ca.digest);
  assert.equal(feedback.recordedState, 'open');
  await json(join(root, 'actual-feedback.json'), feedback);
  await workbench.screenshot({ path: join(root, 'a-feedback.png') });

  // Explicit source repair by this evaluator; never label it a model outcome.
  await repair();
  assert.deepEqual(
    await Promise.all(policyBefore.map(async (path) => hash(await readFile(join(backend, path))))),
    policyHashes,
  );
  assert.deepEqual(
    await Promise.all(evaluatorPaths.map(async (path) => hash(await readFile(path)))),
    evaluatorHashes,
  );
  assert.equal(
    (await reconcile(await openWorkspace(root), 'change', a.receipt, 'native-build')).applicability,
    'stale',
  );
  const b = await build('b');
  const cb = await register(b, harness.url, ca);
  assert.notEqual(a.manifest.components.service.artifact, b.manifest.components.service.artifact);
  assert.notEqual(a.manifest.components.web.artifact, b.manifest.components.web.artifact);
  await observe('b-built-a-running', b, cb, harness.url, 'mismatch');
  await harness.select({ webBuild: b, serviceBuild: a });
  const mixedObservation = await observe('mixed', b, cb, harness.url, 'mismatch');
  const mixed = await oracle('mixed', harness.url, b, cb, mixedObservation);
  assert.equal(mixed.passed, 0, 'wrong Java artifact cannot satisfy B');
  await harness.select({ webBuild: b, serviceBuild: b });
  const ob = await observe('b', b, cb, harness.url, 'recorded-match');
  const after = await oracle('b', harness.url, b, cb, ob);
  assert.equal(after.passed, cases.length);
  assert.equal(after.failed, 0);
  assert.equal(after.verdict.checks[0].candidateTarget.relation, 'recorded-match');
  assert.equal(after.verdict.decision, 'supported');
  // Reuse A's genuine archived identity while B is actually serving. A
  // stale caller-owned target file must no longer influence the evaluator.
  await json(join(root, 'evaluator/target.json'), {
    entry: harness.url + '/',
    candidate: ca,
    observation: oa,
    manifest: b.manifest,
  });
  const wrongLabel = await oracle('wrong-a-label-b-runtime', harness.url, a, ca, oa);
  assert.equal(wrongLabel.verdict.decision, 'unresolved');
  assert.equal(wrongLabel.verdict.checks[0].candidateTarget.relation, 'mismatch');
  assert.equal(wrongLabel.passed, 0);
  assert.deepEqual(wrongLabel.target.manifest, a.manifest);
  await rm(join(root, 'evaluator/target.json'), { force: true });
  const actualB = await browserFlow(page, harness.url, 'b', b);
  assert.deepEqual(actualB.initial.ids, ['draft']);
  assert.equal(actualB.initial.total, '3');
  assert.deepEqual(actualB.firstPage.ids, ['draft']);
  assert.equal(actualB.firstPage.total, '2');
  assert.deepEqual(actualB.secondPage.ids, ['review']);
  assert.equal(actualB.secondPage.total, '2');
  assert.equal(new URLSearchParams(actualB.secondPage.request).get('tier'), 'gold');
  await selectResult(cb, ob, 'b');
  await inspectReceipt(after, 'b', '10 项报告 · 10 通过 · 0 失败 · 0 跳过');
  // No selected receipt: preparing a check from a candidate page must also
  // preserve that candidate and observation; it must not restore a stale plan.
  const candidatePlanPage = await browser.newPage();
  try {
    const detail = workbench.locator('details.result-evidence');
    const href = await detail
      .getByRole('link', { name: '查看完整核验依据', exact: true })
      .getAttribute('href');
    const destination = new URL(href, review.origin);
    const token = new URLSearchParams(new URL(review.url).hash.slice(1)).get('token');
    const fragment = new URLSearchParams(destination.hash.slice(1));
    fragment.set('token', token);
    destination.hash = fragment.toString();
    await candidatePlanPage.goto(destination.href);
    await candidatePlanPage.waitForFunction(() =>
      document.querySelector('#run-checks')?.getAttribute('href')?.includes('candidate='),
    );
    const next = await candidatePlanPage.locator('#run-checks').getAttribute('href');
    await candidatePlanPage.goto(new URL(next, review.origin).href);
    await candidatePlanPage.waitForFunction(() => {
      try {
        return !!JSON.parse(document.querySelector('#plan').textContent).candidate;
      } catch {
        return false;
      }
    });
    const plan = JSON.parse(await candidatePlanPage.locator('#plan').textContent());
    assert.deepEqual(plan.candidate, { ...cb, observation: ob });
    assert.equal(plan.verification, undefined);
    assert.ok(plan.boundDigest && plan.digest !== plan.boundDigest);
    await candidatePlanPage.screenshot({ path: join(root, 'b-candidate-plan.png') });
  } finally {
    await candidatePlanPage.close();
  }

  await workbench.screenshot({ path: join(root, 'b-result.png') });
  const archived = await readCandidate(root, 'change', cb.id);
  assert.deepEqual(archived.manifest.input.predecessor, ca);
  assert.equal((await readCandidateObservation(root, 'change', oa.id)).digest, oa.digest);
  assert.equal((await readFeedback(root, 'change', feedback.report.id)).recordedState, 'open');
  assert.deepEqual(errors, []);
  await harness.select({ webBuild: a, serviceBuild: a });
  await observe('b-replaced-by-a', b, cb, harness.url, 'mismatch');
  assert.deepEqual(
    await Promise.all(policyBefore.map(async (path) => hash(await readFile(join(backend, path))))),
    policyHashes,
  );
  assert.deepEqual(git(backend, 'diff', '--name-only').trim().split('\n'), [
    'application/src/main/java/example/SelectionHttp.java',
  ]);
  assert.deepEqual(git(web, 'diff', '--name-only').trim().split('\n'), ['app/web/app.mjs']);
  assert.deepEqual(
    await Promise.all(evaluatorPaths.map(async (path) => hash(await readFile(path)))),
    evaluatorHashes,
  );
  const result = {
    kind: 'actual-native-java-web-fixture',
    independentAgentComparison: 'not-run',
    repositories: [git(backend, 'rev-parse', 'HEAD').trim(), git(web, 'rev-parse', 'HEAD').trim()],
    mavenTests: { a: 3, b: 3 },
    http: {
      before: { passed: before.passed, failed: before.failed },
      after: { passed: after.passed, failed: after.failed },
      mixed: { passed: mixed.passed, failed: mixed.failed },
      wrongLabel: {
        passed: wrongLabel.passed,
        failed: wrongLabel.failed,
        decision: wrongLabel.verdict.decision,
        relation: wrongLabel.verdict.checks[0].candidateTarget.relation,
      },
    },
    browser: { before: actualA, after: actualB, receiptViews: true, candidatePlanLinks: true },
    runtimeReceipts: {
      a: before.receipt,
      mixed: mixed.receipt,
      b: after.receipt,
      wrongLabel: wrongLabel.receipt,
      historicalDoesNotRenew: true,
    },
    candidates: { a: ca, b: cb },
    observations: { a: oa, b: ob },
    feedback: { id: feedback.report.id, state: 'open' },
    readOnlyPolicyPreserved: true,
    evaluatorSha256: evaluatorHash,
    oldReceiptStale: true,
    limitations: [
      'Original local evaluation fixture; deterministic repair by evaluator, not an independent Agent comparison',
      'No deployment, external QA or automatic acceptance',
    ],
  };
  await json(join(root, 'final-evidence.json'), result);
  console.log(
    'PASS: native Maven artifacts, two Git repositories, HTTP oracle, Chrome consumer, original feedback and successor; all owned services will close.',
  );
} finally {
  try {
    await browser?.close();
  } finally {
    try {
      await review?.stop();
    } finally {
      await harness?.close();
    }
  }
}
