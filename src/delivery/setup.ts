import { pathEntry, type Correction, type SitePath } from './site-paths.js';
import { lstatSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, isAbsolute, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { readJson } from '../evidence.js';
import { digest, ensure } from '../identity.js';
import type { Workspace } from '../task.js';
import { projectRoots } from '../linked.js';
import { DeliveryPlan, inventory } from './plan.js';
import { parseProfile, profileForWork, type Profile } from './profile.js';

export function saveProfile(profile: Profile, file: string | undefined, scope: string) {
  if (!file) return profile;
  const path = join(realpathSync.native(dirname(resolve(file))), basename(resolve(file)));
  for (const dir of [scope, ...projectRoots(profile.plan)]) {
    const delta = relative(realpathSync.native(dir), path);
    ensure(
      delta === '..' || delta.startsWith('..' + sep) || isAbsolute(delta),
      'PROFILE',
      'Keep the profile outside project and state directories',
    );
  }
  const data = JSON.stringify(profile, null, 2) + '\n';
  ensure(Buffer.byteLength(data) <= 524288, 'PROFILE', 'Reduce the profile to 512 KiB or less');
  writeFileSync(path, data, { flag: 'wx', mode: 0o600 });
  return {
    path,
    title: profile.title,
    digest: digest(profile),
    root: profile.plan.root,
    ...(profile.plan.links ? { links: profile.plan.links } : {}),
    authorized: false,
  };
}

const one = { type: 'string' } as const;
const many = { ...one, multiple: true } as const;

export async function setupProfile(args: string[], api: Workspace, scope: string) {
  ensure(api.personal, 'LOCAL_ONLY', 'Use a personal workspace');
  if (args[0] === 'profile') {
    const { values: v, tokens } = parseArgs({
      args: args.slice(1),
      tokens: true,
      options: { file: one, title: one, ttl: one, save: one },
    });
    ensure(
      tokens.length === Object.keys(v).length && v.file,
      'INPUT',
      'Supply one reviewed delivery plan file',
    );
    const plan = DeliveryPlan.parse(await readJson(v.file));
    const { work } = await api.result(plan.work);
    const profile = profileForWork(
      plan,
      work.goal,
      v.title ?? plan.build.label,
      Number(v.ttl ?? 600),
    );
    return saveProfile(profile, v.save, scope);
  }
  const { values: v, tokens } = parseArgs({
    args: args.slice(1),
    tokens: true,
    options: {
      root: one,
      base: one,
      page: one,
      path: one,
      asset: many,
      write: many,
      config: one,
      recipe: one,
      title: one,
      ttl: one,
      host: one,
      executable: one,
      browser: one,
      editor: one,
      selector: one,
      'task-label': one,
      expect: one,
      protect: one,
      keep: one,
      save: one,
    },
  });
  const names = new Set<string>();
  for (const token of tokens) {
    ensure(
      token.kind === 'option' &&
        (token.name === 'asset' || token.name === 'write' || !names.has(token.name)),
      'INPUT',
      'Specify each option once except --asset and --write',
    );
    names.add(token.name);
  }
  ensure(
    v.root &&
      v.page &&
      v.base &&
      v.config &&
      v.browser &&
      v.executable &&
      v.write?.length &&
      v.selector &&
      v.protect &&
      v.expect &&
      v.expect.trim() &&
      v.keep &&
      v.keep.trim(),
    'INPUT',
    'Provide the source files, local consumer, host, editable files and both visible checks. See clinx deliver help.',
  );
  const kind = z.enum(['command', 'codex', 'claude']).parse(v.host);
  ensure(!v.editor || kind === 'command', 'HOST', 'Only a command can use a fixed editor script');
  ensure(
    v.selector.trim() !== v.protect.trim(),
    'PROFILE',
    'Choose a separate visible control to protect',
  );
  ensure(lstatSync(v.root).isDirectory(), 'ROOT', 'Select a direct directory');
  const root = realpathSync.native(v.root);
  const files = await inventory(root);
  const assets = [v.page, ...(v.asset ?? [])];
  const editable = v.write;
  const fixed = [v.config, v.recipe ?? v.config, ...(v.editor ? [v.editor] : [])];
  ensure(
    new Set(assets).size === assets.length &&
      new Set(editable).size === editable.length &&
      [...assets, ...fixed].every((p) => files.has(p)) &&
      editable.every((p) => assets.includes(p) && !fixed.includes(p)),
    'PROFILE',
    'Choose existing direct files and a unique writable subset of the page and its assets. Keep settings and programs fixed.',
  );
  const entry = v.path ?? '/';
  const output = webProfile({
    title: v.title ?? 'Local page',
    ttlSeconds: Number(v.ttl ?? 600),
    taskLabel: v['task-label'],
    root,
    base: v.base,
    entry,
    config: v.config,
    recipe: v.recipe,
    host: kind,
    executable: v.executable,
    editor: v.editor,
    browser: v.browser,
    selector: v.selector,
    expect: v.expect.trim(),
    protect: v.protect,
    keep: v.keep.trim(),
    editable,
    assets: assets.map((file, index) => ({
      file,
      path: index ? '/' + file.split('/').map(encodeURIComponent).join('/') : entry,
    })),
  });
  return saveProfile(output, v.save, scope);
}

// Manual configuration and a reviewed local site produce the same delivery plan.
export function webProfile(v: {
  title: string;
  ttlSeconds: number;
  taskLabel?: string | undefined;
  requireMatchingSite?: true;
  paths?: SitePath[];
  root: string;
  base: string;
  entry: string;
  config: string;
  recipe?: string | undefined;
  host: 'command' | 'codex' | 'claude';
  executable: string;
  editor?: string | undefined;
  browser: string;
  selector?: string | undefined;
  expect?: string | undefined;
  correction?: Correction | undefined;
  correctionSource?: string | undefined;
  protect?: string | undefined;
  keep?: string | undefined;
  editable: string[];
  assets: { file: string; path: string }[];
}) {
  const { title, root, editable, entry, host: kind } = v;
  const assets = v.assets.map((a) => a.file);
  const bindings = v.assets.map(({ path }, index) => ({
    id: index ? 'asset-' + index : 'page',
    kind: 'asset',
    path,
  }));
  const rows = [
    ...(v.correction
      ? []
      : [
          { id: 'web-result', category: 'required', selector: v.selector, value: v.expect?.trim() },
        ]),
    ...(v.correction && v.protect === undefined && v.keep === undefined
      ? []
      : [{ id: 'web-guard', category: 'protect', selector: v.protect, value: v.keep?.trim() }]),
  ];
  const extra = v.paths?.map((p, i) => pathEntry(entry, p, i, v.correction)) ?? [];
  return parseProfile({
    title,
    ttlSeconds: v.ttlSeconds,
    ...(v.taskLabel !== undefined ? { taskLabel: v.taskLabel } : {}),
    ...(v.correction ? { correction: v.correction, correctionSource: v.correctionSource } : {}),
    ...(v.requireMatchingSite ? { requireMatchingSite: true } : {}),
    checks: [
      ...rows.map(({ id, category, selector, value }) => ({
        id,
        category,
        subject: 'web',
        method: 'automated',
        when: '打开 ' + entry + '，查看 ' + selector,
        expect: value,
      })),
      ...extra.map(({ check }) => check),
    ],
    combinations: [
      {
        id: 'web-local',
        environment: v.base,
        consumer: 'Chromium',
        data: '本机页面',
        checks: [...rows.map((r) => r.id), ...extra.map(({ check }) => check.id)],
      },
    ],
    plan: {
      root,
      writable: editable,
      host: {
        host: kind,
        executable: v.executable,
        ...(v.editor ? { args: [v.editor], inputs: [v.editor] } : {}),
      },
      browser: v.browser,
      build: {
        label: title,
        summary: 'Local page and declared assets',
        preview: v.base + entry,
        configuration: v.config,
        components: assets.map((file, index) => ({
          id: bindings[index]!.id,
          source: [file],
          recipe: v.recipe ?? v.config,
          artifact: file,
        })),
      },
      probes: [
        {
          base: v.base,
          combination: 'web-local',
          bindings,
          ...(extra.length
            ? {
                timeoutMs: Math.min(
                  10000,
                  Math.floor(
                    3600000 /
                      ((rows.length + extra.length) * (1 + 2 * bindings.length) +
                        extra.reduce((n, e) => n + e.test.steps.length, 0)),
                  ),
                ),
              }
            : {}),
          tests: [
            ...rows.map(({ id, selector, value }) => ({
              kind: 'browser',
              path: entry,
              check: id,
              steps: [],
              assertions: [{ selector, values: [value] }],
            })),
            ...extra.map(({ test }) => test),
          ],
        },
      ],
    },
  });
}
