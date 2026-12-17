# 验证方法与适用范围

[English](validation.md) · [独立验收](qualification.zh-CN.md) · [性能](performance.zh-CN.md)

## 构建并运行

选择可信、干净的源码检出与 Node 24.20 以上版本。执行 `npm ci` 后可用 `node_modules/.bin/playwright-core install chromium` 安装浏览器，也可通过 `CLINX_BROWSER_EXECUTABLE` 提供可信的本机程序。验证最终状态时显式设置该变量。PATH 中应有 JDK 17、Maven、PostgreSQL 17 的客户端和服务端工具。仅当 Maven 已有完整缓存时才设置 `CLINX_MAVEN_OFFLINE=1`。不需要连接现有数据库。

```sh
npm ci
npm run check
npm run test:package
npm run test:browser
npm run test:maven
npm run test:outcomes
npm run test:postgres
npm run test:ops:postgres
```

默认检查包含 TypeScript、生成的模型、测试、依赖版本和本地链接。两份便携技能会比对共享引用。先改知识技能的引用，再运行 `npm run skills:sync`。修改指南时先逐一对照实现核实双语操作，再运行 `node scripts/hygiene.mjs --record-reviewed-guides`。摘要只能发现文件有变化，无法判断内容是否准确。

浏览器旅程覆盖提交工作、反馈、逐项决定、打开旧版链接以及双身份交接。Java 测试用两个模块与浏览器联调，切换实际服务，分别引入客户端错误和依赖库错误。预约场景启动本机进程并使用持久化数据。PostgreSQL 测试使用临时集群和本地套接字，恢复测试分别建立源、目标集群。请在有权执行这些操作的机器上运行。

## 固定同一个安装包

选择源码目录以外的全新私有目录，将绝对路径设为 `NEW_EXTERNAL_DIRECTORY`。启用原生应用前核对两份程序路径和宿主测试。以下示例需要安装两个受信宿主和匹配的 Chromium。也可改用经批准的浏览器路径。

```sh
export CLINX_TEST_CODEX="$(command -v codex)"
export CLINX_TEST_CLAUDE="$(command -v claude)"
export CLINX_BROWSER_EXECUTABLE="$(node -p "require('playwright-core').chromium.executablePath()")"
export CLINX_TEST_DELIVERY_BROWSER="$CLINX_BROWSER_EXECUTABLE"
npm run test:candidate -- "$NEW_EXTERNAL_DIRECTORY"
```

命令只打一次包，在源码目录外安装、核对安装依赖，并在从已安装包复制的文件上运行测试。保留 `clinx.tgz`、`evidence.json`、日志及截图，每阶段复查文件摘要集合。宿主测试启动本地真实程序，使用隔离配置和确定性的本机响应。没有测量线上模型质量。Android 使用协议替身，无法据此验收物理设备。默认包括 SQLite 负载测试。要显式运行性能指南中的 PostgreSQL 负载，可在最后追加 `--million`，需要额外时间和空间。结果私下保存，复跑后仍应检查省略的阶段、失败和原始日志。跳过测试或缺少宿主时无法得到完整工程结果。

## 理解结果

查询成功只表示读到当前状态，结果可能不完整，务必查看字段。`execution run-plan` 有受阻或未完成步骤会返回非零。`device run` 要求进程完成、观察通过且有回执。已批准的探针要求本次所有检查均通过且仍适用，包括探索项，并且当前工作已可审阅。交付要求当前版本处于待审阅状态。`evaluate grade` 即使执行判题成功也会在 `failed` 列出失败项。`qualify verify` 未核齐时返回非零。上述操作均不授予部署权限。

比较性能和效果需使用独立评估与预登记试验。记录实际用户、模型回复、设备、任务纳入规则、版本、权限、成本和追踪时间。错误和人工介入也计入分母。签名和本机通过均无法证明用户收益。
