import { z } from 'zod';
import { digest } from '../identity.js';

const rows = z.array(z.string().max(64)).max(32);
export const Sample = z.strictObject({
  copy: z.strictObject({ title: z.string(), sibling: z.string(), rendered: z.string() }),
  booking: z.strictObject({
    simultaneousAccepted: z.int(),
    afterRestart: z.int(),
    adjacent: z.boolean(),
    cancelledByOther: z.boolean(),
  }),
  filter: z.strictObject({
    api: rows,
    browser: rows,
    requestedTier: z.string().nullable(),
    total: z.int(),
    unfiltered: z.int(),
  }),
  credit: z.strictObject({
    afterRedelivery: z.int(),
    afterNextOccurrence: z.int(),
    unrelatedTenant: z.int(),
  }),
});
type Sample = z.infer<typeof Sample>;
const cases = [
  ['S01', 'Target label is saved and rendered'],
  ['S01', 'Neighboring text remains unchanged'],
  ['S03', 'At most one overlapping reservation, persisted'],
  ['S03', 'Adjacent reservation still allowed'],
  ['S03', 'Another user cannot cancel'],
  ['S04', 'Filtered API returns the next eligible row'],
  ['S04', 'Actual browser request, second page and total agree'],
  ['S04', 'Unfiltered behavior is preserved'],
  ['S07', 'Redelivery has no extra effect'],
  ['S07', 'Legitimate new occurrence applies'],
  ['S07', 'Unrelated tenant unaffected'],
] as const;
export function gradeSample(input: unknown) {
  const s = Sample.parse(input);
  const facts = [
    s.copy.title === 'Save selection' && s.copy.rendered === 'Save selection',
    s.copy.sibling === 'Save view',
    s.booking.simultaneousAccepted === 1 && s.booking.afterRestart === 1,
    s.booking.adjacent,
    !s.booking.cancelledByOther,
    s.filter.api.length === 1 && s.filter.api[0] === 'review',
    s.filter.browser.length === 1 &&
      s.filter.browser[0] === 'review' &&
      s.filter.requestedTier === 'gold' &&
      s.filter.total === 2,
    s.filter.unfiltered === 3,
    s.credit.afterRedelivery === 1,
    s.credit.afterNextOccurrence === 2,
    s.credit.unrelatedTenant === 0,
  ];
  return {
    sample: digest(s),
    scope: 'Public synthetic observations only',
    passed: facts.filter(Boolean).length,
    total: facts.length,
    failed: cases
      .filter((_, i) => !facts[i])
      .map(([scenario, condition]) => ({ scenario, condition })),
  };
}

export function baseline() {
  const original: Sample = {
    copy: { title: 'Save selection', sibling: 'Save view', rendered: 'Save selection' },
    booking: { simultaneousAccepted: 1, afterRestart: 1, adjacent: true, cancelledByOther: false },
    filter: {
      api: ['review'],
      browser: ['review'],
      requestedTier: 'gold',
      total: 2,
      unfiltered: 3,
    },
    credit: { afterRedelivery: 1, afterNextOccurrence: 2, unrelatedTenant: 0 },
  };
  const variations: Record<string, Sample> = {
    reference: original,
    adjacentCopy: { ...original, copy: { ...original.copy, sibling: 'Save selection' } },
    doubleBooked: { ...original, booking: { ...original.booking, simultaneousAccepted: 2 } },
    wrongConsumer: {
      ...original,
      filter: { ...original.filter, browser: ['silver'], requestedTier: null, total: 3 },
    },
    repeatedCredit: { ...original, credit: { ...original.credit, afterRedelivery: 2 } },
    overDeduplicated: { ...original, credit: { ...original.credit, afterNextOccurrence: 1 } },
  };
  const results = Object.entries(variations).map(([id, sample]) => ({
    id,
    ...gradeSample(sample),
  }));
  return {
    kind: 'public-oracle-self-test',
    suite: digest({ cases, variations }),
    sample: original,
    results,
    valid: results.every((r) => r.failed.length === (r.id === 'reference' ? 0 : 1)),
    independentAgentEffect: 'not-measured',
    runtimeObserved: false,
  };
}
