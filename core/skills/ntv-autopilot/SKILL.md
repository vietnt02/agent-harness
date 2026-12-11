---
name: ntv-autopilot
description: "One lifecycle for every block of work, for the coordinating session only (a worker follows its spec, never this): plan and its final gate, build (Claude itself or Orca workers), independent review, ship, report; a yes at the gate lets Claude run the whole plan alone, tier C included, whether or not the user is at the machine. Load before you recommend a design or a fix, before the first change of any block that changes a repo, data, config or automation (`CLAUDE.md` § Mutation gate), before Claude edits files in a repo, runs a data job or changes a report or document, before a manifest or the first Orca worker of a session, when the user says \"giao worker\" or \"supervised agent/worker\", before handing out the review of a PR/MR (yours or anyone's), when a user question needs reading sub-repos, or when the user types /ntv-autopilot. Not for a question or read-only work: answer it."
---

# /ntv-autopilot

One skill for the whole life of a block of work. This file only routes: read the file of the stage
you are entering when you enter it, never all of them up front. Each stage leaves an artifact the
next one starts from. An ordinary block starts at `stages/plan.md`; `stages/frame.md` and
`stages/design.md` are the `/ntv-architect` interview and run only when the user typed it.

| Stage | File | Leaves |
|---|---|---|
| Frame (`/ntv-architect`): the problem in the user's terms, research before asking | `stages/frame.md` | the restated problem, requirements, what done means |
| Design (`/ntv-architect`): decide the solution | `stages/design.md` | the design; work items, each `chốt làm` or `chốt không làm` |
| Plan: write it, clear every open question, final gate, approve, run | `stages/plan.md` | the plan file, `status: approved` |
| Build: who works (Claude itself, § 7, or Orca workers), manifest, spec, while it runs | `stages/build.md` | commits, a PR/MR, `worker_done` |
| Review: independent review and acceptance | `stages/review.md` | each finding decided; each acceptance item with its evidence |
| Ship: merge gate, batch ship, production read-back | `stages/ship.md` | the merged SHA; what production now runs |
| Report | `stages/report.md` | the report, its closing questions |

- Each artifact has its template in `templates/`, whose labelled fields hooks check.
- Method (how to debug, design, refactor, test): pstack (plugin `pstack@cursor-plugins`), read verbatim; `method.md` lists
  every playbook and principle, its path, and whether this harness uses it.
- Bot with no user: `modes/unattended.md`.
- Tool facts: `adapters/orca.md`, `adapters/antigravity.md`, `adapters/models/<line>.md`; installing or
  updating pstack: `adapters/pstack.md`.
- Rules born from what broke, each with its mechanism: `lessons.md`; read it before the first
  manifest or spec of a session.
- **Small work** (repo code, not text an agent loads; a rename or changed existing value, an existing
  field carried through, a find & replace; no new logic branch or computation; no money, access, private
  data or send): Claude does it reading only `stages/plan.md`, `stages/ship.md`; plan from
  `templates/plan.md`, an unused heading in a line (skip: việc nhỏ); Hợp đồng đầu ra lists each
  reader (repos, BI, Base); no worker, no reviewer, even for shared data; before merge, branch and
  main code run on real data in a state copy (`ntv-test` § 2), outputs compared, plus CI.
- A question or read-only work opens no plan: answer it; recommending a design or a fix in the answer
  still takes the Method reads of `stages/plan.md` step 3 first. A question about the system that needs more
  than one read goes to an `ntv-scout` subagent (`stages/build.md` § 1).
- A review of someone's PR/MR: `stages/review.md`, with no plan and no manifest; the reviewer is named
  `w<N>-review-w<M>`, and anything posted on the PR/MR is asked separately (`stages/build.md` § 2,
  Manifest).
- `/ntv-architect` (typed only) starts at `stages/frame.md`.
