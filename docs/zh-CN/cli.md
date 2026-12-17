# CLI 命令与结果语义

[English](../en/cli.md)

使用 `clinx open` 启动主产品。交互终端会自动打开系统浏览器；`--no-browser`、`--json` 和无界面输出不自动打开。浏览器启动失败时服务继续运行，仍可使用打印的私有地址。`open` 复用 `workbench` 的编辑权限与恢复语义，工程检查须显式加 `--allow-checks`，建团队不要求先配置代码工程。原 `workbench` 继续兼容；`review` 默认只读。最短操作见[打开 clinx](cold-start.md#打开-clinx)。

团队与本地之间的连接、关联、发布、采纳及恢复命令见
[团队交付路径](team-workflow.md#从本地宿主或-cli-使用)。

本篇定义命令输入、输出、限制和恢复行为。需要按步骤操作时阅读 [CLI 操作流程](walkthrough.md)；
安装及 Skill 文件管理见[接入指南](installation.md)。

`clinx --help` 列命令，`clinx task add --help`
或 `clinx help task add` 查看该命令的输入与示例。默认输出可读文本，在终端和管道中保持一致；
机器消费显式加 `--json`，帮助与版本也支持。错误写 stderr；JSON 错误含 `error`、`code`、
`hint`，Schema 错误另含字段级 `issues`。未知、用错位置或显式空白的选项值报错；
需要默认行为时省略该选项。clinx 自身不交互提问、不输出 ANSI 颜色、不收集遥测。
显式 `task continue --run` 会将终端交给原生宿主，交互输出和配置仍由宿主管理；该操作拒绝 `--json`。
`--root` 选择已有目录，默认是调用 cwd，不向父目录自动查找。

`workspace export`、`workspace preview --file PATH` 和 `workspace apply --file PATH` 通过明确的本机绑定复用已审阅工程定义，见[工程复用](workspace-reuse.md)。可选 `team init`、`team member-add`、`team member-list`、`team member-rotate`、`team member-revoke` 和 `team serve` 管理独立私有协作目录；`team share ID --file PATH [--apply --digest HASH]` 与 `team share-status ID --file PATH` 则在本地任务工作区使用。`team updates ID --file PATH [--limit N --after CURSOR]` 沿原关联读取共享要求变化和成员事件，不修改本地任务，也不执行成员决定。见[团队服务](team-service.md)。目录所有者可使用 `team backup --to PATH`、`team backup-verify` 与 `team backup-restore --to PATH --apply --digest HASH` 进行有界 UUID 团队备份与恢复。团队初始化可创建明确指定的新目录。分享结果退出码为：0 已确认，1 被拒绝，2 未知，3 输入或身份错误。

共享 PostgreSQL 权威存储使用 `team database-init` 或 `team database-attach`，明确选择工作区身份及数据库 URL。`team backup-restore --postgres` 将核验过的备份恢复到全新的数据库工作区。详见[团队服务](team-service.md)中的数据库章节；不会隐式迁移已有文件团队。

| 命令                                                                                                                                                                                                              | 作用                                                     |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `resources`                                                                                                                                                                                                       | 定位安装包内 Skill、模板、Schema、指南与案例，只读       |
| `status [ID]`                                                                                                                                                                                                     | 汇总本地接入与任务；仅对明确任务检查续接状态，不执行     |
| `delivery ID [--receipt PATH --claim NAME] [--to NEW.html]`                                                                                                                                                       | 审阅指定任务证据、场景和交接；可选导出离线 HTML          |
| `workbench [--locale en\|zh-CN --port N --allow-checks --allow-host-setup --with-codex --codex-socket PATH]`                                                                                                      | 统一进入可编辑本地工作台；工程执行及原生接入仍需明确选择 |
| `review [ID] [--receipt PATH] [--allow-feedback] [--allow-team-writes] [--allow-task-writes] [--allow-checks] [--allow-workspace-setup] [--allow-source-relocation] [--allow-check-writes] [--allow-attachments]` | 仅本机浏览器审阅，可选启用带序号校验的反馈写入           |
| `example list`                                                                                                                                                                                                    | 列出公开案例与工具前提                                   |
| `example copy NAME --to DIRECTORY`                                                                                                                                                                                | 只向新目录复制案例，不执行或安装依赖                     |
| `inspect`                                                                                                                                                                                                         | 有界只读候选，不初始化、不执行                           |
| `init [--agent generic\|codex]`                                                                                                                                                                                   | 预览 Skill、许可与入口                                   |
| `init ... --apply`                                                                                                                                                                                                | 安装 Skill、许可与入口，记录文件归属；冲突停止           |
| `skill status`                                                                                                                                                                                                    | 对照记录、本地与内置 Skill，不查注册表或宿主             |
| `skill update [--apply]`                                                                                                                                                                                          | 预览/更新受管文件，保留用户文件并备份替换内容            |
| `skill remove [--apply]`                                                                                                                                                                                          | 预览/移除未改动受管文件并备份，不删任务与非受管文件      |
| `task add --file PATH`                                                                                                                                                                                            | 验证并保存显式任务约定                                   |
| `task list [--limit N --after NAME]`                                                                                                                                                                              | 分页列出精简任务摘要，不自动选任务                       |
| `task show ID [--limit N --after NAME]`                                                                                                                                                                           | 无需配置，读取已存约定、最近交接与一页修订历史           |
| `task revise ID --file PATH --reason TEXT`                                                                                                                                                                        | 保留旧约定，应用完整替换                                 |
| `task revision-recover ID [--apply --digest HASH]`                                                                                                                                                                | 核对或关闭中断的约定修订，不重放                         |
| `task revision-receipt ID --record REVISION`                                                                                                                                                                      | 读取准确的原本地修订观测回执                             |
| `task checkpoint ID --file PATH`                                                                                                                                                                                  | 追加输入绑定的续接说明                                   |
| `evidence attach ID --file PATH`                                                                                                                                                                                  | 复制已审阅的本地观察附件，不批准验收                     |
| `evidence list ID [--record UUID]`                                                                                                                                                                                | 检查附件字节及本地变化，不查询远端                       |
| `context ID [--focus discover\|contract\|build\|verify\|learn]`                                                                                                                                                   | 返回约定、最近检查点、变化和相关索引                     |
| `validate [ID]`                                                                                                                                                                                                   | 验证配置、源根及可选任务引用，不运行项目命令             |
| `verify ID [--claim NAME]`                                                                                                                                                                                        | 预览所需检查与外部条件                                   |
| `verify ID --run [--allow-external] [--work UUID] [--candidate JSON]`                                                                                                                                             | 执行已审阅、已获授权的命令，保存本地记录                 |
| `reconcile ID --receipt PATH [--claim NAME]`                                                                                                                                                                      | 对当前输入重核旧记录，不重新执行                         |

`--file` 相对调用 shell 的 cwd，可从项目外导入；`--file -` 读取完整管道 JSON，上限 8 MiB，
拒绝交互式终端输入。`--to` 也相对调用 cwd，父目录须已存在；执行记录路径相对 `--root`。
源根可使用绝对路径或相对 `--root` 的路径，包括显式兄弟工程；检查 cwd 限于该源，报告路径限于检查 cwd。
不展开模板、glob 或 shell 插值。
配置中的检查 argv 原样保留空字符串和空白参数，程序名必须非空白。argv 含 1–128 个字符串，
每项最多 16,384 字符，禁止 NUL。
检查 ID 忽略大小写后仍须唯一，以适配区分和不区分大小写的文件系统；执行前即验证此约束。

启动诊断通过允许列表中的 `causeCode` 保留原因，不暴露路径或堆栈。
`EMFILE`/`ENFILE` 报 `RESOURCE_LIMIT`；包模块不可用仍报 `INSTALLATION_INCOMPLETE`。
命令执行中的意外异常报 `CLI_FAILED`，不误判为安装问题。CLI 不承诺在某个特定操作系统
文件句柄上限下启动；应用遍历的资源边界与运行时加载器分开验证。

`metrics [ID] [--locale en|zh-CN]` 汇总已有本地活动元数据和可选使用事件，不自动采集 UI 事件。缺失时长保持未知，报告不宣称提效或验收。详见[本地活动记录](metrics.md)。

可选本地 SQLite 账本通过 `activity configure --file PATH` 配置，使用 `activity capture --file PATH` 记录明确选定的已有归档。两者默认仅预览，应用须提供返回的核验摘要。`activity status [TASK]` 读取保留的观察，不连接宿主或上传团队。

## 资源发现与本机技能生命周期

原生 Agent CLI 与 Workbench 使用同一资源目录、快照及安装器。复数 `resources` 仍用于定位 CLI 安装包内置资产；单数 `resource` 操作所选工作区的资源目录。

| 命令                                                                                                   | 效果                                                               |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `resource search [TEXT] [--connection ID --type TYPE --project ID --tag TAG --limit N --after CURSOR]` | 有界只读搜索元数据和已保存正文，不返回附件载荷                     |
| `resource show ID [--connection ID]`                                                                   | 读取准确当前版本及摘要；JSON 包含准确已保存字节                    |
| `resource capture --file PATH --apply`                                                                 | 使用指定快照 ID 保存准确已核对资源                                 |
| `resource adopt --file PATH [--apply --digest HASH]`                                                   | 预览或应用任务资料采用与停止使用；拒绝须明确应用                   |
| `resource decision ID`                                                                                 | 查询原决定回执，不创建替代写入                                     |
| `resource project --file PATH [--apply --digest HASH]`                                                 | 预览或应用准确使用中技能到本机工作区                               |
| `skill managed`                                                                                        | 检查真实受管文件与待恢复操作                                       |
| `skill manage NAME --action remove\|rollback\|finalize [--apply --digest HASH]`                        | 预览或明确移除、恢复受管技能                                       |
| `resource snapshot ID --digest HASH [--task ID --attachment PATH]`                                     | 离线读取固定快照或准确辅助文件；指定任务时遵守上下文排除规则       |
| `skill discover NAME --codex-socket PATH`                                                              | 对已核验本机入口观察真实宿主发现状态，不启动模型回合               |
| `resource import-git --file PATH [--apply --digest HASH]`                                              | 预览或保存固定本地 Git 提交的完整技能；更新必须明确选定原 Git 技能 |
| `resource catalog-migrate [--apply --digest HASH]`                                                     | 预览或启用完整本机目录的 SQLite 权威                               |
| `resource request ID`                                                                                  | 核对原本机资源目录保存回执                                         |
| `resource collection --file PATH`                                                                      | 核对准确组合成员并解析可用当前版本                                 |
| `resource collection-use --file PATH [--apply --digest HASH]`                                          | 预览或一次修订采用明确选中的组合成员                               |
| `resource collection-status ID`                                                                        | 核对原批量采用回执或未确认操作                                     |
| `resource reviews TASK`                                                                                | 读取本机明确报告的资源复盘                                         |
| `resource review-evidence TASK`                                                                        | 选择准确本机回执元数据，不证明资源使用或因果效果                   |
| `resource review-show ID --task TASK`                                                                  | 核对原复盘回执                                                     |
| `resource review --file PATH [--apply --digest HASH]`                                                  | 预览或保存固定版本的私有复盘                                       |
| `resource improve --file PATH [--apply --digest HASH]`                                                 | 审阅并明确发布本机资源替换正文                                     |
| `resource contribute --file PATH [--apply --digest HASH]`                                              | 审阅并明确提交团队资源改进提案                                     |
| `resource contribution-status ID`                                                                      | 只读核对原提案与团队决定                                           |
| `resource observation ID --task TASK`                                                                  | 读取可选原生技能入口读取分类元数据                                 |
| `resource observation-remove ID --task TASK --apply --digest HASH`                                     | 仅删除准确的可选本机观测                                           |

准确输入见[团队工作流程](team-workflow.md)及各命令的 `--help`。写入预览均为只读；保存快照与记录拒绝需要明确应用。保留原输入与已核对的摘要，响应不明时读取原决定或本机技能管理器。任何命令均不推断宿主已发现、不启动模型、不授予工具访问权限。

### 本机目录事务存储

此可选迁移覆盖本机项目与资源目录，包括不可变历史和原始待提交请求。不迁移任务约定、原生执行归档、资源采纳记录或团队数据。现有工作区在明确迁移前仍使用原文件目录。需要具备内置 SQLite 模块的 Node.js 22.16+。Node 22 中该模块仍属实验性能力，可能输出运行时警告。

应用前停止此工作区的其他所有 Clinx 进程（包括旧版工作台），并备份完整私有目录。旧客户端不识别迁移门禁，不得继续访问已迁移工作区。

```sh
clinx resource catalog-migrate --json
clinx resource catalog-migrate --apply --digest REVIEWED_DIGEST --json
```

只读预览核对完整原始索引及事务链（最多 4,096 份回执、128 MiB 原始字节），统计已提交和待提交请求，并将准确来源及工作区绑定到摘要。应用时重新核对，导入并读回原字节，再持久化迁移意图并激活暂存 SQLite 目录。原 JSON 保持原样，作为历史档案。激活后新版客户端仅读写 SQLite；新目录请求与索引更新在同一个数据库事务中提交。不双写，也不自动回退。

若激活中断，使用原摘要再次执行应用命令，核验准确暂存库后完成激活。若崩溃后需要 SQLite 回滚日志恢复，先停止其他写入者。若有残留工作区写锁，核对锁的所有者，确认对应写入进程已退出后仅移除该锁，再以记录的迁移摘要明确应用；不会恢复旧 JSON 或重放请求。迁移标记或数据库缺失、冲突或损坏时，应检查并使用一致备份恢复，不能删除迁移标记来强制回退。停止写入者后将标记、SQLite 目录及其余私有工作区一并备份。这是单机本地存储，不是分布式团队存储，也不防范文件所有者任意篡改。

## 输入与初始化

`task handoff` 与 `task continue` 支持可选 `--verification JSON`，必须且只能包含 `receipt`、`claim`、`digest`。结果页会生成该选择；路径必须是当前任务的 `.clinx/runs/<run-id>/receipt.json`，摘要须匹配已审阅字节。上下文保留失败与日志引用，并重新核对适用性；选择不授予执行权限，记录变化时须返回结果页核对。

`clinx workbench` 是交互编辑的统一入口。在 macOS/Linux 上，可从 AI 连接页明确启动本机已安装的 Codex，保留原任务上下文；默认启动与浏览页面不会启动进程，只读 `review` 不启用此动作。后续按原流程：按需接入工程，再记录需求并沿用已有交付流程。`--allow-checks` 启用核对后的工程执行，`--allow-host-setup` 允许从界面核对并接入已有本机宿主；`--codex-socket PATH` 启用已有私有原生端点上的明确操作。也可在 macOS/Linux 使用 `--with-codex` 启动已安装的 Codex CLI 和本次拥有的私有连接，不能与 `--codex-socket` 同时使用。它不新建会话或启动回合，沿用原生权限；关闭工作台会停止它启动的进程。该适配仍属实验性能力。详见[本地工作台](local-review.md)。

`clinx review [ID]` 显式启动本地审阅，省略 ID 可浏览工作区任务并按需开启页面反馈；访问、重试和停止行为见[本地审阅](local-review.md)。

反馈命令 `feedback add ID --file PATH`、`feedback update ID --record NAME --file PATH` 和 `feedback list ID [--record NAME]` 将问题与修复历史保留在同一任务。输入模型、重试与并发语义、证据要求和有界发现见[反馈指南](feedback.md)。`feedback handoff ID --record NAME [--locale en|zh-CN]` 生成只读续接说明，默认 Markdown，JSON 包含元数据与 `markdown`。这些命令不会分发 agent 或改变任务判定。

`delivery ID [--receipt PATH --claim NAME] [--to NEW.html --locale en|zh-CN]` 返回指定任务的审阅视图，不执行检查。
退出码 0 表示视图已返回，需检查选中结论和缺口；仅 `--to` 会新建文件。
输出语义、安全导出和可选任务 `scenarios` 见[交付审阅](delivery-review.md)。

`resources --json` 返回 `skills.delivery` 与 `skills.knowledge` 路径。
初始化与受管更新/移除覆盖两份 Skill；任一完整目录均可独立使用。

init 不生成配置、地图、指南或任务；按需使用[模板](../../templates/workspace)和 Skill。
缺少配置不应阻碍普通研发。初始化不覆盖现有文件；Skill 更新按记录基线替换受管文件，
归属、冲突与备份见[安装与恢复](installation.md)。

每个 source 必须明确非空 `inputs` 字面路径；`exclude` 排除指定子树。
直接指定的输入若本身被排除则报错。目录名与 gitignore 不自动排除任何输入。
选择宽范围时明确排除生成物与私密记录，保留相关源码、锁文件与配置。
符号链接输入拒绝；作为命令的可执行符号链接保留原调用身份。
作用范围检查不推断遗漏输入。每源最多 50,000 条目（含目录）、128 MiB，每文件 8 MiB。

`--root` 选择工作区协调目录，不要求是 Git 仓库。任务 `sources` 是可选的非空相关源 ID 列表；
省略时绑定所有配置源。包含未修改的依赖和受影响消费者，不能只填改动源。
检查源和任务的源文件引用必须在此范围内。`validate ID` 检查任务相关根；不带 ID 则检查全部配置根。

任务选择来源 ID，不支持每任务覆盖 `inputs`。选择同一来源的任务共用其配置选择器：即使任务
行为未受影响，宽泛 `src` 内其他位置的改动也可能要求重核。两个来源 ID 不能别名到同一真实根。
这是保守绑定，不推断语义影响；先检查改动，再决定复核范围。只有覆盖共享依赖和消费者后才收窄
输入，不能只为恢复摘要匹配；修改选择器也改变绑定。遗漏依赖时，行为可能变化而声明输入仍匹配。

配置和任务 `context` 都支持 `{ "source": "service", "path": "docs/design.md" }`。
省略 `source` 表示工作区本地文件；任务引用的字节参与约定绑定，配置上下文仅用于导航。
路径限制在选定根内，不经过符号链接。
`context ID` 按焦点筛选导航，源拥有的条目还按任务源范围筛选，工作区条目仍可入选。
这是相关性选择，不是权限控制。工作区本地引用相对 `--root`，不是相对任务目录。
文档归属与输入、产出分离见[工作区布局](workspace.md)。

显式 `--focus` 优先；否则 `context` 和任务续接准备沿用最新可读检查点的关注阶段。
没有可读检查点时按任务模式选择：设计 → 澄清约定、实施 → 实施工作、审阅 → 核对结果、
诊断 → 调查工程。损坏检查点仍报告问题，不回退到更旧记录。需要独立于默认值进行调查时，
可显式使用 `--focus discover`。这只选择相关资料，不修改任务或授予执行权限。

`definitionDigest` 绑定任务源选择器与所选检查的执行定义。
回执的 `definition` 同时保存源选择器和检查；先独立于当前配置核对保存摘要与内部引用，
再解释历史观察。保存定义损坏时，解释保持未知。
仅导航变化、无关检查或源变化、产品版本及读取者运行环境不使限定范围的回执失效。
若配置文件显式属于源输入，仍绑定其完整内容。检查点和附件绑定任务引用的全部检查。
记录格式、证据 `protocolVersion` 和产品版本分开，不支持的协议保持未知。
`current` 只描述声明的本地绑定，不表示所有工具链或远端状态都没变；
环境要求需由真实项目检查或平台证据验证，不能用读取者环境替代。
对在线服务响应、部署状态等可变运行态检查，声明 `reuse: "run-only"`。
即时执行结论描述本次实际观察；后续核对保留通过或失败的观察，将运行态证据标为历史，
受影响的当前验收条件保持未解决，直到再次检查。源码绑定检查仍可独立评估。
默认 `source-bound` 仅适用于声明输入足以支持结果复用的检查。读取回执从不重新执行命令。
对于 `run-only` 回执，`runtimeEvidence.inputApplicability` 单独报告本地绑定及产物的适用性，
`observedDecision` 根据这些输入评估已记录运行。它们用于诊断，不重新建立运行态支持；
普通当前验收判定的语义不变。

相关绑定变化可能使整份记录陈旧；`reconcile` 不合并多次执行，也不推断检查依赖。
可以保留未受影响的代码，但需重新运行所选声明才能取得当前 CLI 支持。
详见[输入绑定与恢复](architecture.md#输入绑定与恢复)。

空仓库可立即使用 Skill。CLI 指纹需要真实文件：确需记录时可保留实际需求或方案，
代码出现后再声明相应输入；也可以先用普通交接。不为满足 Schema 创建占位源码、
虚构检查或把生成的执行记录作为输入。

## 无需初始化的本地状态

`clinx status` 汇总 CLI 版本、受管 Skill、可选配置和一页任务摘要，不对源内容计算指纹，
也不按最近时间猜测当前任务。`clinx status ID` 只读取指定任务并比较已存输入绑定，
不读取其他任务历史；分页选项仅用于不指定 ID 的情况。
缺失或损坏的组件尽可能独立报告。退出零表示返回快照，仍应查看 `issues` 及各任务的问题；
配置有效不等于源可访问或工程就绪。
配置 Schema 问题在 `issues[].fields` 中保留字段路径和原因，文本与 JSON 均可定位，
不回显输入文档内容。
文本输出列出 Skill 缺失、修改及与包不一致的文件。任务摘要显示已存交接状态；
指定任务后还显示摘要与阻塞原因。这些是需要复核的历史说明，不是当前批准，
也不证明当时的阻碍仍然存在。

不运行初始化、安装、工程命令、审批检查或远端查询。未由 CLI 管理的 Skill 可能已经由
宿主或团队提供，`hostDiscovery` 始终是 `not-observed`；即使输入一致，`acceptance`
仍是 `not-assessed`。按需用于排障或续接，不要求每次任务前执行。

## 静态调查

无配置时，静态调查读取所选根目录，并有界发现其下方的 Git 检出候选。
普通 `.git` 文件或目录只是识别标记，不证明分支、远端或操作权限。
对于非 Git 检出的协调目录，还检查一层分组目录。最多考虑 16 个检出候选、
256 个目录条目和 32 个目录线索，略过隐藏项及常见生成目录，不遍历链接或父目录。
`locationsTruncated` 标明枚举受限，`discoveryIssues` 报告发现问题。
候选标明来源，发现的检出候选还标明本地位置和标记类型。
它们不是已接入的来源，也不决定证据范围。

`inspect` 无需配置即可使用；已有有效配置时默认读取显式源。
协调工作空间不在调查的源中时，`coordination` 遵守已配置的排除项，仅保留直接说明、清单及可能的 Skill 目录位置；
这些线索不含哈希，不发现命令，也不把协调工作空间添加为源。
即使没有命令候选，产品工程设置仍展示这些入口和工程源的入口。
产品的工程设置可显式发现其他本地检出候选，不会修改配置。
识别到的 Xcode 工程包另按下述规则读取指定元数据。
返回文档/清单路径与哈希、可能的 Skill 目录（每个源的 `skillDirectories`）、命令候选、来源、审阅说明和解析/访问诊断。
调查与任务交接共用直接说明入口，包括 `AGENTS.group.md` 和 `docs/README.md`，并按路径及有界摘要识别标准插件清单入口 `.claude-plugin/marketplace.json` 和 `.cursor-plugin/marketplace.json`。
不解析清单内容、不枚举 Skill 目录；这些入口不证明宿主已发现、策略生效或已授权。
没有命令候选时，沿适用的工程说明或现有宿主的受准能力目录继续查找，不推断工程没有工具，也不凭空创建替代能力。
不读 `.env`，不导入脚本、不执行、不扫描父工作区、不展开 monorepo glob、
不探测网络、不安装工具、不写配置。

支持根目录的 npm/pnpm/yarn/bun 脚本约定、Maven compile/test/verify（优先已有 mvnw）、
Python 工具入口和显式检查。包管理器声明或单一锁文件族作为依据；都缺失时把 npm 标为约定而非事实。
冲突或未知管理器不猜命令。嵌套工程显式指定根或源。

Python 调查识别 `pyproject.toml` 中实际声明的 pytest、Ruff、Pyright 配置，以及指定的独立配置
（`pytest.toml`、`pytest.ini` 及其点前缀版本、`ruff.toml`、`.ruff.toml`、`pyrightconfig.json`）。
有界解析 TOML 数据，不执行工程代码、不展开 Python 工作区成员、不从目录名或注释推断 pytest。
单一已识别锁文件族或显式 uv 配置表是环境管理器线索：uv 候选使用 `uv run --no-sync`，
Poetry、PDM 和 Pipenv 使用各自的 `run` 约定。没有这些线索时使用工程选定的解释器或环境，
`python -m pytest`、`ruff check .`、`pyright` 都是约定。
管理器证据冲突或更高优先级配置不可读时，报告问题而不静默切换工具链。
工具版本、配置兼容性、环境可用性和测试选择仍需核对。

Makefile、Taskfile、Dockerfile、Compose、Go、Cargo、Mix、Python 依赖清单和贡献指南等其他
常见工程入口仅索引路径及有界文件摘要，供人工调查，不猜测其命令。
工作台在接入前后展示相关构建、启动、测试和检查候选，仅用于导航，不代表执行批准。

Gradle 发现仅对根目录 `settings.gradle`、`settings.gradle.kts`、`build.gradle` 和
`build.gradle.kts` 计算哈希，不求值。存在常规包装器时提供 `./gradlew tasks --all`，
否则明确标为 `gradle tasks --all` 约定；包装器不安全时列出缺口，不回退到全局工具。
这只是清单候选，不是测试/构建检查，也不证明采用 Android；即使列任务也可能执行
Gradle 配置或插件、启动守护进程。

Xcode 发现最多查看根目录 256 个直接条目和 16 个匹配工程包条目，仅对
`.xcodeproj/project.pbxproj` 或 `.xcworkspace/contents.xcworkspacedata` 计算哈希，
不解析 scheme 或展开工作区成员。提供原样参数命令
`xcodebuild -list -project ./NAME.xcodeproj` 或
`xcodebuild -list -workspace ./NAME.xcworkspace`。缺失、链接、过大或不安全元数据及
截断均列为诊断。工程包走此独立发现，不再作为未调查子目录提示。
清单不证明 Xcode、SDK/JDK、签名、目标或设备就绪；之后执行原生工具可能解析依赖或
写入状态。不会猜测试任务、variant、scheme 或 destination。

候选的 `readiness` 是 `not-checked`，`sideEffects` 是 `unreviewed`。
脚本名称、包装器存在不证明权限或可用性；执行前读实际定义、钩子和目标。
每份文件最多 256 KiB，每清单最多 256 个脚本，拒绝符号链接。
缺少可选文件正常，其他访问/解析问题列为诊断。已声明检查的目录不可用或不安全时，
报告该检查的问题并保留其他候选；无效 clinx 配置或不可用的源根仍是命令错误。
退出零仅表示调查完成，不表示工程有效或就绪。

## 模型与结果

[配置](../../schemas/config.schema.json)、[任务](../../schemas/task.schema.json)、
[检查点输入](../../schemas/checkpoint-input.schema.json)、[检查点记录](../../schemas/checkpoint.schema.json)、
[执行记录](../../schemas/receipt.schema.json)、[附件输入](../../schemas/evidence-input.schema.json)
与[附件记录](../../schemas/evidence.schema.json)由实现模型生成。
还需 CLI 核对交叉引用和路径约束。

只需续接的任务可同时省略 `defaultClaim`、`claims` 和 `obligations`，在已审阅的来源输入上使用
`task add`、`task revise`、`task checkpoint` 和 `context`，无需编造验收声明。验证时必须提供三者
构成的完整计划；缺项或空计划会被拒绝。需要时通过 `task revise` 添加，绑定变化后重新核对旧说明。
已有声明约定的结构与绑定语义保持兼容。

`claims` 是任务自行命名的验收声明，不是内置质量等级。每项至少有一个验收条件；
每个条件引用一组全部必须满足的检查，或一个外部条件。计划中的 `defaultClaim` 必须指向已声明的声明。
同一检查支持多个条件时，实际断言必须覆盖它们，CLI 不判断语义映射是否充分。

方法不要求 JUnit 或任何测试框架。CLI 目前只解释退出状态和严格子集的 JUnit XML；
跨语言执行不等于支持所有原生报告格式。

```json
{ "format": "exit-code" }
```

`{ "format": "exit-code" }` 适用于退出状态能表达实际断言的已审阅命令，
例如编译器、Schema 校验或原生测试。它保存 stdout/stderr，但不解析用例数、跳过状态、
原生 JSON/TAP 或设备结果。需通过原工具确认选择与失败语义：任务已受理、零用例、
报告导出成功都可能退出零。重复出现的实际缺口可补项目自己的聚焦断言，不强制更换框架。

JUnit XML 是可选报告适配，不要求 Java。已有工具能产生支持的报告、且需要具名用例时可用：

```json
{
  "format": "junit",
  "from": "files",
  "paths": ["target/surefire-reports/TEST-example.PolicyTest.xml"],
  "minTests": 1,
  "expectedTests": ["example.PolicyTest#rejectsUnavailable"]
}
```

`from: "stdout"` 要求纯 XML stdout，不允许 paths。
`minTests` 默认 1，`expectedTests` 默认空；重要检查应指定实际用例身份。
用例 ID 为 `classname#name`，没有 classname 时回退套件名。
失败用例使检查失败；跳过、缺少预期用例、格式不支持或报告缺失/陈旧使结果不确定。
DTD/实体、重复身份、计数矛盾和未支持的套件级失败/跳过不能通过。
已结束且非零退出的命令仍归档新生成的 JUnit 报告，只有整组报告均可解释时才保留计数。
即使所有用例通过，也不覆盖进程失败。损坏、缺失、陈旧或无法归档的报告使计数不可用，
后续新生成的报告仍会保留用于诊断；原因同时保留进程失败和报告问题。
超时、中断或执行未知不会因此获得测试计数。
非零退出表示失败；无法启动、超时、中断或执行未知表示不确定。
默认超时 120 秒，可配置 50 毫秒到 1 小时。长期服务应由宿主管理，检查应能结束。

Node 在名称过滤没有选中具名测试时，可能仍输出通过的文件级条目。
适配器保守识别 `classname="test"` 且 name 与 file 属性相同、或为其路径后缀的条目
（统一斜杠方向并忽略 name 开头的 `./`）。保留报告计数，但其准确 ID 必须明确列入
`expectedTests`，否则判断为不确定。应先修正预期的具名测试选择；只有确实审阅过
文件内断言时才使用文件 ID。这不是通用零测试检测，也不能证明文件内部实际运行了什么；
其他报告生产者仍需核对选择语义。重新核验已保存报告也应用此规则，不因旧 pass 字段放行。

支持递归的 `testsuite`/`testsuites` 和 Node 的直接 testcase；未知结构子元素（含未支持的
重跑扩展）不忽略，结果保持不确定。支持 `properties`/`property` 及纯文本的
`system-out`/`system-err` 元数据。原始 XML 保留，记录中的 `summary` 仅含
`total`、`passed`、`failed`、`skipped`；核验重新解析完整报告，不只相信计数。

浏览器、设备或 Trace 的原始产物保留在原工具处，由宿主工具检查。
[附件](evidence.md)可复制限额内的已审阅普通文件导出，不能直接导入目录结果包或批准验收。
没有解析器不阻止正常研发，把文字声明伪造成通过的 JUnit 也不算验证。

## 退出码

| 值  | 含义                                                       |
| --- | ---------------------------------------------------------- |
| 0   | 结构有效、成功的本地操作或预览；验证时表示所选声明获得支持 |
| 1   | 当前适用的必要观察至少有一项失败                           |
| 2   | 外部条件未决、证据缺失或当前适用性不足                     |
| 3   | 输入、路径、存储/锁或其他操作错误                          |

必须读结果类型。预览的零退出不是验收；外部条件始终未决，没有人工强制通过开关。
附件列表退出零也不代表每条完整、当前有效或获批准。附件不改变 verify 的结论。
`--allow-external` 需同时有 `--run`，只是额外执行开关，不替代真实授权或平台审批。

## 恢复

`verdict.checks` 提供每项执行状态、重新解释的观察、原因及相对项目的日志路径。
缺少执行显示 `not-recorded`；陈旧记录中的历史 pass 不支持当前条件。
必须把观察、适用性和验收声明结论一起解释。

原始输出在 `.clinx/runs/UUID/`，不上传、不自动脱敏。
保存证据失败时保留已知执行事实与可用制品，但观察保持不确定。
无法建立执行事实的意外错误标为 `unknown`，不表示没有执行。重试写操作前先检查实际效果。
记录未写完时，部分日志不是已验证结果。SIGINT/SIGTERM 取消当前子进程组；
SIGKILL、系统崩溃或恶意进程脱离会话不保证完整清理。

新文件完整写入后才以排他最终文件名发布。崩溃可能留下未选取的 `.clinx-write-UUID.tmp`；
不能把它改名为正式回执或据此推断成功，应保留未知结果供诊断。
写入与读取采用相同的每文件 8 MiB 限额；多文件运行不是事务。

`.clinx/write.lock` 保存 PID、时间和唯一随机标识。释放前，clinx 核对文件身份及字节；
若其他进程或用户替换了该路径，则保留当前锁并报告清理未完成。崩溃后确认该进程身份及
没有其他写者，才能手动移除那一个锁；不自动抢锁，PID 存在不证明身份。
不同工作区根不是共享锁域。

`context` 返回 `no-checkpoint`、`inputs-match` 或 `reconcile-required`，
不重放、不选任务、不检查远端或进程存活。修订要提供完整约定和原因。
旧检查已移除或旧方案路径已迁移，不阻止有效的新约定替换；新约定仍须引用当前检查
和可读、未越界的文件，旧约定损坏或身份不符仍会拒绝。保留原 JSON，不重建旧引用字节；
具体见[修订绑定](architecture.md#输入绑定与恢复)。CLI 不回滚代码。
任务 ID 匹配 `^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$`，标识
`clinx/tasks/<id>/contract.json`。标题可以使用用户的语言，不是唯一键。
`task add` 拒绝已有约定，`task revise` 不允许更改 ID。
仅修改标题也会改变任务摘要，使此前匹配的交接和证据绑定发生变化。
推荐风格与可移植性限制见[任务命名](workspace.md#为检索与续接命名任务)，不要求迁移已有合法 ID。

### 约定修订中断后的核对

可携带的 `clinx/tasks/<id>/contract.json` 是唯一当前约定。参与协议的写入者在发布历史、替换约定前，将准确原始字节摘要持久化至 `.clinx/task-revisions/<id>/`，先持久化历史档案，再原子替换约定。最终回执区分观测到替换、原约定、相同字节、约定变化或缺失；它只是历史观测，不证明执行或验收。

若修订中途进程退出，活动意图会阻止后续约定写入（含新授权和缺失约定恢复）。如有残留工作区写锁，确认其所有者进程已退出后，仅移除该锁，再核对原事务并明确关闭所审阅的观测：

```sh
clinx task revision-recover feature --json
clinx task revision-recover feature --apply --digest REVIEWED_DIGEST --json
clinx task revision-receipt feature --record REVISION --json
```

关闭中断事务不会替换约定、应用候选约定或重放授权。保留历史档案及剩余暂存文件。预览提供暂存路径与观测摘要，便于本机核对；历史档案不一致时不能将其封存为有效结果。若响应丢失，先读取准确原回执再操作。不会改写旧历史来补造回执；约定变化或缺失时可能需要另一次明确修订或需求恢复。这些保证仅覆盖支持原子发布和目录同步的本地文件系统上的新版参与客户端，不涵盖任意外部编辑、旧客户端或分布式写入者。

`task list` 返回 `{tasks, nextAfter}`，包含标题、模式、检查点序号/时间、焦点/状态和问题，
不展开完整交接，也不核验当前检查适用性；列出的任务可能需要修订后
才能验证、执行或采集新记录。
查看每项 `issues`：损坏任务目录和符号链接单独报告，不隐藏健康任务；普通杂项文件不视为任务。
列表退出零只表示枚举成功，不表示每条记录有效。
只有任务文档的目录也可能没有 CLI 约定。缺失约定诊断保留这一事实，
不推断它是从未创建还是后来丢失。可以通过工作区文档入口继续任务，
或恢复原本应存在的约定；不要为消除诊断创建占位记录。
CLI 不从 Markdown 文件推断任务标题、验收或完成状态。

新检查点通过 `summary`、`next` 和 `blockers` 留存假设、观察与剩余工作，不再接受原来的可选
`loop` 输入。已经保存的版本 2 检查点仍可原样读取该元数据；它不授予权限或表示完成。
宿主负责迭代、预算和是否继续的决定。

检查点输入可选 `responsibility: {owner?, reviewer?, recipient?}`，分别记录负责人、审阅人和
预期接手人。值会去除首尾空白，必须是非空、最多 160 个字符的单行名称。更新普通进展时
省略整个对象，会保留最新可读检查点中的角色；传 `{}` 清空，传对象则只保留其中声明的角色。
最新检查点不可读时不继承角色。需求列表、上下文与续接说明展示这些记录标签，不代表已认证
身份、权限、审批或已接受交接。省略该对象的浏览器乐观重试使用原始可读编辑依据，不会把
其他人的角色修改确认成该次保存。

`task list` 和不指定任务的 `status` 默认每页 50 条，`--limit` 可取 1–200；
256 KiB 内容预算可能使页面提前结束。把 `nextAfter` 传给 `--after NAME` 读取下一页，
直到返回 null。原样传递游标；异常磁盘名称会编码，避免损坏条目使翻页无法继续。
按 ID 字典序而非最近时间排列，顺序读取、限制内存中的名称数量；
文件系统并发变化不构成一致性快照。已知任务不必先列举，直接 `context ID`；
配置不可用时用 `task show ID`。

`task show` 返回当前约定、完整的最近交接及一页修订历史。其 `--limit` 与 `--after`
用于按文件名字典序翻页；默认 50 条、最多 200 条，修订内容预算为 256 KiB。
损坏、不可读或超出预算的修订分别记入 `issues`，不隐藏健康记录；超大记录保留在磁盘，
按报告路径直接查看。翻页与诊断不会修复、删除或批准历史。

`task list` 不依赖配置或源根可用性。配置有效时，源根不可用不隐藏已有上下文、附件或回执：
`context` 报告源错误，`evidence list` 将本地绑定标为未知，`reconcile` 返回未知适用性。
执行、新检查点与附件采集仍要求当前输入可用。任务结构无效需先修复；
引用不可读时，上下文的 `taskDigest` 为 null，核验适用性未知，仍可查看历史制品。
执行或采集新记录前须恢复访问。
已移除的源或检查引用也不隐藏历史观察或交接，只将当前适用性保留为未知；
新工作开始前，按当前配置修订约定。

即使配置无效或当前约定不可读，`evidence list` 仍可检查已存附件的身份与完整性，
并将本地绑定标为未知、说明原因。它不重建缺失约定，也不授予恢复操作的权限。

最新检查点损坏、不可读或身份不符时，`context` 返回 `reconcile-required`，
`changes` 中给出诊断且 `checkpoint: null`，不偷偷回退到更早记录。
重建当前事实后可显式保存新交接，其序号越过损坏项并保留原文件，返回 `previousCheckpointIssues`。
这只恢复续接，不修复损坏约定、不可读的检查点目录或遗留写锁。

使用 `--allow-task-writes` 独立启用需求创建、修订、验收计划与消费者场景编辑，见[本地审阅](local-review.md#记录或修订需求)。

使用 `review --allow-checks` 独立启用已审阅工程检查的执行、状态和中断。命令继承系统权限，计划比较与持久操作编号不提供沙箱，见[本地审阅](local-review.md#执行已审阅的工程检查)。

`task handoff ID [--focus discover|contract|build|verify|learn] [--locale en|zh-CN]` 返回供预期已有 agent 使用的只读续接说明。默认 Markdown，显式选择 JSON；不分发 agent 或授予权限。见[本地审阅](local-review.md#将需求交给已有-agent-继续)。

交接自动定位协调工作区与所选源中已有的工程说明和 Skill 候选目录（最多十六个根目录）。
`engineeringNavigation` 记录已知的直接入口、有界说明或清单摘要及候选目录位置，不复制说明、清单或
Skill 正文。每个文件最多读取 256 KiB，累计最多 2 MiB；不枚举目录内容。遵守显式上下文
及源码排除项。沿适用原件使用已有宿主能力；目录存在不证明已启用或已获授权。导航变化
使已检查的交接需要重新准备，不改变任务的语义绑定。

`review --allow-workspace-setup` 独立启用工作区浏览中的显式来源映射预览与首次创建，不替换已有配置；固定任务审阅拒绝此参数。见[工程接入](local-review.md#无需手写-json-接入已有工程)。

可在工作区模式使用 `review --allow-check-writes` 登记或修订共享检查定义，见[本地审阅](local-review.md#登记或修订检查定义)。此权限不启用执行。

可使用 `review --allow-attachments` 保存观察附件，见[本地保存流程](local-review.md#保存观察与已有本地附件)。它独立允许本地文件预览与归档，不代表执行或验收权限。

## 原生会话续接

`task continue ID --host codex|claude --session UUID` 只读准备续接命令。
返回的 `--run` 命令要求操作 UUID、上下文摘要、准确启动摘要及 macOS/Linux 交互终端。
宿主配置与权限执行仍归原生宿主。`task host-operation ID --record UUID [--json]`
无需配置即可核对已保存进程状态和归档完整性，不会重放。
具体范围、未知状态恢复和未验证的宿主、会话边界见[原生终端续接](local-review.md#在原生终端会话中继续)。

`task sessions ID --host codex|claude [--source SOURCE --after CURSOR --claude-sdk PATH]` 显式读取一页有界原生元数据。Claude 需明确选择可信的已安装 Agent SDK 包目录。`task continue` 支持通过 `--source SOURCE` 指定任务声明目录。浏览器元数据读取需启用 `--allow-host-read`；Claude 还需在启动时明确选择 `--claude-sdk PATH`。不会启动原生回合，范围和限制见本地审阅指南。

浏览器原生续接：`review [ID] --allow-host-turns --codex-socket PATH`，两个参数必须同时指定。从已有私有、当前用户拥有的 Unix 端点查找匹配会话；未加载的会话须明确选择连接，提交时保留的会话必须仍为空闲。提交前准备并审阅原生配置，不自动启动守护进程。单次操作、审批与未知结果恢复见[本地审阅](local-review.md#在浏览器续接已有-codex-会话)。

## 准备需求草案并承接调查

```sh
clinx task handoff feature --purpose requirement --json
clinx task continue feature --host codex --session UUID --purpose requirement
```

`--purpose requirement` 固定使用 `contract` 关注阶段，准备任务级请求，要求返回一份严格的
`clinx-requirement-proposal` 最终答复。不能同时选择反馈、场景、验证记录、工作项或调查输入，
明确指定其他关注阶段也会拒绝。准备内容保留原始 intake 与准确的已保存决定，提供本地资料
摘要，并要求 agent 区分技术查证与必要业务判断。准备不派发 AI、不保存草案、不修改代码、
不运行检查、不改变模式或扩大权限。原生启动仍需已有的明确 `--run` 流程；这些指令不创建沙箱。

调查后更新草案时，两个命令都支持 `--requirement-investigation JSON`，格式为
`{"operation":"UUID","reportDigest":"SHA256"}`，必须与 `--purpose requirement` 一起使用。
它选择同一任务中、来自需求草案问题输入的一份完整且已确认完成的报告。系统核对准确操作、
报告摘要、原草案身份及问题顺序，并重新检查引用文件字节；不推断最近操作，不递归祖先报告。
已变化或不可读的引用保持为明确历史缺口。未保存的 decision 结论不会成为已记录用户答案，
准备新草案也不采用它。

此选择不同于原生上轮引用，也不同于 `--investigation-previous`；后者在
`--purpose investigate` 下带着同一不可变 `--investigation {"id":"UUID","digest":"SHA256"}`
问题输入继续调查。只有事实查证、没有业务决定的报告同样可用于准确更新需求；仍有系统缺口时
应先继续调查。请求记录与终端命令参数保留所选引用，准备及启动前重新核对上下文。缺档、
损坏、跨任务或摘要不符会明确失败，不静默删除引用。省略新选项时保留旧请求形状。

草案读取与采用通过本地工作台提供，没有另一个 CLI 采用命令。结构化路径读取明确选择且已完成
的浏览器原生答复，不导入复制或终端回复。草案支持约定中的标题、目标、范围、约束及非目标，
以及可选的现有验证和场景声明。各建议字段必须有来源引用或准确已保存决定作为依据；
来源字节匹配不证明理解正确。

草案仍有任何未解决问题时不能采用。当前且有依据的草案可经审阅后，一次明确任务修订保存，
保留原始 intake 文本、模式、权限约束、来源、上下文、决定和工作项。保留的 intake 变为
`reviewed`，采用不执行工作，也不记录验收。稳定提交身份用于响应不确定后的准确只读恢复，
不授予重放写入的权限。来源变化、仅 URL 的 intake 和恢复限制见
[需求理解](local-review.md#直接审阅-ai-的需求理解无需转录字段)。

## 为任务续接选择反馈

`task handoff ID` 与 `task continue ID` 支持可选 `--feedback REPORT`，读取同一任务中的指定报告，通过续接摘要绑定其历史及最新引用核对。原生准备在操作输入和命令中保留选择；所选上下文变化后需重新准备。选择不更新反馈状态，也不授予修复权限。见[所选反馈续接](feedback.md#带着所选报告进入原生续接)。

若需保留刚核对的反馈版本，可同时传入 `--feedback-selection JSON`，且只能包含
`sequence` 和 `digest`。取具体反馈读回的最新序号及 `latestEventSha256`；后者是最新事件
原始字节的 SHA-256。此选择必须伴随 `--feedback`；历史变化会在准备前拒绝，同序号字节
变化也会拒绝。工作台自动携带这些值，不新增用户输入字段。旧调用只提供反馈 ID 时仍读取
其最新历史。

## 选择消费者场景进行续接

`task handoff ID` 和 `task continue ID` 支持 `--scenario SCENARIO`，必须指定当前声明。
续接保留入口、准备条件、步骤、预期结果、恢复方式、目标、关联检查 ID，以及有界的
相关观察和反馈位置。明确观察关联与仅条件重叠的未归类候选分开保留。
元数据选择不检查归档字节或远端目标，使用前仍需核对相关原记录。

选择与已核对上下文贯穿终端及浏览器原生准备和提交；任务输入或已列元数据变化后
需重新准备。未知场景会被拒绝；若明确选择的反馈指向另一场景，需先核对冲突选择。
未指定场景的反馈可以同时选择，但不证明二者有关。超过 128 KiB 内联上限时，
所选场景 ID 仍保留在原任务定位信息中。选择不运行检查，不改变模式、范围、授权或反馈状态。

`review --allow-source-relocation` 独立启用工作区模式中已有来源的位置预览与修改，保留输入范围、检查和原配置字节。见[来源位置](local-review.md#将已有来源迁移到另一个检出目录)，此权限不启用执行。

`verify ID --run --work UUID` 将检查尝试明确关联到已确认的浏览器 AI 工作，保留普通执行记录并返回执行编号，结果页可跟随该工作的关联尝试。原任务／工程绑定与执行授权仍需满足；未保留任务绑定的旧工作不能建立此关系。参见[工作与检查关联](local-review.md#将检查关联到本次-ai-工作)。

针对成果检查，在 `--run` 中使用 `--candidate JSON`，选择准确候选的 `id` 和
`digest`；实时检查还需要该候选的准确 `observation: {id,digest}`。
`--work UUID` 可以和 `--candidate` 一起使用：前者标识检查尝试所属工作，后者标识检查目标。
不可用或已变化的归档在执行前拒绝。成果页的检查计划及回执复验保留准确选择，不推断最近候选。

执行器提供 `CLINX_VERIFICATION_CANDIDATE`（选择 JSON）及
`CLINX_VERIFICATION_TARGET`（含 `candidateManifest`、可选的 `observationManifest` 和
`capture` 路径的 JSON）。无关联检查不提供这两个变量。带准确观察的实时检查须按原观察的
选择器布局，将本次 `{version:1,records:[...]}` HTTP 捕获写入 `capture`。
预期制品身份应来自归档清单和准确原件，不另维护可变的预期清单。
原生命令应核对实际消费者行为，并用运行目标捕获覆盖业务检查的前后边界。
Clinx 在实际检查时间窗内重新计算捕获与所选制品及实例的关系。
捕获缺失、过期、损坏或不一致时，即使命令退出码为 0，候选结论也保持未确认。
普通源码检查只提供源码证据，不是运行认证。捕获属于本地观察，不是独立安全边界或业务验收。

原始执行结果始终保留。成果页显示明确关联的回执和摘要，不自动选择或续期历史结果。
候选反馈仍可交给原 Agent 修复，但任务级自动复验不能验证尚未选择的后继成果。
应登记后继候选，观察实际运行，再使用准确选择执行同一检查。

## 可体验成果记录

`candidate producer ID --record UUID` 读取准确、已确认的工作身份。
`candidate add ID --file PATH` 归档 agent 准备的组件、构建声明、原件与入口。`candidate observe ID --file PATH` 导入已有 HTTP 捕获；两者不执行构建、部署或网络请求。`candidate list ID [--record UUID] [--limit N]` 和 `candidate observations ID [--record UUID] [--limit N]` 读取有界本地档案。Version 3 交付进展应使用返回的准确摘要。缺少验收条件不阻止成果登记。选择、新鲜度、反馈与恢复语义见[浏览器指南](local-review.md#体验本次成果并原位反馈)。
