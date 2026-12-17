import { checkPatch, patchPaths } from './patch-check.js';

const incomplete = '请先核对全部原文件，或清除选择后只交回补丁。';
const advice = {
  different: '请核实片段外变化是否影响补丁，仅在有影响时更新差异。',
  mismatch: '请复核对应行的原文和版本，按约定范围修订差异。',
  unbound: '请确认生成补丁的基线，方便时附上原文件指纹。',
};
const results = {
  match: '整文件指纹与原文片段均相符',
  unbound: '原文片段相符，未声明整文件指纹',
  different: '原文片段相符，整文件指纹不同',
  mismatch: '原文片段不符',
  missing: '还没选择文件',
  unsupported: '无法比较，请检查文件格式和大小',
};

export function declaredBases(h, bases, preview) {
  const list = h(
    'details',
    'brief-picker',
    h('summary', '', '原文件指纹 · SHA-256 · ' + bases.length + ' 个文件'),
  );
  list.open = preview;
  for (const { path, sha256 } of bases)
    list.append(h('p', 'artifact-hash', path, h('br', ''), h('code', '', sha256)));
  return list;
}

// Refer only to the submitted patch by ordinal. Do not interpolate local filenames,
// hashes, file contents, errors, or even the sender's free-form instructions.
function repairNote(w, items) {
  const lines = [
    '请先核对答复标识。若工作记录已变，请停止并读取最新答复。保留本机改动，不要改写文件。',
    '项目 ' +
      w.project +
      ' · 工作 ' +
      w.work +
      ' · 目标 r' +
      w.rev +
      ' · 答复 #' +
      w.reply.event +
      ' · 工作记录 #' +
      w.seq,
    '答复 SHA-256 ' + w.reply.digest,
  ];
  for (const [state, suggestion] of Object.entries(advice)) {
    const positions = items.flatMap((item, i) =>
      item.state === state ? [i + 1 + (item.line ? '（第 ' + item.line + ' 行）' : '')] : [],
    );
    if (positions.length)
      lines.push('文件 ' + positions.join('、') + ' · ' + results[state] + '。' + suggestion);
  }
  return lines.join('\n');
}

