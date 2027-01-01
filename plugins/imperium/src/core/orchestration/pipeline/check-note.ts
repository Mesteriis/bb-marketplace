import { CHECK_OUTPUT_APPENDIX, type CheckDigest, type CheckDigestRenderer, type CheckEnd } from "../../domain/check-digest.ts";

type Checked = CheckEnd & { readonly command: string; readonly tail: string };
type Failure = CheckDigest["failures"][number];
type FormatFailures = (full: readonly Failure[], names: readonly string[]) => string;

const REPEAT_HINT = "Остальное покажет повторный запуск проверки у себя";

function bestPrefix(count: number, fits: (count: number) => boolean): number {
  if (fits(count)) return count;
  let lo = 0, hi = count;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function fittingNames(
  full: readonly Failure[], names: readonly string[], format: FormatFailures, budget: number, length: (text: string) => number,
): string[] {
  const count = bestPrefix(names.length, count => length(format(full, names.slice(0, count))) <= budget);
  return names.slice(0, count);
}

function fitShortened(
  failure: Failure, names: readonly string[], format: FormatFailures, limit: number, length: (text: string) => number,
): string | undefined {
  const chars = Array.from(failure.text);
  if (chars.length <= 2) return undefined;
  const shorten = (count: number): Failure[] => {
    const kept = Math.max(2, count);
    const start = chars.slice(0, Math.ceil(kept / 2)).join("");
    const end = chars.slice(-Math.floor(kept / 2)).join("");
    return [{ name: failure.name, text: `${start}\n… пропущено ${chars.length - kept} знаков …\n${end}` }];
  };
  const minimum = shorten(2);
  const base = length(format(minimum, []));
  if (base > limit) return undefined;
  const reserved = fittingNames(minimum, names, format, Math.min(limit, base + Math.floor(limit / 4)), length);
  const kept = bestPrefix(chars.length - 1, count => length(format(shorten(count), reserved)) <= limit);
  const excerpt = shorten(kept);
  return format(excerpt, fittingNames(excerpt, names, format, limit, length));
}

function fitFailures(
  failures: readonly Failure[], more: readonly string[], format: FormatFailures, limit: number, length: (text: string) => number,
): string {
  const all = format(failures, more);
  if (length(all) <= limit) return all;

  const namesOf = (shown: readonly Failure[]) => [...failures.filter(item => !shown.includes(item)).map(item => item.name), ...more];
  const reserve = Math.floor(limit / 4);
  const full: Failure[] = [];
  for (const failure of failures) {
    const next = [...full, failure];
    const names = namesOf(next);
    const base = length(format(next, []));
    const reserved = fittingNames(next, names, format, base + reserve, length);
    if (length(format(next, reserved)) <= limit) full.push(failure);
  }
  // Если место под имена вытеснило все полные ошибки, отдаём одну, которая помещается целиком.
  if (full.length === 0) {
    const first = failures.find(failure => length(format([failure], [])) <= limit);
    if (first !== undefined) full.push(first);
  }
  if (full.length === 0 && failures[0] !== undefined) {
    const first = failures[0];
    const shortened = fitShortened(first, namesOf([first]), format, limit, length);
    if (shortened !== undefined) return shortened;
  }
  return format(full, fittingNames(full, namesOf(full), format, limit, length));
}

/** До четверти замечания оставляем под имена, когда полный перечень не помещается. */
export function checkNote(render: CheckDigestRenderer, run: Checked, digest: CheckDigest, limit: number, length = (text: string) => text.length): string {
  const fits = (text: string) => length(text) <= limit;
  const { more, hidden } = digest;
  const failures = digest.failures.filter(({ name }) => name !== CHECK_OUTPUT_APPENDIX);
  const appendix = digest.failures.find(({ name }) => name === CHECK_OUTPUT_APPENDIX);
  const total = Math.max(digest.failed ?? 0, hidden + failures.length + more.length);
  const hasDetails = failures.length + more.length > 0;
  const fallbackTail = hasDetails ? "" : appendix?.text ?? run.tail;
  const extra = hasDetails && appendix ? `\n${appendix.name}\n${appendix.text}` : "";
  const format = (full: readonly Failure[], names: readonly string[], tail = fallbackTail) => {
    const omitted = total - full.length - names.length;
    const omittedChars = fallbackTail.length - tail.length;
    const displayed = { ...digest, failures: [...full], more: [...names], hidden: 0 };
    const text = render(run.command, run, displayed, tail);
    const missingFailures = omitted > 0 ? `Не показано: ${omitted}. ${REPEAT_HINT}.` : "";
    const missingTail = omittedChars > 0 ? `Пропущено знаков хвоста: ${omittedChars}. ${REPEAT_HINT}.` : "";
    return [text, missingFailures, missingTail].filter(Boolean).join("\n");
  };
  if (hasDetails) {
    const note = fitFailures(failures, more, format, limit, length);
    if (fits(note)) return fits(note + extra) ? note + extra : note;
  }
  const short = format([], [], "");
  if (!fits(short)) {
    const omitted = total > 0 ? `Не показано: ${total}.` : `Пропущено знаков хвоста: ${fallbackTail.length}.`;
    return `${omitted} ${REPEAT_HINT}.`.slice(0, limit);
  }
  // Для нераспознанного формата подбираем размер конца вывода после размера заголовка.
  const ending = (count: number) => format([], [], count === 0 ? "" : fallbackTail.slice(-count));
  return ending(bestPrefix(fallbackTail.length, count => fits(ending(count))));
}
