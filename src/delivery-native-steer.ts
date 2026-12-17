import { dirname, join } from 'node:path';
import { z } from 'zod';
import { boundedPath, canonical, makePrivateDir, readBounded, sha256, writeNew } from './files.js';
import { taskPath } from './task.js';
import { nativeDeliverySteerInputSchema, type NativeDeliverySteerInput } from './schema.js';
import {
  hostGoalPath,
  hostGoalTurnRecordSchema,
  readHostGoal,
  readHostGoalHistoryPage,
} from './host-goal-records.js';

const uuid = z
  .string()
  .uuid()
  .regex(/^[a-f0-9-]{36}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
type NativeBinding = { threadId: string; nativeRequestDigest: string };
type Controls = {
  send: (
    task: string,
    delivery: string,
    input: NativeDeliverySteerInput,
    beforeDispatch: (binding: NativeBinding) => Promise<void>,
  ) => Promise<{ turnId: string }>;
};
const requestSchema = z.strictObject({
  version: z.literal(1),
  taskId: z.string(),
  deliveryId: uuid,
  input: nativeDeliverySteerInputSchema,
  createdAt: z.string().datetime(),
});
const attemptSchema = z.strictObject({
  recordDigest: digest,
  nativeRequestDigest: digest,
  threadId: z.string().min(1).max(128),
  attemptedAt: z.string().datetime(),
});
const outcomeSchema = z.strictObject({
  recordDigest: digest,
  state: z.enum(['sent', 'blocked', 'unknown']),
  issue: z.string().max(2048).nullable(),
  turnId: z.string().nullable(),
});
function directory(task: string, delivery: string, submission: string) {
  taskPath(task);
  uuid.parse(delivery);
  uuid.parse(submission);
  return `.clinx/delivery-steering/${task}/${delivery}/${submission}`;
}
async function read(root: string, path: string) {
  return JSON.parse(
    (await readBounded(await boundedPath(root, path), 256 * 1024)).toString('utf8'),
  );
}
async function optional(root: string, path: string) {
  try {
    return await read(root, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
async function publish(root: string, path: string, value: unknown) {
  await makePrivateDir(root, dirname(path));
  await writeNew(await boundedPath(root, path, true), JSON.stringify(value) + '\n');
}

/** One exact input to an existing active turn. No queue, automatic retry,
 * replacement turn, goal mutation or permission change belongs to this ledger. */
export function nativeDeliverySteering(root: string, controls: Controls) {
  async function inspect(task: string, delivery: string, submission: string) {
    const path = directory(task, delivery, submission);
    const request = requestSchema.parse(await read(root, `${path}/request.json`));
    if (
      request.taskId !== task ||
      request.deliveryId !== delivery ||
      request.input.submissionId !== submission
    )
      throw new Error('The saved input belongs to another delivery or submission');
    const recordDigest = sha256(canonical(request));
    const rawAttempt = await optional(root, `${path}/attempt.json`);
    const rawOutcome = await optional(root, `${path}/outcome.json`);
    const attempt = rawAttempt ? attemptSchema.parse(rawAttempt) : null;
    const outcome = rawOutcome ? outcomeSchema.parse(rawOutcome) : null;
    if (
      (attempt && attempt.recordDigest !== recordDigest) ||
      (outcome && outcome.recordDigest !== recordDigest) ||
      (outcome?.state === 'sent' && (!attempt || outcome.turnId !== request.input.expectedTurnId))
    )
      throw new Error('The input dispatch receipt does not match its saved original');
    let state: 'saved' | 'sent' | 'observed' | 'blocked' | 'unknown' =
      outcome?.state ?? (attempt ? 'unknown' : 'saved');
    let issue = outcome?.issue ?? null;
    let observation: { turnId: string; messageId: string; turnDigest: string } | null = null;
    // A lost response can only be reconciled by the exact original turn, native
    // client message identity and unchanged text. Similar text is not a receipt.
    if (attempt && state !== 'blocked') {
      try {
        const goal = await readHostGoal(root, task, delivery);
        if (
          goal.requestDigest !== attempt.nativeRequestDigest ||
          goal.threadId !== attempt.threadId ||
          goal.goalIdentityDigest !== request.input.goalIdentityDigest
        )
          throw new Error('The original native input context changed');
        const page = await readHostGoalHistoryPage(root, task, delivery, {
          turn: request.input.expectedTurnId,
        });
        const reference = page.turns.find((turn) => turn.turnId === request.input.expectedTurnId);
        if (reference && reference.itemsView === 'full') {
          const bytes = await readBounded(
            await boundedPath(root, join(hostGoalPath(task, delivery), reference.file)),
            1024 * 1024,
          );
          if (sha256(bytes) !== reference.digest)
            throw new Error('The original native turn changed');
          const record = hostGoalTurnRecordSchema.parse(JSON.parse(bytes.toString('utf8')));
          if (
            record.id !== delivery ||
            record.taskId !== task ||
            record.requestDigest !== attempt.nativeRequestDigest ||
            record.threadId !== attempt.threadId ||
            record.goalIdentityDigest !== request.input.goalIdentityDigest ||
            record.turn.id !== request.input.expectedTurnId
          )
            throw new Error('The retained turn does not belong to this input');
          const item = record.turn.items.find((value) => {
            if (!value || typeof value !== 'object') return false;
            const candidate = value as Record<string, unknown>;
            if (
              candidate.type !== 'userMessage' ||
              candidate.clientId !== submission ||
              typeof candidate.id !== 'string' ||
              !Array.isArray(candidate.content) ||
              candidate.content.length !== 1
            )
              return false;
            const content = candidate.content[0] as Record<string, unknown> | null;
            return content?.type === 'text' && content.text === request.input.text;
          }) as { id: string } | undefined;
          if (item) {
            state = 'observed';
            issue = null;
            observation = {
              turnId: record.turn.id,
              messageId: item.id,
              turnDigest: reference.digest,
            };
          }
        }
      } catch {
        // Missing or changed history cannot turn an attempted send into success.
        // A previously acknowledged send remains acknowledged, not "consumed".
      }
    }
    return {
      kind: 'native-delivery-steer' as const,
      taskId: task,
      deliveryId: delivery,
      input: request.input,
      state,
      issue,
      observation,
    };
  }

  async function submit(task: string, delivery: string, value: unknown) {
    const input = nativeDeliverySteerInputSchema.parse(value);
    const path = directory(task, delivery, input.submissionId);
    const existing = await optional(root, `${path}/request.json`);
    if (existing) {
      const saved = requestSchema.parse(existing);
      if (
        saved.taskId !== task ||
        saved.deliveryId !== delivery ||
        canonical(saved.input) !== canonical(input)
      )
        throw new Error('This input submission ID already belongs to another exact request');
      return inspect(task, delivery, input.submissionId);
    }
    const request = requestSchema.parse({
      version: 1,
      taskId: task,
      deliveryId: delivery,
      input,
      createdAt: new Date().toISOString(),
    });
    try {
      await publish(root, `${path}/request.json`, request);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const saved = requestSchema.parse(await read(root, `${path}/request.json`));
      if (canonical(saved.input) !== canonical(input))
        throw new Error('This input submission ID already belongs to another exact request');
      return inspect(task, delivery, input.submissionId);
    }
    const recordDigest = sha256(canonical(request));
    let attempted = false;
    try {
      const acknowledgement = await controls.send(task, delivery, input, async (binding) => {
        await publish(
          root,
          `${path}/attempt.json`,
          attemptSchema.parse({
            recordDigest,
            ...binding,
            attemptedAt: new Date().toISOString(),
          }),
        );
        attempted = true;
      });
      if (!attempted || acknowledgement.turnId !== input.expectedTurnId)
        throw new Error('The native input acknowledgement did not match its original turn');
      await publish(root, `${path}/outcome.json`, {
        recordDigest,
        state: 'sent',
        issue: null,
        turnId: acknowledgement.turnId,
      });
    } catch (error) {
      const issue = String(error).slice(0, 2048);
      const unsupported = /Native host rejected request \(turn\/steer, code -32601\)/.test(issue);
      await publish(root, `${path}/outcome.json`, {
        recordDigest,
        state: attempted && !unsupported ? 'unknown' : 'blocked',
        issue,
        turnId: null,
      });
    }
    return inspect(task, delivery, input.submissionId);
  }
  return { submit, inspect };
}
