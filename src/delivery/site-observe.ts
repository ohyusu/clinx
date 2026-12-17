import { lstat, realpath } from 'node:fs/promises';
import { get, type IncomingMessage } from 'node:http';
import { isAbsolute } from 'node:path';
import type { Page, Request, Route } from 'playwright-core';
import { bytesHash, digest, ensure, Fault } from '../identity.js';
import {
  changed,
  directories,
  indexSite,
  limit,
  pageName,
  sourcesFor,
  staticPath,
  validateSite,
  type SiteSource,
} from './site-files.js';

import {
  clickSiteButton,
  validButtonName,
  validResultSelector,
  validResultText,
  siteButtons,
  siteResults,
  type SiteResult,
} from './site-actions.js';
import {
  type DetailField,
  siteDetails,
  openSiteDetails,
  detailFields,
  validDetailsName,
} from './site-details.js';
export { validateSite };
export interface SiteControl {
  selector: string;
  text: string;
  tag: string;
}
type File = { path: string; file: string; hash: string };
export interface SiteObservation {
  site: string;
  root: string;
  page: string;
  files: File[];
  controls: SiteControl[];
  buttons: string[];
  disclosures: string[];
  results: (SiteResult | DetailField)[];
  sources: SiteSource[];
  directories: string;
}
type Options = {
  site: string;
  browser: string;
  steps?: string[];
  expanded?: string;
  roots: string[];
  reviewed?: { root: string; files: File[] };
  beforeLaunch?: () => void;
  authorize?: () => void;
};
const budget = () =>
  new Fault('SITE_BUDGET', '站点核对超过时间或资源上限。请缩小范围或手动指定交付方案。', 409);
const unsupported = () =>
  new Fault(
    'SITE_RESOURCE',
    '只支持工程内直接提供的静态文件。请检查动态请求、跳转、外部资源或页面脚本错误。',
    409,
  );

async function bounded<T>(external: AbortSignal, work: (s: AbortSignal) => Promise<T>) {
  const stop = new AbortController();
  const signal = AbortSignal.any([external, stop.signal, AbortSignal.timeout(18000)]);
  try {
    signal.throwIfAborted();
    const result = await work(signal);
    signal.throwIfAborted();
    return result;
  } catch (error) {
    if (external.aborted) throw new Fault('SITE_STOPPED', '已停止站点核对。', 409);
    if (signal.aborted) throw budget();
    if (error instanceof Fault) throw error;
    throw changed();
  } finally {
    stop.abort();
  }
}

// A single-hop GET for a locally matched path. Compare a browser's public
// content negotiation with an independent direct read. Never forward cookies,
// custom headers, page-controlled data, authorization or redirects.
function reader(origin: string, signal: AbortSignal, authorize?: () => void) {
  let total = 0;
  return async (path: string, request?: Request) => {
    signal.throwIfAborted();
    try {
      const headers: Record<string, string> = { 'accept-encoding': 'identity' };
      if (request) {
        const all = await request.allHeaders();
        if (all.cookie || all.authorization) throw unsupported();
        for (const key of [
          'user-agent',
          'accept',
          'accept-language',
          'sec-fetch-dest',
          'sec-fetch-mode',
          'sec-fetch-site',
        ])
          if (all[key]) headers[key] = all[key];
        // Interception can precede Chromium attaching Sec-Fetch-Dest.
        // Preserve content negotiation for the actual resource type.
        const kind = request.resourceType();
        if (['document', 'script', 'stylesheet', 'image', 'font'].includes(kind))
          headers['sec-fetch-dest'] ??= kind === 'stylesheet' ? 'style' : kind;
      }
      authorize?.();
      const response = await new Promise<IncomingMessage>((resolve, reject) => {
        get(origin + path, { agent: false, signal, headers }, resolve).once('error', reject);
      });
      try {
        const h = response.headers;
        if (
          response.statusCode !== 200 ||
          h['content-range'] ||
          h['set-cookie'] ||
          h['location'] ||
          h['refresh'] ||
          (h['content-encoding'] && h['content-encoding'] !== 'identity')
        )
          throw unsupported();
        if (Number(h['content-length']) > limit) throw budget();
        const headers: Record<string, string> = {};
        for (const [key, value] of Object.entries(h)) {
          if (
            ['connection', 'content-length', 'transfer-encoding', 'keep-alive', 'trailer'].includes(
              key,
            )
          )
            continue;
          if (typeof value === 'string') headers[key] = value;
        }
        const chunks: Buffer[] = [];
        let length = 0;
        for await (const chunk of response) {
          total += chunk.length;
          length += chunk.length;
          if (length > limit || total > 16 * 1024 * 1024) throw budget();
          chunks.push(chunk);
        }
        if (!response.complete) throw unsupported();
        authorize?.();
        return { headers, body: Buffer.concat(chunks) };
      } finally {
        response.destroy();
      }
    } catch (error) {
      if (error instanceof Fault) throw error;
      throw new Fault('SITE_RESOURCE', '无法完整读取站点，请检查本机服务和入口。', 409);
    }
  };
}

