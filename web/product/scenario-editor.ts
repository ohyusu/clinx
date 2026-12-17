import {
  api,
  button,
  el,
  errorMessage,
  field,
  notify,
  openDialog,
  requestId,
  type ViewContext,
} from './ui.js';
import type { Condition } from './acceptance.js';

export type ScenarioDraft = {
  id: string;
  title: string;
  surfaces: string[];
  entry: string;
  preconditions: string[];
  steps: string[];
  expected: string[];
  recovery: string;
  obligations: string[];
};

const surfaceOptions: [string, string][] = [
  ['web', 'Web'],
  ['service', '服务端'],
  ['dynamic-client', '动态化客户端'],
  ['ios', 'iOS'],
  ['android', 'Android'],
];

const lines = (value: string) =>
  value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

/** Editing a verification path. Saving records how this delivery should be
 * checked; it runs nothing and proves nothing. */
export async function editScenarios(
  ctx: ViewContext,
  taskId: string,
  plan: { configDigest: string; contractDigest: string; task: { obligations?: Condition[] } },
  current: ScenarioDraft[],
): Promise<void> {
  const dialog = openDialog(current.length ? '修改验收场景' : '定义验收场景');
  const base = '/tasks/' + encodeURIComponent(taskId) + '/api';
  const conditions = plan.task.obligations ?? [];
  const usedIds = new Set(current.map((item) => item.id));
  const newScenarioId = () => {
    let id: string;
    do id = 's-' + requestId();
    while (usedIds.has(id));
    usedIds.add(id);
    return id;
  };
  const drafts: ScenarioDraft[] = current.length
    ? current.map((item) => ({
        ...item,
        preconditions: [...item.preconditions],
        steps: [...item.steps],
        expected: [...item.expected],
        obligations: [...item.obligations],
        surfaces: [...item.surfaces],
      }))
    : [
        {
          id: newScenarioId(),
          title: '',
          surfaces: ['web'],
          entry: '',
          preconditions: [],
          steps: [],
          expected: [],
          recovery: '',
          obligations: [],
        },
      ];
  const host = el('div', { className: 'stack' });
  const status = el('p', { className: 'form-status', role: 'status' });
  const reason = el('input', {
    className: 'input',
    value: '明确这次交付的验证路径',
  });

  const paint = () => {
    host.replaceChildren(
      ...drafts.map((draft, index) =>
        el(
          'div',
          { className: 'acceptance-row' },
          el(
            'div',
            { className: 'section-heading' },
            el('strong', {}, '场景 ' + (index + 1)),
            button(
              '移除',
              () => {
                drafts.splice(index, 1);
                if (!drafts.length)
                  drafts.push({
                    id: newScenarioId(),
                    title: '',
                    surfaces: ['web'],
                    entry: '',
                    preconditions: [],
                    steps: [],
                    expected: [],
                    recovery: '',
                    obligations: [],
                  });
                paint();
              },
              'button quiet small',
            ),
          ),
          field(
            '场景名称',
            el('input', {
              className: 'input',
              value: draft.title,
              placeholder: '例如：运营按状态筛选并打开订单',
              oninput: (event: Event) => {
                draft.title = (event.target as HTMLInputElement).value;
              },
            }),
          ),
          el(
            'div',
            { className: 'field' },
            el('span', {}, '在哪些端验证'),
            el(
              'div',
              { className: 'acceptance-checks' },
              surfaceOptions.map(([value, label]) => {
                const box = el('input', {
                  type: 'checkbox',
                  value,
                  checked: draft.surfaces.includes(value),
                });
                box.addEventListener('change', () => {
                  draft.surfaces = box.checked
                    ? [...draft.surfaces, value]
                    : draft.surfaces.filter((item) => item !== value);
                });
                return el('label', { className: 'actions' }, box, el('span', {}, label));
              }),
            ),
          ),
          field(
            '从哪里开始',
            el('input', {
              className: 'input',
              value: draft.entry,
              placeholder: '例如：http://localhost:3000/orders',
              oninput: (event: Event) => {
                draft.entry = (event.target as HTMLInputElement).value;
              },
            }),
          ),
          field(
            '开始前需要（每行一条）',
            el('textarea', {
              className: 'input',
              rows: '2',
              value: draft.preconditions.join('\n'),
              oninput: (event: Event) => {
                draft.preconditions = lines((event.target as HTMLTextAreaElement).value);
              },
            }),
          ),
          field(
            '操作步骤（每行一步）',
            el('textarea', {
              className: 'input',
              rows: '4',
              value: draft.steps.join('\n'),
              placeholder: '打开订单页\n点击「待处理」\n打开第一笔订单',
              oninput: (event: Event) => {
                draft.steps = lines((event.target as HTMLTextAreaElement).value);
              },
            }),
          ),
          field(
            '应看到什么（每行一条）',
            el('textarea', {
              className: 'input',
              rows: '3',
              value: draft.expected.join('\n'),
              oninput: (event: Event) => {
                draft.expected = lines((event.target as HTMLTextAreaElement).value);
              },
            }),
          ),
          conditions.length
            ? el(
                'div',
                { className: 'field' },
                el('span', {}, '这个场景验证哪条完成标准'),
                el(
                  'div',
                  { className: 'acceptance-checks' },
                  conditions.map((condition) => {
                    const box = el('input', {
                      type: 'checkbox',
                      value: condition.id,
                      checked: draft.obligations.includes(condition.id),
                    });
                    box.addEventListener('change', () => {
                      draft.obligations = box.checked
                        ? [...draft.obligations, condition.id]
                        : draft.obligations.filter((item) => item !== condition.id);
                    });
                    return el(
                      'label',
                      { className: 'actions' },
                      box,
                      el('span', {}, condition.description),
                    );
                  }),
                ),
              )
            : el(
                'p',
                { className: 'notice warning' },
                '还没有完成标准。先定义要达成什么，场景才能对应到具体条件。',
              ),
          field(
            '出问题时怎么处理（必填）',
            el('input', {
              className: 'input',
              value: draft.recovery,
              placeholder: '例如：确认是数据还是页面的问题，再决定是否重跑',
              oninput: (event: Event) => {
                draft.recovery = (event.target as HTMLInputElement).value;
              },
            }),
            '验证没有通过时，接下来要看什么、找谁确认或如何重试。',
          ),
        ),
      ),
    );
  };
  paint();

  const submit = button(
    '保存场景',
    async () => {
      submit.disabled = true;
      status.className = 'form-status';
      try {
        const scenarios = drafts.filter((draft) => draft.title.trim() || draft.steps.length);
        if (!scenarios.length) throw new Error('请至少写一个可执行的场景。');
        for (const scenario of scenarios) {
          if (!scenario.title.trim()) throw new Error('每个场景都需要一个名称。');
          if (!scenario.surfaces.length) throw new Error(scenario.title + '：请至少选择一个端。');
          if (!scenario.steps.length) throw new Error(scenario.title + '：请至少写一步操作。');
          if (!scenario.expected.length) throw new Error(scenario.title + '：请写清应看到什么。');
          if (!scenario.entry.trim()) throw new Error(scenario.title + '：请写明从哪里开始。');
          if (!scenario.recovery.trim())
            throw new Error(scenario.title + '：请写明验证不通过时怎么处理。');
        }
        const payload = {
          expectedConfigDigest: plan.configDigest,
          expectedContractDigest: plan.contractDigest,
          reason: reason.value.trim() || '明确这次交付的验证路径',
          scenarios,
        };
        status.textContent = '正在核对场景…';
        const preview = await api(base + '/scenarios/preview', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        await api(base + '/scenarios', {
          method: 'PATCH',
          body: JSON.stringify({ ...payload, expectedPreviewDigest: preview.digest }),
        });
        notify('验收场景已保存。', 'success');
        dialog.close();
        ctx.refresh();
      } catch (error) {
        status.className = 'form-status error';
        status.textContent = errorMessage(error);
      } finally {
        submit.disabled = false;
      }
    },
    'button primary',
  );
  submit.dataset.action = 'save-scenarios';
  dialog.body.append(
    el(
      'p',
      { className: 'muted' },
      '场景说明怎样验证这次交付。保存只记录路径，不会自动运行，也不代表已验证。',
    ),
    host,
    button(
      '再加一个场景',
      () => {
        drafts.push({
          id: newScenarioId(),
          title: '',
          surfaces: ['web'],
          entry: '',
          preconditions: [],
          steps: [],
          expected: [],
          recovery: '',
          obligations: [],
        });
        paint();
      },
      'button secondary',
    ),
    field('这次修改的原因', reason),
    status,
  );
  dialog.footer.append(button('取消', dialog.close), submit);
}
