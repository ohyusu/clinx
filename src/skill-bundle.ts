import { z } from 'zod';
import { createHash } from 'node:crypto';

/** Bounded, portable regular-file attachments. These are data, not an archive
 * extraction request or permission to execute a script. SKILL.md is owned by
 * the existing resource's name, description and instruction fields. */
export const MAX_SKILL_ATTACHMENT_BYTES = 96 * 1024;
export const MAX_SKILL_ATTACHMENT_COUNT = 64;
const MAX_FILE = 64 * 1024;
const reserved = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;

export function portableSkillPath(path: string): boolean {
  const parts = path.split('/');
  return (
    path.length <= 240 &&
    parts.length <= 12 &&
    path.toLowerCase() !== 'skill.md' &&
    parts.every(
      (part) =>
        /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,95}$/.test(part) &&
        !part.endsWith('.') &&
        !reserved.test(part) &&
        !['node_modules', '__pycache__'].includes(part.toLowerCase()),
    )
  );
}

const attachment = z.strictObject({
  path: z
    .string()
    .min(1)
    .max(240)
    .refine(portableSkillPath, 'Use a portable Skill-relative file path, not SKILL.md.'),
  dataBase64: z
    .string()
    .max(Math.ceil(MAX_FILE / 3) * 4)
    .refine((text) => {
      if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return false;
      const bytes = Buffer.from(text, 'base64');
      return bytes.length <= MAX_FILE && bytes.toString('base64') === text;
    }, 'Use canonical Base64 for a regular file of at most 64 KiB.'),
});

export const skillAttachmentsSchema = z
  .array(attachment)
  .max(MAX_SKILL_ATTACHMENT_COUNT)
  .superRefine((files, ctx) => {
    const paths = new Map<string, { spelling: string; file: boolean }>();
    let total = 0;
    for (const [index, file] of files.entries()) {
      total += Buffer.from(file.dataBase64, 'base64').length;
      const parts = file.path.split('/');
      for (let i = 1; i <= parts.length; i++) {
        const spelling = parts.slice(0, i).join('/');
        const key = spelling.toLowerCase();
        const leaf = i === parts.length;
        const seen = paths.get(key);
        if (seen && (seen.spelling !== spelling || seen.file || leaf)) {
          ctx.addIssue({
            code: 'custom',
            path: [index, 'path'],
            message: 'Duplicate, case-folded or file/directory-conflicting Skill attachment path.',
          });
          break;
        }
        paths.set(key, { spelling, file: leaf });
      }
      if (parts[0]?.toLowerCase() === 'skill.md')
        ctx.addIssue({
          code: 'custom',
          path: [index, 'path'],
          message: 'SKILL.md is the generated entry, not an attachment directory.',
        });
    }
    if (total > MAX_SKILL_ATTACHMENT_BYTES)
      ctx.addIssue({ code: 'custom', message: 'Skill attachments exceed 96 KiB total.' });
  });

export type SkillAttachment = z.infer<typeof attachment>;
export function skillAttachmentManifest(files: readonly SkillAttachment[]) {
  return files
    .map(({ path, dataBase64 }) => {
      const bytes = Buffer.from(dataBase64, 'base64');
      return {
        path,
        sizeBytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

// Portable source identities are separate from local checkout paths. A full
// object ID is required; branch names and mutable URL aliases are not versions.
export const gitObjectIdSchema = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
export const gitSkillPathSchema = z
  .string()
  .min(1)
  .max(240)
  .refine(
    (value) =>
      value === '.' ||
      (value.split('/').length <= 12 &&
        value
          .split('/')
          .every(
            (part) =>
              /^[A-Za-z0-9_.-]{1,96}$/.test(part) &&
              !['.', '..', '.git'].includes(part.toLowerCase()) &&
              !part.endsWith('.'),
          )),
    'Select a portable repository-relative Skill directory or "." for the repository root.',
  );
export const gitSkillSourceSchema = z
  .strictObject({
    kind: z.literal('git'),
    commit: gitObjectIdSchema,
    tree: gitObjectIdSchema,
    path: gitSkillPathSchema,
    header: z
      .string()
      .min(1)
      .max(8192)
      .refine((value) => Buffer.byteLength(value, 'utf8') <= 8192),
    entrySha256: z.string().regex(/^[a-f0-9]{64}$/),
    bundleDigest: z.string().regex(/^[a-f0-9]{64}$/),
    executableFiles: z
      .array(z.string().refine((path) => path === 'SKILL.md' || portableSkillPath(path)))
      .max(65)
      .refine((paths) => new Set(paths).size === paths.length),
  })
  .refine((value) => value.commit.length === value.tree.length, 'Git object formats must agree.');
export type GitSkillSource = z.infer<typeof gitSkillSourceSchema>;
