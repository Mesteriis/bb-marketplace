// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Tests } from "./components/Tests";

const openFile = vi.fn(async () => true);
vi.mock("./runtime", async load => ({
  ...await load<typeof import("./runtime")>(),
  useUiRuntime: () => ({ threadId: null, openFile }),
}));
vi.mock("@get-bb/plugin-sdk/app", async load => ({
  ...await load<typeof import("@get-bb/plugin-sdk/app")>(),
  experimental_Icon: () => null, useSdk: () => ({}),
}));
vi.mock("./components/motion", async load => ({
  ...await load<typeof import("./components/motion")>(),
  useEntrance: () => ({current:null}), useSmoothHeight: () => ({current:null}),
}));
afterEach(cleanup);

it("opens the failing source line from the compact verdict before expanding the full trace", () => {
  const results = [{name:"parse",status:"failed",message:"Expected: 42\nReceived: 41\n    at parse (src/parser.ts:84:3)\n    at run (src/main.ts:10:2)"}];
  render(<Tests props={{ results }} />);
  expect(screen.queryByText("parse")).toBeNull();
  fireEvent.click(screen.getByRole("button", {name:/1 of 1 test failed/}));
  expect(screen.getByText(/Expected: 42/)).toBeTruthy();
  expect(screen.getByText(/Received: 41/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", {name:"src/parser.ts:84"}));
  expect(openFile).toHaveBeenCalledWith("src/parser.ts",84);
  expect(screen.queryByText(/src\/main.ts:10/)).toBeNull();
  fireEvent.click(screen.getByRole("button", {name:"Full failure report"}));
  expect(screen.getByText(/src\/main.ts:10/)).toBeTruthy();
});
