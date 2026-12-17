import { z } from 'zod';
import type { Workspace } from '../task.js';
import type { Database } from '../storage/database.js';
import type { ProjectSelection } from '../projects.js';
import { ensure, Fault, newId, digest } from '../identity.js';
import { LocalDelivery } from './workbench.js';
import { siteOptions, type SiteOptions } from './site-options.js';
import { inventory, snapshot } from './plan.js';
import { observationFence } from './recovery.js';
import { indexSite, ordinary, pageName, sourcesFor, staticPath, changed } from './site-files.js';
import { checkFlowApi } from './flow-browser-network.js';
import {
  readFlow,
  type FlowObservation,
  type FlowVisit,
  type FlowAction,
  type FlowButton,
} from './flow-observe.js';
import {
  AcceptFlow,
  flowProfile,
  type FlowPair,
  type LocatedFlow,
  visiblePair,
} from './flow-profile.js';
import { saveProfile } from './setup.js';
import { publicSample } from './flow-json.js';

const request = z.strictObject({ request: z.uuid() });
const index = z.int().min(0).max(255);
const attempt = request.extend({ ticket: z.uuid(), select: index, option: index, button: index });
const follow = request.extend({
  ticket: z.uuid(),
  trial: z.uuid(),
  filtered: index,
  control: index,
});
type Choices = { filtered: FlowButton; control: FlowButton };
type Actions = { filtered: FlowAction; control: FlowAction };
interface PairReading {
  snapshots: { filtered: FlowObservation; control: FlowObservation };
  pair: FlowPair;
}
interface Reading {
  ticket: string;
  expires: number;
  place: LocatedFlow;
  original: FlowObservation;
  tree: string;
  fence: number;
  result?: { trial: string; actions: Actions; target: PairReading; comparison?: PairReading };
}
const issue = '站点、版本或工程文件已变化，请重新核对来源。';
function signature({ assets, build, instance }: FlowObservation) {
  return digest({
    assets: [...assets].sort((a, b) => a.path.localeCompare(b.path)),
    build,
    instance,
  });
}
async function inspect(roots: string[], start = false) {
  const all = [];
  for (const root of roots) {
    const hashes = new Map<string, string>();
    const files = await inventory(root, undefined, start ? hashes : undefined);
    all.push({ root, hashes, stamp: snapshot(files) });
  }
  return { all, tree: digest(all.map((s) => [s.root, s.stamp])) };
}
function matchService(
  all: Awaited<ReturnType<typeof inspect>>['all'],
  root: string,
  build: string,
) {
  const candidates = all.flatMap((project) =>
    Array.from(project.hashes)
      .filter(([, hash]) => hash === build)
      .map(([file]) => ({ root: project.root, file })),
  );
  const item = candidates[0];
  ensure(
    item &&
      candidates.length === 1 &&
      item.root !== root &&
      item.file.split('/').every(ordinary) &&
      /\.(?:[cm]?js|ts|py|rb|php|go|java|kt|rs)$/i.test(item.file),
    'FLOW_SERVICE',
    candidates.length > 1
      ? '多个文件与同一服务版本一致。请缩小工程范围，确认实际运行的版本。'
      : '无法唯一匹配服务文件。请检查服务工程、运行版本和 X-Build。',
    409,
  );
  return { service: item.root, file: '@api/' + item.file };
}

