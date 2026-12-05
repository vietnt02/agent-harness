---
name: ntv-autopilot
description: "One lifecycle for every block of work: frame, design, plan and its final gate, build (Claude itself or Orca workers), independent review, ship, report; a yes at the gate lets Claude run the whole plan alone, tier C included, whether or not the user is at the machine. Load before the first change of any block that changes a repo, data, config or automation (`CLAUDE.md` § Mutation gate), before Claude edits files in a repo, runs a data job or changes a report or document, before a manifest or the first Orca worker of a session, when the user says \"giao worker\" or asks for a review of anyone's PR/MR, when a user question needs reading sub-repos, or when the user types /ntv-autopilot."
---

# /ntv-autopilot

One skill for the whole life of a block of work. This file only routes: read the file of the stage
you are entering when you enter it, never all of them up front. Each stage leaves an artifact the
next one starts from.

| Stage | File | Leaves |
|---|---|---|
| Frame: the problem in the user's terms, research before asking | `stages/frame.md` | the restated problem, requirements, what done means |
| Design: decide the solution | `stages/design.md` | the design; work items, each `chốt làm` or `chốt không làm` |
| Plan: write it, clear every open question, final gate, approve, run | `stages/plan.md` | the plan file, `status: approved` |
| Build: who works (Claude itself or Orca workers), manifest, spec, while it runs | `stages/build.md` | commits, a PR/MR, `worker_done` |
| Review: independent review and acceptance | `stages/review.md` | each finding decided; each acceptance item with its evidence |
| Ship: merge gate, batch ship, production read-back | `stages/ship.md` | the merged SHA; what production now runs |
| Report | `stages/report.md` | the report and its one ask |

- A bot running with no user: `modes/unattended.md`.
- Tool facts: `adapters/orca.md`, `adapters/antigravity.md`, `adapters/models/<line>.md`.
- Rules born from what broke, each with its mechanism: `lessons.md`; read it before the first
  manifest or spec of a session.
- A question or read-only work opens no plan: answer it. A question about the system that needs more
  than one read goes to an `ntv-scout` subagent (`stages/build.md` § 1); a review of someone's PR/MR
  follows `stages/review.md` with no plan.
- `/ntv-architect` (typed only) starts at `stages/frame.md`.
