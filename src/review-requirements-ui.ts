// Read-only navigation over the same snapshot as the selected assessment.
export const requirementMapScript = String.raw`
let requirementRows=[];
function clearRequirementMap(){requirementRows=[];$('requirement-map').hidden=true;$('requirement-rows').replaceChildren();$('requirement-count').textContent='';}
function renderRequirementMap(rows){
 requirementRows=rows||[];$('requirement-map').hidden=false;filterRequirementMap();
}
function filterRequirementMap(){
 const term=$('requirement-search').value.trim().toLocaleLowerCase(),scope=$('requirement-scope').value;
 const rows=requirementRows.filter(row=>(!scope||(scope==='selected'?row.selected:scope==='outside'?!row.selected:!row.scenarios.length))&&JSON.stringify([row.id,row.description,row.claims,row.checks,row.external,row.scenarios]).toLocaleLowerCase().includes(term));
 $('requirement-rows').replaceChildren();
 for(const row of rows){
  const card=document.createElement('article'),heading=document.createElement('h3'),description=document.createElement('p');card.dataset.condition=row.id;card.dataset.selected=String(row.selected);heading.textContent=row.id;description.textContent=row.description;card.append(heading,description);
  details(card,say('Assessment in this view','本次评估'),row.selected?say(({satisfied:'Satisfied',unsatisfied:'Unsatisfied',unresolved:'Unresolved','not-assessed':'Not assessed'})[row.disposition],({satisfied:'满足',unsatisfied:'不满足',unresolved:'未解决','not-assessed':'尚未评估'})[row.disposition]):say('Outside the selected claim — not assessed here','不属于所选声明——本次未核对'));
  details(card,say('Declared claims','关联声明'),row.claims.join(' · '));
  details(card,row.external===null?say('Required checks','所需检查'):say('Required external evidence or decision','所需外部证据或决定'),row.external??row.checks.join(' · '));
  details(card,say('Declared scenarios','关联的场景声明'),row.scenarios.map(s=>s.title+' ('+s.id+' · '+s.surfaces.join(' / ')+')').join(' · ')||say('No scenario linked; this does not prove a consumer path was exercised.','未关联场景；不能据此证明消费者路径已运行。'));
  if(row.selected)details(card,say('Assessment reason','评估依据'),row.reason);
  for(const scenario of row.scenarios){const link=document.createElement('a');link.href=apiBase+'/execution#scenario='+encodeURIComponent(scenario.id);link.textContent=say('Inspect checks for: ','查看相关检查：')+scenario.title;const p=document.createElement('p');p.append(link);card.append(p);}
  $('requirement-rows').append(card);
 }
 $('requirement-count').textContent=rows.length+' / '+requirementRows.length+say(' declared conditions shown; not a completion rate.',' 个声明条件已显示；不是完成率。');
}
$('requirement-search').oninput=filterRequirementMap;$('requirement-scope').onchange=filterRequirementMap;
`;

export function requirementMapHtml(locale: 'en' | 'zh-CN') {
  const t = (en: string, zh: string) => (locale === 'zh-CN' ? zh : en);
  return `<section id="requirement-map" class="box" hidden><h2>${t('Conditions, scenarios and verification', '条件、场景与验证关系')}</h2><p class="muted">${t('All declared conditions stay visible. Only the selected claim and receipt are assessed; other rows are not known failures or passes. These are declared relationships, not proof that each behavior has an assertion or that tests used a real environment. Observer assertions do not change these results.', '保留全部已声明条件，只评估所选声明和记录；其他条目不代表已知失败或通过。此处展示声明关系，不证明每个行为都有断言或测试使用了真实环境；观察陈述不会改变这些结果。')}</p><details><summary>${t('Inspect declared relationships and gaps', '查看声明关系与缺口')}</summary><label for="requirement-search">${t('Search condition, scenario or check', '搜索条件、场景或检查')}</label><input id="requirement-search" type="search" autocomplete="off"><label for="requirement-scope">${t('Filter relationships', '筛选关系')}</label><select id="requirement-scope"><option value="">${t('All declared conditions', '全部声明条件')}</option><option value="selected">${t('In the selected claim', '属于所选声明')}</option><option value="outside">${t('Outside the selected claim', '不属于所选声明')}</option><option value="unmapped">${t('No linked scenario', '未关联场景')}</option></select><p id="requirement-count" role="status" aria-live="polite"></p><div id="requirement-rows"></div></details></section>`;
}
