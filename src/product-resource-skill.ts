import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { Marked } from 'marked';
import { parseFragment } from 'parse5';
import {
  skillAttachmentsSchema,
  type SkillAttachment,
  type GitSkillSource,
} from './skill-bundle.js';
import { verifiedGitSkillEntry } from './skill-entry.js';

const MAX_BODY_BYTES = 48 * 1024;
const markdown = new Marked();
const hash = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export interface ProductResourceSkillSource {
  id: string;
  revision: number;
  type: string;
  skillName: string | null;
  description: string;
  content: string;
  skillFiles?: SkillAttachment[] | undefined;
  gitSkillSource?: GitSkillSource | undefined;
}

export interface ProductResourceSkillExport {
  filename: string;
  contentType: 'application/zip';
  bytes: Buffer;
  resourceId: string;
  resourceRevision: number;
  resourceDigest: string;
  skillName: string;
  sha256: string;
  files: { path: string; sha256: string; sizeBytes: number }[];
}

export class ProductResourceSkillError extends Error {
  readonly status = 400;
  readonly code = 'invalid_skill';

  constructor(message: string) {
    super(message);
    this.name = 'ProductResourceSkillError';
  }
}

function reject(message: string): never {
  throw new ProductResourceSkillError(message);
}

function validText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    Buffer.from(value, 'utf8').toString('utf8') === value &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(value)
  );
}

function yamlString(value: string): string {
  // JSON strings are YAML double-quoted scalars. Escape YAML line separators too,
  // so the caller's description can never add another front-matter field.
  return JSON.stringify(value).replace(/[\u2028\u2029]/g, (character) =>
    character === '\u2028' ? '\\u2028' : '\\u2029',
  );
}

