import { z } from "zod";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { pinSchema } from "../../core/brief";
export async function listAdrs(bb: BbPluginApi) {
  const plugin = bb.sdk.plugins;
  const index = await plugin.callRpc({
    pluginId: "specs",
    method: "specs_get",
    input: { idOrSlug: "spec_735a62b2" },
    outputSchema: z.object({ spec: z.object({ content: z.string() }) }),
  });
  const ids = new Set(
    Array.from(
      index.spec.content.matchAll(
        /^\s*[-*]\s+\*\*ADR-\d+[^\n]*?\*\*[^\n]*?`(spec_[\w-]+)`/gm,
      ),
      (match) => match[1]!,
    ),
  );
  if (!ids.size) throw new Error("В оглавлении Specs не найдены карточки ADR.");
  const list = await plugin.callRpc({
    pluginId: "specs",
    method: "specs_list",
    input: { query: "ADR-", includeArchived: false },
    outputSchema: z.object({
      specs: z.array(pinSchema.extend({ status: z.string() })),
    }),
  });
  const known = new Map(list.specs.map((p) => [p.id, p]));
  const indexed = [...ids];
  const cards = [];
  for (let offset = 0; offset < indexed.length; offset += 8) {
    const batch = await Promise.all(
      indexed.slice(offset, offset + 8).map(async (id) => {
        const hit = known.get(id);
        if (hit) return hit;
        try {
          const { spec } = await plugin.callRpc({
            pluginId: "specs",
            method: "specs_get",
            input: { idOrSlug: id },
            outputSchema: z.object({
              spec: pinSchema.extend({ status: z.string() }),
            }),
          });
          if (spec.id !== id) throw new Error("Specs вернул другую карточку.");
          return spec;
        } catch (error) {
          if (
            error instanceof Error &&
            error.message.includes(`No spec matches "${id}".`)
          )
            return null;
          throw error;
        }
      }),
    );
    cards.push(
      ...batch.filter(
        (p): p is NonNullable<typeof p> => p?.status === "active",
      ),
    );
  }
  return cards;
}
export async function modelOptions(
  bb: BbPluginApi,
  threadId: string,
  providerId?: string,
) {
  const thread = await bb.sdk.threads.get({ threadId });
  const data = await bb.sdk.system.executionOptions({
    environmentId: thread.environmentId ?? undefined,
    providerId,
  });
  return {
    providers: data.providers
      .filter((p) => p.available !== false)
      .map((p) => ({ id: p.id, label: p.displayName })),
    models: data.models.map((m) => ({
      id: m.model || m.id,
      label: m.displayName || m.model || m.id,
    })),
  };
}
