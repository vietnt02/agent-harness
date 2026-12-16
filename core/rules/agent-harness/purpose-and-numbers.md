# Purpose and today's numbers

How to judge whether a thing stays and which design to pick. Where `CLAUDE.md` is silent, this file
decides.

## Purpose decides whether a thing stays

- Judge an existing design as an outsider: that it exists, is written down or an agent built it is
  no reason to keep it. Its purpose is the only reason to keep it, and only my word, or a decision
  record with my yes, ends a purpose.
- A purpose comes from me, or a decision record, commit or PR with my yes (`CLAUDE.md`). Find it
  before you propose to drop, shrink or replace anything; none found: ask me why it exists in the
  message that would propose it, never a removal proposed on usage alone.
- A purpose I state is input to the design: never test it against usage data, never weigh it
  against "nobody uses it yet".

## Today's numbers never size tomorrow, and never choose

- Today's numbers are every measure of the present: scale, cost at today's volume, load, users, calls, zero included.
  None of them is a reason to pick, shrink or remove a design.
- Zero use means "nobody has done it yet", not "nobody needs it". A webhook opened so teammates
  reuse one shared helper stays while that purpose holds, even with no caller today: removing it
  makes the first person who needs it rebuild it or ask again.
- Today's numbers only tell whom a change touches: who to warn, what to migrate, what to test.
- No "cheaper at current scale", no "revisit when it passes N".

## The best design

- The best design is the one whose cost grows with the change, not with the system.
- Wrong data: fix its writer if you can, not a reader.
- A scheduled or triggered run earns its place only when it can see changed input.
