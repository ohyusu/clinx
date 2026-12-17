---
name: clinx-delivery
description: Deliver or repair a user-visible engineering change across existing or new applications, APIs, jobs and libraries. Use when implementation needs a concrete counterexample, consumer verification and an honest handoff.
---

Use this in the current conversation. No CLI, account or server is required. For a small, clear edit, do the work and check it without making the user fill out a plan.

Keep the requested deliverable separate from permission to edit and permission to run. For an investigation, return the evidence, a competing explanation, unknowns and a way to check. If only existing local tests are in scope, check their side effects and do not expand to installation, network access or starting services. For a patch without execution, give the baseline, diff, protected behavior and unrun checks. Keep the diff in the answer when project writes are not authorized. On handoff compare the old lines and, when available, the whole pre-change files. Share fingerprints only with permission. Respect local edits and flag differences outside the patch for review. Matching files alone cannot show that the behavior works. When the user wants both the explanation and the diff, return them together. On resumption check the saved agreement and original request. Resolve conflicts before acting and keep the same boundaries until the requester revises them. Do not proceed into the delivery steps below for these limited requests.

1. Restate the observable change, audience, protected behavior and authorized endpoint. For “keep my filters” distinguish going back from reopening on another device. If the difference changes scope, ask one concrete question before persisting data.
2. Pick a failing example and a nearby case that must keep working. In an empty project, describe how a wrong implementation would fail the first check. Use [scenarios](references/scenarios.md) to try competing rules on the same inputs. Keep required outcomes fixed during verification. Record any agreed change separately.
3. Find the controlling boundary with [navigation](references/navigation.md). Check permissions before running a command or changing files. Reuse existing tools. Preserve unrelated work.
4. Make the smallest adequate change. Exercise the actual consumer and observe the protected case on the intended candidate. Use [verification](references/verification.md) for failures, version changes, work across repositories or an independent installation and handoff.
5. Show what can be tried, what was observed, which version it applies to, and what needs a decision. Acknowledge missing coverage. Follow [knowledge maintenance](references/knowledge.md) only for a recurring issue.

If the example already works, verify that the user saw the same build. A corrected link can be the right outcome.
