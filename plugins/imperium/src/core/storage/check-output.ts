import { CHECK_OUTPUT_APPENDIX, CheckDigestSchema, type CheckDigest } from "../domain/check-digest.ts";
import { cleanerOf, type Cleaner } from "./sanitizer.ts";
import type { Tx } from "./unit-of-work.ts";

// В записи остаются переносы строк и табуляция.
const CONTROLS = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b\n]*(?:\u0007|\u001b\\)|\u001b[@-_]?|[\u0000-\u0008\u000b-\u001f\u007f]/g;
const LIMIT = 4000;
const REDACTED = "[redacted]";

const plain = (value: string): string => value.replace(/\r\n?/g, "\n").replace(CONTROLS, "");

function cleanText(clean: Cleaner | undefined, value: string): string {
  const text = plain(value);
  return clean === undefined ? text : clean.tryText(clean.record(text)) ?? REDACTED;
}

function cleanLines(clean: Cleaner | undefined, value: string): string {
  // Сперва проверяется исходный текст целиком, в том числе многострочные значения.
  return cleanText(clean, value).split("\n").map(line => cleanText(clean, line)).join("\n");
}

/** На пределе разборщик мог отдать фрагменты обеих крайних строк, например вокруг panic в Go. */
function errorText(clean: Cleaner | undefined, raw: string): string {
  const cleaned = cleanLines(clean, raw);
  if (raw.length < LIMIT) return cleaned.slice(0, LIMIT);
  const marker = "[Фрагменты крайних строк опущены]";
  const first = cleaned.indexOf("\n"), last = cleaned.lastIndexOf("\n");
  const whole = first < last ? cleaned.slice(first + 1, last) : "";
  return whole === "" ? marker : marker + "\n" + whole.slice(0, LIMIT - marker.length - 1);
}

const APPENDIX_LIMIT = 1000;
const APPENDIX_BREAK = "\n[Часть вывода пропущена]\n";

function completeAppendix(clean: Cleaner | undefined, first: string, last: string): string {
  const head = first.lastIndexOf("\n");
  const tail = last.indexOf("\n");
  return [
    head < 0 ? "" : cleanLines(clean, first.slice(0, head)),
    APPENDIX_BREAK.trim(),
    tail < 0 ? "" : cleanLines(clean, last.slice(tail + 1)),
  ].filter(Boolean).join("\n").slice(0, LIMIT);
}

function appendixText(clean: Cleaner | undefined, raw: string): string {
  const gap = raw.indexOf(APPENDIX_BREAK, APPENDIX_LIMIT);
  if (gap === APPENDIX_LIMIT) return completeAppendix(clean, raw.slice(0, gap), raw.slice(gap + APPENDIX_BREAK.length));
  const cleaned = cleanLines(clean, raw);
  if (raw.length < APPENDIX_LIMIT || (raw.length > APPENDIX_LIMIT && raw.length <= 2 * APPENDIX_LIMIT)) return cleaned.slice(0, LIMIT);
  // В старой записи первые 1000 знаков могли начинаться посередине секрета.
  const marker = "[Фрагмент начальной строки опущен]";
  const line = cleaned.indexOf("\n");
  return line < 0 ? marker : marker + "\n" + cleaned.slice(line + 1, line + APPENDIX_LIMIT - marker.length);
}

const label = (clean: Cleaner | undefined, value: string) =>
  cleanLines(clean, value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").slice(0, 1000);

// Разборщик передаёт не больше 300 знаков имени. Последний знак мог оказаться посередине секрета.
const testName = (clean: Cleaner | undefined, value: string) =>
  value.length >= 300 ? "[Обрезанное имя скрыто]" : label(clean, value);

export function cleanCheckDigest(owner: object, input: CheckDigest | undefined): CheckDigest | undefined {
  const digest = CheckDigestSchema.safeParse(input).data;
  if (digest === undefined) return undefined;
  const clean = cleanerOf(owner);
  return {
    ...digest,
    tool: digest.tool === null ? null : label(clean, digest.tool),
    failures: digest.failures.map(({ name, text }) => name === CHECK_OUTPUT_APPENDIX
      ? { name, text: appendixText(clean, text) } : { name: testName(clean, name), text: errorText(clean, text) }),
    more: digest.more.map(name => testName(clean, name)),
    ...(digest.testFailures === undefined ? {} : { testFailures: digest.testFailures.map(name => testName(clean, name)) }),
  };
}

export function cleanCheckOutput(owner: object, output: string): string {
  return cleanLines(cleanerOf(owner), output);
}

export function cleanCheckTail(tx: Tx, tail: string): string {
  return cleanText(cleanerOf(tx), tail).slice(-LIMIT);
}
