import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const cli = fileURLToPath(new URL('../bin/clinx.mjs', import.meta.url));
const goal = '把海港站的名称改成东港站，保留原有班次。';
const source = 'stops.json';
const artifact = 'departures.json';
const scope = [source, artifact];
const initial = { station: '海港站', departures: 4, announcement: '下一站，海港站。', edits: 0 };
const expected = { ...initial, station: '东港站', edits: 1 };
const repaired = { ...expected, announcement: '下一站，东港站。', edits: 2 };
const description = '站点已更名，车内播报仍用旧名称。PRIVATE_TICKET';
const shared = {
  before: '班次服务中的站名已改成东港站。',
  steps: ['请求班次服务 /departures', '读取响应里的 announcement 字段'],
  after: '播报文案仍为“下一站，海港站。”',
};
const reported = { ...shared, before: shared.before + ' PRIVATE_ROUTE' };

async function responseDuring(page, operation, act) {
  const [response] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === '/api/' + operation),
    act(),
  ]);
  const body = await response.json();
  assert.ok(response.ok(), operation + ' ' + (body.message ?? response.status()));
  return body;
}

function prepare(root, base) {
  const write = (name, body) => writeFileSync(join(root, name), body, { mode: 0o600 });
  write('settings.json', '{}');
  write(source, JSON.stringify(initial));
  write(
    'rename.mjs',
    `import {readFileSync,writeFileSync} from 'node:fs';
let message = '';
for await (const bytes of process.stdin) message += bytes;
const {goal, writable, followUp} = JSON.parse(message);
if (goal.detail !== ${JSON.stringify(goal)} || writable.length !== 1 || writable[0] !== 'stops.json') throw Error('Expected the approved goal and source');
if (message.includes('PRIVATE_TICKET') || message.includes('PRIVATE_ROUTE')) throw Error('Unreviewed feedback disclosed to the host');
const stop = JSON.parse(readFileSync('stops.json'));
if (!stop.edits) {
  if (followUp?.length) throw Error('Unexpected issue on the first run');
  stop.station = '东港站';
} else {
  const [repair] = followUp ?? [];
  const reviewed = ${JSON.stringify(shared)};
  if (stop.edits !== 1 || followUp?.length !== 1 || repair?.combination !== 'site' ||
      repair.check !== 'announcement' || !repair.issueId || !repair.original?.candidate ||
      repair.original.revision !== 1 || repair.before !== reviewed.before ||
      repair.after !== reviewed.after || JSON.stringify(repair.steps) !== JSON.stringify(reviewed.steps)) {
    throw Error('Missing or altered reproduction');
  }
  stop.announcement = '下一站，' + stop.station + '。';
}
stop.edits++;
writeFileSync('stops.json', JSON.stringify(stop));
`,
  );
  write(
    'build.mjs',
    `import {copyFileSync} from 'node:fs';
copyFileSync('stops.json','departures.json');
`,
  );
  const program = (entry) => ({
    executable: process.execPath,
    args: [entry],
    inputs: [entry],
    timeoutMs: 20000,
  });
  const checks = [
    {
      id: 'station',
      subject: 'api',
      method: 'automated',
      category: 'required',
      when: '查询到站信息',
      expect: '站名为东港站',
    },
    {
      id: 'departures',
      subject: 'api',
      method: 'automated',
      category: 'protect',
      when: '查询停靠班次',
      expect: '每天仍有四班',
    },
    {
      id: 'announcement',
      subject: 'api',
      method: 'automated',
      category: 'explore',
      when: '读取下一站的播报文案',
      expect: repaired.announcement,
    },
  ];
  return {
    title: '站点名称与班次',
    ttlSeconds: 600,
    checks,
    combinations: [
      {
        id: 'site',
        environment: '本机',
        consumer: '班次服务',
        data: '当前站点',
        checks: checks.map((c) => c.id),
      },
    ],
    plan: {
      root,
      writable: scope,
      host: { host: 'command', ...program('rename.mjs') },
      buildCommand: program('build.mjs'),
      build: {
        label: '东港站班次',
        summary: '更新站名并核对班次',
        configuration: 'settings.json',
        components: [{ id: 'schedule', source: [source], artifact, recipe: 'build.mjs' }],
      },
      probes: [
        {
          base,
          combination: 'site',
          timeoutMs: 45000,
          bindings: [{ kind: 'asset', id: 'schedule', path: '/departures' }],
          tests: checks.map(({ id }) => ({
            kind: 'http',
            check: id,
            path: '/departures',
            status: 200,
            assertions: [{ field: [id], is: repaired[id] }],
          })),
        },
      ],
      maxRepairs: 0,
    },
  };
}

