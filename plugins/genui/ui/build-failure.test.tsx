// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Logs } from "./components/Logs";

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

it("opens compiler errors from a collapsed build without mounting the full log", () => {
  render(<Logs props={{ command: "npm run build", exit: 2, output: "Compiling\nsrc/parser.ts(12,4): error TS2322: Wrong type" }} />);
  const toggle = screen.getByRole("button", {name:/Build failed/});
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText(/Wrong type/)).toBeNull();
  fireEvent.click(toggle);
  expect(screen.getByText(/Wrong type/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", {name:/src\/parser.ts/}));
  expect(openFile).toHaveBeenCalledWith("src/parser.ts", 12);
  expect(screen.queryByRole("log")).toBeNull();
  fireEvent.click(screen.getByRole("button", {name:"Full build log"}));
  expect(screen.getByRole("log")).toBeTruthy();
});

it("shows unclassified failure text without inventing a source location", () => {
  render(<Logs props={{command:"custom",build:true,exit:1,output:"Packaging stopped"}} />);
  fireEvent.click(screen.getByRole("button", {name:/Build failed/}));
  expect(screen.getByText("Packaging stopped")).toBeTruthy();
  expect(screen.queryByTitle(/^Open /)).toBeNull();
});

it("links a location on the next line of a Rust compiler diagnostic", () => {
  render(<Logs props={{command:"cargo build",exit:101,output:"error[E0308]: mismatched types\n  --> src/lib.rs:7:9\n   |"}} />);
  fireEvent.click(screen.getByRole("button", {name:/Build failed/}));
  fireEvent.click(screen.getByRole("button", {name:"src/lib.rs:7:9"}));
  expect(openFile).toHaveBeenCalledWith("src/lib.rs", 7);
});

it("keeps the ordinary log viewer for a successful build or a failed unrelated command", () => {
  const { rerender } = render(<Logs props={{command:"npm run build",exit:0,output:"Done"}} />);
  expect(screen.getByRole("log")).toBeTruthy();
  rerender(<Logs props={{command:"npm test",exit:1,output:"Test failed"}} />);
  expect(screen.getByRole("log")).toBeTruthy();
});
