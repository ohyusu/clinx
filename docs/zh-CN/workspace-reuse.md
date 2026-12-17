# 复用已有项目的工作区定义

[English](../en/workspace-reuse.md)

工作区定义共享经过审阅的工程标识、输入范围、资料引用和检查方法。每台机器单独提供目录绑定。应用后创建或更新普通的 `clinx.config.json`，现有任务、执行和证据模型继续使用这份配置。

这是一次明确的配置复用。它不会自动同步其他开发者的代码目录，也不会让两个工作区持续保持一致。工程 ID 是声明的项目身份，不代表已经核验 Git 远端或仓库归属。

## 从已有配置的工作区导出

在持有配置的协调目录上运行：

```sh
clinx --root ./coordination workspace export --json > workspace-export.json
```

JSON 结果包含：

| 字段                     | 含义                                                               |
| ------------------------ | ------------------------------------------------------------------ |
| `definition`             | 可移植的版本 1 定义，包括 `name`、`sources`、`context` 和 `checks` |
| `definitionDigest`       | 规范化后的可移植定义摘要                                           |
| `configDigest`           | 导出机器当前配置原始字节的摘要                                     |
| `executed` / `readiness` | `false` / `not-checked`                                            |

每个工程保留 `id`、`inputs` 和 `exclude`，省略本机 `path`。资料引用与检查参数保留其声明的含义，包括副作用分类和结果格式。导出只读取配置，不打包源码正文、任务记录或执行历史。

分享前请审阅导出的文本。命令参数和描述本身可能包含私密值或特定机器的信息。导出会准确保留这些内容，不声称自动清除秘密，也不会替另一套操作系统改写命令。

## 在另一台机器上绑定目录

接收方的协调目录和所选工程目录必须已经存在。请使用导出定义中的真实工程 ID。相对绑定路径以接收方协调目录为基准，也支持明确填写的绝对路径。

下面的原创示例假设导出的工程 ID 为 `app`，接收方已有同级代码目录 `../app`：

```sh
node --input-type=module <<'NODE'
import { readFileSync, writeFileSync } from 'node:fs';

const exported = JSON.parse(readFileSync('workspace-export.json', 'utf8'));
const request = {
  definition: exported.definition,
  bindings: [{ source: 'app', path: '../app' }],
  expectedConfigDigest: null,
  reason: '在本机已有代码目录上复用经过审阅的项目定义'
};
writeFileSync(
  'local-binding.json',
  JSON.stringify(request, null, 2) + '\n',
  { flag: 'wx' }
);
NODE

clinx --root ./new-coordination workspace preview --file local-binding.json --json > binding-preview.json
```

定义中的每个工程都必须恰好有一条本机绑定。多余、重复或缺失的绑定会被拒绝；两个工程 ID 也不能解析到同一个目录。

`expectedConfigDigest: null` 明确表示接收方还没有配置。无效、不可读或由符号链接指向的配置属于错误，不会被当作空工作区。

更新已有配置时，先对**接收方工作区**运行 `workspace export --json`，把返回的 `configDigest` 放入请求。不能把导出机器的摘要当作接收方的当前版本。

## 审阅预览并应用

预览会解析所选本机文件、计算输入范围摘要、核对资料与工程引用、检查工作目录和结果文件边界，并检查当前任务引用。共享资料的排除规则仍具有原有优先级；不会为了让导入通过而读取已排除的内容。

请审阅解析后的目录、工程与方法变化、命令参数、资料入口、当前任务影响和配置模式：

| 模式        | 应用已审阅输入后的结果                                   |
| ----------- | -------------------------------------------------------- |
| `create`    | 创建缺失的 `clinx.config.json`                           |
| `replace`   | 替换当前配置，在配置历史中保留之前的原始字节与文件元数据 |
| `unchanged` | 保留现有配置字节，不重写配置文件                         |

返回的 `digest` 标识本次预览，包含本机配置版本、所选输入观察、任务契约、目录绑定和审阅理由。相关输入发生变化后，需要重新预览。

审阅 `binding-preview.json` 后，把它的摘要加入应用请求：

