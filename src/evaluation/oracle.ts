import { z } from 'zod';
import { digest, ensure } from '../identity.js';
import { Id, Hash } from '../schema.js';

const atom = z.union([z.string().max(4096), z.boolean(), z.number(), z.null()]);
const answer = z.union([atom, z.array(atom).max(256)]);
const unique = (list: { id: string }[]) => list.length === new Set(list.map((x) => x.id)).size;
export const HiddenKey = z.strictObject({
  checks: z
    .array(z.strictObject({ id: Id, category: z.enum(['required', 'protect']), expected: answer }))
    .min(1)
    .max(1024)
    .refine(unique),
});
export const Facts = z.strictObject({
  facts: z
    .array(z.strictObject({ id: Id, actual: answer }))
    .max(1024)
    .refine(unique),
});

function readKey(input: unknown) {
  const key = HiddenKey.safeParse(input);
  ensure(key.success, 'BAD_KEY', 'Expected distinct check IDs and bounded, literal JSON values');
  return key.data;
}
export function pin(input: unknown) {
  const key = readKey(input);
  return { oracle: digest(key), count: key.checks.length };
}

// The verifier holds both files. Never persist the private expectations or include them in errors.
export function verifyFacts(input: unknown, keyInput: unknown, expectedHash: string) {
  const oracle = Hash.parse(expectedHash),
    key = readKey(keyInput);
  ensure(digest(key) === oracle, 'WRONG_KEY', 'The answer key differs from the frozen oracle');
  const facts = Facts.parse(input);
  const actual = new Map(facts.facts.map((x) => [x.id, digest(x.actual)]));
  const known = new Set(key.checks.map((c) => c.id));
  const unexpected = facts.facts.filter((x) => !known.has(x.id)).length;
  const failed = key.checks
    .filter((c) => actual.get(c.id) !== digest(c.expected))
    .map((c) => ({
      id: c.id,
      category: c.category,
      cause: actual.has(c.id) ? 'mismatch' : 'missing',
    }));
  const passed = key.checks.length - failed.length;
  return {
    oracle,
    sample: digest(facts),
    proof: digest({ oracle, facts }),
    passed,
    total: key.checks.length,
    failed,
    unexpected,
    valid: failed.length === 0 && !unexpected,
    scope: 'Comparison of submitted facts only. Capture and custody require a verifier.',
  };
}
