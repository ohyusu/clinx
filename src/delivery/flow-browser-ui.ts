import type { Page } from 'playwright-core';
import { digest, Fault } from '../identity.js';
import { siteButtons, clickSiteButton, validButtonName } from './site-actions.js';
import { publicSample } from './flow-json.js';
import type { FlowButton, FlowSelect } from './flow-observe.js';

type ElementView = {
  id: string;
  localName: string;
  innerText: string;
  textContent: string;
  namespaceURI: string;
  form: unknown;
  disabled: boolean;
  multiple: boolean;
  value: string;
  labels: ElementView[];
  options: ElementView[];
  selected: boolean;
  label: string;
  childNodes: (ElementView & { nodeType: number })[];
  closest(q: string): ElementView | null;
  querySelector(q: string): ElementView | null;
  querySelectorAll(q: string): ElementView[];
  ownerDocument: ElementView;
  getAttribute(name: string): string | null;
  getBoundingClientRect(): { width: number; height: number };
  checkVisibility(opts: Record<string, boolean>): boolean;
};
const unavailable = () =>
  new Fault(
    'FLOW_CONTROL',
    '原先选择的下拉框、选项或按钮已变化，或不能唯一辨认。请重新读取页面。',
    409,
  );
const idSafe = (s: string) => publicSample(s) && !/\d{4}/.test(s) && !/[a-z\d]{24}/i.test(s);
const nameSafe = (s: string) => publicSample(s, 80) && validButtonName(s.replace(/[_.]/g, ' '));
export async function controlsFor(page: Page) {
  const raw = await page.locator('select,button').evaluateAll((items) => {
    const choices: FlowSelect[] = [];
    const buttons: FlowButton[] = [];
    if (items.length > 128) return { choices, buttons };
    for (const entry of items) {
      const node = entry as unknown as ElementView;
      const doc = node.ownerDocument;
      const selector = node.id ? '#' + node.id : node.localName;
      if (
        (node.id && !/^[a-z][a-z0-9_-]{0,39}$/i.test(node.id)) ||
        doc.querySelectorAll(selector).length !== 1 ||
        doc.querySelector(selector) !== node
      )
        continue;
      if (node.localName === 'button') {
        const label = node.innerText?.trim();
        if (label && label.length <= 80) buttons.push({ selector, label });
        continue;
      }
      const rect = node.getBoundingClientRect();
      if (
        node.namespaceURI !== 'http://www.w3.org/1999/xhtml' ||
        node.form ||
        node.multiple ||
        node.disabled ||
        node.closest(
          'form,a,[href],[form],[hidden],[inert],[disabled],[aria-hidden=true],[aria-disabled=true],[contenteditable]',
        ) ||
        (node.getAttribute('role') && node.getAttribute('role') !== 'combobox') ||
        !node.checkVisibility({
          checkOpacity: true,
          checkVisibilityCSS: true,
          contentVisibilityAuto: true,
        }) ||
        !(rect.width > 0 && rect.height > 0) ||
        node.options.length > 40
      )
        continue;
      const parent = node.labels?.length === 1 ? node.labels[0] : undefined;
      const text = parent?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
        ? Array.from(parent.childNodes)
            .filter((n) => n.nodeType === 3)
            .map((n) => n.textContent)
            .join(' ')
            .trim()
        : '';
      const label =
        node.getAttribute('aria-label') || text || node.getAttribute('title') || node.id || '筛选';
      if (label.length > 80) continue;
      const options = Array.from(node.options).flatMap((o) => {
        const title = o.label.trim();
        return !o.selected &&
          o.value &&
          title &&
          o.value.length <= 80 &&
          title.length <= 80 &&
          !o.closest('[hidden],[aria-hidden=true],[disabled],[aria-disabled=true]') &&
          Array.from(node.options).filter(
            (x) => x.value === o.value || x.label.trim() === title || x.label === o.value,
          ).length === 1
          ? [{ value: o.value, label: title }]
          : [];
      });
      if (options.length) choices.push({ selector, label, options });
    }
    return { choices, buttons };
  });
  const names = await siteButtons(page);
  const buttons: FlowButton[] = [];
  for (const b of raw.buttons) {
    if (!idSafe(b.selector) || !names.includes(b.label)) continue;
    const match = page.locator(b.selector);
    if (
      (await match.count()) === 1 &&
      (await match.and(page.getByRole('button', { name: b.label, exact: true })).count()) === 1
    )
      buttons.push(b);
  }
  const selects = raw.choices
    .filter((s) => idSafe(s.selector) && nameSafe(s.label))
    .map((s) => ({
      ...s,
      options: s.options.filter((o) => nameSafe(o.label) && nameSafe(o.value)),
    }))
    .filter((s) => s.options.length);
  return { selects, buttons };
}