// All origins, tools and eligible roots are set at startup. The UI can only
// select controls and files from the current observation. Step receipts live
// in this process; a lost reply must not dispatch another action.
export class FlowConnection {
  private readonly operator: ReturnType<typeof siteOptions>;
  private readonly stop = new AbortController();
  private readonly receipts = new Map<string, { input: string; output?: object }>();
  private current: Reading | undefined;
  private busy = false;
  private committed: { input: string; delivery: LocalDelivery } | undefined;
  constructor(
    options: SiteOptions,
    private readonly state: string,
    private readonly selection: ProjectSelection,
    private readonly db: Database,
  ) {
    this.operator = siteOptions(options, selection.roots, state);
    checkFlowApi(new URL(this.settings.site), this.settings.apiPath!);
  }
  get settings() {
    return this.operator.settings;
  }
  close() {
    this.stop.abort();
    this.current = undefined;
    this.receipts.clear();
  }
  private check = () => {
    ensure(!this.stop.signal.aborted, 'STOPPED', '工作台已关闭。', 409);
    this.selection.checkBinding();
    this.operator.check();
  };
  private async guard(api: Workspace) {
    this.check();
    api.assertLocalScope(this.state);
    const who = await api.me();
    ensure(
      api.personal &&
        who.actor === 'self' &&
        who.roles.includes('contributor') &&
        who.roles.includes('verifier'),
      'ROLE',
      '仅可在本机个人工作区接入。',
      403,
    );
    await this.selection.check();
    this.check();
  }
  private async exclusive<T>(api: Workspace, fn: (s: AbortSignal) => Promise<T>) {
    ensure(!this.busy, 'FLOW_BUSY', '请等待当前操作完成。', 409);
    this.busy = true;
    try {
      await this.guard(api);
      return await fn(AbortSignal.any([this.stop.signal, AbortSignal.timeout(70000)]));
    } finally {
      this.busy = false;
    }
  }
  private async once(id: string, data: unknown, fn: () => Promise<object>) {
    const input = digest(data),
      prior = this.receipts.get(id);
    if (prior) {
      ensure(
        prior.input === input && prior.output && this.current && this.current.expires > Date.now(),
        'FLOW_REVIEW',
        '原操作没有可用回执或请求内容已变化。请先核对实际影响。',
        409,
      );
      return structuredClone(prior.output);
    }
    ensure(
      this.receipts.size < 64,
      'FLOW_LIMIT',
      '本次操作次数已达上限，请先核对已发生的操作再重启工作台。',
      409,
    );
    const receipt: { input: string; output?: object } = { input };
    // Retire old samples without forgetting the request ids. An old reply
    // can never become the latest trial or be redispatched.
    for (const old of this.receipts.values()) delete old.output;
    this.receipts.set(id, receipt);
    const result = await fn();
    receipt.output = structuredClone(result);
    return result;
  }
  private async verify(api: Workspace, r: Reading, s: AbortSignal) {
    ensure(
      r === this.current && !this.committed && r.expires > Date.now(),
      'FLOW_STALE',
      '原核对已过期或失效，请重新接入。',
      409,
    );
    const { tree } = await inspect(this.selection.roots);
    await this.guard(api);
    observationFence(api, this.state, this.selection.roots, r.fence);
    ensure(r.tree === tree && !s.aborted && Date.now() < r.expires, 'FLOW_CHANGED', issue, 409);
  }
  private lookup(ticket: string) {
    const r = this.current;
    ensure(
      r && r.ticket === ticket && !this.committed,
      'FLOW_STALE',
      '原页面已被替换或已接入，请刷新后核对。',
      409,
    );
    return r;
  }
  async observe(api: Workspace, raw: unknown) {
    const data = request.parse(raw);
    return this.exclusive(api, async (s) => {
      ensure(!this.committed, 'FLOW_STALE', '已完成接入，请刷新。', 409);
      return this.once(data.request, data, async () => {
        this.current = undefined;
        const { site, browser, config, editor, apiPath } = this.settings,
          roots = this.selection.roots;
        const fence = observationFence(api, this.state, roots);
        const { tree, all } = await inspect(roots, true);
        const sources = await sourcesFor(roots);
        const path = new URL(site).pathname,
          page = pageName(path);
        const index = await indexSite(sources, page, s);
        const matches = new Map<string, (hash: string) => void>();
        matches.set(path, await index.matching(page));
        const original = await readFlow(
          {
            site,
            browser,
            apiPath: apiPath!,
            authorize: this.check,
            allowAsset: async (p, kind) => {
              ensure(staticPath(p, kind), 'FLOW_RESOURCE', '只允许本地匹配的静态文件。');
              matches.set(p, await index.matching(p.slice(1)));
            },
          },
          s,
        );
        ensure(
          original.assets.length <= 31 &&
            original.assets.some((a) => a.path === path) &&
            matches.size === original.assets.length &&
            new Set(original.assets.map((a) => a.path)).size === original.assets.length,
          'FLOW_RESOURCE',
          issue,
          409,
        );
        for (const asset of original.assets) {
          const match = matches.get(asset.path);
          if (!match) throw changed();
          match(asset.hash);
        }
        const { root: canonical, prefix } = index.unique();
        const root = sources.find((source) => source.canonical === canonical)!.root;
        const primary = all.find((entry) => entry.root === root)!;
        const assets = [...original.assets]
          .sort((a, b) =>
            a.path === path ? -1 : b.path === path ? 1 : a.path.localeCompare(b.path),
          )
          .map((a) => {
            const file = prefix + (a.path === path ? page : a.path.slice(1));
            ensure(primary.hashes.get(file) === a.hash, 'FLOW_CHANGED', issue, 409);
            return { file, path: a.path };
          });
        const { service, file } = matchService(all, root, original.build);
        ensure(
          primary.hashes.has(config) &&
            (!editor || primary.hashes.has(editor)) &&
            !assets.some((a) => a.file === editor || a.file === config),
          'FLOW_CONFIG',
          '请核对页面工程中的配置和编辑脚本，必须是独立文件。',
          409,
        );
        const files = [
          ...assets.map((a) => a.file).filter((f) => /\.(?:html?|m?js|css)$/i.test(f)),
          file,
        ];
        const { selects, buttons } = original;
        ensure(
          selects.length &&
            buttons.length &&
            selects.every(
              (c) =>
                publicSample(c.label) &&
                publicSample(c.selector, 500) &&
                c.options.every((o) => publicSample(o.label) && publicSample(o.value)),
            ) &&
            buttons.every((b) => publicSample(b.label) && publicSample(b.selector, 500)),
          'FLOW_CONTROL',
          '需要可公开显示的筛选条件和按钮。',
        );
        const ticket = newId(),
          expires = Date.now() + 600000;
        const place = { root, service, file, assets, files, controls: { selects, buttons } };
        const r: Reading = { ticket, expires, place, original, tree, fence };
        this.current = r;
        await this.verify(api, r, s);
        return {
          ticket,
          expires,
          root,
          service,
          files,
          config,
          ...(editor ? { editor } : {}),
          selects,
          buttons,
        };
      });
    });
  }
  async trySteps(api: Workspace, raw: unknown) {
    const data = attempt.parse(raw);
    return this.exclusive(api, async (s) => {
      const r = this.lookup(data.ticket);
      await this.verify(api, r, s);
      return this.once(data.request, data, async () => {
        delete r.result;
        const select = r.original.selects[data.select],
          button = r.original.buttons[data.button],
          option = select?.options[data.option];
        ensure(select && option && button, 'FLOW_CONTROL', '请使用页面实际提供的选项和按钮。');
        const { site, apiPath, reference } = this.settings;
        const actions = { filtered: { select, value: option.value, button }, control: { button } };
        const target = await this.readPair(api, r, s, site, actions);
        const comparison = reference
          ? await this.readPair(api, r, s, reference, actions)
          : undefined;
        const trial = newId();
        const result = {
          trial,
          target: visiblePair(target.pair, apiPath!),
          ...(comparison ? { reference: visiblePair(comparison.pair, apiPath!) } : {}),
        };
        r.result = { trial, actions, target, ...(comparison ? { comparison } : {}) };
        return result;
      });
    });
  }

