// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type * as PluginSdkApp from "@get-bb/plugin-sdk/app";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBlockAnswerTarget } from "../LiveUi";
import { AnswersContext, UiRuntimeContext, type UiRuntime } from "../runtime";
import { Plan } from "./decisions";

vi.mock("@get-bb/plugin-sdk/app", async (importOriginal) => ({
  ...(await importOriginal<typeof PluginSdkApp>()),
  experimental_Icon: ({ name }: { name: string }) => <i data-icon={name} />,
  useSettings: () => ({ values: undefined, isLoading: true }),
  useComposers: () => [],
}));

const runtime: UiRuntime = {
  setValue() {},
  run: async () => {},
  openFile: null,
  loadImage: null,
  holdHeight: () => () => {},
  readText: null,
  loadAudio: null,
  loadVideo: null,
  loadAsset: null,
  superseded: false,
  threadId: null,
  blockKey: null,
};

function Block({ children }: { children: ReactNode }) {
  const answers = useBlockAnswerTarget({ kind: "gallery" }, "plan.test", false, () => 0);
  return <AnswersContext value={answers}>{children}</AnswersContext>;
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(Element.prototype, "animate", { configurable: true, value: () => ({ cancel() {} }) });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("Plan", () => {
  it("shows a per-step status", () => {
    act(() =>
      root.render(
        <UiRuntimeContext value={runtime}>
          <Block>
            <Plan props={{ steps: [{ title: "a", status: "done" }, { title: "b", status: "current" }, { title: "c" }] }} />
          </Block>
        </UiRuntimeContext>,
      ),
    );
    expect(container.textContent).toContain("a");
    expect(container.textContent).toContain("b");
    const marks = [...container.querySelectorAll("[data-step-status]")].map((el) => el.getAttribute("data-step-status"));
    expect(marks).toEqual(["done", "current"]);
  });
});