// A click trial, scroll or hover must not count as the approved action. Arm
// admission only when the reviewed native control actually receives the event.
export async function perform(
  page: Page,
  target: FlowButton | FlowSelect,
  value: string | undefined,
  begin: (gate: () => Promise<boolean>) => void,
  guard: () => void,
  freezeView = false,
) {
  guard();
  const current = await controlsFor(page);
  const choice = current.selects.find((s) => s.selector === target.selector);
  if (
    value === undefined
      ? !current.buttons.some((b) => digest(b) === digest(target))
      : !choice ||
        digest(choice) !== digest(target) ||
        !choice.options.some((o) => o.value === value)
  )
    throw unavailable();
  const locator = page.locator(target.selector);
  if ((await locator.count()) !== 1) throw unavailable();
  const handle = await locator.elementHandle({ timeout: 900 });
  if (!handle) throw unavailable();
  const ticket = await handle.evaluateHandle(
    (element, opts) => {
      const node = element as unknown as ElementView;
      interface Press {
        composedPath(): unknown[];
        isTrusted: boolean;
        stopImmediatePropagation(): void;
        preventDefault(): void;
      }
      const doc = node.ownerDocument as ElementView & {
        addEventListener(name: string, listener: (e: Press) => void, capture: boolean): void;
        removeEventListener(name: string, listener: (e: Press) => void, capture: boolean): void;
      };
      let seen = false,
        invalid = false;
      const kind = opts.value === null ? 'click' : 'input';
      // A pointer handler must not swap the result between its verification
      // and the click. Disconnect at capture, before the intended DOM change.
      const observer = opts.freezeView
        ? new (
            globalThis as unknown as {
              MutationObserver: new (changed: () => void) => {
                observe(target: unknown, options: Record<string, boolean>): void;
                disconnect(): void;
                takeRecords(): unknown[];
              };
            }
          ).MutationObserver(() => {
            invalid = true;
          })
        : undefined;
      observer?.observe(doc, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      });
      const sameNode = () =>
        doc.querySelectorAll(opts.selector).length === 1 &&
        doc.querySelector(opts.selector) === node;
      const onAction = (e: Press) => {
        if (
          !seen &&
          !invalid &&
          !observer?.takeRecords().length &&
          e.composedPath().includes(node) &&
          sameNode() &&
          !node.form &&
          !node.closest(
            'form,[form],[hidden],[inert],[disabled],[aria-hidden=true],[aria-disabled=true],[contenteditable],a,[href]',
          ) &&
          (opts.value === null
            ? e.isTrusted && node.localName === 'button' && node.innerText.trim() === opts.label
            : node.localName === 'select' &&
              !node.multiple &&
              node.value === opts.value &&
              Array.from(node.options).some(
                (o) =>
                  o.selected &&
                  o.label.trim() === opts.option &&
                  !o.closest('[hidden],[aria-hidden=true],[disabled],[aria-disabled=true]'),
              ))
        ) {
          seen = true;
          observer?.disconnect();
          return;
        }
        invalid = true;
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      doc.addEventListener(kind, onAction, true);
      return {
        valid: () => seen && !invalid && sameNode(),
        close: () => {
          observer?.disconnect();
          doc.removeEventListener(kind, onAction, true);
        },
      };
    },
    {
      selector: target.selector,
      label: target.label,
      value: value ?? null,
      option: choice?.options.find((o) => o.value === value)?.label ?? null,
      freezeView,
    },
  );
  const gate = () => ticket.evaluate((t) => t.valid()).catch(() => false);
  try {
    guard();
    begin(gate);
    if (value === undefined) await clickSiteButton(page, target.label, guard);
    else {
      const selection = await handle.selectOption({ value }, { timeout: 1600 });
      if (selection.length !== 1 || selection[0] !== value) throw unavailable();
    }
    guard();
    if (!(await gate())) throw unavailable();
    return async () => {
      try {
        if (
          !(await gate()) ||
          (value !== undefined && (await locator.inputValue({ timeout: 900 })) !== value)
        )
          throw unavailable();
      } finally {
        await close();
      }
    };
  } catch (e) {
    await close();
    throw e;
  }
  async function close() {
    await ticket.evaluate((t) => t.close()).catch(() => {});
    await ticket.dispose().catch(() => {});
    await handle?.dispose().catch(() => {});
  }
}

