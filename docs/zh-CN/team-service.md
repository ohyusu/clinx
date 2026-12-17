# 团队服务：使用、部署与恢复

[English](../en/team-service.md)

团队服务让开发者和审阅者共同查看需求、需求修订、候选成果引用、决定与反馈。开发、
代理会话、执行权限和原始核验证据仍由各自的本地环境管理。服务使用独立的私有数据
目录，不需要接入开发者的源码工作区。

每个数据目录代表一个共享工作区。每名成员使用独立发放的凭证。服务能够记录哪个
已配置成员凭证发起了操作；它不提供 SSO 身份认证，也不验证成员标签是否对应某个真人。

接手、交接、本地工作台关联、候选发布与反馈采纳的完整路径见
[团队交付与个人工作台](team-workflow.md)。

## 从产品创建或接入团队

运行 `clinx open`，在团队页面创建团队或接入已有团队。创建会建立持久团队目录和
首位维护者，在本机私有文件中保存凭据，并保存核验过的连接。浏览器通过一次性入口
进入团队，返回的连接列表不包含已保存凭据。创建团队不要求先配置代码工程。

这样创建的团队服务跟随当前本地 clinx 实例运行。重启后点击打开团队，继续使用原
团队身份与已保存端口；地址被其他进程占用时会报告冲突，不擅自换成另一个服务。
需要同事随时访问的稳定地址时，采用下方独立自托管部署。

接入已有团队时，填写 HTTPS 来源地址和自己的成员凭据；本地 HTTP 仅在明确启用
回环访问时接受。产品先核验身份并保存精确预览，再保存同一份连接。响应不明时，
使用原请求 ID 核对，不能变成第二个团队或连接。凭据不进入浏览器草稿。

## 项目、共用资源与交付内容

团队项目是长期组织边界，项目中的工作关联真实共享需求 ID。移动工作同时核对两边
项目版本，归档保留记录和历史。团队里的来源标识是逻辑 ID，不是某个人的本地路径。

当前有效且角色为 `maintainer`、`contributor` 或 `reviewer` 的成员可以创建资源。
资源作者、指定成员维护者或团队维护者在仍具有可写角色时可编辑和归档；`viewer` 始终只读，
即使曾经创建或负责该资源也不能修改。新指派的维护者必须是同团队有效且非 viewer 的成员。
不可变的 `createdBy` 保留作者身份。资源维护权限不授予项目管理权或上游服务权限。

资源明确分为知识、技能、服务入口与工程定义四类。知识接受正文或 HTTP(S) 引用；技能需要
标准目录名、触发说明和指令正文；服务需要 HTTP(S) 入口；工程定义需要有效的可移植配置 JSON。
实际使用方式见[团队交付指南](team-workflow.md)。保存 URL 不读取正文，下载技能不安装技能，
普通 JSON 不会成为配置操作。

`projectIds` 只整理所属空间内的适用范围，不控制成员可见性，也不会自动写入任务上下文。
当前有效成员可浏览本团队目录。每次保存保留可检查的版本；归档阻止新的使用，已经采用的
快照仍保留原始正文。

目录以有界摘要分页返回，不携带资源正文。即使某一筛选批次为空，只要存在 `next` 就可继续
读取；目录版本变化后需重新查询。`resourceCount` 是整个目录条目数，不是当前筛选的匹配总数。
正文从准确条目详情读取；有版本前提的操作使用返回的完整记录 `digest`，不能把摘要重新散列
当作原记录摘要。

团队也能保存实际文件：每个附件最多 8 MiB，保存后不可覆盖，正文与 SHA-256
身份不依赖原开发者机器。阅读和下载都需要当前成员认证。候选成果仍可引用外部
权威结果；团队服务不会偷偷复制或验证该 URL。

## 查找团队工作

在团队产品中，维护者和贡献者进入**我的工作**后，默认看到自己负责或等待自己接手的
需求。审阅者默认看到**团队待审阅**，这是团队队列，不表示已指定由本人审阅。
只读成员可以查看全部可读需求，页面明确说明其只读身份。**全部需求**保留独立入口。
审阅者和只读成员不会看到创建需求的操作。

搜索覆盖需求标识、标题、预期结果、验收标准、当前负责人和待接手人，点击**搜索**
或按回车提交。关键词、工作视图和项目条件会先参与筛选，再形成结果页，因此匹配项
不必位于未筛选列表的第一页。多个关键词需要同时匹配；搜索不会读取源码、外部文档
或实时代理状态。

页面分批读取；某批没有匹配项时会继续查找，直到找到结果或查完。**停止查找**
只暂停读取，不改变工作；点击**继续查找**会从上一批完成的位置继续。读取失败时，
已显示的需求与查询条件都会保留，可直接重试。数量表示当前显示的结果，不代表实时的
全组织总数。

