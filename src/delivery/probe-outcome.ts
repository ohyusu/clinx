import type { Page } from 'playwright-core';
import { z } from 'zod';
import { digest, ensure } from '../identity.js';
import { publicSample } from './flow-json.js';
import { performOutcome, resultView, type FlowButton } from './flow-observe.js';
import { ButtonName } from './site-paths.js';

const field = z
  .string()
  .min(1)
  .max(200)
  .refine((s) => publicSample(s));
const selector = z
  .string()
  .max(80)
  .refine((s) => publicSample(s, 80) && !/\d{4}|[a-z\d]{24}/i.test(s));
export const BrowserOutcome = z.strictObject({
  button: z.strictObject({
    label: ButtonName,
    selector: selector.refine((s) => /^(?:button|#[a-z][a-z0-9_-]{0,39})$/i.test(s)),
  }),
  selector: selector.refine((s) =>
    /^#[a-z][a-z0-9_-]{0,39}(?: (?:b|strong|span|em|small|li|dt|dd|output|td))?$/i.test(s),
  ),
  values: z.array(field).min(1).max(40),
});

type Step = {
  action: string;
  selector?: string;
  reviewed?: { label: string; identity: string } | undefined;
};
type Stage = {
  steps: Step[];
  assertions: { selector: string; values: string[]; attribute?: string | undefined }[];
};
export function outcomeAnchor(stage: Stage, detail: z.infer<typeof BrowserOutcome>): FlowButton {
  const actions = stage.steps.filter((s) => s.action !== 'wait');
  const last = actions.at(-1);
  ensure(
    (actions.length === 1 ||
      (actions.length === 2 && actions[0]?.action === 'select' && actions[0].reviewed)) &&
      last?.action === 'click' &&
      last.reviewed &&
      last.selector &&
      last.selector !== detail.button.selector &&
      last.reviewed.label !== detail.button.label &&
      stage.assertions.every((a) => !('attribute' in a) && !('field' in a) && a.values.length),
    'FLOW_OUTCOME',
    '请先核对筛选与页面操作，再选择另一个详情按钮。',
  );
  const primary = { selector: last.selector, label: last.reviewed.label };
  ensure(
    digest(primary) === last.reviewed.identity,
    'FLOW_CONTROL',
    '原主按钮已变化，请重新核对。',
  );
  return primary;
}

// Keep the request attached to the action which sent it. The next click is
// local to that same verified page, with all further requests disabled.
export async function replayOutcome(
  page: Page,
  stage: Stage,
  detail: z.infer<typeof BrowserOutcome>,
  guard: () => void,
) {
  const primary = outcomeAnchor(stage, detail);
  const prior = await resultView(page, primary);
  guard();
  for (const check of stage.assertions) {
    const observed = prior.texts.find((t) => t.selector === check.selector);
    ensure(
      observed && digest(observed.values) === digest(check.values),
      'FLOW_CHANGED',
      '点开前页面结果已变化。',
    );
  }
  const after = await performOutcome(page, primary, prior, detail.button, guard);
  guard();
  const actual = after.texts.find((row) => row.selector === detail.selector);
  ensure(actual, 'FLOW_OUTCOME', '点开后未确认所选位置有新的可见结果。');
  return digest(actual.values) === digest(detail.values);
}
