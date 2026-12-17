import type { ViewContext } from './ui.js';

export interface CandidateComparisonSelection {
  id: string;
  digest: string;
  requirementRevision: number;
  label: string;
}
interface ComparisonArtifact {
  id: string;
  teamArtifactId: string;
  name: string;
  mediaType: string;
  size: number;
  sha256: string;
  url: string;
  componentIds: string[];
}
interface ComparisonComponent {
  id: string;
  title: string;
  dependsOn: string[];
  artifacts: string[];
}
interface ComparisonComposition {
  candidate: { id: string; digest: string };
  components: ComparisonComponent[];
  artifacts: ComparisonArtifact[];
}
interface ComparisonCandidate {
  id: string;
  digest: string;
  requirementRevision: number;
  sourceRevision: string;
  artifactRevision: string;
  summary: string;
  url: string;
  composition?: ComparisonComposition;
}
type FileChange = 'added' | 'removed' | 'content-changed' | 'metadata-changed' | 'same';
interface FileDifference {
  id: string;
  before?: ComparisonArtifact;
  after?: ComparisonArtifact;
  kind: FileChange;
  changes: string[];
}
interface ComponentDifference {
  id: string;
  before?: ComparisonComponent;
  after?: ComparisonComponent;
  kind: 'added' | 'removed' | 'changed' | 'same';
  changes: string[];
}
const digest = /^[a-f0-9]{64}$/;
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && !!value;
const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(text) && new Set(value).size === value.length;
const sameSet = (left: string[], right: string[]): boolean => {
  const orderedRight = [...right].sort();
  return (
    left.length === right.length &&
    [...left].sort().every((value, index) => value === orderedRight[index])
  );
};
function invalid(): never {
  throw new Error('所选成果的清单不完整或身份不一致，无法建立对照。');
}
function composition(value: unknown): ComparisonComposition {
  if (
    !object(value) ||
    !object(value.candidate) ||
    !text(value.candidate.id) ||
    typeof value.candidate.digest !== 'string' ||
    !digest.test(value.candidate.digest) ||
    !Array.isArray(value.components) ||
    !value.components.length ||
    !Array.isArray(value.artifacts) ||
    !value.artifacts.length
  )
    invalid();
  const components: ComparisonComponent[] = value.components.map((item: unknown) => {
    if (
      !object(item) ||
      !text(item.id) ||
      !text(item.title) ||
      !strings(item.dependsOn) ||
      !strings(item.artifacts) ||
      !item.artifacts.length
    )
      invalid();
    return { id: item.id, title: item.title, dependsOn: item.dependsOn, artifacts: item.artifacts };
  });
  const artifacts: ComparisonArtifact[] = value.artifacts.map((item: unknown) => {
    if (
      !object(item) ||
      !text(item.id) ||
      !text(item.teamArtifactId) ||
      !text(item.name) ||
      !text(item.mediaType) ||
      !text(item.url) ||
      typeof item.sha256 !== 'string' ||
      !digest.test(item.sha256) ||
      typeof item.size !== 'number' ||
      !Number.isSafeInteger(item.size) ||
      item.size < 0 ||
      !strings(item.componentIds) ||
      !item.componentIds.length
    )
      invalid();
    return {
      id: item.id,
      teamArtifactId: item.teamArtifactId,
      name: item.name,
      mediaType: item.mediaType,
      size: item.size,
      sha256: item.sha256,
      url: item.url,
      componentIds: item.componentIds,
    };
  });
  const componentIds = new Set(components.map((item) => item.id));
  const artifactIds = new Set(artifacts.map((item) => item.id));
  if (componentIds.size !== components.length || artifactIds.size !== artifacts.length) invalid();
  for (const item of components) {
    if (
      item.dependsOn.some((id) => !componentIds.has(id) || id === item.id) ||
      item.artifacts.some((id) => !artifactIds.has(id))
    )
      invalid();
  }
  for (const item of artifacts) {
    if (
      item.componentIds.some((id) => !componentIds.has(id)) ||
      !sameSet(
        item.componentIds,
        components.filter((entry) => entry.artifacts.includes(item.id)).map((entry) => entry.id),
      )
    )
      invalid();
  }
  return {
    candidate: { id: value.candidate.id, digest: value.candidate.digest },
    components,
    artifacts,
  };
}
export function exactComparisonCandidate(
  value: unknown,
  requirementId: string,
  selected: CandidateComparisonSelection,
): ComparisonCandidate {
  if (
    !digest.test(selected.digest) ||
    !object(value) ||
    value.requirementId !== requirementId ||
    !object(value.event) ||
    value.event.kind !== 'candidate' ||
    !object(value.event.data)
  )
    invalid();
  const item = value.event.data;
  if (
    item.id !== selected.id ||
    item.digest !== selected.digest ||
    item.requirementRevision !== selected.requirementRevision ||
    !Number.isSafeInteger(item.requirementRevision) ||
    Number(item.requirementRevision) < 1 ||
    typeof item.summary !== 'string' ||
    typeof item.sourceRevision !== 'string' ||
    typeof item.artifactRevision !== 'string' ||
    typeof item.url !== 'string'
  )
    invalid();
  return {
    id: selected.id,
    digest: selected.digest,
    requirementRevision: selected.requirementRevision,
    sourceRevision: item.sourceRevision,
    artifactRevision: item.artifactRevision,
    summary: item.summary,
    url: item.url,
    ...(item.composition === undefined ? {} : { composition: composition(item.composition) }),
  };
}

