---
name: ntv-shutdown
description: The user is going home or shutting the machine down — everything goes off, so wrap up now instead of working on. Invoked only when the user types /ntv-shutdown.
disable-model-invocation: true
---

# /ntv-shutdown

The machine goes off, or what workers run in restarts. Nothing
keeps running, so work in flight dies unless it is saved now. Not this: the user leaves
but the machine stays on → `/ntv-autopilot`.

## This turn

Wrap up now; never keep working while the user waits.

The user's words may tell you to wait for something first ("chờ reviewer xong, đạt thì merge"). Read
what it has produced so far, at once: when that already decides the outcome (a blocking finding: it will
not pass), take that branch now and wrap up. Not decided yet: say first, in
one line, how long it should still take and what happens either way, so the user can choose to wait or
switch off; then do every step below that does not touch it; it finishes → take the branch and wrap up the rest.

1. Stop workers and waits: Orca workers, background commands, `watch.sh` runs, servers
   you started.
2. Move scratchpad state somewhere durable: a `Resume:` line under the plan's title (worker, PR and run IDs only: no action, no scope; whoever resumes the block reads the plan again), or the repo's own place
   for it when the block allows.
3. Close terminals and worktrees you opened.
4. Report what is left: `**Đã làm:**`, then each unfinished item with where it
   stopped and the one thing needed to resume, then `**Ngoài phạm vi:**` and `**CHƯA kiểm:**`
   (`ntv-autopilot` `templates/report.md`).
