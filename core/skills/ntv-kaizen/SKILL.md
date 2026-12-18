---
name: ntv-kaizen
description: "A hook is a guardrail for the commands agents actually write, never a wall: no attack simulation, no patching variant by variant. Record what this session showed a hook, script, skill or ambiguous rule must fix (harness defects, serious breaks no hook stops, ambiguous rules; never a clear rule merely broken) as files on the Desktop for Viet's next kaizen session, once at session end: in the turn that sets the session's last plan `status: done`, or when Viet asks for it (the session-end hook, for Claude and Agy alike, sends the turn back when no kaizen file was written and this skill was not loaded after that plan closed). During the work no file is written: a mistake is fixed in the task's output and named in the report. Also load it before the first edit when Viet types /ntv-kaizen or asks to read, check or discuss the kaizen files on the Desktop (`kaizen-*.md`, \"check kaizen ở desktop\"): that is a kaizen session, which applies each file and then deletes it."
---

# /ntv-kaizen

A hook is a guardrail for the commands agents actually write, never a wall: an agent always finds
another route, and only the permission mode stops one. Agents work toward the user's goal, not
against it: a hook names the risk on the ordinary command and the agent picks a safer route; that is
all it is for. Build a hook, and brief its reviewer, on those common commands; a fix is done when they
hit and miss right. A reviewer's "it can be bypassed with …" is no blocker and opens no round: no
attack simulation, no patching variant by variant. A kaizen that grows a hook for a new variant is
the loop this stops.

## Record a mistake

1. During the work no kaizen file is written, and none is offered: a file never settles a
   mistake. Fix the task's output first in this turn (redo the check, correct the answer), name the
   mistake in the report at full severity with no mitigating fact, and return to Viet's topic.
2. At session end (the session's plans, at least one, all turned `status: done`, or Viet asks), read the session transcript
   (`.jsonl`), never memory, and list only what a hook, script, skill or reworded sentence must
   fix. Rules are text: a clear one is broken now and then, and rewording it fixes nothing.
   First ask two yes/no questions; a no to either is no file. Did the agent or the harness take a
   wrong step (a risk that data read the right way carried on its own, such as a secret someone else
   pasted in a chat or mail, is no)? Can a check, hook, script or wording stop it without blocking a
   flow that runs or the automation the team plans? A decision of Viet's (the last kind below) is
   filed without them. Then file only:
   - a defect of the harness itself: a hook or script misfired or lacks a step it is the only
     route for, or a skill followed to the letter gave a wrong step (`## Rule đã phạm`: "lỗi của
     harness");
   - a serious break no hook stops yet: a secret Claude sent or wrote outside the session (a
     message, an issue, a PR) or printed from a file or the environment, a write to production or to
     data others read, a tier-C action done wrong; its `## Hướng kaizen` is that hook, never a sentence,
     and only when that hook matches a command shape naming no one system's host, database, table or
     path (a force push, a send, printing the environment); a break of a rule that names one system (a
     VPS, a database, a repo's data) is no file: that system's repo (its `docs/`, or the shared
     `knowledge/` repo of its team, never `~/.claude/`) holds the rule, and the harness never grows a
     hook per system;
   - a rule sentence two fair readings of which lead to two different actions; the fix rewords
     that sentence, never adds one;
   - a decision of Viet's that changes the harness: a rule, skill or default now gives a step he
     overruled, and his words state a lasting rule ("from now on", "always", "every …"), not a step
     for the task at hand (its file takes the decision sections, step 3); an instruction for the work
     at hand (another model while one's quota is out) changes no harness and is no file.
   Anything else is no file: a command shape a hook missed (a hook catches the common path,
   never every route; only the permission mode is a wall), a clear rule broken without such
   harm, Viet's intent misread (both
   fixed in the session, step 1), or a break of Claude Code's built-in instructions (system
   prompt, tool descriptions) that no rule file repeats, whatever its consequence: Viet cannot
   change them.
3. Per failure pattern, `ls ~/Desktop/kaizen-*`: a file already has it → add a `## Lần lặp`
   entry there. Otherwise write `~/Desktop/kaizen-<yymmdd>-<slug>.md` (Vietnamese), whole in
   itself: it never points to a plan or a session's temp file, which the kaizen
   session never opens:
   - `# <one-line title>`, then `Phiên: <task> (session <id>)`.
   - `## Chuyện đã xảy ra`: timed steps, Viet's words quoted, and what it cost him (time, rework,
     a decision made on a wrong answer). A secret the transcript shows is written `[redacted]`.
   - `## Rule đã phạm`: the exact sentence and its file, or "lỗi của harness".
   - `## Mẫu lỗi chung`: the mechanism, and why no check caught it.
   - `## Hướng kaizen`: each fix and every `file:dòng` a `grep` of its concept finds in the target
     repo. A fix works unremembered (hook, script, safe default, a `knowledge/` fact) or rewords
     the ambiguous sentence; "be more careful" fixes nothing.
   A decision of Viet's (step 2) takes these sections after `Phiên:` instead: `## Quyết định` (his
   words verbatim, the time, the question asked with its options), `## Căn cứ` (the data and
   reasons, copied in), `## Mọi chỗ phải sửa` (the `grep` of the changed concept in the target
   repo and every line it prints, each with its fix or why it stays), `## Câu chưa chốt` (what the
   decision leaves open).
   The final report says how many files were written, or that the transcript held none.
   A session that dispatched workers writes `~/Desktop/kaizen-<yymmdd>-danh-gia-worker-<session id first 8>.md`,
   read from the transcript and `worker-list`: per worker its model and effort, its answers to the
   builder checklist (`ntv-autopilot` `stages/build.md` § 2), review rounds until it passed, and the
   kind of each finding (wrong logic, missed edge case, off the spec). It is data, not a mistake, and adds nothing to `counts.md`.
   A kaizen session writes no such file: before its PR merges, it adds the same counts to
   `adapters/models/<model>.md` in that PR (an action of its plan, as an evaluation file is applied below),
   so its session end has nothing left to write.
