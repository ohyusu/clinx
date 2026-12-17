import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { openScene } from '../dist/revisit/engine.js';

const browser = process.env.CLINX_BROWSER_EXECUTABLE;
const live = { skip: browser ? false : 'Set CLINX_BROWSER_EXECUTABLE for Chromium' };
const size = { width: 390, height: 844 };
const button = (name) => ({ kind: 'button', name });
const filter = { kind: 'checkbox', name: '只看可借', checked: false };
const unavailable = { code: 'SCENE_UNAVAILABLE' };
const drift = { code: 'SCENE_CHANGED' };

async function start(t, html) {
  const scene = await openScene(Buffer.from('<!doctype html>' + html), browser, size);
  t.after(() => scene.close());
  return scene;
}

test('offline review rejects invalid size, blank files and relative browser paths before execution', async () => {
  await assert.rejects(openScene(Buffer.from('x'), '/absent', { ...size, width: 319 }), {
    code: 'INPUT',
  });
  await assert.rejects(openScene(Buffer.from('x'), '/absent', { ...size, height: 1201 }), {
    code: 'INPUT',
  });
  await assert.rejects(openScene(Buffer.alloc(0), '/absent', size), { code: 'LIMIT' });
  await assert.rejects(openScene(Buffer.from([255, 254]), '/absent', size), { code: 'INPUT' });
  await assert.rejects(openScene(Buffer.from('x'), 'relative', size), { code: 'BROWSER' });
});

test(
  'offline review replays exact native controls and captures only the visible viewport',
  live,
  async (t) => {
    const page = await start(
      t,
      '<label><input type="checkbox" id="stock">只看可借</label>' +
        '<button data-item="32" onclick="this.textContent=stock.checked?this.dataset.item:\'other\'">飞鸟图鉴 · 可借</button>' +
        '<button disabled>不可选</button><button style="opacity:0">透明</button>' +
        '<div style="display:none"><button>隐藏</button></div>' +
        '<button style="position:absolute;top:1500px">不在视野内</button>' +
        '<button aria-disabled="true">不可用</button><input name="other"><a href="#">链接</a>',
    );
    const first = await page.snapshot();
    const image = Buffer.from(first.image, 'base64');
    assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(image.readUInt32BE(16), size.width);
    assert.equal(image.readUInt32BE(20), size.height);
    assert.deepEqual(first.controls, [filter, button('飞鸟图鉴 · 可借')]);
    await page.click(filter);
    await assert.rejects(page.click(filter), drift);
    await assert.rejects(page.click(button('飞鸟图鉴')), drift);
    await page.click(first.controls[1]);
    const second = await page.snapshot();
    assert.deepEqual(second.controls, [{ ...filter, checked: true }, button('32')]);
    assert.notEqual(second.image, first.image);
    await assert.rejects(page.click(first.controls[1]), drift);
    await page.close();
    await assert.rejects(page.snapshot(), unavailable);
  },
);

test(
  'offline review refuses duplicate, non-native and changing controls without clicking',
  live,
  async (t) => {
    const page = await start(
      t,
      '<button>同名</button><button>同名</button>' +
        '<button>重叠</button><div role="button">重叠</div>' +
        '<div role="button">自制</div><input type=button value="表单">' +
        '<label><input type="checkbox" id="mixed">三态</label><script>mixed.indeterminate=true</script>' +
        '<button onclick="this.textContent=\'新名称\'">旧名称</button>',
    );
    assert.deepEqual((await page.snapshot()).controls, [button('旧名称')]);
    for (const label of ['同名', '重叠', '自制', '表单'])
      await assert.rejects(page.click(button(label)), drift);
    await assert.rejects(page.click({ ...filter, name: '三态' }), drift);
    await page.click(button('旧名称'));
    await assert.rejects(page.click(button('旧名称')), drift);
    assert.deepEqual((await page.snapshot()).controls, [button('新名称')]);
  },
);

