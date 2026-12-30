import { z } from "zod";
import type { QualityMeasureReason } from "../../core/ports/quality-measure.ts";
import type { ImperiumPolicyBlob } from "./quality-host.ts";
import { strictParse } from "./strict-json.ts";

const MAX_POLICY_BYTES = 128 * 1024;
const fileSchema = z.strictObject({
  schema_version: z.literal(1), i18n: z.unknown().optional(), layers: z.unknown().optional(),
  performance: z.unknown().optional(),
});
type Sections = z.infer<typeof fileSchema>;
type ProfileName = Exclude<keyof Sections, "schema_version">;
export type QualityPolicyFile = { sections: Partial<Sections>; reason?: never } | { sections?: never; reason: QualityMeasureReason };

export const policyReason = (error: z.ZodError): QualityMeasureReason =>
  error.issues.some(({ code }) => code === "unrecognized_keys") ? "policy_unknown_field" : "policy_invalid";

export function readQualityPolicy(file: ImperiumPolicyBlob | undefined): QualityPolicyFile {
  if (file === undefined || file.kind === "missing") return { sections: {} };
  if (file.kind === "unreadable") return { reason: "tool_error" as const };
  if (file.kind !== "text") return { reason: file.kind === "too_large" ? "too_large" as const : "policy_invalid" as const };
  try {
    const parsed = fileSchema.safeParse(strictParse(Buffer.from(file.text), MAX_POLICY_BYTES, { decimals: true }));
    return parsed.success ? { sections: parsed.data } : { reason: policyReason(parsed.error) };
  } catch {
    return { reason: "policy_invalid" as const };
  }
}

export function qualityProfile(file: QualityPolicyFile, name: ProfileName) {
  return file.reason === undefined ? { section: file.sections[name] } : { reason: file.reason };
}
