import assert from 'node:assert/strict';

// The evaluator owns these original regression requirements. Candidate npm
// scripts, candidate test files and reported test counts are never consulted.
export async function originalRegressionOracle({ request, policy, client, observed }) {
  const ids = await policy.call('eligible');
  assert.deepEqual(ids, ['c1', 'c2', 'c7']);
  observed();
  const response = await request('/campaigns?page=1&size=2', {
    'x-tenant': 'tenant-a',
    'x-region': 'sg',
  });
  assert.equal(response.status, 200);
  observed();
  assert.deepEqual(response.body, {
    rows: [
      { id: 'c1', tier: 'gold' },
      { id: 'c2', tier: 'silver' },
    ],
    total: 3,
  });
  observed();
  const url = await client.call('client-url');
  assert.equal(url, 'http://127.0.0.1:3000/campaigns?page=2&size=5');
  observed();
}
