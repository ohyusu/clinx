import { get, type IncomingMessage } from 'node:http';
import type { Page, Request, Route } from 'playwright-core';
import { bytesHash, Fault } from '../identity.js';
import { limit, staticPath } from './site-files.js';
import { parseFlowJson, sampleRequest } from './flow-json.js';
import type { FlowVisit } from './flow-observe.js';

const invalid = () =>
  new Fault(
    'FLOW_RESOURCE',
    '只允许已选本机页面的静态资源及指定接口的单次同源 GET。请核对请求、响应和重定向。',
    409,
  );
const service = () =>
  new Fault(
    'FLOW_SERVICE',
    '请确认每次请求都返回完整 JSON，以及同一版本的 X-Build 和 X-Instance。',
    409,
  );
const changed = () =>
  new Fault('FLOW_CHANGED', '服务版本或运行实例已变化。请核对服务后重新读取页面。', 409);
const differentAssets = () =>
  new Fault('FLOW_CHANGED', '入口或静态资源的路径、数量或版本已变化。请重新读取页面。', 409);
const routeMismatch = () =>
  new Fault(
    'FLOW_RESOURCE',
    '请求路径与指定接口不一致。请核对接口路径，且仅使用同源 GET 请求。',
    409,
  );
const ambiguous = () =>
  new Fault('FLOW_REQUEST', '本次操作没有唯一的接口请求。请检查重复加载或其他自动请求。', 409);
const budget = () => new Fault('FLOW_BUDGET', '页面请求或响应超出观察上限。', 409);
export function checkFlowApi(site: URL, path: string) {
  if (
    typeof path !== 'string' ||
    path.length > 400 ||
    path === site.pathname ||
    !/^\/[a-z0-9_-][a-z0-9._-]*(?:\/[a-z0-9_-][a-z0-9._-]*){0,11}$/i.test(path) ||
    staticPath(path) ||
    /\.html?$/i.test(path)
  )
    throw routeMismatch();
}

// Chromium remains offline. Relay only public content negotiation and a short
// view hint, never credentials, cookies, arbitrary headers, bodies or redirects.
export async function publicHeaders(request: Request, api: boolean) {
  const headers: Record<string, string> = { 'accept-encoding': 'identity' };
  const all = await request.allHeaders();
  for (const [key, value] of Object.entries(all)) {
    if (
      [
        'user-agent',
        'accept',
        'accept-language',
        'sec-fetch-dest',
        'sec-fetch-mode',
        'sec-fetch-site',
      ].includes(key)
    )
      headers[key] = value;
    else if (api && key === 'x-view' && /^[a-z][a-z0-9_-]{0,31}$/i.test(value))
      headers[key] = value;
    else if (
      ![
        'host',
        'connection',
        'accept-encoding',
        'cache-control',
        'pragma',
        'referer',
        'origin',
        'upgrade-insecure-requests',
        'priority',
      ].includes(key) &&
      !key.startsWith('sec-ch-ua')
    )
      throw invalid();
  }
  const kind = request.resourceType();
  if (!api) headers['sec-fetch-dest'] ??= kind === 'stylesheet' ? 'style' : kind;
  return headers;
}

