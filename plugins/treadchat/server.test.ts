import { createFakePluginHost, makePluginAgentConfigurationContext } from "@get-bb/plugin-sdk/testing";
import { describe, expect, it } from "vitest";
import { CODE_WORK_INSTRUCTIONS } from "./instructions";
import plugin from "./server";
import { pinSqliteStatements } from "./zone/sqlite-gc-guard";

// The SDK fake host opens a database; its Statements must stay reachable (Node 24 aborts when the GC finalizes one).
pinSqliteStatements();

describe("the plugin's settings", () => {
  it("lists Animations, on by default, beside Web lookups", async () => {
    const host = createFakePluginHost({ pluginId: "makosh-treadchat" });
    await plugin(host.bb);
    expect(host.harness.registrations.settingsDescriptors).toMatchObject({
      animations: { type: "boolean", label: "Animations", default: true },
      webLookups: { type: "boolean", label: "Web lookups", default: true },
    });
  });
});

describe("check_ui local images", () => {
  it("rejects inaccessible evidence before publishing, and accepts a storage copy", async () => {
    const host = createFakePluginHost({
      pluginId: "makosh-treadchat",
      sdk: {
        threads: {
          get: async () => ({
            id: "thr_1",
            environment: { path: "/work/repo", hostId: "checkout-host" },
          }),
          storageLocation: async () => ({
            storageRootPath: "/storage/thr_1",
            hostId: "storage-host",
          }),
        },
        files: {
          read: async ({ path, hostId }) => {
            expect(hostId).toBe("storage-host");
            if (path.endsWith("/missing.png"))
              throw Object.assign(new Error("missing"), { status: 404 });
            return { path, content: "AA==", contentEncoding: "base64", sizeBytes: 1, sha256: "x" };
          },
        },
      },
    });
    try {
      await plugin(host.bb);
      const check = async (src: string) => {
        const result = await host.harness.behavior.callAgentTool("check_ui", {
          spec: `Card("Evidence", [Image(${JSON.stringify(src)})])`,
        });
        if (typeof result === "string") throw new Error(result);
        return result;
      };
      const denied = await check(
        "/home/codex/scratch/evidence/ram1328-runtime/before-after-1920-crop.png",
      );
      expect(denied.isError).toBe(true);
      expect(JSON.stringify(denied)).toContain("$BB_THREAD_STORAGE");
      expect((await check("$BB_THREAD_STORAGE/before-after.png")).isError).toBe(false);
      expect((await check("$BB_THREAD_STORAGE/missing.png")).isError).toBe(true);
    } finally {
      await host.harness.lifecycle.dispose();
    }
  });
});

it("streams video through a confined SDK lease and renews it without reading bytes", async () => {
  let leases = 0;
  const host = createFakePluginHost({
    pluginId: "makosh-treadchat",
    sdk: {
      threads: {
        get: async () => ({
          id: "thr_1",
          environment: { path: "/work/repo", hostId: "checkout-host" },
        }),
        storageLocation: async () => ({
          storageRootPath: "/storage/thr_1",
          hostId: "storage-host",
        }),
      },
      files: {
        createPreview: async ({ hostId, rootPath }) => {
          expect(hostId).toBe("storage-host");
          expect(rootPath).toBe("/storage/thr_1");
          return {
            baseUrl: `/api/v1/file-previews/lease-${++leases}`,
            expiresAtMs: Date.now() + 3600_000,
          };
        },
        read: async () => {
          throw new Error("Video must not transfer whole files through RPC");
        },
      },
    },
  });
  try {
    await plugin(host.bb);
    const preview = (path: string, renew = false) =>
      host.harness.behavior.callRpc("load_video", { threadId: "thr_1", path, renew });
    expect(await preview("$BB_THREAD_STORAGE/demo clip.mp4")).toMatchObject({
      ok: true,
      url: "/api/v1/file-previews/lease-1/demo%20clip.mp4",
      owned: false,
    });
    await preview("$BB_THREAD_STORAGE/other.mp4");
    expect(leases).toBe(1);
    await preview("$BB_THREAD_STORAGE/demo clip.mp4", true);
    expect(leases).toBe(2);
    for (const path of [
      "/tmp/clip.mp4",
      "../clip.mp4",
      "$BB_THREAD_STORAGE/../../clip.mp4",
      "https://example.com/clip.mp4",
    ]) {
      expect(await preview(path)).toMatchObject({ ok: false });
    }
    expect(leases).toBe(2);
    const player = await host.harness.behavior.fetchHttp("GET", "/video-player.js");
    expect(player.status).toBe(200);
    expect(player.headers.get("content-type")).toContain("javascript");
    expect(await player.text()).toContain("video-skin");
  } finally {
    await host.harness.lifecycle.dispose();
  }
});

describe("the plugin's CLI", () => {
  it("is bb treadchat, and its hints name that command", async () => {
    const host = createFakePluginHost({ pluginId: "makosh-treadchat" });
    await plugin(host.bb);
    const cli = host.harness.registrations.cli;
    expect(cli?.name).toBe("treadchat");
    expect(JSON.stringify(cli?.commands)).not.toContain("bb genui");
    expect(JSON.stringify(cli?.commands)).toContain("bb treadchat render");
  });
});

describe("who gets the zone's rules and tools", () => {
  const resolve = async (overrides: Parameters<typeof makePluginAgentConfigurationContext>[0]) => {
    const host = createFakePluginHost({ pluginId: "makosh-treadchat" });
    await plugin(host.bb);
    const context = makePluginAgentConfigurationContext(overrides);
    const config = await host.harness.behavior.resolveAgentConfiguration(context);
    const contributed = host.harness.registrations.instructionProvider?.({
      threadId: context.thread.id,
      projectId: context.project.id,
    });
    return { config, contributed };
  };

  it("gives a subthread another agent started the tools and the instructions", async () => {
    const { config, contributed } = await resolve({
      thread: { id: "thr_child", parentThreadId: "thr_parent" },
      origin: { pluginId: null },
    });
    expect(config.tools.map((tool) => tool.name)).toContain("ask_owner");
    expect(config.instructions).toContain("ask_owner");
    expect(contributed).toBe(CODE_WORK_INSTRUCTIONS);
  });

  it("gives nothing to a thread a plugin runs by itself", async () => {
    const { config, contributed } = await resolve({
      thread: { id: "thr_wf", parentThreadId: "thr_parent" },
      origin: { pluginId: "workflows" },
    });
    expect(config.tools).toEqual([]);
    expect(config.instructions ?? null).toBeNull();
    expect(contributed ?? null).toBeNull();
  });

  it("gives a side chat the tools", async () => {
    const { config } = await resolve({
      thread: { id: "thr_side", parentThreadId: null },
      origin: { pluginId: "side-chat" },
    });
    expect(config.tools.map((tool) => tool.name)).toContain("ask_owner");
  });

  it("gives a plugin-run thread the tools when it is marked for a person (bb treadchat ask)", async () => {
    const { config } = await resolve({
      thread: { id: "thr_ask", parentThreadId: "thr_parent" },
      origin: { pluginId: "makosh-treadchat" },
      pluginMetadata: { audience: "person" },
    });
    expect(config.tools.map((tool) => tool.name)).toContain("ask_owner");
  });
});
