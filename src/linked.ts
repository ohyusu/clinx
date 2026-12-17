import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { ensure } from './identity.js';
import { controls } from './workspace.js';

// The process has one cwd. A named reference never changes how a program's
// argv or executable inputs are interpreted. Only Clinx file lists use @id/.
export const LinkSchema = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
  root: z
    .string()
    .min(1)
    .max(4096)
    .refine((p) => isAbsolute(p) && !controls.test(p)),
});
export const Links = z
  .array(LinkSchema)
  .min(1)
  .max(11)
  .refine(
    (entries) => new Set(entries.map((e) => e.id)).size === entries.length,
    'Choose distinct names for linked projects',
  );
export type ProjectLink = z.infer<typeof LinkSchema>;
export interface ProjectScope {
  root: string;
  links?: ProjectLink[] | undefined;
}
export function projectRoots(scope: ProjectScope) {
  return [scope.root, ...(scope.links ?? []).map((l) => l.root)];
}
export function insideRoot(root: string, path: string) {
  const r = relative(root, path);
  return r !== '..' && !r.startsWith('..' + sep) && !isAbsolute(r);
}
export function projectRoot(path: string) {
  ensure(lstatSync(path).isDirectory(), 'ROOT', 'Select a direct project directory');
  const canonical = realpathSync.native(path);
  ensure(
    canonical !== sep && !controls.test(canonical),
    'ROOT',
    'Select a specific project directory',
  );
  return canonical;
}
// Canonicalize only selected directories. Never walk up to a common parent.
export function projectSet(root: string, links?: ProjectLink[], state?: string): ProjectScope {
  const dirs: ProjectScope = {
    root: projectRoot(root),
    ...(links
      ? { links: Links.parse(links).map((l) => ({ id: l.id, root: projectRoot(l.root) })) }
      : {}),
  };
  const paths = projectRoots(dirs);
  const privateRoot = state && realpathSync.native(state);
  const seen = new Set<string>();
  for (const entry of paths) {
    const stat = lstatSync(entry, { bigint: true });
    const ref = String(stat.dev) + '/' + String(stat.ino);
    ensure(
      !seen.has(ref) && !paths.some((p) => p !== entry && insideRoot(p, entry)),
      'ROOT',
      'Select distinct, non-overlapping project roots',
    );
    seen.add(ref);
    ensure(
      !privateRoot || (!insideRoot(entry, privateRoot) && !insideRoot(privateRoot, entry)),
      'ROOT',
      'Keep project and private state separate',
    );
  }
  return dirs;
}
export function projectFile({ root, links }: ProjectScope, path: string) {
  if (!links) return { directory: root, local: path };
  const parts = path.split('/');
  ensure(
    !isAbsolute(path) &&
      !controls.test(path) &&
      !path.includes('\\') &&
      parts.every((n) => n && n !== '.' && n !== '..' && n !== '.git' && n !== 'node_modules'),
    'PATH',
    'Use direct, normalized files in the selected projects',
  );
  if (!path.startsWith('@')) return { directory: root, local: path };
  const link = links.find((l) => '@' + l.id === parts[0]);
  ensure(link && parts.length >= 2, 'PATH', 'Use @name/file for a declared linked project');
  return { directory: link.root, local: parts.slice(1).join('/') };
}
export function checkParticipation(scope: ProjectScope, components: { source: string[] }[]) {
  if (!scope.links) return;
  const used = new Set(
    components.flatMap((c) => c.source.map((p) => projectFile(scope, p).directory)),
  );
  ensure(
    projectRoots(scope).every((dir) => used.has(dir)),
    'ROOT',
    'Declare at least one captured source file for each selected project',
  );
}
export function linkArguments(values: string[]) {
  return values.length
    ? Links.parse(
        values.map((v) => {
          const split = v.indexOf('=');
          ensure(split > 0 && v.slice(split + 1).trim().length, 'INPUT', 'Use --link name=DIR');
          return { id: v.slice(0, split), root: resolve(v.slice(split + 1)) };
        }),
      )
    : undefined;
}
