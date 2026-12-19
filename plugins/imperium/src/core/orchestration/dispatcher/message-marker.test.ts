// P3D-01 (T107): строитель маркера сообщения ⟦imperium:msg:<outbox.id>⟧.
import { describe, expect, it } from "vitest";
import { buildMessageMarker, withMessageMarker } from "./message-marker.ts";

describe("маркер сообщения", () => {
  it("формат — литерал", () => {
    expect(buildMessageMarker("ob-1")).toBe("⟦imperium:msg:ob-1⟧");
  });
  it("текст получает ровно один маркер, исходный текст сохраняется", () => {
    const text = withMessageMarker("ob-1", "сделай шаг");
    expect(text).toBe("сделай шаг\n⟦imperium:msg:ob-1⟧");
    expect(text.match(/⟦imperium:msg:[^⟧]+⟧/g)).toEqual(["⟦imperium:msg:ob-1⟧"]);
  });
  it("пустой или портящий формат id и текст с чужим маркером отвергаются", () => {
    expect(() => buildMessageMarker("")).toThrow("message_marker_id_invalid");
    expect(() => buildMessageMarker("a⟧b")).toThrow("message_marker_id_invalid");
    expect(() => withMessageMarker("ob-1", "уже ⟦imperium:msg:x⟧ есть")).toThrow("message_marker_present");
  });
});
