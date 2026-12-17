import type { Page, ElementHandle } from 'playwright-core';
import { Fault } from '../identity.js';

export interface SiteResult {
  selector: string;
  values: string[];
}
const sensitive =
  /密码|口令|密钥|令牌|验证码|身份证|手机号码?|账号|邮箱|password|passcode|secret|token|api.?key|credential|private.?key|bearer|cookie|otp\b|\d{4}|[\da-z]{24}/iu;
export function validResultText(s: string): boolean {
  return (
    typeof s === 'string' &&
    s.trim() === s &&
    /^[\p{L}\p{M}\p{N} \n,，、。·!！?？&'’()（）“”‘’-]{1,80}$/u.test(s) &&
    s.split('\n').length <= 3 &&
    !sensitive.test(s) &&
    !sensitive.test(s.replace(/\n/gu, ''))
  );
}
const control =
  /^(?:(?:section|article|aside|nav|main|header|footer)(?:#[a-zA-Z][a-zA-Z0-9_-]{0,39})? )?(?:h[1-6]|header|footer|button|a|p|label|legend|summary)(?:#[a-zA-Z][a-zA-Z0-9_-]{0,39})?$/;
const group =
  /^(?:div|section|article|aside|nav|main|header|footer|ul|ol|dl)#[a-zA-Z][a-zA-Z0-9_-]{0,39} (?:b|strong|em|span|li|dt|dd|small|output)$/;
export function validResultSelector(s: string): boolean {
  return typeof s === 'string' && !sensitive.test(s) && (control.test(s) || group.test(s));
}
const consequential =
  /删除|移除|清除|清空|注销|退出|登出|登录|登入|注册|授权|允许|同意|拒绝|支付|下单|付款|购买|转账|退款|扣费|充值|交易|发送|分享|提交|保存|上传|下载|安装|卸载|部署|发布|执行|运行|启动|停止|确认|生效|撤销|重置|导出|签署|开通|订阅|绑定|解绑|\b(?:delete|remove|erase|clear|cancel|reset|confirm|grant|allow|approve|accept|agree|reject|deny|revoke|sign|log|login|logout|register|authori[sz]e|pay|payment|charge|order|checkout|buy|purchase|refund|transfer|send|submit|save|share|install|uninstall|download|upload|deploy|publish|run|execute|stop|export|subscribe)\b/iu;
export function validButtonName(s: string): boolean {
  return (
    validResultText(s) &&
    !/\n| {2}/.test(s) &&
    !consequential.test(s) &&
    !consequential.test(s.replace(/ /g, ''))
  );
}

const unavailable = () =>
  new Fault('SITE_BUTTON', '未找到唯一可操作的同名普通按钮。请重新观察，或手动核对页面。', 409);
interface ElementView {
  localName: string;
  id: string;
  innerText: string;
  textContent: string;
  ownerDocument: { querySelectorAll(q: string): ElementView[] };
  querySelectorAll(q: string): ElementView[];
  closest(q: string): ElementView | null;
  querySelector(q: string): unknown;
  getBoundingClientRect(): { width: number; height: number };
  checkVisibility(opts: Record<string, boolean>): boolean;
}

// Include hidden and disabled duplicates in the name count. The accessible
// name and the displayed label must both refer to this very same HTML node.
function inspectButtons({ selected, requested }: { selected: unknown; requested: string | null }) {
  interface Press {
    isTrusted: boolean;
    composedPath(): unknown[];
    preventDefault(): void;
    stopImmediatePropagation(): void;
  }
  type ButtonView = ElementView & {
    form: unknown;
    namespaceURI: string;
    getAttribute(n: string): string | null;
  };
  const doc = (
    globalThis as unknown as {
      document: {
        querySelectorAll(q: string): ButtonView[];
        addEventListener(name: string, handler: (e: Press) => void, capture: boolean): void;
        removeEventListener(name: string, handler: (e: Press) => void, capture: boolean): void;
      };
    }
  ).document;
  function names(): string[] {
    const nodes = doc.querySelectorAll('button');
    if (nodes.length > 256) return [];
    const rows = Array.from(nodes, (node) => {
      const raw = (node.textContent || '').trim().replace(/\s+/g, ' ');
      const text = node.innerText?.trim();
      if (!raw || raw.length > 80) return null;
      const rect = node.getBoundingClientRect();
      const eligible =
        (!selected || selected === node) &&
        node.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
        text === raw &&
        (node.getAttribute('role') ?? 'button') === 'button' &&
        node.getAttribute('aria-labelledby') === null &&
        (node.getAttribute('aria-label') ?? raw) === raw &&
        !node.form &&
        (!node.getAttribute('type') || node.getAttribute('type')?.toLowerCase() === 'button') &&
        !node.closest(
          'form,a,label,summary,[href],[form],[formaction],[formmethod],[formtarget],[command],[commandfor],[popovertarget],[popovertargetaction],[role=link],[aria-hidden=true],[aria-disabled=true],[disabled],[hidden],[inert],[contenteditable],[download],[data-href]',
        ) &&
        !node.querySelector(
          'a,label,button,input,select,textarea,iframe,script,style,img,svg,[hidden],[role],[aria-hidden=true],[contenteditable],[onclick]',
        ) &&
        node.checkVisibility({
          checkOpacity: true,
          checkVisibilityCSS: true,
          contentVisibilityAuto: true,
        }) &&
        rect.width > 0 &&
        rect.height > 0;
      return { raw, eligible };
    });

    return rows.flatMap((row) =>
      row?.eligible && rows.filter((other) => other?.raw === row.raw).length === 1 ? [row.raw] : [],
    );
  }
  const current = names();
  if (!requested) return { current };
  // A pointer handler can relabel a control or associate it with a form
  // between Playwright's last actionability check and actual activation.
  let delivered = false,
    blocked = false;
  const capture = (event: Press) => {
    if (
      !blocked &&
      !delivered &&
      event.isTrusted &&
      event.composedPath().includes(selected) &&
      names().includes(requested)
    ) {
      delivered = true;
      return;
    }
    blocked = true;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  doc.addEventListener('click', capture, true);
  return {
    current,
    finish: () => {
      doc.removeEventListener('click', capture, true);
      return delivered && !blocked;
    },
  };
}

async function nativeButtons(page: Page, pinned?: ElementHandle) {
  const state = await page.evaluate(inspectButtons, { selected: pinned ?? null, requested: null });
  return state.current.filter(validButtonName);
}

const role = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
export async function siteButtons(page: Page): Promise<string[]> {
  const buttons: string[] = [];
  const names = await nativeButtons(page);
  if (names.length > 64) throw new Fault('SITE_BUDGET', '页面按钮过多，请缩小范围。', 409);
  for (const name of names) {
    const choice = role(page, name);
    if (
      (await choice.count()) === 1 &&
      (await choice.and(page.locator('button')).count()) === 1 &&
      (await choice.isEnabled({ timeout: 800 }))
    )
      buttons.push(name);
  }
  return buttons;
}

export async function clickSiteButton(
  page: Page,
  name: string,
  authorize: () => void,
): Promise<void> {
  if (!validButtonName(name)) throw unavailable();
  const start = page.url();
  authorize();
  const choice = role(page, name);
  const handles = await choice.elementHandles();
  try {
    const selected = handles[0];
    if (handles.length !== 1 || !selected) throw unavailable();
    const check = async () => {
      if (
        page.url() !== start ||
        !(await selected.isEnabled()) ||
        !(await nativeButtons(page, selected)).includes(name) ||
        (await choice.count()) !== 1 ||
        !(await choice.evaluate((current, target) => current === target, selected, {
          timeout: 1000,
        }))
      )
        throw unavailable();
      authorize();
    };
    await check();
    // Trial may scroll or hover. Never fall back to a replacement node if
    // that changes the page, the role, permissions or the unique name.
    await selected.click({ trial: true, timeout: 1600 });
    await check();
    const ticket = await page.evaluateHandle(inspectButtons, { selected, requested: name });
    let delivered = false;
    try {
      authorize();
      await selected.click({ timeout: 1600 });
      authorize();
    } finally {
      delivered = await ticket.evaluate((state) => state.finish?.() ?? false).catch(() => false);
      await ticket.dispose().catch(() => {});
    }
    if (!delivered || page.url() !== start) throw unavailable();
  } catch (error) {
    if (error instanceof Fault) throw error;
    throw unavailable();
  } finally {
    await Promise.all(handles.map((h) => h.dispose().catch(() => {})));
  }
}

// Only a stable, named scope can stand for an ordered group. Any missing,
// hidden, sensitive or unaddressable member invalidates the entire group.
export async function siteResults(
  page: Page,
  controls: { selector: string; text: string }[],
): Promise<SiteResult[]> {
  const results = controls.map(({ selector, text }) => ({ selector, values: [text] }));
  const scopes =
    'div[id],section[id],article[id],aside[id],nav[id],main[id],header[id],footer[id],ul[id],ol[id],dl[id]';
  const rows = await page.locator(scopes).evaluateAll((items, regions) => {
    if (items.length > 256) return [];
    const found = [];
    for (const item of items) {
      const scope = item as unknown as ElementView;
      if (
        !/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/.test(scope.id) ||
        scope.ownerDocument.querySelectorAll('#' + scope.id).length !== 1
      )
        continue;
      for (const tag of ['b', 'strong', 'em', 'span', 'li', 'dt', 'dd', 'small', 'output']) {
        const elements = Array.from(scope.querySelectorAll(tag));
        if (
          !elements.length ||
          elements.length > 12 ||
          elements.some((node) => {
            const rect = node.getBoundingClientRect();
            return (
              node.closest(regions) !== scope ||
              !node.checkVisibility({
                checkOpacity: true,
                checkVisibilityCSS: true,
                contentVisibilityAuto: true,
              }) ||
              !(rect.width > 0 && rect.height > 0) ||
              node.closest(
                'form,button,label,a,pre,code,[hidden],[aria-hidden=true],[contenteditable],[inert]',
              ) ||
              node.querySelector(
                'button,input,select,textarea,script,style,a,[hidden],[aria-hidden=true],' + tag,
              ) ||
              !node.innerText?.trim() ||
              node.innerText.trim().length > 80
            );
          })
        )
          continue;
        found.push({
          selector: scope.localName + '#' + scope.id + ' ' + tag,
          values: elements.map((n) => n.innerText.trim()),
        });
        if (found.length > 256) return [];
      }
    }
    return found;
  }, scopes);
  for (const row of rows) {
    if (results.length >= 64) break;
    if (
      !validResultSelector(row.selector) ||
      !row.values.every(validResultText) ||
      (await page.locator(row.selector).count()) !== row.values.length
    )
      continue;
    results.push(row);
  }
  return results;
}
