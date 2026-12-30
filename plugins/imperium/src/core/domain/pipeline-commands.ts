// Команды проверки карточки конвейера (К6, T1575): одна форма для плана техлида и для `task.create`. Команду исполняет код,
// поэтому она — одна строка без управляющих знаков.
import { z } from "zod";

export const COMMAND_LIMITS = { count: 10, chars: 2_000, total: 1_000 } as const;
export const CheckCommand = z.string().trim().min(1).max(COMMAND_LIMITS.chars).regex(/^[^\u0000-\u001f\u007f]*$/);
/** Команды входят в поручение целиком, а оно ограничено профилем (ревью К5): не больше десяти и тысячи знаков вместе. */
export const CheckCommands = z.array(CheckCommand).max(COMMAND_LIMITS.count).refine((list) => list.reduce((total, one) => total + one.length, 0) <= COMMAND_LIMITS.total);

// Возможные исходы команды. Отдельно помним выход из оболочки: после exit следующая команда уже не исполняется.
const SUCCESS = 1;
const FAILURE = 2;
const CHECK_FAILED = 4;
const FAILED = FAILURE | CHECK_FAILED;
const ANY = SUCCESS | FAILED;
type Status = { readonly returned: number; readonly exited: number };
const returned = (outcomes: number): Status => ({ returned: outcomes, exited: 0 });
const OK = returned(SUCCESS);

const unquote = (word: string) => word.replace(/^(['"])(.*)\1$/, "$2");

function exitStatus(argument: string | undefined): Status {
  const value = unquote(argument ?? "");
  const code = /^[+-]?\d+$/.test(value) ? Number(value) : NaN;
  const exited = !Number.isSafeInteger(code) ? SUCCESS | FAILURE : code % 256 === 0 ? SUCCESS : FAILURE;
  return { returned: 0, exited };
}

function statusOf(text: string): Status {
  const [word = "", argument] = text.trim().split(/\s+/);
  const name = unquote(word).split("/").at(-1);
  if (name === "exit") return exitStatus(argument);
  if (name === "false") return returned(FAILURE);
  return !name || ["true", ":", "echo", "printf", "tee"].includes(name) ? OK : returned(SUCCESS | CHECK_FAILED);
}

const outcomes = (status: Status): number => status.returned | status.exited;

function pipe(left: Status, right: Status): Status {
  const a = outcomes(left), b = outcomes(right);
  return returned((a & b & SUCCESS) | ((a | b) & FAILED));
}

function withCause(result: number, cause: number): number {
  return result & FAILURE && cause & CHECK_FAILED ? result | CHECK_FAILED : result;
}

function sequence(left: Status, op: Operator, right: Status): Status {
  const when = op === "&&" ? SUCCESS : op === "||" ? FAILED : ANY;
  const continuing = left.returned & when;
  if (!continuing) return left;
  const cause = op === "||" ? continuing : 0;
  return { returned: (left.returned & ~when) | withCause(right.returned, cause),
    exited: left.exited | withCause(right.exited, cause) };
}

// Только операторы списка и простые группы. Кавычки и экранированные знаки остаются частью команды.
const PARTS = /'[^']*'|"(?:\\.|[^"\\])*"|\\.|&&|\|\||[;|(){}]|[^'"\\&;|(){}]+|./g;
const OPERATORS = ["&&", "||", ";", "|"] as const;
type Operator = typeof OPERATORS[number];
type Cursor = { readonly tokens: readonly string[]; index: number };

const operator = (token?: string) => OPERATORS.find(one => one === token);

function significant(cursor: Cursor): string | undefined {
  while (cursor.tokens[cursor.index]?.trim() === "") cursor.index++;
  return cursor.tokens[cursor.index];
}

function commandOf(cursor: Cursor, end?: ")" | "}"): Status {
  let text = "";
  let group: Status | undefined;
  for (let token = cursor.tokens[cursor.index]; token !== undefined && token !== end && !operator(token);
    token = cursor.tokens[cursor.index]) {
    const start = cursor.index++;
    if (token !== "(" && token !== "{") {
      text += token;
      continue;
    }
    const inner = listOf(cursor, token === "(" ? ")" : "}");
    if (!text.trim() && group === undefined) group = token === "(" ? returned(outcomes(inner)) : inner;
    else text += cursor.tokens.slice(start, cursor.index).join("");
  }
  return group ?? statusOf(text);
}

function listOf(cursor: Cursor, end?: ")" | "}"): Status {
  let list = OK;
  let previous: Operator = ";";
  let chain: Status | undefined;
  for (let first = significant(cursor); first !== undefined && first !== end; first = significant(cursor)) {
    const command = commandOf(cursor, end);
    const next = operator(cursor.tokens[cursor.index++]);
    chain = chain ? pipe(chain, command) : command;
    if (next === "|") continue;
    list = sequence(list, previous, chain);
    chain = undefined;
    if (next === undefined) return list;
    previous = next;
  }
  if (end !== undefined && cursor.tokens[cursor.index] === end) cursor.index++;
  return list;
}

/** Проверка должна уметь передать свой отказ наружу. Исполнитель включает pipefail для конвейеров оболочки. */
export function meaningfulCheck(command: string): boolean {
  return (outcomes(listOf({ tokens: command.match(PARTS) ?? [], index: 0 })) & CHECK_FAILED) !== 0;
}
