const maxBytes = 8 * 1024 * 1024;
const formats = {
  html: 'HTML 网页',
  text: '纯文本',
  png: 'PNG 图片',
  pdf: 'PDF 文档',
  binary: '二进制文件',
};
const extensions = { html: 'html', text: 'txt', png: 'png', pdf: 'pdf', binary: 'bin' };
const periods = { 1: '1 小时', 24: '1 天', 168: '7 天' };
const everyone = '所有有权访问本工作的人（包括后续成员）';
const scopeOf = (info) =>
  info.recipient === null ? everyone : '仅审阅人 ' + info.recipient + ' 和分享者';
const sizeOf = (info) => formats[info.format] + ' · ' + info.size.toLocaleString('zh-CN') + ' 字节';
const same = (a, b, keys) => keys.every((k) => a[k] === b?.[k]);
const sameInfo = (a, b) =>
  b && Object.keys(a).length === Object.keys(b).length && same(a, b, Object.keys(a));
const problems = {
  STALE: '本工作已有变更，请刷新后重新核对。',
  ARTIFACT_MISMATCH: '文件与本版组件不一致，请核对清单。',
  EXPIRED: '有效期已过，请重新核对文件和期限。',
  QUOTA: '上传后会超过本工作 16 MiB 的上限。请先撤回不再需要的分享，过期或失效的制品仍占用容量。',
  DUPLICATE: '该组件已有分享，请先撤回原分享。',
  ASSIGNMENT: '审阅分派或成员授权已改变，请刷新后重新核对。',
  PENDING: '仍有未决操作，请先核对原操作。',
  NOT_FOUND: '制品已不可用，请刷新后核对分享和访问权限。',
  SAME_CONTENT: '这份构建已经交付过。分享当前版本请使用「分享制品」。',
};
// Canonical candidate identity is independent of the label, description and
// component order. Keep the complete manifest unchanged for explicit review.
async function readDelivery(file, sha256) {
  if (!file?.size || file.size > 1024 * 1024) throw Error('请提供不超过 1 MiB 的非空清单。');
  let value;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()));
  } catch {
    throw Error('无法读取 UTF-8 JSON 清单，请重新选择。');
  }
  const allowed = (o, fields) =>
    o &&
    typeof o === 'object' &&
    !Array.isArray(o) &&
    Object.keys(o).every((k) => fields.includes(k));
  const text = (s, max) => typeof s === 'string' && !!s.trim() && s.trim().length <= max;
  const hash = (s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
  if (
    !allowed(value, ['label', 'summary', 'configuration', 'components', 'preview']) ||
    !text(value.label, 240) ||
    !text(value.summary, 4000) ||
    !hash(value.configuration) ||
    !Array.isArray(value.components) ||
    !value.components.length ||
    value.components.length > 64
  )
    throw Error('请用 clinx capture 生成包含名称、摘要、配置及 1 至 64 个组件的成果清单。');
  if (value.preview !== undefined) {
    let url;
    try {
      url = new URL(value.preview);
    } catch {
      /* Show the same guidance for malformed URLs. */
    }
    if (
      typeof value.preview !== 'string' ||
      value.preview.length > 1500 ||
      !url ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !(
        url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
      )
    )
      throw Error('请使用不含账户、查询或片段的 HTTPS 或本机预览地址。');
  }
  const seen = new Set();
  const components = value.components
    .map((item) => {
      if (
        !allowed(item, ['id', 'source', 'recipe', 'artifact']) ||
        typeof item.id !== 'string' ||
        !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(item.id) ||
        seen.has(item.id) ||
        !hash(item.source) ||
        !hash(item.recipe) ||
        !hash(item.artifact)
      )
        throw Error('请核对清单中各组件的标识和三项摘要，标识不能重复。');
      seen.add(item.id);
      const { artifact, id, recipe, source } = item;
      return { artifact, id, recipe, source };
    })
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const identity = JSON.stringify({ components, configuration: value.configuration });
  const candidate = await sha256(new TextEncoder().encode(identity));
  return {
    candidate,
    delivery: { ...value, label: value.label.trim(), summary: value.summary.trim() },
  };
}

