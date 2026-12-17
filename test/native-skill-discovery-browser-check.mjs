// Opt-in test of the actual installed Codex App Server and real browser.
// No model invocation, credentials, external tool calls or repository execution.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, writeFile, unlink, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [
  ,
  ,
  playwright,
  artifactPath,
  distribution = fileURLToPath(new URL('../', import.meta.url)),
  mode,
] = process.argv;
if (!playwright || !artifactPath)
  throw new Error(
    'Pass Playwright, a dedicated artifacts directory and optionally an installed distribution.',
  );
await mkdir(artifactPath, { recursive: true, mode: 0o700 });
const artifacts = await realpath(artifactPath);
const packageRoot = await realpath(distribution);
if (mode !== '--isolated') {
  // Never inherit credentials, account configuration or existing Codex state.
  const home = await mkdtemp(join(artifacts, 'isolated-home-'));
  const codexHome = join(home, '.codex');
  await mkdir(codexHome, { mode: 0o700 });
  await writeFile(join(codexHome, 'config.toml'), '[analytics]\nenabled = false\n');
  const child = spawn(
    process.execPath,
    [fileURLToPath(import.meta.url), resolve(playwright), artifacts, packageRoot, '--isolated'],
    {
      cwd: artifacts,
      stdio: 'inherit',
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: home,
        CODEX_HOME: codexHome,
        TMPDIR: tmpdir(),
        LANG: 'en_US.UTF-8',
        ...(process.env.CLINX_BROWSER_EXECUTABLE
          ? { CLINX_BROWSER_EXECUTABLE: process.env.CLINX_BROWSER_EXECUTABLE }
          : {}),
      },
    },
  );
  const exit = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  process.exitCode = exit === 0 ? 0 : 1;
} else {
  assert.ok(
    process.env.CODEX_HOME?.startsWith(artifacts + '/isolated-home-'),
    'Use only the fresh isolated native host',
  );
  const { chromium } = createRequire(import.meta.url)(playwright);
  const fromPackage = (name) => import(pathToFileURL(join(packageRoot, 'dist', name + '.js')).href);
  const { startCodexHost } = await fromPackage('codex-host');
  const { socketIdentity } = await fromPackage('codex-socket');
  const { startReview } = await fromPackage('review');
  const { createProductResource, readProductResourceDetail } = await fromPackage('product-catalog');
  const { projectCatalogSkill } = await fromPackage('product-resource-adapters');
  const { observeResourceSkillDiscovery } = await fromPackage('host-skill-discovery');
  const root = await realpath(await mkdtemp(join(artifacts, 'workspace-')));
  const files = [
    'dist/host-skill-discovery.js',
    'dist/install-resource.js',
    'dist/product-material-routes.js',
    'dist/product/resource-adoption.js',
    'dist/cli.js',
    'dist/review.js',
  ];
  const hashes = async () =>
    Object.fromEntries(
      await Promise.all(
        files.map(async (path) => [
          path,
          createHash('sha256')
            .update(await readFile(join(packageRoot, path)))
            .digest('hex'),
        ]),
      ),
    );
  const before = await hashes();
  const steps = [],
    errors = [],
    external = [],
    mutations = [];
  let host, review, browser, observation, failure;
  const cleanup = [];
  const clean = async (name, fn) => {
    try {
      await fn();
      cleanup.push({ name, passed: true });
    } catch (error) {
      cleanup.push({ name, passed: false, error: String(error) });
    }
  };
  const check = async (name, fn) => {
    await fn();
    steps.push({ name, passed: true });
    console.log('PASS ' + name);
  };
  try {
    const resource = (
      await createProductResource(root, {
        requestId: randomUUID(),
        resource: {
          type: 'skill',
          name: 'Native discovery fixture',
          skillName: 'native-discovery-fixture',
          description: 'Inspect local fixture boundaries.',
          content: 'Read [guide](references/guide.md).',
          skillFiles: [
            {
              path: 'references/guide.md',
              dataBase64: Buffer.from('# Original fixture guide\n').toString('base64'),
            },
          ],
        },
      })
    ).resource;
    const detail = await readProductResourceDetail(root, resource.id);
    const selected = {
      connectionId: null,
      resourceId: resource.id,
      revision: resource.revision,
      digest: detail.digest,
    };
    const preview = await projectCatalogSkill(root, selected);
    const receipt = await projectCatalogSkill(
      root,
      { ...selected, previewDigest: preview.previewDigest },
      true,
    );
    assert.equal(receipt.outputVerified, true);
    host = await startCodexHost();
    await check(
      'actual Codex App Server returns the exact managed Skill and repository scope',
      async () => {
        observation = await observeResourceSkillDiscovery(
          root,
          resource.skillName,
          await socketIdentity(host.socket),
        );
        assert.equal(observation.state, 'discovered');
        assert.equal(observation.resourceDigest, detail.digest);
        assert.equal(observation.executed, false);
        assert.equal(observation.sessionUse, 'not-checked');
        assert.equal(observation.errorCount, 0);
      },
    );
    await check(
      'actual installed CLI reads the selected native endpoint without a model turn',
      async () => {
        const run = spawnSync(
          process.execPath,
          [
            join(packageRoot, 'bin/clinx.mjs'),
            '--root',
            root,
            'skill',
            'discover',
            resource.skillName,
            '--codex-socket',
            host.socket,
            '--json',
          ],
          { cwd: artifacts, encoding: 'utf8', timeout: 30000 },
        );
        assert.equal(run.status, 0, run.stderr);
        const cli = JSON.parse(run.stdout);
        assert.equal(cli.state, 'discovered');
        assert.equal(cli.imageDigest, observation.imageDigest);
        assert.equal(cli.executed, false);
      },
    );
    review = await startReview(root, undefined, {
      locale: 'zh-CN',
      allowWorkspaceSetup: true,
      allowHostTurns: true,
      codexSocket: host.socket,
    });
    browser = await chromium.launch({
      headless: true,
      ...(process.env.CLINX_BROWSER_EXECUTABLE
        ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
        : {}),
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(15000);
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (request) => {
      if (request.method() === 'POST') mutations.push(new URL(request.url()).pathname);
    });
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === review.origin || ['blob:', 'data:'].includes(url.protocol))
        await route.continue();
      else {
        external.push(url.origin);
        await route.abort();
      }
    });
    await page.goto(review.origin + '/app' + new URL(review.url).hash, {
      waitUntil: 'networkidle',
    });
    await page.goto(review.origin + '/app/resources', { waitUntil: 'networkidle' });
    await check(
      'Workbench checks actual connected host only after an explicit action',
      async () => {
        await page.getByRole('button', { name: '管理本机技能', exact: true }).click();
        const manager = page.getByRole('dialog').last();
        await manager.getByText('native-discovery-fixture', { exact: true }).waitFor();
        assert.equal(mutations.filter((p) => p.endsWith('/skill-projection/discover')).length, 0);
        await manager.getByRole('button', { name: '核对 Codex 发现状态', exact: true }).click();
        await manager.getByText(/Codex 已发现准确入口，且宿主标记为启用/).waitFor();
        assert.equal(mutations.filter((p) => p.endsWith('/skill-projection/discover')).length, 1);
        await page.screenshot({ path: join(artifacts, 'native-discovery.png'), fullPage: true });
        await manager.getByRole('button', { name: '关闭', exact: true }).click();
      },
    );
    await check(
      'actual local output drift suppresses host observation rather than misreporting success',
      async () => {
        await unlink(join(root, '.agents/skills/native-discovery-fixture/references/guide.md'));
        await page.getByRole('button', { name: '管理本机技能', exact: true }).click();
        const manager = page.getByRole('dialog').last();
        await manager.getByText('受管文件缺失', { exact: true }).waitFor();
        assert.equal(
          await manager.getByRole('button', { name: '核对 Codex 发现状态', exact: true }).count(),
          0,
        );
        assert.equal(mutations.filter((p) => p.endsWith('/skill-projection/discover')).length, 1);
        await page.screenshot({
          path: join(artifacts, 'native-discovery-drift.png'),
          fullPage: true,
        });
      },
    );
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    assert.ok(mutations.every((path) => path.endsWith('/skill-projection/discover')));
    assert.deepEqual(await hashes(), before);
  } catch (error) {
    failure = error;
  } finally {
    await clean('browser', async () => {
      if (browser) await browser.close();
    });
    await clean('review', async () => {
      if (review) await review.stop();
    });
    await clean('native host', async () => {
      if (host) {
        await host.stop();
        assert.equal(host.status().state, 'stopped');
      }
    });
    if (cleanup.every((item) => item.passed))
      await clean('fixture', () => rm(root, { recursive: true, force: true }));
    const report = {
      passed: !failure && steps.length === 4 && cleanup.every((x) => x.passed),
      packageRoot,
      packageInputs: before,
      steps,
      observation,
      errors,
      external,
      mutations,
      cleanup,
      failure: failure ? String(failure.stack ?? failure) : null,
      nativeModelCalls: 0,
    };
    await writeFile(join(artifacts, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(
      JSON.stringify({
        passed: report.passed,
        steps: steps.length,
        errors,
        cleanup,
        observation: observation?.state,
        failure: report.failure,
      }),
    );
    if (!report.passed) process.exitCode = 1;
  }
}
