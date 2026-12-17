import test from 'node:test';
import assert from 'node:assert/strict';
import { commandFailed } from '../dist/cli.js';

test('subprocess success cannot mask unknown consumer verification or partial plans', () => {
  const pass = {
    execution: { state: 'completed' },
    observation: { outcome: 'pass' },
    applicable: true,
    receipt: { seq: 1 },
  };
  for (const item of [
    { ...pass, execution: { state: 'unknown' } },
    { ...pass, observation: null },
    { ...pass, observation: { outcome: 'fail' } },
    { ...pass, receipt: null },
    { ...pass, applicable: false },
  ]) {
    assert.ok(commandFailed(['device', 'run'], item));
  }
  assert.equal(commandFailed(['device', 'run'], pass), false);
  for (const args of [
    ['execution', 'run-plan'],
    ['execution', 'run'],
    ['deliver', 'run'],
    ['probe', '--approve'],
    ['qualify', 'verify'],
  ]) {
    assert.ok(
      commandFailed(args, {
        state: 'running',
        blocked: [{ id: 'blocked' }],
        processesCompleted: false,
      }),
    );
  }
  assert.ok(commandFailed(['deliver', 'run'], { state: 'ready-for-review', stillCurrent: false }));
  assert.equal(
    commandFailed(['execution', 'run-plan'], { blocked: [], processesCompleted: true }),
    false,
  );
  assert.equal(commandFailed(['show'], { ready: false, accepted: false }), false);
});
