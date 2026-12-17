import { lstatSync, realpathSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { digest, ensure, Fault, newId } from './identity.js';
import { localTransaction } from './local-notes.js';
import { Id, Hash } from './schema.js';
import { bindRoots, controls, scanLimits } from './workspace.js';
import { LocalDatabase } from './storage/database.js';
import { initPersonal } from './storage/access.js';

// Private machine paths never enter work, team data, source summaries or browser URLs.
const Root = z.strictObject({
  canonical: z.string().min(1).max(4096).refine(isAbsolute),
  id: z.string().regex(/^src-[a-f0-9]{20}$/),
  location: Hash,
});
type Root = z.infer<typeof Root>;
const Binding = z.strictObject({
  project: Id,
  roots: z.array(Root).min(1).max(scanLimits.roots),
  at: z.int().positive(),
  version: Hash,
});
type Binding = z.infer<typeof Binding>;
const same = (a: Root[], b: Root[]) =>
  digest(a.map((r) => r.location).sort()) === digest(b.map((r) => r.location).sort());

function visible(roots: Root[], paths = false) {
  return roots.map(({ canonical, id }) => ({
    name: basename(canonical),
    id,
    ...(paths ? { path: canonical } : {}),
  }));
}

export function reopenProject(project: string, version: string) {
  return 'clinx serve --project ' + Id.parse(project) + ' --binding ' + Hash.parse(version);
}

function summary(b: Binding, paths = false) {
  return {
    project: b.project,
    at: b.at,
    version: b.version,
    roots: visible(b.roots, paths),
    open: reopenProject(b.project, b.version),
  };
}

async function identify(roots: string[]): Promise<Root[]> {
  const bound = await bindRoots(roots);
  return bound.map(({ id, canonical, meta }) => {
    const info = lstatSync(canonical, { bigint: true });
    ensure(
      info.isDirectory() &&
        Number(info.ino) === meta.ino &&
        Number(info.dev) === meta.dev &&
        realpathSync(canonical) === canonical &&
        !controls.test(canonical),
      'SOURCE_CHANGED',
      'Check the original directory and its identity before continuing',
      409,
    );
    return Root.parse({
      id,
      canonical,
      location: digest([canonical, String(info.dev), String(info.ino), String(info.birthtimeNs)]),
    });
  });
}

function readRecord(body: unknown, project: unknown) {
  try {
    if (typeof body !== 'string' || body.length > 320000) throw Error();
    const item = Binding.parse(JSON.parse(body));
    if (item.project !== project) throw Error();
    return item;
  } catch {
    throw new Fault('STATE_CHANGED', 'Check the private project directory records', 409);
  }
}

function bindings(state: string, project?: string): Binding[] {
  if (
    !['workspace.sqlite', '.clinx-root.id', 'local-notes.sqlite', '.clinx-notes.id'].some((file) =>
      lstatSync(join(state, file), { throwIfNoEntry: false }),
    )
  )
    return [];
  return localTransaction(state, false, (db) => readBindings(db, project));
}

function readBindings(db: DatabaseSync | null, project?: string): Binding[] {
  if (!db) return [];
  const rows = project
    ? db.prepare('SELECT project,body FROM project_bindings WHERE project=?').all(project)
    : db.prepare('SELECT project,body FROM project_bindings ORDER BY project LIMIT 513').all();
  ensure(rows.length <= 512, 'LIMIT', 'Review the local project records before adding another');
  return rows.map((row) => readRecord(row.body, row.project));
}

// Resolve the existing parent before creating personal storage. Initializing a
// nested state directory would itself change the project we promised only to read.
function separate(state: string, roots: Root[]) {
  let parent = resolve(state);
  while (!lstatSync(parent, { throwIfNoEntry: false }) && dirname(parent) !== parent)
    parent = dirname(parent);
  const base = resolve(realpathSync(parent), relative(parent, resolve(state)));
  const outside = (a: string, b: string) => {
    const rel = relative(a, b);
    return rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel);
  };
  ensure(
    roots.every(({ canonical }) => outside(base, canonical) && outside(canonical, base)),
    'SCOPE',
    'Keep project directories separate from private workspace storage',
  );
}

export function projectList(state: string, paths = false) {
  return { items: bindings(state).map((b) => summary(b, paths)) };
}

