import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { ensure, Fault } from '../identity.js';
import { errorDetails, render } from '../output.js';
import { reviewSession, type ReviewAPI, type ReviewOptions } from './session.js';
import { z } from 'zod';
import { isAbsolute } from 'node:path';

const files = new Map([
  ['/', ['revisit.html', 'text/html']],
  ['/revisit.js', ['revisit.js', 'text/javascript']],
  ['/revisit.css', ['revisit.css', 'text/css']],
]);
async function readBody(req: IncomingMessage) {
  ensure(
    req.headers['content-type']?.split(';')[0] === 'application/json',
    'INPUT',
    'JSON required',
  );
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    ensure(size <= 32 * 1024, 'LIMIT', 'Request too large', 413);
    chunks.push(part);
  }
  return JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)),
  ) as unknown;
}
export async function serveRevisit(api: ReviewAPI, options: ReviewOptions) {
  const session = await reviewSession(api, options);
  const token = randomBytes(32).toString('base64url');
  let origin = '';
  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    ensure(
      origin &&
        req.headers.host === new URL(origin).host &&
        (!req.headers.origin || req.headers.origin === origin),
      'ORIGIN',
      'Origin mismatch',
      403,
    );
    const path = req.url ?? '';
    const item = files.get(path);
    if (item && req.method === 'GET') {
      res.setHeader('Content-Type', item[1] + '; charset=utf-8');
      return res.end(await readFile(new URL('../../web/' + item[0], import.meta.url)));
    }
    ensure(
      req.headers.authorization === 'Bearer ' + token,
      'PRIVATE',
      '请重新打开命令提供的本机私有链接。',
      401,
    );
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (path === '/api/state' && req.method === 'GET')
      return res.end(JSON.stringify(await session.request()));
    if (path === '/api/action' && req.method === 'POST') {
      ensure(req.headers.origin === origin, 'ORIGIN', 'Origin mismatch', 403);
      return res.end(JSON.stringify(await session.request(await readBody(req))));
    }
    throw new Fault('ROUTE', 'Not found', 404);
  }
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (req, res) => {
    void handle(req, res).catch((e) => {
      if (res.headersSent || res.destroyed) return;
      const { code, message, status } = errorDetails(e, true);
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ code, message }));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  ensure(
    address && typeof address !== 'string',
    'ADDRESS',
    'Cannot bind the private review endpoint',
  );
  const port = address.port;
  origin = 'http://127.0.0.1:' + port;
  let end!: () => void;
  const closed = new Promise<void>((yes) => {
    end = yes;
  });
  let stopping = false;
  const close = () => {
    if (!stopping) {
      stopping = true;
      clearTimeout(timer);
      const terminated = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      void Promise.allSettled([terminated, session.close()]).then(end);
    }
    return closed;
  };
  const timer = setTimeout(close, Math.max(1, session.expiry - Date.now()));
  return { url: origin + '/#' + token, port, close, closed };
}

export async function runRevisit(api: ReviewAPI, [, work, ...rest]: string[], json: boolean) {
  const values = new Map<string, string>();
  for (let i = 0; i < rest.length; i += 2) {
    const k = rest[i]!,
      v = rest[i + 1];
    ensure(
      [
        '--event',
        '--candidate',
        '--check',
        '--combination',
        '--issue',
        '--browser',
        '--width',
        '--height',
      ].includes(k) &&
        !values.has(k) &&
        v &&
        !v.startsWith('--'),
      'INPUT',
      'Check options with clinx artifact help',
    );
    values.set(k, v);
  }
  const positive = z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .pipe(z.int().positive());
  const event = positive.parse(values.get('--event'));
  const browser = values.get('--browser') ?? process.env.CLINX_BROWSER_EXECUTABLE;
  ensure(
    work && browser && isAbsolute(browser),
    'INPUT',
    'Supply the work ID and the absolute path of an approved Chromium executable via --browser or CLINX_BROWSER_EXECUTABLE',
  );
  const issue = values.get('--issue');
  const check = values.get('--check'),
    combination = values.get('--combination');
  ensure(
    issue
      ? !check && !combination && !values.has('--width') && !values.has('--height')
      : check && combination,
    'INPUT',
    'Use --issue alone or choose --check and --combination',
  );
  const candidate = values.get('--candidate');
  const review = await serveRevisit(
    api,
    issue
      ? { work, event, browser, issue, candidate }
      : {
          work,
          candidate,
          event,
          browser,
          check: check!,
          combination: combination!,
          width: positive.parse(values.get('--width') ?? '390'),
          height: positive.parse(values.get('--height') ?? '844'),
        },
  );
  const stop = () => {
    void review.close();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    process.stdout.write(
      render(json ? { url: review.url, port: review.port } : review.url, json) + '\n',
    );
    await review.closed;
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    await review.close();
  }
}
