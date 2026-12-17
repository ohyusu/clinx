import { randomUUID } from 'node:crypto';
import {
  link,
  lstat,
  mkdir,
  open,
  opendir,
  realpath,
  rename,
  rmdir,
  unlink,
} from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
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
import { CliError } from './output.js';
import {
  buildProductResourceSkillFiles,
  type ProductResourceSkillSource,
} from './product-resource-skill.js';
import { portableSkillPath } from './skill-bundle.js';
import {
  applyFileChanges,
  equal,
  optionalFile,
  bundledSkillNames as skillNames,
} from './install-files.js';

// Catalog Skills share the installer, lock, before-image backups and CAS writes
// with the packaged Skills. The record claims only files actually created by
// this installer, never a matching unrecorded directory or files.
const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const catalogSkillRecordSchema = z.strictObject({
  schemaVersion: z.literal(1),
  resourceId: z.uuid(),
  revision: z.number().int().positive(),
  digest: hashSchema,
  connectionDigest: hashSchema.nullable(),
  files: z
    .array(z.strictObject({ path: z.string(), sha256: hashSchema }))
    .min(1)
    .max(65),
});

const skillRecordPath = (name: string) => '.clinx/install/resources/' + name + '.json';
const resourceSkillPath = (name: string) => '.agents/skills/' + name;
const conflict = (message: string) =>
  new CliError(
    'INSTALLATION_CONFLICT',
    message,
    'Inspect the target and ownership record. User files are never taken over or forcibly overwritten.',
  );

function parseCatalogSkillRecord(bytes: Buffer | null) {
  const record = bytes ? catalogSkillRecordSchema.parse(JSON.parse(bytes.toString('utf8'))) : null;
  if (record) {
    const paths = record.files.map((file) => file.path);
    if (
      !paths.includes('SKILL.md') ||
      new Set(paths.map((path) => path.toLowerCase())).size !== paths.length ||
      paths.some(
        (path) =>
          path !== 'SKILL.md' &&
          (!portableSkillPath(path) || path.split('/')[0]!.toLowerCase() === 'skill.md'),
      ) ||
      paths.some((path) =>
        paths.some((other) => other.toLowerCase().startsWith(path.toLowerCase() + '/')),
      )
    )
      throw conflict('Invalid Skill ownership manifest.');
  }
  return record;
}

async function readCatalogSkillRecord(root: string, name: string) {
  const path = skillRecordPath(name);
  const bytes = await optionalFile(root, path);
  if (bytes && (await lstat(await boundedPath(root, path))).nlink !== 1)
    throw conflict('Shared-link Skill ownership record.');
  return { bytes, record: parseCatalogSkillRecord(bytes) };
}

