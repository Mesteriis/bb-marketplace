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
    files:[{path:"example.txt",previousPath:null,kind:"added",additions:1,deletions:0,untracked:false,diff:"inline"}],
    filter:null,totalFiles:1,listTruncated:false,patches:[],stored:false})}),
}));
vi.mock("./components/motion", async (load) => ({
  ...await load<typeof import("./components/motion")>(), useEntrance: () => ({current:null}), useSmoothHeight: () => ({current:null}),
}));
afterEach(cleanup);

it("shows only the Changes heading until toggled", async () => {
  render(<Changes props={{target:"abcdef1"}} />);
  await screen.findByText("1 file");
  expect(screen.queryByText("example.txt")).toBeNull();
  const toggle = screen.getByRole("button", {name:/abcdef1/});
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);
  expect(screen.getByText("example.txt")).toBeTruthy();
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(toggle);
  expect(screen.queryByText("example.txt")).toBeNull();
});
