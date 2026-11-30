import { expect, it, vi } from "vitest";
import { resolveExtensionToolchain } from "./extension-host.ts";

const fallback = { execPath: "/bundled/node", env: { PATH: "/usr/bin:/bin", HOME: "/home/fixture" } };

it("selects only PATH and the Node executable from the BB toolchain", () => {
  const environment = vi.fn(() => ({ PATH: "/opt/homebrew/bin:/usr/bin", HTTPS_PROXY: "fixture" }));
  const node = vi.fn(() => "/opt/homebrew/bin/node");
  expect(resolveExtensionToolchain({ environment, node }, fallback)).toEqual({
    path: "/opt/homebrew/bin:/usr/bin", nodePath: "/opt/homebrew/bin/node",
  });
  expect(environment).toHaveBeenCalledExactlyOnceWith({});
});

it("falls back independently for a missing or failed toolchain lookup", () => {
  const broken = () => { throw new Error("toolchain unavailable"); };
  expect(resolveExtensionToolchain({}, fallback)).toEqual({ path: "/usr/bin:/bin", nodePath: "/bundled/node" });
  expect(resolveExtensionToolchain({ environment: broken, node: () => "/bin/node" }, fallback))
    .toEqual({ path: "/usr/bin:/bin", nodePath: "/bin/node" });
  expect(resolveExtensionToolchain({ environment: () => ({ PATH: "/bin" }), node: broken }, fallback))
    .toEqual({ path: "/bin", nodePath: "/bundled/node" });
});
