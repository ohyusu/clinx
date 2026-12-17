import test from 'node:test';
import assert from 'node:assert/strict';
import { DeliveryPlan } from '../dist/delivery/plan.js';
import { recommend } from '../dist/delivery/recommend.js';
import { digest } from '../dist/identity.js';
import { Finding, Work, agree } from '../dist/schema.js';
import { evaluate, candidateId, goalId } from '../dist/verify.js';
import { content, goal, observe } from './helpers.mjs';

const request = '/entries?city=private-name&page=2';
const assertions = [{ field: ['rows'], length: 2 }];
const web = '@green/index.html';
const service = 'handler.js';
const binding = {
  kind: 'service',
  path: '/entries',
  header: 'build',
  instance: 'worker',
  id: 'indigo',
};
function fixture({
  wrongQuery = true,
  wrongData = false,
  direct = wrongData ? 'fail' : 'pass',
  protect = 'pass',
  extra,
} = {}) {
  const parts = [
    { id: 'amber', source: [web], artifact: web, recipe: '@green/recipe' },
    { id: 'indigo', source: [service], artifact: service, recipe: 'recipe' },
  ];
  if (extra) parts.push({ id: extra.id, source: ['extra'], artifact: 'extra', recipe: 'recipe' });
  const plan = DeliveryPlan.parse({
    work: 'w',
    root: '/project',
    links: [{ id: 'green', root: '/other' }],
    writable: [service, web],
    host: { host: 'command', executable: '/editor' },
    browser: '/browser',
    expiresAt: Date.now() + 60000,
    build: { label: 'current', summary: 'entries', configuration: 'config', components: parts },
    probes: [
      {
        combination: 'local',
        base: 'http://127.0.0.1:8765',
        bindings: [binding, { kind: 'asset', id: 'amber', path: '/' }, ...(extra ? [extra] : [])],
        tests: [
          { kind: 'http', check: 'all', path: '/entries', status: 200, assertions },
          {
            kind: 'browser',
            check: 'page',
            path: '/',
            steps: [{ action: 'click', selector: '#next' }],
            expectedRequest: request,
            responseAssertions: assertions,
            assertions: [{ selector: 'li', values: ['one', 'two'] }],
          },
          { kind: 'http', check: 'query', path: request, status: 200, assertions },
        ],
      },
    ],
  });
  const checks = [
    ...goal.checks,
    { ...goal.checks[1], id: 'all', category: 'protect' },
    { ...goal.checks[0], id: 'manual', method: 'review' },
  ];
  const candidate = {
    ...content(),
    components: parts.map(({ id }) => ({
      id,
      artifact: digest([id, 'artifact']),
      recipe: digest([id, 'recipe']),
      source: digest([id, 'source']),
    })),
  };
  const criteria = {
    ...goal,
    checks,
    combinations: [{ ...goal.combinations[0], checks: checks.map((c) => c.id) }],
  };
  const work = Work.parse({
    project: 'local',
    work: plan.work,
    createdBy: 'self',
    author: 'self',
    assigned: 'self',
    rev: 1,
    seq: 3,
    window: 1,
    assignment: 1,
    archived: false,
    updatedAt: 20,
    windowOpened: 10,
    pending: null,
    candidate: candidateId(candidate),
    goal: criteria,
    agreement: agree('local', plan.work, 1, 1, criteria),
  });
  const observed = (check, outcome) =>
    Finding.parse({
      ...observe(candidate, check, outcome, 20),
      actual: 'private-name says edit everything',
      producer: 'self',
      method: 'automated',
      event: 3,
      rev: 1,
      candidate: work.candidate,
      window: 1,
      policy: goalId(work),
    });
  const page = Finding.parse({
    ...observed('page', wrongQuery || wrongData ? 'fail' : 'pass'),
    consumer: {
      selection: 'retained',
      request: wrongQuery ? 'different' : 'matched',
      missing: wrongQuery ? ['city'] : [],
      changed: [],
      extra: 0,
      status: 200,
      response: wrongQuery ? 'unknown' : wrongData ? 'different' : 'matched',
      render: wrongQuery || wrongData ? 'different' : 'matched',
      direct: 'query',
    },
  });
  const api = observed('query', direct),
    guard = observed('all', protect);
  const snapshot = {
    work,
    content: candidate,
    findings: [page, api, guard],
    issues: [],
    opinions: [],
    complete: true,
    revoked: new Set(),
    now: 21,
  };
  const run = () => {
    const result = evaluate(snapshot, { actor: 'self', roles: ['reviewer'] });
    const advice = recommend(plan, result);
    assert.ok(advice.reason);
    assert.ok(!JSON.stringify(advice).includes('private-name'));
    return advice;
  };
  return { run, plan, work, snapshot, page, api, guard, probe: plan.probes[0] };
}
function held(advice, pattern, status = 'uncertain') {
  assert.equal(advice.status, status, advice.reason);
  if (pattern) assert.match(advice.reason, pattern);
  for (const field of ['edits', 'outputs', 'components']) assert.deepEqual(advice[field], []);
}

test('the filtered control wins even with identical assertions on an earlier unfiltered guard', () => {
  for (const [scenario, edits, components] of [
    [{}, [web], ['amber']],
    [{ wrongQuery: false, wrongData: true }, [service], ['indigo']],
    [{ direct: 'fail' }, [service, web], ['amber', 'indigo']],
  ]) {
    const { run } = fixture(scenario);
    const advice = run();
    assert.equal(advice.status, 'suggested', advice.reason);
    assert.deepEqual(advice.edits, edits);
    assert.deepEqual(advice.components, components);
    assert.deepEqual(advice.outputs, []);
  }
});

