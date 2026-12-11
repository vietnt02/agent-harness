# Plan: write it, clear it, gate it, run it

The plan file is the proof of what was agreed. `CLAUDE.md` § Mutation gate, Standing
permission opens every action it lists while its front matter says `status: approved`.
Once approved, nobody may be there to answer: every question asked later costs the user's
whole absence.

## Write the plan (this turn)

1. Path: `~/.claude/plans/<cwd-slug>/<yymmdd>-<topic>.md`, `<cwd-slug>` the session's launch dir with every character outside `[A-Za-z0-9]` as `-`.
2. Front matter: `status: draft`, `session: <id>`, `cwd: <path>`.
3. Body, only what the conversation agreed (no new scope); work already under way in the open
   block goes in too, under the headings of `templates/plan.md`:
   - **Goal**: one or two lines.
   - **Hợp đồng đầu ra**: what others will read that the block makes or changes (table, column, Base
     field, API, mockup), type and source each, and `Phạm vi dòng:` (entity, filter, from when, per which
     decision), settled by the user's yes; reference code is never the
     spec; else "không đổi hợp đồng". A build for a worker adds its design to `file:dòng` and each behaviour
     to guard, its source, no test named.
   - **Method**: its reads come before you recommend a design or a fix (in answer to a question
     too); the plan records them:
     - `Vấn đề:` the problem in the user's terms, not the ticket's framing; a premise a ticket states gets the read that would differ were it false. A defect:
       also `git log` the files the fix touches; fixes on fixes mean the cause may sit in another
       component (`principle-fix-root-causes`, `principle-attack-the-premise`): design there, cost stated.
     - `Playbook:` the pstack playbook for the kind of work (`method.md`), read verbatim; its steps
       go into Actions, a step left out stays as `skip: <reason>`. A small task (a design naming each
       `file:dòng`, no new logic) writes `skip: việc nhỏ`. A playbook `method.md` marks not adopted is
       still read for its method and written `Playbook: \`<name>\` (chưa duyệt)`, so the user sees it.
     - `Nguyên tắc:` each design choice with the pstack principle that decided it, only a principle
       whose file you read in this session, at the moment you weighed the choice; a choice no
       principle drove names none.
   - **Business impact**: who sees what change and from when, any interruption or figure off during
     the switch; the cost (money, waiting, work by hand); the risk and the way back.
   - **Actions**: one line each: what, its target (repo, branch, table, host), its tier per
     `CLAUDE.md` § Irreversible actions. Name each tier C step in full ("merge `x` into
     `main` → deploys the VPS, whose 08:00 job emails customers").
   - **Files and repos** it touches.
   - **Done when**: one line per claim, at the layer of its claim (`CLAUDE.md` § Verification and
     claims): `tầng:` (a page shown, a stored value, a job run on real data) and `ai kiểm:` Claude
     with how, when this machine's tools reach it (`~/.claude/knowledge/`: a logged-in browser), else
     the user with what to look at and its link; the run appends `→ đạt: <evidence>` or
     `→ bạn ok: "<their words>"`. The plan is `done` only when every line has one (`stages/report.md`).
   - **Test strategy**: one line per behaviour or risk: what is checked, where (an isolated copy
     of every state the live system reads, never the live one: `ntv-test` § 2), and what counts as
     done at its layer. A point no copy can check gets a real check before merge, the system's recorded
     way to test it, else a question to the user before the gate; never "check after deploy".
   - **Prerequisites**: everything a listed action needs that the run cannot obtain alone (a
     login, token, permission, a right to trigger a job the plan waits on, secret's presence, quota
     or credit (a line per worker, subagent), free port, file at a set path), one line each:
     `kiểm:` its read-only check and today's result, and `sẵn:` `có`, `trước duyệt` (the user
     does it before the gate; checked again then), `sau duyệt, trước bước <N>` (the user is busy: the
     run goes on; checked again before step N, still failing, step N and what needs it go to
     `Đã park`, the report naming what is waited on and its command or link; they run once the user
     says it is ready and the check passes) or `không chờ` (code accepts old and new state until the
     user switches). `trước duyệt` or `sau duyệt` is the user's pick, an open question till then; a secret is never
     pasted into the conversation.
   - **Tried first**: a step whose success no read can show (a create permission, an API never called)
     is run for real before the gate, with no ask, when it makes something new that nobody uses yet, can
     be deleted, costs nothing and reaches no one (a new credential); its result goes into
     Prerequisites. Only for an action no open question can still change; the plan is declined or the action
     dropped → what the trial made is deleted. It fails → the user hears at once what is theirs to do. Any other uncertain step is an open question, never left to fail in the run.
   - **Manifest**, when the plan hands work to Orca workers or has a review step: read `stages/build.md`
     before writing it; each worker's and reviewer's agent, model, effort and worktree follow its
     § 2 and `stages/review.md`, never a Defaults line.
   - **Defaults**: each reversible technical choice Claude made that the plan relies on, one line
     with its reason; the user may override any at the gate. An irreversible or user-visible
     choice (a name others will read, a send time) is an open question, not a default, unless the
     user agreed to it (by name, or to the whole proposal that recommended it): then `chốt làm`, with
     the question asked and the user's reply. A technical detail inside a proposal the user agreed to stays Claude's choice,
     not the user's decision, unless it is irreversible or changes what users see, the cost or
     work by hand.
   - **Không làm**: work the user decided not to do, one line each with their words. A plan holds only what
     is done and what is not: nothing waits for "later", since no later session reads it back. Work wanted after another step is an action, placed after that step.
   - **Open questions**: first sweep for blind spots: every choice of this block, and of the blocks it
     builds on, that changes what users see, the cost, work by hand or how far a rule reaches, plus any
     behaviour change Claude settled in an earlier block that the user has not seen: each is a question
     now, never one left for the end of the run. So is a ticket's technical criterion that costs work
     without making the result better or safer: ask to drop it, with the reason, before building; never
     follow or drop it alone (met mid-run: park that part).
   Every action carries `chốt làm` or `chốt không làm`; anything else, including a content review
   promised for later (an outline, a draft), is an open question.
