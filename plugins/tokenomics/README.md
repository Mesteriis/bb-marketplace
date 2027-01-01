# Makosh Tokenomics

See what your threads cost in tokens and time, how each turn compared with Claude's forecast, and whether your limits will last.

![The bb window with Tokenomics' title bar button open: the current session 52% of about 300M tokens and on pace to run out at 3:56 PM, 1h 54m before it resets, and the past day's tokens per hour running on to the reset with hatched bars. Below it, a thread with a sparkline and 28M tokens in its header, and a red meter above its composer reading 620K context with a Compact button](screenshots/page--window-with-limits.png)

## Git and installation

The [avm-bb](https://github.com/avm-bb) organization maintains this version. The [plugin source](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/tokenomics) is on the `main` branch of [bb-marketplace](https://github.com/avm-bb/bb-marketplace). BB still uses `tokenomics` for commands and settings.

[Standalone repository](https://github.com/avm-bb/makosh-tokenomics/tree/main) · [Upstream](https://github.com/danielbachhuber/bb-plugins/tree/main/bb-plugin-tokenomics) · [Fork notes](https://github.com/avm-bb/bb-marketplace/blob/main/plugins/tokenomics/LOCAL_FORK.md)

If you have not added the `mesteriis` marketplace yet, run this once.

```sh
bb marketplace add git:github.com/avm-bb/bb-marketplace@main
```

Install the plugin from that marketplace.

```sh
bb plugin install tokenomics@mesteriis
```

## Key features

### Tokens in each thread's header

![A thread header with its summary open: 28M tokens over 18 turns, tokens per 15 minutes with the busiest stretch and the message behind it, minutes per turn split into the model's time, tools, and waiting on you, and the three biggest turns](screenshots/page--header-open.png)

Each thread's header shows a sparkline of its tokens over time, its tokens in
the past day in bold, and its lifetime total under them. Click it to see which
of your messages used the most tokens and time, and the thread's three
biggest turns.

### Each turn's time, tokens, and commands

![A thread with a muted line under each of the agent's replies, such as 12 min, 12.3M tokens, 18 commands, 37 tools, and a strip above the composer counting the running turn: 2:14, 7 commands, 12 tools](screenshots/page--turn-summaries-in-thread.png)

Under each finished turn, a line shows how long it took, its tokens, and the
commands and other tools it ran. Above the composer, a strip counts the
running turn while it runs; its tokens arrive when it ends. bb has no plugin
slot under a turn, so the lines read bb's page markup and stop appearing if
bb changes it. Both read Tokenomics' own database, with no calls to bb.

### Claude's forecast for each turn

![A thread with Claude's forecasts under each turn: 12 of 4–10 min, 12.3M of 3M–7.5M tokens, and 41 of 10–25 calls in amber for a turn that ran over, a turn that ran over only on time, one that landed in range, and a strip above the composer counting 5 of 4–8 calls](screenshots/page--forecasts-in-thread.png)

Claude forecasts each turn that uses a tool with `bb tokenomics forecast`: an
80% range of model calls, plus any wait it knows of, run alongside its first
command so it costs no extra call. Minutes follow from calls at the thread's
own time per call, and tokens from calls, the context, and how fast the
context has been growing. The line
under the turn shows each number against its range, amber when over and blue
when under, and the strip above the composer counts calls against the range
while the turn runs, turning amber once it passes. The turn's card names its
model, fast mode, and reasoning level. Each forecast prints Claude's recent
record for turns with the same settings, so its next range can move.

### A context meter above the composer

![A thread's last exchange, then an amber meter above its composer: 510K context against a 1M window, with ticks at 300K and 550K, 22.4M tokens in the last turn, and a Compact button](screenshots/page--context-meter-in-thread.png)

Every model call reads the whole context again, so a large context makes
every turn expensive. Once a thread's context passes 300K tokens, a meter
shows above the composer, amber and then red past 550K. Click **Compact** to
have bb compact the thread. The sidebar counts these threads in amber and red.

![A thread at 223K context, under the warning, with the meter tinted amber above its composer: a grey size bar, Cache expired 2h ago, and an amber Compact button](screenshots/page--cache-expired-in-thread.png)

The meter also shows, tinted amber, once a thread of 100K tokens or more has
sat idle past its prompt cache, usually an hour for Claude Code. Its next
message would read the whole context again uncached, so that is the moment
to **Compact**. This is the same rule as bb's **Compact before resuming
expired sessions** experiment, which offers to compact as you send. With
both on, both show.

### Your session in the title bar

![bb's title bar across the full window: the window controls, back and forward, and the sidebar toggle, then Tokenomics' spark chart and rings in amber at the right edge of the sidebar, with its limits open below: the current session 28% of about 300M tokens and on pace for 95% by 5:50 PM, the weekly limit, and the past day's tokens per hour running on to the reset with hatched bars](screenshots/page--title-bar-in-window.png)

bb's title bar shows your session as a spark chart of its tokens per 15
minutes from its start to its reset, with a dot for each 15 minutes still to
come, and two rings for the percent used, the session outside and the week
inside. Between sessions, when the provider reports no session, it shows
the week's ring and the past five hours' tokens instead. It sits at the right edge of the sidebar column while the sidebar
is open. When the sidebar is too narrow for the chart, only the rings show.
While the sidebar is closed, it is hidden. It turns amber or red once either is
headed for its limit. Hover it for the limits and the past day's tokens per hour, or click it
to open the page.

### The Tokenomics page

![The Tokenomics page for the past day: 110M tokens, a red session meter on pace to run out before it resets, an hourly chart running on to the reset with hatched bars, Where turn time goes, and five threads ranked by tokens](screenshots/page--limit-runs-out.png)

Open **Tokenomics** in the sidebar. Meters for each usage limit show the
percent used of about how many tokens the limit holds, and where it lands at
the current pace, such as "On pace to run out at 3:56 PM, 1h 54m before it
resets". Switch between **Past day**, **Past 3 days**, and **Past week** to
chart tokens split into new input, cache reads, and output. **Where turn time
goes** splits turns into the model's time, tools, and waiting on you, and
names the slowest shell commands. The thread list ranks threads by tokens,
with each one's context size and a dot per turn for its length.

## For agents

`bb tokenomics` prints the same numbers, so an agent can find expensive
threads without reading their transcripts.

```sh
bb tokenomics threads [--days N] [--sort tokens|time|context] [--limit N] [--active] [--json]   # tokens, turns, context, and turn times per thread
bb tokenomics commands [--days N] [--limit N] [--json]                                         # the shell commands that took the most time
bb tokenomics forecast --calls LOW-HIGH [--wait-minutes LOW-HIGH] [--note TEXT]                # record this turn's forecast
bb tokenomics forecasts [--days N] [--json]                                                    # past forecasts against what each turn took
```

The [self-improve-bb](https://github.com/danielbachhuber/skills/tree/main/skills/self-improve-bb)
Claude Code skill uses `bb tokenomics threads` to pick which of the past
week's threads to review.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `contextWarningAt` | `300K` | Shows the context meter in amber once a thread's context passes this many tokens. Empty turns it off. |
| `forecastTurns` | on | Adds about 200 tokens to each thread's instructions asking Claude to forecast each turn. Off stops new forecasts. |
| `contextErrorAt` | `550K` | Turns the meter and the page's row red past this many tokens. Empty leaves only the warning. |

## Requirements

bb 0.43 or later, and a provider that reports token usage to bb. Usage limits
need a provider that reports them, such as Claude Code or Codex. No account or
outside service.

- Tokenomics counts tokens, not dollars.
- It counts a turn's model calls from the context bb records after each response, and keeps each forecast, about 100 bytes, with the thread's other rows.
- bb deletes a thread's older usage events, so Tokenomics keeps its own copy,
  starting when you install it.
- Claude Code subagents report no usage to bb, so Tokenomics reads their
  transcripts from disk. It counts them only for threads that ran on the
  machine bb runs on. It reads them when the parent thread records usage,
  and every 15 seconds while they are still writing, which is a directory
  listing with no request to bb.
- It reads the usage limits from bb every five minutes, one request that bb
  passes to each provider. Opening a thread's summary reads that thread's
  turn events from bb. The page, title bar, and meter read the plugin's own
  database.

## Related plugins

_As of November 4, 2026_

- **[Burn](https://getbb.app/marketplace/burn)** (`burn`): shows what each thread costs in dollars, per prompt and
  across threads, with budgets. Tokenomics counts tokens rather than dollars,
  and adds turn time, context size, and usage limits.
- **[Usage Meter](https://getbb.app/marketplace/usage-meter)** (`usage-meter`): shows Claude subscription limits as two
  rings in the sidebar footer and reads Claude Code transcripts to explain
  where they went. Tokenomics reads bb's usage events, so it covers any
  provider that reports usage to bb, and breaks usage down by thread and by
  hour.
- **[Receipts](https://getbb.app/marketplace/receipts)** (`receipts`): breaks token use and estimated cost down by
  model, project, and day. Tokenomics breaks it down by thread and by hour,
  with no cost estimates.
- **[Provider usage](https://getbb.app/marketplace/provider-usage)** (`provider-usage`), bundled with bb, **[Usage Bar](https://getbb.app/marketplace/usage-bar)**
  (`usage-bar`), and **[Usage Limits](https://getbb.app/marketplace/usage-limits)** (`usage-limits`): show each provider's
  quota windows and when they reset. **[Usage Pace](https://getbb.app/marketplace/usage-pace)** (`usage-pace`) adds
  whether your current rate lasts until each reset. Tokenomics reads the same
  limits, estimates how many tokens each holds, and draws where each is
  headed on its token chart.
- **[Auto Compact](https://getbb.app/marketplace/auto-compact)** (`auto-compact`): compacts a thread on its own once its
  context reaches a share of the window. Tokenomics warns at a token count you
  set and leaves compacting to you.
- **[Cache Watch](https://getbb.app/marketplace/cache-watch)** (`cache-watch`): shows how much
  prompt cache each turn reuses, the time left before it expires, and an
  optional keepalive that sends turns to keep it warm. Tokenomics only says
  once an idle thread's cache has expired, and offers to compact.
- **[Context Meter](https://getbb.app/marketplace/context-meter)** (`context-meter`) and **[Context Katamari](https://getbb.app/marketplace/context-katamari)**
  (`context-katamari`): show how full one thread's context is. **[Context
  Health](https://getbb.app/marketplace/context-health)** (`context-health`) shows what makes it up. Tokenomics shows each
  thread's context size beside its token use over time, across all threads.

## Develop

```sh
npm install
npx tsc --noEmit
npm test
node ../scripts/link-workspace-deps.mjs && bb plugin build . && bb plugin reload tokenomics
```
