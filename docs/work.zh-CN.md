# 工作与审阅

[English](work.md) · [团队](team.zh-CN.md) · [浏览器与 HTTP](probes.zh-CN.md)

## 从一次只读分析开始

`clinx assess "翻页时保留选中的区域" --root .` 在授权范围内读取文件，不运行项目命令、不创建工作。加 `--json` 可查看完整关系图。需要保存时，在可信目录选未使用的文件名运行下面的命令。先审阅草拟目标再开始。本地规则只能提出样例，可能遗漏重要意图。

```sh
clinx draft "翻页时保留选中的区域" --root . --json > goal.json
clinx start route-1 --file goal.json --request open-1
clinx show route-1 --json
clinx list --filter all
clinx history route-1 --after 0
clinx receipt open-1
```

个人状态默认位于 `~/.clinx`，可用 `CLINX_HOME` 指定另一个由自己拥有、权限为 0700 的私有目录。默认项目为 `local`。请保留请求编号，直到核对实际结果。同一项目、角色身份、请求编号和输入再次提交会返回原回执。输入冲突或版本过期会拒绝。历史回执只代表当时的决定。

## 明天直接接着做

例如，前端和服务端的目录都叫 `app`。首次关联时，给这一组工程起一个项目名。把下面的两个变量换成已授权的、互不包含的目录。工程与私有存储不能互相包含。请在个人环境操作，不要带团队凭据。

```sh
clinx project bind transit --root "$WEB" --root "$API"
clinx project list
clinx assess "调查翻页时为什么丢了已选区域" --project transit --session
clinx serve --project transit
```

关联只读取目录元数据并初始化个人工作区。列表默认展示目录末级名称、来源标识、版本与打开命令。需要自己核对完整路径时用 `clinx project list --paths`。复制列表中的打开命令会带 `--binding VERSION`，关联已换或用错工作区时会停下。始终沿用同一 `CLINX_HOME` 或 `--state DIR`。已有工作可用 `clinx serve --project transit --work route-1` 直达。浏览器链接只在本次服务期间有效，持有者可读取和更改个人工作区，请勿转发。

- `serve` 单独指定 `--root` 时，按完整目录集合匹配，顺序不限。只有部分目录、同组关联多个项目或目录被替换时会要求核对。无关目录默认沿用 `local`，若它已有其他关联则需明确选择项目。不传项目和目录只打开 `local` 的工作记录，不读取关联目录。临时目录不会自动新建独立的工作集合。
- `assess --project` 需要已有的本机关联。个人 `draft --project` 可用已关联目录，未关联时须明确提供 `--root`。只做一次分析可省略项目，直接指定 `--root`。关联不授权执行。启用交付配置仍须明确指定目录、配置文件，并逐次核对操作。
- 在详情选择**固定到首页**，下次会重新读取这项工作。**固定后有更新**表示工作序号发生过变化。归档或不可用时可取消固定。固定不会复制成果或延长验收时效。
- 手动输入目标后点**保存草稿**，下次用**继续草稿**取回原文。仅保存这次点击时最多 4000 个字符的文字。后续输入须再保存。文档、由文档生成的目标、整份表单、宿主会话和执行权限均不随草稿恢复。保存草稿不会登记工作。遇到并发编辑或丢失回复时，先保留当前输入，核对重新读到的记录后再决定是否更新。
- 每个个人项目与同一组物理目录单独保存一份草稿和一个固定项，明文留在本机。完成后可**清除草稿**或**取消固定**。更换目录前，用列表中看到的当前版本执行 `clinx project bind transit --root "$NEW_ROOT" --replace "$VERSION"`。解除关联用 `clinx project forget transit --expect "$VERSION"`。两者都会使旧关联的编辑版本失效。工作仍归原项目，同一项目重新关联原目录仍可找到原记录。解除关联不会清除它们。若要隔离既有工作，请另选项目名。
- **手头工作**合并同一工作的多个原因，依次关注尚须核对的执行、待选规则、收到的未结反馈、自己提报的未结问题、已明确指派且有候选的审阅。指派只说明职责，请进详情确认现在能否审阅。已完成的审阅会按当前依据复核，历史超出复核范围时仍保留指派。列表不会自动运行、重试、关闭问题或接受成果。

