import {
  api,
  button,
  clearDraft,
  coordinateDraft,
  el,
  field,
  formatDate,
  openDialog,
  readDraft,
  requestId,
  saveDraft,
  type ViewContext,
} from './ui.js';

type Contribution = {
  id: string;
  resourceId: string;
  expectedRevision: number;
  expectedDigest: string;
  summary: string;
  content: string;
};
type View = {
  proposal: {
    teamId: string;
    input: Contribution;
    author: { id: string; name: string };
    createdAt: string;
  };
  digest: string;
  state: 'pending' | 'reserved' | 'accepted' | 'rejected';
  stale: boolean;
  canDecide: boolean;
  accepted: {
    resourceId: string;
    revision: number;
    digest: string;
    actor: { name: string };
  } | null;
  rejected: { actor: { name: string }; reason: string } | null;
};
type LocalReview = {
  digest: string;
  record: {
    id: string;
    binding: {
      review: { taskId: string };
      source: {
        resourceId: string;
        name: string;
        revision: number;
        connectionId: string | null;
        teamId: string | null;
      };
    };
  };
};
type LocalInput = {
  taskId: string;
  reviewId: string;
  reviewDigest: string;
  contribution: Contribution;
};
type Pending = { input: LocalInput; digest: string };
type LocalResult = {
  state: 'observed' | 'not-found' | 'absent';
  view: View | null;
  executed: false;
};
type Detail = {
  resource: {
    id: string;
    revision: number;
    content: string;
    type: string;
    status: string;
    gitSkillSource?: unknown;
  };
  digest: string;
};
type LocalPreview = {
  previewDigest: string;
  teamName: string;
  teamId: string;
  memberName: string;
  reviewedRevision: number;
  oldContent: string;
  currentContent: string;
  payload: Contribution;
  applied: false;
  executed: false;
};
type Decision =
  | { decision: 'accept'; proposalDigest: string }
  | { decision: 'reject'; proposalDigest: string; reason: string };
const base = '/api/product/materials/team-contributions';
const path = (id: string, proposal?: string) =>
  '/api/product/resources/' +
  encodeURIComponent(id) +
  '/contributions' +
  (proposal ? '/' + encodeURIComponent(proposal) : '');
const hash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const p = (text: string) => el('p', { className: 'muted' }, text);
const message = (error: unknown) =>
  error instanceof Error ? error.message : '操作未确认，请核对原请求。';
