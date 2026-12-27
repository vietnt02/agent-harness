# This machine

- This machine is **<name>** (<OS, role>). <What it can reach that others cannot: ssh hosts, tools.>
- Model for subagents and workers: <which one now, until when; after that date, ask in the plan>.
- Links to a page served here: <`localhost`, or this machine's address when I read from another machine>; plan page:
  `plan-server.cjs serve <plan> <--host <ip> --allow <ip of the machine I read on>, or nothing for `localhost`>`.
- Nothing runs in the background at OS level (LaunchAgent, crontab, Task Scheduler, login item) unless I agree
  first, told where it lives and how to remove it.
- No stray files in `~`: logs, temp output and scripts go to the scratchpad or the system temp folder.
