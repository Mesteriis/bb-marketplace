# Makosh Pepel

Shows what loads your Mac and which BB thread causes it, keeps the limit on
subthreads running at once in step with the load, and lists what a cleanup
could remove.

Makosh Pepel continues [Hotspot](https://github.com/Hazihell/bb-plugin-hotspot)
by Roger Serra (MIT) as an owned package; see `LOCAL_FORK.md`, `LICENSE` and
`NOTICE`. The readout and history below are Hotspot's and keep its name in
the interface. The thread limit and the cleanup are new.

## Git and installation

The [avm-bb](https://github.com/avm-bb) organization maintains this version. The [plugin source](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/pepel) is on the `main` branch of [bb-marketplace](https://github.com/avm-bb/bb-marketplace).

If you have not added the `mesteriis` marketplace yet, run this once.

```sh
bb marketplace add git:github.com/avm-bb/bb-marketplace@main
```

Install the plugin from that marketplace.

```sh
bb plugin install makosh-pepel@mesteriis
```

## Subthread limit

The limit counts only subthreads, threads that have a parent. A main thread
is never held (see "Priorities and shares" below), and a message from a subthread to its parent starts the
parent's turn without waiting. A message that would start a subthread's turn
while the limit is full waits in BB's queue (`N of N subthreads running`)
until a place frees. The decision is made in the `message.dispatch` hook
(`src/core/admission.ts`, wired in `src/adapters/bb/admission-gate.ts` and
`dispatch-wiring.ts`); on any failure it answers proceed, so it never blocks
sending.

The plugin keeps the limit itself (`src/adapters/bb/limiter.ts`). On the
first sample it takes over the host's override, or the host's limit capped by
`limitMax`, and sets BB's built-in host limit back to `auto` with
`bb concurrency-limit host <id> auto`. That built-in limit stays the overall
ceiling for all threads, main ones included, and is only read from then on
(`bb concurrency-limit status --json`). With `autoLimit` off, or during a
hold, the rule stops moving the limit but the stored limit is still
enforced; only with the plugin disabled does just the ceiling apply. After
every stored sample, while Auto is on, the plugin moves its own limit:

| Reading | Change |
| --- | --- |
| memory pressure critical | −2 |
| load above 2× cores | −2 |
| load from 1.5× to 2× cores | −1 |
| memory pressure warn | −1, and no raise |
| thermal pressure heavy or worse, with load from 0.8× cores | −1 |
| load under 0.8× cores, five-minute load under 1× cores, no memory pressure, five samples in a row | +1 |

The strongest reading decides, a lowering is followed by a two-sample pause,
and the limit stays within `limitMin`–`limitMax` (2–12) and at or under what the
host's built-in limit enforces now. A hold is refused above the host's
automatic limit. Load and heat that BB did not cause (BB under
`foreignSharePercent` of the CPU use) do not lower it. Running threads are
never stopped. Every change is journalled with the sample's numbers and drawn
on the timeline; the takeover is the first row (`taken over from the host
limit`). The popover shows the subthread limit, the last change and an Auto
switch. Its − and + buttons and a number typed into the limit
(`components/limit-hero.tsx`, parsed by `parseLimitDraft` in
`src/core/slots.ts`: whole numbers from 0 to the host's automatic limit) hold
the limit for 2 hours; the page's Hold… offers 1, 2, 4 or 8. A hold of 0
means no subthread starts. The limit in force before a hold is kept
(`previousLimit`); when the hold ends, released or expired, the limit goes
back to it, capped by the host's ceiling now, and when that changes the
number the journal records a `release` row (`hold ended, back to N`). A hold
that ran out ends at the next stored sample or when the status is read. A hold saved by 0.3.0 has no earlier
value and leaves the limit as it is. The rule is a pure function in
`src/core/limit-rule.ts`; the wording is in `src/core/limit-text.ts`.

With the `agentInstructions` setting on (the default), the plugin adds a short
section to every thread's instructions: a subthread may queue (also while a
place is kept for another main thread), which Pepel tools exist, that only
the user changes the limit, and to archive finished subthreads
(`src/core/agent-instructions.ts`, `src/adapters/bb/agent-instructions.ts`).
A thread keeps the text it started with, so the section holds no numbers;
`pepel_limit_status` does. Agents still have no tool that changes the limit.

## Priorities and shares

A family is a main thread with all its subthreads of any depth. The user sets
each main thread's priority in the popover: `high`, `normal` (default) or
`background`, weights 2, 1 and 0. The limit is divided between the active
families (a running subthread, or one the plugin is holding) by largest
remainders (`src/core/family-shares.ts`; the derivation of active families,
shared by the gate and the status, is `src/core/family-view.ts`). A share is
not a reservation: an unused share is lent. A subthread over its family's share
starts while a place is free, but waits when a family under its share has a
subthread waiting, with the reason `N of M places of this main thread used; a
free place is kept for another` (`cause: "share"` in `src/core/admission.ts`).
A background family has no share and runs on spare places.

The threads the plugin holds are tracked from BB's queue events
(`src/adapters/bb/waiting.ts`, bound to the parent directory and the stored
priorities in `src/adapters/bb/families.ts`). The set is in memory, but at
start it is seeded from BB's own queue (`threads.queue.list` for this plugin's
rows), so a restart keeps it; until that read answers, lending is briefly more
generous. The rows (thread, reason, since when) are the `queue` of the limit
status: the popover's Waiting list (`components/waiting-list.tsx`) and the
`Waiting, longest first:` lines of `bb makosh-pepel limit` and
`pepel_limit_status` show them with the cause, `limit full` or `place kept for
another main thread` (`src/core/wait-cause.ts`). The thread list those reads
need comes from `src/adapters/bb/thread-pages.ts`: every page, one read shared
by concurrent callers, with a deadline.

### Heavy subthreads

A running subthread that keeps a whole core busy takes two places when new
threads are admitted (`weightOf` in `src/core/admission.ts`). The rule is
`src/core/heavy.ts`: heavy after two stored samples in a row at one core or
more, no longer heavy after two in a row under half a core, otherwise
unchanged. `src/adapters/bb/heavy-tracker.ts` keeps the states from the
stored samples; a reading older than three sample intervals counts every
thread as one. The popover marks such a thread `×2` and counts places
(`placesWord`). Nothing running is stopped. The `heavyWeight` setting turns it
off.
Priorities are stored in the plugin's `state` table
(`src/adapters/bb/priority-store.ts`) and forgotten when the main thread is
archived or deleted. Only the user changes one, through the `prioritySet` RPC
behind the popover's switch (`components/main-threads.tsx`,
`components/priority-switch.tsx`); there is no agent tool or CLI command for
it. `bb makosh-pepel limit` and `pepel_limit_status` print one line per main
thread (priority, places used of the share, waiting) in their text output
(`--json` carries the limit status and changes, not the families) and, to do
so, read BB's thread list. An action in the popover that gets no answer within 15 seconds
re-enables the controls and says so.

