import { instructions, readOnlyRequest } from './scope.js';
export {
  scopeRule,
  scopeFor,
  resultConflict,
  scopeSummary,
  investigation,
  readOnlyRequest,
  type WorkScope,
} from './scope.js';
import { rehearsal, type Trial, type TrialCheck } from './rehearsal.js';

// Shared by the local browser and the schema validator. No reads, commands,
// configuration, customer data or stored observations participate in a trial.
export interface Choice {
  topic: Trial['topic'];
  path: string;
  option: string;
  custom?: { when: string; expect: string; protectWhen: string; protectExpect: string } | undefined;
}
// Quoted labels are data. Restrict extraction to one explicit old/new pair at
// a named UI location. Leave unsupported and ambiguous wording to review.
const quoted =
  /「[^」\n]{1,160}」|『[^』\n]{1,160}』|“[^”\n]{1,160}”|‘[^’\n]{1,160}’|"[^"\n]{1,160}"|'[^'\n]{1,160}'/gu;
function copyParts(text: string) {
  // Separate clauses outside the labels, so punctuation inside a label survives.
  const parts = [''];
  const append = (segment: string) => {
    // Split a new affirmative action after a retained label. Keep negations
    // and all punctuation inside the quoted labels intact.
    if (/^(?:请)?保留/u.test(parts.at(-1)!.trim()))
      segment = segment.replace(/并(?=支持|实现|修复|添加|新增|允许)/gu, '，');
    const [first, ...rest] = segment.split(
      /[，,。；;！？!?\n]|顺便|同时|然后|并且|并(?=把|将)|^并|\b(?:and|then)\b/iu,
    );
    parts[parts.length - 1] = parts.at(-1)! + first!;
    parts.push(...rest);
  };
  let offset = 0;
  for (const literal of text.matchAll(quoted)) {
    append(text.slice(offset, literal.index));
    parts[parts.length - 1] += literal[0];
    offset = literal.index + literal[0].length;
  }
  append(text.slice(offset));
  return parts.map((s) => s.trim()).filter(Boolean);
}

