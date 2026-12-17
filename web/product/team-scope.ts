import {
  api,
  el,
  button,
  badge,
  link,
  openDialog,
  requestId,
  readDraft,
  saveDraft,
  clearDraft,
  coordinateDraft,
  type ViewContext,
} from './ui.js';

/**
 * One navigation for every team surface. Projects used to be reachable only from
 * the sidebar, so the team tabs disappeared the moment a reader opened a project
 * or the team resources — the four areas looked like unrelated pages. Keeping the
 * strip in one place means a new team page cannot forget it.
 */
export function teamTabs(
  active: 'projects' | 'requirements' | 'members' | 'resources' | 'settings',
) {
  const tab = (key: typeof active, label: string, href: string) =>
    link(label, href, 'tab' + (active === key ? ' active' : ''));
  return el(
    'nav',
    { className: 'tabs', 'aria-label': '团队内容' },
    tab('projects', '项目', '/app/projects'),
    tab('requirements', '团队需求', '/app/team/requirements'),
    tab('members', '成员与权限', '/app/team?tab=members'),
    tab('resources', '团队资料', '/app/resources'),
    tab('settings', '团队设置', '/app/team/settings'),
  );
}

export interface AcceptanceItem {
  id: string;
  text: string;
}
export function acceptanceItems(content: {
  acceptance: (string | AcceptanceItem)[];
  contentRevision?: number;
}): AcceptanceItem[] {
  return content.acceptance.map((item, index) =>
    typeof item === 'string'
      ? { id: 'legacy-r' + (content.contentRevision || 1) + '-i' + (index + 1), text: item }
      : { id: item.id, text: item.text },
  );
}

interface ScopePreview {
  taskId: string;
  input: { id: string; linkId: string; [key: string]: unknown };
  digest: string;
  requirement: { title: string; contentRevision: number };
  criteria: (AcceptanceItem & {
    obligationId: string;
    change: 'added' | 'changed' | 'unchanged' | 'removed';
    beforeText: string | null;
    verification: 'checks' | 'manual';
    checkIds: string[];
  })[];
  changes: { field: string; before: unknown; after: unknown }[];
  conflicts: string[];
  canApply: boolean;
  alreadyCurrent: boolean;
  preserved: { sources: string[] | null; authority: string[] };
}
interface ScopeResult {
  id: string;
  taskId: string;
  linkId?: string;
  state: string;
  recorded: boolean;
  digest?: string;
  applied: boolean;
  issue: string | null;
  canStartNewPreview?: boolean;
  canAbandon?: boolean;
  requirement?: { contentRevision: number };
}
interface ScopePending {
  input: ScopePreview['input'];
  expectedPreviewDigest: string;
  recoveryStarted?: boolean;
}
const scopeRequest = (pending: ScopePending) => ({
  input: pending.input,
  expectedPreviewDigest: pending.expectedPreviewDigest,
});
const scopeError = (error: unknown) =>
  error instanceof Error ? error.message : '暂时无法核对，请重试。';

function conflictText(value: string): string {
  const messages: [string, string][] = [
    [
      'The locally edited acceptance requirement must be reconciled before replacing: ',
      '本地已修改这条标准，请先核对：',
    ],
    [
      'A removed team item has local edits; reconcile it explicitly: ',
      '团队已移除这条标准，但本地有后续修改：',
    ],
    [
      'A local obligation already uses the reserved identity for: ',
      '本地已有一条标准使用相同标识，请核对：',
    ],
  ];
  for (const [prefix, translation] of messages)
    if (value.startsWith(prefix)) return translation + value.slice(prefix.length);
  if (value.includes('locally edited task scope'))
    return '本地交付范围已调整。请先在本地需求中核对范围，再重新采纳。';
  return value;
}

