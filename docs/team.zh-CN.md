# 团队审阅

[English](team.md) · [工作](work.zh-CN.md) · [恢复](operations.zh-CN.md)

## 管理员准备

为服务准备独立的空 PostgreSQL 数据库。使用能操作 public 架构的可信运维账户，在其私有环境设置 `CLINX_DATABASE_URL`。数据库直连用户可以绕过应用改写记录，普通成员设备不应持有该连接。首次初始化会在所选库内建表。

```sh
clinx team init --project transit --actor lead --json
```

私下保存返回的所有者凭证，变更授权时通过 `CLINX_TOKEN` 提供。避免记录终端输出或把凭证放在命令参数中。通过可信渠道分别交给每位成员自己的凭证。启动服务只需要数据库连接。

```sh
clinx team member --project transit --actor maker --epoch 0 --roles contributor --json
clinx team member --project transit --actor qa --epoch 0 --roles reviewer,verifier --json
clinx team member --project transit --actor observer --epoch 0 --roles reader --json
clinx team serve --project transit --port 8134
```

每次授予的身份仅属于一个项目。默认各角色都能读取本项目全部工作历史。所有者管理授权，还可以交接审阅、修改范围、归档工作、核对已经停止的操作。贡献者创建工作，由指定执行者交付。验证者可以在可信操作机上运行已批准的消费检查。审阅者可记录人工观察，只有指定审阅者能作出决定。共享目标必须独立审阅，执行者不能验证或签收本人的交付。账号对应的实际身份由团队另行核实。

要轮换凭证，使用当前授权序号再次执行 `team member`。每次变更序号加一。例如 `clinx team revoke --project transit --actor qa --epoch 1` 撤回首次授权。原授权下提交的观察和意见不再生效。所有者本人的权限必须由另一名所有者更改。已进入事务的读取仍可能返回当时的快照。后续读写重新校验成员身份。撤权无法收回已导出的副本，也不会撤销外部操作。

## 成员操作

服务仅监听 IPv4 回环接口，同机可做私有测试。团队联网时需部署自管的 HTTPS 反向代理，服务端将 `CLINX_PUBLIC_ORIGIN` 设为无尾斜线的准确外部来源，原样保留外部 Host、Origin 与 Authorization 请求头。转发整个站点根路径，关闭缓存，限制请求频率，避免日志记录凭证、正文和私有地址。使用独立站点。服务尚未内置 TLS 终止、单点登录和目录同步。

用浏览器打开服务地址，输入本人凭证。凭证保存在当前标签页的会话存储中，共用设备上请主动退出。固定版本链接不含凭证，访问人需要项目权限。工作或证据有变化时，先看原始清单与差异，再选择是否打开当前版。交接时展开工作操作，指定下位审阅人或留空退回可认领列表，填写理由。旧意见保留在历史中。分回原审阅人也不会恢复旧决定。

打开“我反馈的问题”，或运行 `clinx list --filter reported --project transit`，找出你提报后仍有问题未解决的在办工作。审阅人交接或交付新版本后仍可找到。打开工作时，你尚未解决的反馈会排在反馈区最前。换了版本仍需复验。你在该工作上的反馈全部关闭或撤回后，工作会移出此列表。已归档工作另列。`mine` 仍按当前审阅人筛选。

命令行使用本人 `CLINX_TOKEN`，本机测试用下方来源，正式团队用批准的 HTTPS 来源。不设置 `CLINX_DATABASE_URL`。选择未使用的文件名，开始前审阅草案。草案读取自己的本地工程。工作命令仅发送指定数据。

```sh
export CLINX_TEAM_ORIGIN=http://127.0.0.1:8134
clinx draft "Keep the district selected on the next page" --root . --project transit --json > team-goal.json
clinx start route-1 --file team-goal.json --request open-1 --project transit
clinx list --filter all --project transit
clinx show route-1 --project transit
clinx history route-1 --project transit
clinx receipt open-1 --project transit
```

成员还可以调用 `apply` 和 `manual`。远程接口不能启动自动化检查、管理操作、研究写入或本机命令。普通 JSON 请求上限为 2 MiB。文件上传走单独的接口和大小限制。成员 CLI 拒绝重定向、超过 32 MiB 或耗时超过 20 秒的回复。提交后没收到回复时，先用原身份和请求编号查回执，再决定是否重试。

## 从个人工作区分享一次交付

