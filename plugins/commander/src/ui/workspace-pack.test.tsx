// @vitest-environment jsdom
// «Упаковать» (Alt+F5): the selection of the active panel becomes one archive in the other panel's directory.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@get-bb/plugin-sdk/app", () => ({
  experimental_Icon: ({ name }: { name: string }) => <svg aria-hidden="true" data-test-icon={name} />,
}));
import type { Endpoint, Entry } from "../core/model.ts";
import { parsePosix } from "../core/path.ts";
import type { UiState } from "../core/wire/rpc.ts";
import { newTab } from "./model.ts";
import { Workspace, type WorkspaceProps } from "./workspace.tsx";

const endpoint: Endpoint = {
  id: "host:fixture", provider: "local", label: "Fixture", machine: "fixture", hostId: "fixture", readOnly: false, caseSensitive: true,
} as Endpoint;
const file = (name: string): Entry => ({
  name: { t: name }, kind: "file", size: "5", mtimeNs: null, mtimePrecision: "unknown", mode: null, linkTarget: null, hidden: false,
}) as Entry;
const state = (selection: string[]): UiState => ({
  left: { tabs: [{ ...newTab(endpoint.id, parsePosix("/left")), selection: selection.map((t) => ({ t })) }], activeTab: 0 },
  right: { tabs: [newTab(endpoint.id, parsePosix("/right"))], activeTab: 0 },
  activePane: "left", layout: "horizontal", split: 0.5,
});

function mount(value: UiState, over: Partial<WorkspaceProps> = {}) {
  const props = {
    state: value, update: vi.fn(), endpoints: [endpoint],
    directories: { left: { entries: [file("a.txt"), file("b.txt"), file("c.txt")], loading: false, error: null }, right: { entries: [], loading: false, error: null } },
    queue: { jobs: [], error: null, loading: false }, problem: null, compact: false, bindings: {},
    onBindings: vi.fn(), onEndpoint: vi.fn(async () => undefined), onRefresh: vi.fn(), onAccess: vi.fn(async () => undefined),
    // The plan never arrives: the test looks at the request only.
    onCreate: vi.fn(() => new Promise(() => {})), onRun: vi.fn(), onInspect: vi.fn(), onApprove: vi.fn(), onReject: vi.fn(),
    onReloadConflict: vi.fn(async () => null), onDecide: vi.fn(), onCancel: vi.fn(), onPreview: vi.fn(), onView: vi.fn(), onCompare: vi.fn(),
    onTerminal: vi.fn(), onOpenThread: vi.fn(), onOpenPage: vi.fn(),
    ...over,
  } as unknown as WorkspaceProps;
  render(<Workspace {...props} />);
  return props;
}
const grid = () => screen.getByRole("grid", { name: "Левая панель" });
// The cursor starts on the «..» row; the action needs it on an entry.
const focusEntry = () => fireEvent.click(within(grid()).getByRole("row", { name: /c\.txt/ }));
afterEach(cleanup);

it("Alt+F5 on two selected files asks for a name and builds a pack plan targeting the other panel's directory", async () => {
  const props = mount(state(["a.txt", "b.txt"]));
  focusEntry();
  fireEvent.keyDown(grid(), { key: "F5", altKey: true });
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByRole("heading", { name: "Упаковать" })).toBeTruthy();
  expect(within(dialog).getByText("/right")).toBeTruthy();
  const name = within(dialog).getByRole<HTMLInputElement>("textbox");
  expect(name.value).toBe("Архив.zip");
  fireEvent.change(name, { target: { value: "ab.zip" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Далее" }));
  await waitFor(() => expect(props.onCreate).toHaveBeenCalledTimes(1));
  expect(props.onCreate).toHaveBeenCalledWith({
    kind: "pack",
    sources: [{ endpoint: "host:fixture", path: parsePosix("/left/a.txt") }, { endpoint: "host:fixture", path: parsePosix("/left/b.txt") }],
    targetDir: { endpoint: "host:fixture", path: parsePosix("/right") },
    newName: { t: "ab.zip" }, conflictPolicy: "ask", verify: "size",
  });
});

it("the format switch changes the extension of the name; the plain F5 still copies", async () => {
  const props = mount(state(["a.txt"]));
  focusEntry();
  fireEvent.keyDown(grid(), { key: "F5", altKey: true });
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("radio", { name: "TAR" }));
  expect(within(dialog).getByRole<HTMLInputElement>("textbox").value).toBe("a.tar");
  fireEvent.click(within(dialog).getByRole("radio", { name: "ZIP" }));
  expect(within(dialog).getByRole<HTMLInputElement>("textbox").value).toBe("a.zip");
  fireEvent.click(within(dialog).getByRole("button", { name: "Отмена" }));
  expect(props.onCreate).not.toHaveBeenCalled();
  fireEvent.keyDown(grid(), { key: "F5" });
  await waitFor(() => expect(props.onCreate).toHaveBeenCalledWith(expect.objectContaining({ kind: "copy" })));
});

it("a name that is not .zip or .tar is not submitted", async () => {
  const props = mount(state(["a.txt"]));
  focusEntry();
  fireEvent.keyDown(grid(), { key: "F5", altKey: true });
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "a.rar" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Далее" }));
  expect(props.onCreate).not.toHaveBeenCalled();
  expect(within(dialog).getByText("Имя архива должно заканчиваться на .zip или .tar")).toBeTruthy();
});

it("the action is off without a target directory and the toolbar shows it with its shortcut", () => {
  mount(state(["a.txt"]), { directories: { left: { entries: [file("a.txt")], loading: false, error: null }, right: undefined } } as never);
  const button = screen.getByRole<HTMLButtonElement>("button", { name: /Упаковать/ });
  expect(button.disabled).toBe(true);
  expect(button.getAttribute("aria-keyshortcuts")).toBe("Alt+F5");
});
