import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { deliver, goal, observe, open, opinion, personal, target, temp } from './helpers.mjs';

test('offline CLI proposals bind a report, its retest and a new decision to the inspected workspace', async (t) => {
  const { api, dir } = await personal(t);
  const cwd = temp(t);
  const offline = join(cwd, 'unused-state');
  const cli = resolve('bin/clinx.mjs');
  const save = (name, value) => {
    const path = join(cwd, name + '.json');
    writeFileSync(path, JSON.stringify(value));
    return path;
  };
  function run(args, reject = false) {
    const preparing = args[0] === 'prepare';
    const result = spawnSync(process.execPath, [cli, ...args, '--json'], {
      cwd,
      timeout: 30000,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        HOME: cwd,
        CLINX_HOME: preparing ? offline : dir,
        ...(preparing ? { CLINX_TEAM_ORIGIN: 'http://127.0.0.1:1' } : {}),
      },
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    const output = JSON.parse(result.stdout);
    if (preparing) assert(!existsSync(offline));
    if (reject) {
      assert.notEqual(result.status, 0);
      assert(output.error);
      return;
    }
    assert.equal(result.status, 0, result.stdout);
    return output;
  }
  function prepare(view, request, ...action) {
    const prepared = run([
      'prepare',
      '--from',
      save('inspected', view),
      '--request',
      request,
      ...action,
    ]);
    assert.equal(prepared.project, 'local');
    assert.equal(prepared.via, action[0] === '--manual' ? 'manual' : 'apply');
    assert.equal(prepared.command.requestId, request);
    assert.equal(prepared.command.expected, view.work.seq);
    return prepared;
  }

  const first = await deliver(
    api,
    await open(api, {
      ...goal,
      checks: [
        { ...goal.checks[0], method: 'review' },
        { ...goal.checks[1], method: 'review', category: 'explore' },
      ],
    }),
  );
  const initial = run(['show', 'w']);
  const issue = {
    combination: 'local',
    check: 'page',
    description: 'The city filter resets on page two',
    reproduction: {
      before: 'One city selected',
      steps: ['Go to page two'],
      after: 'All cities appear',
    },
  };
  const report = prepare(initial, 'report', '--feedback', save('issue', issue));
  assert.deepEqual(report.command, {
    type: 'feedback',
    requestId: 'report',
    work: 'w',
    ...target(first),
    issue,
  });
  run(['apply', '--file', save('report', report)]);
  const reported = await api.result('w');
  assert.deepEqual(reported.issues[0].reproduction, issue.reproduction);

  writeFileSync(join(cwd, 'app.js'), 'export const next = city => ({ page: 2, city });');
  writeFileSync(join(cwd, 'recipe.txt'), 'Use the source module directly');
  save('config', { mode: 'local' });
  const build = run([
    'capture',
    '--root',
    cwd,
    '--file',
    save('build', {
      label: 'Preserve filter',
      summary: 'Send the chosen city on page two',
      configuration: 'config.json',
      components: [{ id: 'app', source: ['app.js'], artifact: 'app.js', recipe: 'recipe.txt' }],
    }),
  ]);
  const replacement = prepare(reported, 'replace', '--deliver', save('candidate', build));
  const delivered = run(['apply', '--file', save('replacement', replacement)]);
  const beforeRetest = await api.result('w');
  assert.deepEqual(beforeRetest.content, build);
  assert.notEqual(delivered.candidate, first.candidate);
  assert.equal(beforeRetest.issues[0].candidate, first.candidate);
  assert.equal(beforeRetest.issues[0].retest.state, 'waiting');

  const observations = [observe(build), observe(build, 'query')];
  const manual = prepare(beforeRetest, 'inspect', '--manual', save('observations', observations));
  assert.deepEqual(manual.command.items, observations);
  const file = save('manual', manual);
  run(['apply', '--file', file], true);
  run(['manual', '--file', save('elsewhere', { ...manual, project: 'other' })], true);
  assert.equal((await api.result('w')).work.seq, delivered.seq);
  const recorded = run(['manual', '--file', file]);
  const inspected = run(['show', 'w']);
  const { id, retest } = inspected.issues[0];
  assert.equal(retest.state, 'ready');
  assert.equal(retest.event, recorded.seq);
  const confirm = (event) => [
    '--close',
    id,
    '--event',
    String(event),
    '--reason',
    'The original city remained selected',
  ];
  const stale = prepare(inspected, 'first-confirmation', ...confirm(retest.event));
  assert.deepEqual(stale.command.confirmed, { event: recorded.seq, finding: retest.finding });

  // A newer passing observation still needs its own explicit confirmation.
  const item = { ...observe(build), actual: 'Only selected city on page two' };
  const repeat = prepare(inspected, 'repeat', '--manual', save('item', item));
  assert.deepEqual(repeat.command.items, [item]);
  const repeated = await api.observe(repeat.command, 'manual');
  run(['apply', '--file', save('stale', stale)], true);
  const refreshed = await api.result('w');
  assert.equal(refreshed.work.seq, repeated.seq);
  assert.equal(refreshed.issues[0].resolved, null);
  assert.equal(refreshed.issues[0].retest.event, repeated.seq);
  run(
    [
      'prepare',
      '--from',
      save('latest', refreshed),
      '--request',
      'outdated',
      ...confirm(retest.event),
    ],
    true,
  );
  const confirmation = prepare(refreshed, 'confirm', ...confirm(repeated.seq));
  const closed = run(['apply', '--file', save('close', confirmation)]);
  const history = await api.feedback('w', id);
  assert.equal(history.observation.event, repeated.seq);
  assert.equal(history.closure.seq, closed.seq);
  assert.equal(history.issue.candidate, first.candidate);
  assert.equal(history.closure.candidate, delivered.candidate);

  const undecided = await api.result('w');
  assert.equal(undecided.accepted, false);
  const choices = [opinion('page'), opinion('query')];
  const decision = prepare(undecided, 'accept', '--review', save('opinions', choices));
  const exploration = undecided.cells.find((cell) => cell.check === 'query');
  assert(exploration.cellEvidence);
  assert.equal(decision.command.evidence, undecided.evidence);
  assert.deepEqual(decision.command.opinions, [
    choices[0],
    { ...choices[1], cellEvidence: exploration.cellEvidence },
  ]);
  run(['apply', '--file', save('decision', decision)]);
  assert.equal((await api.result('w')).accepted, true);
});
