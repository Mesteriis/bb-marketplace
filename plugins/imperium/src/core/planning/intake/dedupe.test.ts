// P5-02, проверка (12): идентификатор приёма. Литералы перенесены из карточки (D539), здесь не вычисляются.
import { describe, expect, it } from "vitest";
import { isUuidV7 } from "../../domain/index.ts";
import { intakeCommandId } from "./dedupe.ts";

const triple = { nodeId: "n1", threadId: "thr_hq", messageId: "q7" };

describe("intakeCommandId", () => {
  it.each([
    [triple, "ad1e35af-a223-721d-b634-7a600f2a2978"],
    [{ ...triple, messageId: "q8" }, "fd7f5fa4-0960-70c0-a1d6-ba9c51d9f907"],
    [{ ...triple, nodeId: "n2" }, "ee8ca62d-0e76-7d40-bdc0-a9feb3dce168"],
  ])("тройка %o даёт свой UUIDv7", (message, expected) => {
    expect(intakeCommandId(message)).toBe(expected);
    expect(isUuidV7(intakeCommandId(message))).toBe(true);
  });

  it("одна тройка — одна строка; посторонние поля сообщения не участвуют", () => {
    const extra = { ...triple, createdAt: 7 };
    expect(intakeCommandId(extra)).toBe(intakeCommandId(triple));
  });
});
