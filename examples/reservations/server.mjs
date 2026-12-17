import { fork } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { book, cancel, state } from './store.mjs';

const instance = randomUUID();
const exercise = process.env.ROOM_EXERCISE === 'isolated';
const keys = exercise
  ? JSON.parse(process.env.ROOM_KEYS)
  : [randomBytes(24).toString('hex'), randomBytes(24).toString('hex')];
if (
  !Array.isArray(keys) ||
  keys.length !== 2 ||
  keys.some((v) => !/^\w{32,96}$/.test(v)) ||
  keys[0] === keys[1]
)
  throw Error('Invalid exercise identities');
const assets = new Map(
  [
    ['/', ['index.html', 'text/html']],
    ['/screen.css', ['screen.css', 'text/css']],
    ['/screen.mjs', ['screen.mjs', 'text/javascript']],
  ].map(([url, [path, type]]) => [url, [readFileSync(new URL(path, import.meta.url)), type]]),
);
const app = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
  );
  res.setHeader('X-Room-Instance', instance);
  const send = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  try {
    if (req.headers.host !== '127.0.0.1:' + app.address().port) return send(400, { error: 'host' });
    const asset = assets.get(req.url);
    if (req.method === 'GET' && asset) {
      res.writeHead(200, { 'content-type': asset[1] + '; charset=utf-8' });
      res.end(asset[0]);
      return;
    }
    const owner = ['Robin', 'Sage'][
      keys.findIndex((key) => req.headers.authorization === 'Bearer ' + key)
    ];
    if (!owner) return send(401, { error: 'identity' });
    if (req.url === '/api/state' && req.method === 'GET') return send(200, state(owner));
    if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json')
      return send(400, { error: 'input' });
    let text = '';
    for await (const part of req) {
      text += part;
      if (text.length > 4096) return send(413, { error: 'size' });
    }
    let input;
    try {
      input = JSON.parse(text);
    } catch {
      return send(400, { error: 'invalid' });
    }
    if (!input || typeof input !== 'object') return send(400, { error: 'invalid' });
    if (req.url === '/api/book') return send(...book(owner, input));
    if (req.url === '/api/cancel') return send(...cancel(input.id, owner));
    send(404, { error: 'unknown' });
  } catch {
    send(500, { error: 'storage' });
  }
});
app.listen(0, '127.0.0.1', () => {
  const base = 'http://127.0.0.1:' + app.address().port;
  if (exercise) {
    console.log(JSON.stringify({ base, instance }));
    return;
  }
  const worker = fork(new URL('worker.mjs', import.meta.url), ['serve']);
  worker.on('exit', () => {
    console.error('Credit worker stopped. Restart to resume.');
    app.close();
  });
  console.log('Private local demo links for two synthetic members. Keep these links local.');
  console.log('Robin  ' + base + '/#' + keys[0] + '\nSage   ' + base + '/#' + keys[1]);
});
