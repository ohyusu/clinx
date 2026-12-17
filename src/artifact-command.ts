import {
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { z } from 'zod';
import { decodeArtifact, maxLifetime, artifactQuota } from './artifacts.js';
import { readBounded } from './evidence.js';
import { bytesHash, digest, ensure, Fault, newId } from './identity.js';
import type { TeamClient } from './remote.js';
import { ArtifactFormat, artifactMaxBytes, Candidate, Hash, Id, Text } from './schema.js';
import type { Workspace } from './task.js';
import { candidateId } from './verify.js';

export const artifactHelp = `clinx artifact preview WORK --component ID --file FILE --format html|png|text|pdf|binary [--delivery CANDIDATE.json] [--audience work] [--plan NEW_FILE] [--until UNIX_MS]
clinx artifact send WORK --plan PLAN --file FILE --approve DIGEST --request ID
clinx artifact send WORK --component ID --file FILE --format html|png|text|pdf|binary --until UNIX_MS [--delivery CANDIDATE.json] [--audience work] --approve DIGEST --request ID
clinx artifact save WORK --event N --file NEW_FILE
clinx artifact revisit WORK --event N --check ID --combination ID [--width PX --height PX] [--browser ABSOLUTE_PATH]
clinx artifact revisit WORK --event N --issue ID [--browser ABSOLUTE_PATH]
clinx artifact withdraw WORK --event N --reason TEXT --request ID
Use --project ID on each command. Team transfers require team serve --artifacts or a direct operator connection.
Preview checks the current or proposed manifest and one local file (1 byte to 8 MiB). It sends no file or path.
--delivery registers a new candidate and shares its file together. It removes all previous file shares and requires fresh verification.
Preview with --plan saves reviewed metadata in a new private file. Expiry defaults to one hour with a plan. Otherwise supply --until.
Check the project, component SHA-256, recipient and expiry (Unix milliseconds, up to 7 days).
By default only the publisher and assigned reviewer can download. --audience work includes current and future readers of this work.
Review the plan, then send with its approved digest and the file. Without a plan, repeat the exact preview options.
The plan includes manifest text. Do not include secrets or local paths in it. Never approve a digest without reviewing the preview.
Use the send receipt's seq or find the event in clinx show WORK --json. Recover a lost receipt with clinx receipt ID.
Save creates a new private file. Treat the contents as untrusted. Withdrawal cannot recall downloaded copies.
Add --candidate SHA256 to either revisit command to pin the expected candidate. Revisit prints a private loopback link. Only run trusted standalone HTML on an approved machine with Chromium (--browser or CLINX_BROWSER_EXECUTABLE). Keep the terminal open. Stop with Ctrl+C. A link holder can act as you. This is not a sandbox.
For an issue, inspect the recorded names and states before restoring all but the last action. Recheck the data and perform the last action yourself. Recording an observation does not accept the work.
File transfer does not verify a running build or record acceptance. Add --json for structured output.`;

const number = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number)
  .pipe(z.int().positive());
const file = z
  .string()
  .min(1)
  .refine((s) => !!s.trim() && !s.endsWith(sep) && !/[\x00-\x1f\x7f]/.test(s));
const transfer = {
  component: Id,
  file,
  format: ArtifactFormat,
  delivery: file.optional(),
  audience: z.literal('work').optional(),
};
const send = { action: z.literal('send'), approve: Hash, request: Id };
const invocation = z.union([
  z
    .strictObject({
      action: z.literal('preview'),
      ...transfer,
      until: number.optional(),
      plan: file.optional(),
    })
    .refine((i) => i.until || i.plan, 'Supply --until or save a preview with --plan'),
  z.strictObject({ ...send, ...transfer, until: number }),
  z.strictObject({ ...send, plan: file, file }),
  z.strictObject({ action: z.literal('save'), event: number, file }),
  z.strictObject({ action: z.literal('withdraw'), event: number, reason: Text, request: Id }),
]);

function parse([action, work, ...rest]: string[]) {
  const flags: Record<string, string | undefined> = Object.create(null);
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i]!,
      name = flag.slice(2),
      value = rest[i + 1];
    ensure(
      flag.startsWith('--') &&
        name !== 'action' &&
        !(name in flags) &&
        value &&
        !value.startsWith('--'),
      'INPUT',
      'Supply one value per option. See clinx artifact help.',
    );
    flags[name] = value;
  }
  return { id: Id.parse(work), input: invocation.parse({ action, ...flags }) };
}

