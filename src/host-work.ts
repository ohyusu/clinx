import { opendir } from 'node:fs/promises';
import { boundedPath, canonical, compareText, readBounded, sha256 } from './files.js';
import { taskPath } from './task.js';
import { parseHostTurnResult } from './host-turn-output.js';
import { readHostTurnRecovery, hostTurnRecordDigest } from './host-turn-recovery.js';
import {
  hostTurnRequestSchema,
  hostTurnAckSchema,
  hostContinuationRequestSchema,
  hostContinuationResultSchema,
  type HostWorkIndex,
  type HostWorkActivity,
  type HostTurnRecovery,
  type InvestigationDelegationSummary,
  type RequirementInquirySummary,
} from './schema.js';

// Saved metadata is navigational evidence only. This never opens a native connection,
// fingerprints projects, reads transcripts, or promotes process state to acceptance.
export async function hostWorkIndex(root: string, task: string): Promise<HostWorkIndex> {
  taskPath(task);
  const index: HostWorkIndex = {
    records: [],
    issues: [],
    truncated: false,
    inspected: 0,
    observedAt: new Date().toISOString(),
    archiveIntegrity: 'not-checked',
    nativeHistory: 'not-checked',
  };
  let remaining = 8 * 1024 * 1024;
  const read = async (path: string, optional = false) => {
    try {
      const bytes = await readBounded(await boundedPath(root, path), 64 * 1024);
      remaining -= bytes.length;
      try {
        return JSON.parse(bytes.toString('utf8')) as unknown;
      } catch {
        throw new Error('Invalid operation JSON; inspect the local record');
      }
    } catch (error) {
      if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  };
  for (const kind of ['browser', 'terminal'] as const) {
    const folder = `.clinx/${kind === 'browser' ? 'browser-host-operations' : 'host-operations'}/${task}`;
    try {
      const directory = await opendir(await boundedPath(root, folder));
      let entries = 0;
      for await (const entry of directory) {
        if (entries === 64 || remaining < 3 * 64 * 1024) {
          index.truncated = true;
          break;
        }
        entries++;
        index.inspected++;
        const path = `${folder}/${entry.name}`;
        try {
          hostTurnRequestSchema.shape.input.shape.id.parse(entry.name);
          if (!entry.isDirectory()) throw new Error('Operation entry is not a regular directory');
          const value = await read(`${path}/request.json`);
          const request =
            kind === 'browser'
              ? hostTurnRequestSchema.parse(value)
              : hostContinuationRequestSchema.parse(value);
          if (request.taskId !== task || request.input.id !== entry.name)
            throw new Error('Operation request identity mismatch');
          const digest = sha256(canonical(request));
          const resultValue = await read(`${path}/result.json`, true);
          const browserResult =
            kind === 'browser' && resultValue !== undefined
              ? parseHostTurnResult(resultValue)
              : null;
          const result =
            resultValue === undefined
              ? null
              : kind === 'browser'
                ? browserResult!.result
                : hostContinuationResultSchema.parse(resultValue);
          if (
            result &&
            (result.taskId !== task || result.id !== entry.name || result.requestDigest !== digest)
          )
            throw new Error('Operation result binding mismatch');
          const ackValue = kind === 'browser' ? await read(`${path}/ack.json`, true) : undefined;
          const ack = ackValue === undefined ? null : hostTurnAckSchema.parse(ackValue);
          if (
            ack &&
            (ack.requestDigest !== digest ||
              (result && 'turn' in result && result.turn && result.turn !== ack.turn))
          )
            throw new Error('Native acknowledgement binding mismatch');
          if (browserResult?.outputIssue)
            index.issues.push({ path: `${path}/result.json`, error: browserResult.outputIssue });
          let nativeRecovery: HostTurnRecovery | null = null;
          let nativeRecoveryIssue: string | null = null;
          if (kind === 'browser') {
            const browserRequest = hostTurnRequestSchema.parse(value);
            const recovery = await readHostTurnRecovery(
              root,
              path,
              {
                id: entry.name,
                taskId: task,
                requestDigest: digest,
                ackDigest: hostTurnRecordDigest(ack),
                resultDigest: hostTurnRecordDigest(resultValue),
                socket: browserRequest.socket,
                threadId: browserRequest.input.session,
                turnId: ack?.turn ?? (result && 'turn' in result ? result.turn : null),
                cwd: browserRequest.cwd,
              },
              result?.state ?? null,
            );
            // Charge the bounded optional archive even when absent; metadata
            // discovery never expands its read budget to recover more history.
            remaining -= 64 * 1024;
            nativeRecovery = recovery.nativeRecovery;
            nativeRecoveryIssue = recovery.nativeRecoveryIssue;
            if (recovery.nativeRecoveryIssue)
              index.issues.push({
                path: `${path}/recovery.json`,
                error: recovery.nativeRecoveryIssue,
              });
            if (nativeRecovery) index.nativeHistory = 'retained-reconciliation';
          }
          index.records.push({
            kind,
            id: entry.name,
            host: 'host' in request.input ? request.input.host : 'codex',
            session: request.input.session,
            source: request.input.source ?? null,
            workItem: request.input.workItem ?? null,
            ...(request.input.purpose ? { purpose: request.input.purpose } : {}),
            feedback: request.input.feedback ?? null,
            instructionPreview:
              'instruction' in request.input && request.input.instruction
                ? Array.from(request.input.instruction).slice(0, 160).join('') +
                  (Array.from(request.input.instruction).length > 160 ? '…' : '')
                : null,
            createdAt: request.createdAt,
            state: nativeRecoveryIssue
              ? 'unknown'
              : (nativeRecovery?.state ?? result?.state ?? 'unknown'),
            requestDigest: digest,
            turn: (result && 'turn' in result ? result.turn : null) ?? ack?.turn ?? null,
            exitCode: result && 'exitCode' in result ? result.exitCode : null,
            connected: false,
            pendingRequests: 0,
            observation: 'recorded',
            ...(nativeRecovery
              ? {
                  nativeRecovery: {
                    state: nativeRecovery.state,
                    observedAt: nativeRecovery.observedAt,
                  },
                }
              : {}),
            ...(nativeRecoveryIssue ? { nativeRecoveryIssue } : {}),
          });
        } catch (error) {
          index.issues.push({ path, error: String(error).slice(0, 1024) });
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        index.issues.push({ path: folder, error: String(error).slice(0, 1024) });
    }
  }
  index.records.sort(
    (a, b) =>
      compareText(b.createdAt, a.createdAt) ||
      compareText(a.kind, b.kind) ||
      compareText(a.id, b.id),
  );
  return index;
}
export function withHostActivity(
  index: HostWorkIndex,
  activity: HostWorkActivity | null,
): HostWorkIndex {
  if (!activity) return index;
  const record = index.records.find((x) => x.kind === 'browser' && x.id === activity.id);
  if (!record || record.requestDigest !== activity.requestDigest) {
    index.issues.push({
      path: activity.id,
      error:
        'This review owns a native operation whose matching metadata is outside this index or unreadable. Inspect its operation ID; no live state was inferred from other records.',
    });
    return index;
  }
  Object.assign(record, {
    state: record.nativeRecoveryIssue
      ? 'unknown'
      : record.nativeRecovery && !activity.connected
        ? record.state
        : activity.state,
    turn: activity.turn,
    connected: activity.connected,
    pendingRequests: activity.pendingRequests,
    observation: 'live',
  });
  // Keep the currently connected operation reachable even when its creation time is old.
  if (activity.connected) index.records = [record, ...index.records.filter((x) => x !== record)];
  return index;
}

/** Attach only coordinator-checked membership to the exact indexed native
 * request. A shared session, instruction, timestamp or report is not membership.
 * This projection does not change the operation's observation or result state. */
export function withInvestigationDelegation(
  index: HostWorkIndex,
  task: string,
  summary: InvestigationDelegationSummary,
): HostWorkIndex {
  if (summary.taskId !== task) throw new Error('Investigation summary belongs to another task');
  index.investigationDelegation = summary;
  for (const record of index.records) delete record.delegation;
  if (
    summary.state === 'none' ||
    summary.state === 'unavailable' ||
    !summary.delegation ||
    !summary.requestDigest
  )
    return index;
  for (const operation of summary.operations) {
    if (operation.readiness.request !== 'available' || !operation.requestDigest) continue;
    const record = index.records.find(
      (record) => record.kind === 'browser' && record.id === operation.id,
    );
    // Index limits can omit a valid operation; they do not change its identity.
    if (!record) continue;
    if (record.requestDigest !== operation.requestDigest) {
      index.issues.push({
        path: operation.id,
        error:
          'The indexed request changed since investigation membership was checked; read again.',
      });
      continue;
    }
    record.delegation = {
      id: summary.delegation,
      requestDigest: summary.requestDigest,
      stage: operation.stage,
      predecessor: operation.predecessor,
    };
  }
  return index;
}

/** Project the exact parent inquiry without merging other saved inquiries or
 * converting its native children into another execution/acceptance result. */
export function withRequirementInquiry(
  index: HostWorkIndex,
  task: string,
  summary: RequirementInquirySummary,
): HostWorkIndex {
  const inquiry = summary.requirementInquiry;
  if (inquiry && inquiry.taskId !== task)
    throw new Error('Requirement inquiry summary belongs to another task');
  index.requirementInquiry = inquiry;
  index.requirementInquiryIssue = summary.requirementInquiryIssue;
  for (const record of index.records) delete record.inquiry;
  if (!inquiry || summary.requirementInquiryIssue) return index;
  const prelude = inquiry.preludeOperations ?? [];
  if (
    prelude.length > 2 ||
    new Set(prelude.map((operation) => operation.id)).size !== prelude.length ||
    new Set(prelude.map((operation) => operation.stage)).size !== prelude.length ||
    prelude.some(
      (operation) =>
        !hostTurnRequestSchema.shape.input.shape.id.safeParse(operation.id).success ||
        !/^[a-f0-9]{64}$/.test(operation.requestDigest) ||
        !['requirement', 'investigate'].includes(operation.stage) ||
        (operation.stage === 'requirement'
          ? operation.id !== inquiry.initialOperation
          : operation.id === inquiry.initialOperation),
    )
  ) {
    index.issues.push({
      path: inquiry.id,
      error: 'Inquiry prelude membership is inconsistent; individual work records remain visible.',
    });
    return index;
  }
  for (const operation of prelude) {
    const record = index.records.find(
      (record) => record.kind === 'browser' && record.id === operation.id,
    );
    if (!record) continue;
    if (record.requestDigest !== operation.requestDigest) {
      index.issues.push({
        path: operation.id,
        error: 'The indexed request changed since inquiry membership was checked; read again.',
      });
      continue;
    }
    record.inquiry = {
      id: inquiry.id,
      inputDigest: inquiry.inputDigest,
      stage: operation.stage,
    };
  }
  const child = index.investigationDelegation;
  if (
    !inquiry.delegation ||
    !child ||
    child.state === 'none' ||
    child.state === 'unavailable' ||
    child.taskId !== task ||
    child.delegation !== inquiry.delegation.id ||
    child.requestDigest !== inquiry.delegation.requestDigest ||
    canonical(child.origin) !== canonical(inquiry.delegation.origin)
  )
    return index;
  for (const record of index.records) {
    const operation = child.operations.find((operation) => operation.id === record.id);
    if (
      record.kind !== 'browser' ||
      record.delegation?.id !== inquiry.delegation.id ||
      record.delegation.requestDigest !== inquiry.delegation.requestDigest ||
      operation?.readiness.request !== 'available' ||
      operation.requestDigest !== record.requestDigest ||
      operation.stage !== record.delegation.stage ||
      canonical(operation.predecessor) !== canonical(record.delegation.predecessor)
    )
      continue;
    record.inquiry = {
      id: inquiry.id,
      inputDigest: inquiry.inputDigest,
      stage: record.delegation.stage,
    };
  }
  return index;
}