function encode(bytes) {
  // Avoid passing an entire file as function arguments on older browsers.
  if (bytes.toBase64) return bytes.toBase64();
  let raw = '';
  for (let i = 0; i < bytes.length; i += 16384)
    raw += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(raw);
}
function decode(data, size) {
  if (typeof data !== 'string' || data.length !== 4 * Math.ceil(size / 3)) throw Error();
  const raw = atob(data);
  if (raw.length !== size || btoa(raw) !== data) throw Error();
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
function saveFile(info, bytes) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  link.href = url;
  link.download =
    'clinx-' + info.component + '-' + info.artifact.slice(0, 12) + '.' + extensions[info.format];
  try {
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export function artifactPanel(result, ui) {
  const { work: w, content, artifacts, recipientEpoch } = result;
  const {
    user,
    target,
    h,
    date,
    button,
    field,
    popup,
    api,
    sha256,
    submit,
    requireReceipt,
    active,
  } = ui;
  const author = w.author === user.actor && user.roles.includes('contributor');
  const manager = author || user.roles.includes('owner');
  const enabled = user.artifacts === true;
  if (w.archived || !Array.isArray(artifacts)) return {};
  const canDeliver =
    enabled && !w.pending && w.goal.executor === user.actor && user.roles.includes('contributor');
  const combined = canDeliver ? button('交付并分享文件', () => share(true)) : null;
  const visible = content && (enabled || manager) && (artifacts.length || (enabled && author));
  if (!visible && !combined) return {};
  const box = h('section', 'card artifacts');
  box.dataset.artifacts = '';
  const current = () => (box.isConnected || combined?.isConnected) && active();
  const read = (path) => api(path, undefined, 15000);
  const path = 'works/' + encodeURIComponent(w.work);
  const hint = (s) => h('p', 'sub', s);
  const digest = (item) => h('p', 'artifact-hash', 'SHA-256 ', h('code', '', item.artifact));
  const title = h('div', 'line', h('h2', '', '本版制品'));
  box.append(title);
  if (enabled && author && !w.pending && w.goal.executor === user.actor)
    title.append(button('分享制品', share));
  if (w.pending && manager && artifacts.length)
    box.append(hint('验证仍待核对。撤回分享前请先核对原操作。'));
  if (!enabled) {
    box.append(hint('此服务已关闭制品上传和下载。仍可撤回已有的分享。'));
  } else if (!artifacts.length) {
    box.append(
      hint(
        w.pending
          ? '请先核对未决验证操作，再分享本版制品。'
          : '可以把本版清单中的组件文件发给审阅人，供对方下载后体验。',
      ),
    );
  } else {
    box.append(
      hint('下载前会核对文件与本版清单。只打开可信文件，下载不会记录体验或改变验收结果。'),
    );
  }

  // Re-read after confirmation or hashing. A different login, edition, assignment,
  // or grant can invalidate an otherwise matching file while the page is open.
  async function latest() {
    const [me, now] = await Promise.all([read('me'), read(path + '/result')]);
    if (!current()) return;
    if (
      !me?.team ||
      !me.artifacts ||
      !same(user, me, ['project', 'actor', 'epoch', 'projectExpiresAt']) ||
      !Array.isArray(me.roles) ||
      !user.roles.every((role) => me.roles.includes(role)) ||
      me.accessLimit?.expiresAt !== user.accessLimit?.expiresAt ||
      me.accessLimit?.work !== user.accessLimit?.work ||
      !same(w, now?.work, [
        'project',
        'work',
        'seq',
        'rev',
        'candidate',
        'window',
        'author',
        'assigned',
        'assignment',
        'archived',
      ]) ||
      now.evidence !== result.evidence ||
      !Array.isArray(now.artifacts) ||
      Math.min(me.accessLimit?.expiresAt ?? Infinity, me.projectExpiresAt ?? Infinity) <= Date.now()
    )
      throw Object.assign(Error(problems.STALE), { code: 'STALE', status: 409 });
    return now;
  }
  async function send(command, bytes) {
    try {
      if (bytes) await submit(command, 'artifacts/attach', encode(bytes));
      else await submit(command);
    } catch (e) {
      if (Object.hasOwn(problems, e.code)) e.message = problems[e.code];
      throw e;
    }
  }
  function share(delivering = false) {
    if (!current()) return;
    requireReceipt();
    const manifest = delivering ? field('成果清单（JSON）', '', { type: 'file' }) : null;
    const component = field('组件', '', { options: { '': '请选择本版组件' } });
    let proposed;
    function options(edition) {
      component.input.length = 1;
      component.input.value = '';
      component.input.disabled = !edition;
      if (!edition) return;
      for (const item of edition.components) component.input.add(new Option(item.id, item.id));
      if (edition.components.length === 1) component.input.value = edition.components[0].id;
    }
    options(delivering ? null : content);
    const file = field('制品文件', '', { type: 'file' });
    const format = field('文件格式', '', { options: { '': '请选择文件格式', ...formats } });
    const assigned =
      w.assigned &&
      w.assigned !== user.actor &&
      Number.isSafeInteger(recipientEpoch) &&
      recipientEpoch > 0;
    const scope = field('分享范围', assigned ? 'reviewer' : '', {
      options: {
        ...(assigned
          ? { reviewer: '仅当前审阅人 ' + w.assigned + ' 和分享者' }
          : { '': '请先分派或明确选择范围' }),
        work: everyone,
      },
    });
    const period = field('有效期', '1', { options: periods });
    const inputs = h(
      'fieldset',
      'artifact-inputs',
      manifest?.wrap,
      manifest
        ? hint(
            '先选本次构建的清单，再从中选择要分享的组件。请在可信环境用 clinx capture 生成清单。',
          )
        : null,
      component.wrap,
      file.wrap,
      hint('单个文件最大 8 MiB，每项工作共 16 MiB。原文件名和路径留在本机。'),
      h('div', 'row', format.wrap, period.wrap),
      scope.wrap,
      assigned
        ? null
        : hint('当前没有有效的审阅人。请先分派审阅，或明确选择让所有有权访问本工作的人下载。'),
    );
    const preview = h('div', 'artifact-preview');
    const status = h('p', 'sub');
    status.role = 'status';
    let checked;
    const { form, submit: confirm } = popup(
      delivering ? '交付并分享文件' : '分享制品',
      [
        hint(
          w.project +
            ' / ' +
            w.work +
            ' · 目标 r' +
            w.rev +
            (content ? ' · 当前版本 ' + content.label : ' · 首次交付'),
        ),
        delivering ? hint('确认后将同时提交整份清单和选定的一个文件。核对时不会上传。') : null,
        inputs,
        preview,
        status,
      ],
      '核对文件',
      async () => {
        if (!open()) return false;
        form.querySelector('.error').textContent = '';
        requireReceipt();
        if (!checked) {
          if (delivering && !proposed) throw Error('请先读取有效的成果清单。');
          const checkedDelivery = proposed;
          const item = (checkedDelivery?.delivery ?? content).components.find(
            (c) => c.id === component.read(),
          );
          const selected = file.input.files[0];
          if (!item || !selected || !Object.hasOwn(formats, format.read()))
            throw Error('请选好组件、文件和格式。');
          if (!selected.size || selected.size > maxBytes)
            throw Error('请选择非空且不超过 8 MiB 的文件。');
          if (!delivering && artifacts.some((a) => a.component === item.id))
            throw Error(problems.DUPLICATE);
          if (
            !delivering &&
            artifacts.reduce((sum, a) => sum + a.size, selected.size) > 2 * maxBytes
          )
            throw Error(problems.QUOTA);
          if (scope.read() !== 'work' && !(assigned && scope.read() === 'reviewer'))
            throw Error('请明确选择分享范围。');
          if (!Object.hasOwn(periods, period.read())) throw Error('请选择有效期，最长 7 天。');
          inputs.disabled = true;
          status.textContent = '正在本机核对文件…';
          let bytes, hash;
          try {
            bytes = new Uint8Array(await selected.arrayBuffer());
            hash = await sha256(bytes);
          } catch {
            throw Error('无法在本机读取或核对文件，请重新选择。');
          } finally {
            inputs.disabled = false;
            status.textContent = '';
          }
          if (!open()) return false;
          if (checkedDelivery !== proposed || selected !== file.input.files[0])
            throw Error('选择已变更，请重新核对文件。');
          if (bytes.length !== selected.size || hash !== item.artifact)
            throw Error('SHA-256 与本版组件不一致。文件未上传，请重新选择。');
          const limited = scope.read() === 'reviewer';
          const command = {
            type: 'attach',
            ...target,
            ...(proposed ? { ...proposed, window: 1 } : {}),
            project: w.project,
            publisher: user.actor,
            publisherEpoch: user.epoch,
            component: item.id,
            artifact: hash,
            size: bytes.length,
            format: format.read(),
            recipient: limited ? w.assigned : null,
            recipientEpoch: limited ? recipientEpoch : null,
            expiresAt: Date.now() + Number(period.read()) * 3600000,
          };
          const heading = h('h3', '', '已在本机核对，尚未上传');
          heading.tabIndex = -1;
          const edit = button(
            '返回修改',
            () => {
              checked = undefined;
              preview.replaceChildren();
              inputs.hidden = inputs.disabled = false;
              confirm.textContent = '核对文件';
              form.querySelector('.error').textContent = '';
              component.input.focus();
            },
            'ghost',
          );
          checked = { command, bytes, edit };
          preview.replaceChildren(
            heading,
            ...(proposed
              ? [
                  h(
                    'p',
                    'warning',
                    content
                      ? '更换版本会移除旧版的全部受管文件，已保存到设备的副本无法收回。新版必须重新验证和独立验收。'
                      : '首版交付后仍需要验证和独立验收。',
                  ),
                  h('h4', '', '完整交付清单 · ' + proposed.delivery.label),
                  hint('清单中的内容将对有权阅读本工作的人可见。仅下方选定的文件受下载范围限制。'),
                  h('pre', 'artifact-manifest', JSON.stringify(proposed.delivery, null, 2)),
                  h('p', 'artifact-hash', '新版本 ', h('code', '', command.candidate)),
                ]
              : []),
            hint(
              (proposed ? '' : '版本 ' + command.candidate.slice(0, 12) + ' · ') +
                '组件 ' +
                item.id,
            ),
            h('p', '', sizeOf(command)),
            digest(command),
            h('p', '', '分享范围　' + scopeOf(command)),
            h('p', '', '有效期　' + periods[period.read()] + '，至 ' + date(command.expiresAt)),
            hint(
              '分享范围只限制文件下载。有权阅读本工作的人仍能在历史记录中看到收件人、文件大小、有效期和撤回理由。',
            ),
            h(
              'p',
              'warning',
              '请检查文件内的凭据、个人信息和内部资料，确认可以分享。到期或撤回后，已下载的副本无法收回。',
            ),
            edit,
          );
          inputs.hidden = inputs.disabled = true;
          confirm.textContent = delivering ? '确认交付并分享' : '确认上传';
          heading.focus();
          return false;
        }
        const { command, bytes, edit } = checked;
        edit.disabled = true;
        status.textContent = '正在核对工作和接收人…';
        try {
          const now = await latest();
          if (!open()) return false;
          if (command.recipient && command.recipientEpoch !== now.recipientEpoch)
            throw Error(problems.ASSIGNMENT);
          if (
            !(command.delivery ?? now.content)?.components?.some(
              (c) => c.id === command.component && c.artifact === command.artifact,
            )
          )
            throw Error(problems.ARTIFACT_MISMATCH);
          if (Date.now() >= command.expiresAt) throw Error(problems.EXPIRED);
          preview.querySelector('h3').textContent = '已在本机核对文件';
          status.textContent = '正在上传，请等待回执。关闭窗口不会中止上传。';
          await send(command, bytes);
        } finally {
          edit.disabled = false;
          status.textContent = '';
        }
      },
    );
    const dialog = form.closest('dialog');
    const open = () => current() && form.isConnected && dialog.open;
    if (manifest) {
      manifest.input.accept = '.json,application/json';
      manifest.input.onchange = async () => {
        const choice = manifest.input.files[0];
        proposed = undefined;
        options(null);
        file.input.value = '';
        form.querySelector('.error').textContent = '';
        status.textContent = choice ? '正在本机核对清单…' : '';
        if (!choice) return;
        try {
          const next = await readDelivery(choice, sha256);
          if (!open() || choice !== manifest.input.files[0]) return;
          if (next.candidate === w.candidate)
            throw Error('组件和配置与本版相同。请使用「分享制品」或选择新的构建。');
          proposed = next;
          options(next.delivery);
          status.textContent =
            '已读取 ' +
            next.delivery.label +
            '，共 ' +
            next.delivery.components.length +
            ' 个组件。';
        } catch (err) {
          if (!open() || choice !== manifest.input.files[0]) return;
          status.textContent = '';
          form.querySelector('.error').textContent = err.message;
        }
      };
    }
    dialog.addEventListener(
      'close',
      () => {
        checked = undefined;
        proposed = undefined;
        if (manifest) manifest.input.value = '';
        file.input.value = '';
        form.remove();
      },
      { once: true },
    );
  }

  function detach(info) {
    if (!current()) return;
    requireReceipt();
    const reason = field('撤回理由', '', { rows: 3, max: 4000 });
    popup(
      '撤回分享',
      [
        h('p', '', info.component + ' · ' + sizeOf(info)),
        digest(info),
        hint(scopeOf(info) + '。撤回后不能再下载，已下载的副本无法收回。'),
        w.pending ? h('p', 'warning', '撤回会打断未决验证。请先核对原操作，不要自动重试。') : null,
        reason.wrap,
      ],
      '确认撤回',
      () => {
        if (!current()) return false;
        if (!reason.read()) throw Error('请填写撤回理由。');
        return send({
          type: 'detach',
          ...target,
          event: info.seq,
          component: info.component,
          artifact: info.artifact,
          reason: reason.read(),
        });
      },
    );
  }
  function matches(info, snapshot) {
    return (
      same(w, info, ['project', 'work', 'rev', 'candidate']) &&
      info.publisher === w.author &&
      Number.isSafeInteger(info.seq) &&
      info.seq > 0 &&
      info.seq <= w.seq &&
      Number.isSafeInteger(info.size) &&
      info.size > 0 &&
      info.size <= maxBytes &&
      Number.isSafeInteger(info.expiresAt) &&
      Object.hasOwn(extensions, info.format) &&
      ['available', 'expired', 'inactive'].includes(info.status) &&
      (info.recipient === null || typeof info.recipient === 'string') &&
      /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(info.component) &&
      /^[a-f0-9]{64}$/.test(info.artifact) &&
      snapshot.content?.components?.some(
        (c) => c.id === info.component && c.artifact === info.artifact,
      )
    );
  }
  function revisit(info) {
    const id = (v) => typeof v === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(v);
    if (!id(w.work) || !id(w.project) || !/^[a-f0-9]{64}$/.test(info.candidate)) return;
    const choices = [];
    for (const issue of result.issues ?? []) {
      if (
        !issue.resolved &&
        issue.reproduction?.scene?.component === info.component &&
        id(issue.id)
      )
        choices.push(['--issue ' + issue.id, '复验 · ' + issue.description]);
    }
    const hasIssue = choices.length > 0;
    for (const c of result.cells ?? []) {
      if (id(c.check) && id(c.combination))
        choices.push([
          '--check ' + c.check + ' --combination ' + c.combination,
          c.combination + ' · ' + c.criterion.when,
        ]);
    }
    if (!choices.length) return;
    const ids = choices.map(([_, name], i) => [String(i), name]);
    const selected = field('本次核对', '0', { options: Object.fromEntries(ids) });
    const preview = h('code', '');
    const notice = hint('');
    notice.role = 'status';
    const update = () => {
      preview.textContent =
        'clinx artifact revisit ' +
        w.work +
        ' --project ' +
        w.project +
        ' --event ' +
        info.seq +
        ' --candidate ' +
        info.candidate +
        ' ' +
        choices[Number(selected.input.value)][0];
      notice.textContent = '';
    };
    selected.input.onchange = update;
    update();
    const copy = button(
      '复制本机命令',
      async () => {
        if (!current() || Date.now() >= info.expiresAt) return;
        try {
          await navigator.clipboard.writeText(preview.textContent);
          notice.textContent = '已复制。请在获准的本机终端执行。';
        } catch {
          notice.textContent = '未能自动复制，请手动复制上面的命令。';
        }
      },
      'ghost',
    );
    return h(
      'details',
      'revisit-entry',
      h('summary', '', hasIssue ? '回到上次操作前' : '在本机试用这一版'),
      hint(
        '仅限已获准运行的可信独立 HTML。请在当前团队和项目的本机 CLI 环境设置 CLINX_BROWSER_EXECUTABLE。',
      ),
      selected.wrap,
      h('p', 'artifact-hash', preview),
      copy,
      notice,
      hint(
        '打开命令输出的私有链接，核对文件和操作后再运行。链接持有人可以代你操作，请勿转发。按 Ctrl+C 结束。',
      ),
    );
  }
  async function download(info, status) {
    if (!current()) return;
    status.textContent = '正在核验版本、文件大小和 SHA-256…';
    try {
      if (Date.now() >= info.expiresAt) throw Error();
      const response = await read(path + '/artifacts/' + info.seq);
      if (!current()) return;
      if (!sameInfo(info, response?.info)) throw Error();
      const bytes = decode(response.content, info.size);
      if ((await sha256(bytes)) !== info.artifact) throw Error();
      if (!current()) return;
      const now = await latest();
      if (!current()) return;
      if (
        !matches(info, now) ||
        !now.artifacts.some((a) => sameInfo(info, a)) ||
        Date.now() >= info.expiresAt
      )
        throw Error();
      saveFile(info, bytes);
      status.textContent = '文件与清单一致，已请求浏览器下载。';
    } catch (err) {
      if (!current() || err.staleSession) return;
      status.textContent = '';
      if (err.status === 401 || err.status === 403) throw err;
      throw Object.assign(
        Error('制品核验失败，未下载。请检查连接、有效期和访问权限，并刷新当前工作。'),
        { status: 409 },
      );
    }
  }
  for (const info of artifacts) {
    if (!matches(info, result)) {
      box.append(h('p', 'warning', '分享记录与本版不符，无法使用。请刷新当前工作。'));
      continue;
    }
    const badge = h('span', 'tag');
    const actions = h('div', 'actions');
    const status = h('p', 'sub');
    status.role = 'status';
    const row = h(
      'section',
      'entry artifact-item',
      h('div', 'line', h('h3', '', info.component), badge),
      h('p', '', sizeOf(info) + ' · ' + info.publisher + ' 分享'),
      hint(scopeOf(info)),
      hint('有效期至 ' + date(info.expiresAt)),
      digest(info),
      actions,
      status,
    );
    row.dataset.artifact = info.component;
    box.append(row);
    const canRead =
      enabled &&
      (info.recipient === null ||
        (info.recipient === w.assigned && [info.recipient, info.publisher].includes(user.actor)));
    if (info.status === 'available' && info.expiresAt > Date.now()) {
      badge.textContent = canRead ? '可下载' : '仅可管理';
      const get = button('核验并下载', () => download(info, status));
      if (canRead) actions.append(get);
      const guide = canRead && info.format === 'html' && !w.pending ? revisit(info) : null;
      if (guide) row.append(guide);
      function expire() {
        const left = info.expiresAt - Date.now();
        if (left > 0)
          setTimeout(
            () => {
              if (current()) expire();
            },
            Math.min(left, 60000),
          );
        else {
          badge.textContent = '已过期';
          get.remove();
          guide?.remove();
          status.textContent = '';
        }
      }
      expire();
    } else {
      badge.textContent =
        info.status === 'expired' || info.expiresAt <= Date.now() ? '已过期' : '已失效';
    }
    if (manager && info.status !== 'available')
      actions.append(hint('如需继续分享，请先撤回，再由交付者重新确认接收范围和有效期。'));
    if (manager) actions.append(button('撤回分享', () => detach(info), 'ghost'));
  }
  return { panel: visible ? box : null, combined };
}
