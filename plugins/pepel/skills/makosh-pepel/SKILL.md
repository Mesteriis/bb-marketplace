---
name: makosh-pepel
description: Answer when the user's Mac ran hot and which BB thread caused it, how many subthreads may run at once and why that limit changed, and what a cleanup could remove, using the Makosh Pepel plugin's `hotspot_history` and `pepel_limit_status` tools or the `bb makosh-pepel` CLI. Use when the user asks why the Mac was hot, loud, throttled or slow at some time, which thread is using the CPU or memory now, why threads are queued, or what takes resources.
---

# Makosh Pepel

Makosh Pepel continues the Hotspot plugin under a new id (`makosh-pepel`) and
adds two things: it keeps a limit on running subthreads and moves it with the
load, and it lists what a cleanup could remove. The readout, the history and the kill rules below
are Hotspot's and still carry its name in the interface.

Hotspot stores a sample of the Mac BB's server runs on every 60 seconds by
default (and, only while a BB window is on screen, shows a live reading every
2 seconds that is never stored): the
macOS thermal pressure level, machine-wide CPU, load per core, memory (used
%, app, wired and compressed memory, swap used, and the kernel's memory
pressure level: normal, warn or critical), the five BB threads using the
most CPU with each one's resident memory, and the five busiest processes
that belong to no thread. It keeps seven days of samples and records **hot
episodes**. Memory does not open or close episodes.

An episode opens after three consecutive hot samples. A sample is hot when
thermal pressure is above nominal or CPU is at or above the threshold (80% of
all cores by default). Three normal samples close it at its last hot sample.
Its culprits are threads ranked by CPU summed over its hot samples.

## Answering "why was my Mac hot at 3pm?"

Call `hotspot_history` with a window around the time the user names:

- `since`: `90m`, `3h`, `2d`, `1w` back from now; `15:00` for the most recent
  15:00 in server-local time; or an ISO date/time. Default `24h`.
- `until`: same forms, default now.
- `limit`: most episodes to list, 1–20, default 5.

