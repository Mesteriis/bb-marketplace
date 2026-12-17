/**
 * The "top of stack" table of a macOS `sample` report: where the process's
 * threads were when they were looked at. A thread parked in a kernel wait is
 * counted apart, since most threads of an idle process sit there.
 */
export interface StackTop {
  symbol: string;
  library: string | null;
  /** Samples that found a thread here. */
  count: number;
  waiting: boolean;
}

export interface StackReport {
  process: string | null;
  pid: number | null;
  top: StackTop[];
  /** Samples over every listed row, not only the ones in `top`. */
  busySamples: number;
  waitingSamples: number;
}

const SECTION = /^Sort by top of stack/m;
const ROW = /^\s+(.+?)\s+\(in ([^)]*)\)(?:\s+\[0x[0-9a-f]+\])?\s+(\d+)\s*$/i;
const BARE_ROW = /^\s+(\S.*?)\s{2,}(\d+)\s*$/;
/** Kernel calls a thread sits in while it has nothing to do. */
const WAITS = new Set([
  "__psynch_cvwait", "__psynch_mutexwait", "kevent", "kevent64", "kevent_id", "semaphore_wait_trap",
  "semaphore_timedwait_trap", "mach_msg2_trap", "mach_msg_trap", "__workq_kernreturn", "__select",
  "poll", "__ulock_wait", "__ulock_wait2", "__semwait_signal", "__sigwait",
]);
const MAX_SYMBOL = 160;

const shorten = (symbol: string) => (symbol.length <= MAX_SYMBOL ? symbol : `${symbol.slice(0, MAX_SYMBOL)}…`);

/** The busiest `limit` rows of the report, or null when `text` is not a sample report. */
export function parseSampleReport(text: string, limit = 15): StackReport | null {
  const section = SECTION.exec(text);
  if (section === null) return null;
  const header = /^Process:\s+(.+?)\s+\[(\d+)\]\s*$/m.exec(text);
  const rows: StackTop[] = [];
  for (const line of text.slice(section.index).split("\n").slice(1)) {
    if (line.trim() === "") {
      if (rows.length > 0) break;
      continue;
    }
    const full = ROW.exec(line);
    const bare = full === null ? BARE_ROW.exec(line) : null;
    // A row in a shape this does not know is skipped; the table ends at its blank line.
    if (full === null && bare === null) continue;
    const symbol = full !== null ? full[1] : (bare as RegExpExecArray)[1];
    rows.push({
      symbol: shorten(symbol),
      library: full !== null ? full[2] : null,
      count: Number(full !== null ? full[3] : (bare as RegExpExecArray)[2]),
      waiting: WAITS.has(symbol),
    });
  }
  const sum = (waiting: boolean) => rows.filter((row) => row.waiting === waiting).reduce((total, row) => total + row.count, 0);
  return {
    process: header?.[1] ?? null,
    pid: header === undefined || header === null ? null : Number(header[2]),
    top: rows.slice(0, limit),
    busySamples: sum(false),
    waitingSamples: sum(true),
  };
}