个人版的固定链接仅在本机服务开启期间可用。在当前交付上选择**交给团队复验**，填写目的地、提交者、可选的独立审阅人、公开目标、操作和预期，准备一项新的团队工作。这个表单支持一组人工复验条件，观察有效期为 24 小时。多组条件、自动检查或其他有效期请使用下面的文件格式。

先在本机预览全部发送字段，无需凭证，也不向团队发请求。将计划下载到私有目录。文件含来源工作编号，请留在本机。使用界面显示的命令、同一工作区和实际文件名。项目参数指定个人来源项目，目的地写在文件里。核对完整内容和摘要后再批准。批准后团队可复验同一份构建。分享不会上传应用，也不提供运行环境的权限。需另行安排访问并把目标工作编号交给审阅人。要传实际文件请用下方的文件分享功能。

个人环境中取消设置 `CLINX_TEAM_ORIGIN` 和 `CLINX_DATABASE_URL`。在 `share.json` 单独编写团队目标。示例假设个人工作 `route-1` 已有交付。下方目的地仅用于获准的同机测试。

```json
{
  "origin": "http://127.0.0.1:8134", "destination": "transit", "work": "route-2",
  "from": "route-1", "requestId": "review-2", "label": "District selection",
  "summary": "Review the second page using public test rows.",
  "goal": {
    "title": "District selection", "detail": "Select East and request the next page.",
    "finish": "preview", "restrictions": ["Use the approved test dataset"],
    "executor": "maker", "reviewer": "qa", "freshnessSeconds": 86400, "independent": true,
    "checks": [{"id":"rows","subject":"web","when":"Turn to page two","expect":"Every row belongs to East","method":"review","category":"required"}],
    "combinations": [{"id":"test","environment":"staging","consumer":"browser","data":"districts-v1","checks":["rows"]}]
  }
}
```

```sh
clinx share --file share.json --json
clinx share --file share.json --approve "$REVIEWED_DIGEST" --json
```

预览不需要凭证，不向团队发请求。核对 `send` 的全部内容，包括组件名和各项摘要。将这份预览返回的摘要赋给 `REVIEWED_DIGEST`，设置目标贡献者的 `CLINX_TOKEN` 后再批准。个人工作序号或发送内容变化都会使批准失效。团队工作及交付在同一事务内创建。重复同一输入返回原回执。个人目标、备注、依据、反馈、源码、原摘要、原预览和决定保留在本地。需要随交付说明的未解决问题，请明确写入审阅过的文案。团队重新独立验证。不会持续同步，也不会转移宿主权限。

## 将组件文件交给审阅人

登记和 `share` 传递制品清单。需要把对应文件一并交给审阅人时，管理员可用 `clinx team serve --project transit --port 8134 --artifacts` 启动服务。服务默认关闭上传和下载。反向代理只为上传接口预留 11 MiB 的 JSON 请求空间，考虑 base64 增量并限制并发。数据库和备份都要保密。可信操作员直连数据库时可以独立运行这些命令，不受 HTTP 开关控制。预览会显示由连接实际使用的地址、数据库和角色生成的指纹。

在团队工作页，指定的交付者选择组件和文件，在本机预览摘要，确认目的地、下载范围和有效期。**发送完成后**再复制本版固定链接。审阅人打开链接，登录后核验并下载。旧链接只能查看历史清单。服务不会执行文件或把文件作为网页直接呈现。格式由交付者声明。只在合适的环境中打开可信文件。摘要一致能确认文件内容，审阅人仍需实际操作消费端并单独记录结果。

### 同时登记新版本和分享文件

首次交付或换版时，在团队工作页选择**交付并分享文件**。选择 `clinx capture` 生成的清单和实际组件文件。核对清单全文，包括预览地址和说明，确认哪些旧分享会移除、谁可以下载新文件。确认后，新版本、一个文件和一条回执一起写入。写入失败时旧版本保持原样。未解决的反馈会保留，新版本需要重新验证和审阅。

命令行可以保存待核对的计划。以下示例假设工作已经创建，清单对应新版本。先执行第一条命令，核对目标服务、授权、下载范围、期限、清单、组件摘要和对旧版本的影响。确认后将计划的 `digest` 赋给 `REVIEWED_DIGEST`，再执行第二条命令。该操作已包含新版本登记，无需单独提交一次清单。

```sh
clinx artifact preview route-1 --project transit --delivery candidate.json --component web --file ./route.html --format html --plan review.json --json
clinx artifact send route-1 --project transit --plan review.json --file ./route.html --approve "$REVIEWED_DIGEST" --request route-build-2 --json
```

