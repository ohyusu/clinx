# 执行一次已审阅的操作

[English](execution.md)

在 macOS 或 Linux 上使用私有本地状态目录。`--state` 优先于 `CLINX_HOME`，默认目录为 `~/.clinx`。受信程序使用当前系统身份和继承的环境。执行器排除团队凭据、数据库地址等 Clinx 环境变量，只保留下文列出的三个操作标识。其他程序的凭据、配置和钩子仍可用。先核对程序、解释器、宿主配置、钩子、模型费用和工程。进程组只管理生命周期，工具仍可能创建独立进程或产生外部效果。

选用已有目录和受信程序的绝对路径，把请求保存在工程外。以下系统命令会打印一行文字。

```json
{
  "id": "hello-1",
  "host": "command",
  "cwd": "/tmp",
  "executable": "/usr/bin/printf",
  "args": ["hello\\n"],
  "timeoutMs": 5000,
  "maxOutputBytes": 4096
}
```

```sh
clinx execution hosts
clinx execution preview --work example --file request.json --json
clinx execution run --work example --file request.json --approve "$DIGEST"
clinx execution status --work example --id hello-1
clinx execution history --work example --id hello-1
clinx execution list --unknown
```

将审阅过的预览摘要赋给 `DIGEST`。上述命令只有 `run` 启动请求。预览绑定状态路径、当前用户、操作、工作、程序字节、实际目录和声明的输入。在 `inputs` 中填写结果依赖的已有文件相对路径。派发前发生变更会使预览失效。未声明的依赖、执行中的并发编辑和文件系统竞态仍可能影响结果，写入时建议使用独立检出。`targetRevision` 是可选版本标识，调用方可以通过 `execute` 提供实时授权检查。`expiresAt` 为可选的 Unix 毫秒时间。新操作需要新 ID 和新审阅。相同请求带原始批准再次提交时只读取原记录，即使操作已经改过文件。

默认时限 120 秒，合计输出上限 256 KiB，最大分别为一小时和 8 MiB。超时、取消或超出输出预算会停止本地进程组。外部效果需要单独确认。进程状态与验证结论独立，退出码为零无法证明测试覆盖或验收通过。首次运行会返回输出，只有确有必要时才用 `retainOutput` 在本机保留。待批准内容可能敏感。请勿共享状态目录，避免在命令参数、提示或文件中放入秘密。

## 接入宿主

指定已安装程序的绝对路径，将 `host` 设为 `codex` 或 `claude`，用 `prompt` 替换 `args`。`hosts` 只列出适配器的能力范围，不探测安装状态。启动真实宿主可能使用已配置的计费账号，需确认允许向所选宿主和环境发送本次工作。

| 宿主                             | 支持范围                                                                                     | 限制                                                                                                   |
| -------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Codex app-server v2 标准输入输出 | 新线程或明确选定同目录中非活动的 `session`，要求用户审批及不受信命令确认，支持原回合历史读取 | 不锁定其他原生客户端，不自动重放，不转移离线批准，不做长期授权。返回范围更大的沙箱或批准设置时拒绝继续 |
| Claude Code print 与 stream-json | 新会话、默认权限、有限内置工具，要求结果对应原会话且没有报告拒绝授权                         | 不转发交互批准，不查询原回合或恢复会话，未决效果需在宿主核对                                           |

保持 `run` 运行。在另一终端用 `status` 读取同一工作和操作，审阅完整待批命令或补丁，提交准确的问题摘要和原始批准。

```sh
clinx execution answer --work example --id turn-1 --approve "$DIGEST" --question "$QUESTION" --decision allow
clinx execution cancel --work example --id turn-1 --approve "$DIGEST"
clinx execution inspect-host --work example --file request.json --approve "$DIGEST"
```

