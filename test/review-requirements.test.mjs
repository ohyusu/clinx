import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { join } from 'node:path';
import { fixture, contract, json, put, cli } from './helpers.mjs';
import { delivery } from '../dist/delivery.js';
import { requirementRows } from '../dist/review-overview.js';
import { renderDeliveryHtml } from '../dist/delivery-view.js';
import { requirementMapScript } from '../dist/review-requirements-ui.js';

async function prepared() {
  const root = await fixture(),
    task = contract();
  task.claims.push('consumer');
  task.obligations.push(
    {
      id: 'shared-check',
      description: 'Same check, separate claim',
      claims: ['consumer'],
      checks: task.obligations[0].checks,
    },
    {
      id: 'actual-path',
      description: '<img src=x onerror=alert(1)>',
      claims: ['consumer'],
      external: 'Observe the actual consumer',
    },
  );
  task.scenarios = [
    {
      id: 'consumer-path',
      title: 'Actual consumer',
      surfaces: ['web', 'service', 'dynamic-client', 'ios', 'android'],
      entry: 'Isolated application',
      preconditions: [],
      steps: ['Observe'],
      expected: ['Correct behavior'],
      recovery: 'Owned cleanup',
      obligations: ['actual-path'],
    },
  ];
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  return { root, task };
}

test('requirement relationships never transfer a passing check to another claim or consumer assertion', async () => {
  const { root } = await prepared(),
    run = cli(root, 'verify', 'change', '--run');
  assert.equal(run.status, 0, run.err);
  const snapshot = (await delivery(root, 'change', { receipt: run.out.receipt })).delivery;
  const rows = requirementRows(snapshot);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].selected, true);
  assert.equal(rows[0].disposition, 'satisfied');
  assert.equal(rows[0].scenarios.length, 0);
  assert.equal(rows[1].selected, false);
  assert.equal(rows[1].disposition, 'not-assessed');
  assert.deepEqual(rows[1].checks, rows[0].checks);
  assert.equal(rows[2].scenarios[0].surfaces.length, 5);
  assert.equal(rows[2].disposition, 'not-assessed');
  snapshot.evidence.records.push({
    observation: { outcome: 'pass', obligations: ['actual-path'] },
  });
  assert.deepEqual(requirementRows(snapshot), rows);
  snapshot.evidence.records.pop();
  const html = renderDeliveryHtml(snapshot, 'zh-CN');
  assert.match(html, /不属于所选声明——本次未核对/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /<img src=x/);
});

test('relationships preserve missing, stale, failed and unknown assessments from the selected snapshot', async () => {
  const { root } = await prepared();
  const initial = (await delivery(root, 'change')).delivery;
  assert.equal(requirementRows(initial)[0].disposition, 'not-assessed');
  const run = cli(root, 'verify', 'change', '--run');
  await put(join(root, 'src/input.txt'), 'Changed source');
  const stale = (await delivery(root, 'change', { receipt: run.out.receipt })).delivery;
  assert.equal(stale.receipt.verdict.applicability, 'stale');
  assert.equal(requirementRows(stale)[0].disposition, 'unresolved');
  const missing = (await delivery(root, 'change', { receipt: '.clinx/runs/missing/receipt.json' }))
    .delivery;
  assert.equal(missing.receipt.state, 'unreadable');
  assert.equal(requirementRows(missing)[0].disposition, 'not-assessed');
  for (const disposition of ['unsatisfied', 'unresolved']) {
    initial.obligations[0].disposition = disposition;
    initial.obligations[0].reason = 'Original assessment reason';
    assert.equal(requirementRows(initial)[0].disposition, disposition);
    assert.equal(requirementRows(initial)[0].reason, 'Original assessment reason');
  }
  initial.task.obligations = undefined;
  assert.deepEqual(requirementRows(initial), []);
});

test('relationship filters navigate declarations without reading evidence or executing checks; clearing removes previous rows', () => {
  const nodes = new Map();
  const node = () => ({
    value: '',
    textContent: '',
    dataset: {},
    hidden: false,
    children: [],
    append(...children) {
      this.children.push(...children);
    },
    replaceChildren(...children) {
      this.children = children;
    },
  });
  const get = (id) => {
    if (!nodes.has(id)) nodes.set(id, node());
    return nodes.get(id);
  };
  const context = vm.createContext({
    $: get,
    document: { createElement: node },
    say: (_, zh) => zh,
    details: (parent, label, value) => {
      const child = node();
      child.textContent = label + ': ' + value;
      parent.append(child);
    },
    apiBase: '/tasks/example',
  });
  vm.runInContext(requirementMapScript, context);
  context.rows = [
    {
      id: 'local',
      description: 'Local assertion',
      claims: ['checks'],
      checks: ['browser'],
      external: null,
      scenarios: [],
      selected: true,
      disposition: 'satisfied',
      reason: 'Current selected result',
    },
    {
      id: 'real',
      description: '<script>throw 1</script>',
      claims: ['consumer'],
      checks: [],
      external: 'Real target',
      scenarios: [{ id: 'actual', title: 'Consumer path', surfaces: ['ios'] }],
      selected: false,
      disposition: 'not-assessed',
      reason: '',
    },
  ];
  vm.runInContext('renderRequirementMap(rows)', context);
  assert.equal(get('requirement-rows').children.length, 2);
  get('requirement-scope').value = 'outside';
  get('requirement-scope').onchange();
  assert.equal(get('requirement-rows').children[0].dataset.condition, 'real');
  assert.equal(
    get('requirement-rows').children[0].children[1].textContent,
    '<script>throw 1</script>',
  );
  const link = get('requirement-rows').children[0].children.at(-1).children[0];
  assert.equal(link.href, '/tasks/example/execution#scenario=actual');
  get('requirement-scope').value = 'unmapped';
  get('requirement-scope').onchange();
  assert.equal(get('requirement-rows').children[0].dataset.condition, 'local');
  get('requirement-search').value = 'IOS';
  get('requirement-search').oninput();
  assert.equal(get('requirement-rows').children.length, 0);
  get('requirement-scope').value = '';
  get('requirement-scope').onchange();
  assert.equal(get('requirement-rows').children.length, 1);
  vm.runInContext('clearRequirementMap()', context);
  assert.equal(get('requirement-map').hidden, true);
  assert.equal(get('requirement-rows').children.length, 0);
  assert.equal(get('requirement-count').textContent, '');
});
