import { opendir, realpath } from 'node:fs/promises';
import {
  boundedPath,
  canonical,
  makePrivateDir,
  readBounded,
  sha256,
  withLock,
  writeNew,
} from './files.js';
import { evidenceIndex, evidenceStore } from './evidence-store.js';
import { feedbackIndex, readFeedback } from './feedback-store.js';
import { listFeedback } from './feedback.js';
import { inspectObservation } from './review-observations.js';
import { inspectReceiptArtifacts } from './review-receipts.js';
import { reviewScenarios } from './review-scenarios.js';
import { readTask } from './task.js';
import { definitionDigest, fingerprintSources, openWorkspace } from './workspace.js';
import { reconcile } from './verify.js';
import {
  evidenceSchema,
  scenarioSchema,
  scenarioReviewInputSchema,
  scenarioReviewReceiptSchema,
  scenarioReviewRecordSchema,
  scenarioReviewSnapshotSchema,
  unique,
  type ScenarioReviewInput,
  type ScenarioReviewRecord,
  type ScenarioReviewSnapshot,
} from './schema.js';

const MAX_RECORDS = 256;
const MAX_RECORD_BYTES = 256 * 1024;
const MAX_HISTORY_BYTES = 4 * 1024 * 1024;
const MAX_OBSERVATION_BYTES = 128 * 1024 * 1024;
type ReviewEntry = { record: ScenarioReviewRecord; sha256: string };
type Selection = { receipt?: ScenarioReviewInput['receipt'] };
const message = (error: unknown) => String(error).slice(0, 2048);

function store(taskId: string, scenario: string) {
  scenarioReviewRecordSchema.shape.taskId.parse(taskId);
  scenarioSchema.shape.id.parse(scenario);
  return `.clinx/scenario-reviews/${taskId}/${scenario}`;
}

function validateSelection(input: ScenarioReviewInput, snapshot: ScenarioReviewSnapshot) {
  unique(
    input.observations.map((entry) => entry.id),
    'review observation IDs',
  );
  unique(
    input.acknowledgedFailures.map((entry) => entry.id),
    'review failure IDs',
  );
  if (input.scenario !== snapshot.scenario.id)
    throw new Error('Review scenario does not match its captured scope');
  if (canonical(input.receipt ?? null) !== canonical(snapshot.receipt?.selection ?? null))
    throw new Error('Review receipt does not match the captured selection');
  for (const reference of [...input.observations, ...input.acknowledgedFailures]) {
    const record = snapshot.observations.find((entry) => entry.id === reference.id);
    if (!record || record.sha256 !== reference.sha256)
      throw new Error('Review observation changed or is outside this scenario');
  }
  for (const reference of input.acknowledgedFailures)
    if (snapshot.observations.find((entry) => entry.id === reference.id)?.outcome !== 'fail')
      throw new Error('Only recorded failures may be acknowledged as historical failures');
  if (input.decision !== 'accepted') return;
  if (snapshot.acceptedBlockers.length)
    throw new Error(`Scenario review cannot be accepted: ${snapshot.acceptedBlockers.join('; ')}`);
  if (
    !input.observations.length ||
    !input.observations.every((reference) => {
      const record = snapshot.observations.find((entry) => entry.id === reference.id);
      return (
        record?.outcome === 'pass' &&
        record.integrity === 'intact' &&
        record.localBinding === 'matches' &&
        record.targetMatches
      );
    })
  )
    throw new Error(
      'Acceptance requires explicitly selected current passing scenario observations with matching target values',
    );
  const failures = snapshot.observations.filter((entry) => entry.outcome === 'fail');
  if (
    failures.length !== input.acknowledgedFailures.length ||
    failures.some(
      (failure) =>
        !input.acknowledgedFailures.some(
          (entry) => entry.id === failure.id && entry.sha256 === failure.sha256,
        ),
    )
  )
    throw new Error('Acknowledge every recorded scenario failure and explain the review decision');
}

