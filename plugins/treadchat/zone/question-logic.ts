// Pure rules for a zone question's fields: what an empty answer looks like,
// which required fields are still open, and which questions are short enough
// to answer in the banner. No React, no host.
import type { Field, Item } from "./schema.js";

/** One field's answer: a string for one value, a list for many. */
export type FieldValue = string | string[];
export type FieldValues = Record<string, FieldValue>;

/** Most fields a question may have and still answer in the banner. */
export const IN_PLACE_FIELDS = 2;

/** A question of at most two single or multi fields answers in the banner; anything else opens in the side panel. */
export function answersInPlace(item: Pick<Item, "question">): boolean {
  const fields = item.question?.fields;
  return fields !== undefined && fields.length <= IN_PLACE_FIELDS && fields.every((field) => field.type === "single" || field.type === "multi");
}

/** Whether a field holds a list of values. */
export function isListField(field: Pick<Field, "type">): boolean {
  return field.type === "multi" || field.type === "list";
}

/** The starting answers: "" for one value, [] for many. */
export function emptyValues(fields: readonly Field[]): FieldValues {
  return Object.fromEntries(fields.map((field) => [field.id, isListField(field) ? [] : ""]));
}

/** A non-blank string, or a list with at least one entry. */
export function isAnswered(value: FieldValue | undefined): boolean {
  if (value === undefined) return false;
  return typeof value === "string" ? value.trim() !== "" : value.length > 0;
}

/** The required fields without an answer yet. */
export function missingRequired(fields: readonly Field[], values: Readonly<Record<string, FieldValue | undefined>>): Field[] {
  return fields.filter((field) => field.required === true && !isAnswered(values[field.id]));
}
