# Design: decide the solution

## 5. Decide the solution

- Compare the viable approaches yourself on their worst plausible case. Pick the best solution:
  the one whose cost grows with the change, not the system; never the cheapest-today or the
  easiest to abandon (`CLAUDE.md` § Who decides what).
- Rejected approaches appear only as one line each: "đã loại X vì …".
- Each choice names the principle that decided it, as the plan's `## Method` asks (`stages/plan.md`
  step 3); its reads (problem restated, premise tested, playbook and principles read) come before
  the design here, and the plan records them after the gate.
- Ask Viet only when two approaches differ in something he feels (wait, cost, manual work),
  phrased in those terms ("A: khách chờ 5–10 giây…; B: …"), then derive the solution from his
  answer.

## 6. Advice

1. Verdict: one paragraph, honest; say so plainly if the idea is weak or premature.
2. What to do, in order; what not to do (name the specific trap).
3. The route from current state to goal; benefits; trade-offs, and the condition under which
   the recommendation stops being right.
4. Unverified: each claim not confirmed, where you looked, what would confirm it.
5. Work items, each labelled `chốt làm`, `chốt không làm` or `đang mở`; none is put off to "later".

## 7. Final gate

Every work item must carry `chốt làm` or `chốt không làm`; a review promised for later (an outline,
a draft) is still open. Ask the open ones in one AskUserQuestion. Only when none is left, ask
the final gate in one AskUserQuestion: deploy? A yes writes the plan per `stages/plan.md`, sets
it `status: approved`, and Claude runs it alone from there.
