import { button, el, emptyState, errorMessage, type ViewContext } from './ui.js';

export interface WorkListPage<T> {
  items: T[];
  nextCursor: string | null;
  coverage?: { scanned: number; complete: boolean };
}

interface WorkListOptions<T> {
  key: string;
  load: (cursor: string | null, signal: AbortSignal) => Promise<WorkListPage<T>>;
  id: (item: T) => string;
  render: (items: T[]) => HTMLElement;
  emptyTitle: string;
  emptyDescription: string;
  emptyAction?: () => Node | undefined;
  errorAction?: (error: unknown) => Node | undefined;
}

/** A read-only list keeps its query in the URL and its visited depth in history.
 * Return navigation reads current data again; no member data is cached in history. */
export function workList<T>(ctx: ViewContext, options: WorkListOptions<T>) {
  const saved = history.state?.clinxWorkList;
  const restoreDepth =
    saved?.key === options.key && Number.isSafeInteger(saved.pages) && saved.pages > 0
      ? saved.pages
      : 1;
  let items: T[] = [];
  let cursor: string | null = null;
  let pages = 0;
  let loaded = false;
  let busy = false;
  let stopped = false;
  let failure = '';
  let failureAction: Node | undefined;
  let resetRequired = false;
  let request: AbortController | null = null;
  const consumed = new Set<string>();
  const count = el('p', { className: 'muted', role: 'status', 'aria-live': 'polite' });
  const notice = el('div', { className: 'notice warning', role: 'alert', hidden: true });
  const rows = el('div', { className: 'panel table-wrap' });
  const more = button('加载更多需求', () =>
    read(resetRequired || !loaded, resetRequired || !loaded ? 1 : pages + 1),
  );
  const stop = button('停止查找', () => {
    stopped = true;
    request?.abort();
  });
  stop.hidden = true;
  const element = el(
    'section',
    { className: 'stack' },
    count,
    notice,
    rows,
    el('div', { className: 'actions' }, more, stop),
  );

  const remember = () => {
    if (ctx.signal.aborted) return;
    history.replaceState(
      { ...history.state, clinxWorkList: { key: options.key, pages } },
      '',
      location.href,
    );
  };
  const paint = () => {
    if (ctx.signal.aborted) return;
    rows.setAttribute('aria-busy', String(busy));
    notice.hidden = !failure;
    notice.replaceChildren(failure, ...(failureAction ? [failureAction] : []));
    count.textContent = busy
      ? '正在查找符合条件的需求…' + (items.length ? ' 已显示 ' + items.length + ' 项。' : '')
      : stopped
        ? '查找已暂停。' +
          (items.length ? ' 已保留 ' + items.length + ' 项需求。' : ' 可继续查找。')
        : loaded
          ? '已显示 ' + items.length + ' 项需求。' + (cursor ? ' 还有内容可继续查找。' : '')
          : '尚未完成读取。';
    more.hidden = loaded && !cursor && !failure && !stopped;
    more.disabled = busy;
    more.textContent = failure
      ? resetRequired || !loaded
        ? '重新查找'
        : '重试加载'
      : stopped || (loaded && !items.length && cursor)
        ? '继续查找'
        : '加载更多需求';
    stop.hidden = !busy;
    if (items.length) rows.replaceChildren(options.render(items));
    else if (busy)
      rows.replaceChildren(emptyState('正在查找需求', '按当前关键词和筛选条件读取，可随时停止。'));
    else if (failure)
      rows.replaceChildren(emptyState('需求暂时无法读取', '筛选条件已保留，重新读取后继续。'));
    else if (stopped || cursor)
      rows.replaceChildren(emptyState('查找尚未结束', '目前还没有找到匹配项，可以继续查找。'));
    else if (loaded)
      rows.replaceChildren(
        emptyState(options.emptyTitle, options.emptyDescription, options.emptyAction?.()),
      );
    else rows.replaceChildren();
  };

  async function read(reset: boolean, targetDepth: number): Promise<void> {
    if (busy || ctx.signal.aborted || (!reset && loaded && !cursor)) return;
    busy = true;
    stopped = false;
    failure = '';
    failureAction = undefined;
    request = new AbortController();
    const abort = () => request?.abort();
    ctx.signal.addEventListener('abort', abort, { once: true });
    let replace = reset;
    let nextCursor = reset ? null : cursor;
    paint();
    try {
      for (;;) {
        const page = await options.load(nextCursor, request.signal);
        if (ctx.signal.aborted || request.signal.aborted) return;
        if (
          !Array.isArray(page.items) ||
          !(page.nextCursor === null || (typeof page.nextCursor === 'string' && page.nextCursor))
        ) {
          throw new Error('需求列表返回不完整，请重新查找。');
        }
        if (
          page.nextCursor &&
          (page.nextCursor === nextCursor || (!replace && consumed.has(page.nextCursor)))
        ) {
          resetRequired = true;
          throw new Error('列表内容已经变化，请重新查找。');
        }
        if (replace) {
          items = [];
          pages = 0;
          consumed.clear();
          resetRequired = false;
          replace = false;
        }
        const merged = new Map(items.map((item) => [options.id(item), item]));
        for (const item of page.items) merged.set(options.id(item), item);
        items = [...merged.values()];
        if (nextCursor) consumed.add(nextCursor);
        cursor = page.nextCursor;
        loaded = true;
        pages++;
        remember();
        paint();
        if (!cursor || (pages >= targetDepth && page.items.length > 0)) break;
        nextCursor = cursor;
      }
    } catch (error) {
      if (ctx.signal.aborted || request.signal.aborted) return;
      failureAction = options.errorAction?.(error);
      resetRequired ||= (error as { status?: number })?.status === 409;
      failure = resetRequired
        ? '需求或筛选范围已经变化。已显示内容保留，请重新查找以查看当前结果。'
        : errorMessage(error) + (items.length ? ' 已显示的需求仍然保留。' : '');
    } finally {
      ctx.signal.removeEventListener('abort', abort);
      request = null;
      busy = false;
      paint();
    }
  }
  paint();
  return { element, load: () => read(true, restoreDepth) };
}
