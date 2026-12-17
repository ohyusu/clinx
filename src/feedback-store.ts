import { opendir } from 'node:fs/promises';
import { boundedPath, canonical, readBounded, sha256 } from './files.js';
import {
  feedbackEventSchema,
  feedbackReferenceKey,
  unique,
  type FeedbackEvent,
  type FeedbackIndex,
} from './schema.js';

export const MAX_FEEDBACK_BYTES = 64 * 1024;
export const MAX_FEEDBACK_HISTORY_BYTES = 4 * 1024 * 1024;
export const MAX_FEEDBACK_EVENTS = 256;
export function feedbackStore(taskId: string, id?: string) {
  feedbackEventSchema.shape.taskId.parse(taskId);
  if (id !== undefined) feedbackEventSchema.shape.id.parse(id);
  return `.clinx/feedback/${taskId}${id === undefined ? '' : '/' + id}`;
}
export function feedbackFile(sequence: number) {
  feedbackEventSchema.shape.sequence.parse(sequence);
  return `${String(sequence).padStart(8, '0')}.json`;
}
export function validateFeedbackEvent(
  value: unknown,
  taskId: string,
  id: string,
  sequence: number,
) {
  const record = feedbackEventSchema.parse(value);
  if (record.taskId !== taskId || record.id !== id || record.sequence !== sequence)
    throw new Error('Feedback identity mismatch');
  if (sequence === 1) {
    if (
      record.event.kind !== 'report' ||
      record.previousDigest !== null ||
      record.event.report.id !== id
    )
      throw new Error('Invalid initial feedback event');
    if (Date.parse(record.event.report.reportedAt) > Date.parse(record.createdAt))
      throw new Error('Feedback report postdates capture');
  } else if (
    record.event.kind !== 'update' ||
    record.event.update.expectedSequence !== sequence - 1 ||
    !record.previousDigest
  )
    throw new Error('Invalid feedback update sequence');
  const input = record.event.kind === 'report' ? record.event.report : record.event.update;
  unique(input.references.map(feedbackReferenceKey), 'feedback references');
  unique(
    record.capturedInputs.sources.map((source) => source.id),
    'feedback source IDs',
  );
  if (canonical(input.references) !== canonical(record.links.map((link) => link.reference)))
    throw new Error('Feedback reference binding mismatch');
  if (
    record.links.some(
      (link) => link.reference.sha256 !== undefined && link.reference.sha256 !== link.sha256,
    )
  )
    throw new Error('Feedback inspected reference digest does not match captured bytes');
  if (record.event.kind === 'update') {
    const update = record.event.update;
    if (update.state === 'resolved' && update.references.length === 0)
      throw new Error('Recorded resolution requires verification references');
    if (!['resolved', 'dismissed'].includes(update.state) && update.next === null)
      throw new Error('Active feedback requires a concrete next action');
  }
  return record;
}
async function readEvent(
  root: string,
  taskId: string,
  id: string,
  sequence: number,
  limit = MAX_FEEDBACK_BYTES,
) {
  const path = `${feedbackStore(taskId, id)}/${feedbackFile(sequence)}`;
  const bytes = await readBounded(await boundedPath(root, path), limit);
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new Error('Invalid feedback JSON; inspect the saved event locally');
  }
  return {
    record: validateFeedbackEvent(value, taskId, id, sequence),
    digest: sha256(bytes),
    bytes: bytes.length,
    path,
  };
}
async function eventNumbers(root: string, taskId: string, id: string) {
  const numbers: number[] = [];
  const directory = await opendir(await boundedPath(root, feedbackStore(taskId, id)));
  for await (const entry of directory) {
    if (numbers.length === MAX_FEEDBACK_EVENTS)
      throw new Error('Feedback history exceeds 256 events');
    if (!/^\d{8}\.json$/.test(entry.name))
      throw new Error(
        `Unexpected feedback file: ${entry.name}; inspect interrupted or external writes`,
      );
    numbers.push(Number(entry.name.slice(0, 8)));
  }
  numbers.sort((a, b) => a - b);
  if (!numbers.length) throw new Error('Feedback directory contains no completed report');
  for (const [index, sequence] of numbers.entries())
    if (sequence !== index + 1)
      throw new Error('Feedback history is incomplete; missing event sequence');
  return numbers;
}
export async function readFeedback(root: string, taskId: string, id: string) {
  const numbers = await eventNumbers(root, taskId, id);
  const events: FeedbackEvent[] = [];
  let previous: string | null = null;
  let bytes = 0;
  let time = 0;
  for (const sequence of numbers) {
    const event = await readEvent(
      root,
      taskId,
      id,
      sequence,
      Math.min(MAX_FEEDBACK_BYTES, MAX_FEEDBACK_HISTORY_BYTES - bytes),
    );
    if (event.record.previousDigest !== previous)
      throw new Error('Feedback history digest mismatch');
    if (Date.parse(event.record.createdAt) < time)
      throw new Error('Feedback event time moved backwards');
    time = Date.parse(event.record.createdAt);
    events.push(event.record);
    bytes += event.bytes;
    previous = event.digest;
  }
  // A concurrent append is not part of this read; writers use the workspace lock.
  const first = events[0]!;
  if (first.event.kind !== 'report') throw new Error('Missing feedback report');
  const latest = events.at(-1)!;
  return {
    taskId,
    id,
    report: first.event.report,
    events,
    latest,
    bytes,
    digest: previous!,
    recordedState: latest.event.kind === 'report' ? ('open' as const) : latest.event.update.state,
    integrity: 'consistent' as const,
  };
}

// Bounded navigation only. A displayed state never asserts verified resolution.
export async function feedbackIndex(root: string, taskId: string): Promise<FeedbackIndex> {
  const location = feedbackStore(taskId);
  const index: FeedbackIndex = {
    records: [],
    issues: [],
    truncated: false,
    integrity: 'not-checked',
    instruction:
      'Recorded feedback states only. Inspect feedback list with --record before reuse; history, references and current binding are not checked here. A recorded resolution is not a claim verdict.',
  };
  let remaining = 256 * 1024;
  let count = 0;
  try {
    const directory = await opendir(await boundedPath(root, location));
    for await (const entry of directory) {
      if (count++ === 64 || remaining <= 0) {
        index.truncated = true;
        break;
      }
      const path = `${location}/${entry.name}`;
      try {
        feedbackStore(taskId, entry.name);
        const numbers = await eventNumbers(root, taskId, entry.name);
        const first = await readEvent(
          root,
          taskId,
          entry.name,
          1,
          Math.min(MAX_FEEDBACK_BYTES, remaining),
        );
        remaining -= first.bytes;
        const latest =
          numbers.length === 1
            ? first
            : await readEvent(
                root,
                taskId,
                entry.name,
                numbers.at(-1)!,
                Math.min(MAX_FEEDBACK_BYTES, remaining),
              );
        if (numbers.length > 1) remaining -= latest.bytes;
        if (first.record.event.kind !== 'report') throw new Error('Missing feedback report');
        index.records.push({
          id: entry.name,
          path: latest.path,
          sequence: latest.record.sequence,
          selection: { sequence: latest.record.sequence, digest: latest.digest },
          report: first.record.event.report,
          latest: latest.record,
          recordedState:
            latest.record.event.kind === 'report' ? 'open' : latest.record.event.update.state,
        });
      } catch (error) {
        index.issues.push({ path, error: String(error) });
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      index.issues.push({ path: location, error: String(error) });
  }
  index.records.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return index;
}
