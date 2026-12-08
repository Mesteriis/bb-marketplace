import { z } from "zod";

export const key = z.string().trim().min(1).max(256);
const text = z.string().max(8000);
export const pinSchema = z.object({
  id: key,
  title: key,
  revision: z.number().int().positive(),
});
const pins = z.array(pinSchema).max(100);
export const briefSchema = z.object({
  outcome: text.trim().min(1, "Укажите ожидаемый результат"),
  scope: text,
  assumptions: text,
  criteria: text,
  questions: text,
  providerId: z.string().max(256),
  model: z.string().max(256),
  checks: z.array(key).max(32),
  adrs: pins,
  stages: z.array(z.object({ name: key, adrs: pins })).max(32),
});
export type Brief = z.infer<typeof briefSchema>;
export type Pin = z.infer<typeof pinSchema>;
export const blankBrief = (): Brief => ({
  outcome: "",
  scope: "",
  assumptions: "",
  criteria: "",
  questions: "",
  stages: [],
  adrs: [],
  checks: [],
  providerId: "",
  model: "",
});
export const editionSchema = z.object({
  revision: z.number().int().positive(),
  brief: briefSchema,
});
export const rootInput = z.object({ threadId: key });
export const versionInput = rootInput.extend({
  revision: z.number().int().positive(),
});
export const editInput = rootInput.extend({
  expectedRevision: z.number().int().nonnegative(),
  brief: briefSchema,
});

export function pinKey(pin: Pin) {
  return JSON.stringify([pin.id, pin.revision]);
}
export function distinctPins(pins: Pin[]) {
  return [...new Map(pins.map((pin) => [pinKey(pin), pin])).values()];
}
