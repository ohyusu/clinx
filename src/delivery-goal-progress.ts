import { goalResultsSchema } from './schema.js';

/** A result declaration inside a real native turn. Its source identities come
 * from the retained host record, never from an invented local turn or ACK. */
export function parseGoalResults(text: string) {
  if (Buffer.byteLength(text) > 1024 * 1024)
    throw new Error('Native final answer exceeds the 1 MiB read limit');
  let body = text.trim();
  if (!body.startsWith('{')) {
    const markers = body.match(/`{3,}clinx-goal-results\b/g) ?? [];
    const block = body.match(
      /^(`{3,})clinx-goal-results[\t ]*\r?\n([\s\S]*?)\r?\n\1[\t ]*(?=\r?$)/m,
    );
    if (markers.length !== 1 || !block)
      throw new Error('Use exactly one complete clinx-goal-results block');
    body = block[2]!;
  }
  if (Buffer.byteLength(body) > 32 * 1024)
    throw new Error('Goal results exceed the 32 KiB read limit');
  return goalResultsSchema.parse(JSON.parse(body));
}

export function goalResultsInstructions(
  taskId: string,
  deliveryId: string,
  locale: 'en' | 'zh-CN',
) {
  const report = {
    version: 1,
    kind: 'clinx-goal-results',
    taskId,
    delivery: deliveryId,
    summary:
      locale === 'zh-CN'
        ? '概括本次真实产出及仍需核对的范围。'
        : 'Summarize the actual output and the scope still needing review.',
    results: [],
    candidates: [],
  };
  const text =
    locale === 'zh-CN'
      ? '需要交付可阅读材料或真实体验入口时，在已有权限内用 clinx evidence attach TASK --file FILE --json 归档原始报告或实际观察。保留返回的 record.id 和 recordSha256（record.json 原始字节摘要）。真实预览使用观察的 experience:{title,url}，记录 target 的实际版本、环境和数据范围；普通报告、日志和检查记录不称为可体验成果。只引用已确认保存的准确原件，不按时间选择更新记录，不部署、不编造地址或成功。需要选择材料时，在本轮唯一完整 final_answer 中附一个下述块；无材料则省略。每块最多8条。多个原生回合的报告会分别保留，不会把最后一个数组元素推断为最终交付。不要猜 thread/turn 标识；系统从真实原生原件绑定来源。这个块不控制原生 goal、不续期或扩大授权，也不证明当前可用或业务验收。'
      : 'When delivering readable material or a real experience entry, archive original reports or actual observations with clinx evidence attach TASK --file FILE --json within existing authority. Retain the returned record.id and recordSha256 (the original record.json bytes). Use experience:{title,url} only for a real preview, with the observed target version, environment and data scope. Reports, logs and check records are materials, not runnable results. Select only confirmed originals; do not choose newer records by time, deploy, invent URLs or claim success. When selecting materials, include one block below in this turn’s single complete final_answer; omit it when no materials exist. Each block permits at most eight references. Reports from distinct native turns remain distinct; array position never establishes the final delivery. Do not guess thread or turn IDs: the reader binds the real native originals. This block does not control the native goal, renew or enlarge authority, or establish current availability or business acceptance.';
  const candidates =
    locale === 'zh-CN'
      ? ' 可体验组件优先登记为 candidate：用 clinx candidate producer ' +
        taskId +
        ' --delivery ' +
        deliveryId +
        ' --json 读取准确原生 producer；未指定 --turn 时仅允许唯一已观察进行中回合，不能按新旧猜测。指定 --turn 必须使用实际原生回合标识。将返回 producer 原样用于 clinx candidate add TASK --file FILE --json，保留真实构建输入、产物原件与体验入口；当前源快照不是构建来源证明。报告的 candidates 可选最多8项 {id,digest,observations?:[{id,digest}]}，只引用同一goal已确认登记的准确候选及运行捕获。运行捕获仍用既有 candidate observe，沿用现有权限，不因归档触发部署或远端请求。进行中回合的producer原件只保留归属，不代表该回合已结束。'
      : ' Prefer candidate registration for experience components. Read the exact native producer with clinx candidate producer ' +
        taskId +
        ' --delivery ' +
        deliveryId +
        ' --json. Without --turn, only a single observed in-progress native turn is eligible; never guess by recency. An explicit --turn must name the real native turn. Use the returned producer unchanged in clinx candidate add TASK --file FILE --json, retaining declared actual build inputs, original artifacts and real entries; a current source snapshot is not build provenance. Optional candidates selects up to 8 exact {id,digest,observations?:[{id,digest}]} references confirmed for this same goal. Existing candidate observe retains real runtime captures under existing authority; registration does not deploy or probe a remote endpoint. A running-turn producer original records attribution, not completion.';
  return (
    '\n\n## ' +
    (locale === 'zh-CN' ? '原生持续交付的成果引用' : 'Results from native continuous delivery') +
    '\n\n' +
    text +
    candidates +
    '\n\n```clinx-goal-results\n' +
    JSON.stringify(report, null, 2) +
    '\n```\n'
  );
}