可用 `deny` 拒绝单个请求。取消是独立操作。历史视图展示最近 256 个本地状态变化并标示截断。保存和领取分别记录，都不能证明送达。断线的批准不会转移到新会话。`inspect-host` 启动审阅过的 Codex 程序读取原线程和回合，不提交新回合，也不替换原结果。

查询及其辅助进程共用一个时限，取 `timeoutMs` 和 15 秒中的较短者。收到匹配的回复且查询主进程正常退出后，Clinx 会在剩余时间内等待本地进程组消失。只有只读回查享有这段额外等待时间。按 Ctrl+C 中断查询会停止本次查询的本地进程组。查询取消、超时、输出超限或因其他原因失败时，命令以非零状态退出，`hostState` 为 `unknown`。用 `queryState` 查看查询本身的状态，用 `recorded` 查看原操作的本地结果。回查成功也不会释放状态未知的原操作所占用的资源。

心跳超过十秒未更新时，状态显示未知并保留资源。核对原进程、宿主历史和外部效果。独立确认原执行者已停止后，才可通过 `clinx execution release --work example --id turn-1 --approve "$DIGEST" --review "我如何核实停止和外部效果"` 解除隔离。操作写入人工核实说明，保留原未知结果。

选用已有 Codex `session` 时，可同时指定 `priorTurn` 要求最后一轮仍是指定回合。Clinx 会在恢复前读取线程，提交前再核对恢复返回的历史。出现更新的回合、会话忙、历史不完整或无法确认时会停止提交。核对只代表读取时刻，最后一次读取后别的客户端仍可能介入。操作期间请避免在其他窗口使用这个会话。原生宿主提交后退出而没有确认最终结果时，请查原操作的实际影响。单凭异常退出无法断定执行失败。

[个人工作台](delivery.zh-CN.md#再次开始前核对原交付)可以按原执行绑定查回合，无需重建提示词。`latest` 和 `idle` 仅描述本次读到的历史，不授予后续执行权限。

单独执行原生操作时，`additionalWriteRoots` 可指定最多 11 个规范绝对目录，与工作目录、私有状态互不包含。此时必须独占执行，不能同时指定资源清单。预览绑定目录身份。Codex 须先确认工作区写入模式，才会在本回合添加可写目录。Claude 通过 `--add-dir` 接收目录。请核对整目录权限、宿主本地规则及可能的费用。[交付计划](delivery.zh-CN.md)通过 `host.writeLinks` 指定需编辑的关联工程。

## 并行工作和实际联调

计划包含 `steps`，每一步含 `request` 和可选前置 ID 数组 `after`。`parallelism` 默认 1，最多 4。用 `execution plan --work example --file plan.json` 预览，用 `execution run-plan --work example --file plan.json --approve "$PLAN_DIGEST"` 启动。计划发生变化需要重新审阅。步骤完成只表示进程完成，还应增加使用实际产物的下游联调命令。

默认串行。需要并行时，在各请求中列全共享资源，例如 `["port:7100","database:sample","cache:client"]`。空声明、共享名字、目录重叠和同一选定原生会话在同一本地状态内串行。此机制无法发现未声明的共享关系或协调不同状态目录。请隔离数据和缓存。命令会收到 `CLINX_WORK_ID`、`CLINX_EXECUTION_ID` 和 `CLINX_RUN_KEY`。同批冲突在其他步骤完成后重新尝试预留，外部持有的资源阻塞相关步骤。失败不妨碍无关步骤继续。

## 测试范围

`node --test test/execution.test.mjs` 验证有界命令、资源冲突、恢复和协议替身。构建后，将 `CLINX_TEST_CODEX` 和/或 `CLINX_TEST_CLAUDE` 显式设为受信程序绝对路径，执行 `node --test test/execution-hosts.test.mjs`。原生集成使用临时主目录与本机确定性模型响应。Codex 用例经过限定批准实际写入本地文件，随后查询原回合。Claude 用例核对文本结果。这些测试只证明相应条件下的宿主传输行为，未验证真实模型质量或账号。
