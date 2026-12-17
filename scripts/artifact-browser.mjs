import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { TeamClient } from '../dist/remote.js';
import { candidateId } from '../dist/verify.js';
import { serve } from '../dist/server.js';
import { initTeam, setMember } from '../dist/storage/access.js';
import { content } from '../test/helpers.mjs';

const html = Buffer.from(`<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>班次查询</title>
<h1>班次查询</h1>
<label>出发地 <select><option>南站</option><option>北站</option></select></label>
<p><button type="button">南站 → 海湾</button></p>
<output></output>
<script>
  const station = document.querySelector('select');
  const trip = document.querySelector('button');
  const details = document.querySelector('output');
  station.onchange = () => {
    trip.textContent = station.value + ' → 海湾';
    details.textContent = '';
  };
  trip.onclick = () => { details.textContent = '出发地为' + station.value + '，08:30 发车'; };
</script>
</html>`);
const hash = createHash('sha256').update(html).digest('hex');
const wrong = Buffer.from(html.toString().replace('北站', '西站'));
const component = 'timetable';
const row = (page) => page.locator('[data-artifact="' + component + '"]');

async function publish(maker, button, start) {
  await start(maker, true);
  const manifest = content('班次查询页');
  manifest.summary = '切换出发地后，列表与班次详情显示相同的站名。';
  manifest.components.push({ ...manifest.components[0], id: component, artifact: hash });
  await button(maker, '交付成果').click();
  const dialog = maker.locator('dialog[open]');
  await dialog.locator('[type=file]').setInputFiles({
    name: 'candidate.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(manifest)),
  });
  await dialog.locator('pre').filter({ hasText: hash }).waitFor();
  await button(maker, '交付本版').click();
  await button(maker, '分享制品').waitFor();

  const requests = [];
  const track = (r) => requests.push(r);
  maker.on('request', track);
  await button(maker, '分享制品').click();
  const select = (name) => dialog.getByRole('combobox', { name, exact: true });
  await select('组件').selectOption(component);
  await select('文件格式').selectOption('html');
  assert.equal(await select('分享范围').inputValue(), 'reviewer');
  await select('有效期').selectOption('1');
  const choose = async (buffer) => {
    await dialog
      .getByLabel('制品文件')
      .setInputFiles({ name: 'schedule.html', mimeType: 'text/html', buffer });
    await button(dialog, '核对文件').click();
  };
  // Same name and byte length, different station. Even a rejected file stays local.
  assert.equal(wrong.length, html.length);
  await choose(wrong);
  await dialog.getByRole('alert').filter({ hasText: 'SHA-256 与本版组件不一致' }).waitFor();
  const confirm = button(dialog, '确认上传');
  assert.equal(await confirm.count(), 0);
  assert.equal(requests.length, 0);
  await choose(html);
  await confirm.waitFor();
  const preview = await dialog.innerText();
  for (const value of [hash, component, 'qa', '有效期']) assert.ok(preview.includes(value), value);
  assert.ok(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
  assert.equal(requests.length, 0, 'File selection and preview must remain local');
  await confirm.click();
  await button(row(maker), '撤回分享').waitFor();
  maker.off('request', track);
  const writes = requests.filter((r) => r.method() !== 'GET');
  assert.equal(writes.length, 1);
  assert.equal(new URL(writes[0].url()).pathname, '/api/artifacts/attach');
  assert.ok(!writes[0].postData().includes('schedule.html'));
  const { command, content: encoded } = writes[0].postDataJSON();
  assert.equal(command.component, component);
  assert.equal(command.artifact, hash);
  assert.equal(command.recipient, 'qa');
  assert.equal(encoded, html.toString('base64'));
  return command.work;
}

async function exerciseDownload({ reviewer, button, makePage, tmp }) {
  const [download] = await Promise.all([
    reviewer.waitForEvent('download'),
    button(row(reviewer), '核验并下载').click(),
  ]);
  const name = download.suggestedFilename();
  assert.equal(name, 'clinx-' + component + '-' + hash.slice(0, 12) + '.html');
  const file = join(tmp, name);
  await download.saveAs(file);
  assert.deepEqual(readFileSync(file), html);

  // Run only this known fixture, in a fresh Chromium context without network access.
  const offline = await makePage(390, pathToFileURL(file).href, { offline: true });
  assert.equal(await offline.evaluate(() => navigator.onLine), false);
  await button(offline, '南站 → 海湾').waitFor();
  await offline.getByLabel('出发地').selectOption({ label: '北站' });
  await button(offline, '北站 → 海湾').click();
  await offline.getByText('出发地为北站，08:30 发车', { exact: true }).waitFor();
  await offline.close();
}

async function combinedFlow({ maker, button, start, reviewer, reader }) {
  await start(maker, true);
  const id = new URL(maker.url()).hash.split('/')[1];
  const dialog = maker.locator('dialog[open]');
  const writes = [];
  const track = (r) => {
    if (r.method() !== 'GET') writes.push(r);
  };
  maker.on('request', track);
  const manifestFile = async (data) =>
    dialog.getByLabel('成果清单（JSON）').setInputFiles({
      name: 'manifest.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(data)),
    });
  const previous = await reviewer.result(id);
  assert.equal(previous.work.candidate, null);
  let current = previous;
  for (const [index, label] of ['早班', '新版早班'].entries()) {
    const bytes = index ? Buffer.from(html.toString().replace('08:30', '08:35')) : html;
    const digest = createHash('sha256').update(bytes).digest('hex');
    const manifest = content(label);
    // Deliberately submit the components in reverse order and vary object key order.
    manifest.components.unshift({
      recipe: manifest.components[0].recipe,
      source: manifest.components[0].source,
      artifact: digest,
      id: component,
    });
    const candidate = candidateId(manifest);
    const open = button(maker, '交付并分享文件');
    await open.click();
    if (!index) {
      await manifestFile({
        ...manifest,
        components: [manifest.components[0], manifest.components[0]],
      });
      await dialog.getByRole('alert').filter({ hasText: '标识不能重复' }).waitFor();
    } else {
      await manifestFile(current.content);
      await dialog.getByRole('alert').filter({ hasText: '组件和配置与本版相同' }).waitFor();
    }
    await manifestFile(manifest);
    await dialog.getByRole('combobox', { name: '组件', exact: true }).selectOption(component);
    await dialog
      .getByLabel('制品文件')
      .setInputFiles({ name: 'trip.html', mimeType: 'text/html', buffer: bytes });
    await dialog.getByLabel('文件格式').selectOption('html');
    assert.equal(await dialog.getByLabel('分享范围').inputValue(), 'reviewer');
    const preview = button(dialog, '核对文件');
    await preview.click();
    const confirm = button(dialog, '确认交付并分享');
    await confirm.waitFor();
    assert.deepEqual(
      JSON.parse(await dialog.locator('.artifact-manifest').textContent()),
      manifest,
    );
    if (index && process.env.CLINX_SCREENSHOTS) {
      await dialog.evaluate((node) => {
        node.scrollTop = 0;
      });
      await maker.screenshot({
        path: join(process.env.CLINX_SCREENSHOTS, 'clinx-handoff-390.png'),
      });
    }
    const prompt = await dialog.innerText();
    for (const fragment of [
      candidate,
      '独立验收',
      'qa',
      '有效期',
      ...(index ? ['移除旧版的全部受管文件'] : []),
    ])
      assert.ok(prompt.includes(fragment), fragment);
    assert.ok(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
    assert.equal(writes.length, index);
    assert.equal((await reviewer.result(id)).work.seq, current.work.seq);
    if (!index) {
      await button(dialog, '返回修改').click();
      await preview.click();
      await confirm.waitFor();
      assert.equal(writes.length, 0);
    }
    await confirm.click();
    await maker.getByRole('heading', { name: label, exact: true }).waitFor();
    await row(maker).getByText(digest, { exact: true }).waitFor();
    assert.equal(writes.length, index + 1);
    const request = writes[index];
    assert.equal(new URL(request.url()).pathname, '/api/artifacts/attach');
    assert.ok(
      !request.postData().includes('manifest.json') && !request.postData().includes('trip.html'),
    );
    const { command, content: body } = request.postDataJSON();
    assert.deepEqual(command.delivery, manifest);
    assert.equal(command.expected, current.work.seq);
    assert.equal(command.recipient, 'qa');
    assert.equal(command.candidate, candidate);
    assert.equal(command.window, 1);
    assert.equal(body, bytes.toString('base64'));
    const next = await reviewer.result(id);
    assert.equal(next.work.seq, current.work.seq + 1);
    assert.equal(next.work.candidate, candidate);
    assert.equal(next.accepted, false);
    assert.equal(next.passing, 0);
    assert.deepEqual(next.content, manifest);
    assert.equal(next.artifacts.length, 1);
    const [info] = next.artifacts;
    assert.equal(info.seq, next.work.seq);
    assert.equal(info.candidate, candidate);
    const file = await reviewer.artifact(id, info.seq);
    assert.deepEqual(Buffer.from(file.content, 'base64'), bytes);
    assert.equal((await reviewer.result(id)).evidence, next.evidence);
    assert.equal((await reviewer.result(id)).accepted, false);
    await assert.rejects(reader.artifact(id, info.seq), { code: 'NOT_FOUND' });
    if (index) await assert.rejects(reviewer.artifact(id, current.work.seq), { code: 'NOT_FOUND' });
    current = next;
  }
  const history = await reviewer.history(id, 0);
  assert.deepEqual(
    history.items.map((x) => x.receipt.type),
    ['open', 'attach', 'attach'],
  );
  maker.off('request', track);
  await maker.close();
}

export async function artifactBrowser({ db, tmp, makePage, button, start }) {
  const project = 'artifacts';
  const admin = { mode: 'team', token: await initTeam(db, project, 'owner') };
  const member = async (id, role) => (await setMember(db, project, admin, id, [role], 0)).token;
  const writer = await member('maker', 'contributor');
  const qa = await member('qa', 'reviewer');
  const reader = await member('reader', 'reader');
  const alternate = await member('alternate', 'reviewer');
  const team = await serve({ db, project, team: true, artifacts: true });
  try {
    const login = (token) => makePage(390, team.url + '#key=' + token);
    const maker = await login(writer);
    const id = await publish(maker, button, start);
    const client = (token) => new TeamClient(team.origin, project, token);
    const shared = await client(qa).result(id);
    assert.equal(shared.work.assigned, 'qa');
    assert.equal(shared.accepted, false);
    assert.equal(shared.artifacts.length, 1);
    const [info] = shared.artifacts;
    assert.equal(info.publisher, 'maker');
    assert.equal(info.recipient, 'qa');
    assert.equal(info.format, 'html');
    assert.equal(info.status, 'available');
    assert.equal(info.artifact, hash);
    assert.equal(info.size, html.length);
    assert.equal(info.candidate, shared.work.candidate);
    const url = team.origin + '/api/works/' + id + '/artifacts/' + info.seq;
    const denied = async (token) => {
      const user = client(token);
      assert.deepEqual((await user.result(id)).artifacts, []);
      await assert.rejects(user.artifact(id, info.seq), { status: 404, code: 'NOT_FOUND' });
    };
    const guest = await login(reader);
    await guest.locator('a.entry').click();
    await guest.getByRole('heading', { name: '班次查询页', exact: true }).waitFor();
    assert.equal(await guest.locator('[data-artifact]').count(), 0);
    assert.equal(await button(guest, '核验并下载').count(), 0);
    await denied(reader);
    await denied(alternate);
    await guest.close();

    // Open the author's post-share link in a fresh tab with no inherited identity.
    const href = await maker.getByRole('link', { name: '本版固定链接' }).getAttribute('href');
    assert.equal(
      href,
      ['#version', project, id, shared.work.seq, shared.work.candidate, shared.evidence].join('/'),
    );
    const permalink = new URL(href, team.url).href;
    const reviewer = await makePage(390, permalink);
    const reads = [];
    reviewer.on('request', (r) => {
      if (r.url() === url) reads.push(r.method());
    });
    await reviewer.getByLabel('访问凭证').fill(qa);
    await button(reviewer, '打开工作区').click();
    await button(row(reviewer), '核验并下载').waitFor();
    assert.equal(reviewer.url(), permalink);
    assert.ok((await row(reviewer).innerText()).includes(hash));
    const guide = row(reviewer).locator('.revisit-entry');
    await guide.locator('summary').click();
    const command = await guide.locator('code').textContent();
    assert.ok(
      command.startsWith(
        'clinx artifact revisit ' +
          id +
          ' --project ' +
          shared.work.project +
          ' --event ' +
          info.seq +
          ' --candidate ' +
          shared.work.candidate +
          ' --check ',
      ),
    );
    assert.ok(!command.includes(qa));
    assert.ok(await reviewer.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await guide.locator('summary').click();
    assert.deepEqual(reads, []);
    assert.ok(await reviewer.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.CLINX_SCREENSHOTS) {
      await reviewer
        .locator('[data-artifacts]')
        .evaluate((s) => s.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await reviewer.screenshot({
        path: join(process.env.CLINX_SCREENSHOTS, 'clinx-artifact-390.png'),
      });
    }
    await exerciseDownload({ reviewer, button, makePage, tmp });
    assert.deepEqual(reads, ['GET']);
    const after = await client(qa).result(id);
    assert.equal(after.work.seq, shared.work.seq);
    assert.equal(after.accepted, false);
    assert.equal(after.passing, 0);
    assert.ok(after.cells.every((cell) => !cell.opinion && !cell.facts.length));

    // After the real download, simulate a same-size response with mismatched bytes.
    let extraDownloads = 0;
    reviewer.on('download', () => extraDownloads++);
    await reviewer.route(
      url,
      (route) => route.fulfill({ json: { info, content: wrong.toString('base64') } }),
      { times: 1 },
    );
    await button(row(reviewer), '核验并下载').click();
    await reviewer.getByRole('alert').filter({ hasText: '制品核验失败' }).waitFor();

    // Keep another signed-in member's outstanding receipt across a real write.
    const outstanding = {
      actor: 'alternate',
      project,
      work: id,
      requestId: 'another-tab-operation',
    };
    await maker.evaluate(
      (item) =>
        sessionStorage.setItem('pending/' + item.project + '/' + item.actor, JSON.stringify(item)),
      outstanding,
    );
    // The service commits the removal. A wrong acknowledgement must never trigger replay.
    let removals = 0;
    await maker.route(team.origin + '/api/commands', async (route) => {
      removals++;
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await route.fulfill({ json: { ...(await response.json()), work: 'different' } });
    });
    await button(row(maker), '撤回分享').click();
    await maker.getByLabel('撤回理由').fill('本轮离线体验结束');
    await button(maker, '确认撤回').click();
    await maker
      .getByText(/未能确认制品操作的回执/)
      .first()
      .waitFor();
    await maker.reload();
    await button(maker, '查询原操作').click();
    await maker.locator('.pending').waitFor({ state: 'detached' });
    assert.equal(removals, 1);
    assert.deepEqual(
      await maker.evaluate(
        (item) => JSON.parse(sessionStorage.getItem('pending/' + item.project + '/' + item.actor)),
        outstanding,
      ),
      outstanding,
    );
    await row(maker).waitFor({ state: 'detached' });
    // Reopen the same link. Its historical manifest must not restore the file.
    assert.equal(reviewer.url(), permalink);
    await reviewer.reload();
    await reviewer.getByText('旧版链接 · 只读', { exact: true }).waitFor();
    assert.equal(reviewer.url(), permalink);
    await reviewer.getByRole('heading', { name: '班次查询页', exact: true }).waitFor();
    assert.equal(await reviewer.locator('[data-artifact]').count(), 0);
    assert.equal(await button(reviewer, '核验并下载').count(), 0);
    await denied(qa);
    await reviewer.getByRole('link', { name: '核对当前工作' }).click();
    await reviewer.getByText('还有待验证的事项').waitFor();
    assert.equal(await button(reviewer, '核验并下载').count(), 0);
    assert.equal(extraDownloads, 0);
    await reviewer.close();
    await maker.close();
    await combinedFlow({
      maker: await login(writer),
      button,
      start,
      reviewer: client(qa),
      reader: client(reader),
    });
    console.log(
      '390px combined handoff passed. Two explicit confirmations created two versions with one receipt per version. Only the intended reviewer received the new file, and no acceptance was inferred.',
    );
    console.log(
      '390px team artifact passed. Local digest and consent, sign-in from a shared version link, byte-identical offline interaction and withdrawal checked. The old link became read-only and the work remained unaccepted.',
    );
  } finally {
    await team.close();
  }
}
