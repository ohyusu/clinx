import { randomUUID } from 'node:crypto';
import { open, opendir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { boundedPath, canonical, makePrivateDir, readBounded, sha256, writeNew } from './files.js';
import { hostTurnPath, readHostTurn } from './host-turn-records.js';
import { readRequirementProposal } from './requirement-proposals.js';
import { readRequirementProposalSource } from './requirement-proposal-archive.js';
import { prepareInvestigation, readInvestigation } from './investigations.js';
import { readInvestigationInputRecord } from './investigation-inputs.js';
import { readInvestigationArchive } from './investigation-archive.js';
import {
  readOnlyPolicy,
  nativeInvestigationPolicyDigest,
  type investigationDelegations,
} from './investigation-delegation.js';
import type { reviewHostTurns } from './review-host-turns.js';
import { taskHandoff } from './task-handoff.js';
import { readTask, taskPath } from './task.js';
import { openWorkspace } from './workspace.js';
import {
  hostTurnInputSchema,
  investigationSelectionSchema,
  investigationPreviousSchema,
  requirementInquiryInputSchema,
  requirementInquiryRequestSchema,
  requirementInquiryHandoffSchema,
  type RequirementInquiryRequest,
  type RequirementInquirySummary,
  type RequirementInquiryView,
} from './schema.js';

const uuid = z
  .string()
  .uuid()
  .regex(/^[a-f0-9-]+$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const states = z.enum([
  'understanding',
  'investigating',
  'delegated',
  'waiting',
  'completed',
  'stopped',
  'unknown',
  'failed',
]);
const eventSchema = z.strictObject({
  version: z.literal(1),
  inquiry: uuid,
  requestDigest: digest,
  sequence: z.number().int().min(1).max(32),
  previousDigest: digest.nullable(),
  recordedAt: z.string().datetime(),
  state: states,
  operation: uuid.nullable(),
  requirement: z.strictObject({ operation: uuid, proposalDigest: digest }).nullable(),
  investigation: investigationSelectionSchema.nullable(),
  latestReport: investigationPreviousSchema.nullable(),
  message: z.string().max(4096),
});
const preparedSchema = z.strictObject({
  requestDigest: digest,
  input: hostTurnInputSchema,
  native: z.unknown(),
  policyDigest: digest,
  expiresAt: z.string().datetime(),
});
const startMarkerSchema = z.strictObject({ requestDigest: digest, operation: uuid });
const terminal = new Set(['completed', 'stopped', 'unknown', 'failed']);
export const requirementInquiryLimits = Object.freeze({
  nativeTurns: 6 as const,
  milliseconds: 900000 as const,
  reads: 16 as const,
  bytes: 2097152 as const,
});
type Turns = Awaited<ReturnType<typeof reviewHostTurns>>;
type Lease = ReturnType<Turns['acquireDelegation']>;
type Delegations = ReturnType<typeof investigationDelegations>;
type Event = z.infer<typeof eventSchema>;
type Run = {
  journal: Promise<void>;
  request: RequirementInquiryRequest;
  digest: string;
  event: Event;
  turns: Turns;
  lease: Lease;
  stopped: boolean;
  transferred: boolean;
  worker?: Promise<void>;
  wake?: () => void;
};

function directory(task: string, id: string) {
  taskPath(task);
  uuid.parse(id);
  return `.clinx/requirement-inquiries/${task}/${id}`;
}
async function namesAt(root: string, path: string, limit: number) {
  const result: string[] = [];
  try {
    const dir = await opendir(await boundedPath(root, path));
    for await (const entry of dir) {
      if (/^\.clinx-write-[a-f0-9-]+\.tmp$/.test(entry.name)) continue;
      if (result.length >= limit) throw new Error('Inquiry directory exceeds its inspection bound');
      result.push(entry.name);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return result;
}
function journal<T>(run: Run, action: () => Promise<T>): Promise<T> {
  const result = run.journal.then(action);
  run.journal = result.then(
    () => {},
    () => {},
  );
  return result;
}
async function json(root: string, path: string) {
  return JSON.parse(
    (await readBounded(await boundedPath(root, path), 512 * 1024)).toString('utf8'),
  ) as unknown;
}
async function optional(root: string, path: string) {
  try {
    return await json(root, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}
async function publish(root: string, path: string, value: unknown) {
  await makePrivateDir(root, dirname(path));
  const file = await boundedPath(root, path, true),
    bytes = JSON.stringify(value) + '\n';
  if (Buffer.byteLength(bytes) > 512 * 1024)
    throw new Error('Inquiry record exceeds its archive limit');
  await writeNew(file, bytes);
  const parent = await open(dirname(file), 'r');
  try {
    await parent.sync();
  } finally {
    await parent.close();
  }
  if (!(await readBounded(file, 512 * 1024)).equals(Buffer.from(bytes)))
    throw new Error('Inquiry record changed while publishing');
}
function issue(error: unknown) {
  return String(error).slice(0, 4096);
}

/** Eligibility is based on the actual prepared policy, not a configured host or
 * a prompt asking for read-only behavior. It does not acquire a native lease. */
export function requirementInquiryAvailability(preview: { input: unknown; native: unknown }) {
  const parsed = requirementInquiryInputSchema.safeParse({
    version: 1,
    kind: 'clinx-requirement-inquiry',
    id: '11111111-1111-4111-8111-111111111111',
    expectedPreview: preview.input,
  });
  const available = parsed.success && readOnlyPolicy(preview.native);
  return {
    available,
    reason: available
      ? null
      : 'Requires an initial requirement preview with the existing native read-only policy; permissions were not changed.',
    limits: requirementInquiryLimits,
  };
}

/** Fixed first-understanding/first-investigation prelude. All later local-source
 * cycles belong to the existing investigation delegation, with one shared bound.
 * Archive reads never acquire a lease, prepare a turn or resume an exited owner. */
export function requirementInquiries(
  root: string,
  connection: { turns: () => Turns; enabled: () => boolean },
  delegations: Delegations,
) {
  const runs = new Map<string, Run>();
  let closed = false;
  async function archive(task: string, id: string) {
    const path = directory(task, id),
      request = requirementInquiryRequestSchema.parse(await json(root, `${path}/request.json`));
    const requestDigest = sha256(canonical(request)),
      first = request.input.expectedPreview;
    if (
      request.taskId !== task ||
      request.input.id !== id ||
      request.policyDigest !== nativeInvestigationPolicyDigest(request.native) ||
      !readOnlyPolicy(request.native) ||
      first.nativeDigest !==
        sha256(
          canonical({
            native: request.native,
            checkout: request.checkout,
            endpoint: request.socket,
            binding: request.sourceDigest,
          }),
        ) ||
      Date.parse(request.expiresAt) - Date.parse(request.createdAt) !==
        requirementInquiryLimits.milliseconds ||
      new Set([
        id,
        first.id,
        request.investigationInput,
        request.investigationOperation,
        request.delegation,
      ]).size !== 5
    )
      throw new Error('Inquiry request identity, policy or budget mismatch');
    const names = (await namesAt(root, `${path}/events`, 32)).sort();
    if (
      names.length > 32 ||
      names.some((name, index) => name !== String(index + 1).padStart(3, '0') + '.json')
    )
      throw new Error('Inquiry journal is incomplete or malformed');
    const events: Event[] = [];
    for (const name of names) {
      const event = eventSchema.parse(await json(root, `${path}/events/${name}`));
      if (
        event.inquiry !== id ||
        event.requestDigest !== requestDigest ||
        event.sequence !== events.length + 1 ||
        event.previousDigest !== (events.length ? sha256(canonical(events.at(-1))) : null) ||
        (event.operation !== null &&
          ![first.id, request.investigationOperation].includes(event.operation)) ||
        (event.requirement !== null && event.requirement.operation !== first.id) ||
        (event.investigation !== null && event.investigation.id !== request.investigationInput) ||
        (event.latestReport !== null &&
          event.latestReport.operation !== request.investigationOperation)
      )
        throw new Error('Inquiry journal identity mismatch');
      events.push(event);
    }
    const event = events.at(-1) ?? null;
    const records = new Map<string, Awaited<ReturnType<typeof readHostTurn>>>();
    const preparedValue = await optional(root, `${path}/investigation-prepared.json`);
    const prepared = preparedValue === undefined ? null : preparedSchema.parse(preparedValue);
    if (
      prepared &&
      (prepared.requestDigest !== requestDigest ||
        prepared.policyDigest !== request.policyDigest ||
        prepared.policyDigest !== nativeInvestigationPolicyDigest(prepared.native) ||
        prepared.input.id !== request.investigationOperation ||
        prepared.input.purpose !== 'investigate' ||
        prepared.input.session !== first.session ||
        prepared.input.source !== first.source ||
        prepared.input.locale !== first.locale ||
        prepared.input.previous ||
        prepared.input.investigationPrevious ||
        canonical(prepared.input.investigation) !== canonical(event?.investigation) ||
        prepared.input.nativeDigest !==
          sha256(
            canonical({
              native: prepared.native,
              checkout: request.checkout,
              endpoint: request.socket,
              binding: request.sourceDigest,
            }),
          ) ||
        prepared.input.investigation?.id !== request.investigationInput)
    )
      throw new Error('Inquiry prepared investigation does not match the original scope');
    let attempts = 0;
    for (const [operation, markerName, expected] of [
      [first.id, 'requirement-start', first],
      [request.investigationOperation, 'investigation-start', prepared?.input],
    ] as const) {
      const markerValue = await optional(root, `${path}/${markerName}.json`);
      const marker = markerValue === undefined ? null : startMarkerSchema.parse(markerValue);
      if (
        marker &&
        (marker.requestDigest !== requestDigest || marker.operation !== operation || !expected)
      )
        throw new Error('Inquiry dispatch marker mismatch');
      if (marker) attempts++;
      // A missing request is not evidence that dispatch did not occur.
      if ((await optional(root, `${hostTurnPath(task, operation)}/request.json`)) !== undefined) {
        const record = await readHostTurn(root, task, operation);
        if (
          !marker ||
          canonical(record.request.input) !== canonical(expected) ||
          record.request.taskId !== task ||
          record.request.cwd !== request.cwd ||
          canonical(record.request.socket) !== canonical(request.socket) ||
          record.request.taskDigest !== request.taskDigest ||
          canonical(record.request.checkout) !== canonical(request.checkout)
        )
          throw new Error('Inquiry native request binding mismatch');
        records.set(operation, record);
      }
    }
    if (event?.requirement) {
      const original = await readRequirementProposalSource(root, task, { operation: first.id });
      if (original.proposalDigest !== event.requirement.proposalDigest)
        throw new Error('Inquiry original requirement proposal changed');
    }
    if (event?.investigation) {
      const original = await readInvestigationInputRecord(root, task, request.investigationInput);
      if (
        original.selection.digest !== event.investigation.digest ||
        !('requirement' in original.record.request) ||
        original.record.request.requirement.operation !== first.id ||
        original.record.proposalDigest !== event.requirement?.proposalDigest
      )
        throw new Error('Inquiry original questions do not match the captured proposal');
    }
    if (event?.latestReport) {
      const report = await readInvestigationArchive(root, task, event.latestReport.operation);
      if (
        report.reportDigest !== event.latestReport.reportDigest ||
        canonical(report.input.selection) !== canonical(event.investigation)
      )
        throw new Error('Inquiry report identity mismatch');
    }
    const handoffValue = await optional(root, `${path}/handoff.json`);
    const handoff =
      handoffValue === undefined ? null : requirementInquiryHandoffSchema.parse(handoffValue);
    if (
      handoff &&
      (handoff.inquiry !== id ||
        handoff.taskId !== task ||
        handoff.requestDigest !== requestDigest ||
        handoff.initialOperation !== first.id ||
        handoff.delegation !== request.delegation ||
        handoff.policyDigest !== request.policyDigest ||
        handoff.startedAt !== request.createdAt ||
        handoff.expiresAt !== request.expiresAt ||
        canonical(handoff.origin) !== canonical(event?.latestReport) ||
        canonical(handoff.investigation) !== canonical(event?.investigation))
    )
      throw new Error('Inquiry handoff identity mismatch');
    return { request, requestDigest, event, records, prepared, handoff, attempts };
  }
  async function inspect(task: string, id: string): Promise<RequirementInquiryView> {
    const own = runs.get(id);
    return own ? journal(own, () => inspectSnapshot(task, id)) : inspectSnapshot(task, id);
  }
  async function inspectSnapshot(task: string, id: string): Promise<RequirementInquiryView> {
    const data = await archive(task, id),
      { request, event } = data,
      own = runs.get(id);
    if (
      own &&
      (own.request.taskId !== task ||
        own.digest !== data.requestDigest ||
        canonical(own.event) !== canonical(event))
    )
      throw new Error('Inquiry live owner no longer matches its archive');
    let state: RequirementInquiryView['state'] = event?.state ?? 'unknown';
    let ownerPresent = Boolean(own && !closed && !own.stopped),
      advancing = ownerPresent && !terminal.has(state);
    let message =
      event?.message ??
      'The inquiry reservation has no confirmed progress; inspect it without resubmitting.';
    let currentOperation: RequirementInquiryView['currentOperation'] = event?.operation
      ? {
          id: event.operation,
          stage:
            event.operation === request.input.expectedPreview.id ? 'requirement' : 'investigate',
          requestReady: data.records.has(event.operation),
          state: data.records.get(event.operation)?.state ?? null,
        }
      : null;
    let latestReport = event?.latestReport ?? null,
      delegation: RequirementInquiryView['delegation'] = null;
    let reads = 0,
      bytes = 0,
      used = data.attempts,
      problem: string | null = null;
    if (own && currentOperation?.requestReady && !own.transferred) {
      const record = await own.lease.inspect(task, currentOperation.id);
      currentOperation.state = record.state;
      if (ownerPresent && !terminal.has(state) && record.connected && record.pending.length)
        state = 'waiting';
    }
    if (data.handoff && (!own || own.transferred)) {
      const childPath = `.clinx/investigation-delegations/${task}/${data.handoff.delegation}/request.json`;
      const child = await optional(root, childPath);
      if (child !== undefined) {
        const view = await delegations.inspect(task, data.handoff.delegation);
        const raw = child as { inquiry?: unknown };
        if (
          canonical(raw.inquiry) !== canonical(data.handoff) ||
          canonical(view.origin) !== canonical(data.handoff.origin)
        )
          throw new Error('Inquiry successor does not retain the exact handoff');
        delegation = { id: view.id, requestDigest: sha256(canonical(child)), origin: view.origin };
        reads = view.reads;
        bytes = view.bytes;
        latestReport = view.latestReport ?? view.origin;
        const claims = await namesAt(
          root,
          `.clinx/investigation-delegations/${task}/${view.id}/claims`,
          4,
        );
        if (claims.some((name) => !/^00[1-4]\.json$/.test(name)))
          throw new Error('Inquiry successor claims are malformed');
        used += claims.filter((name) => /^\d{3}\.json$/.test(name)).length;
        if (used > 6) throw new Error('Inquiry exceeded its native turn bound');
        ownerPresent = view.ownerPresent;
        state =
          view.state === 'completed'
            ? 'completed'
            : view.state === 'stopped'
              ? 'stopped'
              : view.state === 'failed'
                ? 'failed'
                : view.state === 'unknown'
                  ? 'unknown'
                  : view.state === 'waiting'
                    ? 'waiting'
                    : 'delegated';
        advancing = ownerPresent && !terminal.has(state);
        message = view.message;
        problem = view.stopReasons.length ? view.stopReasons.join('\n') : null;
        if (view.activeOperation) {
          const operation = await optional(
            root,
            `${hostTurnPath(task, view.activeOperation)}/request.json`,
          );
          currentOperation = {
            id: view.activeOperation,
            stage:
              (operation as { input?: { purpose?: string } } | undefined)?.input?.purpose ===
              'investigate'
                ? 'analysis'
                : 'plan',
            requestReady: view.activeOperationRequestReady === true,
            state: null,
          };
        } else currentOperation = null;
      }
    }
    if (!ownerPresent && !terminal.has(state)) {
      state = 'unknown';
      advancing = false;
      message =
        'The original owner is unavailable. Saved work is readable; no operation was resumed or resent.';
    }
    return {
      kind: 'requirement-inquiry',
      id,
      taskId: task,
      inputDigest: sha256(canonical(request.input)),
      expectedPreviewDigest: sha256(canonical(request.input.expectedPreview)),
      initialOperation: request.input.expectedPreview.id,
      preludeOperations: [...data.records.values()].map((record) => ({
        id: record.request.input.id,
        stage:
          record.request.input.id === request.input.expectedPreview.id
            ? 'requirement'
            : 'investigate',
        requestDigest: sha256(canonical(record.request)),
      })),
      state,
      ownerPresent,
      advancing,
      currentOperation,
      requirement: event?.requirement ?? null,
      investigation: event?.investigation ?? null,
      latestReport,
      delegation,
      budget: {
        nativeTurnsUsed: used,
        nativeTurnsLimit: 6,
        reads,
        bytes,
        expiresAt: request.expiresAt,
      },
      message,
      issue: problem,
    };
  }
  async function retained(run: Run) {
    const data = await archive(run.request.taskId, run.request.input.id);
    if (data.requestDigest !== run.digest || canonical(data.event) !== canonical(run.event))
      throw new Error('Inquiry archive changed during live work');
    return data;
  }
  function active(run: Run) {
    if (closed || run.stopped || run.transferred)
      throw new Error('Inquiry no longer owns the next native step');
    if (Date.now() >= Date.parse(run.request.expiresAt))
      throw new Error('The shared inquiry time budget was reached');
    if (!connection.enabled() || connection.turns() !== run.turns)
      throw new Error('Inquiry native connection owner changed');
  }
  async function record(run: Run, patch: Partial<Event>) {
    return journal(run, async () => {
      await retained(run);
      const event = eventSchema.parse({
        ...run.event,
        ...patch,
        sequence: run.event.sequence + 1,
        previousDigest: sha256(canonical(run.event)),
        recordedAt: new Date().toISOString(),
      });
      await publish(
        root,
        `${directory(run.request.taskId, run.request.input.id)}/events/${String(event.sequence).padStart(3, '0')}.json`,
        event,
      );
      run.event = event;
    });
  }
  async function current(run: Run) {
    active(run);
    await retained(run);
    const task = await readTask(await openWorkspace(root), run.request.taskId);
    if (task.task.mode !== 'design' || task.taskDigest !== run.request.taskDigest)
      throw new Error('Inquiry task or scope changed');
    const handoff = await taskHandoff(root, run.request.taskId, {
      purpose: 'requirement',
      locale: run.request.input.expectedPreview.locale,
    });
    if (handoff.digest !== run.request.input.expectedPreview.expectedDigest)
      throw new Error('Original requirement, material or engineering context changed');
    active(run);
  }
  async function waitTurn(run: Run, operation: string) {
    for (;;) {
      active(run);
      await retained(run);
      const value = await run.lease.inspect(run.request.taskId, operation);
      if (!value.connected) {
        if (
          value.state !== 'completed' ||
          !value.result ||
          value.continuationIssue ||
          value.outputIssue ||
          !value.output ||
          value.output.incomplete ||
          value.output.fileChanges.length ||
          value.output.diff?.text
        )
          throw new Error(
            'The exact inquiry operation is incomplete, unconfirmed or outside read-only scope; it was not replayed',
          );
        return value;
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          delete run.wake;
          resolve();
        }, 250);
        timer.unref();
        run.wake = () => {
          clearTimeout(timer);
          delete run.wake;
          resolve();
        };
      });
    }
  }
  async function proposal(run: Run) {
    await current(run);
    const value = await readRequirementProposal(root, run.request.taskId, {
      operation: run.request.input.expectedPreview.id,
    });
    if (
      value.current !== 'current' ||
      value.citations.some((item) => item.state !== 'current') ||
      value.decisionReferences.some((item) => item.state !== 'current')
    )
      throw new Error('The exact requirement proposal or its original material is not current');
    await current(run);
    return value;
  }
  async function work(run: Run) {
    const request = run.request,
      task = request.taskId,
      path = directory(task, request.input.id),
      first = request.input.expectedPreview;
    try {
      await current(run);
      await publish(root, `${path}/requirement-start.json`, {
        requestDigest: run.digest,
        operation: first.id,
      });
      active(run);
      await run.lease.start(task, first);
      await waitTurn(run, first.id);
      const understood = await proposal(run);
      await record(run, {
        requirement: { operation: first.id, proposalDigest: understood.proposalDigest },
        operation: null,
        message: 'The original requirement was read; preparing its exact remaining questions.',
      });
      if (!understood.proposal.questions.length) {
        await record(run, {
          state: 'completed',
          message:
            'Requirement understanding is ready for review. No unresolved questions were returned; no investigation or implementation was started.',
        });
        return;
      }
      const selected = await prepareInvestigation(root, task, {
        id: request.investigationInput,
        requirement: { operation: first.id },
        expectedProposalDigest: understood.proposalDigest,
      });
      if ((await proposal(run)).proposalDigest !== understood.proposalDigest)
        throw new Error('Requirement proposal changed before its investigation');
      await record(run, {
        state: 'investigating',
        investigation: selected.selection,
        operation: request.investigationOperation,
        message: 'Investigating the original questions; business choices remain unanswered.',
      });
      const next = await run.lease.prepare(
        task,
        {
          session: first.session,
          locale: first.locale,
          ...(first.source ? { source: first.source } : {}),
          purpose: 'investigate',
          focus: 'discover',
          investigation: selected.selection,
          ...(first.instruction === undefined ? {} : { instruction: first.instruction }),
        },
        request.investigationOperation,
      );
      if (
        !readOnlyPolicy(next.native) ||
        nativeInvestigationPolicyDigest(next.native) !== request.policyDigest ||
        canonical(next.checkout) !== canonical(request.checkout)
      )
        throw new Error('Inquiry native policy, session or checkout changed');
      if ((await proposal(run)).proposalDigest !== understood.proposalDigest)
        throw new Error('Requirement source changed during investigation preparation');
      await publish(root, `${path}/investigation-prepared.json`, {
        requestDigest: run.digest,
        input: next.input,
        native: next.native,
        policyDigest: request.policyDigest,
        expiresAt: next.expiresAt,
      });
      await current(run);
      await publish(root, `${path}/investigation-start.json`, {
        requestDigest: run.digest,
        operation: request.investigationOperation,
      });
      active(run);
      await run.lease.start(task, next.input);
      await waitTurn(run, request.investigationOperation);
      await current(run);
      const investigated = await readInvestigation(root, task, request.investigationOperation);
      if (
        investigated.current !== 'current' ||
        canonical(investigated.input.selection) !== canonical(selected.selection)
      )
        throw new Error(
          'The first investigation report is not current or has different original questions',
        );
      const origin = {
        operation: request.investigationOperation,
        reportDigest: investigated.reportDigest,
      };
      await record(run, {
        latestReport: origin,
        operation: null,
        message:
          'The first investigation is available; checking whether further source reads are justified.',
      });
      const ready = await delegations.availability(task, origin.operation, origin.reportDigest);
      if (!ready.available) {
        if (ready.current)
          throw new Error('The first report already belongs to another investigation');
        await current(run);
        const confirmed = await readInvestigation(root, task, origin.operation);
        if (
          confirmed.current !== 'current' ||
          confirmed.reportDigest !== origin.reportDigest ||
          confirmed.report.findings.some((finding) =>
            ['follow-up', 'access', 'conflict'].includes(finding.classification),
          )
        )
          throw new Error(
            'Technical investigation remains but continuation is unavailable; inspect the retained findings',
          );
        await record(run, {
          state: 'completed',
          message:
            'The current findings and remaining business decisions are ready for review. No additional technical investigation was eligible; this is not delivery acceptance.',
        });
        return;
      }
      await current(run);
      const handoff = requirementInquiryHandoffSchema.parse({
        version: 1,
        kind: 'clinx-requirement-inquiry-handoff',
        taskId: task,
        inquiry: request.input.id,
        requestDigest: run.digest,
        initialOperation: first.id,
        investigation: selected.selection,
        origin,
        delegation: request.delegation,
        policyDigest: request.policyDigest,
        startedAt: request.createdAt,
        expiresAt: request.expiresAt,
        precedingNativeTurns: 2,
        maximumNativeTurns: 6,
      });
      await publish(root, `${path}/handoff.json`, handoff);
      active(run);
      await delegations.startFromInquiry(
        task,
        {
          id: request.delegation,
          operation: origin.operation,
          expectedReportDigest: origin.reportDigest,
        },
        { lease: run.lease, turns: run.turns, handoff },
      );
      run.transferred = true;
      await record(run, {
        state: 'delegated',
        message: 'Continuing the same inquiry within its original permissions and shared budget.',
      });
    } catch (error) {
      if (!run.transferred) {
        try {
          await record(run, {
            state: run.stopped || closed ? 'stopped' : 'unknown',
            message: issue(error),
          });
        } catch {
          /* Preserve the first damaged/unknown archive; never overwrite it. */
        }
      }
    } finally {
      if (!run.transferred) run.lease.release();
    }
  }
  async function start(task: string, value: unknown) {
    const input = requirementInquiryInputSchema.parse(value);
    // Only absence of the reservation permits a new start. Missing dependent
    // records in an existing archive must never consume a new native preview.
    if ((await optional(root, `${directory(task, input.id)}/request.json`)) !== undefined) {
      const prior = await archive(task, input.id);
      if (canonical(prior.request.input) !== canonical(input))
        throw new Error('Inquiry ID already has a different reviewed request');
      return inspect(task, input.id);
    }
    if (closed || !connection.enabled()) throw new Error('Requirement inquiry is unavailable');
    const definition = await readTask(await openWorkspace(root), task);
    if (definition.task.mode !== 'design')
      throw new Error('Requirement inquiry requires design scope');
    const turns = connection.turns(),
      adopted = turns.acquirePreparedDelegation(input.id, task, input.expectedPreview);
    let run: Run | undefined;
    try {
      if (
        !requirementInquiryAvailability({
          input: adopted.preview.input,
          native: adopted.preview.native,
        }).available
      )
        throw new Error(
          'The existing prepared native policy is not read-only; nothing was started',
        );
      const now = Date.now(),
        request = requirementInquiryRequestSchema.parse({
          version: 1,
          kind: 'clinx-requirement-inquiry-request',
          taskId: task,
          input,
          scope: 'understand-and-investigate',
          createdAt: new Date(now).toISOString(),
          expiresAt: new Date(now + requirementInquiryLimits.milliseconds).toISOString(),
          taskDigest: adopted.preview.taskDigest,
          sourceDigest: adopted.preview.sourceDigest,
          native: adopted.preview.native,
          policyDigest: nativeInvestigationPolicyDigest(adopted.preview.native),
          cwd: adopted.preview.cwd,
          checkout: adopted.preview.checkout,
          socket: adopted.preview.socket,
          investigationInput: randomUUID(),
          investigationOperation: randomUUID(),
          delegation: randomUUID(),
          limits: requirementInquiryLimits,
        });
      if (request.taskDigest !== definition.taskDigest)
        throw new Error('Task changed before inquiry reservation');
      const requestDigest = sha256(canonical(request)),
        path = directory(task, input.id);
      await publish(root, `${path}/request.json`, request);
      const event = eventSchema.parse({
        version: 1,
        inquiry: input.id,
        requestDigest,
        sequence: 1,
        previousDigest: null,
        recordedAt: new Date().toISOString(),
        state: 'understanding',
        operation: input.expectedPreview.id,
        requirement: null,
        investigation: null,
        latestReport: null,
        message:
          'The explicit inquiry was retained; starting the exact reviewed requirement request.',
      });
      await publish(root, `${path}/events/001.json`, event);
      run = {
        journal: Promise.resolve(),
        request,
        digest: requestDigest,
        event,
        turns,
        lease: adopted.lease,
        stopped: false,
        transferred: false,
      };
      runs.set(input.id, run);
      run.worker = work(run);
      void run.worker.catch(() => {});
      return inspect(task, input.id);
    } finally {
      if (!run) adopted.lease.release();
    }
  }
  async function stopTask(task: string, id: string) {
    const run = runs.get(uuid.parse(id));
    if (!run) return inspect(task, id);
    if (run.request.taskId !== task) throw new Error('Inquiry belongs to another task');
    run.stopped = true;
    run.lease.release();
    run.wake?.();
    await run.worker;
    if (run.transferred) await delegations.stopTask(task, run.request.delegation);
    return inspect(task, id);
  }
  async function summary(task: string): Promise<RequirementInquirySummary> {
    try {
      taskPath(task);
      const own = [...runs.values()].filter((run) => run.request.taskId === task);
      const views = await Promise.all(own.map((run) => inspect(task, run.request.input.id)));
      const activeViews = views.filter((view) => view.ownerPresent && !terminal.has(view.state));
      // In-memory insertion order records explicit starts by this owner; it is
      // not a filesystem timestamp or a guess about another process's latest work.
      const chosen =
        activeViews.length === 1
          ? activeViews[0]
          : activeViews.length === 0
            ? views.at(-1)
            : undefined;
      if (chosen) return { requirementInquiry: chosen, requirementInquiryIssue: null };
      if (own.length > 1)
        return {
          requirementInquiry: null,
          requirementInquiryIssue:
            'Multiple retained inquiries exist; select the exact inquiry instead of inferring from recency.',
        };
      const names = await namesAt(root, `.clinx/requirement-inquiries/${task}`, 64);
      if (names.some((name) => !uuid.safeParse(name).success))
        throw new Error('Saved inquiry index contains an invalid identity');
      if (names.length !== 1)
        return {
          requirementInquiry: null,
          requirementInquiryIssue: names.length
            ? 'Multiple saved inquiries exist; choose an exact saved inquiry. No work was resumed.'
            : null,
        };
      return { requirementInquiry: await inspect(task, names[0]!), requirementInquiryIssue: null };
    } catch (error) {
      return { requirementInquiry: null, requirementInquiryIssue: issue(error) };
    }
  }
  return {
    start,
    inspect,
    summary,
    stopTask,
    async stop() {
      closed = true;
      for (const run of runs.values()) {
        run.stopped = true;
        run.lease.release();
        run.wake?.();
      }
      await Promise.allSettled([...runs.values()].map((run) => run.worker));
      for (const run of runs.values())
        if (run.transferred) await delegations.stopTask(run.request.taskId, run.request.delegation);
    },
  };
}
