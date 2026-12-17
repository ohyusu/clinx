import { lstat, mkdir, open, opendir, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import type { Stats } from 'node:fs';
import { z } from 'zod';
import {
  boundedPath,
  canonical,
  compareText,
  inside,
  readBounded,
  sha256,
  withLock,
  writeNew,
} from './files.js';
import { auditTeamBackupRecords, inspectTeamBackupIdentity, TeamStoreError } from './team-store.js';
import { auditTeamBackupCatalog } from './product-catalog.js';
import { auditTeamBackupArtifacts } from './product-team-artifacts.js';
import {
  teamBackupAuditSchema,
  teamBackupManifestSchema,
  teamBackupEnvelopeSchema,
} from './schema.js';

import {
  selectedTeamPostgres,
  snapshotPostgresTeam,
  initializePostgresTeam,
} from './team-postgres.js';

const LIMIT_FILES = 4096;
const LIMIT_BYTES = 256 * 1024 * 1024;
const LIMIT_DIRS = 8192;
const UUID = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const ID = '[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}';
const HASH = '[a-f0-9]{64}';
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
type Inventory = Pick<
  z.infer<typeof teamBackupManifestSchema>,
  'directories' | 'files' | 'totalBytes'
>;
const fail = (message: string): never => {
  throw new TeamStoreError(409, 'invalid_backup', message);
};
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const equal = (a: unknown, b: unknown) => canonical(a) === canonical(b);
function assertPrivate(info: Stats, kind: 'file' | 'directory') {
  const uid = process.getuid?.();
  if (
    (kind === 'file' ? !info.isFile() : !info.isDirectory()) ||
    info.isSymbolicLink() ||
    (info.mode & 0o077) !== 0 ||
    (uid !== undefined && info.uid !== uid)
  )
    return fail('Backup requires private regular files and directories owned by the current user.');
}
async function privateRoot(path: string) {
  const absolute = resolve(path);
  assertPrivate(await lstat(absolute), 'directory');
  return realpath(absolute);
}
async function syncDir(path: string) {
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
async function safeRead(root: string, path: string) {
  const file = await boundedPath(root, path);
  const before = await lstat(file);
  assertPrivate(before, 'file');
  const bytes = await readBounded(file);
  const after = await lstat(file);
  assertPrivate(after, 'file');
  if (
    before.dev !== after.dev ||
    before.ino !== after.ino ||
    before.size !== after.size ||
    before.mtimeMs !== after.mtimeMs ||
    before.ctimeMs !== after.ctimeMs
  )
    return fail('A file changed during backup inspection.');
  return bytes;
}
function shape(teamId: string, path: string, kind: 'file' | 'directory') {
  const catalog = '.clinx/product-catalog/spaces/' + teamId;
  const literal = catalog.replace(/\./g, '\\.');
  if (kind === 'directory')
    return [
      /^requirements(?:\/\.segments(?:\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,95})?)?$/,
      /^workspace-requests$/,
      /^\.clinx$/,
      /^\.clinx\/team-artifacts(?:\/(?:intents|manifests|blobs))?$/,
      /^\.clinx\/product-catalog(?:\/spaces)?$/,
      new RegExp('^' + literal + '(?:/transactions|/contributions(?:/' + UUID + ')?)?$'),
    ].some((re) => re.test(path));
  return [
    /^team\.json$/,
    new RegExp('^requirements/' + ID + '\\.json$'),
    new RegExp('^requirements/\\.segments/' + ID + '/' + HASH + '\\.json$'),
    new RegExp('^workspace-requests/' + UUID + '(?:\\.committed)?\\.json$'),
    new RegExp('^' + literal + '/index\\.json$'),
    new RegExp('^' + literal + '/transactions/' + UUID + '\\.json$'),
    new RegExp(
      '^' + literal + '/contributions/' + UUID + '/' + UUID + '\\.(?:proposal|rejection)\\.json$',
    ),
    new RegExp('^\\.clinx/team-artifacts/(?:intents|manifests)/' + UUID + '\\.json$'),
    new RegExp('^\\.clinx/team-artifacts/blobs/' + HASH + '$'),
  ].some((re) => re.test(path));
}
const transient = /^\.(?:clinx-(?:write|team)|catalog)-[a-f0-9-]{36}\.tmp$/;
/** Only the owning team namespace is in scope. Arbitrary root files, local
 * workspaces, other catalog spaces, logs and connection secrets are not copied.
 * Within the selected trees, unknown entries are errors, not silently skipped. */
async function inventory(
  root: string,
  teamId: string,
  strict: boolean,
  copy?: (file: Inventory['files'][number], bytes: Buffer) => Promise<void>,
): Promise<Inventory> {
  const directories: string[] = [],
    files: Inventory['files'] = [];
  let totalBytes = 0;
  const identities = new Set<string>();
  function unique(path: string) {
    const folded = path.toLowerCase();
    if (identities.has(folded)) return fail('Backup contains ambiguous case-folded paths.');
    identities.add(folded);
  }
  async function directory(path: string) {
    if (!shape(teamId, path, 'directory'))
      return fail('Unexpected directory inside the selected team store.');
    const target = await boundedPath(root, path);
    assertPrivate(await lstat(target), 'directory');
    unique(path);
    directories.push(path);
    if (directories.length > LIMIT_DIRS) return fail('Team backup exceeds its directory budget.');
    const children = await opendir(target);
    for await (const entry of children) {
      const relative = path + '/' + entry.name;
      if (!strict && transient.test(entry.name)) {
        assertPrivate(await lstat(await boundedPath(root, relative)), 'file');
        continue;
      }
      if (entry.isDirectory()) await directory(relative);
      else if (entry.isFile()) await file(relative);
      else return fail('Links and special files are not supported in a team backup.');
    }
  }
  async function file(path: string) {
    if (!shape(teamId, path, 'file'))
      return fail('Unexpected file inside the selected team store.');
    unique(path);
    const bytes = await safeRead(root, path);
    totalBytes += bytes.length;
    if (files.length >= LIMIT_FILES || totalBytes > LIMIT_BYTES)
      return fail('Team backup exceeds its bounded file or byte budget.');
    const entry = { path, size: bytes.length, sha256: sha256(bytes) };
    files.push(entry);
    await copy?.(entry, bytes);
  }
  async function optionalDir(path: string) {
    try {
      await lstat(await boundedPath(root, path));
    } catch (error) {
      if (missing(error)) return;
      throw error;
    }
    await directory(path);
  }
  if (strict) {
    // Validate every data entry, including parent directories. No unrelated
    // files are accepted in a backup payload.
    for await (const entry of await opendir(root)) {
      if (entry.isDirectory()) await directory(entry.name);
      else if (entry.isFile()) await file(entry.name);
      else return fail('Unexpected backup payload entry.');
    }
  } else {
    await file('team.json');
    await directory('requirements');
    await optionalDir('workspace-requests');
    for (const path of ['.clinx', '.clinx/product-catalog', '.clinx/product-catalog/spaces']) {
      try {
        assertPrivate(await lstat(await boundedPath(root, path)), 'directory');
        unique(path);
        directories.push(path);
      } catch (error) {
        if (!missing(error)) throw error;
      }
    }
    await optionalDir('.clinx/team-artifacts');
    await optionalDir('.clinx/product-catalog/spaces/' + teamId);
  }
  if (!files.some((file) => file.path === 'team.json') || !directories.includes('requirements'))
    return fail('Team backup is missing the original state or requirement directory.');
  return {
    directories: directories.sort(compareText),
    files: files.sort((a, b) => compareText(a.path, b.path)),
    totalBytes,
  };
}
async function audit(root: string, teamId: string, inventory: Inventory) {
  const paths = inventory.files.map((file) => file.path);
  const team = await auditTeamBackupRecords(root, paths);
  if (team.teamId !== teamId) return fail('Backup team identity does not match the manifest.');
  return teamBackupAuditSchema.parse({
    team,
    catalog: await auditTeamBackupCatalog(root, teamId, paths),
    artifacts: await auditTeamBackupArtifacts(root, paths),
  });
}
async function targetPath(source: string, destination: string) {
  const absolute = resolve(destination),
    parent = await realpath(dirname(absolute));
  const target = join(parent, basename(absolute));
  if (inside(source, target) || inside(target, source))
    return fail('Backup or recovery destination must be separate from the original directory.');
  return target;
}
async function makeTree(root: string, directories: string[]) {
  for (const path of [...directories].sort(
    (a, b) => a.split('/').length - b.split('/').length || compareText(a, b),
  )) {
    await mkdir(await boundedPath(root, path, true), { mode: 0o700 });
  }
}
async function syncTree(root: string, directories: string[]) {
  for (const path of [...directories].sort(
    (a, b) => b.split('/').length - a.split('/').length || compareText(a, b),
  ))
    await syncDir(await boundedPath(root, path));
  await syncDir(root);
}
async function copyOne(source: string, destination: string, entry: Inventory['files'][number]) {
  const bytes = await safeRead(source, entry.path);
  if (bytes.length !== entry.size || sha256(bytes) !== entry.sha256)
    return fail('Original bytes no longer match the reviewed backup inventory.');
  await writeNew(await boundedPath(destination, entry.path, true), bytes);
}
/** Database backups materialize one consistent, bounded snapshot as an
 * offline verified backup, never as a live filesystem replica. */
async function createDatabaseBackup(
  root: string,
  target: string,
  binding: NonNullable<Awaited<ReturnType<typeof selectedTeamPostgres>>>,
) {
  const records = await snapshotPostgresTeam(root, binding);
  if (!records.has('team.json')) return fail('The database snapshot has no original team state.');
  const directories = new Set<string>(['requirements', '.clinx']);
  for (const key of records.keys()) {
    if (!shape(binding.workspaceId, key, 'file'))
      return fail('Unexpected database record in the selected team.');
    let parent = dirname(key);
    while (parent !== '.') {
      if (!shape(binding.workspaceId, parent, 'directory'))
        return fail('Unexpected backup directory.');
      directories.add(parent);
      parent = dirname(parent);
    }
  }
  await mkdir(target, { mode: 0o700 });
  const data = join(target, 'data');
  await mkdir(data, { mode: 0o700 });
  await makeTree(data, [...directories]);
  for (const [path, bytes] of records) await writeNew(await boundedPath(data, path, true), bytes);
  const retained = await inventory(data, binding.workspaceId, true);
  if (
    retained.files.length !== records.size ||
    retained.files.some((entry) => sha256(records.get(entry.path)!) !== entry.sha256)
  )
    return fail('Database backup does not match the original snapshot.');
  const summary = await audit(data, binding.workspaceId, retained);
  const manifest = teamBackupManifestSchema.parse({
    format: 1,
    teamId: binding.workspaceId,
    createdAt: new Date().toISOString(),
    ...retained,
    audit: summary,
  });
  const digest = sha256(canonical(manifest));
  await syncTree(data, retained.directories);
  await writeNew(
    join(target, 'manifest.json'),
    JSON.stringify({ manifest, digest }, null, 2) + '\n',
  );
  await syncDir(target);
  await syncDir(dirname(target));
  return {
    state: 'backed-up' as const,
    backup: target,
    digest,
    teamId: binding.workspaceId,
    files: retained.files.length,
    bytes: retained.totalBytes,
    audit: summary,
  };
}

/** One participating-writer lock across identity, catalog, requirements,
 * contributions and artifact stores. Publication uses the manifest as commit
 * point; partial destination directories are intentionally never reused. */
export async function createTeamBackup(directory: string, destination: string) {
  const root = await privateRoot(directory),
    target = await targetPath(root, destination);
  const postgres = await selectedTeamPostgres(root);
  if (postgres) return createDatabaseBackup(root, target, postgres);
  // Refuse an uninitialized or unsafe team root before attempting the lock.
  await inspectTeamBackupIdentity(root);
  assertPrivate(await lstat(await boundedPath(root, '.clinx')), 'directory');
  return withLock(root, async () => {
    const identity = await inspectTeamBackupIdentity(root),
      teamId = identity.teamId;
    const initial = await inventory(root, teamId, false),
      summary = await audit(root, teamId, initial);
    // Exclusive directory creation refuses any existing destination. A failed
    // copy leaves an incomplete, private backup without a committed manifest.
    await mkdir(target, { mode: 0o700 });
    const data = join(target, 'data');
    await mkdir(data, { mode: 0o700 });
    await makeTree(data, initial.directories);
    for (const entry of initial.files) await copyOne(root, data, entry);
    const retained = await inventory(data, teamId, true);
    if (
      !equal(retained, initial) ||
      !equal(await inventory(root, teamId, false), initial) ||
      !equal(await audit(data, teamId, retained), summary)
    )
      return fail('Backup snapshot changed or failed semantic validation.');
    const manifest = teamBackupManifestSchema.parse({
      format: 1,
      teamId,
      createdAt: new Date().toISOString(),
      ...initial,
      audit: summary,
    });
    const digest = sha256(canonical(manifest));
    await syncTree(data, initial.directories);
    await writeNew(
      join(target, 'manifest.json'),
      JSON.stringify({ manifest, digest }, null, 2) + '\n',
    );
    await syncDir(target);
    await syncDir(dirname(target));
    return {
      state: 'backed-up' as const,
      backup: target,
      digest,
      teamId,
      files: initial.files.length,
      bytes: initial.totalBytes,
      audit: summary,
    };
  });
}
async function verify(directory: string, expected?: string) {
  const root = await privateRoot(directory);
  const entries = [];
  for await (const entry of await opendir(root)) entries.push(entry.name);
  if (!equal(entries.sort(compareText), ['data', 'manifest.json']))
    return fail('Backup is incomplete or contains unexpected top-level entries.');
  const envelope = teamBackupEnvelopeSchema.parse(
    JSON.parse((await safeRead(root, 'manifest.json')).toString('utf8')),
  );
  const { manifest, digest } = envelope;
  if (
    digest !== sha256(canonical(manifest)) ||
    (expected !== undefined && digest !== digestSchema.parse(expected))
  )
    return fail('Backup manifest digest does not match the reviewed identity.');
  const data = await privateRoot(await boundedPath(root, 'data'));
  const actual = await inventory(data, manifest.teamId, true);
  if (
    !equal(actual, {
      directories: manifest.directories,
      files: manifest.files,
      totalBytes: manifest.totalBytes,
    })
  )
    return fail('Backup bytes, paths or file inventory do not match the manifest.');
  const summary = await audit(data, manifest.teamId, actual);
  if (!equal(summary, manifest.audit))
    return fail('Backup stored-domain audit does not match the manifest.');
  return { root, data, manifest, digest, summary };
}
export async function verifyTeamBackup(directory: string) {
  const result = await verify(directory);
  return {
    state: 'verified' as const,
    backup: result.root,
    digest: result.digest,
    teamId: result.manifest.teamId,
    files: result.manifest.files.length,
    bytes: result.manifest.totalBytes,
    audit: result.summary,
  };
}
/** A restore never overwrites an existing directory or starts a server.
 * Publish team.json last, after all other exact files and directories are
 * present. No successful restore can expose a partial catalog as initialized. */
export async function restoreTeamBackup(
  directory: string,
  destination: string,
  expectedDigest: string,
  options: { postgres?: boolean } = {},
) {
  const result = await verify(directory, expectedDigest),
    target = await targetPath(result.root, destination);
  if (options.postgres) {
    // Refuse an existing target before reading potentially private backup bytes.
    try {
      await lstat(target);
      return fail('Restore requires a fresh destination.');
    } catch (error) {
      if (!missing(error)) throw error;
    }
    const records = new Map<string, Buffer>();
    for (const entry of result.manifest.files) {
      const bytes = await safeRead(result.data, entry.path);
      if (bytes.length !== entry.size || sha256(bytes) !== entry.sha256)
        return fail('Original backup bytes changed before database restore.');
      records.set(entry.path, bytes);
    }
    const retained = await verify(result.root, result.digest);
    if (!equal(retained.manifest, result.manifest))
      return fail('Backup changed before database restore.');
    await initializePostgresTeam(target, result.manifest.teamId, records);
    const binding = await selectedTeamPostgres(target);
    if (!binding) return fail('Database restore binding is unavailable.');
    const actual = await snapshotPostgresTeam(target, binding);
    if (
      actual.size !== records.size ||
      [...records].some(([key, bytes]) => !actual.get(key)?.equals(bytes))
    )
      return fail('Restored database differs from the reviewed snapshot. Do not serve it.');
    return {
      state: 'restored' as const,
      destination: target,
      digest: result.digest,
      teamId: result.manifest.teamId,
      files: records.size,
      bytes: result.manifest.totalBytes,
      audit: result.summary,
      serverStarted: false,
    };
  }
  await mkdir(target, { mode: 0o700 });
  await makeTree(target, result.manifest.directories);
  const team = result.manifest.files.find((file) => file.path === 'team.json')!;
  for (const entry of result.manifest.files)
    if (entry !== team) await copyOne(result.data, target, entry);
  // Reverify every copied file and the backup itself before exposing state.
  for (const entry of result.manifest.files) {
    if (entry === team) continue;
    const bytes = await safeRead(target, entry.path);
    if (bytes.length !== entry.size || sha256(bytes) !== entry.sha256)
      return fail('Restored bytes do not match the reviewed backup.');
  }
  const retained = await verify(result.root, result.digest);
  if (!equal(retained.manifest, result.manifest))
    return fail('Backup changed before restore publication.');
  await syncTree(target, result.manifest.directories);
  await copyOne(result.data, target, team);
  await syncDir(target);
  await syncDir(dirname(target));
  const actual = await inventory(target, result.manifest.teamId, true);
  if (
    !equal(actual, {
      directories: result.manifest.directories,
      files: result.manifest.files,
      totalBytes: result.manifest.totalBytes,
    }) ||
    !equal(await audit(target, result.manifest.teamId, actual), result.summary)
  )
    return fail('Restored store failed final validation. Do not serve it.');
  return {
    state: 'restored' as const,
    destination: target,
    digest: result.digest,
    teamId: result.manifest.teamId,
    files: actual.files.length,
    bytes: actual.totalBytes,
    audit: result.summary,
    serverStarted: false,
  };
}
