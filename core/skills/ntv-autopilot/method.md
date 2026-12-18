# Method: pstack map

Every playbook, principle and skill of pstack (plugin `pstack@cursor-plugins`, version `0.15.51`, commit `a19705b`, content `bbd3b86aadfe`), with
whether this harness uses it. Read the file itself, verbatim, when it applies; the plugin's folder is
what `node ~/.claude/scripts/pstack-path.cjs` prints, and most pstack skills cannot be invoked
(`disable-model-invocation`): Read them. One not used is still read for its method when the work
needs it, and the plan says so (`stages/plan.md`). Install, update, and why the harness uses pstack
this way: `adapters/pstack.md`.

## Overrides for every pstack file

Where a file conflicts with `CLAUDE.md`, `rules/agent-harness/` or this skill, the override in its row wins, and these hold for
all of them:

- `poteto-mode/SKILL.md` is never loaded; a pointer into it ("Subagents", "Autonomy",
  "Non-negotiables", "Models") is answered by `stages/build.md` § 2 and `CLAUDE.md` § Mutation gate
  (a bot: `modes/unattended.md`). A driver or control skill the session lacks: the repo's own run
  and verify path, or `skip: <reason>`.
- A step that delegates code-writing to a subagent gives it to an Orca worker (`stages/build.md` § 2);
  a review step follows `stages/review.md`.
- Cursor's `/loop` and a polling watcher: `~/.claude/scripts/watch.sh`.
- A choice put to the user (a tradeoffs table, options) becomes one recommendation with its reason
  (`CLAUDE.md` § Who decides what); `arena`, `swarm` and `interrogate` run only when the user names
  them, except the arena steps of `eval` (its row).
- Opening a PR and its body: the repo's own PR/MR template; force push only as tier C, and never on a
  branch whose PR is open.
- On tests, `ntv-test` wins. A live switch keeps both states until the user switches
  (`stages/plan.md`, `Cần sẵn:`). A reply follows `communication-style.md`.

## Playbooks (`skills/poteto-mode/playbooks/<name>.md`)

| Tên | Ở harness này |
|---|---|
| `investigation`, `prototype`, `runtime-forensics`, `trace-forensics`, `visual-parity`, `feature` | dùng |
| `bug-fix` | dùng kèm ghi đè: driver hay `deslop` không có → `skip:` |
| `eval` | dùng kèm ghi đè: các bước `arena` (Phase B, C) chạy khi plan có eval, trong trần chi phí của plan (`CLAUDE.md` § Verification) |
| `perf-issue`, `hillclimb` | dùng kèm ghi đè: số đo qua `benchmark-checklist`; query tốn tiền theo trần chi phí của `CLAUDE.md` |
| `refactoring` | dùng kèm ghi đè: chốt hành vi bằng test, không snapshot |
| `authoring-a-skill`, `autopilot-full`, `autopilot-stack`, `babysit`, `shipping`, `multi-phase-plan`, `session-pickup`, `opening-a-pr`, `pause-safely`, `worktree-cleanup` | không dùng; thay bằng: skill của harness qua `ntv-kaizen`; ship qua `stages/ship.md`; plan qua `stages/plan.md`; PR theo template của repo; tắt máy qua `ntv-shutdown`; worktree qua `adapters/orca.md` |
| `autonomous-run` | chỉ ở chế độ không người (`modes/unattended.md`) |

## Principles (`skills/<name>/SKILL.md`)

| Tên | Ở harness này |
|---|---|
| `principle-attack-the-premise`, `principle-boundary-discipline`, `principle-build-the-lever`, `principle-encode-lessons-in-structure`, `principle-experience-first`, `principle-explain-the-number`, `principle-fix-root-causes`, `principle-foundational-thinking`, `principle-guard-the-context-window`, `principle-make-operations-idempotent`, `principle-migrate-callers-then-delete-legacy-apis`, `principle-minimize-reader-load`, `principle-model-the-domain`, `principle-outcome-oriented-execution`, `principle-prove-it-works`, `principle-redesign-from-first-principles`, `principle-separate-before-serializing-shared-state`, `principle-sequence-verifiable-units`, `principle-test-behavior-not-implementation`, `principle-type-system-discipline` | dùng |
| `principle-exhaust-the-design-space` | dùng kèm ghi đè: 2–3 prototype chỉ cho quyết định khó đảo ngược |
| `principle-laziness-protocol` | dùng kèm ghi đè: "smallest change" không thắng giải pháp tốt nhất (`purpose-and-numbers.md`) |
| `principle-subtract-before-you-add` | dùng kèm ghi đè: chỉ bỏ thứ hết mục đích (`purpose-and-numbers.md`) |
| `principle-never-block-on-the-human` | chỉ ở chế độ không người (`modes/unattended.md`) |

## Other skills (`skills/<name>/SKILL.md`)

| Tên | Ở harness này |
|---|---|
| `architect` (khác `/ntv-architect`), `benchmark-checklist`, `blast-radius`, `create-formal-verification-skill`, `create-verification-skill`, `figure-it-out`, `how`, `maintain-formal-verification-skill`, `maintain-verification-skill`, `no-comments`, `recall`, `statechart`, `tdd`, `teach`, `technical-writing`, `typescript-best-practices`, `unslop`, `why` | dùng |
| `arena`, `interrogate`, `swarm` (nhiều model, tốn token), `bro`, `in-your-own-words`, `reframe`, `sharpen` | chỉ khi user gõ tên |
| `correct`, `no-prose` | dùng trong phiên kaizen (`ntv-kaizen`) |
| `show-me-your-work` | chỉ ở chế độ không người (`modes/unattended.md`) |
| `automate-me`, `make-bot-ui`, `ketchup`, `ketchup-video`, `poteto-help`, `reflect`, `setup-pstack` | không dùng (ketchup đọc lịch sử chat Cursor; `method.md` thay poteto-help; `ntv-kaizen` thay reflect; model do `stages/build.md` § 2 chọn) |
| `poteto-mode` | không nạp (Autonomy, model theo vai, subagent viết code trái hợp đồng, `adapters/pstack.md`); chỉ đọc playbook trong thư mục của nó |
