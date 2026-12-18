Makosh Pepel shows what loads your Mac, keeps the number of subthreads running
at once in step with that load, and frees resources when you ask. It
continues the Hotspot plugin: its readout and history are still here.

It records CPU, memory and macOS thermal pressure each minute and charges
the load to the BB threads whose processes caused it, so when the fans spin
up you see whose dev server, build or test run is responsible.

## What you get

- **A footer readout.** Subthreads against the limit, CPU and memory, with a
  flame that turns amber or red with the heat. It updates every 2 s.
- **A popover with the answer.** Click the footer to see how many subthreads
  run of how many allowed, who holds each place, each main thread with its
  priority and share, and why the limit last moved. Change the limit with −
  and +, or turn Auto off. Below are CPU, memory, heat and load.
- **A drill-down for each thread.** Unfold a thread to see its five busiest
  processes. Stop its running turn, kill all its work processes, or kill one
  process with its × button; each kill first lists what it stops.
- **A Makosh Pepel page** with a 24-hour or 7-day timeline of CPU, thermal
  pressure and memory, hot spells shaded; open one to see its top threads.
- **A toast** when the Mac runs hot, naming the thread responsible.
- **Answers for agents and terminals.** Ask an agent "why was my Mac hot at
  3pm?" and it reads `hotspot_history`; `bb makosh-pepel status` and
  `episodes` answer the same in a terminal.
- **A subthread limit that follows the load.** Once a minute the limit drops
  when load, memory pressure or heat is high, and comes back one step after
  five calm minutes. It counts only threads that have a parent: a main thread
  never waits, and a reply from a subthread reaches its parent at once. A
  message to a full limit queues until a place frees; running threads are
  never stopped.
- **A share for each main thread.** A main thread and all its subthreads are
  a family. Give a main thread High, Normal (default) or Background in the
  popover: places are divided between the active families 2 : 1 : 0. A family
  that leaves its share unused lends it; Background runs on spare places
  only. Only you set a priority.
- **Agents are told.** Pepel adds a short section to every thread's
  instructions: the limit, its tools, archiving finished subthreads. Setting
  `agentInstructions` turns it off.
- **Cleanup by list.** The page lists Docker's build cache and unused images,
  idle threads' terminals, processes and agent runtimes, and removable BB
  storage. You tick rows and confirm; Docker volumes are never touched.
- **A usage summary.** CPU, memory, handler time, tokens and context of BB's
  processes, plugins and active threads; stack samples and export.

## How it works

Hotspot stores a sample a minute from `ps`, `notifyutil`, `vm_stat` and
`sysctl` and keeps seven days. Three hot minutes in a row (thermal pressure above nominal, or CPU at
80% of all cores) open a hot spell; three normal ones close it. Live readings
are never stored. Sampling only reads and needs no account or root.

A kill targets only a thread's own work: dev servers, builds, test runners
and headless browsers its shells started, never the agent, BB or your apps.
Set `allowKill` to `false` to remove it.

The subthread limit is kept by the plugin. On the first sample it takes over
the host's limit and sets BB's built-in host limit to `auto`, which stays
the overall ceiling for all threads; with the plugin disabled only that
ceiling applies. Cleanup calls `docker`, `bb` and, where installed, `pepel`.
Agents can read the limit and the main threads' priorities
(`pepel_limit_status`) and the usage summary (`pepel_usage`); they cannot
change, clean, kill, stop or sample anything.

## Requirements

Built for macOS. On Linux it has no thermal reading or memory pressure, so
only the CPU rule opens a hot spell, and stack samples need macOS. Windows is
not supported.
