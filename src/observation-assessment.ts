import type { EvidenceInput } from './schema.js';

// These are observer declarations, not inferred execution levels or verdicts.
// Keep this function self-contained: the same presentation runs in CSP-hashed UI scripts.
export function observationAssessmentRows(
  assessment: EvidenceInput['assessment'],
  locale: 'en' | 'zh-CN',
): [string, string][] {
  const zh = locale === 'zh-CN';
  const scope = {
    'source-method': ['Source method', '源码方法'],
    component: ['Component', '完整组件'],
    integration: ['Integration', '接口或系统集成'],
    browser: ['Browser', '浏览器'],
    'native-host': ['Native host', '原生宿主'],
    other: ['Other — inspect details', '其他——需查看细节'],
    unknown: ['Unknown', '未知'],
  } as const;
  const intent = {
    characterization: ['Characterization of current behavior', '表征当前行为'],
    compatibility: ['Compatibility', '兼容性'],
    defensive: ['Defensive expectation', '防御性预期'],
    acceptance: ['Acceptance expectation', '业务验收预期'],
    diagnostic: ['Diagnostic investigation', '问题诊断'],
    unknown: ['Unknown', '未知'],
  } as const;
  const unknown = zh ? '未记录，不能推断' : 'Not recorded; cannot infer';
  const rows: [string, string][] = [
    [
      zh ? '声明的验证范围' : 'Declared verification scope',
      assessment ? scope[assessment.scope][zh ? 1 : 0] : unknown,
    ],
    [
      zh ? '声明的测试意图' : 'Declared test intents',
      assessment
        ? assessment.intents.map((value) => intent[value][zh ? 1 : 0]).join(' · ')
        : unknown,
    ],
  ];
  if (assessment) {
    rows.push([
      zh ? '替身或模拟部分' : 'Substitutes or simulations',
      assessment.substitutes.length
        ? assessment.substitutes.join('\n')
        : zh
          ? '声明列表为空；不证明没有替身'
          : 'Declared list is empty; absence of substitutes is not established',
    ]);
    rows.push([
      zh ? '未观察部分' : 'Unobserved areas',
      assessment.unobserved.length
        ? assessment.unobserved.join('\n')
        : zh
          ? '声明列表为空；不证明覆盖完整'
          : 'Declared list is empty; completeness is not established',
    ]);
  }
  rows.push([
    zh ? '解释边界' : 'Interpretation',
    zh
      ? '以上为观察者声明。表征通过只说明符合所描述的现有行为；范围或验收意图不证明业务已通过。混合意图需查看逐项断言。'
      : 'These are observer declarations. Characterization passes only match described current behavior. Scope or acceptance intent does not prove business acceptance. Inspect individual assertions for mixed intents.',
  ]);
  return rows;
}

export const observationAssessmentScript = `const observationAssessmentRows = ${observationAssessmentRows.toString()};\n`;
