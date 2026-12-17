import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, rename, unlink } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { Script, createContext, runInContext } from 'node:vm';
import { fixture, contract, json, put } from './helpers.mjs';
import { addEvidence, listEvidence } from '../dist/evidence.js';
import { openWorkspace } from '../dist/workspace.js';
import {
  groupScenarioObservations,
  reviewScenarioObservations,
} from '../dist/review-scenario-observations.js';
import {
  scenarioObservationsHtml,
  scenarioObservationsPolicy,
} from '../dist/review-scenario-observations-ui.js';
import { reviewAttachment, previewAttachment, saveAttachment } from '../dist/review-attachment.js';
import { startReview } from '../dist/review.js';
import { delivery } from '../dist/delivery.js';
import { renderDeliveryHtml } from '../dist/delivery-view.js';
const surfaces = ['web', 'service', 'dynamic-client', 'ios', 'android'];
const scenario = (surface) => ({
  id: 'path-' + surface,
  title: 'Declared ' + surface + ' <literal>',
  surfaces: [surface],
  entry: 'Original fixture entry',
  preconditions: [],
  steps: ['Read result'],
  expected: ['Expected value'],
  recovery: 'Stop owned test session',
  obligations: ['behavior'],
});
const observation = (scenarioId) => ({
  ...(scenarioId ? { scenario: scenarioId } : {}),
  obligations: ['behavior'],
  observedAt: '2026-01-01T00:00:00Z',
  observer: 'Synthetic metadata test',
  method: 'manual',
  target: { identity: 'Fixture only', revision: 'v1' },
  outcome: 'inconclusive',
  summary: 'Synthetic association, no device run',
  limitations: ['Metadata fixture only'],
  artifacts: [{ path: 'capture/result.txt', description: 'Original fixture bytes' }],
});
async function setup() {
  const root = await fixture(),
    task = { ...contract(), scenarios: surfaces.map(scenario) };
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  await put(join(root, 'capture/result.txt'), 'Original fixture bytes');
  return { root, task, p: await openWorkspace(root) };
}

test('explicit observation scenario round-trips across all five declarations without assigning legacy candidates', async () => {
  const f = await setup(),
    ids = [];
  for (const surface of surfaces) {
    const saved = await addEvidence(f.p, 'change', observation('path-' + surface));
    ids.push(saved.record.id);
    assert.equal(saved.record.observation.scenario, 'path-' + surface);
  }
  const legacy = await addEvidence(f.p, 'change', observation());
  const view = await reviewScenarioObservations(f.root, 'change');
  assert.equal(view.executed, false);
  assert.equal(view.applicability, 'not-checked');
  for (const [i, g] of view.groups.entries()) {
    assert.deepEqual(g.linked, [ids[i]]);
    assert.deepEqual(g.candidates, [legacy.record.id]);
  }
  assert.deepEqual(view.unassigned, [legacy.record.id]);
  assert.equal(view.formerScenarios.length, 0);
  assert.equal(view.index.integrity, 'not-checked');
  const html = renderDeliveryHtml((await delivery(f.root, 'change')).delivery, 'en');
  assert.match(html, /Recorded scenario/);
  assert.match(html, /path-web/);
  assert.match(html, /Not specified/);
});

test('invalid scenario identity and unrelated conditions fail before any archive is created', async () => {
  const f = await setup();
  await assert.rejects(
    addEvidence(f.p, 'change', observation('missing')),
    /Unknown evidence scenario/,
  );
  f.task.obligations.push({
    id: 'other',
    description: 'Other obligation',
    claims: ['local'],
    external: 'Original other check',
  });
  await json(join(f.root, 'clinx/tasks/change/contract.json'), f.task);
  await assert.rejects(
    addEvidence(f.p, 'change', { ...observation('path-web'), obligations: ['other'] }),
    /not mapped to scenario/,
  );
  await assert.rejects(addEvidence(f.p, 'change', observation('../escape')), /Invalid/);
  assert.deepEqual(
    await readdir(join(f.root, '.clinx')),
    [],
    'Only an empty writer-lock directory may remain; no evidence archive',
  );
});

