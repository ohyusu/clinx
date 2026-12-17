import {
  api,
  badge,
  button,
  clearDraft,
  el,
  errorMessage,
  field,
  formatDate,
  link,
  openDialog,
  readDraft,
  requestId,
  saveDraft,
  type ViewContext,
} from './ui.js';

type Candidate = { id: string; digest: string; component: string; components?: string[] };
type VerificationSelection = { receipt: string; claim: string; digest: string };
type VerificationChoice = {
  selection: VerificationSelection;
  startedAt?: string;
  finishedAt?: string;
  applicability: string;
  decision: string;
  items: { obligationId: string; description: string; disposition: string; reason: string }[];
};
type SharedLink = {
  id: string;
  connectionId: string;
  requirementId: string;
  taskId: string;
  state: string;
  remote: { requirement: { title: string; contentRevision: number } };
  task: { title: string };
};
type PublicationInput = {
  requestId: string;
  linkId: string;
  candidate: Candidate;
  artifactId?: string;
  artifactIds?: string[];
  summary?: string;
  verification?: VerificationSelection;
};
type PublicationPending = {
  input: PublicationInput;
  expectedPreviewDigest: string;
};
type FeedbackPending = {
  input: { id: string; linkId: string; event: { id: string; digest: string }; locale: 'zh-CN' };
  expectedPreviewDigest: string;
  taskId: string;
};
const hash = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9-]{36}$/;
const teamApi = (task: string) => '/tasks/' + encodeURIComponent(task) + '/api/team';

function dialogFor(ctx: ViewContext, title: string) {
  const dialog = openDialog(title);
  const close = () => dialog.close();
  ctx.signal.addEventListener('abort', close, { once: true });
  dialog.dialog.addEventListener('close', () => ctx.signal.removeEventListener('abort', close), {
    once: true,
  });
  return dialog;
}

export function sharedResultLink(value: unknown, label = '打开团队成果'): HTMLAnchorElement | null {
  if (
    typeof value !== 'string' ||
    !/^https?:\/\//i.test(value) ||
    /[\s\\\u0000-\u001f\u007f]/.test(value)
  )
    return null;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    const anchor = link(label, url.href, 'button secondary small');
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    return anchor;
  } catch {
    return null;
  }
}

function retain<T>(key: string, value: T): void {
  saveDraft(key, value);
  if (JSON.stringify(readDraft(key)) !== JSON.stringify(value))
    throw new Error('浏览器无法保留本次请求，尚未发送。请启用本地存储后再试。');
}