It returns a summary of the whole window (average and peak CPU, average and
peak memory used, peak swap, worst memory pressure, peak thermal level,
BB's total CPU (average and peak) and peak memory, and the busiest threads with their CPU and peak memory) and every episode
overlapping it with its ranked culprits, each with its busiest processes
over the episode (`processes: node · vite avg 30%, …`; absent for episodes
recorded before this was kept). Process names never include flag values or
the environment. Samples taken before memory was
recorded say "Memory: not recorded". When there is no episode, the window summary still says what was
busy. Name the culprit thread by title and give its id as `@thread:<id>` so
BB renders a link.

## Commands

```
bb makosh-pepel status [--json]
bb makosh-pepel episodes [--since 24h] [--until <time>] [--limit 10] [--json]
bb makosh-pepel kill <threadId> [--pid <pid>] [--yes] [--json]
bb makosh-pepel limit [--json]
bb makosh-pepel cleanup [--json]
bb makosh-pepel usage [--export [--titles]] [--json]
```

`status` takes a fresh reading (or reuses one under 5 seconds old), so its
CPU figures cover the time since the previous reading rather than the last
stored minute. It prints the reading (including a memory line, a BB total line
with its app/threads split, and each thread's memory with its five busiest
processes indented under it) and the episode in progress, if any; `--json` carries the
full memory reading under `latest.memory`, `memBytes` per thread, and
the BB total under `latest.bb` (`cpu`, `memBytes`, `processes`, and the
same for `app` and `threads`).
`episodes` lists episodes newest first; `--limit` is 1–50 and the JSON form
keeps the top five culprits per episode.

`kill` prints which of a thread's processes would get SIGTERM and which are
spared, with the reason; nothing is signalled without `--yes`. With `--yes`
it applies that plan: SIGTERM, then SIGKILL after 5 seconds for survivors
that are still the same process. With `--pid`, the plan is cut down to that
process and the targets it started (a dev server takes its workers); a pid
the thread's plan spares, another thread's pid, or one no longer running
plans nothing and says why. `--yes` is refused unless a person typed
the command in a terminal: the calling `bb` process must have a
controlling terminal and no provider bridge above it. That stops an agent
applying a kill by accident; it does not stop a determined one, which could
signal the processes itself. Agents may run the dry run; to kill, point the
user to the popover. There is no agent tool for killing processes or stopping a
thread's turn, on purpose.

## The subthread limit

The limit counts only subthreads (threads with a parent) running a turn on the
host it governs. A main thread is never held and is not counted. A message
from a subthread to its own parent starts the parent's turn without waiting,
and so does a system notice to a thread that has subthreads. A message that
would start a subthread's turn while the limit is full waits in BB's queue
with the reason `N of N subthreads running`; it starts when a place frees.
That is not a failure: do not respawn the thread, resend the message or kill
anything. (Between main threads' families there is a second reason, below.)
A message to a thread already running joins its turn at once. The
check is BB's `message.dispatch` hook; on any error it lets the message
through.

The limit is kept by the plugin, not by BB. On the first sample the plugin
takes over the host's override (or, without one, the host's limit capped by
`limitMax`) and sets BB's built-in host limit back to `auto`. That built-in
limit stays the overall ceiling for all threads, main ones included; Pepel
only reads it. With `autoLimit` off, or during a hold, only the load rule
stops moving the limit: the stored subthread limit is still enforced by the
`message.dispatch` check. Only with the plugin disabled does just the host's
ceiling apply.

After every stored sample, with `autoLimit` on, the plugin moves its limit:

| Reading | Change |
| --- | --- |
| memory pressure critical | −2 |
| load above 2× cores | −2 |
| load from 1.5× to 2× cores | −1 |
| memory pressure warn | −1, and no raise |
| thermal pressure heavy or worse, with load from 0.8× cores | −1 |
| load under 0.8× cores, five-minute load under 1× cores, no memory pressure, five samples in a row | +1 |

Heat alone neither lowers the limit nor keeps it from rising: macOS can report
heavy thermal pressure for hours with cores to spare. The strongest reading decides. After a lowering the next one waits until the
third sample. The limit stays within `limitMin`–`limitMax` and never above what
the host's built-in limit enforces now (`bb concurrency-limit status`); a
hold is refused above the host's automatic limit. A limit found outside the bounds is brought back
first. Load or heat while BB causes less than `foreignSharePercent` of the
machine's CPU use does not lower it; memory pressure always does, including
a warning that comes with such load. A running thread is never stopped.

The user can pin the limit: the popover's − and + and a number typed into the
limit (click it, Enter holds it, Escape cancels; whole numbers from 0 up to
the host's automatic limit) hold it for 2 hours, and the page's Hold… offers
1, 2, 4 or 8. A hold of 0 means no subthread starts until it ends; the
popover says so. When a hold ends, released or expired, the limit goes back
to what it was before the hold (capped by the host's ceiling now) and the
journal says `hold ended, back to N` when the number changes; pressing − or + during a hold does not
replace that earlier value. Auto can also be switched off. A number put into the host's built-in limit by someone
else is left alone: it becomes the ceiling. When the limit has sat at its
minimum for three samples that still ask for less, BB shows a toast naming the
busiest thread, at most once in 30 minutes.

`pepel_limit_status` and `bb makosh-pepel limit` print (as text; `--json` carries
the limit status, with its `queue`, and changes, not the families) the subthread limit,
the host's overall ceiling, whether Auto is on, a hold, and the latest
changes with their reasons (`−2 at 18:40: load 2.34× cores`; the first row
reads `taken over from the host limit`). They also list the main threads, one
line each: priority, places used of the share, and waiting subthreads
(`high        2 of 3  Title (thr_m1), 1 waiting`; a background family shows
`0 of 0`). Below them comes `Waiting, longest first:` with one line per
waiting thread: how long, why (`limit full` or `place kept for another main
thread`) and who (`4 min  limit full  Title (thr_b1)`). To list the main
threads they read all pages of BB's thread list as well, so they take a
moment longer. Both only read. There is no agent tool that
changes the limit, a priority, a hold or Auto; to change them, point the user
to the popover. Before fanning out several subthreads, call
`pepel_limit_status` and size the batch to the free places.

With the `agentInstructions` setting on (the default), the plugin adds a short
section to every thread's instructions saying all this: a subthread may queue,
also while a place is kept for another main thread, which Pepel tools exist,
that only the user changes the limit, and to archive finished subthreads. A thread keeps the text it started with, so the section
holds no numbers; use
`pepel_limit_status` for them. `bb plugin config makosh-pepel set
agentInstructions false` turns it off for threads started afterwards.

## Priorities and shares

A **family** is a main thread with all its subthreads of any depth. The user
gives each main thread a priority in the popover: `high` (weight 2), `normal`
(weight 1, the default) or `background` (weight 0). The subthread limit is
divided between the families that are **active**, that is, have a running
subthread or one Pepel is holding, in proportion to their weights, by largest
remainders (a tie goes to the higher priority, then the smaller thread id).
A background family has no share. An active family left with 0 by the rounding
takes one place from the family with the largest share if that share is above
1. Example: a limit of 6 between a `high` and a `normal` family gives 4 and 2.

A share is not a reservation. A family that does not use its places lends
them: a subthread over its family's share still starts while a place is free,
unless a family under its share has a subthread waiting. Then it waits with the
reason `N of M places of this main thread used; a free place is kept for
another`, and starts when a place frees. A background family runs only on such
spare places: it waits whenever another family with a subthread waiting is
under its share. A main thread itself is never held. A subthread over the
whole limit still waits with `N of N subthreads running`. Both waits are
normal; do not respawn, resend or kill.

Only the user changes a priority, with the High / Normal / Background switch
beside a main thread in the popover. There is no agent tool or CLI command for
it. A priority is forgotten when the main thread is archived or deleted. The
set of threads Pepel is holding is kept in memory, fed by BB's queue events;
after a plugin restart it is rebuilt at once from BB's own queue
(`threads.queue.list`, the rows this plugin holds), so the Waiting list and
the shares survive a restart. Until that read answers, lending is briefly
more generous than the shares say.

## Waiting list

Under the places the popover can unfold a **Waiting** list of the threads
Pepel holds for a place: the thread's title (it opens the thread), why
(`limit full`, or `place kept for another main thread`) and how long
(`waited 4 min`), longest first, one row per thread. It is empty, and hidden,
when nobody waits; the same lines are in `pepel_limit_status` and
`bb makosh-pepel limit`. Waiting is normal: do not respawn or resend.

## Heavy subthreads

A subthread that keeps a whole core busy (a build, a test run) takes two
places when Pepel admits new threads. It turns heavy after two stored
samples in a row at one core or more, and stops being heavy after two in a
row under half a core; in between it keeps its state. The popover marks
such a thread `×2` and counts places (`3 of 4 places · 2 subthreads`). It
affects only whether a new subthread may start: nothing is stopped, and a
reading older than three sample intervals counts every thread as one place.
The `heavyWeight` setting turns it off.

## Usage: who uses what in BB

When the user asks what in BB eats CPU, memory, tokens or context, or which
plugin or thread is the heavy one, call the `pepel_usage` tool (or run
`bb makosh-pepel usage`). It returns three tables: BB's own processes by role,
plugins by handler time with the growth since the previous snapshot, and
recently active threads with CPU, memory, tokens and context fill. Pass
`refresh: true` for a new snapshot; without it the last one is returned, and
two snapshots a few minutes apart show what each plugin did in between.

Read the figures for what they are. A plugin's time is how long callers
waited for its handlers since BB's server started, so a plugin that waits on
the network reads high without using the processor. Process CPU is percent of
one core; thread CPU is percent of the whole machine. Tokens are read for
threads active in the last 24 hours, 40 at most.

Stack samples and exports are the user's: the Usage section of the Makosh
Pepel page has "Sample 10 s" per BB process and "Export to files". The tool
lists samples already taken but cannot start one. `bb makosh-pepel usage
--export` writes the files and prints their paths; thread titles are left out
unless `--titles` is given.

## Cleanup

`bb makosh-pepel cleanup` prints what could be removed now and removes
nothing. Removing happens only on the Makosh Pepel page: Check, tick rows,
confirm. The list lives two minutes and applies once; before removing, the
server reads everything again and leaves alone any ticked row that changed.

- **Docker build cache**: entries not used for `dockerUnusedDays`
  (`docker builder prune`).
- **Docker images no container uses**, running or stopped, removed one by one
  without force, so Docker refuses one still in use. Only untagged images
  start ticked. Volumes are never listed.
- **Terminals of idle threads** (`bb terminal close`). A dev server started
  with `bb dev-servers start` runs in such a terminal.
- **Work processes of idle threads**, by the kill rules below.
- **Agent runtimes of idle threads**, through PEPEL, which asks macOS to
  confirm each one. Listed only where PEPEL is installed.
- **Finished subthreads**: subthreads (threads with a parent) that are at
  rest (idle or failed), with nothing queued for them, no open question to
  the user, no background agent, command, plan mode or workflow running, not
  pinned, no unarchived child, and no activity for `finishedSubthreadMinutes`.
  The oldest come first, at most 100. The row says which main thread it is
  under and how long it has idled, and is marked `failed` (it ended with an
  error) or `unread` (it has something the user has not read). Nothing here is
  ticked by default. A ticked row is archived, not deleted: `bb thread
  unarchive <id>` brings it back, and the thread's worktree is not touched.
  The thread list is read fresh when the list is built and again before
  applying; a thread that ran in between is left alone. If the list cannot be
  read completely, the section says so and lists nothing.
- **BB storage**: orphaned storage and the files of archived threads, listed
  from BB's last storage scan (`bb storage remove-orphans`,
  `bb storage clear-archived-files`). Before removing, the plugin asks BB for
  a fresh scan and goes ahead only if it shows the same count and size.

A thread is idle with no turn, nothing in the background and no activity for
`idleMinutes`. **Free memory** on the same page shows what `pepel free` would
do, in PEPEL's own words, and then runs the steps PEPEL marked. PEPEL
chooses them: it may stop helpers that closed applications left behind,
suspend quiet agent sessions and flush the file cache. `--all` is never
passed. There is no agent tool for any of this.

## What a kill touches

A process belongs to a thread for a kill only when walking up from it
reaches a process BB launched with that thread's `BB_THREAD_ID`, or a
detached process (parent launchd) carrying that id, without first crossing
a **wall**. Walls are never targets, and nothing below a wall belongs to the
thread, even when it inherited the id:

- BB itself (anything under `bb.app`, `bb`, `bb Helper`, a `bb` CLI call)
  and Hotspot's own process chain;
- other users' processes (`login`, `sudo`), system binaries (`/System`,
  `/usr/libexec`, `/usr/sbin`, `/sbin`);
- any executable inside a `*.app/Contents/` bundle, wherever it is installed
  (`/Applications`, `~/Applications`, a Homebrew cask), unless it runs
  `--headless` or with a remote-debugging port, so an app opened from a
  thread (Orca, VS Code, Docker) keeps its terminals and helpers;
- terminal emulators and multiplexers wherever installed: alacritty, kitty,
  WezTerm, Ghostty, iTerm2, Terminal, tmux, screen, zellij;
- interactive shells: a login shell (`-zsh`) or one with no `-c` and no
  script.

Below the process BB launched, the **agent chain** is spared: the launched
process and everything down to its first work shell, passing through
wrappers (`npx`, `npm exec`, `uvx`, `sh -c`) and a program relaunching its
own executable (Gemini's `node` → `node`). `sandbox-exec` is transparent:
Codex's sandboxed command shell is work, Codex itself is not. Any other child of the agent (an
MCP server, `rg`) is a helper and is spared with everything under it. Work
starts at a shell the agent runs (`zsh -c`, `bash -lc`), and detached
processes carrying the id (a dev server reparented to launchd) are work
too. The shell running a spared process and the rest of a `bb` CLI call's
command (`bb makosh-pepel kill … | head`) are also spared.

The plan lists the thread's targets and spared processes, plus any process
the id reached only through a wall. The plan id expires after two minutes
and works once. Before each signal the server re-reads the process table
and refuses a target whose start time or command line changed (a recycled
pid) or that no longer passes these rules. Every kill is logged with its
counts (`bb plugin logs makosh-pepel`).

## In the BB window

The sidebar footer shows a two-line readout: how many subthreads run a turn
against the subthread limit (`2/4`, with one pip per place), then `CPU` and
`MEM`, each a labelled number over a thin bar. The flame beside it is grey
while calm, amber when warm or busy, red when hot. A number is coloured only
when it crossed a line: CPU at the threshold, memory under kernel pressure,
the subthread count when every place is taken. When the row is too narrow the
flame goes and the readout's left edge takes its colour; narrower still, it
falls back to the one-line text (`CPU 16% · MEM 62%`), which sheds the
thread title, then stacks, then drops MEM. A figure never shows without its
label. Hovering shows the full line, with the subthread count.

Clicking opens a popover. It leads with the subthread limit: `2 of 4
subthreads running` (main threads outside the limit are counted beside it), the limit with − and + buttons, the Auto switch, a scale that
places the limit between the rule's bounds and the host's automatic limit,
and a sentence on the last change (`Auto lowered the limit by 1 at 19:59:
thermal pressure heavy.`). − and +, and a number typed into the limit, set
it and hold it for 2 hours; the popover then says `Held at 6 until 21:59`
with Release (`Held at 0 until 21:59: no subthread starts` for 0). A typed
number the field cannot accept (not whole, above the host's automatic limit)
is not sent. An action that
gets no answer within 15 seconds re-enables the controls and says so.

Under the places, a **Main threads · share of the limit** block lists the main
threads that run a turn (about three rows, then it scrolls) and the families
active under others. Each row has the thread's title, a High / Normal /
Background switch, and `2 of 3 · 1 waiting` (places used of the share, and
subthreads Pepel holds); a background family reads `1 on spare places`. A dot
marks a main thread running a turn; one that is only a family root with
running subthreads is not counted as running outside the limit. The switch
asks and the row changes when the answer arrives.

Then the **Waiting** list (see above). Below, the threads that run a turn are listed first, each with the number
of the place it holds (amber when the limit dropped below it; a heavy thread
shows `1–2` and `×2`), then up to
two free places and a count of the rest, then threads that have processes
but no turn, and the fold of idle ones (under 1% CPU and 1 GB). The header
row carries BB's total CPU and memory. A row's title opens the thread; "…"
unfolds its five busiest processes, Stop turn and Kill processes…; a
process the kill would target has its own × to kill just it and what it
started, after the same confirmation, and its row then reads "killed". A
running thread too quiet to be in the reading still holds its place, with
no figures.

Then CPU, memory, heat and load per core, each with a line for the last
hour, and what is busy outside BB; the latest hot spell, which opens on the
page; and Clean up…, the Activity Monitor button (opens the OS monitor on
the server's machine; hidden on a phone; the user's button, not an agent
tool) and Full history. The page adds a memory plot under the CPU timeline.
On a phone the indicator is in the sidebar drawer's footer and the popover
is a bottom sheet.

## Settings

Set with `bb plugin config makosh-pepel set <key> <value>`:

| Key | Default | Range |
| --- | --- | --- |
| `sampleIntervalSeconds` | 60 | 15–3600 |
| `retentionDays` | 7 | 1–30 |
| `cpuThreshold` | 80 (% of all cores) | 10–100 |
| `toast` | true | show a toast in BB when an episode opens |
| `autoLimit` | true | move the subthread limit with the load |
| `limitMin` | 2 | 0–64, the lowest limit the rule sets |
| `limitMax` | 12 | 1–64, the highest limit the rule sets |
| `foreignSharePercent` | 30 | 0–100 |
| `limitHostId` | empty | the host whose running subthreads the limit counts and whose built-in limit is the ceiling; needed only with several hosts |
| `idleMinutes` | 60 | 5–1440, when a thread counts as idle for cleanup |
| `finishedSubthreadMinutes` | 30 | 5–10080, how long a subthread must be idle before cleanup lists it as finished |
| `dockerUnusedDays` | 7 | 0–365; 0 removes all unused build cache |
| `heavyWeight` | true | count a subthread that keeps a whole core busy as two places |
| `agentInstructions` | true | add the subthread-limit section to every thread's instructions |
| `allowKill` | true | offer Kill processes and the drill-down's per-process kill; `false` hides both and refuses `bb makosh-pepel kill` |

## Limits

- Thread and process CPU is a share of the whole Mac (all cores = 100%):
  the CPU time each process used between two readings, so a stored sample
  covers its whole interval, and a process that started since the previous
  reading counts all its CPU time. Every process in the first reading after
  a load, or after a failed `ps`, falls back to `ps` `%cpu`, a decaying
  average over about a minute. Machine CPU is exact over the interval.
- Memory used is Activity Monitor's Memory Used (app + wired + compressed)
  over physical memory, read from `vm_stat` and `sysctl`; on Linux it is
  total minus `MemAvailable`, with no pressure level. A thread's memory is
  the resident size summed over its processes, so pages they share are
  counted more than once.
- Thermal pressure is a level (nominal, moderate, heavy, trapping, sleeping),
  not a temperature; degree readings need root. On Linux it is unknown and
  only the CPU rule applies; thread attribution there reads
  `/proc/<pid>/environ`. If `ps` fails, samples still record CPU and load
  with no threads.
- A process belongs to a thread through `BB_THREAD_ID` in its own
  environment, else a `thr_…` id that is a folder directly under a BB
  `worktrees/` or `workspaces/` directory in its arguments, else its nearest
  ancestor with either. A bare `thr_…` in a command line (`grep thr_x`) or a
  worktree path in another variable (`PWD`) does not count. Processes owned
  by other users, such as root daemons, never map to a thread.
- Thread titles are looked up when shown, so a renamed thread shows its
  current title everywhere, and an id BB no longer knows is left out.
- Only the machine the BB server runs on is sampled, never remote hosts.
- The subthread limit applies to the one host it is kept for (`limitHostId`); a subthread on another host, or a message while the limit is unknown, is not held.
- Nothing is sampled while the Mac sleeps or the plugin is off; a gap longer
  than three intervals (the larger of the old and new interval, if the
  setting changed) ends an open episode.
- Sampling only reads. The only signals Hotspot sends are the user's own
  kills, and it never renices anything. Stop turn interrupts a thread's
  running turn through BB, like BB's own stop button; the thread can be
  resumed.
- A process whose environment `ps` cannot read and whose parent has exited
  belongs to no thread, so a kill cannot reach it. In practice detached dev
  servers keep `BB_THREAD_ID` in their environment and are reachable.