test(
  'offline review stops on inaccessible dependencies and later navigation without contacting the target',
  live,
  async (t) => {
    let hits = 0;
    const server = createServer((_, res) => {
      hits++;
      res.end('unexpected');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const url = 'http://127.0.0.1:' + server.address().port + '/external';
    await assert.rejects(async () => {
      const scene = await start(t, '<script src="' + url + '"></script><button>发送</button>');
      await scene.snapshot();
    }, unavailable);
    const page = await start(t, '<button onclick="location.href=\'' + url + '\'">离开</button>');
    await assert.rejects(async () => {
      await page.click(button('离开'));
      await page.snapshot();
    }, unavailable);
    await assert.rejects(page.snapshot(), unavailable);
    assert.equal(hits, 0);
  },
);

test(
  'offline review handles delayed decisions in fresh contexts and refuses overlapping actions',
  live,
  async (t) => {
    const html =
      '<label><input type="checkbox" onchange="localStorage.changed=this.checked">只看可借</label>' +
      '<button onclick="this.disabled=true">确认</button>' +
      '<script>if(localStorage.changed)document.querySelector("button").disabled=true</script>';
    const first = await start(t, html);
    const sent = first.click(filter);
    await assert.rejects(first.click(filter), { code: 'BUSY' });
    await sent;
    await first.click(button('确认'));
    await assert.rejects(first.click(button('确认')), drift);
    await first.close();
    const next = await start(t, html);
    assert.deepEqual((await next.snapshot()).controls, [filter, button('确认')]);
    await assert.rejects(next.click({ kind: 'fill', name: '私密内容' }), drift);
    await assert.rejects(next.click({ ...filter, value: 'ignored' }), drift);
  },
);

test(
  'offline review stops on a popup, document replacement, same-document jump or modal dialog',
  live,
  async (t) => {
    for (const operation of [
      "window.open('about:blank')",
      'document.open()',
      "location.hash='step'",
      "alert('interrupted')",
    ]) {
      const page = await start(t, '<button onclick="' + operation + '">继续</button>');
      await assert.rejects(async () => {
        await page.click(button('继续'));
        await page.snapshot();
      }, unavailable);
      await assert.rejects(page.snapshot(), unavailable);
    }
  },
);

test(
  'offline review rejects excessive actions instead of presenting a partial list',
  live,
  async (t) => {
    const page = await start(
      t,
      Array.from({ length: 121 }, (_, i) => '<button>条目 ' + i + '</button>').join(''),
    );
    await assert.rejects(page.snapshot(), { code: 'LIMIT' });
    await assert.rejects(page.snapshot(), unavailable);
  },
);

const station = { kind: 'select', name: '出发地', selected: '南站', option: '北站' };

test(
  'offline review restores a station by visible text and dispatches change before the trip click',
  live,
  async (t) => {
    const page = await start(
      t,
      '<label>出发地 <select><option value="s-id">南站</option><option value="n-id">北站</option></select></label>' +
        '<p><button type="button">南站 → 海湾</button></p><output></output>' +
        '<script>const trip=document.querySelector("button");const origin=document.querySelector("select");' +
        'origin.onchange=()=>trip.textContent=origin.selectedOptions[0].label+" → 海湾";' +
        'trip.onclick=()=>document.querySelector("output").textContent="出发地为"+origin.selectedOptions[0].label+"，08:30 发车";</script>',
    );
    const startView = await page.snapshot();
    assert.deepEqual(startView.controls, [station, button('南站 → 海湾')]);
    for (const action of [
      { ...station, name: '到达地' },
      { ...station, selected: '东站' },
      { ...station, option: 'n-id' },
      { ...station, option: '南站' },
    ])
      await assert.rejects(page.click(action), drift);
    await page.click(station);
    await assert.rejects(page.click(station), drift);
    const filtered = await page.snapshot();
    assert.deepEqual(filtered.controls, [
      { ...station, selected: '北站', option: '南站' },
      button('北站 → 海湾'),
    ]);
    await assert.rejects(page.click(button('南站 → 海湾')), drift);
    await page.click(button('北站 → 海湾'));
    assert.notEqual((await page.snapshot()).image, filtered.image);
  },
);

test(
  'offline review excludes disabled, hidden, non-unique, long and multiple choices',
  live,
  async (t) => {
    const list = '<option>南站</option><option>北站</option>';
    const page = await start(
      t,
      '<label>出发地<select style="width:130px">' +
        list +
        '<option disabled>西站</option><option hidden>南港</option><optgroup disabled label="港区"><option>北港</option></optgroup>' +
        '<option>东站</option><option>东站</option><option>' +
        '南'.repeat(73) +
        '</option>' +
        '<option value="secret" label="东港">内部值</option></select></label>' +
        '<label>停用<select disabled>' +
        list +
        '</select></label>' +
        '<label>多选<select multiple>' +
        list +
        '</select></label>' +
        '<label>重复<select>' +
        list +
        '</select></label><label>重复<select>' +
        list +
        '</select></label>' +
        '<label>起点<select>' +
        list +
        '<option>南站</option></select></label>',
    );
    assert.deepEqual((await page.snapshot()).controls, [station, { ...station, option: '东港' }]);
    for (const option of ['西站', '南港', '北港', '东站', '内部值'])
      await assert.rejects(page.click({ ...station, option }), drift);
    for (const name of ['停用', '多选', '重复', '起点'])
      await assert.rejects(page.click({ ...station, name }), drift);
    await page.click({ ...station, option: '东港' });
    assert((await page.snapshot()).controls.every((o) => o.selected === '东港'));
  },
);

test(
  'a restore before the first snapshot also checks the total number of selectable actions',
  live,
  async (t) => {
    const page = await start(
      t,
      '<label>出发地<select><option>南站</option><option>北站</option>' +
        Array.from({ length: 60 }, (_, i) => '<option>站点 ' + i + '</option>').join('') +
        '</select></label>',
    );
    await assert.rejects(page.click(station), { code: 'LIMIT' });
  },
);

const miss = { code: 'SCENE_POINT', status: 409 };

test(
  'a point resolves a label, checkbox and nested button without dispatching coordinates',
  live,
  async (t) => {
    const page = await start(
      t,
      `
 <style>
 body{margin:0}
 input{position:absolute;left:14px;top:20px;margin:0;width:18px;height:18px}
 label{position:absolute;left:44px;top:10px;width:130px;height:32px}
 label span,button span{display:block;width:100%;height:100%}
 button{position:absolute;left:13px;top:60px;width:140px;height:38px}
 </style>
 <input type="checkbox" id="stock"><label for="stock"><span>只看可借</span></label>
 <button onclick="this.textContent=stock.checked?'选好了':'未筛选'"><span>飞鸟图鉴</span></button>`,
    );
    const first = await page.snapshot();
    const fromLabel = await page.point(65.5, 22.2, first.controls);
    assert.deepEqual(fromLabel, filter);
    assert.deepEqual(await page.point(20.3, 24.7, first.controls), filter);
    assert.deepEqual(await page.snapshot(), first, 'resolving a point cannot toggle the checkbox');
    await page.click(fromLabel);
    await assert.rejects(page.point(65, 22, first.controls), miss);
    const second = await page.snapshot();
    await assert.rejects(page.point(65, 22, first.controls), miss);
    const selected = await page.point(21.1, 72.5, second.controls);
    assert.deepEqual(selected, button('飞鸟图鉴'));
    await page.click(selected);
    assert.deepEqual((await page.snapshot()).controls, [
      { ...filter, checked: true },
      button('选好了'),
    ]);
  },
);

test(
  'a point uses the scrolled viewport and rejects overlays, links, other actions, ambiguity and stale choices',
  live,
  async (t) => {
    const page = await start(
      t,
      `
 <style>
 body{margin:0;height:3000px}
 label,button,.veil{position:absolute;left:10px;width:180px;height:34px;line-height:30px}
 label span,label a{display:inline-block;width:68px;height:32px}
 .veil{top:1130px;width:38px;z-index:2;background:silver}
 </style>
 <label aria-label="筛选" style="top:1010px"><input type="checkbox" aria-label="只看可借"><span>点我</span><a href="#else">链接</a></label>
 <label style="top:1070px">出发地<select><option>南站</option><option>北站</option></select></label>
 <button style="top:1130px">打开</button><div class="veil"></div>
 <button style="top:1200px">重复</button><button style="top:1240px">重复</button>
 <button style="top:1300px" disabled>不可用</button>
 <script>scrollTo(0,1000)</script>`,
    );
    const { controls } = await page.snapshot();
    assert(controls.some((c) => c.kind === 'select'));
    assert.deepEqual(await page.point(55, 20, controls), filter);
    for (const [x, y] of [
      [140, 18],
      [75, 80],
      [18, 145],
      [320, 200],
      [55, 215],
      [55, 259],
      [55, 320],
      [-0.1, 29],
      [10, -0.1],
      [390, 98],
      [11, 844],
      [NaN, 20],
      [Infinity, 0],
    ]) {
      await assert.rejects(page.point(x, y, controls), miss, 'miss at ' + x + ',' + y);
    }
    await assert.rejects(page.point(95, 144, [...controls, button('打开')]), miss);
    await assert.rejects(
      page.point(
        95,
        144,
        controls.filter((c) => c.kind !== 'button'),
      ),
      miss,
    );
    assert.deepEqual(await page.point(95, 144, controls), button('打开'));
  },
);

test('points never infer a target across a link or a malformed native label', live, async (t) => {
  const page = await start(
    t,
    `
 <style>body{margin:0}a,label,button{display:block;width:150px;height:36px;line-height:36px}</style>
 <a href="#other"><button>打开说明</button></a>
 <label><input type="checkbox" aria-label="其中之一"><input type="checkbox" aria-label="其中之二">两项</label>
 <button>可以选择</button>`,
  );
  const { controls } = await page.snapshot();
  assert(controls.some((c) => c.name === '打开说明'));
  await assert.rejects(page.point(65, 15, controls), miss);
  await assert.rejects(page.point(60, 55, controls), miss);
  assert.deepEqual(await page.point(75, 90, controls), button('可以选择'));
});