async function stageRepair(page, button, id, delivery) {
  const click = (name) => button(page, name).click();
  const row = page.locator('section.entry').filter({
    has: page.getByRole('heading', { name: '读取下一站的播报文案', exact: true }),
  });
  await button(row, '反馈问题').click();
  await page.getByLabel('重现步骤、预期和实际差异').fill(description);
  await page.getByRole('checkbox', { name: '补充复现步骤与前后状态' }).check();
  await page.getByLabel('操作前的状态').fill(reported.before);
  await page.getByLabel('复现步骤，每行一步').fill(reported.steps.join('\n'));
  await page.getByLabel('操作后的实际结果').fill(reported.after);
  await click('预览反馈');
  const first = await responseDuring(page, 'works/' + id + '/result', () => click('确认提交反馈'));
  assert.equal(first.issues.length, 1);
  const [issue] = first.issues;
  assert.equal(issue.candidate, delivery.current.candidate);
  assert.equal(issue.check, 'announcement');
  assert.equal(issue.description, description);
  assert.deepEqual(issue.reproduction, reported);
  assert.equal(issue.retest.state, 'waiting');
  await click('根据反馈准备修复');
  assert.equal(await button(page, '确认已解决').count(), 0);
  const select = page.locator('input[data-follow-up]');
  assert.equal(await select.inputValue(), issue.id);
  assert.equal(await select.isChecked(), false);
  await select.check();
  const before = page.getByLabel('复现前的状态');
  assert.equal(await before.inputValue(), reported.before);
  assert.equal(
    await page.getByLabel('发给宿主的步骤（每行一步）').inputValue(),
    reported.steps.join('\n'),
  );
  assert.equal(await page.getByLabel('复现后的实际结果').inputValue(), reported.after);
  await before.fill(shared.before);
  const repair = await responseDuring(page, 'delivery/preview', () => click('核对修复计划'));
  await button(page, '授权本次交付').waitFor();
  assert.notEqual(repair.request, delivery.request);
  assert.notEqual(repair.approval, delivery.approval);
  assert.equal(repair.preview.digest, repair.approval);
  assert.equal(repair.preview.work.candidate, issue.candidate);
  const { prompt } = repair.preview;
  assert.equal(prompt.followUp.length, 1);
  assert.deepEqual(prompt.followUp[0], {
    ...shared,
    issueId: issue.id,
    check: issue.check,
    combination: issue.combination,
    original: { candidate: issue.candidate, revision: issue.rev },
  });
  assert.doesNotMatch(JSON.stringify(prompt), /PRIVATE_TICKET|PRIVATE_ROUTE/);
  const dialog = page.locator('dialog[open]');
  assert.ok(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
  return { repair, issue };
}

export async function deliveryBrowser({ tmp, makePage, button }) {
  const cwd = realpathSync(mkdtempSync(join(tmp, 'delivery-')));
  const root = join(cwd, 'project');
  mkdirSync(root, { mode: 0o700 });
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('CLINX_')),
  );
  env.CLINX_HOME = join(cwd, 'private');
  const profile = join(cwd, 'profile.json');
  const read = (name) => JSON.parse(readFileSync(join(root, name)));
  let hits = 0,
    dispatches = 0;
  // Hold the first real probe while the user reloads. An unmount must not
  // redispatch the editor, cancel the operation or accept the work.
  const gate = Promise.withResolvers();
  const http = createServer(async (req, res) => {
    hits++;
    if (req.url !== '/departures' || !existsSync(join(root, artifact))) {
      res.writeHead(404);
      res.end();
      return;
    }
    const body = readFileSync(join(root, artifact));
    await gate.promise;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(body);
  });
  let child, exited, page, id;
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  try {
    const config = prepare(root, 'http://127.0.0.1:' + http.address().port);
    writeFileSync(profile, JSON.stringify(config), { mode: 0o600 });
    child = spawn(
      process.execPath,
      [cli, 'serve', '--root', root, '--delivery-profile', profile, '--json'],
      { cwd, env, stdio: ['ignore', 'pipe', 'inherit'] },
    );
    exited = once(child, 'exit');
    const reader = createInterface({ input: child.stdout });
    const [line] = await Promise.race([
      once(reader, 'line', { signal: AbortSignal.timeout(20000) }),
      exited.then(([code]) => {
        throw Error('CLI exited before serving the workspace (' + code + ')');
      }),
    ]);
    const { url, error } = JSON.parse(line);
    assert.ok(url, error?.message);
    page = await makePage(390, url);
    page.setDefaultTimeout(20000);
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === '/api/delivery/run') dispatches++;
    });
    await page.getByLabel('你希望用户能做什么？').fill(goal);
    await button(page, '查看建议').click();
    await page.getByText('编辑目标、检查和验证条件').click();
    await page.getByLabel('完成到哪一步').selectOption('change');
    await page.getByText('编辑目标、检查和验证条件').click();
    await button(page, '加入项目验证项').click();
    await button(page, '保存工作').click();
    const preview = await responseDuring(page, 'delivery/preview', () =>
      button(page, '核对本机交付').click(),
    );
    const dialog = page.locator('dialog[open]');
    await button(page, '授权本次交付').waitFor();
    for (const file of scope) assert.ok((await dialog.innerText()).includes(file), file);
    assert.ok(
      await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1),
      'Review overflows narrow screen',
    );
    assert.equal(dispatches, 0);
    assert.equal(hits, 0);
    assert.deepEqual(read(source), initial);
    assert(!existsSync(join(root, artifact)));
    id = new URL(page.url()).hash.split('/').at(-1);
    assert.ok(id);
    assert.equal(preview.preview.plan.work, id);
    assert.equal(preview.approval, preview.preview.digest);
    const [started] = await Promise.all([
      responseDuring(page, 'delivery/run', () => button(page, '授权本次交付').click()),
      once(http, 'request', { signal: AbortSignal.timeout(40000) }),
    ]);
    assert.equal(started.request, preview.request);
    assert.deepEqual(read(artifact), expected);
    await page.reload();
    await page.locator('[data-delivery-state="running"]').waitFor();
    await button(page, '停止交付').waitFor();
    gate.resolve();
    const ended = page.locator('[data-delivery-state="blocked"][data-delivery-reason="REVIEW"]');
    await ended.waitFor();
    await button(page, '查看待体验项').waitFor();
    const { delivery } = await responseDuring(page, 'delivery/status', () => page.reload());
    await ended.waitFor();
    assert.equal(delivery.request, preview.request);
    assert.equal(delivery.approval, preview.approval);
    assert.equal(delivery.current.accepted, false);
    assert.deepEqual(
      delivery.actions.map((a) => a.kind),
      ['host', 'build', 'deliver', 'probe'],
    );
    for (const check of config.checks) {
      const row = page
        .locator('section.entry')
        .filter({ has: page.getByRole('heading', { name: check.when, exact: true }) });
      await row.getByText(check.id === 'announcement' ? '失败' : '通过', { exact: true }).waitFor();
    }
    await button(page, '查看待体验项').waitFor();
    assert.equal(await page.getByText('本版已按当前目标接受').count(), 0);
    assert.equal(dispatches, 1);
    assert.deepEqual(read(source), expected);
    assert.deepEqual(read(artifact), expected);
    assert(hits >= 2);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.CLINX_SCREENSHOTS) {
      await ended.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: join(process.env.CLINX_SCREENSHOTS, 'clinx-delivery-390.png'),
      });
    }
    // Reproduce the report from the consumer endpoint separately from
    // Clinx's probes. The original reporter repeats this read before closing.
    const repeat = async () => {
      const response = await page.request.get(config.plan.probes[0].base + '/departures', {
        maxRedirects: 0,
      });
      assert.equal(response.status(), 200);
      return response.json();
    };
    assert.deepEqual(await repeat(), expected);
    const beforeRepair = hits;
    const { repair, issue } = await stageRepair(page, button, id, delivery);
    assert.equal(dispatches, 1);
    assert.equal(hits, beforeRepair);
    assert.deepEqual(read(source), expected);
    assert.deepEqual(read(artifact), expected);
    const run = await responseDuring(page, 'delivery/run', () =>
      button(page, '授权本次交付').click(),
    );
    assert.equal(run.request, repair.request);
    const waiting = page.locator(
      '[data-delivery-state="blocked"][data-delivery-reason="FEEDBACK"]',
    );
    await waiting.waitFor();
    assert.equal(dispatches, 2);
    assert(hits >= beforeRepair + 3);
    assert.deepEqual(read(source), repaired);
    assert.deepEqual(read(artifact), repaired);
    const next = await responseDuring(page, 'works/' + id + '/result', () => page.reload());
    await waiting.waitFor();
    assert.notEqual(next.work.candidate, issue.candidate);
    assert.equal(next.work.rev, issue.rev);
    assert.equal(next.accepted, false);
    assert.equal(next.issues.length, 1);
    const [q] = next.issues;
    assert.equal(q.id, issue.id);
    assert.equal(q.resolved, null);
    assert.deepEqual(q.reproduction, reported);
    assert.equal(q.retest.state, 'ready');
    assert.equal(q.retest.candidate, next.work.candidate);
    const cell = next.cells.find((c) => c.check === q.check && c.combination === q.combination);
    assert.equal(cell.state, 'pass');
    const [fact] = cell.facts;
    assert.equal(fact.method, 'automated');
    assert.equal(fact.candidate, next.work.candidate);
    assert.equal(fact.event, q.retest.event);
    assert(fact.event > q.opened && fact.observedAt > q.openedAt);
    await button(page, '确认已解决').waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.CLINX_SCREENSHOTS) {
      await page.locator('[data-feedback-id]').scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(process.env.CLINX_SCREENSHOTS, 'clinx-repair-390.png') });
    }
    assert.deepEqual(await repeat(), repaired);
    await button(page, '确认已解决').click();
    await page.getByLabel('理由与依据').fill('同一班次服务重新请求后，播报为下一站东港站。');
    const acknowledge = page.getByRole('checkbox', { name: '已按上述步骤在当前版本复验' });
    assert.equal(await acknowledge.isChecked(), false);
    await acknowledge.check();
    const closed = await responseDuring(page, 'commands', () =>
      button(page, '关闭本条反馈').click(),
    );
    assert.equal(closed.type, 'close');
    assert.equal(closed.candidate, next.work.candidate);
    assert.deepEqual(closed.retest, { event: q.retest.event, finding: q.retest.finding });
    await page.getByText('已复验', { exact: true }).waitFor();
    assert.equal(dispatches, 2);
    assert.equal(await page.getByText('本版已按当前目标接受').count(), 0);
  } finally {
    gate.resolve();
    http.close();
    http.closeAllConnections();
    await page?.close();
    if (child?.pid) {
      child.kill('SIGINT');
      const timer = setTimeout(() => child.kill('SIGKILL'), 10000);
      try {
        const [code] = await exited;
        assert.equal(code, 0, 'CLI server did not stop cleanly');
      } finally {
        clearTimeout(timer);
      }
    }
  }
  const { stdout } = await promisify(execFile)(process.execPath, [cli, 'show', id, '--json'], {
    cwd,
    env,
    timeout: 20000,
  });
  const result = JSON.parse(stdout);
  assert.equal(result.accepted, false);
  assert.equal(result.ready, false);
  assert.equal(result.work.pending, null);
  assert.equal(result.work.goal.detail, goal);
  assert.equal(result.issues.length, 1);
  const [issue] = result.issues;
  assert.equal(issue.resolved.kind, 'verified');
  assert.notEqual(issue.candidate, result.work.candidate);
  assert.equal(issue.resolved.on, result.work.candidate);
  const site = result.cells.filter((c) => c.combination === 'site');
  assert.equal(site.length, 3);
  assert.ok(
    site.every(
      (c) => c.state === 'pass' && c.facts.length === 1 && c.facts[0].method === 'automated',
    ),
  );
  assert.ok(
    result.cells.some(
      (c) =>
        c.criterion.method === 'review' &&
        c.criterion.category !== 'explore' &&
        c.state === 'unknown',
    ),
  );
  console.log(
    'CLI delivery at 390px: one edit across reloads, two HTTP checks passed and one exploratory check failed. A separately authorized repair received only reviewed reproduction details. Three checks passed on the new build. The reporter closed the issue, with manual review still required on reopening from the CLI.',
  );
}
