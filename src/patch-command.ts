import type { BigIntStats } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { z } from 'zod';
import { readBounded, readJson } from './evidence.js';
import { digest, ensure, Fault } from './identity.js';
import { Answer, Id, matchesAnswer, ResolvedScope, SavedWork } from './schema.js';
import { checkPatch, patchPaths, type PatchCheck } from './patch-check.js';

const usage = 'See clinx patch help. Supply each logical name followed by its local original.';
type Files = Map<string, string>;
function options(argv: string[], flag: string) {
  const options = [...argv];
  const files: Files = new Map();
  let source = '';
  const value = () => {
    const v = options.shift();
    ensure(v && !v.startsWith('--'), 'INPUT', usage);
    return v;
  };
  while (options.length) {
    const key = options.shift();
    if (key === flag && !source) source = value();
    else {
      ensure(key === '--file' && files.size < 32, 'INPUT', usage);
      const name = value();
      ensure(!files.has(name), 'INPUT', usage);
      files.set(name, value());
    }
  }
  ensure(source, 'INPUT', usage);
  return { source, files };
}

const view = z.object({
  work: SavedWork,
  scope: ResolvedScope,
  content: z.null(),
  answer: Answer,
  recipientEpoch: z.int().positive().nullable().optional(),
});
function readReply(raw: unknown) {
  const parsed = view.safeParse(raw);
  const message =
    'Open the current patch answer for this revision and check its author and contents.';
  ensure(parsed.success, 'PATCH_REPLY', message);
  const { work: w, answer, scope, recipientEpoch } = parsed.data;
  ensure(
    !w.archived &&
      w.candidate === null &&
      w.reply &&
      w.reply.by === w.goal.executor &&
      w.reply.event > w.agreement.event &&
      w.reply.event <= w.seq &&
      w.reply.digest === digest(answer) &&
      answer.kind === 'patch' &&
      matchesAnswer(scope, answer) &&
      digest(scope) === digest(w.agreement.scope),
    'PATCH_REPLY',
    message,
  );
  return {
    answer,
    identity: {
      project: w.project,
      work: w.work,
      rev: w.rev,
      event: w.reply.event,
      digest: w.reply.digest,
    },
    version: digest({ work: w, recipientEpoch: recipientEpoch ?? null }),
  };
}

const fileMessage =
  'Select distinct, stable, regular original files up to 2 MiB each and 8 MiB total.';
async function stamp(path: string) {
  const s = await lstat(path, { bigint: true });
  ensure(s.isFile() && s.size <= 2097152n, 'PATCH_FILE', fileMessage);
  return s;
}
async function compare(
  answer: Extract<Answer, { kind: 'patch' }>,
  files: Files,
): Promise<PatchCheck> {
  const paths = patchPaths(answer.diff);
  if (!paths) return { state: 'unsupported', items: [] };
  ensure(
    [...files.keys()].every((path) => paths.includes(path)),
    'INPUT',
    usage,
  );
  // Diff headers are keys only. All file system operations use explicit
  // caller-supplied values, including when a team supplies the answer.
  try {
    const inputs = new Map<string, Uint8Array>();
    const stats = new Map<string, BigIntStats>();
    const ids = new Set<string>();
    let total = 0n;
    for (const [name, file] of files) {
      const original = await stamp(file);
      const id = original.dev + '/' + String(original.ino);
      total += original.size;
      ensure(total <= 8388608n && !ids.has(id), 'PATCH_FILE', fileMessage);
      ids.add(id);
      stats.set(file, original);
      inputs.set(name, await readBounded(file, Number(original.size), original));
    }
    const result = await checkPatch(answer, inputs);
    for (const [file, before] of stats) {
      const after = await stamp(file);
      ensure(
        before.dev === after.dev &&
          before.ino === after.ino &&
          before.size === after.size &&
          before.mtimeNs === after.mtimeNs &&
          before.ctimeNs === after.ctimeNs,
        'PATCH_FILE',
        fileMessage,
      );
    }
    return result;
  } catch {
    throw new Fault('PATCH_FILE', fileMessage);
  }
}

