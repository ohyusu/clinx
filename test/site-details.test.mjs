import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright-core';
import {
  siteDetails,
  openSiteDetails,
  detailFields,
  validDetailsName,
  validDetailValue,
  validDetailField,
} from '../dist/delivery/site-details.js';

const executablePath =
  process.env.CLINX_TEST_DELIVERY_BROWSER || process.env.CLINX_BROWSER_EXECUTABLE;
const live = {
  timeout: 30000,
  skip: executablePath ? false : 'Set CLINX_BROWSER_EXECUTABLE to check disclosures',
};
const idle = () => {};
const row = (content, title = 'Board') =>
  '<details><summary>' + title + '</summary>' + content + '</details>';
const record = (json = '{"id":7}', id = 'line') => '<pre id="' + id + '">' + json + '</pre>';
const field = (field, valueType, content) => ({
  selector: 'pre#line',
  field,
  valueType,
  values: [content],
});
async function launch(t) {
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  return browser.newPage({ offline: true, serviceWorkers: 'block' });
}

test('a field has one typed literal, a bounded path and no unselected record material', () => {
  assert(validDetailsName('最近运行日志'));
  for (const name of ['运行', '删除记录', '运行任务', 'Save', '账号', ' 记录', '  ', null])
    assert.equal(validDetailsName(name), false);
  const valid = field(['current', 'event'], 'number', '12');
  assert(validDetailField(valid));
  for (const part of [
    { selector: 'pre' },
    { selector: 'pre#key' },
    { selector: 'pre#a span' },
    { selector: 'pre#1' },
    { field: [] },
    { field: ['a.b'] },
    { field: Array(5).fill('id') },
    { field: ['a', 'constructor'] },
    { field: ['session', 'id'] },
    { field: ['to', 'ken'] },
    { field: ['api-key'] },
    { valueType: 'other' },
    { valueType: 'boolean' },
    { values: ['7', '8'] },
    { raw: 'other' },
  ])
    assert.equal(validDetailField({ ...valid, ...part }), false);
  for (const value of ['-999', '0', '4', '999']) assert(validDetailValue('number', value));
  for (const value of [7, null, '-0', '+4', '01', '1.2', '1e2', '1000', ' 1', '-1000'])
    assert.equal(validDetailValue('number', value), false);
  for (const value of ['a\nb', 'p assword', 'a@b', 'cookie', '0101'])
    assert.equal(validDetailValue('string', value), false);
  assert(validDetailValue('boolean', 'false'));
  assert(validDetailValue('null', 'null'));
  assert(!validDetailValue('null', 'NULL'));
});

test('only a newly opened native disclosure contributes its own typed fields', live, async (t) => {
  const page = await launch(t);
  const json = '{"left":{"value":7},"right":{"value":"7"},"picked":true,"other":null,"event":7}';
  await page.setContent(
    row(record(json)) +
      row(record('{"event":8}', 'extra'), 'Extra') +
      record('{"event":9}', 'outside'),
  );
  assert.deepEqual(await siteDetails(page), ['Board', 'Extra']);
  assert.deepEqual(await detailFields(page, 'Board'), []);
  await openSiteDetails(page, 'Board', idle);
  assert.deepEqual(await siteDetails(page), ['Extra']);
  const expected = [
    field(['event'], 'number', '7'),
    field(['picked'], 'boolean', 'true'),
    field(['other'], 'null', 'null'),
    field(['left', 'value'], 'number', '7'),
    field(['right', 'value'], 'string', '7'),
  ];
  assert.deepEqual(await detailFields(page, 'Board'), expected);
  await page.locator('#line').evaluate(
    (node, pretty) => {
      node.textContent = pretty;
    },
    JSON.stringify(JSON.parse(json), null, 2),
  );
  assert.deepEqual(await detailFields(page, 'Board'), expected);
  assert.deepEqual(await detailFields(page, 'Extra'), []);
  await openSiteDetails(page, 'Extra', idle);
  assert.deepEqual(await detailFields(page, 'Board'), []);
  await page
    .locator('details')
    .last()
    .evaluate((el) => el.replaceWith(el.cloneNode(true)));
  assert.deepEqual(await detailFields(page, 'Extra'), []);
});

