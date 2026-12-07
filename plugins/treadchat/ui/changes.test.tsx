// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Changes } from "./components/changes";

vi.mock("./runtime", async (load) => ({
  ...await load<typeof import("./runtime")>(),
  useUiRuntime: () => ({threadId:"thr_test", blockKey:null}),
}));
vi.mock("@get-bb/plugin-sdk/app", async (load) => ({
  ...await load<typeof import("@get-bb/plugin-sdk/app")>(),
  experimental_Icon: () => null,
  useRpc: () => ({call: async () => ({ok:true, scope:{kind:"commit",sha:"abcdef123",subject:null},
    files:[{path:"src/new.ts",previousPath:"old/name.ts",kind:"renamed",additions:0,deletions:0,untracked:false,diff:"inline"},{path:"example.txt",previousPath:null,kind:"added",additions:1,deletions:0,untracked:false,diff:"inline"}],
    filter:null,totalFiles:2,listTruncated:false,patches:[],stored:false})}),
}));
vi.mock("./components/motion", async (load) => ({
  ...await load<typeof import("./components/motion")>(), useEntrance: () => ({current:null}), useSmoothHeight: () => ({current:null}),
}));
afterEach(cleanup);

it("shows only the Changes heading until toggled", async () => {
  render(<Changes props={{target:"abcdef1"}} />);
  await screen.findByText("2 files");
  expect(screen.queryByText("example.txt")).toBeNull();
  const toggle = screen.getByRole("button", {name:/abcdef1/});
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);
  expect(screen.getByText("example.txt")).toBeTruthy();
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(toggle);
  expect(screen.queryByText("example.txt")).toBeNull();
});

it("finds renamed files by previous path and restores all rows when cleared", async () => {
  render(<Changes props={{target:"abcdef1"}} />);
  await screen.findByText("2 files");
  fireEvent.click(screen.getByRole("button", {name:/abcdef1/}));
  const input = screen.getByRole("searchbox");
  fireEvent.change(input, {target:{value:" OLD/ "}});
  expect(screen.getByText("new.ts")).toBeTruthy();
  expect(screen.queryByText("example.txt")).toBeNull();
  fireEvent.change(input, {target:{value:"missing"}});
  expect(screen.getByText("No matching files")).toBeTruthy();
  fireEvent.change(input, {target:{value:""}});
  expect(screen.getByText("example.txt")).toBeTruthy();
});
