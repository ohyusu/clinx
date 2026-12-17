import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { Page } from 'playwright-core';
import { digest, Fault } from '../identity.js';
import { validateSite } from './site-files.js';
import { checkFlowApi, flowNetwork } from './flow-browser-network.js';
import { controlsFor, flowTexts, perform } from './flow-browser-ui.js';

export interface FlowVisit {
  site: string;
  browser: string;
  apiPath: string;
  expected?: Pick<FlowObservation, 'assets' | 'build' | 'instance'> &
    Partial<Pick<FlowObservation, 'selects' | 'buttons'>>;
  outcome?: { button: FlowButton; prior: NonNullable<FlowObservation['result']> };
  authorize: () => void;
  allowAsset: (path: string, kind: string) => Promise<void>;
}
export interface FlowButton {
  selector: string;
  label: string;
}
export interface FlowSelect extends FlowButton {
  options: { value: string; label: string }[];
}
export type FlowAction =
  | { select: FlowSelect; value: string; button: FlowButton }
  | { button: FlowButton };
export type FlowStep =
  | { action: 'select'; selector: string; value: string }
  | { action: 'wait' | 'click'; selector: string };
export type FlowTexts = { selector: string; values: string[] }[];
export interface FlowObservation {
  assets: { path: string; hash: string }[];
  build: string;
  instance: string;
  selects: FlowSelect[];
  buttons: FlowButton[];
  result?: {
    steps: FlowStep[];
    visit: { initial: string; selection: string | null };
    retained?: boolean;
    request: string;
    body: unknown;
    texts: FlowTexts;
    buttons: FlowButton[];
    outcome?: { button: FlowButton; texts: FlowTexts };
  };
}

const changed = () =>
  new Fault(
    'FLOW_CHANGED',
    '上一次的操作、请求、响应或页面结果已变化。请重新试用后再选择详情。',
    409,
  );
export async function resultView(page: Page, primary: FlowButton) {
  const texts = await flowTexts(page);
  const { buttons } = await controlsFor(page);
  return {
    texts,
    buttons: buttons.filter((b) => b.selector !== primary.selector && b.label !== primary.label),
  };
}

// A fresh trial must reproduce the complete reviewed path before the next
// click. A previous disclosure, if any, is never replayed automatically.
async function readOutcome(
  page: Page,
  main: FlowButton,
  result: NonNullable<FlowObservation['result']>,
  selection: NonNullable<FlowVisit['outcome']>,
  guard: () => void,
) {
  const { button, prior } = selection;
  const { outcome: _, ...reviewed } = prior;
  if (digest(reviewed) !== digest(result)) throw changed();
  return performOutcome(page, main, result, button, guard);
}

/** The caller must disable network admission before invoking this action. */
export async function performOutcome(
  page: Page,
  main: FlowButton,
  result: { texts: FlowTexts; buttons: FlowButton[] },
  button: FlowButton,
  guard: () => void,
) {
  guard();
  const expected = digest({ texts: result.texts, buttons: result.buttons });
  if (
    !result.buttons.some((b) => digest(b) === digest(button)) ||
    digest(await resultView(page, main)) !== expected
  )
    throw changed();
  guard();
  // Reject changes from scrolling or hovering before attributing a visible
  // difference to the click. All network admission is closed in this phase.
  await page.locator(button.selector).click({ trial: true, timeout: 1600 });
  guard();
  if (digest(await resultView(page, main)) !== expected) throw changed();
  const done = await perform(page, button, undefined, guard, guard, true);
  const baseline = new Map(result.texts.map((row) => [row.selector, digest(row.values)]));
  const started = performance.now();
  let since = started,
    previous = '';
  try {
    while (performance.now() - started < 2500) {
      guard();
      await page.waitForTimeout(90);
      const after = await flowTexts(page);
      guard();
      const current = digest(after),
        now = performance.now();
      if (current !== previous) {
        previous = current;
        since = now;
        continue;
      }
      if (now - started < 700 || now - since < 350) continue;
      const texts = after.filter((row) => baseline.get(row.selector) !== digest(row.values));
      if (texts.length) return { button, texts };
    }
    throw new Fault(
      'FLOW_OUTCOME',
      '没有观察到新的、稳定可见且可公开核对的详情内容。请选择其他结果按钮。',
      409,
    );
  } finally {
    await done();
    guard();
  }
}