4. Check or render everything the block has produced so far, and run every prerequisite check and every
   step **Tried first** names.
5. The turn that writes or changes the plan ends in text, never an ask box (`communication-style.md`
   § Format): every open question, each one line naming what it decides, the recommendation first
   with its reason, work being "do it, at step N" or "not done", never "later". The user's reply
   holding a question or request: that turn only answers it; the reply's other answers go into the
   plan (its action's `chốt làm` or `chốt không làm`, Open questions emptied, a prerequisite it
   changes checked again). Once none is left, that turn's text is the final gate: the plan's full
   path, the actions by group with each tier C step, the prerequisites with their results, Done when
   (what the user will check), the defaults, what is not done, and the words that run it; no yes: a
   changed plan shows its gate again, an unchanged one only if the user asks. Never while a question is open or a part of
   Hợp đồng đầu ra is missing (a worker build: design). It runs only on words that run it or accept the gate
   ("chạy", "chốt plan", "đồng ý" to it); "ok" alone, a content pick or agreeing with another point is no yes. A plan written on a yes to the final gate of `stages/design.md`
   is approved then: no second gate.

## Approve

On a yes to the final gate (or "chốt plan"), with no question left open: set `status: approved`
and add `approved: "<the user's exact reply>" <yyyy-mm-dd HH:MM> UTC+7`. The approval holds for
this session only. Words in the approval that change the plan (who builds: "tự làm" is Claude in
this session, "giao worker" an Orca worker; scope) go into the plan and its `## Manifest` before the
first step. Any change to the plan's scope afterwards: back to `status: draft`, and ask
again; the one exception is an action the user approves by name in reply to the Report's questions (`stages/report.md`).

## Run

- First, rerun every prerequisite check but `sau duyệt` (checked before its step) and `không chờ`: one
  failing parks what needs it, directly or not.
- Every listed action runs without a new ask, tier C included, after the checks
  `CLAUDE.md` § Irreversible actions puts before a tier-C step.
- Never stop the plan to wait for an answer, unless a mid-run message halts it (below). A question the plan or the user's words already answer is no
  question; reads, probes and checks never need a yes. Whatever surfaces: a fix that makes a
  listed action's output do what the plan approved (`CLAUDE.md` § Mutation gate, Fixes need no
  ask) → fix, check, one-line report; anything else → park it and continue with the rest. A run the plan depends on: wait in the background with
  `~/.claude/scripts/watch.sh`; a scheduled run: `stages/build.md` § 7 (trigger it, or give the user
  the step at once).
- An action the plan does not list, or one needing intent the plan does not state: park it.
- The user interrupts (stops the turn): stop; every tier-C step is asked again. A message sent mid-run
  without stopping is read by what it says: a question in it is answered and the run goes on; one
  that adds or changes work, disputes a decision or asks to stop halts it after the step under way:
  the plan is back to `draft`, its changes discussed and gathered, then the gate asked again; a message that halts the run asks every `Đã park`
  item at once, else they wait for the Report.
- A classifier or permission denial: never retry it in another form; park that step with its
  exact command (`rules/mine/user-profile.md`).
