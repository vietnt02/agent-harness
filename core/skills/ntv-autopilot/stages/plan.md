# Plan: write it, clear it, gate it, run it

The plan file is the proof of what was agreed; while it says `status: approved` it opens every action
it lists (`CLAUDE.md` § Mutation gate, Standing permission).

## Write the plan (this turn)

1. Path: `~/.claude/plans/<cwd-slug>/<yymmdd>-<topic>.md`, `<cwd-slug>` the session's launch dir with every character outside `[A-Za-z0-9]` as `-`.
2. Front matter: `status: draft`, `session: <id>` (`$CLAUDE_CODE_SESSION_ID`), `cwd: <path>`.
3. Body, only what the conversation agreed (no new scope; a find is an open question); work already under way in the open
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
     `CLAUDE.md` § Irreversible actions. Name each tier C step in full ("merge `x` → deploys the VPS"); a force
     push carries `force push: <branch>`. One writing a decision or rule into a shared doc (ADR,
     `knowledge/`) carries Claude's reading of it in its own words, shown at the gate; a fact (what
     happened, what a source shows) needs only its source; a rule the user states is still a rule.
   - **Files and repos** it touches.
   - **Done when**: one line per claim, at the layer of its claim (`CLAUDE.md` § Verification and
     claims): `tầng:` (a page shown, a stored value, a job run on real data) and `ai kiểm:` Claude
     with how, when this machine's tools reach it (`~/.claude/knowledge/`: a logged-in browser), else
     the user with what to look at and its link; the run appends `→ đạt: <evidence>` or
     `→ bạn ok: "<their words>"` (when the plan is done: `stages/report.md`).
   - **Test strategy**: one line per behaviour or risk: what is checked, where (an isolated copy
     of every state the live system reads, never the live one: `ntv-test` § 2), and what counts as
     done at its layer. A point no copy can check gets a real check before merge, the system's recorded
     way to test it, else a question to the user before the gate; never "check after deploy".
   - **Prerequisites**: everything a listed action needs that the run cannot obtain alone (a login,
     token, permission, a right to trigger a job, a secret's presence, quota or credit: one line per
     worker and one per subagent but `ntv-scout`, a free port, a file), one line each: `kiểm:` its read-only check and
     today's result, and `sẵn:` one of
     - `có`;
     - `trước duyệt`: the user does it before the gate, checked again then;
     - `sau duyệt, trước bước <N>`: checked again before step N; still failing, step N and what needs
       it are parked, the report naming what is waited on;
     - `không chờ`: the code accepts old and new state until the user switches.
     `trước duyệt` or `sau duyệt` is the user's pick, an open question till then. A secret is never
     pasted into the conversation.
   - **Tried first**: a step whose success no read can show (a create permission, an API never called)
     runs for real before the gate, with no ask, only if it makes something new nobody uses, can be
     deleted, costs nothing and reaches no one, and no open question can still change it; its result
     goes into Prerequisites, a failure goes to the user at once, and a declined plan deletes what it
     made. Any other uncertain step is an open question.
   - **Manifest**, when the plan has workers or a review step: `stages/build.md` § 2.
   - **Look wider, decide nothing** (no heading): search past what the user named (what else the change touches, a
     cause deeper in the design, a step worth adding). Each find and each system design choice (how
     parts connect, a shared contract, where a job or data lives, a machine setting) is an open question
     with one recommendation; an action only on the user's answer. Only reversible technique inside a
     settled action that nobody else reads (branch name, merge style, command) Claude picks, written in
     that action with its reason.
   - **Không làm**: work the user decided not to do, one line each with their words. A plan holds only what
     is done and what is not: nothing waits for "later", since no later session reads it back. Work wanted after another step is an action, placed after that step.
   - **Open questions**, numbered, asked now and never left for the end of the run, since an
     approved plan runs with nobody to ask:
     - every find above; every choice of this block, or of one it builds on, that changes what users
       see, the cost, work by hand or how far a rule reaches; any behaviour change Claude settled earlier
       that the user has not seen;
     - a ticket's technical criterion that costs work without making the result better or safer: ask
       to drop it, with the reason (met mid-run: park that part).
   Every action carries `chốt làm` or `chốt không làm`; anything else, including a content review
   promised for later (an outline, a draft), is an open question.
