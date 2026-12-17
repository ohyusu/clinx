// Manual headless acceptance against a temporary workspace and synthetic native
// WebSocket host. Pass an existing Playwright module path; this installs nothing.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { fixture, put } from './helpers.mjs';
import { nativeGoalFixture, nativeTurn } from './host-goal-fixture.mjs';
import { startReview } from '../dist/review.js';
import { saveCandidate } from '../dist/experience-candidates.js';
import { sha256 } from '../dist/files.js';

const modulePath = process.argv[2];
if (!modulePath) throw new Error('Pass the path of an already installed Playwright module');
const { chromium } = createRequire(import.meta.url)(modulePath);
const artifacts = await realpath(await mkdtemp(join(tmpdir(), 'clinx-product-browser-')));
const root = await realpath(await fixture());
const cleanups = [];
const steps = [];
const errors = [];
let browser;
let review;
let native;
let mode = 'unknown-after-ack';
let turnStarts = 0;
let currentTurn = null;
const reportPath = join(artifacts, 'report.json');

async function step(name, operation) {
  const started = Date.now();
  try {
    await operation();
    steps.push({ name, passed: true, milliseconds: Date.now() - started });
    console.log('PASS ' + name);
  } catch (error) {
    steps.push({
      name,
      passed: false,
      error: error.message,
      visibleText:
        error.browserVisibleText ||
        (page ? (await page.locator('body').innerText()).slice(0, 8000) : null),
      milliseconds: Date.now() - started,
    });
    console.log('FAIL ' + name + ': ' + error.message);
    try {
      await page.screenshot({
        path: join(artifacts, 'failure-' + steps.length + '.png'),
        fullPage: true,
      });
    } catch {}
  }
}
const wait = async (fn, timeout = 10000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Fixture condition did not become true');
};
let page;
try {
  native = await nativeGoalFixture(
    { after: (fn) => cleanups.push(fn) },
    {
      root,
      beforeCall: async ({ message, state, ws, send }) => {
        if (message.method === 'account/read') {
          send({
            account: { type: 'chatgpt', email: 'fixture@example.test', planType: 'fixture' },
            requiresOpenaiAuth: false,
          });
          return true;
        }
        if (message.method === 'thread/resume') {
          send({
            ...state.nativePolicy,
            cwd: state.cwd,
            thread: {
              id: state.threadId,
              cwd: state.cwd,
              status: { type: 'idle' },
              canAcceptDirectInput: true,
            },
          });
          return true;
        }
        if (message.method === 'turn/start') {
          turnStarts++;
          const turn = nativeTurn('browser-turn-' + turnStarts, 'inProgress');
          currentTurn = turn.id;
          state.turns = [turn, ...state.turns];
          state.active = true;
          send({ turn: { id: turn.id, status: 'inProgress' } });
          if (mode === 'unknown-after-ack')
            setTimeout(() => {
              turn.status = 'completed';
              turn.completedAt = 2;
              state.active = false;
              ws.terminate();
            }, 150);
          return true;
        }
        return false;
      },
    },
  );
  await put(join(root, '.clinx/inbox/build.json'), '{"build":"browser-fixture"}');
  await put(
    join(root, '.clinx/inbox/checkout.md'),
    '# Checkout delivery\n\nThe original complete browser document.\n\nKeyboard access is documented here.',
  );
  const candidate = await saveCandidate(root, 'change', {
    version: 1,
    id: randomUUID(),
    title: 'Checkout delivery document',
    producer: {
      kind: 'external',
      identity: 'browser-fixture',
      description: 'Synthetic browser fixture',
    },
    components: [
      {
        id: 'checkout',
        title: 'Checkout experience',
        build: {
          identity: 'fixture-build',
          inputs: [
            {
              source: 'main',
              scope: 'Synthetic source',
              files: [{ path: 'src/input.txt', sha256: sha256('baseline') }],
            },
          ],
          configuration: [],
          records: ['build'],
        },
        artifacts: ['document'],
        dependsOn: [],
      },
    ],
    artifacts: [{ id: 'document', kind: 'local', original: 'document' }],
    entries: [],
    originals: [
      { id: 'build', path: '.clinx/inbox/build.json', description: 'Build declaration' },
      {
        id: 'document',
        path: '.clinx/inbox/checkout.md',
        description: 'Original delivery document',
      },
    ],
    limitations: ['Synthetic fixture; no model or external project commands are executed'],
  });
  review = await startReview(root, undefined, {
    allowTaskWrites: true,
    allowTeamWrites: true,
    allowFeedback: true,
    allowAttachments: true,
    allowWorkspaceSetup: true,
    allowHostTurns: true,
    allowHostCreate: true,
    codexSocket: native.socket,
    allowHostSetup: true,
  });
  const access = new URL(review.url).hash;
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CLINX_BROWSER_EXECUTABLE
      ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
      : {}),
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    locale: 'zh-CN',
  });
  page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror', (error) => errors.push(error.message));
  const goto = async (path) => {
    await page.goto(review.origin + path, { waitUntil: 'networkidle' });
  };
  await step('home uses the actual saved requirement and has no page exception', async () => {
    await goto('/app/' + access);
    await page.getByRole('heading', { name: '我的工作', exact: true }).waitFor();
    await page.getByRole('link', { name: 'Fixture change', exact: true }).waitFor();
    assert.deepEqual(errors, []);
    await page.screenshot({ path: join(artifacts, '01-home.png'), fullPage: true });
  });

  await step('project can be created with existing source selection', async () => {
    await goto('/app/projects');
    await page.getByRole('button', { name: '新建项目', exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('项目名称', { exact: true }).fill('Storefront acceptance');
    await dialog.getByLabel('项目用途', { exact: true }).fill('Synthetic browser acceptance');
    const check = dialog.getByRole('checkbox');
    if (await check.count()) await check.first().check();
    await dialog.getByRole('button', { name: '创建项目', exact: true }).click();
    await page.getByRole('heading', { name: 'Storefront acceptance', exact: true }).waitFor();
    await page.screenshot({ path: join(artifacts, '02-project.png'), fullPage: true });
  });

  let createdTask;
  await step('requirement create and reload preserve original materials', async () => {
    await goto('/app/work');
    await page.getByRole('button', { name: '新建需求', exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('需求名称', { exact: true }).fill('Improve checkout accessibility');
    await dialog
      .getByLabel('目标与材料', { exact: true })
      .fill(
        'Keep the original request.\nDocument keyboard behavior and produce a reviewable result.',
      );
    await dialog
      .getByLabel('所属项目', { exact: true })
      .selectOption({ label: 'Storefront acceptance' });
    await dialog.getByRole('button', { name: '创建需求', exact: true }).click();
    await page
      .getByRole('heading', { name: 'Improve checkout accessibility', exact: true })
      .waitFor();
    createdTask = new URL(page.url()).pathname.split('/').at(-1);
    await page.getByRole('button', { name: /^需求与材料/ }).click();
    await page.getByText('Keep the original request.', { exact: false }).waitFor();
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByText('Document keyboard behavior', { exact: false }).waitFor();
    await page.screenshot({ path: join(artifacts, '03-requirement.png'), fullPage: true });
  });

  await step(
    'requirement edit saves a revised objective without losing original intake',
    async () => {
      assert.ok(createdTask);
      await goto('/app/work/' + createdTask + '?view=requirement');
      await page.getByRole('button', { name: '编辑需求', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('名称', { exact: true }).fill('Checkout accessibility reviewed');
      await dialog
        .getByLabel('目标与范围说明', { exact: true })
        .fill('Preserve keyboard operation and visible focus indicators.');
      await dialog.getByLabel('修改原因', { exact: true }).fill('Clarify acceptance after review');
      await dialog.getByRole('button', { name: '保存修改', exact: true }).click();
      await page
        .getByRole('heading', { name: 'Checkout accessibility reviewed', exact: true })
        .waitFor();
      await page.getByText('原始需求材料', { exact: true }).click();
      await page.getByText('Keep the original request.', { exact: false }).waitFor();
    },
  );

  await step(
    'archived result displays full original document and exact feedback survives reload',
    async () => {
      await goto('/app/work/change?view=results&candidate=' + candidate.id);
      await page.getByRole('button', { name: /checkout.md/ }).click();
      let dialog = page.getByRole('dialog');
      await dialog.getByText('The original complete browser document.', { exact: true }).waitFor();
      await page.screenshot({ path: join(artifacts, '04-original-document.png'), fullPage: true });
      await dialog.getByRole('button', { name: '关闭', exact: true }).last().click();
      await page.getByRole('button', { name: '提出修改', exact: true }).click();
      dialog = page.getByRole('dialog');
      await dialog.getByLabel('问题', { exact: true }).fill('Focus indicator is missing');
      await dialog
        .getByLabel('实际情况', { exact: true })
        .fill('The focused checkout button has no visible outline.');
      await dialog
        .getByLabel('期望结果', { exact: true })
        .fill('Keyboard focus is visible throughout checkout.');
      await dialog.getByRole('button', { name: '提交修改建议', exact: true }).click();
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      await goto('/app/work/change?view=feedback');
      await page
        .getByText('The focused checkout button has no visible outline.', { exact: false })
        .waitFor();
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByText('Focus indicator is missing', { exact: true }).waitFor();
      await page.screenshot({ path: join(artifacts, '05-feedback.png'), fullPage: true });
    },
  );

  await step(
    'new native session is created once and an unknown turn is reconciled without resubmission',
    async () => {
      await goto('/app/work/change');
      await page
        .getByLabel('本次工作要求', { exact: true })
        .fill('Inspect checkout keyboard behavior in this synthetic fixture.');
      await page.getByRole('button', { name: '继续工作', exact: true }).click();
      await page.getByText('执行结果待核对', { exact: true }).waitFor({ timeout: 20000 });
      assert.equal(turnStarts, 1);
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByText('执行结果待核对', { exact: true }).waitFor();
      assert.equal(turnStarts, 1);
      await page.screenshot({ path: join(artifacts, '06-unknown-turn.png'), fullPage: true });
      await page.getByRole('button', { name: '核对执行结果', exact: true }).click();
      await page.getByText('本次工作结束', { exact: true }).waitFor();
      assert.equal(turnStarts, 1);
      assert.equal(native.calls.filter((call) => call.method === 'thread/start').length, 1);
    },
  );

  await step(
    'native approval and questions need a user response, and stop sends one interrupt',
    async () => {
      mode = 'interactive';
      await page
        .getByLabel('本次工作要求', { exact: true })
        .fill('Continue the synthetic fixture with one manual decision.');
      await page.getByRole('button', { name: '继续工作', exact: true }).click();
      await wait(() => turnStarts === 2);
      await page.getByText('正在工作', { exact: true }).waitFor();
      native.request('browser-approval', 'item/commandExecution/requestApproval', {
        turnId: currentTurn,
        itemId: 'fixture-command',
        command: 'synthetic-no-op',
        cwd: root,
        reason: 'Synthetic single-request decision',
      });
      await page.getByRole('button', { name: '仅允许这一次', exact: true }).waitFor();
      assert.equal(
        native.calls.filter((call) => call.id === 'browser-approval' && call.result).length,
        0,
      );
      await page.getByRole('button', { name: '拒绝', exact: true }).click();
      await wait(() =>
        native.calls.some(
          (call) => call.id === 'browser-approval' && call.result?.decision === 'decline',
        ),
      );
      native.request('browser-question', 'item/tool/requestUserInput', {
        turnId: currentTurn,
        itemId: 'fixture-question',
        questions: [
          {
            id: 'variant',
            header: 'Scope',
            question: 'Which checkout variant should be reviewed?',
            isOther: false,
            isSecret: false,
            options: [{ label: 'Keyboard flow', description: 'Review keyboard access' }],
          },
        ],
      });
      await page.getByRole('button', { name: '提交回答', exact: true }).waitFor();
      await page.getByRole('radio').check();
      await page.getByRole('button', { name: '提交回答', exact: true }).click();
      await wait(() =>
        native.calls.some(
          (call) =>
            call.id === 'browser-question' &&
            call.result?.answers?.variant?.answers?.[0] === 'Keyboard flow',
        ),
      );
      await page.getByRole('button', { name: '停止工作', exact: true }).click();
      await page.getByText('本次工作已停止', { exact: true }).waitFor();
      assert.equal(native.calls.filter((call) => call.method === 'turn/interrupt').length, 1);
      await page.screenshot({ path: join(artifacts, '07-user-decisions.png'), fullPage: true });
    },
  );

  await step(
    'connection settings show the synthetic host and recheck it without launching a new host',
    async () => {
      await goto('/app/settings/connection');
      await page.getByRole('heading', { name: '本地 Codex 连接', exact: true }).waitFor();
      await page.getByText('已连接，登录状态待核对', { exact: true }).waitFor();
      await page.getByRole('button', { name: '重新核对连接', exact: true }).click();
      await page.getByText('本地 Codex 已连接', { exact: true }).waitFor();
      assert.equal(turnStarts, 2);
      await page.screenshot({ path: join(artifacts, '08-connection.png'), fullPage: true });
    },
  );
  await step('all product routes remain free of browser runtime exceptions', async () =>
    assert.deepEqual(errors, []),
  );
  if (steps.every((item) => item.passed)) {
    await step(
      'empty workspace connects its first code source and creates a saved requirement',
      async () => {
        const firstRoot = await realpath(await mkdtemp(join(tmpdir(), 'clinx-product-first-use-')));
        const firstContext = await browser.newContext({
          viewport: { width: 1440, height: 1000 },
          locale: 'zh-CN',
        });
        const previousPage = page;
        let firstReview;
        try {
          await put(
            join(firstRoot, 'src/input.js'),
            'export const checkout = "original first-use code";\n',
          );
          firstReview = await startReview(firstRoot, undefined, {
            allowWorkspaceSetup: true,
            allowSourceRegistration: true,
            allowTaskWrites: true,
          });
          page = await firstContext.newPage();
          page.setDefaultTimeout(12000);
          page.on('pageerror', (error) => errors.push(error.message));
          await page.goto(firstReview.origin + '/app/' + new URL(firstReview.url).hash, {
            waitUntil: 'networkidle',
          });
          await page.getByRole('button', { name: '连接工程', exact: true }).click();
          let dialog = page.getByRole('dialog');
          await dialog.getByLabel('工程名称', { exact: true }).fill('订单 商城');
          await dialog.getByLabel('本机代码位置', { exact: true }).fill('.');
          await dialog.getByLabel('使用范围', { exact: true }).fill('src');
          await dialog.getByRole('button', { name: '查看目录内容', exact: true }).click();
          await dialog.getByRole('checkbox', { name: 'src', exact: true }).waitFor();
          await dialog.getByRole('button', { name: '接入工程', exact: true }).click();
          await page.getByRole('heading', { name: '已连接工程', exact: true }).waitFor();
          const connected = JSON.parse(
            await readFile(join(firstRoot, 'clinx.config.json'), 'utf8'),
          );
          assert.equal(connected.sources.length, 1);
          assert.equal(connected.sources[0].id, 'main');
          assert.equal(connected.sources[0].name, '订单 商城');
          assert.equal(connected.displayName, '订单 商城');
          assert.match(connected.name, /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/);
          assert.equal(connected.sources[0].path, '.');
          assert.deepEqual(connected.sources[0].inputs, ['src']);
          assert.equal(
            await readFile(join(firstRoot, 'src/input.js'), 'utf8'),
            'export const checkout = "original first-use code";\n',
          );
          await page.screenshot({
            path: join(artifacts, '09-first-use-source.png'),
            fullPage: true,
          });
          await page.goto(firstReview.origin + '/app/work', { waitUntil: 'networkidle' });
          await page.getByRole('button', { name: '新建需求', exact: true }).first().click();
          dialog = page.getByRole('dialog');
          await dialog
            .getByLabel('需求名称', { exact: true })
            .fill('First-use checkout improvement');
          await dialog
            .getByLabel('目标与材料', { exact: true })
            .fill('Preserve the original code and document the first delivery goal.');
          await dialog.getByRole('button', { name: '创建需求', exact: true }).click();
          await page
            .getByRole('heading', { name: 'First-use checkout improvement', exact: true })
            .waitFor();
          const firstTask = new URL(page.url()).pathname.split('/').at(-1);
          const saved = JSON.parse(
            await readFile(join(firstRoot, 'clinx/tasks', firstTask, 'contract.json'), 'utf8'),
          );
          assert.equal(saved.title, 'First-use checkout improvement');
          assert.ok(
            JSON.stringify(saved).includes(
              'Preserve the original code and document the first delivery goal.',
            ),
          );
          await page.reload({ waitUntil: 'networkidle' });
          await page
            .getByRole('heading', { name: 'First-use checkout improvement', exact: true })
            .waitFor();
          assert.deepEqual(errors, []);
          assert.equal(turnStarts, 2);
          await page.screenshot({ path: join(artifacts, '10-first-use-work.png'), fullPage: true });
        } catch (error) {
          error.browserVisibleText = (await page.locator('body').innerText()).slice(0, 8000);
          await page
            .screenshot({ path: join(artifacts, 'failure-first-use.png'), fullPage: true })
            .catch(() => {});
          throw error;
        } finally {
          page = previousPage;
          await firstContext.close();
          if (firstReview) await firstReview.stop();
          await rm(firstRoot, { recursive: true, force: true });
        }
      },
    );
  }
} catch (error) {
  steps.push({ name: 'browser fixture setup', passed: false, error: error.stack });
} finally {
  if (browser) await browser.close();
  if (review) await review.stop();
  for (const cleanup of cleanups.reverse()) await cleanup();
  await rm(root, { recursive: true, force: true });
  const report = {
    scope:
      'Temporary original fixtures with a synthetic native host; no real model or external project command executed',
    passed: steps.every((step) => step.passed),
    steps,
    browserErrors: errors,
    nativeTurnStarts: turnStarts,
    reportPath,
    artifacts,
  };
  await writeFile(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) process.exitCode = 1;
}