const states: Record<View['state'], string> = {
  pending: '等待维护者审阅',
  reserved: '接受事务已预留，尚未确认发布',
  accepted: '已接受并生成新版本',
  rejected: '已拒绝',
};
function scoped(ctx: ViewContext, title: string) {
  const dialog = openDialog(title);
  ctx.signal.addEventListener('abort', dialog.close, { once: true });
  dialog.dialog.addEventListener(
    'close',
    () => ctx.signal.removeEventListener('abort', dialog.close),
    { once: true },
  );
  return { ...dialog, live: () => !ctx.signal.aborted && dialog.dialog.open };
}
function text(title: string, value: string) {
  return el(
    'details',
    {},
    el('summary', {}, title),
    el('pre', { className: 'reader-source' }, value),
  );
}
async function retain<T>(key: string, value: T) {
  await coordinateDraft(
    key,
    () => {
      const old = readDraft<T>(key);
      if (old && !same(old, value)) throw Error('本机保留了不同操作，请先核对。');
      saveDraft(key, value);
      if (!same(readDraft(key), value)) throw Error('无法保留原操作，本次未发送。');
    },
    '无法保留待核对状态，本次未发送。',
  );
}
async function clear<T>(key: string, value: T) {
  await coordinateDraft(
    key,
    () => {
      const old = readDraft<T>(key);
      if (old && !same(old, value)) throw Error('本机保留了不同操作。');
      clearDraft(key);
      if (readDraft(key)) throw Error('回执已确认，但无法清理本机记录。');
    },
    '无法清理本机待核对状态。',
  );
}
function validate(view: View, id: string, proposalId?: string) {
  if (
    !view ||
    view.proposal?.input.resourceId !== id ||
    (proposalId && view.proposal.input.id !== proposalId) ||
    !hash(view.digest) ||
    !Object.hasOwn(states, view.state) ||
    !hash(view.proposal.input.expectedDigest)
  )
    throw Error('提案回执身份不一致。');
  if (
    view.state === 'accepted' &&
    (!view.accepted ||
      view.accepted.resourceId !== id ||
      view.accepted.revision !== view.proposal.input.expectedRevision + 1 ||
      !hash(view.accepted.digest))
  )
    throw Error('缺少准确发布回执。');
  if (view.state === 'rejected' && !view.rejected) throw Error('缺少准确拒绝决定。');
  return view;
}
function summaryCard(view: View) {
  return el(
    'section',
    { className: 'panel stack' },
    el('strong', {}, states[view.state] + ' · 基线 v' + view.proposal.input.expectedRevision),
    p(view.proposal.author.name + ' · ' + formatDate(view.proposal.createdAt)),
    el('p', {}, view.proposal.input.summary),
    ...(view.stale && ['pending', 'reserved'].includes(view.state)
      ? [p('资源基线已变化，不可直接接受。')]
      : []),
    ...(view.accepted
      ? [
          p(
            '实际发布 v' +
              view.accepted.revision +
              ' · ' +
              view.accepted.actor.name +
              ' · ' +
              view.accepted.digest,
          ),
        ]
      : []),
    ...(view.rejected
      ? [p('拒绝 · ' + view.rejected.actor.name + '：' + view.rejected.reason)]
      : []),
  );
}
export async function openTeamContributionFromReview(ctx: ViewContext, receipt: LocalReview) {
  const source = receipt.record.binding.source,
    review = receipt.record.binding.review;
  if (!source.connectionId || !source.teamId) return;
  const dialog = scoped(ctx, '提交团队改进 · ' + source.name),
    key = 'team-contribution:' + review.taskId + ':' + receipt.record.id;
  const body = el('div', { className: 'stack' }),
    status = p('正在读取原团队资源…'),
    history = el('div', { className: 'stack' });
  dialog.body.append(status, body, history);
  let pending = readDraft<Pending>(key),
    busy = false;
  const observed = (result: LocalResult, retained?: Pending) => {
    if (result.state !== 'observed' || !result.view || result.executed !== false)
      throw Error('远端原提案尚未确认。');
    const view = validate(result.view, source.resourceId, retained?.input.contribution.id);
    if (
      view.proposal.teamId !== source.teamId ||
      (retained && !same(view.proposal.input, retained.input.contribution))
    )
      throw Error('团队原提案身份不匹配。');
    return view;
  };
  const complete = async (result: LocalResult, retained: Pending) => {
    const view = observed(result, retained);
    await clear(key, retained);
    pending = null;
    if (!dialog.live()) return;
    body.replaceChildren(
      summaryCard(view),
      text('实际已共享的候选正文', view.proposal.input.content),
    );
    status.textContent = '已核对准确团队提案。提交本身不修改资源或执行技能。';
    dialog.footer.replaceChildren(
      button('核对团队决定', async () => {
        try {
          const next = observed(
            await api<LocalResult>(base + '/' + view.proposal.input.id),
            retained,
          );
          if (dialog.live())
            body.replaceChildren(
              summaryCard(next),
              text('实际已共享的候选正文', next.proposal.input.content),
            );
        } catch (error) {
          if (dialog.live()) status.textContent = message(error);
        }
      }),
      button('关闭', dialog.close),
    );
  };
  const applyOriginal = async (retained: Pending) => {
    if (busy || !dialog.live()) return;
    busy = true;
    try {
      status.textContent = '正在提交明确共享的正文与说明…';
      await complete(
        await api<LocalResult>(base + '/apply', {
          method: 'POST',
          body: JSON.stringify({ ...retained.input, previewDigest: retained.digest }),
        }),
        retained,
      );
    } catch (error) {
      if (dialog.live()) {
        status.textContent = message(error);
        recovery();
      }
    } finally {
      busy = false;
    }
  };
  const recovery = () => {
    if (!pending || !dialog.live()) return;
    const retained = pending;
    if (
      retained.input.taskId !== review.taskId ||
      retained.input.reviewId !== receipt.record.id ||
      retained.input.reviewDigest !== receipt.digest ||
      retained.input.contribution.resourceId !== source.resourceId
    ) {
      status.textContent = '原提交与当前复盘不一致，请人工核对。';
      return;
    }
    body.replaceChildren(
      p('原提案 ' + retained.input.contribution.id),
      el('p', {}, retained.input.contribution.summary),
      text('原共享正文', retained.input.contribution.content),
    );
    const retry = button('重试准确原提案', () => applyOriginal(retained));
    retry.hidden = true;
    const check = button(
      '核对原团队提案',
      async () => {
        if (busy) return;
        busy = true;
        check.disabled = true;
        retry.hidden = true;
        try {
          const result = await api<LocalResult>(base + '/' + retained.input.contribution.id);
          if (result.state === 'observed') await complete(result, retained);
          else if (dialog.live() && ['absent', 'not-found'].includes(result.state)) {
            status.textContent = '尚未确认原提案，可明确重试不变输入。';
            retry.hidden = false;
          }
        } catch (error) {
          if (dialog.live()) status.textContent = message(error);
        } finally {
          busy = false;
          check.disabled = false;
        }
      },
      'button primary',
    );
    dialog.footer.replaceChildren(check, retry);
  };
  if (pending) {
    recovery();
    return;
  }
  try {
    const listing = await api<{
      items: { id: string; revision: number; summary: string }[];
      issueCount: number;
      truncated: boolean;
    }>(
      base +
        '?task=' +
        encodeURIComponent(review.taskId) +
        '&review=' +
        receipt.record.id +
        '&digest=' +
        receipt.digest,
      { signal: ctx.signal },
    );
    if (!dialog.live()) return;
    if (listing.items.length) {
      history.append(el('h3', {}, '原提交历史'));
      for (const item of listing.items)
        history.append(
          el(
            'section',
            { className: 'panel stack' },
            el('p', {}, item.summary),
            p('基线 v' + item.revision + ' · ' + item.id),
            button(
              '核对该提案',
              async () => {
                try {
                  const view = observed(await api<LocalResult>(base + '/' + item.id));
                  if (dialog.live()) history.append(summaryCard(view));
                } catch (error) {
                  if (dialog.live()) status.textContent = message(error);
                }
              },
              'button secondary small',
            ),
          ),
        );
    }
    if (listing.issueCount || listing.truncated) history.append(p('部分本机提交记录未完整读取。'));
    const detail = await api<Detail>(
      '/api/product/materials/resource-catalog/' +
        source.resourceId +
        '?connection=' +
        source.connectionId,
      { signal: ctx.signal },
    );
    if (!dialog.live()) return;
    if (
      detail.resource.id !== source.resourceId ||
      !hash(detail.digest) ||
      detail.resource.status !== 'active' ||
      !['skill', 'knowledge'].includes(detail.resource.type) ||
      detail.resource.gitSkillSource
    ) {
      status.textContent = '原团队资源不可用或需通过原 Git 维护流程处理。';
      return;
    }
    status.textContent =
      '复盘版本 v' +
      source.revision +
      '；团队目录当前 v' +
      detail.resource.revision +
      '。不会自动复制本机复盘。';
    const summary = el('textarea', {
      className: 'input',
      rows: 3,
      maxLength: 4096,
      placeholder: '仅写可以共享给团队的改进说明',
    });
    const content = el('textarea', {
      className: 'input',
      rows: 10,
      maxLength: 49152,
      value: detail.resource.content,
    });
    const previewHost = el('div', { className: 'stack' }),
      confirm = el('input', { type: 'checkbox' });
    let preview: LocalPreview | null = null,
      input: LocalInput | null = null;
    const update = () => {
      const frozen = busy || !!pending;
      summary.disabled = frozen;
      content.disabled = frozen;
      prepare.disabled = frozen || !summary.value.trim() || !content.value.trim();
      confirm.disabled = frozen;
      apply.disabled = frozen || !preview || !confirm.checked;
    };
    const invalidate = () => {
      preview = null;
      input = null;
      confirm.checked = false;
      previewHost.replaceChildren();
      update();
    };
    const prepare = button(
      '预览团队共享提案',
      async () => {
        if (busy || !dialog.live()) return;
        invalidate();
        busy = true;
        update();
        const chosen: LocalInput = {
          taskId: review.taskId,
          reviewId: receipt.record.id,
          reviewDigest: receipt.digest,
          contribution: {
            id: requestId(),
            resourceId: source.resourceId,
            expectedRevision: detail.resource.revision,
            expectedDigest: detail.digest,
            summary: summary.value.trim(),
            content: content.value,
          },
        };
        try {
          const result = await api<LocalPreview>(base + '/preview', {
            method: 'POST',
            body: JSON.stringify(chosen),
            signal: ctx.signal,
          });
          if (!dialog.live()) return;
          if (
            result.applied !== false ||
            result.executed !== false ||
            result.teamId !== source.teamId ||
            !hash(result.previewDigest) ||
            !same(result.payload, chosen.contribution)
          )
            throw Error('共享预览与原选择不一致。');
          preview = result;
          input = chosen;
          previewHost.replaceChildren(
            el('h3', {}, '将提交给 ' + result.teamName + ' · ' + result.memberName),
            el('p', {}, result.payload.summary),
            text('复盘所用历史原文（仅本机）', result.oldContent),
            text('团队当前正文', result.currentContent),
            text('将共享的候选正文', result.payload.content),
            p(
              '仅共享说明、候选正文及准确版本身份，不自动共享任务、复盘原文、回执或本机路径。请人工检查候选文本中没有秘密或无权分发的资料。',
            ),
            el(
              'label',
              { className: 'check-line' },
              confirm,
              '已核对共享内容与团队，明确确认提交提案',
            ),
          );
        } catch (error) {
          if (dialog.live()) status.textContent = message(error);
        } finally {
          busy = false;
          if (dialog.live()) update();
        }
      },
      'button secondary',
    );
    const apply = button(
      '确认提交团队提案',
      async () => {
        if (busy || !preview || !input || !confirm.checked) return;
        const retained = { input, digest: preview.previewDigest };
        busy = true;
        update();
        try {
          await retain(key, retained);
          pending = retained;
        } catch (error) {
          if (dialog.live()) status.textContent = message(error);
        } finally {
          busy = false;
        }
        if (pending) await applyOriginal(pending);
        else update();
      },
      'button primary',
    );
    summary.addEventListener('input', invalidate);
    content.addEventListener('input', invalidate);
    confirm.addEventListener('change', update);
    body.append(
      field('明确共享的改进说明', summary),
      field('候选团队资源正文', content),
      previewHost,
    );
    dialog.footer.replaceChildren(prepare, apply);
    update();
  } catch (error) {
    if (dialog.live()) status.textContent = message(error);
  }
}