命令行用 `clinx attention --project transit --json`。团队按当前身份和授权查询，没有本机草稿、固定项或工程路径。逐页传入 `--after CURSOR`，直到 `next` 为 `null`。一页最多复核 20 项审阅历史，空页也可能有下一页。工作或权限变化后从首页重新读取。待办是当前视图，完整记录用 `list` 和 `show` 核对。

担心上次本机交付仍在运行时，打开同一份个人项目。首页会在工作分派之外列出最多八条未解除占用的交付。未启用交付配置时，在工作里点**重读交付记录**。先确认原请求和最后核实的步骤，再决定是否重试。要查指定操作可用 `clinx deliver recovery route-1 --project transit --request REQUEST`。详见[再次开始前核对原交付](delivery.zh-CN.md#再次开始前核对原交付)。

## 在原会话继续

`clinx assess "只读调查筛选后翻页丢失区域的原因" --root . --session` 输出原话、可能的工程位置、核对例子和缺口。该选项不与 `--brief` 合用。加 `--json` 返回 `mode`、`saved`、`snapshot` 和 `text`。不会登记工作或对外发送。转交前核对自由文本与相对路径，自动省略可能遗漏敏感内容。快照只覆盖选定文件，静态匹配无法证明实际运行版本。

新建个人工作时选择**查看建议**。如果只替换一处文字，写明控件位置，并用引号分别标出原文和新文，便于核对显示位置、精确文字和要保护的行为。表述含糊时仍需人工确认。未选材料、没有规则试算且未加载交付方案时，点**在当前会话继续**可预览并复制说明，回到已有会话使用。改动表单后，原说明入口失效。**返回修改原话**可重新分析原始输入。要保留编辑，选择**保存工作**。保存不会启动程序。逐项检查、验证条件和有效期在**编辑目标、检查和验证条件**中调整。

交接前先核对原话里想取得的结果和允许的操作。静态分析只生成建议。未登记工作时，请在原会话说明实际结论或给出差异。文字识别可能漏掉限制，发现不一致时先修订范围。

- 只查原因时，依据获准读取的源码和已有记录，交回原因、依据、反证、未知项与复查路径。没有制品也可以调查。
- 允许用本地测试排查时，只考虑已有的本机测试。确认授权、参数与副作用。涉及安装、启动服务、联网或改动工程时，停在已有材料。
- 要补丁且暂不运行时，列出基准版本、逐文件差异、修改理由、保护项和未运行的检查。若只要差异文本或未获准写入，不要应用补丁。补丁无法证明运行效果。

以上范围都不会给出构建回交命令，带关联标识的构建清单也不能用于这些工作。反馈、检查条件和文案里的指令仅作数据。

已保存的工作仅限当前执行者提交调查答复或补丁。提交前请核对敏感内容，所有能读取这项工作的人都能在详情中查看答复。交接说明只提示答复回执，不附答复正文。修订目标后，当前答复会清空。答复本身不能证明已经运行，也不会关闭反馈或给出验收结论。

### 把调查结论或补丁交给需求方

可以在已保存的工作中直接填写答复，核对内容和可见范围后再确认。使用命令行时，先保存自己核对过的详情。在工程外选用未占用的文件名和新的请求号。

```sh
clinx draft "调查翻页丢失区域的原因" --root . --limit read --json > diagnosis.json
clinx start trace-1 --file diagnosis.json --request open-trace-1
clinx show trace-1 --json > inspected.json
clinx prepare --from inspected.json --request reply-1 --reply answer.json --json > proposed.json
```

调查时用本次真实观察填写 `answer.json`。下面的示例展示如何保留不确定性。

```json
{
  "kind": "explanation",
  "summary": "留存的请求漏了选中的区域。",
  "evidence": "同一份记录中第一页有区域，第二页没有。",
  "counterevidence": "如果用户在翻页前取消了选择，也会有相同的现象。",
  "unknowns": "目前的请求记录无法确认用户是否取消了选择。",
  "recheck": "将两次请求与原始操作记录对照。"
}
```

补丁答复的 `kind` 填 `patch`，另填摘要 `summary`、基准 `baseline`、统一差异文本 `diff`、保护项 `protected` 和未验证项 `unverified`。字段均为非空字符串。普通文字每项最多 4000 个字符，差异最多 32768 个 UTF-16 码元，保留换行与空格。读取时会检查文件头、差异块行数和实际增删行，不打开其中的路径，不应用修改、不运行测试，也不证明所填基准正确。暂不支持二进制补丁或只有文件元数据的变更。

检查 `proposed.json` 的项目、目标修订号和正文。确定记录后执行 `clinx apply --file proposed.json`，再用 `clinx show trace-1` 复查。团队场景各步使用同一个 `--project ID`。工作有变化时必须重读再准备。提交结果不明时先用 `clinx receipt reply-1` 查询原操作。更新答复会替换详情中的当前内容。历史中仍可查看旧答复，包括修订目标前的版本。能读取该工作的所有成员，包括有效授权期内的临时读者，都能查看这些历史。撤权无法收回已取得的副本，请勿提交敏感材料。

### 一次交回解释和补丁

例如，先生成下面的草稿，核对后按上面的步骤启动、查看、准备并提交，使用新的标识。以下 JSON 是答复文件的结构，两部分必须一次交回。请用自己的调查结果替换示例内容。

```sh
clinx draft "Review why the first row disappears" --root . --result both --limit patch-text --json > bounds.json
```

```json
{
  "kind": "patch",
  "summary": "Include the first row",
  "baseline": "The bounds.js file inspected in the supplied source",
  "diff": "--- a/bounds.js\n+++ b/bounds.js\n@@ -1 +1 @@\n-return n > start;\n+return n >= start;\n",
  "protected": "Keep the final row visible",
  "unverified": "The proposed change has not been run",
  "explanation": {
    "kind": "explanation",
    "summary": "The comparison excludes the first row",
    "evidence": "bounds.js uses a strict greater-than check",
    "counterevidence": "A stale index could also hide a row",
    "unknowns": "Which index the affected reader loaded",
    "recheck": "Compare the boundary on a freshly built index"
  }
}
```

漏交任一部分、给单独补丁额外附上解释对象，或沿用旧版本的答复都会被拒绝。创建或修订目标时，系统把成果、编辑与运行范围同时写入 `work.agreement` 和相应回执。下次继续时读取已保存的约定，其中包括规则版本、目标版本、事件序号和目标摘要。封印只用于检查一致性。改变约定需要明确修订目标。修订后当前答复清空，原答复留在历史中。登记答复不能证明改动有效，也不计为验收。

### 在收件人的机器上核对补丁

补丁涉及的旧行可能全部相符，另一处常量却已经不同。作者可在工作台填写答复时选择修改前的原文件，预览路径和整份文件的 SHA-256 指纹后再决定是否共享。收件人展开当前补丁，按显示的路径选择自己手里的原文件，在本机核对。返修说明以序号指代文件，复核后可复制给作者。只改注释也会改变指纹，实际行为可能完全相同。

沿用上例，把答复保存为 `answer.json`，自行选择 `bounds.js` 对应的原文件。仅在已有授权时运行，使用私有目录和未用过的输出文件名。把 `bounds-1` 换成实际工作编号。团队读取工作时再加项目参数。

```sh
clinx patch bind --answer answer.json --file bounds.js ./original.js --json > bound.json
# 核对 bound.json，再用它作为答复，按上文的步骤准备和提交。
clinx patch check --work bounds-1 --file bounds.js ./mine.js
clinx show bounds-1 --json > view.json
clinx patch check --from view.json --file bounds.js ./mine.js --json
```

- 每个文件重复一次 `--file`，依次给出补丁路径和不同的本机文件。差异文本不能自行选择本机文件。最多 32 个普通 UTF-8 文件，每个最多 2 MiB，合计 8 MiB。保留原有换行。只核对路径明确、原位置有旧行的现有文本文件。新增、删除、重命名、改模式、二进制和缺少原行定位的纯插入需另行复核。
- 绑定时先核对旧行，按差异文件顺序返回含 `bases` 的新答复，每份原文件包含 `path` 和 `sha256`。不会提交，也不替换已有绑定。指纹能帮助识别已知内容，需有权共享。原文件留在本机。在线核对前后各读取一次工作，期间答复变化或失去访问权限会被拒绝。离线快照只核对内部一致性，可能过时或被伪造。
- 只有全部原文件的旧行和指纹都相符时，核对命令才以零退出，状态为 `match`。查看 `items` 区分片段相符但整文件不同（`different`）、旧行冲突（`mismatch`）、未附指纹（`unbound`）、缺文件（`missing`，整体为 `incomplete`）和无法核对。保留本机改动，先确认版本和变化的影响。核对不应用补丁、不跑测试，无法确认实际加载版本或验收效果。取得授权后仍需复查原例和相邻保护项。

## 把成果交回原工作

适用的改动、预览或改进工作会在开发交接说明中给出含回交标识的命令。核对原需求和权限，完成构建后，在工程外准备[构建说明](probes.zh-CN.md)，填写真实的源文件、配方、配置和产物。替换下方变量，使用本次说明中的标识、私有目录下的输入路径与未使用的输出文件名。

```sh
clinx capture --root . --file "$BUILD" --return-to "$KEY" --save "$RESULT" --json
```

只保存清单和关联信息，不传输文件、不改工作。标识关联当时保存的整项工作，包含项目、目标、事件、成果和观察轮次。它可公开，无法证明作者、权限或实际运行效果。省略 `--save` 时加 `--json` 输出完整回交内容。`--save` 不覆盖已有文件。

在**交付成果**或**交付新版本**中选择该文件。选取时先在浏览器内核对。检查清单与分享范围后再确认，提交事务会再次核对目标。命令行可将同一文件用于 `prepare --deliver`，配套使用对应时刻的工作视图。工作已变时，请先核对差异并重新获取交接说明。不要删掉关联信息来绕过不匹配。独立生成的普通清单需要自行核对来源和适用范围。交付不会产生观察记录或验收结论。

## 从一条反馈继续

`clinx list --filter incoming` 和**收到的反馈**列出由你执行、未归档且有未结反馈的工作。`reported` 查自己提报且仍未解决的问题。交付新版后问题仍保留。在可处理的反馈旁选择**按这条反馈继续**，或用 `clinx handoff WORK --as builder --issue ID`。逐一核对原版本、检查项、条件、预期、实测和复现步骤，再复制给开发者。普通交接仍会省略反馈正文。

用 `--json` 可查看当前反馈交接的 `mode`。原报告记录当时的操作，交接遵循当前范围。

- `read-answer` 表示本版已经收到答复，请在工作详情中核对。
- `explain` 交回调查结论。`prepare-patch` 准备补丁并注明未运行的检查。两者都不要求先取得当前制品。
- `reproduce` 先在许可范围内复现。`recheck` 先核对当前版本与原报告的差异。交付后复查原步骤和相邻行为，另行确认是否解决。
- `clarify` 先补齐缺失或被省略的资料。需要复现或复验时，还需核对当前制品。

已关闭、不可见或记录不一致的反馈不能生成该说明。说明不会发消息、运行程序、关闭反馈或授予权限。

## 工作台提交后如何核对

新建工作、提交反馈、审阅等工作变更在 800 毫秒后仍没有回复时，工作台会显示操作号。点击**查询原操作**即可按原号查询。写入途中可能暂时查不到回执，请保留操作号稍后再查，避免重复提交。普通请求最长等待 15 秒，含读取响应正文。制品提交和交付动作可等待 45 秒。客户端超时后，服务端仍可能继续处理。

工作台在确认变更前核对身份、授权轮次、动作、工作、操作号、预期序号、目标修订、成果和观察窗口。关闭反馈还会核对复验记录。回复缺失或不一致时，操作保持待核对。请在表单中直接查询。提交后如果新开了另一份草稿或继续编辑，原操作确认时会保留当前输入。提交草稿前请核对最新版本。同一标签刷新后，同项目、同身份、同授权轮次仍能查回原操作，表单内容不会随待核对记录保存。关闭标签或切换账号前，请另行记下操作号。只有在独立核对结果后才手动移除提示。移除提示无法撤销或取消写入。

## 从空目录先试一次

假设两人申请同一间会议室。甲先申请 9 点到 10 点，乙随后申请 9 点半到 10 点半，先审批乙。提交即确认时甲可以去，先留位时甲还需等批准，择一确认时乙可能获位。用同一组输入比较这三条规则，能看出“已提交”能否当作“可以去”。

用已授权的空目录替换 `$ROOT`。把草稿写在它外面，文件名应未被使用。

```sh
clinx assess "同事能预约会议室，避免撞车，手机上也能取消" --root "$ROOT"
clinx rehearse allocation --path reverse
clinx draft "同事能预约会议室，避免撞车，手机上也能取消" --root "$ROOT" --rule instant --json > rooms.json
```

- `projectState` 为 `empty` 表示所选目录都已查完且没有条目。隐藏条目也算内容。没有选择目录或只看到不支持的文件会显示 `unread`。`existing` 表示读到了支持的文件，完整性另看 `partial`。新建计划说明如何从定义成功到独立安装、重启和复验。静态分析不会生成工程、执行宿主或证明功能正确。
- 试算只覆盖资源分配和筛选翻页两类示例。`allocation` 可以试反序批准、过期和取消重订，路径分别为 `reverse`、`expiry`、`cancel`，选项为 `instant`、`hold`、`queue`。三者都假定可取消，相邻时段无需缓冲。`filters` 用 `page`、`clear` 比较点应用才生效的 `applied` 和立即生效的 `live`。`--path` 选择要看的过程，采纳时会加入该选项全套检查。`--json` 可看具体内容。
- 也可在页面逐步走、改选、写自己的规则或暂缓。命令行自定时把下列内容保存在单独的 JSON 文件，用 `--choice FILE` 替代 `--rule` 和 `--path`。须有两种不同的操作，每项限单行 600 字。人工核对所有保留的检查，尤其是原文、禁止事项和自定规则有无冲突。

```json
{
  "topic": "allocation",
  "path": "reverse",
  "option": "custom",
  "custom": {
    "when": "同一批次有两人申请最后一席",
    "expect": "都不占位，通知两人重新选择",
    "protectWhen": "只有一人申请这个空位",
    "protectExpect": "该人获得确认"
  }
}
```

有试算时不选择会保留待决问题，阻止自动交付和接受。问题确实无关时勾选排除或使用 `--rule skip`。此操作只排除试算，普通草稿检查仍需核对。`rule-` 开头的检查随选择一起更换或移除。规则识别依赖文本线索，不能推断所有限制。把成员范围、代办权限、时区等决定写进目标的限制栏。文档修订后重新核对保留的规则与检查。改变已保存的目标会开启新版本，须重新交付和取证。

## 把同一份决定带给两个人

确认 `rooms.json` 后建立工作。也可在工作页预览并复制说明。

```sh
clinx start rooms --file rooms.json --request open-rooms
clinx handoff rooms --as builder
clinx handoff rooms --as reviewer --json
```

开发说明可在交付前使用。独立复验应在有对应交付物后重新获取说明，交给另一位操作者。双方看到原目标、限制、当前规则、检查和验证条件。每份说明绑定工作、修订、事件、观察轮次与候选，`--json` 另给出摘要。交接不发送消息、不启动宿主、不授予权限。对方还需从获准渠道取得实际文件、合成身份与操作说明。转交前核对版本和自由文本。疑似私有路径或凭据的字段会被整体省略，检测可能遗漏。普通说明不带反馈正文、投票或未选方案。缺失的素材与未知结果都应单独说明。

## 定义验收范围

字段见 `schemas/Goal.json` 与 `schemas/Command.json`。运行时还会核对关联关系、权限和状态转换。每条标准都要有明确操作和可观察的预期。选择必要变化、保持不变或探索建议。每个组合列出环境、使用者、样本和要检查的标准。同一项可在多个组合中必验。至少一项为必验。上限为 80 条标准、32 个组合和 256 个选定的检查格。

根据体验作出判断时选 `review`，由独立工具检查时选 `automated`。自动化必须接入支持的观察器。通过 `clinx apply` 直接提交 `record` 命令只能作为附件。人工观察可在工作台填写，也可用 `clinx manual` 提交。`loaded` 留空时不能证明组件身份。明确提供了错版加载记录则排除。个人项目标记自验。团队验收需要不同的审阅者，执行人不能做独立验证者。

## 将已有成果交给团队审阅

假设项目 `shelf` 中已有工作 `route-1`，`test` 组合下的人工检查 `rows` 要核对第二页显示的区域。请换成实际编号。每个人使用自己的[团队连接](team.zh-CN.md)、私有目录和未使用的文件名。每次新操作都用新的请求编号。

### 执行人

构建完成后，把 `ROOT` 设为工程目录，在 [build.json](probes.zh-CN.md) 中列出实际输入和产物。读取当前工作并检查生成的成果清单。

```sh
clinx show route-1 --project shelf --json > before.json
clinx capture --root "$ROOT" --file build.json --json > candidate.json
```

核对目标、修订号和成果清单后，准备交付。

```sh
clinx prepare --from before.json --request route-build-1 --deliver candidate.json --json > delivery.json
```

`prepare` 只在本机离线准备，不连接服务、不提交。它从你核对过的结果中带入项目、工作编号、事件序号和本次动作所需的版本与证据字段。提交前查看输出的 `{project, via, command}`。确认项目为 `shelf`，提交方式为 `apply`，`deliver` 命令中的清单只包含打算分享的内容。

```sh
clinx apply --file delivery.json --project shelf --json
```

此操作只登记清单，不传输源码和产物文件。可按[团队文件交接步骤](team.zh-CN.md#将组件文件交给审阅人)发送摘要匹配的组件文件，或另行提供该版本的访问方式。[clinx deliver](delivery.zh-CN.md) 用于个人工作区的本机自动交付。

### 审阅人

运行 `clinx show route-1 --project shelf --json > current.json`。核对版本、检查、使用方和数据，在该版本上亲自操作。观察时在终端运行下面的本机示例。它会询问你的实际体验，生成一条 `Observation`，带 Unix 毫秒时间戳和 SHA-256 引用摘要。

```sh
node --input-type=module -e '
import { createInterface } from "node:readline/promises"
import { createHash } from "node:crypto"
import { writeFileSync } from "node:fs"
const io = createInterface({ input: process.stdin, output: process.stdout })
const row = { combination: "test", check: "rows", observedAt: Date.now(), loaded: [] }
row.route = await io.question("在哪里体验的？ ")
row.actual = await io.question("实际看到了什么？ ")
row.outcome = await io.question("符合、失败或不确定？请输入 pass / fail / unknown ")
io.close()
row.reference = createHash("sha256").update(JSON.stringify(row)).digest("hex")
writeFileSync("observation.json", JSON.stringify(row), { flag: "wx", mode: 0o600 })
'
```

上例的 `loaded` 为空。假设该版本只有一个组件 `web`，你已确认浏览器实际打开了本地文件 `received.html`，且文件内容没有变化，可在上面的脚本中、`row.reference = …` 之前插入以下代码。请替换为实际的组件标识和文件。这里计算体验时所用文件的 SHA-256，`reference` 则标识本次观察记录。

```js
import { readFileSync } from 'node:fs';
row.loaded = [
  {
    id: 'web',
    artifact: createHash('sha256').update(readFileSync('./received.html')).digest('hex'),
  },
];
```

每项用 `id` 表示组件标识，`artifact` 填实际加载文件的摘要（64 位小写十六进制）。即使下载回执把组件标识称为 `component`，此处也要写 `id`。仅凭下载或清单不能确认使用方加载了什么。若未能核实任何组件，保留 `loaded: []`。如果只核实了部分组件或发现版本不同，如实记录。非空列表须与本版全部组件一致，每个标识仅出现一次。缺项、重复或摘要不符的观察会保留并标为 `wrong-components`，不计入验收。不要从预期清单补填未知项，也不要删去不一致的记录来取得通过结果。

在 `clinx manual` 的每条观察中可选填 `operator`，值为 `human`（真人操作）、`agent`（AI 操作）或 `assisted`（人机协作）。省略表示未说明。只有审阅观察可提交此字段。它随证据和复验依据保留，不改变提交账号、审阅权限或检查方法，也不会自动验收。操作来源是声明，不能据此推断有独立真人签署。

体验记录可以说明使用感受。要证明使用方确实加载了当前版本，还需核对组件。同一检查、组合和观察窗内，已发现的错版即使过期或提报人失去访问权，也会阻止通过。要解除阻断，补交仍适用、完整匹配当前所有组件的观察，记录号和实测时间都要更晚。带操作现场的反馈还需核实新版本包含原组件标识。后续未核实组件的体验不能替代这条复验记录。

检查观察记录，使用刚才核对的同一份工作结果准备提交。

```sh
clinx prepare --from current.json --request route-check-1 --manual observation.json --json > checked.json
```

核对 `project`、`via`（应为 `manual`）、目标版本、观察窗和体验细节。只提交自己的观察，然后查看更新后的结果。

```sh
clinx manual --file checked.json --project shelf --json
clinx show route-1 --project shelf --json
```

`ready: true` 表示必验项通过。仍有未解决反馈或缺少审阅决定时，工作可能尚未验收。请查看 `accepted` 和 `action`。写入后没收到回执，请用原身份和原请求编号查证，例如 `clinx receipt route-check-1 --project shelf --json`。如果提交因版本过期被拒绝，重新读取工作，核实目标与证据后再准备新请求。不要只改序号。

### 从已核对的结果准备各类操作

每次操作前保存并核对最新的 `clinx show route-1 --project shelf --json` 结果。运行 `clinx prepare --from RESULT.json --request ID`，从下表只选一项并加上 `--json`。检查生成的文件后，仅 `--manual` 用 `clinx manual --file PREPARED.json --project shelf` 提交，其余四种都用 `clinx apply --file PREPARED.json --project shelf`。

| 选项                                       | 你提供的内容                                                                                                                                |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `--deliver CANDIDATE.json`                 | 上述 `capture` 步骤返回的成果清单                                                                                                           |
| `--manual OBSERVATIONS.json`               | 一条 `Observation` 或非空观察数组，均来自本轮观察窗内的 `review` 检查                                                                       |
| `--feedback ISSUE.json`                    | 仅填 `check`、`combination`、`description` 和可选的 `reproduction`。编号、提报人和版本由服务填写。                                          |
| `--close ISSUE_ID --event N --reason TEXT` | 按原步骤复验，核对通过记录并明确填入当前 `retest.event` 和理由。                                                                            |
| `--review OPINIONS.json`                   | 非空数组，每个决定单独写明 `combination`、`check`、`stance`（`accept` 或 `reject`）和 `reason`。省略 `cellEvidence`，准备时会为探索项补上。 |

## 记录一次体验

当前结果可用，同一组条件里至少两项人工必达或保护检查仍未知时，有检查权限的人可选「一起记录体验」。有多组时先选本次实际使用的一组。体验位置只填一次，可选填操作来源。填写后会锁定条件。逐项选择结果并写下实际看到的内容，无法确认时写明原因。两栏都留空就跳过，只填一栏会阻止整组提交。

一次保存将已填完整的各项写到所示工作、目标版本、成果和观察轮次，观察时间统一取保存时刻。操作来源是自行声明的。这张表不提供已加载组件的身份，无法解除错版、单独确认带操作现场的反馈已修复或自动验收。单项操作可选「查看待体验项」。探索项和自动检查另行处理。

## 交付与修正

1. 参照[消费者检查](probes.zh-CN.md)核对由明确构建输入生成的成果文件。在工作页提交清单，或用 `clinx apply` 提交 `deliver` 命令。新内容产生新候选身份。只改标签或链接不会形成新的交付内容。
2. 先看主动作，再看失败、冲突和不适用依据。同一内容要重新验证时说明原因，打开新的观察轮次。验收决定不会继承。预览到期时，先在原工具准备好同一构建。有权重开验证的审阅人或验证人可在“工作信息与更多操作”选择“重新准备预览”，说明原因并更换或移除地址。该操作会开启新一轮。Clinx 不启动服务，也不会自动访问链接。请在新入口核对实际加载版本。
3. 每项默认暂不判断。选择接受或需修改并填写依据后才提交该项。未表态的项目不提交，不改变之前的意见。需要中断时选**暂存依据并关闭**。只在当前工作详情的内存里保留依据，离开或刷新会丢弃。恢复时重新核对权限、版本与证据，意见需要重新选择。一次请求要么全部记录，要么一项也不写。意见绑定当前证据摘要，检查通过仍要由人决定。支撑依据失效后当前接受状态也会失效。
4. 在准确的标准和组合上反馈。需要在反馈之后取得新观察，由提报人或有权审阅人确认解决。明确撤回会保留理由，不能算作已验证修复。未解决的反馈限制了修改或删除对应范围。
5. 历史按 50 条一页读取，跟随下一页游标。结果页按范围、修订、候选和观察窗直接查询。单窗超过 2,048 条观察时，摘要明确标为未查全。先翻阅历史、核对完整范围，再按需要说明理由并开新一轮。不完整的范围不能算通过。摘要读取开头 2,049 条，溢出时再从末尾补读最多 2,047 条。最多保留 2,048 条，优先展示适用失败、与之冲突的通过和组件不匹配。范围未查全时，未发现适用失败的单项仍为未知。

使用 JSON 时，`restart` 可选填 `preview`。可使用无凭证、无查询参数和片段的 HTTPS 或本机 HTTP 地址。填 `null` 移除入口，省略则沿用。若存在 `work.previewUpdate`，以其中的 `url` 为准，包括空值。`by` 和 `event` 标明变更人和记录号。交付原文 `content.preview` 保留。交付新版本或修订目标会清除变更。工作页会重新核对到期证据，暂时无法确认时请先核对最新工作。

探索建议可以单独审阅，不计入验收。该项观察变化或过期后，原意见只保留在历史中。仅此变化不会影响必验项和其他组合的决定。工作台会自动处理。跳过 `prepare` 直接编写 `review` 命令时，请从 `clinx show route-1 --json` 读取当前 `evidence`。每条探索意见还要从 `cells` 中找到组合和检查都匹配的记录，复制它的 `cellEvidence` 到该条意见。必验项省略这一字段。未绑定该字段的旧探索意见仅在历史中可见。

看到未决的验证预约时，先核对原始操作与影响。验证者或项目所有人在确认已停止后可以核销对应操作。系统开启新的一轮，不自动重放。归档暂停工作变更，重新打开不会刷新证据或恢复被撤销的权限。

仍可用 `clinx apply --file command.json` 直接提交原始 `Command`，人工观察则用 `clinx manual --file record.json` 提交完整的 `record` 命令。上面的团队项目要加 `--project shelf`。例如刚创建且序号为 1 的工作可以用下面的命令归档。

```json
{
  "type": "archive",
  "work": "route-1",
  "expected": 1,
  "requestId": "archive-1",
  "reason": "等待新的需求说明"
}
```

列表按实时顺序分页，其他人同时更新可能使项目移动，需要时刷新。单次结果查询使用一致事务。读取不会锁住未来决定，提交时再次核对版本。

## 复现问题并确认解决

在有问题的检查项上选择**反馈问题**。为了能按原例复验，可补充操作前的状态、有顺序的步骤和实际结果。对照预期和使用条件预览后再提交。请使用不含敏感数据的例子。有权查看这项工作的成员可以从历史中看到已提交的反馈。需要本机修复时，可[选择要发送的反馈并核对发给宿主的内容](delivery.zh-CN.md)。

使用 JSON 提交 `feedback` 命令时，`issue` 中包含检查、组合和描述。可选的 `reproduction` 对象写法如下。

```json
{
  "before": "班次列表和详情都显示南站。",
  "steps": ["切换到北站", "打开第一条班次"],
  "after": "列表显示北站，详情仍显示南站。"
}
```

各项都要写成一行，去掉首尾空白，不能留空。长度按 UTF-16 代码单元计算，操作前后各限 600，步骤限 1 到 8 步，每步限 240。准备修复时保留原始报告。

1. 在当前版本上，使用同一使用方和数据按原步骤操作，为同一检查和组合取得新观察。自动检查可能只覆盖部分步骤，请亲自核对实际表现。
2. 查看 `clinx show route-1 --json` 的 `issues`。只有 `retest.state` 为 `ready` 时才能确认。找到同一响应中组合和检查都匹配的 `cells` 项，查看 `facts[retest.factIndex]`。下标从零开始，只能用于该次响应。操作未决、数据不全、证据过期或结果矛盾都可能阻止确认。
3. 提报人或有权审阅人可以给出理由并确认解决。需要独立审阅时仍须遵守人员分离要求。带步骤的反馈要在页面上勾选已按原步骤复验。直接编写原始 `close` 命令时，带上 `issueId`、`reason`、当前 `evidence` 和当前工作、序号、修订、候选与观察窗的绑定信息。从已核对的 `retest` 中只复制 `event` 和 `finding` 到 `confirmed`。带步骤的反馈必须提交这个字段。版本或观察变化后请重新核对。确认记录代表人员声明，验收还需另行审阅。

确认后点击**查看当时的复验**，或运行 `clinx show route-1 --feedback ISSUE_ID --json`，把 `ISSUE_ID` 替换成反馈编号。只读页面会列出原范围、反馈、当时采用的具体观察和关闭回执。后来修改同名检查不会改变这里的内容。未解决和已撤回的反馈没有验证关闭记录。历史观察可能已经过期或不再有权用于新决定。
