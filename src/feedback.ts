import { realpath } from 'node:fs/promises';
import {
  boundedPath,
  canonical,
  makePrivateDir,
  readBounded,
  sha256,
  withLock,
  writeNew,
} from './files.js';
import {
  feedbackFile,
  feedbackIndex,
  feedbackStore,
  readFeedback,
  validateFeedbackEvent,
  MAX_FEEDBACK_BYTES,
  MAX_FEEDBACK_EVENTS,
  MAX_FEEDBACK_HISTORY_BYTES,
} from './feedback-store.js';
import { evidenceStore, validateEvidenceRecord } from './evidence-store.js';
import { listEvidence } from './evidence.js';
import { readTask } from './task.js';
import { definitionDigest, fingerprintSources, openWorkspace } from './workspace.js';
import { reconcile } from './verify.js';
import { codeReviewOrigin } from './code-review.js';
import {
  feedbackInputSchema,
  codeReviewSaveSchema,
  feedbackUpdateInputSchema,
  feedbackReferenceKey,
  evidenceSchema,
  receiptSchema,
  unique,
  type FeedbackEvent,
  type FeedbackReference,
} from './schema.js';
import { errorResult } from './output.js';

const note =
  'Feedback and resolution are local recorded assertions, not acceptance or authority. No commands are replayed and no agent is dispatched. Inspect the original task, current sources and native consumer evidence before continuing.';
