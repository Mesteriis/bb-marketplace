// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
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
