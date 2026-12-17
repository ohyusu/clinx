import { z } from 'zod';
import { ensure, digest } from '../identity.js';
import type { FlowObservation } from './flow-observe.js';
import type { SiteSettings } from './site-options.js';
import { publicSample, sampleRequest, assertionsOf, parseFlowJson } from './flow-json.js';
import { parseProfile } from './profile.js';

type Sample = NonNullable<FlowObservation['result']>;
export interface FlowPair {
  filtered: Sample;
  control: Sample;
}
export interface LocatedFlow {
  root: string;
  service: string;
  file: string;
  assets: { file: string; path: string }[];
  files: string[];
  controls: Pick<FlowObservation, 'buttons' | 'selects'>;
}
const text = z
  .string()
  .min(1)
  .max(200)
  .refine((s) => publicSample(s));
const common = z.strictObject({
  request: z.string().min(1).max(500),
  texts: z
    .array(z.strictObject({ index: z.int().nonnegative(), values: z.array(text).min(1).max(40) }))
    .min(1)
    .max(32),
});
const expected = common.extend({ bodyText: z.string().min(1).max(32768) });
const outcomeChoice = z.strictObject({
  index: z.int().min(0).max(31),
  values: z.array(text).min(1).max(40),
});
export const AcceptFlow = z.strictObject({
  ticket: z.uuid(),
  trial: z.uuid(),
  confirmed: z.literal(true),
  acceptCurrent: z.boolean(),
  writable: z.array(z.string().min(1).max(4096)).min(1).max(32),
  filtered: expected,
  control: expected,
  outcome: z.strictObject({ filtered: outcomeChoice, control: outcomeChoice }).optional(),
});
export function visiblePair(data: FlowPair, apiPath: string) {
  const view = ({ request, body, texts, buttons, visit, retained }: Sample) => {
    sampleRequest(request, apiPath);
    assertionsOf(body);
    ensure(
      texts.length &&
        texts.length <= 32 &&
        new Set(texts.map((t) => t.selector)).size === texts.length &&
        texts.every(
          (t) =>
            publicSample(t.selector, 500) &&
            t.values.length &&
            t.values.length <= 40 &&
            t.values.every((v) => publicSample(v)),
        ),
      'FLOW_RESULTS',
      '需要唯一、简短且可公开显示的页面结果。',
    );
    ensure(
      buttons.length <= 128 &&
        buttons.every((b) => publicSample(b.selector, 500) && publicSample(b.label, 80)),
      'FLOW_CONTROL',
      '需要可公开显示的结果按钮。',
    );
    return {
      request,
      body,
      texts,
      buttons,
      visit,
      ...(retained === undefined ? {} : { retained }),
    };
  };
  return { filtered: view(data.filtered), control: view(data.control) };
}
export function flowProfile(
  settings: SiteSettings,
  place: LocatedFlow,
  pair: FlowPair,
  data: z.infer<typeof AcceptFlow>,
) {
  const { site, apiPath, executable, browser, editor, config, host } = settings;
  const { root, service, file, assets, files } = place;
  const entry = new URL(site);
  const writable = files.filter((p) => data.writable.includes(p));
  ensure(
    apiPath && writable.length === data.writable.length,
    'FLOW_SCOPE',
    '请仅选择接入时核对过的可修改文件。',
  );
  const ids = ['filtered', 'control'] as const;
  const { origin: base, pathname: path } = entry;
  const samples = ids.map((name) => {
    const item = data[name],
      record = pair[name];
    const request = sampleRequest(item.request, apiPath);
    const body = parseFlowJson(item.bodyText);
    const assertions = assertionsOf(body);
    const selected = new Set<string>();
    const texts = item.texts.map(({ index, values }) => {
      const candidate = record.texts[index];
      ensure(
        candidate && !selected.has(candidate.selector),
        'FLOW_RESULTS',
        '请从该次操作中选择不同的页面位置。',
      );
      selected.add(candidate.selector);
      return { selector: candidate.selector, values };
    });
    const choice = data.outcome?.[name];
    const observed = record.outcome;
    const itemAfter = observed && choice && observed.texts[choice.index];
    ensure(
      (!choice && !observed) || (choice && itemAfter),
      'FLOW_OUTCOME',
      '请核对两条路径上点开的按钮与结果，不能遗漏或替换已试用的操作。',
    );
    const outcome =
      choice && itemAfter && observed
        ? { button: observed.button, selector: itemAfter.selector, values: choice.values }
        : undefined;
    if (
      name === 'filtered' &&
      record.retained !== false &&
      (!outcome || digest(outcome.values) === digest(itemAfter!.values)) &&
      record.request === request &&
      digest(body) === digest(record.body) &&
      item.texts.every(
        ({ index, values }) => digest(values) === digest(record.texts[index]!.values),
      )
    ) {
      ensure(
        data.acceptCurrent,
        'FLOW_UNCHANGED',
        '当前筛选结果还未订正。若它已正确，请明确确认后再保存。',
      );
    }
    const steps = record.steps.map((step) => {
      if (step.action === 'wait') return step;
      const controls = step.action === 'select' ? place.controls.selects : place.controls.buttons;
      const control = controls.find((c) => c.selector === step.selector);
      ensure(control, 'FLOW_CONTROL', '操作与原先选中的控件不一致，请重新核对。');
      return { ...step, reviewed: { label: control.label, identity: digest(control) } };
    });
    return { name, request, assertions, texts, steps, outcome, visit: record.visit };
  });
  ensure(
    samples[0]!.request !== samples[1]!.request,
    'FLOW_CONTROL',
    '筛选和未筛选的预期请求相同。请核对应该保留的条件和翻页参数。',
  );
  const checks = samples.flatMap(({ name, outcome }) =>
    ['api', 'page'].map((subject) => ({
      id: name + '-' + subject,
      subject: subject === 'page' ? 'web' : 'api',
      method: 'automated',
      category: name === 'filtered' ? 'required' : 'protect',
      when:
        (name === 'filtered' ? '选择指定条件后点击按钮' : '保留默认选项，点击同一按钮') +
        (subject === 'page' && outcome ? '，再点「' + outcome.button.label + '」' : ''),
      expect:
        subject === 'api'
          ? '直连返回预期字段、顺序和记录数'
          : outcome
            ? '核对请求、响应与页面后，点开的结果与预期一致'
            : '实际请求、响应与选定的页面结果一致',
    })),
  );
  const bound = assets.map(({ file, path }, i) => ({
    id: i === 0 ? 'page' : 'asset' + i,
    file,
    path,
  }));
  const links = [{ id: 'api', root: service }];
  const tests = samples.flatMap((s) => [
    {
      kind: 'http',
      check: s.name + '-api',
      path: s.request,
      status: 200,
      assertions: s.assertions,
    },
    {
      kind: 'browser',
      check: s.name + '-page',
      path,
      steps: s.steps,
      visit: s.visit,
      assertions: s.texts,
      expectedRequest: s.request,
      responseAssertions: s.assertions,
      ...(s.outcome ? { outcome: s.outcome } : {}),
    },
  ]);
  const title = '本机页面与服务';
  return parseProfile({
    title,
    checks,
    combinations: [
      {
        id: 'consumer',
        environment: 'loopback',
        consumer: 'Chromium',
        data: 'reviewed-samples',
        checks: checks.map((c) => c.id),
      },
    ],
    plan: {
      root,
      links,
      writable,
      host: {
        host,
        executable,
        ...(editor ? { args: [editor], inputs: [editor] } : {}),
        ...(host !== 'command' && writable.includes(file) ? { writeLinks: ['api'] } : {}),
      },
      browser,
      maxRepairs: 0,
      build: {
        label: title,
        summary: '核对两条已确认的操作路径',
        configuration: config,
        preview: site,
        components: [
          ...bound.map(({ file, id }) => ({ id, artifact: file, source: [file], recipe: config })),
          { id: 'service', artifact: file, source: [file], recipe: config },
        ],
      },
      probes: [
        {
          combination: 'consumer',
          base,
          timeoutMs: 10000,
          bindings: [
            ...bound.map(({ id, path }) => ({ kind: 'asset', id, path })),
            {
              kind: 'service',
              id: 'service',
              path: apiPath,
              header: 'X-Build',
              instance: 'X-Instance',
            },
          ],
          tests,
        },
      ],
    },
  });
}
