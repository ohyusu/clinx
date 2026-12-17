// A rehearsal models possible outcomes. It does not read a project, contact a
// host or make observations about an implementation. An adopted goal binds
// the question, option label and check text. Preserve those values when adding
// new scenarios, or version the rule set first.
export interface TrialCheck {
  id: string;
  category: 'required' | 'protect';
  when: string;
  expect: string;
}
export interface TrialStep {
  action: string;
  result: string;
  consequence: string;
}
export interface TrialOption {
  id: string;
  label: string;
  tradeoff: string;
  steps: TrialStep[];
  checks: TrialCheck[];
}
export interface TrialPath {
  id: string;
  label: string;
  setup: string;
  options: TrialOption[];
}
export interface Trial {
  topic: 'allocation' | 'filters';
  question: string;
  premise: string;
  paths: TrialPath[];
}

type Choice = Pick<TrialOption, 'id' | 'label' | 'tradeoff'>;
type Scenario<E> = Omit<TrialPath, 'options'> & { events: E[] };

// A path changes the inputs for every option together. An adopted option
// always carries the checks for the entire trial, even on a short path.
function compare<E, C extends Choice>(
  scenarios: Scenario<E>[],
  choices: readonly C[],
  simulate: (id: C['id'], events: E[]) => TrialStep[],
  checks: (
    id: C['id'],
    paths: (Omit<TrialPath, 'options'> & { steps: TrialStep[] })[],
  ) => TrialCheck[],
): TrialPath[] {
  const columns = choices.map((choice) => {
    const runs = scenarios.map(({ events, ...path }) => ({
      ...path,
      steps: simulate(choice.id, events),
    }));
    const criteria = checks(choice.id, runs);
    return runs.map(({ steps }) => ({ ...choice, steps, checks: criteria.map((c) => ({ ...c })) }));
  });
  return scenarios.map(({ id, label, setup }, index) => ({
    id,
    label,
    setup,
    options: columns.map((column) => column[index]!),
  }));
}

const policies = [
  {
    id: 'instant',
    label: '提交即确认',
    tradeoff: '提交成功就能安排使用，必须在受理时保证有空位。',
  },
  { id: 'hold', label: '待审先留位', tradeoff: '按受理顺序留位，等待审批期间会挡住其他申请。' },
  {
    id: 'queue',
    label: '多人申请，择一确认',
    tradeoff: '可比较多份申请，先提交的人也可能落选，需要说明选择依据。',
  },
] as const;
type Policy = (typeof policies)[number]['id'];
const first = { person: '甲', start: '09:00', end: '10:00' };
const second = { person: '乙', start: '09:30', end: '10:30' };
const requests = {
  first,
  second,
  retry: first,
};
type Request = keyof typeof requests;
function overlaps(a: Request, b: Request) {
  return requests[a].start < requests[b].end && requests[b].start < requests[a].end;
}
const bookingActions = {
  first: '甲提交申请',
  second: '乙提交申请',
  approveSecond: '尝试批准乙的申请',
  approveFirst: '尝试批准甲的原申请',
  deadline: '到达本批审批截止点',
  cancel: '甲取消原申请',
  retry: '甲用新申请号再申请原时段',
};
type BookingAction = keyof typeof bookingActions;
const requestStatus = {
  instant: '提交时已确认，可按约使用',
  approved: '已获批，可按约使用',
  held: '待审，已留位，尚不能使用',
  waiting: '待审，未留位，尚不能使用',
  blocked: '时段冲突，未受理',
  expired: '已过期，未生效',
  cancelled: '已取消',
  lost: '未获选，未生效',
};
type Status = keyof typeof requestStatus;
const pending = (state: Status) => state === 'held' || state === 'waiting';
const booked = (state: Status) => state === 'instant' || state === 'approved';

