---
name: ntv-test
description: "How a test earns its place in any repo, how a change proves it works against the real systems it touches, and how a suite is pruned and audited instead of only growing. Load before writing, changing or deleting tests, before reviewing a diff's tests, before calling done or sending to review a change that alters logic or touches an external system, real data, a schedule or permissions, and when user asks whether a repo's tests are worth trusting (`/ntv-test audit`)."
---

# /ntv-test

A green gate proves the code does what its author believed. Production breaks mostly where the
author believed wrong: an external API, real data, the scheduler, a permission. A suite is code to
maintain: each test costs CI time and an edit at every change, so it is judged by the behaviour it
guards and by the production breaks it let through (escape rate), never by its size. The repo's own
test document (`AGENTS.md`, `docs/testing.md`) names its test surface, its reality checks and its
examples, and wins over this skill where the two differ. A worker task that writes tests, changes logic
or touches those systems quotes §§ 1–2 in its spec; the worker does both before review and its PR/MR
carries the results; the coordinator checks them before merge (`ntv-autopilot` § 6).

## 1. Admit a test

- **One test per behaviour, through the door its user uses** (the job, the endpoint, the adapter, the
  page), not one per function, never a private function or the order of inner calls. Before writing it,
  name in one line the behaviour, its authority (a requirement, an API's documented or recorded reply, an
  accepted decision) and the defect it would catch. No defect named → no test; a covered refactor adds none.
- **It fails on the code before the change, for the right reason, then passes**; the PR/MR carries the
  command and the output of that failing run. This is the gate for a new test, a bug fix's included. For
  new code, red is the missing behaviour (a stub, the branch left out), not an import error. For a behaviour
  that already works (a gap, a rewritten test), break it on a disposable copy and show the test red there.
- **Input is checked once, at the boundary.** What a contract there blocks is not tested again in the
  functions behind it; what it only reports is tested in the shapes it declares.
- **A test does not change while the requirement stands.** Never admitted: a snapshot of whatever the code
  returns now, a test that only notices the code changed, one that reads the source text where it could
  observe behaviour, one that asserts the mock it set up, one case per job, row or config value present
  today. A guard whose purpose is the text itself (a forbidden pattern, a boundary lint, a scan for
  leftovers) is admitted.
- **No behaviour is tested twice across layers**: what a cheaper layer guards, the one above leaves out. A
  transport failure (timeout, 5xx, 429) is tested once, in the client that handles it.
- A fake of an external system copies a real reply, and says where it came from (a recorded
  response, the vendor's documented example). A reply the author imagined is a hypothesis, and
  the test built on it proves nothing about that system.
- A reviewer's finding becomes a test only when its case has a source: a run, a real reply, the vendor's
  document, the code's own contract. Else it is answered in the PR/MR.

## 2. Prove it against reality

A change touching an external system, real data, a schedule or permissions is not proven by the
suite, whatever its colour. It runs the repo's own reality check (a read-only dry run on real
input, a query plan on real data, a recorded-reply refresh) and the PR/MR carries its summary:
counts, pass/fail, record IDs, never row data. A check that costs money or spends a vendor's quota
follows `CLAUDE.md` § Điều không được xảy ra: planned under one ceiling and approved, never run
ad hoc. A repo with no such check for that layer: that layer is `CHƯA kiểm` in the report and the
PR/MR names the missing check; it is never reported green, and never merged to production.

A test is only a test, the suite and the reality check alike: it runs in an isolated environment,
with its own copy of every state the live system reads (its ledger, lock, cursor, config), never
the live state, even the system's own; real input is read, never written. A repo with no way to
point a run at such a copy gets one as part of the change, never a run on the live state instead.
Side effects that leave the machine or reach a person (an OS notification, a sent message, an API
write) are blocked by default in the suite, and a test that needs one fakes it.

## 3. Keep the suite lean

Deleting a test is ordinary maintenance. It applies to tests the change touches; any other goes to its
own pruning PR/MR, since deleting tests this work did not write is not this change's scope. Rewritten or deleted, each with the reason in the PR/MR:

- a test § 1 never admits (a snapshot, a change detector, a mock asserting itself);
- one whose behaviour a cheaper layer already guards: name that test, and check it guards the same
  behaviour, not only the same lines. Never both of two tests that each look redundant with the other;
- scaffolding of a move that is finished, and every test of a removed feature, in that same change;
- one that stays green when the behaviour it guards is broken;
- a flaky one not fixed within a week; a skipped one without a reason and what reopens it.

A new test that replaces an old one deletes the old one in the same PR/MR. A test is never deleted only
because it is old, slow or red.

## 4. Audit a repo (`/ntv-test audit [repo]`)

Read-only, on a fresh `git fetch` and a copy, for the user, who judges by outcome:

1. **Escape rate**: the fix merges over a window (default the last 30 merged fixes), each classed
   by its message and diff: external system behaved otherwise, real data differed from fixtures,
   runtime (scheduler, permissions, connections), business decision, or code logic a test could
   have caught. Report how many the gate could have caught, and which reality check would have.
2. **Every test file, never a sample**: each test classed by what it guards (a contract at a boundary, a
   business rule, failure and recovery, wiring to an external system, a rule of the repo) or by the § 4
   line that retires it, by `file:line`.
3. **Gaps**: business rules and real past failures no test guards.
4. Report, business first: escape rate, how many tests stay, are rewritten or go and the CI time they
   cost, the three gaps that cost most, and one recommended next step. Each number names its denominator; a
   class judged from commit messages alone says so.