计划文件请使用新的私有路径。文件包含完整预览和用户提供的清单文字，请勿在文案中写入本机路径、密钥或隐私信息。命令不会在计划中保存所选文件的路径、文件内容或团队凭证。保存计划时省略 `--until`，有效期固定为预览后的一小时。第二条命令会再次核对批准摘要、实际文件、工作和当前授权。未收到回执时，先用 `clinx receipt route-build-2 --project transit` 核对原操作。

### 为已经登记的版本分享文件

以下示例假设已交付组件 `web`，其产物摘要与 `route.html` 一致。交付者预览并核对后，带上同一个截止时间和已核对的 `digest` 发送。用上传回执的 `seq` 或 `artifacts[].seq` 设置 `FILE_EVENT`。接收者用自己的身份执行 `show` 和 `save`，交付者或所有者用自己的身份执行 `withdraw`。

```sh
until_ms=$(node -p 'Date.now()+3600000')
clinx artifact preview route-1 --project transit --component web --file ./route.html --format html --until "$until_ms" --json
clinx artifact send route-1 --project transit --component web --file ./route.html --format html --until "$until_ms" --approve "$REVIEWED_DIGEST" --request route-file-1 --json
clinx show route-1 --project transit --json
clinx artifact save route-1 --project transit --event "$FILE_EVENT" --file ./received.html
clinx artifact withdraw route-1 --project transit --event "$FILE_EVENT" --reason "Review finished" --request retire-file-1
```

- 每个组件限一个文件，大小为 1 字节至 8 MiB。每项工作最多 16 MiB，过期和失效的文件仍占容量。格式可选 `html`、`text`、`png`、`pdf` 或 `binary`。保存时使用新路径，CLI 拒绝覆盖已有文件。原文件名和路径留在本机，文件内容本身可能含隐私信息。
- 默认仅交付者与指定审阅人可下载。交接或授权轮换会使定向分享失效，交还原审阅人也不会恢复。请先撤回再重新预览。如需允许**现在和今后所有能读取该工作的人**下载，须显式选择该范围，或在预览和发送时都加 `--audience work`。仅更换审阅人不会影响该范围。工作读者可在历史中看到分享信息和撤回理由。所有者即使无权下载定向文件也可以撤回。
- 截止时间使用未来七天内的 Unix 毫秒时间戳。到期后无法再下载。撤回、更换交付版本、修订目标或归档工作都会移除受管文件。此前的备份、传输中的内容和已保存副本无法收回。仅重开验证窗口会保留文件。验证未决时撤回可能中断结果提交，继续前先核对原操作。上传后未收到回执，先用 `clinx receipt route-file-1 --project transit` 核对。

### 从收到的文件回到原操作

试用已获准在本机运行的可信独立 HTML。比如，审阅人勾选「只看有货」，再点「苔绿」，实际却显示赤红色样。新版到达时，审阅人可以恢复筛选，亲自点击「苔绿」，再核对色样。只在团队 HTML 分享可用时使用。也可以沿用原有工具独立核对。

1. 保留自己的团队连接和项目身份。把 `CLINX_BROWSER_EXECUTABLE` 设为获准的本机 Chromium 可执行文件绝对路径，也可以使用 `--browser`。在工作页的「本版制品」里展开「在本机试用这一版」，选择检查和使用组合，复制本机命令。它带有分享事件号和 `--candidate` 预期版本，不含凭证。也可按下方示例替换标识。首次默认视口为 390 × 844 CSS 像素，宽高分别允许 320–1440、320–1200。
2. 打开终端输出的回环私有链接。`--json` 返回 `url` 和 `port`。持有链接的人可用你的身份操作，禁止分享。刷新导致私有标识丢失时用原链接重新打开。最迟 30 分钟或授权、文件到期时结束，按 Ctrl+C 可提前停止。检查来源、环境和文件摘要。仅在主动选择运行或恢复后执行文件脚本。
3. 可以直接点画面中的按钮、复选框及关联文字，也可以用操作列表，切换下拉选项请使用列表。建议的下一步只高亮，不移到列表首位。登记和反馈入口在展开的步骤之前。点选只用于定位可操作的控件，反馈和恢复均使用已确认的控件名称与状态。最多八步。遇到问题，填写操作前状态和实际结果，预览后再提交。该工作的读者都能看到反馈，包括视口、版本、组件、分享编号、控件名称与所选状态。收件范围可能大于原文件的分享范围。截图留在本机。不要提交敏感内容，必要时改用脱敏的普通反馈。
4. 换版后打开新版工作页，选择「回到上次操作前」，核对原反馈并使用新的分享编号。`--issue` 沿用原检查项、组合和视口。恢复会从空白浏览器上下文开始，按名称和状态重做除最后一步外的操作。**亲自完成最后一步**，确认原数据仍然可比。选错对象或控件改名时重新核查，不能用不同步骤直接登记原问题已解决。
5. 单一组件的网页或体验类审阅检查可以由符合独立性要求的审阅人登记观察。仅在当前环境、视口和样本能支持本项判断时选择通过。提交前复查当前画面与控件。原操作一致且这条观察是有效通过依据时，原报告人或获权审阅人可另行核对并关闭反馈。整项验收仍需独立决定。自动检查和多组件消费需要另行验证。收到未确认提示时先查原请求回执，不要重提。
6. 预览正文可滚动，底部的确认区保持可见。提交观察后可以展开“查看本次回执”。结束时页面列出本次已确认的操作、工作记录号和相关依据，便于对照原反馈。会话结束后回到工作页核对持久记录。仅凭未核实加载版本的体验，不能关闭带操作现场的反馈。可选择操作来源，未填时显示“未说明”。该信息由提交者声明，不核验实际操作者身份。关闭前可用“引用观察”填入本次复验的记录号，已有理由不会改写。仍需逐项核对、勾选确认并审阅预览后提交。

