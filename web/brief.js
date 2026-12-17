import { analyzeDocument, compareDocument } from './document.js';

const kinds = { requirement: '要求', protect: '保护', question: '问题', context: '背景' };
const maxBytes = 512 * 1024;
const maxChosen = 24;
let nextId = 0;

function node(name, style, ...content) {
  const el = document.createElement(name);
  if (style) el.className = style;
  el.append(...content.filter((part) => part != null));
  return el;
}
const hint = (message) => node('p', 'sub', message);
const label = (title, control) => {
  control.setAttribute('aria-label', title);
  return node('label', '', node('span', '', title), control);
};
const announce = (style = 'sub') => {
  const el = node('p', style);
  el.setAttribute('aria-live', 'polite');
  el.setAttribute('aria-atomic', 'true');
  return el;
};
function button(title, run) {
  const el = node('button', '', title);
  el.type = 'button';
  el.onclick = run;
  return el;
}
function options(choices, value) {
  const el = node('select');
  for (const [key, name] of Object.entries(choices)) el.add(new Option(name, key));
  el.value = value;
  return el;
}
function heading(item) {
  return node(
    'span',
    'brief-line',
    '第 ' +
      item.line +
      ' 行' +
      (item.occurrences > 1 ? '（原文有 ' + item.occurrences + ' 处相同）' : ''),
  );
}
function original(item) {
  // The source is untrusted text. Never render its markup or follow its links.
  return node('bdi', 'brief-quote', item.quote);
}
function metadata(data) {
  return node(
    'div',
    'brief-meta',
    node('strong', '', '版本 ' + data.digest.slice(0, 12)),
    hint(
      data.lines +
        ' 行 · ' +
        data.bytes.toLocaleString('zh-CN') +
        ' 字节 · ' +
        new Date(data.readAt).toLocaleString('zh-CN', { hour12: false }) +
        ' 读取',
    ),
    data.omitted
      ? node(
          'p',
          'warning',
          '跳过 ' + data.omitted + ' 行。请单独核对代码块、超长内容和超过 256 条的行。',
        )
      : null,
    node('details', '', node('summary', '', '完整 SHA-256'), node('code', '', data.digest)),
  );
}

export function briefSummary(brief) {
  return node(
    'details',
    'brief-summary',
    node('summary', '', '已选需求原文'),
    metadata(brief),
    hint(
      '仅供核对。已选 ' +
        brief.items.length +
        ' 行，行号对应本次材料。范围和验收以确认过的工作目标为准。',
    ),
    ...brief.items.map((item) =>
      node(
        'div',
        'brief-item',
        node('div', 'line', heading(item), node('span', 'tag', kinds[item.kind])),
        original(item),
        item.answer ? node('p', 'brief-answer', '已决定　', item.answer) : null,
      ),
    ),
  );
}

function changes(previous, next, locate) {
  const report = compareDocument(previous, next);
  if (!report.changed) return hint('与原文档版本一致。仍需逐项选择本次要引用的内容。');
  const states = {
    same: '原位相同',
    moved: '位置变化',
    ambiguous: '多处相同，需核对',
    missing: '未找到原文',
    unread: '未能完整核对',
  };
  const list = node(
    'details',
    'brief-changes',
    node('summary', '', '核对原有的 ' + report.items.length + ' 条引用'),
    hint(
      '原版本 ' + previous.digest.slice(0, 12) + '。按原文逐行比对，原有选择与决定不会自动沿用。',
    ),
  );
  for (const change of report.items) {
    const prior = previous.items.find((x) => x.line === change.line);
    list.append(
      node(
        'div',
        'brief-item',
        node(
          'div',
          'line',
          node('span', 'caption', '原第 ' + change.line + ' 行 · ' + kinds[prior.kind]),
          node('span', change.state === 'same' ? 'tag' : 'tag warn', states[change.state]),
        ),
        original(prior),
        prior.answer ? hint('原决定　' + prior.answer) : null,
        change.currentLine
          ? button('查看新版第 ' + change.currentLine + ' 行', () => locate(change.currentLine))
          : null,
      ),
    );
  }
  list.open = true;
  return list;
}

