// A scene declaration supplies expected behavior, never an observed target or
// reproduction. This only augments an unsaved draft after explicit navigation.
export const reviewScenarioDraftScript = String.raw`
let scenarioDraftContext;
function appendSavedScenarioReturn(id){if(!id)return;const link=document.createElement('a');link.href=apiBase+'/results#scenario='+encodeURIComponent(id);link.textContent=say('Back to the saved report’s scenario','回到刚保存反馈的场景审阅');$('message').append(document.createTextNode('\n'),link);}
function clearScenarioDraft(){scenarioDraftContext=undefined;$('scenario-draft').hidden=true;$('scenario-draft-detail').replaceChildren();$('scenario-draft-status').textContent='';$('scenario-draft-return').hidden=true;}
function draftForScenario(id,digest){
 clearScenarioDraft();$('scenario-draft').hidden=false;
 const status=$('scenario-draft-status'),scenario=current?.task.scenarios?.find(s=>s.id===id);
 const refuse=text=>{status.textContent=text;message(text,true);};
 if(!scenario||current?.taskDigest!==digest){refuse(say('The scenario or task basis changed since the results view. Your draft is preserved. Return to results and inspect the current scenario before starting this report.','场景或任务依据已自成果页面变化，已保留原草稿。请返回成果审阅，核对当前场景后再起草问题。'));$('scenario-draft-return').href=apiBase+'/results#scenario='+encodeURIComponent(id);$('scenario-draft-return').hidden=false;return;}
 scenarioDraftContext={id,digest};const parent=$('scenario-draft-detail');
 details(parent,say('Scenario','场景'),scenario.title);details(parent,say('Declared entry','声明入口'),scenario.entry);
 for(const [key,en,cn]of [['preconditions','Declared preconditions','声明的前置条件'],['steps','Declared steps — reference only','声明的步骤，仅供参考'],['expected','Declared expected behavior','声明的预期行为']]){const title=document.createElement('h3');title.textContent=say(en,cn);const list=document.createElement('ol');for(const value of scenario[key]){const item=document.createElement('li');item.textContent=value;list.append(item);}parent.append(title,list);}
 $('scenario-draft-return').href=apiBase+'/results#scenario='+encodeURIComponent(id);$('scenario-draft-return').hidden=false;
 if(reportAccessDisabled){refuse(say('Read-only review. The scenario is shown for reference; no feedback draft or report was written.','当前为只读审阅，仅展示场景参考，没有写入反馈草稿或报告。'));return;}
 if(reportWriting||pendingReport){refuse(say('A feedback submission is in progress or its result is unknown. Your existing draft and submission identity are preserved; inspect that report before starting another.','反馈正在提交或结果尚不确定，已保留原草稿与提交身份；请先核对原报告，再起草其他问题。'));return;}
 if(reportBasis&&reportBasis.digest!==digest){refuse(say('The existing draft has a different or unknown task basis. It is preserved; review it or explicitly reset it before reporting this scenario.','已有草稿的任务依据不同或未知，已保留。请先核对原草稿，或明确重置后再报告此场景。'));return;}
 if($('scenario').value&&$('scenario').value!==id){refuse(say('The existing draft belongs to another scenario. It is preserved; finish that report or explicitly reset it before reporting this scenario.','已有草稿属于其他场景，已保留。请先完成原报告，或明确重置后再报告此场景。'));return;}
 if(!reportBasis)reportBasis={digest};
 $('scenario').value=id;if(!$('report-title').value.trim())$('report-title').value=scenario.title;
 const expected=scenario.expected.join('\n');if(!$('expected').value.trim()&&expected.length<=16384)$('expected').value=expected;
 renderReportDraft();persistReportDraft();
 status.textContent=say('Scenario and expected behavior are prepared in an unsaved draft. Existing text is preserved. Describe the actual behavior, target and reproduction below; the declared steps above are only a reference.','已在未保存草稿中带入场景与预期，保留已有文字。请填写实际行为、目标和复现步骤；上方声明步骤仅供参考。')+(expected.length>16384?say(' The combined expectation exceeds the field limit; summarize the relevant expectation below.',' 预期合并后超过字段限额，请在下方填写相关预期。'):'');message(status.textContent);
}
$('scenario').addEventListener('change',()=>{if(scenarioDraftContext&&$('scenario').value!==scenarioDraftContext.id)clearScenarioDraft();});
`;

export function scenarioDraftHtml(locale: 'en' | 'zh-CN'): string {
  const t = (en: string, zh: string) => (locale === 'zh-CN' ? zh : en);
  return `<section id="scenario-draft" class="box" hidden><h2>${t('Report a problem in this scenario', '报告此场景的问题')}</h2><p id="scenario-draft-status" role="status" aria-live="polite"></p><details><summary>${t('Scenario reference: entry, preparation and expected steps', '场景参考：入口、准备条件与预期步骤')}</summary><div id="scenario-draft-detail"></div></details><a id="scenario-draft-return" hidden>${t('Back to this scenario’s results', '回到此场景的成果审阅')}</a></section>`;
}
