# Method: pstack map

Every playbook, principle and skill of pstack (plugin `pstack@cursor-plugins`, version `0.15.51`, commit `a19705b`, content `bbd3b86aadfe`), with
whether this harness uses it. Read the file itself, verbatim, at the moment it applies: the paths are
inside the plugin, whose install folder `node ~/.claude/scripts/pstack-path.cjs` prints. Almost every
pstack skill cannot be invoked as a skill (`disable-model-invocation`): open it with Read. A playbook or
skill marked not used is still read for its method when the work needs it; the plan then says so
(`stages/plan.md`). Installing or updating pstack (also when a path here does not resolve), and why
the harness uses it this way:
`adapters/pstack.md`.

## Overrides for every pstack file

Where a file conflicts with `CLAUDE.md` or this skill, the override in its row wins, and these hold for
all of them:

- A pointer into `poteto-mode/SKILL.md` ("the Subagents section", "see Autonomy", "Non-negotiables",
  "Models") is answered here, never by loading that file: who writes code and with which model,
  `stages/build.md` § 2 (code goes to an Orca worker; a subagent only reads); what runs without asking,
  `CLAUDE.md` § Mutation gate and tier C (a bot: `modes/unattended.md`); a driver or control skill the
  session lacks, the repo's own run and verify path, or `skip: <reason>`.
- A step that delegates code-writing to a subagent on a named model gives it to an Orca worker
  (`stages/build.md` § 2); a review step follows `stages/review.md`.
- Cursor's `/loop` and a polling watcher: `~/.claude/scripts/watch.sh`.
- A choice put to the user (a tradeoffs table, options) becomes one recommendation with its reason
  (`CLAUDE.md` § Who decides what); a step that runs `arena`, `swarm` or `interrogate` runs it only
  when the user named it, except the arena steps of `eval` (its row).
- Opening a PR and its body: the repo's own PR/MR template; force push only as tier C.

## Playbooks (`skills/poteto-mode/playbooks/<name>.md`)

| Playbook | Khi nào (pstack) | Ở harness này |
|---|---|---|
| `authoring-a-skill` | writing or editing a SKILL.md. | không dùng: skill của harness đổi qua `ntv-kaizen` |
| `autonomous-run` | drive a long task to completion without stopping. | chỉ ở chế độ không người (`modes/unattended.md`) |
| `autopilot-full` | run independent prs to merged with one owner per pr. a swarm verifies each code-ready head, and every later change to the patch gets a fresh check. | không dùng: `stages/plan.md` và `stages/ship.md` |
| `autopilot-stack` | autopilot-full without the merge. build and verify prs for the operator to review and land, stacking a pr only on a pr it builds on. | không dùng: `stages/ship.md` (ship theo đợt) |
| `babysit` | drive a pr or a stack to merge-ready: conflicts, review threads, ci. | không dùng: `stages/ship.md` |
| `bug-fix` | reproduce a defect, root-cause it, and fix with runtime evidence. | dùng kèm ghi đè: subagent viết code → worker Orca (`stages/build.md` § 2); `/loop` → `watch.sh`; driver/`deslop` không có → `skip:`; "Opening a PR" → template PR/MR của repo |
| `eval` | test how a skill or prompt change affects agent behavior, blinded. | dùng kèm ghi đè: các bước `arena` của eval (Phase B, C) chạy khi plan có eval, trong trần chi phí của plan (`CLAUDE.md` § Verification); ngoài eval, arena chỉ khi user gọi |
| `feature` | new or changed behavior, built from a named data shape. | dùng kèm ghi đè: arena chỉ khi user gọi; subagent viết code → worker Orca; không force push nhánh đã mở PR |
| `hillclimb` | sustained, scientific improvement of one metric against a target, looping hypotheses with before/after measurement and one commit per accepted win. | dùng kèm ghi đè: như perf-issue |
| `investigation` | a read-only question. how does x work, why was y built this way, are we sure. | dùng |
| `multi-phase-plan` | work that spans phases or stacked PRs. | không dùng: `stages/plan.md` |
| `opening-a-pr` | open a ready pr from small ordered commits with a conventional commits title and a briefing-style body. invoked at the end of every other playbook. | không dùng: template PR/MR của repo |
| `pause-safely` | suspend in-flight work cleanly so it can be resumed later. | không dùng: `ntv-shutdown` |
| `perf-issue` | trace a measured slowness and improve it against a baseline. | dùng kèm ghi đè: số đo qua `benchmark-checklist`; query tốn tiền theo trần chi phí của `CLAUDE.md` |
| `prototype` | a throwaway sketch to make a design or behavioral decision cheaply, or to settle an empirical fork by observing it. | dùng |
| `refactoring` | a behavior-preserving change to structure or shape. | dùng kèm ghi đè: chốt hành vi bằng test theo `ntv-test` (không snapshot); chuyển đổi đang chạy giữ cả hai trạng thái tới khi user chuyển (`stages/plan.md`, Prerequisites) |
| `runtime-forensics` | diagnose a live symptom (leak, idle-cpu spin, glitch) from instrumentation. | dùng |
| `session-pickup` | resume or take over a prior agent's in-flight work. | không dùng: plan của khối |
| `shipping` | independently verify a green stack, then land the contiguous verified run bottom-up through github by default or origin when available. | không dùng: `stages/ship.md` |
| `trace-forensics` | diagnose a captured profiling artifact (cpuprofile, trace, spindump, heap snapshot). | dùng |
| `visual-parity` | pixel-exact ui equivalence between two implementations. | dùng |
| `worktree-cleanup` | reclaim disk by pruning merged or abandoned worktrees and stale ios simulators, safety-gated. | không dùng: `adapters/orca.md` |

