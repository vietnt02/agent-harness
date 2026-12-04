---
name: ntv-autopilot
description: Lock what the user and Claude agreed into a plan, sweep for blind spots and clear every open question, then ask the final gate; a yes switches the session from manual to Claude running the whole plan alone, tier C included, whether or not the user is at the machine. Load before the first change of any block that changes a repo, data, config or automation (`CLAUDE.md` § Mutation gate), or when the user types /ntv-autopilot; never for a question or read-only work.
---

# /ntv-autopilot

The plan file is the proof of what was agreed. `CLAUDE.md` § Mutation gate, Standing
permission opens every action it lists while its front matter says `status: approved`.
Once approved, nobody may be there to answer: every question asked later costs the user's
whole absence. Not this: the machine goes off → `/ntv-shutdown`.

## Write the plan (this turn)

1. Path: `~/.claude/plans/<cwd-slug>/<yymmdd>-<topic>.md`, `<cwd-slug>` as for session notes.
2. Front matter: `status: draft`, `session: <id>`, `cwd: <path>`.
3. Body, only what the conversation agreed (no new scope); work already under way in the open
   block goes in too:
   - **Goal**: one or two lines.
   - **Business impact**: who sees what change and from when, any interruption or figure off during
     the switch; the cost (money, waiting, work by hand); the risk and the way back.
   - **Actions**: one line each: what, its target (repo, branch, table, host), its tier per
     `CLAUDE.md` § Irreversible actions. Name each tier C step in full ("merge `x` into
     `main` → deploys the VPS, whose 08:00 job emails customers").
   - **Files and repos** it touches.
   - **Done when**: the check for each action, at the layer of its claim
     (`CLAUDE.md` § Verification and claims).
   - **Test strategy**: one line per behaviour or risk: what is checked, where (an isolated copy
     of every state the live system reads, never the live one: `ntv-test` § 2), and what counts as
     done at its layer; what cannot be checked is named here, before the run.
   - **Prerequisites**: everything a listed action needs that the run cannot obtain alone (a
     login, a token, a permission, a secret's presence, quota or credit, a free port, a file at
     an agreed path), each with its read-only check and today's result. One not ready is an open
     question naming what makes it ready (where the user puts it, what frees it, when it resets)
     until its check passes: a step the user does at the machine (a login, a popup) is done and
     checked again before the gate, in the turn the answer arrives, never left to the run;
     a secret is never pasted into the conversation. A step only the user can do never sits in the
     middle of the run: it is done before the gate, or the change is designed so no listed action waits
     for it (the code accepts both the old and the new state until the user switches).
   - **Tried first**: a step whose success no read can show (a create permission, an API never called)
     is run for real before the gate, with no ask, when it makes something new that nobody uses yet, can
     be deleted, costs nothing and reaches no one (a new credential); its result goes into
     Prerequisites. Only for an action no open question can still change; the plan is declined or the action
     dropped → what the trial made is deleted. It fails → the user hears in that same turn what is theirs to do, while still
     at the machine. Any other uncertain step is an open question, never left to fail in the run.
   - **Manifest**, when the plan hands work to Orca workers or has a review step: load `ntv-orca`
     before writing it; each worker's and reviewer's agent, model, effort and worktree follow its
     § 2 and § 4, never a Defaults line.
   - **Defaults**: each reversible technical choice Claude made that the plan relies on, one line
     with its reason; the user may override any at the gate. An irreversible or user-visible
     choice (a name others will read, a send time) is an open question, not a default, unless the
     user agreed to it (by name, or to the whole proposal that recommended it): then `chốt làm`, with
     the user's words. A technical detail inside a proposal the user agreed to stays Claude's choice,
     not the user's decision, unless it is irreversible or changing it alters what the user or users
     see, the cost, or work done by hand.
   - **Không làm**: work the user decided not to do, one line each with their words. A plan holds only what
     is done and what is not: nothing waits for "later" or "another round", since no later session reads
     it back. Work wanted after another step is an action, placed after that step.
   - **Open questions**: first sweep for blind spots: every choice of this block, and of the blocks it
     builds on, that changes what users see, the cost, work by hand or how far a rule reaches, plus any
     behaviour change Claude settled in an earlier block that the user has not seen: each is a question
     now, never one left for the end of the run. A technical criterion of an issue or ticket, whoever
     wrote it, that costs work without making the result better or safer is such a question too: ask to
     drop it, with the reason, before building; never follow it silently, never drop it alone (one met
     mid-run: park that part).
   Every action carries `chốt làm` or `chốt không làm`; anything else, including a content review
   promised for later (an outline, a draft), is an open question.
4. Check or render everything the block has produced so far, and run every prerequisite check and every
   step **Tried first** names.
5. In the turn that writes or changes the plan, ask at once, in one AskUserQuestion call, every
   open question, recommended option first, an option about
   work being "do it, at step N" or "not done", never "later" (the user's last reply holds a question or request, as a
   message or as one answer in the box: that turn only answers it and asks nothing; the reply's other
   answers go into the plan once the user says go on); each question one line naming the plan's full path
   and what it decides, what decides it in its options' descriptions (they always show). Write each
   answer into the plan (its action's `chốt làm` or `chốt không làm`, Open questions emptied, a prerequisite it changes checked again). Once none is
   left, in that same turn, ask the final gate in one AskUserQuestion: run this plan on autopilot?
   Its yes option's description sums up the actions by group and names each tier C step (text before a
   tool call may show folded); the message before it lists the actions by
   group, each tier C step by name, the prerequisites with their results, the defaults and what is not done; its question, one line, names
   the plan's path. Never ask it while a question
   is open. It is asked once a plan: answered with anything but its yes (skipped, a question, a
   request), it is not asked again for that plan unless the user's words ask for it; the turn writes the answer into the plan, ends with
   the plan's full path, and the plan waits for the user's own words to run it (read for their intent:
   "ok chạy", "mở autopilot", "chốt plan"; unclear is no yes). A plan written on a yes to `ntv-architect`'s final gate is approved then: no second gate.
   Unless a yes starts the run (its Report ends the turn), end the turn with the plan's full path
   and a summary (the design settled, actions by group, each tier C step by name, Done when,
   prerequisites with their results, defaults, what is not done).

## Approve

On a yes to the final gate (or "chốt plan"), with no question left open: set `status: approved`
and add `approved: "<the user's exact reply>" <yyyy-mm-dd HH:MM> UTC+7`. The approval holds for
this session only. Words in the approval that change the plan (who builds: "tự làm" is Claude in
this session, "giao worker" an Orca worker; scope) go into the plan and its `## Manifest` before the
first step. Any change to the plan's scope afterwards: back to `status: draft`, and ask
again; the one exception is an action the user approves by name in the Report's ask (below).

## Run

- First, rerun every prerequisite check: one failing parks the actions that need it, and every
  action that needs a parked action's result.
- Every listed action runs without a new ask, tier C included, after the checks
  `CLAUDE.md` § Irreversible actions puts before a tier-C step.
- Never stop the plan to wait for an answer, unless a mid-run message halts it (below). A question the plan or the user's words already answer is no
  question; reads, probes and checks never need a yes. Whatever surfaces: a fix that makes a
  listed action's output do what the plan approved (`CLAUDE.md` § Mutation gate, Fixes need no
  ask) → fix, check, one-line report; anything else → park it and continue with the rest. A run the plan depends on: wait in the background with
  `~/.claude/scripts/watch.sh`, never on the user.