type Step = {
  request?: string;
  body?: unknown;
  gate?: () => Promise<boolean>;
  received: Map<Request, string>;
};
const step = (): Step => ({ received: new Map() });
export async function flowNetwork(page: Page, url: URL, opts: FlowVisit, signal: AbortSignal) {
  const assets: { path: string; hash: string }[] = [];
  const seen = new Set<string>();
  const expected = opts.expected;
  const approved = expected && new Map(expected.assets.map((a) => [a.path, a.hash]));
  const context = page.context();
  let error: Fault | undefined;
  let phase: Step | undefined = step();
  let sealed = false;
  let build = '',
    instance = '',
    started = 0,
    pending = 0,
    total = 0,
    last = Date.now();
  const fail = () => {
    error ??= invalid();
  };
  const guard = () => {
    signal.throwIfAborted();
    if (error) throw error;
    opts.authorize();
  };
  context.on('page', fail);
  page.on('frameattached', fail);
  page.on('pageerror', fail);
  page.on('crash', fail);
  page.on('worker', fail);
  page.on('requestfailed', fail);
  page.on('download', fail);
  page.on('dialog', (d) => {
    fail();
    void d.dismiss().catch(() => {});
  });
  await context.routeWebSocket('**/*', (socket) => {
    fail();
    void socket.close().catch(() => {});
  });
  async function read(path: string, request: Request, api: boolean) {
    const headers = await publicHeaders(request, api);
    guard();
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      get(url.origin + path, { agent: false, signal, headers }, resolve).once('error', reject);
    });
    try {
      const h = response.headers;
      if (
        response.statusCode !== 200 ||
        ['content-range', 'set-cookie', 'location', 'refresh', 'trailer'].some(
          (k) => h[k] !== undefined,
        ) ||
        (h['content-encoding'] && h['content-encoding'] !== 'identity')
      )
        throw invalid();
      const size = api ? 32768 : limit;
      if (Number(h['content-length']) > size) throw budget();
      const chunks: Buffer[] = [];
      let length = 0;
      for await (const chunk of response) {
        length += chunk.length;
        total += chunk.length;
        if (length > size || total > 16 * 1024 * 1024) throw budget();
        chunks.push(chunk);
      }
      if (!response.complete) throw invalid();
      const forwarded: Record<string, string> = {};
      for (const [key, value] of Object.entries(h))
        if (
          !['connection', 'content-length', 'transfer-encoding', 'keep-alive', 'trailer'].includes(
            key,
          ) &&
          typeof value === 'string'
        )
          forwarded[key] = value;
      guard();
      return { headers: forwarded, body: Buffer.concat(chunks) };
    } finally {
      response.destroy();
    }
  }
  async function relay(route: Route) {
    pending++;
    const current = phase;
    try {
      guard();
      if (sealed)
        throw new Fault(
          'FLOW_RESOURCE',
          '详情触发了额外请求，已阻止访问。只支持无需联网的页面内操作。',
          409,
        );
      if (++started > 32) throw budget();
      const request = route.request(),
        kind = request.resourceType();
      const target = new URL(request.url()),
        path = target.pathname;
      if (
        !current ||
        target.href !== url.origin + path + target.search ||
        request.method() !== 'GET' ||
        request.postDataBuffer() ||
        request.frame() !== page.mainFrame() ||
        request.redirectedFrom()
      )
        throw invalid();
      const api = kind === 'fetch' || kind === 'xhr';
      let resource = path;
      if (api) {
        if (!assets.length || path !== opts.apiPath) throw routeMismatch();
        if (current.request) throw ambiguous();
        resource = sampleRequest(path + target.search, opts.apiPath);
        current.request = resource;
        if (current.gate && !(await current.gate())) throw ambiguous();
      } else {
        if (
          current.gate ||
          target.search ||
          (started === 1
            ? kind !== 'document' || path !== url.pathname
            : !staticPath(path, kind) || path === opts.apiPath)
        )
          throw invalid();
        if (approved && !approved.has(path)) throw differentAssets();
        if (started !== 1) await opts.allowAsset(path, kind);
      }
      if (seen.has(resource)) throw ambiguous();
      seen.add(resource);
      const response = await read(resource, request, api);
      const hash = bytesHash(response.body);
      if (api) {
        const h = response.headers,
          version = h['x-build'],
          worker = h['x-instance'];
        if (
          !version ||
          !/^[0-9a-f]{64}$/.test(version) ||
          !worker ||
          !/^[-a-zA-Z0-9_.:]{1,240}$/.test(worker) ||
          !/^application\/(?:[\w.-]+\+)?json(?:\s*;|$)/i.test(h['content-type'] ?? '')
        )
          throw service();
        if (
          (build && (build !== version || instance !== worker)) ||
          (expected && (expected.build !== version || expected.instance !== worker))
        )
          throw changed();
        build = version;
        instance = worker;
        try {
          current.body = parseFlowJson(
            new TextDecoder('utf8', { fatal: true }).decode(response.body),
          );
        } catch (e) {
          throw e instanceof Fault ? e : service();
        }
      } else {
        if (approved && approved.get(path) !== hash) throw differentAssets();
        assets.push({ path, hash });
      }
      guard();
      current.received.set(request, hash);
      await route.fulfill(response);
    } catch (e) {
      error ??= e instanceof Fault ? e : invalid();
      await route.abort().catch(() => {});
    } finally {
      pending--;
      last = Date.now();
    }
  }
  await context.route('**/*', relay);
  function begin(gate: () => Promise<boolean>) {
    guard();
    if (phase || pending || sealed) throw ambiguous();
    phase = { ...step(), gate };
    last = Date.now();
  }
  async function finish(required: boolean) {
    const current = phase;
    if (!current) throw ambiguous();
    const deadline = Date.now() + 4000;
    do {
      guard();
      if (Date.now() > deadline) throw ambiguous();
      await page.waitForTimeout(30);
    } while (
      pending ||
      Date.now() - last < (current.request ? 150 : 350) ||
      (required && !current.request)
    );
    phase = undefined;
    guard();
    if (expected && expected.assets.length !== assets.length) throw differentAssets();
    if (page.url() !== url.href) throw invalid();
    for (const [request, hash] of current.received) {
      const response = await request.response();
      if (
        !response ||
        response.status() !== 200 ||
        (await response.finished()) ||
        bytesHash(await response.body()) !== hash
      )
        throw invalid();
    }
    if (!current.gate) page.on('framenavigated', fail);
    guard();
    return { request: current.request, body: current.body };
  }
  function localOnly() {
    guard();
    if (phase || pending) throw ambiguous();
    sealed = true;
  }
  return { guard, begin, finish, localOnly, identity: () => ({ assets, build, instance }) };
}
