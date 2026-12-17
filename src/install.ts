import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { checkPath, readPlainFile, skillId, type SkillDescriptor } from './resources.js';
import type { SkillLibrary } from './skills/service.js';
import { digest, directory, sha } from './skills/storage.js';

type Snapshot = {
  identity: string;
  files: { path: string; identity: string; hash: string | null }[];
};
type Owner = { host: string; task: string; ref: string; digest: string; snapshot: Snapshot };
type Pending = {
  id: string;
  target: string;
  hostIdentity: string;
  previous: Snapshot | null;
  next: Owner | null;
  backup: string;
  stage: string;
};
export type InstallRequest = { host: string; name: string; task?: string };
function identity(path: string) {
  const stat = lstatSync(path, { bigint: true });
  if (stat.isSymbolicLink()) throw Error('Refusing a symbolic link');
  return [stat.dev, stat.ino, stat.birthtimeNs, stat.mode, stat.uid, stat.gid].join(':');
}
function snapshot(root: string): Snapshot | null {
  const stat = lstatSync(root, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isDirectory()) throw Error('Destination must be a plain directory');
  const files: Snapshot['files'] = [];
  const owner = identity(root);
  const walk = (folder: string) => {
    for (const name of readdirSync(join(root, folder)).sort()) {
      if (files.length >= 1024) throw Error('Too many destination entries');
      const path = checkPath(folder ? folder + '/' + name : name),
        absolute = join(root, path);
      const id = identity(absolute);
      const info = lstatSync(absolute);
      if (!info.isFile() && !info.isDirectory()) throw Error('Unexpected destination entry');
      const hash = info.isDirectory() ? null : sha(readPlainFile(absolute));
      if (id !== identity(absolute)) throw Error('File changed during inspection');
      files.push({ path, identity: id, hash });
      if (hash === null) walk(path);
    }
  };
  walk('');
  if (identity(root) !== owner) throw Error('Directory changed during inspection');
  return { identity: owner, files };
}
function syncDirectory(path: string) {
  if (process.platform === 'win32') return;
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
function move(from: string, to: string) {
  if (lstatSync(to, { throwIfNoEntry: false })) throw Error('Reserved destination already exists');
  renameSync(from, to);
  syncDirectory(dirname(to));
  syncDirectory(dirname(from));
}
function location(lib: SkillLibrary, host: string, name: string) {
  const parent = directory(host);
  const root = lib.store.root;
  if (parent === root || parent.startsWith(root + sep) || root.startsWith(parent + sep))
    throw Error('Keep the host directory separate from private state');
  const target = join(parent, skillId.parse(name));
  return { parent, target, hostIdentity: identity(parent) };
}
function difference(actual: Snapshot | null, owner: Owner | undefined) {
  if (!owner) return { state: actual ? 'unmanaged' : 'absent', missing: [] };
  if (!actual) return { state: 'missing', missing: owner.snapshot.files.map((f) => f.path) };
  const old = new Map(owner.snapshot.files.map((f) => [f.path, f]));
  const changed = actual.files
    .filter((file) => !old.has(file.path) || digest(file) !== digest(old.get(file.path)))
    .map((f) => f.path);
  const missing = [...old.keys()].filter((path) => !actual.files.some((f) => f.path === path));
  const state =
    actual.identity !== owner.snapshot.identity || changed.length
      ? 'modified'
      : missing.length
        ? 'incomplete'
        : 'intact';
  return { state, changed, missing };
}
export function installationStatus(lib: SkillLibrary, host: string, name: string) {
  const { target } = location(lib, host, name);
  const owner = lib.store.get<Owner>('owners', target);
  const pending = lib.store.get<Pending>('pending', target);
  let actual;
  try {
    actual = snapshot(target);
  } catch {
    return {
      state: 'unreadable',
      pending: pending?.id ?? null,
      hostObservation: 'unknown',
      target,
    };
  }
  const diff = difference(actual, owner);
  const status = owner ? lib.inspect(owner.task) : null;
  const observed = status?.selected.find(
    (entry) => entry.name === name && entry.digest === owner?.digest,
  );
  return {
    ...diff,
    target,
    pending: pending?.id ?? null,
    owner: owner ? { task: owner.task, ref: owner.ref, digest: owner.digest } : null,
    files:
      actual?.files.filter((f) => f.hash !== null).map((f) => ({ path: f.path, hash: f.hash })) ??
      [],
    selectionEligible: status?.available ?? false,
    managedUse: !!status?.available && diff.state === 'intact' && !pending,
    hostObservation: 'unknown',
    historicalHostObservations: observed?.hostObservation ?? 'unknown',
    observations: observed?.observations ?? [],
  };
}
function plan(lib: SkillLibrary, request: InstallRequest) {
  const { target, parent, hostIdentity } = location(lib, request.host, request.name);
  if (lib.store.get('pending', target)) throw Error('Recover the existing operation first');
  const owner = lib.store.get<Owner>('owners', target);
  if (owner && owner.host !== parent) throw Error('Ownership belongs to another directory');
  const actual = snapshot(target);
  const diff = difference(actual, owner);
  if (diff.state === 'unmanaged' || diff.state === 'modified')
    throw Error(
      'Unmanaged or modified files must be preserved. Choose an independent host directory.',
    );
  if (!owner && request.task === undefined) throw Error('Nothing managed here');
  if (statSync(lib.store.root).dev !== statSync(parent).dev)
    throw Error('Choose a private state directory on the same filesystem as the host');
  const bundle = request.task !== undefined ? lib.resolve(request.task, request.name) : null;
  const item: SkillDescriptor | null = bundle?.item ?? null;
  const action = !item
    ? 'remove'
    : !owner
      ? 'install'
      : owner.digest !== item.digest
        ? 'switch'
        : diff.state !== 'intact'
          ? 'repair'
          : owner.task !== request.task
            ? 'bind'
            : 'unchanged';
  const preview = {
    target,
    action,
    previous: owner?.ref ?? null,
    task: request.task ?? null,
    digest: item?.digest ?? null,
    ref: item?.ref ?? null,
    files: item?.files ?? [],
    dependencies: item?.dependencies ?? [],
    permissions: item?.permissions ?? [],
    observed: diff,
    hostDiscovery: 'unknown',
    executionGranted: false,
  };
  return {
    preview: { ...preview, previewDigest: digest({ preview, actual, hostIdentity, owner }) },
    bundle,
    actual,
    hostIdentity,
    owner,
  };
}
export function previewInstallation(lib: SkillLibrary, request: InstallRequest) {
  return plan(lib, request).preview;
}

/** Persist an exact operation before the first change in a host. The stage and
 * retained previous version live outside the host, on the same filesystem. */
export function prepareInstallation(
  lib: SkillLibrary,
  request: InstallRequest,
  confirmation: string,
) {
  return lib.store.transaction(() => {
    const { preview, bundle, actual, hostIdentity } = plan(lib, request);
    if (confirmation !== preview.previewDigest)
      throw Error('Installation changed. Review a new preview.');
    if (preview.action === 'unchanged') return null;
    const id = randomUUID(),
      stage = join(lib.store.root, 'stage-' + id),
      backup = join(lib.store.root, 'saved-' + id);
    let next: Owner | null = null;
    if (bundle) {
      let generated = actual;
      if (preview.action !== 'bind') {
        mkdirSync(stage, { mode: 0o700 });
        for (const file of bundle.item.files) {
          const path = join(stage, checkPath(file.path));
          mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
          writeFileSync(path, Buffer.from(bundle.bytes[file.path]!, 'base64'), {
            flag: 'wx',
            mode: 0o600,
            flush: true,
          });
        }
        generated = snapshot(stage);
        if (
          !generated ||
          generated.files.filter((f) => f.hash !== null).length !== bundle.item.files.length ||
          bundle.item.files.some(
            (entry) =>
              !generated!.files.some((f) => f.path === entry.path && f.hash === entry.hash),
          )
        )
          throw Error('Stage did not match the locked bytes');
        for (const file of generated.files.slice().reverse())
          if (file.hash === null) syncDirectory(join(stage, file.path));
        syncDirectory(stage);
        syncDirectory(lib.store.root);
      }
      if (!generated || !request.task) throw Error('Missing installed selection');
      next = {
        host: dirname(preview.target),
        task: request.task,
        ref: bundle.item.ref,
        digest: bundle.item.digest,
        snapshot: generated,
      };
    }
    const record: Pending = {
      id,
      target: preview.target,
      previous: actual,
      next,
      hostIdentity,
      backup,
      stage,
    };
    lib.store.put('pending', preview.target, record);
    return id;
  });
}
function requireSame(actual: Snapshot | null, expected: Snapshot | null) {
  if (digest(actual) !== digest(expected))
    throw Error(
      'Operation paused. Unexpected user changes or missing files. Preserve the current directory and inspect the saved version.',
    );
}
export function recoverInstallation(
  lib: SkillLibrary,
  host: string,
  name: string,
  expectedId: string,
  cancel = false,
) {
  return lib.store.transaction(() => {
    const { target, hostIdentity } = location(lib, host, name);
    const operation = lib.store.get<Pending>('pending', target);
    if (
      !operation ||
      operation.id !== expectedId ||
      target !== operation.target ||
      hostIdentity !== operation.hostIdentity ||
      operation.stage !== join(lib.store.root, 'stage-' + operation.id) ||
      operation.backup !== join(lib.store.root, 'saved-' + operation.id)
    )
      throw Error('No matching pending operation for this directory');
    const { previous, next, stage, backup } = operation;
    const actual = snapshot(target);
    const saved = snapshot(backup);
    const active = !!next && digest(actual) === digest(next.snapshot);
    const binding = !!next && digest(previous) === digest(next.snapshot);
    if (cancel) {
      if (active && !binding) {
        if (saved || previous === null) {
          requireSame(saved, previous);
          move(target, stage);
          requireSame(snapshot(stage), next.snapshot);
        } else throw Error('Missing prior version');
      }
      if (saved) {
        requireSame(saved, previous);
        move(backup, target);
      }
      requireSame(snapshot(target), previous);
      lib.store.remove('pending', target);
      return { operation: expectedId, cancelled: true };
    }
    if (next) {
      const { item } = lib.resolve(next.task, name);
      if (item.digest !== next.digest || item.ref !== next.ref)
        throw Error('Locked version changed');
    }
    if (!active) {
      if (next) requireSame(snapshot(stage), next.snapshot);
      if (saved) {
        requireSame(saved, previous);
        requireSame(actual, null);
      } else {
        requireSame(actual, previous);
        if (previous) {
          move(target, backup);
          requireSame(snapshot(backup), previous);
        }
      }
      if (next) move(stage, target);
    }
    if (!binding) requireSame(snapshot(backup), previous);
    requireSame(snapshot(target), next?.snapshot ?? null);
    if (next) lib.store.put('owners', target, next);
    else lib.store.remove('owners', target);
    lib.store.remove('pending', target);
    return {
      operation: expectedId,
      target,
      active: next?.ref ?? null,
      retained: previous && !binding ? backup : null,
      hostObservation: 'unknown',
    };
  });
}
export function applyInstallation(
  lib: SkillLibrary,
  request: InstallRequest,
  confirmation: string,
) {
  const id = prepareInstallation(lib, request, confirmation);
  return id
    ? recoverInstallation(lib, request.host, request.name, id)
    : installationStatus(lib, request.host, request.name);
}
