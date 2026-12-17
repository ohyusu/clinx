import { isUtf8 } from 'node:buffer';
import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { CDPSession, Locator, Page } from 'playwright-core';
import { bytesHash, ensure, Fault } from '../identity.js';
import { artifactMaxBytes, SceneControl, SceneSize } from '../schema.js';

const entry = 'https://revisit.invalid/';
const policy = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data:',
  'font-src data:',
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');
const unavailable = () =>
  new Fault('SCENE_UNAVAILABLE', 'Cannot review this page as an offline single HTML file');
const pointMiss = () =>
  new Fault(
    'SCENE_POINT',
    '此处未找到唯一可操作的按钮或复选框。请核对画面或从下方的操作中选择。',
    409,
  );
const changed = () =>
  new Fault(
    'SCENE_CHANGED',
    'The control is no longer unique, available or in the expected state',
    409,
  );

type ElementChoice = Exclude<SceneControl, { kind: 'select' }> | { kind: 'select'; name: string };

// Check uniqueness before restricting to native elements. A custom control
// with the same role and name is ambiguous to the person reading the list.
async function match(page: Page, control: ElementChoice) {
  const { kind, name } = control;
  const role = page.getByRole(kind === 'select' ? 'combobox' : kind, { name, exact: true });
  if ((await role.count()) !== 1) return;
  const native = role.and(
    page.locator(
      kind === 'button'
        ? 'button'
        : kind === 'select'
          ? 'select:not([multiple])'
          : 'input[type=checkbox]',
    ),
  );
  if ((await native.count()) !== 1 || !(await native.isVisible()) || !(await native.isEnabled()))
    return;
  const visible = await native.evaluate((node) => {
    const doc = node.ownerDocument;
    const box = node.getBoundingClientRect();
    const center = doc.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    if (!center || !node.contains(center)) return false;
    for (let el = node; el; el = el.parentElement) {
      const style = doc.defaultView.getComputedStyle(el);
      if (style.opacity === '0' || style.pointerEvents === 'none') return false;
    }
    return true;
  });
  if (!visible) return;
  if (kind === 'checkbox') {
    if (typeof control.checked !== 'boolean' || (await native.isChecked()) !== control.checked)
      return;
    return native.and(page.getByRole('checkbox', { name, exact: true, checked: control.checked }));
  }
  return native;
}

// Only expose choices a reviewer can identify by visible text. Use label,
// never the form value. A repeated label cannot identify one stable option.
async function selectChoices(locator: Locator, name: string) {
  const labels = await locator.evaluate((node) => {
    if (node.multiple || node.size > 1 || node.selectedIndex < 0 || node.options.length > 5000)
      return [];
    const shown = (el: typeof node) => {
      const style = el.ownerDocument.defaultView.getComputedStyle(el);
      return (
        !el.hidden &&
        el.getAttribute('aria-hidden') !== 'true' &&
        style.display !== 'none' &&
        style.visibility === 'visible'
      );
    };
    const items: { label: string; selected: boolean; available: boolean }[] = [];
    for (const option of node.options) {
      const group = option.closest('optgroup');
      const available =
        shown(option) &&
        (!group || shown(group)) &&
        !option.matches(':disabled') &&
        option.getAttribute('aria-disabled') !== 'true' &&
        group?.getAttribute('aria-disabled') !== 'true';
      items.push({ label: option.label, selected: option.selected, available });
    }
    return items;
  });
  const selected = labels.find((o) => o.selected)?.label;
  if (!selected) return [];
  const counts = new Map<string, number>();
  const key = (label: string) => label.trim().replace(/\s+/g, ' ');
  for (const item of labels) counts.set(key(item.label), (counts.get(key(item.label)) ?? 0) + 1);
  if (counts.get(key(selected)) !== 1) return [];
  const choices: SceneControl[] = [];
  for (const item of labels) {
    if (!item.available || item.selected || counts.get(key(item.label)) !== 1) continue;
    const choice = SceneControl.safeParse({ kind: 'select', name, selected, option: item.label });
    if (choice.success) choices.push(choice.data);
  }
  return choices;
}

