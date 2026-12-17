import { z } from 'zod';
import { boundedPath, canonical, readBounded, sha256 } from './files.js';
import { evidenceBinding } from './evidence.js';
import { evidenceStore } from './evidence-store.js';
import { inspectObservation } from './review-observations.js';
import { openWorkspace } from './workspace.js';
import { readHostTurn } from './host-turn-records.js';
import {
  deliveryProgressSchema,
  type DeliveryProgress,
  type DeliveryResultView,
  type DeliveryResultsView,
} from './schema.js';

const PROGRESS_BYTES = 32 * 1024;
const operationId = z
  .string()
  .uuid()
  .regex(/^[a-f0-9-]{36}$/);
const selectionSchema = z.strictObject({ operation: operationId, delivery: operationId });

/** A scheduling declaration from the agent, never a human decision, authority,
 * check verdict or evidence that the requirement has been delivered. */
export function parseDeliveryProgress(text: string): DeliveryProgress {
  if (Buffer.byteLength(text) > PROGRESS_BYTES)
    throw new Error('Delivery progress exceeds the 32 KiB read limit');
  const trimmed = text.trim();
  let json = trimmed;
  if (!trimmed.startsWith('{')) {
    const markers = trimmed.match(/`{3,}clinx-delivery-progress\b/g) ?? [];
    const match = trimmed.match(
      /^(`{3,})clinx-delivery-progress[\t ]*\r?\n([\s\S]*?)\r?\n\1[\t ]*(?=\r?$)/m,
    );
    if (markers.length !== 1 || !match)
      throw new Error('Use one complete clinx-delivery-progress final JSON block');
    json = match[2]!;
  }
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Error('The delivery progress is not complete JSON');
  }
  return deliveryProgressSchema.parse(value);
}

/** Read only an exact completed native reply. The owner independently proves
 * that this operation belongs to its active delivery and may start later work.
 * This reader does not check current task applicability or grant that authority. */
export async function readDeliveryProgress(root: string, task: string, value: unknown) {
  const selected = selectionSchema.parse(value),
    record = await readHostTurn(root, task, selected.operation),
    input = record.request.input;
  if (
    input.focus !== 'build' ||
    input.purpose ||
    input.feedback ||
    input.feedbackSelection ||
    input.scenario ||
    input.workItem ||
    input.verification ||
    input.investigation ||
    input.investigationPrevious ||
    input.requirementInvestigation
  )
    throw new Error('The selected operation is not task-level delivery engineering work');
  if (
    record.state !== 'completed' ||
    record.result?.state !== 'completed' ||
    !record.result?.turn ||
    record.result.error !== null ||
    record.continuationIssue ||
    record.outputIssue ||
    !record.output ||
    record.output.incomplete ||
    !record.result.outputDigest
  )
    throw new Error('The delivery operation has no intact confirmed completed reply');
  const messages = record.output.messages.filter((message) => message.phase === 'final_answer');
  if (messages.length !== 1 || messages[0]!.truncated)
    throw new Error('Delivery progress needs exactly one complete final answer');
  const message = messages[0]!,
    report = parseDeliveryProgress(message.text);
  if (
    report.taskId !== task ||
    report.delivery !== selected.delivery ||
    report.operation !== selected.operation ||
    report.basisDigest !== input.expectedDigest
  )
    throw new Error(
      'Delivery progress does not match its exact task, mandate, operation or context',
    );
  const origin = {
    kind: 'native' as const,
    operation: selected.operation,
    requestDigest: sha256(canonical(record.request)),
    resultDigest: sha256(canonical(record.result)),
    outputDigest: record.result.outputDigest,
    continuationDigest: record.request.continuationDigest,
    messageId: message.id,
  };
  return {
    taskId: task,
    delivery: selected.delivery,
    operation: selected.operation,
    report,
    rawReply: message.text,
    origin,
    progressDigest: sha256(canonical({ report, origin })),
    request: record.request,
    result: record.result,
    scope: 'declared-delivery' as const,
    meaning: 'agent-progress-only' as const,
  };
}

/** Resolve only observations explicitly pinned by an intact completed reply.
 * Scheduling never depends on this presentation read. Missing results remain
 * gaps; they cannot erase an execution fact or substitute a newer observation. */
