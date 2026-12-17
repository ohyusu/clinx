import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { LocalDatabase } from '../dist/storage/database.js';
import { initPersonal } from '../dist/storage/access.js';
import { Workspace } from '../dist/task.js';
import { digest, newId } from '../dist/identity.js';

export function temp(t) {
  const home = mkdtempSync(join(tmpdir(), 'clinx-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}
export async function personal(t, clock) {
  const dir = temp(t);
  const database = new LocalDatabase(dir);
  t.after(() => database.close());
  await initPersonal(database, 'local');
  return { database, dir, api: new Workspace(database, 'local', { mode: 'personal' }, clock) };
}
export const goal = {
  title: 'Search by city',
  detail: 'Keep the same city when moving between pages',
  finish: 'preview',
  restrictions: ['Local preview only'],
  executor: 'self',
  reviewer: 'self',
  freshnessSeconds: 3600,
  independent: false,
  checks: [
    {
      id: 'page',
      when: 'Turn the page',
      expect: 'Only results from the selected city',
      subject: 'web',
      method: 'automated',
      category: 'required',
    },
    {
      id: 'query',
      when: 'Read the next batch',
      expect: 'Same city',
      subject: 'api',
      method: 'automated',
      category: 'required',
    },
  ],
  combinations: [
    {
      id: 'local',
      environment: 'test',
      consumer: 'browser',
      data: 'cities-v1',
      checks: ['page', 'query'],
    },
  ],
};
export const content = (label = 'first') => ({
  label,
  summary: 'search changes',
  configuration: digest('config'),
  components: [
    { id: 'app', source: digest('tree'), recipe: digest('recipe'), artifact: digest(label) },
  ],
});
export const request = (type, data = {}, work = 'w') => ({
  work,
  type,
  requestId: newId(),
  ...data,
});
export const target = (r) => ({
  expected: r.seq,
  rev: r.rev,
  candidate: r.candidate,
  window: r.window,
});
export const observe = (c, check = 'page', outcome = 'pass', at = Date.now()) => ({
  check,
  combination: 'local',
  outcome,
  actual: 'Consumer inspected',
  route: 'run-1',
  reference: digest([check, outcome]),
  observedAt: at,
  loaded: c.components.map(({ id, artifact }) => ({ id, artifact })),
});
export const opinion = (check, stance = 'accept') => ({
  combination: 'local',
  check,
  stance,
  reason: 'Checked the visible rows',
});
export const open = (api, g = goal) => api.apply(request('open', { expected: 0, goal: g }));
export const deliver = (api, r, c = content()) =>
  api.apply(request('deliver', { rev: r.rev, expected: r.seq, content: c }));
export const record = (api, r, items, mode = 'adapter') =>
  api.observe(request('record', { ...target(r), items }), mode);
