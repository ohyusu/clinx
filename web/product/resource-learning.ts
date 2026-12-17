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

import { openTeamContributionFromReview } from './team-resource-contributions.js';

const endpoint = '/api/product/materials/';
type Use = 'used' | 'not-used' | 'unknown';
type Assessment = 'helpful' | 'needs-improvement' | 'unknown';
type Evidence = {
  runId: string;
  receiptDigest: string;
  checks: { id: string; execution: string; observation: string }[];
};
type ReviewInput = {
  id: string;
  taskId: string;
  snapshotId: string;
  contentDigest: string;
  reportedUse: Use;
  assessment: Assessment;
  note: string;
  improvement?: string;
  evidence?: { runId: string; receiptDigest: string };
};
type Source = {
  resourceId: string;
  name: string;
  revision: number;
  resourceDigest: string;
  connectionId: string | null;
  teamId: string | null;
  role: string;
};
type ReviewBinding = { review: ReviewInput; source: Source; evidence: Evidence | null };
type ReviewPreview = {
  binding: ReviewBinding;
  previewDigest: string;
  trust: 'reported-use-not-attested';
  applied: false;
  executed: false;
};
type ReviewReceipt = {
  record: {
    id: string;
    createdAt: string;
    binding: ReviewBinding;
    previewDigest: string;
    trust: 'reported-use-not-attested';
    executed: false;
  };
  digest: string;
};
type ImproveInput = {
  requestId: string;
  taskId: string;
  reviewId: string;
  reviewDigest: string;
  resourceId: string;
  expectedRevision: number;
  expectedDigest: string;
  content: string;
};
type ImprovePreview = {
  requestId: string;
  resourceId: string;
  previousRevision: number;
  proposedRevision: number;
  reviewedRevision: number;
  oldContent: string;
  currentContent: string;
  proposedContent: string;
  previewDigest: string;
  applied: false;
  executed: false;
};
type CatalogResult = { resource: { id: string; revision: number; content: string } };
type Pending<T> = { input: T; digest: string };
const isHash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : '操作未确认，请核对原回执。';
const p = (text: string) => el('p', { className: 'muted' }, text);
const uses: Record<Use, string> = {
  used: '报告已使用',
  'not-used': '报告未使用',
  unknown: '使用情况未知',
};
const assessments: Record<Assessment, string> = {
  helpful: '报告有帮助',
  'needs-improvement': '报告有待改进',
  unknown: '效果未知',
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
function same(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right);
}
// A retained input stays only in this browser until the exact local receipt is
// confirmed. We do not persist drafts before an explicit save gesture.
async function retain<T>(key: string, pending: Pending<T>) {
  await coordinateDraft(
    key,
    () => {
      const old = readDraft<Pending<T>>(key);
      if (old && !same(old, pending)) throw Error('另一页面保留了待核对操作，不会重复发送。');
      saveDraft(key, pending);
      if (!same(readDraft(key), pending)) throw Error('无法保留原操作，本次未发送。');
    },
    '无法协调本机记录，本次未发送。',
  );
}
async function clear<T>(key: string, pending: Pending<T>) {
  await coordinateDraft(
    key,
    () => {
      const old = readDraft<Pending<T>>(key);
      if (old && !same(old, pending)) throw Error('另一页面保留了不同操作，请核对原记录。');
      clearDraft(key);
      if (readDraft(key)) throw Error('保存已确认，但无法清理本机待核对记录。');
    },
    '无法清理本机待核对记录。',
  );
}
function reviewedReceipt(receipt: ReviewReceipt, pending: Pending<ReviewInput>) {
  const actual = receipt?.record;
  if (
    !actual ||
    actual.id !== pending.input.id ||
    actual.previewDigest !== pending.digest ||
    !same(actual.binding.review, pending.input) ||
    actual.trust !== 'reported-use-not-attested' ||
    actual.executed !== false ||
    !isHash(receipt.digest)
  )
    throw Error('复盘回执不匹配原操作。');
  return receipt;
}
function observedContent(value: string, title: string) {
  return el(
    'details',
    {},
    el('summary', {}, title),
    el('pre', { className: 'reader-source' }, value),
  );
}
async function openImprovement(ctx: ViewContext, receipt: ReviewReceipt) {
  const dialog = scoped(ctx, '审阅资源改进 · ' + receipt.record.binding.source.name);
  const source = receipt.record.binding.source,
    review = receipt.record.binding.review;
  const key = 'resource-improvement:' + review.taskId + ':' + review.id;
  const state = p('正在核对原资源…'),
    body = el('div', { className: 'stack' });
  dialog.body.append(state, body);
  let busy = false,
    pending = readDraft<Pending<ImproveInput>>(key);
  const verify = (result: CatalogResult, retained: Pending<ImproveInput>) => {
    const saved = result?.resource;
    if (
      !saved ||
      saved.id !== retained.input.resourceId ||
      saved.revision !== retained.input.expectedRevision + 1 ||
      saved.content !== retained.input.content
    )
      throw Error('目录回执与原改进版本不一致。');
  };
  const complete = async (result: CatalogResult, retained: Pending<ImproveInput>) => {
    verify(result, retained);
    await clear(key, retained);
    pending = null;
    if (!dialog.live()) return;
    state.textContent =
      '改进已作为资源第 ' + result.resource.revision + ' 版保存。历史任务不会被更新。';
    body.replaceChildren(
      p('下一项独立工作可明确选择此新版进行验证。没有执行技能、自动采用或推断提效。'),
    );
    dialog.footer.replaceChildren(
      button(
        '查看新版资源',
        () => {
          dialog.close();
          ctx.navigate('/app/resources/' + encodeURIComponent(source.resourceId));
        },
        'button primary',
      ),
    );
  };
  const applyOriginal = async (retained: Pending<ImproveInput>) => {
    if (busy || !dialog.live()) return;
    busy = true;
    try {
      state.textContent = '正在保存已核对的新版本…';
      await complete(
        await api<CatalogResult>(endpoint + 'resource-improvement/apply', {
          method: 'POST',
          body: JSON.stringify({ ...retained.input, previewDigest: retained.digest }),
        }),
        retained,
      );
    } catch (error) {
      if (dialog.live()) {
        state.textContent = errorText(error);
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
      retained.input.reviewId !== review.id ||
      retained.input.reviewDigest !== receipt.digest ||
      retained.input.resourceId !== source.resourceId
    ) {
      state.textContent = '原改进记录身份不匹配，请保留并核对。';
      return;
    }
    body.replaceChildren(
      p(
        '原提交 ' +
          retained.input.requestId +
          ' · v' +
          retained.input.expectedRevision +
          ' → v' +
          (retained.input.expectedRevision + 1),
      ),
      observedContent(retained.input.content, '原候选正文'),
    );
    const retry = button('重试准确原改进', () => applyOriginal(retained), 'button secondary');
    retry.hidden = true;
    const inspect = button(
      '核对原改进结果',
      async () => {
        if (busy) return;
        busy = true;
        inspect.disabled = true;
        retry.hidden = true;
        try {
          const result = await api<{ state: string; result?: CatalogResult }>(
            '/api/product/requests/' + retained.input.requestId,
          );
          if (result.state === 'committed' && result.result)
            await complete(result.result, retained);
          else if (dialog.live() && result.state === 'not_committed') {
            state.textContent = '原提交尚未确认，可用不变输入重试；不会自动创建新版本。';
            retry.hidden = false;
          }
        } catch (error) {
          if (dialog.live()) {
            state.textContent = errorText(error);
            if ((error as { status?: number }).status === 404) retry.hidden = false;
          }
        } finally {
          busy = false;
          inspect.disabled = false;
        }
      },
      'button primary',
    );
    dialog.footer.replaceChildren(inspect, retry);
  };
  if (pending) {
    recovery();
    return;
  }
  try {
    const detail = await api<{
      resource: {
        id: string;
        revision: number;
        content: string;
        status: string;
        type: string;
        gitSkillSource?: unknown;
      };
      digest: string;
      capabilities: { canEdit: boolean };
    }>('/api/product/resources/' + source.resourceId, { signal: ctx.signal });
    if (!dialog.live()) return;
    if (
      detail.resource.id !== source.resourceId ||
      !isHash(detail.digest) ||
      !detail.capabilities.canEdit ||
      detail.resource.status !== 'active' ||
      !['skill', 'knowledge'].includes(detail.resource.type) ||
      detail.resource.gitSkillSource
    ) {
      state.textContent =
        '此来源应通过原维护方式处理，Git 技能需要原仓库提交，归档资源不能在此更新。';
      return;
    }
    state.textContent =
      '复盘版本 v' +
      source.revision +
      '；目录当前 v' +
      detail.resource.revision +
      '。请审阅差异后明确提出新正文。';
    const content = el('textarea', {
      className: 'input',
      rows: 12,
      value: detail.resource.content,
      maxLength: 49152,
    });
    const status = el('div', { className: 'stack' });
    const confirm = el('input', { type: 'checkbox' });
    let preview: ImprovePreview | null = null,
      input: ImproveInput | null = null;
    const update = () => {
      content.disabled = busy || !!pending;
      prepare.disabled = busy || !!pending || !content.value.trim();
      confirm.disabled = busy || !!pending;
      apply.disabled = busy || !!pending || !preview || !confirm.checked;
    };
    const invalidate = () => {
      preview = null;
      input = null;
      confirm.checked = false;
      status.replaceChildren();
      update();
    };
    const prepare = button(
      '预览改进版本',
      async () => {
        if (busy || !dialog.live()) return;
        invalidate();
        busy = true;
        update();
        const selected: ImproveInput = {
          requestId: requestId(),
          taskId: review.taskId,
          reviewId: review.id,
          reviewDigest: receipt.digest,
          resourceId: source.resourceId,
          expectedRevision: detail.resource.revision,
          expectedDigest: detail.digest,
          content: content.value,
        };
        try {
          const result = await api<ImprovePreview>(endpoint + 'resource-improvement/preview', {
            method: 'POST',
            body: JSON.stringify(selected),
            signal: ctx.signal,
          });
          if (!dialog.live()) return;
          if (
            result.requestId !== selected.requestId ||
            result.resourceId !== selected.resourceId ||
            result.previousRevision !== selected.expectedRevision ||
            result.proposedRevision !== selected.expectedRevision + 1 ||
            result.proposedContent !== selected.content ||
            result.applied !== false ||
            result.executed !== false ||
            !isHash(result.previewDigest)
          )
            throw Error('改进预览与候选不一致。');
          input = selected;
          preview = result;
          status.replaceChildren(
            el(
              'h3',
              {},
              '核对版本变更 v' + result.previousRevision + ' → v' + result.proposedRevision,
            ),
            observedContent(result.oldContent, '原复盘所用 v' + result.reviewedRevision),
            observedContent(result.currentContent, '目录当前正文'),
            observedContent(result.proposedContent, '拟保存的新正文'),
            p('只保存你明确编辑的正文；私有复盘说明、任务和回执不会自动复制到资源目录。'),
            el(
              'label',
              { className: 'check-line' },
              confirm,
              '已核对原版本、当前版本及候选正文，确认保存新版本',
            ),
          );
        } catch (error) {
          if (dialog.live()) state.textContent = errorText(error);
        } finally {
          busy = false;
          if (dialog.live()) update();
        }
      },
      'button secondary',
    );
    const apply = button(
      '确认发布本机新版本',
      async () => {
        if (busy || !preview || !input || !confirm.checked) return;
        const retained = { input, digest: preview.previewDigest };
        busy = true;
        update();
        try {
          await retain(key, retained);
          pending = retained;
        } catch (error) {
          if (dialog.live()) state.textContent = errorText(error);
        } finally {
          busy = false;
        }
        if (pending) await applyOriginal(pending);
        else update();
      },
      'button primary',
    );
    content.addEventListener('input', invalidate);
    confirm.addEventListener('change', update);
    body.append(
      el('h3', {}, '复盘改进建议'),
      el('p', {}, review.improvement ?? ''),
      field('候选资源正文', content, '保留原维护者、标签及辅助文件；不自动安装或执行。'),
      status,
    );
    dialog.footer.replaceChildren(prepare, apply);
    update();
  } catch (error) {
    if (dialog.live()) state.textContent = errorText(error);
  }
}

export async function openResourceReview(
  ctx: ViewContext,
  selected: { taskId: string; snapshotId: string; contentDigest: string; title: string },
  canWrite: boolean,
) {
  const dialog = scoped(ctx, '资源复盘 · ' + selected.title);
  const base = endpoint + 'resource-reviews',
    key = 'resource-review:' + selected.taskId + ':' + selected.snapshotId;
  const status = p('正在读取本机复盘…'),
    body = el('div', { className: 'stack' });
  dialog.body.append(status, body);
  let busy = false,
    pending = readDraft<Pending<ReviewInput>>(key),
    canImprove = false,
    capsCanContribute = false;
  const complete = async (receipt: ReviewReceipt, retained: Pending<ReviewInput>) => {
    reviewedReceipt(receipt, retained);
    await clear(key, retained);
    pending = null;
    if (!dialog.live()) return;
    status.textContent = '已核对原复盘回执。它是报告，不是实际调用或提效证明。';
    body.replaceChildren(reviewCard(receipt));
    dialog.footer.replaceChildren(button('关闭', dialog.close));
  };
  const applyOriginal = async (retained: Pending<ReviewInput>) => {
    if (busy || !dialog.live()) return;
    busy = true;
    try {
      status.textContent = '正在保存原复盘…';
      await complete(
        await api<ReviewReceipt>(base + '/apply', {
          method: 'POST',
          body: JSON.stringify({ review: retained.input, previewDigest: retained.digest }),
        }),
        retained,
      );
    } catch (error) {
      if (dialog.live()) {
        status.textContent = errorText(error);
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
      retained.input.taskId !== selected.taskId ||
      retained.input.snapshotId !== selected.snapshotId ||
      retained.input.contentDigest !== selected.contentDigest
    ) {
      status.textContent = '原复盘身份不匹配，请保留原记录。';
      return;
    }
    body.replaceChildren(
      p('原操作 ' + retained.input.id + ' · ' + uses[retained.input.reportedUse]),
      el('p', {}, retained.input.note),
    );
    const retry = button('重试准确原复盘', () => applyOriginal(retained), 'button secondary');
    retry.hidden = true;
    retry.disabled = !canWrite;
    const check = button(
      '核对原复盘结果',
      async () => {
        if (busy) return;
        busy = true;
        check.disabled = true;
        retry.hidden = true;
        try {
          await complete(
            await api<ReviewReceipt>(
              base + '/' + retained.input.id + '?task=' + encodeURIComponent(selected.taskId),
            ),
            retained,
          );
        } catch (error) {
          if (dialog.live()) {
            status.textContent = errorText(error);
            if ((error as { status?: number }).status === 404 && canWrite) retry.hidden = false;
          }
        } finally {
          busy = false;
          check.disabled = false;
        }
      },
      'button primary',
    );
    dialog.footer.replaceChildren(check, retry);
  };
  function reviewCard(receipt: ReviewReceipt) {
    const { review, source, evidence } = receipt.record.binding;
    return el(
      'section',
      { className: 'panel stack' },
      el(
        'strong',
        {},
        'v' +
          source.revision +
          ' · ' +
          uses[review.reportedUse] +
          ' · ' +
          assessments[review.assessment],
      ),
      p(formatDate(receipt.record.createdAt) + ' · 本机报告，未作独立证实'),
      el('p', {}, review.note),
      ...(evidence
        ? [
            p(
              '关联运行 ' +
                evidence.runId +
                '：' +
                evidence.checks.filter((c) => c.observation === 'pass').length +
                ' 项记录通过。未核对制品完整性、当前适用性或因果关系。',
            ),
          ]
        : []),
      ...(review.improvement
        ? [
            el('h4', {}, '改进建议'),
            el('p', {}, review.improvement),
            canImprove && source.connectionId === null && source.teamId === null
              ? button(
                  '审阅并改进本机资源',
                  () => openImprovement(ctx, receipt),
                  'button secondary',
                )
              : capsCanContribute && source.connectionId && source.teamId
                ? button(
                    '提交团队改进提案',
                    () => openTeamContributionFromReview(ctx, receipt),
                    'button secondary',
                  )
                : p('请由原资源维护者核对建议；不自动写回团队目录。'),
          ]
        : []),
    );
  }
  try {
    const caps = await api<{
      canAdopt: boolean;
      canImproveResource: boolean;
      canContribute: boolean;
    }>(endpoint + 'capabilities', { signal: ctx.signal });
    canWrite = canWrite && caps.canAdopt;
    canImprove = caps.canImproveResource;
    capsCanContribute = caps.canContribute;
    if (!dialog.live()) return;
    if (pending) {
      status.textContent = '存在尚未核对的原复盘。';
      recovery();
      return;
    }
    const history = await api<{ items: ReviewReceipt[]; issueCount: number; truncated: boolean }>(
      base + '?task=' + encodeURIComponent(selected.taskId) + '&snapshot=' + selected.snapshotId,
      { signal: ctx.signal },
    );
    if (!dialog.live()) return;
    status.textContent =
      '明确记录这一固定版本在本次工作的使用与改进线索。不会自动收集会话或衡量提效。';
    const historyHost = el(
      'div',
      { className: 'stack' },
      el('h3', {}, '已有复盘'),
      ...(history.items.length ? history.items.map(reviewCard) : [p('尚无本机复盘。')]),
      ...(history.issueCount || history.truncated
        ? [p('部分历史未完整读取，请核对本机记录。')]
        : []),
    );
    if (!canWrite) {
      body.append(historyHost);
      return;
    }
    const use = el(
      'select',
      { className: 'input' },
      ...Object.entries(uses).map(([value, label]) => el('option', { value }, label)),
    );
    use.value = 'unknown';
    const assessment = el(
      'select',
      { className: 'input' },
      ...Object.entries(assessments).map(([value, label]) => el('option', { value }, label)),
    );
    assessment.value = 'unknown';
    const note = el('textarea', {
      className: 'input',
      rows: 4,
      maxLength: 4096,
      placeholder: '实际使用情况、遇到的问题及可核对的事实',
    });
    const improvement = el('textarea', {
      className: 'input',
      rows: 3,
      maxLength: 4096,
      placeholder: '可复用改进建议，不填写密钥或无关私有内容',
    });
    const evidenceSelect = el(
      'select',
      { className: 'input' },
      el('option', { value: '' }, '不关联运行回执'),
    );
    const evidence = new Map<string, Evidence>();
    let evidenceLoading = false;
    const loadEvidence = button(
      '读取可关联的实际检查回执',
      async () => {
        if (busy || evidenceLoading) return;
        evidenceLoading = true;
        update();
        try {
          const result = await api<{
            items: Evidence[];
            issueCount: number;
            truncated: boolean;
            excluded: boolean;
          }>(base + '/evidence?task=' + encodeURIComponent(selected.taskId), {
            signal: ctx.signal,
          });
          if (!dialog.live()) return;
          invalidate();
          evidence.clear();
          evidenceSelect.replaceChildren(el('option', { value: '' }, '不关联运行回执'));
          for (const item of result.items) {
            evidence.set(item.runId, item);
            evidenceSelect.append(
              el(
                'option',
                { value: item.runId },
                item.runId.slice(0, 8) +
                  ' · ' +
                  item.checks.length +
                  ' 项检查 · ' +
                  item.checks.filter((c) => c.observation === 'pass').length +
                  ' 项记录通过',
              ),
            );
          }
          status.textContent = result.excluded
            ? '检查回执受当前上下文排除规则约束。'
            : '已读取可关联的回执元数据；不代表资源使用或提效。';
        } catch (error) {
          if (dialog.live()) status.textContent = errorText(error);
        } finally {
          evidenceLoading = false;
          if (dialog.live()) update();
        }
      },
      'button secondary',
    );
    const previewHost = el('div', { className: 'stack' }),
      confirm = el('input', { type: 'checkbox' });
    let preview: ReviewPreview | null = null,
      input: ReviewInput | null = null;
    const update = () => {
      const locked = busy || !!pending;
      use.disabled = locked;
      assessment.disabled = locked || use.value !== 'used';
      note.disabled = locked;
      improvement.disabled = locked;
      evidenceSelect.disabled = locked || evidenceLoading;
      loadEvidence.disabled = locked || evidenceLoading;
      prepare.disabled = locked || evidenceLoading || !note.value.trim();
      confirm.disabled = locked;
      apply.disabled = locked || !preview || !confirm.checked;
    };
    const invalidate = () => {
      preview = null;
      input = null;
      confirm.checked = false;
      previewHost.replaceChildren();
      update();
    };
    const prepare = button(
      '预览复盘记录',
      async () => {
        if (busy || !dialog.live()) return;
        invalidate();
        busy = true;
        update();
        const run = evidence.get(evidenceSelect.value);
        const chosen: ReviewInput = {
          id: requestId(),
          taskId: selected.taskId,
          snapshotId: selected.snapshotId,
          contentDigest: selected.contentDigest,
          reportedUse: use.value as Use,
          assessment: assessment.value as Assessment,
          note: note.value.trim(),
          ...(improvement.value.trim() ? { improvement: improvement.value.trim() } : {}),
          ...(run ? { evidence: { runId: run.runId, receiptDigest: run.receiptDigest } } : {}),
        };
        try {
          const result = await api<ReviewPreview>(base + '/preview', {
            method: 'POST',
            body: JSON.stringify(chosen),
            signal: ctx.signal,
          });
          if (!dialog.live()) return;
          if (
            !same(result.binding.review, chosen) ||
            !isHash(result.previewDigest) ||
            result.applied !== false ||
            result.executed !== false ||
            result.trust !== 'reported-use-not-attested'
          )
            throw Error('复盘预览与选择不一致。');
          preview = result;
          input = chosen;
          previewHost.replaceChildren(
            el('h3', {}, '固定版本复盘 · v' + result.binding.source.revision),
            p(uses[chosen.reportedUse] + ' · ' + assessments[chosen.assessment]),
            el('p', {}, chosen.note),
            ...(chosen.improvement ? [el('p', {}, '改进建议：' + chosen.improvement)] : []),
            ...(result.binding.evidence
              ? [p('关联回执 ' + result.binding.evidence.runId + '；仅记录检查元数据。')]
              : []),
            p('保存后留在本机。为核对响应丢失，提交时会临时保留不变输入及摘要于本机浏览器。'),
            el(
              'label',
              { className: 'check-line' },
              confirm,
              '已核对固定版本及事实陈述，确认保存本机复盘',
            ),
          );
        } catch (error) {
          if (dialog.live()) status.textContent = errorText(error);
        } finally {
          busy = false;
          if (dialog.live()) update();
        }
      },
      'button secondary',
    );
    const apply = button(
      '确认保存复盘',
      async () => {
        if (busy || !preview || !input || !confirm.checked) return;
        const retained = { input, digest: preview.previewDigest };
        busy = true;
        update();
        try {
          await retain(key, retained);
          pending = retained;
        } catch (error) {
          if (dialog.live()) status.textContent = errorText(error);
        } finally {
          busy = false;
        }
        if (pending) await applyOriginal(pending);
        else update();
      },
      'button primary',
    );
    use.addEventListener('change', () => {
      if (use.value !== 'used') assessment.value = 'unknown';
      invalidate();
    });
    assessment.addEventListener('change', invalidate);
    note.addEventListener('input', invalidate);
    improvement.addEventListener('input', invalidate);
    evidenceSelect.addEventListener('change', invalidate);
    confirm.addEventListener('change', update);
    body.append(
      field('报告使用情况', use),
      field('报告效果', assessment),
      field('实际情况与复盘', note),
      field('改进建议（可选）', improvement),
      loadEvidence,
      field('独立检查回执（可选）', evidenceSelect),
      previewHost,
      historyHost,
    );
    dialog.footer.replaceChildren(prepare, apply);
    update();
  } catch (error) {
    if (dialog.live()) status.textContent = errorText(error);
  }
}