  private async readPair(
    api: Workspace,
    r: Reading,
    s: AbortSignal,
    address: string,
    actions: Actions,
    continuation?: { prior: PairReading; choices: Choices },
  ): Promise<PairReading> {
    const { site, browser, apiPath } = this.settings;
    const visit: FlowVisit = {
      site: address,
      browser,
      apiPath: apiPath!,
      authorize: this.check,
      allowAsset: async (p, kind) => {
        ensure(
          staticPath(p, kind) && r.original.assets.some((a) => a.path === p),
          'FLOW_RESOURCE',
          '页面资源超出了原先核对的范围。',
          409,
        );
      },
    };
    const read = async (path: keyof Actions, expected?: FlowObservation) => {
      const prior = continuation?.prior.snapshots[path] ?? expected;
      const value = await readFlow(
        {
          ...visit,
          ...(prior ? { expected: prior } : {}),
          ...(continuation
            ? {
                outcome: {
                  button: continuation.choices[path],
                  prior: continuation.prior.pair[path],
                },
              }
            : {}),
        },
        s,
        actions[path],
      );
      ensure(
        value.result && (!prior || signature(value) === signature(prior)),
        'FLOW_CHANGED',
        issue,
        409,
      );
      await this.verify(api, r, s);
      return value;
    };
    const filtered = await read('filtered', address === site ? r.original : undefined);
    const control = await read('control', filtered);
    ensure(signature(filtered) === signature(control), 'FLOW_CHANGED', issue, 409);
    return {
      snapshots: { filtered, control },
      pair: { filtered: filtered.result!, control: control.result! },
    };
  }