function allocate(policy: Policy, events: BookingAction[]): TrialStep[] {
  // Target the application, not just its owner. A late approval for the
  // original must not affect a new application for the same interval.
  const states = new Map<Request, Status>();
  function transition(event: BookingAction): string {
    if (event === 'deadline') {
      let expired = 0;
      for (const [key, state] of states) {
        if (!pending(state)) continue;
        states.set(key, 'expired');
        expired++;
      }
      return expired
        ? expired + ' 份待审申请到期，重叠时段可再申请。'
        : '无需审批，原预约继续有效。';
    }
    if (event === 'cancel') {
      const original = states.get('first')!;
      states.set('first', 'cancelled');
      return original === 'waiting'
        ? '撤销甲的申请，乙仍待审，不会自动获批。'
        : '释放甲占用的时段，乙未受理的申请不会自动生效。';
    }
    if (event === 'approveFirst' || event === 'approveSecond') {
      const key = event === 'approveFirst' ? 'first' : 'second';
      const owner = requests[key].person;
      const state = states.get(key)!;
      if (!pending(state)) {
        if (state === 'cancelled') return '甲的原申请已取消，旧批准不能改变新申请。';
        if (state === 'expired') return owner + '的申请已过期，迟到的批准无效。';
        return owner + '没有可批准的申请，时段归属不变。';
      }
      states.set(key, 'approved');
      for (const [other, s] of states)
        if (pending(s) && overlaps(key, other)) states.set(other, 'lost');
      return owner + '取得时段，其他重叠的待审申请不再生效。';
    }
    for (const [key, state] of states) {
      if (overlaps(key, event) && (booked(state) || state === 'held')) {
        states.set(event, 'blocked');
        return '重叠部分已被' + requests[key].person + (booked(state) ? '占用。' : '暂留。');
      }
    }
    const owner = requests[event].person;
    if (policy === 'instant') {
      states.set(event, 'instant');
      return owner + '占用时段，无需审批。';
    }
    if (policy === 'hold') {
      states.set(event, 'held');
      return '暂留给' + owner + '，获批前不能承诺可用。';
    }
    states.set(event, 'waiting');
    return '申请已登记，重叠时段尚未分配。';
  }
  return events.map((event) => {
    const consequence = transition(event);
    const visible = (key: Request) => {
      const state = states.get(key);
      return (
        requests[key].person +
        (key === 'retry' ? '的新申请' : '') +
        (state ? requestStatus[state] : '尚未提交')
      );
    };
    return {
      action: bookingActions[event],
      result: visible(states.has('retry') ? 'retry' : 'first') + '。' + visible('second') + '。',
      consequence,
    };
  });
}

const slotSetup = `同一天同一处空位，甲申请 ${first.start}–${first.end}，乙申请 ${second.start}–${second.end}。`;
function allocation(): Trial {
  const scenarios: Scenario<BookingAction>[] = [
    {
      id: 'reverse',
      label: '先审后到的人',
      setup: slotSetup,
      events: ['first', 'second', 'approveSecond', 'approveFirst'],
    },
    {
      id: 'expiry',
      label: '过期后才批准',
      setup: slotSetup + '两人提交后一直无人审批。',
      events: ['first', 'second', 'deadline', 'approveFirst'],
    },
    {
      id: 'cancel',
      label: '取消后再申请',
      setup: slotSetup + '原申请和新申请分别编号。',
      events: ['first', 'second', 'cancel', 'retry', 'approveFirst', 'approveSecond'],
    },
  ];
  return {
    topic: 'allocation',
    question: '甲先申请，乙也想用这个时段。谁能按约前往，何时能确定？',
    premise:
      '假设同一时刻只有一人能使用。以下三种规则都允许本人取消、相邻时段直接衔接。待审申请在约定截止点过期。若不符合需求，可写自己的规则。',
    paths: compare(scenarios, policies, allocate, (id, runs) => [
      ...runs.map(({ id: path, setup, steps }): TrialCheck => {
        const sequence = steps.map((s) => s.action).join(' → ');
        const last = steps.at(-1)!;
        // Keep the shared experiment identical while translating it to
        // operations the selected product actually offers.
        if (id === 'instant') {
          const action =
            path === 'reverse'
              ? '甲提交成功后乙再提交。先查乙的处理结果，再查甲的预约。'
              : path === 'expiry'
                ? '甲提交成功后乙再提交。等到两个客户端会话结束，开始时间前重新进入，核对确认是否仍然有效。'
                : '甲提交成功后乙再提交。甲取消原预约并用新申请号重新预约，再次查询并尝试取消原编号。';
          return {
            id: 'rule-instant-' + path,
            category: path === 'reverse' ? 'required' : 'protect',
            when: slotSetup + action,
            expect: (path === 'cancel' ? '旧操作不能取消新申请。' : '') + last.result,
          };
        }
        let milestone = '两人提交后，' + steps[1]!.result;
        if (path === 'expiry') milestone = steps.at(-2)!.consequence + '迟到的批准不能新增占用。';
        if (path === 'cancel') milestone = steps.at(-2)!.consequence;
        return {
          id: 'rule-' + id + '-' + path,
          category: path === 'reverse' ? 'required' : 'protect',
          when: setup + sequence + '。再核对双方状态和时段占用。',
          expect: milestone + '最后，' + last.result,
        };
      }),
      {
        id: 'rule-' + id + '-race',
        category: 'protect',
        when:
          slotSetup +
          '两人用不同客户端同时提交。' +
          (id === 'instant' ? '' : '尝试批准待审申请，若有两份就并发操作。') +
          '核对两端和服务端记录，再试紧接已确认时段的空档。',
        expect:
          {
            instant: '提交只确认一人。',
            hold: '只受理一份并暂留，获批后才确认。',
            queue: '两份都待审，无人提前占用。审批只确认一人，另一人落选。',
          }[id] + '两端与持久记录一致，重叠部分只有一人获位，相邻空档能正常申请。',
      },
    ]),
  };
}

