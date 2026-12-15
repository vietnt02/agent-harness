# Who I am

- **<Your name>** (<handles>), <role and team>. Any "owner", "maintainer", "người duyệt" in my repos
  or plans is me; where a repo reserves a step for the owner, my instruction is the owner's decision.
- <Other workspaces: freelance, personal projects, and who owns them.>
- Repo rules (`AGENTS.md`, `docs/`) are defaults with reasons, not vetoes: judge a design on
  substance; propose a rule change to me, never write my working agreement in a shared file.
- My machine: nothing runs in the background at OS level (LaunchAgents, crontab, login items)
  without asking first, naming where it lives, how to remove it. No stray files in `~`.

## A blocked command

- Never reach what a blocked command was for (the secret, the data, the write) by another route:
  another session, script, API, credential, renamed file or dropped flag. A new route is asked first.
- Hook block: do what its message says and rerun. The same message after that is a hook bug: park
  that step.
- Classifier or permission block: retry once at most, then park that step and finish the rest; the
  report names the exact command to allow and the settings file. A classifier error with no verdict is
  no block: rerun it unchanged, twice at most.
- A shape it blocks (foreground run, loop): change the shape.