function direct(name: string) {
  const path = resolve(name);
  const expected =
    process.platform === 'darwin' ? path.replace(/^\/(tmp|var|etc)\//, '/private/$1/') : path;
  ensure(
    realpathSync(dirname(name)) === dirname(expected),
    'INVALID_FILE',
    'Use a direct directory without links',
  );
  return expected;
}

function stamp(path: string) {
  const stat = lstatSync(path, { bigint: true });
  ensure(
    stat.isFile() && stat.nlink === 1n && stat.size > 0n && stat.size <= artifactMaxBytes,
    'INVALID_FILE',
    'Select a regular file without links, from 1 byte to 8 MiB',
  );
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/');
}

async function readArtifact(name: string, limit = artifactMaxBytes) {
  const path = direct(name);
  const identity = stamp(path);
  const data = await readBounded(path, limit);
  ensure(
    direct(name) === path && stamp(path) === identity,
    'DRIFT',
    'The file changed. Preview it again.',
    409,
  );
  return data;
}

function newDestination(name: string) {
  const path = direct(name);
  ensure(!lstatSync(path, { throwIfNoEntry: false }), 'EXISTS', 'Select a new file', 409);
  return path;
}

function save(name: string, data: Buffer) {
  const path = newDestination(name);
  const staged = join(dirname(path), '.clinx-' + newId());
  const fd = openSync(staged, 'wx', 0o600);
  try {
    writeFileSync(fd, data);
    fsyncSync(fd);
    // Publish the complete file without replacing even a newly arrived destination.
    linkSync(staged, path);
  } finally {
    closeSync(fd);
    unlinkSync(staged);
  }
}

async function readMetadata(path: string): Promise<unknown> {
  const body = await readArtifact(path, 512 * 1024);
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
}

type Transfer = Extract<z.infer<typeof invocation>, { action: 'preview' | 'send' }>;
async function uploadOptions(input: Transfer) {
  if ('component' in input) {
    return {
      component: input.component,
      format: input.format,
      audience: input.audience ?? 'reviewer',
      delivery: input.delivery ? Candidate.parse(await readMetadata(input.delivery)) : undefined,
      until: input.until ?? Date.now() + 3600000,
    };
  }
  // The plan can supply reviewed metadata only. In particular, it cannot
  // choose a local file, destination service, identity or approval token.
  const record = await readMetadata(input.plan);
  const { digest: expected, ...preview } = z.record(z.string(), z.unknown()).parse(record);
  ensure(
    expected === input.approve && digest(preview) === expected,
    'STALE',
    'Plan or approval changed. Review a new preview.',
    409,
  );
  // Reconstruct the entire preview from live facts below and check the
  // approved digest again before sending any bytes, including a new manifest.
  const { command, audience } = z
    .object({
      audience: z.enum(['work', 'reviewer']),
      command: z.object({
        component: Id,
        format: ArtifactFormat,
        expiresAt: z.int().positive(),
        delivery: Candidate.optional(),
      }),
    })
    .parse(preview);
  return {
    component: command.component,
    format: command.format,
    audience,
    delivery: command.delivery,
    until: command.expiresAt,
  };
}

export async function artifactCommand(api: TeamClient | Workspace, args: string[], origin: string) {
  const { id, input } = parse(args);
  ensure(!('personal' in api && api.personal), 'SCOPE', 'Choose a team project');
  const me = await api.me();
  ensure(
    input.action === 'withdraw' || !('artifacts' in me) || me.artifacts,
    'UNAVAILABLE',
    'File transfers are disabled. The team operator can enable team serve --artifacts.',
  );
  const result = await api.result(id);
  const { work: w, content, artifacts } = result;
  ensure(
    (content ? candidateId(content) : null) === w.candidate &&
      me.project === w.project &&
      w.work === id,
    'MISMATCH',
    'Candidate does not match this work',
  );
  const target = {
    work: id,
    expected: w.seq,
    rev: w.rev,
    candidate: w.candidate,
    window: w.window,
  };
  if (input.action === 'save' || input.action === 'withdraw') {
    ensure(w.candidate && content, 'UNAVAILABLE', 'Deliver a candidate first');
    const matches = artifacts?.filter((a) => a.seq === input.event);
    ensure(
      matches?.length === 1,
      'UNAVAILABLE',
      'Choose a listed event from clinx show WORK --json',
    );
    const info = matches[0]!;
    ensure(
      info.rev === w.rev &&
        info.candidate === w.candidate &&
        info.publisher === w.author &&
        info.seq <= w.seq &&
        content.components.some((c) => c.id === info.component && c.artifact === info.artifact),
      'MISMATCH',
      'This file does not match the current delivery',
    );
    if (input.action === 'withdraw')
      return api.apply({
        type: 'detach',
        ...target,
        requestId: input.request,
        event: info.seq,
        component: info.component,
        artifact: info.artifact,
        reason: input.reason,
      });
    ensure(
      info.status === 'available' && info.expiresAt > Date.now(),
      'UNAVAILABLE',
      'File is expired or inactive',
    );
    ensure(
      !info.recipient || info.publisher === me.actor || info.recipient === me.actor,
      'FORBIDDEN',
      'Only the publisher and recipient can download this file',
      403,
    );
    newDestination(input.file);
    const data = await api.artifact(id, input.event);
    ensure(
      digest(data.info) === digest(info),
      'MISMATCH',
      'File metadata changed. Check the event again.',
    );
    save(input.file, decodeArtifact(data));
    return { saved: input.file, info };
  }

  ensure(
    !w.archived && !w.pending,
    'UNAVAILABLE',
    'Reopen the work or reconcile pending operations first',
  );
  ensure(
    w.goal.executor === me.actor && me.roles.includes('contributor'),
    'ASSIGNMENT',
    'Only the delivery author can send this file',
    403,
  );
  const { component, format, audience, delivery, until } = await uploadOptions(input);
  const selected = delivery ?? content;
  ensure(selected, 'UNAVAILABLE', 'Deliver a candidate first or supply --delivery');
  ensure(
    delivery || w.author === me.actor,
    'ASSIGNMENT',
    'Only the author may share a delivered component',
    403,
  );
  const candidate = candidateId(selected);
  const part = selected.components.find((c) => c.id === component);
  ensure(part, 'MISMATCH', 'Choose a component from this delivery');
  const recipient = audience === 'work' ? null : w.assigned;
  const recipientEpoch = audience === 'work' ? null : result.recipientEpoch;
  ensure(
    audience === 'work' || (recipient && recipientEpoch && recipient !== me.actor),
    'ASSIGNMENT',
    'Assign an active reviewer first or explicitly choose --audience work for all current and future readers of this work.',
  );
  const data = await readArtifact(input.file);
  ensure(
    bytesHash(data) === part.artifact,
    'MISMATCH',
    'The file SHA-256 does not match this component',
  );
  const now = Date.now();
  ensure(
    until > now && until <= now + maxLifetime,
    'EXPIRY',
    'Supply --until in Unix milliseconds within the next 7 days',
  );
  const command = {
    type: 'attach',
    ...target,
    candidate,
    ...(delivery ? { delivery, window: 1 } : {}),
    project: w.project,
    publisher: me.actor,
    publisherEpoch: me.epoch,
    recipient,
    recipientEpoch,
    component: part.id,
    artifact: part.artifact,
    size: data.length,
    format,
    expiresAt: until,
  };
  const preview = {
    origin,
    audience,
    ...(delivery
      ? {
          effect:
            'Register this candidate and share its file in one operation. Remove all prior file shares. Fresh verification and review are required. Open feedback remains.',
          previous: {
            candidate: w.candidate,
            window: w.window,
            shares: (artifacts ?? []).map(({ component, seq, artifact }) => ({
              component,
              seq,
              artifact,
            })),
          },
        }
      : {}),
    history:
      'Work readers can see sharing metadata and withdrawal reasons. Withdrawal cannot recall saved files.',
    access: recipient
      ? 'Download only for the publisher and assigned reviewer ' + recipient
      : 'All current and future members who can read this work',
    until: new Date(until).toISOString(),
    command,
  };
  const required = digest(preview);
  if (input.action === 'send' && input.approve !== required)
    throw new Fault(
      'STALE',
      'Preview the current delivery and audience again. If already sent, use clinx receipt ' +
        input.request +
        ' --project ' +
        w.project +
        '.',
      409,
    );
  ensure(
    !delivery || candidate !== w.candidate,
    'SAME_CONTENT',
    'Already delivered. Omit --delivery to share this candidate.',
    409,
  );
  const remaining = delivery ? [] : (artifacts ?? []);
  const previous = remaining.find((a) => a.component === part.id);
  if (previous)
    throw new Fault(
      'DUPLICATE',
      'Withdraw event ' + previous.seq + ' before sending another file for this component.',
      409,
    );
  ensure(
    remaining.reduce((size, item) => size + item.size, data.length) <= artifactQuota,
    'QUOTA',
    'Withdraw files to stay within 16 MiB per work',
    409,
  );
  if (input.action === 'preview') {
    const reviewed = { ...preview, digest: required };
    if (input.plan) save(input.plan, Buffer.from(JSON.stringify(reviewed, null, 2) + '\n'));
    return reviewed;
  }
  return api.attach({ ...command, requestId: input.request }, data.toString('base64'));
}
