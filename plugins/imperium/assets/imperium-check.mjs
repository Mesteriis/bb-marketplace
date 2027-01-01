import { stripVTControlCharacters } from "node:util";

const MAX_ERROR = 4000;
const MAX_RENDER = 16_000;
const MAX_EXTRA = 1000;
const EXTRA_HEADING = "Ещё в выводе:";
const EXTRA_BREAK = "\n[Часть вывода пропущена]\n";
const INCOMPLETE = "разбор неполный";
const FAILED_TOTAL = "Всего упавших";
const OUTPUT_GAP = /^\[Пропущено байт вывода: (\d+); строк всего: (\d+)\]$/m;

function clean(text) {
  return stripVTControlCharacters(text).replace(/\r\n?/g, "\n");
}

function oneLine(text) {
  return clean(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/gu, " ").trim();
}

function last(text, pattern) {
  let latest;
  for (const match of text.matchAll(pattern)) latest = match;
  return latest;
}
const tests = (passed = 0, failed = 0, skipped = 0) => ({ passed, failed, skipped });
const problems = (failed, warnings = null) => ({ passed: null, failed, skipped: null, warnings });
const result = (tool, unit, at, counts, entries = []) => ({ tool, unit, at, warnings: null, ...counts, entries });
const countKeys = ["passed", "failed", "skipped", "warnings"];

function sumCounts(rows) {
  const total = {};
  for (const row of rows) {
    for (const key of countKeys) {
      if (row[key] != null) total[key] = (total[key] ?? 0) + row[key];
    }
  }
  return total;
}

function blocks(text, pattern, name, stop = /$^/, heading = true) {
  const starts = [...text.matchAll(pattern)];
  return starts.map((match, index) => {
    const section = text.slice(match.index, starts[index + 1]?.index);
    const end = section.slice(match[0].length).search(stop);
    const body = end < 0 ? section : section.slice(0, end + match[0].length);
    return { at: match.index, name: name(match), text: (heading ? body : body.slice(match[0].length).replace(/^\n+/, "")).trimEnd() };
  });
}

function testCounts(line) {
  const count = word => Number(new RegExp(`\\b(\\d+) ${word}\\b`).exec(line)?.[1] ?? 0);
  return { ...tests(count("passed") + count("xpassed"), count("failed") + count("errors?"),
    count("skipped") + count("pending") + count("todo") + count("xfailed")),
    warnings: count("warnings?") || null };
}

function nearbySummary(text, footer, pattern) {
  const end = footer.index + footer[0].length;
  return pattern.exec(text.slice(end, end + 1024));
}

function vitest(text) {
  if (!/^[ \t]*Test Files[ \t]+(?:\d|no tests)|^ RUN[ \t]+v\d/m.test(text)) return;
  const footers = [...text.matchAll(/^ +Test Files[ \t]+[^\n]+$/gm)];
  const counts = footers.flatMap(footer => {
    const summary = nearbySummary(text, footer, /^\n +Tests[ \t]+((?:\d+ (?:failed|passed|skipped|todo)(?: \| )?)+(?: \(\d+\))?|no tests)[ \t]*(?=\n|$)/);
    return summary ? [testCounts(summary[1])] : [];
  });
  const entries = blocks(text, /^[ \t]+FAIL[ \t]{2,}([^\n]+)$/gm, m => m[1],
    /^(?:⎯{2,}|[ \t]+Test Files[ \t]| RUN[ \t]+v\d)/m, false);
  const unhandled = blocks(text, /^⎯+ (Unhandled Error|Uncaught Exception|Unhandled Rejection) ⎯+$/gm, m => m[1],
    /^(?:⎯{2,}|[ \t]+Test Files[ \t])/m);
  if (!footers.length && !entries.length && !unhandled.length) return;
  return result("vitest", "tests", footers.at(-1)?.index ?? 0, sumCounts(counts), [...entries, ...unhandled]);
}

function jest(text) {
  const suites = [...text.matchAll(/^Test Suites:[ \t]+.*\b\d+ total[ \t]*$/gm)];
  if (!suites.length) return;
  const counts = suites.flatMap(footer => {
    const summary = nearbySummary(text, footer, /^\nTests:[ \t]+([^\n]+)/);
    return summary ? [testCounts(summary[1])] : [];
  });
  const entries = blocks(text, /^  ●[ \t]+([^\n]+)$/gm, m => m[1], /^(?:Test Suites:|PASS |FAIL )/m, false);
  return result("jest", "tests", suites.at(-1).index, sumCounts(counts), entries);
}

function pytest(text) {
  const summaries = [...text.matchAll(/^(?:=+[ \t]+)?(no tests ran|(?:\d+ (?:passed|failed|skipped|errors?|warnings?|xfailed|xpassed)(?:, )?)+) in \d+(?:\.\d+)?s(?:[ \t]+=+)?[ \t]*$/gm)];
  if (!summaries.length) return;
  const names = [...text.matchAll(/^(?:FAILED|ERROR) ([^\n]+?)(?: - [^\n]*)?$/gm)];
  const entries = blocks(text, /^_{4,}[ \t]+(\S(?:[^\n]*\S)?)[ \t]+_{4,}[ \t]*$/gm, m => m[1],
    /^(?:=+[ \t]+|(?:FAILED|ERROR) \S|\d+ (?:passed|failed|errors?))/m);
  const labeled = entries.map((entry, i) => ({ ...entry, name: names[i]?.[1] ?? entry.name }));
  return result("pytest", "tests", summaries.at(-1).index, sumCounts(summaries.map(row => testCounts(row[1]))), labeled);
}

