# Android 断网与重连检查

[English](device.md)

仅选用可清理的测试设备、合成账号和已授权数据。适配器使用受信 Android Debug Bridge 连接本机 5037 端口，明确指定唯一序列号，并在 Android 用户 0 下启动已安装的仪器化测试。工程测试可能改变应用或设备状态。Clinx 不请求安装、枚举设备、卸载或重置设置。本地超时或取消不能保证远端测试已停止，发起新操作前需核对设备。

选择当前目标修订和候选上的自动化设备检查。将组合的 consumer 写为 `android:emulator` 或 `android:hardware`，environment 和 data 分别与计划中的 route 和 dataset 对应。应用与测试包各自需要一个可读取的 base APK，测试包要锁定摘要。不支持分包。

```sh
clinx device preview --file device.json --json
clinx device run --file device.json --approve "$DIGEST"
clinx device status --work example --id phone-1
```

使用审阅后的预览摘要。可用 `--state` 指定私有状态目录。计划包含下列字段。

| 字段                                       | 取值                                                       |
| ------------------------------------------ | ---------------------------------------------------------- |
| id, work, expected, rev, candidate, window | 新操作 ID、工作 ID、事件序号、目标修订、候选摘要和观察窗口 |
| combination, check, component              | 声明的组合 ID、自动化设备检查 ID 和应用组件 ID             |
| serial, kind, adb                          | 测试设备准确序列号、emulator 或 hardware、程序绝对路径     |
| app, testApp, runner, testClass            | 独立的应用与测试包名、仪器化执行器和测试类全名             |
| testApk, dataset, route, expectedState     | 测试 APK 的 SHA-256、数据和路由 ID、预期最终状态的 SHA-256 |
| timeoutMs                                  | 可选 5,000–300,000 毫秒，默认 90,000                       |
| enrolled                                   | 真机必需的签名登记                                         |

每次只跑一个测试。执行器收到 `clinxRun`（本次 UUID）和 `clinxCheck`，须在仪器化状态或结果中恰好输出一次 `clinxTrace`。UTF-8 JSON 用标准规范 base64 编码，解码后不超过 32 KiB。包含 `run`、`check`、`component`、`dataset`、`route`、`loaded`（数组，字段 `id`、`artifact` 为组件 ID 与实际观察到的产物 SHA-256）、`events`、`applied` 和 `finalState`。应测量实际运行、配置和数据，不能照抄预期值。每个事件包含 `name`、同一操作标识 `operation` 和单调递增或相等的 `elapsedMs`。按顺序观察 offline、queued、background、foreground、reconnected 和 settled。实际生效次数应为一，状态摘要应匹配。工程测试负责状态编码和生命周期观察。该记录只支持限定范围内的工程观察，不独立证明后台账本或普遍的真机效果。

真机由运维人员独立核实，在私有状态目录预置 Ed25519 公钥 `android-inventory.pub`。`enrolled.identity` 包含 `platform` 为 android、`kind` 为 hardware、`serialHash` 与 `fingerprintHash` 分别为 UTF-8 序列号和去除首尾空白后系统构建指纹的 SHA-256、`expiresAt` 为 Unix 毫秒时间。对键名排序的紧凑 UTF-8 JSON 在 Clinx 外做 Ed25519 签名，其标准 base64 写入 `enrolled.signature`。登记过期或存在模拟器冲突标志时阻止测试。该方案信任运维登记，不能从密码学上证明设备一定是真机。

测试前后核对设备序列号、系统镜像、开机身份、已安装应用与测试 APK 字节以及仪器化绑定。未知或不完整观察不能通过。原操作在本机保留规范化轨迹和原始报告摘要，观察单独写入准确授权的工作版本，验收另行决定。执行前验证者先预约当前工作窗口。预检失败记为未知观测。仪器化中断或回执丢失时，工作保持未决，本地执行继续占用资源。中断时用 `device status` 和 `show` 核对，检查原测试进程、设备和后台效果。确认已停止后，通过 [execution release](execution.zh-CN.md) 释放未知的本地占用，再提交包含核对理由的 `reconcile` 命令解决工作中的未决操作，由此开启新观测窗口。原批准请求仍然适用时，重复提交复用已有执行。目标变更后使用新操作。自动化适配器测试使用协议替身，真机效果仍需独立实验室验证。

仪器化输出须依次包含两个状态码 1、0 和最终结果码 -1。唯一的轨迹放在已有结果中，不能为此额外发送一条状态。多组件候选的轨迹必须逐一报告实际加载的全部组件标识和制品摘要，每项仅出现一次。设备动作通过但组件不全或错版时，观察不适用。`device run` 在进程、回执、观察或当前检查未完成，以及观察不适用时返回非零。查看 `applicable`，用 `clinx show` 核对其他必验项与决定。
