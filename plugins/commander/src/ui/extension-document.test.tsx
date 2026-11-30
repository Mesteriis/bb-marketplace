// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { ExtensionDocument } from "./extension-document.tsx";

afterEach(cleanup);

test("renders all six Commander block types with plain text and byte labels", () => {
  const { container, getByText, getByRole } = render(<ExtensionDocument blocks={[
    { kind: "text", firstLine: 42, lines: ["<script>"] },
    { kind: "hex", offset: 0, bytes: "QUJD", labels: [{ offset: 0, length: 3, text: "Magic" }] },
    { kind: "table", columns: ["Column"], rows: [["Cell"]] },
    { kind: "tree", nodes: [{ depth: 0, label: "Root" }, { depth: 1, label: "Leaf" }] },
    { kind: "fields", pairs: [{ name: "Kind", value: "FX" }] },
    { kind: "message", tone: "info", text: "Done" },
  ]} />);
  expect(getByText("42")).toBeTruthy();
  expect(getByText("<script>")).toBeTruthy();
  expect(container.querySelector("script")).toBeNull();
  expect(getByText("Magic")).toBeTruthy();
  expect(getByRole("cell", { name: "Cell" })).toBeTruthy();
  expect(getByText("Leaf")).toBeTruthy();
  expect(getByText("Kind").tagName).toBe("DT");
  expect(getByText("FX").tagName).toBe("DD");
  expect(getByText("Done")).toBeTruthy();
});

test("document titles override generic headers, and offsets are monospace", () => {
  const { getByRole, getByText } = render(<ExtensionDocument blocks={[
    { kind: "table", title: "Секции ELF", columns: ["Имя", "Смещение"], rows: [["boot", "0x0012"], ["data", "21"]] },
    { kind: "message", tone: "info", text: "Done" },
  ]} />);
  expect(getByRole("heading", { name: "Секции ELF" })).toBeDefined();
  expect(getByText("0x0012").tagName).toBe("CODE");
  expect(getByText("21").tagName).toBe("CODE");
  expect(getByRole("heading", { name: "Сообщение" })).toBeDefined();
});

test("choosing a tree node highlights exactly its bytes in hex", () => {
  const { container, getByRole, getByText } = render(<ExtensionDocument blocks={[
    { kind: "tree", nodes: [
      { depth: 0, label: "Сигнатура", range: { offset: 11, length: 2 } },
      { depth: 1, label: "Класс", range: { offset: 13, length: 1 } },
    ] },
    { kind: "hex", offset: 10, bytes: "QUJDRA==", labels: [] },
  ]} />);
  fireEvent.click(getByRole("button", { name: "Сигнатура" }));
  expect(container.querySelector("mark")?.textContent).toBe("42 43");
  expect(getByRole("button", { name: "Сигнатура" }).getAttribute("aria-pressed")).toBe("true");
  expect(getByText("Сигнатура · 0x000b–0x000c · 2 байта")).toBeDefined();
  fireEvent.keyDown(getByRole("button", { name: "Сигнатура" }), { key: "ArrowDown" });
  expect(document.activeElement).toBe(getByRole("button", { name: "Класс" }));
});