关键词、视图和项目条件保留在页面地址中。从需求返回列表时，会重新读取此前浏览到
的范围，再恢复列表位置。项目归属或查询条件变化后，旧分页位置失效，页面提供重新
查找入口。分页读取反映各次读取时的数据，不是一份冻结的全工作区快照。

本地**团队协作**中的**已接入本地**按已保存的准确需求关联查找，不依赖团队列表的
第一页。关联记录不可读或不完整时会明确报告读取失败，不会当作没有关联而忽略。

## 在产品中继续工作与审阅成果

从项目内新建团队需求时，会保留当前项目。需求创建和首次项目归属分别保存；
任一步骤的响应丢失后，回到原草稿核对同一次请求，只完成尚未完成的步骤。
活跃贡献者可以把自己刚创建、尚无归属的需求首次加入活跃项目；移动已有需求、
编辑项目资源仍需维护者权限。

本地需求过长时，输入框保留完整正文并允许继续修改。标题与正文合计须在
16,384 个字符以内才能提交。明确拒绝且能够证明没有写入时，表单恢复编辑；
结果不明时保留原请求，先核对保存结果。

在本地成果中选择**提交这组成果**，选定已关联的团队需求与已声明本地成果，
核对完整选择、组件依赖和需求版本。每组最多 16 份文件、每份最多 8 MiB，
并保留原候选身份。团队成员无需作者本地实例在线即可阅读已保存文件。
上传未知时只查询原回执，不重传；尚未开始的文件可明确继续。
所有选中文件确认后只发布一个候选。详见[成果组合与逐项审阅](team-workflow.md)。

在团队反馈记录中选定关联的本地工作，核对准确反馈及可确认的原成果关联；
缺少可确认的成果映射时，按工作反馈保存。点击**继续处理这条反馈**会带着已保存
来源进入当前工作页。继续执行需要明确操作：
普通宿主回合保留所选工作上下文；原生目标的反馈通过其支持的准备流程沿原目标
继续。反馈已保存、模型回合已结束和业务验收通过是分别记录的状态。

团队需求改版后，通过**核对并采纳团队需求**预览范围及验收差异，再明确采纳到
现有本地约定。本地修改会检查冲突，来源绑定和执行权限仍受任务范围约束。
关联元数据与实际采纳分别记录；只更新关联不会改变本地约定，已采纳也不代表
已经实现或验收通过。

## 启动本地协作工作区

在项目源码目录之外的私有管理目录执行以下命令。输入文件和凭证文件应放在新团队
数据目录之外。

创建 `team-config.json`：

```json
{
  "name": "Example collaboration workspace"
}
```

初始化一个新目录。初始化只创建存储，不启动监听、不发放凭证，也不启动代理任务：

```sh
clinx team init --root ./private-team --file team-config.json --json
```

先创建初始维护者文件 `maintainer.json`：

```json
{ "id": "owner", "name": "Team maintainer", "role": "maintainer" }
```

创建 `author.json`：

```json
{
  "id": "author",
  "name": "Example author",
  "role": "contributor"
}
```

再创建使用独立 ID 与角色的 `reviewer.json`：

```json
{
  "id": "reviewer",
  "name": "Example reviewer",
  "role": "reviewer"
}
```

分别发放成员凭证并启动服务：

```sh
clinx team member-add --root ./private-team --file maintainer.json --to ./maintainer-credential.json --json
clinx team member-add --root ./private-team --file author.json --to ./author-credential.json --json
clinx team member-add --root ./private-team --file reviewer.json --to ./reviewer-credential.json --json
clinx team member-list --root ./private-team --json
clinx team serve --root ./private-team --port 4317 --locale zh-CN
```

打开输出的 URL，使用该成员凭证文件中的 `credential` 值连接。凭证文件包含
`{member, credential}`。使用 `--to` 时，标准输出只报告保存位置和成员元数据；
文件按私有权限独占创建，不覆盖已有文件。不指定 `--to` 时，命令在返回结果中输出
一次新凭证。服务仅保存凭证的 SHA-256 摘要。

通过已有安全渠道把各自凭据交给对应成员，命令不会发送邀请。当前维护者也可以
在团队界面创建成员、编辑姓名和角色、轮换凭据及撤销访问；本地管理命令继续供
可信的数据目录所有者初始化与恢复使用。

`--port 0` 为默认值，会选择可用的本机回环端口。`Ctrl+C` 或 `SIGTERM` 关闭服务并
保留记录。正常重启后继续使用原数据目录和成员凭证。

### 角色与撤销

所有未撤销角色都可以读取共享需求、事件和请求回执。

| 角色          | 创建或修订需求 | 发布候选引用 | 记录决定 | 添加反馈 |
| ------------- | -------------- | ------------ | -------- | -------- |
| `maintainer`  | 可以           | 可以         | 可以     | 可以     |
| `contributor` | 可以           | 可以         | 不可以   | 可以     |
| `reviewer`    | 不可以         | 不可以       | 可以     | 可以     |
| `viewer`      | 不可以         | 不可以       | 不可以   | 不可以   |

