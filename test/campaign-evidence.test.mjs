import assert from 'node:assert/strict';
import test from 'node:test';
import { completeTestRun } from '../scripts/rehearse.mjs';
test('campaign requires a single nonempty complete test summary even after a clean process exit', () => {
  const ok =
    'ℹ tests 2\nℹ suites 0\nℹ pass 2\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\n';
  assert(completeTestRun(ok));
  assert(completeTestRun(ok.replaceAll('ℹ', '#').replaceAll('\n', '\r\n')));
  for (const invalid of [
    '',
    ok + ok,
    ok.replaceAll(' 2', ' 0'),
    ok.replace('pass 2', 'pass 1'),
    ok.replace('tests 2', 'tests unknown'),
    ok.replace('ℹ todo 0\n', ''),
    ok.replaceAll(' 2', ' 99999999999999999999'),
    ...['fail', 'cancelled', 'skipped', 'todo'].map((k) => ok.replace(k + ' 0', k + ' 1')),
  ]) {
    assert.equal(completeTestRun(invalid), false);
  }
});