// Use the same visible, trimmed text as the delivery probe. Restrict the
// returned data to short labels. Never return markup, fields or the page body.
async function labels(page: Page) {
  const tags = 'h1,h2,h3,h4,h5,h6,header,footer,button,a,p,label,legend,summary';
  const list = await page.locator(tags).evaluateAll((items, all) => {
    if (items.length > 512) return [];
    const rows = [];
    for (const item of items) {
      const node = item as unknown as {
        localName: string;
        id: string;
        innerText: string;
        ownerDocument: { querySelectorAll(q: string): unknown[] };
        checkVisibility(opts: Record<string, boolean>): boolean;
        getBoundingClientRect(): { width: number; height: number };
        closest(q: string): { localName: string; id: string } | null;
        querySelector(q: string): unknown;
      };
      if (
        !node.checkVisibility({
          checkOpacity: true,
          checkVisibilityCSS: true,
          contentVisibilityAuto: true,
        }) ||
        node.closest('[aria-hidden=true],[contenteditable],[hidden]') ||
        node.querySelector(all + ',input,textarea,select,script,style,[hidden],[aria-hidden=true]')
      )
        continue;
      const rect = node.getBoundingClientRect();
      const text = node.innerText?.trim();
      const tag = node.localName;
      if (!text || text.length > 80 || !(rect.width > 0 && rect.height > 0)) continue;
      const d = node.ownerDocument;
      let selector = tag;
      if (d.querySelectorAll(tag).length !== 1) {
        // Repeated controls must remain addressable after a reorder. Never
        // derive a selector from text, an array index or a generated class.
        const named = (id: string) =>
          /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/.test(id) && d.querySelectorAll('#' + id).length === 1;
        if (node.id) {
          if (!named(node.id)) continue;
          selector += '#' + node.id;
        } else {
          const region = node.closest('section,article,aside,nav,main,header,footer');
          if (!region || region === node) continue;
          let scope = region.localName;
          if (region.id) {
            if (!named(region.id)) continue;
            scope += '#' + region.id;
          } else if (d.querySelectorAll(scope).length !== 1) continue;
          selector = scope + ' ' + tag;
          if (d.querySelectorAll(selector).length !== 1) continue;
        }
      }
      rows.push({ selector, text, tag });
    }
    return rows;
  }, tags);
  const controls: SiteControl[] = [];
  for (const row of list) {
    if (
      !tags.split(',').includes(row.tag) ||
      !validResultSelector(row.selector) ||
      row.selector.split(' ').at(-1)?.split('#')[0] !== row.tag ||
      !validResultText(row.text)
    )
      continue;
    if (controls.length >= 64) throw budget();
    if ((await page.locator(row.selector).count()) === 1) controls.push(row);
  }
  return controls;
}