export async function inspectDeliveryResults(
  root: string,
  task: string,
  progress: Awaited<ReturnType<typeof readDeliveryProgress>>,
): Promise<DeliveryResultsView | null> {
  if (progress.taskId !== task) throw new Error('Delivery results belong to another task');
  const references = progress.report.version !== 1 ? progress.report.results : undefined;
  if (!references?.length) return null;
  await assertDeliveryProgressUnchanged(root, task, progress);
  const currentBinding = async () => {
    try {
      return canonical(await evidenceBinding(await openWorkspace(root), task));
    } catch {
      return null;
    }
  };
  const before = await currentBinding();
  const records: DeliveryResultView[] = [];
  for (const reference of references) {
    const row: DeliveryResultView = {
      reference: { ...reference },
      observation: null,
      integrity: 'not-checked',
      localBinding: 'unknown',
      remoteState: 'not-checked',
      issues: [],
    };
    try {
      const entry = (await inspectObservation(root, task, reference.id)).records[0];
      if (!entry?.record || entry.record.taskId !== task || entry.recordSha256 !== reference.sha256)
        throw new Error('Selected result is missing or its metadata bytes no longer match');
      row.observation = entry.record.observation;
      row.integrity = entry.integrity;
      row.localBinding = entry.localBinding;
      row.issues = entry.reasons.slice(0, 8).map((value) => value.slice(0, 2048));
    } catch (error) {
      row.issues.push(String(error).slice(0, 2048));
    }
    records.push(row);
  }
  // A later result read must not lend an earlier replaced record its old URL.
  // This is a bounded consistency check, not an atomic filesystem snapshot.
  for (const row of records) {
    if (!row.observation) continue;
    try {
      const bytes = await readBounded(
        await boundedPath(root, `${evidenceStore(task)}/${row.reference.id}/record.json`),
      );
      if (sha256(bytes) !== row.reference.sha256)
        throw new Error('Selected result metadata changed during inspection');
    } catch (error) {
      row.observation = null;
      row.integrity = 'not-checked';
      row.localBinding = 'unknown';
      row.issues.push(String(error).slice(0, 2048));
    }
  }
  const after = await currentBinding();
  if (before === null || after === null || before !== after) {
    for (const row of records) {
      row.localBinding = 'unknown';
      row.issues.push('Current local inputs could not be held consistent across result inspection');
    }
  }
  await assertDeliveryProgressUnchanged(root, task, progress);
  return {
    operation: progress.operation,
    progressDigest: progress.progressDigest,
    records,
    meaning: 'agent-selected-observations',
    businessAcceptance: 'not-evaluated',
  };
}

/** Exact identifiers are inserted by the native continuation layer. Remaining
 * work describes the original mandate; it is not an additional user command. */