```sh
clinx artifact revisit palette --project transit --event 2 --check color --combination local --width 375 --height 812
clinx artifact revisit palette --project transit --event 4 --issue ISSUE_ID
```

仅支持独立 UTF-8 HTML、当前视口内名称唯一且可用的原生按钮、复选框和单选下拉框。按名称和原选项文本核对，不重放文字输入、坐标或自由脚本。每次操作限时，最多 120 个候选控件、60 个可选动作、4 MiB 截图。外部依赖、导航和弹窗不受支持。离线 Chromium 不能隔离不可信代码。重新加载同一份 HTML 也不能保证时间、随机数或业务数据相同。工作内容、权限或分享变化时，返回工作页重新选择。已看到的内容无法撤回。

## 限制访客只访问一项工作

工作创建后，团队所有者可单独授予阅读或审阅权限。将未来截止时刻的 Unix 毫秒数放入 `EXPIRY`。在可信管理连接上为每位访问者使用不同身份。

```sh
clinx team member --project transit --actor guest --epoch 0 --roles reviewer --work route-1 --expires "$EXPIRY" --json
```

到期或撤回前，单项授权可访问该工作的完整历史及后续变化。请先核对全部历史是否适合分享。审阅分派另行操作，也可以留空由成员认领。该身份无法访问其他工作、项目研究或管理操作。可用当前授权序号执行 `team revoke` 提前撤回。到期后，原观察及决定不再计入。可见标签页约每 15 秒以及切回时检查成员身份。离线副本和已有预览需要单独控制。

## 授权到期与人员交接

给非所有者的全项目授权可以加 `--expires`，值为未来的 Unix 毫秒时间。单项授权仍需同时提供 `--work` 和 `--expires`。所有者由另一位所有者明确变更。到期后服务拒绝新访问，旧观察和意见不再支撑当前决定。重新授权会产生新序号。浏览器按本机时间清屏，恢复前台时再次检查。休眠或时钟偏差会延迟清屏，权限由服务端核对。

```sh
clinx team member --project transit --actor visiting --epoch 0 --roles reviewer --expires "$UNTIL" --json
clinx team impact --project transit --actor visiting --json
```

所有者使用直连运维环境，在轮换、撤回或成员到期前后运行 `team impact`，可查看当前授权序号和待核对事项，不返回凭证、工作正文或意见原文。每页按工作编号扫描至多 25 个未归档事项，即使 `items` 为空也要用 `--after` 传回 `next`，直到它为 null。成员状态变化时从首页重新检查。同时修改的工作须另行刷新。

1. 先用 `operation` 回查未决操作，核对原效果。已撤权也不能直接重放。
2. 将 `review` 对应的审阅交接给合适的人。对 `execute` 对应的执行工作检查进度，需要换人时由有权人修订目标。新修订要重新交付和核验。
3. 由有权审阅者复验 `openFeedback`。单页反馈超过 1,000 条时，`feedbackTruncated` 表明计数仅是下限，需逐项查看历史。
4. `observations` 和 `opinions` 只统计当前候选、修订和观察轮次。`recorded` 为已有记录数，`sameGrant` 仅表示授权序号仍匹配。打开结果页核对实际适用性和验收结论。

此命令只读。历史归档、外部操作、已导出材料、研究和独立备份需要分别核对。
