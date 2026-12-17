import test from 'node:test';
import assert from 'node:assert/strict';
import { withInvestigationDelegation } from '../dist/host-work.js';

const id = '11111111-1234-4234-8234-123456789abc';
const nativeDigest = 'a'.repeat(64);
const delegationDigest = 'b'.repeat(64);
const predecessor = {
  operation: '22222222-1234-4234-8234-123456789abc',
  reportDigest: 'c'.repeat(64),
};
const summary = {
  kind: 'investigation-delegation-summary',
  taskId: 'change',
  state: 'reading',
  scope: 'current-owner',
  advancing: true,
  ownerPresent: true,
  delegation: '33333333-1234-4234-8234-123456789abc',
  requestDigest: delegationDigest,
  origin: predecessor,
  latestReport: null,
  currentOperation: null,
  lastOperation: null,
  operations: [
    {
      id,
      requestDigest: nativeDigest,
      stage: 'plan',
      predecessor,
      readiness: {
        claim: 'retained',
        prepared: 'available',
        request: 'available',
        acknowledgement: 'available',
        result: 'available',
      },
      state: 'completed',
      turn: 'turn',
    },
  ],
  observedAt: '2026-01-01T00:00:00.000Z',
  issue: null,
};
function index(overrides = {}) {
  return {
    records: [
      {
        id,
        kind: 'browser',
        requestDigest: nativeDigest,
        state: 'unknown',
        connected: false,
        pendingRequests: 0,
        observation: 'recorded',
        ...overrides,
      },
    ],
    issues: [],
    truncated: false,
  };
}
test('exact delegation membership attaches without upgrading execution or observation', () => {
  const data = index();
  withInvestigationDelegation(data, 'change', summary);
  assert.deepEqual(data.records[0].delegation, {
    id: summary.delegation,
    requestDigest: delegationDigest,
    stage: 'plan',
    predecessor,
  });
  assert.equal(data.records[0].state, 'unknown');
  assert.equal(data.records[0].connected, false);
  assert.equal(data.records[0].observation, 'recorded');
  assert.equal(data.investigationDelegation, summary);
});
test('changed request, terminal channels, unavailable summary and unprepared claims never receive membership', () => {
  const changed = index({ requestDigest: 'd'.repeat(64) });
  withInvestigationDelegation(changed, 'change', summary);
  assert.equal(changed.records[0].delegation, undefined);
  assert.equal(changed.issues.length, 1);
  const terminal = index({ kind: 'terminal' });
  withInvestigationDelegation(terminal, 'change', summary);
  assert.equal(terminal.records[0].delegation, undefined);
  const unprepared = structuredClone(summary);
  unprepared.operations[0].readiness.request = 'missing';
  unprepared.operations[0].requestDigest = null;
  const data = index();
  withInvestigationDelegation(data, 'change', unprepared);
  assert.equal(data.records[0].delegation, undefined);
  withInvestigationDelegation(data, 'change', summary);
  assert.ok(data.records[0].delegation);
  withInvestigationDelegation(data, 'change', { ...summary, state: 'unavailable' });
  assert.equal(data.records[0].delegation, undefined);
  assert.throws(() => withInvestigationDelegation(index(), 'other', summary), /another task/);
});
