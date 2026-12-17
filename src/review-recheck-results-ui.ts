export const recheckResultsScript = String.raw`
function renderRecheckResults(data){
 const panel=$('recheck-results'),list=$('recheck-checks');panel.hidden=!data.recheck;list.replaceChildren();$('recheck-original').hidden=true;$('recheck-note').textContent='';
 if(!data.recheck)return;
 const baseline=data.recheck.original,current=data.receiptDetails;
 if(!baseline){$('recheck-note').textContent=t('The original result could not be verified. This run is shown separately; no comparison is inferred.','原结果无法核对。本次运行独立展示，未推断两次结果的变化。');return;}
 const originalSelection={...(data.selection.work?{work:data.selection.work}:{}),...(data.selection.scenario?{scenario:data.selection.scenario}:{}),receipt:baseline.selection.receipt,claim:baseline.selection.claim};$('recheck-original').href=base+'/results#'+new URLSearchParams(originalSelection);$('recheck-original').hidden=false;$('recheck-original').onclick=event=>{if(event?.metaKey||event?.ctrlKey||event?.shiftKey||event?.altKey||event?.button>0)return;event?.preventDefault();selection={...originalSelection};selectionError='';return loadResults();};
 $('recheck-note').textContent=t('This run explicitly rechecks scope ','本次明确复验原范围 ')+baseline.selection.claim+t('. Recorded outcomes are shown below; changed tests or inputs may affect the comparison.','。以下为两次记录中的结果；测试或输入变化可能影响可比性。');
 if(!current){list.append(node('p',t('The new run has no readable check result yet.','本次运行尚无可读检查结果。')));return;}
 const left=baseline.recorded.checks,right=current.checks,ids=[...new Set([...left.map(c=>c.id),...right.map(c=>c.id)])];
 const label=c=>!c?t('Not in this run','本次未包含'):c.execution!=='completed'?t('Execution incomplete','执行未完成'):(labels[c.observation]||c.observation);
 for(const id of ids){const before=left.find(c=>c.id===id),after=right.find(c=>c.id===id),row=node('article',undefined,'review-condition');row.append(node('strong',id),node('p',t('Original: ','原运行：')+label(before)+t(' → Recheck: ',' → 本次复验：')+label(after)));
  if(before&&after){const source=proof=>({receipt:proof.path,digest:proof.receiptDigest,...(proof.basis?{operation:proof.basis.operation,operationDigest:proof.basis.operationDigest}:{})}),query=new URLSearchParams({left:JSON.stringify(source(baseline.recorded)),right:JSON.stringify(source(current)),check:id});link(row,t('Compare test details','对比用例明细'),base+'/comparison#'+query,'result-link');}
  list.append(row);
 }
}
`;

export function recheckResultsHtml(locale: 'en' | 'zh-CN') {
  const t = (en: string, zh: string) => (locale === 'zh-CN' ? zh : en);
  return `<section id="recheck-results" class="result-panel" hidden aria-labelledby="recheck-heading"><h2 id="recheck-heading">${t('Original run and recheck', '原运行与本次复验')}</h2><p id="recheck-note"></p><a id="recheck-original" hidden>${t('Review the original result', '查看原结果')}</a><div id="recheck-checks"></div></section>`;
}