浏览器成员管理仅限当前维护者，并在写锁内再次核验角色；不能降级或撤销最后
一名活动维护者。新凭据只显示一次。响应不明时先核对固定成员 ID，再明确轮换，
不能盲目重复新增。角色修改同时核对凭据版本和更新时间，轮换核对当前凭据版本。
数据目录所有者也可在本地执行：

```sh
clinx team member-rotate reviewer --root ./private-team --to ./reviewer-replacement.json --json
clinx team member-revoke reviewer --root ./private-team --json
```

轮换后旧凭证失效；撤销后拒绝该成员后续的认证请求与写入。业务写入与凭证变更共用
一把锁，写入时在锁内再次核对成员状态和角色。已撤销成员不能通过轮换恢复。历史事件
保留原操作人；撤销不会擦除历史，也不会取消执行宿主上的工作。

若成员命令返回 `CREDENTIAL_OUTPUT_FAILED`，成员凭证可能已经改变。先检查
`member-list`，再明确轮换该成员凭证并保存到新的私有文件，不能假设旧凭证仍有效。

## 显式发布本地任务快照

`team share` 把已有本地任务关联到共享需求。这些命令的 `--root` 指向
**开发者本地的 clinx 工作区**，而不是团队数据目录。

创建本地输入文件，例如 `share.json`。每次新的发布意图都应使用新的标准小写 UUID，
替换下例中的示例值；保留原 UUID 和输入以便恢复：

```json
{
  "origin": "http://127.0.0.1:4317",
  "credentialFile": "/absolute/private/path/author-credential.json",
  "requestId": "ab196c2f-32d3-4b3d-9db9-64b10a5840de",
  "requirementId": "recover-save",
  "allowLoopback": true
}
```

默认要求 HTTPS。只有显式设置 `allowLoopback: true`，才允许以 `127.0.0.1`、
`localhost` 或 `[::1]` 为地址的本地开发 HTTP 访问。当前团队服务监听
`127.0.0.1`，请使用它实际输出的地址。凭证文件可以保存纯 64 字符凭证，也可以保存
`member-add` 返回的 `{member, credential}`。它必须是当前用户所有的私有普通文件，
凭证文件本身不能是符号链接，读取前会解析父目录实际位置。

先预览，检查拟发送的内容和关联，再提交同一份预览：

```sh
clinx team share recover-save --root /absolute/path/to/project --file share.json --json
clinx team share recover-save --root /absolute/path/to/project --file share.json --apply --digest PREVIEW_DIGEST --json
clinx team share-status recover-save --root /absolute/path/to/project --file share.json --json
```

将 `PREVIEW_DIGEST` 替换为预览返回的摘要。预览读取明确选定的服务和成员身份，
固定目标团队 UUID、成员 ID 与凭证版本；提交前重新核对预览。

发布内容包括任务标题、目标、任务义务中的验收描述，以及
`externalRef: {workspaceId, taskId, taskDigest}`。外部工作区 ID 为本地配置名称，
目标团队另有自己的 UUID；任务摘要标识精确的本地快照。

尚未明确的验收条件保持为空。分享操作不复制源码文件、上下文材料、命令定义或目录
绑定，也不会自动脱敏文本；应审阅拟发送的标题、目标和验收描述，确认它们属于要共享
的内容。

更新时使用新的请求 UUID，并填写共享需求当前的**聚合修订号** `expectedRevision`，
也可提供 `reason`。原有外部工作区和任务关联不能被悄悄替换；本地任务快照摘要可以
通过一次明确修订更新。

这是一次显式发布的快照。共享端编辑不会自动修改本地任务，本地编辑也不会自动更新
共享需求。先理解改变后的要求，再执行相应的本地修订或下一次发布。

本地客户端先在 `.clinx/team-shares/<task>/<requestId>/` 保存不可变请求，再至多
执行一次 POST。匹配的服务回执只确认共享记录已保存，不确认执行完成、成果质量或
验收通过。结果不明确时，`share-status` 读取原请求并查询回执；它不会再次 POST，
也不会把当前的新任务内容当成旧请求的替代。相同团队和成员可使用轮换后的凭证
进行这种只读恢复；替换目标、成员或需求会被拒绝。

## 从本地任务读取团队更新

发布后，可沿原来保存的请求，显式读取共享需求和一页成员事件：

```sh
clinx team updates recover-save --root /absolute/path/to/project --file share.json --json
clinx team updates recover-save --root /absolute/path/to/project --file share.json --limit 20 --after NEXT_AFTER --json
```

输入沿用发布时的 `requestId`、origin 和明确指定的凭证文件，无须预览摘要。
命令核对原团队、成员、需求及外部工作区/任务关联。相同成员轮换后的凭证仍可读取
原请求；即使当前本地任务或配置已经改变、无法读取，也不以新内容替换原快照。