/** Compare saved declarations only. Upload locations and outer record digests are not content changes. */
export function compareCandidateCompositions(
  baseline: ComparisonCandidate,
  selected: ComparisonCandidate,
):
  | { kind: 'legacy' }
  | { kind: 'composition'; files: FileDifference[]; components: ComponentDifference[] } {
  if (!baseline.composition || !selected.composition) return { kind: 'legacy' };
  const beforeFiles = new Map(baseline.composition.artifacts.map((item) => [item.id, item]));
  const afterFiles = new Map(selected.composition.artifacts.map((item) => [item.id, item]));
  const files: FileDifference[] = [...new Set([...beforeFiles.keys(), ...afterFiles.keys()])]
    .sort()
    .map((id) => {
      const before = beforeFiles.get(id),
        after = afterFiles.get(id);
      if (!before) return { id, after, kind: 'added', changes: [] };
      if (!after) return { id, before, kind: 'removed', changes: [] };
      const changes: string[] = [];
      const contentChanged = before.sha256 !== after.sha256 || before.size !== after.size;
      if (before.sha256 !== after.sha256) changes.push('内容摘要');
      if (before.size !== after.size) changes.push('文件大小');
      if (before.name !== after.name) changes.push('文件名称');
      if (before.mediaType !== after.mediaType) changes.push('媒体类型');
      if (!sameSet(before.componentIds, after.componentIds)) changes.push('所属组件');
      return {
        id,
        before,
        after,
        kind: contentChanged ? 'content-changed' : changes.length ? 'metadata-changed' : 'same',
        changes,
      };
    });
  const beforeComponents = new Map(baseline.composition.components.map((item) => [item.id, item]));
  const afterComponents = new Map(selected.composition.components.map((item) => [item.id, item]));
  const components: ComponentDifference[] = [
    ...new Set([...beforeComponents.keys(), ...afterComponents.keys()]),
  ]
    .sort()
    .map((id) => {
      const before = beforeComponents.get(id),
        after = afterComponents.get(id);
      if (!before) return { id, after, kind: 'added', changes: [] };
      if (!after) return { id, before, kind: 'removed', changes: [] };
      const changes: string[] = [];
      if (before.title !== after.title) changes.push('名称');
      if (!sameSet(before.dependsOn, after.dependsOn)) changes.push('依赖');
      if (!sameSet(before.artifacts, after.artifacts)) changes.push('包含文件');
      return { id, before, after, kind: changes.length ? 'changed' : 'same', changes };
    });
  return { kind: 'composition', files, components };
}

