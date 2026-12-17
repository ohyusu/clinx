import { z } from 'zod';
import { Candidate, Combination, Hash, Id } from '../schema.js';
import { catalog, modes, roles } from './catalog.js';

const distinct = (ids: string[]) => new Set(ids).size === ids.length;
const time = z.int().positive().max(8640000000000000);
const text = z.string().trim().min(1).max(500);
const Role = z.enum(roles);
const Principal = z.strictObject({ id: Id, publicKey: z.string().regex(/^[A-Za-z0-9+/]{59}=$/) });
export const Policy = z
  .strictObject({
    id: Id,
    expires: time,
    authors: z.array(Principal).min(1).max(64),
    coordinator: Principal,
    inspectors: z
      .array(Principal.extend({ roles: z.array(Role).min(1).max(roles.length) }))
      .min(2)
      .max(roles.length),
  })
  .superRefine((p, ctx) => {
    const all = [p.coordinator, ...p.inspectors, ...p.authors];
    const error = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (!distinct(all.map((v) => v.id)) || !distinct(all.map((v) => v.publicKey)))
      error('Assign different identities and keys to authors, coordinator and inspectors');
    const holders = p.inspectors.flatMap((i) => i.roles);
    if (!distinct(holders) || !roles.every((r) => holders.includes(r)))
      error('Assign each inspection role exactly once');
    for (const item of catalog.filter((c) => c.roles.length > 1))
      if (
        !distinct(
          item.roles.map((role) => p.inspectors.find((i) => i.roles.includes(role))?.id ?? ''),
        )
      )
        error('Separate the required reviewers for ' + item.id);
  });
export type Policy = z.infer<typeof Policy>;
export const Plan = z
  .strictObject({
    id: Id,
    scope: text,
    component: Id,
    expires: time,
    combinations: z
      .array(Combination.extend({ binding: Hash }))
      .min(1)
      .max(16),
  })
  .superRefine((plan, ctx) => {
    const ids = new Set(catalog.map((c) => c.id));
    const checks = plan.combinations.flatMap((c) => c.checks);
    if (
      !distinct(plan.combinations.map((c) => c.id)) ||
      plan.combinations.some((c) => !distinct(c.checks)) ||
      checks.some((c) => !ids.has(c)) ||
      new Set(checks).size !== ids.size ||
      checks.length > 320
    )
      ctx.addIssue({
        code: 'custom',
        message:
          'Use every catalog check and distinct combination IDs, with at most 320 check assignments',
      });
  });
export type Plan = z.infer<typeof Plan>;
const Signature = z.string().regex(/^[A-Za-z0-9+/]{86}==$/);
const Freeze = z.strictObject({
  kind: z.literal('clinx.qualification.v1'),
  created: time,
  policy: Hash,
  catalog: Hash,
  plan: Plan,
  candidate: Candidate,
  candidateId: Hash,
  package: Hash,
});
export const Manifest = z.strictObject({ target: Freeze, signature: Signature });
export type Manifest = z.infer<typeof Manifest>;
const FileName = z
  .string()
  .max(240)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9][a-zA-Z0-9_.-]*)*$/);
const Claim = z.strictObject({
  combination: Id,
  check: Id,
  role: Role,
  outcome: z.enum(['pass', 'fail', 'unknown', 'timeout', 'skipped', 'takeover']),
  mode: z.enum(modes),
  observedAt: time,
  actual: text,
});
const Item = Claim.extend({ files: z.array(FileName).max(8) });
export const Form = z.strictObject({
  manifest: Hash,
  inspector: Id,
  items: z.array(Item).min(1).max(320),
});
const Evidence = Claim.extend({
  files: z
    .array(z.strictObject({ path: FileName, digest: Hash, bytes: z.int().positive() }))
    .max(8),
});
export type Evidence = z.infer<typeof Evidence>;
const Batch = z.strictObject({
  kind: z.literal('clinx.inspection.v1'),
  manifest: Hash,
  inspector: Id,
  signedAt: time,
  items: z.array(Evidence).min(1).max(320),
});
export const Report = z.strictObject({ batch: Batch, signature: Signature });
export type Report = z.infer<typeof Report>;
export const Seal = z.strictObject({
  summary: z.strictObject({
    kind: z.literal('clinx.closure.v1'),
    manifest: Hash,
    inventory: Hash,
    closedAt: time,
  }),
  signature: Signature,
});
export type Seal = z.infer<typeof Seal>;
export const qualificationSchemas = {
  QualificationPolicy: Policy,
  QualificationPlan: Plan,
  QualificationManifest: Manifest,
  QualificationForm: Form,
  QualificationReport: Report,
  QualificationSeal: Seal,
};