export function patchReview({ h, button, answer, work, verify, editor, diff }) {
  const author = Boolean(editor);
  const title = author ? '附上原文件指纹（可选）' : '在本机核对补丁基线';
  const heading = h('summary', '', title);
  const rows = h('div', '');
  const status = h('p', 'sub');
  status.role = 'status';
  const extra = h('div', 'artifact-preview');
  const run = button(author ? '核对并附上指纹' : '核对本机文件', compare);
  const reset = button('清除选择', () => clear('已清除选择和核对结果。'), 'ghost');
  const panel = h(
    'details',
    'brief-picker',
    heading,
    h(
      'div',
      'brief-panel',
      h(
        'p',
        'sub',
        author
          ? '逐个选择生成差异前的文件。全部原文片段相符后，可随答复共享补丁路径和整文件指纹。'
          : answer.bases
            ? '按补丁路径逐个选择本机文件，核对整文件指纹和原文片段。'
            : '答复未声明原文件指纹，只能核对原文片段。',
      ),
      h('p', 'sub', '选择的文件仅在本页读取，不上传或改写。最多 32 个，每个 2 MiB，合计 8 MiB。'),
      rows,
      h('div', 'actions', run, reset),
      status,
      extra,
    ),
  );
  let entries = [],
    serial = 0,
    selected;
  function invalidate(message) {
    serial++;
    selected = undefined;
    heading.textContent = title;
    status.textContent = message;
    extra.replaceChildren();
    const error = editor?.closest('form')?.querySelector('.error');
    if (error?.textContent === incomplete) error.textContent = '';
    for (const entry of entries) entry.result.textContent = '';
  }
  function clear(message = '') {
    invalidate(message);
    for (const { input } of entries) input.value = '';
  }
  function render(message = '') {
    clear(message);
    rows.replaceChildren();
    const value = author ? diff.value : answer.diff;
    const paths = value.length <= 32768 && patchPaths(value);
    run.hidden = reset.hidden = !paths?.length;
    if (!paths?.length) {
      entries = [];
      rows.append(
        h(
          'p',
          'warning',
          value.trim()
            ? '这份差异无法逐文件核对。需要同一路径的文本改动和可定位的原文片段。仍可审阅差异原文。'
            : '请先填写统一差异文本。',
        ),
      );
      return;
    }
    entries = paths.map((path, i) => {
      const input = h('input', '');
      input.type = 'file';
      input.autocomplete = 'off';
      input.onchange = () => {
        const count = entries.filter(({ input }) => input.files.length).length;
        invalidate('已选 ' + count + ' / ' + paths.length + ' 个文件，请核对。');
      };
      const result = h('p', 'sub');
      rows.append(h('label', '', h('span', '', i + 1 + ' · ' + path), input), result);
      return { input, path, result };
    });
  }
  if (author)
    editor.addEventListener('input', (e) => {
      if (e.target.tagName !== 'TEXTAREA') return;
      const changed = entries.some(({ input }) => input.files.length);
      if (changed) clear('答复已编辑，已移除选择和指纹。');
      if (e.target === diff && (panel.open || entries.length)) render(status.textContent);
    });
  panel.ontoggle = () => {
    if (panel.open && !entries.length) render();
  };
  async function compare() {
    invalidate('正在核对…');
    const ticket = serial;
    const current = () => serial === ticket && panel.isConnected;
    const files = new Map();
    const source = author ? { diff: diff.value } : answer;
    const picked = entries.map(({ input }) => input.files[0]);
    if (!picked.some(Boolean)) {
      status.textContent = '请先按路径选择原文件。';
      return;
    }
    if (
      picked.some((file) => file?.size > 2 * 1024 ** 2) ||
      picked.reduce((sum, file) => sum + (file?.size || 0), 0) > 8 * 1024 ** 2
    ) {
      status.textContent = '文件过大，未读取。每个最多 2 MiB，合计最多 8 MiB。';
      return;
    }
    try {
      for (const [i, file] of picked.entries()) {
        if (file) files.set(entries[i].path, new Uint8Array(await file.arrayBuffer()));
        if (!current()) return;
      }
      const checked = await checkPatch(source, files);
      files.clear();
      if (!current()) return;
      if (!author && (!(await verify()) || !current())) return;
      const { state, items, bases } = checked;
      for (const [i, item] of items.entries()) {
        const result = entries[i].result;
        const matches = item.state === 'match' || (author && item.state === 'unbound');
        result.className = matches
          ? 'tag good'
          : item.state === 'mismatch'
            ? 'tag bad'
            : 'tag warn';
        result.textContent =
          (matches && author ? '原文片段相符' : results[item.state]) +
          (item.line ? ' · 第 ' + item.line + ' 行' : '');
      }
      if (author && bases && bases.length === entries.length) {
        selected = { bases, picked, diff: source.diff };
        heading.textContent = '已附上 ' + bases.length + ' 个原文件指纹';
        status.textContent = '所选文件的原文片段均相符。请在交回前核对将共享的指纹。';
        extra.append(declaredBases(h, bases, true));
        return;
      }
      status.textContent =
        {
          match:
            '所选文件均匹配。接下来请对照原需求和保护项审阅差异。匹配不代表补丁可应用或已通过验收。',
          unbound: '原文片段相符，无法确认整文件是否一致。请作者确认补丁基线。',
          different: items.some((item) => item.state === 'mismatch')
            ? '原文有差异，请按标出的位置核实版本和本地改动。'
            : '请核实片段外变化是否影响补丁。整文件不同也可能只是注释变化。',
          incomplete: '仍缺少文件，请补齐后再核对。',
          unsupported: '无法完成核对，请检查格式和大小。',
        }[state] + (author ? ' 未附上指纹。' : '');
      if (!author && ['different', 'unbound'].includes(state)) {
        extra.append(
          h(
            'p',
            'sub',
            '复制到原会话请作者核实。说明只含工作与答复标识、文件序号、核对结果和建议。',
          ),
          button('复制返修说明', async () => {
            if (!current() || !(await verify()) || !current()) return;
            try {
              await navigator.clipboard.writeText(repairNote(work, items));
              if (current()) status.textContent = '已复制返修说明，答复变化后请重新核对。';
            } catch {
              if (current()) status.textContent = '复制失败，请检查剪贴板权限。';
            }
          }),
        );
      }
    } catch {
      if (current()) invalidate('无法读取或核对所选文件，请重新选择。');
    }
  }
  return {
    panel,
    clear,
    take(value) {
      if (!entries.some(({ input }) => input.files.length)) return;
      if (
        !selected ||
        selected.diff !== value ||
        entries.some(({ input }, i) => input.files[0] !== selected.picked[i])
      ) {
        panel.open = true;
        run.focus();
        throw Error(incomplete);
      }
      const { bases } = selected;
      clear('返回编辑后需重新选择文件并核对指纹。');
      return bases;
    },
  };
}
