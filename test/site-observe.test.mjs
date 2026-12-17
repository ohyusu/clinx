import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  linkSync,
  renameSync,
} from 'node:fs';
import { join, dirname } from 'node:path';
import { bytesHash } from '../dist/identity.js';
import { observeSite, recheckSite, validateSite } from '../dist/delivery/site-observe.js';
import { temp } from './helpers.mjs';

const browser = process.env.CLINX_TEST_DELIVERY_BROWSER || process.env.CLINX_BROWSER_EXECUTABLE;
const live = {
  timeout: 60000,
  skip: browser ? false : 'Set CLINX_BROWSER_EXECUTABLE for a live local site',
};
const signal = () => AbortSignal.timeout(25000);
const doc = '<!doctype html><meta charset=utf-8><h1>North</h1><footer>Guide</footer>';
const css = 'footer{color:navy}';
const js = "document.querySelector('h1').innerText='South'";
const direct = doc + '<link rel="stylesheet" href="/styles.css"><script src="place.js"></script>';
async function fixture(t) {
  const dir = realpathSync(temp(t));
  const roots = [join(dir, 'one', 'store'), join(dir, 'two', 'store')];
  for (const root of roots) mkdirSync(root, { recursive: true });
  const hits = [];
  const replies = new Map();
  const server = createServer((req, res) => {
    hits.push(req.url);
    const body = replies.get(req.url);
    if (typeof body === 'function') return body(req, res);
    assert.equal(req.headers.cookie, undefined);
    assert.equal(req.headers.authorization, undefined);
    if (body === undefined) return res.writeHead(404).end();
    const mime = req.url.endsWith('.css')
      ? 'text/css'
      : req.url.endsWith('.js')
        ? 'text/javascript'
        : 'text/html';
    res.writeHead(200, { 'Content-Type': mime }).end(body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const put = (name, text, place = 0) => {
    const file = join(roots[place], name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
  };
  const observe = (path = '/', s = signal()) =>
    observeSite({ site: base + path, browser, roots }, s);
  return { dir, roots, hits, replies, base, put, observe };
}
test('only literal local static entry URLs can be selected', () => {
  const base = 'http://127.0.0.1:7100';
  for (const path of ['', '/', '/x/', '/public/desk.html', '/start.htm'])
    assert.equal(validateSite(base + path).href, base + (path || '/'));
  assert.equal(validateSite('http://[::1]:13000/').hostname, '[::1]');
  for (const site of [
    'http://127.0.0.1/',
    'http://localhost:7100/',
    'https://127.0.0.1:7100/',
    'http://127.1:7100/',
    'http://somebody@127.0.0.1:7100/',
    ...[
      '/path',
      '/?x=1',
      '/?',
      '#tag',
      '/a/../',
      '//',
      '/password.html',
      '/dist/',
      '/.hidden/index.html',
      '/x%20y/',
    ].map((p) => base + p),
  ]) {
    assert.throws(() => validateSite(site), { code: 'SITE_URL' }, site);
  }
});
test(
  'a real browser identifies the one loaded source among equally named web projects',
  live,
  async (t) => {
    const { roots, put, replies, hits, base, observe } = await fixture(t);
    for (const n of [0, 1]) {
      put('web/public/stops/index.html', direct, n);
      put('web/public/styles.css', css, n);
      put('web/public/stops/place.js', n ? js : '/* other */', n);
      put('web/public/.ignored/stops/index.html', direct, n);
      put('dist/stops/index.html', direct, n);
      put('node_modules/stops/index.html', direct, n);
    }
    replies.set('/stops/', direct).set('/styles.css', css).set('/stops/place.js', js);
    const obs = await observe('/stops/');
    assert.equal(obs.root, roots[1]);
    assert.equal(obs.page, 'web/public/stops/index.html');
    assert.deepEqual(obs.controls, [
      { selector: 'h1', tag: 'h1', text: 'South' },
      { selector: 'footer', tag: 'footer', text: 'Guide' },
    ]);
    assert.equal(obs.files[0].path, '/stops/');
    assert.deepEqual(obs.files.map((f) => f.path).sort(), [...replies.keys()].sort());
    for (const item of obs.files)
      assert.equal(item.hash, bytesHash(readFileSync(join(obs.root, item.file))));
    assert.deepEqual(hits.sort(), [...replies.keys(), ...replies.keys()].sort());
    await recheckSite(obs, base + '/stops/', signal());
    assert.equal(hits.length, 9);
    const version = direct.replace('Guide', 'Keep');
    put(obs.page, version, 1);
    replies.set('/stops/', version);
    await assert.rejects(recheckSite(obs, base + '/stops/', signal()));
    obs.files[0].hash = bytesHash(version);
    await recheckSite(obs, base + '/stops/', signal());
    replies.set('/styles.css', 'footer{color:red}');
    await assert.rejects(recheckSite(obs, base + '/stops/', signal()), { code: 'SITE_CHANGED' });
  },
);

test(
  'hidden, ambiguous, sensitive and form text is never proposed for control selection',
  live,
  async (t) => {
    const { replies, put, observe } = await fixture(t);
    const html =
      doc +
      '<h2 hidden>Hidden</h2><h3 style="opacity:0">Transparent</h3><button>Repeat</button><button>Again</button><button id="choose">Choose</button><button id="again">Retry</button><p>user@example.test</p><h5>Token private</h5><label>Private<input value="personal"></label><summary aria-hidden="true">Off</summary>';
    put('start.htm', html);
    replies.set('/start.htm', html);
    const obs = await observe('/start.htm');
    assert.deepEqual(
      obs.controls.map((c) => [c.selector, c.text]),
      [
        ['h1', 'North'],
        ['footer', 'Guide'],
        ['button#choose', 'Choose'],
        ['button#again', 'Retry'],
      ],
    );
    assert(!JSON.stringify(obs).includes('user@example.test'));
    put('start.htm', '<button>Unique</button>');
    replies.set('/start.htm', '<button>Unique</button>');
    const buttonOnly = await observe('/start.htm');
    assert.deepEqual(buttonOnly.buttons, ['Unique']);
    put('start.htm', '<h1>Unique</h1>');
    replies.set('/start.htm', '<h1>Unique</h1>');
    await assert.rejects(observe('/start.htm'), { code: 'SITE_CONTROLS' });
  },
);
test(
  'short line breaks and named regions preserve independent control identities after a reorder',
  live,
  async (t) => {
    const { replies, put, observe } = await fixture(t);
    const north = '<section id="north"><h2>Board</h2><button>Keep</button></section>';
    const south = '<section id="south"><h2>Board</h2><button>Open</button></section>';
    const fixed =
      '<meta charset="utf-8"><h1>First<br><strong>Second</strong></h1>' +
      '<nav><a href="/">Outer</a></nav><footer>See <a href="/">Help</a></footer>';
    for (const regions of [north + south, south + north]) {
      put('index.html', fixed + regions);
      replies.set('/', fixed + regions);
      const visit = await observe();
      assert.deepEqual(Object.fromEntries(visit.controls.map((c) => [c.selector, c.text])), {
        h1: 'First\nSecond',
        'nav a': 'Outer',
        'footer a': 'Help',
        'section#north h2': 'Board',
        'section#south h2': 'Board',
        'section#north button': 'Keep',
        'section#south button': 'Open',
      });
    }
  },
);
test(
  'never fallback to positional matches or retain split sensitive text, hidden or ambiguous choices',
  live,
  async (t) => {
    const { replies, put, observe } = await fixture(t);
    const html =
      doc +
      '<section id="same"><h2>First</h2></section><section id="same"><h2>Second</h2></section>' +
      '<section id="west"><h2>One</h2><h2 hidden>Two</h2></section>' +
      '<section id="secret"><h2>Hidden context</h2></section>' +
      '<aside><h3>Pass<br>word</h3><h4>12<br>34</h4><h5>1<br>2<br>3<br>4</h5></aside>' +
      '<article><button>Same</button></article><article><button>Same</button></article>' +
      '<nav id="travel"><button id="dub">Go</button></nav><span id="dub">Retry</span>';
    put('index.html', html);
    replies.set('/', html);
    assert.deepEqual(
      (await observe()).controls.map((c) => c.selector),
      ['h1', 'footer'],
    );
  },
);
test(
  'no network on cancellation, unreadable scope, aliases, private files or linked candidates',
  live,
  async (t) => {
    const { roots, hits, observe, put, base, dir } = await fixture(t);
    put('.private/index.html', doc);
    put('private/index.html', doc);
    put('tests/.secret/index.html', doc);
    put('secrets/index.html', doc);
    put('private-keys/index.html', doc);
    put('target/index.html', doc);
    const out = join(dir, 'outside.html');
    writeFileSync(out, doc);
    symlinkSync(out, join(roots[0], 'index.html'));
    await assert.rejects(observe(), { code: 'SITE_MISMATCH' });
    await assert.rejects(
      observeSite({ browser, roots: [roots[0], roots[0]], site: base }, signal()),
      { code: 'SITE_CHANGED' },
    );
    linkSync(out, join(roots[1], 'index.html'));
    await assert.rejects(observe(), { code: 'SITE_CHANGED' });
    await assert.rejects(observe('/', AbortSignal.abort()), { code: 'SITE_STOPPED' });
    assert.deepEqual(hits, []);
  },
);
test(
  'a static site cannot silently pull in dynamic, unbound or cross-origin resources',
  live,
  async (t) => {
    const { put, replies, hits, observe } = await fixture(t);
    const other = await fixture(t);
    put('allowed.js', js);
    for (const [body, code] of [
      ['<script>fetch("/events")</script>', 'SITE_RESOURCE'],
      ['<script src="' + other.base + '/allowed.js"></script>', 'SITE_RESOURCE'],
      ['<img src="/private/report.png">', 'SITE_RESOURCE'],
      ['<script src="/missing.js"></script>', 'SITE_MISMATCH'],
      ['<script src="/allowed.js?v=1"></script>', 'SITE_RESOURCE'],
      ['<iframe src="/other.html"></iframe>', 'SITE_RESOURCE'],
    ]) {
      const html = doc + body;
      hits.length = 0;
      put('index.html', html);
      replies.set('/', html);
      await assert.rejects(observe(), { code });
      assert.deepEqual(hits, ['/']);
      assert.deepEqual(other.hits, []);
    }
  },
);
test(
  'mismatching browser bytes, redirects, oversized responses and unfinished reads fail closed',
  live,
  async (t) => {
    const { put, replies, hits, observe } = await fixture(t);
    const html = doc + '<script src="/app.js"></script>';
    put('index.html', html);
    put('app.js', js);
    replies.set('/', html);
    for (const [handler, code] of [
      [(req, res) => res.writeHead(302, { Location: '/different.js' }).end(), 'SITE_RESOURCE'],
      [
        (req, res) => res.writeHead(206, { 'Content-Type': 'text/javascript' }).end(js),
        'SITE_RESOURCE',
      ],
      [
        (req, res) => res.writeHead(200, { 'Content-Length': 5 * 1024 * 1024 }).end(),
        'SITE_BUDGET',
      ],
      [
        (req, res) =>
          res
            .writeHead(200, { 'Content-Type': 'text/javascript' })
            .end(req.headers['user-agent'] ? '/* old */' : js),
        'SITE_MISMATCH',
      ],
      [
        (req, res) =>
          res
            .writeHead(200, { 'Content-Type': 'text/javascript' })
            .end(req.headers['user-agent'] ? js : '/* old */'),
        'SITE_CHANGED',
      ],
    ]) {
      replies.set('/app.js', handler);
      await assert.rejects(observe(), { code });
    }
    assert(!hits.includes('/different.js'));
    const ready = Promise.withResolvers();
    const stop = new AbortController();
    replies.set('/app.js', (_req, res) => {
      res.writeHead(200);
      res.write(js);
      ready.resolve();
    });
    const run = observe('/', stop.signal);
    await Promise.race([ready.promise, run]);
    stop.abort();
    await assert.rejects(run, { code: 'SITE_STOPPED' });
  },
);
test(
  'rechecking the selected site notices a new exact candidate, changed paths and a replaced public directory',
  live,
  async (t) => {
    const { put, replies, hits, observe, base, roots } = await fixture(t);
    put('public/index.html', doc);
    replies.set('/', doc);
    const obs = await observe();
    const count = hits.length;
    await assert.rejects(recheckSite(obs, base + '/other.html', signal()), {
      code: 'SITE_CHANGED',
    });
    await assert.rejects(recheckSite({ ...obs, page: 'different.html' }, base, signal()), {
      code: 'SITE_CHANGED',
    });
    await assert.rejects(
      recheckSite(
        {
          ...obs,
          files: [
            ...obs.files,
            { path: '/private/x.js', file: 'public/private/x.js', hash: bytesHash(js) },
          ],
        },
        base,
        signal(),
      ),
      { code: 'SITE_CHANGED' },
    );
    const dup = put('index.html', doc, 1);
    await assert.rejects(recheckSite(obs, base, signal()), { code: 'SITE_AMBIGUOUS' });
    assert.equal(hits.length, count);
    await assert.rejects(observe(), { code: 'SITE_AMBIGUOUS' });
    rmSync(dup);
    renameSync(join(roots[0], 'public'), join(roots[0], '.old'));
    put('public/index.html', doc);
    await assert.rejects(recheckSite(obs, base, signal()), { code: 'SITE_CHANGED' });
  },
);
test(
  'a checkout change during the last network read cannot keep its old binding',
  live,
  async (t) => {
    const { put, replies, observe, base } = await fixture(t);
    put('index.html', doc);
    replies.set('/', doc);
    const obs = await observe();
    replies.set('/', (_req, res) => {
      put('index.html', '<h1>An unrelated edit</h1>');
      res.writeHead(200, { 'Content-Type': 'text/html' }).end(doc);
    });
    await assert.rejects(recheckSite(obs, base, signal()), { code: 'SITE_MISMATCH' });
  },
);

test(
  'a page and assets split across two checkouts cannot be spliced into one observation',
  live,
  async (t) => {
    const { put, replies, observe } = await fixture(t);
    for (const index of [0, 1]) {
      put('index.html', direct, index);
      put('place.js', index ? js : '/* stale script */', index);
      put('styles.css', index ? 'footer{color:gray}' : css, index);
    }
    replies.set('/', direct).set('/styles.css', css).set('/place.js', js);
    await assert.rejects(observe(), { code: 'SITE_MISMATCH' });
  },
);
