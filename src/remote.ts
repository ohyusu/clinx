import {
  matchesHistory,
  matchesAnswer,
  boundAgreement,
  RecordedCommand,
  ResolvedScope,
} from './schema.js';
import { digest, ensure, Fault } from './identity.js';
import {
  Answer,
  ArtifactData,
  ArtifactInfo,
  Candidate,
  Id,
  Principal,
  Receipt,
  Command,
  SavedWork as Work,
  FeedbackHistory,
} from './schema.js';
import { z } from 'zod';

const collection = z.strictObject({ items: z.array(Work).max(100), next: z.string().nullable() });
const timeline = z.strictObject({
  watermark: z.int().nonnegative(),
  items: z.array(z.strictObject({ receipt: Receipt, command: RecordedCommand })).max(50),
  next: z.int().nullable(),
});
const resultView = z
  .object({
    work: Work,
    answer: Answer.optional(),
    scope: ResolvedScope,
    content: Candidate.nullable(),
    artifacts: z.array(ArtifactInfo).optional(),
    recipientEpoch: z.int().positive().nullable().optional(),
  })
  .passthrough();

/** Team protocol for a member without database access. Only explicit work data is sent. */
export class TeamClient {
  private readonly origin: string;
  constructor(
    origin: string,
    readonly project: string,
    private token?: string,
  ) {
    Id.parse(project);
    const u = new URL(origin);
    ensure(
      u.origin === origin &&
        (u.protocol === 'https:' ||
          (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname))),
      'ORIGIN',
      'Use a canonical HTTPS origin or a loopback test service',
    );
    this.origin = u.origin;
  }
  private async call(path: string, input?: unknown) {
    ensure(
      this.token && /^[\w.-]{40,256}$/.test(this.token),
      'UNAVAILABLE',
      'Set CLINX_TOKEN for this project',
      403,
    );
    const body = input === undefined ? undefined : JSON.stringify(input);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch(this.origin + '/api/' + path, {
        method: body ? 'POST' : 'GET',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          Authorization: 'Bearer ' + this.token,
          'X-Clinx-Project': this.project,
          'Content-Type': 'application/json',
        },
        ...(body ? { body } : {}),
      });
      const bytes: Buffer[] = [];
      let length = 0;
      ensure(
        response.body && response.headers.get('content-type')?.split(';')[0] === 'application/json',
        'PROTOCOL',
        'Expected a JSON reply',
      );
      for await (const part of response.body) {
        length += part.byteLength;
        ensure(
          length <= 32 * 1024 * 1024,
          'LIMIT',
          'Response exceeds the client limit. Check the original operation.',
        );
        bytes.push(Buffer.from(part));
      }
      const value = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(bytes)),
      ) as unknown;
      if (!response.ok) {
        const e = z.object({ code: Id, message: z.string().max(8192) }).parse(value);
        throw new Fault(e.code, e.message, response.status);
      }
      return value;
    } catch (e) {
      if (e instanceof Fault) throw e;
      throw new Fault(
        'UNCONFIRMED',
        body
          ? 'Reply unavailable. Look up the original request ID before retrying.'
          : 'Unable to read the team service.',
        503,
      );
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }
  async evaluate(action: string, input: unknown) {
    return this.call('evaluate/' + Id.parse(action), input);
  }
  async me() {
    const record = Principal.extend({
      team: z.literal(true),
      artifacts: z.boolean().default(false),
    })
      .strip()
      .parse(await this.call('me'));
    ensure(record.project === this.project, 'UNAVAILABLE', 'Team project mismatch', 403);
    const { team: _, ...user } = record;
    return user;
  }
  async feedback(id: string, issue: string) {
    const result = FeedbackHistory.parse(
      await this.call('works/' + Id.parse(id) + '/feedback/' + Id.parse(issue)),
    );
    ensure(
      result.project === this.project && result.work === id && result.issue.id === issue,
      'UNAVAILABLE',
      'Feedback history mismatch',
      403,
    );
    return result;
  }
  async result(id: string) {
    const data = await this.call('works/' + Id.parse(id) + '/result');
    const result = resultView.parse(data);
    ensure(
      result.work.project === this.project &&
        result.work.work === id &&
        digest(result.scope) === digest(result.work.agreement.scope) &&
        (result.work.reply
          ? !!result.answer &&
            digest(result.answer) === result.work.reply.digest &&
            result.work.reply.by === result.work.goal.executor &&
            result.work.reply.event <= result.work.seq &&
            matchesAnswer(result.work.agreement.scope, result.answer)
          : !result.answer) &&
        !result.artifacts?.some((info) => info.project !== this.project || info.work !== id),
      'UNAVAILABLE',
      'Team work mismatch',
      403,
    );
    return result;
  }
  async artifact(id: string, event: number) {
    const data = ArtifactData.parse(
      await this.call('works/' + Id.parse(id) + '/artifacts/' + z.int().positive().parse(event)),
    );
    ensure(
      data.info.project === this.project && data.info.work === id && data.info.seq === event,
      'PROTOCOL',
      'Unexpected artifact event',
    );
    return data;
  }
  async attach(raw: unknown, content: string) {
    const command = Command.parse(raw);
    ensure(
      command.type === 'attach' && command.project === this.project,
      'SCOPE',
      'Choose an attachment for this project',
    );
    const reply = Receipt.parse(await this.call('artifacts/attach', { command, content }));
    ensure(
      reply.actor === command.publisher && reply.epoch === command.publisherEpoch,
      'PROTOCOL',
      'Unexpected publisher. Look up the original operation.',
    );
    return this.checkedReceipt(command, reply);
  }
  async list(args: { filter: string; after: string }) {
    const data = collection.parse(await this.call('works?' + new URLSearchParams(args)));
    ensure(
      data.items.every((w) => w.project === this.project),
      'UNAVAILABLE',
      'Team project mismatch',
      403,
    );
    return data;
  }
  async attention({ after = '' }: { after?: string } = {}) {
    const data = z
      .strictObject({
        items: z
          .array(
            z.strictObject({
              work: Work,
              reasons: z
                .array(z.enum(['pending', 'rule', 'incoming', 'reported', 'assigned']))
                .min(1)
                .max(5),
            }),
          )
          .max(100),
        next: z.string().nullable(),
      })
      .parse(await this.call('attention?after=' + encodeURIComponent(after)));
    ensure(
      data.items.every(({ work }) => work.project === this.project && !work.archived),
      'UNAVAILABLE',
      'Team project mismatch',
      403,
    );
    return data;
  }
  async history(id: string, after: number) {
    const page = timeline.parse(
      await this.call(
        'works/' + Id.parse(id) + '/history?after=' + z.int().nonnegative().parse(after),
      ),
    );
    ensure(
      page.items.every(({ command, receipt }, i) =>
        matchesHistory(this.project, id, after + i + 1, command, receipt),
      ),
      'PROTOCOL',
      'Unexpected work history',
    );
    return page;
  }
  async receipt(id: string) {
    const value = Receipt.parse(await this.call('operations/' + Id.parse(id)));
    ensure(value.requestId === id, 'PROTOCOL', 'Unexpected receipt');
    return value;
  }
  async apply(raw: unknown, manual = false) {
    const command = Command.parse(raw);
    ensure(command.type !== 'attach', 'INPUT', 'Use clinx artifact preview and send');
    const reply = Receipt.parse(await this.call(manual ? 'manual' : 'commands', command));
    return this.checkedReceipt(command, reply);
  }
  private checkedReceipt(command: Command, reply: Receipt) {
    ensure(
      reply.requestId === command.requestId &&
        reply.work === command.work &&
        reply.type === command.type &&
        (!(command.type === 'open' || command.type === 'revise') ||
          (reply.agreement &&
            reply.seq === command.expected + 1 &&
            boundAgreement(
              this.project,
              command.work,
              command.goal,
              reply.rev,
              reply.seq,
              reply.agreement,
            ))) &&
        (command.type !== 'reply' ||
          (reply.rev === command.rev &&
            reply.seq === command.expected + 1 &&
            reply.candidate === null)) &&
        (!(command.type === 'attach' || command.type === 'detach') ||
          (reply.seq === command.expected + 1 &&
            reply.rev === command.rev &&
            reply.candidate === command.candidate &&
            reply.window === command.window)),
      'PROTOCOL',
      'Unexpected receipt. Look up the original operation.',
    );
    return reply;
  }
}