function replacement(part: string, scope: string) {
  const [a, b, extra] = part.matchAll(quoted);
  if (!a || !b || extra) return;
  const verb = part.slice(a.index + a[0].length, b.index).trim();
  const change = /^(.*?)(?:改成|改为|换成|换为|替换为|更正为|改名为|\bto|\bwith)$/iu.exec(verb);
  if (!change || !/^[.\s]*$/u.test(part.slice(b.index + b[0].length))) return;
  const head = part.slice(0, a.index).trim();
  if (/^(?:请|please\s+)?(?:勿|不|禁止|无需|do not|don't|never)/iu.test(head)) return;
  // Never swallow a preceding investigation or a separate action as part of a location.
  if (/调查|分析|诊断|为什么|investigat|diagnos|why\b/iu.test(head)) return;
  const place =
    (
      head
        .replace(
          /^(?:请)?(?:只|仅)?(?:把|将)|^(?:please\s+)?(?:change|rename|replace|update)\s+(?:the\s+)?/iu,
          '',
        )
        .replace(/(?:从|自|\bfrom)$/iu, '')
        .trim() + change[1]
    ).trim() || scope;
  if (
    place.length > 80 ||
    /把|将/u.test(place) ||
    !/(?:标题|文案|文字|文本|标签|按钮|提示语|错别字|\b(?:title|heading|label|button|text))$/iu.test(
      place,
    )
  )
    return;
  const before = a[0].slice(1, -1);
  const after = b[0].slice(1, -1);
  if (!before.trim() || !after.trim() || before === after) return;
  return { place, before, after };
}
export function copyEdit(text: string) {
  if (!/(?:改|换|更正|\b(?:to|with)\b)/iu.test(text)) return;
  if ((text.match(quoted)?.length ?? 0) < 2) return;
  const parts = copyParts(text);
  const scopes = parts.filter((part) => /^(?:只|仅)改/u.test(part));
  const scope = scopes.length === 1 ? scopes[0]!.slice(2) : '';
  const parsed = parts.map((part) => replacement(part, scope));
  const edits = parsed.filter((e) => e !== undefined);
  if (edits.length !== 1) return;
  const guards: string[] = [];
  const behavior = parts.filter((part, i) => {
    if (parsed[i] || (scope && part === scopes[0] && edits[0]?.place === scope)) return false;
    if (
      part.length <= 200 &&
      (/^(?:请)?(?:不(?:涉及|要|改|修改|调整|实现|做|包含|支持|允许|需要)|禁止|勿|无需|do not\b|without\b)/iu.test(
        part,
      ) ||
        (part.match(quoted) &&
          /^(?:保留|keep\b)|(?:保持不变|保持原样|不变|unchanged)\.?$/iu.test(part)))
    ) {
      guards.push(part);
      return false;
    }
    return true;
  });
  return { ...edits[0]!, guards, behavior: behavior.join('，') };
}

export function proposalFor(text: string): Trial['topic'] | undefined {
  if (readOnlyRequest(text)) return;
  // Exclude a copy edit or a negated clause, not other requests on the same line.
  const positive = instructions(copyEdit(text)?.behavior ?? text)
    .split(/[。；;，,\n]|顺便|同时调整/u)
    .filter(
      (part) =>
        !/(?:改|修|调整|更新|换).{0,20}(?:文案|错别字|翻译|配色|样式)|(?:文案|错别字|翻译|配色|样式).{0,12}(?:改|修|调整|更新|换)|\b(?:copywriting|typo|rename|spelling|translation)\b/iu.test(
          part,
        ),
    )
    .map((part) =>
      part.replace(
        /(?:不要|不做|不实现|不包含|不涉及|不需要|无需|不用|不支持|do not implement|without support for).*$/iu,
        '',
      ),
    )
    .join(' ');
  if (
    /预约|预订|抢位|分配座位|订会议室|预留名额|\bbook\s+(?:(?:a|the|an)\s+)?(?:meeting|conference|room|seat|time|desk|slot|appointment|class|equipment)\b|\b(?:bookings?|appointments?|reservations?)\b/iu.test(
      positive,
    )
  )
    return 'allocation';
  if (
    /(?:筛选|过滤条件|\bfilters?\b)/iu.test(positive) &&
    /翻页|换页|分页|下一页|第[二2]页|应用条件|点应用|\b(?:page|paginate|pagination|apply)\b/iu.test(
      positive,
    )
  ) {
    // Reproduce a reported leak in an already selected result without
    // requiring a decision on unrelated, as-yet-unapplied edits.
    const incident =
      /(?:修[复好正]|纠正|排除|\bfix\b)/iu.test(positive) &&
      /混[进入]|夹[带杂]|串[到入]|出现(?:了)?(?:其他|别的|不符合)|\b(?:includes?|shows?|mixes? in)\s+(?:other|wrong|unrelated|unfiltered)\b/iu.test(
        positive,
      );
    const pending =
      /应用|生效|提交|输入|编辑|切换|改变|改了|更改|修改条件|草稿|还没|尚未|未点|\b(?:apply|applied|pending|edit|typed|draft|change|changing|submit)\b/iu.test(
        positive,
      );
    if (incident && !pending) return;
    return 'filters';
  }
  return;
}
export function decide(input: Choice) {
  const { topic, path, option, custom } = input;
  const trial = rehearsal(topic);
  const example = trial.paths.find((p) => p.id === path);
  if (!example) throw Error('请重新选择试算场景。');
  let label: string;
  let cases: TrialCheck[];
  if (option === 'custom') {
    if (!custom) throw Error('请写下自定规则和反例。');
    const values = [custom.when, custom.expect, custom.protectWhen, custom.protectExpect];
    if (
      values.some(
        (s) =>
          !s?.trim() ||
          s !== s.trim() ||
          s.length > 600 ||
          /[\p{Cc}\p{Cs}\p{Bidi_Control}\u200b\ufeff]/u.test(s),
      )
    )
      throw Error('规则与反例均须为 1 到 600 字的单行可见文字。');
    if (custom.when === custom.protectWhen)
      throw Error('换一个操作来说明反例，避免同一条件出现两种结论。');
    label = '自定规则';
    cases = [
      {
        id: 'rule-' + topic + '-custom',
        when: custom.when,
        expect: custom.expect,
        category: 'required',
      },
      {
        id: 'rule-' + topic + '-guard',
        when: custom.protectWhen,
        expect: custom.protectExpect,
        category: 'protect',
      },
    ];
  } else {
    const alternative = example.options.find((o) => o.id === option);
    if (!alternative || custom !== undefined) throw Error('选项与当前试算不一致，请重新选择。');
    label = alternative.label;
    cases = alternative.checks;
  }
  return {
    decision: {
      topic,
      option,
      path,
      label,
      question: trial.question,
      ...(custom ? { custom } : {}),
    },
    checks: cases.map((item) => ({
      ...item,
      subject: 'experience' as const,
      method: 'review' as const,
      source: '已选规则 · ' + label,
    })),
  };
}