- An action the plan does not list, or one needing intent the plan does not state: park it.
- The user interrupts (stops the turn): stop; every tier-C step is asked again. A message sent mid-run
  without stopping is read by what it says: a question or request in it is answered and the run goes
  on, halting after the step under way only when it disputes what the plan decided (scope, a step, a
  decision) or asks to stop, until the user says go on; a message that halts the run asks every `Đã park`
  item at once, else they wait for the Report.
- A classifier or permission denial: never retry it in another form; park that step with its
  exact command (`rules/mine/user-profile.md`).

## Report

One report: `**Claude đã làm:**` with what was checked, and what was not, per action, then `**Quyết định thay
bạn:**`, each technical choice inside a listed action that the plan did not state, or a technical
detail the plan or an agreed proposal named that the run changed for a reason it found, when the
change can be undone and changes nothing the user feels (what users see, the cost, work by hand), one
line with its reason (a choice needing intent, one that cannot be undone or one that changes what the
user feels was parked, never listed here), then `**Đã park:**`, each item with why and the exact command or decision
it needs. Every listed action done → `status: done`.

Anything parked or surfaced: in the same turn, the report as text, then one AskUserQuestion
(recommended option first) holding every `Đã park` item and each new point, each question one line,
its detail in the report above it and its options' descriptions; a point the plan's sweep should have
asked is named as the plan's miss; after the answers, only what they changed, never the
report again. An answer approving a named action adds it to the plan, approved, and the next
run starts with no new gate; any other change sends the plan back to `status: draft` and its gate.
Nothing parked or surfaced: no ask, the plan stays `done`. Never ask mid-run unless the user writes.