4. Check or render everything the block has produced so far, and run every prerequisite check and every
   step **Tried first** names. Read the rules each action touches (`CLAUDE.md`, the stage files it
   runs under, the repo's `AGENTS.md`): a sentence that reads two fair ways leading to different
   actions becomes an open question now, and is named for `ntv-kaizen`, since no ambiguity stops the
   run later (`CLAUDE.md` § Who decides what). An open question also asks, with its cost, whether a
   fresh-context model critiques the plan first (`stages/build.md` § 2, critique row; `kongming` only
   if the user picks Claude) when: the user rejected a proposal in this block; the same thing is fixed
   a second time (`stages/build.md` § 1); or the plan has a tier-C step or a deploy that leaves a trace.
5. The turn that writes or changes the plan ends in text, never an ask box (`communication-style.md`
   § Format): the open questions, numbered, each one line naming what it decides, the recommendation
   first with its reason, work being "do it, at step N" or "not done", never "later". The user's reply
   holding a question or request: that turn only answers it; its other answers go into the plan
   (`chốt làm` or `chốt không làm`, the question removed from Open questions, a prerequisite it changes
   checked again). What the user's words approve: `CLAUDE.md` § Scope.
   No gate with a point unchecked: free reads first; one that costs money (`CLAUDE.md`), needs the
   user's access or shows only after the run is an open question saying so. All settled: show the
   final gate, unasked.
   With no question open and Hợp đồng đầu ra complete (a worker build: its design), that turn's text is
   the final gate: the plan's full path, the actions by group with each tier C step, the
   prerequisites with their results, Done when (what the user will check), what is not
   done, and the words that run it. A changed plan shows its gate again (a follow-up joined to it,
   `SKILL.md` § Three levels: only its new actions); an unchanged one, only if the user asks.
   The plan runs only on the user's answer to its gate, sent after the gate was shown: an order given
   before the plan was written opens the plan, never runs it; a reply to another point is no yes.

## Approve

On a yes to the final gate, with no question left open: set `status: approved` and add
`approved: "<the user's exact reply>" <yyyy-mm-dd HH:MM> UTC+7`. The approval holds for this session
only. Words in the approval that say who builds ("tự làm": Claude in this session; "giao worker": an
Orca worker) go into the plan and its `## Manifest` before the first step. Words that change scope,
and any change to scope later: back to `status: draft`, the gate shown again; the one exception is an
action the user approves by name in reply to the Report's questions (`stages/report.md`).

## Run

- First, rerun every prerequisite check but `sau duyệt` (checked before its step) and `không chờ`: one
  failing parks all that needs it.
- Every listed action runs without a new ask, tier C included, after the checks
  `CLAUDE.md` § Irreversible actions puts before a tier-C step.
- Never stop the plan to wait for an answer, unless a mid-run message halts it (below). A question the plan or the user's words already answer is no
  question; reads, probes and checks never need a yes. Whatever surfaces: a fix that makes a
  listed action's output do what the plan approved (`CLAUDE.md` § Mutation gate, Fixes need no
  ask) → fix, check, one-line report; a serious point (adds work the user did not name; drops or
  reverses work against their words; a guess at their intent; touches system design; changes risk: a
  secret, access, a machine setting, what others use; changes what users see, the cost or work by hand;
  an unlisted tier-C step; a new decision or rule for a shared doc) → park it, asked in the Report, a fix
  too if it hits any item but the first; any other point Claude decides, reported under
  `Quyết định thay bạn`. A run the plan depends on:
  `stages/build-self.md` § Waiting.
- The user interrupts (stops the turn): stop; the tier-C steps left are asked again (`CLAUDE.md`).
- A message sent mid-run without stopping is read by what it says: a question is answered and the run
  goes on; one that adds or changes work, disputes a decision or asks to stop halts it after the step
  under way, back to `draft`, the gate asked again with every `Đã park` item.
- A blocked command: `rules/mine/user-profile.md` § A blocked command.
- A step only the user can do, that the block waits on: a notice at once (what, its link), not a
  question; the run goes on. Other questions wait for the Report.