async function visit(
  page: Page,
  url: URL,
  opts: FlowVisit,
  signal: AbortSignal,
  action?: FlowAction,
): Promise<FlowObservation> {
  const network = await flowNetwork(page, url, opts, signal);
  const { guard, begin, finish } = network;
  page.setDefaultTimeout(2500);
  guard();
  const nav = await page.goto(url.href, { waitUntil: 'load', timeout: 7000 }).catch(() => null);
  guard();
  if (nav?.status() !== 200) throw new Fault('FLOW_PAGE', '没有完整加载选择的本机入口。', 409);
  const { request: initialRequest } = await finish(true);
  if (!initialRequest) throw changed();
  const visit = { initial: initialRequest, selection: null as string | null };
  const { assets, build, instance } = network.identity();
  assets.sort((a, b) =>
    a.path === url.pathname ? -1 : b.path === url.pathname ? 1 : a.path < b.path ? -1 : 1,
  );
  const initial = await controlsFor(page);
  guard();
  if (
    opts.outcome &&
    (!opts.expected?.buttons ||
      !opts.expected.selects ||
      digest(opts.expected.buttons) !== digest(initial.buttons) ||
      digest(opts.expected.selects) !== digest(initial.selects))
  )
    throw changed();
  const observation: FlowObservation = { assets, build, instance, ...initial };
  if (!action) return observation;
  const { button } = action;
  if (
    !button ||
    !initial.buttons.some((b) => digest(b) === digest(button)) ||
    ('select' in action && (!action.select || typeof action.value !== 'string' || !action.value))
  )
    throw new Fault('FLOW_CONTROL', '请选择初始页面中可单独辨认的按钮和选项。', 409);
  const steps: FlowStep[] = [];
  const wait = (selector: string) =>
    steps.push({ action: 'wait', selector: selector + ':enabled' });
  if ('select' in action) {
    const { select, value } = action;
    const done = await perform(page, select, value, begin, guard);
    visit.selection = (await finish(false)).request ?? null;
    await done();
    wait(select.selector);
    steps.push({ action: 'select', selector: select.selector, value });
  }
  const done = await perform(page, button, undefined, begin, guard);
  const { request, body } = await finish(true);
  await done();
  if (!request) throw new Fault('FLOW_REQUEST', '未确认本次点击发出的请求。', 409);
  wait(button.selector);
  steps.push({ action: 'click', selector: button.selector });
  const choice =
    'select' in action
      ? action.select
      : initial.selects.length === 1
        ? initial.selects[0]
        : undefined;
  // Wait on the native loading guard instead of freezing a data value that
  // might legitimately change when the defect is corrected.
  if (choice && (await page.locator(choice.selector + ':enabled').isVisible()))
    wait(choice.selector);
  const view = await resultView(page, button);
  await page.waitForTimeout(120);
  if (!view.texts.length || digest(view) !== digest(await resultView(page, button)))
    throw new Fault('FLOW_RESULTS', '未找到稳定、可见且可单独核对的页面结果。', 409);
  guard();
  const result: NonNullable<FlowObservation['result']> = { steps, visit, request, body, ...view };
  if ('select' in action) {
    const pick = page.locator(action.select.selector);
    result.retained =
      (await pick.count()) === 1 &&
      (await pick.isVisible()) &&
      (await pick.inputValue()) === action.value;
    if (opts.outcome && !result.retained) throw changed();
  }
  if (opts.outcome) {
    network.localOnly();
    result.outcome = await readOutcome(page, button, result, opts.outcome, guard);
  }
  return { ...observation, result };
}

/** One explicit local visit. Neither a checkout command nor the editor runs. */
export async function readFlow(
  opts: FlowVisit,
  external: AbortSignal,
  action?: FlowAction,
): Promise<FlowObservation> {
  const url = validateSite(opts.site);
  checkFlowApi(url, opts.apiPath);
  if (opts.outcome) {
    if (!action || !opts.expected?.buttons || !opts.expected.selects) throw changed();
    const actions: FlowStep[] = [];
    if ('select' in action)
      actions.push({ action: 'select', selector: action.select.selector, value: action.value });
    actions.push({ action: 'click', selector: action.button.selector });
    if (
      digest(actions) !== digest(opts.outcome.prior.steps.filter((s) => s.action !== 'wait')) ||
      !opts.outcome.prior.buttons.some((b) => digest(b) === digest(opts.outcome!.button))
    )
      throw changed();
  }
  const stop = new AbortController();
  const signal = AbortSignal.any([external, stop.signal, AbortSignal.timeout(18000)]);
  const guard = () => {
    signal.throwIfAborted();
    opts.authorize();
  };
  try {
    guard();
    const executable = isAbsolute(opts.browser)
      ? await realpath(opts.browser).catch(() => null)
      : null;
    const file = executable ? await lstat(executable).catch(() => null) : null;
    if (!executable || !file?.isFile() || !(file.mode & 0o111))
      throw new Fault('FLOW_BROWSER', '请选择可信的本机 Chromium。');
    const { chromium } = await import('playwright-core');
    guard();
    const browser = await chromium.launch({
      headless: true,
      executablePath: executable,
      timeout: 7000,
      env: Object.fromEntries(
        Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('CLINX_')),
      ),
    });
    const cancel = () => {
      void browser.close().catch(() => {});
    };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      guard();
      const page = await browser.newPage({
        offline: true,
        serviceWorkers: 'block',
        acceptDownloads: false,
      });
      const result = await visit(page, url, opts, signal, action);
      guard();
      return result;
    } finally {
      signal.removeEventListener('abort', cancel);
      await browser.close().catch(() => {});
    }
  } catch (e) {
    if (external.aborted) throw new Fault('FLOW_STOPPED', '已停止本次观察。', 409);
    if (signal.aborted) throw new Fault('FLOW_BUDGET', '观察超时，请检查页面和本机服务。', 409);
    if (e instanceof Fault) throw e;
    throw new Fault('FLOW_PAGE', '无法安全完成本机页面的观察。请核对页面与服务并重新读取。', 409);
  } finally {
    stop.abort();
  }
}