test('all five surfaces compare literal targets without turning equal metadata into applicability', async () => {
  const f = await setup();
  const target = {
    identity: 'Original target',
    revision: 'build-01',
    environment: 'isolated',
    dataIdentity: 'dataset-01',
  };
  for (const s of f.task.scenarios) s.target = target;
  await json(join(f.root, 'clinx/tasks/change/contract.json'), f.task);
  for (const s of f.task.scenarios)
    await addEvidence(f.p, 'change', { ...observation(s.id), target, outcome: 'pass' });
  const same = await reviewScenarioObservations(f.root, 'change');
  for (const group of same.groups) {
    assert.equal(group.targetComparisons[0].state, 'same-recorded-values');
    assert.equal(group.targetComparisons[0].observationId, group.linked[0]);
    assert.ok(group.targetComparisons[0].fields.every((field) => field.state === 'same'));
  }
  assert.equal(same.applicability, 'not-checked');
  assert.equal(same.index.integrity, 'not-checked');
  assert.equal(same.executed, false);
  const original = JSON.stringify(same.index);
  f.task.scenarios[0].target = { ...target, revision: 'build-1', environment: 'other' };
  const changed = groupScenarioObservations(f.task, same.index);
  const comparison = changed.groups[0].targetComparisons[0];
  assert.equal(comparison.state, 'different-recorded-values');
  assert.deepEqual(
    comparison.fields.filter((field) => field.state === 'different').map((field) => field.field),
    ['revision', 'environment'],
  );
  assert.equal(JSON.stringify(same.index), original, 'Comparison must not rewrite observations');
  assert.equal(changed.index.records[0].observation.outcome, 'pass');
  assert.equal(changed.applicability, 'not-checked');
});

test('missing context and target declarations never match, and known differences survive incomplete fields', async () => {
  const f = await setup();
  const saved = await addEvidence(f.p, 'change', observation('path-web'));
  const unassigned = await addEvidence(f.p, 'change', observation());
  const original = await reviewScenarioObservations(f.root, 'change');
  assert.equal(original.groups[0].targetComparisons[0].state, 'incomplete');
  assert.ok(original.groups[0].targetComparisons[0].fields.every((f) => f.declared === null));
  f.task.scenarios[0].target = {
    identity: 'Fixture only',
    revision: 'v1',
    environment: 'test',
    dataIdentity: 'dataset',
  };
  let view = groupScenarioObservations(f.task, original.index);
  assert.equal(view.groups[0].targetComparisons[0].state, 'incomplete');
  assert.deepEqual(
    view.groups[0].targetComparisons[0].fields.map((f) => f.state),
    ['same', 'same', 'missing-observation', 'missing-observation'],
  );
  f.task.scenarios[0].target.revision = 'v2';
  view = groupScenarioObservations(f.task, original.index);
  assert.equal(view.groups[0].targetComparisons[0].state, 'different-recorded-values');
  assert.equal(view.groups[0].targetComparisons[0].fields[2].state, 'missing-observation');
  assert.deepEqual(view.groups[0].candidates, [unassigned.record.id]);
  assert.deepEqual(
    view.groups[0].targetComparisons.map((r) => r.observationId),
    [saved.record.id],
  );
  f.task.scenarios = f.task.scenarios.slice(1);
  view = groupScenarioObservations(f.task, original.index);
  assert.deepEqual(view.formerScenarios, [saved.record.id]);
  assert.ok(view.groups.every((g) => g.targetComparisons.length === 0));
});

test('removed scenarios retain historical associations and never become candidates for other current paths', async () => {
  const f = await setup(),
    saved = await addEvidence(f.p, 'change', observation('path-ios'));
  f.task.scenarios = f.task.scenarios.filter((s) => s.id !== 'path-ios');
  await json(join(f.root, 'clinx/tasks/change/contract.json'), f.task);
  const result = await reviewScenarioObservations(f.root, 'change');
  assert.deepEqual(result.formerScenarios, [saved.record.id]);
  assert.deepEqual(result.unassigned, []);
  assert.ok(result.groups.every((g) => g.linked.length === 0 && g.candidates.length === 0));
  assert.equal(
    (await listEvidence(f.root, 'change', saved.record.id)).records[0].localBinding,
    'changed',
  );
});

test('metadata preserves pass and fail associations with damaged archives, missing sources and index issues', async () => {
  const f = await setup();
  const fail = await addEvidence(f.p, 'change', { ...observation('path-web'), outcome: 'fail' }),
    pass = await addEvidence(f.p, 'change', { ...observation('path-web'), outcome: 'pass' });
  await unlink(join(f.root, dirname(pass.path), pass.record.artifacts[0].path));
  await put(
    join(f.root, '.clinx/evidence/change', randomUUID(), 'record.json'),
    '{"private":"never-emit"',
  );
  await rename(join(f.root, 'src'), join(f.root, 'absent-src'));
  const result = await reviewScenarioObservations(f.root, 'change');
  assert.deepEqual(new Set(result.groups[0].linked), new Set([fail.record.id, pass.record.id]));
  assert.equal(result.index.issues.length, 1);
  assert.doesNotMatch(JSON.stringify(result), /never-emit/);
  assert.equal(result.index.localBinding, 'not-checked');
  assert.equal(result.applicability, 'not-checked');
});