export const patchStates = {
  unsupported: '无法核对该格式或文件，请人工复核',
  incomplete: '未选齐原文件，需继续核对',
  different: '旧行相符，整份文件指纹不同',
  unbound: '旧行相符，作者未附整份文件指纹',
  match: '旧行和整份文件指纹相符',
  mismatch: '旧行与指定位置不符',
  missing: '未提供原文件',
} as const;
function report(
  source: 'snapshot' | 'workspace',
  reply: ReturnType<typeof readReply>,
  { state, items }: PatchCheck,
) {
  const { identity: id } = reply;
  const details = items.flatMap((item, i) =>
    item.state === 'match' || item.state === 'unbound'
      ? []
      : [
          '文件 ' +
            (i + 1) +
            (item.line ? ' 第 ' + item.line + ' 行' : '') +
            ' · ' +
            patchStates[item.state],
        ],
  );
  const note = [
    id.project + '/' + id.work + ' 第 ' + id.rev + ' 版答复 #' + id.event + ' · ' + id.digest,
    source === 'snapshot' ? '仅核对所选快照，当前版本和权限未知。' : '已在读取前后核对当前答复。',
    state === 'different' ? '原文件有差异，请保留本机改动。' : patchStates[state] + '。',
    ...(items.some((item) => item.state === 'different')
      ? ['请核实片段外变化是否影响本次修改，必要时更新补丁。']
      : []),
    ...(items.some((item) => item.state === 'mismatch')
      ? ['请复核冲突行和基准版本，再确认差异。']
      : []),
    ...(state === 'match' ? ['仍需核对原需求与保护项。'] : []),
    ...details,
    '未应用补丁，未验证运行效果，未验收。',
  ].join('\n');
  return { ...id, source, state, items, note };
}
export type PatchReport = ReturnType<typeof report>;

async function document(file: string, limit: number) {
  try {
    return await readJson(file, limit);
  } catch {
    throw new Fault('INPUT', 'Cannot read the selected JSON document.');
  }
}

export async function offlinePatch([action, ...argv]: string[]) {
  ensure(action === 'bind' || action === 'check', 'INPUT', usage);
  const { source, files } = options(argv, action === 'bind' ? '--answer' : '--from');
  if (action === 'bind') {
    const value = Answer.safeParse(await document(source, 2 * 1024 * 1024));
    ensure(
      value.success && value.data.kind === 'patch' && !value.data.bases,
      'PATCH_BIND',
      'Select an unbound patch answer.',
    );
    const result = await compare(value.data, files);
    ensure(
      result.state === 'unbound' && result.bases,
      'PATCH_BIND',
      (result.items.length
        ? result.items
            .flatMap((item, i) =>
              item.state === 'unbound'
                ? []
                : [
                    '文件 ' +
                      (i + 1) +
                      ' · ' +
                      patchStates[item.state] +
                      (item.line ? ' · 第 ' + item.line + ' 行' : ''),
                  ],
            )
            .join(' / ')
        : patchStates[result.state]) + '。未生成指纹。',
    );
    return Answer.parse({ ...value.data, bases: result.bases });
  }
  const reply = readReply(await document(source, 32 * 1024 * 1024));
  return report('snapshot', reply, await compare(reply.answer, files));
}

export function livePatch([action, ...argv]: string[]) {
  ensure(action === 'check', 'INPUT', usage);
  const { source, files } = options(argv, '--work');
  const work = Id.parse(source);
  return async (api: { result(id: string): Promise<unknown> }, project: string) => {
    const reply = readReply(await api.result(work));
    const message = 'Reopen the current patch answer in the requested project.';
    ensure(
      reply.identity.project === project && reply.identity.work === work,
      'PATCH_REPLY',
      message,
    );
    const result = await compare(reply.answer, files);
    const latest = readReply(await api.result(work));
    ensure(latest.version === reply.version, 'STALE', message, 409);
    return report('workspace', reply, result);
  };
}