`requirement` 是当前共享内容，`submitted` 是该次发布保存的精确内容与任务摘要。
`comparison.content` 比较标题、目标和验收描述；`comparison.taskDigest` 单独报告
共享外部引用是否匹配当时保存的本地摘要。这些比较不检查最新本地任务。每个事件
保留成员、需求修订号和相关的精确候选身份；适用性与取代标记描述它和当前共享内容
的关系。

默认按事件序号降序读取最新至多 20 条，`--limit` 接受 1–50。
`nextAfter` 用于读取下一页，`eventsPartial` 明确说明当前结果只是部分历史。
命令只读取选定的一页并限制响应大小，不自动追完所有游标。分页期间若需求内容
修订号改变，应去掉 `--after` 重新读取；需求详情与首次事件读取之间若发生并发
变化，也会拒绝把不同快照混在一起。

这种在线读取不修改本地或团队记录，也不启动执行。成员反馈和候选决定仍是外部
观察，须经过本地任务流程的明确审阅与采纳；它们不授予执行权限，也不建立本地
验收结论。`publicationReceipt: "not-checked"` 还表示，读到匹配的共享需求并不
等于核对了结果不明确的原提交，应使用 `team share-status` 查询其精确回执。

## 理解共享修订与成果

每个需求有两个计数：

| 字段              | 含义                                                             |
| ----------------- | ---------------------------------------------------------------- |
| `revision`        | 每次创建、修订、候选、决定或反馈都会递增；用于判断并发写入冲突。 |
| `contentRevision` | 只有需求内容改变时递增；用于确定候选、决定或反馈针对哪一版要求。 |

需求仍在澄清时，验收条件可以为空。服务不会补造条件，也不会自动把需求标记为完成。

候选 ID 不可修改。候选引用保存需求内容修订号、源码版本、成果版本、HTTP(S) URL、
摘要说明、可选的成员提供 SHA-256，以及服务计算的引用摘要。URL 中的用户信息会被
拒绝。服务不会抓取 URL；引用摘要只绑定提交的字段，并不是对远端成果内容的测量。

如果 URL 背后的内容被替换，服务无法仅凭 URL 检测出来。新成果应发布为新的候选 ID，
并写明版本。需要证明验收时，应在原证据系统保留原始观察、成果字节和核验回执。

候选决定选择精确的候选 ID、引用摘要、需求内容修订号、结论与理由。`accepted`、
`needs-work`、`inconclusive` 都是成员决定。即使有理由地选择 `accepted`，也不意味着
整个任务自动完成；验收条件尚为空时同样如此。

需求决定记录一个问题及明确回答。同一内容修订内复用问题 ID，表示继续回答同一个
问题；问题变了应使用新的 ID。对同一问题或精确候选作出的后续明确决定，会通过
`supersededBy` 标记较早决定，原事件仍可读取。

需求内容改变后，旧候选和旧决定保留为历史。`appliesToCurrentRequirement` 只表示
事件的内容修订号是否匹配当前需求，不判断内容是否真实或证据是否充分。历史候选
反馈保持原候选的需求修订号。读取历史不会修改原任务，也不会产生新的执行。

## 自托管与备份恢复

使用独立操作系统账号和持久私有数据目录。为该账号安装核验过的 clinx 包，初始化
目录并发放首位维护者凭据。凭据输出保存在团队数据目录之外，再通过既有安全渠道
交给对应成员；服务不会自动发送邀请。

需要长期运行时，把下方 `team serve` 命令交给现有进程管理器，配置固定端口和
重启策略。文件模式下同一数据目录运行一个活动写入实例，文件锁用于单机。
需要共享数据库存储时，明确选择下文 PostgreSQL 后端。执行仍在开发者自己的环境中完成，团队服务器不需要代码
检出目录或 Codex 账号凭据。

用既有 TLS 反向代理转发到回环监听，配置精确的 `--public-origin`。保留 Host、
Authorization、Cookie 和 Origin，正常转发 Set-Cookie，不缓存认证响应；代理正文
限制与上传超时应容纳 8 MiB 附件。服务拒绝不匹配的 Host 和 Origin，不从转发头
推导可信来源。该配置不会代办 DNS、证书、SSO 或 CI runner 接入。

给团队开放地址前，使用维护者和只读成员分别验证：登录、真实资源编辑、越权拒绝、
附件上传与下载、退出、撤销凭据后拒绝访问，以及正常重启后的恢复。
本机回环测试不能代替真实 TLS 部署验收。

### 使用 PostgreSQL 作为共享权威存储

可选 PostgreSQL 后端保留团队原始记录身份和领域校验，包括成员权限、需求、决定、
资源目录事务、贡献提案及制品。每次修改在同一工作区事务锁内重新核对授权、保存
业务数据和请求回执。已认证的复合 HTTP 读取使用同一个可重复读快照。不同机器上的
服务实例可连接同一个数据库权威，不在本地磁盘维护可写团队副本。