type Bytes = { path: string; hash: string };
async function loadPage(page: Page, url: URL, serve: ReturnType<typeof reader>) {
  const context = page.context();
  let error: Fault | undefined,
    started = 0;
  const received = new Map<Request, Bytes>();
  const failed = () => {
    error ??= unsupported();
  };
  context.on('page', failed);
  page.on('pageerror', failed);
  page.on('frameattached', failed);
  page.on('worker', failed);
  page.on('crash', failed);
  page.on('download', failed);
  page.on('requestfailed', failed);
  page.on('dialog', (d) => {
    failed();
    void d.dismiss().catch(() => {});
  });
  await context.routeWebSocket('**/*', (socket) => {
    failed();
    void socket.close().catch(() => {});
  });
  let chain = Promise.resolve(),
    closed = false;
  const relay = async (route: Route) => {
    try {
      const request = route.request();
      const kind = request.resourceType();
      const target = new URL(request.url());
      const path = target.pathname;
      if (
        closed ||
        error ||
        target.href !== url.origin + path ||
        request.method() !== 'GET' ||
        request.redirectedFrom() ||
        request.frame() !== page.mainFrame() ||
        (!received.size ? kind !== 'document' || path !== url.pathname : !staticPath(path, kind))
      )
        throw unsupported();
      const response = await serve(path, request);
      received.set(request, { path, hash: bytesHash(response.body) });
      await route.fulfill(response);
    } catch (e) {
      error ??= e instanceof Fault ? e : unsupported();
      await route.abort().catch(() => {});
    }
  };
  await context.route('**/*', (route) => {
    if (++started > 32) {
      error ??= budget();
      return route.abort().catch(() => {});
    }
    chain = chain.then(() => relay(route));
    return chain;
  });
  try {
    const nav = await page.goto(url.href, { waitUntil: 'load' });
    if (nav?.status() !== 200 || page.url() !== url.href) failed();
    if (error) throw error;
    await page.waitForTimeout(125);
    if (error) throw error;
    const verified: Bytes[] = [];
    for (const [request, item] of received) {
      const response = await request.response();
      if (
        !response ||
        response.status() !== 200 ||
        (await response.finished()) ||
        bytesHash(await response.body()) !== item.hash
      )
        throw unsupported();
      verified.push(item);
    }
    if (error) throw error;
    if (
      page.url() !== url.href ||
      !verified.length ||
      verified.length !== started ||
      new Set(verified.map((f) => f.path)).size !== started
    )
      throw unsupported();
    closed = true;
    page.on('framenavigated', failed);
    const check = () => {
      if (error) throw error;
      if (page.isClosed() || page.url() !== url.href || verified.length !== started)
        throw unsupported();
    };
    return { verified, check };
  } catch (e) {
    throw error ?? (e instanceof Fault ? e : unsupported());
  }
}

async function confirm(
  obs: SiteObservation,
  url: URL,
  signal: AbortSignal,
  online: boolean,
  authorize?: () => void,
) {
  const homepage = pageName(url.pathname);
  if (
    obs.site !== url.href ||
    obs.files.length < 1 ||
    obs.files.length > 32 ||
    obs.files[0]?.file !== obs.page ||
    new Set(obs.files.map((f) => f.path)).size !== obs.files.length ||
    digest(await sourcesFor(obs.sources.map((s) => s.root))) !== digest(obs.sources)
  )
    throw changed();
  const index = await indexSite(obs.sources, homepage, signal);

  for (const [i, item] of obs.files.entries()) {
    const { path, hash } = item;
    if (i === 0 ? path !== url.pathname : !staticPath(path)) throw changed();
    const local = await index.matching(i ? path.slice(1) : homepage);
    local(hash);
  }
  const { root, prefix } = index.unique();
  if (
    obs.root !== root ||
    obs.files.some((f, i) => f.file !== prefix + (i ? f.path.slice(1) : homepage)) ||
    (await directories(root, obs.files)) !== obs.directories
  )
    throw changed();
  if (online) {
    const read = reader(url.origin, signal, authorize);
    for (const { path, hash } of obs.files)
      if (bytesHash((await read(path)).body) !== hash) throw changed();
    // Neither the checkout nor an equally named candidate may have changed
    // while waiting for the server to finish responding.
    await confirm(obs, url, signal, false);
  }
}

