import { createHmac, randomBytes } from 'node:crypto';
import { z } from 'zod';
import {
  bundledSkills,
  collectSkill,
  skillId,
  type SkillSource,
  type SkillDescriptor,
  type Bundle,
} from '../resources.js';
import { digest, sha, SkillStore } from './storage.js';

const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/);
const terms = z.array(z.string().trim().min(1).max(240)).max(64);

// The longest work title and detail, with a separator. Never truncate an exclusion.
const query = z.string().trim().max(4241);
const skillContext = z.strictObject({ project: key, query: query.min(1), permissions: terms });
type SkillContext = z.input<typeof skillContext>;
export const skillQuery = (goal: { title: string; detail: string }) =>
  goal.title + ' ' + goal.detail;
const context = {
  project: skillId.optional(),
  permissions: terms.optional(),
  query: query.optional(),
};
const selection = z.strictObject({ ...context, task: key, refs: terms.min(1) });
export type Selection = z.input<typeof selection>;
export const observationSchema = z.strictObject({
  name: skillId,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  host: key,
  kind: z.enum([
    'visible',
    'read',
    'reported-used',
    'reported-unused',
    'action-aligned',
    'comparison',
  ]),
  evidence: key,
  result: z.enum(['better', 'worse', 'same', 'inconclusive']).optional(),
});
type Observation = z.input<typeof observationSchema>;
type RecordOfUse = Observation & { task: string; at: string; origin: 'reported' | 'adapter' };
type Locked = {
  task: string;
  project?: string | undefined;
  previewDigest: string;
  at: string;
  selected: SkillDescriptor[];
};
type Collection = { name: string; refs: string[]; required: string[] };
type Denial = { ref: string; reason: string };
type Choice = { ref: string; reason: string };
const normalize = (value: string) => value.normalize('NFKC').toLowerCase();
const match = (text: string, word: string) => {
  const term = normalize(word);
  if (!/^[a-z0-9-]+$/.test(term)) return text.includes(term);
  return text.split(/[^a-z0-9-]+/).includes(term);
};
function blocked(
  item: SkillDescriptor,
  ctx: z.infer<typeof selection> | z.infer<typeof suggestSchema>,
  denied: Map<string, string>,
) {
  if (item.withdrawn || denied.has(item.ref)) return denied.get(item.ref) ?? 'withdrawn';
  if (item.expiresAt && Date.parse(item.expiresAt) <= Date.now()) return 'expired';
  if (item.projects.length && (!ctx.project || !item.projects.includes(ctx.project)))
    return 'outside-project';
  if (item.excludes.some((term) => match(normalize(ctx.query ?? ''), term)))
    return 'excluded-context';
  if (item.permissions.some((permission) => !ctx.permissions?.includes(permission)))
    return 'missing-permission';
  return '';
}
const suggestSchema = z.strictObject({ ...context, query: query.min(1) });

