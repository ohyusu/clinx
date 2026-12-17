import { randomUUID } from 'node:crypto';
import { activityReport } from './activity-ledger.js';
import { opendir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  boundedPath,
  canonical,
  makePrivateDir,
  readBounded,
  sha256,
  withLock,
  writeNew,
} from './files.js';
import { hostGoalPath, nativeDeliveryBindingSchema, readHostGoal } from './host-goal-records.js';
import { evidenceIndex } from './evidence-store.js';
import { feedbackIndex } from './feedback-store.js';
import { openWorkspace } from './workspace.js';
import { readTask, taskPath } from './task.js';
import { receiptIndex } from './review-receipts.js';
import { CliError } from './output.js';
import {
  deliveryAnyRequestSchema,
  type NativeGoalSnapshot,
  type MetricNativeGoalSummary,
  metricEventInputSchema,
  metricEventSchema,
  receiptSchema,
  type MetricEvent,
  type MetricEventIndex,
  type MetricEventInput,
  type MetricOutcomeSummary,
  type MetricPhase,
  type MetricPhaseSummary,
  type MetricReport,
} from './schema.js';

export const METRIC_EVENT_BYTES = 16 * 1024;
export const METRIC_EVENT_LIMIT = 4096;
export const METRIC_TOTAL_BYTES = 8 * 1024 * 1024;

export function metricStore(): string {
  return '.clinx/metrics/events';
}

export function metricFile(id: string): string {
  metricEventSchema.shape.id.parse(id);
  return `${metricStore()}/${id}.json`;
}

/**
 * Record one explicit local usage observation. This is intentionally opt-in:
 * callers decide when an interaction is meaningful and pass only the bounded
 * taxonomy accepted by metricEventInputSchema. Nothing is sent over a network.
 */
export async function recordMetric(root: string, input: MetricEventInput): Promise<MetricEvent> {
  const event = metricEventInputSchema.parse(input);
  const record: MetricEvent = {
    version: 1,
    id: randomUUID(),
    recordedAt: new Date().toISOString(),
    trust: 'local-usage-observation-not-attested',
    event,
  };
  const path = metricFile(record.id);
  await makePrivateDir(root, metricStore());
  await withLock(root, async () =>
    writeNew(await boundedPath(root, path, true), JSON.stringify(record)),
  );
  return record;
}

