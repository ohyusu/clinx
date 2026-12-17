import {
  scopeFor,
  scopeQuestion,
  instructions,
  statements,
  suggestedRestrictions,
  type ScopeLimit,
  type RequestedResult,
} from './scope.js';
import { labelOutcome } from './label.js';
import { copyEdit, proposalFor, readOnlyRequest } from './decision.js';
export type ScenarioKind = 'positive' | 'counterexample' | 'neighbor';
export interface SuggestedCase {
  id: string;
  kind: ScenarioKind;
  when: string;
  expect: string;
  observe: string;
  risk: string;
  source: 'goal';
  signal: string;
  cost: 'low' | 'medium' | 'high';
  state: 'proposed';
}
type Pattern = {
  id: string;
  test: RegExp;
  terms: string[];
  cases: [string, string, string][];
  question?: string;
  observation: string;
};
// A file retry is checked at the consumer. Repeated content can be valid,
// so neither a message id nor uniqueness of the row text is an oracle.
const fileOutput: Pattern = {
  id: 'file-output',
  test: /导出|下载|(?:生成|写入|写出)(?:的)?文件|\b(?:exports?|exporting|exported|downloads?|downloading|downloaded|csv|tsv|xlsx?)\b/iu,
  terms: [
    'download',
    'csv',
    'tsv',
    'xlsx',
    'appendfile',
    'writestream',
    'retry',
    'resume',
    '导出',
    '下载',
    '续传',
  ],
  observation:
    '用实际读取工具打开最终文件，按同一份输入逐项核对内容、顺序和数量，同时检查中断时留下的部分文件',
  cases: [
    [
      '固定一组已知输入，正常导出或下载并打开文件',
      '文件完整可读，与约定的记录及格式一致，保留一份正常结果供对照',
      '只看到成功提示，文件却不完整',
    ],
    [
      '写入一部分后中断，从原入口重试同一任务，再打开最终文件',
      '与同一输入正常完成的结果逐项一致，断点前后不重复、不遗漏，部分文件不冒充完成',
      '重试时重复追加已写内容，或跳过尚未写完的记录',
    ],
    [
      '用包含合法重复内容的输入正常导出或下载，再独立执行一次',
      '两次正常结果均保留应有的重复内容（如两条相同行），原有顺序和格式不变',
      '按内容去重误删合法记录，或沿用上次进度',
    ],
  ],
};
const transferIssue =
  /中断|(?:中途|半途|一半)(?:失败|退出|停止|挂了|挂掉|停了|停下|断了|卡住)|失败后(?:重新|接着|继续)|再跑(?:一[遍回次]|[时后])|接着跑|续跑|停电|断电|掉电|崩溃|宕机|死机|关机|重启|闪退|被杀掉|强制退出|断开|断网|断线|断点|断掉|断了|没跑完|续传|重试|重跑|重新(?:下载|导出|跑)|超时|\b(?:shut(?:ting)? down|shutoff|power (?:loss|failure)|reboot(?:ed|ing)?|killed|re-?run|ran (?:it )?again|stopped (?:the |my )?(?:[\w-]+ ){0,3}(?:export|download)|crash(?:ed|es)?|restart(?:ed|ing)?|retry|retries|retrying|retried|resume[sd]?|resuming|interrupt(?:ed|ion)?|disconnect(?:ed|ion)?|timeout|timed out|re-download)\b/iu;
const rowIssue =
  /(?:多|少)(?:了|出|出来|打|写|读|算)?[一两二三几数\d]+(?:行|条|笔)|(?:重复|多出|多写|多余|漏写|少了|缺少|丢失|多了).{0,8}(?:行|记录|条|内容|数据|字节|落盘|追加|写入)|(?:行|记录|内容|数据|字节).{0,6}(?:重复|没了|不见了|出现两遍)|(?:多|少)了(?:条|行)(?:一样|相同|一模一样)|\b(?:(?:duplicat(?:e[sd]?|ing)|extra|missing|repeated)\s+(?:\w+\s+)?(?:rows?|lines?|records?|bytes?|data)|(?:rows?|lines?|records?) (?:are |were )?(?:duplicated|missing|repeated))\b/iu;