function review(data, previous, onChange) {
  const prefix = 'brief-' + ++nextId + '-';
  const search = node('input');
  search.type = 'search';
  search.autocomplete = 'off';
  search.spellcheck = false;
  search.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) e.preventDefault();
  };
  const filter = options({ all: '全部', selected: '只看已选', ...kinds }, 'all');
  const count = announce();
  const notice = announce('error');
  const rows = node('div', 'brief-rows');
  const records = [];
  const invalidDecision = (value) =>
    !value ||
    value.length > 600 ||
    /[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(value.replace(/\t/g, ''));
  const selected = () => records.filter((row) => row.box.checked);
  const question = node('div', 'brief-question');
  function suggestQuestion() {
    const open = records.filter(
      ({ box, kind, answer }) =>
        kind.value === 'question' && (!box.checked || invalidDecision(answer.value.trim())),
    );
    const issue =
      open.find(({ box }) => box.checked) ??
      open.find(({ item }) =>
        /授权|权限|费用|扣款|退款|删除|发布|冲突|重复|permission|charge|delete|conflict/i.test(
          item.quote,
        ),
      ) ??
      open[0];
    question.hidden = !issue;
    if (issue)
      question.replaceChildren(
        node('strong', '', issue.box.checked ? '选中的问题还需要决定' : '先核对这个问题'),
        original(issue.item),
        button('定位第 ' + issue.item.line + ' 行', () =>
          locate(issue.item.line, issue.box.checked),
        ),
      );
  }
  function show() {
    const query = search.value.trim().toLocaleLowerCase();
    let visible = 0;
    let hiddenSelected = 0;
    for (const row of records) {
      const include =
        filter.value === 'all' ||
        (filter.value === 'selected' ? row.box.checked : row.kind.value === filter.value);
      row.element.hidden = !include || !row.item.quote.toLocaleLowerCase().includes(query);
      if (!row.element.hidden) visible++;
      else if (row.box.checked) hiddenSelected++;
    }
    count.textContent =
      '已选 ' +
      selected().length +
      ' / ' +
      maxChosen +
      ' 行' +
      (hiddenSelected ? '，其中 ' + hiddenSelected + ' 行被筛选隐藏' : '') +
      ' · 显示 ' +
      visible +
      ' / ' +
      records.length +
      ' 行';
    if (!visible) count.textContent += '。请调整筛选条件。';
  }
  function locate(line, answer = false) {
    search.value = '';
    filter.value = 'all';
    show();
    const row = records.find((entry) => entry.item.line === line);
    const control = answer ? row.answer : row.box;
    control.focus();
    control.scrollIntoView({ block: 'center' });
  }
  function changed() {
    notice.textContent = '';
    show();
    suggestQuestion();
    onChange();
  }
  search.oninput = show;
  filter.onchange = show;
  for (const item of data.items) {
    const box = node('input');
    box.type = 'checkbox';
    box.autocomplete = 'off';
    box.setAttribute('aria-label', '选用第 ' + item.line + ' 行');
    const quote = original(item);
    quote.id = prefix + item.line;
    box.setAttribute('aria-describedby', quote.id);
    const kind = options(kinds, item.kind);
    const answer = node('textarea');
    answer.rows = 2;
    answer.autocomplete = 'off';
    answer.spellcheck = false;
    answer.placeholder = '用一行写明本次采用的行为，最多 600 字';
    const decision = label('第 ' + item.line + ' 行的决定', answer);
    const badge = node('span', item.kind === 'question' ? 'tag warn' : 'tag', kinds[item.kind]);
    const preview = hint('');
    const extra = node(
      'div',
      'brief-extra',
      label('第 ' + item.line + ' 行的用途', kind),
      decision,
      preview,
    );
    const pick = node(
      'label',
      'brief-pick',
      box,
      node('span', '', node('span', 'line', heading(item), badge), quote),
    );
    const element = node('div', 'brief-item', pick, extra);
    function update() {
      extra.hidden = !box.checked;
      decision.hidden = kind.value !== 'question';
      badge.textContent = kinds[kind.value];
      badge.className = kind.value === 'question' ? 'tag warn' : 'tag';
      if (kind.value === 'question') preview.textContent = '尚未决定时请取消选用，或改为背景。';
      else if (kind.value === 'context') preview.textContent = '仅作参考，不生成验收项。';
      else if (item.when && item.expect)
        preview.textContent = '建议操作　' + item.when + '\n预期结果　' + item.expect;
      else preview.textContent = '请在确认工作目标时核对操作和预期结果。';
    }
    box.onchange = () => {
      if (selected().length > maxChosen) {
        box.checked = false;
        notice.textContent = '最多可选 ' + maxChosen + ' 行，请先移除一项。';
        return;
      }
      update();
      changed();
      if (element.hidden) filter.focus();
    };
    kind.onchange = () => {
      if (filter.value !== 'all' && filter.value !== 'selected') filter.value = 'selected';
      update();
      changed();
    };
    answer.oninput = () => {
      suggestQuestion();
      notice.textContent = invalidDecision(answer.value.trim())
        ? '请用一行纯文字写明第 ' + item.line + ' 行的决定，限 600 字。'
        : '';
      onChange();
    };
    records.push({ box, item, kind, answer, element });
    update();
    rows.append(element);
  }
  show();
  suggestQuestion();
  const element = node(
    'section',
    'brief-review',
    metadata(data),
    previous ? changes(previous, data, locate) : null,
    question,
    hint('逐行选用并确认用途。问题需写明决定。请先检查敏感内容和共享范围。'),
    node('div', 'brief-filters', label('搜索原文', search), label('筛选内容', filter)),
    count,
    notice,
    rows,
  );
  function read() {
    const picks = selected();
    if (picks.length > maxChosen) throw Error('最多可选 24 行，请先移除多余的行。');
    if (!picks.some(({ kind }) => kind.value !== 'context')) {
      locate((picks[0] ?? records[0]).item.line);
      throw Error('请至少选用一条要求、保护项或已决定的问题。');
    }
    const items = picks.map(({ item, kind, answer }) => {
      const { line, quote, hash } = item;
      const choice = { line, quote, hash, occurrences: item.occurrences, kind: kind.value };
      if (kind.value === 'question') {
        const value = answer.value.trim();
        if (invalidDecision(value)) {
          locate(line, true);
          throw Error(
            '请用一行纯文字填写第 ' + line + ' 行的决定，限 600 字。也可以改为背景或取消选用。',
          );
        }
        choice.answer = value;
      }
      return choice;
    });
    const { digest, bytes, lines, readAt, omitted } = data;
    return { digest, bytes, lines, readAt, omitted, items };
  }
  function suggest() {
    const choices = selected();
    const first =
      choices.find((x) => x.kind.value === 'requirement') ??
      choices.find((x) => x.kind.value === 'question' && !invalidDecision(x.answer.value.trim())) ??
      choices.find((x) => x.kind.value === 'protect');
    if (!first) return '';
    const value = first.kind.value === 'question' ? first.answer.value.trim() : first.item.quote;
    const plain = value
      .replace(/^(?:#{1,6}\s+|[-*+>]\s+|\d+[.)]\s+|\[[ xX]\]\s+)+/u, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/gu, '$1')
      .replace(/(\*\*|~~|`)(.+?)\1/gu, '$2')
      .trim();
    return [...plain].slice(0, 120).join('');
  }
  return { element, read, suggest, size: () => selected().length };
}

// Keep unselected lines, source paths and drafts inside this component. None
// of the controls has a form name and read() constructs a fresh allowlist.
export function briefPicker({ team, previous, onChange = () => {} } = {}) {
  const heading = node('summary', '', previous ? '对照新版文档' : '从文档选择需求');
  const details = node('details', '', heading);
  const summary = announce('sub brief-selection');
  const element = node('div', 'brief-picker', details, summary);
  const file = node('input');
  file.type = 'file';
  file.accept = '.md,.markdown,.txt';
  const paste = node('textarea');
  paste.autocomplete = 'off';
  paste.spellcheck = false;
  paste.rows = 3;
  paste.placeholder = '也可以在这里粘贴一段，行号按粘贴内容计算。';
  const status = announce();
  const selected = node('div', 'brief-loaded');
  let active,
    data,
    issue = '',
    pending = false,
    generation = 0;

  function state() {
    selected.hidden = !active || !upload.hidden;
    clear.hidden = !active && !pending && !issue && !paste.value;
    resume.hidden = !active;
    replacement.hidden = !active;
    summary.textContent = '';
    if (!selected.hidden) {
      const n = active.size();
      if (n)
        summary.textContent =
          '已选 ' +
          n +
          ' 行 · 版本 ' +
          data.digest.slice(0, 12) +
          '。将把所选原文、用途、决定、摘要及读取范围传给' +
          (team ? '团队' : '个人') +
          '工作区。';
      else summary.textContent = '请选用本次需要的行，或移除材料。';
    } else if (pending) summary.textContent = '正在本地读取…';
    else if (issue || paste.value || active) summary.textContent = '请先完成材料选择，或移除材料。';
    onChange();
  }
  function reset(retain) {
    generation++;
    pending = false;
    issue = '';
    status.textContent = '';
    file.value = '';
    paste.value = '';
    if (!retain) {
      active = data = undefined;
      selected.replaceChildren();
    }
    upload.hidden = retain;
    state();
    (retain ? replace : file).focus();
  }
  const clear = button('移除材料', () => reset(false));
  const resume = button('保留当前选择', () => reset(true));
  const replace = button('更换材料', () => {
    upload.hidden = false;
    state();
    file.focus();
  });
  const parse = button('解析粘贴内容', () => load());
  const replacement = hint('新材料解析成功后会清除当前选择和决定。');
  const upload = node(
    'div',
    'brief-upload',
    replacement,
    label('选择 Markdown 或 TXT 文件', file),
    label('粘贴需求原文', paste),
    node('div', 'line', parse, resume),
    status,
  );
  details.append(
    node(
      'div',
      'brief-panel',
      hint(
        '仅在此浏览器读取 UTF-8 文本，最多 512 KiB、8000 行。建议用途需要你确认。解析时不运行命令。',
      ),
      hint(
        '仅将选中的行和决定连同摘要、行号及读取范围用于' +
          (team ? '团队' : '个人') +
          '工作区分析。未选原文和文件名不会发送。',
      ),
      upload,
      selected,
      node('div', 'brief-controls', clear),
    ),
  );
  replacement.hidden = clear.hidden = resume.hidden = selected.hidden = true;
  async function load(input) {
    const id = ++generation;
    pending = true;
    issue = '';
    status.className = 'sub';
    status.textContent = '正在解析…';
    state();
    try {
      if (input && !/\.(?:md|markdown|txt)$/i.test(input.name))
        throw Error('请选择扩展名为 .md、.markdown 或 .txt 的文件。');
      if ((input ? input.size : paste.value.length) > maxBytes)
        throw Error('材料过大。请选择不超过 512 KiB 的内容。');
      const bytes = input
        ? new Uint8Array(await input.arrayBuffer())
        : new TextEncoder().encode(paste.value);
      if (generation !== id) return;
      const result = await analyzeDocument(bytes);
      if (generation !== id) return;
      if (!result.items.length)
        throw Error(
          '共 ' +
            result.lines +
            ' 行，跳过 ' +
            result.omitted +
            ' 行，没有可选内容。请核对代码块和超过 600 字的行。',
        );
      const next = review(result, previous, state);
      active = next;
      data = result;
      upload.hidden = true;
      selected.replaceChildren(next.element, replace);
      selected.hidden = false;
      paste.value = '';
      status.textContent = '';
      const target = next.element.querySelector('.brief-meta');
      target.tabIndex = -1;
      target.focus();
    } catch (error) {
      if (generation !== id) return;
      issue = /[\u4e00-\u9fff]/u.test(error.message)
        ? error.message
        : '读取失败，请确认文件可用，并在受信任的本机或 HTTPS 页面重试。';
      status.className = 'error';
      status.textContent = issue;
    } finally {
      if (generation === id) {
        pending = false;
        state();
      }
    }
  }
  file.onchange = () => {
    const input = file.files[0];
    file.value = '';
    if (input) void load(input);
  };
  paste.oninput = () => {
    generation++;
    pending = false;
    issue = '';
    status.textContent = '';
    state();
  };
  function read() {
    if (selected.hidden && !active && !pending && !issue && !paste.value) return undefined;
    details.open = true;
    if (selected.hidden) {
      if (pending) throw Error('仍在读取材料，请稍候。');
      (paste.value ? paste : file).focus();
      throw Error(
        issue || (paste.value ? '请先解析粘贴内容，或移除材料。' : '请选择新材料或保留当前选择。'),
      );
    }
    return active.read();
  }
  return {
    element,
    read,
    hasMaterial: () => !!(active || pending || issue || paste.value),
    suggest: () => (!active || selected.hidden ? '' : active.suggest()),
  };
}
