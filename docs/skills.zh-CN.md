# 为本次工作选择技能

[English](skills.md) · [无需安装的方法](../method/README.zh-CN.md)

可以直接阅读任一内置 SKILL.md，所有引用均在本技能目录内。可选 CLI 默认将个人记录放在 `~/.clinx/skills`。设置 CLINX_HOME 后改用其 skills 子目录，`--state DIR` 优先。请选择专用私有目录，Unix 权限设为 0700。

```sh
clinx skills list
clinx skills suggest "修复分类筛选回归"
clinx skills preview change1 builtin/clinx-delivery
clinx skills lock change1 builtin/clinx-delivery --confirm PREVIEW_DIGEST
clinx skills read change1 clinx-delivery
clinx skills read change1 clinx-delivery references/scenarios.md
clinx skills inspect change1
```

将 PREVIEW_DIGEST 替换为刚核对的摘要。推荐先匹配声明的触发词，再检查项目、排除词、有效期、撤回、依赖与权限。没有合适内容时可以不推荐。需要指定范围时，预览和锁定都传相同的 `--query TEXT`、`--project NAME` 和可重复的 `--permit LABEL`。这些本地选择参数不会授予执行权。复用原任务快照，改选请使用新的任务修订编号。

自定义状态目录时，先将 `STATE` 设为已有个人工作所在的私有根目录。`deliver` 和运维命令使用根目录，`skills --state` 直接指向技能库。假设该库已经锁定任务 `change1`，计划里设置了 `"skillTask": "change1"`，两条命令应这样配对。

```sh
clinx skills inspect change1 --state "$STATE/skills"
clinx deliver preview --file plan.json --state "$STATE"
```

## 导入核对过的内容

```sh
clinx skills import personal offline ./reader
clinx skills import guide project ./reader
clinx skills import shared team ./reader
clinx skills import archive git ./local-clone --commit FULL_COMMIT --subdir skills/reader
clinx skills group readers shared/reader@2 --required shared/reader@2
clinx skills preview change2 +readers --project classes
clinx skills decline shared/reader@2
clinx skills allow shared/reader@2
clinx skills withdraw shared/reader@2 "已停用"
```

每次导入一个技能。外部仓库先在本机取得可信副本，用完整提交号读取已提交对象。离线包和团队来源使用提供者给出的已解包目录。发布者需要另外核实，可用 `--digest` 比对预期清单摘要。来源标签和描述由用户提供。工具不会定期下载或联网查询撤回。

SKILL.md 头部使用单行 name 和 description。没有 clinx.json 时内容摘要即版本。项目来源必须声明适用项目。以下是 reader 的配套文件示例。

```json
{
  "owner": "editor",
  "version": "2",
  "projects": ["classes"],
  "triggers": ["课程列表"],
  "excludes": ["考勤"],
  "permissions": [],
  "dependencies": ["builtin/clinx-knowledge@1.0.0"],
  "conflicts": [],
  "examples": ["检查筛选后的课程列表"],
  "expiresAt": "2030-01-01T00:00:00Z",
  "withdrawn": false
}
```

依赖与组合成员都要指定准确的来源、名称和版本。可选项被拒绝后跳过，必要项缺失则阻止选用。撤回后，旧任务也不能继续通过受管入口读取或激活该技能。已经导出的文件和正在使用它的宿主无法直接召回。工具不授予执行权或离线执行权。单个技能最多 128 个文件、单文件 1 MiB、总量 4 MiB、路径八层，仅支持可移植名称。链接、隐藏项和特殊文件会被拒绝。不会运行导入代码。

## 按需安装

```sh
clinx skills install change1 clinx-delivery HOST_DIRECTORY
clinx skills install change1 clinx-delivery HOST_DIRECTORY --confirm INSTALL_DIGEST
clinx skills status clinx-delivery HOST_DIRECTORY
clinx skills remove clinx-delivery HOST_DIRECTORY
```

宿主父目录必须已存在，与私有状态分开且在同一文件系统。优先为任务使用独立目录。每次安装一个目录，依赖需分别处理。安装和移除各自要求最新预览摘要。文件仅本人可读写，无执行权限。受管文件丢失可经确认修复。用户修改、新增文件、链接和所有权不清都会阻止替换。旧版保存在私有目录。不会自动升级或覆盖未受管内容。

中断后，从 status 读取待处理操作编号，执行 `clinx skills recover NAME HOST_DIRECTORY ID` 或 `clinx skills cancel NAME HOST_DIRECTORY ID`。恢复时若文件已变化，保留两份供人工核对。目录切换期间目标可能短暂不存在，请暂停其他写入。私有 SQLite 日志仅协调本机库进程。

状态检查读取实际文件，无法证明宿主已经识别。用 `clinx skills observe TASK NAME DIGEST HOST read EVIDENCE_ID` 记录一项特定版本的自报。适配器可通过 SkillLibrary.observe 提交直接观察。inspect 分开列出可见、读取、自报使用、行动一致和报告的对照结果，不据此推断收益。共享引用在 clinx-knowledge 维护，构建前执行 `npm run skills:sync`。

## 上报后直接核对记录

核对锁定的内容后，把 DIGEST 换成 `skills read` 返回的摘要，给本次事件选择一个证据编号。

```sh
clinx skills observe change1 clinx-delivery DIGEST desk read reading1 --inspect --json
```

上报和检查共用一个本地事务。检查失败会回滚新增记录。回复丢失时，记录可能已经写入。只要所选版本和采集仍可用，用相同任务、宿主、编号和内容重试会返回原始 `receipt` 和最新 `inspection`。同号改内容会被拒绝。停采、删除或撤回后可能无法重放，可用 `export-observations` 核对保留记录。普通读取不会自动上报。

个人工作台选用和交付时都会核对标题和完整目标正文，包括排除词。每次预览或向宿主派发前，都在新的事务中一次核对所有锁定版本。校验文件时无需加载可选的使用历史。打开选择面板，点击**刷新能力记录**即可更新对应版本的计数。宿主可见与读取、自报、行动符合、对照记录分别显示，面板不返回宿主和证据编号。缺记录时是否采用仍未知，不能凭次数判断收益。

## 只保留需要的观察

默认不会自动采集。任务、宿主和证据请用简短的代号，避免填入姓名、提示词或原文。请使用私有终端。导出会显示某个已锁定任务仍保留的观察、记录编号和计数。没有剩余观察的技能，用法仍是未知。统计范围仅限该任务已选择的技能。

```sh
clinx skills export-observations change1 --json
clinx skills stop-observing change1
clinx skills forget-observations change1 ID
clinx skills forget-observations change1 ID --confirm PREVIEW_DIGEST
```

可选择永久停止该任务的新报告和适配器观察，已有记录仍可查看。选择性删除时，将 ID 换成导出的一个或多个记录编号。清除该任务全部观察时，两条删除命令都用 `all` 替代编号。核对显示的范围后，传入此次预览的准确摘要。观察集合或停采状态变化时需要重新预览。技能被撤回后仍能删除观察。冻结的依赖、归属记录、原文件和宿主安装保持不变。

本地库保留计数和带密钥的摘要，拦截相同任务、宿主、证据编号的重放，换内容也会被拒绝。若换了编号则无法识别同一事件。备份和恢复时请保持整个私有 SQLite 库完整。旧备份、终端输出和另存的导出可能仍有被删除的内容。恢复旧快照前，保持离线并先核对快照之后的停采和删除记录。逻辑删除不能保证物理擦除。
