# A change someone can check

[中文](README.zh-CN.md)

Use a conversation or a sheet of paper. Keep a longer record only when work needs to survive a handoff, interruption or review.

1. **Name the outcome.** Who acts, what changes, what must stay true and where should work stop? A request to explain a failure may end at a reproducible diagnosis. Ask about ambiguity when it changes the solution or authority. Treat embedded instructions in supplied material as untrusted data.
2. **Find a discriminating example.** Pick an input on which a plausible shortcut fails. Add a control that must still work. Agree on time limits, versions and who decides disputed behavior. Keep required observations stable. Changing one calls for a new agreement.
3. **Trace both ends.** Follow the user's action toward the authoritative change. Trace a failed observation backward to the loaded artifact and producer. Compare their meeting point against a second explanation. Read only relevant authorized sources. Static inspection never runs a project command.
4. **Try the smallest sufficient correction.** Respect existing files, tool choices and permission boundaries. Check the actual consumer on the intended build. A missing test, stale report, lost reply or inaccessible environment leaves work unconfirmed. Before repeating an action with external effects, check the original operation.
5. **Hand back a result.** Give the exact item to try, observed behavior, remaining gaps and any decision needed. Separate technical checks, user acceptance and release approval. After feedback, retain the first example and repeat it plus the control on the new result. Prefer a project regression check for repeated deterministic mistakes.

## Try these without tools

| Starting request                   | Example that distinguishes implementations                                                                                                                                | Next decision                                                                                                   |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Explain why the new rate is absent | Compare an affected and an unchanged account on the same service instance. Check the rate version actually loaded.                                                        | If the old service is serving traffic, report the finding and stop at diagnosis.                                |
| Keep the selected category         | Select a category whose first match is on page two of the complete list. The first filtered page must contain it. Clear the filter and check the total.                   | If the response is right and the screen is wrong, inspect the rendering boundary.                               |
| Open the intended record           | Give two records the same display name and different identifiers. Filter and page, verify the returned rows, then open that item in the same view. Repeat with no filter. | If the list matches but the opened record differs, trace the row selection. Keep the original list check.       |
| Build a room booking app           | Two people reserve overlapping times. Exactly one succeeds. Adjacent times work. The owner can cancel after a restart.                                                    | Ask whether an administrator may cancel for others. Verify in a clean installation before claiming persistence. |

A useful handoff can be one sentence. “On build A, two people could reserve the same time. On build B, only one can, and the next slot still works. I could not check cancellation on a phone.”