async function candidates(session: CDPSession) {
  const { nodes } = await session.send('Accessibility.getFullAXTree');
  ensure(nodes.length <= 5000, 'LIMIT', 'This page is too large for offline review');
  const items: ElementChoice[] = [];
  for (const node of nodes) {
    const kind = node.role?.value;
    const name: unknown = node.name?.value;
    if (node.ignored) continue;
    if (kind === 'combobox' && typeof name === 'string' && name.length > 0 && name.length <= 72) {
      items.push({ kind: 'select', name });
      continue;
    }
    if (kind !== 'button' && kind !== 'checkbox') continue;
    const state = node.properties?.find((p) => p.name === 'checked')?.value.value;
    if (kind === 'checkbox' && state !== 'true' && state !== 'false') continue;
    const control = SceneControl.safeParse(
      kind === 'button' ? { kind, name } : { kind, name, checked: state === 'true' },
    );
    if (control.success) items.push(control.data);
  }
  ensure(items.length <= 120, 'LIMIT', 'Too many controls to review');
  return items;
}

async function controls(page: Page, session: CDPSession) {
  const items = await candidates(session);
  const available: SceneControl[] = [];
  for (let i = 0; i < items.length; i += 8) {
    const batch = items.slice(i, i + 8);
    const matches = await Promise.all(batch.map((item) => match(page, item)));
    for (const [j, item] of batch.entries()) {
      const locator = matches[j];
      if (!locator) continue;
      if (item.kind === 'select') available.push(...(await selectChoices(locator, item.name)));
      else available.push(item);
    }
  }
  ensure(available.length <= 60, 'LIMIT', 'Too many available controls to review');
  return available;
}

// Resolve a viewport hit through the actual element and its native label
// association. Never dispatch a pointer event or use nearest-box guessing.
async function resolveHit(
  page: Page,
  session: CDPSession,
  x: number,
  y: number,
  offered: SceneControl[],
) {
  const actual = await controls(page, session);
  if (!isDeepStrictEqual(actual, offered)) throw pointMiss();
  const target = await page.locator('html').evaluateHandle(
    (root, { x, y }) => {
      const doc = root.ownerDocument;
      const hit = doc.elementFromPoint(x, y);
      if (!hit) return null;
      const interactive =
        'button,input,select,textarea,label,summary,option,a,area,iframe,object,embed,video[controls],audio[controls],[tabindex],[contenteditable]:not([contenteditable=false]),[onclick],[onpointerdown],[onmousedown],[role]:not([role=img]):not([role=none]):not([role=presentation])';
      const owner = hit.closest(interactive);
      if (!owner || !owner.matches('button,input[type=checkbox],label')) return null;
      // Positioned children may extend outside the owner. A child in the
      // DOM alone is insufficient when its parent is elsewhere on the page.
      let inside = false;
      for (const box of owner.getClientRects()) {
        if (x >= box.left && x < box.right && y >= box.top && y < box.bottom) inside = true;
      }
      if (!inside) return null;
      for (let el = hit; el; el = el.parentElement) {
        const style = doc.defaultView.getComputedStyle(el);
        if (
          style.opacity === '0' ||
          style.visibility !== 'visible' ||
          el.hasAttribute('inert') ||
          el.getAttribute('aria-disabled') === 'true'
        )
          return null;
      }
      const control = owner.matches('label') ? owner.control : owner;
      if (
        !control ||
        !control.matches('button,input[type=checkbox]') ||
        control.matches(':disabled') ||
        control.indeterminate
      )
        return null;
      // If another action would receive the same click, it is not safe to
      // replace the gesture with the single action offered in the review.
      if (owner.parentElement?.closest('a,button,summary,[role=link],[contenteditable=true]'))
        return null;
      if (owner.matches('label')) {
        if (owner.matches('[role=link],[onclick],[onpointerdown],[onmousedown]')) return null;
        for (const child of owner.querySelectorAll(
          'button,input:not([type=hidden]),select,textarea,meter,output,progress',
        )) {
          if (child !== control) return null;
        }
        if (owner.htmlFor) {
          let references = 0;
          for (const el of doc.querySelectorAll('[id]')) if (el.id === owner.htmlFor) references++;
          if (references !== 1) return null;
        }
      }
      return control;
    },
    { x, y },
  );
  try {
    if (!target.asElement()) throw pointMiss();
    const possible = actual.filter((c) => c.kind !== 'select');
    const matches = await Promise.all(
      possible.map((control) =>
        page
          .getByRole(control.kind, { name: control.name, exact: true })
          .evaluateAll((nodes, target) => nodes.length === 1 && nodes[0] === target, target),
      ),
    );
    const selected = possible.filter((_, i) => matches[i]);
    if (selected.length !== 1 || !selected[0]) throw pointMiss();
    const locator = await match(page, selected[0]);
    if (
      !locator ||
      !(await locator.evaluateAll(
        (nodes, target) => nodes.length === 1 && nodes[0] === target,
        target,
      ))
    )
      throw pointMiss();
    return selected[0];
  } finally {
    await target.dispose();
  }
}

