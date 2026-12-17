import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { readJson } from '../evidence.js';
import { executionStatus } from '../execution/index.js';
import { Workspace } from '../task.js';
import { LocalDatabase } from '../storage/database.js';
import { previewDevice, runDevice } from './index.js';

export const deviceHelp = `clinx device preview --file device.json
clinx device run --file device.json --approve DIGEST
clinx device status --work ID --id OP
Use --state DIR or CLINX_HOME for local receipts. Only use an explicitly selected test device.
Requires installed Android instrumentation and a consumer of android:emulator or android:hardware.
Hardware additionally requires an independently signed inventory. See docs/device.md.`;

export async function deviceCommand(args: string[], api?: Workspace): Promise<unknown> {
  const [command, ...flags] = args;
  if (!command || command === '--help' || command === 'help') return deviceHelp;
  if (!['preview', 'run', 'status'].includes(command)) throw Error('Unknown device command');
  const values = new Map<string, string>();
  const allowed =
    command === 'status'
      ? ['--work', '--id']
      : command === 'run'
        ? ['--file', '--approve']
        : ['--file'];
  while (flags.length) {
    const option = flags.shift()!,
      value = flags.shift();
    if (
      ![...allowed, '--state'].includes(option) ||
      !value ||
      value.startsWith('--') ||
      values.has(option)
    )
      throw Error('Invalid device options');
    values.set(option, value);
  }
  for (const name of allowed) if (!values.has(name)) throw Error('Missing ' + name);
  const scope = resolve(
    values.get('--state') || process.env.CLINX_HOME || join(homedir(), '.clinx'),
  );
  if (command === 'status') {
    const result = executionStatus(scope, values.get('--work')!, values.get('--id')!);
    if (!result) throw Error('Original device operation unavailable');
    return result;
  }
  const input = await readJson(values.get('--file')!);
  const local = api ? null : new LocalDatabase(scope);
  const active = api ?? new Workspace(local!, 'local', { mode: 'personal' });
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  try {
    if (command === 'preview') return await previewDevice(scope, active, input);
    return await runDevice(scope, active, input, values.get('--approve')!, {
      signal: controller.signal,
    });
  } finally {
    process.removeListener('SIGINT', abort);
    process.removeListener('SIGTERM', abort);
    await local?.close();
  }
}