4. Never offer to apply a kaizen; Viet opens a session for that. A harness defect met during other
   work gets no fix, PR or ask to open one in that session.
5. In a kaizen session no kaizen file is written: what step 2 would file, met there, is fixed in that
   session, with no ask (anything else only in the task's output, step 1), once the topic at
   hand closes (Viet opened the session for this; a new file costs him another session).

## Apply kaizen files (a session where Viet opens them)

- A kaizen file is the view of the agent that wrote it, in that session's context, its "lỗi của harness"
  label included: Viet's words and what happened are read again from its transcript, its cause checked
  at source (a hook: rerun the real command). Then, before any fix, sort it: a file about a rule that
  names one system or the business (a VPS, a database, a repo's data) is closed with no change, its
  rule left where that system keeps it (its repo, never a hook or rule of the harness, which runs on
  every machine), and Viet hears in one line where that rule lives; a clear rule broken, a premise
  the transcript disproves, or a hook that did its job is closed with no change too; only a step the
  harness itself gave wrong, within what the harness owns (the repo README, `## Phạm vi của harness`),
  is fixed in the harness. Each fix is judged on the mechanism, so it holds for
  cases the file never saw; its `## Hướng kaizen` is a lead, never the plan.
- The open files are one topic: discuss every file with Viet and settle them all first (he
  decides), then apply every fix under one plan, one PR per repo it touches, never file by file:
  the turn that settles the last file writes that plan and asks its final gate (`ntv-autopilot`), with
  no go-on asked first, since opening the session asked for the fixes; a question in that same message
  is answered first, and that turn asks nothing (`ntv-autopilot` `stages/plan.md` step 5). A file whose cause is a clear rule broken without
  serious harm is closed (deleted) with no change: a break is never fixed by adding or
  tightening a sentence. Otherwise place each fix at the first of these that holds: a labelled
  field of an `ntv-autopilot` template and its lint (the miss then shows in the artifact); a hook
  on a command shape that reaches others or cannot be undone; a fact in `~/.claude/knowledge/`; a
  sentence replaced in the stage file (its cap means adding is replacing). By type: the harness defect in its hook, script or skill;
  a serious break with the hook that stops it; an ambiguous sentence reworded within the
  `tools/rules-budget.cjs` caps; a decision file by every line a fresh `grep` of the changed concept
  prints (its `## Mọi chỗ phải sửa` is the writer's list, a lead), as decided (only its
  `## Câu chưa chốt` is settled with Viet). A rule born from what broke in `ntv-autopilot` goes to its
  `lessons.md`, the mechanism that broke → the rule. No rule names an incident or its date; an example stays only when the
  rule is unclear without it.
- The harness guides; the work's output is what counts, and every block costs the agent a read and
  a retry. A hook blocks only where a wrong step reaches someone else or cannot be undone (a merge, a
  send, a secret, a production write, a session the user cannot type into); anything else is a
  reminder said once (context back, or `hooks/lib/block-once.cjs` when it must land before the
  command runs).
- A fix lands where it holds: a repo's convention in that repo (its PR), a fact about this machine
  or Viet's setup in `~/.claude/knowledge/`, a skill only what holds on any machine;
  `tests/skills-generic.test.cjs` fails on the common marks (a home or app-data path, an Orca ID, a
  dated event, a numbered issue link, a name from the local denylist in `~/.claude/knowledge/`).
- A worker evaluation file: add its counts to `ntv-autopilot` `adapters/models/<model>.md` (`source:`,
  what it did well or badly), then delete it; a change to the builder checklist is proposed to Viet with those counts.
- Check each fix at its own layer (a hook: fixtures that hit and miss), then delete that kaizen
  file. Only counts are kept: each incident adds one to its stage or field in `counts.md` (no story,
  no date). A second incident on the same stage, field or rule first asks Viet whether it should
  stay at all (its purpose, what breaks without it); then it is deleted or redesigned
  (`principle-attack-the-premise`, `ntv-autopilot` `method.md`), never given another sentence.