export async function openCandidateComparison(
  ctx: ViewContext,
  options: {
    requirementId: string;
    requirementRevision: number;
    selected: CandidateComparisonSelection;
    choices: CandidateComparisonSelection[];
    hasEarlier: boolean;
  },
): Promise<void> {
  const { api, el, button, link, badge, field, openDialog, errorMessage } = await import('./ui.js');
  if (ctx.signal.aborted) return;
  const dialog = openDialog('对照另一版成果');
  dialog.dialog.classList.add('candidate-comparison-dialog');
  const unique = new Map<string, CandidateComparisonSelection>();
  for (const item of options.choices) {
    if (item.id !== options.selected.id && digest.test(item.digest))
      unique.set(JSON.stringify([item.id, item.digest]), { ...item });
  }
  const choices = [...unique.values()];
  const picker = el(
    'select',
    { className: 'input', 'aria-label': '对照基准版本' },
    el('option', { value: '' }, '请选择一版已加载的成果'),
    choices.map((item, index) =>
      el(
        'option',
        {
          value: String(index),
          'data-candidate-id': item.id,
          'data-candidate-digest': item.digest,
        },
        item.label,
      ),
    ),
  );
  const status = el(
    'p',
    { className: 'muted', role: 'status' },
    choices.length ? '选择基准后，明确读取这两版成果。' : '当前没有其他已加载的成果可供对照。',
  );
  const result = el('div', { className: 'candidate-comparison-results' });
  let generation = 0;
  let activeRead: AbortController | null = null;
  let busy = false;
  const candidateHref = (item: ComparisonCandidate) =>
    '/app/team/requirements/' +
    encodeURIComponent(options.requirementId) +
    '?tab=results&candidate=' +
    encodeURIComponent(item.id) +
    '&candidateDigest=' +
    encodeURIComponent(item.digest);
  const artifactHref = (item: ComparisonCandidate, artifact: ComparisonArtifact) =>
    '/app/team/artifacts/' +
    encodeURIComponent(artifact.teamArtifactId) +
    '?requirement=' +
    encodeURIComponent(options.requirementId) +
    '&candidate=' +
    encodeURIComponent(item.id) +
    '&candidateDigest=' +
    encodeURIComponent(item.digest);
  const identities = (label: string, item: ComparisonCandidate) => {
    const historical = item.requirementRevision !== options.requirementRevision;
    const details = el(
      'details',
      { className: 'candidate-comparison-identity' },
      el('summary', {}, '查看完整身份与声明'),
      el('p', {}, '候选标识：' + item.id),
      el('p', {}, '候选内容摘要：' + item.digest),
      el('p', {}, '来源版本：' + item.sourceRevision),
      el('p', {}, '成果版本记录：' + item.artifactRevision),
      el('p', {}, '声明入口：' + item.url),
    );
    if (item.composition)
      details.append(
        el('p', {}, '原本地候选：' + item.composition.candidate.id),
        el('p', {}, '原本地候选摘要：' + item.composition.candidate.digest),
      );
    return el(
      'section',
      { className: 'candidate-comparison-version', 'data-comparison-version': label },
      el('h3', {}, label),
      badge(
        (historical ? '历史需求 v' : '需求 v') + item.requirementRevision,
        historical ? 'amber' : 'neutral',
      ),
      el('p', {}, item.summary || '未提供成果说明'),
      historical
        ? el('p', { className: 'muted' }, '这里展示当时的交付声明，不代表当前需求已验收。')
        : null,
      details,
      link('打开' + label + '成果', candidateHref(item), 'button secondary small'),
    );
  };
  const componentNames = (candidate: ComparisonCandidate, ids: string[]) =>
    [...ids]
      .sort()
      .map((id) => candidate.composition?.components.find((item) => item.id === id)?.title || id)
      .join('、') || '无';
  const fileSide = (
    label: string,
    file: ComparisonArtifact | undefined,
    candidate: ComparisonCandidate,
  ) => {
    const side = el('section', { className: 'candidate-comparison-side' }, el('h4', {}, label));
    if (!file) {
      side.append(el('p', { className: 'muted' }, '这版清单未包含此文件。'));
      return side;
    }
    side.append(
      el('strong', {}, file.name),
      el('p', { className: 'muted' }, file.size + ' 字节 · ' + file.mediaType),
      el('p', {}, '所属组件：' + componentNames(candidate, file.componentIds)),
      el(
        'details',
        {},
        el('summary', {}, '文件标识与内容摘要'),
        el('p', {}, '原文件标识：' + file.id),
        el('p', {}, 'SHA-256：' + file.sha256),
        el('p', { className: 'muted' }, '团队保存标识：' + file.teamArtifactId),
      ),
      link('阅读' + label + '文件', artifactHref(candidate, file), 'button secondary small'),
    );
    return side;
  };
  const componentSide = (
    label: string,
    item: ComparisonComponent | undefined,
    candidate: ComparisonCandidate,
  ) => {
    const side = el('section', { className: 'candidate-comparison-side' }, el('h4', {}, label));
    if (!item) {
      side.append(el('p', { className: 'muted' }, '这版清单未包含此组件。'));
      return side;
    }
    side.append(
      el('strong', {}, item.title),
      el('p', {}, '依赖：' + componentNames(candidate, item.dependsOn)),
      el(
        'p',
        {},
        '包含文件：' +
          [...item.artifacts]
            .sort()
            .map(
              (id) => candidate.composition?.artifacts.find((file) => file.id === id)?.name || id,
            )
            .join('、'),
      ),
      el(
        'details',
        {},
        el('summary', {}, '查看组件清单标识'),
        el('p', {}, '组件：' + item.id),
        el('p', {}, '依赖：' + [...item.dependsOn].sort().join('、')),
        el('p', {}, '文件：' + [...item.artifacts].sort().join('、')),
      ),
    );
    return side;
  };
  const labels: Record<FileChange, string> = {
    added: '新增',
    removed: '移除',
    'content-changed': '内容摘要/大小变化',
    'metadata-changed': '元数据变化',
    same: '相同',
  };
  const render = (baseline: ComparisonCandidate, selected: ComparisonCandidate) => {
    result.replaceChildren(
      el(
        'div',
        { className: 'candidate-comparison-pair' },
        identities('基准版', baseline),
        identities('所选版', selected),
      ),
    );
    const comparison = compareCandidateCompositions(baseline, selected);
    if (comparison.kind === 'legacy') {
      result.append(
        el(
          'p',
          { className: 'notice warning', 'data-comparison-legacy': 'true' },
          '至少一版没有逐文件交付清单。这里只并列已保存的声明，无法判断文件、组件或依赖的增删与内容变化。',
        ),
        el('p', { className: 'muted' }, '版本标记或入口地址不同，不足以证明原文件内容不同。'),
      );
      return;
    }
    const files = el(
      'section',
      { className: 'candidate-comparison-section', 'aria-label': '交付文件差异' },
      el('h3', {}, '交付文件清单差异'),
      el(
        'div',
        { className: 'candidate-comparison-counts' },
        (Object.keys(labels) as FileChange[]).map((kind) =>
          badge(labels[kind] + ' ' + comparison.files.filter((item) => item.kind === kind).length),
        ),
      ),
      el(
        'p',
        { className: 'muted' },
        '按两版清单中的原文件标识对应，名称相同不自动合并。内容以保存的 SHA-256 和大小判断；上传标识、地址及集合排序变化不算内容变化。',
      ),
    );
    for (const item of comparison.files)
      files.append(
        el(
          'article',
          {
            className: 'candidate-comparison-row',
            'data-comparison-artifact-id': item.id,
            'data-change': item.kind,
          },
          el(
            'div',
            { className: 'candidate-comparison-row-heading' },
            el('h4', {}, item.after?.name || item.before!.name),
            badge(labels[item.kind], item.kind === 'same' ? 'neutral' : 'amber'),
          ),
          item.changes.length
            ? el('p', { className: 'muted' }, '变化项：' + item.changes.join('、'))
            : null,
          el(
            'div',
            { className: 'candidate-comparison-pair' },
            fileSide('基准版', item.before, baseline),
            fileSide('所选版', item.after, selected),
          ),
        ),
      );
    const components = el(
      'section',
      { className: 'candidate-comparison-section', 'aria-label': '组件与依赖差异' },
      el('h3', {}, '组件与依赖差异'),
    );
    for (const item of comparison.components)
      components.append(
        el(
          'article',
          {
            className: 'candidate-comparison-row',
            'data-comparison-component-id': item.id,
            'data-change': item.kind,
          },
          el(
            'div',
            { className: 'candidate-comparison-row-heading' },
            el('h4', {}, item.after?.title || item.before!.title),
            badge(
              item.kind === 'changed' ? '清单变化' : labels[item.kind],
              item.kind === 'same' ? 'neutral' : 'amber',
            ),
          ),
          item.changes.length
            ? el('p', { className: 'muted' }, '变化项：' + item.changes.join('、'))
            : null,
          el(
            'div',
            { className: 'candidate-comparison-pair' },
            componentSide('基准版', item.before, baseline),
            componentSide('所选版', item.after, selected),
          ),
        ),
      );
    result.append(files, components);
  };
  const selectedBaseline = () => (picker.value === '' ? undefined : choices[Number(picker.value)]);
  const compare = button(
    '查看清单差异',
    async () => {
      const baseline = selectedBaseline();
      if (!baseline || busy || !dialog.dialog.open || ctx.signal.aborted) return;
      const requestVersion = ++generation;
      activeRead?.abort();
      const controller = new AbortController();
      activeRead = controller;
      busy = true;
      compare.disabled = true;
      result.replaceChildren();
      status.className = 'muted';
      status.textContent = '正在按保存的身份读取这两版成果…';
      const read = async (selection: CandidateComparisonSelection) => {
        const value = await api(
          '/api/team/requirements/' +
            encodeURIComponent(options.requirementId) +
            '/candidates/' +
            encodeURIComponent(selection.id) +
            '?digest=' +
            encodeURIComponent(selection.digest),
          { signal: controller.signal },
        );
        return exactComparisonCandidate(value, options.requirementId, selection);
      };
      try {
        const [before, after] = await Promise.all([read(baseline), read(options.selected)]);
        if (
          requestVersion !== generation ||
          controller.signal.aborted ||
          ctx.signal.aborted ||
          !dialog.dialog.open
        )
          return;
        render(before, after);
        status.textContent = '已读取两版保存记录。以下变化以基准版为起点。';
        compare.textContent = '重新读取所选两版';
      } catch (error) {
        if (
          requestVersion !== generation ||
          controller.signal.aborted ||
          ctx.signal.aborted ||
          !dialog.dialog.open
        )
          return;
        result.replaceChildren();
        status.className = 'form-status error';
        status.textContent = '无法读取所选两版成果，未建立对照。' + errorMessage(error);
        compare.textContent = '重新读取所选两版';
      } finally {
        if (requestVersion === generation) {
          busy = false;
          compare.disabled = !selectedBaseline();
        }
      }
    },
    'button primary',
  );
  compare.disabled = true;
  const invalidate = () => {
    generation++;
    activeRead?.abort();
    activeRead = null;
    busy = false;
  };
  picker.addEventListener('change', () => {
    invalidate();
    result.replaceChildren();
    status.className = 'muted';
    status.textContent = selectedBaseline()
      ? '基准已更换，请明确读取这两版成果。'
      : '请选择一版已加载的成果。';
    compare.textContent = '查看清单差异';
    compare.disabled = !selectedBaseline();
  });
  const abort = () => {
    invalidate();
    dialog.close();
  };
  ctx.signal.addEventListener('abort', abort, { once: true });
  dialog.dialog.addEventListener(
    'close',
    () => {
      invalidate();
      ctx.signal.removeEventListener('abort', abort);
    },
    { once: true },
  );
  dialog.body.append(
    el('p', { className: 'muted' }, '对照已保存的清单与内容摘要；这里不重新读取原文件或运行验证。'),
    el('p', {}, '本页所选成果：' + options.selected.label),
    field('对照基准版本', picker),
    ...(options.hasEarlier
      ? [
          el(
            'p',
            { className: 'notice' },
            '这里只列出已加载版本。若要选择更早成果，请返回成果页先点击“加载更早的成果”。',
          ),
        ]
      : []),
    status,
    result,
  );
  dialog.footer.append(button('关闭', dialog.close), compare);
}
