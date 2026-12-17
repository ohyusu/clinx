import { lstat } from 'node:fs/promises';
import { extname, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { boundedPath, canonical, inside, readBounded, sha256, sourceRoots } from './files.js';
import { resolveContextPolicy, isContextExcluded, type ContextPolicy } from './context-policy.js';
import { hasMaterialTemplateSyntax, parseMaterialLinks } from './material-links.js';
import type { Workspace } from './workspace.js';
import type {
  TaskContract,
  MaterialInspection,
  MaterialDocument,
  MaterialAsset,
  MaterialLocator,
} from './schema.js';
export type { MaterialInspection, MaterialDocument, MaterialAsset } from './schema.js';

const MAX_DOCUMENTS = 32;
const MAX_DOCUMENT_BYTES = 256 * 1024;
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_ASSETS = 128;
const MAX_ASSET_BYTES = 8 * 1024 * 1024;

const locator = (ref: { source?: string | undefined; path: string }): MaterialLocator => ({
  ...(ref.source ? { source: ref.source } : {}),
  path: ref.path,
});
const failure = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === 'ENOENT'
    ? ('missing' as const)
    : ('unreadable' as const);

// Check ordinary concurrent replacement/growth while hashing; this is not a lock
// on the filesystem or a semantic interpretation of the document/image.
async function stableBytes(file: string, limit: number) {
  const before = await lstat(file, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink()) throw new Error('Not a regular material');
  const bytes = await readBounded(file, limit);
  const after = await lstat(file, { bigint: true });
  if (
    before.dev !== after.dev ||
    before.ino !== after.ino ||
    before.size !== after.size ||
    before.mtimeNs !== after.mtimeNs ||
    before.ctimeNs !== after.ctimeNs
  )
    throw new Error('Material changed while reading');
  return bytes;
}

/** Inspect declared documents and their direct, static dependencies only. No URL
 * is fetched, no HTML is executed, and no command or semantic verdict is produced.
 * Query strings, credentials, inline data and raw remote locators never leave this
 * reader. Resolve an asset again from the bound original document to read it. */
export async function inspectMaterials(
  workspace: Workspace,
  task: TaskContract,
  options: { focus?: string; policy?: ContextPolicy } = {},
): Promise<MaterialInspection> {
  const policy = options.policy ?? (await resolveContextPolicy(workspace, task));
  const report: MaterialInspection = {
    version: 1,
    governed: policy.enabled,
    documents: [],
    excluded: policy.excluded,
    issues: [],
    truncated: false,
    semanticReview: 'not-performed',
    coverage: {
      scope: 'direct-static-links-only',
      documents: 0,
      assets: 0,
      bytes: 0,
      omittedReferences: 0,
    },
    digest: '',
  };
  const roots = new Map<string, string>([['', workspace.root]]);
  const rootFor = async (source?: string) => {
    if (roots.has(source ?? '')) return roots.get(source ?? '')!;
    const definition = workspace.config.sources.find((item) => item.id === source);
    if (!definition) throw new Error('Unknown material source');
    const resolved = await sourceRoots(workspace.root, {
      ...workspace.config,
      sources: [definition],
    });
    roots.set(source!, resolved.get(source!)!);
    return roots.get(source!)!;
  };
  const references = [
    ...policy.taskContext.map((ref) => ({ ref, origin: 'task' as const })),
    ...policy.workspaceContext
      .filter(
        (ref) =>
          !options.focus || ref.when.some((when) => when === 'always' || when === options.focus),
      )
      .map((ref) => ({ ref, origin: 'workspace' as const })),
  ];
  const seen = new Map<string, MaterialDocument>();
  const read = async (file: string, limit: number) => {
    const stat = await lstat(file);
    if (stat.size > limit || report.coverage.bytes + stat.size > MAX_BYTES) return null;
    const bytes = await stableBytes(file, Math.min(limit, MAX_BYTES - report.coverage.bytes));
    report.coverage.bytes += bytes.length;
    return bytes;
  };
  for (const { ref, origin } of references) {
    const where = locator(ref);
    let base: string, file: string;
    try {
      base = await rootFor(ref.source);
      file = await boundedPath(base, ref.path);
      if (isContextExcluded(policy, file)) continue;
    } catch (error) {
      if (report.documents.length >= MAX_DOCUMENTS) {
        report.coverage.omittedReferences++;
        report.truncated = true;
        continue;
      }
      report.documents.push({
        locator: where,
        origins: [origin],
        roles: [ref.role ?? 'unclassified'],
        state: failure(error),
        parser: 'not-run',
        assets: [],
      });
      report.issues.push({
        code: 'document-unavailable',
        document: where,
        message: 'The declared document could not be read within its source boundary.',
      });
      continue;
    }
    const previous = seen.get(file);
    if (previous) {
      if (!previous.origins.includes(origin)) previous.origins.push(origin);
      if (!previous.roles.includes(ref.role ?? 'unclassified'))
        previous.roles.push(ref.role ?? 'unclassified');
      continue;
    }
    if (report.documents.length >= MAX_DOCUMENTS) {
      report.coverage.omittedReferences++;
      report.truncated = true;
      continue;
    }
    const document: MaterialDocument = {
      locator: where,
      origins: [origin],
      roles: [ref.role ?? 'unclassified'],
      state: 'unreadable',
      parser: 'not-run',
      assets: [],
    };
    seen.set(file, document);
    report.documents.push(document);
    const extension = extname(file).slice(1).toLowerCase();
    const parsable = ['md', 'markdown', 'html', 'htm'].includes(extension);
    let bytes: Buffer | null;
    try {
      bytes = await read(file, parsable ? MAX_DOCUMENT_BYTES : MAX_ASSET_BYTES);
      if (!bytes) {
        document.state = 'budget-exceeded';
        report.truncated = true;
        report.issues.push({
          code: 'document-budget',
          document: where,
          message: 'The document exceeded the static inspection byte budget.',
        });
        continue;
      }
      document.state = 'local-bytes';
      document.bytes = bytes.length;
      document.sha256 = sha256(bytes);
    } catch (error) {
      document.state = failure(error);
      report.issues.push({
        code: 'document-unavailable',
        document: where,
        message: 'The document was missing, unreadable, or changed during inspection.',
      });
      continue;
    }
    if (!parsable) {
      document.parser = 'not-supported';
      report.issues.push({
        code: 'format-not-inspected',
        document: where,
        message:
          'Document bytes are located; this format still needs an appropriate content reader.',
      });
      continue;
    }
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      document.parser = 'not-supported';
      report.issues.push({
        code: 'encoding-not-inspected',
        document: where,
        message: 'Only UTF-8 text is supported by this static parser.',
      });
      continue;
    }
    const remaining = MAX_ASSETS - report.coverage.assets;
    if (remaining === 0) {
      report.truncated = true;
      continue;
    }
    const parsed = parseMaterialLinks(text, extension as 'md' | 'markdown' | 'html' | 'htm', {
      maxLinks: remaining,
    });
    document.parser = 'gfm-html-static-v1';
    report.truncated ||= parsed.truncated;
    for (const issue of parsed.issues) report.issues.push({ ...issue, document: where });
    for (const link of parsed.links) {
      report.coverage.assets++;
      const asset: MaterialAsset = {
        ordinal: link.ordinal,
        kind: link.kind,
        locatorDigest: sha256(link.target),
        state: 'unsupported',
      };
      document.assets.push(asset);
      // The file with these literal template characters is not evidence of
      // what a dynamic PRD/design renderer will resolve at runtime.
      if (hasMaterialTemplateSyntax(link.target)) continue;
      let url: URL;
      try {
        url = new URL(link.target, pathToFileURL(file));
      } catch {
        continue;
      }
      if (['http:', 'https:'].includes(url.protocol)) {
        asset.state = 'remote-unread';
        asset.protocol = url.protocol.slice(0, -1);
        asset.host = url.hostname;
        continue;
      }
      if (url.protocol === 'data:') {
        asset.state = 'inline-unreviewed';
        continue;
      }
      if (url.protocol !== 'file:' || url.hostname || link.target.includes('\\')) continue;
      if (link.kind === 'reference') continue;
      // A remote base element changes browser resolution; static local bytes
      // must not be guessed as the file the reader would actually see.
      if (parsed.issues.some((issue) => issue.code === 'base-url')) continue;
      let assetFile: string;
      try {
        url.search = '';
        url.hash = '';
        assetFile = fileURLToPath(url);
      } catch {
        continue;
      }
      if (!inside(base, assetFile)) {
        asset.state = 'outside-root';
        continue;
      }
      asset.location = {
        ...(ref.source ? { source: ref.source } : {}),
        path: relative(base, assetFile).split('\\').join('/'),
      };
      if (isContextExcluded(policy, assetFile)) {
        asset.state = 'excluded';
        continue;
      }
      try {
        assetFile = await boundedPath(base, relative(base, assetFile));
        const data = await read(assetFile, MAX_ASSET_BYTES);
        if (!data) {
          asset.state = 'budget-exceeded';
          report.truncated = true;
          continue;
        }
        asset.state = 'local-bytes';
        asset.bytes = data.length;
        asset.sha256 = sha256(data);
      } catch (error) {
        asset.state = failure(error);
      }
    }
  }
  report.coverage.documents = report.documents.length;
  for (const document of report.documents) {
    if (document.roles.filter((role) => role !== 'unclassified').length > 1)
      report.issues.push({
        code: 'role-conflict',
        document: document.locator,
        message:
          'The same document has different declared roles; this reader does not choose a business authority.',
      });
  }
  const { digest: _digest, ...binding } = report;
  report.digest = sha256(canonical(binding));
  return report;
}
