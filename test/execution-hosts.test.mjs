import { test } from 'node:test';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { serve } from '../dist/server.js';
import { deliveryCommand } from '../dist/delivery/commands.js';
import { previewDelivery } from '../dist/delivery/plan.js';
import { runDelivery } from '../dist/delivery/run.js';
import { bytesHash } from '../dist/identity.js';
import { deliveryStatus } from '../dist/delivery/journal.js';
import { initPersonal } from '../dist/storage/access.js';
import { LocalDatabase } from '../dist/storage/database.js';
import { Workspace } from '../dist/task.js';
import { goal, open, request as workCommand, target } from './helpers.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join, dirname, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import {
  previewExecution,
  execute,
  answerExecution,
  inspectOriginalTurn,
  inspectRetainedTurn,
  executionStatus,
} from '../dist/execution/index.js';

// Optional native integrations. A disposable home and loopback, deterministic model protocol
// make it possible to test the installed host, delivery and scope without any real accounts.
const fixtureCommand = 'printf registration > confirmation.txt';
const editPage = `printf '%s' '<h1>New</h1><p>Stable</p>' > index.html`;
const repairHeading = `printf '%s' '<h1 lang="en">New</h1><p>Stable</p>' > index.html`;
const firstGoal = '把首页标题改成 New，保留页脚 Stable。';
const editFirst = editPage.replaceAll('<p>', '<footer>').replaceAll('</p>', '</footer>');
const partialEdit = `printf '%s' '<h1>Pending</h1><p>Stable</p>' > index.html`;
function responses(body, call, command, again = false) {
  const choose = body.tools.find((tool) => ['exec_command', 'shell_command'].includes(tool.name));
  const item =
    (call === 1 || (again && (call === 3 || call === 5))) && choose
      ? {
          type: 'function_call',
          id: 'fc_' + call,
          call_id: 'call_' + call,
          name: choose.name,
          arguments: JSON.stringify(
            choose.name === 'exec_command' ? { cmd: command } : { command },
          ),
          status: 'completed',
        }
      : {
          type: 'message',
          id: 'msg_' + call,
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: 'Fixture finished', annotations: [] }],
        };
  const response = {
    id: 'resp_' + call,
    object: 'response',
    created_at: Math.trunc(Date.now() / 1000),
    model: body.model,
  };
  return [
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: { ...item, status: 'in_progress' },
    },
    { type: 'response.output_item.done', output_index: 0, item },
    {
      type: 'response.completed',
      response: {
        ...response,
        status: 'completed',
        output: [item],
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
      },
    },
  ]
    .map(
      (event, sequence_number) =>
        'event: ' +
        event.type +
        '\ndata: ' +
        JSON.stringify({ ...event, sequence_number }) +
        '\n\n',
    )
    .join('');
}
function messages(body) {
  const start = {
    type: 'message_start',
    message: {
      id: 'msg_fixture',
      type: 'message',
      role: 'assistant',
      model: body.model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 2, output_tokens: 0 },
    },
  };
  const block = { type: 'text', text: 'Fixture finished' };
  if (!body.stream)
    return JSON.stringify({ ...start.message, content: [block], stop_reason: 'end_turn' });
  return [
    start,
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: block.text } },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 3 },
    },
    { type: 'message_stop' },
  ]
    .map((event) => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n')
    .join('');
}
const linkedCommand = 'cp north.json ../lists/data.json';
for (const mode of [
  'codex',
  'claude',
  'workbench',
  'continuation',
  'first',
  'linked',
  'claude-linked',
]) {
  const linked = mode === 'linked';
  const again = mode === 'continuation';
  const starting = mode === 'first';
  const integrated = mode === 'workbench' || again || starting;
  if ((integrated || linked) && !process.env.CLINX_TEST_DELIVERY_BROWSER) continue;
  const host = integrated || linked ? 'codex' : mode === 'claude-linked' ? 'claude' : mode;
  const binary = process.env['CLINX_TEST_' + host.toUpperCase()];
  if (!binary) continue;
  test(
    linked
      ? 'real Codex changes a linked source and Chromium verifies the two actual components'
      : mode === 'claude-linked'
        ? 'real Claude accepts an explicit additional directory for an isolated native turn'
        : again
          ? 'restart without execution rights, explicitly inspect and continue the same real Codex conversation after a failed browser check and selected feedback'
          : starting
            ? 'first home delivery reaches a real Codex decision and a separate experience and review'
            : integrated
              ? 'workbench answers one exact real Codex question, survives reload and verifies the changed page'
              : 'real ' + host + ' executable with isolated, deterministic model protocol',
    async (t) => {
      assert(isAbsolute(binary));
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'clinx-private-native-')));
      const cwd = join(root, 'project'),
        home = join(root, 'home'),
        scope = join(root, 'state');
      mkdirSync(cwd);
      mkdirSync(home);
      let calls = 0;
      let forwarded = false;
      let feedbackSent = false;
      let firstInput;
      const server = createServer(async (req, res) => {
        try {
          const parts = [];
          for await (const part of req) parts.push(part);
          const body = JSON.parse(Buffer.concat(parts));
          if (++calls > (again ? 6 : 5)) {
            res.writeHead(400);
            res.end();
            return;
          }
          if (starting && calls === 1) {
            const input = body.input.filter((m) => m.role === 'user').at(-1)?.content ?? [];
            firstInput = input
              .map((i) => {
                try {
                  return JSON.parse(i.text);
                } catch {
                  return null;
                }
              })
              .find((i) => i?.goal);
          }
          if (again && calls === 3) {
            // The consumer failed after the first host turn ended. The second
            // turn can repair it only if the host really receives the diagnosis.
            const inputs = body.input.filter((m) => m.role === 'user').at(-1)?.content ?? [];
            forwarded = inputs.some((item) => {
              try {
                const { continuation } = JSON.parse(item.text);
                assert.deepEqual(continuation.remainder.failed, ['web-local/web-result']);
                assert.deepEqual(continuation.remainder.preserve, ['web-local/web-guard']);
                return true;
              } catch {
                return false;
              }
            });
          }
          if (again && calls === 5) {
            const inputs = body.input.filter((m) => m.role === 'user').at(-1)?.content ?? [];
            feedbackSent =
              !JSON.stringify(body.input).includes('UNSELECTED') &&
              inputs.some((item) => {
                try {
                  const { continuation, followUp } = JSON.parse(item.text);
                  return (
                    !!continuation.priorTurn &&
                    followUp.length === 1 &&
                    followUp[0].check === 'web-result' &&
                    followUp[0].after === 'Missing language attribute'
                  );
                } catch {
                  return false;
                }
              });
          }
          res.writeHead(200, {
            'Content-Type': body.stream ? 'text/event-stream' : 'application/json',
          });
          res.end(
            host === 'codex'
              ? responses(
                  body,
                  calls,
                  linked
                    ? linkedCommand
                    : starting && firstInput?.goal.detail === firstGoal
                      ? editFirst
                      : feedbackSent
                        ? repairHeading
                        : again && !forwarded
                          ? partialEdit
                          : integrated
                            ? editPage
                            : fixtureCommand,
                  again,
                )
              : messages(body),
          );
        } catch {
          res.writeHead(400);
          res.end();
        }
      });
      t.after(() => {
        server.closeAllConnections();
        server.close();
        rmSync(root, { recursive: true, force: true });
      });
      await new Promise((resolve, reject) =>
        server.once('error', reject).listen(0, '127.0.0.1', resolve),
      );
      const url = 'http://127.0.0.1:' + server.address().port;
      writeFileSync(
        join(home, 'config.toml'),
        [
          'model = "gpt-5.4"',
          'model_provider = "fixture"',
          'check_for_update_on_startup = false',
          '[analytics]',
          'enabled = false',
          '[model_providers.fixture]',
          'name = "Local fixture"',
          'base_url = "' + url + '/v1"',
          'wire_api = "responses"',
          'requires_openai_auth = false',
          'request_max_retries = 0',
        ].join('\n'),
      );
      const env = {
        HOME: home,
        CODEX_HOME: home,
        CLAUDE_CONFIG_DIR: home,
        USER: 'fixture',
        SHELL: '/bin/sh',
        TERM: 'dumb',
        PATH: dirname(process.execPath) + ':/usr/bin:/bin',
        TMPDIR: home,
        NO_PROXY: '127.0.0.1,localhost',
        HTTP_PROXY: 'http://127.0.0.1:1',
        HTTPS_PROXY: 'http://127.0.0.1:1',
        ANTHROPIC_API_KEY: 'synthetic-local-only',
        ANTHROPIC_BASE_URL: url,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        CLAUDE_CODE_SIMPLE: '1',
        DISABLE_AUTOUPDATER: '1',
      };
      const executable = join(root, 'isolated');
      const quote = (x) => "'" + x.replaceAll("'", "'\\''") + "'";
      writeFileSync(
        executable,
        '#!/bin/sh\nexec /usr/bin/env -i ' +
          Object.entries(env)
            .map(([k, v]) => k + '=' + quote(v))
            .join(' ') +
          ' ' +
          quote(binary) +
          (host === 'claude' ? ' --bare' : '') +
          ' "$@"\n',
        { mode: 0o700 },
      );
      if (linked) {
        await linkedNative({ root, cwd, scope, executable });
        assert.equal(calls, 2);
        return;
      }
      if (mode === 'claude-linked') {
        mkdirSync(scope, { mode: 0o700 });
        mkdirSync(join(root, 'lists'));
      }
      if (integrated) {
        await nativeWeb({ root, cwd, scope, executable, again, starting, count: () => calls });
        if (starting) {
          assert.equal(firstInput.goal.detail, firstGoal);
          assert.deepEqual(firstInput.writable, ['index.html']);
          assert(
            firstInput.goal.checks.some(
              (c) =>
                c.method === 'review' &&
                c.category === 'protect' &&
                c.when.includes('页脚') &&
                c.expect.includes('Stable'),
            ),
          );
          assert(
            firstInput.goal.checks.some(
              (c) => c.method === 'automated' && c.id === 'web-result' && c.expect === 'New',
            ),
          );
        }
        assert.equal(calls, again ? 6 : 2);
        if (again) assert.equal(feedbackSent, true);
        if (again) assert.equal(forwarded, true);
        return;
      }
      const input = {
        id: 'turn',
        ...(mode === 'claude-linked' ? { additionalWriteRoots: [join(root, 'lists')] } : {}),
        targetRevision: '1',
        cwd,
        host,
        executable,
        prompt:
          host === 'codex' ? 'Write the requested local confirmation file.' : 'Answer briefly.',
        timeoutMs: 24000,
        maxOutputBytes: 1048576,
      };
      const { digest } = previewExecution(scope, 'fixture', input);
      let approved = false;
      const result = await execute(scope, 'fixture', input, digest, {
        onProgress(r) {
          if (
            r.question &&
            !r.question.decision &&
            r.question.kind === 'item/commandExecution/requestApproval' &&
            JSON.parse(r.question.detail).command.includes(fixtureCommand) &&
            JSON.parse(r.question.detail).cwd === cwd
          ) {
            answerExecution(scope, 'fixture', input.id, digest, r.question.digest, 'allow');
            approved = true;
          }
        },
      });
      assert.equal(
        result.state,
        'completed',
        JSON.stringify({ ...result, stderr: result.stderr.slice(-1000), calls }),
      );
      assert(result.session);
      assert.match(result.stdout, /Fixture finished/);
      if (host === 'codex') {
        assert(approved);
        assert(result.question.claimed);
        assert(result.turn);
        assert.equal(readFileSync(join(cwd, 'confirmation.txt'), 'utf8'), 'registration');
        const count = calls;
        const queried = await inspectOriginalTurn(scope, 'fixture', input, digest);
        assert.equal(queried.hostState, 'completed', JSON.stringify(queried));
        const ref = {
          workId: 'fixture',
          id: input.id,
          revision: '1',
          digest,
          session: result.session,
          turn: result.turn,
          cwd,
          executable,
          timeoutMs: input.timeoutMs,
          maxOutputBytes: input.maxOutputBytes,
        };
        const saved = executionStatus(scope, 'fixture', input.id);
        const retained = await inspectRetainedTurn(scope, ref);
        assert.deepEqual(retained, queried);
        assert(retained.idle && retained.latest);
        assert.deepEqual(executionStatus(scope, 'fixture', input.id), saved);
        assert.equal(calls, count);
        const follow = {
          ...input,
          id: 'follow',
          prompt: 'Answer briefly.',
          session: result.session,
          priorTurn: result.turn,
        };
        const permit = previewExecution(scope, 'fixture', follow).digest;
        const more = await execute(scope, 'fixture', follow, permit);
        assert.equal(more.state, 'completed', more.reason);
        assert.equal(more.session, result.session);
        assert(more.turn && more.turn !== result.turn);
        const earlier = await inspectRetainedTurn(scope, ref);
        assert.equal(earlier.hostState, 'completed');
        assert(earlier.idle && !earlier.latest);
        const latest = await inspectRetainedTurn(scope, {
          ...ref,
          id: follow.id,
          digest: permit,
          turn: more.turn,
        });
        assert(latest.idle && latest.latest);
        // A natively advanced thread cannot authorize a different turn from
        // an older reviewed position, even under a fresh local operation ID.
        const stale = { ...follow, id: 'stale' };
        const refused = await execute(
          scope,
          'fixture',
          stale,
          previewExecution(scope, 'fixture', stale).digest,
        );
        assert.notEqual(refused.state, 'completed');
        assert.equal(refused.turn, null);
        assert.equal(calls, count + 1);
        assert.deepEqual(executionStatus(scope, 'fixture', input.id), saved);
      }
    },
  );
}