  async outcome(api: Workspace, raw: unknown) {
    const data = follow.parse(raw);
    return this.exclusive(api, async (s) => {
      const r = this.lookup(data.ticket);
      await this.verify(api, r, s);
      return this.once(data.request, data, async () => {
        const previous = r.result;
        ensure(
          previous?.trial === data.trial && !previous.target.pair.filtered.outcome,
          'FLOW_STALE',
          '请从最新的试用结果选择要点开的按钮。',
          409,
        );
        ensure(
          previous.target.pair.filtered.retained &&
            (!previous.comparison || previous.comparison.pair.filtered.retained),
          'FLOW_CHANGED',
          '筛选条件已变化，请先复核并修正。',
          409,
        );
        const choose = (path: keyof Actions) => {
          const candidate = previous.target.pair[path].buttons[data[path]];
          ensure(
            candidate &&
              (!previous.comparison ||
                previous.comparison.pair[path].buttons.some(
                  (b) => digest(b) === digest(candidate),
                )),
            'FLOW_CONTROL',
            '请从本次操作结果中选择已核对、与参考页面一致的按钮。',
          );
          return candidate;
        };
        const choices = { filtered: choose('filtered'), control: choose('control') };
        const { site, reference } = this.settings;
        // Once a second action could have happened, a lost result or failed
        // comparison must not let an older, shorter path be accepted.
        delete r.result;
        const { actions } = previous;
        const target = await this.readPair(api, r, s, site, actions, {
          prior: previous.target,
          choices,
        });
        const comparison =
          reference && previous.comparison
            ? await this.readPair(api, r, s, reference, actions, {
                prior: previous.comparison,
                choices,
              })
            : undefined;
        const view = ({ pair }: PairReading) => {
          const { filtered, control } = pair;
          ensure(
            filtered.outcome && control.outcome,
            'FLOW_OUTCOME',
            '两条路径都需要可核对的详情结果。',
            409,
          );
          return { filtered: filtered.outcome, control: control.outcome };
        };
        const trial = newId();
        const result = {
          trial,
          target: view(target),
          ...(comparison ? { reference: view(comparison) } : {}),
        };
        r.result = { trial, actions, target, ...(comparison ? { comparison } : {}) };
        return result;
      });
    });
  }

  async connect(api: Workspace, raw: unknown) {
    const data = AcceptFlow.parse(raw);
    return this.exclusive(api, async (s) => {
      const input = digest(data);
      if (this.committed) {
        ensure(this.committed.input === input, 'FLOW_STALE', '已按另一份选择接入，请刷新。', 409);
        return this.committed.delivery;
      }
      const r = this.lookup(data.ticket);
      ensure(r.result?.trial === data.trial, 'FLOW_STALE', '请使用最新的操作结果。', 409);
      const profile = flowProfile(this.settings, r.place, r.result.target.pair, data);
      await this.verify(api, r, s);
      const open = (source: typeof profile | string) =>
        new LocalDelivery(
          { scope: this.state, profile: source, expectedProfile: digest(profile) },
          [...this.selection.roots],
          this.db,
          this.check,
        );
      const { save } = this.settings;
      let delivery = open(profile);
      if (save) {
        try {
          saveProfile(profile, save, this.state);
        } catch {
          throw new Fault('SITE_SAVE', '保存未确认，请核对新文件。不会覆盖已有文件。', 409);
        }
        delivery = open(save);
      }
      this.committed = { input, delivery };
      this.current = undefined;
      this.receipts.clear();
      return delivery;
    });
  }
}
