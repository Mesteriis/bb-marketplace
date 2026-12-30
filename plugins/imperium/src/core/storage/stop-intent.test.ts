// P7-08b, D859 (1): какие намерения остановки ставятся без списка известных значений — только тело из идентификаторов.
import { describe, expect, it } from "vitest";
import { isClosedStop } from "./stop-intent.ts";

const ref = { attempt_id: "at1", assignment_id: "as1", task_id: "t1", epoch: 3, fence_epoch: 3, fence_attempt: 1, node_id: "node-1", thread_id: "th_abc-1" };
const body = { ...ref, correlation_id: "01930000-0000-7000-8000-000000000001", fence: { epoch: 3, attempt: 1 }, reason: "request_stop" };
const remote = (payload: unknown, kind = "attempt.stop", over: object = {}) => ({ envelope: { kind, payload: typeof payload === "string" ? payload : JSON.stringify(payload), ...over } });

describe("isClosedStop", () => {
  it.each([
    ["thread.stop", { threadId: "th1" }],
    ["thread.stop", { threadId: "th1", ref }],
    ["node.send", remote(body)],
    ["thread.archive", { threadId: "th1" }],
    ["request_stop", { task_id: "t1", attempt_id: "at1", assignment_id: "as1" }],
    ["request_stop", { task_id: "t1", attempt_id: null, assignment_id: null }],
  ])("%s из идентификаторов — да", (kind, payload) => {
    expect(isClosedStop(kind, payload)).toBe(true);
  });

  it.each([
    ["поле сверх схемы в теле треда", "thread.stop", { threadId: "th1", note: "x" }],
    ["поле сверх схемы в ref", "thread.stop", { threadId: "th1", ref: { ...ref, note: "x" } }],
    ["поле сверх схемы в конверте", "node.send", remote(body, "attempt.stop", { note: "x" })],
    ["поле сверх схемы рядом с конвертом", "node.send", { ...remote(body), note: "x" }],
    ["поле сверх схемы в теле конверта", "node.send", remote({ ...body, note: "x" })],
    ["поле сверх схемы в fence", "node.send", remote({ ...body, fence: { epoch: 3, attempt: 1, note: "x" } })],
    ["свободный текст вместо идентификатора", "thread.stop", { threadId: "останови, пожалуйста" }],
    ["пробел в идентификаторе", "thread.stop", { threadId: "th 1" }],
    ["идентификатор длиннее 200", "thread.stop", { threadId: "a".repeat(201) }],
    ["строка вместо числа", "thread.stop", { threadId: "th1", ref: { ...ref, epoch: "3" } }],
    ["иная причина", "node.send", remote({ ...body, reason: "потому что" })],
    // Разбор берёт последнее повторённое поле, а хранится строка целиком: она обязана совпадать со своим каноническим видом.
    ["повтор ключа со свободным текстом", "node.send", remote(`{"attempt_id":"секрет текст",${JSON.stringify(body).slice(1)}`)],
    ["пробелы вокруг тела", "node.send", remote(` ${JSON.stringify(body)}`)],
    ["иной вид конверта", "node.send", remote(body, "attempt.message")],
    ["тело конверта не JSON", "node.send", remote("не json")],
    ["тело конверта — строка JSON", "node.send", remote(JSON.stringify("x"))],
    ["иной вид намерения", "thread.send", { threadId: "th1" }],
    ["вид из прототипа", "constructor", { threadId: "th1" }],
    ["не объект", "thread.stop", null],
    ["поле сверх схемы в архиве", "thread.archive", { threadId: "th1", note: "x" }],
    ["привязка в архиве", "thread.archive", { threadId: "th1", ref }],
    ["поле сверх схемы в request_stop", "request_stop", { task_id: "t1", attempt_id: null, assignment_id: null, note: "x" }],
    ["request_stop без задачи", "request_stop", { attempt_id: null, assignment_id: null }],
    ["текст вместо идентификатора в request_stop", "request_stop", { task_id: "отмени это", attempt_id: null, assignment_id: null }],
  ])("%s — нет", (_, kind, payload) => {
    expect(isClosedStop(kind, payload)).toBe(false);
  });
});