async function capture(root: string, taskId: string) {
  const workspace = await openWorkspace(root);
  const { task, taskDigest } = await readTask(workspace, taskId);
  return {
    task,
    inputs: {
      definitionDigest: definitionDigest(workspace, task),
      taskDigest,
      sources: (await fingerprintSources(workspace, task)).map(({ id, digest }) => ({
        id,
        digest,
      })),
    },
  };
}
async function referenceBytes(root: string, taskId: string, reference: FeedbackReference) {
  const path =
    reference.kind === 'receipt'
      ? reference.path
      : `${evidenceStore(taskId)}/${reference.id}/record.json`;
  const bytes = await readBounded(await boundedPath(root, path));
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new Error('Invalid referenced JSON; inspect the selected record locally');
  }
  let claim: string | null = null;
  if (reference.kind === 'receipt') claim = receiptSchema.parse(value).claim;
  else validateEvidenceRecord(evidenceSchema.parse(value), taskId, reference.id);
  const digest = sha256(bytes);
  if (reference.sha256 !== undefined && reference.sha256 !== digest)
    throw new Error(
      'Referenced record changed since inspection; inspect it again before saving feedback',
    );
  return { path, digest, claim };
}
async function inspectReference(root: string, taskId: string, reference: FeedbackReference) {
  const selected = await referenceBytes(root, taskId, reference);
  if (reference.kind === 'receipt') {
    const verdict = await reconcile(
      await openWorkspace(root),
      taskId,
      selected.path,
      selected.claim!,
    );
    return {
      ...selected,
      supportsResolution: verdict.decision === 'supported' && verdict.applicability === 'current',
      reason: `Receipt: ${verdict.decision}; applicability: ${verdict.applicability}. Semantic relevance still requires review.`,
    };
  }
  const entry = (await listEvidence(root, taskId, reference.id)).records[0];
  return {
    ...selected,
    supportsResolution:
      entry?.integrity === 'intact' &&
      entry.localBinding === 'matches' &&
      entry.record?.observation.outcome === 'pass',
    reason: `Observer assertion: ${entry?.record?.observation.outcome ?? 'unavailable'}; integrity: ${entry?.integrity ?? 'unknown'}; local binding: ${entry?.localBinding ?? 'unknown'}. Remote state and semantic relevance are not verified.`,
  };
}
async function bindReferences(
  root: string,
  taskId: string,
  references: FeedbackReference[],
  resolving: boolean,
) {
  unique(references.map(feedbackReferenceKey), 'feedback references');
  if (resolving && !references.length)
    throw new Error('Recorded resolution requires verification references');
  const links: FeedbackEvent['links'] = [];
  for (const reference of references) {
    if (resolving) {
      const inspected = await inspectReference(root, taskId, reference);
      if (!inspected.supportsResolution)
        throw new Error(
          `Resolution reference is not a current passing record: ${inspected.reason}`,
        );
      links.push({ reference, sha256: inspected.digest });
    } else
      links.push({ reference, sha256: (await referenceBytes(root, taskId, reference)).digest });
  }
  return links;
}
async function publish(root: string, record: FeedbackEvent, previousBytes = 0) {
  validateFeedbackEvent(record, record.taskId, record.id, record.sequence);
  const bytes = Buffer.from(JSON.stringify(record, null, 2) + '\n');
  if (
    bytes.length > MAX_FEEDBACK_BYTES ||
    previousBytes + bytes.length > MAX_FEEDBACK_HISTORY_BYTES
  )
    throw new Error(
      'Feedback exceeds the 64 KiB event or 4 MiB history limit; keep a focused report and reference existing artifacts',
    );
  const directory = feedbackStore(record.taskId, record.id);
  await makePrivateDir(root, directory);
  const path = `${directory}/${feedbackFile(record.sequence)}`;
  await writeNew(await boundedPath(root, path, true), bytes);
  return {
    taskId: record.taskId,
    id: record.id,
    path,
    sequence: record.sequence,
    alreadyRecorded: false,
    record,
    note,
  };
}
export async function addFeedback(
  root: string,
  taskId: string,
  value: unknown,
  guard?: { expectedTaskDigest: string; expectedConfigDigest: string },
) {
  if (
    guard &&
    ![guard.expectedTaskDigest, guard.expectedConfigDigest].every((value) =>
      /^[a-f0-9]{64}$/.test(value),
    )
  )
    throw new Error('Invalid reviewed feedback binding');
  root = await realpath(root);
  const input = feedbackInputSchema.parse(value);
  const location = feedbackStore(taskId, input.id);
  if (Date.parse(input.reportedAt) > Date.now())
    throw new Error('Feedback report is in the future');
  return withLock(root, async () => {
    let exists = false;
    try {
      await boundedPath(root, location);
      exists = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (exists) {
      const saved = await readFeedback(root, taskId, input.id);
      if (canonical(saved.report) !== canonical(input))
        throw new Error(
          'Feedback ID already exists with different report content; preserve it and choose a new ID or append an update',
        );
      if (guard && saved.events[0]?.capturedInputs.taskDigest !== guard.expectedTaskDigest)
        throw new Error('The original feedback was captured against a different reviewed task');
      return {
        taskId,
        id: input.id,
        sequence: saved.latest.sequence,
        alreadyRecorded: true,
        path: `${location}/${feedbackFile(1)}`,
        note,
      };
    }
    const captured = await capture(root, taskId);
    const checkReviewedBinding = async () => {
      if (!guard) return;
      const workspace = await openWorkspace(root);
      if (
        captured.inputs.taskDigest !== guard.expectedTaskDigest ||
        sha256(canonical(workspace.config)) !== guard.expectedConfigDigest
      )
        throw new Error('Task or workspace configuration changed since feedback preview');
    };
    await checkReviewedBinding();
    if (
      input.scenario &&
      !captured.task.scenarios?.some((s) => s.id === input.scenario) &&
      (input.observedTaskDigest === null || input.observedTaskDigest === captured.inputs.taskDigest)
    )
      throw new Error(
        'Unknown feedback scenario in the current task; for a delayed report retain its actual earlier task digest',
      );
    const links = await bindReferences(root, taskId, input.references, false);
    const checkCodeReview = async () => {
      if (
        input.codeReview &&
        canonical(await codeReviewOrigin(root, taskId, input.codeReview.selection)) !==
          canonical(input.codeReview)
      )
        throw new Error('Code review source differs from the selected archived file');
    };
    await checkCodeReview();
    if (canonical(captured.inputs) !== canonical((await capture(root, taskId)).inputs))
      throw new Error('Inputs changed during feedback capture; inspect and retry');
    for (const link of links)
      if ((await referenceBytes(root, taskId, link.reference)).digest !== link.sha256)
        throw new Error('Referenced record changed during feedback capture; inspect and retry');
    await checkCodeReview();
    await checkReviewedBinding();
    return publish(root, {
      version: 1,
      taskId,
      id: input.id,
      sequence: 1,
      createdAt: new Date().toISOString(),
      trust: 'local-feedback-not-attested',
      previousDigest: null,
      capturedInputs: captured.inputs,
      event: { kind: 'report', report: input },
      links,
    });
  });
}
/** A focused code review is ordinary task feedback, with its exact archived
 * origin retained. Recovery checks the original save before reading newer output. */
export async function addCodeReviewFeedback(root: string, taskId: string, value: unknown) {
  const input = codeReviewSaveSchema.parse(value);
  let saved;
  try {
    saved = await readFeedback(root, taskId, input.id);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (saved) {
    const report = saved.report;
    if (
      !report.codeReview ||
      canonical(report.codeReview.selection) !== canonical(input.selection) ||
      report.observedTaskDigest !== input.observedTaskDigest ||
      report.reportedAt !== input.reportedAt ||
      report.reporter !== input.reporter ||
      report.actual !== input.actual ||
      report.expected !== input.expected
    )
      throw new Error(
        'Code review ID already exists with different content; inspect the original save',
      );
    return addFeedback(root, taskId, report);
  }
  const origin = await codeReviewOrigin(root, taskId, input.selection);
  return addFeedback(root, taskId, {
    id: input.id,
    title: Array.from(input.actual.trim().split('\n')[0]!).slice(0, 120).join(''),
    reportedAt: input.reportedAt,
    reporter: input.reporter,
    observedTaskDigest: input.observedTaskDigest,
    target: {
      identity: `Recorded AI file change: ${origin.path}`,
      revision: input.selection.outputDigest,
      environment: 'Archived host output; current working-tree state is not inferred',
    },
    expected: input.expected,
    actual: input.actual,
    steps: [
      `Inspect operation ${input.selection.operation}, file-change item ${input.selection.itemId}, entry ${input.selection.changeIndex}`,
    ],
    codeReview: origin,
    references: [],
  });
}
export async function updateFeedback(root: string, taskId: string, id: string, value: unknown) {
  root = await realpath(root);
  const input = feedbackUpdateInputSchema.parse(value);
  feedbackStore(taskId, id);
  return withLock(root, async () => {
    const saved = await readFeedback(root, taskId, id);
    if (saved.latest.sequence !== input.expectedSequence) {
      if (
        saved.latest.sequence === input.expectedSequence + 1 &&
        saved.latest.event.kind === 'update' &&
        canonical(saved.latest.event.update) === canonical(input)
      )
        return {
          taskId,
          id,
          sequence: saved.latest.sequence,
          alreadyRecorded: true,
          path: `${feedbackStore(taskId, id)}/${feedbackFile(saved.latest.sequence)}`,
          note,
        };
      throw new Error(
        'Feedback changed since the selected sequence; read the current history before updating',
      );
    }
    if (saved.latest.sequence >= MAX_FEEDBACK_EVENTS)
      throw new Error(
        'Feedback reached its 256-event limit; retain this history and use a linked follow-up report',
      );
    const captured = await capture(root, taskId);
    const links = await bindReferences(root, taskId, input.references, input.state === 'resolved');
    if (canonical(captured.inputs) !== canonical((await capture(root, taskId)).inputs))
      throw new Error('Inputs changed during feedback update; inspect and retry');
    for (const link of links)
      if ((await referenceBytes(root, taskId, link.reference)).digest !== link.sha256)
        throw new Error('Referenced record changed during feedback update; inspect and retry');
    if ((await readFeedback(root, taskId, id)).digest !== saved.digest)
      throw new Error('Feedback history changed during update; external edits were preserved');
    const createdAt = new Date().toISOString();
    if (Date.parse(createdAt) < Date.parse(saved.latest.createdAt))
      throw new Error('Clock precedes the latest feedback event');
    return publish(
      root,
      {
        version: 1,
        taskId,
        id,
        sequence: saved.latest.sequence + 1,
        createdAt,
        trust: 'local-feedback-not-attested',
        previousDigest: saved.digest,
        capturedInputs: captured.inputs,
        event: { kind: 'update', update: input },
        links,
      },
      saved.bytes,
    );
  });
}
/** A point-in-time absence check for the complete record and repair ownership.
 * Missing event files, corrupt directories and competing writers are not absence. */
export async function feedbackNotRecorded(
  root: string,
  taskId: string,
  id: string,
): Promise<boolean> {
  try {
    root = await realpath(root);
    const report = feedbackStore(taskId, id);
    return await withLock(root, async () => {
      for (const path of [report, `.clinx/feedback-repair-claims/${taskId}/${id}.json`]) {
        try {
          await boundedPath(root, path);
          return false;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false;
        }
      }
      return true;
    });
  } catch {
    return false;
  }
}
export async function listFeedback(root: string, taskId: string, id?: string) {
  root = await realpath(root);
  if (id === undefined) return { taskId, ...(await feedbackIndex(root, taskId)), note };
  const saved = await readFeedback(root, taskId, id);
  let localBinding: 'matches' | 'changed' | 'unknown' = 'unknown';
  const issues: string[] = [];
  try {
    const current = await capture(root, taskId);
    localBinding =
      canonical(current.inputs) === canonical(saved.latest.capturedInputs) ? 'matches' : 'changed';
  } catch (error) {
    issues.push(errorResult(error, 'feedback list').error);
  }
  const references = [];
  for (const link of saved.latest.links) {
    try {
      const current = await referenceBytes(root, taskId, link.reference);
      if (current.digest !== link.sha256)
        throw new Error('Referenced metadata changed since feedback capture');
      try {
        const inspection = await inspectReference(root, taskId, link.reference);
        references.push({
          reference: link.reference,
          integrity: 'matches' as const,
          ...inspection,
        });
      } catch (error) {
        references.push({
          reference: link.reference,
          integrity: 'matches' as const,
          supportsResolution: false,
          reason: errorResult(error, 'feedback list').error,
        });
      }
    } catch (error) {
      references.push({
        reference: link.reference,
        integrity: 'invalid' as const,
        supportsResolution: false,
        reason: errorResult(error, 'feedback list').error,
      });
    }
  }
  const { bytes: _bytes, digest: _digest, ...history } = saved;
  return {
    ...history,
    latestEventSha256: saved.digest,
    localBinding,
    reportBasis:
      saved.report.observedTaskDigest === null
        ? 'not-specified'
        : saved.report.observedTaskDigest === saved.events[0]!.capturedInputs.taskDigest
          ? 'matches-capture'
          : 'different-from-capture',
    references,
    issues,
    reviewRequired:
      localBinding !== 'matches' ||
      references.some((r) => !r.supportsResolution) ||
      !['resolved', 'dismissed'].includes(saved.recordedState),
    note: `${note} Only the latest event's references are inspected. A consistent history is not an attestation or proof of complete history against deletion.`,
  };
}