async function readHistory(root: string, taskId: string, scenario: string) {
  const location = store(taskId, scenario);
  const issues: string[] = [];
  const names: string[] = [];
  let truncated = false;
  try {
    const directory = await opendir(await boundedPath(root, location));
    for await (const entry of directory) {
      if (names.length === MAX_RECORDS) {
        truncated = true;
        issues.push('Scenario review history exceeds 256 records');
        break;
      }
      names.push(entry.name);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') issues.push(message(error));
  }
  const records: ReviewEntry[] = [];
  let bytesRead = 0;
  for (const name of names.sort()) {
    try {
      const match = /^(\d{6})-([a-f0-9-]{36})\.json$/.exec(name);
      if (!match)
        throw new Error('Unexpected scenario review file; inspect interrupted or external writes');
      if (bytesRead >= MAX_HISTORY_BYTES) {
        truncated = true;
        throw new Error('Scenario review history exceeds its 4 MiB read budget');
      }
      const bytes = await readBounded(
        await boundedPath(root, `${location}/${name}`),
        Math.min(MAX_RECORD_BYTES, MAX_HISTORY_BYTES - bytesRead),
      );
      bytesRead += bytes.length;
      let value: unknown;
      try {
        value = JSON.parse(bytes.toString('utf8'));
      } catch {
        throw new Error('Invalid scenario review JSON');
      }
      const record = scenarioReviewRecordSchema.parse(value);
      const previous = records.at(-1);
      if (
        record.taskId !== taskId ||
        record.scenario !== scenario ||
        record.id !== match[2] ||
        record.sequence !== Number(match[1]) ||
        record.id !== record.input.id ||
        record.scenario !== record.input.scenario ||
        record.snapshot.taskId !== taskId ||
        record.sequence !== records.length + 1 ||
        records.some((entry) => entry.record.id === record.id) ||
        record.previousDigest !== (previous?.sha256 ?? null) ||
        canonical(record.input.expectedHead) !==
          canonical(previous ? { id: previous.record.id, digest: previous.sha256 } : null) ||
        record.input.expectedBasisDigest !== sha256(canonical(record.snapshot))
      )
        throw new Error('Scenario review identity, scope or history binding mismatch');
      if (previous && Date.parse(record.createdAt) < Date.parse(previous.record.createdAt))
        throw new Error('Scenario review time moved backwards');
      validateSelection(record.input, record.snapshot);
      records.push({ record, sha256: sha256(bytes) });
    } catch (error) {
      issues.push(`${name}: ${message(error)}`);
    }
  }
  // A damaged later entry must never expose an earlier accepted entry as current.
  const latest = issues.length || truncated ? null : (records.at(-1) ?? null);
  return { records, latest, issues, truncated, bytes: bytesRead };
}

async function capture(root: string, taskId: string, scenarioId: string, options: Selection) {
  const state = await reviewScenarios(root, taskId);
  const scenario = state.task.scenarios?.find((item) => item.id === scenarioId);
  if (!scenario) throw new Error('Selected scenario is not declared by the current task');
  const workspace = await openWorkspace(root);
  const issues: string[] = [];
  const inputs: ScenarioReviewSnapshot['inputs'] = {
    configDigest: state.configDigest,
    contractDigest: state.contractDigest,
    taskDigest: null,
    definitionDigest: null,
    sources: null,
  };
  try {
    const saved = await readTask(workspace, taskId);
    if (canonical(saved.task) !== canonical(state.task))
      throw new Error('Task changed during review capture');
    inputs.taskDigest = saved.taskDigest;
    inputs.definitionDigest = definitionDigest(workspace, saved.task);
    inputs.sources = (await fingerprintSources(workspace, saved.task)).map(({ id, digest }) => ({
      id,
      digest,
    }));
  } catch (error) {
    issues.push(`Current inputs unavailable: ${message(error)}`);
  }
  const [evidence, feedback] = await Promise.all([
    evidenceIndex(root, taskId),
    feedbackIndex(root, taskId),
  ]);
  const inventory = {
    evidenceDigest: sha256(canonical(evidence)),
    feedbackDigest: sha256(canonical(feedback)),
    evidenceComplete: !evidence.truncated && !evidence.issues.length,
    feedbackComplete: !feedback.truncated && !feedback.issues.length,
  };
  if (!inventory.evidenceComplete) issues.push('Observation inventory is incomplete or unreadable');
  if (!inventory.feedbackComplete) issues.push('Feedback inventory is incomplete or unreadable');
  const observations: ScenarioReviewSnapshot['observations'] = [];
  let observationBytes = 0;
  for (const indexed of evidence.records.filter(
    (entry) => entry.observation.scenario === scenarioId,
  )) {
    const entry: ScenarioReviewSnapshot['observations'][number] = {
      id: indexed.id,
      sha256: indexed.recordSha256,
      outcome: indexed.observation.outcome,
      integrity: 'not-checked',
      localBinding: 'unknown',
      targetMatches: false,
      issues: [],
    };
    try {
      const metadata = await readBounded(
        await boundedPath(root, `${evidenceStore(taskId)}/${indexed.id}/record.json`),
        64 * 1024,
      );
      if (sha256(metadata) !== indexed.recordSha256)
        throw new Error('Observation changed during review capture');
      let raw: unknown;
      try {
        raw = JSON.parse(metadata.toString('utf8'));
      } catch {
        throw new Error('Invalid observation JSON');
      }
      const stored = evidenceSchema.parse(raw);
      observationBytes += stored.artifacts.reduce((sum, item) => sum + item.bytes, 0);
      if (observationBytes > MAX_OBSERVATION_BYTES)
        throw new Error('Scenario observations exceed the 128 MiB inspection budget');
      const inspected = await inspectObservation(root, taskId, indexed.id);
      const observation = inspected.records[0];
      if (
        !observation?.record ||
        observation.recordSha256 !== indexed.recordSha256 ||
        observation.record.observation.scenario !== scenarioId
      )
        throw new Error('Observation changed or lost its scenario identity during inspection');
      entry.integrity = observation.integrity;
      entry.localBinding = observation.localBinding;
      entry.targetMatches = Boolean(
        scenario.target &&
        (['identity', 'revision', 'environment', 'dataIdentity'] as const).every(
          (field) => scenario.target![field] === observation.record!.observation.target[field],
        ),
      );
      if (entry.integrity !== 'intact' || entry.localBinding === 'unknown')
        entry.issues.push(...observation.reasons.map((reason) => reason.slice(0, 2048)));
    } catch (error) {
      entry.issues.push(message(error));
    }
    if (entry.integrity !== 'intact' || entry.localBinding === 'unknown')
      issues.push(`Observation ${entry.id} could not be completely inspected`);
    observations.push(entry);
  }
  const inspectedFeedback: ScenarioReviewSnapshot['feedback'] = [];
  for (const indexed of feedback.records.filter(
    (entry) => !entry.report.scenario || entry.report.scenario === scenarioId,
  )) {
    const entry: ScenarioReviewSnapshot['feedback'][number] = {
      id: indexed.id,
      sequence: indexed.sequence,
      sha256: null,
      state: indexed.recordedState,
      issues: [],
    };
    try {
      const saved = await readFeedback(root, taskId, indexed.id);
      if (
        canonical(saved.report) !== canonical(indexed.report) ||
        canonical(saved.latest) !== canonical(indexed.latest)
      )
        throw new Error('Feedback changed during review capture');
      const inspected = await listFeedback(root, taskId, indexed.id);
      if (!('events' in inspected) || canonical(inspected.events) !== canonical(saved.events))
        throw new Error('Feedback history changed during review capture');
      entry.sha256 = saved.digest;
      entry.issues.push(...inspected.issues.map((issue) => issue.slice(0, 2048)));
      if (inspected.references.some((reference) => reference.integrity !== 'matches'))
        entry.issues.push('Feedback references are missing or changed');
    } catch (error) {
      entry.issues.push(message(error));
    }
    if (entry.issues.length) issues.push(`Feedback ${entry.id} could not be completely inspected`);
    inspectedFeedback.push(entry);
  }
  let receipt: ScenarioReviewSnapshot['receipt'] = null;
  if (options.receipt) {
    const selection = scenarioReviewReceiptSchema.parse(options.receipt);
    receipt = { selection, integrity: 'invalid', decision: null, applicability: null, issues: [] };
    try {
      const details = await inspectReceiptArtifacts(root, taskId, selection.path);
      if (details.receiptDigest !== selection.sha256 || details.claim !== selection.claim)
        throw new Error('Selected receipt changed or belongs to another claim');
      const verdict = await reconcile(workspace, taskId, selection.path, selection.claim);
      if (
        sha256(await readBounded(await boundedPath(root, selection.path), 256 * 1024)) !==
        selection.sha256
      )
        throw new Error('Selected receipt changed during review capture');
      receipt.integrity = 'matches';
      receipt.decision = verdict.decision;
      receipt.applicability = verdict.applicability;
      receipt.issues = verdict.reasons.map((reason) => reason.slice(0, 2048));
    } catch (error) {
      receipt.issues.push(message(error));
    }
    if (receipt.integrity !== 'matches') issues.push('Selected receipt could not be inspected');
  }
  const acceptedBlockers = [...issues];
  if (!scenario.target) acceptedBlockers.push('This scenario has no complete declared target');
  if (
    !observations.some(
      (entry) =>
        entry.outcome === 'pass' &&
        entry.integrity === 'intact' &&
        entry.localBinding === 'matches' &&
        entry.targetMatches,
    )
  )
    acceptedBlockers.push(
      'No current intact passing scenario observation has matching target values',
    );
  if (inspectedFeedback.some((entry) => !['resolved', 'dismissed'].includes(entry.state)))
    acceptedBlockers.push('Scenario or task-wide feedback still requires handling');
  if (
    receipt &&
    (receipt.integrity !== 'matches' ||
      receipt.applicability !== 'current' ||
      receipt.decision === 'failed')
  )
    acceptedBlockers.push(
      'The selected engineering receipt is unavailable, stale, unknown or failed',
    );
  return scenarioReviewSnapshotSchema.parse({
    taskId,
    scenario,
    inputs,
    inventory,
    observations,
    feedback: inspectedFeedback,
    receipt,
    issues,
    acceptedBlockers,
  });
}

async function stableCapture(root: string, taskId: string, scenario: string, options: Selection) {
  const snapshot = await capture(root, taskId, scenario, options);
  const current = await capture(root, taskId, scenario, options);
  if (canonical(snapshot) !== canonical(current))
    throw new Error('Scenario review inputs or evidence changed during inspection; reload');
  return { snapshot, digest: sha256(canonical(snapshot)) };
}

/** Read and inspect only; never execute checks, change feedback or grant authority. */
export async function prepareScenarioReview(
  root: string,
  taskId: string,
  scenario: string,
  options: Selection = {},
) {
  root = await realpath(root);
  store(taskId, scenario);
  if (options.receipt !== undefined) scenarioReviewReceiptSchema.parse(options.receipt);
  const prepared = await stableCapture(root, taskId, scenario, options);
  const history = await readHistory(root, taskId, scenario);
  return {
    ...prepared,
    head: history.latest ? { id: history.latest.record.id, digest: history.latest.sha256 } : null,
    latestSequence: history.latest?.record.sequence ?? 0,
    history: { records: history.records, issues: history.issues, truncated: history.truncated },
  };
}

/** Append one explicit human statement, without changing any underlying record. */
export async function saveScenarioReview(root: string, taskId: string, value: unknown) {
  root = await realpath(root);
  const input = scenarioReviewInputSchema.parse(value);
  store(taskId, input.scenario);
  return withLock(root, async () => {
    const history = await readHistory(root, taskId, input.scenario);
    const existing = history.records.find((entry) => entry.record.id === input.id);
    // Recovery is based on the original immutable payload, even when a later
    // review exists or source/evidence changes have made that record historical.
    if (existing) {
      if (canonical(existing.record.input) !== canonical(input))
        throw new Error('Scenario review ID is already used for different content');
      return { taskId, id: input.id, ...existing, alreadyRecorded: true };
    }
    if (history.issues.length || history.truncated)
      throw new Error('Scenario review history is incomplete; inspect it before appending');
    if (history.records.length === MAX_RECORDS)
      throw new Error('Scenario review history reached its 256-record limit');
    const expected = history.latest
      ? { id: history.latest.record.id, digest: history.latest.sha256 }
      : null;
    if (canonical(input.expectedHead) !== canonical(expected))
      throw new Error('Scenario review history changed since inspection; reload before saving');
    const prepared = await stableCapture(
      root,
      taskId,
      input.scenario,
      input.receipt ? { receipt: input.receipt } : {},
    );
    if (input.expectedBasisDigest !== prepared.digest)
      throw new Error('Scenario review basis changed since inspection; reload before saving');
    validateSelection(input, prepared.snapshot);
    const again = await readHistory(root, taskId, input.scenario);
    if (
      again.issues.length ||
      again.truncated ||
      canonical(again.records) !== canonical(history.records)
    )
      throw new Error(
        'Scenario review history changed during saving; external edits were preserved',
      );
    // Sequence is authoritative. A local clock adjustment must not make the
    // next immutable event unreadable or require the user to alter old history.
    const createdAt = new Date(
      Math.max(Date.now(), history.latest ? Date.parse(history.latest.record.createdAt) : 0),
    ).toISOString();
    const record = scenarioReviewRecordSchema.parse({
      version: 1,
      id: input.id,
      taskId,
      scenario: input.scenario,
      sequence: history.records.length + 1,
      createdAt,
      trust: 'local-review-not-attested',
      previousDigest: history.latest?.sha256 ?? null,
      input,
      snapshot: prepared.snapshot,
    });
    const bytes = Buffer.from(JSON.stringify(record, null, 2) + '\n');
    if (bytes.length > MAX_RECORD_BYTES || history.bytes + bytes.length > MAX_HISTORY_BYTES)
      throw new Error('Scenario review exceeds its record or history byte budget');
    const location = store(taskId, input.scenario);
    await makePrivateDir(root, location);
    await writeNew(
      await boundedPath(
        root,
        `${location}/${String(record.sequence).padStart(6, '0')}-${record.id}.json`,
        true,
      ),
      bytes,
    );
    return { taskId, id: input.id, record, sha256: sha256(bytes), alreadyRecorded: false };
  });
}

/** Latest means chain position, never newest passing review or best outcome. */
export async function listScenarioReviews(root: string, taskId: string, scenario: string) {
  root = await realpath(root);
  const history = await readHistory(root, taskId, scenario);
  const current: {
    applicability: 'current' | 'stale' | 'unknown';
    reasons: string[];
    basisDigest: string | null;
  } = {
    applicability: 'unknown',
    reasons: [...history.issues],
    basisDigest: null,
  };
  if (history.truncated) current.reasons.push('Scenario review history is truncated');
  if (history.latest) {
    try {
      const input = history.latest.record.input;
      const prepared = await stableCapture(
        root,
        taskId,
        scenario,
        input.receipt ? { receipt: input.receipt } : {},
      );
      current.basisDigest = prepared.digest;
      if (prepared.snapshot.issues.length) {
        current.reasons.push(...prepared.snapshot.issues);
      } else if (prepared.digest !== input.expectedBasisDigest) {
        current.applicability = 'stale';
        current.reasons.push(
          'Task, declared inputs, selected records or observation/feedback inventory changed since this review',
        );
      } else {
        current.applicability = 'current';
      }
      const after = await readHistory(root, taskId, scenario);
      if (
        after.issues.length ||
        after.truncated ||
        canonical(after.records) !== canonical(history.records)
      ) {
        current.applicability = 'unknown';
        current.reasons.push('Scenario review history changed during inspection; reload');
      }
    } catch (error) {
      current.reasons.push(message(error));
    }
  } else if (!current.reasons.length) current.reasons.push('No saved scenario review');
  return {
    taskId,
    scenarioId: scenario,
    records: history.records,
    latest: history.latest,
    current,
    issues: history.issues,
    truncated: history.truncated,
  };
}