export function renderScopeAdoption(
  ctx: ViewContext,
  options: {
    taskId: string;
    linkId: string;
    canApply: boolean;
    onState?: (value: { applied: boolean; pending: boolean }) => void;
    continueLabel?: string;
    onContinue?: () => void;
  },
): HTMLElement {
  const endpoint = '/tasks/' + encodeURIComponent(options.taskId) + '/api/team/scope';
  const key = 'team-scope:' + options.taskId + ':' + options.linkId;
  const state = el('p', { className: 'muted', role: 'status' }, '正在核对本地采用的需求版本…');
  const root = el('section', { className: 'stack' }, state);
  const clearPending = (original: ScopePending, initialRejection = false) =>
    coordinateDraft(
      key,
      () => {
        const retained = readDraft<ScopePending>(key);
        if (
          retained &&
          JSON.stringify(scopeRequest(retained)) !== JSON.stringify(scopeRequest(original))
        )
          throw new Error('另一页面保留了不同的采纳请求，请先核对原记录。');
        // A different page may already be recovering this same request. A late
        // rejection of its first attempt cannot settle those later attempts.
        if (initialRejection && (!retained || retained.recoveryStarted)) return false;
        if (retained) clearDraft(key);
        if (readDraft(key)) throw new Error('采纳结果已保存，但本机记录尚未清理，请重新核对。');
        return true;
      },
      '暂时无法核对本机采纳记录，请保留页面后重试。',
    );
  const readState = async () => {
    try {
      const result = await api<{ taskId: string; items: ScopeResult[]; issues: unknown[] }>(
        endpoint + '?linkId=' + encodeURIComponent(options.linkId),
        { signal: ctx.signal },
      );
      if (ctx.signal.aborted) return;
      if (result.taskId !== options.taskId) throw new Error('采纳记录不属于当前工作。');
      const adopted = result.items.find((item) => item.linkId === options.linkId && item.applied);
      state.replaceChildren(
        adopted
          ? badge(
              '本地已采用团队需求 v' +
                adopted.requirement?.contentRevision +
                (adopted.state === 'changed' ? ' · 本地已有后续修改，需核对' : ''),
              adopted.state === 'changed' ? 'amber' : 'green',
            )
          : document.createTextNode(
              result.issues.length
                ? '部分采纳记录暂时无法读取，请核对后继续。'
                : '关联已保存，团队内容需明确采纳后才进入本地开发约定。',
            ),
      );
      const pending = !!readDraft<ScopePending>(key);
      if (pending) state.append(' · 有一次采纳等待核对');
      options.onState?.({ applied: !!adopted && !result.issues.length && !pending, pending });
    } catch (error) {
      options.onState?.({ applied: false, pending: !!readDraft(key) });
      if (!ctx.signal.aborted)
        state.replaceChildren(
          document.createTextNode('采纳状态暂时无法读取。' + scopeError(error)),
          button('重试', readState, 'button quiet'),
        );
    }
  };
  const open = async () => {
    const dialog = openDialog('核对并采纳团队需求');
    const close = () => dialog.close();
    const continueControl = () =>
      options.onContinue
        ? button(
            options.continueLabel || '继续本地工作',
            () => {
              close();
              options.onContinue!();
            },
            'button primary',
          )
        : link('继续本地工作', '/app/work/' + encodeURIComponent(options.taskId), 'button primary');
    ctx.signal.addEventListener('abort', close, { once: true });
    dialog.dialog.addEventListener('close', () => ctx.signal.removeEventListener('abort', close), {
      once: true,
    });
    const content = el('div', { className: 'stack' });
    const note = el('div', { role: 'status' });
    let preview: ScopePreview | null = null;
    let pending = readDraft<ScopePending>(key);
    let inspectedAbsent = false;
    const showResult = async (result: ScopeResult) => {
      if (
        !pending ||
        result.id !== pending.input.id ||
        result.taskId !== options.taskId ||
        (result.linkId && result.linkId !== options.linkId)
      )
        throw new Error('返回的采纳记录与这次操作不一致，请保留当前状态继续核对。');
      inspectedAbsent = false;
      recover.hidden = true;
      if (result.applied) {
        await clearPending(pending);
        pending = null;
        preview = null;
        apply.hidden = true;
        check.hidden = true;
        prepare.hidden = result.state !== 'changed';
        note.replaceChildren(
          el(
            'p',
            { className: result.state === 'changed' ? 'notice' : 'success' },
            result.state === 'changed'
              ? '这次采纳已保存，之后本地内容又有修改，请重新核对当前约定。'
              : '团队需求已写入当前本地开发约定。',
          ),
          continueControl(),
        );
        if (result.issue)
          note.append(
            el(
              'details',
              {},
              el('summary', {}, '查看状态说明'),
              el('p', {}, conflictText(result.issue)),
            ),
          );
        await readState();
      } else if (result.state === 'rejected' && result.canStartNewPreview) {
        note.replaceChildren(
          el('p', { className: 'notice' }, '这次采纳已确认未写入本地约定。请重新核对最新内容。'),
          result.issue ? el('p', { className: 'muted' }, conflictText(result.issue)) : '',
          button('重新核对当前约定', async () => {
            if (!pending) return;
            await clearPending(pending);
            pending = null;
            preview = null;
            check.hidden = true;
            apply.hidden = true;
            prepare.hidden = false;
            prepare.click();
          }),
        );
      } else {
        note.replaceChildren(
          el(
            'p',
            { className: 'notice' },
            result.state === 'absent'
              ? '本次读取尚未观察到保存记录，原请求仍可能在准备中。可以继续核对，或明确恢复同一次采纳；不会创建新请求。'
              : '这次采纳的结果仍待确认，请核对原操作后再继续。',
          ),
        );
        if (
          result.state === 'unknown' &&
          result.canAbandon &&
          result.digest &&
          /^[a-f0-9]{64}$/.test(result.digest)
        ) {
          const stop = button('终止未完成的采纳', async () => {
            if (!pending) return;
            stop.disabled = true;
            check.disabled = true;
            try {
              const next = await api<ScopeResult>(
                endpoint + '/' + encodeURIComponent(pending.input.id) + '/abandon',
                {
                  method: 'POST',
                  body: JSON.stringify({ expectedDigest: result.digest }),
                },
              );
              if (!ctx.signal.aborted) await showResult(next);
            } catch (error) {
              if (!ctx.signal.aborted)
                note.append(
                  el('p', { className: 'error' }, scopeError(error)),
                  el('p', {}, '终止结果也需按原请求核对，尚未发起新的采纳。'),
                );
            } finally {
              stop.disabled = false;
              check.disabled = false;
            }
          });
          note.append(
            el('p', { className: 'muted' }, '可核对并终止尚未写入的原请求；已经生效的约定会保留。'),
            stop,
          );
        }
      }
    };
    const recover = button('恢复这次采纳', async () => {
      if (!pending || !inspectedAbsent) return;
      const original = pending;
      recover.disabled = true;
      check.disabled = true;
      inspectedAbsent = false;
      recover.hidden = true;
      try {
        pending = await coordinateDraft(
          key,
          () => {
            const current = readDraft<ScopePending>(key);
            if (
              !current ||
              JSON.stringify(scopeRequest(current)) !== JSON.stringify(scopeRequest(original))
            )
              throw new Error('原采纳请求已变化，请重新核对当前记录。');
            const retained = { ...current, recoveryStarted: true };
            saveDraft(key, retained);
            if (JSON.stringify(readDraft(key)) !== JSON.stringify(retained))
              throw new Error('浏览器无法保留这次恢复状态，尚未再次发送。请恢复存储后重新核对。');
            return retained;
          },
          '无法核对本机保留的采纳请求，本次恢复尚未发送。',
        );
        if (ctx.signal.aborted) return;
        note.textContent = '正在恢复原采纳请求，操作身份与预览内容保持不变…';
        const result = await api<ScopeResult>(endpoint, {
          method: 'POST',
          body: JSON.stringify(scopeRequest(original)),
        });
        if (!ctx.signal.aborted) await showResult(result);
      } catch (error) {
        if (ctx.signal.aborted) return;
        // Even notRecorded describes only this recovery attempt. An earlier
        // attempt may still be preparing or committing under the original ID.
        note.replaceChildren(
          el('p', { className: 'error' }, scopeError(error)),
          el('p', {}, '恢复结果仍需核对，原请求与输入已保留。当前没有创建另一条采纳。'),
        );
      } finally {
        recover.disabled = false;
        check.disabled = false;
        apply.disabled = !!pending;
      }
    });
    recover.hidden = true;
    const check = button('核对这次采纳', async () => {
      if (!pending) return;
      check.disabled = true;
      recover.disabled = true;
      recover.hidden = true;
      inspectedAbsent = false;
      try {
        const result = await api<ScopeResult>(
          endpoint + '/' + encodeURIComponent(pending.input.id),
          { signal: ctx.signal },
        );
        if (!ctx.signal.aborted) {
          await showResult(result);
          inspectedAbsent = result.state === 'absent';
          recover.hidden = !inspectedAbsent;
        }
      } catch (error) {
        if (!ctx.signal.aborted) note.textContent = scopeError(error);
      } finally {
        check.disabled = false;
        recover.disabled = false;
      }
    });
    check.hidden = !pending;
    const apply = button(
      '确认采纳到本地',
      async () => {
        if (!preview || !preview.canApply || preview.alreadyCurrent || pending) return;
        const original = { input: preview.input, expectedPreviewDigest: preview.digest };
        apply.disabled = true;
        let sent = false;
        try {
          await coordinateDraft(
            key,
            () => {
              const retained = readDraft<ScopePending>(key);
              if (retained)
                throw new Error('已有待核对的采纳请求，当前没有再次发送。请先核对原记录。');
              saveDraft(key, original);
              if (JSON.stringify(readDraft(key)) !== JSON.stringify(original))
                throw new Error('浏览器无法保留本次请求，尚未发送。请启用本地存储后再试。');
            },
            '无法保留本次采纳请求，尚未发送。请恢复浏览器存储后重试。',
          );
          pending = original;
          prepare.hidden = true;
          check.hidden = false;
          note.textContent = '正在保存这次采纳…';
          options.onState?.({ applied: false, pending: true });
          sent = true;
          const result = await api<ScopeResult>(endpoint, {
            method: 'POST',
            body: JSON.stringify(scopeRequest(pending)),
          });
          if (!ctx.signal.aborted) await showResult(result);
        } catch (error) {
          const data = (error as any)?.data;
          let notRecorded =
            sent && (data?.notRecorded === true || data?.error?.notRecorded === true);
          if (notRecorded) {
            notRecorded = await clearPending(original, true);
            if (notRecorded) {
              pending = null;
              preview = null;
            } else {
              pending = readDraft<ScopePending>(key) || original;
            }
          } else if (!sent) {
            pending = readDraft<ScopePending>(key);
            check.hidden = !pending;
            prepare.hidden = !!pending;
          }
          if (!ctx.signal.aborted) {
            note.replaceChildren(
              el('p', { className: 'error' }, scopeError(error)),
              el(
                'p',
                {},
                notRecorded
                  ? '这次请求尚未写入，请重新预览最新差异。'
                  : sent || pending
                    ? '请先核对这次保存的结果，输入和版本信息已保留。'
                    : '本次尚未发送，输入与预览仍保留。恢复浏览器存储后可以重试。',
              ),
            );
            if (notRecorded) {
              apply.hidden = true;
              check.hidden = true;
              prepare.hidden = false;
            }
          }
        } finally {
          apply.disabled = !!pending;
        }
      },
      'button primary',
    );
    apply.hidden = true;
    const prepare = button('读取最新需求并预览差异', async () => {
      if (pending) return;
      prepare.disabled = true;
      apply.hidden = true;
      note.textContent = '正在对照团队需求与当前本地约定…';
      try {
        const result = await api<ScopePreview>(endpoint + '/preview', {
          method: 'POST',
          body: JSON.stringify({ linkId: options.linkId }),
          signal: ctx.signal,
        });
        if (ctx.signal.aborted) return;
        if (
          result.taskId !== options.taskId ||
          result.input.linkId !== options.linkId ||
          !/^[a-f0-9]{64}$/.test(result.digest)
        )
          throw new Error('预览与当前工作不一致，请重新核对。');
        preview = result;
        content.replaceChildren(
          el(
            'div',
            { className: 'actions' },
            badge('团队需求 v' + result.requirement.contentRevision, 'blue'),
            el('strong', {}, result.requirement.title),
          ),
        );
        if (result.alreadyCurrent) {
          content.append(el('p', {}, '当前本地约定已采用这版团队需求。'), continueControl());
          note.textContent = '';
          return;
        }
        const agreementChanges = result.changes.filter((item) =>
          ['title', 'outcome', 'scope'].includes(item.field),
        );
        const labels: Record<string, string> = {
          title: '工作标题',
          outcome: '预期结果',
          scope: '交付范围',
        };
        for (const change of agreementChanges) {
          const show = (value: unknown) =>
            Array.isArray(value) ? value.join('\n') : String(value ?? '—');
          content.append(
            el(
              'section',
              { className: 'scope-change' },
              el('h4', {}, labels[change.field]),
              el('p', {}, el('del', {}, show(change.before))),
              el('p', {}, el('ins', {}, show(change.after))),
            ),
          );
        }
        content.append(el('h3', {}, '验收标准变化'));
        const items = el('div', { className: 'scope-changes' });
        const names = { added: '新增', changed: '已修改', unchanged: '保持', removed: '移除' };
        for (const item of result.criteria) {
          items.append(
            el(
              'div',
              { className: 'scope-change' },
              el(
                'div',
                { className: 'actions' },
                badge(names[item.change], item.change === 'unchanged' ? 'neutral' : 'amber'),
                el('strong', {}, item.text),
              ),
              item.change === 'changed' ? el('p', {}, el('del', {}, item.beforeText || '')) : null,
              item.change !== 'removed'
                ? el(
                    'p',
                    { className: 'muted' },
                    item.verification === 'checks'
                      ? '沿用当前验证检查：' + item.checkIds.join('、')
                      : '采纳后需确认验证方式；尚未视为通过。',
                  )
                : null,
            ),
          );
        }
        content.append(
          items,
          el(
            'p',
            { className: 'muted' },
            '本次采纳保留本地工程、执行权限与材料配置。采纳完成后由你继续开发。',
          ),
        );
        if (result.conflicts.length)
          content.append(
            el(
              'section',
              { className: 'notice' },
              el('h3', {}, '有本地修改需要先核对'),
              el('ul', {}, ...result.conflicts.map((value) => el('li', {}, conflictText(value)))),
              link(
                '打开本地需求',
                '/app/work/' + encodeURIComponent(options.taskId) + '?view=requirement',
                'button secondary',
              ),
            ),
          );
        const detail = el(
          'details',
          {},
          el('summary', {}, '查看完整约定差异'),
          el('pre', { className: 'reader-source' }, JSON.stringify(result.changes, null, 2)),
        );
        content.append(detail);
        note.textContent = result.canApply
          ? '确认后会保存为一次本地约定修订。'
          : '当前尚不能采纳，请先处理上面的具体问题。';
        apply.hidden = !result.canApply;
        apply.disabled = !options.canApply;
      } catch (error) {
        if (!ctx.signal.aborted) note.textContent = scopeError(error);
      } finally {
        prepare.disabled = false;
      }
    });
    prepare.hidden = !!pending;
    dialog.body.append(content, note);
    dialog.footer.append(button('关闭', close), prepare, check, recover, apply);
    if (pending) {
      note.textContent = '上次采纳的结果还没有确认，请先核对原操作。';
      await check.click();
    } else await prepare.click();
  };
  if (options.canApply) root.append(button('核对并采纳需求', open));
  void readState();
  return root;
}