/** One reviewed candidate version, with an explicit set of local deliverables. */
export function teamPublicationControl(
  ctx: ViewContext,
  detail: any,
  result: any,
  component: any,
  onChange?: () => void,
): HTMLElement {
  const wrapper = el('div', { className: 'stack' });
  const task = String(detail.work.id);
  const components: any[] = Array.isArray(result.components) ? result.components : [];
  const artifacts: any[] = Array.isArray(result.artifacts) ? result.artifacts : [];
  const byComponent = new Map<string, any>(components.map((item) => [item.id, item]));
  const byArtifact = new Map<string, any>(artifacts.map((item) => [item.id, item]));
  const legacyKey = 'team-publication:' + task + ':' + result.id + ':' + component.id;
  const bundleKey = 'team-publication:' + task + ':' + result.id + ':bundle';
  const isFirst = components[0]?.id === component.id;
  let publicationControl: HTMLButtonElement | null = null;
  const retainedChanged = () => {
    if (publicationControl)
      publicationControl.textContent = readDraft(bundleKey) ? '查看团队提交' : '提交成果组合';
    onChange?.();
  };
  const available = (item: any) =>
    item?.kind === 'local' &&
    typeof item.name === 'string' &&
    Number.isSafeInteger(item.bytes) &&
    item.bytes >= 0 &&
    item.bytes <= 8 * 1024 * 1024 &&
    hash.test(item.sha256 || '');
  const sameSet = (a: string[], b: string[]) =>
    a.length === b.length &&
    new Set(a).size === a.length &&
    [...a].sort().every((value, index) => value === [...b].sort()[index]);
  const fileIds = (input: PublicationInput) =>
    input.artifactIds ?? (input.artifactId ? [input.artifactId] : []);
  const inputComponents = (input: PublicationInput) =>
    input.candidate.components ?? [input.candidate.component];
  const readableSize = (bytes: number) => Math.ceil(bytes / 1024) + ' KiB';
  const selection = (chosen: Set<string>) => {
    const ids = new Set<string>();
    const problems: string[] = [];
    const visit = (id: string) => {
      if (ids.has(id)) return;
      ids.add(id);
      const selected = byComponent.get(id);
      if (!selected) {
        problems.push('缺少依赖组件 ' + id + ' 的固定版本信息。');
        return;
      }
      if (!Array.isArray(selected.dependsOn)) {
        problems.push('组件“' + selected.title + '”的依赖关系尚未读取，请刷新这版成果。');
        return;
      }
      for (const dependency of selected.dependsOn) visit(dependency);
    };
    for (const id of chosen) {
      const owners = components.filter((item) => item.artifacts.includes(id));
      if (!owners.length) problems.push('文件 ' + id + ' 不属于这一候选的任何组件。');
      for (const owner of owners) visit(owner.id);
    }
    for (const id of ids) {
      const selected = byComponent.get(id);
      if (!selected) continue;
      for (const artifactId of selected.artifacts) {
        const artifact = byArtifact.get(artifactId);
        if (!available(artifact))
          problems.push(
            '组件“' +
              selected.title +
              '”缺少可共享的本地原文：' +
              (artifact?.name || artifactId) +
              '。',
          );
        else if (!chosen.has(artifactId))
          problems.push('组件“' + selected.title + '”尚未选择成果文件：' + artifact.name + '。');
      }
    }
    if (!chosen.size) problems.push('请选择要共享的本地成果文件。');
    if (chosen.size > 16) problems.push('一次最多共享 16 份本地成果文件。');
    return {
      componentIds: components.filter((item) => ids.has(item.id)).map((item) => String(item.id)),
      artifactIds: artifacts.filter((item) => chosen.has(item.id)).map((item) => String(item.id)),
      problems: [...new Set(problems)],
    };
  };
  const open = async (key: string, legacy = false) => {
    const dialog = dialogFor(ctx, legacy ? '核对原文件提交' : '提交成果组合到团队');
    const content = el('div', { className: 'stack' });
    const progress = el('div', { className: 'stack', 'aria-label': '逐文件上传状态' });
    const status = el('p', { role: 'status', className: 'form-status' }, '正在读取团队关联…');
    const actions = el('div', { className: 'actions' });
    const historyKey = bundleKey + ':confirmed';
    const historyHost = el('div', { className: 'stack', 'aria-label': '此前已确认的团队提交' });
    type ConfirmedReference = {
      requestId: string;
      candidateDigest: string;
      requestDigest: string;
      url: string;
      title: string;
    };
    const confirmedReferences = () => {
      const saved = readDraft<ConfirmedReference[]>(historyKey);
      return Array.isArray(saved)
        ? saved
            .filter(
              (item) =>
                uuid.test(item?.requestId || '') &&
                hash.test(item?.candidateDigest || '') &&
                hash.test(item?.requestDigest || '') &&
                typeof item.url === 'string' &&
                typeof item.title === 'string',
            )
            .slice(0, 20)
        : [];
    };
    const drawHistory = () => {
      const references = confirmedReferences();
      historyHost.replaceChildren();
      if (!references.length) return;
      historyHost.append(
        el('h3', {}, '此前已确认的团队提交'),
        el('p', { className: 'muted' }, '原候选和完整提交记录仍保留在团队与本地历史中。'),
      );
      for (const reference of references) {
        const anchor = sharedResultLink(
          reference.url,
          reference.title + ' · 候选 ' + reference.candidateDigest.slice(0, 12),
        );
        if (anchor) historyHost.append(anchor);
      }
    };
    drawHistory();
    dialog.body.append(historyHost);
    dialog.body.append(content, progress, status);
    dialog.footer.append(button('关闭', dialog.close), actions);
    const base = teamApi(task) + '/publications';
    let busy = false;
    let pending = readDraft<PublicationPending>(key);
    let preview: any = null;
    let synchronize = () => {};
    const current = () => !ctx.signal.aborted && dialog.dialog.open;
    const run = async (operation: () => Promise<void>) => {
      if (busy || !current()) return;
      busy = true;
      actions.querySelectorAll<HTMLButtonElement>('button').forEach((control) => {
        control.disabled = true;
      });
      synchronize();
      try {
        await operation();
      } catch (error) {
        if (current()) {
          status.className = 'form-status error';
          status.textContent = errorMessage(error);
        }
      } finally {
        busy = false;
        if (current()) {
          actions.querySelectorAll<HTMLButtonElement>('button').forEach((control) => {
            control.disabled = false;
          });
          synchronize();
        }
      }
    };
    const responseFiles = (value: any): any[] =>
      Array.isArray(value.artifacts) ? value.artifacts : value.artifact ? [value.artifact] : [];
    const verify = (value: any, input: PublicationInput, isStatus: boolean) => {
      if ((isStatus && value.requestId !== input.requestId) || value.taskId !== task)
        throw new Error('返回记录不属于这次工作与原提交，已保留请求供核对。');
      if (isStatus && value.state === 'not-recorded') return;
      if (
        value.candidate?.id !== input.candidate.id ||
        value.candidate?.digest !== input.candidate.digest ||
        value.candidate?.component !== input.candidate.component
      )
        throw new Error('返回的候选版本与原提交不一致。');
      const files = responseFiles(value);
      if (
        !sameSet(
          files.map((file) => file.id),
          fileIds(input),
        )
      )
        throw new Error('返回的文件集合与明确选择的成果不一致。');
      for (const file of files) {
        const original = byArtifact.get(file.id);
        if (
          !original ||
          !available(original) ||
          file.name !== original.name ||
          file.size !== original.bytes ||
          file.sha256 !== original.sha256
        )
          throw new Error('返回的成果原文与这版候选不一致，请核对原请求。');
        if (Array.isArray(value.artifacts) && !uuid.test(file.teamArtifactId || ''))
          throw new Error('团队文件标识尚未完整返回，原请求已保留。');
      }
      if (input.artifactIds) {
        const composition = value.composition;
        if (
          !composition ||
          composition.candidate?.id !== input.candidate.id ||
          composition.candidate?.digest !== input.candidate.digest ||
          !sameSet(
            (composition.components || []).map((item: any) => item.id),
            inputComponents(input),
          ) ||
          !sameSet(
            (composition.artifacts || []).map((item: any) => item.id),
            fileIds(input),
          )
        )
          throw new Error('返回的成果组合与所选组件版本不一致。');
      }
    };
    const showFiles = (value: any, reviewing = false) => {
      const files = responseFiles(value);
      const labels: Record<string, string> = {
        'not-started': '尚未上传',
        unknown: '上传待核对',
        stored: '已保存到团队',
        rejected: '上传未完成',
      };
      progress.replaceChildren();
      for (const file of files) {
        const names = (file.componentIds || inputComponents(pending?.input || value.input)).map(
          (id: string) => byComponent.get(id)?.title || id,
        );
        const state =
          file.uploadState ||
          (value.state === 'confirmed' || value.state === 'ready' ? 'stored' : 'not-started');
        const row = el(
          'section',
          { className: 'panel stack', 'data-publication-artifact-id': file.id },
          el(
            'div',
            { className: 'actions' },
            el('strong', {}, file.name),
            badge(
              reviewing ? '已选固定原文' : labels[state] || '需要核对',
              reviewing ? 'neutral' : state === 'stored' ? 'green' : 'amber',
            ),
          ),
          el(
            'p',
            { className: 'muted' },
            names.join('、') +
              ' · ' +
              readableSize(file.size) +
              ' · 版本 ' +
              String(file.sha256).slice(0, 12),
          ),
        );
        if (!reviewing && state === 'stored') {
          const anchor = sharedResultLink(file.url || value.url, '阅读这份团队文件');
          if (anchor) row.append(anchor);
        }
        progress.append(row);
      }
    };
    const showResult = (value: any) => {
      if (!pending) throw new Error('原提交信息不可读取，请保留当前页面核对。');
      verify(value, pending.input, true);
      synchronize = () => {};
      actions.replaceChildren();
      const messages: Record<string, string> = {
        confirmed: '团队已收到这组成果，可以按同一候选版本逐份阅读和审阅。',
        'upload-pending': '还有文件尚未开始上传。已保存的文件会保留，可以继续同一次提交。',
        'upload-unknown': '部分文件上传结果尚未确认。先核对原请求，不会重传未知文件。',
        ready: '全部所选文件已保存在团队，候选提交尚未开始，可以继续同一次提交。',
        'publication-unknown': '候选提交结果尚未确认。请核对原请求，不会再次创建候选。',
        rejected: '这次提交未完成。原记录和逐文件状态已保留，请查看原因。',
        'not-recorded': '尚未观察到原提交记录。原请求仍可能在准备中，请继续核对同一标识。',
      };
      status.className = 'form-status' + (value.state === 'confirmed' ? '' : ' warning');
      status.textContent = messages[value.state] || '当前结果需要核对，原请求已保留。';
      content.replaceChildren(
        el('h3', {}, result.title),
        el(
          'p',
          { className: 'muted' },
          '候选版本 ' +
            result.digest.slice(0, 12) +
            ' · ' +
            fileIds(pending.input).length +
            ' 份文件',
        ),
      );
      if (value.issue) content.append(el('p', { className: 'muted' }, String(value.issue)));
      if (value.state !== 'not-recorded') showFiles(value);
      else progress.replaceChildren();
      if (value.state === 'confirmed') {
        content.append(
          badge('已提交 · 待团队审阅', 'green'),
          el(
            'p',
            { className: 'muted' },
            '这些文件属于同一次候选提交；上传和提交完成不代表验收通过。',
          ),
        );
        const fileAnchor = sharedResultLink(value.url, '阅读已保存文件');
        const exactPublication =
          value.publication?.state === 'confirmed' &&
          value.publication?.requestId === pending.input.requestId &&
          value.publication?.candidate?.id === pending.input.requestId &&
          hash.test(value.publication?.candidate?.digest || '') &&
          hash.test(value.digest || '');
        let candidateUrl: string | null = null;
        if (
          exactPublication &&
          fileAnchor &&
          /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(value.requirement?.id || '')
        ) {
          const url = new URL(
            '/app/team/requirements/' + encodeURIComponent(value.requirement.id),
            new URL(fileAnchor.href).origin,
          );
          url.searchParams.set('tab', 'results');
          url.searchParams.set('candidate', value.publication.candidate.id);
          url.searchParams.set('candidateDigest', value.publication.candidate.digest);
          candidateUrl = url.href;
          const anchor = sharedResultLink(candidateUrl, '打开团队候选');
          if (anchor) actions.append(anchor);
        } else {
          if (fileAnchor) actions.append(fileAnchor);
          actions.append(button('核对提交结果', () => run(inspect)));
        }
        if (candidateUrl)
          actions.append(
            button('发起另一份团队提交', () =>
              run(async () => {
                if (!pending) return;
                const reference: ConfirmedReference = {
                  requestId: pending.input.requestId,
                  candidateDigest: value.publication.candidate.digest,
                  requestDigest: value.digest,
                  url: candidateUrl!,
                  title: String(value.requirement?.title || result.title),
                };
                retain(
                  historyKey,
                  [
                    reference,
                    ...confirmedReferences().filter(
                      (item) => item.requestId !== reference.requestId,
                    ),
                  ].slice(0, 20),
                );
                drawHistory();
                if (legacy) {
                  dialog.close();
                  await open(bundleKey);
                  return;
                }
                clearDraft(key);
                pending = null;
                retainedChanged();
                preview = null;
                progress.replaceChildren();
                actions.replaceChildren(button('重新读取团队关联', () => run(() => load())));
                await load();
              }),
            ),
          );
        return;
      }
      actions.append(button('核对提交结果', () => run(inspect)));
      const files = responseFiles(value);
      const unresolved = files.some((item) => ['unknown', 'rejected'].includes(item.uploadState));
      const canContinue =
        value.canContinue === true ||
        (value.canContinue === undefined && value.state === 'ready' && !pending.input.artifactIds);
      if (canContinue && !unresolved && hash.test(value.digest || ''))
        actions.append(
          button(
            '继续完成提交',
            () =>
              run(async () => {
                try {
                  const next = await api(base + '/' + pending!.input.requestId + '/continue', {
                    method: 'POST',
                    body: JSON.stringify({ expectedDigest: value.digest }),
                  });
                  if (current()) showResult(next);
                } catch {
                  if (current()) unknown();
                }
              }),
            'button primary',
          ),
        );
      if (value.state === 'not-recorded' && value.notRecorded === true)
        actions.append(button('重新核对提交内容', () => run(() => load(pending!.input))));
    };
    const inspect = async () => {
      if (!pending) return;
      const value = await api(base + '/' + pending.input.requestId, { signal: ctx.signal });
      if (current()) showResult(value);
    };
    const unknown = () => {
      synchronize = () => {};
      status.className = 'form-status warning';
      status.textContent = '尚未确认这次操作的结果。原请求和文件集合已保留，请先核对同一次提交。';
      actions.replaceChildren(button('核对提交结果', () => run(inspect)));
    };
    const load = async (original?: PublicationInput) => {
      const data = await api<{
        records: SharedLink[];
        capabilities: { allowTeamWrites: boolean };
        truncated: boolean;
      }>(teamApi(task) + '/links', { signal: ctx.signal });
      if (!current()) return;
      const saved = data.records.filter((item) => item.state === 'saved' && item.taskId === task);
      const links = saved.filter(
        (item) =>
          item.id === original?.linkId ||
          !saved.some(
            (other) =>
              other.connectionId === item.connectionId &&
              other.requirementId === item.requirementId &&
              other.remote.requirement.contentRevision > item.remote.requirement.contentRevision,
          ),
      );
      if (original && !links.some((item) => item.id === original.linkId)) {
        content.replaceChildren(
          el('p', {}, '原提交使用的团队关联当前不可读取，原标识和选择已保留。'),
        );
        actions.replaceChildren(button('核对提交结果', () => run(inspect)));
        status.textContent = '';
        return;
      }
      if (!data.capabilities.allowTeamWrites || !links.length) {
        content.replaceChildren(
          el(
            'p',
            {},
            !data.capabilities.allowTeamWrites
              ? '当前入口没有团队提交权限。'
              : '先将本地工作关联到团队需求，再提交成果。',
          ),
        );
        actions.replaceChildren(link('打开团队协作', '/app/team/work', 'button primary'));
        status.textContent = '';
        return;
      }
      const target = el(
        'select',
        { className: 'input', 'aria-label': '团队需求' },
        ...links.map((item) =>
          el(
            'option',
            { value: item.id, selected: original?.linkId === item.id },
            item.remote.requirement.title + ' · 需求 v' + item.remote.requirement.contentRevision,
          ),
        ),
      );
      if (links.length > 1 && !original?.linkId)
        target.prepend(el('option', { value: '', selected: true }, '选择团队需求'));
      const summary = el('textarea', {
        className: 'input',
        rows: 3,
        value: original?.summary || result.title || '',
      });
      const selectedFiles = new Set<string>(original ? fileIds(original) : []);
      const fileControls = new Map<string, HTMLInputElement>();
      const componentHost = el('div', { className: 'stack' });
      const fileHost = el('div', { className: 'stack' }, el('h3', {}, '明确选择交付文件'));
      const selectionStatus = el('section', {
        className: 'notice',
        role: 'status',
        'aria-label': '成果组合完整性',
      });
      const evidenceSelect = el(
        'select',
        { className: 'input', 'aria-label': '关联检查证据' },
        el('option', { value: '' }, '本次不附加检查证据'),
      );
      const evidenceStatus = el('p', { className: 'muted', role: 'status' });
      const evidenceDetails = el('div', { className: 'stack' });
      let choices: VerificationChoice[] = [];
      let locked = Boolean(original);
      const selectedEvidence = () =>
        original?.verification ||
        (evidenceSelect.value ? choices[Number(evidenceSelect.value)]?.selection : undefined);
      const drawEvidence = () => {
        evidenceDetails.replaceChildren();
        const choice = evidenceSelect.value ? choices[Number(evidenceSelect.value)] : undefined;
        if (!choice) return;
        evidenceDetails.append(
          el(
            'p',
            { className: 'muted' },
            '精确检查记录 · ' +
              formatDate(choice.finishedAt || choice.startedAt) +
              ' · ' +
              (choice.applicability === 'current'
                ? '适用于当前版本'
                : choice.applicability === 'stale'
                  ? '过往版本记录'
                  : '适用性待核对'),
          ),
        );
        for (const item of choice.items)
          evidenceDetails.append(
            el(
              'div',
              { className: 'panel' },
              el('strong', {}, item.description),
              badge(
                item.disposition === 'satisfied'
                  ? '记录支持'
                  : item.disposition === 'unsatisfied'
                    ? '记录未通过'
                    : '尚未覆盖',
                item.disposition === 'satisfied' ? 'green' : 'amber',
              ),
              el('p', { className: 'muted' }, item.reason),
            ),
          );
      };
      const evidenceRead = button('读取可用检查记录', () =>
        run(async () => {
          try {
            const value = await api<{
              choices: VerificationChoice[];
              issues: unknown[];
              truncated: boolean;
              blockedReason?: string | null;
            }>(base + '/verification/' + encodeURIComponent(result.id) + '/' + result.digest, {
              signal: ctx.signal,
            });
            if (!current()) return;
            const prior = selectedEvidence();
            choices = Array.isArray(value.choices) ? value.choices : [];
            evidenceSelect.replaceChildren(el('option', { value: '' }, '本次不附加检查证据'));
            for (let index = 0; index < choices.length; index++) {
              const choice = choices[index]!;
              evidenceSelect.append(
                el(
                  'option',
                  { value: String(index) },
                  formatDate(choice.finishedAt || choice.startedAt) +
                    ' · ' +
                    choice.selection.claim +
                    ' · ' +
                    (choice.decision === 'supported'
                      ? '检查支持'
                      : choice.decision === 'failed'
                        ? '检查未通过'
                        : '待确认') +
                    (choice.applicability === 'current' ? ' · 当前版本' : ' · 适用性待核对'),
                ),
              );
            }
            if (prior) {
              const found = choices.findIndex(
                (choice) => JSON.stringify(choice.selection) === JSON.stringify(prior),
              );
              if (found >= 0) evidenceSelect.value = String(found);
            }
            evidenceStatus.textContent =
              value.blockedReason ||
              (choices.length
                ? '检查记录不会自动选中，请明确选择是否附加。'
                : '没有可关联的检查记录，仍可提交成果供团队人工审阅。');
            if (value.issues?.length)
              evidenceStatus.textContent += ' 部分记录暂不可读，已保留读取问题。';
            if (value.truncated)
              evidenceStatus.textContent += ' 此处为有界列表，并非全部历史记录。';
            drawEvidence();
          } catch (error) {
            if (current()) evidenceStatus.textContent = errorMessage(error) + ' 已有选择保持不变。';
          }
        }),
      );
      evidenceSelect.addEventListener('change', drawEvidence);
      if (original?.verification)
        evidenceStatus.textContent = '沿用原请求中已明确选择的精确检查记录；恢复不会更换证据。';
      const redrawSelection = () => {
        const state = selection(selectedFiles);
        componentHost.replaceChildren(el('h3', {}, '组件与依赖'));
        for (const item of components) {
          const rows = (item.artifacts as string[]).map((id) => byArtifact.get(id));
          const included = state.componentIds.includes(item.id);
          const selectComponent = button(
            '选择该组件全部本地文件',
            () => {
              for (const file of rows)
                if (available(file)) {
                  selectedFiles.add(file.id);
                  fileControls.get(file.id)!.checked = true;
                }
              redrawSelection();
              synchronize();
            },
            'button quiet small',
          );
          selectComponent.disabled = busy || locked || Boolean(original) || !rows.some(available);
          componentHost.append(
            el(
              'section',
              { className: 'panel', 'data-component-id': item.id },
              el(
                'div',
                { className: 'actions' },
                el('strong', {}, item.title),
                badge(included ? '组合包含' : '尚未选择', included ? 'blue' : 'neutral'),
              ),
              el(
                'p',
                { className: 'muted' },
                Array.isArray(item.dependsOn)
                  ? '依赖：' +
                      (item.dependsOn
                        .map((id: string) => byComponent.get(id)?.title || id)
                        .join('、') || '无')
                  : '依赖关系暂不可读，请刷新这一候选。',
              ),
              el(
                'p',
                { className: 'muted' },
                '已选 ' +
                  item.artifacts.filter((id: string) => selectedFiles.has(id)).length +
                  ' / ' +
                  item.artifacts.length +
                  ' 份声明成果',
              ),
              original || !rows.some(available) ? null : selectComponent,
            ),
          );
        }
        const problems = original?.artifactId ? [] : state.problems;
        selectionStatus.replaceChildren(
          el('p', {}, selectedFiles.size + ' 份文件 · ' + state.componentIds.length + ' 个组件'),
          problems.length
            ? el('ul', {}, ...problems.map((message) => el('li', {}, message)))
            : el(
                'p',
                {},
                original?.artifactId
                  ? '保留旧版单文件请求的原始范围。'
                  : '所选组件及依赖的交付文件已明确选齐。',
              ),
        );
        return problems;
      };
      for (const item of artifacts) {
        const owners = components.filter((owner) => owner.artifacts.includes(item.id));
        if (!owners.length) continue;
        const control = el('input', {
          type: 'checkbox',
          checked: selectedFiles.has(item.id),
          'data-artifact-id': item.id,
          'aria-label': '共享文件 ' + (item.name || item.id),
        });
        fileControls.set(item.id, control);
        control.addEventListener('change', () => {
          if (control.checked) selectedFiles.add(item.id);
          else selectedFiles.delete(item.id);
          redrawSelection();
          synchronize();
        });
        fileHost.append(
          el(
            'div',
            { className: 'panel stack' },
            el('label', { className: 'actions' }, control, el('strong', {}, item.name || item.id)),
            el(
              'p',
              { className: 'muted' },
              owners.map((owner) => owner.title).join('、') +
                ' · ' +
                (available(item)
                  ? readableSize(item.bytes) + ' · 版本 ' + item.sha256.slice(0, 12)
                  : item.kind === 'remote'
                    ? '外部成果引用，未读取远端文件，不能自动上传'
                    : '缺少可读取的固定原文'),
            ),
          ),
        );
      }
      const review = el('div', { className: 'stack' });
      content.replaceChildren(
        el('h3', {}, result.title),
        el(
          'p',
          { className: 'muted' },
          '只从这一候选的交付文件中选择，不上传构建记录。依赖关系会明确提示，文件不会自动扩大选择。',
        ),
        field('团队需求', target),
        componentHost,
        fileHost,
        selectionStatus,
        field('提交说明', summary),
        field(
          '关联检查证据（可选）',
          evidenceSelect,
          '默认不附加。选择精确检查记录后，团队仍按对应验收项审阅。',
        ),
        evidenceRead,
        evidenceStatus,
        evidenceDetails,
        review,
      );
      if (data.truncated)
        content.append(el('p', { className: 'muted' }, '这里只显示已加载的团队关联。'));
      status.textContent = '';
      progress.replaceChildren();
      let id: string | null = original?.requestId || null;
      const prepare = button(
        '查看提交内容',
        () =>
          run(async () => {
            if (!target.value) throw new Error('请选择要提交到的团队需求。');
            if (summary.value.trim().length > 4096) throw new Error('提交说明最多 4,096 个字符。');
            const chosen = selection(selectedFiles);
            if (!original && chosen.problems.length) throw new Error(chosen.problems.join(' '));
            id ??= requestId();
            const evidence = selectedEvidence();
            const input: PublicationInput = original || {
              requestId: id,
              linkId: target.value,
              candidate: {
                id: result.id,
                digest: result.digest,
                component: chosen.componentIds[0]!,
                components: chosen.componentIds,
              },
              artifactIds: chosen.artifactIds,
              ...(summary.value.trim() ? { summary: summary.value.trim() } : {}),
              ...(evidence ? { verification: evidence } : {}),
            };
            const value = await api(base + '/preview', {
              method: 'POST',
              body: JSON.stringify(input),
              signal: ctx.signal,
            });
            if (!current()) return;
            if (
              !hash.test(value.digest || '') ||
              value.input?.requestId !== input.requestId ||
              value.input?.linkId !== input.linkId
            )
              throw new Error('提交预览与原请求不一致。');
            verify(value, input, false);
            if (
              JSON.stringify(value.input.verification ?? null) !==
              JSON.stringify(input.verification ?? null)
            )
              throw new Error('预览关联了不同检查记录，请重新核对。');
            preview = value;
            locked = true;
            review.replaceChildren(
              el(
                'section',
                { className: 'panel stack' },
                el('h3', {}, value.team.name + ' · ' + value.requirement.title),
                el(
                  'p',
                  {},
                  '需求 v' + value.requirement.contentRevision + ' · ' + value.team.memberName,
                ),
                el(
                  'strong',
                  {},
                  responseFiles(value).length +
                    ' 份文件，共 ' +
                    readableSize(responseFiles(value).reduce((sum, file) => sum + file.size, 0)),
                ),
                el('p', {}, '全部文件确认保存后，才会形成同一次团队候选提交。'),
                el(
                  'p',
                  { className: 'muted' },
                  input.verification
                    ? '已关联你明确选择的精确检查记录。'
                    : '本次未附加检查记录，验收覆盖不作自动认定。',
                ),
              ),
            );
            showFiles(value, true);
            synchronize();
            actions.replaceChildren(
              button('返回修改', () => {
                preview = null;
                locked = Boolean(original);
                review.replaceChildren();
                progress.replaceChildren();
                actions.replaceChildren(prepare);
                redrawSelection();
                synchronize();
              }),
              button(
                original?.artifactId ? '继续原文件提交' : '提交这组成果',
                () =>
                  run(async () => {
                    if (!preview) return;
                    const submission: PublicationPending = {
                      input: original || preview.input,
                      expectedPreviewDigest: preview.digest,
                    };
                    retain(key, submission);
                    pending = submission;
                    retainedChanged();
                    try {
                      const value = await api(base, {
                        method: 'POST',
                        body: JSON.stringify(submission),
                      });
                      if (current()) showResult(value);
                    } catch (error) {
                      const data = (error as any)?.data;
                      if (data?.notRecorded === true || data?.error?.notRecorded === true) {
                        clearDraft(key);
                        pending = null;
                        retainedChanged();
                        preview = null;
                        locked = Boolean(original);
                        review.replaceChildren();
                        progress.replaceChildren();
                        actions.replaceChildren(prepare);
                        synchronize();
                        throw error;
                      }
                      if (current()) unknown();
                    }
                  }),
                'button primary',
              ),
            );
          }),
        'button primary',
      );
      synchronize = () => {
        target.disabled = summary.disabled = busy || locked || Boolean(original);
        evidenceSelect.disabled = evidenceRead.disabled = busy || locked || Boolean(original);
        for (const [id, control] of fileControls)
          control.disabled = busy || locked || Boolean(original) || !available(byArtifact.get(id));
        componentHost.querySelectorAll<HTMLButtonElement>('button').forEach((control) => {
          control.disabled = busy || locked || Boolean(original);
        });
        prepare.disabled = busy || (!original && selection(selectedFiles).problems.length > 0);
      };
      target.addEventListener('change', synchronize);
      redrawSelection();
      actions.replaceChildren(prepare);
      synchronize();
    };
    if (pending) {
      if (
        !uuid.test(pending.input?.requestId || '') ||
        pending.input?.candidate?.id !== result.id ||
        pending.input?.candidate?.digest !== result.digest ||
        !byComponent.has(pending.input.candidate.component) ||
        !fileIds(pending.input).length ||
        !hash.test(pending.expectedPreviewDigest || '')
      ) {
        status.textContent = '保留的提交记录无法与本版成果对应，请保留原记录并联系维护者核对。';
        return;
      }
      content.append(el('p', {}, '已保留上一次提交的原始候选、文件集合和证据选择。'));
      unknown();
      await run(inspect);
    } else await run(() => load());
  };
  if (readDraft(legacyKey))
    wrapper.append(button('查看原文件提交', () => open(legacyKey, true), 'button secondary small'));
  if (isFirst) {
    publicationControl = button(
      readDraft(bundleKey) ? '查看团队提交' : '提交成果组合',
      () => open(bundleKey),
      'button secondary small',
    );
    wrapper.append(publicationControl);
  }
  return wrapper;
}
type FeedbackEvent = {
  id: string;
  requirementRevision?: number;
  appliesToCurrentRequirement: boolean;
  supersededBy: string | null;
  data: Record<string, any>;
};

