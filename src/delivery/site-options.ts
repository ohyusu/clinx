import { isAbsolute, basename, dirname, join, relative, resolve, sep } from 'node:path';
import { realpathSync, lstatSync } from 'node:fs';
import { z } from 'zod';
import { controls } from '../workspace.js';
import { ensure, digest } from '../identity.js';
import { validateSite } from './site-observe.js';

const location = z
  .string()
  .min(1)
  .max(4096)
  .refine((s) => !controls.test(s));
const file = location.refine(
  (s) =>
    !isAbsolute(s) && !s.includes('\\') && s.split('/').every((p) => p && p !== '.' && p !== '..'),
);
const schema = z.strictObject({
  site: location,
  apiPath: location.optional(),
  reference: location.optional(),
  browser: location.refine(isAbsolute),
  executable: location.refine(isAbsolute),
  host: z.enum(['command', 'codex', 'claude']),
  editor: file.optional(),
  config: file.default('package.json'),
  save: location.optional(),
});
export type SiteOptions = z.input<typeof schema>;
export type SiteSettings = z.output<typeof schema>;

function identity(path: string, dir = false) {
  const absolute = realpathSync(path);
  const s = lstatSync(absolute, { bigint: true });
  ensure(
    dir ? s.isDirectory() : s.isFile() && !!(s.mode & 0o111n),
    'SITE_TOOL',
    '请选择已有的可信程序和目录。',
  );
  return digest([
    absolute,
    String(s.dev),
    String(s.ino),
    ...(dir ? [] : [String(s.size), String(s.ctimeNs), String(s.mode)]),
  ]);
}
export function siteOptions(raw: SiteOptions, roots: string[], state: string) {
  const settings = schema.parse(raw);
  settings.site = validateSite(settings.site).href;
  if (settings.apiPath !== undefined) {
    ensure(roots.length >= 2, 'SCOPE', '请同时选择页面和服务所在的独立工程目录。');
    ensure(
      settings.apiPath.length <= 300 &&
        /^\/[a-z0-9_-][a-z0-9_.-]*(?:\/[a-z0-9_-][a-z0-9_.-]*)*$/i.test(settings.apiPath) &&
        settings.apiPath !== new URL(settings.site).pathname,
      'FLOW_PATH',
      '--check-api 仅接受独立的接口路径，不要提供域名、查询串或片段。',
    );
  }
  if (settings.reference !== undefined) {
    const reference = validateSite(settings.reference),
      target = new URL(settings.site);
    ensure(
      settings.apiPath &&
        reference.pathname === target.pathname &&
        reference.origin !== target.origin,
      'FLOW_REFERENCE',
      '--reference-site 需要 --check-api 和另一处相同页面路径的可信本机地址。',
    );
    settings.reference = reference.href;
  }
  ensure(
    !settings.editor || settings.host === 'command',
    'SITE_TOOL',
    '仅命令方式可以指定固定脚本。',
  );
  ensure(roots.length > 0, 'SCOPE', '请先用 --root 明确指定授权工程。');
  const fixed = [...roots, state].map((p) => realpathSync(p));
  if (settings.save) {
    const parent = realpathSync(dirname(resolve(settings.save)));
    const path = join(parent, basename(resolve(settings.save)));
    ensure(
      fixed.every((root) => {
        const rel = relative(root, path);
        return isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep);
      }),
      'PROFILE',
      '请将项目方案保存到所有工程和工作区状态目录之外。',
    );
    ensure(
      !lstatSync(path, { throwIfNoEntry: false }),
      'PROFILE',
      '项目方案文件已经存在。请使用 --delivery-profile 或选择一个新文件。',
    );
    settings.save = path;
  }
  const stamp = () =>
    digest([
      identity(settings.browser),
      identity(settings.executable),
      ...fixed.map((r) => identity(r, true)),
      ...(settings.save ? [identity(dirname(settings.save), true)] : []),
    ]);
  const initial = stamp();
  const check = () => {
    let current;
    try {
      current = stamp();
    } catch {
      /* unavailable */
    }
    ensure(
      current === initial,
      'SITE_CHANGED',
      '浏览器、编辑程序或目录已变化，请先核对，再重启工作台。',
      409,
    );
  };
  return { settings, check };
}