```sh
node --input-type=module <<'NODE'
import { readFileSync, writeFileSync } from 'node:fs';

const request = JSON.parse(readFileSync('local-binding.json', 'utf8'));
const preview = JSON.parse(readFileSync('binding-preview.json', 'utf8'));
writeFileSync(
  'reviewed-binding.json',
  JSON.stringify({ ...request, expectedPreviewDigest: preview.digest }, null, 2) + '\n',
  { flag: 'wx' }
);
NODE

clinx --root ./new-coordination workspace apply --file reviewed-binding.json --json
```

应用会在进入现有工作区写锁前和持锁期间重复核对。配置、所选输入、资料文件或当前任务契约发生变化时，旧预览不能继续应用。这一步登记的是项目配置；运行检查或启动智能体工作仍是独立的明确动作。

## 当配置文件本身也是输入

已有定义可能把 `clinx.config.json` 纳入工程输入。在新机器上，即使该文件尚不存在，预览也可以计算应用时将写入的准确配置字节。

`plannedConfiguration` 字段把这份计划与对现存文件的观察区分开：

- `observation: "planned"` 明确表示计划。
- `current` 记录检查时是否已有真实配置。
- `digest`、`bytes` 和 `mode` 描述拟写入文件。
- `selectedBySources` 标识哪些工程摘要包含这些计划字节。

只有接收方协调目录自己的 `clinx.config.json` 可以采用这种投影。预览不会补造另一代码目录中的同名文件，也不会补造缺失的父目录。其他缺失输入仍然报错。资料引用继续要求真实文件；计划配置不会悄悄变成可读取的资料正文。

配置未变化时，计划保留当前真实字节，包括原有格式。替换时，计划描述拟写入的新字节，原文件仍然存在。普通运行时的文件指纹计算继续读取真实文件。

如果某个工程选择了整个协调目录，请明确把可变的 clinx 元数据排除在该范围之外，通常使用 `exclude: [".clinx"]`。导入不会暗中改动共享输入定义来隐藏写锁或生成记录。

## 保持当前任务的工程范围

新建和修订任务已经明确保存所选工程 ID。复用定义不会重写这些任务契约。

旧契约可能省略 `sources`，其含义是使用所有已配置工程。导入定义或登记工程如果会改变这个集合，系统会拒绝，直到受影响任务的工程选择得到明确审阅。错误会指出 `clinx/tasks/<id>/contract.json`，并提示使用 `task revise`。现有修订流程可通过 `clinx task revise --help` 查看。

检查还会拒绝移除任务已选工程、删除任务引用的检查方法，或把检查方法移到任务范围之外。损坏的当前契约或超出有界检查预算也会明确阻止写入；不能依据一页不完整的任务列表授权变更。

保留这些引用不代表每次配置编辑的含义都没有变化。修改工程输入选择器、资料或检查定义，可能使之前准备的执行计划或证据不再适用。仍由既有版本与适用性检查判断这些影响。

## 使用工作台界面

从工作区接入页打开工程定义复用入口，页面路径为 `/workspace-definition`。页面可以读取、下载当前定义，也可以粘贴或上传定义。它既接受单独的可移植定义，也接受完整的 CLI 导出结果。

为每个工程绑定本机目录，填写审阅理由，然后请求预览。展开资料与检查命令，核对变化后明确确认保存。修改定义、目录或理由都会使之前的预览失效。需要重新读取或预览时，页面会保留用户草稿。

通常的 `workbench` 编辑配置已提供相应能力。单独启动 `review` 界面时：

- 通过该页面创建配置，需要 `--allow-workspace-setup` 和 `--allow-check-writes`。
- 替换已有配置，还需要 `--allow-source-registration` 和 `--allow-source-relocation`。
- 没有启用导入时，仍可读取和导出当前配置。

这些能力允许经过审阅的配置写入，不授予检查执行权、原生 host 权限或结果验收。浏览器当前最多接受 256 KiB 的定义文本，HTTP 绑定请求上限为 1 MiB；超限会明确拒绝。

## 响应不确定时如何恢复

先对接收方工作区重新运行 `workspace export --json`，检查当前配置以及应用结果返回的历史路径，再准备下一次写入。历史记录使用 `phase: "prepared"`，仅仅存在该记录并不能证明配置文件已经完成替换。

可根据新的当前配置摘要重新审阅未变化的定义。系统不会强行应用过期请求，之前的任务和历史记录也会保留。静态成功表示经过审阅的配置已登记；运行就绪、执行成功和业务验收各自需要对应证据。