// Binding is an explicit local action. No project commands, directory traversal,
// team membership changes, workspace inference or delivery authority.
export async function bindProject(
  state: string,
  project: string,
  paths: string[],
  replace?: string,
) {
  Id.parse(project);
  ensure(paths.length, 'INPUT', 'Provide at least one --root directory');
  if (replace !== undefined) {
    Hash.parse(replace);
    ensure(
      bindings(state, project)[0]?.version === replace,
      'STALE',
      'Review the current entry in clinx project list before replacing a link.',
      409,
    );
  }
  const roots = await identify(paths);
  separate(state, roots);
  const workspace = new LocalDatabase(state);
  try {
    separate(state, roots);
    await initPersonal(workspace, project);
    workspace.assertLocation(state);
    return localTransaction(state, true, (db, identity) => {
      ensure(db, 'STATE_CHANGED', 'The personal project directory is unavailable');
      const row = db.prepare('SELECT body FROM project_bindings WHERE project=?').get(project);
      const current = row && readRecord(row.body, project);
      if (replace === undefined && current && same(current.roots, roots)) return summary(current);
      ensure(
        current?.version === replace,
        'STALE',
        'The project has a different binding. Review clinx project list before using --replace VERSION.',
        409,
      );
      if (!current)
        ensure(
          Number(db.prepare('SELECT count(*) AS n FROM project_bindings').get()?.n) < 512,
          'LIMIT',
          'Keep at most 512 local project bindings',
        );
      const item = Binding.parse({
        project,
        roots,
        at: Date.now(),
        version: digest([identity, project, roots, newId()]),
      });
      db.prepare(
        'INSERT INTO project_bindings(project,body) VALUES (?,?) ON CONFLICT(project) DO UPDATE SET body=excluded.body',
      ).run(project, JSON.stringify(item));
      return summary(item);
    });
  } finally {
    await workspace.close();
  }
}

export function forgetProject(state: string, project: string, expected: string) {
  Id.parse(project);
  Hash.parse(expected);
  return localTransaction(state, true, (db) => {
    ensure(db, 'STATE_CHANGED', 'The local project directory is unavailable');
    const row = db.prepare('SELECT body FROM project_bindings WHERE project=?').get(project);
    ensure(
      row && readRecord(row.body, project).version === expected,
      'STALE',
      'Review the current binding before forgetting it',
      409,
    );
    db.prepare('DELETE FROM project_bindings WHERE project=?').run(project);
    return { project, forgotten: true, workPreserved: true };
  });
}

// An explicit project may reuse its reviewed roots. A bare --root can identify
// only one exact complete set. Never extend a partial match to more roots.
export async function selectProject(
  state: string,
  requested: string | undefined,
  paths: string[],
  required = false,
) {
  if (requested) Id.parse(requested);
  const list = bindings(state, requested);
  const supplied = await identify(paths);
  let selected: Binding | undefined;
  if (requested) {
    selected = list[0];
    if (selected && supplied.length)
      ensure(
        same(selected.roots, supplied),
        'PROJECT_MISMATCH',
        'These directories differ from the selected project. Review clinx project list.',
        409,
      );
  } else if (supplied.length) {
    const exact = list.filter((b) => same(b.roots, supplied));
    const related = list.filter((b) =>
      b.roots.some((r) => supplied.some((s) => s.canonical === r.canonical)),
    );
    ensure(
      exact.length === 1 || !related.length,
      'PROJECT_AMBIGUOUS',
      'Choose a project explicitly with --project. The directory selection is incomplete, shared or replaced. See clinx project list.',
      409,
    );
    selected = exact[0];
  }
  const project = requested ?? selected?.project ?? 'local';
  const previous = list.find((b) => b.project === project);
  ensure(
    !required || selected,
    'NOT_FOUND',
    'Use clinx project bind to associate local roots first',
    404,
  );
  ensure(
    !previous || selected || !supplied.length,
    'PROJECT_MISMATCH',
    'Select the intended project with --project',
    409,
  );
  const bound = selected?.roots ?? supplied;
  separate(state, bound);
  // Revalidate only links that can change this selection. Bare roots can
  // acquire another matching project while a tab is still open.
  const revision = (items: Binding[]) =>
    digest(
      items
        .filter(
          (b) =>
            b.project === project ||
            (!requested && b.roots.some((r) => supplied.some((s) => r.canonical === s.canonical))),
        )
        .map((b) => b.version)
        .sort(),
    );
  const opened = revision(list);
  const verify = (items: Binding[]) => {
    ensure(
      revision(items) === opened,
      'PROJECT_CHANGED',
      'The local project binding changed. Restart the workspace with the intended project.',
      409,
    );
    return opened;
  };
  const guard = (db: DatabaseSync | null) => verify(readBindings(db, requested));
  const roots = bound.map((r) => r.canonical);
  const scope = digest([project, bound.map((r) => r.location).sort()]);
  const check = async () => {
    let current: Root[];
    try {
      current = await identify(roots);
    } catch {
      throw new Fault(
        'SOURCE_CHANGED',
        'The selected directory is unavailable. Check the project before continuing.',
        409,
      );
    }
    ensure(
      same(bound, current),
      'SOURCE_CHANGED',
      'The directory was replaced. Check the project binding before continuing.',
      409,
    );
    verify(bindings(state, requested));
  };
  await check();
  return {
    project,
    roots,
    scope,
    guard,
    checkBinding: () => verify(bindings(state, requested)),
    version: selected?.version,
    view: { bound: !!selected, roots: visible(bound) },
    check,
  };
}
export type ProjectSelection = Awaited<ReturnType<typeof selectProject>>;