使用既有访问受控且持久化的 PostgreSQL 数据库，在参与协作的服务机器安装相同核验
版本。通过受保护的进程环境提供 `CLINX_TEAM_DATABASE_URL`（例如配置
`sslmode=verify-full` 的 PostgreSQL URL）。不要把 URL 或密码写入团队绑定文件、
仓库、命令行参数或日志。默认核验证书；仅允许字面回环地址使用
`sslmode=disable` 做本地测试。明确初始化及恢复时使用管理员数据库账号。

```sh
# WORKSPACE_UUID 是明确选定的新小写 UUID。
clinx team database-init --root ./team-a --record WORKSPACE_UUID --file team.json
clinx team member-add --root ./team-a --file member.json --to ./private-member.json
# 在另一台配置相同数据库的服务机器：
clinx team database-attach --root ./team-b --record WORKSPACE_UUID
clinx team serve --root ./team-b --port 4317
```

初始化输入为 `{"name":"Engineering team"}`。目录中保存私有
`team-postgres.json` 身份绑定，而不是团队数据副本。若数据库初始化成功后绑定
发布失败，核对并接入原 UUID，不要创建另一个工作区重试。已有文件团队不能原地
初始化或接入。对于按 UUID 归属的文件团队，先停止全部旧写入者，制作并核验离线
备份，再恢复到目标数据库中不存在的工作区：

```sh
clinx team backup-restore --root ./private-backup --to ./database-candidate --apply --digest REVIEWED_DIGEST --postgres --json
```

启动恢复后的权威服务前，核对成员访问权限及历史记录。工作区 UUID 保留，数据库
权威 ID 则重新生成。错误数据库或变化的绑定会被拒绝，不回退到文件存储。切换期间
保持其他可写副本停止。PostgreSQL 备份是使用相同核验格式的有界一致 MVCC 导出；
更大规模仍需独立的数据库备份恢复策略。

初始实现按工作区串行化写入，以关系键保存有界的原始记录字节，不是规范化分析
数据库或分布式任务调度器。列表扫描与导出有明确记录上限。数据库备份、可用性、
监控、运行账号权限及 TLS 由现有基础设施配置。数据库运维者属于可信管理者；
本实现不是带签名的审计日志，也不构成数据库层租户安全边界。需要更强隔离时使用
独立数据库及凭据。浏览器登录会话仍属于当前服务实例，负载均衡时应使用会话
亲和性，或者对 API 请求分别认证。PostgreSQL 集成测试使用隔离数据库与两个真实
本地服务进程；正式网络、TLS 与故障切换仍需按部署环境验收。

### 保存一致备份与恢复演练

按 UUID 归属目录的团队优先使用有界的本机备份命令。正式备份建议先正常停止
服务，恢复期间保持其他写入者停止。文件备份也会获取团队写入者共用的本机锁；
有活动写入者时拒绝操作，不发布混合快照。PostgreSQL 备份读取一个可重复读快照。

```sh
umask 077
clinx team backup --root ./private-team --to ./private-backup --json
clinx team backup-verify --root ./private-backup --json
# 将 REVIEWED_DIGEST 替换为实际核验返回的摘要。
clinx team backup-restore --root ./private-backup --to ./recovery-candidate --apply --digest REVIEWED_DIGEST --json
clinx team member-list --root ./recovery-candidate --json
```

备份为新的私有目录，以 `data/` 保存原字节，最后发布不可变的
`manifest.json` 作为提交点。涵盖原团队状态、需求及分段历史、团队设置请求与
提交标记、资源目录索引与事务历史、贡献提案及决定、制品预留记录、清单和实际
字节。不会复制无关本地工程、其他目录命名空间、凭据输出文件、日志、临时发布
文件或写锁。选定目录中的未知项直接拒绝。每份备份最多 4096 个文件、总计
256 MiB、每个文件 8 MiB；更大规模使用既有停写存储快照方案，此限制不是生产
容量保证。

核验检查完整文件清单、摘要与各归属域的持久化引用，区分已提交和仅预留状态。
恢复仅向全新目录写入已核验字节，在其他文件到位后发布原 `team.json`。
不覆盖目录，不自动修复预留事务，不启动监听或部署服务。失败可能留下私有的
不完整目录，不要启动该目录或复用为下一次恢复目标；核对失败后使用另一个新
目录。摘要用于完整性核对，不是防同账号恶意篡改的签名。不要并发修改备份或
恢复目录。

备份包含敏感团队资料、凭据摘要与私有共享制品内容，未加密；应使用既有加密及
访问受控的备份基础设施。不自动上传、调度、清理或设置保留期。较旧备份可能
恢复较旧的凭据和撤销状态；正式切换前核对当前访问权限，必要时轮换凭据。
不能同时运行同一团队身份的两个可写副本。恢复目录是隔离候选，不自动切换。

