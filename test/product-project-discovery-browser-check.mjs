// Exercise the shipping product with two existing Git projects. Pass the path
// of an installed Playwright module and two local repositories with src directories.
// The original repositories are not modified and no project commands are executed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startReview } from '../dist/review.js';
import { inspect } from '../dist/inspect.js';

const [modulePath, firstRepository, secondRepository] = process.argv.slice(2);
if (!modulePath || !firstRepository || !secondRepository)
  throw new Error(
    'Usage: node test/product-project-discovery-browser-check.mjs PLAYWRIGHT REPO1 REPO2',
  );
const { chromium } = createRequire(import.meta.url)(modulePath);
const root = await realpath(await mkdtemp(join(tmpdir(), 'clinx-project-discovery-')));
let server;
let browser;
const errors = [];
try {
  const hooks = join(root, '.empty-hooks');
  const home = join(root, '.home');
  await mkdir(hooks);
  await mkdir(home);
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_NO_LAZY_FETCH: '1',
  };
  for (const [name, repository] of [
    ['first', firstRepository],
    ['second', secondRepository],
  ]) {
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=' + hooks,
        'clone',
        '--quiet',
        '--local',
        '--no-hardlinks',
        await realpath(repository),
        join(root, name),
      ],
      { env, stdio: 'pipe', timeout: 60000 },
    );
  }
  await writeFile(join(root, 'AGENTS.group.md'), 'COORDINATION_BODY_NOT_RENDERED');
  await mkdir(join(root, 'skills', 'team'), { recursive: true });
  await writeFile(join(root, 'skills', 'team', 'SKILL.md'), 'COORDINATION_SKILL_BODY_NOT_RENDERED');
  // A guidance-only project exercises discovery without inventing command candidates.
  const guidanceOnly = join(root, 'guidance-only');
  await mkdir(join(guidanceOnly, 'src'), { recursive: true });
  await mkdir(join(guidanceOnly, 'docs'));
  await mkdir(join(guidanceOnly, 'skills', 'delivery'), { recursive: true });
  await writeFile(join(guidanceOnly, 'src', 'input.txt'), 'existing implementation');
  await writeFile(join(guidanceOnly, 'AGENTS.group.md'), 'GUIDANCE_BODY_NOT_RENDERED');
  await writeFile(join(guidanceOnly, 'docs', 'README.md'), 'DOC_BODY_NOT_RENDERED');
  await writeFile(join(guidanceOnly, 'skills', 'delivery', 'SKILL.md'), 'SKILL_BODY_NOT_RENDERED');
  execFileSync('git', ['init', '--quiet', guidanceOnly], { env, stdio: 'pipe', timeout: 10000 });
  server = await startReview(root, undefined, {
    allowWorkspaceSetup: true,
    allowSourceRegistration: true,
    allowTaskWrites: true,
  });
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CLINX_BROWSER_EXECUTABLE
      ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
      : {}),
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
  page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => errors.push(error.message));
  const connectionResponses = [];
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname;
    if (/^\/api\/(?:workspace|source-locations|source-registrations)(?:\/|$)/.test(path)) {
      connectionResponses.push({
        path,
        method: response.request().method(),
        status: response.status(),
      });
    }
  });
  await page.goto(server.origin + '/app/settings/sources' + new URL(server.url).hash);
  const coordinationEntries = async () => {
    const details = page.locator('[data-coordination-entries] .engineering-entries');
    await details.locator('summary').waitFor();
    if (!(await details.evaluate((node) => node.open))) await details.locator('summary').click();
    await details.getByText('AGENTS.group.md', { exact: true }).waitFor();
    await details.getByText('skills', { exact: true }).waitFor();
    assert.doesNotMatch(
      await details.innerText(),
      /COORDINATION_BODY|COORDINATION_SKILL_BODY|skills\/team/,
    );
  };
  await coordinationEntries();
  const staticEntries = async (name) => {
    const discovery = await inspect(root, { includeUnconnected: true });
    const source = discovery.sources.find((item) => item.root === join(root, name));
    assert.ok(source);
    const commands = discovery.candidates.filter(
      (item) =>
        item.source === source.id && ['build', 'start', 'test', 'check'].includes(item.purpose),
    );
    const references = source.index ?? [];
    const skills = source.skillDirectories ?? [];
    const details = page.locator('.engineering-entries[data-source-id="' + source.id + '"]');
    if (!commands.length && !references.length && !skills.length && !source.diagnostics.length) {
      assert.equal(await details.count(), 0);
      return;
    }
    await details.locator('summary').click();
    for (const reference of references.slice(0, 12)) {
      await details.getByText(reference.path, { exact: true }).first().waitFor();
    }
    for (const path of skills) {
      await details.getByText(path, { exact: true }).first().waitFor();
    }
    if (name === 'guidance-only') {
      assert.equal(commands.length, 0);
      assert.ok(references.some((entry) => entry.path === 'AGENTS.group.md'));
      assert.ok(references.some((entry) => entry.path === 'docs/README.md'));
      assert.deepEqual(skills, ['skills']);
      assert.doesNotMatch(
        await details.innerText(),
        /GUIDANCE_BODY|DOC_BODY|SKILL_BODY|skills\/delivery/,
      );
      await details.getByText('可能的 Skill 目录（不代表已启用）', { exact: true }).waitFor();
    }
    for (const command of commands.slice(0, 12)) {
      await details.getByText(JSON.stringify(command.command), { exact: true }).first().waitFor();
    }
    console.log(
      'PASS: actual engineering entrypoints shown for ' + name + ' (' + commands.length + ')',
    );
  };
  const connect = async (name) => {
    const candidate = page.getByRole('button', { name: '接入 ' + name, exact: true });
    await staticEntries(name);
    await candidate.click();
    const dialog = page.getByRole('dialog');
    assert.equal(await dialog.getByLabel('本机代码位置', { exact: true }).inputValue(), name);
    const src = dialog.getByRole('checkbox', { name: 'src', exact: true });
    await src.waitFor();
    assert.equal(await src.isChecked(), false);
    await src.check();
    await dialog.getByRole('button', { name: '接入工程', exact: true }).click();
    try {
      await dialog.waitFor({ state: 'hidden', timeout: 30000 });
    } catch (error) {
      console.error(
        JSON.stringify({
          project: name,
          responses: connectionResponses.slice(-12),
          dialog: (await dialog.innerText().catch(() => '')).slice(0, 2000),
          errors,
        }),
      );
      throw error;
    }
    await page.getByRole('heading', { name: '已连接工程', exact: true }).waitFor();
    await candidate.waitFor({ state: 'hidden' });
    await staticEntries(name);
    console.log('PASS: discovered, selected scope, connected and reconciled ' + name);
    await coordinationEntries();
  };
  await connect('first');
  await connect('second');
  await connect('guidance-only');
  const config = JSON.parse(await readFile(join(root, 'clinx.config.json'), 'utf8'));
  assert.deepEqual(
    config.sources.map((source) => source.path),
    ['first', 'second', 'guidance-only'],
  );
  assert.deepEqual(
    config.sources.map((source) => source.inputs),
    [['src'], ['src'], ['src']],
  );
  assert.deepEqual(config.checks, []);
  for (const name of ['first', 'second']) {
    assert.equal(
      execFileSync('git', ['-C', join(root, name), 'status', '--porcelain'], {
        env,
        encoding: 'utf8',
      }),
      '',
    );
  }
  assert.deepEqual(errors, []);
  console.log(
    'PASS: two existing repositories and one guidance-only fixture connected through the shipping workbench; original code unchanged, no checks executed.',
  );
} finally {
  await browser?.close();
  await server?.stop();
  await rm(root, { recursive: true, force: true });
}
