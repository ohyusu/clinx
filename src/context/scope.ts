// Only a whole instruction may veto execution by naming a generic action.
// "Do not run the export twice" and "不要改页脚" are product constraints.
function limitsWork(clause: string) {
  const zh = clause
    .replace(/\s+/gu, '')
    .replace(
      /^(?:但(?:是)?|不过)?(?:请|麻烦|劳驾)?(?:能否|能不能|能|可以)?(?:先)?(?:帮我|帮忙)?(?:目前|这次|本次)?(?:先|暂时|暂)?/u,
      '',
    );
  // Limit the requested action, not the behavior of a read-only UI or role.
  if (
    /^(?:只读|(?:只|仅)(?:需要|需)?(?:先)?(?:帮忙|帮我)?(?:先)?(?:做)?(?:只读)?)(?:排查|定位|核对|查明|查找|查(?:一下|下|看|原因|问题|哪里|哪儿|清楚|清|$)|看看|看一下|看下|找(?:一下|下|出)|分析|审查|调查|检查|诊断)/u.test(
      zh,
    ) ||
    /^(?:只读|仅只读)(?:就好|即可|就行|吧)?$/u.test(zh)
  )
    return true;
  // A tentative request for an explanation by itself gives no change authority.
  if (
    /^(?:看看|看一下|看下|排查一下|查一下|查下|找一下|找找)(?:.*(?:原因|怎么回事|哪[里儿]|哪一步|什么问题|出了什么|为何)|$)/u.test(
      zh,
    ) &&
    !/修复|改好|修改|解决|实现|发布|部署|改成|改为/u.test(zh)
  )
    return true;
  if (
    /^(?:只|仅)(?:需|需要)?(?:给|给出|提供|写|输出)(?:我)?(?:一份|个|一个)?(?:方案|计划|建议|分析|思路)$/u.test(
      zh,
    )
  )
    return true;
  const stop = /^(?:不要|别|勿|请勿|不允许|不得|禁止|无需|不用|不必|不可|不)(?:再|去|进行)?/u.exec(
    zh,
  );
  if (stop) {
    const action = zh.slice(stop[0].length).replace(/\s+/gu, '');
    if (
      /^(?:执行|运行|跑|启动)(?:(?:任何|任何的|这些|这个|该)?(?:本地|项目|终端|shell)?(?:程序|命令|指令|脚本|代码|工具|构建|测试|操作))?$/iu.test(
        action,
      )
    )
      return true;
    if (
      /^(?:写入|写|更改|变更|修改|改动|改|编辑|动)(?:(?:任何|本地|这个|当前|源|项目|已有|仓库内的)*(?:代码|工程|仓库|文件|项目))?$/u.test(
        action,
      )
    )
      return true;
  }
  const en = clause
    .replace(/\s+/gu, ' ')
    .replace(/^(?:(?:but|and) )?(?:(?:can|could|would) you )?(?:please )?/iu, '')
    .replace(/ (?:please|for now|yet)$/iu, '');
  if (
    /^(?:read[- ]only|(?:inspect|review|investigate|diagnose|analyse|analyze|audit|inspection|investigation) only)$/iu.test(
      en,
    ) ||
    /^(?:just|only) (?:inspect|review|investigate|diagnose|analyse|analyze|audit|trace|look (?:at|into))\b/iu.test(
      en,
    ) ||
    /\b(?:without (?:changing|editing|modifying|touching) (?:anything|(?:any |the )?(?:code|files))|without making (?:any )?(?:code )?changes|no (?:code changes|edits)(?: (?:needed|allowed))?)$/iu.test(
      en,
    )
  )
    return true;
  if (
    /^(?:plan only|only (?:give|provide|write) (?:a |the )?plan|no (?:code changes|edits|commands|execution))$/iu.test(
      en,
    )
  )
    return true;
  const deny = /^(?:do not|don['’]t|never)\s+/iu.exec(en);
  if (!deny) return false;
  const action = en.slice(deny[0].length).replace(/\s+(?:yet|for now|at this point)$/iu, '');
  return /^(?:(?:execute|run|launch)(?: (?:any |the |a )?(?:(?:shell |terminal |local )?(?:commands?|scripts?)|code|tools?|programs?|tests?|anything))?|(?:touch|write|edit|change|modify)(?: (?:any |the )?(?:files?|code|repository|project|anything))?|make (?:any )?changes)$/iu.test(
    action,
  );
}

function limitsInstruction(instructions: string) {
  if (
    /(?:^|[。！？，,；;\n])\s*(?:请)?(?:仅|只)?(?:做)?(?:只读(?:查看|检查|分析|核对|调查|审查|审阅|研究|[，,。；;\s]|$)|(?:仅|只)(?:分析|调查|查看|研究|检查|审阅))|(?:不要|请勿|不允许|不得|禁止|无需)(?:进行)?(?:写入(?:工程|项目|代码|文件|仓库)?(?=[，,。；;\s]|$)|(?:更改|变更|修改|改动|改|编辑)(?:任何|本地|这个|当前|源|项目|已有|仓库内的)*(?:代码|工程|仓库|文件|项目)(?!的?(?:行为|功能|顺序|格式|样式|逻辑|内容以外)))|\b(?:read[- ]only (?:review|investigation|analysis|audit|inspection)|do not (?:edit|change|modify) (?:any |the )?(?:files|code|repository|project)(?!\s+(?:behaviou?r|style|format|logic|order|structure)\b))\b/iu.test(
      instructions,
    )
  )
    return true;
  return instructions
    .split(/[。！？，,；;：:.!?\n]|\b(?:and|but)\s+(?=(?:please )?(?:do not|don['’]t|never)\b)/iu)
    .some((part) => limitsWork(part.trim()));
}

function asksToReproduce(plain: string) {
  if (
    /(?:只读|静态(?:检查|分析|调查)|(?:不要|别|不得|不许|禁止|无需|请勿|不用|不允许|不)(?:再|实际|尝试|自行)?(?:执行|运行|跑|启动|复现)|\b(?:read[ -]?only|static (?:inspection|analysis)|(?:no|without|never|do not|don['’]t)\s+(?:(?:any|actually)\s+)?(?:commands?|execution|runn?ing|run|execut\w*|launch\w*|reproduc\w*))\b)/iu.test(
      plain,
    )
  )
    return false;
  return /(?:^|[。！？；，,、：\s])(?:请|先|可以|帮我|麻烦|允许|授权|仅|只|在(?:本机|本地|隔离环境)(?:中|里|下)?)*(?:复现(?!步骤|方式|记录|现象|条件|说明|过程|报告)|重放|跑一下|运行(?:测试|用例|现有|这个|本地|一遍|一下))|(?:^|[.!?,;]\s*|\band\s+)(?:(?:please|can you|could you|you may|go ahead and)\s+)*(?:reproduce (?:the |this |it|in |on )|run (?:the |our |these |a )?(?:tests?|reproduction|checks?|suite))\b/iu.test(
    plain,
  );
}
// These are ceilings for a proposed plan. They never authorize a command or
// attest to a file change. Keep the three dimensions separate at every port.
export type WorkScope =
  | { outcome: 'explanation'; edit: 'none'; run: 'none' | 'local-tests' | 'reproduce' }
  | { outcome: 'patch'; edit: 'proposal' | 'workspace'; run: 'none'; explain?: true | undefined }
  | { outcome: 'delivery'; edit: 'workspace'; run: 'verify' };

export const limits = ['read', 'tests', 'patch-text', 'patch'] as const;
export type ScopeLimit = (typeof limits)[number];
// A requested written result can require more content, never more authority.
export const requestedResults = ['explanation', 'patch', 'both'] as const;
export type RequestedResult = (typeof requestedResults)[number];
type ScopeInput = {
  result?: RequestedResult | undefined;
  detail: string;
  limit?: ScopeLimit | undefined;
  title?: string;
  restrictions?: readonly string[];
  finish?: string;
};

// Quoted labels, filenames, command examples and reported speech must not
// contribute verbs to the user's instructions. Keep a nonempty placeholder
// so that "do not run «Export»" never becomes a blanket veto.
const literal =
  /\x60{3}[\s\S]*?\x60{3}|~{3}[\s\S]*?~{3}|「[^」\n]*」|『[^』\n]*』|“[^”\n]*”|‘[^’\n]*’|"(?:\\[^\n]|[^"\\\n])*"|\x60[^\x60\n]*\x60|(?<![\p{L}\p{N}])'[^'\n]*'(?![\p{L}\p{N}])/gu;
export function instructions(text: string) {
  return text.replace(literal, '#');
}

// Split only outside literals, keeping the user's actual text in the draft.
export function statements(text: string) {
  const masked = text.replace(literal, (v) => '#'.repeat(v.length));
  return [...masked.matchAll(/[^。；;！？!?\n]+/gu)].flatMap((match) => {
    const source = text.slice(match.index, match.index + match[0].length);
    let pos = 0;
    return match[0]
      .split(/\.(?=\s|$)/u)
      .map((part) => {
        const value = source.slice(pos, pos + part.length).trim();
        pos += part.length + 1;
        return value;
      })
      .filter(Boolean);
  });
}
const clauses = /[，,、。?!！？；;：:\n]|\.(?=\s|$)|\bbut\s+/iu;
const noRun =
  /(?:不要|不准|不许|不必|不允许|不能|不得|别|先不|暂不|不用|无需|请勿|禁止|避免|不需要)(?:你|再|实际|尝试|自己|自行|去|帮我|先|直接|进行|任何)*(?:执行|运行|跑|启动|复现|构建|安装|测试|单测)(?:任何|全部|本机|本地|现有|已有|现成|仓库|已经有|项目|工程|相关|所有|自动化|单元|这个|这些|一个|一条|一下|一遍|一次|的|和|或|与|及|脚本|应用|程序|服务|代码|操作|指令|命令|测试|用例|单测|构建|依赖|起来|它|验证|shell|npm|CI|均|都|了|哈|吧)*$|(?:测试|单测|命令|脚本)(?:我自己|我来|由我|先别|不要|暂时不|先不)(?:跑|测|执行|运行|验证)?$|(?:只看|仅看|只读|仅读|只通过|仅通过)(?:源|现有|仓库里?的?)?代码|(?:只做|只用|仅限|仅做|只允许)?静态(?:分析|阅读|查看|检查|排查|调查|审查)/iu;
const rejectRun =
  /\b(?:(?:do not|don['’]t|never|without|no|skip|avoid|please don't)\s+(?:actually |any |the |ever )?(?:(?:shell |local |terminal |test )?(?:commands?|executions?|testing|builds?|running|tests?)|(?:run|execute|start|launch|install|build|reproduce)(?=$|\s+(?:(?:any|a|the|our|all|local|project|existing|unit|shell|test|integration|terminal|build|automated)\s+)*(?:tests?|suites?|commands?|code|scripts?|checks?|programs?|anything|tools?|app|application|build|server|dependencies|it|services?|this|project|yet|for now)\b))|(?:source|static (?:analysis|inspection|review)) only|(?:i['’]ll|i will|let me) (?:run|test|verify))\b/iu;
const noWrite =
  /(?:不(?:要|准|许|必|允许|能|得|用|需要)?|先不|暂不|别|请勿|禁止|无需|避免)(?:你|去|直接|实际|再|继续|自行|对|做|在|往|做出)*(?:改动|修改|写入|动|碰|改|编辑|变更|写|应用)(?:任何|项目|工程|工作区|工作树|本地|仓库|当前|磁盘|已有|这个|实际|源码|代码|文件|内容|补丁|里|的|中|东西|了|吧|到|上|diff)*$|(?:代码|文件|仓库|源码|工作区)(?:先|暂时)?(?:保持原样|不要动|别动|不能动|不动|不改|不落盘)|(?:不|不要|别|无需)落盘|\b(?:leave|keep) (?:the |my |all )?(?:(?:source|project|working) )?(?:code|files?|repo(?:sitory)?|source|working tree|workspace|project) (?:alone|as (?:it is|is|they are)|untouched|unchanged|intact|as[- ]is)\b|\b(?:no (?:file |code |workspace )?(?:changes|edits|writes|modifications)|(?:don['’]t|do not|never|without) (?:actually )?(?:apply(?:ing)?|write|writ(?:ing|e) to|touch(?:ing)?|edit(?:ing)?|modify(?:ing)?|chang(?:ing|e))(?=$|\s+(?:any |the |my |this |these )?(?:checkout|mirror|files?|code|repo(?:sitory)?|disk|working tree|sources?|workspace|project|patch|it|anything)\b(?! (?:behavio[u]?r|structure|format|style|logic|else))))/iu;
const onlyCause =
  /(?:仅|只)(?:需|需要|想|要|想要|想让你|让你)?(?:知道|听|看(?:看)?|解释|说明|告诉我|了解|找|查|帮我)(?:下|一下|清楚|出)?(?:问题的?|具体的?)?(?:原因|根因|为什[么麼]|哪里|怎么回事)|(?:查完|查清楚|找到后)?(?:跟我说|告诉我|解释|说明)(?:一下)?(?:原因|为什么|怎么回事|哪一步|问题出在)|(?:别|不用|不要|无需|不需要|暂不|先不)(?:你|帮我)?(?:修复?|解决|打补丁|做改动)(?:了|它|这个问题)?$|(?:仅|只)(?:让你|需|需要)?(?:读|看|阅读)(?:现有|源)?(?:代码|文件|源码)|\b(?:no (?:fix|patch)(?:es)?(?: (?:needed|required|please))?|(?:don['’]t|do not|without) (?:fix(?:ing)?|patch(?:ing)?)(?: anything| it| this)?|(?:only|just) (?:explain|identify|understand|tell me|find out|point (?:me )?to)|(?:explain|tell me) (?:why|how|the (?:root )?cause))\b/iu;
const patchWords =
  /(?:给(?:一份|一个)?(?:补丁|diff\b)|贴(?:一个|一份|出)?(?:补丁|diff\b))|(?:只给|给我|给出|提供|只要|交付|交回|准备|生成|发我|返回|输出|附上|贴出|粘贴|写|做|出|一份|一段|一个|看|展示).{0,12}(?:补丁|差异(?:文件|内容|文本)?|diff\b)|(?:补丁|差异文件|diff\b)\s*(?:请|直接|只|仅|就|给我|再){0,3}(?:发给我|给我|交给我|就好|就行|即可|发我|文本|让我|内容|贴|粘贴|看)|\b(?:patch (?!(?:is|was|has|failed|looks|notes)\b)|(?:provide|make|prepare|write|propose|give|show|need|return|send|create|generate|want|produce|draft|output|supply|include|post|paste)\b.{0,40}?\b(?:diff|patch)\b|(?:diff|patch) only\b|(?:a|the|this) (?:unified )?(?:diff|patch)\b)/iu;
const diffOnly =
  /(?:仅|只)(?:在|返回|输出|要|给|给我|需|需要|展示|贴出|提供|发|交付|生成|写出){0,5}(?:一份|一个)?(?:文本|补丁|diff\b|差异)|(?:补丁|diff|差异)(?:文本|贴在|放在回复|写在回复)|\b(?:text[- ]only|in (?:the )?(?:chat|reply|response)|(?:diff|patch) only|only (?:show|give|provide|return|output|send|produce)\b.*(?:patch|diff))\b/iu;
const walkThrough =
  /\b(?:walk me through|help me understand|read (?:the )?(?:implementation|code|source) only|no need to (?:fix|repair|change|implement)|(?:show|tell) me (?:why|where|how)|what (?:controls|determines|causes)|where (?:does|is) .{0,100}(?:come from|defined|set))\b|(?:今天|本轮|这轮|这次)?只(?:需要?|要|想听)(?:一个)?(?:结论|说法|解释|原因|根因)/iu;
const inspectOnly =
  /\b(?:read|inspect|review) (?:the )?(?:implementation|code|source|files) only\b/iu;
const optionToTest =
  /\b(?:running|using|executing) (?:the |our )?(?:current |existing |local |unit )+(?:tests?|test suite)(?: locally)? (?:is (?:fine|ok(?:ay)?|allowed)|would help)\b/iu;
const uncertain =
  /\b(?:take a look|look into (?:this|it)|have a look|not sure (?:if|whether)|unsure whether)\b|(?:能否|可以|帮忙|请|帮我)(?:先)?看(?:一下|看|下)(?:吗|吧|这个问题|怎么回事)?(?=[？?。！!]|$)/iu;
export function scopeQuestion(text: string) {
  const user = instructions(text);
  if (
    uncertain.test(user) &&
    !changeAsk.test(user) &&
    !patchWords.test(user) &&
    !limitsInstruction(user)
  )
    return '先按只读调查处理。需要交回原因、补丁文本，还是修改并验证？';
  return undefined;
}

const changeAsk =
  /(?:修复|修正|修好|修掉|修一下|改下|改好|(?:在|对)(?:这份|当前|本地|这个|本)?(?:工作区|工程|仓库|项目)(?:内|里|中)?(?:直接)?改(?:$|动|代码|文件)|改为|改成|换成|更新|添加|调整|修改|实现|解决|改一下|改掉|更正|修一修|纠正|纠错|替换|新增|补上)|\b(?:fix|repair|replace|implement|change|update|rename|correct|adjust|add|edit|modify|remove)\b/iu;

// A cancellation marker must occupy a whole clause outside a quotation.
// It can discard a previous request to act. It cannot give permission to
// ignore a prohibition on writing or running something.
const cancelPrevious =
  /^(?:(?:please )?(?:scratch that|forget (?:that|my last request|the previous request)|disregard (?:that|my last request|the previous request)|i take that back)|(?:请)?(?:撤回|收回|取消)(?:刚才|前面|上面|刚刚|我)?(?:这个|那个|那句|那条|上一个|上条|前一个|之前|上面)?(?:的)?(?:要求|请求|指令|说法|话)|(?:前面|刚才|上面|上一个|上一条)(?:那句|说的|的)?(?:话|要求|请求|指令)?作废)$/iu;
function currentRequest(plain: string) {
  const parts = plain.split(clauses);
  let last = parts.length - 1;
  while (last >= 0 && !cancelPrevious.test(parts[last]!.trim())) last--;
  return {
    previous: parts.slice(0, Math.max(0, last)),
    current: parts
      .slice(last + 1)
      .map((s) => s.trim())
      .filter(Boolean),
    cancelled: last !== -1,
  };
}

// Keep the requested content separate from the place the user wants it.
// A read-only checkout or "text in this chat" still permits an explanation
// alongside a diff. An explicit "no patch" survives even if edits are allowed.
const withoutPatch =
  /(?:不要|别|不许|不用|不需要|无需|不必|禁止|不准|不允许|不想要)(?:再|给我|给出|给|发我|发|生成|附上|附|写|提供|输出|提交|返回|交付|贴出|贴|准备|制作|任何|一份|一个|统一|代码|的){0,6}(?:补丁|差异文本|diff\b)(?!的|文件名|格式)|\b(?:(?:an? )?(?:patch|diff) (?:is )?(?:unnecessary|not (?:needed|required|wanted))|(?:not|without) (?:a |any )?(?:patch(?:es)?|diffs?)|no (?:code )?(?:patch(?:es)?|diffs?)|(?:do not|don['’]t|never|without|no need to) (?:give|send|show|provide|include|produce|return|prepare|suggest|write|generate|attach|post|paste)(?: me)? (?:a |any |the |your )?(?:unified )?(?:patch(?:es)?|diffs?))\b(?! (?:viewer|format|file|notes?|button|label|field)\b)/iu;
const explanationOnly =
  /(?:只|仅)(?:需要|需|要|想|用|做|做个|想要|想知道|想了解|想听听|想听|给我|给出|给|帮我|告诉我|说明|查明|查清|查清楚|查|听|解释一下|解释){0,5}(?:一个|一份|一下)?(?:调查|排查|诊断|分析原因|查原因|解释|说明原因|原因|结论|根因|为什么|说法)(?!按钮|文案|字段)|\b(?:(?:explanation|investigation|diagnosis|analysis|root cause|explain (?:the |this )?(?:cause|issue|problem)) only|(?:only|just) (?:need |want |provide |give me |send me )?(?:(?:an?|the) )?(?:explanation|diagnosis|root cause)|(?:only|just) (?:explain|investigate|diagnose|tell me why|identify the cause))\b/iu;
const withoutExplanation =
  /(?:不需要|无需|不要|别|不必|不用|禁止)(?:你|再|另行|附加|额外|提供|返回|附上|给出|任何)*(?:解释|说明原因|分析原因|给出原因)(?!按钮|字段|文案)|\b(?:no (?:explanations?|commentary|rationale)|(?:do not|don['’]t|never|no need to) (?:explain|include (?:an |any )?explanations?)|without (?:explaining|(?:an |any )?explanations?))\b/iu;
const patchOnly =
  /^(?:(?:本次|这次|先|请|麻烦|我|就|你)*(?:只|仅)(?:需要|需|要|想要|给我|给|给出|交回|提供|贴出|返回|输出|发我|发|附|交付){0,5}(?:一个|一份)?(?:统一)?(?:补丁|diff)|(?:please )?(?:(?:the |a )?(?:unified )?(?:patch|diff) only|(?:i )?(?:only|just) (?:(?:want|need|give|send|show|return|provide|post|paste|output)(?: me)? )?(?:a |the )?(?:unified )?(?:patch|diff)))$/iu;
const textDestination =
  /(?:贴|写|放|回|发|留|粘贴|复制)(?:出|在|到|进|给|至|回)?(?:当前|此处|这个|这次|我的|这条|本次|你的|本条|本页)?(?:聊天|会话|对话|回复|答复|回答|评审|评论|这里|这儿)|(?:在|通过|用)(?:这条|当前|本次)?(?:聊天|会话|对话|回复|答复|回答|评论)(?:里|内|中)?(?:提供|给出|贴出|写出|返回|展示|发|给我|给|贴)|\b(?:in|into|as|via) (?:your |my |the |this |a )?(?:chat|conversation|reply|message|response|comment|text)\b|\b(?:paste|post) (?:me )?(?:a |the )?(?:unified )?(?:diff|patch)\b/iu;
const lockedCheckout =
  /(?:文件|代码|工程|仓库|工作区)(?:里的内容|里|内|的内容)?(?:一个字|一个字符|一个|一行|一字|一处)?(?:也|都)?(?:不许|不能|不准|别|禁止|不得|不要)(?:动|改动|改|编辑|修改|写入)(?:了|吧)?$|\b(?:keep|leave) (?:this |the |my )?(?:checkout|working copy|mirror) (?:untouched|unchanged|alone|as is|intact|read[- ]only)\b|\b(?:repo(?:sitory)?|checkout|workspace|files?|source|working (?:tree|copy)|mirror) (?:(?:must|should|has to|needs to) )?(?:stay|remain|be|is|are) (?:untouched|unchanged|intact|read[- ]only)\b|\b(?:this is|it['’]s|we have|working (?:in|on)) (?:a |the )?read[- ]only (?:checkout|mirror|working copy|repository|workspace)\b/iu;

function testRequest(plain: string) {
  return (
    optionToTest.test(plain) ||
    /(?:本地|本机|现有|已有|自带)(?:的)?(?:单元测试|单测|测试)(?:都|也|是|你)?(?:可以|允许|可|能)(?:执行|使用|运行|跑)|\b(?:local |existing |unit )+(?:tests?|test suite) (?:may|can) be (?:run|used)\b/iu.test(
      plain,
    ) ||
    /(?:允许|可以|请|能|仅|仅限|在|用|跑|执行|通过|帮我|只|只限|直接|运行)(?:你|用|在|本地|本机|仓库|项目|工程|里|中|现成|一下|现有|已有|已提交|已存在|已经有|自带|单元|运行|执行|那组|的|跑|一次|下|一遍){0,12}(?:测试|单测)/u.test(
      // A location such as 在测试环境里 describes where the user acts.
      // Leave any separate request to run tests in the same clause intact.
      plain
        .replace(/\s+/gu, '')
        .replace(
          /在(?:本机|本地|指定|现有|已有)?测试(?=环境|目录|站点|设备|平台|页面|数据库|账号|分支)/gu,
          '在样例',
        ),
    ) ||
    /\b(?:(?:can you|could you|would you|you may|feel free to|welcome to|please|allowed to|and|only|may) |^)(?:run|use|rerun|execute) (?:only |just )?(?:the |these |our |local |existing |current |unit |a |provided |checked[- ]in )*(?:tests?|suite|specs?)\b|\b(?:use|using|with|through|via) (?:the |our |existing |local |provided |unit |checked[- ]in )+(?:tests?|suite)\b/iu.test(
      plain,
    )
  );
}

// A list joined by "or" can contain different restrictions. Exempt it only
// if every item forbids a setup action and nothing else.
function limitedSetup(part: string) {
  const lead = /^(?:please )?(?:do not|don['’]t|never) /iu;
  if (!lead.test(part)) return false;
  return part
    .split(/\s+(?:or|and)\s+/iu)
    .every((v) =>
      /^(?:install (?:any |new )?(?:dependencies|packages|anything)|(?:start|launch|connect to|contact|use) (?:any |the |a |external |remote |local )*(?:servers?|services?|network|internet)|download (?:any |new )?(?:dependencies|packages|anything))$/iu.test(
        v.replace(lead, ''),
      ),
    );
}

// Distinguish a generic veto from an instruction about one product action.
// A prohibition remains binding across a change of mind about the output.
function executionVeto(part: string) {
  return (
    /\b(?:skip|avoid|no|without|refrain from|do not|don['’]t|never|hold off on|abstain from)\s+(?:(?:actually|ever|even|any|all|shell|terminal|local|project|build|test|from)\s+)*(?:(?:executing|running|launching|starting|invoking|issuing|using|invoke|use|issue)\s+(?:(?:any|all|the|a|single|shell|terminal|project|local|test|build|automated|external)\s+)*(?:commands?|scripts?|anything|processes|programs?|tools?|tests?|checks?|builds?|code)|command execution)\b|\b(?:commands?|tests?|scripts?|programs?) (?:must|should|may|can) (?:not|never) be (?:run|executed|started)\b/iu.test(
      part,
    ) ||
    /(?:命令|指令|脚本|程序|测试|单测)(?:暂时|这次|一条|一个|全部|全都|都|也|一律|先|均|一概|任何|统统){0,6}(?:不要|禁止|不能|别|不得|不准|不许|不必|不)(?:执行|跑|运行|启动)(?:了|哈|吧)?$|(?:别|禁止|不要|不许|不准|不必|请勿)(?:在这里|再|去|替我|自行|擅自)?(?:启动|调用|运行|执行|跑)(?:任何|全部|所有|哪怕|一条|一个|本地|终端|的|里的|一行|相关|独立|构建|验证|测试){0,6}(?:命令|指令|脚本|程序|工具)(?:了|吧|哈|$)/u.test(
      part,
    )
  );
}

// An allowed local test may still forbid every setup step. Only exempt
// whole clauses naming setup, never a clause containing a broader veto.
function setupRestriction(part: string) {
  return (
    limitedSetup(part) ||
    /^(?:也|请)?(?:不要|别|禁止|不许|不能|不允许|不得|请勿)(?:安装(?:新的?|任何)?(?:依赖|包|东西)|启动(?:任何|本地)?服务)$/u.test(
      part,
    )
  );
}

export const scopeRule = 'scope-v2';

// "No X or Y" denies both operations. The order of the two objects must
// not turn a response into permission to write files or run the project.
function deniedObjects(part: string) {
  const list = part.match(/\b(?:no|without|avoid|skip|never|do not|don['’]t)\s+(.+)/iu)?.[1] ?? '';
  const values = list
    .split(/\s+(?:and|or|nor)\s+/iu)
    .map((v) =>
      v
        .replace(
          /^(?:any |the |actually |making |performing |executing |running |file system )+/iu,
          '',
        )
        .trim(),
    );
  return {
    write: values.some((v) =>
      /^(?:(?:file|code|workspace|repo|disk|source) )?(?:changes?|edits?|modifications?|writes?)(?: (?:to|in|on) (?:the |any |this |our |local |my |source )*(?:files?|code|project|repo(?:sitory)?|checkout|disk|working tree|workspace))?(?: here| please| at all)?$/iu.test(
        v,
      ),
    ),
    run: values.some((v) =>
      /^(?:(?:shell|terminal|local|project) )?(?:commands?|execution|testing|running|tests?|scripts?|builds?)(?: here| please| at all)?$/iu.test(
        v,
      ),
    ),
  };
}
function destination(part: string) {
  const inReply =
    textDestination.test(part) ||
    /(?:回复|答复|对话|聊天|消息|回信|评论)(?:里|中|内|给我|即可)|\b(?:i (?:can|will)|i['’]ll|let me) (?:apply|paste|copy|use) (?:it|myself|the (?:patch|diff))\b/iu.test(
      part,
    );
  const written =
    /(?:补丁|差异文本|diff)(?:文本|内容|贴出|留在答复)|(?:文本|书面|可复制的)(?:格式的?)?(?:补丁|diff)|\b(?:plain[- ]?text|text|written|inline) (?:unified )?(?:diff|patch)\b/iu.test(
      part,
    );
  return { inReply, written };
}
// Require a direct editing instruction for a no-run workspace change.
// Protecting a named label does not lock the rest of the working tree.
function projectChange(part: string) {
  return /(?:在|对|到|往)(?:当前|这份|这个|本地|我的|本)?(?:工作区|工作树|仓库|工程|项目|源文件|源码)(?:里|内|中)?(?:实际|把|请|直接|就地|帮我|真的|进行|做|来|动手){0,4}(?:改|修|编辑|更改|修改|实现|补上|写入|更正|调整|变更)|\b(?:apply|implement|make|write|put|edit|modify|update|fix|change)\b.{0,92}\b(?:files?|workspace|working tree|checkout|repository|repo|source code|project)\b/iu.test(
    part,
  );
}
function signals(text: string) {
  const { previous, current, cancelled } = currentRequest(instructions(text));
  const active = current.join('。 ');
  const tests = current.some(testRequest);
  let read = false,
    stop = false,
    unchanged = false,
    explain = false,
    patch = false,
    edit = false,
    proposal = false,
    noPatch = false,
    workspaceEdit = false,
    noExplanation = false;
  // "Neither write to it nor run anything" contains two separate limits.
  const restricted = (s: string) =>
    setupRestriction(s)
      ? s
      : s
          .replace(/\bneither\s+(.{1,120}?)\s+nor\s+/iu, 'do not $1 and do not ')
          .replace(
            /\b(do not|don['’]t|never|without) (.{1,120}?) or (?=(?:run|write|edit|change|modify|touch|execute|start|install))/iu,
            '$1 $2 and $1 ',
          );
  function boundaries(part: string) {
    const compact = part.replace(/\s+/gu, '');
    const staticOnly =
      inspectOnly.test(part) ||
      /^(?:(?:本次|这次|这轮|请|保持|只做|仅做|只需|先|希望|全程|只允许|严格|麻烦|就|做|仅|只){0,5})只读(?!用户|角色|属性|标记|模式|字段|权限|按钮|页面|状态)|\bread[- ]only(?:$| (?:review|investigation|analysis|audit|inspection|please|mode only))\b/iu.test(
        part,
      );
    const productBehavior =
      /(?:点击|单击|选中|提交|勾选|取消|关闭|切换).{0,8}(?:后|时)(?:请)?(?:不要|别|禁止)|(?:用户|访客|按钮|角色)(?:不能|禁止|不得)/u.test(
        compact,
      );
    const setupOnly = tests && setupRestriction(part);
    const denied = deniedObjects(part);
    const namedGuard =
      /#(?:这几个字|这段文字|这句话|的文字|文案|按钮|字样)(?:请)?(?:别动|别改|不要动|不要改|保持原样)$/u.test(
        compact,
      );
    const wholeRunBan =
      /(?:不执行|别执行|不要执行|禁止执行|不运行|不要运行|别跑|不要跑)(?:包括|包含|含).{1,28}?(?:在内的?|的)(?:任何|全部|所有)?(?:命令|指令|代码|程序)/u.test(
        compact,
      );
    if (setupOnly) unchanged = true;
    stop ||=
      staticOnly ||
      (!setupOnly &&
        !productBehavior &&
        (denied.run ||
          wholeRunBan ||
          noRun.test(compact) ||
          rejectRun.test(part) ||
          executionVeto(part)));
    read ||= staticOnly;
    unchanged ||=
      staticOnly ||
      denied.write ||
      (!namedGuard && noWrite.test(part)) ||
      lockedCheckout.test(part);
  }
  for (const item of previous) boundaries(restricted(item.trim()));
  for (const item of current) {
    const part = restricted(item);
    const compact = part.replace(/\s+/gu, '');
    boundaries(part);
    const negative =
      /(?:不要|不需要|不用|不能|不允许|不得|避免|别|无需|禁止|不修|不改)|\b(?:do not|don['’]t|without|no|never|avoid|leave|keep)\b/iu;
    const requested = part
      .split(/\band\b|并且|然后/iu)
      .map((fragment) => fragment.split(negative)[0])
      .join(' ');
    noPatch ||=
      withoutPatch.test(part) ||
      withoutPatch.test(compact) ||
      explanationOnly.test(part) ||
      explanationOnly.test(compact);
    const dest = destination(part);
    const onlyDiff = patchOnly.test(part) || patchOnly.test(compact);
    noExplanation ||= onlyDiff || withoutExplanation.test(part) || withoutExplanation.test(compact);
    explain ||= onlyCause.test(part) || walkThrough.test(part);
    patch ||=
      onlyDiff ||
      (dest.inReply && /补丁|差异文本|diff\b|\bpatch\b/iu.test(requested)) ||
      (dest.written &&
        /发|给|贴|留|交回|输出|需要|要|附|\b(?:give|include|supply|provide|send|want|need|write)\b/iu.test(
          requested,
        )) ||
      patchWords.test(requested) ||
      /(?:补丁|差异|diff)(?:直接|就|请|给我|帮我|只|保留|留|放|写|保存|应用){1,5}(?:到|在|进)(?:当前|这份|这个|本地|这边的)?(?:工作区|工作树|源码|仓库|工程|项目)/iu.test(
        requested,
      ) ||
      patchWords.test(requested.replace(/\s+/gu, '')) ||
      /(?:^|\band )(?:please )?(?:leave|keep) (?:me )?(?:a |the |your |my )?(?:(?:diff|patch)\b|(?:changes?|edits?) in (?:the |this |my )?(?:checkout|repo|workspace|working tree)\b)/iu.test(
        part,
      );
    workspaceEdit ||= projectChange(requested);
    edit ||=
      workspaceEdit ||
      changeAsk.test(requested) ||
      /(?:把|将).{0,24}(?:功能|需求|实现|改动|修改)(?:实现|做完|完成|改好|补齐)|(?:实现|做完|增加|补齐|开发)(?:这个|这项|新的?)?(?:功能|需求)/u.test(
        requested,
      );
    proposal ||=
      onlyDiff ||
      /(?:贴|粘贴)(?:一份|一个|出|上|给我|统一|文本|的){0,5}(?:补丁|差异文本|diff\b)/iu.test(
        compact,
      ) ||
      diffOnly.test(compact) ||
      diffOnly.test(part) ||
      dest.inReply ||
      dest.written ||
      textDestination.test(compact) ||
      /\b(?:i['’]ll|i will|let me) apply\b|(?:我来|我自己)(?:应用|打补丁)/iu.test(part);
  }
  const reproduce =
    asksToReproduce(active) ||
    /(?:复现(?:出来|一下|下|这个|并|后)|重现一下)|\b(?:please |can you |could you |^)(?:reproduce|replay) (?:a |it|this |that |the )/iu.test(
      active,
    );
  // A withdrawal without a replacement action leaves no work to execute.
  const inquiry =
    /^(?:why (?:are|is|does|do|did|would|was|were)|what causes?|how does)\b|^(?:请问|请给我解释一下)?(?:为什么|为何|怎么会)|\b(?:i['’]m (?:just )?trying to understand|help me understand)\b/iu;
  explain ||=
    noPatch ||
    !!scopeQuestion(active) ||
    (!edit && !patch && (cancelled || current.some((part) => inquiry.test(part))));
  if (patch && noExplanation && !edit) proposal = true;
  const skipsTests = stop && /(?:测试|单测|\btests?\b|\btesting\b)/iu.test(active);
  return {
    // A question about the cause and a written diff can be requested together.
    // Only the active request can add a deliverable. Ignore quoted material.
    reasonRequested: current.some((part) =>
      /(?:原因分析|根因分析|原因说明|问题成因|分析.{0,12}原因|(?:说明|解释|说清楚|说说).{0,24}(?:为什么|为何|原因)|\b(?:an? |the |brief |short |written )?(?:explanation|diagnosis|root cause|rationale)\b|解释(?!器|字段|按钮|文案)|(?:说说|说清楚|讲讲|讲明|写明|附上|给我|查出|交代)(?:一下)?(?:错误|具体|发生|失败|问题|的){0,3}(?:原因|为什么|根因)|(?:原因|根因)(?:和|与|及|还有|以及|加上)(?:一份|一个|统一|文本|的){0,4}(?:补丁|差异|diff)|(?:说明|分析|指出|告诉我|交代|给出|讲清楚?|查明|列出)(?:一下)?(?:根因|原因|为什么|为何)|\b(?:explain|tell me why|(?:describe|state|identify|include|outline|diagnose|give me|show me|write down) (?:the |a |an )?(?:root cause|cause|reason|rationale|why|explanation)|(?:an? |the )?explanation (?:and|with|plus)|give (?:me )?(?:the |an )?(?:cause|reason|explanation)|include (?:an? |the )?explanation)\b)/iu.test(
        part,
      ),
    ),
    limits: limitsInstruction(active),
    read,
    stop,
    unchanged,
    explain,
    noPatch,
    noExplanation,
    patch,
    edit,
    proposal,
    tests,
    reproduce,
    skipsTests,
    workspaceEdit,
  };
}

export function requestedReproduction(text: string) {
  const q = signals(text);
  return !q.stop && (q.tests || q.reproduce);
}

type Signals = ReturnType<typeof signals>;

function inferScope(goal: ScopeInput, detail: Signals, extra: Signals[]): WorkScope {
  const inputs = [detail, ...extra];
  const stop = inputs.some((s) => s.stop);
  const unchanged = inputs.some((s) => s.unchanged);
  const constrained = inputs.some(
    (s) => s.noPatch || s.limits || s.read || s.unchanged || s.stop || s.explain,
  );
  // A read-only checkout rules out applying a patch. The requester may
  // still need the diff itself in chat. Do not infer a write from the noun.
  const hard =
    inputs.some((s) => s.noPatch) ||
    inputs.some((s) => s.explain && !s.edit && !s.patch) ||
    extra.some((s) => s.limits && !s.stop && !s.unchanged && !s.patch);
  // A specific request to change code while omitting tests can still return
  // a reviewable diff. A blanket stop with no requested artifact stays read-only.
  const propose =
    (detail.patch && (stop || unchanged || detail.proposal || goal.limit === 'patch-text')) ||
    (detail.workspaceEdit && stop && !unchanged && !detail.explain && !detail.read) ||
    (detail.edit && detail.skipsTests && !unchanged && !detail.explain && !detail.limits);
  if (goal.finish !== 'diagnosis' && !hard && propose) {
    return {
      outcome: 'patch',
      edit: unchanged || detail.proposal ? 'proposal' : 'workspace',
      run: 'none',
    };
  }
  if (
    goal.finish === 'diagnosis' ||
    constrained ||
    ((detail.tests || detail.reproduce) && !detail.edit && !detail.patch)
  ) {
    return {
      outcome: 'explanation',
      edit: 'none',
      run: stop
        ? 'none'
        : detail.tests || goal.limit === 'tests'
          ? 'local-tests'
          : detail.reproduce
            ? 'reproduce'
            : 'none',
    };
  }
  return { outcome: 'delivery', edit: 'workspace', run: 'verify' };
}

function extraSignals(goal: ScopeInput) {
  // Generated summaries can truncate an instruction or a quoted label. Extra
  // fields may veto operations, but may never request additional ones.
  return [
    ...(goal.restrictions ?? []),
    ...(goal.title && !goal.detail.startsWith(goal.title) ? [goal.title] : []),
  ].map(signals);
}
function conflict(goal: ScopeInput, detail: Signals, extra: Signals[]) {
  if (!goal.result) return;
  const needsPatch = goal.result !== 'explanation';
  if (needsPatch && (goal.limit === 'read' || goal.limit === 'tests'))
    return '当前范围只允许调查。请核对书面成果和范围上限后再继续。';
  if (
    needsPatch &&
    (goal.finish === 'diagnosis' ||
      [detail, ...extra].some((s) => s.noPatch) ||
      extra.some((s) => s.explain && !s.edit && !s.patch))
  )
    return '请求限制了补丁交付。请核对原话、任务阶段和手写限制，再确认是否需要补丁。';
  if (goal.result !== 'patch' && [detail, ...extra].some((s) => s.noExplanation))
    return '原话或限制要求不交解释。请核对本次要交回的内容。';
  return;
}
export function resultConflict(goal: ScopeInput): string | undefined {
  return goal.result ? conflict(goal, signals(goal.detail), extraSignals(goal)) : undefined;
}
export function scopeFor(goal: ScopeInput): WorkScope {
  return resolveScope(goal, signals(goal.detail), extraSignals(goal));
}

// An explicit ceiling can only remove actions. In particular a tests ceiling
// cannot reintroduce running into a static diagnosis or a patch-only request.
function resolveScope(goal: ScopeInput, detail: Signals, extra: Signals[]): WorkScope {
  if (goal.result && conflict(goal, detail, extra))
    return { outcome: 'explanation', edit: 'none', run: 'none' };
  if (goal.result === 'both' || goal.result === 'patch')
    return {
      outcome: 'patch',
      edit: 'proposal',
      run: 'none',
      ...(goal.result === 'both' ? { explain: true as const } : {}),
    };
  const s = inferScope(goal, detail, extra);
  if (goal.result === 'explanation') {
    // Selecting an explanation cannot turn an unapproved edit into a run.
    if (
      goal.limit === 'read' ||
      goal.limit === 'patch-text' ||
      goal.limit === 'patch' ||
      s.outcome === 'patch'
    )
      return { outcome: 'explanation', edit: 'none', run: 'none' };
    const investigation = inferScope({ ...goal, finish: 'diagnosis' }, detail, extra);
    return {
      outcome: 'explanation',
      edit: 'none',
      run: investigation.outcome === 'explanation' ? investigation.run : 'none',
    };
  }
  // Add the explanation only to a text response. This decision cannot turn
  // an investigation into a patch, or a proposed edit into an executed one.
  if (
    s.outcome === 'patch' &&
    (s.edit === 'proposal' || goal.limit === 'patch-text') &&
    goal.limit !== 'read' &&
    goal.limit !== 'tests' &&
    detail.reasonRequested &&
    ![detail, ...extra].some((v) => v.noExplanation)
  )
    return { outcome: 'patch', edit: 'proposal', run: 'none', explain: true };
  if (!goal.limit) return s;
  if (goal.limit === 'read' || goal.limit === 'tests' || s.outcome === 'explanation') {
    return {
      outcome: 'explanation',
      edit: 'none',
      run: goal.limit === 'tests' && s.run !== 'none' ? 'local-tests' : 'none',
    };
  }
  return {
    outcome: 'patch',
    edit: goal.limit === 'patch-text' || s.edit === 'proposal' ? 'proposal' : 'workspace',
    run: 'none',
  };
}

// An excerpt is a display hint, not an independent instruction. Only prefill
// the editable restrictions field with complete excerpts that preserve the
// scope of the full request. For example, "explain why" is not "explain only"
// when the following sentence also requests a patch. Never use this filter
// on a title or a restriction entered by a person.
export function suggestedRestrictions(
  goal: Pick<ScopeInput, 'detail' | 'finish' | 'limit' | 'result'>,
  excerpts: readonly string[],
) {
  const selected: string[] = [];
  if (!excerpts.length) return selected;
  const detail = signals(goal.detail);
  const expected = resolveScope(goal, detail, []);
  const extra: Signals[] = [];
  for (const item of new Set(excerpts)) {
    if (item.length > 240) continue;
    const signal = signals(item);
    const actual = resolveScope(goal, detail, [...extra, signal]);
    if (
      !conflict(goal, detail, [...extra, signal]) &&
      actual.outcome === expected.outcome &&
      actual.edit === expected.edit &&
      actual.run === expected.run &&
      (actual.outcome !== 'patch' ||
        (expected.outcome === 'patch' && actual.explain === expected.explain))
    ) {
      selected.push(item);
      extra.push(signal);
      if (selected.length === 40) break;
    }
  }
  return selected;
}

export function scopeSummary(s: WorkScope) {
  if (s.outcome === 'patch' && s.explain)
    return '交回原因、依据与反证，并附基于原版本的补丁文本。保留未知项和复查方法，不写入文件或运行命令。';
  if (s.outcome === 'patch')
    return s.edit === 'proposal'
      ? '只交补丁文本与保护项，不修改文件，不运行命令。注明基准和未验证项。'
      : '交回可审阅的补丁与保护项，写入前核对范围和授权。不运行命令，注明基准和未验证项。';
  if (s.outcome === 'explanation')
    return s.run === 'none'
      ? '仅作只读调查。依据已有记录和源码解释原因、反证与未知项，不执行工程命令或修改文件。'
      : s.run === 'local-tests'
        ? '仅调查原因。仅建议已有本机测试，逐项核对运行授权、参数与副作用，不修改源码、不安装依赖、不启动服务、不联网。'
        : '仅调查原因。复现前核对运行授权、环境和影响范围，不修改源码。';
  return '交回实际改动和验证结果。写入、运行、外发及发布均须另行核对权限。';
}
export function readOnlyRequest(text: string) {
  return scopeFor({ detail: text }).outcome !== 'delivery';
}
export function investigation(goal: ScopeInput) {
  return scopeFor(goal).outcome !== 'delivery';
}