const filters = [
  {
    id: 'applied',
    label: '点应用才生效',
    tradeoff: '可以集中编辑多个条件。翻页时要标清哪些改动尚未生效。',
  },
  {
    id: 'live',
    label: '改动立即生效',
    tradeoff: '立刻看到新结果。每次改动都会回到新结果的第一页。',
  },
] as const;
type FilterPolicy = (typeof filters)[number]['id'];
const areas = ['东', '西', '西', '东', '西', '东', '西'];
const filterActions = { next: '点下一页', edit: '改为西区，未点应用', clear: '清空输入，未点应用' };
type FilterAction = keyof typeof filterActions;

function query(policy: FilterPolicy, events: FilterAction[]): TrialStep[] {
  let input = '东',
    active = input,
    page = 1;
  return events.map((event) => {
    if (event === 'next') page++;
    else {
      input = event === 'clear' ? '' : '西';
      if (policy === 'live') {
        active = input;
        page = 1;
      }
    }
    const rows = areas.flatMap((area, index) => (!active || active === area ? [index + 1] : []));
    const shown = rows[page - 1];
    if (!shown) throw Error('Trial must have a valid next page');
    const draft = input ? input + '区' : '空白';
    const condition = active ? active + '区' : '全部地区';
    return {
      action: filterActions[event],
      result: `输入框为${draft}，第 ${page} 页显示 ${shown} 号，共 ${rows.length} 条。`,
      consequence:
        `查询${condition}第 ${page} 页。` +
        (input !== active ? '输入的改动尚未应用。' : '输入已生效。'),
    };
  });
}

function filtering(): Trial {
  const sample = areas.map((area, i) => `${i + 1} ${area}`).join('、');
  const setup = `按编号排列 ${sample}。每页一条，已应用东区，从第一页开始。`;
  const scenarios: Scenario<FilterAction>[] = [
    { id: 'page', label: '改完条件就翻页', setup, events: ['edit', 'next'] },
    { id: 'clear', label: '清空后继续翻页', setup, events: ['next', 'clear', 'next'] },
  ];
  return {
    topic: 'filters',
    question: '改了筛选条件，还没点应用就翻页，下一页应该按什么条件查？',
    premise: '输入框可以与当前结果的筛选条件不同。清空指删掉输入内容，未使用重置按钮。',
    paths: compare(scenarios, filters, query, (id, runs) => [
      ...runs.map(
        ({ id: path, steps }): TrialCheck => ({
          id: 'rule-' + id + '-' + path,
          category: path === 'page' ? 'required' : 'protect',
          when: setup + steps.map((s) => s.action).join(' → ') + '。',
          expect: steps
            .slice(-2)
            .map((s) => s.result + s.consequence)
            .join('再翻页，'),
        }),
      ),
      {
        id: 'rule-' + id + '-apply',
        category: 'protect',
        when: setup + '切换到西区并使其生效，核对第一页后点下一页。',
        expect: '输入和查询条件均为西区。第一页显示 2 号，第二页显示 3 号，两页总数均为 4 条。',
      },
    ]),
  };
}
export function rehearsal(topic: Trial['topic']): Trial {
  if (topic === 'allocation') return allocation();
  if (topic === 'filters') return filtering();
  throw Error('Unsupported rehearsal topic');
}
