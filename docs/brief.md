# From a document to acceptance checks

[简体中文](brief.zh-CN.md) · [Work and review](work.md)

## Choose the scope and define a test

Open 从文档选择需求 in new work and select Markdown or TXT, or paste text. Pick individual lines as requirements, protections, questions or context. Treat the suggested roles as hints. For “show the third trip on page two”, specify the filter, page size and expected trip. Ask the owner to resolve conflicting outcomes under the same conditions. Text comparisons can catch only some conflicts.

Supply a single-line decision of up to 600 UTF-16 units for each selected question. If undecided, deselect it or keep it as context. Context stays with the selection and adds no required check. Select at least one other role and click 分析并拟定验收例子. Review each trigger, expectation, method, consumer and data set. Refine the expectation while keeping its source reference. The web form proposes a change for a goal it fills from the selection. Both the question and the decision can help locate the project. Review the proposed finish, especially when a control such as “Release” shares its name with an actual deployment step. Analysis leaves work unopened. Acceptance still requires actual review.

## Reproduce with the CLI

With `clinx` installed, enter a project you may inspect. The example uses personal mode and keeps private files and work records in a temporary directory. Use regular files without symbolic or hard links. Choose a fresh file name for each `--save`.

```sh
unset CLINX_TEAM_ORIGIN CLINX_DATABASE_URL
project="$PWD"
private="$(mktemp -d)"
export CLINX_HOME="$private/work"
printf '%s\n' 'When the user opens page two, show the third matching trip.' \
  'Should unapplied edits change the results?' > "$private/input.md"
clinx brief inspect --file "$private/input.md" --json > "$private/inspect.json"
cat "$private/inspect.json"
```

Check the line numbers, excerpts and omission count before continuing in the same shell.

```sh
sha=$(node -p 'require(process.argv[1]).digest' "$private/inspect.json")
clinx brief select --file "$private/input.md" --digest "$sha" \
  --line 1 --as 1=requirement --line 2 --as 2=question \
  --answer '2=Keep the applied filter until Apply is clicked.' --save "$private/pick.json"
clinx brief verify --file "$private/input.md" --brief "$private/pick.json"
clinx assess "Filter trips" --root "$project" --brief "$private/pick.json"
clinx draft "Filter trips" --root "$project" --brief "$private/pick.json" --json > "$private/goal.json"
cat "$private/goal.json"
```

Check or edit the goal before opening work. The next steps add a protection and compare versions in the same shell.

```sh
clinx start trips --request first --file "$private/goal.json"
printf '%s\n' 'Keep the existing sort order when filters are cleared.' >> "$private/input.md"
clinx brief inspect --file "$private/input.md" --compare "$private/goal.json"
```

After checking the new version, select all three lines again.

```sh
clinx brief inspect --file "$private/input.md" --json > "$private/updated.json"
next=$(node -p 'require(process.argv[1]).digest' "$private/updated.json")
clinx brief select --file "$private/input.md" --digest "$next" \
  --line 1 --as 1=requirement --line 2 --as 2=question --line 3 --as 3=protect \
  --answer '2=Keep the applied filter until Apply is clicked.' --save "$private/new.json"
clinx draft --revise trips --brief "$private/new.json" --reason "Keep sorting" \
  --request sort --json > "$private/revision.json"
cat "$private/revision.json"
```

After reviewing the revision, run `clinx apply --file "$private/revision.json"`. If work has changed, draft again from current state. Keep the temporary directory private. The example clears team and database connection variables and sets `CLINX_HOME` in this shell.

## When the document changes

The requester opens 依据文档修订 under 工作信息与更多操作, reselects lines and reviews the impact before saving. Within one document version the original line number is used. Across versions, a line must occur exactly once in each document with the same trimmed text, role and decision to match automatically. Moving such a line preserves hand edits and verification conditions. Review old checks that have lost their link. They remain until addressed. Check coverage across combinations as new checks start in the first group. Verify and review the new revision again. Outstanding feedback can follow a unique, unchanged line. Retest or explicitly withdraw it before changing the disputed decision, check or consumer conditions. A new revision carries no prior acceptance.

`brief verify` compares the original bytes and excerpts. Even an added line elsewhere changes the digest and returns a nonzero exit code. The digest cannot establish authorship, decisions, completeness or acceptance. Incomplete reading cannot establish that text was deleted. A saved selection can be used independently for drafting. The source file is not watched.

## Limits and privacy

Use UTF-8 plain text or Markdown up to 512 KiB and 8,000 lines. The reader offers up to 256 candidates of at most 600 UTF-16 units each after trimming. Select 1 to 24 lines. Blank lines are skipped. Fenced code, some headings, long lines and nonempty lines beyond the display limit may be omitted. Check the count and the full original. The reader neither runs document instructions nor follows links. Transcribe and check images, recordings and office documents separately.

The browser reads locally first. Submitting for analysis sends selected text, roles, decisions and metadata (digests, read time, byte and line counts, line numbers, occurrences and omissions) to the chosen workspace. The picker excludes filenames and unselected text. Members with access to saved work history can see the excerpts. Project discovery may independently read files inside a project root. Delivery prompts contain the goal and reviewed checks, which can repeat source wording, and omit the full selection. Exported delivery profiles keep check content and remove document bindings. Check permissions and sensitive text before sharing. Terminal output and history can retain text too.
