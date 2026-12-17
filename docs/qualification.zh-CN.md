# 核验指定发行包

当各位复核人能够在本机核对同一份候选内容时，可用 `clinx qualify`。这个流程不连接数据库和网络，不安装软件或执行仓库命令。请分别准备独立复核目录、私钥保管位置和仅含可共享证据的目录。不要提交私钥或真实用户数据。

## 冻结验收范围

```sh
clinx qualify catalog --json > catalog.json
```

查看 `requirements`。S01–S18 每项均有正常任务、区分错误实现的反例及应保持原状的邻例。G01–G14 各自有签字角色。G08 由产品与 QA 两人签，G10 由维护者和另一位实际采用者签。J01–J05 覆盖接手、恢复、学习、诊断及无需修改的情形。一套完整组合含 73 个检查、75 个逐项签字责任。一份签名报告可以涵盖多个决定。

从目录中取出 `policy`、`plan` 两个对象，分别另存为 JSON 文件。它们都是模板。补充全部空字段和 null。随包的六个 `Qualification*.json` 模型可核对格式，命令还检查角色分离、完整覆盖和时间顺序。

1. 参与者各自在本机生成 Ed25519 密钥对，例如 `clinx qualify keygen chair chair.pem --json > chair.public.json`。命令新建仅所有者可读写的密钥，拒绝覆盖。只交换公钥 JSON，另行核实参与者身份。
2. 在 `policy.json` 中登记全部作者、独立协调人和各位检查人。ID 和公钥都不得重复。每个角色明确分给一名检查人。除上述两个双签组合外，具备相应能力的人可以兼任多个角色。另行核对利益冲突。`expires` 填 UTC 毫秒绝对时间。
3. 独立保管人复核策略后运行 `clinx qualify trust policy.json --json`，通过单独可信渠道分发 `trust` 摘要。将事先约定的值赋给终端变量 `PIN`。核验时禁止从不可信证据目录临时计算信任值。撤销人员或密钥权限后需更换固定策略。离线工具无法自动发现外部撤权。
4. 在 `plan.json` 中填写范围、包组件 ID、策略有效期内的截止时间，以及实际环境、消费端、数据的不同组合。每个组合的 `binding` 填经独立核对的配置记录 SHA-256，并保留原件备查。将检查 ID 分给适用组合，按需在多个平台重复检查。不能遗漏任一目录项或缩小清单后自动判过。计划从未声明的平台需要人工核对。

运行 `clinx capture --root . --file build-input.json --json > candidate.json` 记录实际候选。以下为原创的构建输入示例，使用时需有对应文件。

```json
{
  "label": "reader-1",
  "summary": "Reader package for external installation",
  "configuration": "settings.json",
  "components": [
    {
      "id": "release",
      "source": ["src/reader.js"],
      "recipe": "package.json",
      "artifact": "reader.tgz"
    }
  ]
}
```

协调人签署包含计划、目录、信任策略、候选及指定包摘要的清单。以下为 Bash 示例，参与者在各自机器上设置相同的公开参数。

```bash
base=(--policy policy.json --trust "$PIN" --package reader.tgz)
clinx qualify freeze "${base[@]}" --plan plan.json --candidate candidate.json --key chair.pem --json > manifest.json
target=("${base[@]}" --manifest manifest.json)
```

## 独立取证

按策略中的检查人 ID 生成表单。以下使用 `verifier`。

```bash
clinx qualify form "${target[@]}" --id verifier --json > form.json
```

逐项对照验收条件，保留已冻结清单的摘要。`observedAt` 填冻结后的 UTC 毫秒时间，`actual` 写实际发生的事。结果可填 `pass`、`fail`、`unknown`、`timeout`、`skipped` 或 `takeover`。通过或失败时在 `files` 填至少一份非空原始观察，路径相对于证据目录，使用简单文件名。每个通过项的首份证据须独立，附加日志可共用。只使用获准共享且已脱敏的材料。

通过需要直接观察。按目录中的要求，真实设备使用 `hardware`，实际宿主回合或使用记录用 `host`，现场对照用 `field`。`simulation` 和 `self-report` 无法计入通过。G13 应附试验登记、独立[配对报告](evaluation.zh-CN.md)和跟踪原始证据。试验设计与统计口径另行独立复核。工具绑定材料及该检查人的签署声明，无法证明声明真实、仪器确实记录了目标事件或不同密钥实际由不同人持有。

```bash
clinx qualify sign "${target[@]}" --input form.json --root evidence --key verifier.pem --json > verifier.json
```

收齐全部签名报告及引用的文件，包括失败报告。一份报告可只含部分任务。重复提交同一份签名报告不重复计数。同一任务出现两份不同报告会阻止封存。保留争议观察，经独立裁决后用新清单重新开始。

## 复核与封存

每份签名报告传一个 `--report`。请将下面的示例扩展到全部检查人。封存前可先运行 `verify` 查看缺项，受阻时退出码非零。

```bash
audit=("${target[@]}" --root evidence --report verifier.json --report qa.json)
clinx qualify verify "${audit[@]}" --json
clinx qualify seal "${audit[@]}" --key chair.pem --json > seal.json
clinx qualify verify "${audit[@]}" --seal seal.json --json
```

只有协调人能封存准确的报告集合。封存表明所有分派都有结果。失败、明确未知和人工接管可以封存，仍会阻止就绪。缺项、角色不符、证据变更、包不匹配、过期或签名变化都无法得到正向结论。最终检查会重读所有已提供证据并核对封存集合。包内容变化后重新冻结并取得新观察。

仅当所有必需签名和检查均通过，才返回 `ready-for-review`。最终决定由独立复核人做出。`releaseAuthorized` 和 `superiorityCertified` 始终为 false。离线签名无法发现封存前隐瞒的报告或更新的封存记录。应独立保留收件登记，另行分发约定的清单及最终报告集合摘要，并复核范围和配置是否仍有效。

上限为 16 个组合、双签展开前 320 个检查分派、64 份报告、每份 JSON 输入 2 MiB、包 128 MiB、每项八份附件、单份附件 16 MiB。一次核验最多读取 1,024 次附件，共 256 MiB。拒绝符号链接和多硬链接证据。全程应使用稳定且权限受控的副本。
