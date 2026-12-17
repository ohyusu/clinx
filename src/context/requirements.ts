import { bindingFor, Goal, type Principal, type Brief, type Check, type Work } from '../schema.js';
import { ensure, digest } from '../identity.js';
import { deriveExample } from './document.js';

type Item = Brief['items'][number];
const meaning = (row: Item) => digest([row.kind, row.quote, row.answer ?? null]);

// Reuse the exact same rule for preview and for outstanding feedback.
// A line number identifies an occurrence only within one source version.
function priorExcerpt(previous: Brief | undefined, current: Brief, row: Item) {
  if (!previous) return;
  const same = previous.items.filter((item) => meaning(item) === meaning(row));
  if (previous.digest === current.digest)
    return same.find((item) => item.line === row.line && item.occurrences === row.occurrences);
  if (row.occurrences === 1 && same.length === 1 && same[0]!.occurrences === 1) return same[0];
}

export function sameCheckOrigin(before: Goal, after: Goal, id: string) {
  const left = before.checks.find((c) => c.id === id)?.origin;
  const right = after.checks.find((c) => c.id === id)?.origin;
  if (!left || !right) return !left && !right;
  const current = after.brief;
  const row = current?.items.find((item) => item.line === right.line);
  return !!current && !!row && priorExcerpt(before.brief, current, row)?.line === left.line;
}

export function excerptChecks(brief: Brief): Check[] {
  return brief.items
    .filter((row) => row.kind !== 'context')
    .map((row) => {
      const origin = bindingFor(brief, row);
      const proposed = deriveExample(row.quote);
      const question = row.kind === 'question';
      return {
        origin,
        id: 'line-' + row.line + '-' + origin.binding.slice(0, 12),
        subject: 'experience',
        method: 'review',
        category: row.kind === 'protect' ? 'protect' : 'required',
        when: question ? row.quote : proposed.when || '按选中的原文核对目标场景',
        expect: row.answer ?? (proposed.expect || row.quote),
      };
    });
}

// Lines can specify complementary outcomes. A shared condition is a reason to
// ask for a comparison, never evidence that the requirements are contradictory.
export function reviewQuestions(brief: Brief) {
  const contexts = new Map<string, Item>();
  const questions: string[] = [];
  for (const row of brief.items) {
    if (row.kind === 'context' || row.kind === 'question') continue;
    const { when, expect } = deriveExample(row.quote);
    const key = when
      .trim()
      .toLowerCase()
      .replace(/[\s，,。.:：]+/g, '');
    if (!key || !expect || !row.quote.includes(when)) continue;
    const earlier = contexts.get(key);
    if (earlier && deriveExample(earlier.quote).expect !== expect)
      questions.push(
        '第 ' +
          earlier.line +
          ' 行和第 ' +
          row.line +
          ' 行的操作相同、预期不同，请确认能否同时满足。',
      );
    if (!earlier) contexts.set(key, row);
  }
  return questions;
}

export function checkRevision(work: Work, user: Principal) {
  ensure(
    work.project === user.project &&
      (user.roles.includes('owner') ||
        (work.createdBy === user.actor && user.roles.includes('contributor'))),
    'FORBIDDEN',
    'Only an authorized requester or project owner may revise scope',
    403,
  );
  ensure(
    !work.archived && !work.pending,
    'UNAVAILABLE_REVISION',
    '先恢复归档工作或核对在途操作。',
    409,
  );
}

// A changed document never deletes an existing requirement or silently changes
// its acceptance method. Keep unmatched criteria for explicit owner review.
export function reviseFromBrief(work: Work, brief: Brief) {
  const prior = work.goal;
  const existing = new Map(prior.checks.map((c) => [c.id, c]));
  const after = brief.items.filter((x) => x.kind !== 'context');
  const added: Check[] = [];
  const retained: string[] = [];
  const carried: string[] = [];
  const matched = new Set<string>();
  const entries = excerptChecks(brief);
  for (const next of entries) {
    const row = after.find((r) => r.line === next.origin!.line)!;
    const old = priorExcerpt(prior.brief, brief, row);
    const linked = old ? prior.checks.filter((c) => c.origin?.line === old.line) : [];
    if (linked.length) {
      for (const check of linked) {
        existing.set(check.id, { ...check, origin: next.origin! });
        matched.add(check.id);
        retained.push(check.id);
      }
    } else {
      let id = next.id;
      for (let n = 1; existing.has(id) || added.some((c) => c.id === id); n++)
        id = next.id + '-' + n;
      added.push({ ...next, id });
    }
  }
  for (const [key, check] of existing) {
    if (!check.origin || matched.has(key)) continue;
    const copy = { ...check };
    delete copy.origin;
    copy.source ??=
      '原目标 r' +
      work.rev +
      ' 第 ' +
      check.origin.line +
      ' 行，未在本次选择中原样匹配。请核对是否保留。';
    existing.set(key, copy);
    carried.push(key);
  }
  const groups = prior.combinations.map((g, i) =>
    i === 0 ? { ...g, checks: [...g.checks, ...added.map((c) => c.id)] } : g,
  );
  ensure(
    existing.size + added.length <= 80 &&
      groups.reduce((total, g) => total + g.checks.length, 0) <= 256,
    'CAPACITY',
    '检查项较多，请分批调整现有验证条件后再加入新要求。',
  );
  const draft = Goal.parse({
    ...prior,
    brief,
    reviewer: work.assigned,
    checks: [...existing.values(), ...added],
    combinations: groups,
  });
  return {
    draft,
    impact: {
      retained,
      carried,
      added: added.map((c) => c.id),
      group: groups[0]!.id,
      ...(prior.decision ? { reviewDecision: prior.decision.label } : {}),
    },
  };
}
