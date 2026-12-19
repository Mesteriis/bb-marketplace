// P3B-01, проверка (5): ошибка адаптера не переводится и не меняется; прочие коды и ключи.
import { describe, expect, it } from "vitest";
import { OperationError, adapterRejected, operationError } from "./errors.ts";

describe("adapterRejected", () => {
  it("HTTP-код адаптера уходит в original_detail без изменений", () => {
    expect(adapterRejected({ code: "HTTP 400 invalid_request" })).toEqual({
      code: "adapter_rejected",
      i18n_key: "error.adapter_rejected",
      params: {},
      retryable: false,
      original_detail: "HTTP 400 invalid_request",
    });
  });
  it("оригинал сохраняется побайтно: регистр, пробелы, кириллица", () => {
    const original = "  Ошибка 400: Invalid_Request \n";
    expect(adapterRejected({ code: original }).original_detail).toBe(original);
  });
  it("без code берёт message; без обоих — original_detail не задан", () => {
    expect(adapterRejected({ message: "boom" }).original_detail).toBe("boom");
    expect("original_detail" in adapterRejected({})).toBe(false);
  });
});

describe("operationError", () => {
  it("строит ключ error.<код>, retryable по умолчанию false", () => {
    expect(operationError("task_not_found", { id: "t1" })).toEqual({
      code: "task_not_found", i18n_key: "error.task_not_found", params: { id: "t1" }, retryable: false,
    });
  });
  it("retryable и original_detail задаются явно", () => {
    expect(operationError("busy", {}, { retryable: true, originalDetail: "SQLITE_BUSY" })).toEqual({
      code: "busy", i18n_key: "error.busy", params: {}, retryable: true, original_detail: "SQLITE_BUSY",
    });
  });
  it.each(["", " ", "Bad Code", "x.y"])("код «%s» недопустим", (code) => {
    expect(() => operationError(code)).toThrow(/код/);
  });
  it("OperationError несёт тело ошибки", () => {
    const e = new OperationError(operationError("x_y"));
    expect(e.body.code).toBe("x_y");
    expect(e).toBeInstanceOf(Error);
  });
});
