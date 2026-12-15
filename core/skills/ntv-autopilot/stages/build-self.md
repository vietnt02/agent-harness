# Build yourself: notes of Viet's

The coordinator builds a single track itself (`stages/build.md` § 1). The craft (a minimal change, no
unasked features, a test before the fix) is Claude's own; these are the notes it cannot know alone.
`CLAUDE.md` § Verification and claims holds the core of checking; this machine's rules (servers,
ports, heavy commands, the OS): `~/.claude/knowledge/may-local.md`.

## Production writes

- A write with no gate after it (Lark, n8n or a DB, a real job run, a send, a hand publish such as
  Power BI) is the coordinator's to run. Before it, `git grep` the field or table across every repo
  that reads it: the ask names each reader (workflow, its schedule, the source it compares) with one
  consequence line. A reader comparing against a mirror that syncs later is paused before the write
  and resumed once the mirror has synced, or both sides are written in the same run.
- A write whose result you cannot see (an odd redirect, a timeout, no confirmation page) counts as
  written: read the target (the order list, the record) before any second attempt. No access to read
  it: stop the whole series and ask who has it. A script that writes one item after another reports
  done, failed or unknown, and stops at unknown.
- Unmerged code runs only where the repo's docs allow (a local runner, a test deploy); never
  hand-copied to a server.

## Checks beyond `CLAUDE.md`

- Writing, changing or deleting tests, reviewing a diff's tests, or finishing a change that alters
  logic or touches an external system, real data, a schedule or permissions: `ntv-test` first.
- A layout or document: render every page, including pages the change can spread to; Power BI:
  PBIR/TMDL only. A sweep ("rename every X to Y"): a script scan of the result, done only at zero hits
  or a stated reason for each hit left. A migration (data, OS, folder to a new place): a machine diff
  of the whole target against the source, metadata included (`rsync -aHAXn -i`), then a functional
  test as a non-root user.
- Before "done", name where Viet will see the change and look exactly there. A ratio names its denominator, exclusions and every miss by identifier.
- Someone's bug fix: reproduce the bug first with a free read on the runtime the PR/MR blames (a log,
  a run's output, whether a setting is set there, never a secret's value); until then the diagnosis
  is reported `chẩn đoán CHƯA kiểm`, whatever the fix's own tests say.
- A production bug fix whose root cause is proven ships, in the same PR/MR, a machine check that
  fails if that cause returns (a build guard, a test on that path); without it, it does not merge. A
  cause not yet proven is reported `CHƯA kiểm`, and the change never merges described as the fix.

## Waiting

- A check needing a state that has not arrived: create it on the test surface (a dev-DB timestamp,
  a `probe-*` row deleted in-turn), or run the job by hand on a copy of its schedule config and of
  every state it reads (`ntv-test` § 2). Never wait on a scheduled run more than 5 minutes away:
  trigger it, unless timing itself is under test; with no right to, give the user the step and its
  link in that turn. CI and a working worker cannot be hurried: wait in the background.
- A run you wait on goes through `~/.claude/scripts/watch.sh` (`--help`): `--once` in the foreground,
  then the same check as the background loop.
  Its command reads the run that produces the result (the CI job, the DAG run), not only the target
  it changes: a target can look right while the run still fails.
- Before saying "can't": name the rule that forbids it and who can open it, then ask that person in
  the same turn (the user, when it is the user).