## Cleanup

The page's Cleanup section lists Docker's build cache, Docker images no
container uses, the terminals, work processes and agent runtimes of idle
threads, storage BB's own scan found removable, and finished subthreads:
threads with a parent that are idle or failed, with nothing queued, no open
question, no background agent, command, plan mode or workflow, no unarchived
child, not pinned, and untouched for `finishedSubthreadMinutes` (default 30),
oldest first, at most 100 (`src/core/finished-subthreads.ts`,
`src/adapters/bb/cleanup/finished-subthreads.ts`). A row says which main
thread it is under and is marked `failed` or `unread`; none is ticked by
default. A ticked one is archived, which `bb thread unarchive` undoes; its
worktree is left alone. The thread list is read fresh for each plan and
apply, and an incomplete read lists nothing. Nothing is removed
without the list on screen: tick rows, confirm, and the server removes a
ticked row only if it is still the one listed (`src/core/cleanup-plan.ts`).
Docker images are never forced and volumes are never listed. Agent runtimes
and Free memory use the `pepel` CLI and appear only where it is installed.

## Usage

The page's Usage section answers "who uses what in BB". Collect takes a
snapshot: BB's own processes by role (window, server, graphics, host daemon,
plugin workers, provider bridges) with CPU, memory and CPU time; each plugin's
handler calls, time, longest call and errors from `bb plugin list`, with the
growth since the previous snapshot; and the threads active in the last day
(40 at most) with CPU, memory, tokens and how full their context is, from
BB's own thread events. Nothing is read on a timer. Handler time is the time
callers waited, not processor time.

"Sample 10 s" runs macOS's `sample` on a role's busiest process and lists the
top of its stacks; the process is looked at from outside and is neither
signalled nor restarted. Only a process that is BB's own and belongs to the
current user is sampled, one at a time. "Export to files" writes the snapshot
and the stack samples as Markdown and JSON under the plugin's data directory
(`usage/`), with threads named by id unless titles are ticked (that copy gets
`-titles` in its name); command lines and paths are never written. The full
`sample` reports stay apart in `usage/stacks/`, newest five kept, and do name
the user's directories. `bb makosh-pepel usage` prints the same summary,
and agents read it with the `pepel_usage` tool, which can neither take a
stack sample nor export.

## Readout and history

