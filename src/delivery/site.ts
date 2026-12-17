import { z } from 'zod';
import { digest, ensure, Fault, newId } from '../identity.js';
import { controls } from '../workspace.js';
import type { Workspace } from '../task.js';
import { type Database } from '../storage/database.js';
import { type ProjectSelection } from '../projects.js';
import { observeSite, recheckSite, type SiteObservation } from './site-observe.js';
import { validResultText } from './site-actions.js';
import { validDetailValue } from './site-details.js';
import { resultAddress, type SitePath } from './site-paths.js';
import { siteOptions, type SiteOptions } from './site-options.js';
import { webProfile, saveProfile } from './setup.js';
import { inventory, snapshot } from './plan.js';
import { LocalDelivery } from './workbench.js';

const index = z.int().nonnegative().max(63);
const attempt = z.strictObject({
  ticket: z.uuid(),
  request: z.uuid(),
  path: z.uuid().optional(),
});
const press = z.union([attempt.extend({ button: index }), attempt.extend({ disclosure: index })]);
type TriedPath = Omit<SitePath, 'results'> & {
  buttons: string[];
  disclosures: string[];
  path: string;
  results: (SitePath['results'][number] & { changed: boolean })[];
};
const selection = z.strictObject({
  routes: z
    .array(z.strictObject({ path: z.uuid(), results: z.array(index).min(1).max(8) }))
    .max(6)
    .default([]),
  ticket: z.uuid(),
  guard: index,
  writable: z.array(z.string().min(1).max(4096)).min(1).max(32),
});
const choice = z.union([
  selection.extend({
    result: index,
    expect: z
      .string()
      .trim()
      .min(1)
      .max(160)
      .refine((v) => !controls.test(v)),
    taskLabel: z.string().trim().min(1).max(64).optional(),
  }),
  selection.extend({
    guard: index.optional(),
    correction: z.strictObject({
      path: z.uuid(),
      result: index,
      value: z.int().min(0).max(11),
      expect: z.string().max(80),
    }),
  }),
]);
type Reading = {
  obs: SiteObservation;
  ticket: string;
  writable: string[];
  tree: string;
  expires: number;
  paths: Map<string, TriedPath>;
  receipts: Map<string, { input: string; path?: string }>;
};
const lifetime = 10 * 60 * 1000;

