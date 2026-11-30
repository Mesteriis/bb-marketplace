import { z } from "zod";
import { isApiRange, isPackageVersion } from "./api-version.ts";
import { ExtensionProtocol } from "../protocol-kind.ts";
import { ProfileSchema, ProviderAddress } from "./profile-schema.ts";
import { VIEWER_HEAD_BYTES } from "./viewer-match.ts";

const NonBlank = z.string().refine((value) => value.trim().length > 0, "Expected non-blank text");
const Label = "[a-z0-9](?:[a-z0-9-]*[a-z0-9])?";
const ExtensionId = z.string().max(128).regex(new RegExp(`^${Label}(?:\\.${Label})+$`));
const EntryPath = NonBlank.refine((path) => {
  if (/^[/\\]|[:\u0000-\u001f\u007f]/.test(path)) return false;
  const segments = path.split(/[/\\]/);
  return segments.every((segment) => segment === "." || (segment && !/[. ]$/.test(segment)))
    && segments.at(-1) !== ".";
}, "Expected a relative package file path without parent segments");

// Match the host's platform/arch vocabulary without reading the current host.
const Platform = /^(aix|android|cygwin|darwin|freebsd|haiku|linux|netbsd|openbsd|sunos|win32)-(arm|arm64|ia32|loong64|mips|mipsel|ppc|ppc64|riscv64|s390|s390x|x64)$/;
// Inspect the input keys before Zod's record parser can discard "__proto__".
const NativeBinaries = z.unknown().superRefine((binaries, ctx) => {
  if (typeof binaries !== "object" || binaries === null || Array.isArray(binaries)) return;
  const targets = Object.keys(binaries);
  if (targets.length === 0) {
    ctx.addIssue({ code: "custom", message: "Expected at least one OS/architecture target", params: { reason: "platform_missing" } });
  }
  for (const target of targets) {
    if (!Platform.test(target)) {
      ctx.addIssue({ code: "custom", path: [target], message: "Invalid OS/architecture target" });
    }
  }
}).pipe(z.record(z.string(), EntryPath));

const Entry = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("node"), main: EntryPath }),
  z.strictObject({ kind: z.literal("native"), binaries: NativeBinaries }),
]);
export type ExtensionEntry = z.infer<typeof Entry>;

const Viewer = z.strictObject({
  id: NonBlank,
  title: NonBlank,
  match: z.strictObject({
    extensions: z.array(NonBlank.refine((value) => !value.startsWith(".") && !/\s/.test(value) && value === value.toLowerCase(),
      "Expected a lowercase file extension without a leading dot")).optional(),
    signatures: z.array(z.string().max(VIEWER_HEAD_BYTES * 2).regex(/^(?:[0-9a-f]{2})+$/)).optional(),
    mime: z.array(NonBlank.refine((value) => value === value.toLowerCase(), "Expected a lowercase MIME type")).optional(),
  }),
  priority: z.int(),
  maxBytes: z.int().positive().optional(),
});
export type ViewerContribution = z.infer<typeof Viewer>;

const Capability = z.enum(["yes", "no", "runtime"]).optional();
const Provider = z.strictObject({
  kind: ExtensionProtocol,
  title: NonBlank,
  profileSchema: ProfileSchema,
  address: ProviderAddress.default("network"),
  capabilities: z.strictObject({ list: Capability, stat: Capability, read: Capability, seek: Capability, probe: Capability }),
});
export type ProviderContribution = z.infer<typeof Provider>;

function unique(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}

export const ExtensionManifest = z.strictObject({
  id: ExtensionId,
  name: NonBlank,
  version: z.string().refine(isPackageVersion, "Expected a semantic version"),
  description: NonBlank,
  author: NonBlank,
  api: z.string().refine(isApiRange, "Expected a Commander API version range"),
  entry: Entry,
  contributes: z.strictObject({
    viewers: z.array(Viewer).refine((viewers) => unique(viewers.map(({ id }) => id)), "Duplicate viewer id").optional(),
    providers: z.array(Provider).refine((providers) => unique(providers.map(({ kind }) => kind)), "Duplicate provider kind").optional(),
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

  // Report reserved contributions first, then schema errors, then a missing platform.
  const issues = parsed.error.issues;
  for (const issue of issues) {
    if (issue.code !== "unrecognized_keys" || issue.path.length !== 1 || issue.path[0] !== "contributes") continue;
    const reserved = issue.keys.filter((key) => key === "metadata" || key === "commands");
    if (reserved.length) {
      return { ok: false, reason: "reserved_kind", detail: `Reserved contribution: ${reserved.join(", ")}` };
    }
  }

  const schema = issues.find((issue) => issue.code !== "custom" || issue.params?.reason !== "platform_missing");
  const issue = schema ?? issues[0];
  const path = issue.path.length ? issue.path.join(".") : "manifest";
  return { ok: false, reason: schema ? "schema" : "platform_missing", detail: `${path}: ${issue.message}` };
}
