import { z } from "zod";
import { isApiRange, isPackageVersion } from "./api-version.ts";

const NonBlank = z.string().refine((value) => value.trim().length > 0, "Expected non-blank text");
const Label = "[a-z0-9](?:[a-z0-9-]*[a-z0-9])?";
const ExtensionId = z.string().regex(new RegExp(`^${Label}(?:\\.${Label})+$`, "i"));
const EntryPath = NonBlank.refine((path) => {
  if (/^[/\\]|[:\u0000-\u001f\u007f]/.test(path)) return false;
  const segments = path.split(/[/\\]/);
  return segments.every((segment) => segment === "." || (segment && !/[. ]$/.test(segment)))
    && segments.at(-1) !== ".";
}, "Expected a relative package file path without parent segments");

// Match the host's platform/arch vocabulary without reading the current host.
const Platform = /^(aix|android|cygwin|darwin|freebsd|haiku|linux|netbsd|openbsd|sunos|win32)-(arm|arm64|ia32|loong64|mips|mipsel|ppc|ppc64|riscv64|s390|s390x|x64)$/;
const NativeBinaries = z.record(z.string(), EntryPath).superRefine((binaries, ctx) => {
  const targets = Object.keys(binaries);
  if (!targets.some((target) => Platform.test(target))) {
    ctx.addIssue({ code: "custom", message: "Expected at least one OS/architecture target", params: { reason: "platform_missing" } });
    return;
  }
  for (const target of targets) {
    if (!Platform.test(target)) {
      ctx.addIssue({ code: "custom", path: [target], message: "Invalid OS/architecture target" });
    }
  }
});

const Entry = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("node"), main: EntryPath }),
  z.strictObject({ kind: z.literal("native"), binaries: NativeBinaries }),
]);
export type ExtensionEntry = z.infer<typeof Entry>;

const Viewer = z.strictObject({
  id: NonBlank,
  title: NonBlank,
  match: z.strictObject({
    extensions: z.array(NonBlank).optional(),
    signatures: z.array(z.string().regex(/^(?:[0-9a-f]{2})+$/i)).optional(),
    mime: z.array(NonBlank).optional(),
  }),
  priority: z.int(),
  maxBytes: z.int().positive().optional(),
});
export type ViewerContribution = z.infer<typeof Viewer>;

const Capability = z.enum(["yes", "no", "runtime"]).optional();
const Provider = z.strictObject({
  kind: z.string().regex(new RegExp(`^${Label}$`)),
  title: NonBlank,
  profileSchema: z.record(z.string(), z.json()),
  capabilities: z.strictObject({ list: Capability, stat: Capability, read: Capability, seek: Capability, probe: Capability }),
});
export type ProviderContribution = z.infer<typeof Provider>;

export const ExtensionManifest = z.strictObject({
  id: ExtensionId,
  name: NonBlank,
  version: z.string().refine(isPackageVersion, "Expected a semantic version"),
  description: NonBlank,
  author: NonBlank,
  api: z.string().refine(isApiRange, "Expected a Commander API version range"),
  entry: Entry,
  contributes: z.strictObject({
    viewers: z.array(Viewer).optional(),
    providers: z.array(Provider).optional(),
  }),
  permissions: z.array(z.enum(["read", "network", "spawn"])),
});
export type ExtensionManifest = z.infer<typeof ExtensionManifest>;

export type ManifestRefusal = "schema" | "reserved_kind" | "platform_missing";

export function parseManifest(
  json: unknown,
): { ok: true; manifest: ExtensionManifest } | { ok: false; reason: ManifestRefusal; detail: string } {
  const parsed = ExtensionManifest.safeParse(json);
  if (parsed.success) return { ok: true, manifest: parsed.data };

  const issues = parsed.error.issues;
  for (const issue of issues) {
    if (issue.code !== "unrecognized_keys" || issue.path.length !== 1 || issue.path[0] !== "contributes") continue;
    const reserved = issue.keys.filter((key) => key === "metadata" || key === "commands");
    if (reserved.length) {
      return { ok: false, reason: "reserved_kind", detail: `Reserved contribution: ${reserved.join(", ")}` };
    }
  }

  const missing = issues.find((issue) => issue.code === "custom" && issue.params?.reason === "platform_missing");
  if (missing) return { ok: false, reason: "platform_missing", detail: `entry.binaries: ${missing.message}` };

  const issue = issues[0];
  const path = issue.path.length ? issue.path.join(".") : "manifest";
  return { ok: false, reason: "schema", detail: `${path}: ${issue.message}` };
}