新初始化的存储在 `team.json` 顶层记录 `catalogNamespace: "workspace-uuid-v1"`。
这类存储的项目与共用资源按团队 UUID 归属；完整备份恢复到不同目录后，项目归属、
资源正文和修订历史仍属于原团队。重新创建的同名团队拥有不同 UUID，使用自己的项目
和资源目录。

没有该标记的已有存储继续在原配置的团队路径读取原来的路径派生目录。读取或重新打开
不会添加标记，也不会迁移项目目录；这类存储的升级与恢复必须保留原路径。恢复到不同
目录前，需要单独、明确地离线转换项目目录，本版本不提供转换工具，也不会自动搜索
或认领其他命名空间。不要手动添加标记：仅修改标记不会移动已有项目和资源。

旧版程序严格校验团队状态，不能打开带有此新标记的存储。回退程序时，应选择兼容当前
存储格式的版本，或恢复变更前的完整备份；删除标记不等于完成格式转换。

带 UUID 标记的存储可在新目录和新端口演练恢复；没有标记的存储应在保留原配置路径
的隔离环境中演练。两种情况都要核验需求历史、资源修订、附件实际哈希和成员登录，
再决定是否切换正式服务。保留目录所有者和私有权限。正常停止会释放写锁；
异常退出留下的锁，须先核验原写入进程确实停止，再由管理员处理。

从个人产品创建的团队，还需保留该工作区的 `.clinx/product-teams` 与
`.clinx/team-connections`，其中包含私有凭据和精确连接身份。恢复到同一绝对工作区
路径可保留这些引用。换机器时按明确迁移处理：恢复团队存储、确定服务来源，
再用有效成员凭据重新核对并建立本地连接。不要直接改写已保存连接来绕过完整性检查。

凭据丢失时，由当前维护者明确轮换，或由数据目录所有者使用本地恢复命令。
轮换只更换该成员凭据，不清除历史。浏览器会话保存在内存中，八小时过期，
每次 API 请求仍检查当前成员凭据；服务重启后重新通过一次性入口或成员登录进入。

## HTTP 边界与 API

监听始终绑定 `127.0.0.1`。未配置公开来源时，Host 仅接受所选端口上的 `127.0.0.1`
或 `localhost`；请求携带 Origin 时，必须匹配该 Host 对应的本地 HTTP 来源。
API 需要当前成员 Bearer 凭据或已认证的浏览器会话。Cookie 认证的写操作必须携带
相同 Origin，CLI Bearer 请求可省略 Origin。跨站 API、图片和框架请求被拒绝；
仅公开页面或有效一次性入口的顶层页面导航可跨站打开。

已有 **HTTPS 反向代理**时，可启动：

```sh
clinx team serve --root ./private-team --port 4317 --locale zh-CN --public-origin https://team.example.invalid
```

此选项只配置一个精确的 HTTPS 来源，不能带非根路径、查询、片段或用户信息。
它不会安装代理、提供证书或开放其他网卡。反向代理应保留配置的公开 Host，
并把成员授权头与浏览器 Origin 传到回环上游。服务只接受该 Host，以及存在时与它
匹配的 Origin。`Forwarded` 和 `X-Forwarded-*` 不作为信任或身份依据。

所有 `/api/team/` 和 `/api/product/` 数据请求都检查当前成员认证，每个写操作
还单独检查权限。静态 `/` 与 `/app/*` 页面在认证前不含工作区内容或成员凭据，
`/legacy` 保留专业界面。响应禁止缓存，也不开放跨来源数据访问。

