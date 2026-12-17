# Clinx

[English](README.md) · [方法](method/README.zh-CN.md) · [从文档到验收](docs/brief.zh-CN.md) · [工作与审阅](docs/work.zh-CN.md) · [团队使用](docs/team.zh-CN.md)

从用户实际要完成的操作出发，找到控制结果的工程位置，提出能推翻错误实现的例子，在授权范围内运行已有工具，检查真实使用结果，最后由有权的人决定是否接受。

## 直接使用方法和技能

先看[方法说明](method/README.zh-CN.md)。用于[交付](skills/clinx-delivery/SKILL.md)和[知识工作](skills/clinx-knowledge/SKILL.md)的技能各自带有完整引用。可直接阅读，或用宿主正常支持的方式安装所选目录。无需 CLI 或团队账户。

## 可选的本机工作区

在安装了 Node 24.20 或更高版本和 npm 的 macOS 或 Linux 上，进入源码目录执行

```sh
npm ci
npm run build
node bin/clinx.mjs assess "换页时保留已选区域" --root examples/routes
node bin/clinx.mjs serve --root examples/routes
```

在原会话做小改动时，给 `assess` 加 `--session`，核对并复制说明即可，无需登记。也可在浏览器选择**查看建议**。需要跟进交付时再点**保存工作**。[开发交接说明](docs/work.zh-CN.md)可提供把构建成果交回原工作的命令。在**收到的反馈**中核对由你执行的工作还有哪些未结问题。

常回到同一工程时，可在源码目录运行 `node bin/clinx.mjs project bind routes --root examples/routes`。之后用 `node bin/clinx.mjs serve --project routes` 重新打开。首页可继续手动保存的本机草稿，也会列出与你有关的未决事项。在工作详情展开**工作信息与更多操作**可固定一项工作。了解[目录关联、恢复与隐私边界](docs/work.zh-CN.md)。

用 `clinx help COMMAND` 或 `clinx COMMAND --help` 查看用法，例如 `clinx assess --help`、`clinx capture help` 和 `clinx probe help`。多级命令可用 `clinx deliver run --help` 查看整组说明。帮助不会打开工作区或连接团队服务。加 `--json` 返回 JSON 字符串。

私下打开输出的本机链接。进程存活期间，持有链接的人可以操作个人工作区。按 Ctrl+C 停止服务。工作台目前使用中文。描述改动、审阅拟定的例子、确认范围。静态分析不会运行项目命令。选择能力不会替你安装到宿主或授予执行权。

筛选后列表看起来正确，点开却是另一条记录时，可[接入运行中的页面和服务](docs/delivery.zh-CN.md)。在实际页面选择条件和按钮。也可以继续在筛选与默认列表里分别点开结果，核对两条记录的编号。请用可信、可重复操作的本机应用，且追加的按钮应能在本地直接显示结果，无需访问网络。

知道本机静态站点地址，却不确定它使用了哪个工程时，可[从运行中的站点核对来源](docs/delivery.zh-CN.md#接入运行中的站点)。启动时指定候选目录、站点地址、浏览器与编辑程序。主动点开浏览器核对后，可以找到内容匹配的文件和可见控件。请确认匹配的工程、保护文字和可改文件。在隔离的测试页上，还可以试按能安全重复的按钮，选中以后每次交付都要检查的操作结果。如果要修的就是点击后出现的错误，选中出错的值，写下正确结果。记录藏在详情里时，还可展开并核对具体字段和类型。接入不会启动编辑程序。

对于可信的本机站点，可先[准备交付方案](docs/delivery.zh-CN.md)，再用 `clinx serve --root "$PROJECT" --delivery-profile "$PROFILE"` 启动。改动明确时，在首页输入想要的结果，点「核对本机交付」一起查看目标、检查和执行范围。可先编辑建议，点「保存并授权本次交付」才会保存并启动这次请求。刷新可以继续查看原交付。持有这个私有链接的人可以授权启动方案中的程序。

页面和服务分属两个工程时，可从[两次真实操作生成检查](docs/delivery.zh-CN.md#从两次真实操作生成检查)。选择过滤条件和按钮，对照可信版本或手工订正预期。也可使用已准备的方案。点[先复现再改](docs/delivery.zh-CN.md#先复现再改)，对比页面发出的请求与同轮直连结果，再单独核对建议修改的文件。只想看差异，可以在复现后结束。

需要安装时，对已审阅的构建运行 `npm pack`，再用 `npm install --global /absolute/path/to/package.tgz` 安装生成的包。也可以安装到项目本地。后续文档中的 `clinx` 在源码目录外可以替换为 `node /absolute/path/to/bin/clinx.mjs`。

| 你想做什么                               | 使用说明                               |
| ---------------------------------------- | -------------------------------------- |
| 找到可能相关的文件、工程和验证入口       | [上下文](docs/context.zh-CN.md)        |
| 明确目标，核对成果，跟踪反馈并给出决定   | [工作与证据](docs/work.zh-CN.md)       |
| 给一项工作选择并维护准确的能力版本       | [技能](docs/skills.zh-CN.md)           |
| 核对批准范围，查中断前的原始执行         | [执行](docs/execution.zh-CN.md)        |
| 授权一次本机实施和有限轮次的自动修复     | [交付](docs/delivery.zh-CN.md)         |
| 一起验证页面和服务                       | [真实消费者检查](docs/probes.zh-CN.md) |
| 验证独立安装、重启、并发使用和持久化队列 | [最终状态](docs/outcomes.zh-CN.md)     |
| 核对 Android 仪器化测试                  | [设备](docs/device.zh-CN.md)           |
| 分角色协作和服务端决定                   | [团队](docs/team.zh-CN.md)             |
| 在新任务上评估团队改进                   | [评测](docs/evaluation.zh-CN.md)       |
| 核对、备份和恢复                         | [运维](docs/operations.zh-CN.md)       |
| 固定候选并核对独立验收                   | [验收](docs/qualification.zh-CN.md)    |
| 在本机重现压力测试                       | [性能](docs/performance.zh-CN.md)      |

## 验证

`npm run check` 包含严格类型检查、构建、仓库检查和自动测试。`npm run test:package` 在源码外临时安装并调用。`npm run test:postgres` 和 `npm run test:ops:postgres` 需要本机 PostgreSQL 服务端工具。`npm run test:browser` 与 `npm run test:maven` 使用 Chromium，后者还需要 JDK 17 和 Maven。可将 `CLINX_BROWSER_EXECUTABLE` 设为已测试浏览器可执行文件的绝对路径，或用 `node_modules/.bin/playwright-core install chromium` 安装匹配版本。真实宿主和部署检查见[验证说明](docs/validation.zh-CN.md)。

工作区记录有范围和时效的观察。自动化结果不能替代人的验收、生产部署、需求完备性或生产力提升的证明。只运行可信程序，使用独立工作目录。执行桥使用当前系统身份和宿主配置，无法隔离恶意程序。