// Match the probe's ordered, trimmed visible innerText. A hidden, sensitive
// or unresolved sibling disqualifies the entire group, never just that row.
export async function flowTexts(page: Page) {
  const candidates = await page.locator('[id]').evaluateAll((items) => {
    if (items.length > 512) return [];
    const rows: { selector: string; values: string[] }[] = [];
    for (const raw of items) {
      const node = raw as unknown as ElementView;
      const key = '#' + node.id;
      if (
        !/^[a-z][a-z0-9_-]{0,39}$/i.test(node.id) ||
        node.ownerDocument.querySelectorAll(key).length !== 1
      )
        continue;
      const grouping = /^(?:ul|ol|dl|section|main|article|aside|div|table|tbody)$/.test(
        node.localName,
      );
      const tags = grouping
        ? ['b', 'strong', 'span', 'em', 'small', 'li', 'dt', 'dd', 'output', 'td']
        : [];
      if (
        /^(?:output|span|div|small|p|b|strong|em|h[1-6])$/.test(node.localName) &&
        !node.querySelector('*')
      )
        tags.unshift('');
      for (const tag of tags) {
        const members = tag ? Array.from(node.querySelectorAll(tag)) : [node];
        if (!members.length || members.length > 40) continue;
        // Distinct named fields in a layout container are not one ordered list.
        if (tag && !/^(?:ul|ol|dl|table|tbody)$/.test(node.localName) && members.some((n) => n.id))
          continue;
        const values: string[] = [];
        for (const n of members) {
          const box = n.getBoundingClientRect(),
            text = n.innerText?.trim();
          if (
            !text ||
            text.length > 200 ||
            !/[\p{L}\p{N}]/u.test(text) ||
            (tag &&
              n.closest(
                'ul[id],ol[id],dl[id],section[id],main[id],article[id],aside[id],div[id],table[id],tbody[id]',
              ) !== node) ||
            !(box.width > 0 && box.height > 0) ||
            !n.checkVisibility({
              checkOpacity: true,
              checkVisibilityCSS: true,
              contentVisibilityAuto: true,
            }) ||
            n.closest(
              'form,button,label,a,pre,code,[hidden],[aria-hidden=true],[aria-busy=true],[contenteditable],[inert]',
            ) ||
            n.querySelector('*')
          )
            break;
          values.push(text);
        }
        if (values.length === members.length)
          rows.push({ selector: key + (tag ? ' ' + tag : ''), values });
        if (rows.length > 100) return [];
      }
    }
    return rows;
  });
  const texts = [];
  for (const row of candidates) {
    if (
      idSafe(row.selector) &&
      row.values.every((s) => publicSample(s)) &&
      (await page.locator(row.selector).count()) === row.values.length
    )
      texts.push(row);
    if (texts.length > 32)
      throw new Fault('FLOW_RESULTS', '页面可核对结果超过 32 组，请缩小范围后重试。', 409);
  }
  return texts;
}
