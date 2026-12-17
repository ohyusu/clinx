# 离线检查与恢复

[English](operations.md)

这些命令供有权查看整库所有项目的运维人员使用。选择可信的私有机器和本地 POSIX 文件系统，目录只允许当前用户访问。不要把命令开放为普通成员接口。备份为明文，可能包含工作内容、成员令牌摘要、路径、Skill 文件、批准详情及留存输出。按组织的访问和到期规则加密保管，另行托管加密密钥。通过独立可信渠道保存返回的 SHA-256。能同时替换归档和摘要的人也能篡改数据。

个人工程关联、本机草稿和固定项单独保存在 `local-notes.sqlite` 中，由 `.clinx-notes.id` 标识。工作备份不包含它们。需要保留的输入请先自行按资料要求另存。不要把这两个文件移植到恢复目录。完成恢复复核后，另行检查工程并重新关联。若本机记录不完整，保留原目录核对，系统不会自动重置。

## 检查并备份

停止写入、宿主操作和自动任务。即使心跳过期，也要核对原操作实际产生的效果。归档放在状态目录外，目标必须全新，父目录必须存在。将下列变量换成核对过的路径和独立保管的摘要。

```sh
clinx ops health --state "$STATE" --json
clinx ops backup --state "$STATE" --to "$ARCHIVE" --json
clinx ops verify --from "$ARCHIVE" --digest "$SHA256"
clinx ops audit --from "$ARCHIVE" --digest "$SHA256" --section members --json
clinx ops restore --from "$ARCHIVE" --digest "$SHA256" --to "$NEW_STATE"
clinx ops health --state "$NEW_STATE"
```

本地检查以只读方式逐个打开已存在的数据库，检查完整性。支持的四处路径都相对于指定状态根目录，分别为 `workspace.sqlite`、`execution/operations.sqlite`、`delivery/requests.sqlite` 和 `skills/library.sqlite`。各库分别取快照，并发写入可能造成跨库不一致。先处理未完成的 Skill 安装。活跃执行或交付占用会阻止备份。未知和过期操作保留未决状态，不自动重放命令。

个人工作区、交付日志和执行日志各有一个随机编号，首次使用时同时写入对应的 SQLite 库和状态根目录下的私有文件（`.clinx-root.id`、`.clinx-delivery.id` 和 `.clinx-execution.id`）。停服后复制时须连同隐藏文件一起保留。缺失一份或两份编号不一致会拒绝打开。请先保全原始文件，核对可靠备份后再恢复。逻辑备份会检查编号，恢复时会重新生成。两份同时丢失、一致回退到旧快照、整套更换工作区都超出此检查的能力。恢复运行前须和原宿主核对最新回执。

对照 `included` 检查应有数据库。`omittedEntries` 统计每个受管目录下一层的其他条目数量。恢复结果的 `omittedAtSource` 列出原始遗漏计数。依赖归档前先逐项检查，另行备份保留的 Skill 旧版本、宿主安装文件、外部状态、设备登记密钥、源代码、产物、观测文件和宿主历史。即使遗漏计数为零也无法保证这些内容可用。单独指定在标准布局外的 Skill 状态目录需另用数据库原生方式备份。

本地 PostgreSQL 使用端口 5432 对应的私有 Unix 套接字目录、本地认证以及对全部 Clinx 表有完整读取权限的角色。健康检查和备份改用以下来源参数。恢复时另外传入受信 PostgreSQL 程序目录的绝对路径。

```sh
clinx ops health --pg-socket "$SOCKET" --database "$DB" --user "$ROLE"
clinx ops backup --pg-socket "$SOCKET" --database "$DB" --user "$ROLE" --to "$ARCHIVE"
clinx ops restore --from "$ARCHIVE" --digest "$SHA256" --to "$NEW_STATE" --pg-bin "$BIN"
```

只读可重复读事务仅采集 public 内已知的 Clinx 表。本地操作记录另行归档。其他数据库对象、角色、授权和配置不在逻辑备份范围内。使用同一版应用表结构。工具检查表和列集合、记录关联及序列计数。上限为 30 万行、128 MiB 归档，实际容量还受内存限制。更大规模或持续写入的部署应使用数据库原生备份、事务日志保留和演练过的时间点恢复流程。

## 阅读健康报告

- 覆盖范围包含当前未归档事项的必验组合。分别统计未决核验、缺少适用事实、结论未知、冲突、失败和被排除的观测。通过 `overViewLimit` 识别证据量超过交互视图上限的事项。报告不产生验收决定。
- 检查活跃和未决工作、已失效的授权版本、反馈、待处理安装和遗漏文件。`attention` 表示需要复核。无告警也无法排除没有记录的外部效果。
- 成本分母为登记过的全部试验分配，保留缺失和失联观测。各研究区分币种和阶段。`completeRowsSubtotalMinor` 仅把价格齐全的记录按最小货币单位累加，任何记录缺价时 `totalMinor` 为 null。时间或使用观测缺失单列。`currentSigners` 为 false 时仍保留历史统计。未登记的模型或基础设施支出不计入。
- 每项研究的 `status` 与配对报告采用同一判定。严重事件、题目泄漏、不可比、观察未满或数据不足都触发复核，即使价格齐全也一样。分别统计 `severe`、`contaminated`、`incomparable` 和 `incompleteObservation`。误报完成、返工及相邻退化也触发 `attention`。同一条记录可能同时有多项风险，不能把分项相加当作总样本。