## Principles (`skills/<name>/SKILL.md`)

| Principle | Khi nào (pstack) | Ở harness này |
|---|---|---|
| `principle-attack-the-premise` | Two or more fixes that share one premise have failed the same gate. Write the premise down and test it directly before you write another fix that assumes it. | dùng |
| `principle-boundary-discipline` | Wiring validation, error handling, or framework adapters. Guards at system boundaries, trust internal types, keep business logic pure. | dùng |
| `principle-build-the-lever` | Any non-trivial work. Build the tool that does or proves it (codemod, script, generator), not by hand. The tool is the artifact a reviewer reruns. | dùng |
| `principle-encode-lessons-in-structure` | You catch yourself writing the same instruction a second time. Encode it as a lint, metadata flag, runtime check, or script instead of more text. | dùng |
| `principle-exhaust-the-design-space` | A novel interaction or architectural decision with no precedent. Build 2-3 competing prototypes and compare before committing. | dùng kèm ghi đè: 2–3 prototype chỉ cho quyết định khó đảo ngược |
| `principle-experience-first` | Product, UX, or feature-scope tradeoffs. Choose user delight over implementation convenience. | dùng |
| `principle-explain-the-number` | Apply before you measure, and before you trust, report, or act on a number you measured (a speedup, a regression, a throughput, a latency, or an eval result). Find what limits it, and rule out that it measured something other than the work you think. | dùng |
| `principle-fix-root-causes` | Debugging. Trace each symptom back to the first place the system went wrong and fix it there. A guard is a fix only when the state it handles is legitimate. | dùng |
| `principle-foundational-thinking` | Before writing logic: core types and data structures, scaffold-vs-feature sequencing, what concurrent actors share. | dùng |
| `principle-guard-the-context-window` | Context fills up: large outputs, long files, repeated reads, fan-out planning. Route bulk to subagents, keep summaries in the main thread. | dùng |
| `principle-laziness-protocol` | Refactoring, sizing a diff, or tempted to add abstractions, layers, or signal threading. Bias to deletion and the smallest change that solves the problem. | dùng kèm ghi đè: "smallest change" không thắng giải pháp tốt nhất (`CLAUDE.md` § Who decides what) |
| `principle-make-operations-idempotent` | Designing commands, lifecycle steps, or loops that run amid crashes and retries. Converge to the same end state. | dùng |
| `principle-migrate-callers-then-delete-legacy-apis` | Introducing a new internal API while old callers exist. Migrate and delete in one wave. | dùng |
| `principle-minimize-reader-load` | Reviewing or shaping code that's hard to trace. Count layers and hidden state, collapse one-caller wrappers, shrink mutable scope. | dùng |
| `principle-model-the-domain` | Writing stateful logic, or code that branches a lot or repeats a shape assumption across files. Encode the domain in a structure (state machine, typed model, table or registry, reducer, boundary, the right collection) instead of scattered conditionals. | dùng |
| `principle-never-block-on-the-human` | Tempted to ask "should I do X?" on reversible work. Proceed, present the result, let the human course-correct. | chỉ ở chế độ không người (`modes/unattended.md`) |
| `principle-outcome-oriented-execution` | Planned rewrites and migrations with explicit phase boundaries. Converge on the target architecture, don't preserve throwaway compatibility states. | dùng kèm ghi đè: chuyển đổi đang chạy giữ cả hai trạng thái tới khi user chuyển |
| `principle-prove-it-works` | After a task, before declaring done. Verify against the real artifact, not a proxy or "it compiles". | dùng |
| `principle-redesign-from-first-principles` | Integrating a new requirement into an existing design. Redesign as if it had been foundational from day one. | dùng |
| `principle-separate-before-serializing-shared-state` | Concurrent actors might write the same file, branch, key, or object. Eliminate the sharing first. | dùng |
| `principle-sequence-verifiable-units` | Multi-step work (sweeps, migrations, runs of similar edits) and how you stack commits and PRs. Break work into small units that each end in a check, verify each before the next, and order delivery so the sequence proves itself. | dùng |
| `principle-subtract-before-you-add` | Sequencing an addition, refactor, or rewrite. Remove dead weight first, then build on the simpler base. | dùng |
| `principle-test-behavior-not-implementation` | Writing, changing, or keeping a test. Assert what the code's users can observe, so the test fails when that behavior breaks and keeps passing when only the internals change. | dùng kèm ghi đè: `ntv-test` chặt hơn thắng |
| `principle-type-system-discipline` | Designing types or a signature in any typed language. Make illegal states unrepresentable, brand primitives, parse external data at boundaries. | dùng |

