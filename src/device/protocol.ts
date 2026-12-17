import { createPublicKey, verify } from 'node:crypto';
import { z } from 'zod';
import { bytesHash, canonical, digest, ensure } from '../identity.js';

const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/);
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const java = z
  .string()
  .max(220)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+$/);
const positive = z.int().positive();
const enrollment = z.strictObject({
  platform: z.literal('android'),
  kind: z.literal('hardware'),
  serialHash: sha,
  fingerprintHash: sha,
  expiresAt: positive,
});
export const DevicePlan = z
  .strictObject({
    id,
    work: id,
    rev: positive,
    candidate: sha,
    window: positive,
    expected: positive,
    combination: id,
    check: id,
    component: id,
    serial: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/),
    kind: z.enum(['hardware', 'emulator']),
    adb: z.string().min(1).max(4096),
    app: java,
    testApp: java,
    runner: java,
    testClass: java,
    testApk: sha,
    dataset: id,
    route: id,
    expectedState: sha,
    enrolled: z
      .strictObject({ identity: enrollment, signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/) })
      .optional(),
    timeoutMs: z.int().min(5000).max(300000).default(90000),
  })
  .refine((v) => v.app !== v.testApp, 'Select a separate instrumentation package');
export type DevicePlan = z.infer<typeof DevicePlan>;
export const Workload = z.strictObject({
  plan: DevicePlan,
  apk: sha,
  adbHash: sha,
  issuer: z.string().max(8192).nullable(),
  project: id,
  actor: id,
  epoch: positive,
});
export type Workload = z.infer<typeof Workload>;
export const DeviceTrace = z.strictObject({
  run: z.string().uuid(),
  dataset: id,
  route: id,
  component: id,
  check: id,
  loaded: z
    .array(z.strictObject({ id, artifact: sha }))
    .min(1)
    .max(64),
  events: z
    .array(
      z.strictObject({
        name: z.enum(['offline', 'queued', 'background', 'foreground', 'reconnected', 'settled']),
        operation: id,
        elapsedMs: z.int().nonnegative(),
      }),
    )
    .length(6),
  finalState: sha,
  applied: z.int().nonnegative(),
});
const Evidence = z.strictObject({
  kind: z.enum(['hardware', 'emulator']),
  fingerprintHash: sha,
  apk: sha,
  testApk: sha,
  deviceHash: sha,
  reportedAt: positive,
  instance: sha,
  run: z.string().uuid(),
  trace: DeviceTrace,
  reportHash: sha,
});
export type DeviceEvidence = z.infer<typeof Evidence>;

export function verifyInventory(job: Workload, fingerprintHash: string) {
  const { plan, issuer } = job;
  const entry = plan.enrolled;
  ensure(
    entry && issuer,
    'UNVERIFIED_DEVICE',
    'Hardware requires an independently enrolled device',
  );
  const key = createPublicKey(issuer);
  ensure(
    key.asymmetricKeyType === 'ed25519' &&
      verify(
        null,
        Buffer.from(canonical(entry.identity)),
        key,
        Buffer.from(entry.signature, 'base64'),
      ),
    'UNVERIFIED_DEVICE',
    'Invalid inventory signature',
  );
  ensure(
    entry.identity.expiresAt > Date.now() &&
      entry.identity.serialHash === bytesHash(plan.serial) &&
      entry.identity.fingerprintHash === fingerprintHash,
    'UNVERIFIED_DEVICE',
    'Enrollment is expired or does not match the Android device and system image',
  );
}
export function readTrace(raw: string) {
  const lines = raw.trim().split(/\r?\n/);
  const values = lines.filter((l) => /^INSTRUMENTATION_(?:RESULT|STATUS): clinxTrace=/.test(l));
  const starts = lines.filter((l) => /^INSTRUMENTATION_STATUS_CODE: /.test(l));
  const ends = lines.filter((l) => /^INSTRUMENTATION_CODE: /.test(l));
  ensure(
    values.length === 1 &&
      starts.length === 2 &&
      starts[0] === 'INSTRUMENTATION_STATUS_CODE: 1' &&
      starts[1] === 'INSTRUMENTATION_STATUS_CODE: 0' &&
      ends.length === 1 &&
      lines.at(-1) === 'INSTRUMENTATION_CODE: -1' &&
      !lines.some((l) => /^INSTRUMENTATION_(?:FAILED|ABORTED)/.test(l)),
    'INCOMPLETE',
    'Expected exactly one successful instrumented test and trace',
  );
  const encoded = values[0]!.slice(values[0]!.indexOf('=') + 1);
  const bytes = Buffer.from(encoded, 'base64');
  ensure(
    bytes.toString('base64') === encoded && bytes.length <= 32768,
    'INVALID_TRACE',
    'Expected bounded canonical base64',
  );
  return DeviceTrace.parse(JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes)));
}
export function evaluateDevice(job: Workload, value: unknown, startedAt: number, endedAt: number) {
  const capture = Evidence.parse(value);
  const { plan } = job,
    t = capture.trace;
  ensure(
    capture.kind === plan.kind &&
      capture.deviceHash === bytesHash(plan.serial) &&
      capture.apk === job.apk &&
      capture.testApk === plan.testApk &&
      capture.reportedAt >= startedAt &&
      capture.reportedAt <= endedAt &&
      capture.run === t.run &&
      t.check === plan.check &&
      t.dataset === plan.dataset &&
      t.route === plan.route &&
      t.component === plan.component,
    'WRONG_DEVICE',
    'Observation identity or test scope changed',
  );
  if (plan.kind === 'hardware') verifyInventory(job, capture.fingerprintHash);
  ensure(
    t.loaded.filter((c) => c.id === plan.component && c.artifact === job.apk).length === 1 &&
      new Set(t.loaded.map((c) => c.id)).size === t.loaded.length,
    'WRONG_BUILD',
    'The instrumentation report did not identify the selected application',
  );
  const order = ['offline', 'queued', 'background', 'foreground', 'reconnected', 'settled'];
  ensure(
    t.events.every(
      (e, i) =>
        e.name === order[i] &&
        e.operation === t.events[0]!.operation &&
        e.elapsedMs <= plan.timeoutMs &&
        (!i || e.elapsedMs >= t.events[i - 1]!.elapsedMs),
    ),
    'INCOMPLETE',
    'Transition sequence, elapsed time or operation identity is inconsistent',
  );
  const ok = t.finalState === plan.expectedState && t.applied === 1;
  return {
    combination: plan.combination,
    check: plan.check,
    observedAt: capture.reportedAt,
    outcome: ok ? ('pass' as const) : ('fail' as const),
    loaded: t.loaded,
    actual:
      'Android ' +
      capture.kind +
      ' · offline submission, background, foreground and reconnect. Applied ' +
      t.applied +
      ' time(s). Final state ' +
      (t.finalState === plan.expectedState ? 'matched' : 'differed') +
      '. Project instrumentation observation.',
    route: digest([t.run, t.route, t.dataset, capture.instance]),
    reference: digest({ job: digest(job), capture }),
  };
}
