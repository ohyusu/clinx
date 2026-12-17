# Everyday work in clinx

[简体中文](../zh-CN/daily-work.md)

For the product home, start with [your first requirement](cold-start.md). This guide
covers the detailed workbench. Run `clinx workbench --locale en`, open the printed
private URL and visit `/legacy` on the same origin in that tab.

## Start a requirement

1. On **My work**, choose **New work** if the composer
   is collapsed, then describe the outcome you want. A short description is enough to
   begin. **Materials and scope** opens the advanced form for project scope and additional
   information.
2. Choose **Create work**. If projects are not connected yet, the action is **Continue ·
   choose projects**. Complete setup in the same tab: review the existing directories and
   return with the original draft.
3. After saving, the current work opens preparation for that same requirement. When an installed
   Codex is available, choose **Connect Codex and continue** here; success rereads the
   retained request. Review the project scope and permissions, then explicitly choose **Start delivery**.
   Saving, connecting or opening preparation does not start the model.

Saving a requirement keeps it available even when the AI host is not connected.
A saved requirement, a prepared request and a running operation are different states.
See [initial project setup](cold-start.md) and [AI connections](local-review.md#connect-an-existing-ai-host-visually).

## Continue existing work

On return, **My work** opens with the saved work list. It reads current summaries for at
most the first 12 entries in the current list and highlights up to three that need a reply,
a state check, a change or review. These highlights cover only that read range. Use the
list or search to find other work.

Use **My work** or the sidebar work list to reopen a requirement. Search its title,
recorded owner or handoff notes. A card's main button follows the current work summary;
when that summary has not been read, **Open work** lets you inspect the requirement.

| What needs attention                        | Where to continue                 |
| ------------------------------------------- | --------------------------------- |
| Work is running or needs your response      | The original AI work or request   |
| Results or investigation findings are ready | The specific result or report     |
| Feedback needs attention                    | The original recorded problem     |
| A blocker, handoff or state needs checking  | The original work or its overview |

Inside a task, **Current work** is the main entry. Its destination follows the current
work summary: the original request when work is running or waiting, or the specific
result when one is ready. The work title and sidebar entry use that same context;
opening them does not start execution. **Details and tools** keeps supporting records,
the brief, team collaboration, scenarios, acceptance and evidence available when needed.
The sidebar keeps **Team**, **Projects** and **Settings** alongside **My work**.

Saved handoff notes remain under **Recorded context** on the list. Filters describe those
recorded handoff states; they are not filters for live AI status or business acceptance.
Read the original work before acting on an unconfirmed state.

## Work with your team

Open **Team** in the sidebar, or **Details and tools → Team collaboration** inside a
local requirement. Connect using your own team identity, then select work in the inbox.
You can read its goal, responsibility, results and feedback before creating a local
association. Connection settings and supporting records open when needed.

Use the personal, review or feedback filters to narrow the loaded shared work.
The page states its loaded range; load more when a partial list is not enough.
**Continue local work** opens an existing exact association. When you are ready to work
locally, review the shared goal and select an existing local requirement, or create one
in the chosen project scope. Changed team requirements must be reviewed and associated
at their current version before sharing another result. Claiming responsibility does not
start AI work; prepare execution on the local work page.

## Review results and continue from feedback

When a result is ready, **Current work** and the work's main action open that specific
result. Read the answer or available artifact in the main area, with feedback beside it.
Final answers appear as readable Markdown; original records and supporting checks remain
available in details. Review the selected result's changes and remaining gaps. When its
current state cannot be confirmed, follow the original work to check it first.

For a completed native delivery whose inactive thread and selected observation or
candidate artifact can be verified, describe the change beside the result and choose
**Continue editing**. After the feedback
is confirmed saved, preparation opens with that exact result and feedback. Review the
preview and choose **Start delivery** once to begin the new work. **Save feedback only**
keeps the opinion on the result without opening preparation. An unknown save or later
recovery stays in place for read-only inspection; it does not navigate or resubmit
automatically. A plain-text answer without a selected observation or candidate remains
readable and can lead back to its original work; it does not acquire a version-bound
feedback action merely because text is available.

On the team page, publish the exact candidate you have reviewed. A successful publication
means the team received that candidate; it does not mean it was accepted.

Choose the specific team feedback you want to use. After it is saved locally,
use the feedback's readable title and **Continue this feedback** to reread
that saved record and open its existing continuation action. This also works after
refreshing the page. The action keeps the original feedback and work identity;
it does not silently choose a newer result or start a model.

For a full walkthrough, see [team delivery](team-workflow.md).

## When something needs attention

| What you see                                | What to do                                                                         |
| ------------------------------------------- | ---------------------------------------------------------------------------------- |
| A request has no confirmed result           | Read the original request's status. Avoid submitting a replacement.                |
| The shared requirement changed              | Review the current version and its project association before publishing.          |
| Feedback was saved but work has not started | Continue from that feedback and check the current AI connection and permissions.   |
| A local record is only partly saved         | Open its original record and use the explicit finish-saving action when available. |
| Connection or record reading failed         | Keep the existing work, correct the reported access or input issue, then reread.   |

Diagnostic identifiers and receipts remain available in details. They support
recovery; you should not need to copy them to follow the normal UI.

[Browser reference](local-review.md) · [Team service administration](team-service.md)