/** Call only after opt-in to this browser and site. No project or host commands. */
export async function observeSite(options: Options, signal: AbortSignal): Promise<SiteObservation> {
  return bounded(signal, async (s) => {
    const url = validateSite(options.site);
    const sources = await sourcesFor(options.roots);
    const homepage = pageName(url.pathname);
    const index = await indexSite(sources, homepage, s);
    const steps = reviewSteps(options.steps, options.reviewed?.files, url, options.expanded);
    const trial = !!(steps.length || options.expanded);
    const read = reader(url.origin, s, options.authorize);
    const serve = async (path: string, request?: Request) => {
      const expected = options.reviewed?.files.find((f) => f.path === path);
      if (options.reviewed && !expected) throw changed();
      const local = await index.matching(path === url.pathname ? homepage : path.slice(1));
      options.authorize?.();
      const response = await read(path, request);
      const hash = bytesHash(response.body);
      if (expected && hash !== expected.hash) throw changed();
      local(hash);
      options.authorize?.();
      return response;
    };
    const file = options.browser;
    const path = isAbsolute(file) ? await realpath(file).catch(() => null) : null;
    const info = path ? await lstat(path).catch(() => null) : null;
    ensure(
      path && info?.isFile() && info.mode & 0o111,
      'SITE_BROWSER',
      '请选择可信的本机 Chromium 可执行文件。',
    );
    const { chromium } = await import('playwright-core');
    s.throwIfAborted();
    options.beforeLaunch?.();
    options.authorize?.();
    const browser = await chromium
      .launch({ executablePath: path, timeout: 7000, headless: true })
      .catch(() => {
        throw new Fault('SITE_BROWSER', '无法启动所选 Chromium，请检查浏览器。', 409);
      });
    const cancel = () => {
      void browser.close().catch(() => {});
    };
    s.addEventListener('abort', cancel, { once: true });
    try {
      s.throwIfAborted();
      // The context stays offline. The relay supplies verified files only.
      const context = await browser.newContext({
        offline: true,
        serviceWorkers: 'block',
        acceptDownloads: false,
      });
      const page = await context.newPage();
      const { verified, check } = await loadPage(page, url, serve);
      const { root, prefix } = index.unique();
      const files = verified.map(({ path, hash }, i) => ({
        path,
        file: prefix + (i ? path.slice(1) : homepage),
        hash,
      }));
      if (
        options.reviewed &&
        (options.reviewed.root !== root ||
          files.length !== options.reviewed.files.length ||
          files.some(
            ({ path, file }) =>
              !options.reviewed!.files.some((f) => f.path === path && f.file === file),
          ))
      )
        throw changed();
      options.authorize?.();
      const obs: SiteObservation = {
        site: url.href,
        root,
        page: files[0]!.file,
        files,
        controls: [],
        buttons: [],
        disclosures: [],
        results: [],
        sources,
        directories: await directories(root, files),
      };
      const guard = () => {
        s.throwIfAborted();
        check();
        options.authorize?.();
      };
      if (trial) await confirm(obs, url, s, true, guard);
      const view = await interact(page, steps, guard, options.expanded);
      if (
        !trial &&
        (view.controls.length === 0 ||
          (view.controls.length < 2 && !view.buttons.length && !view.disclosures.length))
      )
        throw new Fault(
          'SITE_CONTROLS',
          '需要两处可辨认的短文字，或一处保护文字和一个可试按的按钮或可展开的详情。',
          409,
        );
      Object.assign(obs, view);
      await context.close();
      await confirm(obs, url, s, !trial, options.authorize);
      options.authorize?.();
      return obs;
    } finally {
      s.removeEventListener('abort', cancel);
      await browser.close().catch(() => {});
    }
  });
}