/** Adopt the exact event; execution remains a separate action in the original work. */
export async function openTeamFeedback(
  ctx: ViewContext,
  associated: SharedLink[],
  event: FeedbackEvent,
): Promise<void> {
  const links = associated.filter(
    (item) =>
      item.state === 'saved' &&
      (!event.requirementRevision ||
        item.remote.requirement.contentRevision === event.requirementRevision),
  );
  const dialog = dialogFor(ctx, '将反馈接到本地工作');
  const status = el('p', { className: 'form-status', role: 'status' });
  const body = el('div', { className: 'stack' });
  const actions = el('div', { className: 'actions' });
  dialog.body.append(body, status);
  dialog.footer.append(button('关闭', dialog.close), actions);
  if (!links.length || event.supersededBy) {
    body.append(
      el(
        'p',
        {},
        event.supersededBy
          ? '这条反馈已有后续决定，请查看当前记录。'
          : '先将这版团队需求关联到本地工作，再处理对应反馈。',
      ),
    );
    return;
  }
  const target = el(
    'select',
    { className: 'input' },
    links.map((item) =>
      el(
        'option',
        { value: item.id },
        item.task.title + ' · 需求 v' + item.remote.requirement.contentRevision,
      ),
    ),
  );
  if (links.length > 1)
    target.prepend(el('option', { value: '', selected: true }, '选择要继续的本地工作'));
  const view = el('div', { className: 'stack' });
  body.append(
    el('p', { className: 'prose' }, event.data.text || event.data.reason || ''),
    field('本地工作', target),
  );
  if (!event.appliesToCurrentRequirement)
    body.append(
      el('p', { className: 'notice warning' }, '此反馈对应历史需求版本，将保留其原始来源。'),
    );
  body.append(view);
  let busy = false;
  let pending: FeedbackPending | null = null;
  let selected: SharedLink | undefined;
  let key = '';
  const current = () => !ctx.signal.aborted && dialog.dialog.open;
  const run = async (fn: () => Promise<void>) => {
    if (busy || !current()) return;
    busy = true;
    actions
      .querySelectorAll<HTMLButtonElement>('button')
      .forEach((control) => (control.disabled = true));
    try {
      await fn();
    } catch (error) {
      if (current()) {
        status.className = 'form-status error';
        status.textContent = errorMessage(error);
      }
    } finally {
      busy = false;
      actions
        .querySelectorAll<HTMLButtonElement>('button')
        .forEach((control) => (control.disabled = false));
    }
  };
  const show = (value: any) => {
    if (
      !selected ||
      !pending ||
      value.id !== pending.input.id ||
      value.taskId !== selected.taskId ||
      value.record?.input?.event?.id !== event.id
    )
      throw new Error('返回的反馈记录与原工作不一致，已保留原请求。');
    actions.replaceChildren();
    if (value.state === 'saved') {
      status.className = 'form-status';
      status.textContent = '反馈已保存到原本地工作，尚未启动修正。';
      view.replaceChildren(
        badge(value.record.mapping ? '已关联原成果版本' : '已保存为工作反馈', 'green'),
        el(
          'p',
          { className: 'muted' },
          value.record.mapping
            ? '修正会保留团队反馈与原成果的准确对应关系。'
            : '这条反馈没有可确认的本地成果对应关系，按本地工作反馈处理。',
        ),
      );
      if (value.nextAction?.blockedReason)
        view.append(
          el('p', { className: 'notice warning' }, '原工作暂不能继续，请先核对当前执行状态。'),
        );
      actions.append(
        link(
          '继续处理这条反馈',
          '/app/work/' +
            encodeURIComponent(selected.taskId) +
            '?adoption=' +
            encodeURIComponent(value.id),
          'button primary',
        ),
      );
    } else {
      status.textContent = '原反馈已登记，部分本地保存步骤尚未完成。';
      actions.append(button('核对采纳结果', () => run(inspect)));
      if (hash.test(value.record?.digest || '')) {
        actions.append(
          button(
            '继续保存原反馈',
            () =>
              run(async () => {
                try {
                  const result = await api(
                    teamApi(selected!.taskId) + '/feedback/' + pending!.input.id + '/resume',
                    {
                      method: 'POST',
                      body: JSON.stringify({ expectedDigest: value.record.digest }),
                    },
                  );
                  if (current()) show(result);
                } catch {
                  if (current()) {
                    status.textContent = '保存结果尚未确认，请核对同一条反馈。';
                    actions.replaceChildren(button('核对采纳结果', () => run(inspect)));
                  }
                }
              }),
            'button primary',
          ),
        );
      }
    }
  };
  const inspect = async () => {
    if (!pending || !selected) return;
    const result = await api(teamApi(selected.taskId) + '/feedback/' + pending.input.id, {
      signal: ctx.signal,
    });
    if (current()) show(result);
  };
  const restore = () => {
    selected = links.find((item) => item.id === target.value);
    key = selected ? 'team-feedback-adoption:' + selected.taskId + ':' + event.id : '';
    pending = key ? readDraft<FeedbackPending>(key) : null;
    actions.replaceChildren();
    view.replaceChildren();
    if (!selected) return;
    if (pending) {
      target.disabled = true;
      status.textContent = '已保留上次采纳的原请求，请核对同一条反馈。';
      actions.append(button('核对采纳结果', () => run(inspect), 'button primary'));
    } else {
      status.textContent = '先核对反馈来源和本地工作，保存后即可继续处理。';
      actions.append(button('查看反馈与原成果', () => run(prepare), 'button primary'));
    }
  };
  const prepare = async () => {
    if (!selected) throw new Error('请选择要继续的本地工作。');
    const chosen = selected;
    const base = teamApi(chosen.taskId);
    const exact = await api(
      base + '/events/' + encodeURIComponent(event.id) + '?linkId=' + encodeURIComponent(chosen.id),
      { signal: ctx.signal },
    );
    if (!current() || selected !== chosen) return;
    if (!hash.test(exact.digest || '') || exact.event?.id !== event.id || exact.event.supersededBy)
      throw new Error('反馈已变化，请重新读取当前记录。');
    const input: FeedbackPending['input'] = {
      id: requestId(),
      linkId: chosen.id,
      event: { id: event.id, digest: exact.digest },
      locale: 'zh-CN',
    };
    const preview = await api(base + '/feedback/preview', {
      method: 'POST',
      body: JSON.stringify(input),
      signal: ctx.signal,
    });
    if (!current() || selected !== chosen) return;
    if (
      !hash.test(preview.digest || '') ||
      preview.taskId !== chosen.taskId ||
      preview.input?.event?.id !== event.id ||
      preview.input?.id !== input.id ||
      preview.input?.linkId !== chosen.id ||
      preview.input?.event?.digest !== exact.digest
    )
      throw new Error('反馈预览没有保留原始选择，请重新核对。');
    target.disabled = true;
    view.replaceChildren(
      el('h3', {}, chosen.task.title),
      el('p', {}, preview.feedback.actual),
      el(
        'p',
        { className: 'muted' },
        preview.record.mapping
          ? '已找到原本地成果，修正将对应这条反馈与该成果版本。'
          : '未找到可确认的本地成果映射，将保存为这项工作的反馈。',
      ),
      el('p', { className: 'muted' }, '保存反馈不会启动开发，也不代表问题已经解决。'),
    );
    actions.replaceChildren(
      button('返回选择', () => {
        target.disabled = false;
        restore();
      }),
      button(
        '保存到本地工作',
        () =>
          run(async () => {
            pending = { input, expectedPreviewDigest: preview.digest, taskId: chosen.taskId };
            retain(key, pending);
            try {
              const result = await api(base + '/feedback', {
                method: 'POST',
                body: JSON.stringify({ input, expectedPreviewDigest: preview.digest }),
              });
              if (current()) show(result);
            } catch (error) {
              if ((error as any)?.data?.notRecorded === true) {
                clearDraft(key);
                pending = null;
                target.disabled = false;
                restore();
                throw error;
              }
              if (current()) {
                status.textContent = '保存结果尚未确认，原反馈选择已保留，请核对原请求。';
                actions.replaceChildren(
                  button('核对采纳结果', () => run(inspect), 'button primary'),
                );
              }
            }
          }),
        'button primary',
      ),
    );
  };
  target.addEventListener('change', restore);
  restore();
}
