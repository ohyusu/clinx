import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { newId, digest } from '../dist/identity.js';
import { initTeam, setMember } from '../dist/storage/access.js';
import { Workspace } from '../dist/task.js';
import { TeamClient } from '../dist/remote.js';
import { serve } from '../dist/server.js';
import { goal, content, request, record, target, open, deliver, observe } from './helpers.mjs';

const data = (name) =>
  JSON.parse(readFileSync(new URL('../evals/' + name + '.json', import.meta.url), 'utf8'));
const study = data('study');
const day = 86400000;
export const query = '调整筛选列表的翻页交互';
export const label = '重试后显示的列表仍符合选中条件';

// Synthetic times, costs and observations. Only the protocol, membership
// checks, work history and database writes are exercised here.
export async function journey(db, cleanup, options = {}) {
  const project = newId();
  const owner = { mode: 'team', token: await initTeam(db, project, 'owner') };
  const team = await serve({ db, project, team: true });
  cleanup(() => team.close());
  const member = async (actor, roles, limit) => {
    const { token } = await setMember(db, project, owner, actor, roles, 0, limit);
    const client = new TeamClient(team.origin, project, token);
    return {
      token,
      api: new Workspace(db, project, { mode: 'team', token }),
      client,
      call: (...args) => client.evaluate(...args),
    };
  };
  const author = await member('author', ['contributor', 'reviewer']);
  const qa = await member('qa', ['reviewer', 'verifier']);
  const editor = await member('editor', ['reviewer']);
  const judge = await member('judge', ['verifier']);
  const other = await member('other', ['contributor']);
  const g = { ...goal, independent: true, executor: 'author', reviewer: 'qa', detail: query };
  let receipt = await deliver(author.api, await open(author.api, g));
  receipt = await (options.differentReporter ? other : qa).client.apply(
    request('feedback', {
      ...target(receipt),
      issue: {
        check: 'page',
        combination: 'local',
        description: 'Internal note forty-nine',
        ...(options.steps
          ? {
              reproduction: {
                before: 'Private fixture report',
                steps: ['Retry while offline'],
                after: 'Other results',
              },
            }
          : {}),
      },
    }),
  );
  const issue = (await qa.api.result('w')).issues[0];
  const proposed = {
    id: 'retry',
    resource: 'query-check',
    originCluster: 'design',
    original: study.arms[0].version,
    revision: study.arms[1].version,
    protection: digest('control'),
    irrelevant: digest('unrelated'),
    expires: Date.now() + 30 * day,
    reason: 'Confirm a retry preserves selected filters',
    regression: {
      work: 'w',
      issue: issue.id,
      subject: 'web',
      terms: ['筛选', '翻页'],
      exclude: ['导出'],
      when: '切换到第二页，断网后选择重试',
      expect: label,
    },
  };
  const dataset = { team, project, owner, author, qa, judge, editor, other, g, issue, proposed };
  await assert.rejects(author.call('prepare', proposed), { code: 'REGRESSION_STALE' });
  if (options.withdraw) {
    await qa.client.apply(
      request('withdraw', {
        ...target(receipt),
        issueId: issue.id,
        evidence: (await qa.api.result('w')).evidence,
        reason: 'Not reproducible',
      }),
    );
    return dataset;
  }
  const fix = content(options.same ? 'first' : 'new-release');
  if (!options.same) receipt = await deliver(author.api, receipt, fix);
  if (Date.now() <= issue.openedAt) await new Promise((r) => setTimeout(r, 3));
  receipt = await record(options.separateObserver ? judge.api : qa.api, receipt, [
    observe(fix),
    observe(fix, 'query'),
  ]);
  const { event, finding } = (await qa.api.result('w')).issues[0].retest;
  await qa.client.apply(
    request('close', {
      ...(options.steps ? { confirmed: { event, finding } } : {}),
      ...target(receipt),
      issueId: issue.id,
      evidence: (await qa.api.result('w')).evidence,
      reason: 'Retested under the same conditions',
    }),
  );
  return dataset;
}

export async function qualify(dataset, create) {
  const { author, other, editor, judge, project, proposed } = dataset;
  const proposal = await author.call('prepare', proposed);
  const receipt = create ? await create(proposal) : await author.call('propose', proposal);
  assert.equal(receipt.hash, digest(proposal));
  assert.deepEqual(await other.call('suggest', query), { items: [], truncated: false });
  await assert.rejects(other.call('improvement', proposal.id), { code: 'FORBIDDEN' });
  const review = {
    id: proposal.id,
    proposal: receipt.hash,
    decision: 'approve',
    privacyReviewed: true,
    regressionProof: digest('review'),
    protectionProof: digest('protection'),
    unrelatedProof: digest('unrelated'),
  };
  await assert.rejects(author.call('review', review), { code: 'SELF_REVIEW' });
  await editor.call('review', review);
  assert.deepEqual((await author.call('suggest', query)).items, []);
  const trial = { ...study, phase: 'holdout', judges: ['judge'], audience: project };
  const { registration } = await judge.call('freeze', trial);
  const posttest = {
    id: proposal.id,
    proposal: receipt.hash,
    registration,
    study: trial.id,
    arm: 'changed',
  };
  const clock = Date.now;
  const assignedAt = clock();
  try {
    Date.now = () => assignedAt + 8 * day;
    for (const u of study.units)
      for (const a of study.arms) {
        const row = data('record-' + u.id + '-' + a.id);
        await judge.call('record', {
          ...row,
          registration,
          assignedAt,
          finishedAt: assignedAt + 90000,
          followedUntil: assignedAt + 90000 + 7 * day,
        });
      }
    const result = await judge.call('posttest', posttest);
    assert.equal(result.state, 'eligible');
  } finally {
    Date.now = clock;
  }
  return { proposal, hash: receipt.hash };
}