/** Read a bounded local index. Malformed entries are counted, never exposed. */
export async function metricIndex(root: string): Promise<MetricEventIndex> {
  const index: MetricEventIndex = { records: [], issues: 0, truncated: false, inspected: 0 };
  let remaining = METRIC_TOTAL_BYTES;
  try {
    const directory = await opendir(await boundedPath(root, metricStore()));
    for await (const entry of directory) {
      if (index.inspected >= METRIC_EVENT_LIMIT || remaining <= 0) {
        index.truncated = true;
        break;
      }
      index.inspected += 1;
      if (!entry.isFile() || !/^[a-f0-9-]{36}\.json$/i.test(entry.name)) {
        index.issues += 1;
        continue;
      }
      try {
        const path = `${metricStore()}/${entry.name}`;
        const bytes = await readBounded(
          await boundedPath(root, path),
          Math.min(METRIC_EVENT_BYTES, remaining),
        );
        remaining -= bytes.length;
        const value: unknown = JSON.parse(bytes.toString('utf8'));
        const id = entry.name.slice(0, -'.json'.length);
        const record = metricEventSchema.parse(value);
        if (record.id !== id) throw new Error('Metric event identity mismatch');
        index.records.push(record);
      } catch {
        // Do not echo malformed event bytes, which could contain data from a
        // manually edited file. The report only needs a count for data quality.
        index.issues += 1;
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') index.issues += 1;
  }
  index.records.sort((a, b) => {
    const elapsed = Date.parse(a.recordedAt) - Date.parse(b.recordedAt);
    return elapsed || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
  return index;
}

function emptyPhase(): MetricPhaseSummary {
  return {
    events: 0,
    units: 0,
    recordedDurationSumMs: null,
    durationObservations: 0,
    started: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
    unknown: 0,
    measurement: 'not-observed',
  };
}

function phaseSummary(events: MetricEvent[]): Record<MetricPhase, MetricPhaseSummary> {
  const phases: Record<MetricPhase, MetricPhaseSummary> = {
    understand: emptyPhase(),
    operate: emptyPhase(),
    recover: emptyPhase(),
    review: emptyPhase(),
  };
  for (const record of events) {
    const phase = phases[record.event.phase];
    phase.events += 1;
    phase.units += record.event.count ?? 1;
    if (record.event.durationMs !== undefined) {
      phase.recordedDurationSumMs = (phase.recordedDurationSumMs ?? 0) + record.event.durationMs;
      phase.durationObservations += 1;
    }
    phase.measurement = 'observed';
    if (record.event.outcome === 'started') phase.started += 1;
    else if (record.event.outcome === 'completed') phase.completed += 1;
    else if (record.event.outcome === 'failed') phase.failed += 1;
    else if (record.event.outcome === 'cancelled') phase.cancelled += 1;
    else if (record.event.outcome === 'unknown') phase.unknown += 1;
  }
  return phases;
}

function emptyOutcomes(): MetricOutcomeSummary {
  return {
    receipts: {
      runs: 0,
      checks: 0,
      pass: 0,
      fail: 0,
      inconclusive: 0,
      recordedBusyMs: null,
      durationObservations: 0,
      issues: 0,
      truncated: false,
      measurement: 'not-observed',
    },
    evidence: {
      records: 0,
      pass: 0,
      fail: 0,
      inconclusive: 0,
      issues: 0,
      truncated: false,
      measurement: 'not-observed',
    },
    feedback: {
      reports: 0,
      open: 0,
      investigating: 0,
      awaitingVerification: 0,
      resolved: 0,
      dismissed: 0,
      issues: 0,
      truncated: false,
      measurement: 'not-observed',
    },
  };
}

async function outcomeSummary(
  root: string,
  taskId: string,
  taskDigest: string,
): Promise<MetricOutcomeSummary> {
  const outcomes = emptyOutcomes();
  try {
    const index = await receiptIndex(root, taskId);
    if (index.taskDigest !== taskDigest) throw new Error('Task changed during report');
    outcomes.receipts.issues += index.issues.length;
    outcomes.receipts.truncated = index.truncated;
    const intervals: [number, number][] = [];
    for (const record of index.records) {
      try {
        const bytes = await readBounded(await boundedPath(root, record.path), 256 * 1024);
        const receipt = receiptSchema.parse(JSON.parse(bytes.toString('utf8')));
        if (receipt.runId !== record.runId || receipt.taskDigest !== taskDigest)
          throw new Error('Receipt identity changed during report');
        const start = Date.parse(receipt.startedAt),
          finish = Date.parse(receipt.finishedAt);
        if (finish < start) throw new Error('Run time moved backwards');
        intervals.push([start, finish]);
        outcomes.receipts.runs += 1;
        for (const check of receipt.checks) {
          outcomes.receipts.checks += 1;
          if (check.observation === 'pass') outcomes.receipts.pass += 1;
          else if (check.observation === 'fail') outcomes.receipts.fail += 1;
          else outcomes.receipts.inconclusive += 1;
        }
      } catch {
        outcomes.receipts.issues += 1;
      }
    }
    outcomes.receipts.durationObservations = intervals.length;
    if (intervals.length) {
      intervals.sort((a, b) => a[0] - b[0]);
      let [start, finish] = intervals[0]!;
      let duration = 0;
      for (const interval of intervals.slice(1)) {
        if (interval[0] <= finish) finish = Math.max(finish, interval[1]);
        else {
          duration += finish - start;
          [start, finish] = interval;
        }
      }
      outcomes.receipts.recordedBusyMs = duration + finish - start;
    }
    if (outcomes.receipts.runs > 0) outcomes.receipts.measurement = 'observed';
  } catch {
    outcomes.receipts.issues += 1;
  }

  try {
    const index = await evidenceIndex(root, taskId);
    outcomes.evidence.issues = index.issues.length;
    outcomes.evidence.truncated = index.truncated;
    for (const record of index.records) {
      outcomes.evidence.records += 1;
      if (record.observation.outcome === 'pass') outcomes.evidence.pass += 1;
      else if (record.observation.outcome === 'fail') outcomes.evidence.fail += 1;
      else outcomes.evidence.inconclusive += 1;
    }
    if (outcomes.evidence.records > 0) outcomes.evidence.measurement = 'observed';
  } catch {
    outcomes.evidence.issues += 1;
  }

  try {
    const index = await feedbackIndex(root, taskId);
    outcomes.feedback.issues = index.issues.length;
    outcomes.feedback.truncated = index.truncated;
    for (const record of index.records) {
      outcomes.feedback.reports += 1;
      if (record.recordedState === 'open') outcomes.feedback.open += 1;
      else if (record.recordedState === 'investigating') outcomes.feedback.investigating += 1;
      else if (record.recordedState === 'awaiting-verification')
        outcomes.feedback.awaitingVerification += 1;
      else if (record.recordedState === 'resolved') outcomes.feedback.resolved += 1;
      else outcomes.feedback.dismissed += 1;
    }
    if (outcomes.feedback.reports > 0) outcomes.feedback.measurement = 'observed';
  } catch {
    outcomes.feedback.issues += 1;
  }
  return outcomes;
}

// Explicit local query only. The host's existing archive owns these facts;
// periodic observations are cumulative snapshots, not additive usage events.
// Bound the inventory independently of the turn-history bounds in readHostGoal.
const NATIVE_GOAL_METRIC_LIMIT = 16;
async function nativeGoalSummary(root: string, task: string): Promise<MetricNativeGoalSummary> {
  const result: MetricNativeGoalSummary = {
    source: 'historical-native-goal-observations',
    deliveries: 0,
    observedGoals: 0,
    unobservedDeliveries: 0,
    recordedTokens: null,
    recordedTimeSeconds: null,
    issues: 0,
    truncated: false,
    measurement: 'not-observed',
  };
  taskPath(task);
  const directory = join('.clinx', 'delivery-delegations', task);
  const observations = new Map<string, NativeGoalSnapshot | null>();
  const bytes = (path: string, limit = 1024 * 1024) =>
    boundedPath(root, path).then((file) => readBounded(file, limit));
  const optional = async (path: string, limit: number) => {
    try {
      return await bytes(path, limit);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  };
  let inspected = 0;
  try {
    const entries = await opendir(await boundedPath(root, directory));
    for await (const entry of entries) {
      if (inspected++ >= NATIVE_GOAL_METRIC_LIMIT) {
        result.truncated = true;
        break;
      }
      if (!entry.isDirectory() || !/^[a-f0-9-]{36}$/.test(entry.name)) {
        result.issues++;
        continue;
      }
      try {
        const parentPath = join(directory, entry.name, 'request.json');
        const parentBytes = await bytes(parentPath);
        const parent = deliveryAnyRequestSchema.parse(JSON.parse(parentBytes.toString('utf8')));
        if (parent.taskId !== task || parent.input.id !== entry.name)
          throw new Error('Native delivery identity mismatch');
        // Ordinary and older bounded turns do not expose these native Goal
        // counters. Their usage remains outside this measurement.
        if (parent.version !== 2) continue;
        result.deliveries++;
        if (
          parent.cwd !== parent.input.cwd ||
          parent.sourceBindingDigest !== parent.input.expectedSourceBindingDigest
        )
          throw new Error('Native delivery source binding mismatch');
        const nativeDirectory = hostGoalPath(task, entry.name);
        const headPath = join(nativeDirectory, 'head.json');
        const head = await optional(headPath, 128 * 1024);
        // An ACK alone is not an observed usage sample, including zero counters.
        if (!head) continue;
        const bindingPath = join(directory, entry.name, 'native-binding.json');
        const bindingBytes = await bytes(bindingPath, 128 * 1024);
        const binding = nativeDeliveryBindingSchema.parse(
          JSON.parse(bindingBytes.toString('utf8')),
        );
        const native = await readHostGoal(root, task, entry.name);
        if (
          binding.requestDigest !== sha256(canonical(parent)) ||
          native.request.cwd !== parent.cwd ||
          native.request.inputDigest !== binding.inputDigest ||
          native.request.input.contextDigest !== binding.contextDigest ||
          native.request.input.taskDigest !== binding.taskDigest ||
          native.request.input.source !== parent.input.selection.source ||
          !parentBytes.equals(await bytes(parentPath)) ||
          !bindingBytes.equals(await bytes(bindingPath, 128 * 1024)) ||
          !head.equals(await bytes(headPath, 128 * 1024)) ||
          native.nativeIssue
        )
          throw new Error('Native goal accounting archive unavailable or changed');
        const goal = native.observation?.goal;
        const identity = native.goalIdentityDigest;
        if (!goal || !identity || !native.goalDispatched || (!native.goalAck && !native.goalAnchor))
          continue;
        // One native identity must not appear as two different deliveries.
        // Conflicting attribution is excluded, rather than counted twice.
        if (observations.has(identity)) {
          observations.set(identity, null);
          result.issues++;
        } else observations.set(identity, goal);
      } catch {
        result.issues++;
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') result.issues++;
  }
  const samples = [...observations.values()].filter(
    (value): value is NativeGoalSnapshot => value !== null,
  );
  result.observedGoals = samples.length;
  result.unobservedDeliveries = result.deliveries - samples.length;
  if (samples.length) {
    result.measurement = 'observed';
    const tokens = samples.reduce((sum, value) => sum + value.tokensUsed, 0);
    const seconds = samples.reduce((sum, value) => sum + value.timeUsedSeconds, 0);
    if (Number.isSafeInteger(tokens)) result.recordedTokens = tokens;
    else result.issues++;
    if (Number.isFinite(seconds) && seconds <= Number.MAX_SAFE_INTEGER)
      result.recordedTimeSeconds = seconds;
    else result.issues++;
  }
  return result;
}

/**
 * Produce a privacy-preserving local report. A task report uses the current
 * task binding digest; it never prints the task contract, paths or event text.
 * Derived receipt/evidence/feedback counts remain observations, not acceptance
 * or a causal speed/quality claim.
 */
export async function metrics(root: string, taskId?: string): Promise<MetricReport> {
  let scopeDigest: string | null = null;
  if (taskId !== undefined) {
    let workspace;
    try {
      workspace = await openWorkspace(root);
    } catch {
      // Filesystem and schema errors may contain local paths or source values.
      // Keep a useful, fixed category without retaining or displaying the cause.
      throw new CliError(
        'METRICS_CONFIGURATION_UNAVAILABLE',
        'The selected metrics configuration could not be read.',
        'Inspect the selected workspace configuration locally, then request the report again.',
      );
    }
    try {
      scopeDigest = (await readTask(workspace, taskId)).taskDigest;
    } catch {
      throw new CliError(
        'METRICS_TASK_UNAVAILABLE',
        'The selected metrics task or its referenced context could not be read.',
        'Inspect the selected task agreement and referenced context locally, then request the report again.',
      );
    }
  }
  const index = await metricIndex(root);
  const records = scopeDigest
    ? index.records.filter((record) => record.event.scopeDigest === scopeDigest)
    : index.records;
  const phases = phaseSummary(records);
  const outcomes = taskId === undefined ? null : await outcomeSummary(root, taskId, scopeDigest!);
  const from = records[0]?.recordedAt ?? null;
  const to = records.at(-1)?.recordedAt ?? null;
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    scopeDigest,
    window: { from, to },
    events: {
      total: records.length,
      issues: index.issues,
      truncated: index.truncated,
      phases,
      measurement: records.length ? 'observed' : 'not-observed',
    },
    outcomes,
    applicability: 'not-checked',
    nativeGoals: taskId === undefined ? null : await nativeGoalSummary(root, taskId),
    activity: await activityReport(root, taskId),
    artifactIntegrity: 'not-checked',
    limitations: [
      'Local historical metadata only. The workbench does not currently produce usage events automatically; the optional event API is a measurement foundation.',
      'This report excludes raw task content, file paths and user/session identities. No network upload occurs; opaque digests and timestamps still warrant review before sharing.',
      'Native Goal counters are historical cumulative host observations across task revisions, counted once per exact goal. Missing, damaged or conflicting observations are excluded; totals are not current usage, elapsed delivery time, billed tokens or cost.',
      'Missing events are unknown and are not treated as zero cost.',
      'Event durations are sums of reported intervals and can overlap; they are not human active time. Recorded busy time is the union of available run intervals, not elapsed delivery time or time saved.',
      'Receipt discovery covers a bounded subset matching the current task binding; evidence and feedback include historical task records. Truncated indexes and issues make totals partial.',
      'Receipt, evidence and feedback counts are recorded local facts; they do not establish acceptance or remote truth.',
      'Comparing teams, baselines or versions requires a predeclared controlled evaluation; this report does not infer causality or productivity gains.',
    ],
  };
}
