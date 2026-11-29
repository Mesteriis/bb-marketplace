import { expect, test } from "vitest";
import { SyncResult } from "../core/wire/rpc.ts";
import { ru } from "./strings.ts";

test("the owner sees a doubtful sync pair as «unknown» with a plain Russian line", () => {
  expect(ru.sync.reasons.unknown).toBe("Время файлов нельзя сравнить надёжно: версия не определена");
});

test("the sync RPC result accepts the unknown conflict reason", () => {
  const entry = { name: { t: "a" }, kind: "file", size: "1", mtimeNs: "1", mtimePrecision: "min", mode: null, linkTarget: null, hidden: false };
  const result = { id: "123e4567-e89b-42d3-a456-426614174000", copies: [], deletes: null, conflicts: [{ left: entry, right: entry, reason: "unknown" }] };
  expect(SyncResult.parse(result).conflicts[0]?.reason).toBe("unknown");
});