test('scenario observation preview is bound to the selected scenario and current agreement', async () => {
  const f = await setup(),
    state = await reviewAttachment(f.root, 'change');
  const input = {
    recordId: randomUUID(),
    expectedBindingDigest: state.bindingDigest,
    observation: observation('path-web'),
  };
  const preview = await previewAttachment(f.root, 'change', input);
  assert.equal(preview.observation.scenario, 'path-web');
  await assert.rejects(
    saveAttachment(f.root, 'change', {
      ...input,
      observation: observation('path-ios'),
      expectedPreviewDigest: preview.digest,
    }),
    /changed since preview/,
  );
  f.task.scenarios[0].steps = ['A revised step'];
  await json(join(f.root, 'clinx/tasks/change/contract.json'), f.task);
  await assert.rejects(
    saveAttachment(f.root, 'change', { ...input, expectedPreviewDigest: preview.digest }),
    /changed since inspection/,
  );
  assert.ok(!(await readdir(f.root)).includes('.clinx'));
});

test('scenario observation shell and task-scoped API are read-only, authenticated and CSP-bound', async (t) => {
  const f = await setup(),
    server = await startReview(f.root, undefined, { locale: 'zh-CN' });
  t.after(() => server.stop());
  for (const locale of ['en', 'zh-CN']) {
    const html = scenarioObservationsHtml(locale),
      script = html.match(/<script>([\s\S]*)<\/script>/)[1];
    new Script(script);
    assert.ok(
      scenarioObservationsPolicy.includes(createHash('sha256').update(script).digest('base64')),
    );
    assert.doesNotMatch(html, /Declared web/);
    assert.doesNotMatch(html.split('<script>')[0], /\son\w+=/);
  }
  const shell = await fetch(server.origin + '/tasks/change/scenario-observations');
  assert.equal(shell.status, 200);
  assert.equal(shell.headers.get('content-security-policy'), scenarioObservationsPolicy);
  const path = server.origin + '/tasks/change/api/scenario-observations';
  assert.equal((await fetch(path)).status, 401);
  const token = new URL(server.url).hash.slice(1).split('token=')[1];
  const response = await fetch(path, { headers: { Authorization: 'Bearer ' + token } });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.groups.length, 5);
  assert.equal(data.executed, false);
  assert.equal(data.index.records.length, 0);
  assert.ok(!(await readdir(f.root)).includes('.clinx'));
});

test('scenario view filters declarations and a stale failed read cannot replace a newer metadata view', async () => {
  const f = await setup(),
    view = await reviewScenarioObservations(f.root, 'change'),
    nodes = new Map(),
    requests = [];
  const element = () => ({
    children: [],
    value: '',
    textContent: '',
    append(...children) {
      this.children.push(...children);
    },
    replaceChildren(...children) {
      this.children = children;
    },
  });
  const get = (id) => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  const context = createContext({
    document: {
      documentElement: { lang: 'en' },
      getElementById: get,
      createElement: element,
      createTextNode: (text) => ({ textContent: text }),
    },
    location: { pathname: '/tasks/change/scenario-observations', hash: '' },
    history: { replaceState() {} },
    sessionStorage: {
      getItem() {
        return null;
      },
    },
    URLSearchParams,
    fetch: (path, options) =>
      new Promise((resolve) =>
        requests.push({
          path,
          options,
          respond(value, status = 200) {
            resolve({ ok: status === 200, status, json: async () => value });
          },
        }),
      ),
  });
  runInContext(scenarioObservationsHtml('en').match(/<script>([\s\S]*)<\/script>/)[1], context);
  const old = runInContext('load()', context),
    fresh = runInContext('load()', context);
  assert.equal(requests[1].path, '/tasks/change/api/scenario-observations');
  assert.equal(requests[1].options.body, undefined);
  requests[1].respond(view);
  await fresh;
  requests[0].respond({ error: 'Old failure' }, 400);
  await old;
  assert.equal(get('groups').children.length, 5);
  assert.equal(get('task-title').textContent, view.task.title);
  assert.doesNotMatch(get('message').textContent, /Old failure/);
  get('surface').value = 'ios';
  runInContext('render()', context);
  assert.equal(get('groups').children.length, 1);
  assert.match(get('summary').textContent, /No explicit observation in this index: 1/);
  const failure = runInContext('load()', context);
  requests[2].respond({ error: 'Current metadata unavailable' }, 400);
  await failure;
  assert.equal(get('groups').children.length, 0);
  assert.equal(get('task-title').textContent, '');
  assert.equal(get('summary').textContent, '');
  assert.match(get('message').textContent, /Current metadata unavailable/);
});
