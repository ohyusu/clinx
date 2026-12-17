import type { FeedbackEvent, FeedbackReport } from './schema.js';

export type PendingFeedbackReport = {
  taskId: string;
  id: string;
  input: FeedbackReport;
};

/** Check the original report acknowledged by a save response. An idempotent
 * response can omit the event because the server compared the saved report
 * with this request; a fresh write must include the matching original event.
 * Embedded in the browser; keep helpers local. */
export function feedbackReportAcknowledgement(value: unknown, pending: PendingFeedbackReport) {
  const object = (data: unknown): data is Record<string, unknown> =>
    data !== null && typeof data === 'object' && !Array.isArray(data);
  const stable = (data: unknown): unknown =>
    Array.isArray(data)
      ? data.map(stable)
      : object(data)
        ? Object.fromEntries(
            Object.keys(data)
              .sort()
              .map((key) => [key, stable(data[key])]),
          )
        : data;
  try {
    if (
      !object(pending) ||
      typeof pending.taskId !== 'string' ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(pending.taskId) ||
      typeof pending.id !== 'string' ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(pending.id) ||
      !object(pending.input) ||
      pending.input.id !== pending.id ||
      !object(value) ||
      value.taskId !== pending.taskId ||
      value.id !== pending.id ||
      typeof value.sequence !== 'number' ||
      !Number.isInteger(value.sequence) ||
      value.sequence < 1 ||
      value.sequence > 256 ||
      typeof value.alreadyRecorded !== 'boolean' ||
      value.path !== `.clinx/feedback/${pending.taskId}/${pending.id}/00000001.json`
    )
      return { kind: 'unknown' as const };
    if (!value.alreadyRecorded && (value.sequence !== 1 || !object(value.record)))
      return { kind: 'unknown' as const };
    // Even an idempotent response must not contain a contradictory event.
    if (value.record !== undefined) {
      const record = value.record;
      if (
        !object(record) ||
        record.taskId !== pending.taskId ||
        record.id !== pending.id ||
        record.sequence !== 1 ||
        record.previousDigest !== null ||
        !object(record.event) ||
        record.event.kind !== 'report' ||
        JSON.stringify(stable(record.event.report)) !== JSON.stringify(stable(pending.input))
      )
        return { kind: 'unknown' as const };
    }
    return { kind: 'confirmed' as const, sequence: value.sequence };
  } catch {
    return { kind: 'unknown' as const };
  }
}

export type PendingFeedbackUpdate = {
  taskId: string;
  id: string;
  input: Extract<FeedbackEvent['event'], { kind: 'update' }>['update'];
};

/** Check the identity acknowledged by an update response. A successful HTTP
 * status alone is not confirmation. Embedded in the browser; keep helpers local. */
export function feedbackUpdateAcknowledgement(value: unknown, pending: PendingFeedbackUpdate) {
  const object = (data: unknown): data is Record<string, unknown> =>
    data !== null && typeof data === 'object' && !Array.isArray(data);
  const stable = (data: unknown): unknown =>
    Array.isArray(data)
      ? data.map(stable)
      : object(data)
        ? Object.fromEntries(
            Object.keys(data)
              .sort()
              .map((key) => [key, stable(data[key])]),
          )
        : data;
  try {
    if (
      !object(pending) ||
      typeof pending.taskId !== 'string' ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(pending.taskId) ||
      typeof pending.id !== 'string' ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(pending.id) ||
      !object(pending.input) ||
      !Number.isInteger(pending.input.expectedSequence) ||
      pending.input.expectedSequence < 1 ||
      pending.input.expectedSequence >= 256 ||
      !object(value) ||
      value.taskId !== pending.taskId ||
      value.id !== pending.id ||
      value.sequence !== pending.input.expectedSequence + 1
    )
      return { kind: 'unknown' as const };
    // A fresh write includes its event; an idempotent acknowledgement may omit
    // it. If present, it must not contradict the acknowledged update.
    if (value.record !== undefined) {
      const record = value.record;
      if (
        !object(record) ||
        record.taskId !== pending.taskId ||
        record.id !== pending.id ||
        record.sequence !== value.sequence ||
        !object(record.event) ||
        record.event.kind !== 'update' ||
        JSON.stringify(stable(record.event.update)) !== JSON.stringify(stable(pending.input))
      )
        return { kind: 'unknown' as const };
    }
    return { kind: 'confirmed' as const, sequence: value.sequence as number };
  } catch {
    return { kind: 'unknown' as const };
  }
}