// Run only explicitly approved, standalone HTML. These restrictions bound
// supported interactions. They do not isolate untrusted programs from the host.
export async function openScene(
  bytes: Buffer,
  browserPath: string,
  viewport: { width: number; height: number },
) {
  ensure(
    SceneSize.safeParse({ width: viewport.width, height: viewport.height }).success,
    'INPUT',
    'Choose a viewport between 320 by 320 and 1440 by 1200',
  );
  ensure(bytes.length > 0 && bytes.length <= artifactMaxBytes, 'LIMIT', 'Invalid HTML file size');
  ensure(isAbsolute(browserPath), 'BROWSER', 'Choose a trusted local Chromium executable');
  const html = Buffer.from(bytes);
  ensure(isUtf8(html) && !html.includes(0), 'INPUT', 'Choose a UTF-8 HTML file without null bytes');
  const size = { width: viewport.width, height: viewport.height };
  const { chromium } = await import('playwright-core');
  const browser = await chromium
    .launch({
      headless: true,
      executablePath: browserPath,
      timeout: 15000,
      env: {},
      args: [
        '--disable-background-networking',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      ],
    })
    .catch(() => {
      throw new Fault('BROWSER', 'Cannot start the selected Chromium executable');
    });
  let closing: Promise<void> | undefined;
  const close = () => (closing ??= browser.close().catch(() => {}));
  const stop = () => {
    void close();
  };
  let busy = false;
  async function run<T>(action: () => Promise<T>): Promise<T> {
    ensure(!busy, 'BUSY', 'Wait for the current interaction to finish', 409);
    if (closing) throw unavailable();
    busy = true;
    let timer: NodeJS.Timeout | undefined;
    try {
      const value = await Promise.race([
        action(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(unavailable()), 15000);
        }),
      ]);
      if (closing || !browser.isConnected()) throw unavailable();
      return value;
    } catch (error) {
      if (
        error instanceof Fault &&
        (error.code === 'SCENE_CHANGED' || error.code === 'SCENE_POINT') &&
        !closing
      )
        throw error;
      await close();
      throw error instanceof Fault && error.code === 'LIMIT' ? error : unavailable();
    } finally {
      clearTimeout(timer);
      busy = false;
    }
  }
  const { page, session } = await run(async () => {
    const context = await browser.newContext({
      viewport: size,
      deviceScaleFactor: 1,
      offline: true,
      acceptDownloads: false,
      serviceWorkers: 'block',
      permissions: [],
    });
    const page = await context.newPage();
    page.setDefaultTimeout(3500);
    const session = await context.newCDPSession(page);
    // A popup can be visible to Chromium before Playwright has attached
    // a second page. Reject the attempted operation at the browser boundary.
    session.on('Page.windowOpen', stop);
    session.on('Page.documentOpened', stop);
    session.on('Page.frameRequestedNavigation', stop);
    session.on('Page.navigatedWithinDocument', stop);
    session.on('Page.javascriptDialogOpening', stop);
    await session.send('Page.enable');
    session.on('Audits.issueAdded', ({ issue }) => {
      if (issue.code === 'ContentSecurityPolicyIssue') stop();
    });
    await session.send('Audits.enable');
    context.on('page', stop);
    page.on('crash', stop);
    page.on('dialog', stop);
    page.on('worker', stop);
    page.on('download', stop);
    page.on('frameattached', stop);
    page.on('pageerror', stop);
    page.on('filechooser', stop);
    let served = false,
      navigated = false;
    page.on('framenavigated', (frame) => {
      if (navigated || frame !== page.mainFrame() || frame.url() !== entry) stop();
      navigated = true;
    });
    await context.routeWebSocket('**/*', (socket) => {
      stop();
      void socket.close().catch(() => {});
    });
    await context.route('**/*', async (route) => {
      try {
        const req = route.request();
        if (
          served ||
          req.url() !== entry ||
          req.method() !== 'GET' ||
          !req.isNavigationRequest() ||
          req.frame() !== page.mainFrame()
        ) {
          stop();
          await route.abort();
          return;
        }
        served = true;
        await route.fulfill({
          status: 200,
          body: html,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': policy,
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer',
            'X-DNS-Prefetch-Control': 'off',
          },
        });
      } catch {
        stop();
      }
    });
    const response = await page.goto(entry);
    if (!served || !navigated || !response?.ok() || !(await response.body()).equals(html))
      throw unavailable();
    return { page, session };
  });
  let frame: { hash: string; controls: SceneControl[] } | undefined;
  async function capture() {
    const image = await page.screenshot({ type: 'png', fullPage: false });
    ensure(image.length <= 4 * 1024 * 1024, 'LIMIT', 'Screenshot exceeds the review limit');
    return image;
  }
  return {
    point: (x: number, y: number, offered: SceneControl[]): Promise<SceneControl> =>
      run(async () => {
        if (
          !Number.isFinite(x) ||
          !Number.isFinite(y) ||
          x < 0 ||
          y < 0 ||
          x >= size.width ||
          y >= size.height ||
          !frame ||
          !isDeepStrictEqual(frame.controls, offered)
        )
          throw pointMiss();
        const control = await resolveHit(page, session, x, y, frame.controls);
        if (bytesHash(await capture()) !== frame.hash) throw pointMiss();
        return control;
      }),
    snapshot: () =>
      run(async () => {
        const before = await controls(page, session);
        const image = await capture();
        const after = await controls(page, session);
        if (!isDeepStrictEqual(before, after)) throw changed();
        frame = { hash: bytesHash(image), controls: structuredClone(after) };
        return { image: image.toString('base64'), controls: after };
      }),
    click: (control: SceneControl) =>
      run(async () => {
        if (!SceneControl.safeParse(control).success) throw changed();
        const available = await controls(page, session);
        if (available.filter((item) => isDeepStrictEqual(item, control)).length !== 1)
          throw changed();
        const target = await match(page, control);
        if (!target) throw changed();
        frame = undefined;
        if (control.kind === 'select') {
          const options = await selectChoices(target, control.name);
          if (!options.some((item) => isDeepStrictEqual(item, control))) throw changed();
          await target.selectOption({ label: control.option });
          const after = await target.evaluate((node) => node.selectedOptions[0]?.label);
          if (after !== control.option) throw unavailable();
        } else await target.click();
      }),
    close,
  };
}