| 方法与路径                                                                        | 返回值或操作                                                                                                                                      |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/team/members`                                                          | 维护者以固定 `{id,name,role}` 创建成员，只返回一次新凭据                                                                                          |
| `PATCH /api/team/members/:id`                                                     | 维护者核对 `expectedCredentialVersion` 和 `expectedUpdatedAt` 后改姓名／角色                                                                      |
| `POST /api/team/members/:id/rotate`                                               | 核对 `expectedCredentialVersion` 后轮换，只返回一次新凭据                                                                                         |
| `POST /api/team/members/:id/revoke`                                               | 维护者核对 `expectedCredentialVersion` 后撤销                                                                                                     |
| `POST /api/team/browser-session`                                                  | 已认证的空 JSON 请求换取 30 秒、单次浏览器入口                                                                                                    |
| `POST /api/team/session/logout`                                                   | 清除当前浏览器 Cookie 会话                                                                                                                        |
| `GET /api/product/catalog`                                                        | 已认证项目、首批最多 50 项使用中资源摘要、`resourceCount` / `resourcesNext` 与能力；`canManage` 仍表示项目管理，`canCreateResources` 表示资源创建 |
| `GET /api/product/resources?q&type&use&tag&project&status&limit&after`            | 有界摘要页 `{items,next,resourceCount}`；`project=UUID` 包含适用项目与通用资源，`project=common` 只选通用资源；不返回正文                         |
| `GET /api/product/resources/:id`                                                  | 准确资源正文、完整记录 `digest`，以及 `capabilities.canEdit` / `canExportSkill`                                                                   |
| `POST /api/product/projects`、`PATCH /api/product/projects/:id`                   | 维护者携带请求身份及版本前提创建／编辑项目                                                                                                        |
| `POST /api/product/resources`、`PATCH /api/product/resources/:id`                 | 有效非 viewer 成员创建；有权作者、指定维护者或团队维护者携带请求身份与版本前提编辑                                                                |
| `GET /api/product/resources/:id/skill-export?revision&digest`                     | 只读导出准确的使用中 Skill；返回 ZIP 的 `dataBase64`、文件名、资源身份、压缩包 SHA-256 与文件元数据                                               |
| `GET /api/product/projects/:id/history`、`GET /api/product/resources/:id/history` | 用 `limit`、`beforeRevision` 分页，返回 `nextBeforeRevision`                                                                                      |
| `POST /api/product/assignments`                                                   | 关联真实工作，移动需双方项目版本                                                                                                                  |
| `GET /api/product/requests/:requestId`                                            | 当前操作人的目录写入回执                                                                                                                          |
| `POST /api/product/artifacts/:requestId`                                          | 有权成员上传最多 8 MiB 的原始附件正文                                                                                                             |
| `GET /api/product/artifacts/:id/content`                                          | 已认证的不可覆盖附件正文                                                                                                                          |
| `GET /api/team/me`                                                                | `{workspace, member}`                                                                                                                             |
| `GET /api/team/requirements?limit&cursor`                                         | `{items, nextCursor}`                                                                                                                             |
| `GET /api/team/requirements/:id`                                                  | `{requirement, events: {items, nextCursor}}`                                                                                                      |
| `GET /api/team/requirements/:id/events?limit&cursor&kind&order`                   | 事件分页；`kind` 可筛选候选、决定或其他事件类别。                                                                                                 |
| `GET /api/team/requirements/:id/requests/:requestId`                              | 已记录的回执；未观察到时返回 `404`。                                                                                                              |
| `POST /api/team/requirements`                                                     | `{requestId, requirement}`                                                                                                                        |
| `POST /api/team/requirements/:id/revisions`                                       | `{requestId, expectedRevision, content, reason}`                                                                                                  |
| `POST /api/team/requirements/:id/candidates`                                      | `{requestId, expectedRevision, candidate}`                                                                                                        |
| `POST /api/team/requirements/:id/decisions`                                       | `{requestId, expectedRevision, decision}`                                                                                                         |
| `POST /api/team/requirements/:id/feedback`                                        | `{requestId, expectedRevision, feedback}`                                                                                                         |
| `GET /api/team/members`                                                           | 活跃或撤销成员的元数据，不返回凭据材料                                                                                                            |
| `GET /api/team/work?limit&cursor`                                                 | 含责任与完整待处理反馈数量的工作分页                                                                                                              |
| `GET /api/team/requirements/:id/events/:eventId`                                  | 精确事件及原始事件摘要                                                                                                                            |
| `GET /api/team/requirements/:id/responsibility`                                   | 当前承接人、待接受交接和精确版本                                                                                                                  |
| `GET /api/team/requirements/:id/feedback-handling`                                | 反馈及最新处理情况的完整有界投影                                                                                                                  |
| `POST /api/team/requirements/:id/responsibility`                                  | `{requestId, expectedRevision, responsibility}`                                                                                                   |
| `POST /api/team/requirements/:id/feedback-handling`                               | `{requestId, expectedRevision, handling}`                                                                                                         |

共享需求变更的输入结构见 [schema.ts](../../src/schema.ts)，其请求 UUID 必须为标准
小写形式。操作人由认证结果补入，不能通过 JSON 正文冒充。需求变更的 POST 成功后
返回 `{receipt, replayed}`。回执包含 `requestId`、`requirementId`、`operation`、
`actorId`、`inputDigest`、`revision`、`eventId` 和 `createdAt`。

输入摘要对 `{operation, requirementId, input}` 的规范形式计算 SHA-256；
`input` 先经过 schema 解析与 JSON 规范化。摘要标识服务接受的请求字段，
不构成数字签名或真人身份的证明。

事件默认按序号升序分页。可以使用 `order=desc` 和 `kind=candidate` 显式查看
近期候选。游标绑定需求、类别、顺序和第一页的修订快照，新事件不会混入该快照。
如果分页期间需求内容改变，下一页会返回冲突，需要重新载入；后续决定也可能使
较早事件显示为已被替代。需求列表是按 ID 排序的当前列表，不是冻结的完整列表快照。

## 冲突、不明结果与重启恢复

写入必须使用实际审阅过的聚合修订号。过期修订返回 `409`，不会覆盖后来的工作。
两名成员意见冲突时，应先读取中间发生的修改，再提交下一条明确决定。

请求 ID 的作用域是一个共享需求。在 HTTP 协议层，相同 ID、操作人和解析后输入
返回原回执，不新增事件，即使期间已有其他写入。相同 ID 改了输入或操作人会被拒绝。
返回重试回执前仍会检查当前授权。

响应丢失时，保留原目标、成员、需求 ID、请求 UUID 和输入，查询该请求回执。
`404` 只说明查询当时未观察到回执，不能证明原请求从未执行或之后不会完成。
恢复时不能自动创建新请求，也不能把执行状态未知的工作转派到另一宿主。因此，
受管理的 `team share` 客户端在 POST 结果不明确后只查询回执；底层服务支持同一
请求重试，并不意味着客户端会自动再次发送。

错误格式为 `{error: {code, message}}`。常见状态包括：`400` 输入无效，
`401` 凭证无效或已撤销，`403` 角色或来源不允许，`409` 冲突，`413` 大小或容量
超限，`423` 写入锁被占用，`503` 请求容量已满。`500` 需要本地检查并核对请求
回执；HTTP 响应不会返回异常细节和本地路径。

需求当前状态、不可变事件和请求回执保存在同一个文件中，通过原子替换发布。
即使 `writeNew` 在完成发布后中断，留下一个临时硬链接名称，已完成记录仍可读取。
临时名称不会被当成额外需求。

团队数据目录内的 `.clinx/write.lock` 由所有写操作共用。进程崩溃可能留下锁；
服务不会根据等待时长或猜测 PID 已死亡来抢锁。本地管理员必须检查锁与原写入进程，
确认没有写入者仍在运行，保留已有记录，再只移除已确认失效的那一把锁。随后核对
原请求回执。正常重启保留成员凭证、事件与回执；这不代表对所有文件系统或掉电故障
都有持久性保证。

服务离线会暂停共享读写。本地开发与宿主执行仍沿用自己的控制权和恢复方式。
目前没有自动离线合并、执行重派或所有权转移。

## 存储与容量

团队数据目录必须是当前用户所有的真实私有目录。新目录使用 `0700`，记录使用
`0600`，拒绝符号链接和不安全权限。本地产品可保留既有、归属当前用户的 `0755`
元数据父目录 `.clinx`，但团队与凭据子目录始终私有。初始化不接管无关目录。

| 边界                         | 当前值                                         |
| ---------------------------- | ---------------------------------------------- |
| 已配置成员，含已撤销成员     | 64                                             |
| 共享需求与历史长度           | 不再有原来的 256 条上限，保留原身份和全部历史  |
| 单个需求清单或历史分段文件   | 最多 2 MiB                                     |
| 工作区和成员状态文件         | 128 KiB                                        |
| 需求及决定 JSON 请求         | 1 MiB                                          |
| 产品目录及团队建立 JSON 请求 | 64 KiB（有辅助文件的 Skill 资源写入：256 KiB） |
| 资源原生正文                 | UTF-8 最多 48 KiB                              |
| 不可覆盖的团队附件           | 8 MiB                                          |
| 事件／历史分页               | 默认 20，范围 1–50                             |
| 并发请求数／连接数           | 16／64                                         |
| 验收描述                     | 0–128 条，每条最多 2,048 字符                  |

旧小记录保持可读；历史增长后按需改用带哈希核验的不可变分段和原子清单，需求 ID
保持不变。发布中断时仍可读原已提交历史，提交后丢失响应可通过原请求回执核对。
不会自动删除历史；总容量仍取决于磁盘空间、有界记录及所选后端性能。
PostgreSQL 需求头扫描最多 4096 条记录，这是运行边界而非已验证的生产容量或吞吐量。

数据目录所有者属于可信管理者。记录不加密，也不是带数字签名的审计记录；
文件系统归属不能代替外部身份认证。

## 验证能够说明什么

存储、服务和 CLI 回归测试使用隔离的合成成员与场景，覆盖冲突、凭证变更、
精确引用、分页、发布恢复、重启和 HTTP 边界。反向代理相关测试仅在回环监听上
验证配置的请求头，不能当作真实 TLS 部署试验。

真实团队试点仍需实际成员、约定的身份发放流程、选定的部署边界和原始业务证据。
应观察多人是否能处理同一个真实需求、恢复不明写入、找到正确的历史候选，并在评估中
保留失败与未完成情况。共享回执和成员决定本身不能证明交付质量提高，也不能证明
具有统计可靠性的效率收益。

实现位置：[存储](../../src/team-store.ts)、
[服务](../../src/team-server.ts)、[本地分享客户端](../../src/team-share.ts)。