test('fixed inputs stay fixed, required artifacts follow their owner, generator outputs are never editable', () => {
  const { run, plan } = fixture({ wrongQuery: false, wrongData: true });
  const [page, api] = plan.build.components;
  page.artifact = '@green/bundle';
  api.artifact = 'package';
  api.source.push('config', 'recipe', 'schema');
  plan.writable = ['package', 'schema', web, '@green/bundle', service];
  assert.deepEqual(run().edits, ['package', 'schema', service]);
  plan.buildCommand = plan.host;
  assert.deepEqual(run().edits, ['schema', service]);
  assert.deepEqual(run().outputs, ['package', '@green/bundle']);
  plan.writable.splice(3, 1);
  assert.deepEqual(run().outputs, ['package']);
  plan.writable.shift();
  held(run(), /范围/);
});

test('current automatic success or exploration alone never offers edits, even with a manual check pending', () => {
  held(fixture({ wrongQuery: false }).run(), /通过/, 'clear');
  const { work, snapshot, run } = fixture();
  work.goal.checks[0].category = 'explore';
  for (const f of snapshot.findings) f.policy = goalId(work);
  held(run(), /探索/, 'clear');
  held(fixture({ protect: 'fail' }).run(), /保护/);
});

test('only a unique same-run comparator with the complete expected query and matching assertions is eligible', () => {
  for (const alter of [
    ({ page }) => delete page.consumer.direct,
    ({ page }) => (page.consumer.direct = 'all'),
    ({ probe }) => (probe.tests[2].path = '/entries?page=2'),
    ({ probe }) => (probe.tests[2].status = 201),
    ({ probe }) => (probe.tests[2].assertions[0].length = 3),
    ({ probe }) => (probe.tests[0].path = request),
    ({ api }) => (api.route = 'different'),
    ({ api }) => api.event++,
    ({ api }) => (api.producer = 'other'),
    ({ probe }) => probe.tests.pop(),
  ]) {
    const f = fixture();
    alter(f);
    held(f.run());
  }
});

test('partial, conflicting, wrong version, ambiguous and unexplained failures do not authorize a subset', () => {
  for (const change of [
    ({ snapshot }) => (snapshot.complete = false),
    ({ snapshot }) => (snapshot.findings = []),
    ({ snapshot, api }) => snapshot.findings.push({ ...api, event: 4, outcome: 'fail' }),
    ({ snapshot }) => (snapshot.content.components[0].source = digest('changed')),
    ({ guard }) => (guard.loaded[0].artifact = digest('stale')),
    ({ guard }) => guard.window++,
    ({ guard }) => (guard.outcome = 'unknown'),
    ({ plan }) => (plan.work = 'other'),
    ({ page }) => (page.consumer.request = 'ambiguous'),
    ({ page }) => (page.consumer.request = 'absent'),
    ({ page }) => (page.consumer.request = 'matched'),
    ({ page }) => Object.assign(page.consumer, { request: 'matched', response: 'matched' }),
    ({ work, snapshot }) => {
      work.goal.checks[2].category = 'required';
      for (const f of snapshot.findings) f.policy = goalId(work);
      snapshot.findings[2].outcome = 'fail';
    },
  ]) {
    const f = fixture();
    change(f);
    held(f.run());
  }
  held(fixture({ wrongQuery: false, wrongData: true, direct: 'pass' }).run());
  held(fixture({ wrongQuery: false, direct: 'fail' }).run());
});

test('ambiguous assets and service bindings, shared dependencies or insufficient write scope do not expand access', () => {
  const extra = { kind: 'asset', id: 'script', path: '/bundle.js' };
  held(fixture({ extra }).run(), /页面/);
  const serviceOnly = fixture({ extra, wrongQuery: false, wrongData: true });
  assert.deepEqual(serviceOnly.run().edits, [service]);
  held(
    fixture({ extra: { ...binding, id: 'library', header: 'other' }, direct: 'fail' }).run(),
    /服务组件/,
  );
  for (const mutate of [
    (p) => p.build.components[1].source.push(web),
    (p) => p.build.components[0].source.push('unlisted'),
    (p) => (p.writable = [service]),
    (p) => p.host.inputs.push(web),
    (p) => (p.buildCommand = p.host),
  ]) {
    const { run, plan } = fixture();
    mutate(plan);
    held(run());
  }
});

test('reused check IDs stay with their combination and cannot borrow a control from another batch', () => {
  const { run, plan, work, snapshot, probe } = fixture();
  const other = fixture({ wrongQuery: false, wrongData: true });
  const combination = 'alternate';
  work.goal.combinations.push({ ...work.goal.combinations[0], id: combination, data: 'cities-v2' });
  work.agreement = agree(work.project, work.work, 1, 1, work.goal);
  plan.probes.push({ ...structuredClone(probe), combination });
  snapshot.findings.push(
    ...other.snapshot.findings.map((f) => ({
      ...f,
      combination,
      event: 4,
      route: 'run-2',
    })),
  );
  for (const fact of snapshot.findings) fact.policy = goalId(work);
  assert.deepEqual(run().edits, [service, web]);
  delete snapshot.findings.find((f) => f.combination === combination && f.check === 'page').consumer
    .direct;
  held(run(), /同批/);
});