export class SkillLibrary {
  readonly store: SkillStore;
  constructor(state: string) {
    this.store = new SkillStore(state);
    try {
      const entries = bundledSkills();
      this.store.transaction(() => {
        if (!this.store.get('privacy', 'key')) {
          if (this.store.all('observation-removed').length)
            throw Error('Missing observation identity key');
          this.store.put('privacy', 'key', randomBytes(32).toString('hex'));
        }
        for (const bundle of entries) this.save(bundle);
      });
    } catch (e) {
      this.close();
      throw e;
    }
  }
  close() {
    this.store.close();
  }
  private save(bundle: Bundle) {
    const { descriptor: item, bytes } = bundle;
    const old = this.store.get<SkillDescriptor>('items', item.ref);
    if (old && digest(old) !== digest(item))
      throw Error(
        'Version already exists with different content or provenance. Choose a new version.',
      );
    if (!this.store.has('bytes', item.digest)) this.store.put('bytes', item.digest, bytes);
    if (!old) this.store.put('items', item.ref, item);
    return item;
  }
  import(source: SkillSource, expectedDigest?: string) {
    if (source.kind === 'builtin' || source.source === 'builtin') throw Error('Reserved source');
    const bundle = collectSkill(source);
    if (expectedDigest && expectedDigest !== bundle.descriptor.digest)
      throw Error('Unexpected skill digest');
    return this.store.transaction(() => this.save(bundle));
  }
  private entries() {
    return this.store.all<SkillDescriptor>('items');
  }
  private denials() {
    const statuses = new Map<string, string>();
    for (const row of this.store.all<Denial>('rejected')) statuses.set(row.ref, 'declined');
    for (const row of this.store.all<Denial>('withdrawn'))
      statuses.set(row.ref, 'withdrawn: ' + row.reason);
    return statuses;
  }
  list(scope?: SkillContext) {
    const denied = this.denials();
    return {
      items: this.entries().map((item) => ({
        ...item,
        restriction: scope
          ? blocked(item, scope, denied) || null
          : (denied.get(item.ref) ??
            (item.withdrawn
              ? 'withdrawn'
              : item.expiresAt && Date.parse(item.expiresAt) <= Date.now()
                ? 'expired'
                : null)),
      })),
      collections: this.store.all<Collection>('collections'),
    };
  }
  setPreference(ref: string, action: 'decline' | 'allow' | 'withdraw', reason = 'withdrawn') {
    return this.store.transaction(() => {
      if (!this.store.get('items', ref)) throw Error('Use the exact source/name@version');
      if (action === 'allow') this.store.remove('rejected', ref);
      else if (action === 'decline') this.store.put('rejected', ref, { ref, reason: 'declined' });
      else if (action === 'withdraw')
        this.store.put('withdrawn', ref, {
          ref,
          reason: z.string().trim().min(1).max(240).parse(reason),
        });
      else throw Error('Unknown preference');
      return { ref, restriction: this.denials().get(ref) ?? null };
    });
  }
  collection(value: Collection) {
    const group = z
      .strictObject({ name: skillId, refs: terms.min(1), required: terms })
      .parse(value);
    return this.store.transaction(() => {
      if (
        group.refs.some((ref) => !this.store.get('items', ref)) ||
        group.required.some((ref) => !group.refs.includes(ref))
      )
        throw Error('Collections require exact known references');
      const old = this.store.get<Collection>('collections', group.name);
      if (old && digest(group) !== digest(old))
        throw Error('Choose a new collection name for changed selections');
      this.store.put('collections', group.name, group);
      return group;
    });
  }
  suggest(input: z.input<typeof suggestSchema>) {
    const ctx = suggestSchema.parse(input),
      text = normalize(ctx.query);
    const denied = this.denials(),
      skipped: Choice[] = [],
      results: { ref: string; name: string; matched: string[] }[] = [];
    for (const item of this.entries()) {
      const matches = [item.ref, item.name, ...item.triggers].filter((word) => match(text, word));
      if (!matches.length) continue;
      const reason = blocked(item, ctx, denied);
      if (reason) {
        skipped.push({ ref: item.ref, reason });
        continue;
      }
      try {
        this.preview({ ...ctx, task: 'suggestion', refs: [item.ref] });
      } catch (error) {
        skipped.push({
          ref: item.ref,
          reason: error instanceof Error ? error.message : 'unresolved-dependency',
        });
        continue;
      }
      results.push({ ref: item.ref, name: item.name, matched: matches });
    }
    const options = results
      .filter((row) => {
        const collision = results.some((other) => other.name === row.name && other.ref !== row.ref);
        if (!collision) return true;
        if (text === normalize(row.ref)) return true;
        skipped.push({ ref: row.ref, reason: 'choose-exact-version' });
        return false;
      })
      .sort((a, b) => b.matched.length - a.matched.length);
    return {
      outcome: options.length ? 'suggested' : 'abstained',
      suggestions: options.slice(0, 3),
      more: Math.max(0, options.length - 3),
      skipped,
      reason: options.length
        ? null
        : skipped.length
          ? 'Resolve scope, permissions or version first'
          : 'No applicable trigger. Supply a precise term or source reference.',
      adopted: false,
    };
  }
  preview(input: Selection) {
    const ctx = selection.parse(input);
    const rows = this.entries(),
      denied = this.denials(),
      selected = new Map<string, SkillDescriptor>();
    const pending = new Set<string>(),
      skipped: Choice[] = [];
    const visit = (ref: string, via: string, optional = false) => {
      const options = rows.filter(
        (item) => ref === item.ref || ref === item.source + '/' + item.name || ref === item.name,
      );
      if (options.length !== 1)
        throw Error(
          options.length
            ? 'Ambiguous skill. Choose ' + options.map((i) => i.ref).join(', ')
            : 'Missing skill ' + ref,
        );
      const item = options[0]!;
      const reason = blocked(item, ctx, denied);
      if (reason) {
        if (optional) {
          skipped.push({ ref: item.ref, reason });
          return;
        }
        throw Error(
          via +
            ' requires ' +
            item.ref +
            ' (' +
            reason +
            '). Choose a different scope or proceed without the collection.',
        );
      }
      const other = selected.get(item.name);
      if (other && other.ref !== item.ref) throw Error('Conflicting selections for ' + item.name);
      if (other) return;
      if (pending.has(item.ref)) throw Error('Circular skill dependency');
      pending.add(item.ref);
      for (const dependency of item.dependencies) {
        if (!dependency.includes('/') || !dependency.includes('@'))
          throw Error('Pin each dependency to source/name@version');
        visit(dependency, item.ref);
      }
      pending.delete(item.ref);
      if (selected.has(item.name) || selected.size >= 32)
        throw Error('Conflicting or oversized selection');
      selected.set(item.name, item);
    };
    for (const ref of ctx.refs) {
      if (!ref.startsWith('+')) {
        visit(ref, 'This task');
        continue;
      }
      const group = this.store.get<Collection>('collections', ref.slice(1));
      if (!group) throw Error('Unknown collection');
      for (const included of group.refs) visit(included, ref, !group.required.includes(included));
    }
    const items = [...selected.values()];
    if (!items.length) throw Error('No eligible skill remains');
    for (const item of items)
      for (const conflict of item.conflicts)
        if (
          items.some((row) => [row.name, row.ref, row.source + '/' + row.name].includes(conflict))
        )
          throw Error('Conflict with ' + conflict);
    const result = {
      task: ctx.task,
      project: ctx.project,
      requested: ctx.refs,
      selected: items,
      skipped,
      executionGranted: false,
    };
    return {
      ...result,
      previewDigest: digest({ result, query: ctx.query, permissions: ctx.permissions }),
    };
  }
  lock(input: Selection, previewDigest: string) {
    return this.store.transaction(() => {
      const plan = this.preview(input);
      if (plan.previewDigest !== previewDigest)
        throw Error('Review the current selection before confirming');
      const old = this.store.get<Locked>('locks', plan.task);
      if (old && old.previewDigest !== plan.previewDigest)
        throw Error('Task already locked. Use a new task revision.');
      const record = old ?? {
        task: plan.task,
        project: plan.project,
        selected: plan.selected,
        previewDigest,
        at: new Date().toISOString(),
      };
      this.store.put('locks', plan.task, record);
      return record;
    });
  }
  private locked(task: string) {
    const record = this.store.get<Locked>('locks', key.parse(task));
    if (!record) throw Error('Unknown skill selection');
    return record;
  }
  // Availability and byte verification are independent of optional activity history.
  selectionStatus(task: string, supplied?: SkillContext) {
    const record = this.locked(task);
    const denied = this.denials();
    const selected = record.selected.map((item) => ({
      ...item,
      restriction:
        supplied && record.project && record.project !== supplied.project
          ? 'outside-project'
          : blocked(
              item,
              supplied ?? { project: record.project, query: '', permissions: item.permissions },
              denied,
            ) || null,
    }));
    return { ...record, selected, available: selected.every((item) => !item.restriction) };
  }
  inspect(task: string, supplied?: SkillContext) {
    const status = this.selectionStatus(task, supplied);
    const facts = this.store.get<RecordOfUse[]>('observations', task) ?? [];
    const indexed = new Map<string, RecordOfUse[]>();
    for (const fact of facts) {
      const byName = indexed.get(fact.name) ?? [];
      byName.push(fact);
      indexed.set(fact.name, byName);
    }
    const selected = status.selected.map((item) => {
      const observations = (indexed.get(item.name) ?? []).filter(
        (entry) => entry.digest === item.digest,
      );
      const hostObservation = observations.filter(
        (entry) => entry.origin === 'adapter' && ['visible', 'read'].includes(entry.kind),
      );
      return {
        ...item,
        observations,
        hostObservation: hostObservation.length ? hostObservation : 'unknown',
        effect: 'unassessed',
      };
    });
    return { ...status, collecting: !this.stopped(task), selected };
  }
  resolve(task: string, name: string) {
    const status = this.selectionStatus(task);
    if (!status.available)
      throw Error('Locked selection is unavailable. Inspect restrictions before continuing.');
    const item = status.selected.find((entry) => entry.name === name);
    if (!item) throw Error('Skill is outside this task');
    return { item, bytes: this.verifiedBytes(item) };
  }
  private verifiedBytes(item: SkillDescriptor) {
    const bytes = this.store.get<Record<string, string>>('bytes', item.digest);
    if (
      !bytes ||
      digest(item.files) !== item.digest ||
      item.files.some(
        (file) =>
          !Object.hasOwn(bytes, file.path) ||
          sha(Buffer.from(bytes[file.path]!, 'base64')) !== file.hash,
      )
    )
      throw Error('Invalid stored skill bytes');
    return bytes;
  }
  private fileContent(
    task: string,
    item: SkillDescriptor,
    bytes: Record<string, string>,
    file: string,
  ) {
    if (!item.files.some((entry) => entry.path === file))
      throw Error('File is not part of this selection');
    return {
      task,
      ref: item.ref,
      digest: item.digest,
      file,
      text: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(bytes[file]!, 'base64')),
      use: 'unknown',
    };
  }
  read(task: string, name: string, file = 'SKILL.md') {
    return this.store.transaction(() => {
      const { item, bytes } = this.resolve(task, name);
      return this.fileContent(task, item, bytes, file);
    });
  }
  // Reopen a fresh snapshot on each preview and each dispatch, including a repair.
  readForDelivery(task: string, supplied: SkillContext) {
    return this.store.transaction(() => {
      const status = this.selectionStatus(task, skillContext.parse(supplied));
      if (!status.available) return null;
      const entries = status.selected.map((item) =>
        this.fileContent(task, item, this.verifiedBytes(item), 'SKILL.md'),
      );
      if (
        status.selected.some((item) => item.expiresAt && Date.parse(item.expiresAt) <= Date.now())
      )
        return null;
      return { task, selection: status.previewDigest, entries, adoption: 'unknown' };
    });
  }
  private observationTag(fields: string[]) {
    const secret = this.store.get<string>('privacy', 'key');
    if (!secret) throw Error('Missing observation identity key');
    return createHmac('sha256', Buffer.from(secret, 'hex'))
      .update(JSON.stringify(fields))
      .digest('hex');
  }
  private stopped(task: string) {
    return this.store.get<boolean>('observation-stop', task) === true;
  }
  stopObserving(task: string) {
    return this.store.transaction(() => {
      this.locked(task);
      this.store.put('observation-stop', task, true);
      return { task, collecting: false, existing: 'retained' };
    });
  }
  private observationExport(task: string) {
    const lock = this.locked(task);
    const retained = this.store.get<RecordOfUse[]>('observations', task) ?? [];
    const items = retained.map(({ task: _, ...item }) => ({
      id: this.observationTag(['observation', task, item.host, item.evidence]),
      ...item,
    }));
    const observed = new Set(items.map((item) => item.name)).size;
    return {
      format: 'clinx.skill-observations/1',
      task,
      collecting: !this.stopped(task),
      counts: {
        selected: lock.selected.length,
        withRecords: observed,
        withoutRecords: lock.selected.length - observed,
        retained: items.length,
        removed:
          this.store.get<number>('observation-count', this.observationTag(['count', task])) ?? 0,
      },
      items,
      effect: 'unassessed',
    };
  }
  exportObservations(task: string) {
    return this.store.transaction(() => this.observationExport(task));
  }
  forgetObservations(task: string, targets: string[] | 'all', confirm?: string) {
    return this.store.transaction(() => {
      const view = this.observationExport(task);
      const ids =
        targets === 'all'
          ? view.items.map((i) => i.id)
          : z
              .array(z.string().regex(/^[a-f0-9]{64}$/))
              .min(1)
              .max(256)
              .parse(targets);
      const set = new Set(ids);
      const selected = view.items.filter((row) => set.has(row.id));
      if (!set.size || set.size !== ids.length || selected.length !== ids.length)
        throw Error('Choose distinct retained observation IDs for this task');
      const previewDigest = this.observationTag([
        'forget',
        this.store.root,
        this.locked(task).previewDigest,
        digest(view),
        targets === 'all' ? 'all' : 'selected',
        ...ids.sort(),
      ]);
      if (confirm === undefined)
        return {
          task,
          previewDigest,
          selected,
          remaining: view.items.length - selected.length,
          collecting: view.collecting,
        };
      if (confirm !== previewDigest)
        throw Error('Review the exact current observation deletion preview');
      const keep = this.store
        .get<RecordOfUse[]>('observations', task)!
        .filter(
          (row) => !set.has(this.observationTag(['observation', task, row.host, row.evidence])),
        );
      if (keep.length) this.store.put('observations', task, keep);
      else this.store.remove('observations', task);
      const receipt = { removed: selected.length, proof: previewDigest };
      this.store.put(
        'observation-count',
        this.observationTag(['count', task]),
        view.counts.removed + selected.length,
      );
      for (const id of ids) this.store.put('observation-removed', id, receipt);
      return receipt;
    });
  }
  observe(task: string, observation: Observation, origin: 'adapter' | 'reported' = 'reported') {
    return this.store.transaction(() => this.record(task, observation, origin));
  }
  observeAndInspect(task: string, observation: Observation) {
    return this.store.transaction(() => {
      const receipt = this.record(task, observation, 'reported');
      return { receipt, inspection: this.inspect(task) };
    });
  }
  private record(task: string, observation: Observation, origin: 'reported' | 'adapter') {
    const value = observationSchema.parse(observation);
    if (this.stopped(key.parse(task)))
      throw Error('Optional observations are stopped for this task');
    const id = this.observationTag(['observation', task, value.host, value.evidence]);
    if (this.store.get('observation-removed', id))
      throw Error('This observation identity has been removed');
    if ((value.kind === 'comparison') !== Boolean(value.result))
      throw Error('Only comparison evidence includes a result');
    const { item } = this.resolve(task, value.name);
    if (item.digest !== value.digest) throw Error('Observation refers to a different version');
    const prev = this.store.get<RecordOfUse[]>('observations', task) ?? [];
    const existing = prev.find((f) => f.evidence === value.evidence && f.host === value.host);
    if (existing) {
      if (digest(existing) !== digest({ ...value, task, origin, at: existing.at }))
        throw Error('Conflicting evidence identity');
      return existing;
    }
    const fact = { ...value, task, origin, at: new Date().toISOString() };
    this.store.put('observations', task, [...prev, fact]);
    return fact;
  }
}