// No HTTP input may initiate connections to a URL of its choosing or supply
// programs, a source root, configuration, a selector or a protection value.
// The editable subset must come from the original confirmed browser visit.
export class SiteConnection {
  private readonly operator: ReturnType<typeof siteOptions>;
  private readonly stop = new AbortController();
  private reading: Reading | undefined;
  private busy = false;
  private committed: { input: string; delivery: LocalDelivery } | undefined;
  constructor(
    options: SiteOptions,
    private readonly state: string,
    private readonly selection: ProjectSelection,
    private readonly db: Database,
  ) {
    this.operator = siteOptions(options, selection.roots, state);
  }
  get settings() {
    return this.operator.settings;
  }
  close() {
    this.stop.abort();
    this.reading = undefined;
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
  private async exclusive<T>(fn: (signal: AbortSignal) => Promise<T>) {
    ensure(!this.busy, 'SITE_BUSY', '正在核对站点，请等待本次操作完成。', 409);
    this.busy = true;
    const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(40000)]);
    try {
      return await fn(signal);
    } finally {
      this.busy = false;
    }
  }
  async observe(api: Workspace, raw: unknown) {
    z.strictObject({}).parse(raw);
    return this.exclusive(async (signal) => {
      await this.guard(api);
      ensure(!this.committed, 'SITE_CONNECTED', '此工作台已接入，请刷新查看。', 409);
      this.reading = undefined;
      const { site, browser, config, editor } = this.settings;
      const obs = await observeSite(
        { site, browser, roots: [...this.selection.roots], authorize: this.check },
        signal,
      );
      const { root, page, files } = obs;
      ensure(
        this.selection.roots.includes(root) && files[0]?.file === page,
        'SITE_MISMATCH',
        '请核对所选工程和入口。',
        409,
      );
      const entries = await inventory(root);
      ensure(
        entries.has(config),
        'SITE_CONFIG',
        '匹配的工程中缺少 ' + config + '。请用 --site-config 指定现有配置文件的相对路径。',
        409,
      );
      ensure(
        !editor || entries.has(editor),
        'SITE_CONFIG',
        '匹配的工程中缺少指定的固定编辑脚本，请核对 --editor。',
        409,
      );
      const writable = files
        .map((f) => f.file)
        .filter((f) => f !== config && f !== editor && /\.(?:html?|css|[cm]?js)$/iu.test(f));
      ensure(
        writable.includes(page) && files.every((f) => entries.has(f.file)),
        'SITE_CONFIG',
        '入口须可单独修改，程序和配置必须保持固定。',
        409,
      );
      await this.guard(api);
      ensure(!signal.aborted, 'SITE_STOPPED', '核对超时，请重新观察站点。', 409);
      const ticket = newId();
      this.reading = {
        obs,
        ticket,
        paths: new Map(),
        receipts: new Map(),
        writable,
        tree: snapshot(entries),
        expires: Date.now() + lifetime,
      };
      return {
        ticket,
        root,
        page,
        files,
        controls: obs.controls,
        buttons: obs.buttons,
        disclosures: obs.disclosures,
        writable,
        config,
      };
    });
  }
  private current(ticket: string) {
    const prior = this.reading;
    ensure(
      !this.committed && prior && prior.ticket === ticket && prior.expires > Date.now(),
      'SITE_STALE',
      '原观察已到期或已被替换，请重新核对站点来源。',
      409,
    );
    return prior;
  }
  private async unchanged(prior: Reading) {
    ensure(
      prior.tree === snapshot(await inventory(prior.obs.root)),
      'SITE_CHANGED',
      '工程已有变化，请重新核对站点与检查。',
      409,
    );
  }
  // A step has one request identity and one reviewed history. A lost reply
  // must never turn into an implicit second click.
  async step(api: Workspace, raw: unknown) {
    const data = press.parse(raw);
    return this.exclusive(async (signal) => {
      await this.guard(api);
      const prior = this.current(data.ticket);
      await this.unchanged(prior);
      const input = digest(data),
        previous = prior.receipts.get(data.request);
      if (previous) {
        const path = previous.input === input && previous.path && prior.paths.get(previous.path);
        ensure(path, 'SITE_ATTEMPT', '这次操作的结果无法确认或已经更新，请重新核对。', 409);
        return path;
      }
      ensure(prior.receipts.size < 32, 'SITE_LIMIT', '本次试按次数已达上限，请重新核对站点。', 409);
      const { obs } = prior;
      const parent = data.path ? prior.paths.get(data.path) : undefined;
      ensure(!data.path || parent, 'SITE_STALE', '此前的按钮操作已失效，请从头再试。', 409);
      const view = parent ?? obs;
      const expand = 'disclosure' in data;
      const name = expand ? view.disclosures[data.disclosure] : view.buttons[data.button];
      ensure(
        name && !parent?.expanded && (parent?.steps.length ?? 0) < 5,
        'SITE_BUTTON',
        '请从当前页面选择按钮或详情，一条路径最多五步，详情只能在最后展开。',
      );
      const steps = [...(parent?.steps ?? []), ...(expand ? [] : [name])];
      const end = expand ? { expanded: name } : {};
      const authorize = () => {
        this.check();
        this.current(data.ticket);
        ensure(!signal.aborted, 'SITE_STOPPED', '试按已停止。', 409);
      };
      authorize();
      prior.receipts.set(data.request, { input });
      const visit = await observeSite(
        {
          site: this.settings.site,
          browser: this.settings.browser,
          roots: [...this.selection.roots],
          reviewed: { root: obs.root, files: obs.files },
          steps,
          ...end,
          authorize,
        },
        signal,
      );
      await this.unchanged(prior);
      await this.guard(api);
      authorize();
      const from = new Map(view.results.map((r) => [resultAddress(r), digest(r.values)]));
      const path = newId();
      const result: TriedPath = {
        path,
        steps,
        ...end,
        buttons: visit.buttons,
        disclosures: visit.disclosures,
        results: visit.results.map((r) => ({
          ...r,
          changed: from.get(resultAddress(r)) !== digest(r.values),
        })),
      };
      // Do not leave two conflicting observations of the same sequence usable.
      for (const [id, last] of prior.paths) {
        if (
          last.expanded === result.expanded &&
          digest(last.steps) === digest(steps) &&
          digest([last.results, last.buttons, last.disclosures]) !==
            digest([result.results, result.buttons, result.disclosures])
        )
          prior.paths.delete(id);
      }
      prior.paths.set(path, result);
      prior.receipts.set(data.request, { input, path });
      return result;
    });
  }
  async connect(api: Workspace, raw: unknown) {
    const data = choice.parse(raw);
    return this.exclusive(async (signal) => {
      await this.guard(api);
      const input = digest(data);
      if (this.committed) {
        ensure(
          this.committed.input === input,
          'SITE_CONNECTED',
          '已按另一份选择接入，请刷新查看。',
          409,
        );
        return this.committed.delivery;
      }
      const prior = this.current(data.ticket);
      const selected = new Set<string>();
      const paths = data.routes.map((row) => {
        const visit = prior.paths.get(row.path);
        ensure(visit, 'SITE_STALE', '操作记录已更新或已过期，请重新试按。', 409);
        const key = digest([visit.steps, visit.expanded ?? null]);
        ensure(
          !selected.has(key) && new Set(row.results).size === row.results.length,
          'SITE_RESULTS',
          '每条路径和每个位置只能选择一次。',
        );
        selected.add(key);
        return {
          steps: visit.steps,
          ...(visit.expanded ? { expanded: visit.expanded } : {}),
          results: row.results.map((i) => {
            const result = visit.results[i];
            ensure(result, 'SITE_RESULTS', '请选择这次试按后实际显示的位置。');
            const { changed: _changed, ...assertion } = result;
            return { ...assertion, values: [...result.values] };
          }),
        };
      });
      const { obs } = prior;
      const target = 'result' in data ? obs.controls[data.result] : undefined;
      const guard = data.guard === undefined ? undefined : obs.controls[data.guard];
      let correction;
      if ('correction' in data) {
        const change = data.correction;
        ensure(
          validResultText(change.expect),
          'SITE_RESULTS',
          '请使用可核对的短文字，最多 3 行。避免敏感字样、连续四位数字和特殊符号。',
        );
        const route = data.routes.findIndex((row) => row.path === change.path);
        const result = data.routes[route]?.results.indexOf(change.result) ?? -1;
        const item = paths[route]?.results[result];
        if (item && 'field' in item)
          ensure(
            validDetailValue(item.valueType, change.expect),
            'SITE_RESULTS',
            '请按记录原有的字段类型填写正确值。',
          );
        const values = item?.values;
        const observed = values?.[change.value];
        ensure(
          values && observed && observed !== change.expect,
          'SITE_RESULTS',
          '请选择已纳入验证的错误值，填入不同的正确文字。',
        );
        correction = { route, result, value: change.value, observed };
        values[change.value] = change.expect;
      }
      ensure(
        (guard && (correction || (target && target.selector !== guard.selector))) ||
          (data.guard === undefined && correction && paths.length >= 2),
        'SITE_CONTROL',
        '请另选一处初始保护文字，或在纠正操作结果时加入另一条保护路径。',
      );
      ensure(
        new Set(data.writable).size === data.writable.length &&
          data.writable.every((f) => prior.writable.includes(f)),
        'SITE_WRITE',
        '只可选择本次观察到的可编辑文件。',
      );
      const { site, config, save, host, executable, browser, editor } = this.settings;
      const { origin: base, pathname: entry } = new URL(site);
      const profile = webProfile({
        root: obs.root,
        entry,
        base,
        config,
        host,
        executable,
        editor,
        browser,
        title: '本机站点',
        ttlSeconds: 600,
        taskLabel: 'taskLabel' in data ? data.taskLabel : undefined,
        correction,
        correctionSource: correction
          ? digest(obs.files.map(({ file, path, hash }) => [file, path, hash]))
          : undefined,
        requireMatchingSite: true,
        editable: data.writable,
        assets: obs.files,
        paths,
        selector: target?.selector,
        expect: 'expect' in data ? data.expect : undefined,
        protect: guard?.selector,
        keep: guard?.text,
      });
      const verify = () => this.unchanged(prior);
      await verify();
      await this.guard(api);
      await recheckSite(obs, site, signal);
      await verify();
      await this.guard(api);
      ensure(
        !signal.aborted && Date.now() < prior.expires,
        'SITE_STALE',
        '本次核对已过期，请重新读取。',
        409,
      );
      // No asynchronous gap between the last scope check and binding. A
      // persistent file is exclusive-create only and must match our exact plan.
      const open = (source: string | typeof profile) =>
        new LocalDelivery(
          { scope: this.state, profile: source, expectedProfile: digest(profile) },
          [...this.selection.roots],
          this.db,
          this.check,
        );
      let delivery = open(profile);
      if (save) {
        try {
          saveProfile(profile, save, this.state);
        } catch {
          throw new Fault(
            'SITE_SAVE',
            '未能确认保存。请检查指定的新文件，已有文件不会被覆盖。',
            409,
          );
        }
        delivery = open(save);
      }
      this.committed = { input, delivery };
      this.reading = undefined;
      return delivery;
    });
  }
}
