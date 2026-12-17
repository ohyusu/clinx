// Read-only navigation from inspected operation metadata. Never infer which
// receipt, deployment or consumer outcome an agent produced.
export const operationReviewScript = String.raw`
let operationReviewId;
function clearOperationReview(){operationReviewId=undefined;$('operation-review').hidden=true;$('operation-feedback').hidden=true;$('operation-scenario').hidden=true;$('operation-review-note').textContent='';}
function renderOperationReview(input,state){
 const label=(en,cn)=>document.documentElement.lang==='zh-CN'?cn:en;
 operationReviewId=input.id;$('operation-review').hidden=false;
 $('operation-evidence').href=base+'/#view=evidence';$('operation-checks').href=base+'/execution'+(input.scenario?'#scenario='+encodeURIComponent(input.scenario):'');
 $('operation-scenario').hidden=!input.scenario;if(input.scenario){$('operation-scenario').href=base+'/work#scenario='+encodeURIComponent(input.scenario);$('operation-scenario').textContent=label('Review the recorded scenario: ','核对操作关联的场景：')+input.scenario;}
 $('operation-feedback').hidden=!input.feedback;
 if(input.feedback){$('operation-feedback').href=base+'/#feedback='+encodeURIComponent(input.feedback);$('operation-feedback').textContent=label('Inspect the recorded feedback: ','核对操作关联的反馈：')+input.feedback;}
 $('operation-review-note').textContent=(state==='unknown'?label('The result is unknown. Inspect native history and known effects before choosing further work. ','结果未知，请先核对原生历史与已知影响，再决定后续工作。'):label('Review actual changes, applicable evidence and affected consumers on the original task. ','请在原任务核对实际变更、适用证据和受影响消费者。'))+label('These links only navigate. No receipt is inferred from the operation, and opening a page does not run checks, replay agent work or resolve feedback.','以下链接仅用于导航；不会由操作推断验证记录。打开页面不执行检查、不重放 agent 工作，也不解决反馈。');
}
`;

export function operationReviewHtml(locale: 'en' | 'zh-CN', compact = false) {
  const t = (en: string, cn: string) => (locale === 'zh-CN' ? cn : en);
  return `<${compact ? 'details' : 'section'} id="operation-review" hidden>${compact ? `<summary>${t('More review options', '更多核对入口')}</summary>` : `<h2>${t('Review the result on the original task', '回到原任务核对结果')}</h2>`}<p id="operation-review-note"></p><p><a id="operation-scenario" hidden></a></p><p><a id="operation-feedback" hidden></a></p><p><a id="operation-evidence">${t('Choose task evidence to review', '选择任务证据进行审阅')}</a></p><p><a id="operation-checks">${t('Inspect project checks', '查看工程检查')}</a></p></${compact ? 'details' : 'section'}>`;
}