async function directoryInfo(root: string, path: string) {
  try {
    const info = await lstat(await boundedPath(root, path, true));
    if (!info.isDirectory()) throw conflict('Not a real Skill directory: ' + path);
    return info;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function checkSibling(root: string, path: string, name: string) {
  if (!(await directoryInfo(root, path))) return;
  const dir = await opendir(await boundedPath(root, path));
  let count = 0;
  for await (const entry of dir) {
    if (++count > 4096)
      throw conflict('Skill directory has too many entries for bounded inspection.');
    if (entry.name.toLowerCase() === name.toLowerCase() && entry.name !== name)
      throw conflict('A case-folded Skill path is already present: ' + entry.name);
  }
}

async function skillInventory(
  root: string,
  target: string,
  aliases: ReadonlySet<string> = new Set(),
) {
  const exists = Boolean(await directoryInfo(root, target));
  const files = new Map<string, Buffer>();
  const directories: string[] = [];
  let count = 0,
    bytes = 0;
  async function scan(prefix: string, depth: number) {
    if (depth > 12) throw conflict('Skill tree is too deep.');
    const dir = await opendir(await boundedPath(root, target + prefix));
    for await (const entry of dir) {
      if (++count > 1024) throw conflict('Skill tree has too many entries.');
      const path = prefix + '/' + entry.name;
      const info = await lstat(await boundedPath(root, target + path));
      if (info.isDirectory()) {
        directories.push(path.slice(1));
        await scan(path, depth + 1);
      } else if (
        info.isFile() &&
        (info.nlink === 1 || (info.nlink === 2 && aliases.has(target + path)))
      ) {
        const content = await readBounded(await boundedPath(root, target + path), 64 * 1024);
        bytes += content.length;
        if (bytes > 256 * 1024) throw conflict('Skill tree exceeds the bounded inspection budget.');
        files.set(path.slice(1), content);
      } else throw conflict('Non-regular or shared-link entry in Skill tree: ' + path.slice(1));
    }
  }
  if (exists) await scan('', 0);
  return { exists, files, directories: directories.sort(compareText) };
}

function resourceSkillBinding(
  resource: ProductResourceSkillSource,
  digest: string,
  connectionDigest: string | null,
) {
  const { name, entries } = buildProductResourceSkillFiles(resource, digest);
  if (skillNames.some((reserved) => reserved === name))
    throw conflict('The Skill name is reserved for the packaged Clinx installation.');
  projectionNameSchema.parse(name);
  const desired = new Map(
    entries.map(({ path, contents }) => [path.slice(name.length + 1), contents]),
  );
  const record = catalogSkillRecordSchema.parse({
    schemaVersion: 1,
    resourceId: resource.id,
    revision: resource.revision,
    digest,
    connectionDigest,
    files: [...desired]
      .sort(([a], [b]) => compareText(a, b))
      .map(([path, bytes]) => ({ path, sha256: sha256(bytes) })),
  });
  return { name, desired, record };
}

async function catalogSkillPlan(
  root: string,
  binding: ReturnType<typeof resourceSkillBinding>,
  permitPending = false,
) {
  const { name, desired, record } = binding;
  const target = resourceSkillPath(name);
  if (!permitPending && (await readPendingProjection(root, name)))
    throw conflict('A previous Skill operation needs recovery. Open the local Skill manager.');
  await checkSibling(root, '.agents/skills', name);
  await checkSibling(root, '.clinx/install/resources', name + '.json');
  const saved = await readCatalogSkillRecord(root, name);
  if (
    saved.record &&
    (saved.record.resourceId !== record.resourceId ||
      saved.record.connectionDigest !== record.connectionDigest)
  )
    throw conflict('This Skill name is already bound to another resource or team connection.');
  const inventory = await skillInventory(root, target);
  if (!saved.record && inventory.exists)
    throw conflict('An unowned Skill directory already exists: ' + target);
  const previous = new Map(saved.record?.files.map((file) => [file.path, file.sha256]) ?? []);
  // Never add files to a tree with unrecorded content or change spelling of
  // directory components implicitly on case-insensitive filesystems.
  for (const [path, bytes] of inventory.files) {
    if (previous.get(path) !== sha256(bytes))
      throw conflict('A Skill file is unowned or locally modified: ' + target + '/' + path);
  }
  const spellings = new Map<string, string>();
  const addSpelling = (path: string) => {
    const parts = path.split('/');
    for (let index = 1; index <= parts.length; index++) {
      const prefix = parts.slice(0, index).join('/');
      const prior = spellings.get(prefix.toLowerCase());
      if (prior !== undefined && prior !== prefix)
        throw conflict('Case-folded Skill path conflict: ' + target + '/' + prefix);
      spellings.set(prefix.toLowerCase(), prefix);
    }
  };
  for (const path of [...inventory.directories, ...inventory.files.keys(), ...desired.keys()])
    addSpelling(path);
  for (const path of desired.keys()) {
    if (
      inventory.directories.includes(path) ||
      [...inventory.files.keys()].some((file) => path.startsWith(file + '/'))
    )
      throw conflict(
        'A file/directory change requires manual reconciliation: ' + target + '/' + path,
      );
  }
  const changes = [...new Set([...desired.keys(), ...previous.keys()])]
    .sort(compareText)
    .map((path) => ({
      path: target + '/' + path,
      before: inventory.files.get(path) ?? null,
      after: desired.get(path) ?? null,
    }));
  const afterRecord = Buffer.from(JSON.stringify(record, null, 2) + '\n');
  const files = changes.map(({ path, before, after }) => ({
    path,
    action: equal(before, after)
      ? ('unchanged' as const)
      : !after
        ? ('remove' as const)
        : !before
          ? ('create' as const)
          : ('update' as const),
    beforeSha256: before ? sha256(before) : null,
    afterSha256: after ? sha256(after) : null,
  }));
  const preview = {
    workspaceRoot: root,
    target,
    resourceId: record.resourceId,
    revision: record.revision,
    resourceDigest: record.digest,
    connectionDigest: record.connectionDigest,
    recordedRevision: saved.record?.revision ?? null,
    files,
    outputVerified: Boolean(
      saved.record &&
      saved.record.digest === record.digest &&
      inventory.exists &&
      files.every((file) => file.action === 'unchanged'),
    ),
    hostDiscovery: 'not-checked' as const,
    executed: false as const,
  };
  const before = projectionImage(
    inventory.exists,
    inventory.directories,
    inventory.files,
    saved.bytes,
  );
  const after = projectionImage(
    true,
    [...new Set([...inventory.directories, ...parentDirectories(desired.keys())])],
    desired,
    afterRecord,
  );
  validateProjectionImage(projectionImageSchema.parse(before), false);
  validateProjectionImage(projectionImageSchema.parse(after), true);
  return {
    preview: {
      ...preview,
      previewDigest: sha256(
        canonical({
          ...preview,
          recordBefore: saved.bytes ? sha256(saved.bytes) : null,
          recordAfter: sha256(afterRecord),
          existingDirectories: inventory.directories,
          directoryExists: inventory.exists,
        }),
      ),
    },
    changes: [
      ...changes,
      { path: skillRecordPath(name), before: saved.bytes, after: afterRecord },
    ].filter((change) => !equal(change.before, change.after)),
    before,
    after,
  };
}

/** An explicit version-pinned operation on the current workspace only.
 * No Skill code runs; file verification is not host discovery or task use.
 * The source loader is invoked again under the same writer lock before apply.
 */
export async function projectResourceSkill(
  root: string,
  load: () => Promise<{
    resource: ProductResourceSkillSource;
    digest: string;
    connectionDigest: string | null;
  }>,
  expectedPreviewDigest?: string,
) {
  root = await realpath(root);
  const prepare = async () => {
    const { resource, digest, connectionDigest } = await load();
    return catalogSkillPlan(root, resourceSkillBinding(resource, digest, connectionDigest));
  };
  const initial = await prepare();
  if (expectedPreviewDigest === undefined)
    return { ...initial.preview, applied: false, backup: null };
  if (expectedPreviewDigest !== initial.preview.previewDigest)
    throw conflict('The Skill preview changed. Review it again.');
  return withLock(root, async () => {
    const plan = await prepare();
    if (expectedPreviewDigest !== plan.preview.previewDigest)
      throw conflict('The Skill preview changed before apply.');
    if (!plan.changes.length && plan.preview.outputVerified)
      return { ...plan.preview, applied: true, backup: null };
    const name = plan.preview.target.slice('.agents/skills/'.length);
    const pending = await beginProjection(
      root,
      name,
      'project',
      plan.preview.previewDigest,
      plan.before,
      plan.after,
    );
    let verified: typeof plan.preview | undefined;
    const backup = await resolveProjection(
      root,
      pending,
      'committed',
      async () => {
        const selected = await load();
        const actual = await catalogSkillPlan(
          root,
          resourceSkillBinding(selected.resource, selected.digest, selected.connectionDigest),
          true,
        );
        if (
          !actual.preview.outputVerified ||
          actual.changes.length ||
          actual.preview.resourceDigest !== plan.preview.resourceDigest ||
          actual.preview.connectionDigest !== plan.preview.connectionDigest
        )
          throw conflict('The installed bytes or source changed before verification.');
        verified = actual.preview;
      },
      true,
    );
    if (!verified) throw conflict('The verified Skill output is unavailable.');
    return { ...verified, applied: true, backup };
  });
}

// A published, version-bound before/after image is the durable operation
// boundary. The journal is private, bounded and written before touching the
// host tree. A lost process or response never authorizes blind replay.
const projectionNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .refine(
    (name) =>
      !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(name) &&
      !skillNames.some((reserved) => reserved === name),
  );
const projectionFilePath = (path: string) =>
  path === 'SKILL.md' ||
  (portableSkillPath(path) && path.split('/')[0]!.toLowerCase() !== 'skill.md');
const projectionData = z
  .string()
  .max(88 * 1024)
  .refine((value) => {
    const bytes = Buffer.from(value, 'base64');
    return bytes.length <= 64 * 1024 && bytes.toString('base64') === value;
  });
const projectionImageSchema = z.strictObject({
  exists: z.boolean(),
  directories: z
    .array(
      z
        .string()
        .refine(
          (path) => portableSkillPath(path) && path.split('/')[0]!.toLowerCase() !== 'skill.md',
        ),
    )
    .max(1024),
  files: z
    .array(z.strictObject({ path: z.string().refine(projectionFilePath), data: projectionData }))
    .max(65),
  record: projectionData.nullable(),
});
type ProjectionImage = z.infer<typeof projectionImageSchema>;
const projectionJournalSchema = z.strictObject({
  version: z.literal(1),
  id: z.uuid(),
  root: z.string().min(1),
  name: projectionNameSchema,
  kind: z.enum(['project', 'remove']),
  previewDigest: hashSchema,
  createdAt: z.string().datetime(),
  before: projectionImageSchema,
  after: projectionImageSchema,
});
type ProjectionJournal = z.infer<typeof projectionJournalSchema>;
const projectionEnvelopeSchema = z.strictObject({
  journal: projectionJournalSchema,
  digest: hashSchema,
});
type ProjectionEnvelope = z.infer<typeof projectionEnvelopeSchema>;
type ProjectionOutcome = 'committed' | 'rolled-back';
const pendingDirectory = '.clinx/install/resource-pending';
const historyDirectory = '.clinx/install/resource-history';
const pendingPath = (name: string) => pendingDirectory + '/' + name + '.json';
const historyPath = (id: string) => historyDirectory + '/' + id + '.json';
const stagingDirectory = (journal: ProjectionJournal) =>
  '.clinx/install/resource-staging/' + journal.id;
const stagePath = (journal: ProjectionJournal, path: string) =>
  stagingDirectory(journal) + '/' + sha256(path) + '.bin';
const decode = (data: string | null) => (data === null ? null : Buffer.from(data, 'base64'));
const encode = (bytes: Buffer | null) => (bytes === null ? null : bytes.toString('base64'));
const sameImage = (a: ProjectionImage, b: ProjectionImage) => canonical(a) === canonical(b);

function parentDirectories(paths: Iterable<string>) {
  const parents = new Set<string>();
  for (const path of paths) {
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++) parents.add(parts.slice(0, i).join('/'));
  }
  return [...parents].sort(compareText);
}
function projectionImage(
  exists: boolean,
  directories: string[],
  files: Map<string, Buffer>,
  record: Buffer | null,
): ProjectionImage {
  return {
    exists,
    directories: [...directories].sort(compareText),
    files: [...files]
      .sort(([a], [b]) => compareText(a, b))
      .map(([path, bytes]) => ({ path, data: encode(bytes)! })),
    record: encode(record),
  };
}
function imageFiles(image: ProjectionImage) {
  return new Map(image.files.map((file) => [file.path, decode(file.data)!]));
}
function validateProjectionImage(image: ProjectionImage, complete: boolean) {
  const paths = image.files.map((file) => file.path);
  const dirs = new Set(image.directories);
  const all = [...image.directories, ...paths];
  const record = parseCatalogSkillRecord(decode(image.record));
  const expected = new Map(record?.files.map((file) => [file.path, file.sha256]) ?? []);
  if (
    (!image.exists && all.length) ||
    new Set(all.map((path) => path.toLowerCase())).size !== all.length ||
    parentDirectories(all).some((path) => !dirs.has(path)) ||
    image.files.some((file) => expected.get(file.path) !== sha256(decode(file.data)!)) ||
    image.files.reduce((sum, file) => sum + decode(file.data)!.length, 0) > 256 * 1024 ||
    (complete && record && (!image.exists || expected.size !== paths.length))
  )
    throw conflict('Invalid Skill operation image. Preserve the journal and inspect it locally.');
  return record;
}
function validateProjection(root: string, envelope: ProjectionEnvelope) {
  const { journal, digest } = envelope;
  if (journal.root !== root || sha256(canonical(journal)) !== digest)
    throw conflict('The Skill operation journal does not match this workspace or its digest.');
  const before = validateProjectionImage(journal.before, false);
  const after = validateProjectionImage(journal.after, true);
  if (
    (journal.kind === 'project' && (!after || (!before && journal.before.exists))) ||
    (journal.kind === 'remove' && (!before || after !== null)) ||
    (before &&
      after &&
      (before.resourceId !== after.resourceId ||
        before.connectionDigest !== after.connectionDigest))
  )
    throw conflict('Inconsistent Skill operation ownership.');
}
async function syncProjectionDirectory(root: string, relative: string) {
  const dir = await open(await boundedPath(root, relative), 'r');
  try {
    await dir.sync();
  } finally {
    await dir.close();
  }
}
async function ensureProjectionDirectory(root: string, relative: string) {
  // Make newly created directory entries durable before publishing a journal or
  // any host file. Existing directories are never chmodded or taken over.
  const parts = relative.split('/');
  for (let i = 1; i <= parts.length; i++) {
    const path = parts.slice(0, i).join('/');
    if (!(await directoryInfo(root, path))) {
      await mkdir(await boundedPath(root, path, true), { mode: 0o700 });
      await syncProjectionDirectory(root, i === 1 ? '.' : parts.slice(0, i - 1).join('/'));
    }
  }
}
async function readPendingProjection(root: string, name: string) {
  await checkSibling(root, pendingDirectory, name + '.json');
  const bytes = await optionalFile(root, pendingPath(name));
  if (!bytes) return null;
  if (bytes.length > 1024 * 1024) throw conflict('Skill operation journal exceeds its size limit.');
  const envelope = projectionEnvelopeSchema.parse(JSON.parse(bytes.toString('utf8')));
  if (envelope.journal.name !== name) throw conflict('Skill operation journal identity changed.');
  validateProjection(root, envelope);
  return { envelope, bytes };
}
async function beginProjection(
  root: string,
  name: string,
  kind: ProjectionJournal['kind'],
  previewDigest: string,
  before: ProjectionImage,
  after: ProjectionImage,
) {
  const journal = projectionJournalSchema.parse({
    version: 1,
    id: randomUUID(),
    root,
    name,
    kind,
    previewDigest,
    createdAt: new Date().toISOString(),
    before,
    after,
  });
  const envelope = { journal, digest: sha256(canonical(journal)) };
  validateProjection(root, envelope);
  const bytes = Buffer.from(JSON.stringify(envelope) + '\n');
  if (bytes.length > 1024 * 1024) throw conflict('Skill operation journal exceeds its size limit.');
  await ensureProjectionDirectory(root, pendingDirectory);
  await writeNew(await boundedPath(root, pendingPath(name), true), bytes);
  await syncProjectionDirectory(root, pendingDirectory);
  return { envelope, bytes };
}
type PendingProjection = NonNullable<Awaited<ReturnType<typeof readPendingProjection>>>;
function fullProjectionFiles(journal: ProjectionJournal, image: ProjectionImage) {
  const target = resourceSkillPath(journal.name);
  return new Map<string, Buffer | null>([
    ...image.files.map((file) => [target + '/' + file.path, decode(file.data)] as const),
    [skillRecordPath(journal.name), decode(image.record)],
  ]);
}
function imagePaths(journal: ProjectionJournal) {
  return [
    ...new Set([
      ...fullProjectionFiles(journal, journal.before).keys(),
      ...fullProjectionFiles(journal, journal.after).keys(),
    ]),
  ].sort(compareText);
}
async function stageEvidence(root: string, journal: ProjectionJournal) {
  const before = fullProjectionFiles(journal, journal.before),
    after = fullProjectionFiles(journal, journal.after);
  const aliases = new Set<string>();
  const stages: { path: string; sha256: string }[] = [];
  for (const path of imagePaths(journal)) {
    const stage = stagePath(journal, path),
      bytes = await optionalFile(root, stage);
    if (!bytes) continue;
    if (!equal(bytes, before.get(path) ?? null) && !equal(bytes, after.get(path) ?? null))
      throw conflict('Unexpected private staging bytes: ' + stage);
    const info = await lstat(await boundedPath(root, stage));
    if (info.nlink !== 1) {
      const target = await lstat(await boundedPath(root, path));
      if (
        info.nlink !== 2 ||
        target.nlink !== 2 ||
        target.ino !== info.ino ||
        target.dev !== info.dev
      )
        throw conflict('Unrecognized hard-link staging identity: ' + stage);
      aliases.add(path);
    }
    stages.push({ path: stage, sha256: sha256(bytes) });
  }
  return { aliases, stages };
}
async function inspectProjection(root: string, pending: PendingProjection) {
  const journal = pending.envelope.journal;
  const target = resourceSkillPath(journal.name);
  await checkSibling(root, '.agents/skills', journal.name);
  await checkSibling(root, '.clinx/install/resources', journal.name + '.json');
  const { aliases, stages } = await stageEvidence(root, journal);
  const inventory = await skillInventory(root, target, aliases);
  const record = await optionalFile(root, skillRecordPath(journal.name));
  if (record) {
    const info = await lstat(await boundedPath(root, skillRecordPath(journal.name)));
    if (info.nlink !== 1 && !(info.nlink === 2 && aliases.has(skillRecordPath(journal.name))))
      throw conflict('Shared-link Skill ownership record.');
  }
  const current = projectionImage(inventory.exists, inventory.directories, inventory.files, record);
  const before = fullProjectionFiles(journal, journal.before),
    after = fullProjectionFiles(journal, journal.after),
    actual = fullProjectionFiles(journal, current);
  for (const path of new Set([...before.keys(), ...after.keys(), ...actual.keys()])) {
    const bytes = actual.get(path) ?? null;
    if (!equal(bytes, before.get(path) ?? null) && !equal(bytes, after.get(path) ?? null))
      throw conflict('A file changed outside the recorded operation: ' + path);
  }
  if (
    current.directories.some(
      (dir) =>
        !journal.before.directories.includes(dir) && !journal.after.directories.includes(dir),
    )
  )
    throw conflict('An unrecorded directory appeared during the Skill operation.');
  if (current.exists && !journal.before.exists && !journal.after.exists)
    throw conflict('An unrecorded Skill directory appeared.');
  const history = await optionalFile(root, historyPath(journal.id));
  let recorded: ProjectionOutcome | null = null;
  if (history) {
    const receipt = z
      .strictObject({
        envelope: projectionEnvelopeSchema,
        outcome: z.enum(['committed', 'rolled-back']),
      })
      .parse(JSON.parse(history.toString('utf8')));
    if (canonical(receipt.envelope) !== canonical(pending.envelope))
      throw conflict('Skill operation history conflicts with its journal.');
    recorded = receipt.outcome;
    if (!sameImage(current, recorded === 'committed' ? journal.after : journal.before))
      throw conflict(
        'A recorded Skill operation has changed on disk; preserve its recovery record.',
      );
  }
  return {
    current,
    stages,
    recorded,
    state: sameImage(current, journal.after)
      ? ('after' as const)
      : sameImage(current, journal.before)
        ? ('before' as const)
        : ('partial' as const),
  };
}
async function durableProjectionReplace(
  root: string,
  journal: ProjectionJournal,
  path: string,
  before: Buffer | null,
  after: Buffer | null,
) {
  if (equal(before, after)) return;
  if (!equal(await optionalFile(root, path), before))
    throw conflict('File changed during Skill operation: ' + path);
  if (!after) {
    await unlink(await boundedPath(root, path));
    await syncProjectionDirectory(root, dirname(path));
    return;
  }
  await ensureProjectionDirectory(root, dirname(path));
  await ensureProjectionDirectory(root, stagingDirectory(journal));
  const staged = stagePath(journal, path);
  await writeNew(await boundedPath(root, staged, true), after);
  await syncProjectionDirectory(root, stagingDirectory(journal));
  try {
    if (!equal(await optionalFile(root, path), before))
      throw conflict('File changed during Skill operation: ' + path);
    if (before === null)
      await link(await boundedPath(root, staged), await boundedPath(root, path, true));
    else await rename(await boundedPath(root, staged), await boundedPath(root, path));
    await syncProjectionDirectory(root, dirname(path));
  } finally {
    if (await optionalFile(root, staged)) await unlink(await boundedPath(root, staged));
    await syncProjectionDirectory(root, stagingDirectory(journal));
  }
}
async function completeProjection(
  root: string,
  pending: PendingProjection,
  outcome: ProjectionOutcome,
) {
  const journal = pending.envelope.journal;
  const inspected = await inspectProjection(root, pending);
  if (
    !sameImage(inspected.current, outcome === 'committed' ? journal.after : journal.before) ||
    inspected.stages.length
  )
    throw conflict('The actual Skill output does not match the chosen recovery outcome.');
  if (inspected.recorded && inspected.recorded !== outcome)
    throw conflict('The Skill operation already has another durable outcome.');
  const receipt = Buffer.from(JSON.stringify({ envelope: pending.envelope, outcome }) + '\n');
  await ensureProjectionDirectory(root, historyDirectory);
  const path = historyPath(journal.id),
    prior = await optionalFile(root, path);
  if (prior === null) await writeNew(await boundedPath(root, path, true), receipt);
  else if (!prior.equals(receipt)) throw conflict('Skill operation history changed.');
  await syncProjectionDirectory(root, historyDirectory);
  if (!equal(await optionalFile(root, pendingPath(journal.name)), pending.bytes))
    throw conflict('Skill operation journal changed before completion.');
  await unlink(await boundedPath(root, pendingPath(journal.name)));
  await syncProjectionDirectory(root, pendingDirectory);
}
async function resolveProjection(
  root: string,
  pending: PendingProjection,
  outcome: ProjectionOutcome,
  verify?: () => Promise<void>,
  requireBefore = false,
) {
  const journal = pending.envelope.journal,
    desired = outcome === 'committed' ? journal.after : journal.before;
  const target = resourceSkillPath(journal.name),
    observed = await inspectProjection(root, pending);
  if (
    requireBefore &&
    (!sameImage(observed.current, journal.before) || observed.stages.length || observed.recorded)
  )
    throw conflict('The initial Skill operation image changed before writing. Review recovery.');
  if (observed.recorded && observed.recorded !== outcome)
    throw conflict('This Skill operation has a different recorded outcome.');
  // A crash between link and unlink can leave a known private staging alias.
  // Remove only that verified private name, never an external hard link.
  for (const stage of observed.stages) {
    const bytes = await optionalFile(root, stage.path);
    if (!bytes || sha256(bytes) !== stage.sha256)
      throw conflict('Private staging changed during recovery.');
    await unlink(await boundedPath(root, stage.path));
  }
  if (observed.stages.length) await syncProjectionDirectory(root, stagingDirectory(journal));
  const current = (await inspectProjection(root, pending)).current;
  const actualFiles = fullProjectionFiles(journal, current),
    desiredFiles = fullProjectionFiles(journal, desired);
  const record = skillRecordPath(journal.name);
  const paths = [...new Set([...actualFiles.keys(), ...desiredFiles.keys()])]
    .filter((path) => path !== record)
    .sort(compareText)
    .concat(record);
  const changes = paths
    .map((path) => ({
      path,
      before: actualFiles.get(path) ?? null,
      after: desiredFiles.get(path) ?? null,
    }))
    .filter((change) => !equal(change.before, change.after));
  if (desired.exists) {
    await ensureProjectionDirectory(root, target);
    for (const dir of desired.directories)
      await ensureProjectionDirectory(root, target + '/' + dir);
  }
  const backup = await applyFileChanges(
    root,
    'resource-skill-' + journal.kind,
    changes,
    async () => {
      const state = await inspectProjection(root, pending);
      for (const dir of [...state.current.directories].sort(
        (a, b) => b.split('/').length - a.split('/').length || compareText(b, a),
      )) {
        if (!desired.directories.includes(dir)) {
          await rmdir(await boundedPath(root, target + '/' + dir));
          await syncProjectionDirectory(root, dirname(target + '/' + dir));
        }
      }
      if (!desired.exists && (await directoryInfo(root, target))) {
        await rmdir(await boundedPath(root, target));
        await syncProjectionDirectory(root, dirname(target));
      }
      const checked = await inspectProjection(root, pending);
      if (!sameImage(checked.current, desired))
        throw conflict('Skill operation did not produce the exact chosen image.');
      await verify?.();
    },
    (root, path, before, after) => durableProjectionReplace(root, journal, path, before, after),
  );
  await completeProjection(root, pending, outcome);
  return backup;
}

async function removalImages(root: string, name: string) {
  if (await readPendingProjection(root, name))
    throw conflict('Recover the pending Skill operation first.');
  await checkSibling(root, '.agents/skills', name);
  await checkSibling(root, '.clinx/install/resources', name + '.json');
  const saved = await readCatalogSkillRecord(root, name);
  if (!saved.record) throw conflict('No managed resource Skill exists with this name.');
  const target = resourceSkillPath(name),
    inventory = await skillInventory(root, target);
  const expected = new Map(saved.record.files.map((file) => [file.path, file.sha256]));
  for (const [path, bytes] of inventory.files)
    if (expected.get(path) !== sha256(bytes))
      throw conflict('A Skill file is unowned or locally modified: ' + target + '/' + path);
  const before = projectionImage(
    inventory.exists,
    inventory.directories,
    inventory.files,
    saved.bytes,
  );
  validateProjectionImage(projectionImageSchema.parse(before), false);
  // Preserve unknown empty subdirectories and all their ancestors. The
  // recorded file paths are the only evidence of managed directory ancestry.
  const managed = new Set(parentDirectories(saved.record.files.map((file) => file.path)));
  const retained = inventory.directories.filter((dir) => !managed.has(dir));
  const directories = [...new Set([...retained, ...parentDirectories(retained)])].sort(compareText);
  const after = projectionImage(directories.length > 0, directories, new Map(), null);
  return { before, after, record: saved.record };
}
function projectionReview(
  root: string,
  name: string,
  action: 'remove' | 'rollback' | 'finalize',
  before: ProjectionImage,
  after: ProjectionImage,
  pending: PendingProjection | null,
  state: string,
  stages: unknown[],
) {
  const target = resourceSkillPath(name),
    original = imageFiles(before),
    desired = imageFiles(after);
  const files = [...new Set([...original.keys(), ...desired.keys()])]
    .sort(compareText)
    .map((path) => {
      const a = original.get(path) ?? null,
        b = desired.get(path) ?? null;
      return {
        path: target + '/' + path,
        action: equal(a, b)
          ? 'unchanged'
          : b === null
            ? 'remove'
            : a === null
              ? 'create'
              : 'update',
        beforeSha256: a ? sha256(a) : null,
        afterSha256: b ? sha256(b) : null,
      };
    });
  const directories = [...new Set([...before.directories, ...after.directories])]
    .sort(compareText)
    .filter((dir) => before.directories.includes(dir) !== after.directories.includes(dir))
    .map((dir) => ({
      path: target + '/' + dir,
      action: after.directories.includes(dir) ? 'create' : 'remove',
    }));
  if (before.exists !== after.exists)
    directories.unshift({ path: target, action: after.exists ? 'create' : 'remove' });
  const record = parseCatalogSkillRecord(
    decode(
      pending?.envelope.journal.before.record ??
        pending?.envelope.journal.after.record ??
        before.record,
    ),
  );
  const review = {
    workspaceRoot: root,
    name,
    target,
    action,
    resourceId: record?.resourceId ?? null,
    revision: record?.revision ?? null,
    operationId: pending?.envelope.journal.id ?? null,
    state,
    files,
    directories,
    hostDiscovery: 'not-checked' as const,
    executed: false as const,
  };
  return {
    ...review,
    previewDigest: sha256(
      canonical({ review, before, after, journal: pending?.envelope.digest ?? null, stages }),
    ),
  };
}
export async function manageResourceSkill(root: string, value: unknown, apply = false) {
  root = await realpath(root);
  const input = z
    .strictObject({
      name: projectionNameSchema,
      action: z.enum(['remove', 'rollback', 'finalize']),
      previewDigest: hashSchema.optional(),
    })
    .parse(value);
  if (apply !== (input.previewDigest !== undefined))
    throw conflict('An exact reviewed preview is required.');
  const plan = async () => {
    if (input.action === 'remove') {
      const { before, after } = await removalImages(root, input.name);
      return {
        before,
        after,
        pending: null,
        review: projectionReview(
          root,
          input.name,
          input.action,
          before,
          after,
          null,
          'managed',
          [],
        ),
      };
    }
    const pending = await readPendingProjection(root, input.name);
    if (!pending) throw conflict('No pending Skill operation needs recovery.');
    const state = await inspectProjection(root, pending);
    const outcome = input.action === 'finalize' ? 'committed' : 'rolled-back';
    if (state.recorded && state.recorded !== outcome)
      throw conflict('The operation already has a different recorded outcome.');
    if (input.action === 'finalize' && state.state !== 'after')
      throw conflict(
        'Only an exact completed output can be finalized; inspect or roll back the interrupted operation.',
      );
    const after =
      outcome === 'committed' ? pending.envelope.journal.after : pending.envelope.journal.before;
    return {
      before: state.current,
      after,
      pending,
      review: projectionReview(
        root,
        input.name,
        input.action,
        state.current,
        after,
        pending,
        state.state,
        state.stages,
      ),
    };
  };
  const first = await plan();
  if (!apply) return { ...first.review, applied: false, backup: null };
  if (first.review.previewDigest !== input.previewDigest)
    throw conflict('The Skill management preview changed.');
  return withLock(root, async () => {
    const latest = await plan();
    if (latest.review.previewDigest !== input.previewDigest)
      throw conflict('The Skill management preview changed before apply.');
    const pending =
      latest.pending ??
      (await beginProjection(
        root,
        input.name,
        'remove',
        latest.review.previewDigest,
        latest.before,
        latest.after,
      ));
    const backup = await resolveProjection(
      root,
      pending,
      input.action === 'rollback' ? 'rolled-back' : 'committed',
      undefined,
      latest.pending === null,
    );
    return {
      ...latest.review,
      applied: true,
      backup,
      outputVerified: true,
      retainedDirectory: latest.after.exists,
    };
  });
}

export async function listResourceSkills(root: string) {
  root = await realpath(root);
  const names = new Set<string>();
  const issues: string[] = [];
  for (const directory of ['.clinx/install/resources', pendingDirectory]) {
    if (!(await directoryInfo(root, directory))) continue;
    const dir = await opendir(await boundedPath(root, directory));
    let count = 0;
    for await (const entry of dir) {
      if (++count > 512) {
        issues.push('Skill manager inventory exceeds the entry budget: ' + directory);
        break;
      }
      if (!entry.name.endsWith('.json')) continue;
      const name = entry.name.slice(0, -5);
      if (!entry.isFile() || !projectionNameSchema.safeParse(name).success) {
        issues.push('Unrecognized Skill manager record: ' + entry.name);
        continue;
      }
      names.add(name);
    }
  }
  const items = [];
  for (const name of [...names].sort(compareText)) {
    try {
      const pending = await readPendingProjection(root, name);
      if (pending) {
        const inspected = await inspectProjection(root, pending);
        const journal = pending.envelope.journal;
        const record = parseCatalogSkillRecord(
          decode(journal.after.record ?? journal.before.record),
        );
        items.push({
          name,
          target: resourceSkillPath(name),
          resourceId: record?.resourceId ?? null,
          revision: record?.revision ?? null,
          state: 'pending',
          operationId: journal.id,
          observed: inspected.state,
          canFinalize: inspected.state === 'after' && inspected.recorded !== 'rolled-back',
          canRollback: inspected.recorded !== 'committed',
          issue: null,
        });
      } else {
        const { before, record } = await removalImages(root, name);
        items.push({
          name,
          target: resourceSkillPath(name),
          resourceId: record.resourceId,
          revision: record.revision,
          state:
            before.exists && before.files.length === record.files.length ? 'verified' : 'missing',
          operationId: null,
          observed: null,
          canFinalize: false,
          canRollback: false,
          issue: null,
        });
      }
    } catch (error) {
      items.push({
        name,
        target: resourceSkillPath(name),
        resourceId: null,
        revision: null,
        state: 'conflict',
        operationId: null,
        observed: null,
        canFinalize: false,
        canRollback: false,
        issue:
          error instanceof Error
            ? error.message.slice(0, 2048)
            : 'Cannot inspect the managed Skill.',
      });
    }
  }
  return {
    workspaceRoot: root,
    items,
    issues,
    hostDiscovery: 'not-checked' as const,
    executed: false as const,
  };
}

/** A narrow, read-only binding for host inspection. Never treats ownership
 * metadata alone as proof that the entry exists or the whole Skill is intact. */
export async function verifiedResourceSkill(
  root: string,
  value: unknown,
  excludedFiles: ReadonlySet<string> = new Set(),
) {
  root = await realpath(root);
  const name = projectionNameSchema.parse(value);
  // A complete image requires every file and ownership record. Refuse before
  // opening any of them if an exclusion overlaps the image.
  const required = [resourceSkillPath(name), skillRecordPath(name), pendingPath(name)];
  if (
    required.some((path) =>
      [...excludedFiles].some((excluded) => {
        const target = resolve(root, path);
        return inside(excluded, target) || inside(target, excluded);
      }),
    )
  )
    throw new Error('The task context excludes a selected native Skill file or ownership record.');
  const { before, record } = await removalImages(root, name);
  if (!before.exists || before.files.length !== record.files.length)
    throw conflict(
      'The managed Skill files are missing. Inspect and repair them before host discovery.',
    );
  return {
    workspaceRoot: root,
    name,
    entry: await boundedPath(root, resourceSkillPath(name) + '/SKILL.md'),
    resourceId: record.resourceId,
    revision: record.revision,
    resourceDigest: record.digest,
    connectionDigest: record.connectionDigest,
    files: record.files,
    imageDigest: sha256(canonical(before)),
  };
}
