import { z } from 'zod';
import { digest, ensure } from '../identity.js';
import { validButtonName, validResultSelector, validResultText } from './site-actions.js';
import { validDetailsName, validDetailField, validDetailValue } from './site-details.js';
import { staticPath, validateSite } from './site-files.js';
import type { Profile } from './profile.js';

// These are reviewed, named browser actions. Keep this shape distinct from an
// arbitrary Playwright selector or a general API/interaction probe.
export const ButtonName = z.string().min(1).max(80).refine(validButtonName);
export const DetailsName = z.string().min(1).max(80).refine(validDetailsName);
export const DetailType = z.enum(['number', 'string', 'boolean', 'null']);
export const DetailAssertion = z
  .strictObject({
    selector: z.string().max(44),
    field: z.array(z.string().max(40)).min(1).max(4),
    valueType: DetailType,
    values: z.array(z.string().min(1).max(80)).length(1),
  })
  .refine(validDetailField);
export const Correction = z.strictObject({
  route: z.int().min(0).max(5),
  result: z.int().min(0).max(7),
  value: z.int().min(0).max(11),
  observed: z.string().max(80).refine(validResultText),
});
export type Correction = z.infer<typeof Correction>;
const SiteResult = z.strictObject({
  selector: z.string().max(500).refine(validResultSelector),
  values: z.array(z.string().min(1).max(80).refine(validResultText)).min(1).max(12),
});
const SitePath = z
  .strictObject({
    steps: z.array(ButtonName).max(5),
    expanded: DetailsName.optional(),
    results: z
      .array(z.union([SiteResult, DetailAssertion]))
      .min(1)
      .max(8),
  })
  .refine((p) =>
    p.expanded
      ? p.steps.length < 5 && p.results.every((r) => 'field' in r)
      : p.steps.length > 0 && p.results.every((r) => !('field' in r)),
  );
export type SitePath = z.infer<typeof SitePath>;

export const namedStep = (s: { action: string }) => s.action === 'button' || s.action === 'expand';
export function resultAddress(r: { selector: string; field?: string[] | undefined }) {
  return digest([r.selector, r.field ?? null]);
}
export function resultLabel(r: SitePath['results'][number]) {
  return 'field' in r
    ? r.selector + ' · ' + r.field.join('.') + ' [' + r.valueType + ']'
    : r.selector;
}
type Route = Profile['plan']['probes'][number];
type Trial = Extract<Route['tests'][number], { kind: 'browser' }>;

export function validateButtonTrial(
  probe: Pick<Route, 'base' | 'bindings'>,
  test: Trial,
): SitePath {
  const entry = validateSite(probe.base + test.path);
  ensure(
    !test.expectedRequest &&
      !test.responseAssertions &&
      entry.pathname === test.path &&
      probe.bindings[0]?.path === test.path &&
      probe.bindings.every((b, i) => b.kind === 'asset' && (!i || staticPath(b.path))) &&
      test.steps.every(
        (s, i) => s.action === 'button' || (s.action === 'expand' && i === test.steps.length - 1),
      ),
    'SITE_STEPS',
    '操作复验仅支持已核对的本机静态页面，详情只能在最后一步展开。',
  );
  const last = test.steps.at(-1);
  const path = SitePath.parse({
    steps: test.steps.flatMap((s) => (s.action === 'button' ? [s.name] : [])),
    ...(last?.action === 'expand' ? { expanded: last.name } : {}),
    results: test.assertions,
  });
  ensure(
    new Set(path.results.map(resultAddress)).size === path.results.length,
    'SITE_STEPS',
    '同一位置请只选择一次。',
  );
  return path;
}

function validOriginal(item: SitePath['results'][number], observed: string) {
  return !('field' in item) || validDetailValue(item.valueType, observed);
}

export function pathEntry(entry: string, path: SitePath, position: number, target?: Correction) {
  const correction = target?.route === position ? target : undefined;
  const id = 'web-path-' + (position + 1);
  let when =
    '打开 ' +
    entry +
    (path.steps.length
      ? '，依次点击' + path.steps.map((name) => '「' + name + '」').join(' → ')
      : '') +
    (path.expanded ? '，展开「' + path.expanded + '」' : '');
  if (correction) {
    const { result, value, observed } = correction;
    const item = path.results[result];
    const expected = item?.values[value];
    if (item) ensure(validOriginal(item, observed), 'SITE_RESULTS', '原始记录的字段类型不符。');
    ensure(expected && expected !== observed, 'SITE_RESULTS', '请选择有变化的实际结果和正确文字。');
    when +=
      '。接入时第 ' +
      (result + 1) +
      ' 项第 ' +
      (value + 1) +
      ' 个值为「' +
      observed.replaceAll('\n', ' ↵ ') +
      '」，应改为「' +
      expected.replaceAll('\n', ' ↵ ') +
      '」。其余已选结果与顺序保持不变。';
  }
  const expect = path.results
    .map(
      (item, i) =>
        i +
        1 +
        '. ' +
        resultLabel(item) +
        ' 显示' +
        item.values.map((text) => '「' + text.replaceAll('\n', ' ↵ ') + '」').join('、'),
    )
    .join('\n');
  ensure(expect.length <= 4000, 'SITE_RESULTS', '所选结果较长，请减少这次要保护的位置。');
  return {
    check: {
      id,
      category: correction ? ('required' as const) : ('protect' as const),
      method: 'automated' as const,
      subject: 'web' as const,
      when,
      expect,
    },
    test: {
      kind: 'browser' as const,
      check: id,
      path: entry,
      steps: [
        ...path.steps.map((name) => ({ action: 'button' as const, name })),
        ...(path.expanded ? [{ action: 'expand' as const, name: path.expanded }] : []),
      ],
      assertions: path.results,
    },
  };
}

// Derive the operator-facing path from the exact test that will run. Never
// accept a separately editable label in place of its action or expected result.
export function reviewedPaths(profile: Profile): SitePath[] {
  if (!profile.requireMatchingSite) return [];
  const probe = profile.plan.probes[0]!;
  // A separate protected journey can guard the correction even if the
  // landing page has no meaningful label to preserve.
  const offset = profile.correction ? (probe.tests[0]?.check === 'web-guard' ? 1 : 0) : 2;
  const paths = probe.tests.slice(offset);
  ensure(
    !profile.correction || profile.correction.route < paths.length,
    'PROFILE',
    '缺少指定的纠正路径。',
  );
  const seen = new Set<string>();
  ensure(paths.length <= 6, 'SITE_STEPS', '最多添加六条操作。');
  return paths.map((trial, i) => {
    ensure(trial.kind === 'browser', 'PROFILE', '请检查按钮复验方案。');
    const path = validateButtonTrial(probe, trial);
    const { test, check } = pathEntry(probe.tests[0]!.path, path, i, profile.correction);
    const key = digest([path.steps, path.expanded ?? null]);
    ensure(
      !seen.has(key) &&
        digest(trial) === digest(test) &&
        digest(profile.checks[i + offset] ?? null) === digest(check),
      'PROFILE',
      '操作、预期与真实检查步骤不一致或重复，请重新核对。',
    );
    seen.add(key);
    return path;
  });
}