export async function recheckSite(
  obs: SiteObservation,
  site: string,
  signal: AbortSignal,
): Promise<void> {
  return bounded(signal, (s) => confirm(obs, validateSite(site), s, true));
}

function reviewSteps(
  steps: string[] | undefined,
  files: Bytes[] | undefined,
  url: URL,
  expanded?: string,
) {
  if (steps === undefined) steps = [];
  ensure(
    Array.isArray(steps) &&
      (expanded === undefined
        ? steps.length <= 5
        : typeof expanded === 'string' && validDetailsName(expanded) && steps.length < 5) &&
      Array.from(steps).every(validButtonName) &&
      ((!steps.length && !expanded) || files),
    'SITE_STEPS',
    '请从已核对的本机页面中逐项选择，合计最多五步，详情须最后展开。',
    409,
  );
  if (
    files &&
    (!files.length ||
      files.length > 32 ||
      new Set(files.map((f) => f.path)).size !== files.length ||
      files[0]?.path !== url.pathname ||
      files.some((f, i) => !/^[a-f0-9]{64}$/.test(f.hash) || (i > 0 && !staticPath(f.path))))
  )
    throw changed();
  return [...steps];
}

// Loading has ended and the relay is closed before any interaction.
// Re-resolve each explicit step in its current view. Never choose a next step.
async function interact(page: Page, steps: string[], guard: () => void, expanded?: string) {
  guard();
  for (const name of steps) {
    await clickSiteButton(page, name, guard);
    await page.waitForTimeout(125);
    guard();
  }
  if (expanded) {
    await openSiteDetails(page, expanded, guard);
    await page.waitForTimeout(125);
    guard();
    const results = await detailFields(page, expanded);
    guard();
    return { controls: [], buttons: [], disclosures: [], results };
  }
  const controls = await labels(page);
  const buttons = await siteButtons(page);
  const disclosures = await siteDetails(page);
  const results = await siteResults(page, controls);
  guard();
  return { controls, buttons, disclosures, results };
}

/** For a fresh offline probe page. Callers retain responsibility for closing
 * the browser. All browser responses must match the approved artifact set
 * before the first button can be clicked. No outcome is inferred here. */
export async function replaySite(
  page: Page,
  site: string,
  files: Bytes[],
  steps: string[],
  authorize: () => void,
  signal: AbortSignal,
  expanded?: string,
): Promise<{ verified: Bytes[]; results: SiteObservation['results'] }> {
  return bounded(signal, async (s) => {
    const url = validateSite(site);
    const actions = reviewSteps(steps, files, url, expanded);
    const expected = new Map(files.map((f) => [f.path, f.hash]));
    const read = reader(url.origin, s, authorize);
    const cancel = () => {
      void page.close().catch(() => {});
    };
    if (page.url() !== 'about:blank' || page.context().pages().length !== 1) throw unsupported();
    s.addEventListener('abort', cancel, { once: true });
    try {
      authorize();
      const { verified, check } = await loadPage(page, url, async (path, request) => {
        const hash = expected.get(path);
        if (!hash) throw changed();
        expected.delete(path);
        const response = await read(path, request);
        if (bytesHash(response.body) !== hash) throw changed();
        return response;
      });
      if (expected.size || verified.length !== files.length) throw changed();
      const view = await interact(
        page,
        actions,
        () => {
          s.throwIfAborted();
          check();
          authorize();
        },
        expanded,
      );
      return { verified, results: view.results };
    } finally {
      s.removeEventListener('abort', cancel);
    }
  });
}