function rust(text) {
  const rows = [...text.matchAll(/^test result: (?:ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored;.*$/gm)];
  const compile = blocks(text, /^error\[(E\d+)\]:[^\n]*$/gm, m => m[1], /^(?:error:|warning:|For more information)/m);
  const hasCargo = /^[ \t]*(?:Compiling .* \(|Finished `test` profile|Running (?:unittests|tests\/)|Doc-tests )/m.test(text);
  if (!rows.length && !(hasCargo && compile.length)) return;
  const total = rows.reduce((acc, row) => tests(acc.passed + +row[1], acc.failed + +row[2], acc.skipped + +row[3]), tests());
  const runtime = blocks(text, /^---- (.+?) (?:stdout|stderr) ----$/gm, m => m[1], /^(?:failures:|test result:)/m);
  return result("cargo test", "tests", rows.at(-1)?.index ?? last(text, /^error:/gm)?.index ?? 0, total, [...runtime, ...compile]);
}

function nodeTest(text) {
  const pattern = /^(#|ℹ) tests \d+\n\1 suites \d+\n\1 pass (\d+)\n\1 fail (\d+)\n\1 cancelled (\d+)\n\1 skipped (\d+)\n\1 todo (\d+)/gm;
  const summaries = [...text.matchAll(pattern)];
  if (!summaries.length) return;
  const tap = blocks(text, /^[ \t]*not ok \d+ - ([^\n]+)$/gm, m => m[1], /^[ \t]*\.\.\.[ \t]*$/m)
    .filter(entry => !/failureType: 'subtestsFailed'/.test(entry.text));
  const spec = blocks(text, /^test at [^\n]+\n✖ (.+?)(?: \([^\n]*ms\))?$/gm, m => m[1], /^ℹ /m, false);
  const counts = summaries.map(row => tests(+row[2], +row[3] + +row[4], +row[5] + +row[6]));
  return result("node --test", "tests", summaries.at(-1).index, sumCounts(counts), [...tap, ...spec]);
}

function playwright(text, command) {
  const start = /^Running \d+ tests? using \d+ workers?[ \t]*$/m.exec(text);
  const direct = /\bplaywright\s+test\b/.test(command);
  if (!start && !direct) return;
  const output = start ? text.slice(start.index) : text;
  const rows = [...output.matchAll(/^ {2}(\d+ (?:failed|passed|skipped|flaky|did not run))(?: \([^\n]+\))?[ \t]*$/gm)];
  const counts = rows.map(row => testCounts(row[1]));
  const entries = blocks(output, /^ {2}\d+\) (.+?) [─]{3,}[ \t]*$/gm, m => m[1], /^ {2}\d+ (?:failed|passed|skipped|flaky|did not run)\b/m);
  if (!rows.length && direct) entries.push(...blocks(output, /^Error: .+$/gm, m => m[0]));
  if (!rows.length && !entries.length) return;
  for (const row of rows) {
    const amount = Number.parseInt(row[1], 10);
    if (row[1].endsWith("flaky")) counts.push(tests(amount));
    if (row[1].endsWith("did not run")) counts.push(tests(0, 0, amount));
  }
  return result("playwright", "tests", (start?.index ?? 0) + (rows.at(-1)?.index ?? 0), sumCounts(counts.length ? counts : [tests()]), entries);
}

function hookRow(match) {
  const before = match[1];
  if (!before.endsWith("....")) return [];
  let end = before.length - 4;
  while (end > 0 && before[end - 1] === ".") end--;
  return end > 0 ? [{ name: before.slice(0, end), status: match[2].toLowerCase(), at: match.index }] : [];
}

function preCommit(text) {
  const candidates = text.matchAll(/^([^\n]*?)(?:\(no files to check\))?(Passed|Failed|Skipped)[ \t]*$/gm);
  const rows = [...candidates].flatMap(hookRow);
  if (!rows.length) return;
  const entries = rows.flatMap((row, i) => row.status === "failed"
    ? [{ name: row.name, text: text.slice(row.at, rows[i + 1]?.at).trimEnd() }] : []);
  return result("pre-commit", "checks", rows.at(-1).at, tally(rows.map(row => row.status)), entries);
}

function tally(actions) {
  const total = tests();
  for (const action of actions) {
    if (action === "pass" || action === "passed") total.passed++;
    if (action === "fail" || action === "failed") total.failed++;
    if (action === "skip" || action === "skipped") total.skipped++;
  }
  return total;
}

function goPackageRows(text) {
  return [...text.matchAll(/^(ok|FAIL|\?)[ \t]+(\S+)[ \t]+(?:[\d.]+s(?:[ \t].*)?|\((?:cached)\)|\[(?:build failed|setup failed|no test files)\])[ \t]*$/gm)]
    .map(row => ({ package: row[2], action: ({ ok: "pass", FAIL: "fail", "?": "skip" })[row[1]], index: row.index, end: row.index + row[0].length }));
}

function goTestEntries(text, pkg, rows) {
  const runs = blocks(text, /^=== RUN[ \t]+([^\n]+)$/gm, m => m[1]);
  const byName = new Map(runs.map(run => [run.name, run.text]));
  return rows.filter(row => row[1] === "FAIL").map(row => ({ name: `${pkg} > ${row[2]}`, text: byName.get(row[2]) ?? row[0].trimEnd() }));
}

const goTestRows = text => [...text.matchAll(/^[ \t]*--- (PASS|FAIL|SKIP): (.+?) \([\d.]+s\)[ \t]*$/gm)];

function goExcerpt({ name, text }) {
  if (text.length <= MAX_ERROR) return { name, text };
  const panic = text.search(/^panic:/m);
  const start = panic < 0 ? text.length - MAX_ERROR : Math.min(panic, text.length - MAX_ERROR);
  return { name, text: text.slice(start, start + MAX_ERROR) };
}

function goSegment(text, row, verbose) {
  const rows = verbose ? goTestRows(text) : [];
  const entries = goTestEntries(text, row.package, rows);
  if (row.action === "fail" && (!entries.length || (/^panic:/m.test(text) && !entries.some(entry => /^panic:/m.test(entry.text))))) {
    entries.push({ name: row.package, text: text.trim() });
  }
  return { actions: verbose ? rows.map(item => item[1].toLowerCase()) : [row.action], entries: entries.map(goExcerpt) };
}

function goText(text, command) {
  const packages = goPackageRows(text);
  if (!packages.length) return;
  const verbose = /^=== RUN[ \t]/m.test(text) || command.split(/[\n;&|]/).some(part => {
    const start = /\bgo[ \t]+test\b/.exec(part);
    return start && /[ \t]-(?:v|test\.v)(?:[ \t=]|$)/.test(part.slice(start.index + start[0].length));
  });
  let from = 0;
  const segments = packages.map(row => {
    const body = text.slice(from, row.end);
    const segment = goSegment(body, row, verbose);
    from = row.end;
    return segment;
  });
  return result("go test", verbose ? "tests" : "packages", packages.at(-1).index,
    tally(segments.flatMap(segment => segment.actions)), segments.flatMap(segment => segment.entries));
}

function goEvent(line) {
  if (!/^\{.*"Action":"/.test(line)) return;
  try { return JSON.parse(line); } catch { return undefined; }
}

function collectGoEvent(packages, actions, event) {
  const name = event.Package ?? event.ImportPath;
  if (typeof name !== "string") return;
  const part = packages.get(name) ?? { text: [], action: null, failedBuild: null };
  if (typeof event.Output === "string") part.text.push(event.Output);
  if (typeof event.FailedBuild === "string") part.failedBuild = event.FailedBuild;
  if (event.Test && /^(?:pass|fail|skip)$/.test(event.Action)) actions.push(event.Action);
  if (!event.Test && (event.Action === "fail" || event.Action === "build-fail")) part.action = "fail";
  packages.set(name, part);
}

function goJSON(text) {
  if (!/^\{.*"Action":"(?:start|run|build-output|build-fail)"/m.test(text)) return;
  const packages = new Map();
  const actions = [];
  let at = 0, end = 0;
  for (const line of text.split("\n")) {
    const event = goEvent(line);
    if (event) {
      end = at;
      collectGoEvent(packages, actions, event);
    }
    at += line.length + 1;
  }
  if (!packages.size) return;
  const entries = [...packages].flatMap(([name, part]) => {
    if (packages.get(part.failedBuild)?.text.length) return [];
    return goSegment(part.text.join(""), { package: name, action: part.action }, true).entries;
  });
  return result("go test", "tests", end, tally(actions), entries);
}

const directTool = (command, name) =>
  new RegExp(`^(?:(?:npx|npm exec|pnpm exec|uv run|yarn) +)?(?:[^\\s]+/)?${name}(?:[ \\t]|$)`).test(command.trim());

function tscCount(entries, summaries) {
  let end = 0, count = 0;
  for (const summary of summaries) {
    const start = end;
    while (entries[end]?.at < summary.index) end++;
    count += Math.max(end - start, Number(summary[1]));
  }
  return count + entries.length - end;
}

function tsc(text, command, ended) {
  const marker = /^(?:[^\n]+(?:\(\d+,\d+\)|:\d+:\d+)(?:[ \t]+|[ \t]*[-:][ \t]*))?error (TS\d+):[^\n]*$/gm;
  const entries = blocks(text, marker, m => m[1], /^(?:Found \d+ errors?|[ \t]*Test Files|> )/m);
  const direct = directTool(command, "tsc");
  const byFile = /^Found (\d+) errors? in (?:\d+ files?\.[ \t]*$|the same file, starting at: \S|[^\n]+:\d+[ \t]*$)/gm;
  const summaries = [...text.matchAll(byFile)];
  if (direct && !/[;&|\n]/.test(command)) summaries.push(...text.matchAll(/^Found (\d+) errors?\.?[ \t]*$/gm));
  if (!summaries.length && !entries.length && !direct) return;
  summaries.sort((a, b) => a.index - b.index);
  const count = entries.length || summaries.length ? tscCount(entries, summaries) : ended.exitCode === 0 ? 0 : null;
  const at = Math.max(summaries.at(-1)?.index ?? -1, entries.at(-1)?.at ?? -1);
  return result("tsc", "problems", at, problems(count), entries);
}

function eslint(text, command, ended) {
  const summaries = [...text.matchAll(/^[✖×] \d+ problems? \((\d+) errors?, (\d+) warnings?\)[ \t]*$/gm)];
  const summary = summaries.at(-1);
  if (!summary) return directTool(command, "eslint") ? result("eslint", "problems", -1, problems(ended.exitCode === 0 ? 0 : null)) : undefined;
  let path = "";
  const entries = [];
  for (const line of text.slice(0, summary.index).split("\n")) {
    if (/^\S.*\.[a-z\d]+$/i.test(line)) path = line;
    const error = /^[ \t]+(\d+:\d+)[ \t]+error\b/.exec(line);
    if (error) entries.push({ name: path ? `${path}:${error[1]}` : error[1], text: line });
  }
  return result("eslint", "problems", summary.index, sumCounts(summaries.map(row => problems(+row[1], +row[2]))), entries);
}

function ruff(text, command) {
  const summaries = [...text.matchAll(/^Found (\d+) errors?\.[ \t]*$|^All checks passed![ \t]*$/gm)];
  const summary = summaries.at(-1);
  if (!summary) return directTool(command, "ruff") ? result("ruff", "problems", -1, problems(null)) : undefined;
  const entries = blocks(text, /^([A-Z]+\d+)[ \t]+[^\n]+$/gm, m => m[1], /^Found \d+ errors?\./m);
  return result("ruff", "problems", summary.index, sumCounts(summaries.map(row => problems(Number(row[1] ?? 0)))), entries);
}

function mypy(text) {
  const summaries = [...text.matchAll(/^Found (\d+) errors? in \d+ files? \(checked \d+ source files?\)|^Success: no issues found in \d+ source files?/gm)];
  const summary = summaries.at(-1);
  if (!summary) return;
  const entries = blocks(text, /^(\S+?:\d+(?::\d+)?): error:[^\n]*$/gm, m => m[1], /^(?:Found \d+ errors?|Success:)/m);
  return result("mypy", "problems", summary.index, sumCounts(summaries.map(row => problems(Number(row[1] ?? 0)))), entries);
}

function goLints(text, command, ended) {
  const summaries = [...text.matchAll(/^(\d+) issues?[:.][ \t]*$/gm)];
  const summary = summaries.at(-1);
  const isGolang = directTool(command, "golangci-lint");
  if (summary || isGolang) {
    const entries = blocks(text, /^(\S+\.go:\d+:\d+): .+ \([a-z][a-z\d_]*\)[ \t]*$/gm, m => m[1], /^\d+ issues?[:.]/m);
    const count = summary ? summaries.reduce((total, row) => total + +row[1], 0) : entries.length || (ended.exitCode === 0 ? 0 : null);
    return result("golangci-lint", "problems", summary?.index ?? -1, problems(count), entries);
  }
  const entries = blocks(text, /^(\S+\.go:\d+:\d+): .+ \([A-Z]+\d{4}\)[ \t]*$/gm, m => m[1], /^\s*$/m);
  if (!entries.length && !directTool(command, "staticcheck")) return;
  return result("staticcheck", "problems", entries.length ? text.lastIndexOf(entries.at(-1).text) : -1,
    problems(entries.length || (ended.exitCode === 0 ? 0 : null)), entries);
}

const parsers = [vitest, jest, pytest, rust, nodeTest, playwright, preCommit, tsc, eslint, ruff, mypy, goLints];

function matchesOf(text, command, ended) {
  return [...parsers, goJSON, goText].map(parse => parse(text, command, ended)).filter(Boolean).sort((a, b) => a.at - b.at);
}

function countLines(text) {
  if (!text.length) return 0;
  let count = Number(!text.endsWith("\n"));
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) count++;
  return count;
}

// Двоеточие запуска — часть метки задачи, а не диагностика или номер строки.
const STREAM_PREFIX = /^([\w@/.-]{1,80}:[a-zA-Z_][\w:-]{0,79}:|\[[\w.-]{1,80}\]|[a-zA-Z_][\w.-]{0,79} \|)[ \t]/m;

function streamsOf(text) {
  if (!STREAM_PREFIX.test(text)) return [{ text, prefix: "", lines: null }];
  const streams = new Map();
  let at = 0;
  for (const raw of text.split("\n")) {
    const tag = STREAM_PREFIX.exec(raw);
    const prefix = tag?.[1] ?? "";
    if (!streams.has(prefix)) streams.set(prefix, []);
    streams.get(prefix).push({ at, body: raw.slice(tag?.[0].length ?? 0) });
    at += raw.length + 1;
  }
  return [...streams].map(([prefix, lines]) => ({ prefix, lines, text: lines.map(line => line.body).join("\n") }));
}

function sourceOffset(stream, offset) {
  if (!stream.lines || offset < 0) return offset;
  let local = 0;
  for (const { at, body } of stream.lines) {
    if (offset <= local + body.length) return at + offset - local;
    local += body.length + 1;
  }
  return -1;
}

function parseStreams(text, command, ended) {
  return streamsOf(text).map(stream => ({
    ...stream, results: matchesOf(stream.text, stream.prefix ? "" : command, ended)
      .map(match => ({ ...match, sourceAt: sourceOffset(stream, match.at) })),
  }));
}

const FOOTERS = new Map([
  ["vitest", /^(?:Tests[ \t]+(?:\d+ (?:failed|passed|skipped|todo)|no tests)|Start at[ \t]+\d{2}:\d{2}:\d{2}|Duration[ \t]+\d|Isolate[ \t]+\d+ workers? spawned|at least ~\d.*faster with isolate:)/],
  ["jest", /^(?:(?:Tests|Snapshots|Time):[ \t]|Ran all test suites\b)/],
  ["node --test", /^(?:#|ℹ) (?:suites|pass|fail|cancelled|skipped|todo|duration_ms) \d/],
  ["cargo test", /^error: test failed, to rerun pass /],
  ["go test", /^FAIL$/],
  ["eslint", /^\d+ errors? and \d+ warnings? potentially fixable /],
  ["ruff", /^\[\*\] \d+ fixable with /],
  ["golangci-lint", /^\* [\w-]+: \d+$/],
  ["playwright", /^\S+:\d+:\d+ › /],
]);

function extraStart(text, recognized) {
  if (!recognized || recognized.at < 0) return 0;
  const followingLine = text.indexOf("\n", recognized.at);
  if (followingLine < 0) return text.length;
  const lastEntry = recognized.entries.at(-1)?.text;
  const position = lastEntry ? text.lastIndexOf(lastEntry) : -1;
  const afterEntry = position < 0 ? 0 : position + lastEntry.length;
  return Math.max(followingLine + 1, afterEntry);
}

const NPM_FOOTER = /^npm (?:error|ERR!)(?:$|[ \t]+(?:code\b|path\b|command(?: failed$| (?:\S*[\\/])?(?:sh|bash|cmd|powershell)(?:\.exe)?(?:[ \t]|$))|A complete log\b))/i;

function isExtraLine(line, footer) {
  const clean = line.trim();
  return !NPM_FOOTER.test(clean) && !footer?.test(clean);
}

function excerpt(text) {
  const trimmed = text.trim();
  if (trimmed.length <= 2 * MAX_EXTRA) return trimmed;
  return trimmed.slice(0, MAX_EXTRA) + EXTRA_BREAK + trimmed.slice(-MAX_EXTRA);
}

function streamRemainder(stream, lastAt) {
  const recognized = stream.results.at(-1);
  const from = extraStart(stream.text, recognized);
  const footer = FOOTERS.get(recognized?.tool);
  if (!stream.lines) return stream.text.slice(from).split("\n").filter(line => isExtraLine(line, footer));
  let local = 0;
  return stream.lines.flatMap(({ at, body }) => {
    const end = local + body.length;
    const text = body.slice(Math.max(0, from - local));
    local = end + 1;
    const included = end >= from && (recognized?.at >= 0 || at > lastAt);
    return included && isExtraLine(text, footer) ? [{ at, text: text && stream.prefix ? `${stream.prefix} ${text}` : text }] : [];
  });
}

function extraOutput(streams, lastResult, ended) {
  if (!lastResult || lastResult.sourceAt < 0 || (ended.exitCode === 0 && !ended.timedOut)) return "";
  if (!streams[0].lines) return excerpt(streamRemainder(streams[0], lastResult.sourceAt).join("\n"));
  const remainder = streams.flatMap(stream => streamRemainder(stream, lastResult.sourceAt)).sort((a, b) => a.at - b.at);
  return excerpt(remainder.map(line => line.text).join("\n"));
}

// Разбор для окна допускает неполные журналы. Для исключения при возврате годятся лишь два полных формата.
const INTERRUPTED_TESTS = /(?:\bpanic:|\bfatal error:|\btimed out\b|\btimeout exceeded\b|\bSyntaxError\b|\bParse failure\b|\bTransform failed\b|\b(?:build|setup) failed\b)/i;
const TEST_FILE = /^(?:[\w@.-]+\/)*[\w.-]+\.(?:test|spec)\.[cm]?[jt]sx?$/u;

function vitestNames(text, match) {
  const starts = [...text.matchAll(/^ RUN[ \t]+v[\d.]+(?: .*)?$/gm)];
  const footers = [...text.matchAll(/^ +Test Files[ \t]+[^\n]+$/gm)];
  const groups = [...text.matchAll(/^⎯+ Failed Tests (\d+) ⎯+$/gm)];
  if (starts.length !== 1 || footers.length !== 1 || groups.length !== 1 ||
    /Failed Suites|^ +Errors[ \t]+|Unhandled (?:Error|Rejection)|Uncaught Exception/m.test(text)) return [];
  const [start] = starts, [footer] = footers, [group] = groups;
  const before = text.slice(0, start.index).trim();
  if (before && !/^> [\w@./-]+@[\w.+-]+ [\w:-]+\n> vitest(?: run)?(?: [\w./=-]+)*$/u.test(before)) return [];
  if (group.index <= start.index || footer.index <= group.index || Number(group[1]) !== match.failed ||
    match.failed !== match.entries.length || !text.slice(footer.index).includes("\n   Duration")) return [];
  // Vitest одинаково печатает вложенные describe("A") / it("B") и отдельный it("A > B") в одном файле.
  const names = match.entries.map(entry => entry.name.trim());
  return match.entries.every((entry, index) => {
    const [file, ...parts] = names[index].split(" > ");
    return entry.at > group.index && entry.at < footer.index && TEST_FILE.test(file) &&
      !file.split("/").includes("..") && parts.length > 0 && parts.every(part => part.trim());
  }) ? names : [];
}

function goJSONNames(text) {
  // У Go есть граница пакета. Несколько пакетов неотличимы от нескольких склеенных запусков.
  let started;
  let outcome;
  const tests = new Map();
  for (const line of text.trim().split("\n")) {
    const event = goEvent(line);
    if (!event || !/^[\w./~+-]+$/u.test(event.Package ?? "") || event.FailedBuild ||
      (typeof event.Output === "string" && INTERRUPTED_TESTS.test(event.Output))) return [];
    const { Package: name, Test: test, Action: action } = event;
    if (action === "start" && !test) {
      if (started !== undefined || name === "command-line-arguments") return [];
      started = name;
      continue;
    }
    if (started !== name || outcome !== undefined) return [];
    if (!test) {
      if (action === "output") {
        const summary = /^FAIL\t([^\t\n]+)\t\d+(?:\.\d+)?s\n$/u.exec(event.Output ?? "");
        if (event.Output !== "FAIL\n" && summary?.[1] !== name) return [];
        continue;
      }
      if (!["pass", "fail", "skip"].includes(action)) return [];
      outcome = action;
    } else {
      if (typeof test !== "string" || !/^(?:Test|Example|Fuzz)[^\s>]+$/u.test(test)) return [];
      const before = tests.get(test);
      if (action === "run" && before === undefined) tests.set(test, "run");
      else if (before === "run" && ["pass", "fail", "skip"].includes(action)) tests.set(test, action);
      else if (before !== "run" || !["output", "pause", "cont"].includes(action)) return [];
    }
  }
  if (outcome !== "fail" || [...tests.values()].includes("run")) return [];
  const failed = [...tests].flatMap(([test, action]) => action === "fail" ? [test] : []);
  // Событие fail родителя могло быть только следствием падения потомка.
  if (failed.some(test => failed.some(child => child.startsWith(test + "/")))) return [];
  return failed.map(test => `${started} > ${test}`);
}

function fullTestNames(text, streams, found, gap, extra, ended) {
  if (gap || extra || !text.endsWith("\n") || ended.timedOut || ended.exitCode == null || ended.exitCode === 0 ||
    streams.length !== 1 || streams[0].prefix || found.length !== 1 || INTERRUPTED_TESTS.test(text)) return [];
  const match = found[0];
  const names = match.tool === "vitest" ? vitestNames(text, match)
    : match.tool === "go test" && text.trimStart().startsWith("{") ? goJSONNames(text) : [];
  return names.length > 210 || names.some(name => name.length >= 300 || !name) || new Set(names).size !== names.length ? [] : names;
}

function failureName(name) {
  const cleanName = oneLine(name).slice(0, 300);
  return [EXTRA_HEADING, INCOMPLETE, FAILED_TOTAL].includes(cleanName) ? `«${cleanName}»` : cleanName;
}

function entriesOf(streams) {
  return streams.flatMap(({ prefix, results }) => results.flatMap(({ entries }) => entries.map(entry =>
    prefix ? { ...entry, name: `${prefix} ${entry.name}` } : entry)));
}

function failureCount(found) {
  return found.reduce((sum, match) => sum + (match.failed > 0 ? match.failed : match.entries.length), 0);
}

function noticesOf(gap, extra, failed, total, ended) {
  const notices = [];
  if (ended.exitCode === 0 && total > (failed ?? 0)) notices.push({ name: FAILED_TOTAL, text: String(total) });
  if (gap) {
    const mb = Math.max(0.1, Math.round(Number(gap[1]) / 104857.6) / 10);
    notices.push({ name: INCOMPLETE, text: `пропущено ${String(mb).replace(".", ",")} МБ` });
  }
  if (extra) notices.push({ name: EXTRA_HEADING, text: extra });
  return notices;
}

export function digestOf(command, ended, output) {
  const cleaned = clean(output);
  const gap = OUTPUT_GAP.exec(cleaned);
  const text = gap ? cleaned.replace(OUTPUT_GAP, "") : cleaned;
  const streams = parseStreams(text, command, ended);
  const found = streams.flatMap(stream => stream.results).sort((a, b) => a.sourceAt - b.sourceAt);
  const lastResult = found.at(-1);
  const counts = sumCounts(found.filter(match => match.unit === lastResult?.unit));
  const entries = entriesOf(streams);
  const extra = extraOutput(streams, lastResult, ended);
  const notices = noticesOf(gap, extra, counts.failed, failureCount(found), ended);
  const testFailures = fullTestNames(text, streams, found, gap, extra, ended);
  const limit = 10 - notices.length;
  const failures = entries.slice(0, limit).map(({ name, text }) => ({ name: failureName(name), text: text.slice(0, MAX_ERROR) }));
  return { tool: lastResult?.tool ?? null, unit: lastResult?.unit ?? null, passed: null, failed: null, skipped: null, warnings: null,
    ...counts, ...(testFailures.length ? { testFailures, comparisonVersion: 2 } : {}), lines: gap ? Number(gap[2]) : countLines(text),
    failures: [...failures, ...notices], more: entries.slice(limit, limit + 200).map(({ name }) => failureName(name)),
    hidden: Math.max(0, entries.length - limit - 200),
  };
}

function duration(ms) {
  const seconds = Math.max(0, Math.round(ms / 100) / 10);
  if (seconds < 60) return `${String(seconds).replace(".", ",")} с`;
  return `${Math.floor(seconds / 60)} мин ${Math.floor(seconds % 60)} с`;
}

function outputLines(count) {
  const last = count % 10, tens = count % 100;
  const word = tens >= 11 && tens <= 14 ? "строк" : last === 1 ? "строка" : last >= 2 && last <= 4 ? "строки" : "строк";
  return `${count} ${word} вывода`;
}

function exitLabel({ exitCode, timedOut }) {
  if (timedOut) return "истёк срок проверки";
  return exitCode === null ? "прервана" : `код ${exitCode}`;
}

const noTests = ({ unit, passed, failed }) => unit === "tests" && passed === 0 && failed === 0;
const passedLabel = new Map([["packages", "пакетов прошло"], ["checks", "проверок прошло"]]);

function summaryOf(ended, digest, ok) {
  if (!digest.tool) return `${exitLabel(ended)}, ${outputLines(digest.lines)}`;
  const { passed, failed, skipped, warnings, failures } = digest;
  const parts = !ok || failed > 0 || failures.length ? [exitLabel(ended)] : [];
  if (noTests(digest)) parts.push("тестов не запущено");
  else if (passed !== null) parts.push(`${passedLabel.get(digest.unit) ?? "прошло"} ${passed}`);
  if (failed > 0) parts.push(`${digest.unit === "problems" ? "ошибок" : "не прошло"} ${failed}`);
  if (skipped > 0) parts.push(`пропущено ${skipped}`);
  if (warnings > 0) parts.push(`предупреждений ${warnings}`);
  if (!parts.length) parts.push(failed === 0 ? "ошибок нет" : exitLabel(ended));
  return parts.join(", ");
}

const label = (name) => oneLine(name).replace(/[<>]/g, (char, at, text) =>
  char === ">" && text[at - 1] === " " && text[at + 1] === " " ? char : char === "<" ? "‹" : "›")
  .replace(/[\`\[\]*_]/g, "\\$&");

function failureLines(digest, reserve) {
  const lines = [];
  const names = [];
  const extra = digest.failures.find(item => item.name === EXTRA_HEADING);
  const appendix = extra ? `${EXTRA_HEADING}\n${excerpt(extra.text)}` : "";
  const incomplete = digest.failures.find(item => item.name === INCOMPLETE);
  const notice = incomplete ? `${INCOMPLETE}, ${incomplete.text}` : "";
  let room = reserve - appendix.length - notice.length - Number(!!appendix) - Number(!!notice), reduced = 0;
  for (const { name, text } of digest.failures) {
    if ([EXTRA_HEADING, INCOMPLETE, FAILED_TOTAL].includes(name)) continue;
    const body = `  ${label(name)}\n${text.slice(0, MAX_ERROR)}`;
    if (body.length + 1 > room) {
      names.push(name);
      reduced++;
      continue;
    }
    lines.push(body);
    room -= body.length + 1;
    if (text.length >= MAX_ERROR) reduced++;
  }
  let hidden = digest.hidden;
  for (const name of [...names, ...digest.more]) {
    const line = `  ${label(name)}`;
    if (line.length + 1 > room) hidden++;
    else { lines.push(line); room -= line.length + 1; }
  }
  if (reduced) lines.push(`Сокращено описаний ошибок: ${reduced}`);
  if (hidden) lines.push(`Не показано имён: ${hidden}`);
  if (notice) lines.push(notice);
  if (appendix) lines.push(appendix);
  return lines;
}

function commandLabel(command) {
  const signs = [...oneLine(command)];
  return signs.length > 160 ? signs.slice(0, 159).join("") + "…" : signs.join("");
}

export function renderDigest(command, ended, digest, tail, logPath) {
  const ok = ended.exitCode === 0 && !ended.timedOut;
  const failed = Number(digest.failures.find(item => item.name === FAILED_TOTAL)?.text ?? digest.failed ?? 0);
  const mark = ok ? (failed > 0 ? `⚠ код 0, но в выводе есть упавшие: ${failed} —` : "✓") : "✗";
  const title = `${mark} ${commandLabel(command)} — ${summaryOf(ended, digest, ok)} (${duration(ended.durationMs)})`;
  const diagnostic = digest.failures.length || digest.more.length || digest.hidden;
  if (ok && !diagnostic && !digest.failed) return title;
  const log = logPath ? `Полный вывод: ${oneLine(logPath).slice(0, 1000)}` : "";
  const knownEmpty = digest.tool === "pytest" && ended.exitCode === 5 && noTests(digest);
  const text = diagnostic ? failureLines(digest, MAX_RENDER - title.length - log.length - 150) : knownEmpty ? [] : fallbackLines(tail);
  return [title, ...text, log].filter(Boolean).join("\n");
}

function fallbackLines(tail) {
  const output = clean(tail).trimEnd();
  const omitted = Math.max(0, output.length - MAX_ERROR);
  return [output.slice(-MAX_ERROR), ...(omitted ? [`Опущено знаков вывода: ${omitted}`] : [])];
}

function ring(size) {
  const data = new Uint8Array(size);
  let end = 0, used = 0;
  return {
    push(input) {
      if (size === 0 || !input.length) return;
      const chunk = input.subarray(Math.max(0, input.length - size));
      const straight = Math.min(chunk.length, size - end);
      data.set(chunk.subarray(0, straight), end);
      data.set(chunk.subarray(straight));
      end = (end + chunk.length) % size;
      used = Math.min(size, used + chunk.length);
    },
    ordered() {
      if (used < size || end === 0) return [data.subarray(0, used)];
      return [data.subarray(end), data.subarray(0, end)];
    },
  };
}

function decode(parts, complete = true) {
  const decoder = new TextDecoder();
  return parts.map(part => decoder.decode(part, { stream: true })).join("") + (complete ? decoder.decode() : "");
}

function fromCodePoint(parts) {
  for (const [index, bytes] of parts.entries()) {
    const start = bytes.findIndex(byte => (byte & 0xc0) !== 0x80);
    if (start >= 0) return [bytes.subarray(start), ...parts.slice(index + 1)];
  }
  return [];
}

/** Проверки разных карточек идут рядом. По процессу на ядро каждая — и тесты интерфейса не укладываются в свои сроки. */
export const testWorkers = (cores) => String(Math.max(2, Math.floor(cores / 4)));

export function createOutputKeeper(limitBytes = 16 * 1024 * 1024) {
  const limit = Math.max(0, Math.floor(limitBytes));
  const beginning = new Uint8Array(Math.ceil(limit / 2));
  const ending = ring(limit - beginning.length);
  let head = 0, total = 0;
  let breaks = 0, previous = -1;
  const dropped = () => Math.max(0, total - limit);
  return {
    push(chunk) {
      for (const byte of chunk) {
        if (byte === 13 || (byte === 10 && previous !== 13)) breaks++;
        previous = byte;
      }
      const take = Math.min(chunk.length, beginning.length - head);
      beginning.set(chunk.subarray(0, take), head);
      head += take;
      total += chunk.length;
      ending.push(chunk.subarray(take));
    },
    text() {
      const intro = beginning.subarray(0, head);
      const outro = ending.ordered();
      const lines = breaks + Number(total > 0 && previous !== 10 && previous !== 13);
      return dropped() ? `${decode([intro], false)}\n[Пропущено байт вывода: ${dropped()}; строк всего: ${lines}]\n${decode(fromCodePoint(outro))}` : decode([intro, ...outro]);
    },
    dropped,
  };
}

// Запуск отделён от разбора: импорт файла для послесдаточной проверки не запускает команды.
import { spawn } from "node:child_process";
import { availableParallelism } from "node:os";
import { randomUUID } from "node:crypto";
import { realpathSync, writeSync } from "node:fs";
import { mkdir, open, readdir, rm, stat } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";

const checkDrainMs = 500;
const checkRetentionMs = 3 * 24 * 60 * 60_000;

async function checkDirectory(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const cutoff = Date.now() - checkRetentionMs;
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".log")) continue;
    const file = join(path, entry.name);
    await stat(file).then(info => info.mtimeMs < cutoff && rm(file, { force: true })).catch(() => {});
  }
  return path;
}

function signalCheckGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
}

function drainCheck(child, capture, groups) {
  return new Promise(done => {
    let drain;
    const finish = code => {
      clearTimeout(drain);
      child.off("close", finish);
      for (const stream of [child.stdout, child.stderr]) {
        // Поток пока читаем впустую: фоновая подготовка может ещё писать в него.
        stream.off("data", capture);
        stream.resume();
      }
      done(code);
    };
    child.once("close", finish);
    child.once("exit", code => {
      if (child.pid !== undefined && !signalCheckGroup(child.pid, 0)) groups.delete(child.pid);
      drain = setTimeout(finish, checkDrainMs, code);
    });
  });
}

async function runAgentCheck(command, logPath, groups, children, signal) {
  const log = logPath === undefined ? undefined : await open(logPath, "wx", 0o600).catch(() => undefined);
  const started = Date.now();
  const output = createOutputKeeper();
  let completeLog = log !== undefined;
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.IMPERIUM_CHECK_DATA_DIR;
  env.VITEST_MAX_WORKERS ||= testWorkers(availableParallelism());
  let lines = 0, lastByte;
  try {
    signal.throwIfAborted();
    const child = spawn("/bin/sh", ["-c", "--", command], { env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    if (child.pid !== undefined) groups.add(child.pid);
    children.add(child);
    child.once("close", () => children.delete(child));
    const capture = (chunk) => {
      output.push(chunk);
      for (let at = 0; at < chunk.length; at++) {
        const byte = chunk[at];
        if (byte === 13 || (byte === 10 && lastByte !== 13)) lines++;
        lastByte = byte;
      }
      if (completeLog) {
        try {
          if (writeSync(log.fd, chunk) !== chunk.length) completeLog = false;
        } catch { completeLog = false; }
      }
    };
    child.stdout.on("data", capture);
    child.stderr.on("data", capture);
    child.once("error", error => capture(Buffer.from(error.message + "\n")));
    const exitCode = await drainCheck(child, capture, groups);
    const ended = { exitCode: signal.aborted ? null : exitCode, timedOut: false, durationMs: Date.now() - started };
    const text = output.text();
    const digest = digestOf(command, ended, text);
    if (output.dropped()) digest.lines = lines + Number(lastByte !== 10 && lastByte !== 13);
    const summary = renderDigest(command, ended, digest, text.slice(-16_000), completeLog ? logPath : undefined);
    return { exitCode: ended.exitCode, summary };
  } finally {
    await log?.close();
  }
}

function printAgentResults(results, logs) {
  const full = results.map(result => result.summary).join("\n");
  if (full.length < MAX_RENDER) {
    if (full) console.log(full);
    return;
  }
  const where = logs ? `Полный вывод: ${oneLine(logs).slice(0, 1000)}` : "Каталог полного вывода недоступен.";
  const note = omitted => `Опущено знаков общего вывода: ${omitted}. ${where}`;
  const budget = MAX_RENDER - note(full.length).length - 1;
  const rows = results.map(({ exitCode, summary }, index) => {
    const newline = summary.indexOf("\n");
    return { exitCode, index, title: newline < 0 ? summary : summary.slice(0, newline), details: newline < 0 ? "" : summary.slice(newline) };
  }).sort((a, b) => Number(a.exitCode === 0) - Number(b.exitCode === 0));
  const size = () => rows.reduce((total, row) => total + row.title.length + 1, 0);
  if (size() > budget) {
    // Короткое обозначение по номеру команды оставляет место итогам длинных списков.
    for (const row of rows) row.title = `${row.exitCode === 0 ? "✓" : "✗"} №${row.index + 1} — ${exitLabel({ exitCode: row.exitCode, timedOut: false })}`;
  }
  let room = Math.max(0, budget - size()), used = 0;
  for (const { title, details } of rows) {
    if (used + title.length + 1 > budget) break;
    const fit = details.slice(0, room).replace(/[\uD800-\uDBFF]$/, "");
    console.log(title + fit);
    room -= fit.length;
    used += title.length + fit.length + 1;
  }
  console.log(note(full.length + 1 - used));
}

async function agentChecks(commands, data, signal) {
  const logs = await checkDirectory(join(data, "check-logs")).catch(() => undefined);
  if (!logs) console.error("Не удалось открыть каталог журналов проверок.");
  const groups = new Set(), children = new Set(), results = [];
  const stop = () => {
    for (const pid of groups) signalCheckGroup(pid, "SIGKILL");
    groups.clear();
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    for (const command of commands) {
      if (signal.aborted) break;
      results.push(await runAgentCheck(command, logs && join(logs, randomUUID() + ".log"), groups, children, signal));
    }
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
    for (const child of children) {
      child.stdout.destroy();
      child.stderr.destroy();
    }
    printAgentResults(results, logs);
  }
  return results.some(result => result.exitCode !== 0) ? 1 : 0;
}

async function main(args) {
  const literal = args[0] === "--";
  const commands = literal ? args.slice(1) : args;
  if (!commands.length || (!literal && commands.some(command => command.startsWith("-")))) {
    console.error("Использование: imperium-check '<команда>'…");
    return 2;
  }
  const data = process.env.IMPERIUM_CHECK_DATA_DIR;
  if (!data || !isAbsolute(data)) {
    console.error("Запусти проверку через обёртку Империума.");
    return 2;
  }
  const stop = new AbortController();
  const interrupt = () => stop.abort(130);
  const terminate = () => stop.abort(143);
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", terminate);
  try {
    const status = await agentChecks(commands, data, stop.signal);
    return stop.signal.aborted ? stop.signal.reason : status;
  } catch (error) {
    if (stop.signal.aborted) return stop.signal.reason;
    console.error("Не удалось выполнить проверки:", error.message);
    return 1;
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
  }
}

function invokedChecker(path) {
  try {
    if (path === undefined) return false;
    const script = realpathSync(path);
    return /^imperium-check(?:-[a-f0-9]{64})?\.mjs$/.test(basename(script)) && pathToFileURL(script).href === import.meta.url;
  } catch {
    return false;
  }
}

if (invokedChecker(process.argv[1])) {
  void main(process.argv.slice(2)).then(code => { process.exitCode = code; });
}