export async function openTeamResourceContributions(ctx: ViewContext, detail: Detail) {
  const dialog = scoped(ctx, '团队资源改进提案'),
    status = p('正在读取提案…'),
    body = el('div', { className: 'stack' });
  dialog.body.append(status, body);
  const resourceId = detail.resource.id;
  let busy = false;
  const show = async (view: View) => {
    validate(view, resourceId);
    if (!dialog.live()) return;
    // Bind the actual displayed base to the proposal rather than an older
    // resource detail captured when the dialog opened.
    const current = await api<Detail>('/api/product/resources/' + encodeURIComponent(resourceId), {
      signal: ctx.signal,
    });
    if (!dialog.live()) return;
    if (current.resource.id !== resourceId || !hash(current.digest))
      throw Error('当前资源身份尚未核对。');
    const stale =
      view.stale ||
      current.resource.revision !== view.proposal.input.expectedRevision ||
      current.digest !== view.proposal.input.expectedDigest;
    const key = 'team-contribution-decision:' + resourceId + ':' + view.proposal.input.id;
    const original = readDraft<Decision>(key);
    body.replaceChildren(
      summaryCard(view),
      text('当前目录正文 v' + current.resource.revision, current.resource.content),
      text('候选正文', view.proposal.input.content),
    );
    if (original && original.proposalDigest !== view.digest) {
      status.textContent = '本机待核对决定与原提案不一致。';
      return;
    }
    if (['accepted', 'rejected'].includes(view.state)) {
      if (original) await clear(key, original);
      status.textContent = '已核对团队最终决定，不再次发送。';
      dialog.footer.replaceChildren(
        button(
          '刷新资源',
          () => {
            dialog.close();
            ctx.refresh();
          },
          'button primary',
        ),
        button('返回提案列表', load),
      );
      return;
    }
    const send = async (decision: Decision) => {
      if (busy || !dialog.live()) return;
      busy = true;
      try {
        await retain(key, decision);
        const result = validate(
          await api<View>(path(resourceId, view.proposal.input.id) + '/decision', {
            method: 'POST',
            body: JSON.stringify(decision),
          }),
          resourceId,
          view.proposal.input.id,
        );
        if (
          result.digest !== view.digest ||
          result.state !== (decision.decision === 'accept' ? 'accepted' : 'rejected')
        )
          throw Error('原决定回执未确认。');
        await show(result);
      } catch (error) {
        if (dialog.live()) {
          status.textContent = message(error) + '。保留原决定，请先核对。';
          recovery();
        }
      } finally {
        busy = false;
      }
    };
    const recovery = () => {
      const saved = readDraft<Decision>(key);
      if (!saved || !dialog.live()) return;
      const retry = button('重试准确原决定', () => send(saved));
      retry.hidden = true;
      const inspect = button(
        '核对原团队决定',
        async () => {
          if (busy) return;
          busy = true;
          inspect.disabled = true;
          retry.hidden = true;
          try {
            const actual = validate(
              await api<View>(path(resourceId, view.proposal.input.id), { signal: ctx.signal }),
              resourceId,
              view.proposal.input.id,
            );
            if (actual.digest !== saved.proposalDigest) throw Error('原提案身份变化。');
            if (['accepted', 'rejected'].includes(actual.state)) await show(actual);
            else if (dialog.live()) {
              status.textContent =
                '原决定尚未确认。' +
                (actual.stale ? '当前资源已变化；不允许接受旧版本。' : '可明确重试原决定。');
              retry.hidden = !(actual.canDecide && (saved.decision === 'reject' || !actual.stale));
            }
          } catch (error) {
            if (dialog.live()) status.textContent = message(error);
          } finally {
            busy = false;
            inspect.disabled = false;
          }
        },
        'button primary',
      );
      dialog.footer.replaceChildren(inspect, retry, button('返回提案列表', load));
    };
    if (original) {
      recovery();
      return;
    }
    dialog.footer.replaceChildren(button('返回提案列表', load));
    status.textContent = '提案尚未产生目录版本。';
    if (!view.canDecide) return;
    const choice = el(
      'select',
      { className: 'input' },
      el('option', { value: '' }, '选择决定'),
      el('option', { value: 'accept', disabled: stale }, '接受并发布新版本'),
      el('option', { value: 'reject' }, '拒绝'),
    );
    const reason = el('textarea', {
      className: 'input',
      rows: 3,
      maxLength: 4096,
      placeholder: '拒绝原因（共享给团队）',
    });
    const confirm = el('input', { type: 'checkbox' });
    const update = () => {
      reason.disabled = choice.value !== 'reject';
      apply.disabled =
        busy ||
        !confirm.checked ||
        !choice.value ||
        (choice.value === 'accept' && stale) ||
        (choice.value === 'reject' && !reason.value.trim());
    };
    const apply = button(
      '确认团队决定',
      async () => {
        if (busy || apply.disabled) return;
        await send(
          choice.value === 'accept'
            ? { decision: 'accept', proposalDigest: view.digest }
            : { decision: 'reject', proposalDigest: view.digest, reason: reason.value.trim() },
        );
      },
      'button primary',
    );
    choice.addEventListener('change', () => {
      confirm.checked = false;
      update();
    });
    reason.addEventListener('input', () => {
      confirm.checked = false;
      update();
    });
    confirm.addEventListener('change', update);
    body.append(
      field('决定', choice),
      field('拒绝原因', reason),
      el('label', { className: 'check-line' }, confirm, '已核对原提案、基线及候选正文，确认此决定'),
    );
    dialog.footer.prepend(apply);
    update();
  };
  async function load() {
    if (!dialog.live()) return;
    try {
      const result = await api<{ items: View[]; issueCount: number; truncated: boolean }>(
        path(resourceId),
        { signal: ctx.signal },
      );
      if (!dialog.live()) return;
      status.textContent = '实际团队提案；只有原资源编辑权限可以决策。';
      body.replaceChildren(
        ...result.items.map((item) => {
          validate(item, resourceId);
          return el(
            'section',
            { className: 'stack' },
            summaryCard(item),
            button(
              '审阅 ' + item.proposal.input.summary,
              async () => {
                try {
                  await show(item);
                } catch (error) {
                  if (dialog.live()) status.textContent = message(error);
                }
              },
              'button secondary',
            ),
          );
        }),
        ...(result.items.length ? [] : [p('暂无提案。')]),
        ...(result.issueCount || result.truncated
          ? [p('列表为有界结果，可按原提案 ID 查询。')]
          : []),
      );
      const id = el('input', { className: 'input', placeholder: '完整提案 UUID' });
      body.append(
        field('按原提案 ID 查询', id),
        button('读取指定提案', async () => {
          if (!/^[a-f0-9-]{36}$/.test(id.value.trim())) {
            status.textContent = '请输入完整提案 ID。';
            return;
          }
          try {
            await show(await api<View>(path(resourceId, id.value.trim()), { signal: ctx.signal }));
          } catch (error) {
            if (dialog.live()) status.textContent = message(error);
          }
        }),
      );
      dialog.footer.replaceChildren(button('关闭', dialog.close));
    } catch (error) {
      if (dialog.live()) status.textContent = message(error);
    }
  }
  await load();
}