A background service stores a sample every minute: the macOS thermal pressure level
(`notifyutil`), machine-wide CPU and load, memory (used %, app, wired and
compressed memory, swap used and the kernel's memory pressure level, from
`vm_stat` and `sysctl`), and one `ps` table, rolled up into the five BB
threads and five other processes using the most CPU, with each thread's
resident memory. Three hot
samples in a row (thermal pressure above nominal, or CPU at 80% of all cores)
open a **hot episode**; three normal ones close it. Each episode keeps its
culprit threads, ranked by CPU summed across the episode. When one opens, BB
shows a toast naming the top thread.

While a BB window is on screen, the same service also takes a live reading
every 2 seconds and pushes it to the footer, the popover and the page's
numbers. Each open window renews a 20-second watch lease every 5 seconds
while it is visible (and a second after a failed renewal); when every lease
lapses, only the minute samples run.
Live readings are never stored and never open or close an episode. Thread
and process CPU is the CPU time each process used since the previous
reading (`ps` `time`, keyed by pid and start time so a reused pid is not a
spike; a process that started inside the window counts all its CPU time),
not `ps`'s minute-long decaying `%cpu`, so a stored sample measures
its whole minute and a live one its last 2 seconds. One reading costs about
30 ms and one `ps`.

The sidebar footer always shows Hotspot's flame and labelled figures, `CPU
16%` and `MEM 62%`. The flame turns amber or red with the heat, so no word
spells it out there; the tooltip and the button's accessible name start
with it (`Hot`, `Warm`, `Busy`). The top thread's title joins the figures
when there is room. In the 320px sidebar beside other readouts the two
figures stack on two short lines; narrower still, one figure goes, but a
figure never appears without its label. Hover for the full line. Clicking
it opens a popover that leads with the verdict ("Running hot since 2:13 PM,
mostly <thread>"), then a numbers row (heat, CPU, memory with swap, load per
core, each with a line for the last hour and colour only when it crosses a
line), then the busiest threads, one line each with CPU and memory. The
list's header row carries **BB total** in the same CPU and memory columns:
BB's own processes (everything running from `bb.app`, its helpers and
server, and the `bb` CLI) plus every process attributed to a thread, with
the app/threads split in its tooltip. Children of BB that no thread claims
(a plugin's build toolchain, say) are not counted. Memory is summed
resident size, so pages shared between processes count more than once. Clicking a
title opens the thread; its "…" button unfolds the thread's five busiest
processes (name, CPU, memory, in the list's columns), the process count,
Stop turn and Kill processes…. The process list's rows are fixed when you
unfold and only their numbers update. A row the thread's kill would target
has an × button (Kill <name>…) that kills just that process and whatever it
started that the thread's kill would also target, after the same
confirmation; the row then stays, struck through, with "killed" in the CPU
column. Rows the kill spares (the agent, MCP servers, walls) have no button.
Every process name Hotspot shows, stores
or returns (here, "Also busy outside BB", hot spells, kill plans, the CLI and
the agent tool) is built by allowlist in `lib/proc-name.ts`: the executable;
the file an interpreter runs (by basename or package) when every flag before
it is on that interpreter's list, or a `python -m` module from a known list;
a package runner's subcommand from a fixed list, and after `run` a script
made of common words (`dev`, `test`, `db:migrate`); a known package after
`npx` or `dlx`; and a known verb such as `dev` or `--watch`. Anything unsure
is the bare executable, so `node …/vite.js` reads `node · vite`,
`npm run deploy-prod` reads `npm · run` and `npm --otp 123456 publish` reads
`npm`. A kill confirmation's command shows the flags before the first other
argument by name, and every value as `…`; the kill itself still checks the
real command line. Names stored
before this rule were cleared when it arrived. Kill
processes… kills its work processes after a confirmation
that names what gets SIGTERM and lists what is spared. Threads under 1% CPU
and 1 GB of memory fold into an "N idle threads" line, and only the thread
list scrolls, so the verdict, numbers and last hot spells stay in view.
Readings change the numbers in place; the list itself holds steady. A row
climbs over a row only when it leads it by more than 5 points, at most every
6 s; a thread folds after 15 s idle and comes back at once above 5% or after
6 s busy; a thread missing from a reading keeps its row, CPU shown as "—",
for 10 s. While the pointer or keyboard focus is in the list, or a row's
"…" is unfolded, no row moves, joins or leaves, so Stop turn and Kill stay
on the thread you opened them for. The list keeps room for three rows and
never shrinks while the popover is open, except when you hide the idle
threads, so the popover does not jump. Below the list, the line naming
busy processes outside BB ends in an **Activity Monitor** button that opens
macOS Activity Monitor (on Linux, GNOME System Monitor or KDE's) on the
machine running BB's server; the page has the same button under its
numbers. It shows only when the server found a monitor, its tooltip names
that machine, and a failure replaces the line's text for a few seconds. On a
phone (BB Connect) the indicator sits in the sidebar drawer's footer, the
popover opens as a bottom sheet with 44px targets, the Activity Monitor
button is hidden (it would open on the Mac, not the phone), and the drawer
closes when you jump to a thread or the page.

The **Hotspot** page in the sidebar shows the same verdict and numbers row,
a 24-hour or 7-day timeline of CPU with the thermal level beneath it and hot
spells (episodes) shaded, a shorter memory plot under it on the same time
axis, and the list of hot spells. Hover, tap or step through
the chart with the arrow keys; selecting a shaded band, or a recent hot
spell in the popover, opens that episode's culprits, each with its three
busiest processes over the spell (recorded from this version on). Agents
answer "why was my Mac hot at 3pm?" with the `hotspot_history` tool, and
`bb makosh-pepel status` / `bb makosh-pepel episodes` do the
same from a terminal. `skills/makosh-pepel/SKILL.md` documents the commands,
settings and limits.

Sampling only reads, and Hotspot talks to no network service. Besides
opening Activity Monitor (`open -a "Activity Monitor"`, fixed arguments, no
shell), the one thing that signals a process is **Kill processes** (popover, or
`bb makosh-pepel kill <threadId> --yes` typed by a person in a terminal), or the
kill of one of its processes (the drill-down's ×, or `--pid <pid>`). It
targets only the thread's own work: what the agent's shells started and
detached processes carrying the thread's id (dev servers, builds, test
runners, headless browsers). BB, apps (any `.app` bundle, and everything under an app a
thread happened to open, such as its terminals), terminal emulators and
tmux, other users' processes, system binaries and interactive shells end a
thread's claim. The agent's whole
chain (wrappers, relaunches) and its MCP servers are spared. The server
mints a two-minute, single-use plan id; apply accepts only that id,
re-reads the process table and refuses any pid whose start time or command
changed before sending SIGTERM, then SIGKILL after 5 seconds to verified
survivors. A one-process kill names the process by pid and start time; the
server builds the thread's whole plan and keeps only that process and the
targets below it, so it can only remove targets. If the process exited, its
pid was reused, or the thread's plan spares it, the plan says so and targets
nothing. Agents get no tool for killing or stopping turns, and the CLI
refuses `--yes` without a terminal or from under a provider bridge. That
guards against an agent applying a kill by accident, not against one set on
signalling processes itself. Set `allowKill` to `false` to remove the action.

`server.ts` is the sampler loop; the wiring is split by concern in
`src/adapters/bb/*-wiring.ts`, with the RPC table (`rpc-table.ts`), the CLI
(`cli.ts`) and the agent tools (`agent-tools.ts`) beside them; `lib/` holds the pieces
with tests: `procs.ts` (process table and thread attribution), `thermal.ts`,
`memory.ts` (memory and swap),
`sample.ts` (one reading over the live and stored windows), `episodes.ts` (the detector, a pure state machine), `store.ts`
(the plugin's SQLite database), `report.ts` (text and timeline shaping),
`kill.ts` (the kill planner and apply), `proc-name.ts` (safe process
names for the drill-down), `monitor.ts` (finding and
opening the OS process monitor) and `footer.ts` (the footer wording
and how it narrows).
`lib/present.ts` holds the verdict and the time, tick and kill-summary
wording the UI shows. `app.tsx` is the page, the sidebar badge and the
toast; `components/footer-indicator.tsx` is the footer indicator and
popover, `components/metrics.tsx` the numbers row,
`components/kill-confirm.tsx` the kill confirmation,
`components/monitor-button.tsx` the Activity Monitor button,
`components/timeline-chart.tsx` the chart and `components/heat.tsx` the
shared verdict block and heat colours.
`components/ui/` is vendored source you own.

## Popover stand

`stand/` renders the popover in named states in headless Chromium, for UI checks and
pixel comparisons: `stand/build.sh <dir>` builds a copy, `stand/shoot.sh <dir> <shots dir>`
takes the screenshots. See `stand/README.md` for the states, the layout check and what is stubbed.
It is not part of the plugin build or `tsconfig`. The plugin is built against Plugin SDK 0.6.255.

## Install

```
npm install
bb plugin install .
bb plugin reload makosh-pepel   # after editing sources
npm test                   # unit tests
```

## Credits

Process parsing and thread attribution in `lib/procs.ts`, the plan/apply
pattern in `lib/kill.ts`, and the memory reader in `lib/memory.ts` are
adapted from
[Ballast](https://github.com/braedonsaunders/bb-plugin-ballast) by Braedon
Saunders, under the MIT License. See `NOTICE`. The footer placement follows
the approach of the usage-tracker plugin, which also lives in BB's footer
row.
