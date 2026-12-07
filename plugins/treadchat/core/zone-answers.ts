// The text a Waiting-for-you question sends to the agent: the item's title,
// then one line per answered field. Pure; the zone schema's field shape is
// copied here so core/ does not import from zone/.

/** The part of a zone form field that the answer text needs. */
export type ZoneField = {
  id: string;
  label: string;
  type: "single" | "multi" | "text" | "number" | "date" | "list";
};

/**
 * `title`, then `- label: value` for each field in `fields` order that has an
 * answer (a multi value joins with ", "). A missing, null, empty or
 * whitespace-only value is no answer; ids that are not fields are ignored.
 * Returns "" when nothing is answered.
 */
export function zoneAnswerLines(
  title: string,
  fields: readonly ZoneField[],
  values: Readonly<Record<string, string | readonly string[] | null>>,
): string {
  const lines: string[] = [];
  for (const field of fields) {
    const value = Object.hasOwn(values, field.id) ? values[field.id] : undefined;
    const text = (typeof value === "string" ? value.trim() : Array.isArray(value) ? value.map((v) => v.trim()).filter((v) => v !== "").join(", ") : "");
    // A label that already ends in "?" or ":" is not given a second colon.
    if (text !== "") lines.push(/[?:]$/.test(field.label.trimEnd()) ? `- ${field.label.trimEnd()} ${text}` : `- ${field.label}: ${text}`);
  }
  return lines.length === 0 ? "" : [title, ...lines].join("\n");
}