async function nativeWeb({ root, cwd, scope, executable, again, starting, count }) {
  const file = join(cwd, 'index.html'),
    profile = join(root, 'project.json');
  const original = starting ? '<h1>Old</h1><footer>Stable</footer>' : '<h1>Old</h1><p>Stable</p>';
  writeFileSync(file, original);
  writeFileSync(join(cwd, 'settings.json'), '{}');
  const controller = new LocalDatabase(scope);
  const consumer = createServer((_, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(readFileSync(file));
  });
  let app, browser;
  try {
    consumer.listen(0, '127.0.0.1');
    await once(consumer, 'listening');
    await initPersonal(controller, 'local');
    const api = new Workspace(controller, 'local', { mode: 'personal' });
    const chrome = process.env.CLINX_TEST_DELIVERY_BROWSER;
    const descriptor = await deliveryCommand(
      [
        'web-profile',
        '--root',
        cwd,
        '--page',
        'index.html',
        '--write',
        'index.html',
        '--base',
        'http://127.0.0.1:' + consumer.address().port,
        '--selector',
        'h1',
        '--expect',
        'New',
        '--protect',
        starting ? 'footer' : 'p',
        '--keep',
        'Stable',
        '--config',
        'settings.json',
        '--host',
        'codex',
        '--executable',
        executable,
        '--browser',
        chrome,
      ],
      api,
      scope,
    );
    descriptor.plan.host.timeoutMs = 24000;
    writeFileSync(profile, JSON.stringify(descriptor), { mode: 0o600 });
    if (!starting)
      await open(api, {
        ...goal,
        title: 'Change the heading',
        detail: 'Replace Old with New and preserve Stable.',
        checks: descriptor.checks,
        combinations: descriptor.combinations,
      });
    app = await serve({
      db: controller,
      project: 'local',
      team: false,
      roots: [cwd],
      delivery: { scope, profile },
    });
    browser = await chromium.launch({ executablePath: chrome, headless: true });
    let page = await browser.newPage({ viewport: { width: 390, height: 850 } });
    page.setDefaultTimeout(28500);
    const button = (name) => page.getByRole('button', { name, exact: true });
    await page.goto(app.url);
    await page.getByLabel('你希望用户能做什么？').waitFor();
    if (starting) await page.getByLabel('你希望用户能做什么？').fill(firstGoal);
    else
      await page.evaluate(() => {
        location.hash = 'work/w';
      });
    await button('核对本机交付').click();
    const submission = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/delivery/' + (starting ? 'begin' : 'run'),
    );
    if (starting) {
      await button('保存并授权本次交付').waitFor();
      assert.equal(count(), 0);
      assert.equal((await api.list({})).items.length, 0);
    }
    await button(starting ? '保存并授权本次交付' : '授权本次交付').click();
    const created = await (await submission).json();
    const { request } = starting ? created.delivery : created;
    assert(request);
    await button('核对并允许').waitFor();
    await page.reload();
    await button('核对并允许').click();
    const row = await deliveryStatus(api, scope, request);
    const op = row.observations.at(-1);
    const question = op.execution.question;
    assert.equal(question.decision, null);
    assert.equal(question.kind, 'item/commandExecution/requestApproval');
    const cmd = JSON.parse(question.detail);
    assert.equal(cmd.cwd, cwd);
    assert(cmd.command.includes(starting ? editFirst : again ? partialEdit : editPage));
    assert((await page.locator('dialog[open]').innerText()).includes('index.html'));
    assert.equal(readFileSync(file, 'utf8'), original);
    const wrong = await fetch(app.origin + '/api/delivery/answer', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + new URLSearchParams(new URL(app.url).hash.slice(1)).get('key'),
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        work: row.work,
        request,
        approval: row.approval,
        action: op.id,
        question: '0'.repeat(64),
        decision: 'allow',
      }),
    });
    assert.equal(wrong.status, 409);
    assert.equal(
      (await deliveryStatus(api, scope, request)).observations.at(-1).execution.question.decision,
      null,
    );
    const saving = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/delivery/answer',
    );
    await button('允许这一次').click();
    assert.equal((await saving).status(), 200);
    if (starting) {
      await page.locator('[data-delivery-state="blocked"]').waitFor();
      const job = await deliveryStatus(api, scope, request);
      assert.equal(job.reason, 'REVIEW');
      assert.equal(job.openRequest, created.requestId);
      assert.equal(job.observations[0].execution.question.claimed, true);
      const key = job.work;
      const awaiting = await api.result(key);
      assert.equal(awaiting.passing, 2);
      assert.equal(awaiting.required, 4);
      assert.equal(awaiting.ready, false);
      const view = await browser.newPage();
      const address = 'http://127.0.0.1:' + consumer.address().port;
      await view.goto(address);
      await view.reload();
      const observed = [
        await view.locator('h1').innerText(),
        await view.locator('footer').innerText(),
      ];
      assert.deepEqual(observed, ['New', 'Stable']);
      await view.close();
      await button('一起记录体验').click();
      const dialog = page.locator('dialog[open]');
      const entries = dialog.locator('[data-experience-check]');
      assert.equal(await entries.count(), 2);
      await dialog.getByLabel('操作来源').selectOption('agent');
      await dialog.getByLabel('在哪里体验的？').fill('Fresh Chromium tab after reload');
      for (const [i, value] of observed.entries()) {
        const entry = entries.nth(i);
        const result = entry.getByLabel('本项结果');
        assert.equal(await result.inputValue(), '');
        assert((await entry.innerText()).includes(value));
        await result.selectOption('pass');
        await entry
          .getByLabel('实际看到了什么？')
          .fill((i ? 'footer read ' : 'heading read ') + value);
      }
      if (process.env.CLINX_SCREENSHOTS)
        await page.screenshot({
          path: join(process.env.CLINX_SCREENSHOTS, 'first-experience.png'),
        });
      const manual = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/manual');
      await button('保存本组体验').click();
      const recorded = await manual;
      assert.equal(recorded.status(), 200);
      const payload = recorded.request().postDataJSON();
      assert.equal(payload.items.length, 2);
      assert(payload.items.every((i) => i.operator === 'agent' && i.loaded.length === 0));
      const ready = await api.result(key);
      assert.equal(ready.work.seq, awaiting.work.seq + 1);
      assert.equal(ready.ready, true);
      assert.equal(ready.accepted, false);
      assert.equal(ready.action, 'review');
      await page.getByText('已具备审阅条件，等待你的决定', { exact: true }).waitFor();
      if (process.env.CLINX_SCREENSHOTS)
        await page.screenshot({ path: join(process.env.CLINX_SCREENSHOTS, 'first-review.png') });
      console.log(
        JSON.stringify({
          journey: 'first-review',
          modelRequests: count(),
          host: job.observations[0].execution.state,
          observed,
          automatic: awaiting.passing,
          reviewedBy: payload.items[0].operator,
          experienceItems: payload.items.length,
          ready: ready.ready,
          accepted: ready.accepted,
        }),
      );
      return;
    }
    if (again) {
      await page.locator('[data-delivery-state="blocked"]').waitFor();
      const failed = await deliveryStatus(api, scope, request);
      assert.equal(failed.state, 'blocked');
      assert.equal(failed.reason, 'LIMIT');
      assert.equal(failed.current.accepted, false);
      const first = failed.observations[0].execution;
      assert.equal(first.state, 'completed');
      assert(first.session && first.turn);
      assert.equal(count(), 2);
      const previous = await api.result('w');
      assert.equal(previous.action, 'check-page');
      const capture = async (name) => {
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (process.env.CLINX_SCREENSHOTS)
          await page.screenshot({
            path: join(process.env.CLINX_SCREENSHOTS, 'original-turn-' + name + '.png'),
            fullPage: true,
          });
      };
      const restart = async (enabled) => {
        await page.close();
        await app.close();
        app = await serve({
          db: controller,
          project: 'local',
          team: false,
          roots: [cwd],
          personal: { state: scope, work: 'w' },
          ...(enabled ? { delivery: { scope, profile } } : {}),
        });
        page = await browser.newPage({ viewport: { width: 390, height: 850 } });
        page.setDefaultTimeout(23000);
        await page.goto(app.url, { waitUntil: 'networkidle' });
        assert.equal(page.url(), app.origin + '/#work/w');
      };
      const post = async (operation, data) =>
        (
          await fetch(app.origin + '/api/delivery/' + operation, {
            method: 'POST',
            headers: {
              authorization:
                'Bearer ' + new URLSearchParams(new URL(app.url).hash.slice(1)).get('key'),
              'content-type': 'application/json',
            },
            body: JSON.stringify(data),
          })
        ).status;
      const source = { request, action: failed.actions[0].id, turn: first.turn };
      const resume = { work: 'w', expected: previous.work.seq, continueFrom: source };
      const firstCount = count();
      await restart(false);
      assert.equal(await post('inspect', source), 404);
      await button('重读交付记录').waitFor();
      assert.equal(await button('授权本次交付').count(), 0);
      assert.equal(await button('查询原 Codex 回合').count(), 0);
      assert(!(await page.locator('main').textContent()).includes(first.session));
      assert((await page.locator('main').innerText()).includes('核对页面实际显示与预期'));
      assert((await page.locator('main').innerText()).includes('找到的元素数量符合预期'));
      assert(!JSON.stringify(previous.cells).includes('Pending'));
      await capture('local');
      {
        const view = await browser.newPage({ viewport: { width: 390, height: 160 } });
        try {
          await view.goto('http://127.0.0.1:' + consumer.address().port);
          assert.equal(await view.locator('h1').innerText(), 'Pending');
          if (process.env.CLINX_SCREENSHOTS)
            await view.screenshot({
              path: join(process.env.CLINX_SCREENSHOTS, 'observed-wrong.png'),
            });
        } finally {
          await view.close();
        }
      }
      assert.deepEqual(await api.result('w'), previous);
      await restart(true);
      assert.equal(await post('preview', resume), 409);
      const readStatus = async () =>
        (
          await fetch(app.origin + '/api/delivery/status?work=w', {
            headers: {
              authorization:
                'Bearer ' + new URLSearchParams(new URL(app.url).hash.slice(1)).get('key'),
            },
          })
        ).json();
      const ticket = (await readStatus()).inspect;
      assert.equal(ticket.turn, first.turn);
      assert.equal(await post('inspect', { ...ticket, turn: 'different' }), 409);
      assert.equal(await post('inspect', { ...ticket, executable: file }), 409);
      assert.equal(
        await post('answer', {
          work: 'w',
          request,
          approval: row.approval,
          action: op.id,
          question: question.digest,
          decision: 'allow',
        }),
        409,
      );
      await button('查询原 Codex 回合').click();
      assert((await page.locator('dialog[open]').innerText()).includes(first.turn));
      assert.equal(count(), 2);
      const response = (operation) =>
        page.waitForResponse((r) => new URL(r.url()).pathname === '/api/delivery/' + operation);
      const inspected = response('inspect');
      await button('确认查询').click();
      const reply = await inspected;
      const answer = await reply.json();
      assert.equal(await post('inspect', reply.request().postDataJSON()), 409);
      assert.equal(answer.hostState, 'completed', JSON.stringify(answer));
      assert.equal(answer.session, first.session);
      assert.equal(answer.turn, first.turn);
      assert.equal(answer.canContinue, true);
      await button('用原会话核对新计划').waitFor();
      await capture('checked');
      assert.deepEqual(await api.result('w'), previous);
      assert.equal(
        await post('preview', { ...resume, continueFrom: { ...source, turn: 'different' } }),
        409,
      );
      const partial = readFileSync(file, 'utf8');
      writeFileSync(file, original);
      assert.equal(await post('preview', resume), 409);
      writeFileSync(file, partial);
      const plan = response('preview');
      await button('用原会话核对新计划').click();
      const reviewed = await (await plan).json();
      assert.equal(reviewed.preview?.plan?.host?.session, first.session);
      assert.equal(reviewed.preview.plan.host.priorTurn, first.turn);
      const remainder = reviewed.preview.prompt.continuation.remainder;
      assert.deepEqual(remainder, {
        candidate: previous.work.candidate,
        failed: ['web-local/web-result'],
        preserve: ['web-local/web-guard'],
      });
      await page.locator('dialog[open]').getByText('需要保持通过').waitFor();
      assert.match(await page.locator('dialog[open]').innerText(), /查看 p，预期 Stable/);
      await capture('plan');
      const lookupCalls = count() - firstCount;
      assert((await page.locator('dialog[open]').innerText()).includes(first.turn));
      assert.equal(count(), 2);
      const secondRun = response('run');
      await button('授权本次交付').click();
      const result = await (await secondRun).json();
      assert.equal(result.request, reviewed.request);
      assert.notEqual(result.request, request);
      await button('核对并允许').click();
      assert.equal(readFileSync(file, 'utf8'), '<h1>Pending</h1><p>Stable</p>');
      await button('允许这一次').click();
      await page.locator('[data-delivery-state="ready-for-review"]').waitFor();
      const finished = await deliveryStatus(api, scope, result.request);
      assert.equal(finished.resumes.request, request);
      assert.equal(finished.resumes.action, failed.actions[0].id);
      assert.equal(finished.observations[0].execution.session, first.session);
      assert.notEqual(finished.observations[0].execution.turn, first.turn);
      assert.equal(finished.current.ready, true);
      assert.equal(finished.current.accepted, false);
      assert.equal((await deliveryStatus(api, scope, request)).stillCurrent, false);
      assert.equal(readFileSync(file, 'utf8'), '<h1>New</h1><p>Stable</p>');
      assert.equal(await post('preview', resume), 409);
      await capture('verified');
      const inspectHeading = async (name) => {
        const view = await browser.newPage({ viewport: { width: 390, height: 160 } });
        try {
          await view.goto('http://127.0.0.1:' + consumer.address().port);
          assert.equal(await view.locator('p').innerText(), 'Stable');
          if (process.env.CLINX_SCREENSHOTS)
            await view.screenshot({
              path: join(process.env.CLINX_SCREENSHOTS, 'observed-' + name + '.png'),
            });
          return {
            text: await view.locator('h1').innerText(),
            lang: await view.locator('h1').getAttribute('lang'),
          };
        } finally {
          await view.close();
        }
      };
      const beforeReport = await inspectHeading('before-feedback');
      assert.deepEqual(beforeReport, { text: 'New', lang: null });
      console.log(
        JSON.stringify({
          journey: 'continued-delivery',
          first: {
            host: first.state,
            delivery: failed.state,
            reason: failed.reason,
            checks: failed.rounds.at(-1).checks.map((c) => [c.check, c.state]),
          },
          read: {
            host: answer.hostState,
            modelCalls: lookupCalls,
            latest: answer.latest,
            idle: answer.idle,
          },
          next: {
            changedRequest: result.request !== request,
            sameSession: finished.observations[0].execution.session === first.session,
            changedTurn: finished.observations[0].execution.turn !== first.turn,
            checks: finished.rounds.at(-1).checks.map((c) => [c.check, c.state]),
            ready: finished.current.ready,
            accepted: finished.current.accepted,
          },
          modelCalls: count(),
        }),
      );
      // Both original assertions pass. A reporter checks a property that was
      // never in those assertions. Only the selected report may reach the host.
      for (const check of ['web-result', 'web-guard']) {
        const issue = {
          check,
          combination: 'web-local',
          description:
            check === 'web-result' ? 'Heading language missing' : 'UNSELECTED description',
          reproduction: {
            before: 'The heading is visible',
            steps: ['Inspect the language attribute on the heading'],
            after:
              check === 'web-result' ? 'Missing language attribute' : 'UNSELECTED reproduction',
          },
        };
        await api.apply(
          workCommand('feedback', { ...target((await api.result('w')).work), issue }),
        );
      }
      const reported = await api.result('w');
      const selected = reported.issues.find((q) => q.check === 'web-result');
      assert.equal(selected.retest.state, 'waiting');
      assert.equal(reported.ready, true);
      await restart(true);
      await button('查询原 Codex 回合').click();
      const reading = response('inspect');
      await button('确认查询').click();
      const turn = await (await reading).json();
      assert.equal(turn.continuationKind, 'feedback', JSON.stringify(turn));
      assert.equal(turn.turn, finished.observations[0].execution.turn);
      assert.equal(count(), 4);
      const continued = {
        work: 'w',
        expected: reported.work.seq,
        continueFrom: { request: result.request, action: turn.action, turn: turn.turn },
      };
      assert.equal(await post('preview', continued), 409);
      await button('用原会话核对反馈').click();
      const choose = page.locator('dialog[open] input[data-follow-up]');
      assert.equal(await choose.count(), 2);
      assert.equal(await choose.evaluateAll((boxes) => boxes.some((b) => b.checked)), false);
      await page.locator('dialog[open] input[value="' + selected.id + '"]').check();
      const proposed = response('preview');
      await button('核对修复计划').click();
      const repair = await (await proposed).json();
      assert.equal(repair.preview?.plan.host.priorTurn, turn.turn);
      assert.equal(repair.preview.prompt.followUp[0].issueId, selected.id);
      assert.equal(repair.preview.prompt.followUp[0].original.candidate, reported.work.candidate);
      assert(!JSON.stringify(repair.preview.prompt).includes('UNSELECTED'));
      assert.equal(count(), 4);
      await button('授权本次交付').waitFor();
      await capture('feedback-plan');
      const submitting = response('run');
      await button('授权本次交付').click();
      const third = await (await submitting).json();
      assert.equal(third.request, repair.request);
      await button('核对并允许').click();
      await button('允许这一次').click();
      await page.locator('[data-delivery-state="blocked"]').waitFor();
      const repaired = await deliveryStatus(api, scope, third.request);
      assert.equal(repaired.reason, 'FEEDBACK');
      assert.equal(repaired.followUp.length, 1);
      assert.equal(repaired.resumes.request, result.request);
      assert.equal(repaired.observations[0].execution.session, first.session);
      assert.notEqual(repaired.observations[0].execution.turn, turn.turn);
      const awaiting = await api.result('w');
      const targetIssue = awaiting.issues.find((q) => q.id === selected.id);
      assert.equal(targetIssue.retest.state, 'ready');
      assert.equal(targetIssue.resolved, null);
      assert.equal(awaiting.accepted, false);
      assert.notEqual(awaiting.work.candidate, reported.work.candidate);
      await capture('feedback-review');
      const afterReport = await inspectHeading('after-feedback');
      assert.deepEqual(afterReport, { text: 'New', lang: 'en' });
      const { event, finding } = targetIssue.retest;
      await api.apply(
        workCommand('close', {
          ...target(awaiting.work),
          issueId: selected.id,
          evidence: awaiting.evidence,
          confirmed: { event, finding },
          reason: 'Rechecked the language of the visible heading in a new browser page',
        }),
      );
      const checked = await api.result('w');
      assert(checked.issues.find((q) => q.id === selected.id).resolved);
      assert.equal(checked.issues.filter((q) => !q.resolved).length, 1);
      assert.equal(checked.accepted, false);
      assert.equal(
        await post('preview', {
          ...continued,
          expected: checked.work.seq,
          followUp: repair.preview.plan.followUp,
        }),
        409,
      );
      console.log(
        JSON.stringify({
          journey: 'feedback-repair',
          offered: reported.issues.length,
          forwarded: repaired.followUp.length,
          prior: beforeReport,
          next: afterReport,
          sameSession: repaired.observations[0].execution.session === first.session,
          automaticClosure: awaiting.issues.filter((q) => q.resolved).length,
          openAfterConfirmation: checked.issues.filter((q) => !q.resolved).length,
          accepted: checked.accepted,
          modelCalls: count(),
        }),
      );
      return;
    }
    await page.locator('[data-delivery-state="ready-for-review"]').waitFor();
    const result = await deliveryStatus(api, scope, request);
    assert.equal(result.actions.filter((a) => a.kind === 'host').length, 1);
    assert.equal(result.actions[0].sequence, row.actions[0].sequence);
    assert.equal(row.actions[0].evidence, row.current.evidence);
    const receipt = result.observations[0].execution.question;
    assert.equal(receipt.digest, question.digest);
    assert(receipt.claimed);
    assert.equal(receipt.decision, 'allow');
    assert(result.current.ready);
    assert(!result.current.accepted);
    assert.equal(readFileSync(file, 'utf8'), '<h1>New</h1><p>Stable</p>');
  } finally {
    await browser?.close();
    await app?.close();
    await controller.close();
    consumer.closeAllConnections();
    consumer.close();
  }
}

