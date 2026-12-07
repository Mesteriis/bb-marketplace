// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as PluginSdkApp from "@get-bb/plugin-sdk/app";
import { QuestionFields } from "./question-fields";
import { emptyValues, type FieldValues } from "./question-logic";
import type { Field } from "./schema";

vi.mock("@get-bb/plugin-sdk/app", async (importOriginal) => ({
  ...(await importOriginal<typeof PluginSdkApp>()),
  useSettings: () => ({ values: { animations: false }, isLoading: false }),
  experimental_Icon: () => <span aria-hidden="true" />,
}));

const FIELDS: Field[] = [
  { id: "how", label: "Publish how", type: "single", options: ["Commit", "Commit and push"], required: true },
  { id: "steps", label: "Steps", type: "multi", options: ["Tests", "Changelog"] },
  { id: "why", label: "Reason", type: "text" },
  { id: "when", label: "Date", type: "date" },
  { id: "files", label: "Files", type: "list" },
];

let seen: FieldValues;

function Harness({ fields }: { fields: Field[] }) {
  const [values, setValues] = useState<FieldValues>(emptyValues(fields));
  seen = values;
  return <QuestionFields fields={fields} values={values} onChange={(id, value) => setValues((current) => ({ ...current, [id]: value }))} />;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  // jsdom has no Web Animations; TreadChat's list rows animate in.
  Object.defineProperty(Element.prototype, "animate", { configurable: true, value: () => ({ cancel() {}, finished: Promise.resolve() }) });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("QuestionFields", () => {
  it("a single field is a radio list: picking one answers with that option", () => {
    render(<Harness fields={FIELDS} />);
    const group = screen.getByRole("radiogroup", { name: /Publish how/ });
    expect(group).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Commit and push" }));
    expect(seen.how).toBe("Commit and push");
    expect(screen.getByRole("radio", { name: "Commit and push" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "Commit" }));
    expect(seen.how).toBe("Commit");
  });

  it("a multi field is checkboxes that combine", () => {
    render(<Harness fields={FIELDS} />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Tests" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Changelog" }));
    expect(seen.steps).toEqual(["Tests", "Changelog"]);
    fireEvent.click(screen.getByRole("checkbox", { name: "Tests" }));
    expect(seen.steps).toEqual(["Changelog"]);
  });

  it("text, date and list fields use TreadChat's inputs", () => {
    render(<Harness fields={FIELDS} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Reason" }), { target: { value: "after review" } });
    expect(seen.why).toBe("after review");
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-12-24" } });
    expect(seen.when).toBe("2026-12-24");
    fireEvent.change(screen.getByRole("textbox", { name: "Files" }), { target: { value: "a.ts" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Files" }), { key: "Enter" });
    expect(seen.files).toEqual(["a.ts"]);
  });

  it("marks a required field in its label", () => {
    render(<Harness fields={FIELDS} />);
    expect(screen.getByText("Publish how (required)")).toBeTruthy();
    expect(screen.getByText("Steps")).toBeTruthy();
  });
});
