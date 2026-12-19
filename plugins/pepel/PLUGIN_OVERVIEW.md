Makosh Pepel shows what loads your Mac, keeps the number of subthreads running
at once in step with that load, and frees resources when you ask. It
continues the Hotspot plugin.

It records CPU, memory and macOS thermal pressure each minute and charges
the load to the BB threads whose processes caused it, so you see whose
build or dev server spun the fans up.

## What you get

- **A footer readout:** subthreads against the limit, CPU, memory, and a
  flame that turns amber or red with the heat.
- **A popover with the answer.** Click the footer to see subthreads running
  of those allowed, who holds each place, each main thread's priority and
  share, who waits and why, and why the limit last moved. Set the limit with
  −, + or a typed number: it is held two hours (0 starts no subthread), then
  returns to what it was. Auto can be turned off. Below: CPU, memory, heat.
- **A drill-down for each thread.** Unfold a thread for its five busiest
  processes. Stop its turn, kill its work processes, or one process; each
  kill first lists what it stops.
- **A Makosh Pepel page** with a 24-hour or 7-day timeline of CPU, heat and
  memory; open a hot spell to see its top threads. A toast names the thread
  responsible when the Mac runs hot.
- **Answers for agents.** Ask "why was my Mac hot at 3pm?" and the agent
  reads `hotspot_history`; `bb makosh-pepel status` works in a terminal.
- **A subthread limit that follows the load.** It drops when load, memory
  pressure or heat is high and rises one step after five calm minutes. It
  counts only subthreads: a main thread never waits, and a reply to a parent
  is never held. A message to a full limit queues until a place frees;
  running threads are never stopped. A subthread that keeps a whole core busy
  for two samples counts as two places (`×2`) when admitting new ones;
  `heavyWeight` turns that off.
- **A share for each main thread.** A main thread and all its subthreads are
  a family. Give a main thread High, Normal (default) or Background in the
  popover: places are divided between the active families 2 : 1 : 0. A family
  that leaves its share unused lends it; Background runs on spare places
  only. Only you set a priority. A Waiting list shows who waits, why (`limit
  full` or `place kept for another main thread`) and how long; it survives a
  restart.
- **Agents are told** about the limit in a short section of every thread's
  instructions; `agentInstructions` turns it off.
- **Cleanup by list.** The page lists Docker's build cache and unused images,
  idle threads' terminals, processes and runtimes, BB storage, and finished
  subthreads (idle or failed, no queue, question or children, unpinned; marked `failed`
  or `unread`). You tick rows (none is ticked for you) and confirm; volumes
  are never touched. `bb thread unarchive` restores a thread; worktrees stay.
- **A usage summary** of BB's processes, plugins and threads: CPU, memory,
  handler time, tokens and context.

## How it works

Hotspot stores a sample a minute from `ps`, `notifyutil`, `vm_stat` and
`sysctl` for seven days. Three hot minutes in a row (thermal pressure above
nominal, or CPU at 80% of all cores) open a hot spell; three normal ones
close it. Sampling only reads; no root needed.

A kill targets only a thread's own work (dev servers, builds, test runners,
headless browsers), never the agent, BB or your apps. `allowKill` false
removes it.

The plugin keeps the subthread limit: it takes over the host's limit and sets
BB's built-in one to `auto`, which stays the ceiling for all threads. Cleanup calls `docker`, `bb` and, where installed, `pepel`.
Agents can read the limit, the waiting threads and the priorities
(`pepel_limit_status`) and the usage summary (`pepel_usage`); they cannot
change a limit or priority, archive, clean, kill, stop or sample.

## Requirements

Built for macOS. On Linux there is no thermal reading or memory pressure and
no stack samples. Windows is not supported.