async function linkedNative({ root, cwd, scope, executable }) {
  const linked = join(root, 'lists');
  mkdirSync(linked);
  writeFileSync(join(cwd, 'north.json'), JSON.stringify({ rows: ['North'], total: 2 }));
  const page = join(cwd, 'index.html'),
    data = join(linked, 'data.json');
  const original = `<button>Next</button><output></output><script>
 document.querySelector('button').onclick=async()=>{
 const payload=await (await fetch('/rows?city=north&page=2')).json();
 const out=document.querySelector('output');out.textContent=payload.rows.join(',');out.dataset.done='yes';
 }</script>`;
  writeFileSync(page, original);
  writeFileSync(data, JSON.stringify({ rows: ['South'], total: 2 }));
  writeFileSync(join(cwd, 'project.json'), '{}');
  writeFileSync(join(linked, 'project.json'), '{"component":"list"}');
  const controller = new LocalDatabase(scope);
  const consumer = createServer((req, res) => {
    if (req.url === '/')
      return res.writeHead(200, { 'Content-Type': 'text/html' }).end(readFileSync(page));
    if (!req.url.startsWith('/rows')) return res.writeHead(404).end();
    const bytes = readFileSync(data);
    res
      .writeHead(200, {
        'Content-Type': 'application/json',
        'X-Build': bytesHash(bytes),
        'X-Instance': 'lists',
      })
      .end(bytes);
  });
  try {
    consumer.listen(0, '127.0.0.1');
    await once(consumer, 'listening');
    await initPersonal(controller, 'local');
    const api = new Workspace(controller, 'local', { mode: 'personal' });
    await open(api, goal);
    const path = '/rows?city=north&page=2';
    const assertions = [
      { field: ['rows'], length: 1 },
      { field: ['rows', 0], is: 'North' },
      { field: ['total'], is: 2 },
    ];
    const plan = {
      root: cwd,
      work: 'w',
      links: [{ id: 'lists', root: linked }],
      writable: ['@lists/data.json'],
      host: {
        host: 'codex',
        executable,
        inputs: ['north.json'],
        writeLinks: ['lists'],
        timeoutMs: 24000,
        maxOutputBytes: 1048576,
      },
      browser: process.env.CLINX_TEST_DELIVERY_BROWSER,
      expiresAt: Date.now() + 120000,
      build: {
        label: 'Lists',
        summary: 'Verify the second page',
        configuration: 'project.json',
        components: [
          { id: 'page', source: ['index.html'], artifact: 'index.html', recipe: 'project.json' },
          {
            id: 'service',
            source: ['@lists/data.json'],
            artifact: '@lists/data.json',
            recipe: '@lists/project.json',
          },
        ],
      },
      probes: [
        {
          base: 'http://127.0.0.1:' + consumer.address().port,
          combination: 'local',
          timeoutMs: 6000,
          bindings: [
            { kind: 'asset', id: 'page', path: '/' },
            {
              kind: 'service',
              id: 'service',
              path: '/rows',
              header: 'X-Build',
              instance: 'X-Instance',
            },
          ],
          tests: [
            { kind: 'http', check: 'query', path, status: 200, assertions },
            {
              kind: 'browser',
              check: 'page',
              path: '/',
              steps: [
                { action: 'click', selector: 'button' },
                { action: 'wait', selector: 'output[data-done]' },
              ],
              expectedRequest: path,
              responseAssertions: assertions,
              assertions: [{ selector: 'output', values: ['North'] }],
            },
          ],
        },
      ],
    };
    const preview = await previewDelivery(api, scope, plan);
    assert.deepEqual(preview.prompt.links, plan.links);
    assert.equal(preview.prompt.root, cwd);
    const request = 'native-linked';
    let reserved = false;
    const running = runDelivery(api, scope, plan, request, preview.digest, undefined, {
      reserved: () => {
        reserved = true;
      },
    });
    let settled = false,
      answered = false;
    running.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    for (let i = 0; i < 320 && !settled && !answered; i++) {
      await new Promise((resolve) => setTimeout(resolve, 75));
      if (settled) break;
      if (!reserved) continue;
      const status = await deliveryStatus(api, scope, request);
      const op = status.observations.find((o) => o.execution);
      const q = op?.execution?.question;
      if (!q || q.decision) continue;
      const answer =
        q.kind === 'item/commandExecution/requestApproval' &&
        JSON.parse(q.detail).cwd === cwd &&
        JSON.parse(q.detail).command.includes(linkedCommand);
      answerExecution(
        scope,
        'w',
        op.id,
        status.actions.find((a) => a.id === op.id).approval,
        q.digest,
        answer ? 'allow' : 'deny',
      );
      answered = answer;
    }
    const completed = await running;
    assert.equal(completed.state, 'ready-for-review', JSON.stringify(completed));
    assert(answered);
    assert.deepEqual(completed.rounds[0].changed, ['@lists/data.json']);
    assert.equal(readFileSync(page, 'utf8'), original);
    const result = await api.result('w');
    assert.equal(result.accepted, false);
    assert.equal(result.ready, true);
    assert.equal(result.cells.find((c) => c.check === 'page').inspection.trace.response, 'matched');
  } finally {
    consumer.closeAllConnections();
    consumer.close();
    await controller.close();
  }
}
