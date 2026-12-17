import { spawn } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import { boundedPath, canonical, readBounded, sha256 } from './files.js';
import type { HostSessionPage } from './schema.js';

const PAGE = 25;
const MAX_OFFSET = 10000;
const sdkSchema = z.object({
  name: z.literal('@anthropic-ai/claude-agent-sdk'),
  version: z.string().regex(/^\d+\.\d+\.\d+(?:[-.][a-zA-Z0-9.-]+)?$/),
  exports: z.object({ '.': z.object({ default: z.literal('./sdk.mjs') }) }),
});
const cursorSchema = z.strictObject({
  version: z.literal(1),
  binding: z.string().regex(/^[a-f0-9]{64}$/),
  offset: z.number().int().positive().max(MAX_OFFSET),
});
const rowSchema = z.strictObject({
  sessionId: z.string().max(128),
  cwd: z.string().max(16384).nullable(),
  lastModified: z.number().int().nonnegative().max(8640000000000000),
  customTitle: z.string().max(400).nullable(),
  archived: z.boolean().nullable(),
});
const pageSchema = z.array(rowSchema).max(PAGE + 1);

/** The caller explicitly selects a trusted installed SDK package. No global
 * package search, installation, npm execution, SDK query or transcript parser.
 * Do not expose this selector to a browser request. */
export async function claudeSdkIdentity(directory: string) {
  if (!isAbsolute(directory))
    throw Error('Select an absolute trusted Claude Agent SDK package directory.');
  const root = await realpath(directory);
  if (!(await lstat(root)).isDirectory())
    throw Error('Select an installed Claude Agent SDK package directory.');
  const meta = sdkSchema.parse(
    JSON.parse(
      (await readBounded(await boundedPath(root, 'package.json'), 64 * 1024)).toString('utf8'),
    ),
  );
  const entry = await boundedPath(root, 'sdk.mjs');
  if (!(await lstat(entry)).isFile())
    throw Error('The selected Claude SDK entry is not a regular file.');
  return { root, entry, version: meta.version };
}
// Project only safe metadata inside the worker. In particular, the SDK's
// firstPrompt, summary, messages and tool content never cross this boundary.
const worker = String.raw`
import {pathToFileURL} from 'node:url';
const [entry,dir,offset]=process.argv.slice(1);
const sdk=await import(pathToFileURL(entry).href);
if(typeof sdk.listSessions!=='function')throw Error('Unsupported SDK metadata interface');
const rows=await sdk.listSessions({dir,limit:26,offset:Number(offset),includeWorktrees:false,includeProgrammatic:false});
if(!Array.isArray(rows)||rows.length>26)throw Error('Unexpected SDK metadata response');
const value=rows.map(row=>({
 sessionId:row.sessionId,
 cwd:typeof row.cwd==='string'?row.cwd:null,
 lastModified:row.lastModified,
 customTitle:typeof row.customTitle==='string'?Array.from(row.customTitle).slice(0,400).join(''):null,
 archived:typeof row.archived==='boolean'?row.archived:null,
}));
process.stdout.write(JSON.stringify(value));
`;
async function readPage(
  entry: string,
  directory: string,
  offset: number,
  environment: NodeJS.ProcessEnv,
) {
  return new Promise<unknown>((accept, reject) => {
    const child = spawn(
      process.execPath,
      ['--input-type=module', '--eval', worker, entry, directory, String(offset)],
      {
        cwd: tmpdir(),
        env: environment,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
      },
    );
    const chunks: Buffer[] = [];
    let bytes = 0,
      diagnosticBytes = 0,
      finished = false;
    const fail = (message: string) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      child.kill('SIGKILL');
      reject(Error(message));
    };
    const timer = setTimeout(() => fail('Claude SDK metadata read timed out.'), 15000);
    child.stdout.on('data', (data: Buffer) => {
      bytes += data.length;
      if (bytes > 512 * 1024) fail('Claude SDK metadata exceeded its output budget.');
      else chunks.push(data);
    });
    child.stderr.on('data', (data: Buffer) => {
      diagnosticBytes += data.length;
      if (diagnosticBytes > 64 * 1024) fail('Claude SDK metadata exceeded its diagnostic budget.');
    });
    child.once('error', () => fail('Cannot start the selected Claude SDK metadata reader.'));
    child.once('close', (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (code !== 0) {
        reject(Error('Claude SDK metadata read failed. Inspect the selected SDK locally.'));
        return;
      }
      try {
        accept(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Error('Claude SDK returned invalid metadata.'));
      }
    });
  });
}
export async function listClaudeSessions(
  directory: string,
  taskBinding: string,
  sdkDirectory: string,
  cursor?: string,
): Promise<HostSessionPage> {
  const sdk = await claudeSdkIdentity(sdkDirectory);
  // Bind the explicit SDK package and selected configuration location to the
  // cursor. The SDK runs as trusted local code; this is not an OS sandbox.
  const home = resolve(homedir()),
    config = resolve(process.env.CLAUDE_CONFIG_DIR ?? join(home, '.claude'));
  const binding = sha256(canonical({ directory, taskBinding, sdk, home, config }));
  let offset = 0;
  if (cursor) {
    let parsed;
    try {
      parsed = cursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
    } catch {
      throw Error('Invalid Claude metadata cursor. Reload the first page.');
    }
    if (parsed.binding !== binding)
      throw Error(
        'Claude metadata cursor belongs to another directory, task or SDK. Reload the first page.',
      );
    offset = parsed.offset;
  }
  const rows = pageSchema.parse(
    await readPage(sdk.entry, directory, offset, {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: home,
      CLAUDE_CONFIG_DIR: config,
      LANG: process.env.LANG ?? 'en_US.UTF-8',
      DISABLE_TELEMETRY: '1',
      DISABLE_AUTOUPDATER: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    }),
  );
  if (new Set(rows.map((row) => row.sessionId)).size !== rows.length)
    throw Error('Claude SDK returned duplicate session identities.');
  const sessions = rows
    .slice(0, PAGE)
    .filter(
      (row) =>
        row.cwd === directory &&
        /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(row.sessionId),
    )
    .map((row) => ({
      id: row.sessionId,
      title: row.customTitle?.trim() || row.sessionId,
      cwd: directory,
      updatedAt: Math.floor(row.lastModified / 1000),
      status: row.archived === true ? 'archived' : 'activity-unknown',
      selectable: row.archived !== true,
    }));
  const next = offset + PAGE;
  return {
    host: 'claude',
    directory,
    observedAt: new Date().toISOString(),
    sessions,
    nextCursor:
      rows.length > PAGE && next <= MAX_OFFSET
        ? Buffer.from(JSON.stringify({ version: 1, binding, offset: next })).toString('base64url')
        : null,
    note:
      'Read through the explicitly selected trusted Claude Agent SDK ' +
      sdk.version +
      ' in the local session store. Only exact-directory UUIDs, user-set titles and timestamps are returned; missing directory identities are omitted. SDK metadata may read transcript head/tail internally; clinx does not request messages or export first prompts or summaries. Activity, permissions and readiness are unknown. Offset pages can change as native sessions change. No session resumed or turn started. Empty results do not prove no sessions exist.',
  };
}