const excludedTransfer =
  /(?:不要|禁止|不允许|不得|不做|不改|不修改|不实现|不支持|不涉及|无需|不用|不需要|别改|请勿|不处理|不包含|不重试|不导出|不下载|\b(?:not|don['’]t|never|without|no|skip|ignore|disable)\b)(?!\s*(?:重复|多写|漏写|丢失|duplicat|missing|extra|losing))|保持不变|保持原样|照旧|别变|\bunchanged\b/iu;
const transferLabel =
  /文案|配色|样式|标题|翻译|错别字|\b(?:label|styling|color|wording|rename|title|translation)\b/iu;
const separateEffect =
  /消息|通知|扣款|退款|支付|账本|订单提交|重复提交|\b(?:messages?|notifications?|payments?|charges?|refunds?|ledger|emails?|submissions?)\b/iu;
const codeExport =
  /导出(?:函数|模块|类|变量|接口)|\bexport\s+(?:default|async|function|class|const|let|var|type|interface|enum)\b/iu;

function fileIntent(text: string) {
  let matched = false;
  // Carry a file subject only to a short continuation about the transfer.
  // An independent command or a new subject ends that association.
  let previousFile = false;
  const rest = text.split(/[。；;！？!?，,\n]|\.(?=\s|$)/u).filter((part) => {
    const follows = previousFile;
    previousFile = false;
    if (separateEffect.test(part)) return true;
    const direct = fileOutput.test.test(part);
    const continuation =
      /^\s*(?:(?:我|又|然后|我又|再一次)|(?:then |I |then I ))?(?:(?:该|这个|原)?(?:任务|文件|进程|网络|它))?(?:(?:重试|重跑|重新跑|再跑|续传)(?=[时后就会又多了还一下\s]|$)|接着跑|继续跑|续跑|中断|(?:中途|半途)(?:失败|退出|停止)|停电|断电|断网|断掉|多[出了一几\d]|重复|ran (?:it )?again\b|(?:retry|retrying|resume|on retry|after retrying)(?=\s+(?:it|adds?|duplicates?|again|from)\b|$))/iu;
    const changedRows = rowIssue.test(part);
    // A follow-up may describe the retried file without repeating the
    // operation. Do not transfer this association to unrelated actions.
    const sameFile =
      follows &&
      changedRows &&
      /(?:重试|重开|再开|再试|重新|恢复|接着|重跑|再次|再运行|重启|续跑|下一次|断电|断网|重做|\b(?:retry|retried|again|restarting|recovery|resume|rerun|reopened|repeated)\b)/iu.test(
        part,
      ) &&
      !/登录|下单|日志|删除|发送|审批|权限|\b(?:login|log in|sign in|logging|logs?|notifications?)\b/iu.test(
        part,
      );
    // A follow-up asking to inspect the retry mechanism still refers to this file.
    const retryQuestion =
      follows &&
      matched &&
      /(?:核对|排查|查一下|看看)(?:这次|这个)?重试(?:逻辑|过程|机制)|\b(?:inspect|check|trace|review|look into) (?:the |its )?retry (?:logic|process|mechanism)\b/iu.test(
        part,
      );
    if (!direct && !(follows && continuation.test(part)) && !sameFile && !retryQuestion)
      return true;
    const subject = part.replace(/\bwithout (?:changing|modifying|editing) anything\s*$/iu, '');
    if (excludedTransfer.test(subject) || transferLabel.test(part) || codeExport.test(part))
      return false;
    if (!changedRows && /按钮|图标|菜单|\b(?:button|icon|tooltip|menu)\b/iu.test(part))
      return false;
    previousFile = true;
    if (!changedRows && !transferIssue.test(part)) return true;
    matched = true;
    return false;
  });
  return { matched, other: rest.join('，') };
}

export function shouldTraceFileOutput(goal: string): boolean {
  return fileIntent(copyEdit(goal)?.behavior ?? goal).matched;
}

const patterns: Pattern[] = [
  {
    id: 'access',
    test: /权限|授权|租户|仅本人|仅自己|permission|tenant|authoriz|access control/i,
    terms: ['tenant', 'permission', 'scope', 'owner', 'authorize', '权限', '租户'],
    observation: '核对不同身份读取和写入的权威记录',
    cases: [
      ['有权限的用户操作自己的记录', '成功且仅影响目标记录', '合法操作被拒绝'],
      ['用只读身份操作相同记录', '拒绝修改，记录保持原值', '读权限被错误当作写权限'],
      ['另一租户存在同名记录', '对方数据和可见范围保持不变', '同名对象串用'],
    ],
  },
  {
    id: 'pagination',
    test: /筛选|分页|总数|翻页|换页|页码|下一页|第二页|filter|paginat|page\s*(?:2|two)\b|next page|chang(?:e|ing) pages|total count/i,
    terms: [
      'filter',
      'page',
      'pagination',
      'total',
      'offset',
      'limit',
      'tier',
      '筛选',
      '分页',
      '总数',
    ],
    observation: '对照翻页请求、响应里的本页条数与每行标识、实际加载脚本和页面行值',
    cases: [
      ['选定条件后查看第一页', '列表与总数来自同一筛选集合', '先分页再筛选'],
      [
        '准备符合、不符合、符合三条有序记录，每页一条，筛选后翻到第二页',
        '响应与页面都只有第三条原记录，筛选总数为 2，第二次请求仍符合原条件',
        '第二页丢条件或总数错误',
      ],
      ['清空条件，重新打开列表', '恢复原授权范围内的未筛选结果', '默认查询被改坏'],
    ],
  },
  {
    id: 'once',
    test: /不重复|仅一次|只[能可]?一次|幂等|重试|重投|重复提交|(?:重发|重新发).{0,20}(?:两遍|两次|重复)|idempoten|duplicate|retry|exactly once/i,
    terms: ['idempotency', 'retry', 'dedup', 'ledger', '重复', '幂等', '重试'],
    observation: '核对业务发生身份、消息和最终账本',
    question: '什么标记同一次业务发生，什么情况可以合法再发生一次？',
    cases: [
      ['正常完成一次业务操作', '产生一次预期效果', '漏记'],
      ['同一业务发生换消息编号后再次到达', '业务效果仍只有一次', '消息去重掩盖业务重复'],
      ['同一对象下一次合法操作', '新效果正常产生', '误合并两次合法行为'],
    ],
  },
  {
    id: 'sync',
    // A refresh or a request to restore the correct value says nothing
    // about concurrent edits by two clients.
    test: /同步|断网|断线|重连|离线|最终一致|跨端一致|多端一致|恢复(?:网络|联网|连接)|(?:网络|连接)恢复|(?:多端|两端|另一端|跨端).{0,15}(?:冲突|一致|更新|合并)|\b(?:offline|sync|reconnect(?:ion|ing|ed)?|synchroni[sz](?:e|ed|ation)|eventual consistency)\b/i,
    terms: ['sync', 'save', 'persist', 'queue', 'event', 'cache', '同步', '离线', '恢复'],
    observation: '比较本地状态、重连后的权威状态以及另一端读取',
    question: '允许多长时间收敛，离线期间两端都修改时采用什么规则？',
    cases: [
      ['保存后重新加载', '在约定时间内读到保存结果', '仅本机缓存成功'],
      ['断网提交后另一端修改，再恢复连接', '按确认的冲突策略收敛，未解决冲突可见', '静默覆盖数据'],
      ['期间另一用户保留无关对象', '无关对象不受重试影响', '错误覆盖无关内容'],
    ],
  },
  {
    id: 'record',
    test: /(?:展开|点开|打开|查看|切换|进入)[^。；\n]{0,25}(?:原始记录|订单详情|记录详情|对应记录|那条记录|对象详情)|(?:串到|跳错|打开了|显示了)[^。；\n]{0,14}(?:另一条|别次|上一条|错误的|别的)(?:[^。；\n]{0,16})(?:记录|对象|订单|详情|编号)|\b(?:open|expand|show)\b[^\n.]{0,35}\b(?:record|order details|wrong item)\b/i,
    terms: ['detail', 'record', 'selected', 'itemId', '详情', '记录', '编号'],
    observation: '对照所选对象、详情中的记录标识与类型，再切换到另一条记录核对',
    cases: [
      [
        '从实际入口选择一条已知记录，打开详情',
        '详情的标识和字段类型与选中的记录一致，内容来自该对象',
        '摘要正确却展示了另一条记录',
      ],
      [
        '准备摘要相同、标识不同的两条记录，依次打开并对照详情',
        '两次都显示各自对应的记录，不能只比对标题和提示文字',
        '同名对象串用或旧详情残留',
      ],
      [
        '查看另一条记录后返回，再次打开原记录',
        '原记录与相邻记录的对应关系仍然正确',
        '修正一条时影响其他对象',
      ],
    ],
  },
  {
    id: 'reopen',
    test: /刷新|持久化|重启后|重新打开后|重新进入后|\b(?:reload|refresh|persist(?:ence|ed)?|reopen)\b/i,
    terms: ['save', 'persist', 'load', 'refresh', '保存', '刷新'],
    observation: '比较当前页面和从同一入口重新打开后的实际结果',
    cases: [
      ['完成目标操作，再按要求重新打开', '重新打开时展示约定的结果', '只更新了当前界面'],
      [
        '关闭原页面，从相同入口重新进入并核对同一对象',
        '结果符合约定，能区分原始状态与实际变更',
        '误把临时状态当作已保存结果',
      ],
      ['对照未修改的其他对象或页面', '不应改变的结果保持原样', '其他对象的状态被覆盖'],
    ],
  },
  {
    id: 'artifact',
    test: /依赖|制品|消费者|共享包|加载|classpath|artifact|dependency|consumer|(?:^|\W)sdk\b/i,
    terms: ['artifact', 'dependencies', 'version', 'import', 'require', 'consumer', '依赖', '制品'],
    observation: '锁定构建摘要，核对消费进程实际加载位置和行为',
    cases: [
      [
        '消费者加载新构建并调用改变的接口',
        '实际加载的制品与选定版本一致，返回新行为',
        '只完成构建',
      ],
      [
        '保留旧缓存或交换加载先后次序',
        '能识别旧行为或错误加载，拒绝沿用新版本结论',
        '版本标签正确但加载了旧字节',
      ],
      ['执行未变化的已支持接口', '兼容旧调用方式', '破坏已有消费者'],
    ],
  },
  {
    id: 'booking',
    test: /预约|预订|抢位|分配座位|订会议室|预留名额|\bbook(?:ing|ings)?\s+(?:(?:a|the|an)\s+)?(?:meeting|conference|room|seat|time|desk|slot|appointment|class|equipment)\b|\b(?:bookings?|appointments?|reservations?)\b/i,
    terms: ['booking', 'appointment', 'slot', '预约', '预订'],
    observation: '比较两位用户看到的可用时段、提交结果和持久记录',
    cases: [
      [
        '选择空闲资源、日期和时段，提交一次，再刷新并重新打开',
        '显示服务端保存的真实状态与时段。只有确认后才能承诺可使用，可查回同一条记录',
        '仅界面成功或提前承诺',
      ],
      [
        '只剩一个可用名额时，两人同时申请部分重叠的时段。按约定处理完毕后重读两端与持久记录',
        '重叠时段不得同时确认给两人。按约定规则核对归属，未获位者能看到真实状态并选择其他可用时段，记录不得超订',
        '并发冲突',
      ],
      [
        '把前一时段的结束时间作为下一段的开始时间，尝试申请这个空档',
        '在半开区间且无需缓冲的约定下，相邻空档仍可申请',
        '边界错误',
      ],
    ],
  },
  {
    id: 'copy',
    test: /文案|说明|错别字|typo|wording|copy text|documentation/i,
    terms: ['locale', 'label', 'title', '文案', '说明'],
    observation: '检查精确差异和实际渲染位置',
    cases: [
      ['打开目标位置', '显示约定的新文字', '只修改了未使用的资源'],
      ['重新加载目标页面或重新生成文档', '实际消费入口仍显示新内容', '只改了临时产物'],
      ['查看相邻的同名文字', '范围外文字保持原样', '全局误替换'],
    ],
  },
];

function copyExamples(edit: NonNullable<ReturnType<typeof copyEdit>>): Pattern['cases'] {
  const { place, before, after, guards } = edit;
  return [
    [
      `从实际入口查看${place}，原文为「${before}」`,
      `该处准确显示「${after}」`,
      '只修改了未使用的资源',
    ],
    [`重新打开页面，再次查看${place}`, `仍显示「${after}」`, '只改了临时产物'],
    [
      '对照改动前后的页面和操作',
      guards.length ? guards.join('，') : `未要求改动的操作和其他位置的「${before}」保持不变`,
      '文字替换影响了其他位置或行为',
    ],
  ];
}

const fallback: Pattern = {
  id: 'behavior',
  test: /.*/,
  terms: [],
  observation: '记录操作前后的实际结果并由目标使用者核对',
  cases: [
    ['使用一条合法输入走完目标路径', '结果符合用户目标', '路径未真正完成'],
    ['在关键步骤提供边界输入或失败条件', '不会误报成功，保留可恢复状态', '只覆盖顺利路径'],
    ['按原流程使用相邻功能', '未要求的行为保持不变', '意外回归'],
  ],
};

const kinds: ScenarioKind[] = ['positive', 'counterexample', 'neighbor'];
// Recognize adjacent interface nouns. Time qualifiers need an actual control
// (发布前弹窗). A bare 确认 is a label only at a boundary or before a UI qualifier.
const controlName =
  /^(?:(?:之?[前后]|时)(?:的|显示|出现|弹出)?|的)?(?:按钮|按键|菜单|选项|控件|入口|图标|弹窗|弹框|对话框|模态框|提示框|(?:二次)?确认(?:框|页|弹窗|对话框|提示))/u;
const confirmationName =
  /^(?:二次)?确认(?=$|[\s\p{P}]|[与和或]|的(?:文案|样式|流程|交互)|流程|步骤|交互|功能|文案|样式|界面)/u;
const englishControlName =
  /^(?:button|menu|option|control|icon|confirmation|dialog(?:ue)?|modal|pop-?up|prompt)s?\b/iu;

const interfaceLabels = [controlName, confirmationName, englishControlName];

// A control name describes the product being edited. Mask only the mention,
// preserving any separate instruction such as “fix the Release button, then deploy”.
function withoutControlNames(text: string) {
  return text
    .replace(
      /(?:点击|点按|按下|单击|双击|选择|轻触|\b(?:click|press|tap|select)(?:\s+on)?(?:\s+the)?\s+)\s*["'“‘「『【]?(?:立即|确认)?(?:发布|部署|预览|release\b|deploy\b|preview\b)/giu,
      ' ',
    )
    .replace(
      /(?:发布|部署|预览|\b(?:release|deploy(?:ment)?|preview)\b)["'”’」』】]?[ \t-]*/giu,
      (mention: string, offset: number, input: string) => {
        const next = input.slice(offset + mention.length);
        return interfaceLabels.some((pattern) => pattern.test(next)) ? ' ' : mention;
      },
    );
}
export function inferIntent(
  goal: string,
  goalSource?: 'selection',
  limit?: ScopeLimit,
  result?: RequestedResult,
) {
  const edit = copyEdit(goal);
  const plain = instructions(edit?.behavior ?? goal);
  const behavior = edit?.behavior ?? goal;
  const transfer = fileIntent(behavior);
  const clauses = statements(behavior);
  const protect = clauses.filter(
    (v) =>
      readOnlyRequest(v) ||
      (transfer.matched && /别变|不变|\bunchanged\b/iu.test(v)) ||
      /保留|照旧|原样|不变|得能|别改|别碰|别连|限制|不改|不能|不得|只读|禁止|不要|不允许|不做|不包含|不实现|不支持|无需|不涉及|切勿|请勿|保持|preserve|\bkeep\b|\bleave\b|unchanged|untouched|read[- ]only|must not|do not|don['’]t|without/i.test(
        v,
      ),
  );
  if (edit) protect.push(...edit.guards);
  // Treat a negated capability as a restriction, even when it names a later delivery stage.
  const requested = withoutControlNames(behavior).replace(
    /(?:不要|不得|禁止|不允许|不做|不实现|不支持|不包含|不涉及|不需要|不能|无需|不用|切勿|请勿|不可|\b(?:must not|do not|don['’]t|without|never|no)\b)[^，。,；;！？!?\n.]*/gi,
    '',
  );
  // A summary filled from a document is a description, not a request to
  // change the delivery stage. The requester can still choose a stage in review.
  const locateFile =
    transfer.matched &&
    (/只读(?:找|查|定位|核对)/u.test(behavior) ||
      (/排查|定位|查一下|查下|找一下|找出|\b(?:locate|trace)\b/iu.test(behavior) &&
        !/修复|改好|解决|实现|修改|\b(?:fix|implement|change)\b/iu.test(requested)));
  const asksForCause =
    /(?:怎么回事|哪里出了问题|出在哪[里儿]|什么原因|\b(?:can|could|would) you (?:please )?(?:look into|trace|inspect|investigate|diagnose|check (?:why|whether))\b)/iu.test(
      behavior,
    ) &&
    !/修复|改好|解决|实现|修改|改成|改为|\b(?:fix|implement|change|edit|update|release|deploy)\b/iu.test(
      requested,
    );
  const scope = scopeFor({ detail: goal, limit, result });
  const finish =
    scope.outcome === 'explanation'
      ? 'diagnosis'
      : scope.outcome === 'patch'
        ? 'change'
        : goalSource === 'selection'
          ? 'change'
          : locateFile ||
              asksForCause ||
              (/调查|分析原因|为什么|诊断|investigat|diagnos|why\b/i.test(plain) &&
                !/(?:然后|并|后|再|同时|再来)(?:请)?(?:修复|修好|解决|修改)|\b(?:then|and|also)\s+(?:please )?(?:fix|repair|patch|implement|resolve)\b/iu.test(
                  plain,
                ))
            ? 'diagnosis'
            : /预览|体验|preview|demo/i.test(requested)
              ? 'preview'
              : /发布|部署|release|deploy/i.test(requested)
                ? 'release'
                : 'change';
  const planScope =
    finish === 'diagnosis' && scope.outcome !== 'explanation'
      ? scopeFor({ detail: goal, finish, limit, result })
      : scope;
  if (goalSource && planScope.outcome === 'explanation') planScope.run = 'none';
  const trial = planScope.outcome === 'delivery' ? proposalFor(goal) : undefined;
  const sync = patterns.find((p) => p.id === 'sync')!.test;
  // A constraint on how to inspect the code does not ask for offline reconciliation.
  // Keep actual product symptoms (including failed synchronization) in scope.
  const syncRequest = instructions(requested)
    .replace(
      /(?:断网|离线)(?:查|排查|查看|分析|阅读|诊断|静态检查|跑(?:本地)?(?:测试|单测))|\b(?:investigate|inspect|diagnose|run (?:local )?tests|read (?:the )?source) offline\b/giu,
      '',
    )
    .replace(/(?:不通|隔离|没联网|无法联网)[，, ]*(?:没法|无法|不能)同步(?=[，,。；;\n]|$)/gu, '');
  const needsSync = sync.test(syncRequest) && (!transfer.matched || sync.test(transfer.other));
  const selected = patterns.filter(
    (p) =>
      (p.id === 'copy' && edit) ||
      (p.test.test(behavior) &&
        (p.id !== 'once' || p.test.test(transfer.other)) &&
        (p.id !== 'sync' || needsSync) &&
        (p.id !== 'reopen' || (!needsSync && p.test.test(requested))) &&
        (p.id !== 'booking' || trial === 'allocation')),
  );
  if (transfer.matched) selected.unshift(fileOutput);
  const outcome =
    !edit && !trial && !goalSource && finish === 'change' && selected.every((p) => p.id === 'copy')
      ? labelOutcome(goal)
      : undefined;
  if (outcome && !selected.length) selected.push(patterns.find((p) => p.id === 'copy')!);
  const guard = outcome?.guard;
  if (guard && !protect.some((r) => r.includes(guard))) protect.push(guard);
  const active = selected.length ? selected : [fallback];
  const cases: SuggestedCase[] = active.flatMap((p) =>
    (outcome?.cases ?? (edit && p.id === 'copy' ? copyExamples(edit) : p.cases)).map(
      ([when, expect, risk], i) => ({
        id: p.id + '-' + kinds[i],
        kind: kinds[i]!,
        when,
        expect,
        risk,
        observe: p.observation,
        source: 'goal',
        signal:
          p === fallback
            ? 'general'
            : edit && p.id === 'copy'
              ? edit.before
              : (outcome?.signal ?? behavior.match(p.test)![0]),
        cost: p.id === 'copy' ? 'low' : p.id === 'sync' ? 'high' : 'medium',
        state: 'proposed',
      }),
    ),
  );
  const questions = active.flatMap((p) => (p.question ? [p.question] : []));
  if (
    transfer.matched &&
    /原数据变化|数据(?:有|发生)?变(?:化|更)|新增记录|(?:data|rows?|records?) (?:has |have )?chang|new rows?/iu.test(
      behavior,
    )
  )
    questions.push('重试期间源数据有变化时，沿用原批次还是按最新数据重新生成文件？');
  const booking = active.find((p) => p.id === 'booking');
  if (booking && finish !== 'diagnosis') {
    const mobile = /手机|移动端|窄屏|mobile|phone/i.test(behavior);
    const create = cases.find((c) => c.id === 'booking-positive')!;
    if (mobile) create.when = '在手机窄屏上，' + create.when;
    if (/会议室|meeting room|conference room/i.test(behavior))
      create.when = create.when.replace('空闲资源', '清单中的空闲会议室');
    const cancel = requested.match(/取消|撤销|退订|\bcancel(?:s|lation|ling|ing)?\b/i);
    if (cancel) {
      cases.push(
        {
          id: 'booking-cancel',
          kind: 'positive',
          when:
            (mobile ? '在手机上，' : '') + '从本人已确认的预约中取消一项，刷新并重新申请释放的空档',
          expect: '取消只影响所选预约，刷新后仍为已取消，空档可再次申请，新申请按约定规则处理',
          risk: '仅在页面隐藏，原时段仍被占用',
          source: 'goal',
          signal: cancel[0],
          cost: 'medium',
          state: 'proposed',
          observe: '核对本人记录、其他人的可用时段和重启后状态',
        },
        {
          id: 'booking-other',
          kind: 'neighbor',
          when: '另一位无代办权限的用户从页面和直接请求分别尝试取消原预约',
          expect: '不能取消，原预约和占用均保持不变',
          risk: '跨用户误取消',
          source: 'goal',
          signal: cancel[0],
          cost: 'medium',
          state: 'proposed',
          observe: '按不同身份重新读取预约与占用',
        },
        {
          id: 'booking-reply',
          kind: 'counterexample',
          when: '取消已提交但响应丢失，刷新后恢复连接，查看并重试原操作',
          expect: '未核实时明确显示待核对，保留原操作。查明已生效时仅释放一次，不影响之后的新预约',
          risk: '重复释放或误报取消',
          source: 'goal',
          signal: cancel[0],
          cost: 'high',
          state: 'proposed',
          observe: '核对原记录和占用状态，保留响应丢失时的页面提示',
        },
      );
      if (!/代取消|代为取消|仅本人|只能本人|only.*owner|on behalf/i.test(behavior))
        questions.push('除本人外，是否允许指定角色代为取消？');
    }
    if (!/仅限|只允许|公开|访客|外部|internal only|public|visitors/i.test(behavior))
      questions.push('只限组织内成员使用，还是也允许外部访客？');
  }
  const clarify = !goalSource && !limit && !result && scopeQuestion(goal);
  if (clarify) questions.unshift(clarify);
  if (!goal.trim()) questions.push('要解决哪个用户在哪一步遇到的什么问题？');
  if (finish === 'release') questions.push('由谁在目标平台授权发布，怎样观测和撤回？');
  const actor = behavior.match(/(?:作为|面向|as an?\s+)([^，。,.\n]{1,40})/i)?.[1] ?? null;
  return {
    intent: {
      goal,
      finish,
      scope: planScope,
      actor,
      protect,
      // Keep every review hint visible, even when a sentence cannot stand
      // alone as a constraint or exceeds the editable field's size limit.
      restrictions: suggestedRestrictions({ detail: goal, finish, limit, result }, protect),
      questions,
      authority: 'read-only' as const,
      adopted: false,
    },
    cases,
    terms: [...(edit ? [edit.before.toLowerCase()] : []), ...active.flatMap((p) => p.terms)],
    observations: active.map((p) => p.observation),
  };
}