/** Classify a read-only recovery against the complete, server-checked history.
 * This does not verify hashes in the browser, authorize replay, or replace the
 * pending sequence. "not-observed" cannot exclude a request still in flight.
 * Embedded in the browser; keep helpers local. */
export function feedbackUpdateRecovery(value: unknown, pending: PendingFeedbackUpdate) {
  const object = (data: unknown): data is Record<string, unknown> =>
    data !== null && typeof data === 'object' && !Array.isArray(data);
  const stable = (data: unknown): unknown =>
    Array.isArray(data)
      ? data.map(stable)
      : object(data)
        ? Object.fromEntries(
            Object.keys(data)
              .sort()
              .map((key) => [key, stable(data[key])]),
          )
        : data;
  const same = (a: unknown, b: unknown) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));
  try {
    if (
      !object(pending) ||
      typeof pending.taskId !== 'string' ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(pending.taskId) ||
      typeof pending.id !== 'string' ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(pending.id) ||
      !object(pending.input) ||
      !Number.isInteger(pending.input.expectedSequence) ||
      pending.input.expectedSequence < 1 ||
      pending.input.expectedSequence >= 256 ||
      !object(value) ||
      value.taskId !== pending.taskId ||
      value.id !== pending.id ||
      value.integrity !== 'consistent' ||
      !object(value.report) ||
      value.report.id !== pending.id ||
      !Array.isArray(value.events) ||
      !value.events.length ||
      value.events.length > 256 ||
      !object(value.latest)
    )
      return { kind: 'unknown' as const };
    const events = value.events;
    for (let index = 0; index < events.length; index++) {
      const event: unknown = events[index];
      if (
        !object(event) ||
        event.taskId !== pending.taskId ||
        event.id !== pending.id ||
        event.sequence !== index + 1 ||
        !object(event.event)
      )
        return { kind: 'unknown' as const };
      if (index === 0) {
        if (
          event.previousDigest !== null ||
          event.event.kind !== 'report' ||
          !same(event.event.report, value.report)
        )
          return { kind: 'unknown' as const };
      } else if (
        typeof event.previousDigest !== 'string' ||
        !/^[a-f0-9]{64}$/.test(event.previousDigest) ||
        event.event.kind !== 'update' ||
        !object(event.event.update) ||
        event.event.update.expectedSequence !== index
      )
        return { kind: 'unknown' as const };
    }
    const latest = events.at(-1) as Record<string, unknown>;
    const latestEvent = latest.event as Record<string, unknown>;
    if (
      !same(value.latest, latest) ||
      value.recordedState !==
        (latestEvent.kind === 'report'
          ? 'open'
          : (latestEvent.update as Record<string, unknown>).state)
    )
      return { kind: 'unknown' as const };
    const sequence = events.length;
    if (sequence < pending.input.expectedSequence) return { kind: 'unknown' as const };
    if (sequence === pending.input.expectedSequence)
      return { kind: 'not-observed' as const, sequence };
    const following = events[pending.input.expectedSequence] as { event: { update: unknown } };
    return same(following.event.update, pending.input)
      ? {
          kind: 'recorded' as const,
          sequence: pending.input.expectedSequence + 1,
          latestSequence: sequence,
        }
      : { kind: 'conflict' as const, sequence };
  } catch {
    return { kind: 'unknown' as const };
  }
}
