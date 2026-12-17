import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { executePlan, previewPlan } from './plan.js';
import {
  executionHistory,
  answerExecution,
  cancelExecution,
  execute,
  executionHosts,
  executionStatus,
  inspectOriginalTurn,
  listExecutions,
  previewExecution,
  releaseExecution,
} from './index.js';

export const executionHelp = `clinx execution hosts
clinx execution preview --work ID --file request.json
clinx execution plan --work ID --file plan.json
clinx execution run-plan --work ID --file plan.json --approve DIGEST
clinx execution run --work ID --file request.json --approve DIGEST
clinx execution list [--work ID] [--unknown] [--before N] [--limit N]
clinx execution history --work ID --id OP
clinx execution status --work ID --id OP
clinx execution cancel --work ID --id OP --approve DIGEST
clinx execution answer --work ID --id OP --approve DIGEST --question DIGEST --decision allow|deny
clinx execution inspect-host --work ID --file request.json --approve DIGEST
clinx execution release --work ID --id OP --approve DIGEST --review ORIGINAL_STOP_AND_EFFECTS_CHECK
Use --state DIRECTORY for private local receipts. Defaults to CLINX_HOME or ~/.clinx.
Run uses your OS account and trusted host settings. It is not a sandbox.
Only answer a current, exact request. Confirm original effects before releasing unknown work.`;

function readInput(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > 524288)
      throw Error('A regular request file of at most 512 KiB is required');
    return JSON.parse(readFileSync(fd, 'utf8'));
  } finally {
    closeSync(fd);
  }
}
export async function executionCommand(args: string[]): Promise<unknown> {
  const [action, ...tokens] = args;
  if (!action || action === 'help' || action === '--help') return executionHelp;
  const spec: Record<string, string[]> = {
    hosts: [],
    history: ['work', 'id'],
    plan: ['work', 'file'],
    'run-plan': ['work', 'file', 'approve'],
    preview: ['work', 'file'],
    run: ['work', 'file', 'approve'],
    status: ['work', 'id'],
    list: ['work', 'unknown', 'before', 'limit'],
    cancel: ['work', 'id', 'approve'],
    answer: ['work', 'id', 'approve', 'question', 'decision'],
    release: ['work', 'id', 'approve', 'review'],
    'inspect-host': ['work', 'file', 'approve'],
  };
  if (!Object.hasOwn(spec, action)) throw Error('Unknown execution command');
  const flags = new Map<string, string>();
  while (tokens.length) {
    const option = tokens.shift()!,
      name = option.slice(2);
    if (
      !option.startsWith('--') ||
      (!spec[action]!.includes(name) && name !== 'state') ||
      flags.has(name)
    )
      throw Error('Unexpected or repeated execution option');
    const value = name === 'unknown' ? 'yes' : tokens.shift();
    if (!value || value.startsWith('--')) throw Error('Missing value for ' + option);
    flags.set(name, value);
  }
  const take = (name: string) => {
    const value = flags.get(name);
    if (!value) throw Error('Missing --' + name);
    return value;
  };
  const scope = resolve(flags.get('state') || process.env.CLINX_HOME || join(homedir(), '.clinx'));
  if (action === 'hosts') return executionHosts;
  if (action === 'list')
    return listExecutions(scope, flags.get('work'), {
      unknownOnly: flags.has('unknown'),
      ...(flags.has('before') ? { before: Number(take('before')) } : {}),
      ...(flags.has('limit') ? { limit: Number(take('limit')) } : {}),
    });
  const work = take('work');
  if (action === 'history') return executionHistory(scope, work, take('id'));
  if (action === 'plan') return previewPlan(scope, work, readInput(take('file')));
  if (action === 'status') {
    const result = executionStatus(scope, work, take('id'));
    if (!result)
      throw Error('Original execution not found. Check the state directory and operation ID.');
    return result;
  }
  if (action === 'preview') return previewExecution(scope, work, readInput(take('file')));
  const approval = take('approve');
  if (action === 'answer') {
    const choice = take('decision');
    if (choice !== 'allow' && choice !== 'deny') throw Error('Choose allow or deny');
    return answerExecution(scope, work, take('id'), approval, take('question'), choice);
  }
  if (action === 'cancel') return cancelExecution(scope, work, take('id'), approval);
  if (action === 'release')
    return releaseExecution(scope, work, take('id'), approval, take('review'));
  const input = readInput(take('file'));
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once('SIGTERM', abort);
  process.once('SIGINT', abort);
  try {
    if (action === 'inspect-host')
      return await inspectOriginalTurn(scope, work, input, approval, { signal: controller.signal });
    return await (action === 'run-plan' ? executePlan : execute)(scope, work, input, approval, {
      signal: controller.signal,
    });
  } finally {
    process.removeListener('SIGTERM', abort);
    process.removeListener('SIGINT', abort);
  }
}
