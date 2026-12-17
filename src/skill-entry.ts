import { isMap, isScalar, parseDocument } from 'yaml';
import { canonical, sha256, compareText } from './files.js';
import { gitSkillSourceSchema, type GitSkillSource } from './skill-bundle.js';

const invalid = (message: string): never => {
  throw new Error('Unsupported Skill entry: ' + message);
};
const validText = (value: string) =>
  Buffer.from(value, 'utf8').toString('utf8') === value &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(value);

/** Preserve exact UTF-8 header and body bytes, rather than serializing YAML.
 * Reject alias/tag/unknown or permission-bearing metadata before accepting it.
 * No script, template, custom YAML constructor or dependency is evaluated. */
export function parsePortableSkillEntry(entry: string) {
  if (!validText(entry) || Buffer.byteLength(entry, 'utf8') > 64 * 1024)
    invalid('expected bounded UTF-8 text');
  const opening = /^---\r?\n/.exec(entry);
  if (!opening) return invalid('SKILL.md must begin with a YAML frontmatter delimiter');
  const rest = entry.slice(opening[0].length);
  const ending = /^---\r?\n/m.exec(rest);
  if (!ending) return invalid('missing closing frontmatter delimiter');
  const boundary = opening[0].length + ending.index + ending[0].length;
  const header = entry.slice(0, boundary),
    body = entry.slice(boundary);
  if (Buffer.byteLength(header, 'utf8') > 8192 || !body.trim())
    return invalid('frontmatter exceeds 8 KiB or body is empty');
  const yaml = rest.slice(0, ending.index);
  if (/^%/m.test(yaml)) return invalid('YAML directives are not supported');
  const doc = parseDocument(yaml, { version: '1.2', strict: true, uniqueKeys: true, merge: false });
  if (
    doc.errors.length ||
    doc.warnings.length ||
    !isMap(doc.contents) ||
    doc.contents.anchor ||
    doc.contents.tag
  )
    return invalid('use one ordinary YAML mapping without custom tags or anchors');
  const scalar = (node: unknown): string => {
    if (
      !isScalar(node) ||
      node.anchor ||
      node.tag ||
      typeof node.value !== 'string' ||
      !validText(node.value)
    )
      return invalid('frontmatter values must be ordinary strings');
    return node.value;
  };
  const fields = new Map<string, string>();
  for (const pair of doc.contents.items) {
    const key = scalar(pair.key);
    if (key === 'metadata') {
      const map = pair.value;
      if (!isMap(map) || map.anchor || map.tag)
        return invalid('metadata must be a string-to-string map');
      for (const item of map.items) {
        scalar(item.key);
        scalar(item.value);
      }
      continue;
    }
    if (!['name', 'description', 'license', 'compatibility'].includes(key))
      return invalid(
        'unrecognized or permission-bearing field ' +
          key +
          '; review and adapt the original source explicitly',
      );
    fields.set(key, scalar(pair.value));
  }
  const name = fields.get('name'),
    description = fields.get('description');
  if (
    !name ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) ||
    name.length > 64 ||
    !description ||
    !description.trim() ||
    description.length > 1024
  )
    return invalid(
      'a standard name and nonempty description of at most 1024 characters are required',
    );
  const compatibility = fields.get('compatibility');
  if (compatibility !== undefined && (!compatibility.trim() || compatibility.length > 500))
    return invalid('compatibility must be 1–500 characters');
  return { name, description, header, body };
}

export type SkillFileBytes = { path: string; contents: Buffer };
export function gitSkillManifest(entries: readonly SkillFileBytes[]) {
  return entries
    .map(({ path, contents }) => ({ path, sizeBytes: contents.length, sha256: sha256(contents) }))
    .sort((a, b) => compareText(a.path, b.path));
}
export function gitSkillBundleDigest(entries: readonly SkillFileBytes[]) {
  return sha256(canonical(gitSkillManifest(entries)));
}

/** Exact native bytes, even for an older captured resource version. */
export function verifiedGitSkillEntry(
  source: GitSkillSource,
  name: string,
  description: string,
  body: string,
  attachments: readonly SkillFileBytes[],
) {
  gitSkillSourceSchema.parse(source);
  const original = source.header + body;
  const parsed = parsePortableSkillEntry(original);
  const entry = Buffer.from(original, 'utf8');
  const entries = [{ path: 'SKILL.md', contents: entry }, ...attachments];
  if (
    parsed.header !== source.header ||
    parsed.body !== body ||
    parsed.name !== name ||
    parsed.description !== description ||
    (source.path !== '.' && source.path.split('/').at(-1) !== name) ||
    sha256(entry) !== source.entrySha256 ||
    gitSkillBundleDigest(entries) !== source.bundleDigest ||
    source.executableFiles.some((path) => !entries.some((file) => file.path === path))
  )
    return invalid('saved Git source identity does not match the complete Skill package');
  return entry;
}
