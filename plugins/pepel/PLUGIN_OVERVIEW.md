Makosh Pepel shows what loads your Mac, keeps the number of threads running
at once in step with that load, and frees resources when you ask. It
continues the Hotspot plugin: its readout and history are still here.

It keeps a per-minute record of CPU, memory and macOS thermal pressure,
and charges the load to the BB threads whose processes caused it. When the
fans spin up, you see which agent's dev server, build or test run is
responsible, and you can stop it from BB.

## What you get

- **A footer readout.** Threads running against the limit, CPU and memory in
  two short lines, with a flame that turns amber or red with the heat. It
  updates every 2 seconds while a BB window is on screen.
- **A popover with the answer.** Click the footer to see how many threads run
  of how many allowed, who holds each place, and why the limit last moved.
  Change the limit with − and +, or switch Auto off. Below are CPU, memory,
  heat and load with a line for the last hour, and the latest hot spell.
- **A drill-down for each thread.** Unfold a thread to see its five busiest
  processes. Stop its running turn, kill all its work processes, or kill one
  process with its × button. Each kill first lists what gets stopped and what
  is spared.
- **An Activity Monitor button** for load that comes from outside BB.
- **A Makosh Pepel page** with a 24-hour or 7-day timeline of CPU and thermal
  pressure, hot spells shaded, a memory plot on the same time axis, and the
  list of hot spells. Open a spell to see the threads that used the most CPU
  during it, each with its busiest processes.
- **A toast** when the Mac starts running hot, naming the thread responsible.
- **Answers for agents and terminals.** Ask an agent "why was my Mac hot at
  3pm?" and it reads `hotspot_history`; `bb makosh-pepel status` and
  `episodes` answer the same in a terminal.

- **A thread limit that follows the load.** Once a minute the limit on threads
  running at once on this Mac drops when load, memory pressure or heat is
  high, and comes back one step after five calm minutes. Running threads are
  never stopped. The popover shows the limit and why it last moved, with an
  Auto switch and a hold for a few hours; the timeline marks every change.
- **Cleanup by list.** The page lists Docker's build cache and unused images,
  the terminals, processes and agent runtimes of idle threads, and removable
  BB storage. You tick rows and confirm; nothing else is removed, and Docker
  volumes are never touched.
- **A usage summary.** What BB's processes, plugins and active threads use:
  CPU, memory, handler time, tokens, context; with stack samples and export.

## How it works

Hotspot stores one sample a minute from `ps`, `notifyutil`, `vm_stat` and
`sysctl`, and keeps seven days of history in its own database on the BB
server. Three hot minutes in a row (thermal pressure above nominal, or CPU at
80% of all cores) open a hot spell, and three normal minutes close it. Live
readings are never stored. Sampling only reads; it needs no account or root.

A kill targets only a thread's own work: the dev servers, builds, test
runners and headless browsers its shells started. It never signals the
thread's agent, its MCP servers, BB, your apps or system processes. Set `allowKill` to `false` to
remove the kill actions.

The thread limit is read and set through `bb concurrency-limit`, for the
machine BB's server runs on only. Cleanup calls `docker`, `bb` and, where it
is installed, PEPEL's `pepel` CLI for agent runtimes and for freeing memory.
Agents can read the limit (`pepel_limit_status`) and the usage summary
(`pepel_usage`), and cannot change, clean, kill, stop or sample anything.

## Requirements

Built for macOS. On Linux it records CPU, memory and threads, but has no
thermal reading, so only the CPU rule opens a hot spell, and memory has no
pressure level; stack samples need macOS. The Activity Monitor button opens GNOME's or KDE's
system monitor there. Windows is not supported.