function checkReference(target: string, paths: ReadonlySet<string>): void {
  if (target === '' || target.startsWith('#') || /^(?:\.\/)?SKILL\.md(?:#[^\s]*)?$/.test(target))
    return;
  try {
    const url = new URL(target);
    if (
      /^https?:\/\//i.test(target) &&
      ['https:', 'http:'].includes(url.protocol) &&
      url.hostname &&
      !url.username &&
      !url.password
    )
      return;
  } catch {
    // A local or malformed target cannot be fulfilled by this single-file export.
  }
  const local = target.split('#', 1)[0]!.replace(/^\.\//, '');
  if (paths.has(local)) return;
  reject(
    'A linked file is missing from this Skill package. Include it using its exact relative path, inline its content, or use an HTTP(S) reference.',
  );
}

function checkHtml(source: string, paths: ReadonlySet<string>): void {
  const queue: unknown[] = [parseFragment(source)];
  while (queue.length) {
    const node = queue.pop() as {
      attrs?: { name: string; value: string }[];
      childNodes?: unknown[];
      content?: unknown;
      tagName?: string;
    };
    // CSS imports and executable/embedded documents have dependencies that a
    // single Markdown file cannot package or validate.
    if (['script', 'style', 'iframe', 'object', 'embed'].includes(node.tagName ?? ''))
      reject('Use Markdown instructions without embedded scripts, styles or documents.');
    for (const attribute of node.attrs ?? []) {
      if (['href', 'src', 'poster', 'action', 'formaction'].includes(attribute.name))
        checkReference(attribute.value, paths);
      if (
        attribute.name === 'srcset' ||
        (attribute.name === 'style' && /(?:url\s*\(|@import)/i.test(attribute.value))
      )
        reject(
          'Embedded HTML asset collections and CSS file references are not supported by this Markdown Skill editor.',
        );
    }
    queue.push(...(node.childNodes ?? []));
    if (node.content) queue.push(node.content);
  }
}

function checkInstructions(content: string, paths: ReadonlySet<string>): void {
  if (/^\s*---(?:[ \t]*\r?\n|[ \t]*$)/.test(content))
    reject(
      'Enter Markdown instructions without front matter; skill name and description are separate fields.',
    );
  // These conventional skill-relative paths promise files in the package.
  // Repository paths such as src/orders.ts are legitimate work inputs and are
  // not treated as bundled files. No repository or external URL is read here.
  // Recognize literal conventional Skill-relative paths in prose and commands.
  // This is not a script dependency resolver; arbitrary computed paths remain
  // the author's responsibility. Target-repository paths are not bundle paths.
  const literals =
    /(?:^|[\s\x60"'(<])((?:(?:\.\.?)[\\/])*(?:scripts|references|assets)[\\/][A-Za-z0-9_.\/-]*|\$(?:\{(?:SKILL_DIR|SKILL_ROOT)\}|SKILL_DIR|SKILL_ROOT)[\\/][A-Za-z0-9_.\/-]*)/gim;
  for (const match of content.matchAll(literals)) {
    const path = match[1]!
      .replace(/^\.\//, '')
      .replace(/^\$(?:\{(?:SKILL_DIR|SKILL_ROOT)\}|SKILL_DIR|SKILL_ROOT)\//, '')
      .replace(/\.+$/, '');
    if (
      !paths.has(path) &&
      ![...paths].some((file) => file.startsWith(path.endsWith('/') ? path : path + '/'))
    )
      reject('A referenced Skill attachment is not included: ' + path);
  }
  try {
    const tokens = markdown.lexer(content);
    markdown.walkTokens(tokens, (token) => {
      if (token.type === 'link' || token.type === 'image')
        checkReference(token.href as string, paths);
      if (token.type === 'html') checkHtml(token.raw, paths);
    });
  } catch (error) {
    if (error instanceof ProductResourceSkillError) throw error;
    reject('The Markdown instructions could not be checked for this Skill export.');
  }
}

/** Deterministic ZIP regular-file entry, without compression,
 * extra fields, archive comments, symlinks, timestamps from the host or disk I/O. */
function zipEntry(path: string, contents: Buffer, offset: number) {
  const name = Buffer.from(path, 'utf8');
  const checksum = crc32(contents);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x0800, 6);
  local.writeUInt16LE(0, 8);
  local.writeUInt16LE(0, 10);
  local.writeUInt16LE(33, 12); // 1980-01-01, the first representable DOS date.
  local.writeUInt32LE(checksum, 14);
  local.writeUInt32LE(contents.length, 18);
  local.writeUInt32LE(contents.length, 22);
  local.writeUInt16LE(name.length, 26);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(0x0314, 4); // Unix, ZIP 2.0.
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(0, 10);
  central.writeUInt16LE(0, 12);
  central.writeUInt16LE(33, 14);
  central.writeUInt32LE(checksum, 16);
  central.writeUInt32LE(contents.length, 20);
  central.writeUInt32LE(contents.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE((0o100644 << 16) >>> 0, 38);

  central.writeUInt32LE(offset, 42);
  return { local: Buffer.concat([local, name, contents]), central: Buffer.concat([central, name]) };
}

function skillZip(files: readonly { path: string; contents: Buffer }[]): Buffer {
  const locals: Buffer[] = [],
    centrals: Buffer[] = [];
  let offset = 0,
    centralSize = 0;
  for (const file of files) {
    const entry = zipEntry(file.path, file.contents, offset);
    locals.push(entry.local);
    centrals.push(entry.central);
    offset += entry.local.length;
    centralSize += entry.central.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}

/** Export the caller's already-authorized, exact stored resource snapshot.
 * The caller computes resourceDigest from the complete stored resource and
 * rejects stale/unauthorized reads before calling. This function performs no
 * installation, discovery, network access, model invocation or filesystem I/O. */
export function buildProductResourceSkillFiles(
  resource: ProductResourceSkillSource,
  resourceDigest: string,
) {
  if (!resource || resource.type !== 'skill')
    reject('Only a skill resource can be exported as a skill package.');
  if (
    typeof resource.id !== 'string' ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(resource.id) ||
    !Number.isSafeInteger(resource.revision) ||
    resource.revision < 1 ||
    typeof resourceDigest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(resourceDigest)
  )
    reject('The skill export requires an exact resource identity, revision and digest.');
  const name = resource.skillName;
  if (
    typeof name !== 'string' ||
    name.length > 64 ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) ||
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(name)
  )
    reject(
      'Use a skill name of 1–64 lowercase letters or digits separated by single hyphens; reserved device names are not supported.',
    );
  if (
    !validText(resource.description) ||
    !resource.description.trim() ||
    resource.description.length > 1024
  )
    reject('Give the skill a nonempty trigger description of at most 1024 characters.');
  if (
    !validText(resource.content) ||
    !resource.content.trim() ||
    Buffer.byteLength(resource.content, 'utf8') > MAX_BODY_BYTES
  )
    reject('Provide nonempty Markdown instructions of at most 48 KiB UTF-8.');
  const parsed = skillAttachmentsSchema.safeParse(resource.skillFiles ?? []);
  if (!parsed.success)
    reject(
      'Invalid Skill attachments: ' + parsed.error.issues.map((issue) => issue.message).join('; '),
    );
  const attachments = parsed.data.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  checkInstructions(resource.content, new Set(attachments.map((file) => file.path)));

  const instructions =
    [
      '---',
      'name: ' + yamlString(name),
      'description: ' + yamlString(resource.description),
      'metadata:',
      '  clinx-resource-id: ' + yamlString(resource.id),
      '  clinx-resource-revision: ' + yamlString(String(resource.revision)),
      '  clinx-resource-digest: ' + yamlString(resourceDigest),
      '---',
      '',
    ].join('\n') +
    resource.content +
    (resource.content.endsWith('\n') ? '' : '\n');
  const auxiliary = attachments.map((file) => ({
    path: file.path,
    contents: Buffer.from(file.dataBase64, 'base64'),
  }));
  let entry = Buffer.from(instructions, 'utf8');
  if (resource.gitSkillSource) {
    try {
      entry = verifiedGitSkillEntry(
        resource.gitSkillSource,
        name,
        resource.description,
        resource.content,
        auxiliary,
      );
    } catch (error) {
      reject(error instanceof Error ? error.message : 'Invalid saved Git Skill source.');
    }
  }
  const entries = [
    { path: name + '/SKILL.md', contents: entry },
    ...auxiliary.map((file) => ({ path: name + '/' + file.path, contents: file.contents })),
  ];
  return { name, entries };
}

export function exportProductResourceSkill(
  resource: ProductResourceSkillSource,
  resourceDigest: string,
): ProductResourceSkillExport {
  const { name, entries } = buildProductResourceSkillFiles(resource, resourceDigest);
  const bytes = skillZip(entries);
  return {
    filename: name + '-v' + resource.revision + '.zip',
    contentType: 'application/zip',
    bytes,
    resourceId: resource.id,
    resourceRevision: resource.revision,
    resourceDigest,
    skillName: name,
    sha256: hash(bytes),
    files: entries.map(({ path, contents }) => ({
      path,
      sha256: hash(contents),
      sizeBytes: contents.length,
    })),
  };
}