test(
  'malformed, unsafe or duplicate objects cannot donate a field even inside ignored arrays',
  live,
  async (t) => {
    const page = await launch(t);
    await page.setContent(row(record()));
    await openSiteDetails(page, 'Board', idle);
    for (const text of [
      '{"id":1,"id":1}',
      '{"id":1,"\\u0069d":7}',
      '{"id":7,"items":[{"x":1,"x":2}]}',
      '{"id":1e0}',
      '{"id":-0}',
      '{"id":1.5}',
      '{"id":1,"bad":9007199254740993}',
      '{"id":7,}',
      '[{"id":7}]',
      '{}',
      '{"id":7,"x":' + '['.repeat(9) + '0' + ']'.repeat(9) + '}',
      ' '.repeat(17000) + '{"id":1}',
    ]) {
      await page.locator('#line').evaluate((node, text) => {
        node.textContent = text;
      }, text);
      assert.deepEqual(await detailFields(page, 'Board'), []);
    }
    const content = {
      id: 1,
      secret: 'hidden',
      mail: 'ignored',
      session: { value: 1 },
      list: [{ id: 5 }],
      address: 'private',
      route: 'a/b',
      phone: '123',
      notice: 'to ken',
      mobile: 'never',
      account: { id: 3 },
      note: 'a\nb',
    };
    await page.locator('#line').evaluate((node, json) => {
      node.textContent = JSON.stringify(json);
    }, content);
    assert.deepEqual(await detailFields(page, 'Board'), [field(['id'], 'number', '1')]);
  },
);

test(
  'same-name, hidden, associated, nested and already open disclosures offer no guesses',
  live,
  async (t) => {
    const page = await launch(t);
    await page.setContent(
      row('') +
        row('', '<a href="#">Link</a>') +
        row('', 'Delete') +
        '<form>' +
        row('', 'Form') +
        '</form>' +
        row('', 'Hidden').replace('details', 'details style="opacity:0"') +
        row('', 'Board').replace('details', 'details hidden') +
        row('', 'Old').replace('details', 'details open') +
        row('', 'Nested<button>Other</button>') +
        row('', 'Shared') +
        '<button>Shared</button>',
    );
    assert.deepEqual(await siteDetails(page), []);
    await assert.rejects(openSiteDetails(page, 'Board', idle));
    assert.equal(await page.locator('details[open]').count(), 1);
    await page.setContent(
      row(
        record() +
          '<div id="line"></div>' +
          record('{}', 'other') +
          record('<span>{"id":3}</span>', 'rich') +
          '<div style="visibility:hidden">' +
          record('{"id":4}', 'off') +
          '</div>' +
          row(record('{"id":5}', 'nested'), 'Nested'),
      ),
    );
    await openSiteDetails(page, 'Board', idle);
    assert.deepEqual(await detailFields(page, 'Board'), []);
  },
);

test(
  'denied activation, pointer-time relabeling, replacement and navigation cannot validate',
  live,
  async (t) => {
    const page = await launch(t);
    await page.setContent(row(record()));
    let calls = 0;
    await assert.rejects(
      openSiteDetails(page, 'Board', () => {
        if (++calls === 4) throw Error('expired');
      }),
    );
    assert.equal(await page.locator('details[open]').count(), 0);
    for (const [event, change] of [
      ['pointerdown', 'rename'],
      ['click', 'replace'],
      ['click', 'duplicate'],
      ['click', 'navigate'],
    ]) {
      await page.setContent(row(record()));
      await page.locator('summary').evaluate(
        (node, [event, change]) =>
          node.addEventListener(event, () => {
            if (change === 'rename') node.textContent = 'Delete';
            if (change === 'replace') node.replaceWith(node.cloneNode(true));
            if (change === 'duplicate')
              node.parentElement.after(node.parentElement.cloneNode(true));
            if (change === 'navigate') location.hash = 'other';
          }),
        [event, change],
      );
      await assert.rejects(openSiteDetails(page, 'Board', idle));
      if (event === 'pointerdown') assert.equal(await page.locator('details[open]').count(), 0);
      assert.deepEqual(await detailFields(page, 'Board'), []);
    }
  },
);
test(
  'an identical replacement cannot inherit the inspected summary or pre identity',
  live,
  async (t) => {
    const page = await launch(t);
    await page.setContent(row(record()));
    const replace = (el) => el.replaceWith(el.cloneNode(true));
    assert.deepEqual(await siteDetails(page), ['Board']);
    await page.locator('summary').evaluate(replace);
    await assert.rejects(openSiteDetails(page, 'Board', idle));
    assert.equal(await page.locator('details[open]').count(), 0);
    await openSiteDetails(page, 'Board', idle);
    assert.deepEqual(await detailFields(page, 'Board'), [field(['id'], 'number', '7')]);
    await page.locator('pre').evaluate(replace);
    assert.deepEqual(await detailFields(page, 'Board'), []);
  },
);
