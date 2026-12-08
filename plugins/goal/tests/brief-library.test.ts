import { it, expect } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { listAdrs } from "../src/adapters/bb/library";
it("resolves active indexed ADRs even when unrelated results fill the Specs search page", async () => {
  const exact = {
    id: "spec_exact",
    title: "ADR-042",
    revision: 7,
    status: "active",
  };
  const calls: string[] = [];
  const { bb, harness } = createFakePluginHost({
    sdk: {
      plugins: {
        callRpc: async ({ method, input }) => {
          const id = (input as { idOrSlug?: string }).idOrSlug;
          if (method === "specs_list") return { specs: [] };
          calls.push(id!);
          if (id === "spec_735a62b2")
            return {
              spec: {
                content:
                  "- **ADR-042** `spec_exact`\n- **ADR-043** `spec_archived`\n- **ADR-044** `spec_missing`",
              },
            };
          if (id === "spec_missing")
            throw new Error(
              'No spec matches "spec_missing". Use specs_search or `bb specs list` to find one.',
            );
          return {
            spec:
              id === "spec_exact"
                ? exact
                : { ...exact, id: "spec_archived", status: "archived" },
          };
        },
      },
    },
  });
  try {
    expect(await listAdrs(bb)).toMatchObject([
      { id: "spec_exact", revision: 7 },
    ]);
    expect(calls).toContain("spec_exact");
  } finally {
    await harness.lifecycle.dispose();
  }
});
