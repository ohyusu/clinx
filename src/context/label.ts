type Cases = [string, string, string][];
// A destination alone gives no evidence of the original displayed text.
// Consume the whole request, including at most one named, unchanged neighbor.
// Controls are singular and drawn from a closed grammar. Never interpret an
// arbitrary prefix as a place or an arbitrary instruction as the desired text.
const zhPlace =
  /^(?:(?:首页|主页|页面|详情页|列表页|登录页|注册页|设置页|帮助页|结果页|弹窗|对话框|导航栏|工具栏)(?:上?的)?)?(?:(?:(?:主|次|登录|注册|提交|保存|确认|取消|返回|继续|发送|搜索|关闭|下一步|完成)?按钮|页脚|页眉|页签|菜单项|链接|标签|(?:主|副)?标题)(?:的?(?:文案|文字|文本|标签))?|提示语|文案)(?=$|[\s「『“‘"'])/u;
const enPlace =
  /^(?:(?:home(?:\s?page)?|landing page|page|login(?: page)?|settings(?: page)?|details page|dialog|navigation|toolbar)\s+)?(?:(?:(?:(?:primary|secondary|sign in|submit|save|confirm|cancel|back|next|continue|send|search|close|done)\s+)?button|footer|header|tab|menu item|link|label|(?:main\s+)?(?:title|heading)|subtitle|subheading)(?:\s+(?:text|label|copy))?|message)(?=$|\s)/iu;
const literal =
  /^(?:「([^」]+)」|『([^』]+)』|“([^”]+)”|‘([^’]+)’|"([^"]+)"|'([^']+)'|([A-Za-z]{1,24}|[\p{Script=Han}]{1,10}))/u;
function labelValue(input: string) {
  const m = input.match(literal);
  if (!m) return;
  const value = m.slice(1).find(Boolean)!;
  if (value.trim() !== value || value.length > 56 || !/^[\p{L}\p{M} ,，!！&-]+$/u.test(value))
    return;
  // Multiword values need matching quotes. Decline alternatives, changes of
  // presentation, process descriptions, quantities and possible private data.
  if (
    !/\p{L}/u.test(value) ||
    /密码|口令|密钥|令牌|验证码|身份证|手机号码?|账号|邮箱|password|passcode|secret|token|api.?key|credential|private.?key|bearer|cookie|(?:^|\s)otp\b/iu.test(
      value,
    ) ||
    /[零〇一二三四五六七八九十百千万两]+(?:$|[个项条次处张])|\b(?:one|two|three|four|five|six|seven|eight|nine|ten)\b/iu.test(
      value,
    )
  )
    return;
  if (
    m[0] === value &&
    /或|和|并|同时|然后|再|保留|保持|不变|不要|改|换|设为|变成|显示|隐藏|大小|加粗|居中|禁用|启用|更|一些|好看|不确定|待定|文案|[色个条次项]|^第|^(?:red|green|blue|black|white|bold|larger|smaller|visible|hidden|enabled|disabled|centered|unchanged|text|something|tbd|none|either|or|and|as|at)$/iu.test(
      value,
    )
  )
    return;
  return { value, tail: input.slice(m[0].length).trim() };
}

// "Page title" and "heading" may refer to the same text. Never promise
// two different outcomes for potentially overlapping controls.
function sameControl(a: string, b: string) {
  const key = (s: string) =>
    s
      .toLowerCase()
      .replace(/(?:的?(?:文案|文字|文本|标签)|\s+(?:label|text|copy))$/u, '')
      .replace(/\bheading$/u, 'title') || s;
  const left = key(a);
  const right = key(b);
  return left.endsWith(right) || right.endsWith(left);
}

export function labelOutcome(
  goal: string,
):
  | {
      signal: string;
      value: string;
      cases: Cases;
      guard?: string;
      neighbor?: string;
      keep?: string;
    }
  | undefined {
  if (goal.length > 300 || /[\p{C}\p{Zl}\p{Zp}]/u.test(goal)) return;
  const sentence = goal
    .trim()
    .replace(/[。.]$/u, '')
    .trim();
  const zh = sentence.match(
    /^(?:请)?(?:只|仅)?(?:将|把)?(.{1,32}?)(?:改成|改为|更改为|修改为|换成|换为|设置为|更新为|替换为|改名为)\s*(.+)$/u,
  );
  const change =
    zh ??
    sentence.match(
      /^(?:please\s+)?(?:only\s+)?(?:change|update|set|rename)\s+(?:the\s+)?(.{1,64}?)\s+to\s+(.+)$/iu,
    );
  if (!change) return;
  const location = zh ? zhPlace : enPlace;
  const place = change[1]!.trim();
  if (place.match(location)?.[0] !== place) return;
  const next = labelValue(change[2]!);
  if (!next) return;
  const cases: Cases = [
    [`从实际入口查看「${place}」`, `该处准确显示「${next.value}」`, '只改了未使用的文案'],
    [
      `在新窗口重新打开同一入口，查看「${place}」`,
      `该处仍显示「${next.value}」`,
      '只改了临时显示的文字',
    ],
    ['对照改动前后的相邻位置和原有操作', '未指定的文字和操作保持不变', '改动影响了其他位置或行为'],
  ];
  if (!next.tail) return { signal: place, value: next.value, cases };
  const guard = next.tail.replace(/^(?:[，,；;]\s*)?(?:并且?|且|\band\b)?\s*/iu, '');
  const before = /^(?:请)?(?:保留|保持)|^(?:keep|preserve)\s+(?:the\s+)?/iu;
  const after = /(?:保持原样|保持不变|不变|\s+unchanged)$/iu;
  if (!before.test(guard) && !after.test(guard)) return;
  const part = guard.replace(before, '').replace(after, '').trim();
  const neighbor = part.match(location)?.[0];
  if (!neighbor || sameControl(place, neighbor)) return;
  const rest = part
    .slice(neighbor.length)
    .trim()
    .replace(/^(?:as|at)\s+/iu, '');
  const keep = labelValue(rest);
  if (rest && (!keep || keep.tail)) return;
  cases[2] = [
    `对照改动前后的「${neighbor}」`,
    keep ? `该处仍显示「${keep.value}」` : '该处的文字保持原样',
    '相邻位置的文字被一并修改',
  ];
  return {
    signal: place,
    value: next.value,
    cases,
    guard,
    neighbor,
    ...(keep ? { keep: keep.value } : {}),
  };
}

// The profile owner names the one control whose expected text may vary.
// Matching text on its own says nothing about a selector's meaning.
export function bindText(
  profile: {
    taskLabel?: string | undefined;
    checks: { id: string; expect: string; when: string }[];
  },
  detail: string,
): { conflict?: string; value?: string } {
  const input = labelOutcome(detail);
  const place = profile.taskLabel;
  if (place && (!input || input.signal.toLowerCase() !== place.toLowerCase()))
    return {
      conflict:
        '这个项目仅为「' +
        place +
        '」配置了按需验证。请写清该位置及新文字，或查看建议并另选合适的项目方案。',
    };
  if (!input) return {};
  const guard = profile.checks.find((c) => c.id === 'web-guard')!;
  const result = profile.checks.find((c) => c.id === 'web-result')!;
  if (input.keep && input.keep !== guard.expect)
    return {
      conflict:
        '要求保留「' +
        input.keep +
        '」，项目保护项为「' +
        guard.expect +
        '」（' +
        guard.when +
        '）。请核对位置与方案。保护项不会自动更改。',
    };
  if (!place && input.value !== result.expect)
    return {
      conflict:
        '本次要求「' +
        input.value +
        '」，项目仍检查「' +
        result.expect +
        '」（' +
        result.when +
        '）。请改用对应方案，或在创建新方案时用 --task-label 指定可变的文字位置。',
    };
  return place ? { value: input.value } : {};
}