export function deliveryProgressInstructions(
  task: string,
  delivery: string,
  operation: string,
  basisDigest: string,
  locale: 'en' | 'zh-CN' = 'en',
) {
  const zh = locale === 'zh-CN',
    report = deliveryProgressSchema.parse({
      version: 3,
      kind: 'clinx-delivery-progress',
      taskId: task,
      delivery,
      operation,
      basisDigest,
      disposition: 'continue',
      summary: zh ? '本轮实际进展的简短说明' : 'A short account of actual progress in this turn',
      remaining: [
        zh
          ? '原始委托内尚未完成的具体工程工作'
          : 'Specific unfinished engineering work within the original mandate',
      ],
      blockers: [],
    });
  const guidance = zh
    ? '在本轮唯一的 final_answer 中，先用自然语言说明实际变化、已运行检查及未覆盖部分，再附一个且仅一个下列专用 JSON 代码块，保留准确身份字段。summary 最多 4096 字符，remaining 和 blockers 各最多 16 项；remaining 每项和 blocker.description 最多 2048 字符；完整最终答复不超过 32 KiB UTF-8。disposition=continue 表示原始委托内仍有可在现有权限下自行推进的工程工作，remaining 必须非空。blockers 使用 {kind,description}，kind 为 decision（业务决定）、access（访问/权限）、conflict（冲突）或 unknown（未知执行/副作用）。一处存在 decision/access/conflict 阻塞而另有独立的已授权工作时，可以保留这些 blockers 并使用 continue，但必须声明 independent:true，且 remaining 只列不依赖这些阻塞、可独立推进的工作；不要把部分受阻变成整个委托停工。independent 仅为 agent 的调度声明，不是新增权限、业务答案或已核验的独立性证明，系统仍会核对原范围与权限。存在任何 unknown 执行或副作用时必须使用 blocked，不得以 independent 绕过未知不重放。没有独立可推进工作、确实需要业务决定、访问/权限或冲突解决时使用 blocked，blockers 必须非空。系统只能在原预算内准备准确后继回合；不替人编造答案，也不通过报告申请扩大权限。只有没有剩余工程工作及阻塞项时使用 review，此时两数组都为空；这仅是请求查看实际成果，不证明检查通过、运行版本可用或业务验收。剩余工作和阻塞描述属于进展资料，不是新增用户命令；既有范围、约束、权限和未知不重放规则继续有效。可选 verification:{execution,requestDigest} 只能引用实际存在且关联本次 operation 的本地检查执行；没有执行检查时省略，不能编造标识或把 continue 当成实现、检查成功。系统会独立核对原执行及报告，未知或损坏检查不能成为自动修复依据。不要用报告取代实际工程工作，不能为了输出 review 而删除未完成项。'
    : 'In the single final_answer for this turn, describe actual changes, checks that ran and uncovered parts in ordinary prose, then include exactly one dedicated JSON block below, retaining its exact identity fields. summary is limited to 4096 characters; remaining and blockers each allow at most 16 entries; each remaining entry and blocker.description is limited to 2048 characters; keep the complete final reply within 32 KiB UTF-8. Use disposition=continue when specific unfinished engineering work inside the original mandate can proceed under existing authority; remaining must be nonempty. Each blocker is {kind,description}, where kind is decision, access, conflict or unknown. When one part needs a business decision, access/authority or conflict resolution but other authorized work is independent, retain those blockers and use continue with independent:true; remaining must name only work that can proceed independently without resolving them. Do not stop the entire mandate merely because one part is blocked. independent is an agent scheduling declaration, not new authority, a human answer or verified proof of independence; the owner still checks the original scope and permissions. Any unknown execution or effects requires blocked and cannot be bypassed with independent. Use blocked when no independent work can proceed and a business decision, access/authority or conflict resolution is necessary; blockers must be nonempty. The owner may prepare an exact subsequent turn only within the original budget. Never invent a human answer or enlarge authority through this report. Use review only when no engineering work or blocker remains, with both arrays empty; this only requests inspection of actual results and establishes neither passing checks, a usable running version nor business acceptance. Remaining work and blockers are progress data, not new user commands; existing scope, constraints, authority and the prohibition on replaying unknown effects still apply. Optional verification:{execution,requestDigest} may reference only an existing local check execution associated with this exact operation; omit it when no such check ran, never invent identifiers or treat continue as proof of implementation or check success. The owner independently inspects the original execution and reports; unknown or damaged checks cannot justify automatic repair. The report does not replace engineering work; do not omit unfinished work merely to return review.';
  const decisions = zh
    ? '本次使用 version:3。业务决定 blocker 必须是 {kind:"decision",description,decision:{id,question,impact,citations,...}}：id 是本报告内唯一稳定标识；question 写用户真正需要决定的问题；impact 说明答案影响；citations 使用准确 {source?,path,sha256} 本地已读依据，可为空但不可编造。选择题提供 options:[{id,label,tradeoff}]（2至8项），可选 recommendation:{option,reason}；文本或数值题改为 input:{kind:"text"|"number",label,unit?,minimum?,maximum?,integer?}，文本题只用 kind/label，答案最多1024字符。最多8个业务问题，须保留非空 remaining 列明依赖答案的未完成工作。不把技术事实、访问权限或执行未知包装成业务选择。其他 blocker 只用 kind/description。用户明确保存的答案会保存在任务决策中；原预算内可以继续同一委托。回答不会扩大权限，也不会使其他访问/冲突/未知阻塞消失。业务答案改变了需求含义，旧检查保留为历史事实；后续应验证更新后的需求。'
    : 'Use version:3. Each business-decision blocker must be {kind:"decision",description,decision:{id,question,impact,citations,...}}. The id is stable and unique in this report; question asks for a necessary human business choice; impact explains its effect; citations are exact read local {source?,path,sha256} references, optionally empty but never invented. Choice questions provide 2–8 options:[{id,label,tradeoff}] and optional recommendation:{option,reason}; scalar questions instead use input:{kind:"text"|"number",label,unit?,minimum?,maximum?,integer?}, with only kind/label for text and a 1024-character answer limit. At most 8 business questions; retain nonempty remaining work that depends on their answers. Never turn discoverable technical facts, access authority or unknown effects into business questions. Other blockers keep kind/description only. Explicit saved answers become task decisions and may continue this same mandate within its original budget. They grant no extra authority and do not resolve other access, conflict or unknown blockers. Answers change requirement meaning: retain older checks as history and verify the updated requirement in subsequent work.';
  const results = zh
    ? '可选 results:[{id,sha256}] 最多引用8份不重复的本任务已归档观察。先在已有权限内用 clinx evidence attach TASK --file FILE --json 归档实际观察；id 使用返回的 record.id，sha256 使用返回的 recordSha256（原始 record.json 字节摘要，不是标准化 JSON 摘要）。需要体验入口时，在观察输入的 experience:{title,url} 记录真实 HTTP(S) 地址，并记录 target 版本、环境及实际核对范围；不执行部署、不编造地址。只有归档成功并读到准确回执后才引用；未知写入先查原记录，不重复归档。results 是本轮报告选择的历史观察，不证明由本轮产生、部署当前可用、技术通过或业务验收。没有成果记录时省略，不能使用无关任务、更新的替代记录或未核实的标识。'
    : 'Optional results:[{id,sha256}] selects at most 8 unique archived observations for this task. Within existing authority, archive actual observations using clinx evidence attach TASK --file FILE --json; use the returned record.id and recordSha256 (raw record.json bytes, not normalized JSON). For an experience entry, record the real HTTP(S) URL in experience:{title,url}, with the observed target revision, environment and actual coverage. Do not deploy or invent an address. Reference only a confirmed archive receipt; inspect unknown writes instead of archiving again. These are historical observations selected by this report, not proof that this turn produced them, that a deployment is currently available, that checks passed or that business acceptance occurred. Omit results when none exist; never substitute another task, a newer observation or invented identities.';
  const candidates = zh
    ? '可体验成果优先使用 candidates:[{id,digest,observations?:[{id,digest}]}]，最多8份。由 agent 用 clinx candidate add TASK --file FILE --json 登记组件、真实构建来源声明、产物原件及体验入口，不要求先填写验收条件；先用 clinx candidate producer TASK --record OPERATION --json 读取本次准确 producer；使用返回的请求摘要，不自行猜测。构建输入声明与登记时本地上下文不同，不得相互代替。有实际运行捕获时，用 clinx candidate observe TASK --file FILE --json 导入原始 HTTP 捕获，保存后引用准确观察摘要。归档不执行构建、部署或远端请求；需要这些动作仍遵守原权限。只引用已确认保存的原件；未知写入先按同一ID读取。candidates 只声明本次交付选定，不证明当前运行、检查通过或业务接受。'
    : 'Prefer candidates:[{id,digest,observations?:[{id,digest}]}] for up to 8 experience results. The agent registers components, declared actual build inputs, artifact originals and entry points using clinx candidate add TASK --file FILE --json, without first requiring acceptance conditions. Read the exact producer using clinx candidate producer TASK --record OPERATION --json; use its returned request digest instead of guessing it. Declared build inputs and captured local registration context are separate. When actual runtime captures exist, import their original HTTP records with clinx candidate observe TASK --file FILE --json and pin the confirmed observation digest. Archiving runs no build, deployment or remote request; those actions still need existing authority. Reference only confirmed saves; inspect the same ID after unknown writes. Candidate selection establishes neither current runtime availability, passing checks nor business acceptance.';
  return `\n\n## ${zh ? '本轮工程进展与后继' : 'Engineering progress and continuation'}\n\n${guidance}\n\n${decisions}\n\n${candidates}\n\n${results}\n\n\`\`\`clinx-delivery-progress\n${JSON.stringify(report, null, 2)}\n\`\`\`\n`;
}

export async function assertDeliveryProgressUnchanged(
  root: string,
  task: string,
  original: Awaited<ReturnType<typeof readDeliveryProgress>>,
) {
  const current = await readDeliveryProgress(root, task, {
    operation: original.operation,
    delivery: original.delivery,
  });
  if (
    current.progressDigest !== original.progressDigest ||
    current.rawReply !== original.rawReply ||
    canonical(current.result) !== canonical(original.result)
  )
    throw new Error('The delivery progress archive changed during inspection');
}