快照包含受管组件文件的实际内容，包括尚未移除的过期或失效文件。`ops audit` 的 `artifacts` 列出清单，`files` 列出仍保留的组件标识和上传事件，不输出文件内容。检查会重放文件回执并核对留存文件。撤回无法清除较早的备份。恢复期间保持文件分享关闭。恢复访问前，用独立记录核对快照之后的撤回、换版、目标修订、归档、审阅分派和成员授权变更。外部产物仍需另外备份。

## 切换前逐项复核

恢复先在全新私有目标创建 `.clinx-recovery` 标记，再在本地创建当前表结构、按值导入并逐表回读。行数和摘要匹配才生成 `verified.json`。失败或中断的目录保持隔离。崩溃后检查数据库进程是否仍在运行。解决原因后使用另一个全新目录恢复，禁止复用半成品。

1. 核对原始摘要、验证记录及应有数据库。旧系统保持停写或撤销其写入权，继续关闭外发。用 `ops audit` 分别查看 `members`、`works`、`receipts`、`artifacts`、`files`、`observations`、`execution`、`delivery` 和 `skills`。私有清单每页默认 25 条，将返回的 `nextOffset` 传给 `--offset` 直到 null。`--limit` 最多 100。
2. 对照当前身份管理记录核查成员授权版本，补齐后续撤权、轮换凭据，通过受控存储恢复外部密钥。与新日志核对操作序列。在原宿主和下游系统核对未决效果，包括快照后的操作。只要有可能已生效就保持冻结。缺少本地回执不能授权重派。
3. 独立核验所引用内容的摘要。更新任何 Skill 前重新核对目录归属和已装文件内容。确认没有其他活动副本可写。读取、写入和外发分别签收，保留验证记录。有任何一项不通过就继续隔离。
4. SQLite 经管理人员批准后，仅将 `.clinx-recovery` 移至状态目录外的私有审计位置，明确选用新路径。PostgreSQL 全新 `cluster` 已停止，禁用 TCP 和默认套接字监听。恢复角色为 `clinx_recovery`，本地 trust 只供隔离演练，数据库 `postgres` 默认只读。访问前由数据库管理员建立私有认证和受限角色。核对完成后，获授权管理员可重置该数据库的 `default_transaction_read_only`，在外部留存恢复标记，再显式切换客户端。管理员可以绕过这些控制，严禁以 trust 认证对外开放恢复集群。

## 演练

从源码构建后运行 `node --test test/operations.test.mjs`。本机具备 PostgreSQL 工具时，`npm run test:ops:postgres` 创建两个临时隔离集群，恢复前停掉第一个。测试覆盖受控丢数、记录损坏和写入中断。实际部署的恢复耗时和可接受数据损失需另行测量。

## 恢复时保留后续的 Skill 观察停采和删除决定

旧备份可能仍含已删除的观察，也可能允许早已停止的采集。恢复前，请取得同一 SQLite Skill 库最新的可信备份，以及两份独立保管的摘要。每次尝试都要使用全新的目标目录。

```sh
clinx ops restore --from "$ARCHIVE" --digest "$SHA256" --to "$NEW_STATE" \
  --privacy-from "$NEWER_ARCHIVE" --privacy-digest "$NEWER_SHA256" --json
```

两份归档都要包含该库，且观察密钥一致。第二份的采集时间必须更晚，保留原任务锁、停采标记和删除回执。原有观察必须内容不变或有相应的删除记录。发现不一致时停止恢复。写入任何数据库前，恢复程序先过滤已删除的观察，仅从较新归档带入停采标记、删除回执和计数。即使任务在原备份之后才创建，这些限制也能阻止重放。较新归档中的观察、任务锁、文件和授权均不导入。两份源归档保持不变。

请检查结果和 `verified.json` 中的 `observationPrivacy`。状态为 `applied` 时，核对第二份摘要、采集时间、过滤的旧观察数量以及新增的停采和删除标记数。已验证的表摘要对应过滤后的目标库。省略两个附加参数时，`unchecked` 表示可能遗漏后续决定。`not-included` 表示原归档不包含 Skill 库。保持目标封存，直至核对完最后一次已检查快照之后的所有决定，包括另行处理的成员撤权和 Skill 撤回。仅凭归档无法证明它是最新的。已有备份和导出副本仍需另行管控访问和到期处置。
