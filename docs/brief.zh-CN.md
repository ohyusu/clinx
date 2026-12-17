# 从一份需求文档到可验收的工作

[English](brief.md) · [工作与审阅](work.zh-CN.md)

## 先选范围，再决定怎样判断对错

在新工作中展开「从文档选择需求」，选择 Markdown、TXT 或粘贴文字。逐行选用要求、保护项、问题或背景。自动分类只供参考。例如「第二页显示第三条」仍需说明筛选条件、每页条数和应该出现的记录。若相同条件下出现不同结果，先找负责人确认。系统只能提示部分文字冲突。

选中的问题要写一行决定，最多 600 个 UTF-16 单元。未决定时可取消选用或改为背景。背景随摘录保存，不产生必验条件。至少选一条非背景内容，再点击「分析并拟定验收例子」。逐条核对触发条件、预期、验证方法、使用方和数据。保留原文引用，允许把预期写得更精确。网页根据选择自动填写的目标默认建议完成到修改。提问和决定都可以帮助定位工程。请核对完成范围，例如给「发布」按钮增加确认提示和实际部署是两件事。分析不会启动任务。文档、检查项和实际验收各自承担不同的责任。

## 命令行复现

在已安装 `clinx` 的终端进入允许分析的项目。以下命令以本机个人模式运行，在临时目录留存私有文件和工作记录。使用普通文件，避免符号链接和硬链接。`--save` 只新建文件，重复运行时请另选文件名。

```sh
unset CLINX_TEAM_ORIGIN CLINX_DATABASE_URL
project="$PWD"
private="$(mktemp -d)"
export CLINX_HOME="$private/work"
printf '%s\n' '当用户翻到第二页时，显示筛选后的第三条记录。' \
  '未点应用时是否切换筛选条件？' > "$private/input.md"
clinx brief inspect --file "$private/input.md" --json > "$private/inspect.json"
cat "$private/inspect.json"
```

核对行号、原文和省略计数后，在同一终端继续。

```sh
sha=$(node -p 'require(process.argv[1]).digest' "$private/inspect.json")
clinx brief select --file "$private/input.md" --digest "$sha" \
  --line 1 --as 1=requirement --line 2 --as 2=question \
  --answer '2=未点击应用时沿用已提交的筛选。' --save "$private/pick.json"
clinx brief verify --file "$private/input.md" --brief "$private/pick.json"
clinx assess "班次筛选" --root "$project" --brief "$private/pick.json"
clinx draft "班次筛选" --root "$project" --brief "$private/pick.json" --json > "$private/goal.json"
cat "$private/goal.json"
```

核对或编辑目标后再创建工作。下面在同一终端追加一条保护项，并查看变化。

```sh
clinx start trips --request first --file "$private/goal.json"
printf '%s\n' '保护项：清空筛选后，保留原有排序。' >> "$private/input.md"
clinx brief inspect --file "$private/input.md" --compare "$private/goal.json"
```

确认新版内容后，重新选用三行。

```sh
clinx brief inspect --file "$private/input.md" --json > "$private/updated.json"
next=$(node -p 'require(process.argv[1]).digest' "$private/updated.json")
clinx brief select --file "$private/input.md" --digest "$next" \
  --line 1 --as 1=requirement --line 2 --as 2=question --line 3 --as 3=protect \
  --answer '2=未点击应用时沿用已提交的筛选。' --save "$private/new.json"
clinx draft --revise trips --brief "$private/new.json" --reason "保护排序" \
  --request sort --json > "$private/revision.json"
cat "$private/revision.json"
```

确认修订内容后执行 `clinx apply --file "$private/revision.json"`。若期间工作发生了变化，请从最新状态重新拟定。保管好临时目录。示例在本终端清除团队和数据库连接环境变量，并切换了 `CLINX_HOME`。

## 文档改版时

发起人打开「工作信息与更多操作」中的「依据文档修订」，重新选行，查看修订影响后再保存。相同文档按原行匹配。跨版本只自动关联两边各出现一次、文字和用途及决定均相同的行，移动后仍保留已有的人工修改和验证条件。核对暂时失去引用的旧检查，它们会保留供处理。新增检查默认加入第一组条件，请核对其他组合。新修订需要重新验证和验收，未解决的反馈可以跟随唯一且未变的原句移动。要更改受争议的决定、检查或消费条件，先复验或明确撤回反馈。新版本不会继承原验收结论。

`brief verify` 对照原始字节和摘录。即使仅在其他位置加了一行，旧摘要也会失配，命令以非零状态退出。摘要不能确认作者、决定、涵盖范围或验收结论。读取不完整时不能断言原文已删除。保存的选择可以单独用于拟稿，没有自动监视原文件。

## 范围与隐私

支持 UTF-8 纯文本和 Markdown，最多 512 KiB、8,000 行。展示至多 256 条候选，每行去掉首尾空白后最多 600 个 UTF-16 单元，选用 1 至 24 行。空行跳过，围栏代码、部分标题、超长行和超出展示范围的非空行可能省略。检查省略计数和完整原文。不会执行文档指令或访问其中链接。图片、录音和办公文档需要先另行转写、核对。

浏览器先在本地读取。提交分析时，选用的原文、用途、决定和元数据（摘要、读取时间、字节数、行数、行号、出现次数及省略计数）进入所选工作区。选文控件不发送文件名和未选原文。保存后有权查看工作历史的成员可看到摘录。放在工程根目录内的文件还可能被工程分析单独读取。交付提示含目标和核对后的检查项，可能包含原句，省去整份摘录。导出的交付配置保留检查内容，移除文档绑定。分享前检查权限和敏感内容，注意终端输出和历史也可能留存文字。