## Other skills (`skills/<name>/SKILL.md`)

| Skill | Khi nào (pstack) | Ở harness này |
|---|---|---|
| `architect` | Sketch types, signatures, and module structure before code, then stay in the loop while implementation fills in. Use for /architect, 'architect this', 'design this', or non-trivial work where jumping to code would lock in the wrong shape. | dùng (skill pstack, khác `/ntv-architect`) |
| `arena` | Spawn N parallel candidates at the same task, pick a base, graft the strongest parts of the losers into it. Use for /arena, 'arena this', 'throw it in the arena', or when one attempt at a non-trivial artifact would lock in the wrong shape. | chỉ khi user gọi đích danh: nhiều model, tốn token |
| `automate-me` | Use for "automate me", "create/update/refresh my -mode skill", "turn/capture my preferences or working style into a skill", or wanting agents to follow how the user works. Drafts or revises a personal -mode skill via create-skill + unslop, optionally pulling fresh evidence from recent transcripts. | không dùng |
| `benchmark-checklist` | Vet a perf measurement (limiter, tuning, limits, errors, repeatability, relevance, and whether the work happened) before you report or act on it. Use when you run a benchmark or report a speedup or regression you measured. | dùng |
| `blast-radius` | Find what a change could break somewhere else before it ships, beyond the diff, and prove the one fact it's safe because of by running real code instead of writing it up. Use for 'blast radius of X', 'what could this break', or reviewing a small diff you don't trust. | dùng |
| `bro` | Restate the last message in plain human language, with no jargon. | chỉ khi user gọi |
| `correct` | Find the mistakes agents keep repeating in this repo and make each one impossible. Try architecture first, then types, then a lint whose error names the fix, then a test, and write docs last. Prove each check fails on a real past mistake. Repeat this each time the operator corrects you. Use for /correct. | dùng trong phiên kaizen (`ntv-kaizen`) |
| `create-formal-verification-skill` | Generate a project-local skill that formally verifies the code where a bug costs the most and tests reach the least, in any language, with whichever verification tool fits. Use for /create-formal-verification-skill, "model-check this race", "prove this invariant", or when concurrency, retries, state machines, parsers, or unsafe code need more than tests. | dùng |
| `create-verification-skill` | Generate a project-local verification skill that drives your app the way a user does — any language, framework, or platform. Use for /create-verification-skill, "make a control skill for this repo", or when a project has no scripted way to prove UI/CLI/service behavior. | dùng |
| `figure-it-out` | Design an auditable playbook when no narrower one fits: a large migration, an ambitious multi-part change, or work a human reviews after stepping away. Scales rigor to the task, runs a hypothesis loop, and logs decisions. Use for /figure-it-out or 'figure it out'. | dùng kèm ghi đè: không đọc `poteto-mode/SKILL.md`, dùng `method.md` |
| `how` | Use for "how does X work", code walkthroughs before changing something, and placement / ownership / layering questions ("where should this live", "which package owns this", "is this the right layer"). Explains subsystem architecture, runtime flow, onboarding mental models. Use why for motivation. | dùng |
| `in-your-own-words` | Restate in your own words what you think the user's goals are and what problem they're trying to solve. Use for /in-your-own-words. | chỉ khi user gõ |
| `interrogate` | Use for "interrogate", "adversarial review", "multi-model review", "challenge this", "stress test this code", "find blind spots", or "tear this apart". Adversaries try to break a change or design, and only findings proven by a run survive. | chỉ khi user gọi đích danh: nhiều model, tốn token |
| `ketchup` | Catch the user up on what changed in this chat since their last message, in plain words and small visuals. List every item waiting on them with what they need to decide it from the reply alone. Use for /ketchup. | không dùng: đọc lịch sử chat Cursor |
| `ketchup-video` | Catch the user up like /ketchup, with a short subtitled video of slides for what happened and the waiting calls as text under it. Use for /ketchup-video. | không dùng: đọc lịch sử chat Cursor |
| `maintain-formal-verification-skill` | Bring a project's formal verification back in line with the code after the code changes: find the commits that touched verified code, update the model, harness, or properties to describe the code as it is now, rerun, and say whether each failure is drift in the verification or a bug in the code. Use for /maintain-formal-verification-skill, "is the model still true to the code", or after merges and refactors that touched verified code without rechecking it. | dùng |
| `maintain-verification-skill` | Periodic pass that keeps a project's verification skill and feature map honest: parallel source readers per feature, one live session driving every feature, at most one PR of proven corrections. Use for /maintain-verification-skill or "audit the verify skill". | dùng |
| `make-bot-ui` | Use when building a custom UI (page, dashboard, buttons) that should wake a Grok Bot over a webhook, when the user must provide a webhook sender key, or when exposing that UI on Tailscale. | không dùng |
| `no-comments` | Spawn Comment Sicko, fix accepted findings, and offer encodings for claimed constraints. | dùng |
| `no-prose` | Audit unstructured agent-facing prose, replace enforceable rules with code, types, lints, and tests, and prune remaining text by blinded ablation. Use for /no-prose. | dùng trong phiên kaizen (`ntv-kaizen`) |
| `poteto-help` | Guides users through pstack setup, /poteto-mode, and picking the skill, playbook, or principle for a task. Type /poteto-help with a question. | không dùng: `method.md` thay |
| `poteto-mode` | poteto's agent style for concise, detailed responses, deliberate subagents, unslopped prose, simple code, and verified work. Use for poteto, /poteto-mode, or requests to work in this style. | không nạp: Autonomy, model theo vai, subagent viết code trái hợp đồng; chỉ đọc playbook trong thư mục của nó |
| `recall` | Reconstruct your recent working context from your own chat history, live state, and the shared record (user reports, prior fixes, incidents), then hand back a tight current-state brief. Use for 'recall my work on X', 'catch me up', 'what have I been working on', 'where did I leave off', before starting or resuming work. | dùng |
| `reflect` | Mine the active transcript for durable learnings and route each to a concrete edit on an existing skill. Use when the user says reflect. | không dùng: `ntv-kaizen` |
| `reframe` | Teach the expert words for what the operator is building, borrow words from neighboring fields that solved the same problem, then rewrite their description with them. Use for /reframe. | chỉ khi user gõ |
| `setup-pstack` | Configure which models pstack uses per role and at what reasoning budget. Detects your available models and writes an always-applied rule that overrides the skill defaults. Use for /setup-pstack, "configure pstack models", "pstack budget", or changing pstack's model choices. | không dùng: model do `adapters/models` chọn |
| `sharpen` | Make a task deeper, not bigger, then rewrite the prompt. Use for /sharpen. | chỉ khi user gõ |
| `show-me-your-work` | Keep a reviewable decision trail for long-running or unattended work: a TSV log with one row per decision (what, why, evidence, result). Local by default; commit it when a reviewer needs the trail to trust the result. Use for /show-me-your-work, autonomous or multi-phase runs, or work a human reviews after stepping away. | chỉ ở chế độ không người (`modes/unattended.md`) |
| `statechart` | Check a TLA+ model with TLC or a Lean 4 proof and draw it as Mermaid. Report shortest bug paths for TLA+, and plain-English lemma graphs, proof trees, gaps, failing steps, native code, and custom axioms for Lean 4. Use for /statechart. | dùng |
| `swarm` | Fan out N parallel workers, drain them, and return one report. Use for /swarm, 'swarm this', or parallel coverage, races, gauntlets, and exploration. | chỉ khi user gọi đích danh: nhiều model, tốn token |
| `tdd` | Use only when the user explicitly asks for TDD, a failing test, or a regression test, OR when the bug has an obvious cheap local test target. Skip when the test path is unclear, expensive, integration-heavy, or not requested. | dùng kèm ghi đè: `ntv-test` thắng |
| `teach` | Explain a body of work plainly so a person actually understands it. Runs the `how` and `why` skills and weaves what they find into one clear explanation. Use for 'teach me this', 'help me really understand X', 'explain this change or subsystem to me'. | dùng |
| `technical-writing` | Layered technical-writing standard: Diátaxis structure, Google developer style sentences, STE instruction rules, Global English syntax. Use for /technical-writing or when writing or reviewing docs, RFCs, readmes, PR descriptions, or commit messages. | dùng; trả lời vẫn theo `communication-style.md` |
| `typescript-best-practices` | TypeScript best practices. Use when reading or editing any .ts or .tsx file. | dùng |
| `unslop` | Cut AI tells from any writing. | dùng; cách viết trả lời vẫn theo `communication-style.md` |
| `why` | Use for 'why does X work this way', 'why we picked Y', design rationale, regressions, postmortems, or data-backed thresholds. Returns a cited read on decisions and tradeoffs. Use how for runtime behavior. | dùng |
